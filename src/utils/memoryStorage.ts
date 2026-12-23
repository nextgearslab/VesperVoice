import {
  createDefaultPersonaMemory,
  createEmptyAboutYouProfile,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
  normalizeCallSummaryEntry,
  resolveMemoryItems,
  sanitizeAboutYouProfile,
  sanitizeMemoryText,
  serializeMemoryItemsToContent,
} from './memoryHelpers.ts';
import type {
  CallSummaryEntry,
  GlobalMemoryState,
  PersonaMemoryBundle,
  PersonaMemoryState,
} from './memoryHelpers.ts';
import {
  MAX_MEMORY_SNAPSHOTS,
  pruneMemorySnapshots,
  sanitizeMemorySnapshot,
} from './memoryHistory.ts';
import type { PersonaMemorySnapshot } from './memoryHistory.ts';
import type { StorageLike } from './settingsStorage.ts';
import {
  createEmptyTodayArcState,
  sanitizeTodayArcState,
} from './todayArc.ts';
import type { PersonaTodayArcState } from './todayArc.ts';

export const MEMORY_STORAGE_KEY = 'vesper_memory_state_v1';
const MAX_STORED_SUMMARIES_PER_PERSONA = 50;

export interface LocalPersonaMemoryBundle extends PersonaMemoryBundle {
  snapshots?: PersonaMemorySnapshot[];
  todayArc?: PersonaTodayArcState;
}

export interface LocalMemoryStoreState {
  global: GlobalMemoryState;
  byPersona: Record<string, LocalPersonaMemoryBundle>;
}

function getTargetStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

function createEmptyMemoryStore(): LocalMemoryStoreState {
  return {
    global: { content: '', profile: createEmptyAboutYouProfile(), updatedAt: null },
    byPersona: {},
  };
}

function sanitizeSummary(raw: unknown, fallbackPersonaId: string): CallSummaryEntry | null {
  return normalizeCallSummaryEntry(raw, fallbackPersonaId);
}

export function loadLocalMemoryStore(storage?: StorageLike | null): LocalMemoryStoreState {
  const target = getTargetStorage(storage);
  if (!target) return createEmptyMemoryStore();
  try {
    const raw = target.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return createEmptyMemoryStore();
    const parsed = JSON.parse(raw) as Partial<LocalMemoryStoreState>;
    const globalObj =
      parsed.global && typeof parsed.global === 'object' ? parsed.global : { content: '', updatedAt: null };
    const globalState: GlobalMemoryState = {
      content: sanitizeMemoryText(globalObj.content, MAX_GLOBAL_MEMORY_CHARS),
      profile: sanitizeAboutYouProfile(globalObj.profile),
      updatedAt:
        typeof globalObj.updatedAt === 'string' && Number.isFinite(Date.parse(globalObj.updatedAt))
          ? globalObj.updatedAt
          : null,
    };

    const byPersona: Record<string, LocalPersonaMemoryBundle> = {};
    if (parsed.byPersona && typeof parsed.byPersona === 'object' && !Array.isArray(parsed.byPersona)) {
      for (const [personaId, rawBundle] of Object.entries(parsed.byPersona)) {
        if (!personaId || !rawBundle || typeof rawBundle !== 'object') continue;
        const bundle = rawBundle as Partial<LocalPersonaMemoryBundle>;
        const memObj = bundle.memory && typeof bundle.memory === 'object' ? bundle.memory : undefined;
        const updatedAt =
          typeof memObj?.updatedAt === 'string' && Number.isFinite(Date.parse(memObj.updatedAt))
            ? memObj.updatedAt
            : null;
        const rawContent = sanitizeMemoryText(memObj?.content, MAX_PERSONA_MEMORY_CHARS);
        const resolvedItems = resolveMemoryItems(memObj?.items, rawContent, updatedAt);
        const syncedContent =
          resolvedItems.length > 0
            ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
            : rawContent;
        const memory: PersonaMemoryState = {
          personaId,
          content: syncedContent,
          items: resolvedItems,
          memoryEnabled: typeof memObj?.memoryEnabled === 'boolean' ? memObj.memoryEnabled : true,
          autoUpdate: typeof memObj?.autoUpdate === 'boolean' ? memObj.autoUpdate : true,
          useGlobalMemory:
            typeof memObj?.useGlobalMemory === 'boolean' ? memObj.useGlobalMemory : true,
          injectRecaps: typeof memObj?.injectRecaps === 'boolean' ? memObj.injectRecaps : false,
          updatedAt,
        };
        const summaries = Array.isArray(bundle.summaries)
          ? bundle.summaries
              .map((s) => sanitizeSummary(s, personaId))
              .filter((s): s is CallSummaryEntry => s !== null)
              .slice(0, MAX_STORED_SUMMARIES_PER_PERSONA)
          : [];
        const snapshots = Array.isArray(bundle.snapshots)
          ? pruneMemorySnapshots(
              bundle.snapshots
                .map((s) => sanitizeMemorySnapshot(s, personaId))
                .filter((s): s is PersonaMemorySnapshot => s !== null),
              MAX_MEMORY_SNAPSHOTS
            )
          : [];
        const todayArc = bundle.todayArc
          ? sanitizeTodayArcState(bundle.todayArc, personaId)
          : createEmptyTodayArcState(personaId);
        byPersona[personaId] = {
          memory,
          summaries,
          todayArc,
          ...(snapshots.length > 0 ? { snapshots } : {}),
        };
      }
    }

    return { global: globalState, byPersona };
  } catch {
    return createEmptyMemoryStore();
  }
}

export function saveLocalMemoryStore(
  state: LocalMemoryStoreState,
  storage?: StorageLike | null
): LocalMemoryStoreState {
  const target = getTargetStorage(storage);
  if (target) {
    try {
      target.setItem(MEMORY_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return state;
}

export function getPersonaMemoryBundle(
  state: LocalMemoryStoreState,
  personaId: string
): LocalPersonaMemoryBundle {
  const existing = state.byPersona[personaId];
  if (existing) {
    return existing.todayArc
      ? existing
      : { ...existing, todayArc: createEmptyTodayArcState(personaId) };
  }
  return {
    memory: createDefaultPersonaMemory(personaId),
    summaries: [],
    snapshots: [],
    todayArc: createEmptyTodayArcState(personaId),
  };
}

/**
 * Pure helper for Full Reset: clears a single persona's accumulated memory notes,
 * call recaps, and memory history snapshots while preserving its toggle preferences
 * (`autoUpdate`, `useGlobalMemory`), all other personas' memories, and `global` memory.
 */
export function resetPersonaMemoryInStore(
  state: LocalMemoryStoreState,
  personaId: string
): LocalMemoryStoreState {
  if (!personaId) return state;
  const existing = state.byPersona[personaId];
  const baseMemory = existing?.memory ?? createDefaultPersonaMemory(personaId);
  return {
    ...state,
    byPersona: {
      ...state.byPersona,
      [personaId]: {
        memory: {
          ...baseMemory,
          personaId,
          content: '',
          items: [],
          updatedAt: null,
        },
        summaries: [],
        snapshots: [],
        todayArc: createEmptyTodayArcState(personaId),
      },
    },
  };
}
