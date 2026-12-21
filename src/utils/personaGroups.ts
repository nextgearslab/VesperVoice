import { sortPersonasForSidebar } from './personaSorting.ts';
import {
  normalizePersonaGroupName,
  STARTER_PERSONA_GROUPS,
} from './personaStorage.ts';
import type { Persona } from './personaStorage.ts';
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
}

export interface SidebarSectionsResult<T extends Persona = Persona> {
  /** True when at least one persona in the full list has a `groupName`. */
  hasAnyGroups: boolean;
  /** The currently active voice-call persona (kept at top untouched when groups are active). */
  activeCallPersona: T | null;
  /** Grouped sections (populated when `hasAnyGroups` is true). */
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
 * - Otherwise keeps the active call persona at top untouched, puts `Pinned` first,
 *   buckets named groups case-insensitively alphabetically, and puts `Ungrouped` last.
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
      activeCallPersona: null,
      sections: [],
      flatPersonas: sorted,
    };
  }

  let activeCallPersona: T | null = null;
  const remaining: T[] = [];

  for (const persona of sorted) {
    const isLive =
      Boolean(options.isCallActive) &&
      Boolean(options.callPersonaId) &&
      persona.id === options.callPersonaId;
    if (isLive && !activeCallPersona) {
      activeCallPersona = persona;
    } else {
      remaining.push(persona);
    }
  }

  const pinnedList: T[] = [];
  const ungroupedList: T[] = [];
  const groupBuckets = new Map<string, { key: string; label: string; personas: T[] }>();

  for (const persona of remaining) {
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
  if (pinnedList.length > 0) {
    sections.push({
      key: PINNED_SECTION_KEY,
      label: 'Pinned',
      kind: 'pinned',
      personas: pinnedList,
    });
  }
  for (const group of sortedGroups) {
    sections.push({
      key: group.key,
      label: group.label,
      kind: 'group',
      personas: group.personas,
    });
  }
  if (ungroupedList.length > 0) {
    sections.push({
      key: UNGROUPED_SECTION_KEY,
      label: 'Ungrouped',
      kind: 'ungrouped',
      personas: ungroupedList,
    });
  }

  return {
    hasAnyGroups: true,
    activeCallPersona,
    sections,
    flatPersonas: sorted,
  };
}
