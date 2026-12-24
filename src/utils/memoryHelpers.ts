import {
  getCallEndRecapBadgeLabel,
  normalizeCallEndReason,
  sanitizeCallEndDetail,
} from './callEndReason.ts';
import type { CallEndReason } from './callEndReason.ts';
import {
  formatTodayArcPromptLines,
  resolveActiveTodayArc,
} from './todayArc.ts';
import type { PersonaTodayArcState } from './todayArc.ts';

export const DEFAULT_MAX_INJECTED_SUMMARIES = 3;
export const MIN_CONVERSATION_GAP_MS = 15 * 60 * 1000;
export const LAST_CONVERSATION_GAP_RULE =
  '(A brand-new conversation is starting now; prior messages are past history, not seconds ago. Do not greet by announcing the elapsed time unless it comes up naturally.)';
export const MAX_PERSONA_MEMORY_WORDS = 400;
export const MAX_GLOBAL_MEMORY_CHARS = 2500;
export const MAX_PERSONA_MEMORY_CHARS = 3200;
export const MAX_CALL_SUMMARY_CHARS = 360;
export const MAX_CONSOLIDATION_TRANSCRIPT_LINES = 60;

export const MAX_ABOUT_YOU_FIELD_CHARS = 120;
export const MAX_MEMORY_ITEM_CHARS = 320;
export const MAX_MEMORY_ITEM_MENTIONS = 9999;

export interface MemoryItem {
  id: string;
  text: string;
  createdAt: string;
  lastReinforcedAt: string;
  mentions: number;
  pinned: boolean;
}

export interface ConsolidatedMemoryItemInput {
  id?: string | null;
  text: string;
  reinforced?: boolean;
}

export interface AboutYouProfile {
  name: string;
  birthdayOrAge: string;
  gender: string;
  location: string;
  syncToGlobalMemory?: boolean;
}

export interface GlobalMemoryState {
  content: string;
  profile?: AboutYouProfile;
  updatedAt: string | null;
}

export interface PersonaMemoryState {
  personaId: string;
  content: string;
  items?: MemoryItem[];
  memoryEnabled: boolean;
  autoUpdate: boolean;
  useGlobalMemory: boolean;
  injectRecaps: boolean;
  updatedAt: string | null;
}

export interface CallSummaryEntry {
  id: string;
  personaId: string;
  mode: 'live' | 'duplex';
  summary: string;
  durationSeconds: number;
  messageCount: number;
  createdAt: string;
  startMessageId?: string | null;
  startedAt?: string | null;
  /** False when the call's opening message is known to have been deleted. */
  startMessageAvailable?: boolean;
  endReason?: CallEndReason | null;
  endDetail?: string | null;
}

export interface PersonaMemoryBundle {
  memory: PersonaMemoryState;
  summaries: CallSummaryEntry[];
  todayArc?: PersonaTodayArcState;
}

export interface MemoryTranscriptLine {
  speaker: 'user' | 'model';
  text: string;
}

export interface ComposeMemoryInstructionInput {
  baseInstruction: string;
  personaName?: string | null;
  /** Optional reference Date/epoch for injecting current local date & time and auto-calculating age. */
  now?: Date | number | string | null;
  /** Optional IANA time zone override (defaults to user's local system time zone). */
  timeZone?: string;
  /**
   * Optional timestamp of the persona's most recent saved message before a fresh call or Text DM.
   * When >= 15 minutes have elapsed relative to `now`, injects a passive `Last conversation ended:` line.
   * Omit on mid-call reconnects / sessionResumption rollovers.
   */
  lastMessageAt?: Date | number | string | null;
  memoryEnabled?: boolean;
  globalMemory?: string | null;
  aboutYouProfile?: AboutYouProfile | null;
  personaMemory?: string | null;
  useGlobalMemory?: boolean;
  injectRecaps?: boolean;
  todayArcEnabled?: boolean;
  todayArc?: PersonaTodayArcState | null;
  isInActiveCall?: boolean;
  callStartedAtMs?: number | null;
  recentSummaries?: Array<{
    id?: string;
    summary: string;
    createdAt?: string | null;
    startedAt?: string | null;
  }>;
  maxSummaries?: number;
}

export interface ParsedMemoryConsolidation {
  personaMemory: string;
  personaItems: MemoryItem[];
  compactedItemIds?: string[];
  globalMemory: string;
  globalMemoryUpdated: boolean;
  callSummary: string;
}

export function createEmptyAboutYouProfile(): AboutYouProfile {
  return {
    name: '',
    birthdayOrAge: '',
    gender: '',
    location: '',
    syncToGlobalMemory: false,
  };
}

function sanitizeProfileField(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ABOUT_YOU_FIELD_CHARS);
}

export function sanitizeAboutYouProfile(raw: unknown): AboutYouProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyAboutYouProfile();
  }
  const obj = raw as Record<string, unknown>;
  const rawBirthday =
    typeof obj.birthdayOrAge === 'string' && obj.birthdayOrAge.trim()
      ? obj.birthdayOrAge
      : obj.birthday;
  return {
    name: sanitizeProfileField(obj.name),
    birthdayOrAge: sanitizeProfileField(rawBirthday),
    gender: sanitizeProfileField(obj.gender),
    location: sanitizeProfileField(obj.location),
    syncToGlobalMemory: obj.syncToGlobalMemory === true,
  };
}

export function hasAboutYouProfileContent(profile?: AboutYouProfile | null): boolean {
  if (!profile) return false;
  return Boolean(
    sanitizeProfileField(profile.name) ||
      sanitizeProfileField(profile.birthdayOrAge) ||
      sanitizeProfileField(profile.gender) ||
      sanitizeProfileField(profile.location)
  );
}

export function createDefaultPersonaMemory(personaId: string): PersonaMemoryState {
  return {
    personaId,
    content: '',
    items: [],
    memoryEnabled: true,
    autoUpdate: true,
    useGlobalMemory: true,
    injectRecaps: false,
    updatedAt: null,
  };
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

/**
 * Normalizes line endings, trims excessive blank lines, and enforces a character cap.
 */
export function sanitizeMemoryText(raw: unknown, maxChars = MAX_PERSONA_MEMORY_CHARS): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trimEnd();
}

/**
 * Trims memory text to at most `maxWords` words while preserving line breaks cleanly.
 */
export function trimMemoryToWordLimit(text: string, maxWords = MAX_PERSONA_MEMORY_WORDS): string {
  const normalized = sanitizeMemoryText(text, MAX_PERSONA_MEMORY_CHARS * 2);
  if (!normalized) return '';
  if (countWords(normalized) <= maxWords) {
    return normalized.slice(0, MAX_PERSONA_MEMORY_CHARS).trimEnd();
  }

  const lines = normalized.split('\n');
  const keptLines: string[] = [];
  let remaining = maxWords;

  for (const line of lines) {
    if (remaining <= 0) break;
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== '') {
        keptLines.push('');
      }
      continue;
    }
    const words = trimmed.split(/\s+/);
    if (words.length <= remaining) {
      keptLines.push(trimmed);
      remaining -= words.length;
    } else {
      keptLines.push(`${words.slice(0, remaining).join(' ')}...`);
      remaining = 0;
    }
  }

  return sanitizeMemoryText(keptLines.join('\n'), MAX_PERSONA_MEMORY_CHARS);
}

/**
 * Strips any non-text fields and caps transcript lines to keep consolidation payloads tiny
 * and Free Tier TPM low.
 */
export function sanitizeTranscriptForConsolidation(
  rawLines: unknown,
  maxLines = MAX_CONSOLIDATION_TRANSCRIPT_LINES
): MemoryTranscriptLine[] {
  if (!Array.isArray(rawLines)) return [];
  const cleaned: MemoryTranscriptLine[] = [];
  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec.cameoSpeaker) continue;
    const speaker = rec.speaker === 'user' || rec.role === 'user'
      ? 'user'
      : rec.speaker === 'model' || rec.role === 'model'
        ? 'model'
        : null;
    if (!speaker) continue;
    const text = typeof rec.text === 'string' ? rec.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;
    cleaned.push({
      speaker,
      text: text.slice(0, 600),
    });
  }
  return cleaned.slice(-Math.max(1, maxLines));
}

/**
 * Formats an ISO timestamp into a local calendar `YYYY-MM-DD` tag for injected Call Recaps,
 * respecting an explicit IANA `timeZone` when provided and falling back to local system time
 * (never UTC slicing, which shifts evening local calls to the next day).
 */
export function formatSummaryDateTag(iso?: string | null, timeZone?: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const safeTimeZone = isValidIanaTimeZone(timeZone) ? timeZone.trim() : undefined;
  const { year, month, day } = getCalendarPartsInZone(new Date(ms), safeTimeZone);
  const yyyy = String(year).padStart(4, '0');
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const BULLET_PREFIX_PATTERN = /^(?:\s*(?:[-*•–—]\s+|\d+[.)]\s+))+/;

function normalizeBulletKey(text: string): string {
  return text
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .toLowerCase();
}

/**
 * Parses stored memory text (bulleted lines or legacy paragraph text) into clean individual items.
 */
export function parseMemoryBulletItems(rawText: string | null | undefined): string[] {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const items: string[] = [];
  for (const rawLine of rawText.replace(/\r\n?/g, '\n').split('\n')) {
    const cleaned = rawLine.replace(BULLET_PREFIX_PATTERN, '').replace(/\s+/g, ' ').trim();
    if (cleaned) {
      items.push(cleaned);
    }
  }
  return items;
}

/**
 * Serializes individual memory items back into canonical `- ` bullet lines within `maxChars`.
 */
export function serializeMemoryBulletItems(
  items: string[],
  maxChars = MAX_PERSONA_MEMORY_CHARS
): string {
  const lines = items
    .map((item) =>
      typeof item === 'string'
        ? item
            .replace(/[\r\n]+/g, ' ')
            .replace(BULLET_PREFIX_PATTERN, '')
            .replace(/\s+/g, ' ')
            .trim()
        : ''
    )
    .filter((item) => item.length > 0)
    .map((item) => `- ${item}`);

  if (lines.length === 0) return '';
  return sanitizeMemoryText(lines.join('\n'), maxChars);
}

/**
 * Appends a single bullet item to existing memory text unless an equivalent item already exists.
 */
export function addMemoryBulletItem(
  rawText: string,
  newItem: string,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): { content: string; added: boolean; duplicate: boolean } {
  const cleaned = (typeof newItem === 'string' ? newItem : '')
    .replace(/[\r\n]+/g, ' ')
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();

  const existing = parseMemoryBulletItems(rawText);
  if (!cleaned) {
    return {
      content: serializeMemoryBulletItems(existing, maxChars),
      added: false,
      duplicate: false,
    };
  }

  const candidateKey = normalizeBulletKey(cleaned);
  const alreadyPresent = existing.some((item) => normalizeBulletKey(item) === candidateKey);
  if (alreadyPresent) {
    return {
      content: serializeMemoryBulletItems(existing, maxChars),
      added: false,
      duplicate: true,
    };
  }

  return {
    content: serializeMemoryBulletItems([...existing, cleaned], maxChars),
    added: true,
    duplicate: false,
  };
}

/**
 * Removes a single bullet item by index and returns the updated canonical bullet text.
 */
export function removeMemoryBulletItem(
  rawText: string,
  index: number,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): string {
  const existing = parseMemoryBulletItems(rawText);
  if (index < 0 || index >= existing.length) {
    return serializeMemoryBulletItems(existing, maxChars);
  }
  const next = existing.filter((_, idx) => idx !== index);
  return serializeMemoryBulletItems(next, maxChars);
}

/**
 * Updates a single plain-text bullet item by index (e.g. Global Memory) while cleanly
 * rejecting empty or duplicate replacements and skipping no-op writes.
 */
export function updateMemoryBulletItem(
  rawText: string,
  index: number,
  nextText: string,
  maxChars = MAX_GLOBAL_MEMORY_CHARS
): {
  content: string;
  updated: boolean;
  unchanged: boolean;
  empty: boolean;
  duplicate: boolean;
} {
  const existing = parseMemoryBulletItems(rawText);
  const canonicalExisting = serializeMemoryBulletItems(existing, maxChars);
  if (index < 0 || index >= existing.length) {
    return {
      content: canonicalExisting,
      updated: false,
      unchanged: true,
      empty: false,
      duplicate: false,
    };
  }

  const cleaned = sanitizeMemoryItemText(nextText);
  if (!cleaned) {
    return {
      content: canonicalExisting,
      updated: false,
      unchanged: false,
      empty: true,
      duplicate: false,
    };
  }

  if (cleaned === existing[index]) {
    return {
      content: canonicalExisting,
      updated: false,
      unchanged: true,
      empty: false,
      duplicate: false,
    };
  }

  const candidateKey = normalizeBulletKey(cleaned);
  const collidesWithOther = existing.some(
    (item, idx) => idx !== index && normalizeBulletKey(item) === candidateKey
  );
  if (collidesWithOther) {
    return {
      content: canonicalExisting,
      updated: false,
      unchanged: false,
      empty: false,
      duplicate: true,
    };
  }

  const next = existing.map((item, idx) => (idx === index ? cleaned : item));
  return {
    content: serializeMemoryBulletItems(next, maxChars),
    updated: true,
    unchanged: false,
    empty: false,
    duplicate: false,
  };
}

// ---- Structured Per-Item Persona Memory Metadata & Smart Pruning ----

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function toValidIsoTimestamp(raw: unknown, fallbackIso: string): string {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw).toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return fallbackIso;
}

export function sanitizeMemoryItemText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MEMORY_ITEM_CHARS);
}

/**
 * Produces a deterministic short ID (`m_<8hex>`) for lazy plain-text migration
 * so repeated reads before the first write always assign identical IDs.
 */
export function createDeterministicMemoryItemId(text: string, collisionIndex = 0): string {
  const key = normalizeBulletKey(text) || 'item';
  const base = `m_${fnv1aHex(key)}`;
  return collisionIndex > 0 ? `${base}_${collisionIndex}` : base;
}

/**
 * Generates a compact collision-safe ID for brand-new memory items.
 */
export function generateMemoryItemId(existingIds: Set<string>, seedText = ''): string {
  const seed = `${normalizeBulletKey(seedText)}|${Date.now()}|${Math.random().toString(36).slice(2, 8)}`;
  const base = `m_${fnv1aHex(seed)}`;
  let candidate = base;
  let suffix = 1;
  while (existingIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function sanitizeMemoryItem(
  raw: unknown,
  fallbackTimestampIso?: string | Date | number | null
): MemoryItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const text = sanitizeMemoryItemText(obj.text);
  if (!text) return null;

  const fallbackIso = toValidIsoTimestamp(fallbackTimestampIso, new Date().toISOString());
  const createdAt = toValidIsoTimestamp(obj.createdAt, fallbackIso);
  let lastReinforcedAt = toValidIsoTimestamp(obj.lastReinforcedAt, createdAt);
  if (Date.parse(lastReinforcedAt) < Date.parse(createdAt)) {
    lastReinforcedAt = createdAt;
  }

  const rawMentions = Number(obj.mentions);
  const mentions = Number.isFinite(rawMentions)
    ? Math.min(MAX_MEMORY_ITEM_MENTIONS, Math.max(1, Math.floor(rawMentions)))
    : 1;
  const pinned = obj.pinned === true;

  const rawId =
    typeof obj.id === 'string'
      ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
      : '';
  const id = rawId || createDeterministicMemoryItemId(text);

  return {
    id,
    text,
    createdAt,
    lastReinforcedAt,
    mentions,
    pinned,
  };
}

/**
 * Sanitizes a list of structured MemoryItems, deduplicating by normalized bullet text
 * (merging pinned status, earliest createdAt, latest lastReinforcedAt, and highest mentions)
 * and guaranteeing unique IDs.
 */
export function sanitizeMemoryItems(
  raw: unknown,
  fallbackTimestampIso?: string | Date | number | null
): MemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const fallbackIso = toValidIsoTimestamp(fallbackTimestampIso, new Date().toISOString());
  const byKey = new Map<string, MemoryItem>();
  const ordered: MemoryItem[] = [];
  const usedIds = new Set<string>();

  for (const entry of raw) {
    const clean = sanitizeMemoryItem(entry, fallbackIso);
    if (!clean) continue;
    const key = normalizeBulletKey(clean.text);
    if (!key) continue;

    const existing = byKey.get(key);
    if (existing) {
      existing.pinned = existing.pinned || clean.pinned;
      if (Date.parse(clean.createdAt) < Date.parse(existing.createdAt)) {
        existing.createdAt = clean.createdAt;
      }
      if (Date.parse(clean.lastReinforcedAt) > Date.parse(existing.lastReinforcedAt)) {
        existing.lastReinforcedAt = clean.lastReinforcedAt;
      }
      existing.mentions = Math.max(existing.mentions, clean.mentions);
      continue;
    }

    let uniqueId = clean.id;
    let suffix = 1;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${clean.id.slice(0, 40)}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(uniqueId);
    const finalized: MemoryItem = { ...clean, id: uniqueId };
    byKey.set(key, finalized);
    ordered.push(finalized);
  }

  return ordered;
}

/**
 * Lazily migrates legacy plain-text bullet memory into structured MemoryItems
 * (`mentions: 1`, `createdAt`/`lastReinforcedAt` from `fallbackTimestampIso` or `NOW()`, `pinned: false`).
 */
export function migratePlainTextToMemoryItems(
  rawContent: string | null | undefined,
  fallbackTimestampIso?: string | Date | number | null
): MemoryItem[] {
  const bullets = parseMemoryBulletItems(rawContent);
  if (bullets.length === 0) return [];

  const fallbackIso = toValidIsoTimestamp(fallbackTimestampIso, new Date().toISOString());
  const seenKeys = new Set<string>();
  const usedIds = new Set<string>();
  const items: MemoryItem[] = [];

  for (const rawBullet of bullets) {
    const text = sanitizeMemoryItemText(rawBullet);
    if (!text) continue;
    const key = normalizeBulletKey(text);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);

    let collision = 0;
    let id = createDeterministicMemoryItemId(text, collision);
    while (usedIds.has(id)) {
      collision += 1;
      id = createDeterministicMemoryItemId(text, collision);
    }
    usedIds.add(id);

    items.push({
      id,
      text,
      createdAt: fallbackIso,
      lastReinforcedAt: fallbackIso,
      mentions: 1,
      pinned: false,
    });
  }

  return items;
}

/**
 * Resolves structured MemoryItems from either `items_json` (when populated) or lazily
 * migrates legacy plain-text `content` when `items_json` is absent/empty.
 */
export function resolveMemoryItems(
  rawItems: unknown,
  rawContent: string | null | undefined,
  fallbackTimestampIso?: string | Date | number | null
): MemoryItem[] {
  const cleaned = sanitizeMemoryItems(rawItems, fallbackTimestampIso);
  if (cleaned.length > 0) {
    return cleaned;
  }
  if (typeof rawContent === 'string' && rawContent.trim().length > 0) {
    return migratePlainTextToMemoryItems(rawContent, fallbackTimestampIso);
  }
  return [];
}

/**
 * Serializes structured MemoryItems into canonical `- ` bullet text for backwards-compatible
 * storage (`persona_memory.content`), Start Call prompt injection, and exports.
 * If pinned items alone exceed `maxChars`, raises the effective cap so locked core lore
 * is never silently truncated mid-sentence.
 */
export function serializeMemoryItemsToContent(
  items: MemoryItem[],
  maxChars = MAX_PERSONA_MEMORY_CHARS
): string {
  if (!Array.isArray(items) || items.length === 0) return '';
  const pinnedTextLength = items
    .filter((item) => item.pinned)
    .reduce((sum, item) => sum + item.text.length + 3, 0);
  const effectiveMaxChars = Math.min(16_000, Math.max(maxChars, pinnedTextLength));
  return serializeMemoryBulletItems(
    items.map((item) => item.text),
    effectiveMaxChars
  );
}

/**
 * Stable display sort: pinned core memories first, followed by unpinned items
 * preserving their relative order.
 */
export function sortMemoryItemsForDisplay(items: MemoryItem[]): MemoryItem[] {
  if (items.length <= 1) return items;
  const pinned: MemoryItem[] = [];
  const unpinned: MemoryItem[] = [];
  for (const item of items) {
    if (item.pinned) {
      pinned.push(item);
    } else {
      unpinned.push(item);
    }
  }
  return [...pinned, ...unpinned];
}

function tokenizeForSimilarity(text: string): Set<string> {
  const tokens = normalizeBulletKey(text)
    .split(/[^a-z0-9]+/i)
    .filter((t) => t.length >= 2);
  return new Set(tokens);
}

function tokenJaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Reconciles user-edited Raw bullet text against existing structured MemoryItems:
 * - Unchanged lines preserve exact `id`, timestamps, `mentions`, and `pinned`.
 * - Lightly edited lines (token Jaccard >= 0.65) preserve metadata while updating `text`.
 * - New lines receive fresh metadata (`mentions: 1`, `pinned: false`).
 * - Removed lines are deleted cleanly.
 */
export function reconcileMemoryItemsWithRawText(
  existingItems: MemoryItem[],
  rawText: string,
  now?: Date | string | number | null
): MemoryItem[] {
  const nowIso = toValidIsoTimestamp(now, new Date().toISOString());
  const parsedLines = parseMemoryBulletItems(rawText)
    .map((line) => sanitizeMemoryItemText(line))
    .filter((line) => line.length > 0);
  if (parsedLines.length === 0) return [];

  // Deduplicate incoming lines by normalized key (keeping first occurrence)
  const uniqueLines: string[] = [];
  const seenKeys = new Set<string>();
  for (const line of parsedLines) {
    const key = normalizeBulletKey(line);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniqueLines.push(line);
  }

  const cleanExisting = sanitizeMemoryItems(existingItems, nowIso);
  const claimedExistingIndices = new Set<number>();
  const matchedByLineIndex = new Map<number, MemoryItem>();

  // Pass 1: exact normalized key match
  for (let lineIdx = 0; lineIdx < uniqueLines.length; lineIdx += 1) {
    const lineKey = normalizeBulletKey(uniqueLines[lineIdx]);
    const matchIdx = cleanExisting.findIndex(
      (item, idx) => !claimedExistingIndices.has(idx) && normalizeBulletKey(item.text) === lineKey
    );
    if (matchIdx >= 0) {
      claimedExistingIndices.add(matchIdx);
      matchedByLineIndex.set(lineIdx, {
        ...cleanExisting[matchIdx],
        text: uniqueLines[lineIdx],
      });
    }
  }

  // Pass 2: high-overlap wording edit match (Jaccard >= 0.65)
  for (let lineIdx = 0; lineIdx < uniqueLines.length; lineIdx += 1) {
    if (matchedByLineIndex.has(lineIdx)) continue;
    const lineTokens = tokenizeForSimilarity(uniqueLines[lineIdx]);
    let bestIdx = -1;
    let bestScore = 0;

    for (let idx = 0; idx < cleanExisting.length; idx += 1) {
      if (claimedExistingIndices.has(idx)) continue;
      const score = tokenJaccardSimilarity(lineTokens, tokenizeForSimilarity(cleanExisting[idx].text));
      if (score >= 0.65 && score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }

    if (bestIdx >= 0) {
      claimedExistingIndices.add(bestIdx);
      matchedByLineIndex.set(lineIdx, {
        ...cleanExisting[bestIdx],
        text: uniqueLines[lineIdx],
      });
    }
  }

  const usedIds = new Set<string>(
    Array.from(matchedByLineIndex.values()).map((item) => item.id)
  );
  const result: MemoryItem[] = [];
  for (let lineIdx = 0; lineIdx < uniqueLines.length; lineIdx += 1) {
    const matched = matchedByLineIndex.get(lineIdx);
    if (matched) {
      result.push(matched);
      continue;
    }
    const text = uniqueLines[lineIdx];
    const id = generateMemoryItemId(usedIds, text);
    usedIds.add(id);
    result.push({
      id,
      text,
      createdAt: nowIso,
      lastReinforcedAt: nowIso,
      mentions: 1,
      pinned: false,
    });
  }

  return result;
}

export function addMemoryItem(
  existingItems: MemoryItem[],
  newItemText: string,
  now?: Date | string | number | null
): { items: MemoryItem[]; content: string; added: boolean; duplicate: boolean } {
  const nowIso = toValidIsoTimestamp(now, new Date().toISOString());
  const cleanExisting = sanitizeMemoryItems(existingItems, nowIso);
  const cleaned = sanitizeMemoryItemText(newItemText);
  if (!cleaned) {
    return {
      items: cleanExisting,
      content: serializeMemoryItemsToContent(cleanExisting),
      added: false,
      duplicate: false,
    };
  }

  const candidateKey = normalizeBulletKey(cleaned);
  if (cleanExisting.some((item) => normalizeBulletKey(item.text) === candidateKey)) {
    return {
      items: cleanExisting,
      content: serializeMemoryItemsToContent(cleanExisting),
      added: false,
      duplicate: true,
    };
  }

  const usedIds = new Set(cleanExisting.map((item) => item.id));
  const nextItem: MemoryItem = {
    id: generateMemoryItemId(usedIds, cleaned),
    text: cleaned,
    createdAt: nowIso,
    lastReinforcedAt: nowIso,
    mentions: 1,
    pinned: false,
  };
  const nextItems = [...cleanExisting, nextItem];
  return {
    items: nextItems,
    content: serializeMemoryItemsToContent(nextItems),
    added: true,
    duplicate: false,
  };
}

export function removeMemoryItemById(
  existingItems: MemoryItem[],
  itemId: string
): { items: MemoryItem[]; content: string; removed: boolean } {
  const nextItems = existingItems.filter((item) => item.id !== itemId);
  return {
    items: nextItems,
    content: serializeMemoryItemsToContent(nextItems),
    removed: nextItems.length !== existingItems.length,
  };
}

export function togglePinMemoryItemById(
  existingItems: MemoryItem[],
  itemId: string
): { items: MemoryItem[]; content: string; toggled: boolean; pinned: boolean } {
  let toggled = false;
  let pinned = false;
  const nextItems = existingItems.map((item) => {
    if (item.id !== itemId) return item;
    toggled = true;
    pinned = !item.pinned;
    return { ...item, pinned };
  });
  return {
    items: nextItems,
    content: serializeMemoryItemsToContent(nextItems),
    toggled,
    pinned,
  };
}

/**
 * Updates a single structured Persona MemoryItem's text by ID while strictly preserving
 * `id`, `createdAt`, `lastReinforcedAt`, `mentions`, and `pinned` metadata.
 */
export function updateMemoryItemTextById(
  existingItems: MemoryItem[],
  itemId: string,
  nextText: string
): {
  items: MemoryItem[];
  content: string;
  updated: boolean;
  unchanged: boolean;
  empty: boolean;
  duplicate: boolean;
} {
  const canonicalExistingContent = serializeMemoryItemsToContent(existingItems);
  const targetIndex = existingItems.findIndex((item) => item.id === itemId);
  if (targetIndex < 0) {
    return {
      items: existingItems,
      content: canonicalExistingContent,
      updated: false,
      unchanged: true,
      empty: false,
      duplicate: false,
    };
  }

  const cleaned = sanitizeMemoryItemText(nextText);
  if (!cleaned) {
    return {
      items: existingItems,
      content: canonicalExistingContent,
      updated: false,
      unchanged: false,
      empty: true,
      duplicate: false,
    };
  }

  if (cleaned === existingItems[targetIndex].text) {
    return {
      items: existingItems,
      content: canonicalExistingContent,
      updated: false,
      unchanged: true,
      empty: false,
      duplicate: false,
    };
  }

  const candidateKey = normalizeBulletKey(cleaned);
  const collidesWithOther = existingItems.some(
    (item) => item.id !== itemId && normalizeBulletKey(item.text) === candidateKey
  );
  if (collidesWithOther) {
    return {
      items: existingItems,
      content: canonicalExistingContent,
      updated: false,
      unchanged: false,
      empty: false,
      duplicate: true,
    };
  }

  const nextItems = existingItems.map((item) =>
    item.id === itemId
      ? {
          ...item,
          text: cleaned,
        }
      : item
  );

  return {
    items: nextItems,
    content: serializeMemoryItemsToContent(nextItems),
    updated: true,
    unchanged: false,
    empty: false,
    duplicate: false,
  };
}

export function rewritePersonaNameInMemoryItems(
  items: MemoryItem[],
  oldName: string,
  newName: string
): { items: MemoryItem[]; content: string; changed: boolean } {
  let changed = false;
  const nextItems = items.map((item) => {
    const rewritten = rewritePersonaNameInMemoryText(item.text, oldName, newName);
    if (rewritten !== item.text) {
      changed = true;
      return { ...item, text: rewritten };
    }
    return item;
  });
  return {
    items: nextItems,
    content: serializeMemoryItemsToContent(nextItems),
    changed,
  };
}

/**
 * Deterministic ~400w budget compaction:
 * - Pinned items are STRICTLY protected (never dropped, never crashes even if pinned items alone exceed budget).
 * - Unpinned items are pruned lowest-priority first:
 *   1) lowest `mentions` count (`mentions: 1` one-offs first)
 *   2) oldest `lastReinforcedAt` (fallback `createdAt`)
 *   3) oldest `createdAt`
 * - Surviving items keep their relative order.
 */
export function enforcePersonaMemoryBudgetWithDropped(
  items: MemoryItem[],
  maxWords = MAX_PERSONA_MEMORY_WORDS,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): { kept: MemoryItem[]; dropped: MemoryItem[] } {
  if (!Array.isArray(items) || items.length === 0) return { kept: [], dropped: [] };
  const safeMaxWords = Math.max(1, Math.floor(maxWords));
  const safeMaxChars = Math.max(1, Math.floor(maxChars));

  const isWithinBudget = (list: MemoryItem[]): boolean => {
    if (list.length === 0) return true;
    const serialized = serializeMemoryBulletItems(
      list.map((item) => item.text),
      Number.MAX_SAFE_INTEGER
    );
    return countWords(serialized) <= safeMaxWords && serialized.length <= safeMaxChars;
  };

  if (isWithinBudget(items)) {
    return { kept: items, dropped: [] };
  }

  const unpinnedOrder = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !item.pinned)
    .sort((a, b) => {
      if (a.item.mentions !== b.item.mentions) {
        return a.item.mentions - b.item.mentions;
      }
      const aReinforced =
        Date.parse(a.item.lastReinforcedAt) || Date.parse(a.item.createdAt) || 0;
      const bReinforced =
        Date.parse(b.item.lastReinforcedAt) || Date.parse(b.item.createdAt) || 0;
      if (aReinforced !== bReinforced) {
        return aReinforced - bReinforced;
      }
      const aCreated = Date.parse(a.item.createdAt) || 0;
      const bCreated = Date.parse(b.item.createdAt) || 0;
      if (aCreated !== bCreated) {
        return aCreated - bCreated;
      }
      return b.index - a.index;
    });

  const droppedIndices = new Set<number>();
  for (const candidate of unpinnedOrder) {
    droppedIndices.add(candidate.index);
    const remaining = items.filter((_, idx) => !droppedIndices.has(idx));
    if (isWithinBudget(remaining)) {
      return {
        kept: remaining,
        dropped: items.filter((_, idx) => droppedIndices.has(idx)),
      };
    }
  }

  // All unpinned items pruned; preserve every pinned item safely even if pinned alone > budget.
  return {
    kept: items.filter((_, idx) => !droppedIndices.has(idx)),
    dropped: items.filter((_, idx) => droppedIndices.has(idx)),
  };
}

export function enforcePersonaMemoryBudget(
  items: MemoryItem[],
  maxWords = MAX_PERSONA_MEMORY_WORDS,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): MemoryItem[] {
  return enforcePersonaMemoryBudgetWithDropped(items, maxWords, maxChars).kept;
}

/**
 * Merges structured consolidation output (`personaMemoryItems`) with existing metadata:
 * - Hard-protects pinned items (verbatim text preserved; omitted pinned items re-injected).
 * - Reinforces matched items (`mentions + 1`, `lastReinforcedAt = now`) without duplicating.
 * - Matches by `id` first, then by normalized text key (catches dropped IDs cleanly).
 * - Enforces ~400w budget via `enforcePersonaMemoryBudgetWithDropped` and reports evicted items.
 */
export function mergeConsolidatedMemoryItemsWithReport(
  existingItems: MemoryItem[],
  incomingRaw: ConsolidatedMemoryItemInput[],
  now?: Date | string | number | null
): { items: MemoryItem[]; compactedItems: MemoryItem[] } {
  const nowIso = toValidIsoTimestamp(now, new Date().toISOString());
  const cleanExisting = sanitizeMemoryItems(existingItems, nowIso);
  const existingById = new Map<string, MemoryItem>();
  const existingByKey = new Map<string, MemoryItem>();
  const usedIds = new Set<string>();

  for (const item of cleanExisting) {
    existingById.set(item.id, item);
    existingByKey.set(normalizeBulletKey(item.text), item);
    usedIds.add(item.id);
  }

  const merged: MemoryItem[] = [];
  const mergedIndexById = new Map<string, number>();
  const mergedIndexByKey = new Map<string, number>();
  const reinforcedInCallIds = new Set<string>();

  for (const raw of incomingRaw) {
    if (!raw || typeof raw !== 'object') continue;
    const cleanedText = sanitizeMemoryItemText(raw.text);
    if (!cleanedText) continue;
    const key = normalizeBulletKey(cleanedText);
    if (!key) continue;

    const requestedId =
      typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : null;
    const matchedExisting =
      (requestedId ? existingById.get(requestedId) : undefined) ?? existingByKey.get(key);
    const wantsReinforce = raw.reinforced === true;

    if (matchedExisting) {
      const existingMergedIdx = mergedIndexById.get(matchedExisting.id);
      if (existingMergedIdx !== undefined) {
        if (wantsReinforce && !reinforcedInCallIds.has(matchedExisting.id)) {
          merged[existingMergedIdx] = {
            ...merged[existingMergedIdx],
            mentions: Math.min(MAX_MEMORY_ITEM_MENTIONS, merged[existingMergedIdx].mentions + 1),
            lastReinforcedAt: nowIso,
          };
          reinforcedInCallIds.add(matchedExisting.id);
        }
        continue;
      }

      // Pinned items ALWAYS retain their locked text verbatim; unpinned items may be refined.
      const finalText = matchedExisting.pinned ? matchedExisting.text : cleanedText;
      const finalKey = normalizeBulletKey(finalText);
      const duplicateKeyIdx = mergedIndexByKey.get(finalKey);
      if (duplicateKeyIdx !== undefined) {
        if (matchedExisting.pinned && !merged[duplicateKeyIdx].pinned) {
          merged[duplicateKeyIdx] = {
            ...matchedExisting,
            mentions: Math.max(
              matchedExisting.mentions + (wantsReinforce ? 1 : 0),
              merged[duplicateKeyIdx].mentions
            ),
            lastReinforcedAt: wantsReinforce ? nowIso : matchedExisting.lastReinforcedAt,
            pinned: true,
          };
          mergedIndexById.set(matchedExisting.id, duplicateKeyIdx);
          if (wantsReinforce) reinforcedInCallIds.add(matchedExisting.id);
        }
        continue;
      }

      const nextMentions = wantsReinforce
        ? Math.min(MAX_MEMORY_ITEM_MENTIONS, matchedExisting.mentions + 1)
        : matchedExisting.mentions;
      const nextReinforcedAt = wantsReinforce ? nowIso : matchedExisting.lastReinforcedAt;
      if (wantsReinforce) {
        reinforcedInCallIds.add(matchedExisting.id);
      }

      const nextItem: MemoryItem = {
        id: matchedExisting.id,
        text: finalText,
        createdAt: matchedExisting.createdAt,
        lastReinforcedAt: nextReinforcedAt,
        mentions: nextMentions,
        pinned: matchedExisting.pinned,
      };
      const idx = merged.length;
      merged.push(nextItem);
      mergedIndexById.set(nextItem.id, idx);
      mergedIndexByKey.set(finalKey, idx);
      continue;
    }

    // Brand-new fact
    if (mergedIndexByKey.has(key)) {
      continue;
    }
    const id = generateMemoryItemId(usedIds, cleanedText);
    usedIds.add(id);
    const nextItem: MemoryItem = {
      id,
      text: cleanedText,
      createdAt: nowIso,
      lastReinforcedAt: nowIso,
      mentions: 1,
      pinned: false,
    };
    const idx = merged.length;
    merged.push(nextItem);
    mergedIndexById.set(id, idx);
    mergedIndexByKey.set(key, idx);
  }

  // Hard Pinned Protection: unconditionally re-inject any pinned item the LLM omitted.
  const missingPinned = cleanExisting.filter(
    (item) => item.pinned && !mergedIndexById.has(item.id)
  );
  const combined = missingPinned.length > 0 ? [...missingPinned, ...merged] : merged;

  const budgetResult = enforcePersonaMemoryBudgetWithDropped(
    combined,
    MAX_PERSONA_MEMORY_WORDS,
    MAX_PERSONA_MEMORY_CHARS
  );
  return {
    items: budgetResult.kept,
    compactedItems: budgetResult.dropped,
  };
}

export function mergeConsolidatedMemoryItems(
  existingItems: MemoryItem[],
  incomingRaw: ConsolidatedMemoryItemInput[],
  now?: Date | string | number | null
): MemoryItem[] {
  return mergeConsolidatedMemoryItemsWithReport(existingItems, incomingRaw, now).items;
}

/**
 * Compact age string for LLM consolidation prompts (e.g. "today", "1d", "14d", "2mo", "1y").
 */
export function formatMemoryItemAgeForPrompt(
  iso: string | null | undefined,
  now?: Date | string | number | null
): string {
  if (!iso) return 'today';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'today';
  const refMs = resolveValidDate(now)?.getTime() ?? Date.now();
  const diffDays = Math.max(0, Math.floor((refMs - ts) / 86_400_000));
  if (diffDays === 0) return 'today';
  if (diffDays < 30) return `${diffDays}d`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
  return `${Math.floor(diffDays / 365)}y`;
}

export interface FormattedMemoryItemMeta {
  shortDate: string;
  shortTime: string;
  relativeAge: string;
  compactLabel: string;
  tooltip: string;
}

function normalizeFormattedTimeSpaces(value: string): string {
  return value.replace(/[\u00a0\u202f]+/g, ' ').trim();
}

function getCalendarPartsInZone(
  date: Date,
  timeZone?: string
): { year: number; month: number; day: number } {
  if (!timeZone) {
    return {
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
    };
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(date);
    const year = Number(parts.find((p) => p.type === 'year')?.value);
    const month = Number(parts.find((p) => p.type === 'month')?.value);
    const day = Number(parts.find((p) => p.type === 'day')?.value);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  } catch {
    // Fallback to local Date methods if timezone is unavailable
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

function formatWithSafeZone(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string
): string {
  if (timeZone) {
    try {
      return normalizeFormattedTimeSpaces(
        new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date)
      );
    } catch {
      // Fall back to local timezone
    }
  }
  return normalizeFormattedTimeSpaces(new Intl.DateTimeFormat('en-US', options).format(date));
}

/**
 * Formats inline date + local time metadata (e.g. "Dec 17 · 5:17 PM") for MemoryDrawer persona cards
 * so timestamps are immediately legible on mobile without hovering.
 */
export function formatMemoryItemDisplayMeta(
  item: Pick<MemoryItem, 'createdAt' | 'lastReinforcedAt' | 'mentions'>,
  now?: Date | string | number | null,
  timeZone?: string
): FormattedMemoryItemMeta {
  const refDate = resolveValidDate(now) ?? new Date();
  const activeIso = item.lastReinforcedAt || item.createdAt;
  const activeMs = Date.parse(activeIso);
  const createdMs = Date.parse(item.createdAt);

  if (!Number.isFinite(activeMs)) {
    return {
      shortDate: '',
      shortTime: '',
      relativeAge: '',
      compactLabel: '',
      tooltip: '',
    };
  }

  const activeDate = new Date(activeMs);
  const activeParts = getCalendarPartsInZone(activeDate, timeZone);
  const refParts = getCalendarPartsInZone(refDate, timeZone);
  const sameYear = activeParts.year === refParts.year;

  const shortDate = formatWithSafeZone(
    activeDate,
    {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    },
    timeZone
  );
  const shortTime = formatWithSafeZone(
    activeDate,
    {
      hour: 'numeric',
      minute: '2-digit',
    },
    timeZone
  );

  const diffMs = Math.max(0, refDate.getTime() - activeMs);
  const diffDays = Math.floor(diffMs / 86_400_000);
  const sameLocalDay =
    activeParts.year === refParts.year &&
    activeParts.month === refParts.month &&
    activeParts.day === refParts.day;

  let relativeAge = 'Today';
  if (!sameLocalDay) {
    if (diffDays <= 1) {
      relativeAge = '1d ago';
    } else if (diffDays < 14) {
      relativeAge = `${diffDays}d ago`;
    } else if (diffDays < 60) {
      relativeAge = `${Math.floor(diffDays / 7)}w ago`;
    } else if (diffDays < 365) {
      relativeAge = `${Math.floor(diffDays / 30)}mo ago`;
    } else {
      relativeAge = `${Math.floor(diffDays / 365)}y ago`;
    }
  }

  const compactLabel = shortTime ? `${shortDate} · ${shortTime}` : shortDate;

  const fullDateOpts: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  };
  const timeOpts: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
  };
  const createdDate = Number.isFinite(createdMs) ? new Date(createdMs) : activeDate;
  const addedFull = `${formatWithSafeZone(createdDate, fullDateOpts, timeZone)} · ${formatWithSafeZone(createdDate, timeOpts, timeZone)}`;
  const reinforcedFull = `${formatWithSafeZone(activeDate, fullDateOpts, timeZone)} · ${shortTime}`;

  const tooltipParts = [`Added ${addedFull}`];
  if (item.mentions > 1) {
    tooltipParts.push(`Reinforced ×${item.mentions} (last ${reinforcedFull})`);
  } else if (reinforcedFull !== addedFull) {
    tooltipParts.push(`Updated ${reinforcedFull}`);
  }

  return {
    shortDate,
    shortTime,
    relativeAge,
    compactLabel,
    tooltip: tooltipParts.join(' · '),
  };
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_NAME_LOOKUP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export interface ParsedBirthday {
  month: number;
  day: number;
  year: number | null;
  isoDate: string | null;
  formattedDate: string;
}

export interface FormattedBirthdayFact {
  label: 'Birthday' | 'Age';
  value: string;
  bullet: string;
  parsed: ParsedBirthday | null;
  age: number | null;
}

function resolveValidDate(input?: Date | number | string | null): Date | null {
  if (input === null || input === undefined) return null;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isFinite(date.getTime()) ? date : null;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function buildParsedBirthday(month: number, day: number, year: number | null): ParsedBirthday | null {
  if (year !== null && (year < 1900 || year > 2100)) return null;
  // Use leap year 2000 when birth year is omitted so Feb 29 is valid while Feb 30 is rejected
  const checkYear = year ?? 2000;
  if (!isValidCalendarDate(checkYear, month, day)) return null;
  const monthLabel = MONTH_SHORT_NAMES[month - 1];
  const formattedDate = year !== null ? `${monthLabel} ${day}, ${year}` : `${monthLabel} ${day}`;
  const isoDate =
    year !== null
      ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      : null;
  return {
    month,
    day,
    year,
    isoDate,
    formattedDate,
  };
}

/**
 * Parses common Birthday inputs while supporting optional birth year:
 * - YYYY-MM-DD (e.g. "1999-01-01")
 * - Month Day, Year (e.g. "Jan 1, 1999", "January 1 1999", "Oct 12th")
 * - Day Month Year (e.g. "1 Jan 1999", "12 Oct")
 * - Numeric MM/DD/YYYY (e.g. "01/01/1999")
 * - Partial ISO "--MM-DD"
 */
export function parseBirthdayInput(raw: string | null | undefined): ParsedBirthday | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;

  // 1. YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    return buildParsedBirthday(Number(isoMatch[2]), Number(isoMatch[3]), Number(isoMatch[1]));
  }

  // 2. Partial ISO --MM-DD
  const partialIsoMatch = /^--(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (partialIsoMatch) {
    return buildParsedBirthday(Number(partialIsoMatch[1]), Number(partialIsoMatch[2]), null);
  }

  // 3. Month Day[, Year] (e.g. "Jan 1, 1999", "October 12", "Oct 12th, 1998")
  const monthFirstMatch =
    /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:(?:,\s*|\s+)(\d{4}))?$/i.exec(trimmed);
  if (monthFirstMatch) {
    const month = MONTH_NAME_LOOKUP[monthFirstMatch[1].toLowerCase()];
    if (month) {
      const day = Number(monthFirstMatch[2]);
      const year = monthFirstMatch[3] ? Number(monthFirstMatch[3]) : null;
      return buildParsedBirthday(month, day, year);
    }
  }

  // 4. Day Month[, Year] (e.g. "1 Jan 1999", "12 Oct")
  const dayFirstMatch =
    /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?(?:(?:,\s*|\s+)(\d{4}))?$/i.exec(trimmed);
  if (dayFirstMatch) {
    const month = MONTH_NAME_LOOKUP[dayFirstMatch[2].toLowerCase()];
    if (month) {
      const day = Number(dayFirstMatch[1]);
      const year = dayFirstMatch[3] ? Number(dayFirstMatch[3]) : null;
      return buildParsedBirthday(month, day, year);
    }
  }

  // 5. Numeric MM/DD/YYYY (or DD/MM/YYYY when first part > 12)
  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (slashMatch) {
    const first = Number(slashMatch[1]);
    const second = Number(slashMatch[2]);
    const year = Number(slashMatch[3]);
    if (first >= 1 && first <= 12) {
      return buildParsedBirthday(first, second, year);
    }
    if (first > 12 && second >= 1 && second <= 12) {
      return buildParsedBirthday(second, first, year);
    }
  }

  return null;
}

/**
 * Calculates current whole-year age from a parsed birthday with a birth year.
 */
export function calculateAgeFromBirthday(
  parsed: ParsedBirthday | null | undefined,
  now?: Date | number | string | null,
  timeZone?: string
): number | null {
  if (!parsed || parsed.year === null) return null;
  const refDate = resolveValidDate(now) ?? new Date();

  let refYear = refDate.getFullYear();
  let refMonth = refDate.getMonth() + 1;
  let refDay = refDate.getDate();

  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
      }).formatToParts(refDate);
      const y = Number(parts.find((p) => p.type === 'year')?.value);
      const m = Number(parts.find((p) => p.type === 'month')?.value);
      const d = Number(parts.find((p) => p.type === 'day')?.value);
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        refYear = y;
        refMonth = m;
        refDay = d;
      }
    } catch {
      // Fall back to local calendar parts if timeZone is invalid
    }
  }

  let age = refYear - parsed.year;
  if (refMonth < parsed.month || (refMonth === parsed.month && refDay < parsed.day)) {
    age -= 1;
  }
  if (age < 0 || age > 130) return null;
  return age;
}

/**
 * Formats a birthday (or legacy saved birthday/age value) into a clean Global Memory fact,
 * auto-calculating current age whenever a birth year is present.
 */
export function formatBirthdayFact(
  raw: string | null | undefined,
  now?: Date | number | string | null,
  timeZone?: string
): FormattedBirthdayFact | null {
  const clean = sanitizeProfileField(raw);
  if (!clean) return null;

  const parsed = parseBirthdayInput(clean);
  if (parsed) {
    const age = calculateAgeFromBirthday(parsed, now, timeZone);
    const value =
      age !== null ? `${parsed.formattedDate} (Age: ${age})` : parsed.formattedDate;
    return {
      label: 'Birthday',
      value,
      bullet: `Birthday: ${value}`,
      parsed,
      age,
    };
  }

  // Backwards compatibility for legacy age-only values (e.g. "28")
  if (/^\d{1,3}$/.test(clean)) {
    const ageNum = Number(clean);
    if (ageNum >= 1 && ageNum <= 130) {
      return {
        label: 'Age',
        value: clean,
        bullet: `Age: ${clean}`,
        parsed: null,
        age: ageNum,
      };
    }
  }

  // Backwards compatibility for any legacy freeform value (e.g. "Jan 1 / 27")
  return {
    label: 'Birthday',
    value: clean,
    bullet: `Birthday: ${clean}`,
    parsed: null,
    age: null,
  };
}

/**
 * Returns true when `timeZone` is a valid non-empty IANA time zone identifier
 * supported by `Intl.DateTimeFormat` (e.g. `"America/New_York"`).
 */
export function isValidIanaTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string') return false;
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the client's real IANA time zone (e.g. `"America/New_York"`).
 * Returns `undefined` if unavailable instead of forcing `"UTC"`, so browser-side
 * formatters fall back to local system time rather than UTC.
 */
export function resolveClientTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidIanaTimeZone(tz) ? tz.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Formats a Date into a clear local date, day of week, and time string for Start Call
 * (e.g. "Thursday, December 17, 2026, 1:15 PM EST").
 */
export function formatCurrentLocalDateTime(
  now?: Date | number | string | null,
  timeZone?: string
): string {
  const date = resolveValidDate(now);
  if (!date) return '';

  const safeTimeZone = isValidIanaTimeZone(timeZone) ? timeZone.trim() : undefined;
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
    ...(safeTimeZone ? { timeZone: safeTimeZone } : {}),
  };

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', options).formatToParts(date);
  } catch {
    const { timeZone: _ignored, ...fallbackOptions } = options;
    void _ignored;
    parts = new Intl.DateTimeFormat('en-US', fallbackOptions).formatToParts(date);
  }

  const getPart = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value?.trim() ?? '';

  const weekday = getPart('weekday');
  const month = getPart('month');
  const day = getPart('day');
  const year = getPart('year');
  const hour = getPart('hour');
  const minute = getPart('minute');
  const dayPeriod = getPart('dayPeriod');
  const tzName = getPart('timeZoneName');

  if (!weekday || !month || !day || !year || !hour || !minute) {
    return date.toString();
  }

  const timeStr = dayPeriod ? `${hour}:${minute} ${dayPeriod}` : `${hour}:${minute}`;
  return `${weekday}, ${month} ${day}, ${year}, ${timeStr}${tzName ? ` ${tzName}` : ''}`;
}

export function buildCurrentLocalDateTimeLine(
  now?: Date | number | string | null,
  timeZone?: string
): string {
  const formatted = formatCurrentLocalDateTime(now, timeZone);
  return formatted ? `Current local date & time: ${formatted}.` : '';
}

export interface TimestampedMessageLike {
  kind?: string | null;
  speaker?: string | null;
  role?: string | null;
  createdAt?: string | Date | number | null;
  created_at?: string | Date | number | null;
  timestamp?: number | null;
  meta_json?: Record<string, unknown> | null;
}

/**
 * Returns the epoch-ms timestamp of the most recent non-divider user/model message,
 * or `null` when no saved messages exist.
 */
export function getLatestSavedMessageTimestamp(
  messages: ReadonlyArray<TimestampedMessageLike> | null | undefined
): number | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  let latestMs: number | null = null;
  for (const item of messages) {
    if (!item || typeof item !== 'object') continue;
    if (
      item.kind === 'divider' ||
      (item.meta_json && typeof item.meta_json === 'object' && item.meta_json.kind === 'divider')
    ) {
      continue;
    }
    const role = typeof item.role === 'string' ? item.role : item.speaker;
    if (role !== 'user' && role !== 'model') continue;

    const rawTs = item.createdAt ?? item.created_at ?? item.timestamp;
    const resolved = resolveValidDate(rawTs);
    if (!resolved) continue;
    const ms = resolved.getTime();
    if (latestMs === null || ms > latestMs) {
      latestMs = ms;
    }
  }
  return latestMs;
}

/**
 * Formats a compact calendar date (e.g. "Dec 6", or "Dec 6, 2025" when in a different year than `now`)
 * in the requested IANA time zone.
 */
export function formatShortCalendarDate(
  target?: Date | number | string | null,
  now?: Date | number | string | null,
  timeZone?: string
): string {
  const targetDate = resolveValidDate(target);
  if (!targetDate) return '';
  const safeTimeZone = isValidIanaTimeZone(timeZone) ? timeZone.trim() : undefined;
  const nowDate = resolveValidDate(now);
  const targetParts = getCalendarPartsInZone(targetDate, safeTimeZone);
  const sameYear = nowDate
    ? getCalendarPartsInZone(nowDate, safeTimeZone).year === targetParts.year
    : true;
  return formatWithSafeZone(
    targetDate,
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
    safeTimeZone
  );
}

function getCalendarDayDiffInZone(
  earlier: Date,
  later: Date,
  safeTimeZone?: string
): number {
  const lastParts = getCalendarPartsInZone(earlier, safeTimeZone);
  const nowParts = getCalendarPartsInZone(later, safeTimeZone);
  const lastDayNum = Math.floor(
    Date.UTC(lastParts.year, lastParts.month - 1, lastParts.day) / 86_400_000
  );
  const nowDayNum = Math.floor(
    Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day) / 86_400_000
  );
  return nowDayNum - lastDayNum;
}

function formatSubTwoHourElapsedBase(elapsedMs: number): string {
  const totalMinutes = Math.max(15, Math.round(elapsedMs / 60_000));
  if (totalMinutes < 60) {
    return `${totalMinutes} minutes`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (remMinutes === 0) {
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return `${hours}h ${remMinutes}m`;
}

/**
 * Formats a human-friendly elapsed phrase (e.g. "38 minutes ago (9:46 AM)", "~5 hours ago",
 * "yesterday at 9:14 PM", "15 days ago (Dec 6)") respecting the client's local timezone.
 * Returns `""` when < 15 minutes have elapsed or either timestamp is missing/invalid.
 */
export function formatLastConversationEndedPhrase(
  lastMessageAt?: Date | number | string | null,
  now?: Date | number | string | null,
  timeZone?: string,
  options?: { includeTime?: boolean }
): string {
  const lastDate = resolveValidDate(lastMessageAt);
  const nowDate = resolveValidDate(now);
  if (!lastDate || !nowDate) return '';

  const elapsedMs = nowDate.getTime() - lastDate.getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_CONVERSATION_GAP_MS) {
    return '';
  }

  const safeTimeZone = isValidIanaTimeZone(timeZone) ? timeZone.trim() : undefined;
  if (elapsedMs < 2 * 60 * 60 * 1000) {
    const elapsedBase = formatSubTwoHourElapsedBase(elapsedMs);
    if (options?.includeTime === false) {
      return `${elapsedBase} ago`;
    }
    const timeStr = formatWithSafeZone(
      lastDate,
      { hour: 'numeric', minute: '2-digit', hour12: true },
      safeTimeZone
    );
    return timeStr ? `${elapsedBase} ago (${timeStr})` : `${elapsedBase} ago`;
  }

  const calendarDayDiff = getCalendarDayDiffInZone(lastDate, nowDate, safeTimeZone);

  if (calendarDayDiff <= 0) {
    const hours = Math.max(2, Math.round(elapsedMs / 3_600_000));
    return `~${hours} hours ago`;
  }

  if (calendarDayDiff === 1) {
    const timeStr = formatWithSafeZone(
      lastDate,
      { hour: 'numeric', minute: '2-digit', hour12: true },
      safeTimeZone
    );
    return timeStr ? `yesterday at ${timeStr}` : 'yesterday';
  }

  const shortDate = formatShortCalendarDate(lastDate, nowDate, safeTimeZone);
  const dateSuffix = shortDate ? ` (${shortDate})` : '';

  if (calendarDayDiff <= 29) {
    return `${calendarDayDiff} days ago${dateSuffix}`;
  }

  if (calendarDayDiff < 365) {
    const months = Math.max(1, Math.round(calendarDayDiff / 30));
    return `${months === 1 ? 'about a month ago' : `${months} months ago`}${dateSuffix}`;
  }

  const years = Math.max(1, Math.round(calendarDayDiff / 365));
  return `${years === 1 ? 'about a year ago' : `${years} years ago`}${dateSuffix}`;
}

export interface TemporalBoundaryNoteInput {
  lastMessageAt?: Date | number | string | null;
  now?: Date | number | string | null;
  timeZone?: string;
  channel?: 'live_call' | 'text_dm';
}

/**
 * Builds an unmistakable `[End of past history — ...]` boundary note when >= 15 minutes
 * have elapsed since the previous saved message, or returns `""` otherwise.
 */
export function buildTemporalBoundaryNote(input: TemporalBoundaryNoteInput): string {
  const lastDate = resolveValidDate(input.lastMessageAt);
  const nowDate = resolveValidDate(input.now);
  if (!lastDate || !nowDate) return '';

  const elapsedMs = nowDate.getTime() - lastDate.getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_CONVERSATION_GAP_MS) {
    return '';
  }

  const safeTimeZone = isValidIanaTimeZone(input.timeZone) ? input.timeZone.trim() : undefined;
  const calendarDayDiff = getCalendarDayDiffInZone(lastDate, nowDate, safeTimeZone);
  const nowDateLabel = formatShortCalendarDate(nowDate, nowDate, safeTimeZone);
  const nowTimeLabel = formatWithSafeZone(
    nowDate,
    { hour: 'numeric', minute: '2-digit', hour12: true },
    safeTimeZone
  );
  const nowStamp = [nowDateLabel, nowTimeLabel].filter(Boolean).join(', ');

  let elapsedLabel = '';
  if (elapsedMs < 2 * 60 * 60 * 1000) {
    const elapsedBase = formatSubTwoHourElapsedBase(elapsedMs);
    const verb = elapsedBase === '1 hour' ? 'has' : 'have';
    const lastTime = formatWithSafeZone(
      lastDate,
      { hour: 'numeric', minute: '2-digit', hour12: true },
      safeTimeZone
    );
    elapsedLabel = lastTime
      ? `${elapsedBase} ${verb} passed (last message at ${lastTime})`
      : `${elapsedBase} ${verb} passed`;
  } else if (calendarDayDiff <= 0) {
    const hours = Math.max(2, Math.round(elapsedMs / 3_600_000));
    elapsedLabel = `~${hours} hours have passed`;
  } else if (calendarDayDiff === 1) {
    const lastTime = formatWithSafeZone(
      lastDate,
      { hour: 'numeric', minute: '2-digit', hour12: true },
      safeTimeZone
    );
    elapsedLabel = lastTime ? `since yesterday at ${lastTime}` : 'a day has passed';
  } else if (calendarDayDiff <= 29) {
    elapsedLabel = `${calendarDayDiff} days have passed`;
  } else if (calendarDayDiff < 365) {
    const months = Math.max(1, Math.round(calendarDayDiff / 30));
    elapsedLabel = months === 1 ? 'about a month has passed' : `~${months} months have passed`;
  } else {
    const years = Math.max(1, Math.round(calendarDayDiff / 365));
    elapsedLabel = years === 1 ? 'about a year has passed' : `~${years} years have passed`;
  }

  const sessionKind =
    input.channel === 'text_dm'
      ? 'Brand-new text exchange starting now'
      : 'Brand-new live call starting now';
  const nowSuffix = nowStamp ? ` on ${nowStamp}` : '';
  return `[End of past history — ${elapsedLabel}. ${sessionKind}${nowSuffix}. Treat messages above as past history only, not turns from this moment.]`;
}

export type LiveSeedGapKind = 'none' | 'recent' | 'short_gap' | 'stale_gap';

export interface LiveSeedCaptionInput extends TimestampedMessageLike {
  text?: string | null;
}

export interface LiveSeedCaptionOutput {
  speaker: 'user' | 'model';
  text: string;
}

export interface SeededChatLine {
  role: 'user' | 'model';
  speaker: string;
  text: string;
  createdAt?: string | null;
  isFramingNote?: boolean;
}

export interface PrepareLiveSeedResult {
  seedCaptions: LiveSeedCaptionOutput[];
  displayLines: SeededChatLine[];
  gapKind: LiveSeedGapKind;
  gapPhrase: string;
}

/**
 * Prepares `seedCaptions` for a fresh Live 1 `resume_call` start without touching
 * `src/server/liveConfig.ts` or mid-call reconnect/rollover flows:
 * - `< 15 minutes`: returns raw recent spoken lines (up to `maxLines`) untouched.
 * - `15 minutes .. < 2 calendar days`: preserves recent lines (up to `maxLines - 2`) with a
 *   timestamped opening header and an explicit closing boundary `user` line.
 * - `>= 2 calendar days`: wraps the last 10 spoken lines into a single framed `user` context
 *   note followed by a separate final closing boundary `user` line, so zero `model` turns sit
 *   immediately before the user's first live spoken word and the closing boundary can never
 *   be truncated.
 */
export function prepareLiveSeedCaptionsForStart(
  captions: ReadonlyArray<LiveSeedCaptionInput> | null | undefined,
  options?: {
    now?: Date | number | string | null;
    timeZone?: string;
    personaName?: string | null;
    maxLines?: number;
    staleMaxLines?: number;
  }
): PrepareLiveSeedResult {
  if (!Array.isArray(captions) || captions.length === 0) {
    return { seedCaptions: [], displayLines: [], gapKind: 'none', gapPhrase: '' };
  }

  const maxLines = Math.max(4, Math.floor(options?.maxLines ?? 30));
  const staleMaxLines = Math.max(2, Math.min(12, Math.floor(options?.staleMaxLines ?? 10)));
  const cleanPersonaName = (options?.personaName ?? '').trim() || 'Assistant';
  const spoken = captions
    .filter((entry): entry is LiveSeedCaptionInput => {
      if (!entry || typeof entry !== 'object') return false;
      if (
        entry.kind === 'divider' ||
        (entry.meta_json && typeof entry.meta_json === 'object' && entry.meta_json.kind === 'divider')
      ) {
        return false;
      }
      const role = typeof entry.role === 'string' ? entry.role : entry.speaker;
      const text = typeof entry.text === 'string' ? entry.text.trim() : '';
      return (role === 'user' || role === 'model') && text.length > 0;
    })
    .map((entry) => ({
      speaker: (typeof entry.role === 'string' ? entry.role : entry.speaker) as 'user' | 'model',
      text: String(entry.text).trim(),
      ts: resolveValidDate(entry.createdAt ?? entry.created_at ?? entry.timestamp),
    }));

  if (spoken.length === 0) {
    return { seedCaptions: [], displayLines: [], gapKind: 'none', gapPhrase: '' };
  }

  const toDisplayLine = (line: {
    speaker: 'user' | 'model';
    text: string;
    ts: Date | null;
  }): SeededChatLine => ({
    role: line.speaker,
    speaker: line.speaker === 'user' ? 'You' : cleanPersonaName,
    text: line.text,
    createdAt: line.ts ? line.ts.toISOString() : null,
  });

  const nowDate = resolveValidDate(options?.now) ?? new Date();
  const safeTimeZone = isValidIanaTimeZone(options?.timeZone) ? options!.timeZone!.trim() : undefined;
  let lastDate: Date | null = null;
  for (let i = spoken.length - 1; i >= 0; i -= 1) {
    if (spoken[i].ts) {
      lastDate = spoken[i].ts;
      break;
    }
  }

  if (!lastDate) {
    const recentSlice = spoken.slice(-maxLines);
    return {
      seedCaptions: recentSlice.map(({ speaker, text }) => ({ speaker, text })),
      displayLines: recentSlice.map(toDisplayLine),
      gapKind: 'recent',
      gapPhrase: '',
    };
  }

  const elapsedMs = nowDate.getTime() - lastDate.getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < MIN_CONVERSATION_GAP_MS) {
    const recentSlice = spoken.slice(-maxLines);
    return {
      seedCaptions: recentSlice.map(({ speaker, text }) => ({ speaker, text })),
      displayLines: recentSlice.map(toDisplayLine),
      gapKind: 'recent',
      gapPhrase: '',
    };
  }

  const calendarDayDiff = getCalendarDayDiffInZone(lastDate, nowDate, safeTimeZone);
  const gapPhrase = formatLastConversationEndedPhrase(lastDate, nowDate, safeTimeZone);
  const closingBoundary = buildTemporalBoundaryNote({
    lastMessageAt: lastDate,
    now: nowDate,
    timeZone: safeTimeZone,
    channel: 'live_call',
  });
  const lastDateLabel = formatShortCalendarDate(lastDate, nowDate, safeTimeZone);
  const lastTimeLabel = formatWithSafeZone(
    lastDate,
    { hour: 'numeric', minute: '2-digit', hour12: true },
    safeTimeZone
  );
  const lastStamp = [lastDateLabel, lastTimeLabel].filter(Boolean).join(', ');

  if (calendarDayDiff >= 2) {
    const tail = spoken.slice(-staleMaxLines);
    const transcriptBlock = tail
      .map((line) => {
        const who = line.speaker === 'user' ? 'You' : cleanPersonaName;
        const snippet = line.text.replace(/\s+/g, ' ').slice(0, 320);
        return `${who}: ${snippet}`;
      })
      .join('\n');
    const header = `[PAST CONVERSATION — ${lastStamp || 'earlier'} (${gapPhrase}) — background context only, NOT from this call]`;
    const combinedBlock = `${header}\n${transcriptBlock}`;
    return {
      seedCaptions: [
        { speaker: 'user', text: combinedBlock },
        { speaker: 'user', text: closingBoundary },
      ],
      displayLines: [
        {
          role: 'user',
          speaker: 'Context Note',
          text: combinedBlock,
          createdAt: lastDate.toISOString(),
          isFramingNote: true,
        },
        {
          role: 'user',
          speaker: 'Context Note',
          text: closingBoundary,
          createdAt: nowDate.toISOString(),
          isFramingNote: true,
        },
      ],
      gapKind: 'stale_gap',
      gapPhrase,
    };
  }

  // Short gap (15m .. < 2 calendar days): keep recent turns + explicit opening & closing boundaries
  const bodyLimit = Math.max(1, maxLines - 2);
  const bodySlice = spoken.slice(-bodyLimit);
  const tail = bodySlice.map(({ speaker, text }) => ({ speaker, text }));
  const headerGapPhrase = formatLastConversationEndedPhrase(lastDate, nowDate, safeTimeZone, {
    includeTime: false,
  });
  const openingHeader = `[Past conversation from ${lastStamp || 'earlier'} (${headerGapPhrase}) — prior context only]`;
  return {
    seedCaptions: [
      { speaker: 'user', text: openingHeader },
      ...tail,
      { speaker: 'user', text: closingBoundary },
    ],
    displayLines: [
      {
        role: 'user',
        speaker: 'Context Note',
        text: openingHeader,
        createdAt: lastDate.toISOString(),
        isFramingNote: true,
      },
      ...bodySlice.map(toDisplayLine),
      {
        role: 'user',
        speaker: 'Context Note',
        text: closingBoundary,
        createdAt: nowDate.toISOString(),
        isFramingNote: true,
      },
    ],
    gapKind: 'short_gap',
    gapPhrase,
  };
}

/**
 * Builds the single passive `Last conversation ended: ...` prompt line when >= 15 minutes
 * have elapsed since the persona's most recent saved message, or returns `""` otherwise.
 */
export function buildLastConversationEndedLine(
  lastMessageAt?: Date | number | string | null,
  now?: Date | number | string | null,
  timeZone?: string
): string {
  const phrase = formatLastConversationEndedPhrase(lastMessageAt, now, timeZone);
  return phrase ? `Last conversation ended: ${phrase}. ${LAST_CONVERSATION_GAP_RULE}` : '';
}

export interface TimeAndGapContextSummary {
  currentTimeLine: string;
  gapLine: string;
  gapPhrase: string;
  lastMessageAtMs: number | null;
  elapsedMs: number | null;
  hasGap: boolean;
}

/**
 * Builds the exact local clock and elapsed-gap anchor lines injected into `systemInstruction`
 * at Start Call (so ContextPreviewPopover renders 100% verbatim what the model receives).
 */
export function buildTimeAndGapContextSummary(input: {
  now?: Date | number | string | null;
  timeZone?: string;
  lastMessageAt?: Date | number | string | null;
  includeGap?: boolean;
}): TimeAndGapContextSummary {
  const nowDate = resolveValidDate(input.now) ?? new Date();
  const lastDate = resolveValidDate(input.lastMessageAt);
  const currentTimeLine = buildCurrentLocalDateTimeLine(nowDate, input.timeZone);
  const lastMessageAtMs = lastDate ? lastDate.getTime() : null;
  const elapsedMs =
    lastMessageAtMs !== null ? Math.max(0, nowDate.getTime() - lastMessageAtMs) : null;

  if (input.includeGap === false || !lastDate) {
    return {
      currentTimeLine,
      gapLine: '',
      gapPhrase: '',
      lastMessageAtMs,
      elapsedMs,
      hasGap: false,
    };
  }

  const gapPhrase = formatLastConversationEndedPhrase(lastDate, nowDate, input.timeZone);
  const gapLine = gapPhrase
    ? `Last conversation ended: ${gapPhrase}. ${LAST_CONVERSATION_GAP_RULE}`
    : '';
  return {
    currentTimeLine,
    gapLine,
    gapPhrase,
    lastMessageAtMs,
    elapsedMs,
    hasGap: gapLine.length > 0,
  };
}

function injectLineAfterCurrentTime(instruction: string, extraLine: string): string {
  const cleanExtra = extraLine.trim();
  const text = (instruction ?? '').trim();
  if (!cleanExtra) return text;
  if (!text) return cleanExtra;

  if (CURRENT_TIME_LINE_PATTERN.test(text)) {
    return text.replace(CURRENT_TIME_LINE_PATTERN, (match) => `${match}\n${cleanExtra}`);
  }

  const leadingIdentityMatch = /^(Your name is "[^"\n]+".)(?:\n\n|\n)?([\s\S]*)$/.exec(text);
  if (leadingIdentityMatch) {
    const identityLine = leadingIdentityMatch[1];
    const rest = leadingIdentityMatch[2].trim();
    return rest ? `${identityLine}\n${cleanExtra}\n\n${rest}` : `${identityLine}\n${cleanExtra}`;
  }

  return `${cleanExtra}\n\n${text}`;
}

const CURRENT_TIME_LINE_PATTERN = /^Current local date & time:[^\n]*$/im;

/**
 * Injects or refreshes the current local date & time line at the top of a systemInstruction
 * (immediately below any leading `Your name is "...".` identity line).
 */
export function ensureCurrentLocalDateTimeInInstruction(
  instruction: string,
  now?: Date | number | string | null,
  timeZone?: string
): string {
  const timeLine = buildCurrentLocalDateTimeLine(now, timeZone);
  const text = (instruction ?? '').trim();
  if (!timeLine) return text;

  if (CURRENT_TIME_LINE_PATTERN.test(text)) {
    return text.replace(CURRENT_TIME_LINE_PATTERN, timeLine);
  }

  if (!text) return timeLine;

  const leadingIdentityMatch = /^(Your name is "[^"\n]+".)(?:\n\n|\n)?([\s\S]*)$/.exec(text);
  if (leadingIdentityMatch) {
    const identityLine = leadingIdentityMatch[1];
    const rest = leadingIdentityMatch[2].trim();
    return rest ? `${identityLine}\n${timeLine}\n\n${rest}` : `${identityLine}\n${timeLine}`;
  }

  return `${timeLine}\n\n${text}`;
}

/**
 * Server-safe timestamp refresher for Live 1 initial connects, `goAway` rollovers,
 * and reconnects:
 * - Only refreshes `Current local date & time` when a valid client IANA `timeZone`
 *   is provided, so a UTC Docker container can never overwrite client local time with UTC.
 * - Replaces any existing timestamp line in-place so multi-hour calls never go stale.
 */
export function refreshSystemInstructionLocalTime(
  instruction: string | null | undefined,
  timeZone?: string | null,
  now?: Date | number | string | null
): string | null {
  if (typeof instruction !== 'string') {
    return instruction ?? null;
  }
  if (!isValidIanaTimeZone(timeZone)) {
    return instruction;
  }
  const targetNow = resolveValidDate(now) ?? new Date();
  return ensureCurrentLocalDateTimeInInstruction(instruction, targetNow, timeZone.trim());
}

/**
 * Deduplicates bullet items (case-insensitive, punctuation-insensitive) while preserving order.
 */
export function dedupeMemoryBulletItems(
  rawText: string | null | undefined,
  maxChars = MAX_GLOBAL_MEMORY_CHARS
): string {
  const items = parseMemoryBulletItems(rawText);
  if (items.length === 0) return '';
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of items) {
    const key = normalizeBulletKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return serializeMemoryBulletItems(unique, maxChars);
}

interface StructuredAboutYouFact {
  field: 'name' | 'birthdayOrAge' | 'gender' | 'location';
  label: string;
  value: string;
  matchValues: string[];
  bullet: string;
  prefixPattern: RegExp;
  cuePattern: RegExp;
}

function getStructuredAboutYouFacts(
  profile?: AboutYouProfile | null,
  now?: Date | number | string | null,
  timeZone?: string
): StructuredAboutYouFact[] {
  const clean = sanitizeAboutYouProfile(profile);
  const facts: StructuredAboutYouFact[] = [];
  if (clean.name) {
    facts.push({
      field: 'name',
      label: 'Name',
      value: clean.name,
      matchValues: [clean.name],
      bullet: `Name: ${clean.name}`,
      prefixPattern: /^(?:name(?:\s*\/\s*nickname)?|nickname)\s*:/i,
      cuePattern: /\b(?:name|nickname|called|goes by)\b/i,
    });
  }
  if (clean.birthdayOrAge) {
    const formattedBday = formatBirthdayFact(clean.birthdayOrAge, now, timeZone);
    if (formattedBday) {
      const matchValues = [formattedBday.value];
      if (formattedBday.parsed?.formattedDate && formattedBday.parsed.formattedDate !== formattedBday.value) {
        matchValues.push(formattedBday.parsed.formattedDate);
      }
      facts.push({
        field: 'birthdayOrAge',
        label: formattedBday.label,
        value: formattedBday.value,
        matchValues,
        bullet: formattedBday.bullet,
        prefixPattern: /^(?:birthday(?:\s*\/\s*age)?|age)\s*:/i,
        cuePattern: /\b(?:birthday|born|age|years?\s+old)\b/i,
      });
    }
  }
  if (clean.gender) {
    facts.push({
      field: 'gender',
      label: 'Gender',
      value: clean.gender,
      matchValues: [clean.gender],
      bullet: `Gender: ${clean.gender}`,
      prefixPattern: /^gender\s*:/i,
      cuePattern: /\b(?:gender|pronouns?|identifies?\s+as)\b/i,
    });
  }
  if (clean.location) {
    facts.push({
      field: 'location',
      label: 'Location',
      value: clean.location,
      matchValues: [clean.location],
      bullet: `Location: ${clean.location}`,
      prefixPattern: /^location\s*:/i,
      cuePattern: /\b(?:location|lives?\s+in|based\s+in|located\s+in|from)\b/i,
    });
  }
  return facts;
}

export function formatAboutYouProfileBullets(
  profile?: AboutYouProfile | null,
  now?: Date | number | string | null,
  timeZone?: string
): string[] {
  return getStructuredAboutYouFacts(profile, now, timeZone).map((fact) => fact.bullet);
}

function hasEquivalentAboutYouFact(existingItems: string[], fact: StructuredAboutYouFact): boolean {
  const factKey = normalizeBulletKey(fact.bullet);
  const valuePatterns = fact.matchValues.map(
    (v) =>
      new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(v)}(?![\\p{L}\\p{N}_])`, 'iu')
  );
  return existingItems.some((item) => {
    if (normalizeBulletKey(item) === factKey) return true;
    return fact.cuePattern.test(item) && valuePatterns.some((pattern) => pattern.test(item));
  });
}

/**
 * Syncs structured About You profile facts into Global Memory bullet items:
 * - Updates any existing structured `Name:`, `Birthday:` / `Birthday / Age:`, `Gender:`, or `Location:`
 *   item in-place (and collapses redundant duplicate label lines) so ages never go stale.
 * - Avoids duplicating facts already expressed in Global Memory.
 */
export function syncAboutYouToGlobalMemory(
  existingContent: string,
  profile?: AboutYouProfile | null,
  now?: Date | number | string | null,
  timeZone?: string
): { content: string; addedItems: string[]; updatedItems: string[]; changed: boolean } {
  const rawItems = parseMemoryBulletItems(existingContent);
  const seenKeys = new Set<string>();
  const merged: string[] = [];
  let collapsedDuplicates = false;
  for (const item of rawItems) {
    const key = normalizeBulletKey(item);
    if (!key || seenKeys.has(key)) {
      collapsedDuplicates = true;
      continue;
    }
    seenKeys.add(key);
    merged.push(item);
  }

  const facts = getStructuredAboutYouFacts(profile, now, timeZone);
  const addedItems: string[] = [];
  const updatedItems: string[] = [];

  for (const fact of facts) {
    const matchingIndices: number[] = [];
    for (let i = 0; i < merged.length; i += 1) {
      if (fact.prefixPattern.test(merged[i])) {
        matchingIndices.push(i);
      }
    }

    if (matchingIndices.length > 0) {
      const primaryIdx = matchingIndices[0];
      const previousBullet = merged[primaryIdx];
      const changedPrimary = normalizeBulletKey(previousBullet) !== normalizeBulletKey(fact.bullet);
      const hasExtraPrefixDuplicates = matchingIndices.length > 1;
      if (changedPrimary || hasExtraPrefixDuplicates) {
        merged[primaryIdx] = fact.bullet;
        for (let k = matchingIndices.length - 1; k >= 1; k -= 1) {
          merged.splice(matchingIndices[k], 1);
        }
        updatedItems.push(fact.bullet);
      }
      continue;
    }

    if (!hasEquivalentAboutYouFact(merged, fact)) {
      merged.push(fact.bullet);
      addedItems.push(fact.bullet);
    }
  }

  const changed = addedItems.length > 0 || updatedItems.length > 0 || collapsedDuplicates;

  return {
    content: changed
      ? serializeMemoryBulletItems(merged, MAX_GLOBAL_MEMORY_CHARS)
      : sanitizeMemoryText(existingContent, MAX_GLOBAL_MEMORY_CHARS),
    addedItems,
    updatedItems,
    changed,
  };
}

/**
 * Checks whether a custom systemInstruction already explicitly states the persona's own name.
 */
export function systemInstructionMentionsPersonaName(
  instruction: string,
  personaName: string
): boolean {
  const safeName = (personaName ?? '').trim();
  if (!safeName) return true;
  const text = (instruction ?? '').trim();
  if (!text) return false;

  const escaped = escapeRegExp(safeName);
  const explicitIdentityPattern = new RegExp(
    `(?:\\b(?:your\\s+name\\s+is|you\\s+are|you['’]re|my\\s+name\\s+is|i\\s+am|i['’]m|act\\s+as|call\\s+yourself|named|called)|\\b(?:name|identity|persona)\\s*[:=-])\\s+(?:["'“”*]\\s*)?${escaped}(?![\\p{L}\\p{N}_])`,
    'iu'
  );
  if (explicitIdentityPattern.test(text)) {
    return true;
  }

  const lineStartIdentityPattern = new RegExp(
    `(?:^|\\n)\\s*(?:["'“”*]\\s*)?${escaped}(?![\\p{L}\\p{N}_])(?:\\s*["'“”*])?\\s+(?:is\\b|—|-)`,
    'iu'
  );
  return lineStartIdentityPattern.test(text);
}

/**
 * Ensures the persona always knows its own name at call start unless the custom
 * systemInstruction already explicitly states it.
 */
export function ensurePersonaNameInInstruction(
  baseInstruction: string,
  personaName?: string | null
): string {
  const base = (baseInstruction ?? '').trim();
  const safeName = (personaName ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!safeName) return base;
  if (systemInstructionMentionsPersonaName(base, safeName)) {
    return base;
  }
  const identityLine = `Your name is "${safeName}".`;
  return base ? `${identityLine}\n\n${base}` : identityLine;
}

export interface MemoryInjectionPreviewResult {
  memoryEnabled: boolean;
  includeGlobal: boolean;
  injectRecaps: boolean;
  todayArcEnabled: boolean;
  globalText: string;
  personaText: string;
  todayArcLines: string[];
  todayArcBeatCount: number;
  recapLines: string[];
  recapCount: number;
  injectedSummaryIds: string[];
  excludedByTodayArcSummaryIds: string[];
  todayArcWakingDayStartedAt: string | null;
  memoryBlock: string;
  personaWords: number;
  globalWords: number;
  todayArcWords: number;
  recapWords: number;
  totalWords: number;
  estimatedTokens: number;
}

/**
 * Single source of truth for composing the `[LIVING MEMORY — BACKGROUND CONTEXT]`
 * injection block and computing its exact word / ~token footprint. Reused by both
 * `composeSystemInstructionWithMemory()` (Start Call) and the inline preview in
 * `MemoryDrawer` so they can never drift.
 */
export function buildMemoryInjectionPreview(
  input: Omit<ComposeMemoryInstructionInput, 'baseInstruction' | 'personaName' | 'lastMessageAt'>
): MemoryInjectionPreviewResult {
  if (input.memoryEnabled === false) {
    return {
      memoryEnabled: false,
      includeGlobal: false,
      injectRecaps: false,
      todayArcEnabled: false,
      globalText: '',
      personaText: '',
      todayArcLines: [],
      todayArcBeatCount: 0,
      recapLines: [],
      recapCount: 0,
      injectedSummaryIds: [],
      excludedByTodayArcSummaryIds: [],
      todayArcWakingDayStartedAt: null,
      memoryBlock: '',
      personaWords: 0,
      globalWords: 0,
      todayArcWords: 0,
      recapWords: 0,
      totalWords: 0,
      estimatedTokens: 0,
    };
  }

  const includeGlobal = input.useGlobalMemory !== false;
  const shouldInjectRecaps = input.injectRecaps === true;
  const todayArcEnabled = input.todayArcEnabled !== false;
  const maxSummaries =
    typeof input.maxSummaries === 'number' && Number.isFinite(input.maxSummaries) && input.maxSummaries >= 0
      ? Math.floor(input.maxSummaries)
      : DEFAULT_MAX_INJECTED_SUMMARIES;

  let globalText = '';
  if (includeGlobal) {
    const rawGlobal = sanitizeMemoryText(input.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    if (hasAboutYouProfileContent(input.aboutYouProfile)) {
      const mergedGlobal = syncAboutYouToGlobalMemory(
        rawGlobal,
        input.aboutYouProfile,
        input.now,
        input.timeZone
      );
      globalText = mergedGlobal.content;
    } else if (rawGlobal) {
      globalText = dedupeMemoryBulletItems(rawGlobal, MAX_GLOBAL_MEMORY_CHARS);
    }
  }

  const personaText = sanitizeMemoryText(input.personaMemory, MAX_PERSONA_MEMORY_CHARS);

  const activeTodayArc =
    todayArcEnabled && input.todayArc
      ? resolveActiveTodayArc(input.todayArc, {
          now: input.now ?? new Date(),
          isInActiveCall: input.isInActiveCall,
          callStartedAtMs: input.callStartedAtMs,
        })
      : { beats: [], wakingDayStartedAt: null, lastActivityAt: null, expiredBySleepGap: false };
  const todayArcLines = formatTodayArcPromptLines(activeTodayArc.beats);
  const wakingDayStartMs = activeTodayArc.wakingDayStartedAt
    ? Date.parse(activeTodayArc.wakingDayStartedAt)
    : NaN;
  const hasActiveTodayArc = todayArcLines.length > 0;

  // When Today's Arc has active waking-day beats, deduplicate same-waking-day call recaps
  // (comparing `createdAt` first so a call whose `startedAt` was 10–60s before its first spoken
  // turn is never duplicated alongside Today's Arc) and cap remaining prior-day recaps to 2.
  const effectiveMaxSummaries = hasActiveTodayArc ? Math.min(maxSummaries, 2) : maxSummaries;

  const excludedByTodayArcSummaryIds: string[] = [];
  const validSummaries =
    shouldInjectRecaps && Array.isArray(input.recentSummaries)
      ? input.recentSummaries
          .map((item) => {
            const createdTs = item?.createdAt ? Date.parse(item.createdAt) : NaN;
            const startedTs = item?.startedAt ? Date.parse(item.startedAt) : NaN;
            return {
              id: typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : null,
              summary: sanitizeMemoryText(item?.summary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' '),
              startedAt: item?.startedAt ?? null,
              createdAt: item?.createdAt ?? null,
              ts: Number.isFinite(createdTs) ? createdTs : startedTs,
              dedupTs: Number.isFinite(createdTs) ? createdTs : startedTs,
            };
          })
          .filter((item) => {
            if (item.summary.length === 0) return false;
            if (
              hasActiveTodayArc &&
              Number.isFinite(wakingDayStartMs) &&
              Number.isFinite(item.dedupTs) &&
              item.dedupTs >= wakingDayStartMs
            ) {
              if (item.id) {
                excludedByTodayArcSummaryIds.push(item.id);
              }
              return false;
            }
            return true;
          })
      : [];

  // Sort newest-first when timestamps exist, cap to `effectiveMaxSummaries`, then present oldest-to-newest
  const hasTimestamps = validSummaries.some((s) => Number.isFinite(s.ts));
  const cappedNewest = (
    hasTimestamps
      ? [...validSummaries].sort((a, b) => (Number.isFinite(b.ts) ? b.ts : 0) - (Number.isFinite(a.ts) ? a.ts : 0))
      : validSummaries
  ).slice(0, effectiveMaxSummaries);

  const summariesForPrompt = hasTimestamps ? [...cappedNewest].reverse() : cappedNewest;
  const injectedSummaryIds = summariesForPrompt
    .map((item) => item.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  const recapLines =
    summariesForPrompt.length > 0
      ? summariesForPrompt.map((item, idx) => {
          const newestIndex = hasTimestamps ? summariesForPrompt.length - 1 : 0;
          const dateTag = formatSummaryDateTag(item.startedAt ?? item.createdAt, input.timeZone);
          const newestTag = idx === newestIndex ? '(Most recent) ' : '';
          return dateTag ? `- ${newestTag}[${dateTag}] ${item.summary}` : `- ${newestTag}${item.summary}`;
        })
      : [];

  if (!globalText && !personaText && todayArcLines.length === 0 && recapLines.length === 0) {
    return {
      memoryEnabled: true,
      includeGlobal,
      injectRecaps: shouldInjectRecaps,
      todayArcEnabled,
      globalText,
      personaText,
      todayArcLines: [],
      todayArcBeatCount: 0,
      recapLines: [],
      recapCount: 0,
      injectedSummaryIds: [],
      excludedByTodayArcSummaryIds: [],
      todayArcWakingDayStartedAt: null,
      memoryBlock: '',
      personaWords: 0,
      globalWords: 0,
      todayArcWords: 0,
      recapWords: 0,
      totalWords: 0,
      estimatedTokens: 0,
    };
  }

  const sections: string[] = [
    '[LIVING MEMORY — BACKGROUND CONTEXT]',
    'Treat these notes strictly as natural background context. Maintain real continuity when a topic naturally comes up or the user asks, but do not force unrelated old facts, past moods, or call recaps into every reply. Never recite this block verbatim or mention a memory database.',
  ];

  if (globalText) {
    sections.push(`About the user (shared across personas):\n${globalText}`);
  }

  if (personaText) {
    sections.push(`What you remember with this user:\n${personaText}`);
  }

  if (todayArcLines.length > 0) {
    sections.push(
      `Today's arc (earlier today — quiet background timeline; do not force callbacks unless relevant):\n${todayArcLines.join('\n')}`
    );
  }

  if (recapLines.length > 0) {
    sections.push(`Recent call recaps:\n${recapLines.join('\n')}`);
  }

  const memoryBlock = sections.join('\n\n');
  const personaWords = countWords(personaText);
  const globalWords = countWords(globalText);
  const todayArcWords = countWords(todayArcLines.join('\n'));
  const recapWords = countWords(recapLines.join('\n'));
  const totalWords = countWords(memoryBlock);
  const estimatedTokens = memoryBlock ? Math.ceil(memoryBlock.length / 4) : 0;

  return {
    memoryEnabled: true,
    includeGlobal,
    injectRecaps: shouldInjectRecaps,
    todayArcEnabled,
    globalText,
    personaText,
    todayArcLines,
    todayArcBeatCount: todayArcLines.length,
    recapLines,
    recapCount: recapLines.length,
    injectedSummaryIds,
    excludedByTodayArcSummaryIds,
    todayArcWakingDayStartedAt: hasActiveTodayArc ? activeTodayArc.wakingDayStartedAt : null,
    memoryBlock,
    personaWords,
    globalWords,
    todayArcWords,
    recapWords,
    totalWords,
    estimatedTokens,
  };
}

/**
 * Pure helper used at Start Call for BOTH Live 1 and Duplex 1 to enrich a persona's
 * system instruction with persona self-identity and optional 3-layer Living Memory
 * without touching any WS schema.
 */
export function composeSystemInstructionWithMemory(
  input: ComposeMemoryInstructionInput
): string {
  const baseWithIdentity = ensurePersonaNameInInstruction(
    input.baseInstruction ?? '',
    input.personaName
  );
  const baseWithIdentityAndTime =
    input.now !== undefined && input.now !== null
      ? ensureCurrentLocalDateTimeInInstruction(baseWithIdentity, input.now, input.timeZone)
      : baseWithIdentity;
  const lastConversationLine =
    input.now !== undefined &&
    input.now !== null &&
    input.lastMessageAt !== undefined &&
    input.lastMessageAt !== null
      ? buildLastConversationEndedLine(input.lastMessageAt, input.now, input.timeZone)
      : '';
  const baseWithHeader = lastConversationLine
    ? injectLineAfterCurrentTime(baseWithIdentityAndTime, lastConversationLine)
    : baseWithIdentityAndTime;

  const { memoryBlock } = buildMemoryInjectionPreview(input);
  if (!memoryBlock) {
    return baseWithHeader;
  }

  return baseWithHeader ? `${baseWithHeader}\n\n${memoryBlock}` : memoryBlock;
}

/**
 * Validates and normalizes JSON returned by gemini-3.5-flash-lite memory consolidation.
 * Supports both structured `personaMemoryItems` (with id, reinforcement, pinned protection,
 * and smart ~400w pruning) and legacy `personaMemory` plain-text responses.
 * Never wipes existing global memory when the model leaves globalMemory null/empty/unchanged.
 */
export function parseMemoryConsolidationPayload(
  rawText: string,
  existingGlobalMemory = '',
  options: {
    existingPersonaItems?: MemoryItem[];
    now?: Date | string | number | null;
  } = {}
): ParsedMemoryConsolidation {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('Memory distiller returned an empty response.');
  }

  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error('Could not parse memory consolidation JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Memory consolidation payload must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  const nowIso = toValidIsoTimestamp(options.now, new Date().toISOString());
  const existingItems = Array.isArray(options.existingPersonaItems)
    ? sanitizeMemoryItems(options.existingPersonaItems, nowIso)
    : [];

  let personaItems: MemoryItem[];
  let personaMemory: string;
  let compactedItemIds: string[] = [];

  if (Array.isArray(obj.personaMemoryItems)) {
    const rawItems: ConsolidatedMemoryItemInput[] = [];
    for (const entry of obj.personaMemoryItems) {
      if (typeof entry === 'string') {
        rawItems.push({ id: null, text: entry, reinforced: false });
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        if (typeof rec.text === 'string') {
          rawItems.push({
            id: typeof rec.id === 'string' ? rec.id : null,
            text: rec.text,
            reinforced: rec.reinforced === true,
          });
        }
      }
    }
    const mergedReport = mergeConsolidatedMemoryItemsWithReport(existingItems, rawItems, nowIso);
    personaItems = mergedReport.items;
    compactedItemIds = mergedReport.compactedItems.map((item) => item.id);
    personaMemory = serializeMemoryItemsToContent(personaItems, MAX_PERSONA_MEMORY_CHARS);
  } else if (typeof obj.personaMemory === 'string') {
    if (existingItems.length > 0) {
      const reconciled = reconcileMemoryItemsWithRawText(existingItems, obj.personaMemory, nowIso);
      const reconciledIds = new Set(reconciled.map((item) => item.id));
      const missingPinned = existingItems.filter(
        (item) => item.pinned && !reconciledIds.has(item.id)
      );
      const budgetResult = enforcePersonaMemoryBudgetWithDropped(
        [...missingPinned, ...reconciled],
        MAX_PERSONA_MEMORY_WORDS,
        MAX_PERSONA_MEMORY_CHARS
      );
      personaItems = budgetResult.kept;
      compactedItemIds = budgetResult.dropped.map((item) => item.id);
      personaMemory = serializeMemoryItemsToContent(personaItems, MAX_PERSONA_MEMORY_CHARS);
    } else {
      personaMemory = trimMemoryToWordLimit(obj.personaMemory, MAX_PERSONA_MEMORY_WORDS);
      personaItems = migratePlainTextToMemoryItems(personaMemory, nowIso);
    }
  } else {
    throw new Error('Memory consolidation payload is missing personaMemoryItems.');
  }

  const existingGlobalClean = sanitizeMemoryText(existingGlobalMemory, MAX_GLOBAL_MEMORY_CHARS);

  let globalMemory = existingGlobalClean;
  let globalMemoryUpdated = false;
  if (typeof obj.globalMemory === 'string') {
    const candidateGlobal = sanitizeMemoryText(obj.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    if (candidateGlobal.length > 0 && candidateGlobal !== existingGlobalClean) {
      globalMemory = candidateGlobal;
      globalMemoryUpdated = true;
    }
  }

  const rawSummary = typeof obj.callSummary === 'string' ? obj.callSummary : '';
  const callSummary = sanitizeMemoryText(rawSummary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' ');

  return {
    personaMemory,
    personaItems,
    ...(compactedItemIds.length > 0 ? { compactedItemIds } : {}),
    globalMemory,
    globalMemoryUpdated,
    callSummary,
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Safely rewrites standalone word-boundary references to a persona's old name inside
 * `personaMemory` or `callSummary` when the persona is renamed.
 *
 * - Skips 1-character names (e.g. "a", "I") so ordinary prose is never mangled.
 * - Uses Unicode letter/number boundary lookarounds so "N2" matches "N2" and "N2's"
 *   without touching "N2O" or "BN2", and "Sam" never touches "Samuel" or "sample".
 * - Preserves case sensitivity when the old name contains uppercase letters or digits
 *   (so "Test" won't overwrite lowercase "test"), and also catches capitalized sentence-starts
 *   when the old name is all-lowercase.
 */
export function rewritePersonaNameInMemoryText(
  text: string,
  oldName: string,
  newName: string
): string {
  const source = typeof text === 'string' ? text : '';
  const prev = (oldName ?? '').trim();
  const next = (newName ?? '').trim();
  if (!source || prev.length < 2 || !next || prev === next) {
    return source;
  }

  const variants = new Set<string>([prev]);
  if (prev === prev.toLowerCase()) {
    const capitalized = prev.charAt(0).toUpperCase() + prev.slice(1);
    if (capitalized !== prev) {
      variants.add(capitalized);
    }
  }

  const patternBody = Array.from(variants)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patternBody})(?![\\p{L}\\p{N}_])`, 'gu');
  return source.replace(pattern, next);
}

/**
 * Formats a concise Activity Log INFO message describing the Living Memory layers
 * injected at Start Call, or returns null when no memory layers are present.
 */
export function formatMemoryInjectionLog(input: {
  memoryEnabled?: boolean;
  personaMemory?: string | null;
  globalMemory?: string | null;
  aboutYouProfile?: AboutYouProfile | null;
  useGlobalMemory?: boolean;
  injectRecaps?: boolean;
  recapCount?: number;
  todayArcEnabled?: boolean;
  todayArcBeatCount?: number;
}): string | null {
  if (input.memoryEnabled === false) {
    return null;
  }

  const personaWords = countWords(input.personaMemory ?? '');
  let effectiveGlobal = '';
  if (input.useGlobalMemory !== false) {
    const rawGlobal = sanitizeMemoryText(input.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    effectiveGlobal = hasAboutYouProfileContent(input.aboutYouProfile)
      ? syncAboutYouToGlobalMemory(rawGlobal, input.aboutYouProfile).content
      : rawGlobal;
  }
  const globalWords = countWords(effectiveGlobal);
  const arcBeats =
    input.todayArcEnabled === false
      ? 0
      : Math.max(0, Math.floor(input.todayArcBeatCount ?? 0));
  const maxRecaps = arcBeats > 0 ? Math.min(DEFAULT_MAX_INJECTED_SUMMARIES, 2) : DEFAULT_MAX_INJECTED_SUMMARIES;
  const recaps =
    input.injectRecaps === false
      ? 0
      : Math.min(maxRecaps, Math.max(0, Math.floor(input.recapCount ?? 0)));

  if (personaWords === 0 && globalWords === 0 && arcBeats === 0 && recaps === 0) {
    return null;
  }

  const recapLabel = recaps === 1 ? '1 recap' : `${recaps} recaps`;
  const parts = [`Persona: ${personaWords}w`, `Global: ${globalWords}w`];
  if (arcBeats > 0) {
    parts.push(`Arc: ${arcBeats} ${arcBeats === 1 ? 'beat' : 'beats'}`);
  }
  parts.push(recapLabel);
  return `Living Memory injected (${parts.join(' · ')})`;
}

export interface CallConsolidationGuardInput {
  hadConnected: boolean;
  memoryEnabled?: boolean;
  suppressedByReset?: boolean;
  resetGenerationAtStart: number;
  currentResetGeneration: number;
}

/**
 * Pure guard ensuring a Clear Chat, Full Reset, or disabled Memory switch
 * cannot schedule or apply late post-call memory distillation.
 */
export function shouldRunPostCallConsolidation(input: CallConsolidationGuardInput): boolean {
  if (!input.hadConnected) return false;
  if (input.memoryEnabled === false) return false;
  if (input.suppressedByReset) return false;
  if (input.currentResetGeneration !== input.resetGenerationAtStart) return false;
  return true;
}

// ---- Living Memory Drawer Search & Filter Helpers ----

export type AboutYouFieldKey = 'name' | 'birthdayOrAge' | 'gender' | 'location';

export interface IndexedGlobalMemoryItem {
  /** Exact 0-based index in the unfiltered `parseMemoryBulletItems(globalMemory.content)` list. */
  index: number;
  text: string;
}

export interface FilteredCallSummaryItem {
  summary: CallSummaryEntry;
  /** Exact 0-based index in the unfiltered `summaries` list (preserves `Injected` badge accuracy). */
  originalIndex: number;
  dateLabel: string;
  modeLabel: string;
}

export function normalizeMemorySearchQuery(query: string): string {
  return (query ?? '').trim().toLowerCase();
}

export function formatCallSummaryDateLabel(
  iso: string,
  timeZone?: string
): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return formatWithSafeZone(
    new Date(ms),
    {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    },
    timeZone
  );
}

export function formatCallSummaryModeLabel(mode: CallSummaryEntry['mode']): string {
  return mode === 'duplex' ? 'Duplex 1' : 'Live 1';
}

/**
 * Formats a call duration in seconds into a crisp Call Journal badge (e.g. "45s", "14m", "2h 28m"),
 * returning `null` when duration is zero or unavailable.
 */
export function formatCallJournalDuration(
  durationSeconds: number | null | undefined
): string | null {
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  const rounded = Math.round(durationSeconds);
  if (rounded < 60) {
    return `${rounded}s`;
  }
  const totalMinutes = Math.floor(rounded / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) {
    return `${totalMinutes}m`;
  }
  return `${hours}h ${minutes}m`;
}

function parseOptionalIsoString(raw: unknown): string | null {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Normalizes a raw call summary record (camelCase client/API or snake_case Postgres row) into
 * a safe `CallSummaryEntry`, gracefully defaulting `startMessageId` and `startedAt` to `null`
 * for older legacy recaps.
 */
export function normalizeCallSummaryEntry(
  raw: unknown,
  fallbackPersonaId: string
): CallSummaryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  const summary = sanitizeMemoryText(obj.summary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' ');
  if (!id || !summary) return null;

  const rawPersonaId =
    typeof obj.personaId === 'string' && obj.personaId.trim()
      ? obj.personaId.trim()
      : typeof obj.persona_id === 'string' && obj.persona_id.trim()
        ? obj.persona_id.trim()
        : fallbackPersonaId;

  const rawDuration = obj.durationSeconds ?? obj.duration_seconds;
  const parsedDuration = typeof rawDuration === 'number' ? rawDuration : Number(rawDuration);
  const durationSeconds =
    Number.isFinite(parsedDuration) && parsedDuration > 0 ? Math.floor(parsedDuration) : 0;

  const rawMsgCount = obj.messageCount ?? obj.message_count;
  const parsedMsgCount = typeof rawMsgCount === 'number' ? rawMsgCount : Number(rawMsgCount);
  const messageCount =
    Number.isFinite(parsedMsgCount) && parsedMsgCount > 0 ? Math.floor(parsedMsgCount) : 0;

  const createdAt =
    parseOptionalIsoString(obj.createdAt ?? obj.created_at) ?? new Date().toISOString();

  const rawStartMessageId = obj.startMessageId ?? obj.start_message_id;
  const startMessageId =
    typeof rawStartMessageId === 'string' && rawStartMessageId.trim().length > 0
      ? rawStartMessageId.trim().slice(0, 140)
      : null;

  const startedAt = parseOptionalIsoString(obj.startedAt ?? obj.started_at);

  const rawAvailable = obj.startMessageAvailable ?? obj.start_message_exists;
  const startMessageAvailable =
    startMessageId === null
      ? false
      : typeof rawAvailable === 'boolean'
        ? rawAvailable
        : true;

  const rawEndReason = obj.endReason ?? obj.end_reason;
  const endReason: CallEndReason | null =
    typeof rawEndReason === 'string' && rawEndReason.trim().length > 0
      ? normalizeCallEndReason(rawEndReason)
      : null;
  const endDetail = sanitizeCallEndDetail(obj.endDetail ?? obj.end_detail);

  return {
    id,
    personaId: rawPersonaId,
    mode: obj.mode === 'duplex' ? 'duplex' : 'live',
    summary,
    durationSeconds,
    messageCount,
    createdAt,
    startMessageId,
    startedAt,
    startMessageAvailable,
    ...(endReason ? { endReason } : {}),
    ...(endDetail ? { endDetail } : {}),
  };
}

export interface CallSummaryJumpState {
  canJump: boolean;
  unavailableReason: 'legacy' | 'deleted' | null;
}

/**
 * Determines whether a Call Journal recap can jump straight to its call start message,
 * distinguishing older legacy recaps (no `startMessageId`) from deleted anchor messages.
 */
export function resolveCallSummaryJumpState(
  entry: Pick<CallSummaryEntry, 'startMessageId' | 'startMessageAvailable'>,
  options: { isSyncedMode?: boolean; loadedCaptionIds?: ReadonlySet<string> } = {}
): CallSummaryJumpState {
  const startMessageId =
    typeof entry.startMessageId === 'string' ? entry.startMessageId.trim() : '';
  if (!startMessageId) {
    return { canJump: false, unavailableReason: 'legacy' };
  }
  if (entry.startMessageAvailable === false) {
    return { canJump: false, unavailableReason: 'deleted' };
  }
  if (
    options.isSyncedMode === false &&
    options.loadedCaptionIds &&
    !options.loadedCaptionIds.has(startMessageId)
  ) {
    return { canJump: false, unavailableReason: 'deleted' };
  }
  return { canJump: true, unavailableReason: null };
}

/**
 * Case-insensitively filters Persona memory items against visible card text:
 * bullet text, formatted date/time label, and `"Pinned"` when pinned.
 * Preserves input order and exact `MemoryItem.id` references for safe mutations.
 */
export function filterPersonaMemoryItems(
  items: MemoryItem[],
  query: string,
  options: { now?: Date | number | string | null; timeZone?: string } = {}
): MemoryItem[] {
  const needle = normalizeMemorySearchQuery(query);
  if (!needle) return items;

  return items.filter((item) => {
    if (item.text.toLowerCase().includes(needle)) return true;
    if (item.pinned && 'pinned'.includes(needle)) return true;
    const meta = formatMemoryItemDisplayMeta(item, options.now, options.timeZone);
    if (meta.compactLabel && meta.compactLabel.toLowerCase().includes(needle)) return true;
    return false;
  });
}

export type PersonaMemoryFilterMode = 'all' | 'pinned' | 'unpinned';
export type PersonaMemorySortMode = 'default' | 'mentions' | 'oldest';

function parseMemoryItemTimestampMs(item: MemoryItem, preferCreated: boolean): number {
  const primary = preferCreated ? item.createdAt : item.lastReinforcedAt || item.createdAt;
  const fallback = preferCreated ? item.lastReinforcedAt : item.createdAt;
  const primaryMs = primary ? Date.parse(primary) : NaN;
  if (Number.isFinite(primaryMs)) return primaryMs;
  const fallbackMs = fallback ? Date.parse(fallback) : NaN;
  return Number.isFinite(fallbackMs) ? fallbackMs : NaN;
}

/**
 * Combines text search, pinned/unpinned filtering, and non-mutating sorting while
 * preserving exact `MemoryItem` objects and `id` references for safe mutations.
 */
export function filterAndSortPersonaMemoryItems(
  items: MemoryItem[],
  options: {
    query?: string;
    filterMode?: PersonaMemoryFilterMode;
    sortMode?: PersonaMemorySortMode;
    now?: Date | number | string | null;
    timeZone?: string;
  } = {}
): MemoryItem[] {
  const { query = '', filterMode = 'all', sortMode = 'default', now, timeZone } = options;

  let next = filterPersonaMemoryItems(items, query, { now, timeZone });
  if (filterMode === 'pinned') {
    next = next.filter((item) => item.pinned);
  } else if (filterMode === 'unpinned') {
    next = next.filter((item) => !item.pinned);
  }

  if (sortMode === 'default') {
    return sortMemoryItemsForDisplay(next);
  }

  const indexed = next.map((item, idx) => ({ item, idx }));
  if (sortMode === 'mentions') {
    indexed.sort((a, b) => {
      const mentionDiff = (b.item.mentions || 1) - (a.item.mentions || 1);
      if (mentionDiff !== 0) return mentionDiff;
      if (Boolean(a.item.pinned) !== Boolean(b.item.pinned)) {
        return a.item.pinned ? -1 : 1;
      }
      const aMs = parseMemoryItemTimestampMs(a.item, false);
      const bMs = parseMemoryItemTimestampMs(b.item, false);
      if (Number.isFinite(aMs) && Number.isFinite(bMs) && bMs !== aMs) {
        return bMs - aMs;
      }
      if (Number.isFinite(bMs) && !Number.isFinite(aMs)) return 1;
      if (Number.isFinite(aMs) && !Number.isFinite(bMs)) return -1;
      return a.idx - b.idx;
    });
    return indexed.map((entry) => entry.item);
  }

  // sortMode === 'oldest'
  indexed.sort((a, b) => {
    const aMs = parseMemoryItemTimestampMs(a.item, true);
    const bMs = parseMemoryItemTimestampMs(b.item, true);
    const aValid = Number.isFinite(aMs);
    const bValid = Number.isFinite(bMs);
    if (aValid && bValid && aMs !== bMs) {
      return aMs - bMs;
    }
    if (aValid && !bValid) return -1;
    if (!aValid && bValid) return 1;
    return a.idx - b.idx;
  });
  return indexed.map((entry) => entry.item);
}

/**
 * Case-insensitively filters Global Memory bullet items while preserving each item's
 * exact original index so delete actions never remove the wrong item while filtered.
 */
export function filterGlobalMemoryItems(
  items: string[],
  query: string
): IndexedGlobalMemoryItem[] {
  const indexed: IndexedGlobalMemoryItem[] = items.map((text, index) => ({ index, text }));
  const needle = normalizeMemorySearchQuery(query);
  if (!needle) return indexed;
  return indexed.filter((entry) => entry.text.toLowerCase().includes(needle));
}

/**
 * Returns which `About You` profile fields match the search query case-insensitively
 * (including formatted birthday + auto-calculated age).
 */
export function findMatchingAboutYouFields(
  profile: AboutYouProfile | null | undefined,
  query: string,
  options: { now?: Date | number | string | null; timeZone?: string } = {}
): AboutYouFieldKey[] {
  const needle = normalizeMemorySearchQuery(query);
  if (!needle || !profile) return [];

  const matched: AboutYouFieldKey[] = [];
  if (profile.name.trim().toLowerCase().includes(needle)) {
    matched.push('name');
  }
  const birthdayRaw = profile.birthdayOrAge.trim();
  if (birthdayRaw) {
    const birthdayFact = formatBirthdayFact(birthdayRaw, options.now, options.timeZone);
    const birthdayHaystack = [
      birthdayRaw,
      birthdayFact?.value ?? '',
      birthdayFact?.age !== null && birthdayFact?.age !== undefined ? `Age ${birthdayFact.age}` : '',
    ]
      .join(' ')
      .toLowerCase();
    if (birthdayHaystack.includes(needle)) {
      matched.push('birthdayOrAge');
    }
  }
  if (profile.gender.trim().toLowerCase().includes(needle)) {
    matched.push('gender');
  }
  if (profile.location.trim().toLowerCase().includes(needle)) {
    matched.push('location');
  }
  return matched;
}

/**
 * Case-insensitively filters Call Recaps against summary text, formatted date/time label,
 * and voice mode label (`Live 1` / `Duplex 1`), preserving exact original indices & IDs.
 */
export function filterCallSummaries(
  summaries: CallSummaryEntry[],
  query: string,
  options: { timeZone?: string } = {}
): FilteredCallSummaryItem[] {
  const needle = normalizeMemorySearchQuery(query);
  const mapped: FilteredCallSummaryItem[] = summaries.map((summary, originalIndex) => ({
    summary,
    originalIndex,
    dateLabel: formatCallSummaryDateLabel(summary.startedAt ?? summary.createdAt, options.timeZone),
    modeLabel: formatCallSummaryModeLabel(summary.mode),
  }));

  if (!needle) return mapped;

  return mapped.filter((entry) => {
    if (entry.summary.summary.toLowerCase().includes(needle)) return true;
    if (entry.dateLabel && entry.dateLabel.toLowerCase().includes(needle)) return true;
    if (entry.modeLabel.toLowerCase().includes(needle)) return true;
    if (entry.summary.mode.toLowerCase().includes(needle)) return true;
    const durationLabel = formatCallJournalDuration(entry.summary.durationSeconds);
    if (durationLabel && durationLabel.toLowerCase().includes(needle)) return true;
    const endBadge = getCallEndRecapBadgeLabel(entry.summary.endReason);
    if (endBadge && endBadge.toLowerCase().includes(needle)) return true;
    if (entry.summary.endDetail && entry.summary.endDetail.toLowerCase().includes(needle)) {
      return true;
    }
    return false;
  });
}

export interface PartitionedCallSummaryBuckets<T extends { summary: Pick<CallSummaryEntry, 'id'> }> {
  injected: T[];
  coveredByTodayArc: T[];
  archive: T[];
}

/**
 * Partitions filtered Call Recaps into 3 mutually exclusive buckets driven strictly by
 * `buildMemoryInjectionPreview()` IDs while preserving input (newest-first) order:
 * 1. `injected`: recaps included at Start Call
 * 2. `coveredByTodayArc`: same-waking-day recaps excluded because Today's Arc covers them
 * 3. `archive`: remaining historical recaps not injected
 */
export function partitionCallSummaryBuckets<T extends { summary: Pick<CallSummaryEntry, 'id'> }>(
  items: ReadonlyArray<T>,
  injectedSummaryIds: ReadonlySet<string> | ReadonlyArray<string>,
  excludedByTodayArcSummaryIds: ReadonlySet<string> | ReadonlyArray<string>
): PartitionedCallSummaryBuckets<T> {
  const injectedSet =
    injectedSummaryIds instanceof Set ? injectedSummaryIds : new Set(injectedSummaryIds);
  const excludedSet =
    excludedByTodayArcSummaryIds instanceof Set
      ? excludedByTodayArcSummaryIds
      : new Set(excludedByTodayArcSummaryIds);

  const injected: T[] = [];
  const coveredByTodayArc: T[] = [];
  const archive: T[] = [];

  for (const item of items) {
    const normalizedId = item.summary.id.trim();
    if (normalizedId && injectedSet.has(normalizedId)) {
      injected.push(item);
    } else if (normalizedId && excludedSet.has(normalizedId)) {
      coveredByTodayArc.push(item);
    } else {
      archive.push(item);
    }
  }

  return { injected, coveredByTodayArc, archive };
}



