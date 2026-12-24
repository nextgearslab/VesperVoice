import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMicAudioConstraints,
  computeMicMeterReading,
  dbfsToMeterPercent,
  DEFAULT_MIC_PROCESSING_SETTINGS,
  diffAppliedMicProcessing,
  formatMicMeterDbfs,
  formatMicProcessingSummary,
  formatMicSampleRate,
  isDefaultMicProcessing,
  isRawMicProcessing,
  linearAmplitudeToDbfs,
  loadMicProcessingSettings,
  measureByteTimeDomainLevels,
  measureFloatTimeDomainLevels,
  MIC_METER_FLOOR_DBFS,
  MIC_PROCESSING_STORAGE_KEY,
  micProcessingEquals,
  RAW_MIC_PROCESSING_SETTINGS,
  readMicTrackSettings,
  sanitizeMicProcessingSettings,
  saveMicProcessingSettings,
  smoothMicMeterDbfs,
  snapshotMicTrackSettings,
  summarizeAppliedMicTrackSettings,
} from './micAudioSettings';
import type { MicSettingsStorageLike } from './micAudioSettings';
import { buildMicTrackConstraints } from './audioDevices';

function createMemoryStorage(initial: Record<string, string> = {}): MicSettingsStorageLike & {
  data: Record<string, string>;
} {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

test('defaults and raw presets are complete and frozen', () => {
  assert.deepEqual(DEFAULT_MIC_PROCESSING_SETTINGS, {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  });
  assert.deepEqual(RAW_MIC_PROCESSING_SETTINGS, {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
  assert.ok(Object.isFrozen(DEFAULT_MIC_PROCESSING_SETTINGS));
  assert.ok(Object.isFrozen(RAW_MIC_PROCESSING_SETTINGS));
  assert.equal(isRawMicProcessing(RAW_MIC_PROCESSING_SETTINGS), true);
  assert.equal(isRawMicProcessing(DEFAULT_MIC_PROCESSING_SETTINGS), false);
  assert.equal(
    isRawMicProcessing({ echoCancellation: false, noiseSuppression: true, autoGainControl: false }),
    false
  );
  assert.equal(isDefaultMicProcessing(DEFAULT_MIC_PROCESSING_SETTINGS), true);
  assert.equal(isDefaultMicProcessing(RAW_MIC_PROCESSING_SETTINGS), false);
});

test('sanitizeMicProcessingSettings fills missing / invalid fields with defaults', () => {
  assert.deepEqual(sanitizeMicProcessingSettings(null), DEFAULT_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(sanitizeMicProcessingSettings('raw'), DEFAULT_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(sanitizeMicProcessingSettings([false, false]), DEFAULT_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(
    sanitizeMicProcessingSettings({ echoCancellation: false, noiseSuppression: 'false', extra: 1 }),
    { echoCancellation: false, noiseSuppression: true, autoGainControl: true }
  );
  const result = sanitizeMicProcessingSettings(RAW_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(result, RAW_MIC_PROCESSING_SETTINGS);
  assert.notEqual(result, RAW_MIC_PROCESSING_SETTINGS);
});

test('micProcessingEquals compares all 3 booleans', () => {
  assert.equal(micProcessingEquals(DEFAULT_MIC_PROCESSING_SETTINGS, { ...DEFAULT_MIC_PROCESSING_SETTINGS }), true);
  assert.equal(micProcessingEquals(DEFAULT_MIC_PROCESSING_SETTINGS, RAW_MIC_PROCESSING_SETTINGS), false);
  assert.equal(
    micProcessingEquals(DEFAULT_MIC_PROCESSING_SETTINGS, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
    }),
    false
  );
});

test('load/save round-trips through injected storage and survives corruption', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(loadMicProcessingSettings(storage), DEFAULT_MIC_PROCESSING_SETTINGS);

  const saved = saveMicProcessingSettings(
    { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    storage
  );
  assert.deepEqual(saved, { echoCancellation: false, noiseSuppression: false, autoGainControl: true });
  assert.deepEqual(JSON.parse(storage.data[MIC_PROCESSING_STORAGE_KEY]), saved);
  assert.deepEqual(loadMicProcessingSettings(storage), saved);

  const corrupt = createMemoryStorage({ [MIC_PROCESSING_STORAGE_KEY]: '{not json' });
  assert.deepEqual(loadMicProcessingSettings(corrupt), DEFAULT_MIC_PROCESSING_SETTINGS);

  const partial = createMemoryStorage({
    [MIC_PROCESSING_STORAGE_KEY]: JSON.stringify({ autoGainControl: false }),
  });
  assert.deepEqual(loadMicProcessingSettings(partial), {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: false,
  });
});

test('load/save are safe when storage is unavailable or throws', () => {
  assert.deepEqual(loadMicProcessingSettings(null), DEFAULT_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(saveMicProcessingSettings(RAW_MIC_PROCESSING_SETTINGS, null), RAW_MIC_PROCESSING_SETTINGS);

  const throwing: MicSettingsStorageLike = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadMicProcessingSettings(throwing), DEFAULT_MIC_PROCESSING_SETTINGS);
  assert.deepEqual(saveMicProcessingSettings(RAW_MIC_PROCESSING_SETTINGS, throwing), RAW_MIC_PROCESSING_SETTINGS);

  // Node has no global localStorage: default-storage path must not throw
  assert.deepEqual(loadMicProcessingSettings(), DEFAULT_MIC_PROCESSING_SETTINGS);
});

test('buildMicAudioConstraints keeps all 3 booleans explicit and preserves deviceId', () => {
  assert.deepEqual(buildMicAudioConstraints(RAW_MIC_PROCESSING_SETTINGS), {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });

  assert.deepEqual(buildMicAudioConstraints(DEFAULT_MIC_PROCESSING_SETTINGS, { deviceId: ' dji-mic ' }), {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    deviceId: { ideal: 'dji-mic' },
  });

  assert.deepEqual(
    buildMicAudioConstraints(RAW_MIC_PROCESSING_SETTINGS, { deviceId: 'dji-mic', exactDevice: true }),
    {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { exact: 'dji-mic' },
    }
  );

  // Device-fallback retry (no deviceId) still keeps raw booleans explicit
  const fallback = buildMicAudioConstraints(RAW_MIC_PROCESSING_SETTINGS, { deviceId: '' });
  assert.equal(fallback.echoCancellation, false);
  assert.equal(fallback.noiseSuppression, false);
  assert.equal(fallback.autoGainControl, false);
  assert.equal('deviceId' in fallback, false);

  assert.equal('deviceId' in buildMicAudioConstraints(null, { deviceId: 'default' }), false);
  assert.deepEqual(buildMicAudioConstraints(null), buildMicAudioConstraints(DEFAULT_MIC_PROCESSING_SETTINGS));
});

test('buildMicAudioConstraints extras cannot override processing booleans or deviceId', () => {
  const result = buildMicAudioConstraints(RAW_MIC_PROCESSING_SETTINGS, {
    extra: {
      channelCount: 2,
      sampleRate: 48000,
      echoCancellation: true,
      autoGainControl: true,
      deviceId: { exact: 'sneaky' },
    },
  });
  assert.deepEqual(result, {
    channelCount: 2,
    sampleRate: 48000,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
});

test('legacy buildMicTrackConstraints delegates to the shared helper', () => {
  assert.deepEqual(buildMicTrackConstraints('usb-mic-42'), {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    deviceId: { ideal: 'usb-mic-42' },
  });
  assert.deepEqual(buildMicTrackConstraints('usb-mic-42', RAW_MIC_PROCESSING_SETTINGS), {
    channelCount: 1,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    deviceId: { ideal: 'usb-mic-42' },
  });
});

test('snapshotMicTrackSettings / readMicTrackSettings pick only valid fields', () => {
  assert.deepEqual(snapshotMicTrackSettings(null), {});
  assert.deepEqual(
    snapshotMicTrackSettings({
      echoCancellation: false,
      noiseSuppression: 'no',
      autoGainControl: false,
      sampleRate: 48000,
      channelCount: 1,
      deviceId: ' abc ',
      groupId: 'g',
      latency: 0.01,
    }),
    { echoCancellation: false, autoGainControl: false, sampleRate: 48000, channelCount: 1, deviceId: 'abc' }
  );
  assert.deepEqual(readMicTrackSettings(null), {});
  assert.deepEqual(readMicTrackSettings({}), {});
  assert.deepEqual(
    readMicTrackSettings({
      getSettings: () => {
        throw new Error('boom');
      },
    }),
    {}
  );
  assert.deepEqual(readMicTrackSettings({ getSettings: () => ({ echoCancellation: true }) }), {
    echoCancellation: true,
  });
});

test('formatMicSampleRate formats common rates', () => {
  assert.equal(formatMicSampleRate(48000), '48kHz');
  assert.equal(formatMicSampleRate(44100), '44.1kHz');
  assert.equal(formatMicSampleRate(16000), '16kHz');
  assert.equal(formatMicSampleRate(undefined), null);
  assert.equal(formatMicSampleRate(0), null);
});

test('formatMicProcessingSummary labels presets', () => {
  assert.equal(formatMicProcessingSummary(RAW_MIC_PROCESSING_SETTINGS), 'Raw · EC off · NS off · AGC off');
  assert.equal(formatMicProcessingSummary(DEFAULT_MIC_PROCESSING_SETTINGS), 'Default · EC on · NS on · AGC on');
  assert.equal(
    formatMicProcessingSummary({ echoCancellation: true, noiseSuppression: false, autoGainControl: false }),
    'Custom · EC on · NS off · AGC off'
  );
});

test('summarizeAppliedMicTrackSettings is honest about applied values and overrides', () => {
  assert.equal(
    summarizeAppliedMicTrackSettings({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      sampleRate: 48000,
    }),
    'Raw · EC off · NS off · AGC off · 48kHz'
  );

  assert.equal(
    summarizeAppliedMicTrackSettings({ echoCancellation: true }),
    'EC on · NS ? · AGC ?'
  );

  assert.equal(
    summarizeAppliedMicTrackSettings(
      { echoCancellation: true, noiseSuppression: false, autoGainControl: false, sampleRate: 48000 },
      RAW_MIC_PROCESSING_SETTINGS
    ),
    'Custom · EC on · NS off · AGC off · 48kHz · Browser kept EC on'
  );

  assert.equal(
    summarizeAppliedMicTrackSettings(
      { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      DEFAULT_MIC_PROCESSING_SETTINGS
    ),
    'Custom · EC on · NS on · AGC off · Browser forced AGC off'
  );

  // Unreported booleans never count as overrides
  assert.deepEqual(diffAppliedMicProcessing(RAW_MIC_PROCESSING_SETTINGS, {}), []);
  assert.deepEqual(
    diffAppliedMicProcessing(RAW_MIC_PROCESSING_SETTINGS, { echoCancellation: true, noiseSuppression: true }),
    ['echoCancellation', 'noiseSuppression']
  );
  assert.deepEqual(diffAppliedMicProcessing(null, { echoCancellation: true }), []);
});

const dbToLin = (db: number) => Math.pow(10, db / 20);

test('computeMicMeterReading maps silence, speech, loud, and clipping dBFS accurately', () => {
  const silence = computeMicMeterReading(0, 0);
  assert.equal(silence.percent, 0);
  assert.equal(silence.dbfs, MIC_METER_FLOOR_DBFS);
  assert.equal(silence.zone, 'idle');

  const belowFloor = computeMicMeterReading(dbToLin(-80), dbToLin(-80));
  assert.equal(belowFloor.percent, 0);
  assert.equal(belowFloor.zone, 'idle');

  const quiet = computeMicMeterReading(dbToLin(-30), dbToLin(-24));
  assert.equal(quiet.percent, 50);
  assert.equal(quiet.dbfs, -30);
  assert.equal(quiet.zone, 'good');

  const normal = computeMicMeterReading(dbToLin(-15), dbToLin(-8));
  assert.equal(normal.percent, 75);
  assert.equal(normal.dbfs, -15);
  assert.equal(normal.zone, 'good');

  const loud = computeMicMeterReading(dbToLin(-6), dbToLin(-4));
  assert.equal(loud.percent, 90);
  assert.equal(loud.dbfs, -6);
  assert.equal(loud.zone, 'loud');

  const hotRms = computeMicMeterReading(dbToLin(-1), dbToLin(-1));
  assert.equal(hotRms.percent, 98);
  assert.equal(hotRms.zone, 'clip');

  const zero = computeMicMeterReading(1, 1);
  assert.equal(zero.percent, 100);
  assert.equal(zero.dbfs, 0);
  assert.equal(zero.zone, 'clip');

  // Hot peak >= -2 dBFS triggers clip zone even when RMS is in the normal speech range
  const transientClip = computeMicMeterReading(dbToLin(-18), dbToLin(-1.5));
  assert.equal(transientClip.percent, 70);
  assert.equal(transientClip.zone, 'clip');

  assert.equal(linearAmplitudeToDbfs(Number.NaN), MIC_METER_FLOOR_DBFS);
  assert.equal(dbfsToMeterPercent(-20), 67);
  assert.equal(dbfsToMeterPercent(-12), 80);
});

test('measureFloatTimeDomainLevels and measureByteTimeDomainLevels return raw RMS & peak', () => {
  assert.deepEqual(measureFloatTimeDomainLevels(new Float32Array()), { rms: 0, peak: 0 });
  const fl = measureFloatTimeDomainLevels(new Float32Array([0.5, -0.5, 0.5, -0.5]));
  assert.ok(Math.abs(fl.rms - 0.5) < 1e-6);
  assert.ok(Math.abs(fl.peak - 0.5) < 1e-6);

  assert.deepEqual(measureByteTimeDomainLevels(new Uint8Array()), { rms: 0, peak: 0 });
  const bytes = measureByteTimeDomainLevels(new Uint8Array([128 + 64, 128 - 64]));
  assert.ok(Math.abs(bytes.rms - 0.5) < 1e-6);
  assert.ok(Math.abs(bytes.peak - 0.5) < 1e-6);
});

test('smoothMicMeterDbfs attacks snappily and decays smoothly', () => {
  const attacked = smoothMicMeterDbfs(-60, -15, 16.67);
  assert.ok(attacked > -30 && attacked < -15);

  const decayed = smoothMicMeterDbfs(-15, -60, 100);
  assert.ok(decayed > -25 && decayed < -15);

  // Never overshoots below target
  assert.equal(smoothMicMeterDbfs(-15, -16, 100), -16);
  // Clamps cleanly at floor
  assert.equal(smoothMicMeterDbfs(-60, -90, 16.67), MIC_METER_FLOOR_DBFS);
});

test('formatMicMeterDbfs displays Silent at floor and rounded dB otherwise', () => {
  assert.equal(formatMicMeterDbfs(-60), 'Silent');
  assert.equal(formatMicMeterDbfs(-59.7), 'Silent');
  assert.equal(formatMicMeterDbfs(-14.2), '-14 dB');
  assert.equal(formatMicMeterDbfs(0), '0 dB');
});
