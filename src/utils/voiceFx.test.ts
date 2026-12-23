import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVoiceFxPreset,
  areVoiceFxEqual,
  clampFreqForSampleRate,
  clearVoiceFxClipboardForTests,
  computePopoverTopPosition,
  computeVoiceFxDspParams,
  computeVoiceFxMakeupDb,
  createAnalogPreampCurve,
  DEFAULT_VOICE_FX,
  deleteVoiceFxCustomPreset,
  detectMatchingVoiceFxPreset,
  findMatchingCustomPresetId,
  formatVoiceFxSummaryBadge,
  isNeutralOffVoiceFx,
  loadCustomVoiceFxPresets,
  loadVoiceFxClipboard,
  MAX_VOICE_FX_CUSTOM_PRESET_NAME_CHARS,
  MAX_VOICE_FX_CUSTOM_PRESETS,
  resolveVoiceFx,
  sanitizeVoiceFx,
  sanitizeVoiceFxCustomPresetName,
  sanitizeVoiceFxCustomPresets,
  saveCustomVoiceFxPresets,
  saveVoiceFxClipboard,
  serializePersonaVoiceFxPatch,
  toNullableVoiceFx,
  updateVoiceFxParams,
  upsertVoiceFxCustomPreset,
  VOICE_FX_MAKEUP_MAX_DB,
  VOICE_FX_MAKEUP_MIN_DB,
  VOICE_FX_MAX_ROOM_WET,
  VOICE_FX_PRESETS,
  VOICE_FX_SHAPER_SAMPLES,
} from './voiceFx';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('defaults, legacy backwards compatibility, and sanitization clamp invalid values', () => {
  assert.deepEqual(resolveVoiceFx(null), DEFAULT_VOICE_FX);
  assert.deepEqual(resolveVoiceFx(undefined), DEFAULT_VOICE_FX);
  assert.deepEqual(sanitizeVoiceFx('garbage'), DEFAULT_VOICE_FX);

  // Legacy saved rows missing analog & air MUST safely default both to 0 without losing preset match
  const legacyWarm = sanitizeVoiceFx({
    enabled: true,
    preset: 'warm',
    warmth: 2.5,
    deHarsh: 35,
    presence: 40,
    room: 18,
    micCharacter: 'clean',
  });
  assert.equal(legacyWarm.preset, 'warm');
  assert.equal(legacyWarm.analog, 0);
  assert.equal(legacyWarm.air, 0);
  assert.equal(legacyWarm.warmth, 2.5);
  assert.equal(legacyWarm.deHarsh, 35);

  const clamped = sanitizeVoiceFx({
    enabled: true,
    preset: 'warm',
    warmth: 99,
    analog: 180,
    deHarsh: -25,
    air: -99,
    presence: Number.NaN,
    room: 500,
    micCharacter: 'tube-amp',
  });
  assert.equal(clamped.enabled, true);
  assert.equal(clamped.warmth, 6);
  assert.equal(clamped.analog, 100);
  assert.equal(clamped.deHarsh, 0);
  assert.equal(clamped.air, -6);
  assert.equal(clamped.presence, 0);
  assert.equal(clamped.room, 100);
  assert.equal(clamped.micCharacter, 'clean');
  assert.equal(clamped.preset, 'custom');

  const rounded = sanitizeVoiceFx({
    enabled: true,
    warmth: 2.34,
    analog: 57.6,
    deHarsh: 22.2,
    air: 1.24,
    presence: 32.1,
    room: 11.9,
    micCharacter: 'clean',
  });
  assert.equal(rounded.warmth, 2.5);
  assert.equal(rounded.analog, 58);
  assert.equal(rounded.deHarsh, 22);
  assert.equal(rounded.air, 1);
  assert.equal(rounded.presence, 32);
  assert.equal(rounded.room, 12);
});

test('preset matching, new Studio Tube & Late Night presets, drift, and snap-back work cleanly', () => {
  const warm = applyVoiceFxPreset('warm');
  assert.equal(warm.enabled, true);
  assert.equal(warm.preset, 'warm');

  const tweaked = updateVoiceFxParams(warm, { warmth: 4 });
  assert.equal(tweaked.preset, 'custom');
  assert.equal(tweaked.enabled, true);

  const snappedBack = updateVoiceFxParams(tweaked, { warmth: 2.5 });
  assert.equal(snappedBack.preset, 'warm');
  assert.equal(detectMatchingVoiceFxPreset(snappedBack), 'warm');

  // New built-in Studio Tube preset (tight ~2.5% room wet)
  const tube = applyVoiceFxPreset('tube');
  assert.equal(tube.enabled, true);
  assert.equal(tube.preset, 'tube');
  assert.equal(tube.room, 12);
  assert.ok(tube.analog > 0);
  assert.equal(formatVoiceFxSummaryBadge(tube), 'Studio Tube');
  const tubeDsp = computeVoiceFxDspParams(tube, 48000);
  assert.ok(tubeDsp.roomSendGain > 0.02 && tubeDsp.roomSendGain < 0.03);
  assert.equal(updateVoiceFxParams(tube, { analog: 60 }).preset, 'custom');

  // New built-in Late Night preset (tight ~2.1% room wet, -2.5 dB air roll-off)
  const latenight = applyVoiceFxPreset('latenight');
  assert.equal(latenight.enabled, true);
  assert.equal(latenight.preset, 'latenight');
  assert.equal(latenight.air, -2.5);
  assert.equal(latenight.room, 10);
  assert.equal(formatVoiceFxSummaryBadge(latenight), 'Late Night');
  const lateDsp = computeVoiceFxDspParams(latenight, 48000);
  assert.ok(lateDsp.roomSendGain > 0.018 && lateDsp.roomSendGain < 0.025);
  assert.equal(lateDsp.airShelfDb, -2.5);
  assert.equal(updateVoiceFxParams(latenight, { air: 0 }).preset, 'custom');

  // Dragging analog or air from neutral Off auto-enables FX
  const autoEnabledAnalog = updateVoiceFxParams(DEFAULT_VOICE_FX, { analog: 25 });
  assert.equal(autoEnabledAnalog.enabled, true);
  assert.equal(autoEnabledAnalog.preset, 'custom');
  const autoEnabledAir = updateVoiceFxParams(DEFAULT_VOICE_FX, { air: 1.5 });
  assert.equal(autoEnabledAir.enabled, true);
  assert.equal(autoEnabledAir.preset, 'custom');
});

test('A/B Bypass preserves dialed-in sliders and survives nullable persistence', () => {
  const discord = applyVoiceFxPreset('discord');
  const bypassed = updateVoiceFxParams(discord, { enabled: false });
  assert.equal(bypassed.enabled, false);
  assert.equal(bypassed.preset, 'discord');
  assert.equal(bypassed.presence, discord.presence);
  assert.equal(bypassed.micCharacter, 'broadcast');
  assert.equal(isNeutralOffVoiceFx(bypassed), false);

  const persisted = toNullableVoiceFx(bypassed);
  assert.ok(persisted !== null);
  assert.equal(persisted?.enabled, false);
  assert.equal(persisted?.preset, 'discord');
  assert.equal(formatVoiceFxSummaryBadge(persisted), 'Bypassed · Discord Mic');

  // Toggling Bypass back ON restores exact preset curve
  const reEnabled = updateVoiceFxParams(persisted!, { enabled: true });
  assert.deepEqual(reEnabled, discord);

  // Neutral Off collapses cleanly to null & explicit null patch
  assert.equal(isNeutralOffVoiceFx(DEFAULT_VOICE_FX), true);
  assert.equal(toNullableVoiceFx(DEFAULT_VOICE_FX), null);
  assert.deepEqual(serializePersonaVoiceFxPatch(DEFAULT_VOICE_FX), { voiceFx: null });
  assert.deepEqual(serializePersonaVoiceFxPatch(undefined), { voiceFx: null });
});

test('equality checks handle null, undefined, analog, air, and config differences', () => {
  assert.equal(areVoiceFxEqual(null, undefined), true);
  assert.equal(areVoiceFxEqual(null, DEFAULT_VOICE_FX), true);
  assert.equal(areVoiceFxEqual(VOICE_FX_PRESETS.warm, applyVoiceFxPreset('warm')), true);
  assert.equal(
    areVoiceFxEqual(
      VOICE_FX_PRESETS.warm,
      updateVoiceFxParams(VOICE_FX_PRESETS.warm, { enabled: false })
    ),
    false
  );
  assert.equal(
    areVoiceFxEqual(
      VOICE_FX_PRESETS.warm,
      updateVoiceFxParams(VOICE_FX_PRESETS.warm, { analog: 10 })
    ),
    false
  );
  assert.equal(
    areVoiceFxEqual(
      VOICE_FX_PRESETS.warm,
      updateVoiceFxParams(VOICE_FX_PRESETS.warm, { air: 1 })
    ),
    false
  );
});

test('createAnalogPreampCurve is cached, finite, bounded, DC-zero, monotonic, and subtle', () => {
  const zeroA = createAnalogPreampCurve(0);
  const zeroB = createAnalogPreampCurve(0);
  assert.equal(zeroA, zeroB);
  assert.equal(zeroA.length, VOICE_FX_SHAPER_SAMPLES);

  const midIdx = (VOICE_FX_SHAPER_SAMPLES - 1) / 2;
  assert.equal(zeroA[midIdx], 0);
  for (let i = 0; i < zeroA.length; i += 1) {
    const x = (i * 2) / (zeroA.length - 1) - 1;
    assert.ok(Math.abs(zeroA[i] - x) < 1e-6);
  }

  for (const level of [25, 58, 100]) {
    const curve = createAnalogPreampCurve(level);
    assert.equal(curve, createAnalogPreampCurve(level));
    assert.equal(curve.length, VOICE_FX_SHAPER_SAMPLES);
    assert.equal(curve[midIdx], 0, `analog=${level} must be DC-zero at midpoint`);

    for (let i = 0; i < curve.length; i += 1) {
      assert.ok(Number.isFinite(curve[i]), `analog=${level} non-finite at ${i}`);
      assert.ok(curve[i] >= -1 && curve[i] <= 1, `analog=${level} out of bounds at ${i}`);
      if (i > 0) {
        assert.ok(
          curve[i] > curve[i - 1],
          `analog=${level} must be strictly monotonic at ${i}`
        );
      }
    }
  }

  const maxCurve = createAnalogPreampCurve(100);
  // Subtle saturation at peak, near-unity linear response at quiet speech levels
  const highIdx = Math.round(0.95 * midIdx + midIdx); // x = +0.95
  const quietIdx = Math.round(0.05 * midIdx + midIdx); // x = +0.05
  assert.ok(Math.abs(maxCurve[highIdx]) < 0.95, 'analog=100 should softly compress peaks');
  assert.ok(
    Math.abs(maxCurve[quietIdx] / 0.05 - 1) < 0.12,
    'analog=100 should stay near unity slope for quiet signals'
  );
});

test('DSP math decouples airShelf from deHarsh, clamps Nyquist, and bounds makeup gain', () => {
  assert.ok(clampFreqForSampleRate(11500, 24000) <= 10800);
  assert.equal(clampFreqForSampleRate(11500, 48000), 11500);
  assert.equal(clampFreqForSampleRate(5, 24000), 20);

  const deHarshOnly = computeVoiceFxDspParams(
    {
      enabled: true,
      preset: 'custom',
      warmth: 0,
      analog: 0,
      deHarsh: 100,
      air: 0,
      presence: 0,
      room: 0,
      micCharacter: 'clean',
    },
    24000
  );
  assert.ok(deHarshOnly.deHarshDb < -5);
  assert.equal(deHarshOnly.airShelfHz, 8500);
  assert.equal(deHarshOnly.airShelfDb, 0, 'airShelf must be decoupled from deHarsh');

  const offDsp = computeVoiceFxDspParams(DEFAULT_VOICE_FX, 24000);
  assert.equal(offDsp.dryGain, 1);
  assert.equal(offDsp.wetGain, 0);
  assert.equal(offDsp.roomSendGain, 0);
  assert.equal(offDsp.analogStep, 0);

  const extreme = computeVoiceFxDspParams(
    {
      enabled: true,
      preset: 'custom',
      warmth: 6,
      analog: 100,
      deHarsh: 100,
      air: 6,
      presence: 100,
      room: 100,
      micCharacter: 'headset',
    },
    24000
  );
  assert.equal(extreme.dryGain, 0);
  assert.equal(extreme.wetGain, 1);
  assert.ok(extreme.roomSendGain <= VOICE_FX_MAX_ROOM_WET + 1e-9);
  assert.ok(extreme.charLpfHz <= 10800);
  assert.ok(extreme.airShelfHz <= 10800);
  assert.ok(extreme.makeupDb >= VOICE_FX_MAKEUP_MIN_DB);
  assert.ok(extreme.makeupDb <= VOICE_FX_MAKEUP_MAX_DB);

  // All built-in presets stay well within honest loudness-matched bounds
  for (const preset of Object.values(VOICE_FX_PRESETS)) {
    const makeup = computeVoiceFxMakeupDb(preset);
    assert.ok(makeup >= VOICE_FX_MAKEUP_MIN_DB && makeup <= VOICE_FX_MAKEUP_MAX_DB);
    assert.ok(Math.abs(makeup) <= 2.5);
  }
});

test('custom preset CRUD, sanitization, max limit, bypass highlight, and clipboard work cleanly', () => {
  assert.equal(
    sanitizeVoiceFxCustomPresetName('  Maya   HD 560S  Extra Long Preset Name '),
    'Maya HD 560S Extra Long'.slice(0, MAX_VOICE_FX_CUSTOM_PRESET_NAME_CHARS)
  );
  assert.equal(sanitizeVoiceFxCustomPresetName('   '), '');

  assert.deepEqual(sanitizeVoiceFxCustomPresets('invalid'), []);
  const sanitized = sanitizeVoiceFxCustomPresets([
    { id: 'p1', name: '  Late Cozy ', config: { enabled: false, warmth: 3, air: -2 } },
    { id: '', name: '', config: {} },
    { id: 'p1', name: 'Duplicate ID', config: { warmth: 1 } },
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].name, 'Late Cozy');
  assert.equal(sanitized[0].config.enabled, true, 'saved presets recall enabled');
  assert.notEqual(sanitized[0].id, sanitized[1].id);

  // Upsert, case-insensitive overwrite, and max cap
  let list = upsertVoiceFxCustomPreset([], 'Maya HD 560S', applyVoiceFxPreset('tube')).presets;
  assert.equal(list.length, 1);

  const overwritten = upsertVoiceFxCustomPreset(
    list,
    'maya hd 560s',
    updateVoiceFxParams(applyVoiceFxPreset('tube'), { air: 2 })
  );
  assert.equal(overwritten.presets.length, 1);
  assert.equal(overwritten.saved?.config.air, 2);
  list = overwritten.presets;

  // Match custom preset ignoring `enabled` so Bypass preserves highlight
  const bypassed = updateVoiceFxParams(list[0].config, { enabled: false });
  assert.equal(findMatchingCustomPresetId(list, bypassed), list[0].id);

  for (let i = 2; i <= MAX_VOICE_FX_CUSTOM_PRESETS; i += 1) {
    const res = upsertVoiceFxCustomPreset(list, `Preset ${i}`, applyVoiceFxPreset('warm'));
    assert.equal(res.limitReached, false);
    list = res.presets;
  }
  assert.equal(list.length, MAX_VOICE_FX_CUSTOM_PRESETS);

  const overflow = upsertVoiceFxCustomPreset(list, 'One Too Many', applyVoiceFxPreset('warm'));
  assert.equal(overflow.limitReached, true);
  assert.equal(overflow.saved, null);

  const deleted = deleteVoiceFxCustomPreset(list, list[0].id);
  assert.equal(deleted.length, MAX_VOICE_FX_CUSTOM_PRESETS - 1);

  // Storage round-trip & clipboard fallback
  const mem = createMemoryStorage();
  saveCustomVoiceFxPresets(deleted, mem);
  assert.equal(loadCustomVoiceFxPresets(mem).length, MAX_VOICE_FX_CUSTOM_PRESETS - 1);

  clearVoiceFxClipboardForTests();
  assert.equal(loadVoiceFxClipboard(mem), null);
  saveVoiceFxClipboard(applyVoiceFxPreset('latenight'), mem);
  assert.equal(loadVoiceFxClipboard(mem)?.preset, 'latenight');
  assert.equal(loadVoiceFxClipboard(null)?.preset, 'latenight');
  clearVoiceFxClipboardForTests();
});

test('computePopoverTopPosition opens above when room exists and clamps >= margin on short viewports', () => {
  // Plenty of room above a bottom dock button
  assert.equal(
    computePopoverTopPosition({
      anchorTop: 720,
      anchorBottom: 756,
      popoverHeight: 400,
      viewportHeight: 800,
      margin: 12,
      gap: 10,
    }),
    310
  );

  // Near top of viewport -> opens below anchor
  assert.equal(
    computePopoverTopPosition({
      anchorTop: 40,
      anchorBottom: 76,
      popoverHeight: 300,
      viewportHeight: 800,
      margin: 12,
      gap: 10,
    }),
    86
  );

  // Short landscape viewport where popover is taller than viewport -> stays clamped >= margin (never negative)
  assert.equal(
    computePopoverTopPosition({
      anchorTop: 280,
      anchorBottom: 316,
      popoverHeight: 440,
      viewportHeight: 360,
      margin: 12,
      gap: 10,
    }),
    12
  );
});
