import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import type { CaptionEntry } from './captions.ts';

export const TODAY_ARC_SLEEP_GAP_MS = 5 * 60 * 60 * 1000;
export const TODAY_ARC_MID_CALL_TURN_THRESHOLD = 55;
export const TODAY_ARC_COMPRESSION_MIN_TURNS = 15;
export const TODAY_ARC_CALL_END_MIN_TURNS = 8;
export const TODAY_ARC_MAX_BEATS = 8;
export const TODAY_ARC_COMPACT_OLDEST_COUNT = 3;
export const TODAY_ARC_MAX_BEAT_CHARS = 220;
export const TODAY_ARC_MAX_BLOCK_CHARS = 1600;
export const TODAY_ARC_MAX_CHECKPOINT_FETCH_ROWS = 120;
export const TODAY_ARC_SILENT_IDLE_SETTLE_MS = 1500;
export const TODAY_ARC_MID_CALL_COOLDOWN_MS = 90_000;
export const TODAY_ARC_SILENT_QUEUE_EXPIRE_MS = 45_000;
export const TODAY_ARC_SILENT_MAX_CHARS = 2500;

export type TodayArcCheckpointTrigger = 'mid_call' | 'compression' | 'call_end';

export type TodayArcMidCallSkipReason =
  | 'cooldown'
  | 'no_new_beats'
  | 'expired_busy'
  | 'cancelled_rollover';

export interface TodayArcMidCallRefreshStatus {
  status: 'idle' | 'queued' | 'sent' | 'deferred' | 'skipped';
  refreshedAtMs: number | null;
  beatsCount: number;
  estimatedTokens: number;
  refreshedLines?: string[];
  lastSkipReason?: TodayArcMidCallSkipReason | null;
  lastAttemptAtMs?: number | null;
}

export interface TodayArcBeat {
  id: string;
  timeLabel: string;
  startedAt: string;
  endedAt: string;
  summary: string;
  turnCount: number;
  compacted?: boolean;
  createdAt: string;
}

export interface PersonaTodayArcState {
  personaId: string;
  beats: TodayArcBeat[];
  wakingDayStartedAt: string | null;
  lastActivityAt: string | null;
  lastSummarizedMessageId: string | null;
  lastSummarizedCreatedAt: string | null;
  updatedAt: string | null;
}

export interface TodayArcMessageRow {
  id: string;
  speaker: 'user' | 'model';
  text: string;
  createdAt: string;
}

function toValidTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function toIsoStringOrNull(value: unknown): string | null {
  const ms = toValidTimestampMs(value);
  return ms !== null ? new Date(ms).toISOString() : null;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createEmptyTodayArcState(personaId: string): PersonaTodayArcState {
  return {
    personaId,
    beats: [],
    wakingDayStartedAt: null,
    lastActivityAt: null,
    lastSummarizedMessageId: null,
    lastSummarizedCreatedAt: null,
    updatedAt: null,
  };
}

export function sanitizeTodayArcSummary(raw: unknown, maxChars = TODAY_ARC_MAX_BEAT_CHARS): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^(?:[-*•–—]\s+)+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function generateTodayArcBeatId(existingIds: ReadonlySet<string>, seedText = ''): string {
  const base = `arc_${fnv1aHex(`${seedText}|${Date.now()}|${Math.random().toString(36).slice(2, 8)}`)}`;
  let candidate = base;
  let suffix = 1;
  while (existingIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function sanitizeTodayArcBeat(raw: unknown): TodayArcBeat | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const summary = sanitizeTodayArcSummary(obj.summary, TODAY_ARC_MAX_BEAT_CHARS);
  if (!summary) return null;

  const createdAt = toIsoStringOrNull(obj.createdAt) ?? new Date().toISOString();
  const startedAt = toIsoStringOrNull(obj.startedAt) ?? createdAt;
  const endedAt = toIsoStringOrNull(obj.endedAt) ?? startedAt;
  const rawTimeLabel =
    typeof obj.timeLabel === 'string'
      ? obj.timeLabel.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48)
      : '';
  const timeLabel = rawTimeLabel || formatTodayArcTimeRange(startedAt, endedAt);

  const rawTurnCount = Number(obj.turnCount);
  const turnCount =
    Number.isFinite(rawTurnCount) && rawTurnCount > 0
      ? Math.min(100_000, Math.floor(rawTurnCount))
      : 0;

  const rawId =
    typeof obj.id === 'string'
      ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
      : '';
  const id = rawId || `arc_${fnv1aHex(`${startedAt}|${summary}`)}`;

  return {
    id,
    timeLabel,
    startedAt,
    endedAt,
    summary,
    turnCount,
    ...(obj.compacted === true ? { compacted: true } : {}),
    createdAt,
  };
}

export function sanitizeTodayArcBeats(raw: unknown): TodayArcBeat[] {
  if (!Array.isArray(raw)) return [];
  const usedIds = new Set<string>();
  const cleaned: TodayArcBeat[] = [];
  for (const item of raw) {
    const beat = sanitizeTodayArcBeat(item);
    if (!beat) continue;
    let uniqueId = beat.id;
    let suffix = 1;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${beat.id.slice(0, 56)}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(uniqueId);
    cleaned.push({ ...beat, id: uniqueId });
  }
  return cleaned.slice(-TODAY_ARC_MAX_BEATS);
}

export function sanitizeTodayArcState(
  raw: unknown,
  fallbackPersonaId: string
): PersonaTodayArcState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyTodayArcState(fallbackPersonaId);
  }
  const obj = raw as Record<string, unknown>;
  const personaId =
    typeof obj.personaId === 'string' && obj.personaId.trim()
      ? obj.personaId.trim().slice(0, 120)
      : typeof obj.persona_id === 'string' && obj.persona_id.trim()
        ? obj.persona_id.trim().slice(0, 120)
        : fallbackPersonaId;
  const beats = sanitizeTodayArcBeats(obj.beats ?? obj.beats_json);
  const wakingDayStartedAt = toIsoStringOrNull(
    obj.wakingDayStartedAt ?? obj.waking_day_started_at
  );
  const lastActivityAt = toIsoStringOrNull(obj.lastActivityAt ?? obj.last_activity_at);
  const rawMsgId = obj.lastSummarizedMessageId ?? obj.last_summarized_message_id;
  const lastSummarizedMessageId =
    typeof rawMsgId === 'string' && rawMsgId.trim().length > 0
      ? rawMsgId.trim().slice(0, 140)
      : null;
  const lastSummarizedCreatedAt = toIsoStringOrNull(
    obj.lastSummarizedCreatedAt ?? obj.last_summarized_created_at
  );
  const updatedAt = toIsoStringOrNull(obj.updatedAt ?? obj.updated_at);

  return {
    personaId,
    beats,
    wakingDayStartedAt,
    lastActivityAt,
    lastSummarizedMessageId,
    lastSummarizedCreatedAt,
    updatedAt,
  };
}

function normalizeTimeSpaces(value: string): string {
  return value.replace(/[\u00a0\u202f]+/g, ' ').trim();
}

function formatClockTime(date: Date, timeZone?: string): { label: string; period: string; timeOnly: string } {
  const opts: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(timeZone ? { timeZone } : {}),
  };
  let formatted = '';
  try {
    formatted = normalizeTimeSpaces(new Intl.DateTimeFormat('en-US', opts).format(date));
  } catch {
    const { timeZone: _ignored, ...fallbackOpts } = opts;
    void _ignored;
    formatted = normalizeTimeSpaces(new Intl.DateTimeFormat('en-US', fallbackOpts).format(date));
  }
  const match = /^(\d{1,2}:\d{2})\s*(AM|PM)$/i.exec(formatted);
  if (match) {
    return {
      label: `${match[1]} ${match[2].toUpperCase()}`,
      timeOnly: match[1],
      period: match[2].toUpperCase(),
    };
  }
  return { label: formatted, timeOnly: formatted, period: '' };
}

/**
 * Formats a crisp local time range label for a Today's Arc beat (e.g. "9:15 AM",
 * "9:15–10:10 AM", or "11:40 AM–12:15 PM").
 */
export function formatTodayArcTimeRange(
  startedAt: Date | number | string | null | undefined,
  endedAt?: Date | number | string | null | undefined,
  timeZone?: string
): string {
  const startMs = toValidTimestampMs(startedAt);
  if (startMs === null) return '';
  const endMs = toValidTimestampMs(endedAt) ?? startMs;
  const startClock = formatClockTime(new Date(startMs), timeZone);
  const endClock = formatClockTime(new Date(Math.max(startMs, endMs)), timeZone);

  if (startClock.label === endClock.label) {
    return startClock.label;
  }
  if (startClock.period && startClock.period === endClock.period) {
    return `${startClock.timeOnly}–${endClock.label}`;
  }
  return `${startClock.label}–${endClock.label}`;
}

/**
 * Determines whether the waking-day Today's Arc should reset due to a real sleep/inactivity gap
 * of >= 5 hours.
 * - Off-call: resets when `now - lastActivityAt >= sleepGapMs`.
 * - In an active call: NEVER wipes an Arc that was still valid when the call started
 *   (`callStartedAtMs - lastActivityAt < sleepGapMs`, including negative delta after a fresh
 *   beat is saved mid-call), while keeping an Arc that was ALREADY expired BEFORE the call
 *   started (`callStartedAtMs - lastActivityAt >= sleepGapMs`) expired so stale yesterday
 *   beats never resurrect mid-call.
 * - Backwards compatibility: if `isInActiveCall` is true and `callStartedAtMs` is omitted/null,
 *   returns `false`.
 */
export function shouldResetTodayArcForSleepGap(input: {
  lastActivityAt?: Date | number | string | null;
  now?: Date | number | string | null;
  isInActiveCall?: boolean;
  callStartedAtMs?: number | null;
  sleepGapMs?: number;
}): boolean {
  const lastMs = toValidTimestampMs(input.lastActivityAt);
  if (lastMs === null) {
    return false;
  }
  const threshold =
    typeof input.sleepGapMs === 'number' && Number.isFinite(input.sleepGapMs) && input.sleepGapMs > 0
      ? input.sleepGapMs
      : TODAY_ARC_SLEEP_GAP_MS;

  if (input.isInActiveCall === true) {
    if (typeof input.callStartedAtMs === 'number' && Number.isFinite(input.callStartedAtMs)) {
      return input.callStartedAtMs - lastMs >= threshold;
    }
    return false;
  }

  const nowMs = toValidTimestampMs(input.now) ?? Date.now();
  return nowMs - lastMs >= threshold;
}

/**
 * Resolves the currently active waking-day beats for prompt injection or UI display.
 * When >= 5 hours have elapsed since `lastActivityAt` (either off-call vs `now`, or already
 * expired before `callStartedAtMs` when in an active call), returns an empty active beat list
 * so stale yesterday beats never leak into Start Call, Reconnect, Mid-call refresh, or UI.
 */
export function resolveActiveTodayArc(
  state: PersonaTodayArcState | null | undefined,
  options: {
    now?: Date | number | string | null;
    isInActiveCall?: boolean;
    callStartedAtMs?: number | null;
    sleepGapMs?: number;
  } = {}
): {
  beats: TodayArcBeat[];
  wakingDayStartedAt: string | null;
  lastActivityAt: string | null;
  expiredBySleepGap: boolean;
} {
  if (!state || !Array.isArray(state.beats) || state.beats.length === 0) {
    return {
      beats: [],
      wakingDayStartedAt: null,
      lastActivityAt: state?.lastActivityAt ?? null,
      expiredBySleepGap: false,
    };
  }

  const effectiveLastActivity =
    state.lastActivityAt ?? state.beats[state.beats.length - 1]?.endedAt ?? null;
  const expired = shouldResetTodayArcForSleepGap({
    lastActivityAt: effectiveLastActivity,
    now: options.now,
    isInActiveCall: options.isInActiveCall,
    callStartedAtMs: options.callStartedAtMs,
    sleepGapMs: options.sleepGapMs,
  });

  if (expired) {
    return {
      beats: [],
      wakingDayStartedAt: null,
      lastActivityAt: effectiveLastActivity,
      expiredBySleepGap: true,
    };
  }

  return {
    beats: state.beats,
    wakingDayStartedAt: state.wakingDayStartedAt ?? state.beats[0]?.startedAt ?? null,
    lastActivityAt: effectiveLastActivity,
    expiredBySleepGap: false,
  };
}

export interface SliceLatestWakingDayResult {
  messages: TodayArcMessageRow[];
  shouldResetWakingDay: boolean;
  firstMessageAt: string | null;
  lastMessage: TodayArcMessageRow | null;
}

/**
 * Scans an ordered chronological batch of unsummarized messages (oldest -> newest) for any
 * >= 5-hour sleep gap — BOTH between `lastActivityAt` and `rows[0]` AND between consecutive
 * messages inside `rows` (catching leftover < 8-turn tails from before sleep!).
 *
 * Strictly protects unbroken active calls: when `isInActiveCall` is true and a gap occurs
 * strictly AFTER `callStartedAt` (inside the same live call), it NEVER splits or resets.
 */
export function sliceLatestWakingDayMessages(
  rows: ReadonlyArray<TodayArcMessageRow>,
  options: {
    lastActivityAt?: Date | number | string | null;
    isInActiveCall?: boolean;
    callStartedAt?: Date | number | string | null;
    sleepGapMs?: number;
  } = {}
): SliceLatestWakingDayResult {
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      messages: [],
      shouldResetWakingDay: false,
      firstMessageAt: null,
      lastMessage: null,
    };
  }

  const threshold =
    typeof options.sleepGapMs === 'number' && Number.isFinite(options.sleepGapMs) && options.sleepGapMs > 0
      ? options.sleepGapMs
      : TODAY_ARC_SLEEP_GAP_MS;
  const isInActiveCall = options.isInActiveCall === true;
  const callStartedAtMs = toValidTimestampMs(options.callStartedAt);

  const isGapProtectedBySameCall = (earlierMs: number): boolean => {
    if (!isInActiveCall) return false;
    // If callStartedAt is unknown while mid-call, protect conservatively; if known,
    // only protect gaps whose earlier timestamp is already inside this active call.
    if (callStartedAtMs === null) return true;
    return earlierMs >= callStartedAtMs;
  };

  let lastSleepBreakIdx = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const prevMs = toValidTimestampMs(rows[i - 1].createdAt);
    const currMs = toValidTimestampMs(rows[i].createdAt);
    if (prevMs === null || currMs === null) continue;
    if (currMs - prevMs >= threshold && !isGapProtectedBySameCall(prevMs)) {
      lastSleepBreakIdx = i;
    }
  }

  if (lastSleepBreakIdx > 0) {
    const sliced = rows.slice(lastSleepBreakIdx);
    return {
      messages: sliced,
      shouldResetWakingDay: true,
      firstMessageAt: sliced[0]?.createdAt ?? null,
      lastMessage: sliced[sliced.length - 1] ?? null,
    };
  }

  // No intra-batch break — check gap between previous beat's lastActivityAt and rows[0]
  const lastActivityMs = toValidTimestampMs(options.lastActivityAt);
  const firstRowMs = toValidTimestampMs(rows[0].createdAt);
  const boundaryReset =
    lastActivityMs !== null &&
    firstRowMs !== null &&
    firstRowMs - lastActivityMs >= threshold &&
    !isGapProtectedBySameCall(lastActivityMs);

  return {
    messages: [...rows],
    shouldResetWakingDay: boundaryReset,
    firstMessageAt: rows[0].createdAt,
    lastMessage: rows[rows.length - 1],
  };
}

/**
 * Counts finalized, non-streaming, non-divider, non-cameo user/model turns strictly after
 * the persona's stored high-water mark (`lastSummarizedMessageId` / `lastSummarizedCreatedAt`),
 * falling back cleanly to `>= callStartedAtMs` when no high-water mark exists yet.
 */
export function countUnsummarizedTodayArcTurns(
  captions: ReadonlyArray<CaptionEntry>,
  options: {
    lastSummarizedMessageId?: string | null;
    lastSummarizedCreatedAt?: string | null;
    callStartedAtMs?: number | null;
  } = {}
): {
  turns: TodayArcMessageRow[];
  count: number;
} {
  if (!Array.isArray(captions) || captions.length === 0) {
    return { turns: [], count: 0 };
  }

  const spoken = captions.filter(
    (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
      Boolean(entry) &&
      entry.isFinal !== false &&
      !isDividerEntry(entry) &&
      !entry.cameoSpeaker &&
      (entry.speaker === 'user' || entry.speaker === 'model') &&
      typeof entry.text === 'string' &&
      entry.text.trim().length > 0
  );

  if (spoken.length === 0) {
    return { turns: [], count: 0 };
  }

  const hwmId =
    typeof options.lastSummarizedMessageId === 'string' && options.lastSummarizedMessageId.trim()
      ? options.lastSummarizedMessageId.trim()
      : null;
  const hwmMs = toValidTimestampMs(options.lastSummarizedCreatedAt);
  const callStartMs =
    typeof options.callStartedAtMs === 'number' && Number.isFinite(options.callStartedAtMs)
      ? options.callStartedAtMs
      : null;

  let eligible: Array<CaptionEntry & { speaker: 'user' | 'model' }>;

  if (hwmId) {
    const hwmIdx = spoken.findIndex((entry) => entry.id === hwmId);
    if (hwmIdx >= 0) {
      eligible = spoken.slice(hwmIdx + 1);
    } else if (hwmMs !== null) {
      eligible = spoken.filter((entry) => {
        const ts = resolveCaptionTimestamp(entry);
        return ts > hwmMs || (ts === hwmMs && entry.id > hwmId);
      });
    } else if (callStartMs !== null) {
      eligible = spoken.filter((entry) => resolveCaptionTimestamp(entry) >= callStartMs);
    } else {
      eligible = spoken;
    }
  } else if (hwmMs !== null) {
    eligible = spoken.filter((entry) => resolveCaptionTimestamp(entry) > hwmMs);
  } else if (callStartMs !== null) {
    eligible = spoken.filter((entry) => resolveCaptionTimestamp(entry) >= callStartMs);
  } else {
    eligible = spoken;
  }

  const turns: TodayArcMessageRow[] = eligible.map((entry) => ({
    id: entry.id,
    speaker: entry.speaker,
    text: entry.text.trim(),
    createdAt: new Date(resolveCaptionTimestamp(entry)).toISOString(),
  }));

  return { turns, count: turns.length };
}

export function getTodayArcMinTurnsForTrigger(trigger: TodayArcCheckpointTrigger): number {
  if (trigger === 'mid_call') return TODAY_ARC_MID_CALL_TURN_THRESHOLD;
  if (trigger === 'compression') return TODAY_ARC_COMPRESSION_MIN_TURNS;
  return TODAY_ARC_CALL_END_MIN_TURNS;
}

export function shouldTriggerTodayArcCheckpoint(input: {
  trigger: TodayArcCheckpointTrigger;
  unsummarizedTurnCount: number;
  memoryEnabled: boolean;
  todayArcEnabled: boolean;
  isInFlight: boolean;
}): boolean {
  if (!input.memoryEnabled || !input.todayArcEnabled || input.isInFlight) {
    return false;
  }
  const minTurns = getTodayArcMinTurnsForTrigger(input.trigger);
  return Number.isFinite(input.unsummarizedTurnCount) && input.unsummarizedTurnCount >= minTurns;
}

/**
 * Formats Today's Arc beats as compact single-line chronological bullets for prompt injection
 * (`- [9:15–10:10 AM] <summary>`), strictly respecting `maxChars` (~250–400 tok).
 */
export function formatTodayArcPromptLines(
  beats: ReadonlyArray<TodayArcBeat>,
  maxChars = TODAY_ARC_MAX_BLOCK_CHARS
): string[] {
  if (!Array.isArray(beats) || beats.length === 0) return [];
  const rawLines = beats
    .map((beat) => {
      const summary = sanitizeTodayArcSummary(beat.summary, TODAY_ARC_MAX_BEAT_CHARS);
      if (!summary) return '';
      const timeTag = beat.timeLabel?.trim() || formatTodayArcTimeRange(beat.startedAt, beat.endedAt);
      return timeTag ? `- [${timeTag}] ${summary}` : `- ${summary}`;
    })
    .filter((line) => line.length > 0);

  if (rawLines.length === 0) return [];

  // Keep newest beats prioritized if total chars ever exceed `maxChars`
  const keptReversed: string[] = [];
  let charCount = 0;
  for (let i = rawLines.length - 1; i >= 0; i -= 1) {
    const line = rawLines[i];
    const extra = (keptReversed.length > 0 ? 1 : 0) + line.length;
    if (charCount + extra > maxChars && keptReversed.length > 0) {
      break;
    }
    keptReversed.push(line.slice(0, maxChars));
    charCount += extra;
  }
  return keptReversed.reverse();
}

/**
 * Appends a new beat to existing waking-day beats while enforcing `TODAY_ARC_MAX_BEATS` (8)
 * and `TODAY_ARC_MAX_BLOCK_CHARS` (~400 tok):
 * - If appending exceeds 8 beats and `compactedEarlySummary` is provided by Flash-Lite, folds
 *   the oldest 3 beats into 1 `compacted: true` beat spanning their combined time range.
 * - Deterministic fallback: if still over 8 beats or over char budget, merges/prunes the
 *   oldest beat cleanly so injected context stays strictly bounded.
 */
export function applyTodayArcCheckpointBeats(
  existingBeats: ReadonlyArray<TodayArcBeat>,
  newBeat: TodayArcBeat,
  options: {
    compactedEarlySummary?: string | null;
    timeZone?: string;
    maxBeats?: number;
    maxBlockChars?: number;
  } = {}
): TodayArcBeat[] {
  const maxBeats = Math.max(2, Math.floor(options.maxBeats ?? TODAY_ARC_MAX_BEATS));
  const maxBlockChars = Math.max(400, Math.floor(options.maxBlockChars ?? TODAY_ARC_MAX_BLOCK_CHARS));
  const base = existingBeats.filter((b) => b && b.id !== newBeat.id);
  const usedIds = new Set(base.map((b) => b.id));
  usedIds.add(newBeat.id);

  let next: TodayArcBeat[];
  const cleanCompacted = sanitizeTodayArcSummary(options.compactedEarlySummary, TODAY_ARC_MAX_BEAT_CHARS);

  if (base.length >= maxBeats && base.length >= TODAY_ARC_COMPACT_OLDEST_COUNT && cleanCompacted) {
    const oldestSlice = base.slice(0, TODAY_ARC_COMPACT_OLDEST_COUNT);
    const remaining = base.slice(TODAY_ARC_COMPACT_OLDEST_COUNT);
    const earliestStart = oldestSlice[0].startedAt;
    const latestEnd = oldestSlice[oldestSlice.length - 1].endedAt;
    const totalTurns = oldestSlice.reduce((sum, b) => sum + Math.max(0, b.turnCount || 0), 0);
    const compactedBeat: TodayArcBeat = {
      id: generateTodayArcBeatId(usedIds, cleanCompacted),
      timeLabel: formatTodayArcTimeRange(earliestStart, latestEnd, options.timeZone),
      startedAt: earliestStart,
      endedAt: latestEnd,
      summary: cleanCompacted,
      turnCount: totalTurns,
      compacted: true,
      createdAt: newBeat.createdAt,
    };
    next = [compactedBeat, ...remaining, newBeat];
  } else {
    next = [...base, newBeat];
  }

  // Deterministic cap on beat count
  if (next.length > maxBeats) {
    next = next.slice(-maxBeats);
  }

  // Deterministic cap on total rendered char budget (~250–400 tokens)
  while (next.length > 1) {
    const rendered = formatTodayArcPromptLines(next, Number.MAX_SAFE_INTEGER).join('\n');
    if (rendered.length <= maxBlockChars) {
      break;
    }
    next = next.slice(1);
  }

  return next;
}

export interface ParsedTodayArcCheckpoint {
  beatSummary: string;
  compactedEarlySummary: string | null;
}

/**
 * Parses and validates the strict JSON returned by Gemini Flash-Lite for a Today's Arc checkpoint.
 */
export function parseTodayArcCheckpointPayload(rawText: string): ParsedTodayArcCheckpoint {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error("Today's Arc checkpoint returned an empty response.");
  }

  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error("Could not parse Today's Arc checkpoint JSON.");
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error("Today's Arc checkpoint payload must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  const beatSummary = sanitizeTodayArcSummary(obj.beatSummary, TODAY_ARC_MAX_BEAT_CHARS);
  if (!beatSummary) {
    throw new Error("Today's Arc checkpoint payload is missing beatSummary.");
  }

  const compactedEarlySummary =
    typeof obj.compactedEarlySummary === 'string'
      ? sanitizeTodayArcSummary(obj.compactedEarlySummary, TODAY_ARC_MAX_BEAT_CHARS) || null
      : null;

  return {
    beatSummary,
    compactedEarlySummary,
  };
}

/**
 * Produces a stable version fingerprint for a list of active Today's Arc beats so Live 1
 * mid-call refreshes fire ONLY when genuinely new beats exist beyond what Start Call (or the
 * previous refresh) already loaded.
 */
export function computeTodayArcVersionKey(beats: ReadonlyArray<TodayArcBeat> | null | undefined): string {
  if (!Array.isArray(beats) || beats.length === 0) return '';
  return beats.map((b) => b.id).join('|');
}

/**
 * Wraps active Today's Arc beats into a compact, silent-background `clientContent` note
 * for Live 1 post-compression re-anchoring (`turnComplete: false`).
 * Returns `""` when no beats exist.
 */
export function buildSilentMidCallArcRefreshText(
  beats: ReadonlyArray<TodayArcBeat> | null | undefined,
  maxChars = TODAY_ARC_SILENT_MAX_CHARS
): string {
  if (!Array.isArray(beats) || beats.length === 0) return '';
  const header = `[TODAY'S ARC — SILENT CONTEXT REFRESH]\nEarlier parts of our conversation today were trimmed from the live sliding window. Absorb this timeline silently as quiet background context only. Do NOT reply, greet, announce, or acknowledge this note — stay completely silent until the user speaks.`;
  const safeMax = Math.max(header.length + 120, Math.min(TODAY_ARC_SILENT_MAX_CHARS, Math.floor(maxChars)));
  const remainingBudget = Math.max(100, safeMax - header.length - 1);
  const lines = formatTodayArcPromptLines(beats, Math.min(TODAY_ARC_MAX_BLOCK_CHARS, remainingBudget));
  if (lines.length === 0) return '';
  return `${header}\n${lines.join('\n')}`.slice(0, safeMax);
}

export interface ShouldTriggerMidCallArcRefreshInput {
  isLive1: boolean;
  isConnected: boolean;
  memoryEnabled: boolean;
  todayArcEnabled: boolean;
  midCallRefreshEnabled: boolean;
  beats: ReadonlyArray<TodayArcBeat> | null | undefined;
  compressionEventId: number;
  lastRefreshedCompressionId: number;
  lastRefreshedVersionKey: string;
  lastRefreshedAtMs: number | null;
  nowMs: number;
  cooldownMs?: number;
}

export interface ShouldTriggerMidCallArcRefreshResult {
  shouldRefresh: boolean;
  reason:
    | 'ok'
    | 'not_live1'
    | 'not_connected'
    | 'disabled'
    | 'empty_beats'
    | 'duplicate_compression'
    | 'no_new_beats'
    | 'cooldown';
  versionKey: string;
  estimatedTokens: number;
}

/**
 * Pure throttle & staleness guard for Live 1 mid-call compression re-anchor:
 * - Strictly Live 1 only (never Duplex 1).
 * - At most once per compression drop (`compressionEventId > lastRefreshedCompressionId`).
 * - Only when genuinely new beats exist (`versionKey !== lastRefreshedVersionKey`), avoiding
 *   wasteful re-injection when `systemInstruction` already holds the exact Start Call beats.
 * - Enforces a minimum 90s cooldown between refreshes.
 */
export function shouldTriggerMidCallArcRefresh(
  input: ShouldTriggerMidCallArcRefreshInput
): ShouldTriggerMidCallArcRefreshResult {
  if (!input.isLive1) {
    return { shouldRefresh: false, reason: 'not_live1', versionKey: '', estimatedTokens: 0 };
  }
  if (!input.isConnected) {
    return { shouldRefresh: false, reason: 'not_connected', versionKey: '', estimatedTokens: 0 };
  }
  if (!input.memoryEnabled || !input.todayArcEnabled || !input.midCallRefreshEnabled) {
    return { shouldRefresh: false, reason: 'disabled', versionKey: '', estimatedTokens: 0 };
  }
  const beats = Array.isArray(input.beats) ? input.beats : [];
  if (beats.length === 0) {
    return { shouldRefresh: false, reason: 'empty_beats', versionKey: '', estimatedTokens: 0 };
  }
  if (
    !Number.isFinite(input.compressionEventId) ||
    input.compressionEventId <= input.lastRefreshedCompressionId
  ) {
    return {
      shouldRefresh: false,
      reason: 'duplicate_compression',
      versionKey: computeTodayArcVersionKey(beats),
      estimatedTokens: 0,
    };
  }

  const versionKey = computeTodayArcVersionKey(beats);
  if (!versionKey || versionKey === input.lastRefreshedVersionKey) {
    return {
      shouldRefresh: false,
      reason: 'no_new_beats',
      versionKey,
      estimatedTokens: 0,
    };
  }

  const cooldownMs =
    typeof input.cooldownMs === 'number' && Number.isFinite(input.cooldownMs) && input.cooldownMs >= 0
      ? input.cooldownMs
      : TODAY_ARC_MID_CALL_COOLDOWN_MS;
  if (
    input.lastRefreshedAtMs !== null &&
    Number.isFinite(input.lastRefreshedAtMs) &&
    input.nowMs - input.lastRefreshedAtMs < cooldownMs
  ) {
    return {
      shouldRefresh: false,
      reason: 'cooldown',
      versionKey,
      estimatedTokens: 0,
    };
  }

  const text = buildSilentMidCallArcRefreshText(beats);
  const estimatedTokens = text ? Math.ceil(text.length / 4) : 0;
  return {
    shouldRefresh: text.length > 0,
    reason: text.length > 0 ? 'ok' : 'empty_beats',
    versionKey,
    estimatedTokens,
  };
}

export interface LiveCallIdleForSilentContextInput {
  isConnected: boolean;
  wsOpen: boolean;
  modelTurnOpen: boolean;
  isModelSpeaking: boolean;
  isModelAudible: boolean;
  isModelReasoning: boolean;
  hasActiveUserTranscript: boolean;
  userWasSpeakingLocally: boolean;
  hasPendingReply: boolean;
  hasExplicitPendingTurn: boolean;
  isSearchingWeb: boolean;
  lastActivityEdgeAtMs: number | null;
  nowMs: number;
  settleMs?: number;
}

/**
 * Pure idle-safety gate for flushing a queued `silent_context` (`turnComplete: false`) frame
 * on Live 1: requires an open connected socket, zero active speech/reasoning/reply/search
 * activity, and a quiet 1.5s settle window after the last turn or speech edge.
 */
export function isLiveCallIdleForSilentContext(input: LiveCallIdleForSilentContextInput): boolean {
  if (!input.isConnected || !input.wsOpen) return false;
  if (
    input.modelTurnOpen ||
    input.isModelSpeaking ||
    input.isModelAudible ||
    input.isModelReasoning ||
    input.hasActiveUserTranscript ||
    input.userWasSpeakingLocally ||
    input.hasPendingReply ||
    input.hasExplicitPendingTurn ||
    input.isSearchingWeb
  ) {
    return false;
  }

  const settleMs =
    typeof input.settleMs === 'number' && Number.isFinite(input.settleMs) && input.settleMs >= 0
      ? input.settleMs
      : TODAY_ARC_SILENT_IDLE_SETTLE_MS;
  if (
    input.lastActivityEdgeAtMs !== null &&
    Number.isFinite(input.lastActivityEdgeAtMs) &&
    input.nowMs - input.lastActivityEdgeAtMs < settleMs
  ) {
    return false;
  }

  return true;
}
