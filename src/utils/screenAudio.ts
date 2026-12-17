export const DEFAULT_SCREEN_AUDIO_VOLUME = 0.45;

export interface ExtendedDisplayAudioConstraints extends MediaTrackConstraints {
  /** Chromium display-capture constraint that filters out Vesper's own tab audio playback. */
  restrictOwnAudio?: boolean;
}

export interface ExtendedDisplayMediaStreamOptions extends DisplayMediaStreamOptions {
  /** Chromium display-capture hint to include system audio checkbox in the screen picker. */
  systemAudio?: 'include' | 'exclude';
  audio?: boolean | ExtendedDisplayAudioConstraints;
}

export interface DesktopScreenAudioEnv {
  hasGetDisplayMedia?: boolean;
  userAgent?: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  coarsePointer?: boolean;
}

export type ScreenAudioStatus = 'off' | 'active' | 'muted' | 'no_audio_shared';

export interface ScreenAudioGainInput {
  hasAudioTrack: boolean;
  isMuted: boolean;
  volume: number;
}

export interface DeriveScreenAudioStatusInput {
  requestedAudio: boolean;
  hasAudioTrack: boolean;
  isMuted: boolean;
  volume: number;
}

export interface AudioCaptureTransmissionState {
  isMicMuted: boolean;
  hasScreenAudioTrack: boolean;
  isScreenAudioMuted: boolean;
  screenAudioVolume: number;
}

const MOBILE_UA_PATTERN = /android|iphone|ipad|ipod|mobile|tablet|blackberry|iemobile|opera mini/i;

/**
 * Clamps screen audio volume cleanly to [0, 1] with 2-decimal precision,
 * defaulting to a balanced 45% (0.45) so music/beats do not drown out speech.
 */
export function clampScreenAudioVolume(
  value: unknown,
  fallback: number = DEFAULT_SCREEN_AUDIO_VOLUME
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.max(0, Math.min(1, Math.round(fallback * 100) / 100))
      : DEFAULT_SCREEN_AUDIO_VOLUME;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return safeFallback;
  }
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

/**
 * Builds typed getDisplayMedia constraints for Watch Screen.
 * - When `includeScreenAudio` is false: preserves 100% existing video-only behavior (`audio: false`).
 * - When `includeScreenAudio` is true: requests system/tab audio with `restrictOwnAudio: true`
 *   and echoCancellation/noiseSuppression/autoGainControl disabled so music/beats stay clean
 *   and Vesper's own AI voice playback is filtered out by Chrome.
 */
export function buildDisplayMediaOptions(
  includeScreenAudio: boolean
): ExtendedDisplayMediaStreamOptions {
  const video: MediaTrackConstraints = {
    frameRate: { ideal: 1, max: 5 },
  };

  if (!includeScreenAudio) {
    return {
      video,
      audio: false,
    };
  }

  return {
    video,
    audio: {
      restrictOwnAudio: true,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    systemAudio: 'include',
  };
}

/**
 * Minimal fallback getDisplayMedia options used only if a browser throws TypeError or
 * OverconstrainedError on Chromium-specific display audio properties.
 */
export function buildFallbackDisplayMediaOptions(): DisplayMediaStreamOptions {
  return {
    video: { frameRate: { ideal: 1, max: 5 } },
    audio: true,
  };
}

/**
 * Detects whether the current device/browser supports desktop screen-share audio capture.
 * Allows desktop browsers and installed desktop PWAs; hides/disables gracefully on mobile devices
 * or environments lacking `navigator.mediaDevices.getDisplayMedia`.
 */
export function isDesktopScreenAudioSupported(env?: DesktopScreenAudioEnv): boolean {
  const resolved: DesktopScreenAudioEnv =
    env ??
    (typeof window !== 'undefined' && typeof navigator !== 'undefined'
      ? {
          hasGetDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
          userAgent: navigator.userAgent ?? '',
          maxTouchPoints: navigator.maxTouchPoints ?? 0,
          viewportWidth: window.innerWidth,
          coarsePointer:
            typeof window.matchMedia === 'function'
              ? window.matchMedia('(pointer: coarse)').matches
              : false,
        }
      : { hasGetDisplayMedia: false });

  if (!resolved.hasGetDisplayMedia) {
    return false;
  }

  const ua = resolved.userAgent ?? '';
  const width = resolved.viewportWidth ?? 1280;
  const touchPoints = resolved.maxTouchPoints ?? 0;

  if (
    MOBILE_UA_PATTERN.test(ua) ||
    (resolved.coarsePointer && width <= 900) ||
    (touchPoints > 1 && width <= 768)
  ) {
    return false;
  }

  return true;
}

/**
 * Resolves the effective linear Web Audio gain [0, 1] for the screen audio mixer branch.
 */
export function resolveEffectiveScreenAudioGain(input: ScreenAudioGainInput): number {
  if (!input.hasAudioTrack || input.isMuted) {
    return 0;
  }
  return clampScreenAudioVolume(input.volume, DEFAULT_SCREEN_AUDIO_VOLUME);
}

/**
 * Returns true if the screen audio branch is currently contributing non-zero audio
 * to the mixed outgoing 16kHz PCM stream.
 */
export function isScreenAudioContributing(
  state: Omit<AudioCaptureTransmissionState, 'isMicMuted'>
): boolean {
  return (
    state.hasScreenAudioTrack &&
    !state.isScreenAudioMuted &&
    clampScreenAudioVolume(state.screenAudioVolume, DEFAULT_SCREEN_AUDIO_VOLUME) > 0
  );
}

/**
 * Returns true if ANY outgoing audio source (either the user's mic or active screen audio)
 * is currently live and should be transmitted to Gemini Live / Duplex 1.
 */
export function isAnyOutgoingAudioActive(state: AudioCaptureTransmissionState): boolean {
  return !state.isMicMuted || isScreenAudioContributing(state);
}

/**
 * Flush-on-Mute safety guard: returns true ONLY on the active -> silent transition
 * when BOTH the microphone and any active screen audio have just become muted/zeroed/stopped.
 * Preserves 100% existing Live 1 `audioStreamEnd: true` and Duplex 1 `input.audio.stop`
 * behavior when screen audio is OFF.
 */
export function shouldFlushAudioStreamEnd(
  prev: AudioCaptureTransmissionState,
  next: AudioCaptureTransmissionState
): boolean {
  return isAnyOutgoingAudioActive(prev) && !isAnyOutgoingAudioActive(next);
}

/**
 * Derives the user-facing Screen Audio status for What It Sees and TelemetryStrip.
 */
export function deriveScreenAudioStatus(input: DeriveScreenAudioStatusInput): ScreenAudioStatus {
  if (input.hasAudioTrack) {
    const effectiveGain = resolveEffectiveScreenAudioGain({
      hasAudioTrack: true,
      isMuted: input.isMuted,
      volume: input.volume,
    });
    return effectiveGain > 0 ? 'active' : 'muted';
  }
  return input.requestedAudio ? 'no_audio_shared' : 'off';
}
