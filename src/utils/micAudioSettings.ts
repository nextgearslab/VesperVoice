/**
 * Single-source, per-browser microphone processing settings (WebRTC `echoCancellation`,
 * `noiseSuppression`, `autoGainControl`).
 *
 * Persisted strictly in this browser's `localStorage` (right alongside the selected mic
 * device) and NEVER synced to the server/DB, so a desktop headphone + studio mic setup can
 * run fully raw while a phone speakerphone PWA keeps the browser defaults.
 *
 * Pure + DB-free + DOM-free (storage is injectable) so it runs under plain Node tests.
 */

export interface MicProcessingSettings {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export type MicProcessingKey = keyof MicProcessingSettings;

export const MIC_PROCESSING_KEYS: readonly MicProcessingKey[] = [
  'echoCancellation',
  'noiseSuppression',
  'autoGainControl',
];

export const MIC_PROCESSING_SHORT_LABELS: Readonly<Record<MicProcessingKey, string>> = {
  echoCancellation: 'EC',
  noiseSuppression: 'NS',
  autoGainControl: 'AGC',
};

export const MIC_PROCESSING_STORAGE_KEY = 'vesper_mic_processing_v1';

export const DEFAULT_MIC_PROCESSING_SETTINGS: Readonly<MicProcessingSettings> = Object.freeze({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
});

export const RAW_MIC_PROCESSING_SETTINGS: Readonly<MicProcessingSettings> = Object.freeze({
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
});

/** Minimal `Storage`-compatible surface so tests can inject an in-memory store. */
export interface MicSettingsStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Subset of `MediaTrackSettings` relevant to mic processing transparency. */
export interface AppliedMicTrackSettings {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  sampleRate?: number;
  channelCount?: number;
  deviceId?: string;
}

/** What a live capture path requested vs. what the browser actually applied. */
export interface ActiveMicCaptureSnapshot {
  requested: MicProcessingSettings;
  applied: AppliedMicTrackSettings;
}

export function isRawMicProcessing(settings: MicProcessingSettings | null | undefined): boolean {
  const s = sanitizeMicProcessingSettings(settings);
  return !s.echoCancellation && !s.noiseSuppression && !s.autoGainControl;
}

export function isDefaultMicProcessing(settings: MicProcessingSettings | null | undefined): boolean {
  const s = sanitizeMicProcessingSettings(settings);
  return s.echoCancellation && s.noiseSuppression && s.autoGainControl;
}

export function micProcessingEquals(
  a: MicProcessingSettings | null | undefined,
  b: MicProcessingSettings | null | undefined
): boolean {
  const left = sanitizeMicProcessingSettings(a);
  const right = sanitizeMicProcessingSettings(b);
  return MIC_PROCESSING_KEYS.every((key) => left[key] === right[key]);
}

/**
 * Coerces any unknown value into a complete `MicProcessingSettings` object.
 * Missing / non-boolean fields fall back to the browser defaults (`true`).
 */
export function sanitizeMicProcessingSettings(raw: unknown): MicProcessingSettings {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pick = (key: MicProcessingKey): boolean =>
    typeof source[key] === 'boolean'
      ? (source[key] as boolean)
      : DEFAULT_MIC_PROCESSING_SETTINGS[key];
  return {
    echoCancellation: pick('echoCancellation'),
    noiseSuppression: pick('noiseSuppression'),
    autoGainControl: pick('autoGainControl'),
  };
}

function resolveDefaultStorage(): MicSettingsStorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: MicSettingsStorageLike }).localStorage;
    return candidate && typeof candidate.getItem === 'function' ? candidate : null;
  } catch {
    return null;
  }
}

/** Loads this browser's saved mic processing settings (defaults when missing/corrupt/unavailable). */
export function loadMicProcessingSettings(
  storage: MicSettingsStorageLike | null = resolveDefaultStorage()
): MicProcessingSettings {
  if (!storage) return { ...DEFAULT_MIC_PROCESSING_SETTINGS };
  try {
    const raw = storage.getItem(MIC_PROCESSING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MIC_PROCESSING_SETTINGS };
    return sanitizeMicProcessingSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MIC_PROCESSING_SETTINGS };
  }
}

/** Saves mic processing settings to this browser only. Returns the sanitized settings. */
export function saveMicProcessingSettings(
  settings: MicProcessingSettings,
  storage: MicSettingsStorageLike | null = resolveDefaultStorage()
): MicProcessingSettings {
  const sanitized = sanitizeMicProcessingSettings(settings);
  if (!storage) return sanitized;
  try {
    storage.setItem(MIC_PROCESSING_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Quota / private mode — keep in-memory value only
  }
  return sanitized;
}

export interface BuildMicAudioConstraintsOptions {
  /** Preferred input device. Empty / `'default'` means system default (no deviceId). */
  deviceId?: string | null;
  /** Use `{ exact }` instead of the default `{ ideal }` device binding. */
  exactDevice?: boolean;
  /** Extra constraints merged in (cannot override or omit the 3 processing booleans). */
  extra?: MediaTrackConstraints;
}

/**
 * Builds clean `getUserMedia` audio constraints. The 3 processing booleans are ALWAYS
 * explicit (`true` or `false`) — including device-fallback retries that drop `deviceId` —
 * so the browser never silently falls back to its default voice-gating chain.
 */
export function buildMicAudioConstraints(
  settings: MicProcessingSettings | null | undefined,
  options: BuildMicAudioConstraintsOptions = {}
): MediaTrackConstraints {
  const s = sanitizeMicProcessingSettings(settings);
  const constraints: MediaTrackConstraints = {
    channelCount: 1,
    ...(options.extra ?? {}),
    echoCancellation: s.echoCancellation,
    noiseSuppression: s.noiseSuppression,
    autoGainControl: s.autoGainControl,
  };
  delete constraints.deviceId;

  const trimmed = typeof options.deviceId === 'string' ? options.deviceId.trim() : '';
  if (trimmed.length > 0 && trimmed !== 'default') {
    constraints.deviceId = options.exactDevice ? { exact: trimmed } : { ideal: trimmed };
  }
  return constraints;
}

/** Safely extracts the processing-relevant subset of `MediaStreamTrack.getSettings()`. */
export function snapshotMicTrackSettings(trackSettings: unknown): AppliedMicTrackSettings {
  const out: AppliedMicTrackSettings = {};
  if (!trackSettings || typeof trackSettings !== 'object') return out;
  const src = trackSettings as Record<string, unknown>;
  for (const key of MIC_PROCESSING_KEYS) {
    if (typeof src[key] === 'boolean') out[key] = src[key] as boolean;
  }
  if (typeof src.sampleRate === 'number' && Number.isFinite(src.sampleRate) && src.sampleRate > 0) {
    out.sampleRate = src.sampleRate;
  }
  if (
    typeof src.channelCount === 'number' &&
    Number.isFinite(src.channelCount) &&
    src.channelCount > 0
  ) {
    out.channelCount = src.channelCount;
  }
  if (typeof src.deviceId === 'string' && src.deviceId.trim()) {
    out.deviceId = src.deviceId.trim();
  }
  return out;
}

/** Reads `track.getSettings()` defensively (returns `{}` when unsupported). */
export function readMicTrackSettings(
  track: { getSettings?: () => unknown } | null | undefined
): AppliedMicTrackSettings {
  if (!track || typeof track.getSettings !== 'function') return {};
  try {
    return snapshotMicTrackSettings(track.getSettings());
  } catch {
    return {};
  }
}

/** Keys where the browser reported a value different from what was requested. */
export function diffAppliedMicProcessing(
  requested: MicProcessingSettings | null | undefined,
  applied: AppliedMicTrackSettings | null | undefined
): MicProcessingKey[] {
  if (!requested || !applied) return [];
  const req = sanitizeMicProcessingSettings(requested);
  return MIC_PROCESSING_KEYS.filter(
    (key) => typeof applied[key] === 'boolean' && applied[key] !== req[key]
  );
}

export function formatMicSampleRate(sampleRate: number | undefined): string | null {
  if (typeof sampleRate !== 'number' || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }
  const khz = Math.round(sampleRate / 100) / 10;
  return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)}kHz`;
}

function presetLabel(values: Array<boolean | undefined>): string | null {
  if (values.some((v) => typeof v !== 'boolean')) return null;
  if (values.every((v) => v === false)) return 'Raw';
  if (values.every((v) => v === true)) return 'Default';
  return 'Custom';
}

/** Concise requested-settings label, e.g. `Raw · EC off · NS off · AGC off`. */
export function formatMicProcessingSummary(settings: MicProcessingSettings | null | undefined): string {
  const s = sanitizeMicProcessingSettings(settings);
  const parts = MIC_PROCESSING_KEYS.map(
    (key) => `${MIC_PROCESSING_SHORT_LABELS[key]} ${s[key] ? 'on' : 'off'}`
  );
  const preset = presetLabel(MIC_PROCESSING_KEYS.map((key) => s[key]));
  return [preset, ...parts].filter(Boolean).join(' · ');
}

/**
 * Honest readout of what the browser ACTUALLY applied (from `track.getSettings()`),
 * e.g. `Raw · EC off · NS off · AGC off · 48kHz`. Unreported values show as `?`.
 * When `requested` is passed, overrides are flagged, e.g. `· Browser kept EC on`.
 */
export function summarizeAppliedMicTrackSettings(
  trackSettings: AppliedMicTrackSettings | MediaTrackSettings | null | undefined,
  requested?: MicProcessingSettings | null
): string {
  const applied = snapshotMicTrackSettings(trackSettings);
  const parts: string[] = [];
  const preset = presetLabel(MIC_PROCESSING_KEYS.map((key) => applied[key]));
  if (preset) parts.push(preset);
  for (const key of MIC_PROCESSING_KEYS) {
    const value = applied[key];
    parts.push(
      `${MIC_PROCESSING_SHORT_LABELS[key]} ${value === true ? 'on' : value === false ? 'off' : '?'}`
    );
  }
  const rate = formatMicSampleRate(applied.sampleRate);
  if (rate) parts.push(rate);

  if (requested) {
    const req = sanitizeMicProcessingSettings(requested);
    for (const key of diffAppliedMicProcessing(req, applied)) {
      parts.push(
        req[key]
          ? `Browser forced ${MIC_PROCESSING_SHORT_LABELS[key]} off`
          : `Browser kept ${MIC_PROCESSING_SHORT_LABELS[key]} on`
      );
    }
  }
  return parts.join(' · ');
}

export type MicMeterZone = 'idle' | 'good' | 'loud' | 'clip';

export interface MicMeterSample {
  /** Raw linear RMS amplitude in `[0, 1]`. */
  rms: number;
  /** Raw linear absolute peak amplitude in `[0, 1]`. */
  peak: number;
}

export interface MicMeterReading {
  /** Perceptual dBFS meter fill in `[0, 100]` (`-60 dBFS` -> `0%`, `0 dBFS` -> `100%`). */
  percent: number;
  /** RMS level in dBFS clamped to `[-60, 0]`. */
  dbfs: number;
  /** Peak level in dBFS clamped to `[-60, 0]`. */
  peakDbfs: number;
  /** Color zone matching DAW / voice loudness expectations. */
  zone: MicMeterZone;
}

export const MIC_METER_FLOOR_DBFS = -60;
export const MIC_METER_LOUD_PERCENT = 78;
export const MIC_METER_CLIP_PERCENT = 92;
export const MIC_METER_CLIP_PEAK_DBFS = -2;
export const MIC_METER_ATTACK_FACTOR = 0.72;
export const MIC_METER_DECAY_DB_PER_SEC = 42;

export function linearAmplitudeToDbfs(
  amplitude: number,
  floorDbfs: number = MIC_METER_FLOOR_DBFS
): number {
  if (!Number.isFinite(amplitude) || amplitude <= 0) return floorDbfs;
  const db = 20 * Math.log10(amplitude);
  if (!Number.isFinite(db)) return floorDbfs;
  return Math.max(floorDbfs, Math.min(0, db));
}

export function dbfsToMeterPercent(
  dbfs: number,
  floorDbfs: number = MIC_METER_FLOOR_DBFS
): number {
  if (!Number.isFinite(dbfs) || dbfs <= floorDbfs) return 0;
  if (dbfs >= 0) return 100;
  const span = Math.abs(floorDbfs);
  if (span <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((dbfs - floorDbfs) / span) * 100)));
}

/**
 * Converts raw linear RMS (and optional peak) amplitude into a perceptual dBFS meter
 * reading clamped at `-60 dBFS` (`0%`) to `0 dBFS` (`100%`).
 * - `-30 dBFS` ≈ `50%` (quiet speech)
 * - `-20` to `-12 dBFS` ≈ `67%–80%` (normal clear speech)
 * - `-6` to `-1 dBFS` ≈ `90%–98%` (hot / clipping)
 */
export function computeMicMeterReading(rms: number, peak?: number): MicMeterReading {
  const safeRms = Number.isFinite(rms) && rms > 0 ? Math.min(1, rms) : 0;
  const safePeak =
    typeof peak === 'number' && Number.isFinite(peak) && peak > 0
      ? Math.min(1, peak)
      : safeRms;

  const dbfs = linearAmplitudeToDbfs(safeRms);
  const peakDbfs = linearAmplitudeToDbfs(Math.max(safeRms, safePeak));
  const percent = dbfsToMeterPercent(dbfs);

  let zone: MicMeterZone = 'idle';
  if (percent >= MIC_METER_CLIP_PERCENT || peakDbfs >= MIC_METER_CLIP_PEAK_DBFS) {
    zone = 'clip';
  } else if (percent >= MIC_METER_LOUD_PERCENT) {
    zone = 'loud';
  } else if (percent > 0) {
    zone = 'good';
  }

  return {
    percent,
    dbfs: Math.round(dbfs * 10) / 10,
    peakDbfs: Math.round(peakDbfs * 10) / 10,
    zone,
  };
}

/** Computes raw linear RMS and peak amplitude from normalized float time-domain samples. */
export function measureFloatTimeDomainLevels(samples: Float32Array): MicMeterSample {
  if (samples.length === 0) return { rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    sumSq += s * s;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
  }
  return {
    rms: Math.min(1, Math.sqrt(sumSq / samples.length)),
    peak: Math.min(1, peak),
  };
}

/** Computes raw linear RMS and peak amplitude from unsigned byte time-domain samples. */
export function measureByteTimeDomainLevels(samples: Uint8Array): MicMeterSample {
  if (samples.length === 0) return { rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = (samples[i] - 128) / 128;
    sumSq += s * s;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
  }
  return {
    rms: Math.min(1, Math.sqrt(sumSq / samples.length)),
    peak: Math.min(1, peak),
  };
}

/**
 * Applies snappy attack and smooth DAW-style decay in dBFS space so the meter stays
 * responsive on 60Hz desktop and 120Hz mobile displays alike.
 */
export function smoothMicMeterDbfs(
  previousDbfs: number,
  targetDbfs: number,
  dtMs: number
): number {
  const prev = Number.isFinite(previousDbfs)
    ? Math.max(MIC_METER_FLOOR_DBFS, Math.min(0, previousDbfs))
    : MIC_METER_FLOOR_DBFS;
  const target = Number.isFinite(targetDbfs)
    ? Math.max(MIC_METER_FLOOR_DBFS, Math.min(0, targetDbfs))
    : MIC_METER_FLOOR_DBFS;
  if (target >= prev) {
    return prev + (target - prev) * MIC_METER_ATTACK_FACTOR;
  }
  const safeDt = Number.isFinite(dtMs) && dtMs > 0 ? Math.min(100, dtMs) : 16.67;
  const maxDropDb = (MIC_METER_DECAY_DB_PER_SEC * safeDt) / 1000;
  return Math.max(target, prev - maxDropDb);
}

/** Compact calm readout for the meter row, e.g. `-14 dB` or `Silent`. */
export function formatMicMeterDbfs(dbfs: number): string {
  if (!Number.isFinite(dbfs) || dbfs <= MIC_METER_FLOOR_DBFS + 0.5) {
    return 'Silent';
  }
  return `${Math.round(Math.min(0, dbfs))} dB`;
}
