/**
 * Pure, DOM-free active-duration & sleep/hibernate gap tracker for voice calls.
 *
 * Tracks wall-clock heartbeats while a call is connected and accumulates only
 * normal active intervals. When a large wall-clock jump occurs (OS sleep,
 * hibernate, or system suspend), the gap is NOT added to duration and the
 * caller receives `endedAtMs = lastAliveAtMs` so zombie calls close cleanly at
 * the last real moment the PC was awake.
 *
 * Background-tab safety:
 * Chrome throttles `setInterval` in hidden tabs to ~60s+ per tick even when the
 * PC is awake. Tracking `wasHiddenSinceLastTick` ensures that a hidden→visible
 * transition uses the longer `SLEEP_GAP_HIDDEN_THRESHOLD_MS` (180s) for that
 * tick/finalize before resetting back to the visible threshold (90s).
 */

export const CALL_HEARTBEAT_INTERVAL_MS = 20_000;
export const SLEEP_GAP_VISIBLE_THRESHOLD_MS = 90_000;
export const SLEEP_GAP_HIDDEN_THRESHOLD_MS = 180_000;
export const MAX_ACTIVE_CALL_DURATION_SECONDS = 43_200;

export interface CallHeartbeatResult {
  sleepDetected: boolean;
  gapMs: number;
  endedAtMs: number;
  activeDurationMs: number;
  activeDurationSeconds: number;
  thresholdUsedMs: number;
}

export interface CallHeartbeatSnapshot {
  startedAtMs: number;
  lastAliveAtMs: number;
  accumulatedActiveMs: number;
  wasHiddenSinceLastTick: boolean;
  sleepDetected: boolean;
}

export interface CallHeartbeatTracker {
  /** Call when `document.visibilityState` transitions to `'hidden'`. */
  markHidden: () => void;
  /** Advance heartbeat. If a sleep gap is detected, latches `sleepDetected` and freezes `lastAliveAtMs`. */
  tick: (nowMs: number, isHidden?: boolean) => CallHeartbeatResult;
  /** Race-safe finalization for `teardownCall` / `ws.onclose` / manual `End Call` / `pagehide`. */
  finalize: (nowMs: number, isHidden?: boolean) => CallHeartbeatResult;
  /** Current accumulated active seconds without mutating state (for live timer display). */
  getActiveSeconds: (nowMs?: number, isHidden?: boolean) => number;
  /** Read-only snapshot for inspection/debugging. */
  getSnapshot: () => CallHeartbeatSnapshot;
}

function clampDurationSeconds(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(MAX_ACTIVE_CALL_DURATION_SECONDS, Math.floor(ms / 1000));
}

export function createCallHeartbeatTracker(startedAtMs: number): CallHeartbeatTracker {
  const safeStartMs = Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
  let lastAliveAtMs = safeStartMs;
  let accumulatedActiveMs = 0;
  let wasHiddenSinceLastTick = false;
  let sleepDetected = false;
  let lastGapMs = 0;
  let lastThresholdMs = SLEEP_GAP_VISIBLE_THRESHOLD_MS;

  const evaluateStep = (nowMs: number, isHidden: boolean, isFinalize: boolean): CallHeartbeatResult => {
    const safeNowMs = Number.isFinite(nowMs) ? nowMs : lastAliveAtMs;

    if (sleepDetected) {
      return {
        sleepDetected: true,
        gapMs: lastGapMs,
        endedAtMs: lastAliveAtMs,
        activeDurationMs: accumulatedActiveMs,
        activeDurationSeconds: clampDurationSeconds(accumulatedActiveMs),
        thresholdUsedMs: lastThresholdMs,
      };
    }

    const effectiveHidden = isHidden || wasHiddenSinceLastTick;
    const thresholdMs = effectiveHidden
      ? SLEEP_GAP_HIDDEN_THRESHOLD_MS
      : SLEEP_GAP_VISIBLE_THRESHOLD_MS;
    lastThresholdMs = thresholdMs;

    const deltaMs = safeNowMs - lastAliveAtMs;

    if (deltaMs < 0) {
      // Clock stepped backward (NTP/manual adjustment): never subtract active time.
      lastAliveAtMs = safeNowMs;
      wasHiddenSinceLastTick = isHidden;
      return {
        sleepDetected: false,
        gapMs: 0,
        endedAtMs: safeNowMs,
        activeDurationMs: accumulatedActiveMs,
        activeDurationSeconds: clampDurationSeconds(accumulatedActiveMs),
        thresholdUsedMs: thresholdMs,
      };
    }

    if (deltaMs > thresholdMs) {
      // Sleep / hibernate detected: freeze at `lastAliveAtMs` and drop the gap completely.
      sleepDetected = true;
      lastGapMs = deltaMs;
      wasHiddenSinceLastTick = isHidden;
      return {
        sleepDetected: true,
        gapMs: deltaMs,
        endedAtMs: lastAliveAtMs,
        activeDurationMs: accumulatedActiveMs,
        activeDurationSeconds: clampDurationSeconds(accumulatedActiveMs),
        thresholdUsedMs: thresholdMs,
      };
    }

    accumulatedActiveMs = Math.min(
      MAX_ACTIVE_CALL_DURATION_SECONDS * 1000,
      accumulatedActiveMs + deltaMs
    );
    lastAliveAtMs = safeNowMs;
    // After consuming a hidden->visible transition tick, reset back to the current visibility state.
    wasHiddenSinceLastTick = isFinalize ? false : isHidden;

    return {
      sleepDetected: false,
      gapMs: deltaMs,
      endedAtMs: safeNowMs,
      activeDurationMs: accumulatedActiveMs,
      activeDurationSeconds: clampDurationSeconds(accumulatedActiveMs),
      thresholdUsedMs: thresholdMs,
    };
  };

  return {
    markHidden: () => {
      if (!sleepDetected) {
        wasHiddenSinceLastTick = true;
      }
    },
    tick: (nowMs: number, isHidden = false) => evaluateStep(nowMs, isHidden, false),
    finalize: (nowMs: number, isHidden = false) => evaluateStep(nowMs, isHidden, true),
    getActiveSeconds: (nowMs?: number, isHidden = false) => {
      if (sleepDetected || nowMs === undefined || !Number.isFinite(nowMs)) {
        return clampDurationSeconds(accumulatedActiveMs);
      }
      const deltaMs = nowMs - lastAliveAtMs;
      if (deltaMs <= 0) {
        return clampDurationSeconds(accumulatedActiveMs);
      }
      const thresholdMs =
        isHidden || wasHiddenSinceLastTick
          ? SLEEP_GAP_HIDDEN_THRESHOLD_MS
          : SLEEP_GAP_VISIBLE_THRESHOLD_MS;
      if (deltaMs > thresholdMs) {
        return clampDurationSeconds(accumulatedActiveMs);
      }
      return clampDurationSeconds(accumulatedActiveMs + deltaMs);
    },
    getSnapshot: () => ({
      startedAtMs: safeStartMs,
      lastAliveAtMs,
      accumulatedActiveMs,
      wasHiddenSinceLastTick,
      sleepDetected,
    }),
  };
}
