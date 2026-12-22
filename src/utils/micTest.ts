/**
 * Pure, DOM-free helpers for the client-side Mic Test (Record & Playback) widget
 * inside Settings -> Voice & Audio.
 */
export { computeRmsLevel } from './audioCodec.ts';

/** Hard cap for a single Mic Test recording clip (10 seconds). */
export const MIC_TEST_MAX_DURATION_MS = 10_000;

/** Ordered MIME type preferences for desktop Chrome, Android PWA, and Safari fallbacks. */
export const MIC_TEST_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const;

/**
 * Picks the best supported MediaRecorder MIME type in priority order.
 * Returns `''` when none match (or `isTypeSupported` is unavailable/throws)
 * so `new MediaRecorder(stream)` falls back to the browser's default format.
 */
export function pickSupportedRecorderMimeType(
  isTypeSupported?: ((mimeType: string) => boolean) | null
): string {
  const checker =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : typeof MediaRecorder !== 'undefined' &&
          typeof MediaRecorder.isTypeSupported === 'function'
        ? (mime: string) => MediaRecorder.isTypeSupported(mime)
        : null;

  if (!checker) {
    return '';
  }

  for (const candidate of MIC_TEST_MIME_CANDIDATES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore browser-specific errors from isTypeSupported
    }
  }

  return '';
}

/**
 * Formats a Mic Test duration in milliseconds as `0:00` through `0:10`,
 * clamped to `[0, maxMs]`.
 */
export function formatMicTestDuration(
  elapsedMs: number,
  maxMs: number = MIC_TEST_MAX_DURATION_MS
): string {
  const safeMax = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : MIC_TEST_MAX_DURATION_MS;
  const clamped = Number.isFinite(elapsedMs)
    ? Math.max(0, Math.min(safeMax, elapsedMs))
    : 0;
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export type MicTestPhase = 'idle' | 'live' | 'recording' | 'playback';

export interface MicTestMuteState {
  phase: MicTestPhase;
  /** True only when this mic test session transitioned the active call from unmuted -> muted. */
  didAutoMute: boolean;
  /** True when the call was already muted before the mic test started. */
  wasAlreadyMuted: boolean;
}

export type MicTestMuteEvent =
  | {
      type: 'start';
      phase: Exclude<MicTestPhase, 'idle'>;
      isCallActive: boolean;
      isCallMuted: boolean;
    }
  | { type: 'stop'; isCallActive: boolean }
  | { type: 'call_ended' };

export interface MicTestMuteTransition {
  nextState: MicTestMuteState;
  /** Desired call mute change: true = mute call, false = restore unmute, null = no change. */
  callMuteAction: boolean | null;
}

export function createInitialMicTestMuteState(): MicTestMuteState {
  return {
    phase: 'idle',
    didAutoMute: false,
    wasAlreadyMuted: false,
  };
}

/**
 * Pure state machine for Discord-style mid-call mic test auto-muting.
 *
 * Invariants:
 * - Only auto-mutes when transitioning from `idle` -> active test while a call is active and unmuted.
 * - Switching between `live` <-> `recording` <-> `playback` preserves the original pre-test mute state.
 * - Stopping when already `idle` is a strict no-op (`callMuteAction: null`).
 * - Remote call end clears `didAutoMute`/`wasAlreadyMuted` without touching dead call mute state
 *   and preserves the active mic test phase.
 */
export function transitionMicTestMuteState(
  current: MicTestMuteState,
  event: MicTestMuteEvent
): MicTestMuteTransition {
  if (event.type === 'call_ended') {
    if (!current.didAutoMute && !current.wasAlreadyMuted) {
      return { nextState: current, callMuteAction: null };
    }
    return {
      nextState: {
        phase: current.phase,
        didAutoMute: false,
        wasAlreadyMuted: false,
      },
      callMuteAction: null,
    };
  }

  if (event.type === 'stop') {
    if (current.phase === 'idle') {
      return {
        nextState: createInitialMicTestMuteState(),
        callMuteAction: null,
      };
    }
    return {
      nextState: createInitialMicTestMuteState(),
      callMuteAction: event.isCallActive && current.didAutoMute ? false : null,
    };
  }

  // event.type === 'start'
  if (current.phase !== 'idle') {
    // Switching between live / recording / playback keeps original pre-test mute snapshot.
    // If the call became active mid-test while unmuted and we haven't auto-muted yet, mute now.
    if (event.isCallActive && !current.didAutoMute && !current.wasAlreadyMuted && !event.isCallMuted) {
      return {
        nextState: {
          phase: event.phase,
          didAutoMute: true,
          wasAlreadyMuted: false,
        },
        callMuteAction: true,
      };
    }
    return {
      nextState: {
        phase: event.phase,
        didAutoMute: current.didAutoMute,
        wasAlreadyMuted: current.wasAlreadyMuted,
      },
      callMuteAction: null,
    };
  }

  if (!event.isCallActive) {
    return {
      nextState: {
        phase: event.phase,
        didAutoMute: false,
        wasAlreadyMuted: false,
      },
      callMuteAction: null,
    };
  }

  if (event.isCallMuted) {
    return {
      nextState: {
        phase: event.phase,
        didAutoMute: false,
        wasAlreadyMuted: true,
      },
      callMuteAction: null,
    };
  }

  return {
    nextState: {
      phase: event.phase,
      didAutoMute: true,
      wasAlreadyMuted: false,
    },
    callMuteAction: true,
  };
}

/**
 * Formats mic test errors during an active call, giving clearer feedback when
 * mobile/Bluetooth hardware refuses a second concurrent mic stream.
 */
export function formatMidCallMicTestError(
  rawMessage: string,
  isCallActive: boolean,
  error?: unknown
): string {
  if (isCallActive) {
    const cause =
      error && typeof error === 'object' && 'cause' in error
        ? (error as { cause?: unknown }).cause
        : error;
    const errName =
      cause && typeof cause === 'object' && 'name' in cause && typeof (cause as { name?: unknown }).name === 'string'
        ? (cause as { name: string }).name
        : '';

    if (errName === 'NotReadableError' || errName === 'TrackStartError') {
      return 'Your device/headset only allows one mic stream at a time during an active call. Your call is unaffected.';
    }
  }
  return rawMessage;
}
