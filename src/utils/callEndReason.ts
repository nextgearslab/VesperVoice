export type CallEndReason =
  | 'user_ended'
  | 'tab_closed'
  | 'heartbeat_timeout'
  | 'network_dropped'
  | 'server_restarted'
  | 'upstream_closed'
  | 'error'
  | 'unknown';

export const CALL_END_REASONS: readonly CallEndReason[] = [
  'user_ended',
  'tab_closed',
  'heartbeat_timeout',
  'network_dropped',
  'server_restarted',
  'upstream_closed',
  'error',
  'unknown',
] as const;

export const CALL_END_REASON_PRIORITY: Readonly<Record<CallEndReason, number>> = {
  user_ended: 100,
  server_restarted: 90,
  upstream_closed: 80,
  tab_closed: 70,
  error: 60,
  heartbeat_timeout: 40,
  network_dropped: 20,
  unknown: 0,
};

/**
 * Fallback timestamp proximity window when `startedAt` is unavailable on both records.
 * When `startedAt` IS present, same-call identity is resolved accurately even >60s apart.
 */
export const SAME_CALL_END_WINDOW_MS = 15_000;

/** Tolerance between client & server clocks when matching a call's `startedAt` timestamp. */
export const SAME_CALL_START_TOLERANCE_MS = 10_000;

export const MAX_CALL_END_DETAIL_CHARS = 140;
export const MAX_CALL_END_DURATION_SEC = 86_400; // 24h defensive sanity cap

export interface CallEndRecord {
  reason: CallEndReason;
  detail?: string | null;
  endedAt: string;
  /** Optional ISO timestamp of call start used to correlate delayed socket/heartbeat closes with the same call. */
  startedAt?: string | null;
  durationSec?: number | null;
  mode?: 'live' | 'duplex' | null;
}

export type ActiveGuardCallStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'rolling_over';

/**
 * Returns true strictly while a Live 1 or Duplex 1 call is connecting, connected,
 * reconnecting, or rolling over — never when idle.
 */
export function shouldGuardBeforeUnload(input: {
  isCallActive: boolean;
  status: ActiveGuardCallStatus | string | null | undefined;
}): boolean {
  if (!input.isCallActive) return false;
  return (
    input.status === 'connecting' ||
    input.status === 'connected' ||
    input.status === 'reconnecting' ||
    input.status === 'rolling_over'
  );
}

export function normalizeCallEndReason(raw: unknown): CallEndReason {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  if ((CALL_END_REASONS as readonly string[]).includes(normalized)) {
    return normalized as CallEndReason;
  }
  return 'unknown';
}

export function isAbnormalCallEndReason(reason: CallEndReason | null | undefined): boolean {
  return Boolean(reason && reason !== 'user_ended' && reason !== 'unknown');
}

/**
 * Sanitizes an optional short call-end detail string so API keys, tokens, or huge payloads
 * can never be persisted or displayed.
 */
export function sanitizeCallEndDetail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/([?&](?:key|api_key|apikey)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{16,}\b/g, '[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= MAX_CALL_END_DETAIL_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_CALL_END_DETAIL_CHARS - 1).trimEnd()}…`;
}

function parseIsoOrNull(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  } else if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw).toISOString();
  }
  return null;
}

export function sanitizeCallEndRecord(raw: unknown): CallEndRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  // Require at least a recognized reason or valid endedAt so arbitrary empty objects return null
  const hasExplicitReason = typeof obj.reason === 'string' && obj.reason.trim().length > 0;
  const endedAt = parseIsoOrNull(obj.endedAt ?? obj.ended_at);
  if (!hasExplicitReason && !endedAt) return null;

  const reason = normalizeCallEndReason(obj.reason);
  const resolvedEndedAt = endedAt ?? new Date().toISOString();
  const startedAt = parseIsoOrNull(obj.startedAt ?? obj.started_at);
  const detail = sanitizeCallEndDetail(obj.detail);

  const rawDuration = obj.durationSec ?? obj.duration_sec ?? obj.durationSeconds;
  const parsedDuration =
    typeof rawDuration === 'number'
      ? rawDuration
      : typeof rawDuration === 'string' && rawDuration.trim()
        ? Number(rawDuration)
        : NaN;
  const durationSec =
    Number.isFinite(parsedDuration) && parsedDuration >= 0
      ? Math.min(MAX_CALL_END_DURATION_SEC, Math.floor(parsedDuration))
      : null;

  const rawMode = typeof obj.mode === 'string' ? obj.mode.trim().toLowerCase() : '';
  const mode: 'live' | 'duplex' | null =
    rawMode === 'duplex' ? 'duplex' : rawMode === 'live' ? 'live' : null;

  return {
    reason,
    ...(detail ? { detail } : {}),
    endedAt: resolvedEndedAt,
    ...(startedAt ? { startedAt } : {}),
    ...(durationSec !== null ? { durationSec } : {}),
    ...(mode ? { mode } : {}),
  };
}

/**
 * Returns true if `incoming` has strictly higher precedence than `existing` for the same call.
 */
export function shouldReplaceCallEndReason(
  existing: CallEndReason,
  incoming: CallEndReason
): boolean {
  return CALL_END_REASON_PRIORITY[incoming] > CALL_END_REASON_PRIORITY[existing];
}

function areSameCallRecords(
  existing: CallEndRecord,
  incoming: CallEndRecord
): { relation: 'same_call' | 'incoming_newer' | 'incoming_older' } {
  const existingEndMs = Date.parse(existing.endedAt);
  const incomingEndMs = Date.parse(incoming.endedAt);
  const existingStartMs = existing.startedAt ? Date.parse(existing.startedAt) : NaN;
  const incomingStartMs = incoming.startedAt ? Date.parse(incoming.startedAt) : NaN;

  // 1. Both records carry `startedAt`: compare start times directly so a delayed 60s WS
  //    heartbeat timeout is ALWAYS matched to the same call as an earlier `tab_closed` beacon.
  if (Number.isFinite(existingStartMs) && Number.isFinite(incomingStartMs)) {
    if (Math.abs(incomingStartMs - existingStartMs) <= SAME_CALL_START_TOLERANCE_MS) {
      return { relation: 'same_call' };
    }
    return incomingStartMs > existingStartMs
      ? { relation: 'incoming_newer' }
      : { relation: 'incoming_older' };
  }

  // 2. Incoming carries `startedAt` while existing did not: if incoming started BEFORE or AT
  //    existing's endedAt (+ small clock tolerance), incoming CANNOT be a newer subsequent call
  //    — it's a delayed socket/heartbeat close for the same (or earlier) call.
  if (
    Number.isFinite(incomingStartMs) &&
    Number.isFinite(existingEndMs) &&
    incomingStartMs <= existingEndMs + SAME_CALL_START_TOLERANCE_MS
  ) {
    if (
      Number.isFinite(incomingEndMs) &&
      incomingEndMs < existingEndMs - SAME_CALL_END_WINDOW_MS
    ) {
      return { relation: 'incoming_older' };
    }
    return { relation: 'same_call' };
  }

  // 3. Existing carries `startedAt` while incoming did not: if incoming ended BEFORE existing
  //    even started (- tolerance), incoming is stale from an earlier call.
  if (
    Number.isFinite(existingStartMs) &&
    Number.isFinite(incomingEndMs) &&
    incomingEndMs < existingStartMs - SAME_CALL_START_TOLERANCE_MS
  ) {
    return { relation: 'incoming_older' };
  }

  // 4. Fallback timestamp proximity window (15s) when `startedAt` is unavailable.
  if (Number.isFinite(existingEndMs) && Number.isFinite(incomingEndMs)) {
    const delta = incomingEndMs - existingEndMs;
    if (Math.abs(delta) <= SAME_CALL_END_WINDOW_MS) {
      return { relation: 'same_call' };
    }
    return delta > 0 ? { relation: 'incoming_newer' } : { relation: 'incoming_older' };
  }

  return { relation: 'same_call' };
}

function pickBestDuration(
  primary: number | null | undefined,
  secondary: number | null | undefined
): number | null {
  const p = typeof primary === 'number' && Number.isFinite(primary) && primary >= 0 ? primary : null;
  const s =
    typeof secondary === 'number' && Number.isFinite(secondary) && secondary >= 0 ? secondary : null;
  if (p !== null && p > 0) return p;
  if (s !== null && s > 0) return s;
  return p ?? s;
}

/**
 * Merges an incoming `CallEndRecord` with an existing persisted record using strict
 * same-call precedence so a later generic socket close or 60s WS heartbeat timeout NEVER
 * overwrites a more specific earlier cause (`user_ended`, `server_restarted`, `upstream_closed`,
 * `tab_closed`), while a genuinely newer call cleanly replaces the previous record.
 */
export function mergeCallEndRecord(
  existing: CallEndRecord | null | undefined,
  incoming: CallEndRecord
): { record: CallEndRecord; changed: boolean } {
  const cleanIncoming = sanitizeCallEndRecord(incoming) ?? incoming;
  const cleanExisting = existing ? sanitizeCallEndRecord(existing) : null;

  if (!cleanExisting) {
    return { record: cleanIncoming, changed: true };
  }

  const { relation } = areSameCallRecords(cleanExisting, cleanIncoming);

  if (relation === 'incoming_newer') {
    return { record: cleanIncoming, changed: true };
  }

  if (relation === 'incoming_older') {
    return { record: cleanExisting, changed: false };
  }

  // Same call: resolve strictly by precedence while enriching missing metadata
  const existingPrio = CALL_END_REASON_PRIORITY[cleanExisting.reason];
  const incomingPrio = CALL_END_REASON_PRIORITY[cleanIncoming.reason];

  if (incomingPrio > existingPrio) {
    const merged: CallEndRecord = {
      reason: cleanIncoming.reason,
      ...(cleanIncoming.detail ? { detail: cleanIncoming.detail } : {}),
      endedAt: cleanIncoming.endedAt,
      ...(cleanIncoming.startedAt || cleanExisting.startedAt
        ? { startedAt: cleanIncoming.startedAt ?? cleanExisting.startedAt }
        : {}),
      ...(pickBestDuration(cleanIncoming.durationSec, cleanExisting.durationSec) !== null
        ? { durationSec: pickBestDuration(cleanIncoming.durationSec, cleanExisting.durationSec) }
        : {}),
      ...(cleanIncoming.mode || cleanExisting.mode
        ? { mode: cleanIncoming.mode ?? cleanExisting.mode }
        : {}),
    };
    return { record: merged, changed: true };
  }

  if (incomingPrio < existingPrio) {
    // Keep existing authoritative reason & endedAt, but backfill missing startedAt/duration/mode if absent
    const nextStartedAt = cleanExisting.startedAt ?? cleanIncoming.startedAt ?? null;
    const nextDuration = pickBestDuration(cleanExisting.durationSec, cleanIncoming.durationSec);
    const nextMode = cleanExisting.mode ?? cleanIncoming.mode ?? null;
    const metadataAdded =
      (nextStartedAt && !cleanExisting.startedAt) ||
      (nextDuration !== null && nextDuration !== (cleanExisting.durationSec ?? null)) ||
      (nextMode && !cleanExisting.mode);
    if (!metadataAdded) {
      return { record: cleanExisting, changed: false };
    }
    return {
      record: {
        ...cleanExisting,
        ...(nextStartedAt ? { startedAt: nextStartedAt } : {}),
        ...(nextDuration !== null ? { durationSec: nextDuration } : {}),
        ...(nextMode ? { mode: nextMode } : {}),
      },
      changed: true,
    };
  }

  // Equal priority: enrich missing detail / duration / startedAt / mode without churn
  const nextDetail = cleanExisting.detail || cleanIncoming.detail || null;
  const nextStartedAt = cleanExisting.startedAt ?? cleanIncoming.startedAt ?? null;
  const nextDuration = pickBestDuration(cleanExisting.durationSec, cleanIncoming.durationSec);
  const nextMode = cleanExisting.mode ?? cleanIncoming.mode ?? null;
  const enriched =
    (nextDetail && !cleanExisting.detail) ||
    (nextStartedAt && !cleanExisting.startedAt) ||
    (nextDuration !== null && nextDuration !== (cleanExisting.durationSec ?? null)) ||
    (nextMode && !cleanExisting.mode);

  if (!enriched) {
    return { record: cleanExisting, changed: false };
  }

  return {
    record: {
      ...cleanExisting,
      ...(nextDetail ? { detail: nextDetail } : {}),
      ...(nextStartedAt ? { startedAt: nextStartedAt } : {}),
      ...(nextDuration !== null ? { durationSec: nextDuration } : {}),
      ...(nextMode ? { mode: nextMode } : {}),
    },
    changed: true,
  };
}

export function getCallEndReasonLabel(reason: CallEndReason | null | undefined): string {
  switch (reason) {
    case 'user_ended':
      return 'Ended by you';
    case 'tab_closed':
      return 'Tab closed or refreshed';
    case 'heartbeat_timeout':
      return 'Connection timed out (heartbeat)';
    case 'network_dropped':
      return 'Connection dropped';
    case 'server_restarted':
      return 'Server restarted / redeployed';
    case 'upstream_closed':
      return 'Google upstream closed';
    case 'error':
      return 'Call error';
    default:
      return 'Ended (unknown)';
  }
}

/**
 * Concise muted pill label for Recaps cards. Returns null for normal (`user_ended` / `unknown`)
 * endings so normal calls add zero extra visual noise.
 */
export function getCallEndRecapBadgeLabel(
  reason: CallEndReason | null | undefined
): string | null {
  switch (reason) {
    case 'tab_closed':
      return 'Tab closed';
    case 'heartbeat_timeout':
      return 'Heartbeat timeout';
    case 'network_dropped':
      return 'Connection dropped';
    case 'server_restarted':
      return 'Server restarted';
    case 'upstream_closed':
      return 'Upstream closed';
    case 'error':
      return 'Call error';
    default:
      return null;
  }
}

export function formatCallEndRecapTooltip(
  reason: CallEndReason | null | undefined,
  detail?: string | null
): string {
  const label = getCallEndReasonLabel(reason);
  const cleanDetail = sanitizeCallEndDetail(detail);
  return cleanDetail ? `${label} · ${cleanDetail}` : label;
}

export function formatCallEndDuration(durationSec: number | null | undefined): string | null {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null;
  }
  const total = Math.floor(durationSec);
  if (total < 60) {
    return `${total}s`;
  }
  const totalMins = Math.floor(total / 60);
  if (totalMins < 60) {
    return `${totalMins}m`;
  }
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function getLocalDayKey(date: Date, timeZone?: string): { year: number; key: string } {
  const opts: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  };
  try {
    const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date);
    const y = Number(parts.find((p) => p.type === 'year')?.value ?? date.getFullYear());
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return { year: y, key: `${y}-${m}-${d}` };
  } catch {
    return {
      year: date.getFullYear(),
      key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    };
  }
}

/**
 * Formats an ISO timestamp concisely for the idle transcript footer:
 * - Today: `12:46 PM`
 * - Yesterday: `Yesterday, 12:46 PM`
 * - Same year: `Dec 20, 12:46 PM`
 * - Prior year: `Dec 20, 2025, 12:46 PM`
 */
export function formatCallEndTimestamp(
  iso: string | null | undefined,
  options: { now?: Date | number; timeZone?: string } = {}
): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const nowDate =
    options.now instanceof Date
      ? options.now
      : typeof options.now === 'number' && Number.isFinite(options.now)
        ? new Date(options.now)
        : new Date();

  const tz = options.timeZone;
  const formatWithFallback = (fmtOpts: Intl.DateTimeFormatOptions): string => {
    try {
      return new Intl.DateTimeFormat('en-US', { ...fmtOpts, ...(tz ? { timeZone: tz } : {}) })
        .format(date)
        .replace(/[\u00a0\u202f]+/g, ' ')
        .trim();
    } catch {
      return new Intl.DateTimeFormat('en-US', fmtOpts)
        .format(date)
        .replace(/[\u00a0\u202f]+/g, ' ')
        .trim();
    }
  };

  const timeLabel = formatWithFallback({
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const targetDay = getLocalDayKey(date, tz);
  const todayDay = getLocalDayKey(nowDate, tz);
  if (targetDay.key === todayDay.key) {
    return timeLabel;
  }

  const yesterdayDay = getLocalDayKey(new Date(nowDate.getTime() - 86_400_000), tz);
  if (targetDay.key === yesterdayDay.key) {
    return `Yesterday, ${timeLabel}`;
  }

  const dateLabel = formatWithFallback(
    targetDay.year === todayDay.year
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' }
  );
  return `${dateLabel}, ${timeLabel}`;
}

export interface FormattedCallEndFooter {
  timeLabel: string;
  reasonLabel: string;
  detailLabel: string | null;
  durationLabel: string | null;
  isAbnormal: boolean;
  /** Full single-line summary, e.g. `Last call ended 12:46 PM · Tab closed or refreshed · 24m` */
  fullText: string;
  /** Full tooltip including any untruncated detail. */
  tooltip: string;
}

export function formatCallEndFooter(
  record: CallEndRecord | null | undefined,
  options: { now?: Date | number; timeZone?: string } = {}
): FormattedCallEndFooter | null {
  if (!record) return null;
  const timeLabel = formatCallEndTimestamp(record.endedAt, options);
  const reasonLabel = getCallEndReasonLabel(record.reason);
  const cleanDetail = sanitizeCallEndDetail(record.detail);
  const showDetailInline =
    Boolean(cleanDetail) &&
    (record.reason === 'upstream_closed' ||
      record.reason === 'error' ||
      record.reason === 'heartbeat_timeout');
  const compactDetail =
    showDetailInline && cleanDetail
      ? cleanDetail.length > 56
        ? `${cleanDetail.slice(0, 55).trimEnd()}…`
        : cleanDetail
      : null;
  const durationLabel = formatCallEndDuration(record.durationSec);
  const isAbnormal = isAbnormalCallEndReason(record.reason);

  const parts: string[] = [
    timeLabel ? `Last call ended ${timeLabel}` : 'Last call ended',
    compactDetail ? `${reasonLabel} (${compactDetail})` : reasonLabel,
  ];
  if (durationLabel) {
    parts.push(durationLabel);
  }

  const tooltipParts = [
    timeLabel ? `Last call ended ${timeLabel}` : 'Last call ended',
    cleanDetail ? `${reasonLabel} · ${cleanDetail}` : reasonLabel,
    ...(durationLabel ? [durationLabel] : []),
  ];

  return {
    timeLabel,
    reasonLabel,
    detailLabel: compactDetail,
    durationLabel,
    isAbnormal,
    fullText: parts.join(' · '),
    tooltip: tooltipParts.join(' · '),
  };
}

/** Max timestamp delta between a trailing `Call ended` divider and `lastCallEnd.endedAt` to merge them. */
export const TRAILING_CALL_ENDED_MATCH_WINDOW_MS = 2 * 60 * 1000;

export interface TrailingCallEndedCaptionLike {
  id: string;
  speaker?: string;
  kind?: string;
  text?: string;
  timestamp?: number;
  createdAt?: string;
}

export interface TrailingCallEndedMatch {
  dividerId: string;
  reasonLabel: string;
  detailLabel: string | null;
  isAbnormal: boolean;
  tooltip: string;
}

/**
 * Checks whether the very last entry in `captions` is a `Call ended` divider corresponding to
 * `lastCallEnd` (within `maxDiffMs`, default 2 minutes). When matched, the UI merges the
 * end reason directly into that trailing divider and suppresses the separate `Last call ended`
 * footer so there is zero duplication.
 *
 * Returns `null` if:
 * - `lastCallEnd` is absent or `captions` is empty
 * - newer messages arrived after the `Call ended` divider
 * - the trailing entry is not a `Call ended` divider
 * - timestamps differ by more than `maxDiffMs` (e.g., an abrupt later tab close / server restart
 *   that never wrote a new `Call ended` divider)
 */
export function matchTrailingCallEndedDivider(
  captions: readonly TrailingCallEndedCaptionLike[],
  lastCallEnd: CallEndRecord | null | undefined,
  options: { maxDiffMs?: number } = {}
): TrailingCallEndedMatch | null {
  if (!lastCallEnd || captions.length === 0) return null;

  const last = captions[captions.length - 1];
  if (!last) return null;

  const isDivider = last.kind === 'divider' || last.speaker === 'system';
  const text = typeof last.text === 'string' ? last.text.trim() : '';
  if (!isDivider || !text.startsWith('Call ended')) {
    return null;
  }

  const endedAtMs = Date.parse(lastCallEnd.endedAt);
  const dividerMs =
    typeof last.createdAt === 'string' && Number.isFinite(Date.parse(last.createdAt))
      ? Date.parse(last.createdAt)
      : typeof last.timestamp === 'number' && Number.isFinite(last.timestamp)
        ? last.timestamp
        : NaN;

  if (!Number.isFinite(endedAtMs) || !Number.isFinite(dividerMs)) {
    return null;
  }

  const maxDiffMs =
    typeof options.maxDiffMs === 'number' &&
    Number.isFinite(options.maxDiffMs) &&
    options.maxDiffMs >= 0
      ? options.maxDiffMs
      : TRAILING_CALL_ENDED_MATCH_WINDOW_MS;

  if (Math.abs(dividerMs - endedAtMs) > maxDiffMs) {
    return null;
  }

  const reasonLabel = getCallEndReasonLabel(lastCallEnd.reason);
  const cleanDetail = sanitizeCallEndDetail(lastCallEnd.detail);
  const showDetailInline =
    Boolean(cleanDetail) &&
    (lastCallEnd.reason === 'upstream_closed' ||
      lastCallEnd.reason === 'error' ||
      lastCallEnd.reason === 'heartbeat_timeout');
  const detailLabel =
    showDetailInline && cleanDetail
      ? cleanDetail.length > 56
        ? `${cleanDetail.slice(0, 55).trimEnd()}…`
        : cleanDetail
      : null;

  return {
    dividerId: last.id,
    reasonLabel,
    detailLabel,
    isAbnormal: isAbnormalCallEndReason(lastCallEnd.reason),
    tooltip: cleanDetail ? `${reasonLabel} · ${cleanDetail}` : reasonLabel,
  };
}

/**
 * Pending non-terminal reconnect end-reason hint captured while Live 1 is auto-reconnecting
 * (e.g., WS close `1012` during a brief container restart or Cloudflare Tunnel bounce).
 * Cleared as soon as the call reconnects; only emitted if auto-reconnect exhausts all retries.
 */
export interface PendingReconnectEndHint {
  reason: CallEndReason;
  detail: string | null;
  code: number | null;
}

/**
 * Returns true if a Live 1 WebSocket close or server restart signal is reconnectable and
 * MUST enter the auto-reconnect loop instead of immediately hanging up an active call.
 */
export function isReconnectableLiveClose(input: {
  code?: number | null;
  explicitEndReason?: unknown;
}): boolean {
  const code = typeof input.code === 'number' && Number.isFinite(input.code) ? input.code : null;
  if (code === 1012) return true;
  if (
    typeof input.explicitEndReason === 'string' &&
    normalizeCallEndReason(input.explicitEndReason) === 'server_restarted'
  ) {
    return true;
  }
  return false;
}

/**
 * Updates the non-terminal reconnect end-reason hint on a Live 1 disconnect while retrying.
 * Preserves an earlier `server_restarted` hint across subsequent `1006` retry failures until
 * the call either reconnects (caller clears to `null`) or exhausts all retries.
 */
export function updatePendingReconnectEndHint(
  current: PendingReconnectEndHint | null,
  incoming: {
    code?: number | null;
    reason?: string | null;
    explicitEndReason?: unknown;
  }
): PendingReconnectEndHint | null {
  if (isReconnectableLiveClose(incoming)) {
    const code =
      typeof incoming.code === 'number' && Number.isFinite(incoming.code) ? incoming.code : 1012;
    return {
      reason: 'server_restarted',
      detail: sanitizeCallEndDetail(incoming.reason) || 'Server restarted / redeployed',
      code,
    };
  }
  return current;
}

/**
 * Resolves the final terminal `CallEndReason` ONLY when Live 1 auto-reconnect exhausts all
 * retries. Preserves any pending `server_restarted` hint; otherwise falls back to `network_dropped`.
 */
export function resolveReconnectExhaustedEndReason(
  pendingHint: PendingReconnectEndHint | null,
  lastClose?: { code?: number | null; reason?: string | null }
): PendingReconnectEndHint {
  if (pendingHint && pendingHint.reason !== 'unknown') {
    return {
      reason: pendingHint.reason,
      detail: sanitizeCallEndDetail(pendingHint.detail),
      code:
        typeof pendingHint.code === 'number' && Number.isFinite(pendingHint.code)
          ? pendingHint.code
          : null,
    };
  }

  const code =
    typeof lastClose?.code === 'number' && Number.isFinite(lastClose.code)
      ? lastClose.code
      : null;
  const cleanReason = sanitizeCallEndDetail(lastClose?.reason);
  const detail =
    code !== null
      ? cleanReason
        ? `code ${code} · ${cleanReason}`
        : `code ${code}`
      : cleanReason || 'Connection dropped';

  return {
    reason: 'network_dropped',
    detail: sanitizeCallEndDetail(detail),
    code,
  };
}

/**
 * Classifies a fatal Live 1 server error / close into an honest CallEndReason + concise detail.
 */
export function classifyLiveFatalEndReason(input: {
  explicitEndReason?: unknown;
  code?: number | null;
  message?: string | null;
}): { reason: CallEndReason; detail: string | null } {
  if (typeof input.explicitEndReason === 'string' && input.explicitEndReason.trim()) {
    const normalized = normalizeCallEndReason(input.explicitEndReason);
    if (normalized !== 'unknown') {
      return {
        reason: normalized,
        detail: sanitizeCallEndDetail(input.message),
      };
    }
  }

  const code = typeof input.code === 'number' && Number.isFinite(input.code) ? input.code : null;
  const msg = typeof input.message === 'string' ? input.message.trim() : '';
  const lower = msg.toLowerCase();

  if (code === 1012 || /server restart|redeploy/i.test(msg)) {
    return {
      reason: 'server_restarted',
      detail: sanitizeCallEndDetail(msg || 'Server restarted / redeployed'),
    };
  }

  if (
    code !== null &&
    (code === 1008 || code === 1011 || code === 1007 || code === 1003 || code >= 4000)
  ) {
    const detail = msg ? `code ${code} · ${msg}` : `code ${code}`;
    return {
      reason: 'upstream_closed',
      detail: sanitizeCallEndDetail(detail),
    };
  }

  if (
    lower.includes('upstream') ||
    lower.includes('gemini live') ||
    lower.includes('api key') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('inactivity')
  ) {
    const detail = code !== null ? (msg ? `code ${code} · ${msg}` : `code ${code}`) : msg;
    return {
      reason: 'upstream_closed',
      detail: sanitizeCallEndDetail(detail),
    };
  }

  return {
    reason: 'error',
    detail: sanitizeCallEndDetail(msg || (code !== null ? `code ${code}` : null)),
  };
}

/**
 * Classifies a Duplex 1 `onSessionEnded` event into an honest CallEndReason + concise detail
 * using `DuplexClient`'s existing `classified` payload without modifying `duplexClient.ts`.
 */
export function classifyDuplexSessionEndReason(input: {
  category?: string | null;
  title?: string | null;
  detail?: string | null;
  code?: number | null;
}): { reason: CallEndReason; detail: string | null } {
  const code = typeof input.code === 'number' && Number.isFinite(input.code) ? input.code : null;
  const category = typeof input.category === 'string' ? input.category.trim().toLowerCase() : '';
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const detailText = typeof input.detail === 'string' ? input.detail.trim() : '';

  if (code === 1012 || /server restart|redeploy/i.test(`${title} ${detailText}`)) {
    return {
      reason: 'server_restarted',
      detail: sanitizeCallEndDetail('Server restarted / redeployed'),
    };
  }

  if (category === 'idle_timeout') {
    return {
      reason: 'upstream_closed',
      detail: '60s idle timeout',
    };
  }

  if (category === 'session_cap') {
    return {
      reason: 'upstream_closed',
      detail: '15m session limit',
    };
  }

  if (category === 'quota_rpd') {
    return {
      reason: 'upstream_closed',
      detail: 'Daily quota / rate limit',
    };
  }

  if (category === 'auth') {
    return {
      reason: 'upstream_closed',
      detail: sanitizeCallEndDetail(code ? `code ${code} · API key rejected` : 'API key rejected'),
    };
  }

  if (category === 'invalid_argument') {
    return {
      reason: 'error',
      detail: sanitizeCallEndDetail(title || detailText || 'Invalid session config'),
    };
  }

  if (code === 1006 && (!category || category === 'generic')) {
    return {
      reason: 'network_dropped',
      detail: 'code 1006',
    };
  }

  if (code !== null && code !== 1000) {
    return {
      reason: 'upstream_closed',
      detail: sanitizeCallEndDetail(title ? `code ${code} · ${title}` : `code ${code}`),
    };
  }

  return {
    reason: 'error',
    detail: sanitizeCallEndDetail(title || detailText || null),
  };
}
