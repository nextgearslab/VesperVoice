import type { CallStatus } from '../hooks/useLiveVoiceCall.ts';

/** Heartbeat interval (20s) while a voice call is active. */
export const USAGE_HEARTBEAT_MS = 20_000;

/** Hard client-side duration clamp (12h), matching the server limit. */
export const MAX_CLIENT_USAGE_SECONDS = 43_200;

/** Upper bound for per-session integer telemetry counters so malformed payloads never skew DB aggregates. */
export const MAX_TELEMETRY_COUNTER = 100_000;

/** Upper bound for per-session Live 1 thought token totals. */
export const MAX_THOUGHT_TOKENS_COUNTER = 10_000_000;

export type UsageTrackingAction = 'start' | 'end' | 'none';
export type UsageDeviceType = 'desktop' | 'mobile' | 'pwa';
export type UsageEngineType = 'live1' | 'duplex1';

export interface UsageSessionTelemetryCounters {
  userTurns: number;
  aiTurns: number;
  imagesSent: number;
  screenWatchUsed: boolean;
  cameraUsed: boolean;
  reconnectCount: number;
  model?: string | null;
  thoughtsTokensTotal?: number;
}

export interface VisionLatchState {
  screenWatchUsed: boolean;
  cameraUsed: boolean;
}

export interface VisionLatchResult extends VisionLatchState {
  /** True only on the first false -> true transition for screenWatchUsed or cameraUsed in a call. */
  newlyLatched: boolean;
}

/**
 * Monotonically latches mid-call Watch Screen / Camera usage flags so disabling
 * vision mid-call never clears the session's recorded usage, and reports whether
 * a flag just flipped false -> true (used to trigger an immediate heartbeat flush).
 */
export function latchVisionUsageFlags(
  prev: VisionLatchState,
  live: { isWatchingScreen: boolean; isWatchingCamera: boolean }
): VisionLatchResult {
  const screenWatchUsed = Boolean(prev.screenWatchUsed || live.isWatchingScreen);
  const cameraUsed = Boolean(prev.cameraUsed || live.isWatchingCamera);
  const newlyLatched =
    (screenWatchUsed && !prev.screenWatchUsed) || (cameraUsed && !prev.cameraUsed);
  return {
    screenWatchUsed,
    cameraUsed,
    newlyLatched,
  };
}

export interface UsageSessionStartPayload {
  personaId: string;
  personaNameSnapshot?: string;
  mode: 'live' | 'duplex';
  engine: UsageEngineType;
  model: string | null;
  thinkingLevel?: 'low' | 'medium' | 'high' | null;
  deviceType: UsageDeviceType;
}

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

export interface DeviceDetectionEnv {
  userAgent?: string;
  displayModeStandalone?: boolean;
  navigatorStandalone?: boolean;
  maxTouchPoints?: number;
  viewportWidth?: number;
  coarsePointer?: boolean;
}

const MODEL_ID_PATTERN = /^[a-zA-Z0-9._-]{2,80}$/;
const MOBILE_UA_PATTERN = /android|iphone|ipad|ipod|mobile|tablet|blackberry|iemobile|opera mini/i;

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

export function normalizeDeviceType(value: unknown): UsageDeviceType {
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'pwa' || lower === 'mobile' || lower === 'desktop') {
      return lower;
    }
  }
  return 'desktop';
}

export function normalizeUsageEngine(engine: unknown, mode?: unknown): UsageEngineType {
  if (typeof engine === 'string') {
    const lower = engine.trim().toLowerCase();
    if (lower === 'duplex1' || lower === 'duplex') return 'duplex1';
    if (lower === 'live1' || lower === 'live') return 'live1';
  }
  return mode === 'duplex' ? 'duplex1' : 'live1';
}

export function normalizeUsageModel(model: unknown, engine: UsageEngineType): string | null {
  if (typeof model === 'string') {
    const trimmed = model.trim().slice(0, 80);
    if (MODEL_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return engine === 'duplex1' ? 'gemini-live-duplex-1' : null;
}

function clampCounter(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_TELEMETRY_COUNTER, Math.floor(num));
}

/**
 * Sanitizes lightweight session telemetry counters sent via `/heartbeat` or `/end`.
 * Never accepts raw media payloads—only integer counters, booleans, and optional model ID.
 */
export function sanitizeUsageTelemetryCounters(
  raw: unknown,
  engineFallback: UsageEngineType = 'live1'
): UsageSessionTelemetryCounters {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const normalizedModel =
    typeof obj.model === 'string' && obj.model.trim()
      ? normalizeUsageModel(obj.model, engineFallback)
      : undefined;
  const thoughtsTokensTotal =
    'thoughtsTokensTotal' in obj && obj.thoughtsTokensTotal !== undefined
      ? (() => {
          const rawThoughts = Number(obj.thoughtsTokensTotal);
          return Number.isFinite(rawThoughts) && rawThoughts > 0
            ? Math.min(MAX_THOUGHT_TOKENS_COUNTER, Math.floor(rawThoughts))
            : 0;
        })()
      : undefined;

  return {
    userTurns: clampCounter(obj.userTurns),
    aiTurns: clampCounter(obj.aiTurns),
    imagesSent: clampCounter(obj.imagesSent),
    screenWatchUsed: obj.screenWatchUsed === true,
    cameraUsed: obj.cameraUsed === true,
    reconnectCount: clampCounter(obj.reconnectCount),
    ...(normalizedModel !== undefined ? { model: normalizedModel } : {}),
    ...(thoughtsTokensTotal !== undefined ? { thoughtsTokensTotal } : {}),
  };
}

/**
 * Detects whether the active client is running as an installed PWA, mobile browser, or desktop.
 * Accepts an explicit `env` object for deterministic unit testing.
 */
export function detectClientDeviceType(env?: DeviceDetectionEnv): UsageDeviceType {
  const resolved: DeviceDetectionEnv =
    env ??
    (typeof window !== 'undefined'
      ? {
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
          displayModeStandalone:
            typeof window.matchMedia === 'function'
              ? window.matchMedia('(display-mode: standalone)').matches
              : false,
          navigatorStandalone:
            typeof navigator !== 'undefined'
              ? Boolean((navigator as { standalone?: boolean }).standalone)
              : false,
          maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
          viewportWidth: window.innerWidth,
          coarsePointer:
            typeof window.matchMedia === 'function'
              ? window.matchMedia('(pointer: coarse)').matches
              : false,
        }
      : {});

  if (resolved.displayModeStandalone || resolved.navigatorStandalone) {
    return 'pwa';
  }

  const ua = resolved.userAgent ?? '';
  const width = resolved.viewportWidth ?? 1280;
  const touchPoints = resolved.maxTouchPoints ?? 0;

  if (
    MOBILE_UA_PATTERN.test(ua) ||
    (resolved.coarsePointer && width <= 900) ||
    (touchPoints > 1 && width <= 768)
  ) {
    return 'mobile';
  }

  return 'desktop';
}

export function formatModelDisplayName(
  model: string | null | undefined,
  engine?: UsageEngineType
): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (trimmed) {
    return trimmed;
  }
  return engine === 'duplex1' ? 'gemini-live-duplex-1' : 'Live 1 (Legacy)';
}

export function formatDeviceTypeLabel(deviceType: UsageDeviceType | string): string {
  const normalized = normalizeDeviceType(deviceType);
  if (normalized === 'pwa') return 'PWA';
  if (normalized === 'mobile') return 'Mobile';
  return 'Desktop';
}
