import {
  isDividerEntry,
  resolveCaptionTimestamp,
  splitTextByHighlightQuery,
  stripInlineFormatting,
} from './captions.ts';
import type { CaptionEntry, HighlightSegment } from './captions.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import type { Persona } from './personaStorage.ts';

export const MIN_SEARCH_QUERY_LENGTH = 2;
export const MAX_SEARCH_QUERY_LENGTH = 200;
export const DEFAULT_SEARCH_LIMIT = 40;
export const MAX_SEARCH_LIMIT = 100;
export const MAX_SEARCH_OFFSET = 10_000;
export const DEFAULT_AROUND_WINDOW = 25;
export const MAX_AROUND_WINDOW = 100;

export type MessageSearchRoleFilter = 'all' | 'user' | 'model';

export interface MessageSearchPersonaAvatar {
  color: string;
  icon?: PersonaAvatarIconId;
  imageUrl?: string;
}

export interface MessageSearchResultItem {
  id: string;
  personaId: string;
  personaName: string;
  personaAvatar: MessageSearchPersonaAvatar;
  role: 'user' | 'model';
  text: string;
  hasImage: boolean;
  imageUrl?: string;
  createdAt: string;
}

export interface MessageSearchResponse {
  results: MessageSearchResultItem[];
  totalMatches: number;
  hasMore: boolean;
}

export interface MessagesAroundResponse {
  anchorMessageId: string;
  messages: CaptionEntry[];
  hasOlder: boolean;
  hasNewer: boolean;
  totalCount: number;
}

export interface MessageDateAnchorResponse {
  messageId: string | null;
}

export type DateAnchorPreset = 'yesterday' | '7d' | '30d';

export interface HistoricalJumpViewState {
  personaId: string;
  anchorMessageId: string;
  anchorCreatedAt: string;
  messages: CaptionEntry[];
  hasOlder: boolean;
  hasNewer: boolean;
  totalCount: number;
}

export interface ValidatedMessageSearchFilters {
  valid: boolean;
  q: string;
  personaId: string | null;
  role: MessageSearchRoleFilter;
  hasImage: boolean;
  limit: number;
  offset: number;
  error?: string;
}

export interface SearchSnippetResult {
  snippet: string;
  truncatedStart: boolean;
  truncatedEnd: boolean;
  segments: HighlightSegment[];
}

/**
 * Normalizes a message search query string by collapsing whitespace/newlines,
 * trimming leading/trailing spaces, and capping length cleanly.
 */
export function normalizeMessageSearchQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH_QUERY_LENGTH);
}

/**
 * Normalizes the role filter query param strictly to `'all' | 'user' | 'model'`.
 */
export function normalizeSearchRoleFilter(raw: unknown): MessageSearchRoleFilter {
  if (typeof raw !== 'string') return 'all';
  const lowered = raw.trim().toLowerCase();
  if (lowered === 'user' || lowered === 'model') {
    return lowered;
  }
  return 'all';
}

/**
 * Parses boolean-like query parameters (`true`, `1`, `yes`).
 */
export function parseSearchBooleanParam(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw === 1;
  if (typeof raw !== 'string') return false;
  const lowered = raw.trim().toLowerCase();
  return lowered === 'true' || lowered === '1' || lowered === 'yes';
}

/**
 * Validates and clamps message search filter parameters for both server and client.
 * Requires either `q.length >= 2` OR `hasImage === true`.
 */
export function validateMessageSearchFilters(raw: {
  q?: unknown;
  personaId?: unknown;
  role?: unknown;
  hasImage?: unknown;
  limit?: unknown;
  offset?: unknown;
}): ValidatedMessageSearchFilters {
  const q = normalizeMessageSearchQuery(raw.q);
  const rawPersonaId =
    typeof raw.personaId === 'string' ? raw.personaId.trim().slice(0, 120) : '';
  const personaId = rawPersonaId.length > 0 && rawPersonaId !== 'all' ? rawPersonaId : null;
  const role = normalizeSearchRoleFilter(raw.role);
  const hasImage = parseSearchBooleanParam(raw.hasImage);

  const parsedLimit = Number(raw.limit ?? DEFAULT_SEARCH_LIMIT);
  const limit = Number.isFinite(parsedLimit)
    ? Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(parsedLimit)))
    : DEFAULT_SEARCH_LIMIT;

  const parsedOffset = Number(raw.offset ?? 0);
  const offset = Number.isFinite(parsedOffset)
    ? Math.max(0, Math.min(MAX_SEARCH_OFFSET, Math.floor(parsedOffset)))
    : 0;

  if (q.length < MIN_SEARCH_QUERY_LENGTH && !hasImage) {
    return {
      valid: false,
      q,
      personaId,
      role,
      hasImage,
      limit,
      offset,
      error: `Enter at least ${MIN_SEARCH_QUERY_LENGTH} characters or enable the Has Image filter.`,
    };
  }

  return {
    valid: true,
    q,
    personaId,
    role,
    hasImage,
    limit,
    offset,
  };
}

/**
 * Clamps `before` / `after` window parameters for the `/around/:messageId` endpoint.
 */
export function clampAroundWindowCount(raw: unknown, fallback = DEFAULT_AROUND_WINDOW): number {
  const parsed = Number(raw ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(MAX_AROUND_WINDOW, Math.floor(parsed)));
}

/**
 * Escapes Postgres `LIKE` / `ILIKE` special characters (`\`, `%`, `_`) so substring
 * queries match literals safely when paired with `ESCAPE '\'`.
 */
export function escapeSqlLikePattern(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Builds a clean, single-paragraph search snippet centered around the first match
 * and returns safe literal highlight segments (no HTML injection / `dangerouslySetInnerHTML`).
 */
export function buildSearchSnippet(
  rawText: string,
  query: string,
  options: { maxLength?: number; contextBefore?: number } = {}
): SearchSnippetResult {
  const maxLength = Math.max(40, options.maxLength ?? 160);
  const contextBefore = Math.max(12, Math.min(maxLength - 20, options.contextBefore ?? 56));

  const plain = stripInlineFormatting(rawText ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!plain) {
    return {
      snippet: '',
      truncatedStart: false,
      truncatedEnd: false,
      segments: [],
    };
  }

  const normalizedQuery = normalizeMessageSearchQuery(query);
  if (plain.length <= maxLength) {
    return {
      snippet: plain,
      truncatedStart: false,
      truncatedEnd: false,
      segments: splitTextByHighlightQuery(plain, normalizedQuery),
    };
  }

  const lower = plain.toLowerCase();
  const matchIdx =
    normalizedQuery.length > 0 ? lower.indexOf(normalizedQuery.toLowerCase()) : -1;

  let start = 0;
  if (matchIdx > contextBefore) {
    start = Math.min(matchIdx - contextBefore, Math.max(0, plain.length - maxLength));
    // Snap forward slightly to a clean word boundary if one exists nearby
    const nextSpace = plain.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < matchIdx && nextSpace - start <= 14) {
      start = nextSpace + 1;
    }
  }

  let end = Math.min(plain.length, start + maxLength);
  if (end < plain.length) {
    const minEnd = matchIdx >= 0 ? Math.min(plain.length, matchIdx + normalizedQuery.length) : start;
    const prevSpace = plain.lastIndexOf(' ', end);
    if (prevSpace > minEnd && end - prevSpace <= 16) {
      end = prevSpace;
    }
  }

  const truncatedStart = start > 0;
  const truncatedEnd = end < plain.length;
  const core = plain.slice(start, end).trim();
  const snippet = `${truncatedStart ? '…' : ''}${core}${truncatedEnd ? '…' : ''}`;

  return {
    snippet,
    truncatedStart,
    truncatedEnd,
    segments: splitTextByHighlightQuery(snippet, normalizedQuery),
  };
}

/**
 * Formats a search result timestamp compactly:
 * - Same local day: `Today · 3:42 PM`
 * - Previous local day: `Yesterday · 9:15 PM`
 * - Same year: `Dec 3 · 11:20 AM`
 * - Prior year: `Nov 14, 2025 · 4:05 PM`
 */
export function formatSearchResultTimestamp(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';

  const target = new Date(ms);
  const nowDate = new Date(now);

  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);

  const timePart = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(target);

  if (diffDays === 0) return `Today · ${timePart}`;
  if (diffDays === 1) return `Yesterday · ${timePart}`;

  const sameYear = target.getFullYear() === nowDate.getFullYear();
  const datePart = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(target);

  return `${datePart} · ${timePart}`;
}

/**
 * Formats the anchor date shown in the historical jump banner:
 * `Today`, `Yesterday`, or `December 3, 2026`.
 */
export function formatJumpBannerDate(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'earlier history';

  const target = new Date(ms);
  const nowDate = new Date(now);
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';

  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(target);
}

/**
 * Client-side local fallback search mirroring Postgres `/api/search/messages` semantics
 * for localStorage-only mode (no DB configured).
 */
export function searchLocalPersonasMessages(
  personas: readonly Persona[],
  params: {
    q?: string;
    personaId?: string | null;
    role?: MessageSearchRoleFilter;
    hasImage?: boolean;
    limit?: number;
    offset?: number;
  }
): MessageSearchResponse {
  const validated = validateMessageSearchFilters(params);
  if (!validated.valid) {
    return { results: [], totalMatches: 0, hasMore: false };
  }

  const needle = validated.q.toLowerCase();
  const matches: Array<{ item: MessageSearchResultItem; ts: number }> = [];

  for (const persona of personas) {
    if (validated.personaId && persona.id !== validated.personaId) {
      continue;
    }
    const avatar: MessageSearchPersonaAvatar = {
      color: persona.avatarColor,
      ...(persona.avatarIcon ? { icon: persona.avatarIcon } : {}),
      ...(persona.avatarImageUrl ? { imageUrl: persona.avatarImageUrl } : {}),
    };

    for (const entry of persona.captions) {
      if (!entry || isDividerEntry(entry)) continue;
      if (entry.speaker !== 'user' && entry.speaker !== 'model') continue;
      if (validated.role !== 'all' && entry.speaker !== validated.role) continue;

      const localImageUrl = entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim() || '';
      const hasImg = Boolean(localImageUrl);
      if (validated.hasImage && !hasImg) continue;

      if (needle.length >= MIN_SEARCH_QUERY_LENGTH) {
        const rawLower = entry.text.toLowerCase();
        const plainLower = stripInlineFormatting(entry.text).toLowerCase();
        if (!rawLower.includes(needle) && !plainLower.includes(needle)) {
          continue;
        }
      }

      const ts = resolveCaptionTimestamp(entry);
      matches.push({
        ts,
        item: {
          id: entry.id,
          personaId: persona.id,
          personaName: persona.name,
          personaAvatar: avatar,
          role: entry.speaker,
          text: entry.text,
          hasImage: hasImg,
          ...(localImageUrl ? { imageUrl: localImageUrl } : {}),
          createdAt: entry.createdAt ?? new Date(ts).toISOString(),
        },
      });
    }
  }

  matches.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    return b.item.id < a.item.id ? -1 : b.item.id > a.item.id ? 1 : 0;
  });

  const totalMatches = matches.length;
  const page = matches
    .slice(validated.offset, validated.offset + validated.limit)
    .map((m) => m.item);
  const hasMore = validated.offset + page.length < totalMatches;

  return {
    results: page,
    totalMatches,
    hasMore,
  };
}

export type JumpTargetResolution =
  | { kind: 'loaded_in_memory'; personaId: string; messageId: string }
  | { kind: 'needs_remote_window'; personaId: string; messageId: string }
  | { kind: 'missing_persona' };

/**
 * Determines whether jumping to `(targetPersonaId, targetMessageId)` can immediately
 * scroll to an already-loaded caption in memory or needs a non-destructive remote
 * `/messages/around/:messageId` historical window fetch.
 */
export function resolveJumpTargetMode(params: {
  personas: readonly Pick<Persona, 'id' | 'captions'>[];
  targetPersonaId: string;
  targetMessageId: string;
}): JumpTargetResolution {
  const persona = params.personas.find((p) => p.id === params.targetPersonaId);
  if (!persona) {
    return { kind: 'missing_persona' };
  }
  const alreadyLoaded = persona.captions.some((entry) => entry.id === params.targetMessageId);
  if (alreadyLoaded) {
    return {
      kind: 'loaded_in_memory',
      personaId: persona.id,
      messageId: params.targetMessageId,
    };
  }
  return {
    kind: 'needs_remote_window',
    personaId: persona.id,
    messageId: params.targetMessageId,
  };
}

/**
 * Builds the non-destructive read-only historical jump slice state from the server's
 * `/messages/around/:messageId` response without touching live tail captions.
 */
export function enterHistoricalJumpView(
  personaId: string,
  response: MessagesAroundResponse,
  now = Date.now()
): HistoricalJumpViewState {
  const messages = Array.isArray(response.messages) ? response.messages : [];
  const anchor =
    messages.find((m) => m.id === response.anchorMessageId) ??
    messages[Math.floor(messages.length / 2)] ??
    null;
  const anchorTs = anchor ? resolveCaptionTimestamp(anchor) : now;
  const anchorCreatedAt =
    anchor && typeof anchor.createdAt === 'string' && Number.isFinite(Date.parse(anchor.createdAt))
      ? anchor.createdAt
      : new Date(anchorTs).toISOString();

  return {
    personaId,
    anchorMessageId: response.anchorMessageId,
    anchorCreatedAt,
    messages,
    hasOlder: Boolean(response.hasOlder),
    hasNewer: Boolean(response.hasNewer),
    totalCount: Math.max(messages.length, Number(response.totalCount) || 0),
  };
}

export type JumpViewLifecycleEvent =
  | { type: 'persona_switch'; nextPersonaId: string }
  | { type: 'send_message'; personaId: string }
  | { type: 'reset_or_clear'; personaId: string }
  | { type: 'delete_persona'; personaId: string }
  | { type: 'manual_return' }
  | { type: 'logout' };

/**
 * Pure transition helper deciding when an active read-only historical jump view
 * should exit cleanly and return to the live present transcript.
 */
export function shouldExitHistoricalJumpViewOnEvent(
  jumpView: HistoricalJumpViewState | null,
  event: JumpViewLifecycleEvent
): boolean {
  if (!jumpView) return false;
  switch (event.type) {
    case 'manual_return':
    case 'logout':
      return true;
    case 'persona_switch':
      return event.nextPersonaId !== jumpView.personaId;
    case 'send_message':
    case 'reset_or_clear':
    case 'delete_persona':
      return event.personaId === jumpView.personaId;
    default:
      return false;
  }
}

const STRICT_CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Strictly validates a `YYYY-MM-DD` calendar date, rejecting impossible dates
 * such as `2026-02-30`, `2025-02-29`, or `2026-13-01` while allowing valid leap days.
 */
export function parseStrictCalendarDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = STRICT_CALENDAR_DATE_REGEX.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return trimmed;
}

/**
 * Formats a `Date` into `YYYY-MM-DD` in the given IANA timezone (or browser local time)
 * without `toISOString()` UTC day-shift bugs.
 */
export function formatLocalDateInputValue(date: Date = new Date(), timeZone?: string): string {
  const safeDate = Number.isFinite(date.getTime()) ? date : new Date();
  if (timeZone && timeZone.trim()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone.trim(),
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(safeDate);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) {
        return `${y}-${m}-${d}`;
      }
    } catch {
      // Fall back to local date parts below
    }
  }
  const y = String(safeDate.getFullYear()).padStart(4, '0');
  const m = String(safeDate.getMonth() + 1).padStart(2, '0');
  const d = String(safeDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the `YYYY-MM-DD` calendar date for Jump-to-Date presets (`yesterday`, `7d`, `30d`)
 * using timezone-safe calendar day arithmetic.
 */
export function getPresetAnchorDateValue(
  preset: DateAnchorPreset,
  now: Date = new Date(),
  timeZone?: string
): string {
  const todayStr = formatLocalDateInputValue(now, timeZone);
  const match = STRICT_CALENDAR_DATE_REGEX.exec(todayStr);
  if (!match) return todayStr;
  const deltaDays = preset === 'yesterday' ? 1 : preset === '7d' ? 7 : 30;
  const shifted = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - deltaDays)
  );
  const y = String(shifted.getUTCFullYear()).padStart(4, '0');
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Local-only fallback mirroring `GET /api/personas/:id/messages/date-anchor`:
 * returns the earliest non-divider user/model message ID overall (`edge: 'oldest'`)
 * or on/after local start-of-day for `date`, or `null` when none exists.
 */
export function findLocalDateAnchorMessageId(
  captions: readonly CaptionEntry[],
  params: { edge?: 'oldest'; date?: string }
): string | null {
  const candidates = captions
    .filter(
      (entry) =>
        Boolean(entry?.id) &&
        !isDividerEntry(entry) &&
        (entry.speaker === 'user' || entry.speaker === 'model')
    )
    .map((entry) => ({ id: entry.id, ts: resolveCaptionTimestamp(entry) }))
    .sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  if (candidates.length === 0) return null;
  if (params.edge === 'oldest') {
    return candidates[0].id;
  }

  const validDate = parseStrictCalendarDate(params.date);
  if (!validDate) return null;
  const [y, m, d] = validDate.split('-').map(Number);
  const localStartMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();

  const match = candidates.find((item) => item.ts >= localStartMs);
  return match ? match.id : null;
}

/**
 * Returns true only when an async date-anchor lookup still matches both the latest
 * request sequence number and the currently viewed persona room.
 */
export function isCurrentDateAnchorRequest(input: {
  expectedSeq: number;
  currentSeq: number;
  expectedPersonaId: string;
  currentPersonaId: string;
}): boolean {
  return (
    input.expectedSeq === input.currentSeq &&
    Boolean(input.expectedPersonaId) &&
    input.expectedPersonaId === input.currentPersonaId
  );
}

export interface GlobalSearchOpenTransitionInput {
  requestedPersonaId?: string | null;
  availablePersonaIds: readonly string[];
  currentPersonaFilter: string;
  currentQuery: string;
}

export interface GlobalSearchOpenTransitionResult {
  nextPersonaFilter: string;
  nextQuery: string;
  scopeChanged: boolean;
  shouldClearResults: boolean;
}

/**
 * Resolves a requested initial persona scope for the unified Global Search Modal.
 * Falls back cleanly to `'all'` when no specific persona is requested or the
 * requested persona ID no longer exists in the workspace.
 */
export function resolveGlobalSearchPersonaScope(
  requestedPersonaId: string | null | undefined,
  availablePersonaIds: readonly string[]
): string {
  const trimmed = typeof requestedPersonaId === 'string' ? requestedPersonaId.trim() : '';
  if (!trimmed || trimmed === 'all') {
    return 'all';
  }
  return availablePersonaIds.includes(trimmed) ? trimmed : 'all';
}

/**
 * Pure state transition applied whenever the unified Global Search Modal opens
 * (from transcript `🔍` pre-scoped to the active persona, or from `Ctrl+K` /
 * sidebar `Search chats` scoped to `'all'`).
 *
 * - Same scope reopen preserves the existing query so the user can jump back
 *   and pick another match (the input is auto-selected for 1-keystroke overwrite).
 * - Any scope change resets `query` to `''` and signals immediate result clearing
 *   so stale cross-persona results can never flash.
 */
export function resolveGlobalSearchOpenTransition(
  input: GlobalSearchOpenTransitionInput
): GlobalSearchOpenTransitionResult {
  const nextPersonaFilter = resolveGlobalSearchPersonaScope(
    input.requestedPersonaId,
    input.availablePersonaIds
  );
  const scopeChanged = nextPersonaFilter !== input.currentPersonaFilter;

  if (scopeChanged) {
    return {
      nextPersonaFilter,
      nextQuery: '',
      scopeChanged: true,
      shouldClearResults: true,
    };
  }

  return {
    nextPersonaFilter,
    nextQuery: input.currentQuery,
    scopeChanged: false,
    shouldClearResults: false,
  };
}
