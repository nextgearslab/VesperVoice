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
