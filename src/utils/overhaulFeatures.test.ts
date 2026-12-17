import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMemoryConsolidationSystemInstruction,
  buildMemoryConsolidationUserPrompt,
} from '../server/memoryEngine.ts';
import {
  addMemoryBulletItem,
  buildCurrentLocalDateTimeLine,
  calculateAgeFromBirthday,
  composeSystemInstructionWithMemory,
  createDefaultPersonaMemory,
  dedupeMemoryBulletItems,
  ensureCurrentLocalDateTimeInInstruction,
  ensurePersonaNameInInstruction,
  formatBirthdayFact,
  formatCurrentLocalDateTime,
  formatMemoryInjectionLog,
  parseBirthdayInput,
  parseMemoryBulletItems,
  removeMemoryBulletItem,
  rewritePersonaNameInMemoryText,
  serializeMemoryBulletItems,
  shouldRunPostCallConsolidation,
  syncAboutYouToGlobalMemory,
  systemInstructionMentionsPersonaName,
} from './memoryHelpers.ts';
import { PERSONA_LIBRARY_TEMPLATES } from '../constants/personaTemplates.ts';
import {
  buildPersonaDraftFromTemplate,
  createTemplateInputFromPersona,
  deleteCustomTemplateFromList,
  loadLocalCustomTemplates,
  sanitizeCustomTemplateInput,
  saveLocalCustomTemplates,
  upsertCustomTemplateInList,
} from './personaTemplateStorage.ts';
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
          memoryEnabled: false,
          autoUpdate: false,
          useGlobalMemory: false,
          injectRecaps: true,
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
          memoryEnabled: true,
          autoUpdate: true,
          useGlobalMemory: true,
          injectRecaps: false,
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
  assert.equal(reset.byPersona['persona-a'].memory.memoryEnabled, false);
  assert.equal(reset.byPersona['persona-a'].memory.autoUpdate, false);
  assert.equal(reset.byPersona['persona-a'].memory.useGlobalMemory, false);
  assert.equal(reset.byPersona['persona-a'].memory.injectRecaps, true);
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
  assert.equal(reloaded.byPersona['persona-a'].memory.memoryEnabled, false);
  assert.equal(reloaded.byPersona['persona-a'].memory.autoUpdate, false);
  assert.equal(reloaded.byPersona['persona-a'].memory.useGlobalMemory, false);
  assert.equal(reloaded.byPersona['persona-a'].memory.injectRecaps, true);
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

  // Blocked if master memoryEnabled toggle is OFF
  assert.equal(
    shouldRunPostCallConsolidation({
      hadConnected: true,
      memoryEnabled: false,
      suppressedByReset: false,
      resetGenerationAtStart: 0,
      currentResetGeneration: 0,
    }),
    false
  );
});

test('persona name self-awareness injects identity once when missing and avoids duplicates', () => {
  const genericBase =
    'Role & Identity:\nYou are a real person — a sharp, quick-witted friend hanging out on Discord.';
  const injected = ensurePersonaNameInInstruction(genericBase, 'Maya');
  assert.ok(injected.startsWith('Your name is "Maya".\n\nRole & Identity:'));
  // Idempotent: calling again must NOT duplicate
  assert.equal(ensurePersonaNameInInstruction(injected, 'Maya'), injected);

  // Already explicitly stating the name in custom prompt does not duplicate
  const explicitYouAre = 'You are Maya, a sharp friend on voice chat.';
  assert.equal(systemInstructionMentionsPersonaName(explicitYouAre, 'Maya'), true);
  assert.equal(ensurePersonaNameInInstruction(explicitYouAre, 'Maya'), explicitYouAre);

  const explicitHeader = 'Name: Marcus\nYou love debugging shaders.';
  assert.equal(systemInstructionMentionsPersonaName(explicitHeader, 'Marcus'), true);
  assert.equal(ensurePersonaNameInInstruction(explicitHeader, 'Marcus'), explicitHeader);

  // Ordinary word collision ("max" in prose) must still inject identity for persona named "Max"
  const wordCollision = 'You are a friend. Keep replies to max 2 sentences.';
  assert.equal(systemInstructionMentionsPersonaName(wordCollision, 'Max'), false);
  assert.ok(ensurePersonaNameInInstruction(wordCollision, 'Max').startsWith('Your name is "Max".'));

  // Works inside composeSystemInstructionWithMemory even with zero memory
  const composed = composeSystemInstructionWithMemory({
    baseInstruction: genericBase,
    personaName: 'Maya',
    memoryEnabled: true,
    personaMemory: '',
    globalMemory: '',
  });
  assert.ok(composed.startsWith('Your name is "Maya".\n\nRole & Identity:'));
  assert.ok(!composed.includes('[LIVING MEMORY'));
});

test('memoryEnabled: false skips all memory, About You profile, and recap injection while keeping persona identity', () => {
  const defaults = createDefaultPersonaMemory('p-maya');
  assert.equal(defaults.memoryEnabled, true);
  assert.equal(defaults.injectRecaps, false);

  const composedOff = composeSystemInstructionWithMemory({
    baseInstruction: 'You are a quick-witted friend.',
    personaName: 'Maya',
    memoryEnabled: false,
    personaMemory: '- Builds Vesper Voice',
    globalMemory: '- Uses Galaxy S25 Ultra',
    aboutYouProfile: {
      name: 'Alex',
      birthdayOrAge: '28',
      gender: 'Male',
      location: 'Toronto',
      syncToGlobalMemory: true,
    },
    useGlobalMemory: true,
    injectRecaps: true,
    recentSummaries: [{ summary: 'Debugged audio pipeline.', createdAt: '2026-12-17T12:00:00.000Z' }],
  });

  assert.equal(composedOff, 'Your name is "Maya".\n\nYou are a quick-witted friend.');
  assert.ok(!composedOff.includes('Vesper Voice'));
  assert.ok(!composedOff.includes('Alex'));
  assert.ok(!composedOff.includes('Galaxy S25 Ultra'));
  assert.ok(!composedOff.includes('Debugged audio pipeline'));

  assert.equal(
    formatMemoryInjectionLog({
      memoryEnabled: false,
      personaMemory: '- Builds Vesper Voice',
      globalMemory: '- Lives in Toronto',
      injectRecaps: true,
      recapCount: 3,
    }),
    null
  );
});

test('injectRecaps defaults off (history-only) and only injects recaps when explicitly enabled', () => {
  const recaps = [
    { summary: 'Talked through audio routing.', createdAt: '2026-12-16T18:00:00.000Z' },
    { summary: 'Planned UI polish.', createdAt: '2026-12-17T18:00:00.000Z' },
  ];

  // Default / false: recaps stay out of prompt while durable persona memory stays in
  const withoutRecaps = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    memoryEnabled: true,
    personaMemory: '- Prefers dark mode UI',
    injectRecaps: false,
    recentSummaries: recaps,
  });
  assert.ok(withoutRecaps.includes('Prefers dark mode UI'));
  assert.ok(!withoutRecaps.includes('Recent call recaps:'));
  assert.ok(!withoutRecaps.includes('Talked through audio routing'));

  // Omitting injectRecaps also defaults to off
  const omittedRecaps = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    personaMemory: '- Prefers dark mode UI',
    recentSummaries: recaps,
  });
  assert.ok(!omittedRecaps.includes('Recent call recaps:'));

  // Turning injectRecaps ON includes recaps cleanly
  const withRecaps = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    memoryEnabled: true,
    personaMemory: '- Prefers dark mode UI',
    injectRecaps: true,
    recentSummaries: recaps,
  });
  assert.ok(withRecaps.includes('Recent call recaps:'));
  assert.ok(withRecaps.includes('[2026-12-16] Talked through audio routing.'));
  assert.ok(withRecaps.includes('[2026-12-17] Planned UI polish.'));

  // Activity log counts 0 recaps when injectRecaps is false
  assert.equal(
    formatMemoryInjectionLog({
      memoryEnabled: true,
      personaMemory: 'Prefers dark mode',
      globalMemory: '',
      injectRecaps: false,
      recapCount: 4,
    }),
    'Living Memory injected (Persona: 3w · Global: 0w · 0 recaps)'
  );
});

test('About You profile syncs missing structured facts to Global Memory without duplicates and deduplicates prompt injection', () => {
  const profile = {
    name: 'Alex',
    birthdayOrAge: 'Oct 12',
    gender: 'Non-binary',
    location: 'Toronto, EST',
    syncToGlobalMemory: true,
  };

  // Existing global memory already mentions location and name in different phrasing
  const existingGlobal = '- User lives in Toronto, EST\n- Name: Alex\n- Uses Galaxy S25 Ultra';
  const synced = syncAboutYouToGlobalMemory(existingGlobal, profile);

  // Only Birthday and Gender were missing
  assert.deepEqual(synced.addedItems, ['Birthday: Oct 12', 'Gender: Non-binary']);
  const items = parseMemoryBulletItems(synced.content);
  assert.deepEqual(items, [
    'User lives in Toronto, EST',
    'Name: Alex',
    'Uses Galaxy S25 Ultra',
    'Birthday: Oct 12',
    'Gender: Non-binary',
  ]);

  // Running sync again adds zero duplicates
  const syncedAgain = syncAboutYouToGlobalMemory(synced.content, profile);
  assert.deepEqual(syncedAgain.addedItems, []);
  assert.equal(syncedAgain.content, synced.content);

  // Prompt composition includes About You facts without duplicating items already in Global Memory
  const composed = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    memoryEnabled: true,
    useGlobalMemory: true,
    globalMemory: synced.content,
    aboutYouProfile: profile,
  });
  const nameMatches = composed.match(/Name: Alex/g) ?? [];
  assert.equal(nameMatches.length, 1);

  // Local storage round-trip persists About You profile cleanly
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  saveLocalMemoryStore(
    {
      global: { content: synced.content, profile, updatedAt: '2026-12-17T12:00:00.000Z' },
      byPersona: {},
    },
    storage
  );
  const loaded = loadLocalMemoryStore(storage);
  assert.deepEqual(loaded.global.profile, profile);
});

test('bullet item parsing, adding, and 1-click pruning stay backwards-compatible with legacy text', () => {
  // Parses mixed bullets, numbered items, and plain legacy paragraphs cleanly
  const legacyRaw =
    'Lives in Toronto and prefers dark mode.\n\n- Uses Windows PC\n* Plays indie roguelikes\n• 3. Drinks espresso';
  const parsed = parseMemoryBulletItems(legacyRaw);
  assert.deepEqual(parsed, [
    'Lives in Toronto and prefers dark mode.',
    'Uses Windows PC',
    'Plays indie roguelikes',
    'Drinks espresso',
  ]);

  // Serialize produces canonical "- " lines
  const canonical = serializeMemoryBulletItems(parsed);
  assert.equal(
    canonical,
    '- Lives in Toronto and prefers dark mode.\n- Uses Windows PC\n- Plays indie roguelikes\n- Drinks espresso'
  );

  // Adding a new item appends it; adding a case-insensitive duplicate is ignored
  const added = addMemoryBulletItem(canonical, '-  Builds Vesper Voice  ');
  assert.equal(added.added, true);
  assert.equal(added.duplicate, false);
  assert.equal(parseMemoryBulletItems(added.content).length, 5);

  const dup = addMemoryBulletItem(added.content, 'builds vesper voice.');
  assert.equal(dup.added, false);
  assert.equal(dup.duplicate, true);
  assert.equal(parseMemoryBulletItems(dup.content).length, 5);

  // 1-click pruning removes only the target index
  const pruned = removeMemoryBulletItem(added.content, 1);
  assert.deepEqual(parseMemoryBulletItems(pruned), [
    'Lives in Toronto and prefers dark mode.',
    'Plays indie roguelikes',
    'Drinks espresso',
    'Builds Vesper Voice',
  ]);

  // Pruning the last remaining item returns empty string
  assert.equal(removeMemoryBulletItem('- Single fact', 0), '');
});

test('memory distiller prompt separates durable persona bullets from 1-sentence recaps and uses neutral AI transcript labels', () => {
  const sys = buildMemoryConsolidationSystemInstruction('Maya');
  assert.match(sys, /durable "- " bullet facts/i);
  assert.match(sys, /1-sentence chronological recap/i);
  assert.match(sys, /N2/);
  assert.match(sys, /NEVER copy or duplicate the "callSummary" sentence/i);

  const userPrompt = buildMemoryConsolidationUserPrompt({
    personaName: 'Maya',
    existingGlobalMemory: '',
    existingPersonaMemory: '',
    transcript: [
      { speaker: 'user', text: 'Hey, I switched to Tailwind v4.' },
      { speaker: 'model', text: 'Nice, how is it feeling?' },
    ],
  });
  assert.ok(userPrompt.includes('User: Hey, I switched to Tailwind v4.'));
  assert.ok(userPrompt.includes('AI: Nice, how is it feeling?'));
  assert.ok(!userPrompt.includes('Maya:'));
});

test('Start Call local date & time injection formats accurately, stays idempotent, and applies even when memory is OFF', () => {
  // 2026-12-17T18:15:00Z === Thursday, December 17, 2026, 1:15 PM EST (America/New_York)
  const sampleDate = new Date('2026-12-17T18:15:00.000Z');
  const formatted = formatCurrentLocalDateTime(sampleDate, 'America/New_York');
  assert.equal(formatted, 'Thursday, December 17, 2026, 1:15 PM EST');
  assert.equal(
    buildCurrentLocalDateTimeLine(sampleDate, 'America/New_York'),
    'Current local date & time: Thursday, December 17, 2026, 1:15 PM EST.'
  );

  // Injects directly below persona identity for both memory ON and memory OFF
  const composedWithMemoryOff = composeSystemInstructionWithMemory({
    baseInstruction: 'You are a sharp late-night buddy.',
    personaName: 'Maya',
    now: sampleDate,
    timeZone: 'America/New_York',
    memoryEnabled: false,
    personaMemory: '- Should not be injected',
  });
  assert.equal(
    composedWithMemoryOff,
    'Your name is "Maya".\nCurrent local date & time: Thursday, December 17, 2026, 1:15 PM EST.\n\nYou are a sharp late-night buddy.'
  );

  // Re-running with a later timestamp replaces the existing timestamp line instead of duplicating it
  const laterDate = new Date('2026-12-17T19:45:00.000Z');
  const refreshed = ensureCurrentLocalDateTimeInInstruction(
    composedWithMemoryOff,
    laterDate,
    'America/New_York'
  );
  assert.equal((refreshed.match(/Current local date & time:/g) ?? []).length, 1);
  assert.ok(refreshed.includes('Thursday, December 17, 2026, 2:45 PM EST.'));

  // When persona name is already in base prompt, time line prepends cleanly at top
  const explicitPrompt = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya, a warm friend.',
    personaName: 'Maya',
    now: sampleDate,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    personaMemory: '- Plays indie roguelikes',
  });
  assert.ok(
    explicitPrompt.startsWith(
      'Current local date & time: Thursday, December 17, 2026, 1:15 PM EST.\n\nYou are Maya, a warm friend.'
    )
  );
  assert.ok(explicitPrompt.includes('Plays indie roguelikes'));
});

test('birthday parsing, auto-calculated age, backwards compatibility, and in-place Global Memory dedupe', () => {
  const refDate = new Date('2026-12-17T18:15:00.000Z'); // Dec 17, 2026 EST

  // ISO YYYY-MM-DD with birth year
  const isoParsed = parseBirthdayInput('1999-01-01');
  assert.deepEqual(isoParsed, {
    month: 1,
    day: 1,
    year: 1999,
    isoDate: '1999-01-01',
    formattedDate: 'Jan 1, 1999',
  });
  assert.equal(calculateAgeFromBirthday(isoParsed, refDate, 'America/New_York'), 27);
  assert.equal(
    formatBirthdayFact('1999-01-01', refDate, 'America/New_York')?.bullet,
    'Birthday: Jan 1, 1999 (Age: 27)'
  );

  // Birthday later in the same calendar year has not occurred yet
  assert.equal(
    formatBirthdayFact('Dec 25, 1999', refDate, 'America/New_York')?.bullet,
    'Birthday: Dec 25, 1999 (Age: 26)'
  );
  // Birthday on exact same day increments age
  assert.equal(
    formatBirthdayFact('Dec 17, 1999', refDate, 'America/New_York')?.bullet,
    'Birthday: Dec 17, 1999 (Age: 27)'
  );

  // Optional birth year (month + day only) omits age cleanly
  const noYear = parseBirthdayInput('Oct 12');
  assert.equal(noYear?.year, null);
  assert.equal(noYear?.formattedDate, 'Oct 12');
  assert.equal(formatBirthdayFact('Oct 12', refDate, 'America/New_York')?.bullet, 'Birthday: Oct 12');
  assert.equal(formatBirthdayFact('Feb 29', refDate, 'America/New_York')?.bullet, 'Birthday: Feb 29');

  // Invalid calendar dates return null from parser
  assert.equal(parseBirthdayInput('2026-02-30'), null);
  assert.equal(parseBirthdayInput('Feb 30, 1999'), null);

  // Backwards compatibility with legacy saved values
  assert.equal(
    formatBirthdayFact('Jan 1 / 27', refDate, 'America/New_York')?.bullet,
    'Birthday: Jan 1 / 27'
  );
  assert.equal(formatBirthdayFact('28', refDate, 'America/New_York')?.bullet, 'Age: 28');

  // Updating stale Birthday / Age and deduplicating overlapping About You + Global Memory lines
  const staleGlobal = [
    '- Name: Noah',
    '- Birthday / Age: Jan 1 / 26',
    '- Birthday: Jan 1, 1999 (Age: 26)',
    '- Gender: Male',
    '- Location: Georgia, EST',
    '- location: georgia, est.',
    '- Uses Galaxy S25 Ultra',
  ].join('\n');

  const profile = {
    name: 'Noah',
    birthdayOrAge: '1999-01-01',
    gender: 'Male',
    location: 'Georgia, EST',
    syncToGlobalMemory: true,
  };

  const synced = syncAboutYouToGlobalMemory(staleGlobal, profile, refDate, 'America/New_York');
  assert.equal(synced.changed, true);
  assert.deepEqual(synced.addedItems, []);
  assert.deepEqual(synced.updatedItems, ['Birthday: Jan 1, 1999 (Age: 27)']);
  assert.deepEqual(parseMemoryBulletItems(synced.content), [
    'Name: Noah',
    'Birthday: Jan 1, 1999 (Age: 27)',
    'Gender: Male',
    'Location: Georgia, EST',
    'Uses Galaxy S25 Ultra',
  ]);

  // Prompt composition never injects duplicate About You facts or stale ages
  const composed = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    now: refDate,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: true,
    globalMemory: staleGlobal,
    aboutYouProfile: profile,
  });
  assert.equal((composed.match(/Name: Noah/g) ?? []).length, 1);
  assert.equal((composed.match(/Location: Georgia, EST/gi) ?? []).length, 1);
  assert.equal((composed.match(/Birthday/g) ?? []).length, 1);
  assert.ok(composed.includes('Birthday: Jan 1, 1999 (Age: 27)'));
  assert.ok(!composed.includes('Age: 26'));

  // Standalone dedupeMemoryBulletItems collapses case-insensitive duplicates
  assert.equal(
    dedupeMemoryBulletItems('- Lives in Georgia\n- lives in georgia.\n- Owns a cat'),
    '- Lives in Georgia\n- Owns a cat'
  );
});

test('custom persona template helpers sanitize, persist locally, edit, delete, and convert cleanly into PersonaDraftInput', () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  const validAvatarJpeg = `data:image/jpeg;base64,${'A'.repeat(120)}`;

  // Convert tuned persona -> custom template input
  const tplInput = createTemplateInputFromPersona(
    {
      name: 'Maya',
      avatarColor: '#8B5CF6',
      avatarIcon: 'sparkles',
      avatarImageUrl: validAvatarJpeg,
      voiceName: 'Aoede',
      mode: 'duplex',
      systemInstruction: 'You are Maya, quick-witted late-night co-pilot.',
    },
    {
      title: 'Late-Night Co-Pilot',
      tagline: 'Tuned Duplex 1 screen-share buddy',
    }
  );
  assert.equal(tplInput.title, 'Late-Night Co-Pilot');
  assert.equal(tplInput.defaultName, 'Maya');
  assert.equal(tplInput.mode, 'duplex');
  assert.equal(tplInput.avatarIcon, 'sparkles');

  // Create + persist + reload
  const first = upsertCustomTemplateInList([], tplInput);
  assert.equal(first.templates.length, 1);
  assert.equal(first.saved.isCustom, true);
  saveLocalCustomTemplates(first.templates, storage);
  const reloaded = loadLocalCustomTemplates(storage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].title, 'Late-Night Co-Pilot');
  assert.equal(reloaded[0].mode, 'duplex');
  assert.equal(reloaded[0].avatarIcon, 'sparkles');

  // Edit existing custom template preserves ID & createdAt while updating fields
  const edited = upsertCustomTemplateInList(
    reloaded,
    {
      ...tplInput,
      title: 'Late-Night Co-Pilot v2',
      voiceName: 'Gacrux',
      mode: 'live',
    },
    reloaded[0].id
  );
  assert.equal(edited.templates.length, 1);
  assert.equal(edited.saved.id, reloaded[0].id);
  assert.equal(edited.saved.title, 'Late-Night Co-Pilot v2');
  assert.equal(edited.saved.voiceName, 'Gacrux');
  assert.equal(edited.saved.mode, 'live');

  // Custom template -> PersonaDraftInput preserves avatarIcon, avatarImageUrl, and saved mode
  const fromCustom = buildPersonaDraftFromTemplate(edited.saved, 'duplex');
  assert.equal(fromCustom.name, 'Maya');
  assert.equal(fromCustom.voiceName, 'Gacrux');
  assert.equal(fromCustom.mode, 'live');
  assert.equal(fromCustom.avatarIcon, 'sparkles');
  assert.equal(fromCustom.avatarImageUrl, validAvatarJpeg);

  // Built-in starter template -> PersonaDraftInput respects caller's selected fallback mode
  const fromStarter = buildPersonaDraftFromTemplate(PERSONA_LIBRARY_TEMPLATES[0], 'duplex');
  assert.equal(fromStarter.name, PERSONA_LIBRARY_TEMPLATES[0].defaultName);
  assert.equal(fromStarter.mode, 'duplex');
  assert.equal(fromStarter.avatarIcon, null);

  // Rejects blank title/name and sanitizes XSS SVG avatar URLs
  assert.equal(sanitizeCustomTemplateInput({ title: '   ', defaultName: '' }), null);
  const sanitizedSvg = sanitizeCustomTemplateInput({
    title: 'Safe Template',
    avatarImageUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    voiceName: 'InvalidVoice',
  });
  assert.ok(sanitizedSvg);
  assert.equal(sanitizedSvg.avatarImageUrl, undefined);
  assert.equal(sanitizedSvg.voiceName, 'Aoede');

  // Delete removes target cleanly
  const afterDelete = deleteCustomTemplateFromList(edited.templates, edited.saved.id);
  assert.deepEqual(afterDelete, []);
});


