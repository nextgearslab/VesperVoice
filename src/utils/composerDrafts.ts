export const COMPOSER_DRAFTS_STORAGE_KEY = 'vesper_composer_drafts_v1';
export const MAX_COMPOSER_DRAFTS = 40;
export const MAX_COMPOSER_DRAFT_CHARS = 16_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type ComposerDraftMap = Record<string, string>;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafePersonaId(personaId: unknown): personaId is string {
  if (typeof personaId !== 'string') return false;
  const trimmed = personaId.trim();
  return trimmed.length > 0 && trimmed === personaId && !UNSAFE_KEYS.has(trimmed);
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Validates and prunes a draft map for safe `localStorage` persistence:
 * - Drops blank / whitespace-only entries
 * - Skips unsafe prototype keys
 * - Caps individual draft length at `maxChars` (default 16,000)
 * - Caps total stored persona drafts at `maxEntries` (default 40), keeping the most recent entries
 */
export function sanitizeComposerDraftMap(
  raw: unknown,
  options?: { maxEntries?: number; maxChars?: number }
): ComposerDraftMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const maxEntries =
    typeof options?.maxEntries === 'number' &&
    Number.isFinite(options.maxEntries) &&
    options.maxEntries >= 1
      ? Math.floor(options.maxEntries)
      : MAX_COMPOSER_DRAFTS;
  const maxChars =
    typeof options?.maxChars === 'number' &&
    Number.isFinite(options.maxChars) &&
    options.maxChars >= 1
      ? Math.floor(options.maxChars)
      : MAX_COMPOSER_DRAFT_CHARS;

  const entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafePersonaId(key)) continue;
    if (typeof value !== 'string') continue;
    if (value.trim().length === 0) continue;
    const bounded = value.length > maxChars ? value.slice(0, maxChars) : value;
    entries.push([key, bounded]);
  }

  const kept = entries.length > maxEntries ? entries.slice(entries.length - maxEntries) : entries;
  const result: ComposerDraftMap = {};
  for (const [key, value] of kept) {
    result[key] = value;
  }
  return result;
}

/**
 * Loads sanitized per-persona composer drafts from `localStorage`.
 * Returns `{}` cleanly on missing data, corrupt JSON, or restricted storage.
 */
export function loadComposerDrafts(storage?: StorageLike | null): ComposerDraftMap {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(COMPOSER_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return sanitizeComposerDraftMap(parsed);
  } catch {
    return {};
  }
}

/**
 * Persists a sanitized copy of `drafts` into `localStorage`, omitting whitespace-only entries
 * without mutating live React state. Removes the key entirely when no non-empty drafts remain.
 */
export function saveComposerDrafts(
  drafts: ComposerDraftMap,
  storage?: StorageLike | null
): ComposerDraftMap {
  const sanitized = sanitizeComposerDraftMap(drafts);
  const target = resolveStorage(storage);
  if (target) {
    try {
      if (Object.keys(sanitized).length === 0 && typeof target.removeItem === 'function') {
        target.removeItem(COMPOSER_DRAFTS_STORAGE_KEY);
      } else {
        target.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(sanitized));
      }
    } catch {
      // Ignore quota exceeded / private browsing errors
    }
  }
  return sanitized;
}

/**
 * Updates a persona's live in-memory composer draft:
 * - Preserves raw `text` (including leading spaces or Shift+Enter newlines) while typing
 * - Deletes the key only when `text === ''`
 * - Bounds length to `MAX_COMPOSER_DRAFT_CHARS`
 * - Moves updated key to the end so `MAX_COMPOSER_DRAFTS` LRU-evicts oldest untouched drafts first
 */
export function setComposerDraft(
  drafts: ComposerDraftMap,
  personaId: string,
  text: string
): ComposerDraftMap {
  if (!isSafePersonaId(personaId)) return drafts;
  if (text === '') {
    return deleteComposerDraft(drafts, personaId);
  }

  const bounded =
    text.length > MAX_COMPOSER_DRAFT_CHARS ? text.slice(0, MAX_COMPOSER_DRAFT_CHARS) : text;
  if (Object.prototype.hasOwnProperty.call(drafts, personaId) && drafts[personaId] === bounded) {
    return drafts;
  }

  const next: ComposerDraftMap = {};
  for (const [key, value] of Object.entries(drafts)) {
    if (key === personaId) continue;
    next[key] = value;
  }
  next[personaId] = bounded;
  return next;
}

/**
 * Removes a persona's composer draft cleanly, returning the same map reference if absent.
 */
export function deleteComposerDraft(
  drafts: ComposerDraftMap,
  personaId: string
): ComposerDraftMap {
  if (!personaId || !Object.prototype.hasOwnProperty.call(drafts, personaId)) {
    return drafts;
  }
  const next: ComposerDraftMap = { ...drafts };
  delete next[personaId];
  return next;
}

/**
 * Directly deletes a persona's persisted draft from `localStorage` (used by clear/reset/delete
 * choke points even when the affected persona is not currently open).
 */
export function removeComposerDraft(
  personaId: string,
  storage?: StorageLike | null
): ComposerDraftMap {
  const current = loadComposerDrafts(storage);
  const next = deleteComposerDraft(current, personaId);
  if (next === current) {
    return current;
  }
  return saveComposerDrafts(next, storage);
}
