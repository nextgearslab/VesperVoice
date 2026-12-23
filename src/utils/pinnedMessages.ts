import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import type { CaptionEntry } from './captions.ts';
import type { StorageLike } from './settingsStorage.ts';

export const PINNED_MESSAGES_STORAGE_KEY = 'vesper_pinned_messages_v1';

export interface PinnedMessageEntry {
  id: string;
  messageId: string;
  role: 'user' | 'model';
  text: string;
  hasImage: boolean;
  createdAt: string;
  pinnedAt: string;
}

export interface PinnedMessagesResponse {
  pins: PinnedMessageEntry[];
  totalCount: number;
}

export type PinnedMessagesByPersona = Record<string, PinnedMessageEntry[]>;

function getTargetStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

function toSafeIso(value: unknown, fallbackIso: string): string {
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  return fallbackIso;
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Returns true if a caption entry is eligible to be pinned:
 * finalized, non-divider user/model message with text or an attached image.
 */
export function isPinnableCaption(entry: CaptionEntry | null | undefined): boolean {
  if (!entry || !entry.id || isDividerEntry(entry)) {
    return false;
  }
  if (entry.speaker !== 'user' && entry.speaker !== 'model') {
    return false;
  }
  if (entry.isFinal === false) {
    return false;
  }
  return (
    entry.text.trim().length > 0 ||
    Boolean(entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim())
  );
}

const TRANSIENT_CAPTION_ID_PATTERN = /^(temp|pending|draft|streaming)-/i;

/**
 * Finds the active persona's latest finalized, non-cameo, non-transient
 * pinnable `model` caption. Reuses `isPinnableCaption()` so streaming deltas,
 * dividers, user rows, and empty entries are strictly excluded.
 */
export function findLatestPinnableModelCaption(
  captions: readonly CaptionEntry[] | null | undefined
): CaptionEntry | null {
  if (!Array.isArray(captions) || captions.length === 0) {
    return null;
  }
  for (let i = captions.length - 1; i >= 0; i -= 1) {
    const entry = captions[i];
    if (!entry || entry.speaker !== 'model') continue;
    if (entry.cameoSpeaker) continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id || TRANSIENT_CAPTION_ID_PATTERN.test(id)) continue;
    if (!isPinnableCaption(entry)) continue;
    return entry;
  }
  return null;
}

/**
 * Formats a concise single-line preview for quick-pin toast confirmations.
 */
export function formatPinToastPreview(
  entry: CaptionEntry,
  maxChars = 48
): string {
  const collapsed = entry.text.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return entry.imageThumbnail || entry.imageFullUrl ? 'Image attachment' : 'Message';
  }
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Creates a normalized `PinnedMessageEntry` snapshot from an existing `CaptionEntry`.
 */
export function createPinnedMessageFromCaption(
  entry: CaptionEntry,
  pinnedAt: string = new Date().toISOString()
): PinnedMessageEntry | null {
  if (!isPinnableCaption(entry)) {
    return null;
  }
  const ts = resolveCaptionTimestamp(entry);
  const createdAt = toSafeIso(entry.createdAt, new Date(ts).toISOString());
  const safePinnedAt = toSafeIso(pinnedAt, new Date().toISOString());
  return {
    id: entry.id,
    messageId: entry.id,
    role: entry.speaker === 'user' ? 'user' : 'model',
    text: entry.text,
    hasImage: Boolean(entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim()),
    createdAt,
    pinnedAt: safePinnedAt,
  };
}

/**
 * Validates and normalizes a raw pinned message payload (camelCase API or snake_case DB/local).
 */
export function sanitizePinnedMessageEntry(raw: unknown): PinnedMessageEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const rawMessageId =
    typeof obj.messageId === 'string' && obj.messageId.trim()
      ? obj.messageId.trim()
      : typeof obj.message_id === 'string' && obj.message_id.trim()
        ? obj.message_id.trim()
        : typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : '';
  if (!rawMessageId) {
    return null;
  }
  const messageId = rawMessageId.slice(0, 140);
  const rawRole = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : '';
  if (rawRole !== 'user' && rawRole !== 'model') {
    return null;
  }
  const text = typeof obj.text === 'string' ? obj.text.slice(0, 32_000) : '';
  const hasImage = obj.hasImage === true || obj.has_image === true;
  if (!text.trim() && !hasImage) {
    return null;
  }
  const nowIso = new Date().toISOString();
  const createdAt = toSafeIso(obj.createdAt ?? obj.created_at, nowIso);
  const pinnedAt = toSafeIso(obj.pinnedAt ?? obj.pinned_at, createdAt);

  return {
    id: messageId,
    messageId,
    role: rawRole,
    text,
    hasImage,
    createdAt,
    pinnedAt,
  };
}

/**
 * Sorts pinned messages newest-pinned-first with deterministic `messageId` descending tie-breaking.
 */
export function sortPinnedMessages(
  pins: readonly PinnedMessageEntry[]
): PinnedMessageEntry[] {
  return [...pins].sort((a, b) => {
    const pinnedDiff = parseTimestampMs(b.pinnedAt) - parseTimestampMs(a.pinnedAt);
    if (pinnedDiff !== 0) return pinnedDiff;
    const createdDiff = parseTimestampMs(b.createdAt) - parseTimestampMs(a.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return b.messageId < a.messageId ? -1 : b.messageId > a.messageId ? 1 : 0;
  });
}

/**
 * Deduplicates pinned messages by `messageId` (keeping the newest `pinnedAt`) and sorts
 * newest-pinned-first.
 */
export function dedupeAndSortPinnedMessages(
  pins: readonly PinnedMessageEntry[]
): PinnedMessageEntry[] {
  const byId = new Map<string, PinnedMessageEntry>();
  for (const raw of pins) {
    const clean = sanitizePinnedMessageEntry(raw);
    if (!clean) continue;
    const existing = byId.get(clean.messageId);
    if (!existing || parseTimestampMs(clean.pinnedAt) >= parseTimestampMs(existing.pinnedAt)) {
      byId.set(clean.messageId, clean);
    }
  }
  return sortPinnedMessages(Array.from(byId.values()));
}

/**
 * Idempotently inserts or updates a pinned message entry while preserving original `pinnedAt`
 * if already pinned, and returns a newest-pinned-first list.
 */
export function upsertPinnedMessage(
  pins: readonly PinnedMessageEntry[],
  nextPin: PinnedMessageEntry
): PinnedMessageEntry[] {
  const clean = sanitizePinnedMessageEntry(nextPin);
  if (!clean) return [...pins];

  const existing = pins.find((item) => item.messageId === clean.messageId);
  const merged: PinnedMessageEntry = existing
    ? {
        ...clean,
        pinnedAt: existing.pinnedAt || clean.pinnedAt,
      }
    : clean;

  const rest = pins.filter((item) => item.messageId !== clean.messageId);
  return sortPinnedMessages([merged, ...rest]);
}

/**
 * Idempotently removes a pinned message by `messageId`.
 */
export function removePinnedMessage(
  pins: readonly PinnedMessageEntry[],
  messageId: string
): PinnedMessageEntry[] {
  if (!messageId) return [...pins];
  const next = pins.filter((item) => item.messageId !== messageId);
  return next.length === pins.length ? (pins as PinnedMessageEntry[]) : next;
}

/**
 * Filters pinned messages by case-insensitive substring match against message text,
 * speaker label (`you` or `personaName`), and `"image"` when the pin has an image.
 */
export function filterPinnedMessages(
  pins: readonly PinnedMessageEntry[],
  rawQuery: string,
  personaName?: string
): PinnedMessageEntry[] {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) {
    return pins as PinnedMessageEntry[];
  }
  const loweredPersona = personaName?.trim().toLowerCase() ?? '';
  return pins.filter((pin) => {
    if (pin.text.toLowerCase().includes(needle)) return true;
    const speaker = pin.role === 'model' ? loweredPersona : 'you';
    if (speaker && speaker.includes(needle)) return true;
    if (pin.hasImage && 'image'.includes(needle)) return true;
    return false;
  });
}

/**
 * Pure toggle helper: unpins `entry.id` if already pinned; otherwise pins it at `pinnedAt`.
 */
export function togglePinnedMessageInList(
  pins: readonly PinnedMessageEntry[],
  entry: CaptionEntry,
  pinnedAt: string = new Date().toISOString()
): { nextPins: PinnedMessageEntry[]; pinned: boolean } {
  if (!entry?.id) {
    return { nextPins: [...pins], pinned: false };
  }
  const alreadyPinned = pins.some((item) => item.messageId === entry.id);
  if (alreadyPinned) {
    return {
      nextPins: removePinnedMessage(pins, entry.id),
      pinned: false,
    };
  }
  const created = createPinnedMessageFromCaption(entry, pinnedAt);
  if (!created) {
    return { nextPins: [...pins], pinned: false };
  }
  return {
    nextPins: upsertPinnedMessage(pins, created),
    pinned: true,
  };
}

/**
 * Removes any local-mode pinned entries whose underlying message no longer exists in `captions`.
 */
export function pruneOrphanedLocalPins(
  pins: readonly PinnedMessageEntry[],
  captions: readonly CaptionEntry[]
): PinnedMessageEntry[] {
  if (pins.length === 0) return [];
  const validIds = new Set(
    captions.filter((entry) => isPinnableCaption(entry)).map((entry) => entry.id)
  );
  const next = pins.filter((pin) => validIds.has(pin.messageId));
  return next.length === pins.length ? (pins as PinnedMessageEntry[]) : next;
}

export function loadLocalPinnedMessages(
  storage?: StorageLike | null
): PinnedMessagesByPersona {
  const target = getTargetStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(PINNED_MESSAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: PinnedMessagesByPersona = {};
    for (const [personaId, rawList] of Object.entries(parsed as Record<string, unknown>)) {
      if (!personaId || !Array.isArray(rawList)) continue;
      const cleaned = dedupeAndSortPinnedMessages(rawList as PinnedMessageEntry[]);
      if (cleaned.length > 0) {
        result[personaId] = cleaned;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveLocalPinnedMessages(
  byPersona: PinnedMessagesByPersona,
  storage?: StorageLike | null
): PinnedMessagesByPersona {
  const target = getTargetStorage(storage);
  if (target) {
    try {
      const compact: PinnedMessagesByPersona = {};
      for (const [personaId, list] of Object.entries(byPersona)) {
        if (!personaId || !Array.isArray(list) || list.length === 0) continue;
        compact[personaId] = dedupeAndSortPinnedMessages(list);
      }
      target.setItem(PINNED_MESSAGES_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return byPersona;
}
