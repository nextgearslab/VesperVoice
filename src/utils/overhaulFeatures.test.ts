import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMemoryConsolidationSystemInstruction } from '../server/memoryEngine.ts';
import {
  formatMemoryInjectionLog,
  rewritePersonaNameInMemoryText,
  shouldRunPostCallConsolidation,
} from './memoryHelpers.ts';
import {
  loadLocalMemoryStore,
  resetPersonaMemoryInStore,
  saveLocalMemoryStore,
} from './memoryStorage.ts';
import type { LocalMemoryStoreState } from './memoryStorage.ts';
import {
  resolvePersonaCreatedAtMs,
  resolvePersonaRecencyMs,
  sortPersonasForSidebar,
} from './personaSorting.ts';
import {
  clearPersonaChatInStore,
  createPersonaInStore,
  duplicatePersonaInStore,
  updatePersonaInStore,
} from './personaStorage.ts';
import type { Persona, PersonaStoreState } from './personaStorage.ts';
import {
  computeElapsedSeconds,
  MAX_CLIENT_USAGE_SECONDS,
  nextUsageAction,
  USAGE_HEARTBEAT_MS,
} from './usageTracking.ts';

function makePersona(overrides: Partial<Persona> & { id: string; name: string }): Persona {
  return {
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Test prompt',
    captions: [],
    resumptionHandle: null,
    ...overrides,
  };
}

test('newly created persona sorts directly under Pinned and above older active chats', () => {
  const pinnedOld = makePersona({
    id: 'p-pinned',
    name: 'Pinned Friend',
    pinned: true,
    lastMessageAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-11-01T10:00:00.000Z',
  });
  const activeYesterday = makePersona({
    id: 'p-yesterday',
    name: 'Yesterday Chat',
    lastMessageAt: '2026-12-16T18:00:00.000Z',
    createdAt: '2026-11-15T10:00:00.000Z',
  });
  const activeLastWeek = makePersona({
    id: 'p-week',
    name: 'Last Week Chat',
    lastMessageAt: '2026-12-10T10:00:00.000Z',
    createdAt: '2026-11-10T10:00:00.000Z',
  });

  const initialStore: PersonaStoreState = {
    personas: [pinnedOld, activeYesterday, activeLastWeek],
    activePersonaId: activeYesterday.id,
  };

  const afterCreate = createPersonaInStore(initialStore, {
    name: 'Brand New',
    avatarColor: '#EB459E',
    voiceName: 'Puck',
    mode: 'live',
    systemInstruction: 'Fresh character',
  });

  const created = afterCreate.personas.find((p) => p.name === 'Brand New');
  assert.ok(created, 'created persona should exist');
  assert.ok(created.createdAt, 'created persona should have ISO createdAt');
  assert.ok(
    resolvePersonaCreatedAtMs(created) !== null,
    'createdAt should parse to valid epoch ms'
  );

  const sorted = sortPersonasForSidebar(afterCreate.personas);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['p-pinned', created.id, 'p-yesterday', 'p-week']
  );

  // Editing or pinning/unpinning never clears createdAt
  const afterEdit = updatePersonaInStore(afterCreate, created.id, {
    name: 'Brand New Edited',
    mode: 'duplex',
  });
  const edited = afterEdit.personas.find((p) => p.id === created.id);
  assert.equal(edited?.createdAt, created.createdAt);

  const afterPin = updatePersonaInStore(afterEdit, created.id, { pinned: true });
  const afterUnpin = updatePersonaInStore(afterPin, created.id, { pinned: false });
  assert.equal(
    afterUnpin.personas.find((p) => p.id === created.id)?.createdAt,
    created.createdAt
  );
  assert.deepEqual(
    sortPersonasForSidebar(afterUnpin.personas).map((p) => p.id),
    ['p-pinned', created.id, 'p-yesterday', 'p-week']
  );
});

test('duplicated persona receives a fresh createdAt and sorts under Pinned', () => {
  const older = makePersona({
    id: 'p-old',
    name: 'Original',
    lastMessageAt: '2026-12-10T10:00:00.000Z',
    createdAt: '2026-12-01T10:00:00.000Z',
  });
  const store: PersonaStoreState = {
    personas: [older],
    activePersonaId: older.id,
  };

  const next = duplicatePersonaInStore(store, older.id);
  const copy = next.personas.find((p) => p.id === next.activePersonaId);
  assert.ok(copy && copy.id !== older.id);
  assert.ok(copy.createdAt);
  assert.deepEqual(
    sortPersonasForSidebar(next.personas).map((p) => p.id),
    [copy.id, older.id]
  );
});

test('resolvePersonaRecencyMs uses Math.max(lastMessageAtMs, createdAtMs)', () => {
  const pCreatedNewer = makePersona({
    id: 'p1',
    name: 'P1',
    lastMessageAt: '2026-12-10T00:00:00.000Z',
    createdAt: '2026-12-15T00:00:00.000Z',
  });
  assert.equal(
    resolvePersonaRecencyMs(pCreatedNewer),
    Date.parse('2026-12-15T00:00:00.000Z')
  );

  const pMsgNewer = makePersona({
    id: 'p2',
    name: 'P2',
    lastMessageAt: '2026-12-16T00:00:00.000Z',
    createdAt: '2026-12-15T00:00:00.000Z',
  });
  assert.equal(
    resolvePersonaRecencyMs(pMsgNewer),
    Date.parse('2026-12-16T00:00:00.000Z')
  );

  const pNeither = makePersona({ id: 'p3', name: 'P3' });
  assert.equal(resolvePersonaRecencyMs(pNeither), null);
});

test('nextUsageAction starts once on connected and ignores reconnecting / rolling_over transitions', () => {
  assert.equal(USAGE_HEARTBEAT_MS, 20_000);

  // Idle or connecting without session -> none
  assert.equal(
    nextUsageAction({
      hasActiveSession: false,
      canTrack: true,
      isCallActive: false,
      status: 'idle',
    }),
    'none'
  );
  assert.equal(
    nextUsageAction({
      hasActiveSession: false,
      canTrack: true,
      isCallActive: true,
      status: 'connecting',
    }),
    'none'
  );

  // First connected transition -> start
  assert.equal(
    nextUsageAction({
      hasActiveSession: false,
      canTrack: true,
      isCallActive: true,
      status: 'connected',
    }),
    'start'
  );

  // While session is active, connected / reconnecting / rolling_over -> none (never end or double-start)
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: true,
      isCallActive: true,
      status: 'connected',
    }),
    'none'
  );
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: true,
      isCallActive: true,
      status: 'reconnecting',
    }),
    'none'
  );
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: true,
      isCallActive: true,
      status: 'rolling_over',
    }),
    'none'
  );

  // Call returns to idle -> end
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: true,
      isCallActive: false,
      status: 'idle',
    }),
    'end'
  );

  // Auth lost mid-call (logout) -> end active session
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: false,
      isCallActive: true,
      status: 'connected',
    }),
    'end'
  );

  // Unauthenticated -> never start
  assert.equal(
    nextUsageAction({
      hasActiveSession: false,
      canTrack: false,
      isCallActive: true,
      status: 'connected',
    }),
    'none'
  );
});

test('computeElapsedSeconds clamps negative, sub-second, normal, and huge durations safely', () => {
  const base = 1_700_000_000_000;
  assert.equal(computeElapsedSeconds(base, base), 0);
  assert.equal(computeElapsedSeconds(base, base - 5000), 0);
  assert.equal(computeElapsedSeconds(base, base + 250), 1);
  assert.equal(computeElapsedSeconds(base, base + 45_000), 45);
  assert.equal(
    computeElapsedSeconds(base, base + 999_999_000),
    MAX_CLIENT_USAGE_SECONDS
  );
  assert.equal(computeElapsedSeconds(Number.NaN, base), 0);
});

test('rewritePersonaNameInMemoryText safely updates word-boundary references without mangling partial words', () => {
  // Exact word boundary + possessive, while sparing N2O / BN2
  assert.equal(
    rewritePersonaNameInMemoryText(
      "User spiraled over code, leading N2 to suggest sleep. N2's advice helped, unlike N2O or BN2.",
      'N2',
      'Nova'
    ),
    "User spiraled over code, leading Nova to suggest sleep. Nova's advice helped, unlike N2O or BN2."
  );

  // Does not touch superstrings like Samuel or sample
  assert.equal(
    rewritePersonaNameInMemoryText(
      'Sam gave Samuel a sample project.',
      'Sam',
      'Alex'
    ),
    'Alex gave Samuel a sample project.'
  );

  // Handles regex metacharacters safely
  assert.equal(
    rewritePersonaNameInMemoryText('Talked with C++ about pointers.', 'C++', 'Rust'),
    'Talked with Rust about pointers.'
  );

  // Skips 1-character names to avoid corrupting prose ("a", "I")
  assert.equal(
    rewritePersonaNameInMemoryText('User built a voice app with a friend.', 'a', 'Kai'),
    'User built a voice app with a friend.'
  );

  // Lowercase name also catches sentence-start capitalized form
  assert.equal(
    rewritePersonaNameInMemoryText('Tester suggested breaks; user trusts tester.', 'tester', 'Vesper'),
    'Vesper suggested breaks; user trusts Vesper.'
  );

  // Identical names are a no-op
  assert.equal(
    rewritePersonaNameInMemoryText('Maya likes coffee.', 'Maya', 'Maya'),
    'Maya likes coffee.'
  );
});

test('memory distiller prompt emphasizes concrete durable facts and forbids hardcoding persona name', () => {
  const prompt = buildMemoryConsolidationSystemInstruction('N2');
  assert.match(prompt, /SPECIFIC, DURABLE facts/i);
  assert.match(prompt, /NEVER hardcode the persona's own name \("N2"\)/);
  assert.match(prompt, /NEVER hardcode "N2" in "callSummary"/);
});

test('formatMemoryInjectionLog formats word and recap counts cleanly and returns null when empty', () => {
  assert.equal(
    formatMemoryInjectionLog({ personaMemory: '', globalMemory: '', recapCount: 0 }),
    null
  );
  assert.equal(
    formatMemoryInjectionLog({
      personaMemory: 'Builds Vesper Voice in TypeScript',
      globalMemory: 'Lives in EST',
      useGlobalMemory: true,
      recapCount: 1,
    }),
    'Living Memory injected (Persona: 5w · Global: 3w · 1 recap)'
  );
  assert.equal(
    formatMemoryInjectionLog({
      personaMemory: 'Prefers concise answers',
      globalMemory: 'Should be excluded when toggled off',
      useGlobalMemory: false,
      recapCount: 3,
    }),
    'Living Memory injected (Persona: 3w · Global: 0w · 3 recaps)'
  );
});

test('resetPersonaMemoryInStore wipes target persona notes and summaries while preserving global memory, other personas, and toggles', () => {
  const initial: LocalMemoryStoreState = {
    global: {
      content: '- User lives in EST and uses Windows + Galaxy S25 Ultra',
      updatedAt: '2026-12-10T10:00:00.000Z',
    },
    byPersona: {
      'persona-a': {
        memory: {
          personaId: 'persona-a',
          content: '- Building Vesper Voice together',
          autoUpdate: false,
          useGlobalMemory: false,
          updatedAt: '2026-12-16T12:00:00.000Z',
        },
        summaries: [
          {
            id: 'sum-1',
            personaId: 'persona-a',
            mode: 'live',
            summary: 'Debugged WebSocket rollover.',
            durationSeconds: 420,
            messageCount: 18,
            createdAt: '2026-12-16T12:00:00.000Z',
          },
        ],
      },
      'persona-b': {
        memory: {
          personaId: 'persona-b',
          content: '- Loves sci-fi movies',
          autoUpdate: true,
          useGlobalMemory: true,
          updatedAt: '2026-12-15T12:00:00.000Z',
        },
        summaries: [
          {
            id: 'sum-b',
            personaId: 'persona-b',
            mode: 'duplex',
            summary: 'Talked about Dune.',
            durationSeconds: 300,
            messageCount: 10,
            createdAt: '2026-12-15T12:00:00.000Z',
          },
        ],
      },
    },
  };

  const reset = resetPersonaMemoryInStore(initial, 'persona-a');

  // Target persona's memory notes & recaps wiped, toggle preferences preserved
  assert.equal(reset.byPersona['persona-a'].memory.content, '');
  assert.equal(reset.byPersona['persona-a'].memory.updatedAt, null);
  assert.equal(reset.byPersona['persona-a'].memory.autoUpdate, false);
  assert.equal(reset.byPersona['persona-a'].memory.useGlobalMemory, false);
  assert.deepEqual(reset.byPersona['persona-a'].summaries, []);

  // Global memory untouched
  assert.deepEqual(reset.global, initial.global);

  // Other personas untouched
  assert.deepEqual(reset.byPersona['persona-b'], initial.byPersona['persona-b']);

  // Persists cleanly through local fallback storage
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  saveLocalMemoryStore(reset, storage);
  const reloaded = loadLocalMemoryStore(storage);
  assert.equal(reloaded.global.content, initial.global.content);
  assert.equal(reloaded.byPersona['persona-a'].memory.content, '');
  assert.equal(reloaded.byPersona['persona-a'].summaries.length, 0);
  assert.equal(reloaded.byPersona['persona-a'].memory.autoUpdate, false);
  assert.equal(reloaded.byPersona['persona-a'].memory.useGlobalMemory, false);
  assert.equal(reloaded.byPersona['persona-b'].summaries.length, 1);
});

test('clearPersonaChatInStore clears transcript, handle, and lastMessageAt while preserving systemInstruction', () => {
  const state: PersonaStoreState = {
    activePersonaId: 'p1',
    personas: [
      makePersona({
        id: 'p1',
        name: 'Vesper',
        systemInstruction: 'Custom witty prompt',
        resumptionHandle: 'handle-123',
        lastMessageAt: '2026-12-17T10:00:00.000Z',
        captions: [
          {
            id: 'c1',
            speaker: 'user',
            text: 'Hey there',
            timestamp: 1700000000000,
            isFinal: true,
          },
        ],
      }),
    ],
  };

  const cleared = clearPersonaChatInStore(state, 'p1');
  assert.deepEqual(cleared.personas[0].captions, []);
  assert.equal(cleared.personas[0].resumptionHandle, null);
  assert.equal(cleared.personas[0].lastMessageAt, null);
  assert.equal(cleared.personas[0].systemInstruction, 'Custom witty prompt');
});

test('shouldRunPostCallConsolidation blocks late distillation after Clear Chat or Full Reset', () => {
  assert.equal(
    shouldRunPostCallConsolidation({
      hadConnected: true,
      suppressedByReset: false,
      resetGenerationAtStart: 0,
      currentResetGeneration: 0,
    }),
    true
  );

  // Blocked if never connected
  assert.equal(
    shouldRunPostCallConsolidation({
      hadConnected: false,
      suppressedByReset: false,
      resetGenerationAtStart: 0,
      currentResetGeneration: 0,
    }),
    false
  );

  // Blocked if explicitly suppressed by Clear Chat / Full Reset during active call
  assert.equal(
    shouldRunPostCallConsolidation({
      hadConnected: true,
      suppressedByReset: true,
      resetGenerationAtStart: 0,
      currentResetGeneration: 0,
    }),
    false
  );

  // Blocked if reset generation incremented since call started
  assert.equal(
    shouldRunPostCallConsolidation({
      hadConnected: true,
      suppressedByReset: false,
      resetGenerationAtStart: 1,
      currentResetGeneration: 2,
    }),
    false
  );
});

