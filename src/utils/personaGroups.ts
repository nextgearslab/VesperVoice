import { sortPersonasForSidebar } from './personaSorting.ts';
import {
  normalizePersonaGroupName,
  STARTER_PERSONA_GROUPS,
  updatePersonaInStore,
} from './personaStorage.ts';
import type { Persona, PersonaStoreState } from './personaStorage.ts';
import type { StorageLike } from './settingsStorage.ts';

export const COLLAPSED_GROUPS_STORAGE_KEY = 'vesper_collapsed_persona_groups_v1';
export const PINNED_SECTION_KEY = '__pinned__';
export const UNGROUPED_SECTION_KEY = '__ungrouped__';

export interface SidebarPersonaSection<T extends Persona = Persona> {
  /** Stable case-insensitive section key (used for `localStorage` collapsed state). */
  key: string;
  /** Display label for the Discord-style category header. */
  label: string;
  kind: 'pinned' | 'group' | 'ungrouped';
  personas: T[];
  /** True when the active live voice call belongs to a persona inside this section. */
  hasActiveCall: boolean;
}

export interface SidebarSectionsResult<T extends Persona = Persona> {
  /** True when at least one persona in the full list has a `groupName`. */
  hasAnyGroups: boolean;
  /** Section key containing the active live call persona (null when idle or flat). */
  activeCallSectionKey: string | null;
  /** Grouped sections (populated when `hasAnyGroups` is true; active-call persona stays in its home section). */
  sections: SidebarPersonaSection<T>[];
  /** Flat sorted list (used cleanly when `hasAnyGroups` is false). */
  flatPersonas: T[];
}

function getTargetStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

/**
 * Returns deduplicated, alphabetically sorted canonical group names across all personas.
 * Deduplication is case-insensitive (`"serious"` and `"Serious"` merge into one label).
 */
export function collectUniqueGroupNames(
  personas: readonly Pick<Persona, 'groupName'>[]
): string[] {
  const byLower = new Map<string, string>();
  for (const persona of personas) {
    const normalized = normalizePersonaGroupName(persona.groupName);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, normalized);
    }
  }
  return Array.from(byLower.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' })
  );
}

/**
 * Returns quick-pick chips for `PersonaModal`:
 * - Uses the user's existing groups when any exist.
 * - Falls back to lightweight starter suggestions (`Serious`, `General`, `Troll`, `Tests`) when none exist.
 */
export function getGroupQuickPickSuggestions(
  personas: readonly Pick<Persona, 'groupName'>[]
): string[] {
  const existing = collectUniqueGroupNames(personas);
  return existing.length > 0 ? existing : [...STARTER_PERSONA_GROUPS];
}

/**
 * Loads collapsed sidebar section keys from `localStorage`.
 */
export function loadCollapsedGroups(storage?: StorageLike | null): Set<string> {
  const target = getTargetStorage(storage);
  if (!target) return new Set();
  try {
    const raw = target.getItem(COLLAPSED_GROUPS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const next = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim().length > 0) {
        next.add(item.trim().toLowerCase());
      }
    }
    return next;
  } catch {
    return new Set();
  }
}

/**
 * Persists collapsed sidebar section keys (lowercased) to `localStorage`.
 */
export function saveCollapsedGroups(
  collapsed: Iterable<string>,
  storage?: StorageLike | null
): void {
  const target = getTargetStorage(storage);
  if (!target) return;
  try {
    const list = Array.from(
      new Set(
        Array.from(collapsed)
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    target.setItem(COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

/**
 * Builds the sidebar presentation model:
 * - If no persona in `allPersonas` has a `groupName`, returns `hasAnyGroups: false` with a flat sorted list.
 * - Otherwise puts `Pinned` first, buckets named groups case-insensitively alphabetically,
 *   and puts `Ungrouped` last — NEVER hoisting the active-call persona out of its home folder.
 *   Each section exposes `hasActiveCall` so collapsed folder headers can show a subtle indicator.
 */
export function buildSidebarSections<T extends Persona>(
  filteredPersonas: readonly T[],
  options: {
    allPersonas?: readonly T[];
    callPersonaId?: string | null;
    isCallActive?: boolean;
  } = {}
): SidebarSectionsResult<T> {
  const sourceForGroupCheck = options.allPersonas ?? filteredPersonas;
  const hasAnyGroups = sourceForGroupCheck.some(
    (p) => normalizePersonaGroupName(p.groupName) !== null
  );
  const sorted = sortPersonasForSidebar(filteredPersonas);

  if (!hasAnyGroups) {
    return {
      hasAnyGroups: false,
      activeCallSectionKey: null,
      sections: [],
      flatPersonas: sorted,
    };
  }

  const liveCallId =
    Boolean(options.isCallActive) && Boolean(options.callPersonaId)
      ? options.callPersonaId!
      : null;

  const pinnedList: T[] = [];
  const ungroupedList: T[] = [];
  const groupBuckets = new Map<string, { key: string; label: string; personas: T[] }>();

  for (const persona of sorted) {
    if (persona.pinned) {
      pinnedList.push(persona);
      continue;
    }
    const normalizedGroup = normalizePersonaGroupName(persona.groupName);
    if (!normalizedGroup) {
      ungroupedList.push(persona);
      continue;
    }
    const groupKey = normalizedGroup.toLowerCase();
    const existing = groupBuckets.get(groupKey);
    if (existing) {
      existing.personas.push(persona);
    } else {
      groupBuckets.set(groupKey, {
        key: groupKey,
        label: normalizedGroup,
        personas: [persona],
      });
    }
  }

  const sortedGroups = Array.from(groupBuckets.values()).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
  );

  const sections: SidebarPersonaSection<T>[] = [];
  let activeCallSectionKey: string | null = null;

  const pushSection = (section: Omit<SidebarPersonaSection<T>, 'hasActiveCall'>) => {
    const hasActiveCall = Boolean(
      liveCallId && section.personas.some((p) => p.id === liveCallId)
    );
    if (hasActiveCall && activeCallSectionKey === null) {
      activeCallSectionKey = section.key;
    }
    sections.push({ ...section, hasActiveCall });
  };

  if (pinnedList.length > 0) {
    pushSection({
      key: PINNED_SECTION_KEY,
      label: 'Pinned',
      kind: 'pinned',
      personas: pinnedList,
    });
  }
  for (const group of sortedGroups) {
    pushSection({
      key: group.key,
      label: group.label,
      kind: 'group',
      personas: group.personas,
    });
  }
  if (ungroupedList.length > 0) {
    pushSection({
      key: UNGROUPED_SECTION_KEY,
      label: 'Ungrouped',
      kind: 'ungrouped',
      personas: ungroupedList,
    });
  }

  return {
    hasAnyGroups: true,
    activeCallSectionKey,
    sections,
    flatPersonas: sorted,
  };
}

export interface PersonaGroupUpdate {
  id: string;
  groupName: string | null;
}

/**
 * Returns quick-pick chips for `GroupOrganizerModal`:
 * combines starter suggestions (`Serious`, `General`, `Troll`, `Tests`)
 * with any existing unique group names (deduplicated case-insensitively).
 */
export function getOrganizerQuickPickGroups(
  personas: readonly Pick<Persona, 'groupName'>[]
): string[] {
  const byLower = new Map<string, string>();
  for (const starter of STARTER_PERSONA_GROUPS) {
    byLower.set(starter.toLowerCase(), starter);
  }
  for (const existing of collectUniqueGroupNames(personas)) {
    const key = existing.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, existing);
    }
  }
  return Array.from(byLower.values());
}

/**
 * Computes minimal `{ id, groupName }` updates for batch group assignment.
 * - `mode: 'assign'` (default): assigns `targetGroupName` to every selected persona whose group differs.
 *   Unselected personas are never touched.
 * - `mode: 'sync_members'`: assigns `targetGroupName` to every selected persona, AND clears
 *   `groupName` to `null` for personas previously in `originalGroupName` (defaults to `targetGroupName`)
 *   that were unchecked.
 * Never includes `isLocked` in the returned patch objects.
 */
export function computeBatchGroupAssignmentUpdates(
  personas: readonly Pick<Persona, 'id' | 'groupName'>[],
  targetGroupName: string | null,
  selectedIds: Iterable<string>,
  options: {
    mode?: 'assign' | 'sync_members';
    originalGroupName?: string | null;
  } = {}
): PersonaGroupUpdate[] {
  const normalizedTarget = normalizePersonaGroupName(targetGroupName);
  const selectedSet = new Set(selectedIds);
  const mode = options.mode ?? 'assign';
  const compareOriginal = normalizePersonaGroupName(
    options.originalGroupName !== undefined ? options.originalGroupName : targetGroupName
  );
  const compareOriginalKey = compareOriginal ? compareOriginal.toLowerCase() : null;

  const updates: PersonaGroupUpdate[] = [];
  for (const persona of personas) {
    const currentNormalized = normalizePersonaGroupName(persona.groupName);
    const currentKey = currentNormalized ? currentNormalized.toLowerCase() : null;

    if (selectedSet.has(persona.id)) {
      if (currentNormalized !== normalizedTarget) {
        updates.push({ id: persona.id, groupName: normalizedTarget });
      }
      continue;
    }

    if (
      mode === 'sync_members' &&
      compareOriginalKey !== null &&
      currentKey === compareOriginalKey
    ) {
      updates.push({ id: persona.id, groupName: null });
    }
  }
  return updates;
}

/**
 * Computes `{ id, groupName }` updates to rename a group case-insensitively across all matching personas.
 * Passing an empty/null `nextGroupName` returns an empty list (use `computeUngroupAllUpdates` to clear).
 */
export function computeGroupRenameUpdates(
  personas: readonly Pick<Persona, 'id' | 'groupName'>[],
  currentGroupName: string,
  nextGroupName: string | null
): PersonaGroupUpdate[] {
  const normalizedCurrent = normalizePersonaGroupName(currentGroupName);
  const normalizedNext = normalizePersonaGroupName(nextGroupName);
  if (!normalizedCurrent || !normalizedNext) return [];

  const currentKey = normalizedCurrent.toLowerCase();
  const updates: PersonaGroupUpdate[] = [];
  for (const persona of personas) {
    const personaGroup = normalizePersonaGroupName(persona.groupName);
    if (!personaGroup || personaGroup.toLowerCase() !== currentKey) continue;
    if (personaGroup !== normalizedNext) {
      updates.push({ id: persona.id, groupName: normalizedNext });
    }
  }
  return updates;
}

/**
 * Computes `{ id, groupName: null }` updates to ungroup every persona in the given group.
 * Never deletes any persona and never touches `isLocked`.
 */
export function computeUngroupAllUpdates(
  personas: readonly Pick<Persona, 'id' | 'groupName'>[],
  groupName: string
): PersonaGroupUpdate[] {
  const normalizedTarget = normalizePersonaGroupName(groupName);
  if (!normalizedTarget) return [];
  const targetKey = normalizedTarget.toLowerCase();

  const updates: PersonaGroupUpdate[] = [];
  for (const persona of personas) {
    const personaGroup = normalizePersonaGroupName(persona.groupName);
    if (personaGroup && personaGroup.toLowerCase() === targetKey) {
      updates.push({ id: persona.id, groupName: null });
    }
  }
  return updates;
}

/**
 * Applies a batch of `{ id, groupName }` updates to the persona store
 * while strictly preserving `isLocked` and every other field on all personas.
 */
export function applyGroupUpdatesToStore(
  state: PersonaStoreState,
  updates: readonly PersonaGroupUpdate[]
): PersonaStoreState {
  if (updates.length === 0) return state;
  let nextState = state;
  for (const update of updates) {
    nextState = updatePersonaInStore(nextState, update.id, {
      groupName: update.groupName,
    });
  }
  return nextState;
}

/**
 * Clamps a floating context menu's top-left coordinates within the viewport
 * so it never clips off the bottom, top, left, or right edges.
 */
export function clampContextMenuPosition(params: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { left: number; top: number } {
  const margin = params.margin ?? 8;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.menuHeight - margin);
  return {
    left: Math.min(Math.max(margin, params.x), maxLeft),
    top: Math.min(Math.max(margin, params.y), maxTop),
  };
}
