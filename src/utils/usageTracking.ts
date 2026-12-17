import type { CallStatus } from '../hooks/useLiveVoiceCall.ts';

/** Heartbeat interval (20s) while a voice call is active. */
export const USAGE_HEARTBEAT_MS = 20_000;

/** Hard client-side duration clamp (12h), matching the server limit. */
export const MAX_CLIENT_USAGE_SECONDS = 43_200;

export type UsageTrackingAction = 'start' | 'end' | 'none';

export interface UsageTransitionInput {
  /** Whether a session has already been opened (or is in-flight) for the current call. */
  hasActiveSession: boolean;
  /** Whether the user is authenticated and DB sync is enabled. */
  canTrack: boolean;
  /** True while a call is active (connecting, connected, reconnecting, rolling_over). */
  isCallActive: boolean;
  /** Current call status from the active voice engine. */
  status: CallStatus;
}

/**
 * Pure state-machine transition for client-side usage session tracking.
 *
 * Keyed on `isCallActive` edges + first `connected` transition so transient
 * `reconnecting` / `rolling_over` states NEVER end or duplicate a session.
 */
export function nextUsageAction(input: UsageTransitionInput): UsageTrackingAction {
  const { hasActiveSession, canTrack, isCallActive, status } = input;

  if (!canTrack) {
    return hasActiveSession ? 'end' : 'none';
  }

  if (!hasActiveSession) {
    if (isCallActive && status === 'connected') {
      return 'start';
    }
    return 'none';
  }

  // Only end the tracked session once the call is truly idle / inactive.
  // Never end on `reconnecting` or `rolling_over`.
  if (!isCallActive || status === 'idle') {
    return 'end';
  }

  return 'none';
}

/**
 * Computes non-negative elapsed seconds between `startedAtMs` and `nowMs`,
 * clamped to [1, MAX_CLIENT_USAGE_SECONDS] when `nowMs >= startedAtMs` and at least 1ms elapsed.
 */
export function computeElapsedSeconds(startedAtMs: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs)) {
    return 0;
  }
  const diffMs = nowMs - startedAtMs;
  if (diffMs <= 0) {
    return 0;
  }
  const secs = Math.max(1, Math.round(diffMs / 1000));
  return Math.min(secs, MAX_CLIENT_USAGE_SECONDS);
}
