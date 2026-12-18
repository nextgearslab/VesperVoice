import {
  countWords,
  MAX_PERSONA_MEMORY_CHARS,
  resolveMemoryItems,
  sanitizeMemoryItemText,
  sanitizeMemoryItems,
  sanitizeMemoryText,
  serializeMemoryItemsToContent,
} from './memoryHelpers.ts';
import type { MemoryItem } from './memoryHelpers.ts';

export const MAX_MEMORY_SNAPSHOTS = 15;

export type MemorySnapshotReason =
  | 'auto'
  | 'checkpoint'
  | 'manual'
  | 'compaction'
  | 'edit'
  | 'restore'
  | 'pre_reset';

export type MemoryRemovalCause = 'compaction' | 'distiller' | 'manual' | 'restore';

export interface MemoryDiffAddedItem {
  id?: string;
  text: string;
  pinned?: boolean;
}

export interface MemoryDiffRemovedItem {
  id?: string;
  text: string;
  pinned?: boolean;
  cause?: MemoryRemovalCause;
}

export interface MemoryDiffModifiedItem {
  id?: string;
  before: string;
  after: string;
  pinChange?: 'pinned' | 'unpinned';
}

export interface MemoryItemsDiff {
  added: MemoryDiffAddedItem[];
  removed: MemoryDiffRemovedItem[];
  modified: MemoryDiffModifiedItem[];
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  compactionRemovedCount: number;
  modifiedCount: number;
}

export interface PersonaMemorySnapshot {
  id: string;
  personaId: string;
  reason: MemorySnapshotReason;
  content: string;
  items: MemoryItem[];
  added: MemoryDiffAddedItem[];
  removed: MemoryDiffRemovedItem[];
  modified: MemoryDiffModifiedItem[];
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  wordCount: number;
  createdAt: string;
}

export interface SnapshotReasonMeta {
  label: string;
  badgeClass: string;
  description: string;
}

export interface FormattedSnapshotTimestamp {
  relative: string;
  localLabel: string;
  compactLabel: string;
  fullTooltip: string;
}

export interface LatestSnapshotDropSummary {
  hasRecentDrops: boolean;
  removedCount: number;
  compactionRemovedCount: number;
  reason: MemorySnapshotReason | null;
}

const VALID_REASONS = new Set<MemorySnapshotReason>([
  'auto',
  'checkpoint',
  'manual',
  'compaction',
  'edit',
  'restore',
  'pre_reset',
]);

const VALID_REMOVAL_CAUSES = new Set<MemoryRemovalCause>([
  'compaction',
  'distiller',
  'manual',
  'restore',
]);

const BULLET_PREFIX_PATTERN = /^(?:\s*(?:[-*•–—]\s+|\d+[.)]\s+))+/;

export function normalizeMemoryDiffKey(text: string): string {
  return (text ?? '')
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .toLowerCase();
}

export function normalizeSnapshotReason(raw: unknown): MemorySnapshotReason {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toLowerCase() as MemorySnapshotReason;
    if (VALID_REASONS.has(cleaned)) {
      return cleaned;
    }
  }
  return 'auto';
}

/**
 * Pure DB-free diff comparing `prevItems` vs `nextItems`:
 * - Matches items by `id` first, then normalized bullet-text fallback.
 * - Classifies `added`, `removed` (tagging `compaction` vs `distiller` / `manual` / `restore`),
 *   and `modified` (`{ before, after }` text edits and/or `pinChange`).
 * - Ignores pure metadata-only bumps (e.g. `mentions` or `lastReinforcedAt` updating while
 *   both `text` and `pinned` remain unchanged) so history never fills with noisy empty diffs.
 */
export function diffMemoryItems(
  prevItems: MemoryItem[],
  nextItems: MemoryItem[],
  options: {
    compactedIds?: Iterable<string>;
    source?: 'consolidation' | 'manual' | 'restore';
  } = {}
): MemoryItemsDiff {
  const safePrev = Array.isArray(prevItems) ? prevItems : [];
  const safeNext = Array.isArray(nextItems) ? nextItems : [];
  const compactedSet = new Set<string>(options.compactedIds ?? []);
  const source = options.source ?? 'manual';

  const claimedPrev = new Set<number>();
  const claimedNext = new Set<number>();
  const pairs: Array<{ prev: MemoryItem; next: MemoryItem }> = [];

  // Pass 1: Match by exact id
  const nextIndexById = new Map<string, number>();
  for (let j = 0; j < safeNext.length; j += 1) {
    const id = safeNext[j]?.id?.trim();
    if (id && !nextIndexById.has(id)) {
      nextIndexById.set(id, j);
    }
  }

  for (let i = 0; i < safePrev.length; i += 1) {
    const prev = safePrev[i];
    const id = prev?.id?.trim();
    if (!id) continue;
    const matchIdx = nextIndexById.get(id);
    if (matchIdx !== undefined && !claimedNext.has(matchIdx)) {
      claimedPrev.add(i);
      claimedNext.add(matchIdx);
      pairs.push({ prev, next: safeNext[matchIdx] });
    }
  }

  // Pass 2: Normalized bullet-text fallback for remaining unmatched items
  const nextIndicesByKey = new Map<string, number[]>();
  for (let j = 0; j < safeNext.length; j += 1) {
    if (claimedNext.has(j)) continue;
    const key = normalizeMemoryDiffKey(safeNext[j]?.text ?? '');
    if (!key) continue;
    const list = nextIndicesByKey.get(key) ?? [];
    list.push(j);
    nextIndicesByKey.set(key, list);
  }

  for (let i = 0; i < safePrev.length; i += 1) {
    if (claimedPrev.has(i)) continue;
    const prev = safePrev[i];
    const key = normalizeMemoryDiffKey(prev?.text ?? '');
    if (!key) continue;
    const candidates = nextIndicesByKey.get(key);
    if (!candidates || candidates.length === 0) continue;
    const matchIdx = candidates.find((idx) => !claimedNext.has(idx));
    if (matchIdx !== undefined) {
      claimedPrev.add(i);
      claimedNext.add(matchIdx);
      pairs.push({ prev, next: safeNext[matchIdx] });
    }
  }

  const modified: MemoryDiffModifiedItem[] = [];
  for (const { prev, next } of pairs) {
    const prevText = sanitizeMemoryItemText(prev.text);
    const nextText = sanitizeMemoryItemText(next.text);
    const textChanged = prevText !== nextText;
    const pinChanged = Boolean(prev.pinned) !== Boolean(next.pinned);
    // Pure metadata bumps (`mentions`, `lastReinforcedAt`, `createdAt`) are intentionally ignored.
    if (!textChanged && !pinChanged) {
      continue;
    }
    modified.push({
      id: next.id || prev.id,
      before: prevText,
      after: nextText,
      ...(pinChanged ? { pinChange: next.pinned ? 'pinned' : 'unpinned' } : {}),
    });
  }

  const added: MemoryDiffAddedItem[] = [];
  for (let j = 0; j < safeNext.length; j += 1) {
    if (claimedNext.has(j)) continue;
    const item = safeNext[j];
    const text = sanitizeMemoryItemText(item?.text);
    if (!text) continue;
    added.push({
      id: item.id,
      text,
      ...(item.pinned ? { pinned: true } : {}),
    });
  }

  const removed: MemoryDiffRemovedItem[] = [];
  for (let i = 0; i < safePrev.length; i += 1) {
    if (claimedPrev.has(i)) continue;
    const item = safePrev[i];
    const text = sanitizeMemoryItemText(item?.text);
    if (!text) continue;
    const cause: MemoryRemovalCause = compactedSet.has(item.id)
      ? 'compaction'
      : source === 'consolidation'
        ? 'distiller'
        : source === 'restore'
          ? 'restore'
          : 'manual';
    removed.push({
      id: item.id,
      text,
      ...(item.pinned ? { pinned: true } : {}),
      cause,
    });
  }

  const compactionRemovedCount = removed.filter((item) => item.cause === 'compaction').length;
  const hasChanges = added.length > 0 || removed.length > 0 || modified.length > 0;

  return {
    added,
    removed,
    modified,
    hasChanges,
    addedCount: added.length,
    removedCount: removed.length,
    compactionRemovedCount,
    modifiedCount: modified.length,
  };
}

/**
 * Maps a consolidation trigger + diff to the clearest snapshot reason.
 * Promotes to `'compaction'` whenever budget compaction evicted previously saved items.
 */
export function resolveConsolidationSnapshotReason(
  trigger: 'auto' | 'checkpoint' | 'manual' | string | null | undefined,
  diff: Pick<MemoryItemsDiff, 'compactionRemovedCount'>
): MemorySnapshotReason {
  if (diff.compactionRemovedCount > 0) {
    return 'compaction';
  }
  const normalized = (trigger ?? '').trim().toLowerCase();
  if (normalized === 'checkpoint' || normalized === 'memory_checkpoint') return 'checkpoint';
  if (normalized === 'manual' || normalized === 'memory_manual') return 'manual';
  return 'auto';
}

/**
 * Retains at most `maxCount` (default 15) newest snapshots ordered newest-first.
 */
export function pruneMemorySnapshots<T extends { createdAt: string; id?: string }>(
  snapshots: T[],
  maxCount = MAX_MEMORY_SNAPSHOTS
): T[] {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return [];
  const cap = Math.max(1, Math.floor(maxCount));
  return [...snapshots]
    .sort((a, b) => {
      const aMs = Date.parse(a.createdAt);
      const bMs = Date.parse(b.createdAt);
      const safeA = Number.isFinite(aMs) ? aMs : 0;
      const safeB = Number.isFinite(bMs) ? bMs : 0;
      if (safeB !== safeA) return safeB - safeA;
      return String(b.id ?? '').localeCompare(String(a.id ?? ''));
    })
    .slice(0, cap);
}

/**
 * Creates a pre-mutation `PersonaMemorySnapshot` capturing the previous memory state
 * and the diff of what the incoming mutation changed. Returns `null` when no meaningful
 * change occurred (unless `forceRecord` is true).
 */
export function createPersonaMemorySnapshot(params: {
  id: string;
  personaId: string;
  reason: MemorySnapshotReason;
  prevContent: string;
  prevItems: MemoryItem[];
  nextItems: MemoryItem[];
  createdAt?: string | Date;
  compactedIds?: Iterable<string>;
  source?: 'consolidation' | 'manual' | 'restore';
  forceRecord?: boolean;
}): PersonaMemorySnapshot | null {
  const diff = diffMemoryItems(params.prevItems, params.nextItems, {
    compactedIds: params.compactedIds,
    source: params.source,
  });
  if (!diff.hasChanges && !params.forceRecord) {
    return null;
  }

  const createdAt =
    params.createdAt instanceof Date
      ? params.createdAt.toISOString()
      : typeof params.createdAt === 'string' && Number.isFinite(Date.parse(params.createdAt))
        ? new Date(params.createdAt).toISOString()
        : new Date().toISOString();

  const normalizedPrevItems = sanitizeMemoryItems(params.prevItems, createdAt);
  const storedContent =
    typeof params.prevContent === 'string' && params.prevContent.trim().length > 0
      ? sanitizeMemoryText(params.prevContent, MAX_PERSONA_MEMORY_CHARS)
      : serializeMemoryItemsToContent(normalizedPrevItems, MAX_PERSONA_MEMORY_CHARS);

  return {
    id: params.id,
    personaId: params.personaId,
    reason: normalizeSnapshotReason(params.reason),
    content: storedContent,
    items: normalizedPrevItems,
    added: diff.added,
    removed: diff.removed,
    modified: diff.modified,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    modifiedCount: diff.modifiedCount,
    wordCount: countWords(storedContent),
    createdAt,
  };
}

export interface RestoreSnapshotPlan {
  restoredContent: string;
  restoredItems: MemoryItem[];
  backupSnapshot: PersonaMemorySnapshot | null;
  nextSnapshots: PersonaMemorySnapshot[];
  changed: boolean;
}

/**
 * Pure restore planner shared by tests and local-only storage:
 * 1) Captures a `'restore'` backup snapshot of the current memory state FIRST (so even a restore is undoable).
 * 2) Restores the target snapshot's `content` + `items` verbatim.
 * 3) Prunes retained snapshots to the latest `maxSnapshots` (default 15).
 */
export function buildRestoreSnapshotPlan(params: {
  personaId: string;
  currentContent: string;
  currentItems: MemoryItem[];
  targetSnapshot: PersonaMemorySnapshot;
  existingSnapshots: PersonaMemorySnapshot[];
  backupSnapshotId: string;
  now?: Date | string;
  maxSnapshots?: number;
}): RestoreSnapshotPlan {
  const nowIso =
    params.now instanceof Date
      ? params.now.toISOString()
      : typeof params.now === 'string' && Number.isFinite(Date.parse(params.now))
        ? new Date(params.now).toISOString()
        : new Date().toISOString();

  const currentItems = resolveMemoryItems(params.currentItems, params.currentContent, nowIso);
  const currentContent =
    typeof params.currentContent === 'string' ? params.currentContent : '';

  const targetItems =
    Array.isArray(params.targetSnapshot.items) && params.targetSnapshot.items.length > 0
      ? sanitizeMemoryItems(params.targetSnapshot.items, params.targetSnapshot.createdAt)
      : params.targetSnapshot.content.trim().length > 0
        ? resolveMemoryItems([], params.targetSnapshot.content, params.targetSnapshot.createdAt)
        : [];
  const targetContent =
    typeof params.targetSnapshot.content === 'string'
      ? params.targetSnapshot.content
      : serializeMemoryItemsToContent(targetItems, MAX_PERSONA_MEMORY_CHARS);

  const diff = diffMemoryItems(currentItems, targetItems, { source: 'restore' });
  const changed = diff.hasChanges || currentContent.trim() !== targetContent.trim();

  const backupSnapshot = changed
    ? createPersonaMemorySnapshot({
        id: params.backupSnapshotId,
        personaId: params.personaId,
        reason: 'restore',
        prevContent: currentContent,
        prevItems: currentItems,
        nextItems: targetItems,
        createdAt: nowIso,
        source: 'restore',
        forceRecord: true,
      })
    : null;

  const nextSnapshots = backupSnapshot
    ? pruneMemorySnapshots(
        [backupSnapshot, ...params.existingSnapshots],
        params.maxSnapshots ?? MAX_MEMORY_SNAPSHOTS
      )
    : pruneMemorySnapshots(params.existingSnapshots, params.maxSnapshots ?? MAX_MEMORY_SNAPSHOTS);

  return {
    restoredContent: targetContent,
    restoredItems: targetItems,
    backupSnapshot,
    nextSnapshots,
    changed,
  };
}

function sanitizeAddedList(raw: unknown): MemoryDiffAddedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryDiffAddedItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const text = sanitizeMemoryItemText(rec.text);
    if (!text) continue;
    out.push({
      ...(typeof rec.id === 'string' && rec.id.trim() ? { id: rec.id.trim().slice(0, 64) } : {}),
      text,
      ...(rec.pinned === true ? { pinned: true } : {}),
    });
  }
  return out;
}

function sanitizeRemovedList(raw: unknown): MemoryDiffRemovedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryDiffRemovedItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const text = sanitizeMemoryItemText(rec.text);
    if (!text) continue;
    const rawCause =
      typeof rec.cause === 'string' ? (rec.cause.trim().toLowerCase() as MemoryRemovalCause) : undefined;
    const cause = rawCause && VALID_REMOVAL_CAUSES.has(rawCause) ? rawCause : undefined;
    out.push({
      ...(typeof rec.id === 'string' && rec.id.trim() ? { id: rec.id.trim().slice(0, 64) } : {}),
      text,
      ...(rec.pinned === true ? { pinned: true } : {}),
      ...(cause ? { cause } : {}),
    });
  }
  return out;
}

function sanitizeModifiedList(raw: unknown): MemoryDiffModifiedItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryDiffModifiedItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const before = sanitizeMemoryItemText(rec.before);
    const after = sanitizeMemoryItemText(rec.after);
    if (!before && !after) continue;
    const pinChange =
      rec.pinChange === 'pinned' || rec.pinChange === 'unpinned' ? rec.pinChange : undefined;
    out.push({
      ...(typeof rec.id === 'string' && rec.id.trim() ? { id: rec.id.trim().slice(0, 64) } : {}),
      before,
      after,
      ...(pinChange ? { pinChange } : {}),
    });
  }
  return out;
}

/**
 * Safely normalizes a snapshot row from Postgres or localStorage.
 */
export function sanitizeMemorySnapshot(
  raw: unknown,
  fallbackPersonaId = ''
): PersonaMemorySnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  if (!id) return null;

  const personaId =
    typeof obj.personaId === 'string' && obj.personaId.trim()
      ? obj.personaId.trim()
      : typeof obj.persona_id === 'string' && obj.persona_id.trim()
        ? obj.persona_id.trim()
        : fallbackPersonaId;

  const rawCreated = obj.createdAt ?? obj.created_at;
  const createdMs =
    rawCreated instanceof Date
      ? rawCreated.getTime()
      : typeof rawCreated === 'string' || typeof rawCreated === 'number'
        ? Date.parse(String(rawCreated))
        : NaN;
  const createdAt = Number.isFinite(createdMs)
    ? new Date(createdMs).toISOString()
    : new Date().toISOString();

  const rawContent = typeof obj.content === 'string' ? obj.content : '';
  const rawItems = obj.items ?? obj.items_json;
  const items =
    Array.isArray(rawItems) && rawItems.length > 0
      ? sanitizeMemoryItems(rawItems, createdAt)
      : rawContent.trim().length > 0
        ? resolveMemoryItems([], rawContent, createdAt)
        : [];
  const content =
    rawContent.length > 0 ? rawContent : serializeMemoryItemsToContent(items, MAX_PERSONA_MEMORY_CHARS);

  const added = sanitizeAddedList(obj.added ?? obj.added_json);
  const removed = sanitizeRemovedList(obj.removed ?? obj.removed_json);
  const modified = sanitizeModifiedList(obj.modified ?? obj.modified_json);
  const rawWordCount = Number(obj.wordCount ?? obj.word_count);
  const wordCount =
    Number.isFinite(rawWordCount) && rawWordCount >= 0
      ? Math.floor(rawWordCount)
      : countWords(content);

  return {
    id,
    personaId,
    reason: normalizeSnapshotReason(obj.reason),
    content,
    items,
    added,
    removed,
    modified,
    addedCount: added.length,
    removedCount: removed.length,
    modifiedCount: modified.length,
    wordCount,
    createdAt,
  };
}

export function getSnapshotReasonMeta(reason: MemorySnapshotReason): SnapshotReasonMeta {
  switch (reason) {
    case 'checkpoint':
      return {
        label: 'Checkpoint',
        badgeClass: 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#C5CCFF]',
        description: 'Mid-call or Text DM background checkpoint',
      };
    case 'manual':
      return {
        label: 'Manual',
        badgeClass: 'border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#BAE6FD]',
        description: 'Manual Consolidate Now distillation',
      };
    case 'compaction':
      return {
        label: 'Compaction',
        badgeClass: 'border-[#F0B232]/45 bg-[#F0B232]/15 text-[#FCE4B3]',
        description: 'Budget compaction pushed out older low-priority items',
      };
    case 'edit':
      return {
        label: 'Edit',
        badgeClass: 'border-white/[0.14] bg-elevated-2 text-[#DBDEE1]',
        description: 'Manual edit in Living Memory',
      };
    case 'restore':
      return {
        label: 'Restore',
        badgeClass: 'border-[#23A55A]/40 bg-[#23A55A]/15 text-[#7AF4A6]',
        description: 'Automatic backup saved right before restoring a snapshot',
      };
    case 'pre_reset':
      return {
        label: 'Pre-Reset',
        badgeClass: 'border-[#DA373C]/40 bg-[#DA373C]/15 text-[#F8D0D2]',
        description: 'Backup captured prior to reset',
      };
    case 'auto':
    default:
      return {
        label: 'Auto',
        badgeClass: 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#D8DCFF]',
        description: 'Automatic post-call memory consolidation',
      };
  }
}

function formatWithSafeZone(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string
): string {
  const cleanSpaces = (s: string) => s.replace(/[\u00a0\u202f]+/g, ' ').trim();
  if (timeZone) {
    try {
      return cleanSpaces(new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(date));
    } catch {
      // Fallback to local system timezone
    }
  }
  return cleanSpaces(new Intl.DateTimeFormat('en-US', options).format(date));
}

export function formatSnapshotTimestamp(
  iso: string,
  now?: Date | string | number | null,
  timeZone?: string
): FormattedSnapshotTimestamp {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return {
      relative: '',
      localLabel: '',
      compactLabel: '',
      fullTooltip: '',
    };
  }

  const date = new Date(ts);
  const refDate =
    now instanceof Date
      ? now
      : typeof now === 'string' || typeof now === 'number'
        ? new Date(now)
        : new Date();
  const refMs = Number.isFinite(refDate.getTime()) ? refDate.getTime() : Date.now();
  const diffSec = Math.max(0, Math.floor((refMs - ts) / 1000));

  let relative = 'Just now';
  if (diffSec >= 45 && diffSec < 3600) {
    relative = `${Math.max(1, Math.floor(diffSec / 60))}m ago`;
  } else if (diffSec >= 3600 && diffSec < 86_400) {
    relative = `${Math.floor(diffSec / 3600)}h ago`;
  } else if (diffSec >= 86_400 && diffSec < 86_400 * 30) {
    relative = `${Math.floor(diffSec / 86_400)}d ago`;
  } else if (diffSec >= 86_400 * 30) {
    relative = formatWithSafeZone(date, { month: 'short', day: 'numeric' }, timeZone);
  }

  const timeStr = formatWithSafeZone(date, { hour: 'numeric', minute: '2-digit' }, timeZone);
  const dateStr = formatWithSafeZone(date, { month: 'short', day: 'numeric' }, timeZone);
  const fullDateStr = formatWithSafeZone(
    date,
    { month: 'short', day: 'numeric', year: 'numeric' },
    timeZone
  );
  const localLabel = diffSec < 86_400 ? timeStr : `${dateStr} · ${timeStr}`;
  const compactLabel =
    diffSec < 86_400 * 30 ? `${relative} · ${localLabel}` : `${dateStr} · ${timeStr}`;
  const fullTooltip = `${fullDateStr} · ${timeStr}`;

  return {
    relative,
    localLabel,
    compactLabel,
    fullTooltip,
  };
}

/**
 * Checks whether the latest automated/distiller/compaction snapshot removed or pushed out
 * any bullets, so the `History` button can surface a subtle indicator without crying wolf
 * on user-initiated edits or restores.
 */
export function getLatestSnapshotDropSummary(
  snapshots: PersonaMemorySnapshot[]
): LatestSnapshotDropSummary {
  const latest = Array.isArray(snapshots) && snapshots.length > 0 ? snapshots[0] : null;
  if (!latest) {
    return {
      hasRecentDrops: false,
      removedCount: 0,
      compactionRemovedCount: 0,
      reason: null,
    };
  }
  const isAutomatedOrCompaction =
    latest.reason === 'auto' ||
    latest.reason === 'checkpoint' ||
    latest.reason === 'manual' ||
    latest.reason === 'compaction';
  const removedCount = latest.removed.length;
  const compactionRemovedCount = latest.removed.filter((item) => item.cause === 'compaction').length;
  return {
    hasRecentDrops: isAutomatedOrCompaction && removedCount > 0,
    removedCount,
    compactionRemovedCount,
    reason: latest.reason,
  };
}
