import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMemoryConsolidationSystemInstruction,
  buildMemoryConsolidationUserPrompt,
  MEMORY_CONSOLIDATION_RESPONSE_SCHEMA,
} from '../server/memoryEngine.ts';
import {
  addMemoryItem,
  countWords,
  enforcePersonaMemoryBudget,
  formatMemoryItemAgeForPrompt,
  formatMemoryItemDisplayMeta,
  MAX_PERSONA_MEMORY_WORDS,
  mergeConsolidatedMemoryItems,
  migratePlainTextToMemoryItems,
  parseMemoryConsolidationPayload,
  reconcileMemoryItemsWithRawText,
  removeMemoryItemById,
  resolveMemoryItems,
  rewritePersonaNameInMemoryItems,
  serializeMemoryItemsToContent,
  sortMemoryItemsForDisplay,
  togglePinMemoryItemById,
} from './memoryHelpers.ts';
import type { MemoryItem } from './memoryHelpers.ts';
import {
  loadLocalMemoryStore,
  MEMORY_STORAGE_KEY,
  resetPersonaMemoryInStore,
  saveLocalMemoryStore,
} from './memoryStorage.ts';

function createMemoryStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('legacy plain-text bullets lazily migrate with deterministic IDs, mentions=1, pinned=false, and updatedAt fallback', () => {
  const fallbackIso = '2026-12-10T15:30:00.000Z';
  const legacyContent = [
    '- Uses FL Studio for music production',
    '• Wears Gunnar blue light filtering glasses',
    '- uses fl studio for music production.', // duplicate (case + punctuation insensitive)
  ].join('\n');

  const first = migratePlainTextToMemoryItems(legacyContent, fallbackIso);
  const second = resolveMemoryItems([], legacyContent, fallbackIso);

  assert.equal(first.length, 2);
  assert.deepEqual(first, second);
  assert.match(first[0].id, /^m_[0-9a-f]{8}$/);
  assert.equal(first[0].text, 'Uses FL Studio for music production');
  assert.equal(first[0].createdAt, fallbackIso);
  assert.equal(first[0].lastReinforcedAt, fallbackIso);
  assert.equal(first[0].mentions, 1);
  assert.equal(first[0].pinned, false);

  assert.equal(first[1].text, 'Wears Gunnar blue light filtering glasses');
  assert.equal(first[1].mentions, 1);
  assert.equal(first[1].pinned, false);

  // When items_json is already populated, resolveMemoryItems keeps its rich metadata
  const richItems: MemoryItem[] = [
    {
      id: 'm_custom1',
      text: 'Uses FL Studio for music production',
      createdAt: '2026-11-01T12:00:00.000Z',
      lastReinforcedAt: '2026-12-15T12:00:00.000Z',
      mentions: 4,
      pinned: true,
    },
  ];
  const resolved = resolveMemoryItems(richItems, legacyContent, fallbackIso);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'm_custom1');
  assert.equal(resolved[0].mentions, 4);
  assert.equal(resolved[0].pinned, true);
});

test('pinned-item protection prevents deletion or rewriting by AI while allowing reinforcement bumps', () => {
  const createdIso = '2026-11-20T10:00:00.000Z';
  const nowIso = '2026-12-17T18:00:00.000Z';
  const existing: MemoryItem[] = [
    {
      id: 'm_pin_keep',
      text: 'Core lore: never give generic sleep policing advice',
      createdAt: createdIso,
      lastReinforcedAt: createdIso,
      mentions: 2,
      pinned: true,
    },
    {
      id: 'm_pin_reinforce',
      text: 'Builds Vesper Voice as a personal Discord AI workbench',
      createdAt: createdIso,
      lastReinforcedAt: createdIso,
      mentions: 3,
      pinned: true,
    },
    {
      id: 'm_unpinned_old',
      text: 'Tried a random sandwich once',
      createdAt: createdIso,
      lastReinforcedAt: createdIso,
      mentions: 1,
      pinned: false,
    },
  ];

  // LLM omits m_pin_keep, attempts to rewrite m_pin_reinforce (with reinforced: true), and drops m_unpinned_old
  const payload = JSON.stringify({
    personaMemoryItems: [
      {
        id: 'm_pin_reinforce',
        text: 'Works on some voice chat app',
        reinforced: true,
      },
      {
        id: null,
        text: 'Testing Armagetron bots like Eric and Tail Chaser',
        reinforced: false,
      },
    ],
    globalMemory: null,
    callSummary: 'Tested new memory metadata and Armagetron bot configs.',
  });

  const parsed = parseMemoryConsolidationPayload(payload, '- Lives in EST', {
    existingPersonaItems: existing,
    now: nowIso,
  });

  // Omitted pinned item was unconditionally re-injected unchanged
  const keptPin = parsed.personaItems.find((item) => item.id === 'm_pin_keep');
  assert.ok(keptPin, 'Omitted pinned item must be re-injected');
  assert.equal(keptPin.text, 'Core lore: never give generic sleep policing advice');
  assert.equal(keptPin.pinned, true);
  assert.equal(keptPin.mentions, 2);
  assert.equal(keptPin.lastReinforcedAt, createdIso);

  // Attempted rewrite of pinned item preserved verbatim text while incrementing mentions + lastReinforcedAt
  const reinforcedPin = parsed.personaItems.find((item) => item.id === 'm_pin_reinforce');
  assert.ok(reinforcedPin);
  assert.equal(reinforcedPin.text, 'Builds Vesper Voice as a personal Discord AI workbench');
  assert.equal(reinforcedPin.pinned, true);
  assert.equal(reinforcedPin.mentions, 4);
  assert.equal(reinforcedPin.lastReinforcedAt, nowIso);
  assert.equal(reinforcedPin.createdAt, createdIso);

  // Unpinned omitted item was cleanly dropped, and new item was added with mentions=1
  assert.equal(parsed.personaItems.some((item) => item.id === 'm_unpinned_old'), false);
  const added = parsed.personaItems.find((item) => item.text.includes('Armagetron'));
  assert.ok(added);
  assert.equal(added.mentions, 1);
  assert.equal(added.pinned, false);
  assert.equal(added.createdAt, nowIso);
});

test('reinforcement bumps mentions & lastReinforcedAt without duplicating even when LLM drops id', () => {
  const day1 = '2026-12-01T10:00:00.000Z';
  const day10 = '2026-12-10T10:00:00.000Z';
  const day17 = '2026-12-17T16:00:00.000Z';

  const existing: MemoryItem[] = [
    {
      id: 'm_flstudio',
      text: 'Uses FL Studio for music production',
      createdAt: day1,
      lastReinforcedAt: day10,
      mentions: 2,
      pinned: false,
    },
    {
      id: 'm_glasses',
      text: 'Wears Gunnar blue light filtering glasses',
      createdAt: day1,
      lastReinforcedAt: day1,
      mentions: 1,
      pinned: false,
    },
  ];

  const merged = mergeConsolidatedMemoryItems(
    existing,
    [
      // Matched by id, reinforced: true -> mentions 2 -> 3
      {
        id: 'm_flstudio',
        text: 'Uses FL Studio for music production and audio routing',
        reinforced: true,
      },
      // Duplicate mention of same id in same LLM response -> must NOT double-bump or duplicate
      {
        id: 'm_flstudio',
        text: 'Uses FL Studio for music production and audio routing',
        reinforced: true,
      },
      // LLM dropped id (null) on existing glasses item with reinforced: true -> deduplicates & bumps 1 -> 2
      {
        id: null,
        text: 'Wears Gunnar blue light filtering glasses',
        reinforced: true,
      },
    ],
    day17
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'm_flstudio');
  assert.equal(merged[0].text, 'Uses FL Studio for music production and audio routing');
  assert.equal(merged[0].mentions, 3);
  assert.equal(merged[0].createdAt, day1);
  assert.equal(merged[0].lastReinforcedAt, day17);

  assert.equal(merged[1].id, 'm_glasses');
  assert.equal(merged[1].mentions, 2);
  assert.equal(merged[1].createdAt, day1);
  assert.equal(merged[1].lastReinforcedAt, day17);

  // Carrying over untouched item with reinforced: false preserves mentions and timestamp
  const untouched = mergeConsolidatedMemoryItems(
    merged,
    [
      { id: 'm_flstudio', text: merged[0].text, reinforced: false },
      { id: 'm_glasses', text: merged[1].text, reinforced: false },
    ],
    '2026-12-18T12:00:00.000Z'
  );
  assert.equal(untouched[0].mentions, 3);
  assert.equal(untouched[0].lastReinforcedAt, day17);
  assert.equal(untouched[1].mentions, 2);
  assert.equal(untouched[1].lastReinforcedAt, day17);
});

test('enforcePersonaMemoryBudget prioritizes pinned, higher-mentions, and recent items while pruning stale mentions=1 first', () => {
  const makeWords = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ');

  const items: MemoryItem[] = [
    {
      id: 'm_stale_oneoff',
      text: makeWords('stale', 20),
      createdAt: '2026-10-01T00:00:00.000Z',
      lastReinforcedAt: '2026-10-01T00:00:00.000Z',
      mentions: 1,
      pinned: false,
    },
    {
      id: 'm_pinned_oldest',
      text: makeWords('pinned', 20),
      createdAt: '2026-09-01T00:00:00.000Z',
      lastReinforcedAt: '2026-09-01T00:00:00.000Z',
      mentions: 1,
      pinned: true,
    },
    {
      id: 'm_high_mentions',
      text: makeWords('frequent', 20),
      createdAt: '2026-10-05T00:00:00.000Z',
      lastReinforcedAt: '2026-10-10T00:00:00.000Z',
      mentions: 4,
      pinned: false,
    },
    {
      id: 'm_recent_oneoff',
      text: makeWords('recent', 20),
      createdAt: '2026-12-17T00:00:00.000Z',
      lastReinforcedAt: '2026-12-17T00:00:00.000Z',
      mentions: 1,
      pinned: false,
    },
  ];

  // Each item serializes to 21 words ("- " + 20 words). Budget of 65w fits 3 items -> drops m_stale_oneoff first!
  const prunedTo3 = enforcePersonaMemoryBudget(items, 65, 3200);
  assert.deepEqual(
    prunedTo3.map((i) => i.id),
    ['m_pinned_oldest', 'm_high_mentions', 'm_recent_oneoff']
  );

  // Budget of 45w fits 2 items -> drops both mentions=1 unpinned items, keeping pinned + high-mentions
  const prunedTo2 = enforcePersonaMemoryBudget(items, 45, 3200);
  assert.deepEqual(
    prunedTo2.map((i) => i.id),
    ['m_pinned_oldest', 'm_high_mentions']
  );
  assert.ok(countWords(serializeMemoryItemsToContent(prunedTo2)) <= 45);
});

test('enforcePersonaMemoryBudget never crashes or drops pinned items even when pinned items alone exceed 400w', () => {
  const longSentence = (tag: string) =>
    Array.from({ length: 45 }, (_, i) => `${tag}word${i}`).join(' ');

  // 10 pinned items (~460 words total > 400w budget) + 2 unpinned items
  const pinnedHeavy: MemoryItem[] = [
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `m_pin_${idx}`,
      text: longSentence(`pin${idx}`),
      createdAt: '2026-12-01T00:00:00.000Z',
      lastReinforcedAt: '2026-12-01T00:00:00.000Z',
      mentions: 1,
      pinned: true,
    })),
    {
      id: 'm_unpinned_1',
      text: 'Should be pruned when pinned already exceeds budget',
      createdAt: '2026-12-17T00:00:00.000Z',
      lastReinforcedAt: '2026-12-17T00:00:00.000Z',
      mentions: 5,
      pinned: false,
    },
  ];

  const result = enforcePersonaMemoryBudget(pinnedHeavy, MAX_PERSONA_MEMORY_WORDS, 3200);
  assert.equal(result.length, 10);
  assert.ok(result.every((item) => item.pinned));
  assert.equal(result.some((item) => item.id === 'm_unpinned_1'), false);

  // Content serialization preserves all pinned items without slicing them off
  const serialized = serializeMemoryItemsToContent(result);
  assert.ok(serialized.includes('pin9word44'));
});

test('raw-text reconciliation, pin/add/remove/rename helpers, and local storage round-trip preserve metadata', () => {
  const t1 = '2026-12-10T12:00:00.000Z';
  const t2 = '2026-12-17T12:00:00.000Z';
  const initial: MemoryItem[] = [
    {
      id: 'm_a',
      text: 'Uses FL Studio for music production and audio routing',
      createdAt: t1,
      lastReinforcedAt: t2,
      mentions: 3,
      pinned: true,
    },
    {
      id: 'm_b',
      text: 'Maya likes late-night synthwave playlists',
      createdAt: t1,
      lastReinforcedAt: t1,
      mentions: 2,
      pinned: false,
    },
  ];

  // Raw edit slightly tweaks m_a wording, deletes m_b, adds a new bullet
  const reconciled = reconcileMemoryItemsWithRawText(
    initial,
    [
      '- Uses FL Studio for music production and custom audio routing',
      '- Prefers mechanical keyboards with tactile switches',
    ].join('\n'),
    t2
  );
  assert.equal(reconciled.length, 2);
  assert.equal(reconciled[0].id, 'm_a');
  assert.equal(reconciled[0].pinned, true);
  assert.equal(reconciled[0].mentions, 3);
  assert.equal(reconciled[0].createdAt, t1);
  assert.equal(reconciled[1].pinned, false);
  assert.equal(reconciled[1].mentions, 1);

  // Add, pin toggle, sort, rename, remove
  const added = addMemoryItem(initial, 'Plays Armagetron with smart bots', t2);
  assert.equal(added.added, true);
  assert.equal(added.items.length, 3);

  const dup = addMemoryItem(added.items, 'plays armagetron with smart bots.', t2);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.items.length, 3);

  const pinnedToggle = togglePinMemoryItemById(added.items, added.items[2].id);
  assert.equal(pinnedToggle.toggled, true);
  assert.equal(pinnedToggle.pinned, true);

  const sorted = sortMemoryItemsForDisplay(pinnedToggle.items);
  assert.equal(sorted[0].pinned, true);
  assert.equal(sorted[1].pinned, true);
  assert.equal(sorted[2].pinned, false);

  const renamed = rewritePersonaNameInMemoryItems(initial, 'Maya', 'Nova');
  assert.equal(renamed.changed, true);
  assert.equal(renamed.items[1].text, 'Nova likes late-night synthwave playlists');
  assert.equal(renamed.items[1].mentions, 2);

  const removed = removeMemoryItemById(initial, 'm_b');
  assert.equal(removed.removed, true);
  assert.equal(removed.items.length, 1);

  // Local storage lazy migration & full reset
  const mockStorage = createMemoryStorageMock();
  mockStorage.setItem(
    MEMORY_STORAGE_KEY,
    JSON.stringify({
      global: { content: '', updatedAt: null },
      byPersona: {
        maya: {
          memory: {
            personaId: 'maya',
            content: '- Legacy bullet fact',
            memoryEnabled: true,
            autoUpdate: true,
            useGlobalMemory: true,
            injectRecaps: false,
            updatedAt: t1,
          },
          summaries: [],
        },
      },
    })
  );
  const loaded = loadLocalMemoryStore(mockStorage);
  assert.equal(loaded.byPersona.maya.memory.items?.length, 1);
  assert.equal(loaded.byPersona.maya.memory.items?.[0].text, 'Legacy bullet fact');
  assert.equal(loaded.byPersona.maya.memory.items?.[0].createdAt, t1);

  saveLocalMemoryStore(loaded, mockStorage);
  const reset = resetPersonaMemoryInStore(loaded, 'maya');
  assert.equal(reset.byPersona.maya.memory.content, '');
  assert.deepEqual(reset.byPersona.maya.memory.items, []);
});

test('distiller prompt & schema include id, PINNED, mentions, age, and display timestamp formatting works', () => {
  const now = new Date('2026-12-17T18:00:00.000Z');
  const items: MemoryItem[] = [
    {
      id: 'm_core1',
      text: 'Builds Vesper Voice on Node 22 and Postgres 16',
      createdAt: '2026-12-03T18:00:00.000Z',
      lastReinforcedAt: '2026-12-03T18:00:00.000Z',
      mentions: 3,
      pinned: true,
    },
    {
      id: 'm_note2',
      text: 'Wears Gunnar blue light glasses',
      createdAt: '2026-12-17T12:00:00.000Z',
      lastReinforcedAt: '2026-12-17T12:00:00.000Z',
      mentions: 1,
      pinned: false,
    },
  ];

  const sys = buildMemoryConsolidationSystemInstruction('Maya');
  assert.match(sys, /STRICT PIN PROTECTION/i);
  assert.match(sys, /REINFORCEMENT/i);
  assert.ok(MEMORY_CONSOLIDATION_RESPONSE_SCHEMA.properties?.personaMemoryItems);

  const userPrompt = buildMemoryConsolidationUserPrompt({
    personaName: 'Maya',
    existingGlobalMemory: '',
    existingPersonaMemory: '',
    existingPersonaItems: items,
    now,
    transcript: [
      { speaker: 'user', text: 'Still loving Vesper Voice on Postgres 16.' },
      { speaker: 'model', text: 'Nice, super clean stack.' },
    ],
  });

  assert.ok(userPrompt.includes('[id:m_core1 | PINNED | mentions:3 | age:14d]'));
  assert.ok(userPrompt.includes('[id:m_note2 | mentions:1 | age:today]'));
  assert.equal(formatMemoryItemAgeForPrompt('2026-12-03T18:00:00.000Z', now), '14d');

  const meta1 = formatMemoryItemDisplayMeta(items[0], now, 'America/New_York');
  assert.equal(meta1.shortDate, 'Dec 3');
  assert.equal(meta1.shortTime, '1:00 PM');
  assert.equal(meta1.compactLabel, 'Dec 3 · 1:00 PM');
  assert.equal(meta1.relativeAge, '2w ago');
  assert.ok(meta1.tooltip.includes('Reinforced ×3'));
  assert.ok(meta1.tooltip.includes('1:00 PM'));

  const meta2 = formatMemoryItemDisplayMeta(
    {
      createdAt: '2026-12-17T22:17:00.000Z',
      lastReinforcedAt: '2026-12-17T22:17:00.000Z',
      mentions: 1,
    },
    '2026-12-17T22:25:00.000Z',
    'America/New_York'
  );
  assert.equal(meta2.shortDate, 'Dec 17');
  assert.equal(meta2.shortTime, '5:17 PM');
  assert.equal(meta2.compactLabel, 'Dec 17 · 5:17 PM');
  assert.equal(meta2.relativeAge, 'Today');

  // Prior-year item includes year alongside inline local time
  const metaPriorYear = formatMemoryItemDisplayMeta(
    {
      createdAt: '2025-12-03T18:05:00.000Z',
      lastReinforcedAt: '2025-12-03T18:05:00.000Z',
      mentions: 1,
    },
    now,
    'America/New_York'
  );
  assert.equal(metaPriorYear.shortDate, 'Dec 3, 2025');
  assert.equal(metaPriorYear.shortTime, '1:05 PM');
  assert.equal(metaPriorYear.compactLabel, 'Dec 3, 2025 · 1:05 PM');
});
