import {
  createDefaultPersonaMemory,
  createEmptyAboutYouProfile,
  MAX_CALL_SUMMARY_CHARS,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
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

export const MEMORY_STORAGE_KEY = 'vesper_memory_state_v1';
const MAX_STORED_SUMMARIES_PER_PERSONA = 50;

export interface LocalPersonaMemoryBundle extends PersonaMemoryBundle {
  snapshots?: PersonaMemorySnapshot[];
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
  const summary = sanitizeMemoryText(obj.summary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' ');
  if (!id || !summary) return null;
  const createdAt =
    typeof obj.createdAt === 'string' && Number.isFinite(Date.parse(obj.createdAt))
      ? obj.createdAt
      : new Date().toISOString();
  return {
    id,
    personaId:
      typeof obj.personaId === 'string' && obj.personaId.trim()
        ? obj.personaId.trim()
        : fallbackPersonaId,
    mode: obj.mode === 'duplex' ? 'duplex' : 'live',
    summary,
    durationSeconds:
      typeof obj.durationSeconds === 'number' && Number.isFinite(obj.durationSeconds)
        ? Math.max(0, Math.floor(obj.durationSeconds))
        : 0,
    messageCount:
      typeof obj.messageCount === 'number' && Number.isFinite(obj.messageCount)
        ? Math.max(0, Math.floor(obj.messageCount))
        : 0,
    createdAt,
  };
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
        byPersona[personaId] = {
          memory,
          summaries,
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
  return (
    state.byPersona[personaId] ?? {
      memory: createDefaultPersonaMemory(personaId),
      summaries: [],
      snapshots: [],
    }
  );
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
      },
    },
  };
}
