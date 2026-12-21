export const MUTE_KEEPALIVE_INTERVAL_MS = 20_000;
export const MUTE_KEEPALIVE_PULSE_MS = 200;
export const MUTE_KEEPALIVE_SAMPLE_RATE = 16_000;
export const MUTE_KEEPALIVE_MAX_DURATION_MS = 60 * 60 * 1000;

let cachedDefaultSilentPcmBase64: string | null = null;

function encodeZeroBytesToBase64(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof btoa === 'function') {
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

/**
 * Generates a pure-zero 16-bit signed linear PCM silence burst encoded as base64.
 * Defaults to 200ms at 16kHz (3,200 samples = 6,400 zero bytes).
 */
export function createSilentPcm16Base64(
  durationMs = MUTE_KEEPALIVE_PULSE_MS,
  sampleRate = MUTE_KEEPALIVE_SAMPLE_RATE
): string {
  const safeDurationMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs
      : MUTE_KEEPALIVE_PULSE_MS;
  const safeSampleRate =
    typeof sampleRate === 'number' && Number.isFinite(sampleRate) && sampleRate > 0
      ? sampleRate
      : MUTE_KEEPALIVE_SAMPLE_RATE;
  const sampleCount = Math.max(1, Math.round((safeSampleRate * safeDurationMs) / 1000));
  return encodeZeroBytesToBase64(sampleCount * 2);
}

/**
 * Returns the cached default 200ms @ 16kHz pure-zero PCM16 base64 keepalive pulse.
 */
export function getDefaultMuteKeepalivePcmBase64(): string {
  if (cachedDefaultSilentPcmBase64 === null) {
    cachedDefaultSilentPcmBase64 = createSilentPcm16Base64(
      MUTE_KEEPALIVE_PULSE_MS,
      MUTE_KEEPALIVE_SAMPLE_RATE
    );
  }
  return cachedDefaultSilentPcmBase64;
}

export interface MuteKeepaliveEvaluationInput {
  enabled: boolean;
  isConnected: boolean;
  isMuted: boolean;
  mutedSinceMs: number | null;
  nowMs: number;
  maxDurationMs?: number;
}

export interface MuteKeepaliveEvaluation {
  shouldSend: boolean;
  capReached: boolean;
  elapsedMutedMs: number;
}

/**
 * Pure decision helper for Live 1 anti-AFK mute keepalive pulses.
 * Never sends when disabled, disconnected, unmuted, or past the 60-minute continuous-mute cap.
 */
export function shouldSendMuteKeepalivePulse(
  input: MuteKeepaliveEvaluationInput
): MuteKeepaliveEvaluation {
  const maxDurationMs =
    typeof input.maxDurationMs === 'number' &&
    Number.isFinite(input.maxDurationMs) &&
    input.maxDurationMs > 0
      ? input.maxDurationMs
      : MUTE_KEEPALIVE_MAX_DURATION_MS;

  if (!input.enabled || !input.isConnected || !input.isMuted) {
    return {
      shouldSend: false,
      capReached: false,
      elapsedMutedMs: 0,
    };
  }

  if (
    input.mutedSinceMs === null ||
    !Number.isFinite(input.mutedSinceMs) ||
    !Number.isFinite(input.nowMs)
  ) {
    return {
      shouldSend: true,
      capReached: false,
      elapsedMutedMs: 0,
    };
  }

  const elapsedMutedMs = Math.max(0, input.nowMs - input.mutedSinceMs);
  if (elapsedMutedMs >= maxDurationMs) {
    return {
      shouldSend: false,
      capReached: true,
      elapsedMutedMs,
    };
  }

  return {
    shouldSend: true,
    capReached: false,
    elapsedMutedMs,
  };
}
