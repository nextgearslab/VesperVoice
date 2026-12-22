export type VoiceFxPresetId = 'off' | 'warm' | 'discord' | 'intimate' | 'headset' | 'custom';
export type VoiceFxSelectablePresetId = Exclude<VoiceFxPresetId, 'custom'>;
export type VoiceFxMicCharacter = 'clean' | 'broadcast' | 'headset';

export interface VoiceFxConfig {
  enabled: boolean;
  preset: VoiceFxPresetId;
  /** Gentle low-mid shelf warmth in dB (-6 to +6). */
  warmth: number;
  /** Sibilance / harshness tame & subtle air smoothing (0 to 100). */
  deHarsh: number;
  /** Smooth vocal compression & close-mic consistency (0 to 100). */
  presence: number;
  /** Subtle procedural small-room early reflection blend (0 to 100, internally capped ~21% wet). */
  room: number;
  /** Mic tonal curve character. */
  micCharacter: VoiceFxMicCharacter;
}

export interface VoiceFxPresetMeta {
  id: VoiceFxSelectablePresetId;
  label: string;
  shortLabel: string;
  description: string;
  config: VoiceFxConfig;
}

export const VOICE_FX_WARMTH_MIN = -6;
export const VOICE_FX_WARMTH_MAX = 6;
export const VOICE_FX_WARMTH_STEP = 0.5;
export const VOICE_FX_PERCENT_MIN = 0;
export const VOICE_FX_PERCENT_MAX = 100;
export const VOICE_FX_MAX_ROOM_WET = 0.21;
export const VOICE_FX_MAKEUP_MIN_DB = -4.0;
export const VOICE_FX_MAKEUP_MAX_DB = 4.5;
export const VOICE_FX_TIME_CONSTANT_SEC = 0.02;

export const VOICE_FX_MIC_CHARACTERS: readonly {
  id: VoiceFxMicCharacter;
  label: string;
  title: string;
}[] = [
  { id: 'clean', label: 'Clean', title: 'Full-range transparent vocal response' },
  { id: 'broadcast', label: 'Broadcast', title: 'Warm close-mic SM7B-style voice curve' },
  { id: 'headset', label: 'Headset', title: 'Authentic Discord gaming headset bandpass (260Hz–6.2kHz)' },
] as const;

export const VOICE_FX_PRESETS: Record<VoiceFxSelectablePresetId, VoiceFxConfig> = {
  off: {
    enabled: false,
    preset: 'off',
    warmth: 0,
    deHarsh: 0,
    presence: 0,
    room: 0,
    micCharacter: 'clean',
  },
  warm: {
    enabled: true,
    preset: 'warm',
    warmth: 2.5,
    deHarsh: 35,
    presence: 40,
    room: 18,
    micCharacter: 'clean',
  },
  discord: {
    enabled: true,
    preset: 'discord',
    warmth: 2,
    deHarsh: 25,
    presence: 65,
    room: 10,
    micCharacter: 'broadcast',
  },
  intimate: {
    enabled: true,
    preset: 'intimate',
    warmth: 3.5,
    deHarsh: 55,
    presence: 35,
    room: 42,
    micCharacter: 'clean',
  },
  headset: {
    enabled: true,
    preset: 'headset',
    warmth: -2,
    deHarsh: 20,
    presence: 75,
    room: 12,
    micCharacter: 'headset',
  },
};

export const VOICE_FX_PRESET_LIST: readonly VoiceFxPresetMeta[] = [
  {
    id: 'off',
    label: 'Off (Natural)',
    shortLabel: 'Off',
    description: 'Raw unmodified PCM voice output',
    config: VOICE_FX_PRESETS.off,
  },
  {
    id: 'warm',
    label: 'Warm Friend',
    shortLabel: 'Warm',
    description: 'Subtle warmth, light de-harsh, gentle compression & whisper of room',
    config: VOICE_FX_PRESETS.warm,
  },
  {
    id: 'discord',
    label: 'Discord Mic',
    shortLabel: 'Discord',
    description: 'Close-miked broadcast/Discord voice call character',
    config: VOICE_FX_PRESETS.discord,
  },
  {
    id: 'intimate',
    label: 'Intimate Room',
    shortLabel: 'Room',
    description: 'Softer top end, warm body & natural close-room air',
    config: VOICE_FX_PRESETS.intimate,
  },
  {
    id: 'headset',
    label: 'Headset Mic',
    shortLabel: 'Headset',
    description: 'Authentic slightly scuffed Discord gaming headset vibe',
    config: VOICE_FX_PRESETS.headset,
  },
] as const;

export const DEFAULT_VOICE_FX: VoiceFxConfig = { ...VOICE_FX_PRESETS.off };

const SELECTABLE_PRESET_IDS: readonly VoiceFxSelectablePresetId[] = [
  'off',
  'warm',
  'discord',
  'intimate',
  'headset',
];

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function roundHalfStep(value: number): number {
  const rounded = Math.round(value * 2) / 2;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function isValidMicCharacter(value: unknown): value is VoiceFxMicCharacter {
  return value === 'clean' || value === 'broadcast' || value === 'headset';
}

function isValidPresetId(value: unknown): value is VoiceFxPresetId {
  return (
    value === 'off' ||
    value === 'warm' ||
    value === 'discord' ||
    value === 'intimate' ||
    value === 'headset' ||
    value === 'custom'
  );
}

/**
 * Matches numeric & character parameters against curated presets.
 * Ignores `enabled` so toggling A/B Bypass off preserves the selected preset identity.
 */
export function detectMatchingVoiceFxPreset(
  params: Pick<VoiceFxConfig, 'warmth' | 'deHarsh' | 'presence' | 'room' | 'micCharacter'>
): VoiceFxPresetId {
  const eps = 0.05;
  for (const id of SELECTABLE_PRESET_IDS) {
    const preset = VOICE_FX_PRESETS[id];
    if (
      Math.abs(params.warmth - preset.warmth) <= eps &&
      Math.abs(params.deHarsh - preset.deHarsh) <= eps &&
      Math.abs(params.presence - preset.presence) <= eps &&
      Math.abs(params.room - preset.room) <= eps &&
      params.micCharacter === preset.micCharacter
    ) {
      return id;
    }
  }
  return 'custom';
}

/**
 * Sanitizes untrusted JSON/input into a valid, clamped `VoiceFxConfig`.
 */
export function sanitizeVoiceFx(raw: unknown): VoiceFxConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_VOICE_FX };
  }
  const obj = raw as Record<string, unknown>;
  const warmth = roundHalfStep(
    clampNumber(obj.warmth, VOICE_FX_WARMTH_MIN, VOICE_FX_WARMTH_MAX, 0)
  );
  const deHarsh = Math.round(
    clampNumber(obj.deHarsh, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, 0)
  );
  const presence = Math.round(
    clampNumber(obj.presence, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, 0)
  );
  const room = Math.round(
    clampNumber(obj.room, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, 0)
  );
  const micCharacter: VoiceFxMicCharacter = isValidMicCharacter(obj.micCharacter)
    ? obj.micCharacter
    : 'clean';

  const matchedPreset = detectMatchingVoiceFxPreset({
    warmth,
    deHarsh,
    presence,
    room,
    micCharacter,
  });

  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : matchedPreset !== 'off';
  // Trust parameter-derived preset so stored configs never lie about sliders vs. preset badge.
  const preset: VoiceFxPresetId = isValidPresetId(obj.preset)
    ? matchedPreset
    : matchedPreset;

  return {
    enabled,
    preset,
    warmth,
    deHarsh,
    presence,
    room,
    micCharacter,
  };
}

/**
 * Resolves any nullable/missing persisted config to a full runtime `VoiceFxConfig`.
 */
export function resolveVoiceFx(raw: unknown): VoiceFxConfig {
  if (raw === null || raw === undefined) {
    return { ...DEFAULT_VOICE_FX };
  }
  return sanitizeVoiceFx(raw);
}

/**
 * True ONLY when the config is completely neutral and off (`Off (Natural)`).
 * Tuned presets/sliders with `enabled: false` (A/B Bypass) return `false` so
 * toggling bypass and saving preserves the user's dialed-in tone.
 */
export function isNeutralOffVoiceFx(fx: VoiceFxConfig | null | undefined): boolean {
  if (!fx) return true;
  return (
    !fx.enabled &&
    fx.preset === 'off' &&
    Math.abs(fx.warmth) <= 0.05 &&
    fx.deHarsh === 0 &&
    fx.presence === 0 &&
    fx.room === 0 &&
    fx.micCharacter === 'clean'
  );
}

/**
 * Normalizes a Voice FX config for nullable persistence (`NULL` = `Off (Natural)`).
 * Preserves tuned configs even when `enabled === false` (bypassed).
 */
export function toNullableVoiceFx(raw: unknown): VoiceFxConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const sanitized = sanitizeVoiceFx(raw);
  return isNeutralOffVoiceFx(sanitized) ? null : sanitized;
}

/**
 * Builds an omission-safe persona update patch where resetting to `Off (Natural)`
 * explicitly serializes `voiceFx: null` (never `undefined`).
 */
export function serializePersonaVoiceFxPatch(
  fx: VoiceFxConfig | null | undefined
): { voiceFx: VoiceFxConfig | null } {
  return { voiceFx: toNullableVoiceFx(fx) };
}

export function applyVoiceFxPreset(presetId: VoiceFxSelectablePresetId): VoiceFxConfig {
  const base = VOICE_FX_PRESETS[presetId] ?? VOICE_FX_PRESETS.off;
  return { ...base };
}

/**
 * Applies a partial parameter update while keeping `preset` honestly synced.
 * - Changing `enabled` ONLY toggles bypass without clearing sliders or preset identity.
 * - Dragging a slider/mic tone from neutral `off` auto-enables FX so the user hears it live.
 */
export function updateVoiceFxParams(
  current: VoiceFxConfig,
  patch: Partial<Omit<VoiceFxConfig, 'preset'>>
): VoiceFxConfig {
  const hasTonePatch =
    patch.warmth !== undefined ||
    patch.deHarsh !== undefined ||
    patch.presence !== undefined ||
    patch.room !== undefined ||
    patch.micCharacter !== undefined;

  const warmth =
    patch.warmth !== undefined
      ? roundHalfStep(clampNumber(patch.warmth, VOICE_FX_WARMTH_MIN, VOICE_FX_WARMTH_MAX, current.warmth))
      : current.warmth;
  const deHarsh =
    patch.deHarsh !== undefined
      ? Math.round(clampNumber(patch.deHarsh, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, current.deHarsh))
      : current.deHarsh;
  const presence =
    patch.presence !== undefined
      ? Math.round(clampNumber(patch.presence, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, current.presence))
      : current.presence;
  const room =
    patch.room !== undefined
      ? Math.round(clampNumber(patch.room, VOICE_FX_PERCENT_MIN, VOICE_FX_PERCENT_MAX, current.room))
      : current.room;
  const micCharacter: VoiceFxMicCharacter =
    patch.micCharacter !== undefined && isValidMicCharacter(patch.micCharacter)
      ? patch.micCharacter
      : current.micCharacter;

  const preset = detectMatchingVoiceFxPreset({
    warmth,
    deHarsh,
    presence,
    room,
    micCharacter,
  });

  let enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
  if (patch.enabled === undefined && hasTonePatch && !current.enabled && preset !== 'off') {
    enabled = true;
  }

  return {
    enabled,
    preset,
    warmth,
    deHarsh,
    presence,
    room,
    micCharacter,
  };
}

export function areVoiceFxEqual(
  a: VoiceFxConfig | null | undefined,
  b: VoiceFxConfig | null | undefined
): boolean {
  const normA = resolveVoiceFx(a);
  const normB = resolveVoiceFx(b);
  return (
    normA.enabled === normB.enabled &&
    normA.preset === normB.preset &&
    Math.abs(normA.warmth - normB.warmth) <= 0.05 &&
    normA.deHarsh === normB.deHarsh &&
    normA.presence === normB.presence &&
    normA.room === normB.room &&
    normA.micCharacter === normB.micCharacter
  );
}

export function getVoiceFxPresetLabel(preset: VoiceFxPresetId): string {
  switch (preset) {
    case 'warm':
      return 'Warm Friend';
    case 'discord':
      return 'Discord Mic';
    case 'intimate':
      return 'Intimate Room';
    case 'headset':
      return 'Headset Mic';
    case 'custom':
      return 'Custom';
    case 'off':
    default:
      return 'Off (Natural)';
  }
}

export function formatVoiceFxSummaryBadge(fx: VoiceFxConfig | null | undefined): string {
  const resolved = resolveVoiceFx(fx);
  if (!resolved.enabled) {
    return resolved.preset === 'off' ? 'Off' : `Bypassed · ${getVoiceFxPresetLabel(resolved.preset)}`;
  }
  return getVoiceFxPresetLabel(resolved.preset);
}

/**
 * Clamps biquad filter frequency strictly below Nyquist so 24 kHz contexts stay rock-solid.
 */
export function clampFreqForSampleRate(hz: number, sampleRate: number): number {
  const safeRate =
    Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 24_000;
  const maxHz = safeRate * 0.45;
  return Math.max(20, Math.min(hz, maxHz));
}

export interface VoiceFxDspParams {
  dryGain: number;
  wetGain: number;
  subHpfHz: number;
  warmthHz: number;
  warmthDb: number;
  deHarshHz: number;
  deHarshQ: number;
  deHarshDb: number;
  airShelfHz: number;
  airShelfDb: number;
  charHpfHz: number;
  charMidHz: number;
  charMidQ: number;
  charMidDb: number;
  charLpfHz: number;
  compThresholdDb: number;
  compKneeDb: number;
  compRatio: number;
  compAttackSec: number;
  compReleaseSec: number;
  makeupDb: number;
  makeupGain: number;
  roomSendGain: number;
  roomDampLpfHz: number;
}

/**
 * Pure loudness-matched makeup gain calculation (dB) so A/B Bypass compares timbre,
 * not artificial "+3 dB louder sounds better" bias.
 */
export function computeVoiceFxMakeupDb(fx: VoiceFxConfig): number {
  const p = fx.presence / 100;
  const threshold = -8 - p * 16;
  const ratio = 1 + p * 2.5;
  // Estimate gain reduction against typical -14 dBFS spoken dialogue RMS
  const speechRefDb = -14;
  const overDb = Math.max(0, speechRefDb - threshold);
  const estGainReductionDb = overDb * (1 - 1 / ratio);
  const compMakeupDb = estGainReductionDb * 0.65;

  // Offset perceived EQ loudness shifts
  const warmthCompDb = -fx.warmth * 0.22;
  const deHarshCompDb = (fx.deHarsh / 100) * 1.1;
  const charCompDb =
    fx.micCharacter === 'headset' ? -0.9 : fx.micCharacter === 'broadcast' ? -0.4 : 0;

  const total = compMakeupDb + warmthCompDb + deHarshCompDb + charCompDb;
  return Math.max(VOICE_FX_MAKEUP_MIN_DB, Math.min(VOICE_FX_MAKEUP_MAX_DB, total));
}

/**
 * Computes exact Web Audio node parameter targets for a given `VoiceFxConfig` and `sampleRate`.
 */
export function computeVoiceFxDspParams(
  rawFx: VoiceFxConfig,
  sampleRate: number
): VoiceFxDspParams {
  const fx = sanitizeVoiceFx(rawFx);
  const p = fx.presence / 100;
  const d = fx.deHarsh / 100;
  const r = fx.room / 100;

  let charHpfRaw = 20;
  let charMidRaw = 1000;
  let charMidQ = 1.0;
  let charMidDb = 0;
  let charLpfRaw = 11500;

  if (fx.micCharacter === 'broadcast') {
    charHpfRaw = 80;
    charMidRaw = 210;
    charMidQ = 0.85;
    charMidDb = 2.2;
    charLpfRaw = 9600;
  } else if (fx.micCharacter === 'headset') {
    charHpfRaw = 260;
    charMidRaw = 1900;
    charMidQ = 1.15;
    charMidDb = 3.5;
    charLpfRaw = 6200;
  }

  const makeupDb = computeVoiceFxMakeupDb(fx);
  const makeupGain = Math.pow(10, makeupDb / 20);

  return {
    // Linear dry/wet avoids the +3 dB coherent-signal bump during the 20ms bypass crossfade.
    dryGain: fx.enabled ? 0 : 1,
    wetGain: fx.enabled ? 1 : 0,
    subHpfHz: clampFreqForSampleRate(65, sampleRate),
    warmthHz: clampFreqForSampleRate(195, sampleRate),
    warmthDb: fx.warmth,
    deHarshHz: clampFreqForSampleRate(4100, sampleRate),
    deHarshQ: 1.6,
    deHarshDb: -d * 6.5,
    airShelfHz: clampFreqForSampleRate(7800, sampleRate),
    airShelfDb: -d * 4.5,
    charHpfHz: clampFreqForSampleRate(charHpfRaw, sampleRate),
    charMidHz: clampFreqForSampleRate(charMidRaw, sampleRate),
    charMidQ,
    charMidDb,
    charLpfHz: clampFreqForSampleRate(charLpfRaw, sampleRate),
    compThresholdDb: -8 - p * 16,
    compKneeDb: 24 - p * 8,
    compRatio: 1 + p * 2.5,
    compAttackSec: 0.008,
    compReleaseSec: 0.14 + (1 - p) * 0.04,
    makeupDb,
    makeupGain,
    // Keep convolver send at 0 while bypassed so no stale tail leaks on re-enable.
    roomSendGain: fx.enabled ? r * VOICE_FX_MAX_ROOM_WET : 0,
    roomDampLpfHz: clampFreqForSampleRate(3400, sampleRate),
  };
}
