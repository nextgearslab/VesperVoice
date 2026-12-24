import type { LiveContextCompressionEvent } from './contextWindow.ts';
import type {
  LiveSeedGapKind,
  MemoryInjectionPreviewResult,
  SeededChatLine,
} from './memoryHelpers.ts';
import { formatCompactTokenCount } from './telemetry.ts';
import type { TodayArcMidCallRefreshStatus } from './todayArc.ts';

export type ActiveCallContextSource = 'start_call' | 'manual_reconnect';

export interface ActiveCallContextSnapshot {
  personaId: string;
  engine: 'live' | 'duplex';
  capturedAtMs: number;
  source: ActiveCallContextSource;
  preview: MemoryInjectionPreviewResult;
  todayArcVersionKey: string;
  seededTranscriptLines: number;
  /** Exact time & elapsed-gap anchor lines injected into systemInstruction at capture time. */
  timeAnchorLine: string;
  gapAnchorLine: string;
  lastMessageAtMs: number | null;
  /** Exact seeded chat lines sent to Live 1 (empty on Duplex 1 or fresh 0-history Live 1). */
  seededLines: SeededChatLine[];
  seededEstimatedTokens: number;
  seedGapKind: LiveSeedGapKind;
  /** Exact final effective systemInstruction sent on the wire (never includes keys/tokens/handles). */
  effectiveSystemInstruction: string;
  effectiveSystemPromptTokens: number;
  hasCameoContinuity: boolean;
}

export interface PreCallContextDetails {
  engine: 'live' | 'duplex';
  capturedAtMs: number;
  timeAnchorLine: string;
  gapAnchorLine: string;
  lastMessageAtMs: number | null;
  seededLines: SeededChatLine[];
  seededEstimatedTokens: number;
  seedGapKind: LiveSeedGapKind;
  effectiveSystemInstruction: string;
  effectiveSystemPromptTokens: number;
  hasCameoContinuity: boolean;
  /** True in synced DB mode on Live 1 where cross-room cameo continuity is fetched async at Start Call. */
  mayFetchDbCameoContinuity: boolean;
}

export const MAX_SESSION_CONTEXT_EVENTS = 20;

export type SessionContextEventKind =
  | 'start_call'
  | 'compression_wipe'
  | 'mid_call_refresh_queued'
  | 'mid_call_refresh_sent'
  | 'mid_call_refresh_skipped'
  | 'mid_call_refresh_deferred'
  | 'mid_call_refresh_cancelled'
  | 'seamless_resume'
  | 'fallback_reseed'
  | 'manual_reconnect'
  | 'mid_call_arc_checkpoint'
  | 'call_ended';

export interface SessionContextEvent {
  id: string;
  kind: SessionContextEventKind;
  atMs: number;
  label: string;
  detail?: string;
}

const LIVE_RESUME_FRAMING_NOTE =
  '[Previous voice call history loaded as memory. Absorb this context silently and wait for me to speak — do not greet from scratch or mention loading memory.]';
const LIVE_RECONNECT_FRAMING_NOTE =
  '[Voice call reconnected cleanly — continue naturally from our recent conversation without mentioning the reconnect.]';

let sessionContextEventCounter = 0;

/**
 * Pure newest-first ring buffer helper (capped at `maxEntries`, default 20) for in-call
 * context events. Never mutates `prev`.
 */
export function appendSessionContextEvent(
  prev: readonly SessionContextEvent[],
  event: Omit<SessionContextEvent, 'id'>,
  maxEntries = MAX_SESSION_CONTEXT_EVENTS
): SessionContextEvent[] {
  const safeCap = Math.max(1, Math.floor(maxEntries));
  sessionContextEventCounter += 1;
  const nextEntry: SessionContextEvent = {
    id: `ctx-evt-${event.atMs}-${sessionContextEventCounter}`,
    kind: event.kind,
    atMs: event.atMs,
    label: event.label,
    ...(event.detail ? { detail: event.detail } : {}),
  };
  return [nextEntry, ...prev].slice(0, safeCap);
}

/**
 * Estimates approximate token count using the app's standard `Math.ceil(chars / 4)` heuristic.
 */
export function estimateTextTokens(text: string | null | undefined): number {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

/**
 * Estimates approximate token count for seeded Live 1 chat lines including the 1-line
 * server framing note prepended by `buildCaptionSeedTurns` in `liveConfig.ts`.
 */
export function estimateSeededChatTokens(
  lines: ReadonlyArray<Pick<SeededChatLine, 'text'>> | null | undefined,
  mode: 'resume_call' | 'reconnect' = 'resume_call'
): number {
  if (!Array.isArray(lines) || lines.length === 0) return 0;
  const bodyChars = lines.reduce(
    (sum, line) => sum + (typeof line?.text === 'string' ? line.text.trim().length : 0),
    0
  );
  if (bodyChars === 0) return 0;
  const framingLen =
    mode === 'reconnect' ? LIVE_RECONNECT_FRAMING_NOTE.length : LIVE_RESUME_FRAMING_NOTE.length;
  const newlineOverhead = lines.length;
  return Math.ceil((bodyChars + framingLen + newlineOverhead) / 4);
}

const FRAMING_LINE_PREFIX_PATTERN =
  /^\[(?:Past conversation from |PAST CONVERSATION — |End of past history — )/i;

export interface TimestampLookupCaptionLike {
  speaker?: string;
  role?: string;
  text?: string;
  kind?: string;
  createdAt?: string;
  timestamp?: number;
}

/**
 * Maps raw `{ speaker, text }` seeded transcript lines (e.g. from server `fallbackFresh`
 * or manual reconnect) into `SeededChatLine[]`, best-effort backfilling `createdAt` from
 * matching captions without ever fabricating timestamps.
 */
export function buildSeededLinesFromTranscript(
  rawLines: ReadonlyArray<{ speaker: 'user' | 'model'; text: string }> | null | undefined,
  personaName: string,
  captionsForTimestamps?: ReadonlyArray<TimestampLookupCaptionLike> | null
): SeededChatLine[] {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return [];
  const cleanPersonaName = personaName.trim() || 'Assistant';

  const lookupPool: Array<{ speaker: 'user' | 'model'; text: string; createdAt: string | null }> = [];
  if (Array.isArray(captionsForTimestamps)) {
    for (const c of captionsForTimestamps) {
      if (!c || c.kind === 'divider') continue;
      const role = typeof c.role === 'string' ? c.role : c.speaker;
      if (role !== 'user' && role !== 'model') continue;
      const text = typeof c.text === 'string' ? c.text.trim() : '';
      if (!text) continue;
      let createdAt: string | null = null;
      if (typeof c.createdAt === 'string' && Number.isFinite(Date.parse(c.createdAt))) {
        createdAt = new Date(Date.parse(c.createdAt)).toISOString();
      } else if (typeof c.timestamp === 'number' && Number.isFinite(c.timestamp)) {
        createdAt = new Date(c.timestamp).toISOString();
      }
      lookupPool.push({ speaker: role, text, createdAt });
    }
  }

  // Match backwards so repeated phrases pick the most recent matching caption once each
  let searchEndIdx = lookupPool.length - 1;
  const matchedTimestamps = new Array<string | null>(rawLines.length).fill(null);

  for (let i = rawLines.length - 1; i >= 0; i -= 1) {
    const line = rawLines[i];
    if (!line || (line.speaker !== 'user' && line.speaker !== 'model')) continue;
    const trimmed = typeof line.text === 'string' ? line.text.trim() : '';
    if (!trimmed || FRAMING_LINE_PREFIX_PATTERN.test(trimmed)) continue;

    for (let j = searchEndIdx; j >= 0; j -= 1) {
      if (lookupPool[j].speaker === line.speaker && lookupPool[j].text === trimmed) {
        matchedTimestamps[i] = lookupPool[j].createdAt;
        searchEndIdx = j - 1;
        break;
      }
    }
  }

  const out: SeededChatLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (!line || (line.speaker !== 'user' && line.speaker !== 'model')) continue;
    const text = typeof line.text === 'string' ? line.text.trim() : '';
    if (!text) continue;
    const isFramingNote = line.speaker === 'user' && FRAMING_LINE_PREFIX_PATTERN.test(text);
    out.push({
      role: line.speaker,
      speaker: isFramingNote ? 'Context Note' : line.speaker === 'user' ? 'You' : cleanPersonaName,
      text,
      createdAt: matchedTimestamps[i],
      ...(isFramingNote ? { isFramingNote: true } : {}),
    });
  }

  return out;
}

export interface LiveSessionResetEvent {
  kind: 'fallback_reseed' | 'manual_reconnect';
  atMs: number;
  seededLines: number;
}

export interface LiveCompressionStats {
  totalWipesThisCall: number;
  lastWipe: LiveContextCompressionEvent | null;
  lastSessionReset: LiveSessionResetEvent | null;
  lastSeamlessResumeAtMs: number | null;
}

export function createEmptyLiveCompressionStats(): LiveCompressionStats {
  return {
    totalWipesThisCall: 0,
    lastWipe: null,
    lastSessionReset: null,
    lastSeamlessResumeAtMs: null,
  };
}

export interface MemoryInjectionPreviewDiff {
  hasChanges: boolean;
  tokenDelta: number;
  memoryEnabledChanged: boolean;
  todayArcChanged: boolean;
  personaChanged: boolean;
  globalChanged: boolean;
  recapsChanged: boolean;
  summaryTags: string[];
}

function linesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Compares the exact Start Call / Reconnect MemoryInjectionPreviewResult snapshot against the
 * current live store preview to detect real divergence without false positives.
 */
export function diffMemoryInjectionPreviews(
  sessionPreview: MemoryInjectionPreviewResult,
  livePreview: MemoryInjectionPreviewResult
): MemoryInjectionPreviewDiff {
  const memoryEnabledChanged = sessionPreview.memoryEnabled !== livePreview.memoryEnabled;
  const todayArcChanged =
    sessionPreview.todayArcEnabled !== livePreview.todayArcEnabled ||
    !linesEqual(sessionPreview.todayArcLines, livePreview.todayArcLines);
  const personaChanged = sessionPreview.personaText !== livePreview.personaText;
  const globalChanged =
    sessionPreview.includeGlobal !== livePreview.includeGlobal ||
    sessionPreview.globalText !== livePreview.globalText;
  const recapsChanged =
    sessionPreview.injectRecaps !== livePreview.injectRecaps ||
    !linesEqual(sessionPreview.recapLines, livePreview.recapLines);

  const hasChanges =
    memoryEnabledChanged ||
    todayArcChanged ||
    personaChanged ||
    globalChanged ||
    recapsChanged ||
    sessionPreview.memoryBlock !== livePreview.memoryBlock;

  const tokenDelta = livePreview.estimatedTokens - sessionPreview.estimatedTokens;
  const summaryTags: string[] = [];

  if (memoryEnabledChanged) {
    summaryTags.push(livePreview.memoryEnabled ? 'Memory turned ON' : 'Memory turned OFF');
  } else {
    if (todayArcChanged) {
      if (!livePreview.todayArcEnabled && sessionPreview.todayArcEnabled) {
        summaryTags.push("Today's Arc paused");
      } else if (
        sessionPreview.todayArcBeatCount > 0 &&
        livePreview.todayArcBeatCount === 0
      ) {
        summaryTags.push(`Today's Arc: ${sessionPreview.todayArcBeatCount} → 0 (cleared)`);
      } else {
        summaryTags.push(
          `Today's Arc: ${sessionPreview.todayArcBeatCount} → ${livePreview.todayArcBeatCount} ${
            livePreview.todayArcBeatCount === 1 ? 'beat' : 'beats'
          }`
        );
      }
    }
    if (personaChanged) {
      summaryTags.push('Persona Memory edited');
    }
    if (globalChanged) {
      if (sessionPreview.includeGlobal !== livePreview.includeGlobal) {
        summaryTags.push(livePreview.includeGlobal ? 'Global turned ON' : 'Global turned OFF');
      } else {
        summaryTags.push('Global Memory edited');
      }
    }
    if (recapsChanged) {
      if (sessionPreview.injectRecaps !== livePreview.injectRecaps) {
        summaryTags.push(livePreview.injectRecaps ? 'Recaps turned ON' : 'Recaps turned OFF');
      } else {
        summaryTags.push(`Recaps: ${sessionPreview.recapCount} → ${livePreview.recapCount}`);
      }
    }
  }

  if (hasChanges && tokenDelta !== 0) {
    const sign = tokenDelta > 0 ? '+' : '';
    summaryTags.push(`${sign}${tokenDelta}t`);
  }

  return {
    hasChanges,
    tokenDelta,
    memoryEnabledChanged,
    todayArcChanged,
    personaChanged,
    globalChanged,
    recapsChanged,
    summaryTags,
  };
}

/**
 * Formats a wall-clock millisecond timestamp into a crisp short local time like "6:05 PM".
 */
export function formatShortClockTime(atMs: number | null | undefined, timeZone?: string): string {
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs <= 0) {
    return '';
  }
  const date = new Date(atMs);
  if (!Number.isFinite(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(timeZone ? { timeZone } : {}),
  };
  try {
    return new Intl.DateTimeFormat('en-US', opts)
      .format(date)
      .replace(/[\u00a0\u202f]+/g, ' ')
      .trim();
  } catch {
    const { timeZone: _ignored, ...fallbackOpts } = opts;
    void _ignored;
    return new Intl.DateTimeFormat('en-US', fallbackOpts)
      .format(date)
      .replace(/[\u00a0\u202f]+/g, ' ')
      .trim();
  }
}

export interface CoveredSummaryTimestampLike {
  startedAt?: string | null;
  createdAt?: string | null;
}

/**
 * Returns the formatted local short clock time (e.g. "7:51 PM") of the latest call recap
 * covered by Today's Arc (preferring `startedAt ?? createdAt` to match the Call Journal card),
 * scanning all items so it is order-independent.
 */
export function formatLatestCoveredSummaryClock(
  entries:
    | ReadonlyArray<CoveredSummaryTimestampLike | { summary: CoveredSummaryTimestampLike }>
    | null
    | undefined,
  timeZone?: string
): string {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  let latestMs: number | null = null;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const item =
      'summary' in entry && entry.summary && typeof entry.summary === 'object'
        ? entry.summary
        : (entry as CoveredSummaryTimestampLike);
    const iso = item.startedAt ?? item.createdAt;
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    if (latestMs === null || ms > latestMs) {
      latestMs = ms;
    }
  }
  return latestMs !== null ? formatShortClockTime(latestMs, timeZone) : '';
}

/**
 * Formats a wall-clock millisecond timestamp with seconds (e.g. "6:05:12 PM") for compact
 * in-call session event logs.
 */
export function formatShortClockTimeWithSeconds(
  atMs: number | null | undefined,
  timeZone?: string
): string {
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs <= 0) {
    return '';
  }
  const date = new Date(atMs);
  if (!Number.isFinite(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    ...(timeZone ? { timeZone } : {}),
  };
  try {
    return new Intl.DateTimeFormat('en-US', opts)
      .format(date)
      .replace(/[\u00a0\u202f]+/g, ' ')
      .trim();
  } catch {
    const { timeZone: _ignored, ...fallbackOpts } = opts;
    void _ignored;
    return new Intl.DateTimeFormat('en-US', fallbackOpts)
      .format(date)
      .replace(/[\u00a0\u202f]+/g, ' ')
      .trim();
  }
}

/**
 * Formats elapsed time since the last compression wipe or session reset into compact
 * single-token forms: "<1m", "4m", "1h", "1h 5m".
 */
export function formatCompactWipeAge(
  atMs: number | null | undefined,
  nowMs: number = Date.now()
): string | null {
  if (
    typeof atMs !== 'number' ||
    !Number.isFinite(atMs) ||
    atMs <= 0 ||
    !Number.isFinite(nowMs)
  ) {
    return null;
  }
  const diffSec = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (diffSec < 60) {
    return '<1m';
  }
  const totalMins = Math.floor(diffSec / 60);
  if (totalMins < 60) {
    return `${totalMins}m`;
  }
  const hours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

/**
 * Formats the exact expanded telemetry detail string for the latest 14k -> 8k wipe,
 * e.g. "Last wipe: 6:05 PM (13.8k→8.1k) · 3 wipes".
 */
export function formatLastWipeSummary(
  stats: LiveCompressionStats | null | undefined,
  timeZone?: string
): string | null {
  if (!stats || stats.totalWipesThisCall <= 0 || !stats.lastWipe) {
    return null;
  }
  const timeStr = formatShortClockTime(stats.lastWipe.atMs, timeZone);
  const hasTokenDrop =
    stats.lastWipe.beforeTokens > 0 && stats.lastWipe.afterTokens > 0;
  const dropStr = hasTokenDrop
    ? ` (${formatCompactTokenCount(stats.lastWipe.beforeTokens)}→${formatCompactTokenCount(
        stats.lastWipe.afterTokens
      )})`
    : ' (14k→8k)';
  const countStr =
    stats.totalWipesThisCall === 1 ? '1 wipe' : `${stats.totalWipesThisCall} wipes`;
  return `Last wipe: ${timeStr || 'just now'}${dropStr} · ${countStr}`;
}

export type MidCallRefreshDisplayTone = 'muted' | 'indigo' | 'good' | 'amber';

export interface MidCallRefreshDisplay {
  tone: MidCallRefreshDisplayTone;
  label: string;
  detail: string | null;
  isWipedSinceRefresh: boolean;
}

/**
 * Derives a crisp, truthful status line for Live 1's Mid-call refresh (`silent_context`).
 * Priority order ensures an actively queued refresh NEVER looks stale behind a prior wipe.
 */
export function deriveMidCallRefreshDisplay(input: {
  isLive1: boolean;
  memoryEnabled: boolean;
  todayArcEnabled: boolean;
  midCallRefreshEnabled: boolean;
  refreshStatus: TodayArcMidCallRefreshStatus | null | undefined;
  lastWipeAtMs: number | null | undefined;
  timeZone?: string;
}): MidCallRefreshDisplay {
  if (!input.isLive1) {
    return {
      tone: 'muted',
      label: 'Live 1 only',
      detail: 'Duplex 1 uses the Start Call snapshot without sliding compression or mid-call refresh.',
      isWipedSinceRefresh: false,
    };
  }

  const status = input.refreshStatus ?? {
    status: 'idle' as const,
    refreshedAtMs: null,
    beatsCount: 0,
    estimatedTokens: 0,
    lastSkipReason: null,
    lastAttemptAtMs: null,
  };

  const hasValidWipe =
    typeof input.lastWipeAtMs === 'number' &&
    Number.isFinite(input.lastWipeAtMs) &&
    input.lastWipeAtMs > 0;
  const wipeTimeStr = hasValidWipe
    ? formatShortClockTime(input.lastWipeAtMs, input.timeZone)
    : '';
  const hasSentBefore =
    typeof status.refreshedAtMs === 'number' &&
    Number.isFinite(status.refreshedAtMs) &&
    status.refreshedAtMs > 0;
  const sentTimeStr = hasSentBefore
    ? formatShortClockTime(status.refreshedAtMs, input.timeZone)
    : '';
  const wipedSinceLastSent = Boolean(
    hasValidWipe && hasSentBefore && input.lastWipeAtMs! > status.refreshedAtMs!
  );
  const beatWord = status.beatsCount === 1 ? 'beat' : 'beats';

  // 1. Actively queued ALWAYS takes top priority so Noah never sees a stale "Wiped since..." state
  // while a fresh refresh is actively waiting for the 1.5s pause to flush.
  if (status.status === 'queued') {
    const queueMeta =
      status.beatsCount > 0
        ? `${status.beatsCount} ${beatWord}${status.estimatedTokens > 0 ? ` · ~${status.estimatedTokens}t` : ''}`
        : null;
    const detailParts: string[] = [];
    if (wipeTimeStr) {
      detailParts.push(`Triggered after ${wipeTimeStr} wipe`);
    }
    if (queueMeta) {
      detailParts.push(queueMeta);
    }
    return {
      tone: 'indigo',
      label: 'Queued · waiting for pause',
      detail: detailParts.length > 0 ? detailParts.join(' · ') : null,
      isWipedSinceRefresh: false,
    };
  }

  // 2. Toggle OFF (or Memory / Today's Arc disabled)
  if (!input.memoryEnabled || !input.todayArcEnabled || !input.midCallRefreshEnabled) {
    if (hasSentBefore) {
      return {
        tone: wipedSinceLastSent ? 'amber' : 'muted',
        label: wipedSinceLastSent
          ? `Off · wiped since ${sentTimeStr} refresh`
          : `Off · last sent ${sentTimeStr}`,
        detail: !input.midCallRefreshEnabled
          ? 'Mid-call refresh is off — Start Call system instruction stays pinned.'
          : "Memory or Today's Arc is off for next call.",
        isWipedSinceRefresh: wipedSinceLastSent,
      };
    }
    return {
      tone: 'muted',
      label: 'Off (Start Call only)',
      detail: 'Mid-call refresh is off — Start Call system instruction stays pinned across wipes.',
      isWipedSinceRefresh: false,
    };
  }

  // 3. Last refresh sent, then a NEWER compression wipe occurred after it
  if (wipedSinceLastSent) {
    const skipHint =
      status.lastSkipReason === 'cooldown'
        ? 'Latest wipe hit 90s cooldown'
        : status.lastSkipReason === 'no_new_beats'
          ? 'No new beats since that refresh'
          : status.lastSkipReason === 'expired_busy'
            ? 'Retry deferred (call stayed busy)'
            : status.lastSkipReason === 'cancelled_rollover'
              ? 'Retry cancelled by rollover'
              : 'Older mid-call refresh may have been trimmed by the wipe';
    return {
      tone: 'amber',
      label: `Wiped since ${sentTimeStr} refresh`,
      detail: wipeTimeStr ? `${skipHint} (wipe ${wipeTimeStr})` : skipHint,
      isWipedSinceRefresh: true,
    };
  }

  // 4. Deferred because the call stayed continuously busy for 45s
  if (status.status === 'deferred' || status.lastSkipReason === 'expired_busy') {
    return {
      tone: 'amber',
      label: 'Deferred (call stayed busy)',
      detail: hasSentBefore
        ? `No 1.5s pause within 45s · last sent ${sentTimeStr}`
        : 'No 1.5s pause within 45s window after wipe',
      isWipedSinceRefresh: false,
    };
  }

  // 5. Skipped due to 90s cooldown, no new beats, or rollover cancellation
  if (status.status === 'skipped' && status.lastSkipReason) {
    if (status.lastSkipReason === 'cooldown') {
      return {
        tone: 'amber',
        label: 'Skipped · 90s cooldown',
        detail: hasSentBefore ? `Last sent ${sentTimeStr}` : 'Waiting for 90s cooldown between refreshes',
        isWipedSinceRefresh: false,
      };
    }
    if (status.lastSkipReason === 'cancelled_rollover') {
      return {
        tone: 'amber',
        label: 'Cancelled on rollover',
        detail: hasSentBefore ? `Last sent ${sentTimeStr}` : 'Queued refresh dropped when session rolled over',
        isWipedSinceRefresh: false,
      };
    }
    if (status.lastSkipReason === 'no_new_beats') {
      return {
        tone: 'good',
        label: hasSentBefore ? `Sent ${sentTimeStr} · up to date` : 'Up to date (no new beats)',
        detail: hasSentBefore
          ? `${status.beatsCount} ${beatWord} · ~${status.estimatedTokens}t (no new beats since)`
          : 'Start Call already holds the latest Today’s Arc beats',
        isWipedSinceRefresh: false,
      };
    }
  }

  // 6. Sent and still fresh (no wipe since)
  if (status.status === 'sent' && hasSentBefore) {
    return {
      tone: 'good',
      label: `Sent ${sentTimeStr}`,
      detail:
        status.beatsCount > 0
          ? `${status.beatsCount} ${beatWord} · ~${status.estimatedTokens}t silently re-anchored`
          : 'Silently re-anchored after wipe',
      isWipedSinceRefresh: false,
    };
  }

  // 7. Armed & idle
  return {
    tone: 'muted',
    label: 'Armed (on 14k→8k wipe)',
    detail: hasValidWipe
      ? `Last wipe ${wipeTimeStr} · fires when new beats exist`
      : 'Silently re-anchors new Today’s Arc beats after compression when idle',
    isWipedSinceRefresh: false,
  };
}

export interface AnchoredPopoverRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface AnchoredPopoverPositionInput {
  anchorRect: AnchoredPopoverRect;
  popoverWidth: number;
  popoverHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}

export interface AnchoredPopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
  placement: 'below' | 'above';
}

/**
 * Computes viewport-clamped `top`, `left`, and `maxHeight` for an anchored popover
 * that may be triggered from either the top Persona Header (opens below) or a bottom dock
 * (opens above), staying strictly inside the viewport down to 360px mobile.
 */
export function computeAnchoredPopoverPosition(
  input: AnchoredPopoverPositionInput
): AnchoredPopoverPosition {
  const margin =
    typeof input.margin === 'number' && Number.isFinite(input.margin) && input.margin >= 0
      ? input.margin
      : 12;
  const gap =
    typeof input.gap === 'number' && Number.isFinite(input.gap) && input.gap >= 0
      ? input.gap
      : 10;

  const vw = Number.isFinite(input.viewportWidth) && input.viewportWidth > 0 ? input.viewportWidth : 390;
  const vh = Number.isFinite(input.viewportHeight) && input.viewportHeight > 0 ? input.viewportHeight : 800;
  const width = Math.max(
    120,
    Math.min(
      Number.isFinite(input.popoverWidth) && input.popoverWidth > 0 ? input.popoverWidth : 368,
      Math.max(120, vw - margin * 2)
    )
  );
  const measuredHeight =
    Number.isFinite(input.popoverHeight) && input.popoverHeight > 0 ? input.popoverHeight : 320;

  // Horizontal alignment: align left edge when trigger sits in left half of viewport,
  // right edge when in right half, then strictly clamp inside [margin, vw - width - margin].
  const anchorCenterX = (input.anchorRect.left + input.anchorRect.right) / 2;
  const preferredLeft =
    anchorCenterX <= vw / 2 ? input.anchorRect.left : input.anchorRect.right - width;
  const maxLeft = Math.max(margin, vw - width - margin);
  const left = Math.round(Math.max(margin, Math.min(preferredLeft, maxLeft)));

  // Vertical placement: prefer below when trigger is in upper half (e.g. top header),
  // prefer above when trigger is in lower half (e.g. bottom dock).
  const anchorCenterY = (input.anchorRect.top + input.anchorRect.bottom) / 2;
  const spaceBelow = Math.max(0, vh - input.anchorRect.bottom - gap - margin);
  const spaceAbove = Math.max(0, input.anchorRect.top - gap - margin);

  const preferBelow = anchorCenterY <= vh / 2;
  const useBelow = preferBelow
    ? spaceBelow >= Math.min(measuredHeight, 220) || spaceBelow >= spaceAbove
    : !(spaceAbove >= Math.min(measuredHeight, 220) || spaceAbove >= spaceBelow);

  if (useBelow) {
    const available = Math.max(160, Math.min(540, vh - input.anchorRect.bottom - gap - margin));
    const clampedHeight = Math.min(measuredHeight, available);
    const maxTop = Math.max(margin, vh - clampedHeight - margin);
    const top = Math.round(Math.max(margin, Math.min(input.anchorRect.bottom + gap, maxTop)));
    return {
      top,
      left,
      maxHeight: Math.round(Math.max(160, Math.min(540, vh - top - margin))),
      placement: 'below',
    };
  }

  const available = Math.max(160, Math.min(540, input.anchorRect.top - gap - margin));
  const clampedHeight = Math.min(measuredHeight, available);
  const top = Math.round(Math.max(margin, input.anchorRect.top - clampedHeight - gap));
  return {
    top,
    left,
    maxHeight: Math.round(Math.max(160, Math.min(540, input.anchorRect.top - gap - top))),
    placement: 'above',
  };
}
