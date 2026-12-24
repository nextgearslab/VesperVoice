import assert from 'node:assert/strict';
import test from 'node:test';
import { splitTextByHighlightQuery } from './captions.ts';
import {
  buildMemoryInjectionPreview,
  composeSystemInstructionWithMemory,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  filterAndSortPersonaMemoryItems,
  filterCallSummaries,
  filterGlobalMemoryItems,
  filterPersonaMemoryItems,
  findMatchingAboutYouFields,
  formatCallSummaryDateLabel,
  parseMemoryBulletItems,
  partitionCallSummaryBuckets,
  removeMemoryBulletItem,
  removeMemoryItemById,
  sortMemoryItemsForDisplay,
  togglePinMemoryItemById,
} from './memoryHelpers.ts';
import type { AboutYouProfile, CallSummaryEntry, MemoryItem } from './memoryHelpers.ts';

const SAMPLE_PERSONA_ITEMS: MemoryItem[] = [
  {
    id: 'm_banter',
    text: 'You appreciate a playful, banter-heavy dynamic without sleep policing',
    createdAt: '2026-12-17T22:37:00.000Z',
    lastReinforcedAt: '2026-12-17T22:37:00.000Z',
    mentions: 22,
    pinned: true,
  },
  {
    id: 'm_armagetron',
    text: 'You play retro-style games like Armagetron with local smart bots',
    createdAt: '2026-12-15T19:44:00.000Z',
    lastReinforcedAt: '2026-12-15T19:44:00.000Z',
    mentions: 1,
    pinned: false,
  },
  {
    id: 'm_flstudio',
    text: 'You use FL Studio for music production and testing audio routing',
    createdAt: '2026-12-17T20:27:00.000Z',
    lastReinforcedAt: '2026-12-17T20:27:00.000Z',
    mentions: 2,
    pinned: false,
  },
];

test('filterPersonaMemoryItems matches bullet text, Pinned label, and formatted date/time case-insensitively', () => {
  const now = '2026-12-17T23:00:00.000Z';
  const tz = 'America/New_York';

  assert.equal(
    filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, '   ', { now, timeZone: tz }).length,
    3
  );

  // Bullet text match (case-insensitive)
  const flMatches = filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, 'fl studio', {
    now,
    timeZone: tz,
  });
  assert.deepEqual(
    flMatches.map((i) => i.id),
    ['m_flstudio']
  );

  // Pinned label match
  const pinnedMatches = filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, 'PINNED', {
    now,
    timeZone: tz,
  });
  assert.deepEqual(
    pinnedMatches.map((i) => i.id),
    ['m_banter']
  );

  // Formatted date/time label match (Dec 15 -> only m_armagetron)
  const dec15Matches = filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, 'dec 15', {
    now,
    timeZone: tz,
  });
  assert.deepEqual(
    dec15Matches.map((i) => i.id),
    ['m_armagetron']
  );

  // Time match (3:27 pm EST = 20:27 UTC)
  const timeMatches = filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, '3:27 pm', {
    now,
    timeZone: tz,
  });
  assert.deepEqual(
    timeMatches.map((i) => i.id),
    ['m_flstudio']
  );

  // No matches
  assert.deepEqual(
    filterPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, 'nonexistent-query', { now, timeZone: tz }),
    []
  );
});

test('Persona Pin/Unpin and Delete while filtered mutate by exact item.id, never by filtered index', () => {
  const sorted = sortMemoryItemsForDisplay(SAMPLE_PERSONA_ITEMS);
  const filtered = filterPersonaMemoryItems(sorted, 'fl studio');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'm_flstudio');

  // Pin the single filtered item (which is at filtered index 0, but original index 2)
  const pinResult = togglePinMemoryItemById(SAMPLE_PERSONA_ITEMS, filtered[0].id);
  assert.equal(pinResult.toggled, true);
  assert.equal(pinResult.pinned, true);
  assert.equal(pinResult.items.find((i) => i.id === 'm_flstudio')?.pinned, true);
  assert.equal(pinResult.items.find((i) => i.id === 'm_banter')?.pinned, true);
  assert.equal(pinResult.items.find((i) => i.id === 'm_armagetron')?.pinned, false);

  // Delete the single filtered item by ID — leaves the first two items untouched
  const delResult = removeMemoryItemById(SAMPLE_PERSONA_ITEMS, filtered[0].id);
  assert.equal(delResult.removed, true);
  assert.deepEqual(
    delResult.items.map((i) => i.id),
    ['m_banter', 'm_armagetron']
  );
});

test('filterGlobalMemoryItems preserves exact original index so deleting while filtered removes the right bullet', () => {
  const rawGlobal = [
    '- Lives in Toronto, EST',
    '- Daily driver is a Galaxy S25 Ultra',
    '- Uses FL Studio for audio routing tests',
    '- Prefers dark mode Discord workbenches',
  ].join('\n');

  const allItems = parseMemoryBulletItems(rawGlobal);
  assert.equal(allItems.length, 4);

  // Filter matches only original index 2 (shown at filtered position 0)
  const filtered = filterGlobalMemoryItems(allItems, 'FL STUDIO');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].index, 2);
  assert.equal(filtered[0].text, 'Uses FL Studio for audio routing tests');

  // Deleting via entry.index removes original index 2, NOT original index 0
  const nextRaw = removeMemoryBulletItem(rawGlobal, filtered[0].index);
  const remaining = parseMemoryBulletItems(nextRaw);
  assert.deepEqual(remaining, [
    'Lives in Toronto, EST',
    'Daily driver is a Galaxy S25 Ultra',
    'Prefers dark mode Discord workbenches',
  ]);
});

test('findMatchingAboutYouFields matches profile fields and auto-calculated age case-insensitively', () => {
  const profile: AboutYouProfile = {
    name: 'Alex',
    birthdayOrAge: 'Jan 1, 1999',
    gender: 'Male',
    location: 'Toronto, EST',
    syncToGlobalMemory: true,
  };
  const now = '2026-12-17T21:00:00.000Z';

  assert.deepEqual(findMatchingAboutYouFields(profile, '', { now }), []);
  assert.deepEqual(findMatchingAboutYouFields(profile, 'alex', { now }), ['name']);
  assert.deepEqual(findMatchingAboutYouFields(profile, 'toronto', { now }), ['location']);
  assert.deepEqual(findMatchingAboutYouFields(profile, 'age 27', { now, timeZone: 'UTC' }), [
    'birthdayOrAge',
  ]);
  assert.deepEqual(findMatchingAboutYouFields(profile, '1999', { now, timeZone: 'UTC' }), [
    'birthdayOrAge',
  ]);
  assert.deepEqual(findMatchingAboutYouFields(profile, 'no-match', { now }), []);
});

test('filterCallSummaries matches summary, formatted date, and mode while preserving originalIndex and id', () => {
  const summaries: CallSummaryEntry[] = Array.from({ length: 6 }, (_, i) => ({
    id: `sum_${i}`,
    personaId: 'p_maya',
    mode: i === 5 ? 'duplex' : 'live',
    summary:
      i === 5
        ? 'Tested 1 FPS camera framing and Armagetron grid bots together.'
        : `Regular Live 1 hangout session #${i + 1}.`,
    durationSeconds: 180 + i * 30,
    messageCount: 10 + i,
    createdAt:
      i === 5
        ? '2026-12-12T17:15:00.000Z'
        : `2026-12-17T2${Math.min(i, 3)}:00:00.000Z`,
  }));

  // Filter by mode ("Duplex 1") — matches only the 6th recap (originalIndex = 5)
  const duplexOnly = filterCallSummaries(summaries, 'duplex 1', {
    timeZone: 'America/New_York',
  });
  assert.equal(duplexOnly.length, 1);
  assert.equal(duplexOnly[0].summary.id, 'sum_5');
  assert.equal(duplexOnly[0].originalIndex, 5);
  // Ensure the 6th recap is NOT treated as Injected even though it's at filtered index 0
  assert.equal(duplexOnly[0].originalIndex < DEFAULT_MAX_INJECTED_SUMMARIES, false);

  // Filter by summary text
  const textMatches = filterCallSummaries(summaries, 'armagetron', {
    timeZone: 'America/New_York',
  });
  assert.deepEqual(
    textMatches.map((e) => e.summary.id),
    ['sum_5']
  );

  // Filter by formatted date label
  const dateLabel = formatCallSummaryDateLabel('2026-12-12T17:15:00.000Z', 'America/New_York');
  assert.match(dateLabel, /^Dec 12/);
  const dateMatches = filterCallSummaries(summaries, 'dec 12', {
    timeZone: 'America/New_York',
  });
  assert.deepEqual(
    dateMatches.map((e) => e.summary.id),
    ['sum_5']
  );
});

test('splitTextByHighlightQuery highlights literal case-insensitive substrings safely', () => {
  const segments = splitTextByHighlightQuery('Uses FL Studio (v21) + FL routing', '  fl ');
  assert.deepEqual(segments, [
    { text: 'Uses ', matched: false },
    { text: 'FL', matched: true },
    { text: ' Studio (v21) + ', matched: false },
    { text: 'FL', matched: true },
    { text: ' routing', matched: false },
  ]);

  // Regex metacharacters are treated literally without throwing
  const metaSegments = splitTextByHighlightQuery('Price ($0) on Free Tier', '($0)');
  assert.deepEqual(metaSegments, [
    { text: 'Price ', matched: false },
    { text: '($0)', matched: true },
    { text: ' on Free Tier', matched: false },
  ]);
});

test('buildMemoryInjectionPreview matches composeSystemInstructionWithMemory byte-for-byte across toggles', () => {
  const profile: AboutYouProfile = {
    name: 'Alex',
    birthdayOrAge: 'Jan 1, 1999',
    gender: '',
    location: 'Toronto, EST',
    syncToGlobalMemory: true,
  };
  const summaries: CallSummaryEntry[] = [
    {
      id: 's1',
      personaId: 'p1',
      mode: 'live',
      summary: 'Oldest recap about synth routing.',
      durationSeconds: 600,
      messageCount: 12,
      createdAt: '2026-12-10T18:00:00.000Z',
    },
    {
      id: 's2',
      personaId: 'p1',
      mode: 'live',
      summary: 'Newest recap about microphone testing.',
      durationSeconds: 1200,
      messageCount: 24,
      createdAt: '2026-12-18T18:00:00.000Z',
    },
  ];
  const now = new Date('2026-12-20T18:00:00.000Z');
  const baseInstruction = 'You are Maya.';

  const fullPreview = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    globalMemory: '- Loves dark mode workbenches',
    aboutYouProfile: profile,
    personaMemory: '- Plays Armagetron with bots\n- Enjoys dry humor',
    useGlobalMemory: true,
    injectRecaps: true,
    recentSummaries: summaries,
  });
  const fullComposed = composeSystemInstructionWithMemory({
    baseInstruction,
    personaName: 'Maya',
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    globalMemory: '- Loves dark mode workbenches',
    aboutYouProfile: profile,
    personaMemory: '- Plays Armagetron with bots\n- Enjoys dry humor',
    useGlobalMemory: true,
    injectRecaps: true,
    recentSummaries: summaries,
  });

  assert.ok(fullPreview.memoryBlock.length > 0);
  assert.ok(fullComposed.endsWith(`\n\n${fullPreview.memoryBlock}`));
  assert.equal(fullPreview.recapCount, 2);
  assert.equal(fullPreview.estimatedTokens, Math.ceil(fullPreview.memoryBlock.length / 4));
  assert.match(fullPreview.memoryBlock, /\(Most recent\).*microphone testing/);

  // Master toggle OFF returns empty block and 0 tok
  const offPreview = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: false,
    globalMemory: '- Loves dark mode workbenches',
    aboutYouProfile: profile,
    personaMemory: '- Plays Armagetron with bots',
    useGlobalMemory: true,
    injectRecaps: true,
    recentSummaries: summaries,
  });
  assert.equal(offPreview.memoryBlock, '');
  assert.equal(offPreview.estimatedTokens, 0);
  assert.equal(offPreview.totalWords, 0);

  // useGlobalMemory OFF & injectRecaps OFF omit both layers
  const personaOnly = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    globalMemory: '- Loves dark mode workbenches',
    aboutYouProfile: profile,
    personaMemory: '- Plays Armagetron with bots',
    useGlobalMemory: false,
    injectRecaps: false,
    recentSummaries: summaries,
  });
  assert.equal(personaOnly.globalWords, 0);
  assert.equal(personaOnly.recapCount, 0);
  assert.doesNotMatch(personaOnly.memoryBlock, /About the user/);
  assert.doesNotMatch(personaOnly.memoryBlock, /Recent call recaps/);
  assert.match(personaOnly.memoryBlock, /Armagetron/);
});

test('filterAndSortPersonaMemoryItems supports pinned/unpinned filters and mentions/oldest sorts without mutating', () => {
  const snapshotIds = SAMPLE_PERSONA_ITEMS.map((item) => item.id);

  assert.deepEqual(
    filterAndSortPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, { filterMode: 'pinned' }).map(
      (i) => i.id
    ),
    ['m_banter']
  );
  assert.deepEqual(
    filterAndSortPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, { filterMode: 'unpinned' }).map(
      (i) => i.id
    ),
    ['m_armagetron', 'm_flstudio']
  );
  assert.deepEqual(
    filterAndSortPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, { sortMode: 'mentions' }).map(
      (i) => i.id
    ),
    ['m_banter', 'm_flstudio', 'm_armagetron']
  );
  assert.deepEqual(
    filterAndSortPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, { sortMode: 'oldest' }).map(
      (i) => i.id
    ),
    ['m_armagetron', 'm_flstudio', 'm_banter']
  );
  assert.deepEqual(
    filterAndSortPersonaMemoryItems(SAMPLE_PERSONA_ITEMS, {
      query: 'studio',
      filterMode: 'unpinned',
      sortMode: 'oldest',
    }).map((i) => i.id),
    ['m_flstudio']
  );

  // Original input array untouched
  assert.deepEqual(
    SAMPLE_PERSONA_ITEMS.map((item) => item.id),
    snapshotIds
  );
});

test('partitionCallSummaryBuckets splits recaps into Injected, Covered by Today Arc, and Archive cleanly', () => {
  const summaries: CallSummaryEntry[] = [
    {
      id: 'today_2',
      personaId: 'p1',
      mode: 'live',
      summary: 'Second call today about synth patches.',
      durationSeconds: 900,
      messageCount: 20,
      createdAt: '2026-12-20T22:15:00.000Z',
    },
    {
      id: 'today_1',
      personaId: 'p1',
      mode: 'live',
      summary: 'First call today about camera angles.',
      durationSeconds: 600,
      messageCount: 14,
      createdAt: '2026-12-20T20:45:00.000Z',
    },
    {
      id: 'prior_1',
      personaId: 'p1',
      mode: 'live',
      summary: 'Yesterday evening hangout.',
      durationSeconds: 1200,
      messageCount: 28,
      createdAt: '2026-12-19T23:00:00.000Z',
    },
    {
      id: 'prior_2',
      personaId: 'p1',
      mode: 'duplex',
      summary: 'Two days ago Duplex test.',
      durationSeconds: 420,
      messageCount: 10,
      createdAt: '2026-12-18T21:00:00.000Z',
    },
    {
      id: 'prior_3',
      personaId: 'p1',
      mode: 'live',
      summary: 'Three days ago older archive call.',
      durationSeconds: 500,
      messageCount: 12,
      createdAt: '2026-12-17T21:00:00.000Z',
    },
  ];

  const now = new Date('2026-12-20T22:30:00.000Z');
  const todayArc = {
    personaId: 'p1',
    beats: [
      {
        id: 'arc_1',
        timeLabel: '3:07–4:15 PM',
        startedAt: '2026-12-20T20:07:00.000Z',
        endedAt: '2026-12-20T21:15:00.000Z',
        summary: 'Tested camera angles and synth patches.',
        turnCount: 34,
        createdAt: '2026-12-20T21:15:00.000Z',
      },
    ],
    wakingDayStartedAt: '2026-12-20T20:07:00.000Z',
    lastActivityAt: '2026-12-20T22:15:00.000Z',
    lastSummarizedMessageId: 'm_last',
    lastSummarizedCreatedAt: '2026-12-20T22:15:00.000Z',
    updatedAt: '2026-12-20T22:15:00.000Z',
  };

  // Case 1: Today's Arc ON + Recaps ON -> top 2 prior injected, 2 same-day covered by Arc, 1 archive
  const withArcPreview = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    injectRecaps: true,
    todayArcEnabled: true,
    todayArc,
    recentSummaries: summaries,
  });
  const allFiltered = filterCallSummaries(summaries, '', { timeZone: 'America/New_York' });
  const withArcBuckets = partitionCallSummaryBuckets(
    allFiltered,
    withArcPreview.injectedSummaryIds,
    withArcPreview.excludedByTodayArcSummaryIds
  );
  assert.deepEqual(
    withArcBuckets.injected.map((e) => e.summary.id),
    ['prior_1', 'prior_2']
  );
  assert.deepEqual(
    withArcBuckets.coveredByTodayArc.map((e) => e.summary.id),
    ['today_2', 'today_1']
  );
  assert.deepEqual(
    withArcBuckets.archive.map((e) => e.summary.id),
    ['prior_3']
  );

  // Case 2: Search query matching one covered-by-Arc item and one archive item
  const searchFiltered = filterCallSummaries(summaries, 'synth', { timeZone: 'America/New_York' });
  const searchBuckets = partitionCallSummaryBuckets(
    searchFiltered,
    withArcPreview.injectedSummaryIds,
    withArcPreview.excludedByTodayArcSummaryIds
  );
  assert.deepEqual(searchBuckets.injected, []);
  assert.deepEqual(
    searchBuckets.coveredByTodayArc.map((e) => e.summary.id),
    ['today_2']
  );
  assert.deepEqual(searchBuckets.archive, []);

  // Case 3: Today's Arc OFF + Recaps ON -> top 3 most recent injected, 0 covered, 2 archive
  const noArcPreview = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    injectRecaps: true,
    todayArcEnabled: false,
    todayArc,
    recentSummaries: summaries,
  });
  const noArcBuckets = partitionCallSummaryBuckets(
    allFiltered,
    noArcPreview.injectedSummaryIds,
    noArcPreview.excludedByTodayArcSummaryIds
  );
  assert.deepEqual(
    noArcBuckets.injected.map((e) => e.summary.id),
    ['today_2', 'today_1', 'prior_1']
  );
  assert.deepEqual(noArcBuckets.coveredByTodayArc, []);
  assert.deepEqual(
    noArcBuckets.archive.map((e) => e.summary.id),
    ['prior_2', 'prior_3']
  );

  // Case 4: Recaps injection OFF -> 0 injected, 0 covered, all 5 in Archive
  const recapsOffPreview = buildMemoryInjectionPreview({
    now,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    injectRecaps: false,
    todayArcEnabled: true,
    todayArc,
    recentSummaries: summaries,
  });
  const recapsOffBuckets = partitionCallSummaryBuckets(
    allFiltered,
    recapsOffPreview.injectedSummaryIds,
    recapsOffPreview.excludedByTodayArcSummaryIds
  );
  assert.deepEqual(recapsOffBuckets.injected, []);
  assert.deepEqual(recapsOffBuckets.coveredByTodayArc, []);
  assert.deepEqual(
    recapsOffBuckets.archive.map((e) => e.summary.id),
    ['today_2', 'today_1', 'prior_1', 'prior_2', 'prior_3']
  );
});
