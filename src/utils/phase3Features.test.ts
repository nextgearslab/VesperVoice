import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMemoryConsolidationSystemInstruction,
  composeSystemInstructionWithMemory,
  MEMORY_CONSOLIDATION_MODEL,
  parseMemoryConsolidationPayload,
  sanitizeTranscriptForConsolidation,
} from '../server/memoryEngine';
import {
  buildLastConversationEndedLine,
  buildTemporalBoundaryNote,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  formatLastConversationEndedPhrase,
  getLatestSavedMessageTimestamp,
  LAST_CONVERSATION_GAP_RULE,
  prepareLiveSeedCaptionsForStart,
  refreshSystemInstructionLocalTime,
} from './memoryHelpers';
import { splitTextByHighlightQuery } from './captions';
import type { CaptionEntry } from './captions';
import {
  filterPersonasByQuery,
  formatRelativeLastActive,
  resolvePersonaLastActiveMs,
  sortPersonasForSidebar,
} from './personaSorting';
import type { Persona } from './personaStorage';
import { updatePersonaInStore } from './personaStorage';

function makePersona(overrides: Partial<Persona> & { id: string; name: string }): Persona {
  return {
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Base persona instruction.',
    captions: [],
    resumptionHandle: null,
    ...overrides,
  };
}

function makeCaption(
  id: string,
  speaker: 'user' | 'model',
  text: string,
  iso: string
): CaptionEntry {
  return {
    id,
    speaker,
    text,
    timestamp: Date.parse(iso),
    createdAt: iso,
    isFinal: true,
    kind: 'message',
  };
}

test('composeSystemInstructionWithMemory returns baseInstruction untouched when memory layers are empty', () => {
  const base = 'You are Aoede, a warm conversational friend.';
  const result = composeSystemInstructionWithMemory({
    baseInstruction: base,
    globalMemory: '   ',
    personaMemory: '',
    useGlobalMemory: true,
    recentSummaries: [],
  });
  assert.equal(result, base);
});

test('composeSystemInstructionWithMemory composes 3 layers cleanly, respects useGlobalMemory toggle, and caps summaries at 3 latest with newest labeled', () => {
  assert.equal(DEFAULT_MAX_INJECTED_SUMMARIES, 3);
  const summaries = Array.from({ length: 7 }, (_, i) => ({
    summary: `Call recap #${i + 1}`,
    createdAt: `2026-12-0${i + 1}T18:00:00.000Z`,
  }));

  const withGlobal = composeSystemInstructionWithMemory({
    baseInstruction: 'Base prompt.',
    globalMemory: '- Lives in Toronto\n- Uses Galaxy S25 Ultra',
    personaMemory: '- Building Vesper Voice Phase 3',
    useGlobalMemory: true,
    injectRecaps: true,
    recentSummaries: summaries,
  });

  assert.ok(withGlobal.startsWith('Base prompt.\n\n[LIVING MEMORY'));
  assert.ok(withGlobal.includes('About the user (shared across personas):'));
  assert.ok(withGlobal.includes('Lives in Toronto'));
  assert.ok(withGlobal.includes('What you remember with this user:'));
  assert.ok(withGlobal.includes('Building Vesper Voice Phase 3'));
  assert.ok(withGlobal.includes('Recent call recaps:'));
  // Keeps only the 3 newest (#5..#7), excluding older (#1..#4), and labels #7 as (Most recent)
  assert.ok(!withGlobal.includes('Call recap #1'));
  assert.ok(!withGlobal.includes('Call recap #4'));
  assert.ok(withGlobal.includes('- [2026-12-05] Call recap #5'));
  assert.ok(withGlobal.includes('- [2026-12-06] Call recap #6'));
  assert.ok(withGlobal.includes('- (Most recent) [2026-12-07] Call recap #7'));

  // Disabling global memory omits the global block cleanly while keeping persona memory & recaps
  const withoutGlobal = composeSystemInstructionWithMemory({
    baseInstruction: 'Base prompt.',
    globalMemory: '- Lives in Toronto',
    personaMemory: '- Prefers dark mode',
    useGlobalMemory: false,
    injectRecaps: true,
    recentSummaries: summaries.slice(0, 1),
  });
  assert.ok(!withoutGlobal.includes('Lives in Toronto'));
  assert.ok(!withoutGlobal.includes('About the user'));
  assert.ok(withoutGlobal.includes('Prefers dark mode'));
  assert.ok(withoutGlobal.includes('(Most recent) [2026-12-01] Call recap #1'));
});

test('passive Last conversation ended helper respects >=15m threshold, local timezone phrasing, divider skipping, and rollover safety', () => {
  const tz = 'America/New_York';

  // Under 15 minutes -> omitted cleanly
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-18T14:00:00.000Z',
      '2026-12-18T14:14:59.000Z',
      tz
    ),
    ''
  );
  // 38-minute same-day gap (Maya 9:46 AM -> 10:24 AM scenario)
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-22T14:46:00.000Z', // 9:46 AM EST
      '2026-12-22T15:24:00.000Z', // 10:24 AM EST
      tz
    ),
    '38 minutes ago (9:46 AM)'
  );
  // 75-minute same-day gap
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-22T14:09:00.000Z', // 9:09 AM EST
      '2026-12-22T15:24:00.000Z', // 10:24 AM EST
      tz
    ),
    '1h 15m ago (9:09 AM)'
  );
  // 1-hour gap across midnight stays minute/hour-accurate instead of saying "yesterday"
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-18T04:30:00.000Z', // 11:30 PM EST Dec 17
      '2026-12-18T05:30:00.000Z', // 12:30 AM EST Dec 18 (1h gap)
      tz
    ),
    '1 hour ago (11:30 PM)'
  );

  // Same local day, ~5 hours ago
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-18T15:00:00.000Z', // 10:00 AM EST
      '2026-12-18T20:10:00.000Z', // 3:10 PM EST
      tz
    ),
    '~5 hours ago'
  );

  // Yesterday in America/New_York (even though both timestamps are Dec 18 in UTC!)
  const yesterdayLine = buildLastConversationEndedLine(
    '2026-12-18T02:14:00.000Z', // Dec 17, 9:14 PM EST
    '2026-12-18T15:00:00.000Z', // Dec 18, 10:00 AM EST
    tz
  );
  assert.equal(
    yesterdayLine,
    `Last conversation ended: yesterday at 9:14 PM. ${LAST_CONVERSATION_GAP_RULE}`
  );
  // Same UTC timestamps in UTC timezone are same calendar day (~13 hours ago)
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-18T02:14:00.000Z',
      '2026-12-18T15:00:00.000Z',
      'UTC'
    ),
    '~13 hours ago'
  );

  // Multi-day gap -> exact days + short date (no imprecise "2 weeks ago" rounding)
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-15T18:00:00.000Z',
      '2026-12-18T20:00:00.000Z',
      tz
    ),
    '3 days ago (Dec 15)'
  );
  assert.equal(
    formatLastConversationEndedPhrase(
      '2026-12-06T23:42:00.000Z', // Dec 6, 6:42 PM EST
      '2026-12-21T16:53:00.000Z', // Dec 21, 11:53 AM EST
      tz
    ),
    '15 days ago (Dec 6)'
  );
  // Cross-year gap includes the year
  assert.equal(
    formatLastConversationEndedPhrase(
      '2025-12-06T23:42:00.000Z',
      '2026-12-21T16:53:00.000Z',
      tz
    ),
    'about a year ago (Dec 6, 2025)'
  );

  // getLatestSavedMessageTimestamp ignores dividers and empty history
  assert.equal(getLatestSavedMessageTimestamp([]), null);
  assert.equal(
    getLatestSavedMessageTimestamp([
      { kind: 'divider', speaker: 'system', timestamp: Date.parse('2026-12-18T20:00:00.000Z') },
    ]),
    null
  );
  const latestTs = getLatestSavedMessageTimestamp([
    {
      kind: 'message',
      speaker: 'user',
      createdAt: '2026-12-17T22:00:00.000Z',
      timestamp: Date.parse('2026-12-17T22:00:00.000Z'),
    },
    {
      kind: 'message',
      speaker: 'model',
      createdAt: '2026-12-18T02:14:00.000Z',
      timestamp: Date.parse('2026-12-18T02:14:00.000Z'),
    },
    {
      kind: 'divider',
      speaker: 'system',
      createdAt: '2026-12-18T15:00:00.000Z',
      timestamp: Date.parse('2026-12-18T15:00:00.000Z'),
    },
  ]);
  assert.equal(latestTs, Date.parse('2026-12-18T02:14:00.000Z'));

  // Fresh call start injects the line right below Current local date & time
  const freshPrompt = composeSystemInstructionWithMemory({
    baseInstruction: 'You are a sharp late-night buddy.',
    personaName: 'Maya',
    now: '2026-12-18T15:00:00.000Z',
    timeZone: tz,
    lastMessageAt: latestTs,
    memoryEnabled: false,
  });
  assert.ok(
    freshPrompt.includes(
      `Current local date & time: Friday, December 18, 2026, 10:00 AM EST.\nLast conversation ended: yesterday at 9:14 PM. ${LAST_CONVERSATION_GAP_RULE}`
    )
  );

  // Mid-call rollover refresh updates ONLY Current local date & time, never injecting/updating Last conversation ended
  const midCallWithoutGap = composeSystemInstructionWithMemory({
    baseInstruction: 'You are a sharp late-night buddy.',
    personaName: 'Maya',
    now: '2026-12-18T15:00:00.000Z',
    timeZone: tz,
    lastMessageAt: null,
    memoryEnabled: false,
  });
  assert.ok(!midCallWithoutGap.includes('Last conversation ended:'));
  const afterRollover = refreshSystemInstructionLocalTime(
    midCallWithoutGap,
    tz,
    '2026-12-18T15:10:00.000Z'
  );
  assert.ok(afterRollover);
  assert.ok(afterRollover.includes('10:10 AM EST'));
  assert.ok(!afterRollover.includes('Last conversation ended:'));
});

test('prepareLiveSeedCaptionsForStart preserves <15m calls, frames 15m-48h gaps, and compacts >=2d stale banter with closing boundary', () => {
  const tz = 'America/New_York';
  const now = '2026-12-21T16:53:00.000Z'; // Dec 21, 11:53 AM EST

  // Empty / divider-only
  assert.deepEqual(prepareLiveSeedCaptionsForStart([], { now, timeZone: tz }), {
    seedCaptions: [],
    displayLines: [],
    gapKind: 'none',
    gapPhrase: '',
  });
  assert.deepEqual(
    prepareLiveSeedCaptionsForStart(
      [{ kind: 'divider', speaker: 'system', text: 'Call ended', createdAt: now }],
      { now, timeZone: tz }
    ),
    { seedCaptions: [], displayLines: [], gapKind: 'none', gapPhrase: '' }
  );

  // Recent (< 15m): raw lines untouched
  const recentCaptions = Array.from({ length: 4 }, (_, idx) => ({
    kind: 'message',
    speaker: idx % 2 === 0 ? 'user' : 'model',
    text: `Recent line ${idx + 1}`,
    createdAt: new Date(Date.parse(now) - (10 - idx) * 60_000).toISOString(),
  }));
  const recentRes = prepareLiveSeedCaptionsForStart(recentCaptions, {
    now,
    timeZone: tz,
    personaName: 'Maya',
  });
  assert.equal(recentRes.gapKind, 'recent');
  assert.equal(recentRes.seedCaptions.length, 4);
  assert.equal(recentRes.seedCaptions[0].text, 'Recent line 1');

  // 38-minute same-day gap (9:46 AM -> 10:24 AM): no duplicate clock timestamp & preserves 28 body turns
  const breakCaptions = Array.from({ length: 30 }, (_, idx) => ({
    kind: 'message',
    speaker: idx % 2 === 0 ? 'user' : 'model',
    text: `Break line ${idx + 1}`,
    createdAt: '2026-12-22T14:46:00.000Z', // 9:46 AM EST
  }));
  const breakRes = prepareLiveSeedCaptionsForStart(breakCaptions, {
    now: '2026-12-22T15:24:00.000Z', // 10:24 AM EST
    timeZone: tz,
    personaName: 'Maya',
    maxLines: 30,
  });
  assert.equal(breakRes.gapKind, 'short_gap');
  assert.equal(breakRes.gapPhrase, '38 minutes ago (9:46 AM)');
  assert.equal(breakRes.seedCaptions.length, 30);
  assert.equal(
    breakRes.seedCaptions[0].text,
    '[Past conversation from Dec 22, 9:46 AM (38 minutes ago) — prior context only]'
  );
  assert.equal(breakRes.seedCaptions[1].text, 'Break line 3');
  assert.equal(breakRes.seedCaptions[28].text, 'Break line 30');
  assert.equal(
    breakRes.seedCaptions[29].text,
    '[End of past history — 38 minutes have passed (last message at 9:46 AM). Brand-new live call starting now on Dec 22, 10:24 AM. Treat messages above as past history only, not turns from this moment.]'
  );

  // Short gap (~5h same day): opening header + raw turns + dedicated closing boundary user line
  const shortGapCaptions = [
    {
      kind: 'message',
      speaker: 'user',
      text: 'Earlier thought',
      createdAt: '2026-12-21T11:30:00.000Z',
    },
    {
      kind: 'message',
      speaker: 'model',
      text: 'Sounds good',
      createdAt: '2026-12-21T11:31:00.000Z',
    },
  ];
  const shortRes = prepareLiveSeedCaptionsForStart(shortGapCaptions, {
    now,
    timeZone: tz,
    personaName: 'Maya',
  });
  assert.equal(shortRes.gapKind, 'short_gap');
  assert.equal(shortRes.seedCaptions.length, 4);
  assert.equal(shortRes.seedCaptions[0].speaker, 'user');
  assert.ok(shortRes.seedCaptions[0].text.includes('~5 hours ago'));
  assert.equal(shortRes.seedCaptions[shortRes.seedCaptions.length - 1].speaker, 'user');
  assert.ok(
    shortRes.seedCaptions[shortRes.seedCaptions.length - 1].text.includes(
      'End of past history — ~5 hours have passed. Brand-new live call starting now on Dec 21, 11:53 AM.'
    )
  );

  // Stale gap (15 days ago — Screenshot #1 scenario): single framed user block + final closing boundary user line
  const staleCaptions = Array.from({ length: 14 }, (_, idx) => ({
    kind: 'message',
    speaker: idx % 2 === 0 ? 'user' : 'model',
    text: idx === 12 ? 'Make me.' : idx === 13 ? 'Get lost.' : `Old line ${idx + 1}`,
    createdAt: '2026-12-06T23:42:00.000Z', // Dec 6, 6:42 PM EST
  }));
  const staleRes = prepareLiveSeedCaptionsForStart(staleCaptions, {
    now,
    timeZone: tz,
    personaName: 'Jax',
    staleMaxLines: 10,
  });
  assert.equal(staleRes.gapKind, 'stale_gap');
  assert.equal(staleRes.gapPhrase, '15 days ago (Dec 6)');
  assert.equal(staleRes.seedCaptions.length, 2);
  assert.equal(staleRes.seedCaptions[0].speaker, 'user');
  assert.equal(staleRes.seedCaptions[1].speaker, 'user');
  assert.ok(staleRes.seedCaptions[0].text.includes('PAST CONVERSATION — Dec 6, 6:42 PM (15 days ago (Dec 6))'));
  assert.ok(staleRes.seedCaptions[0].text.includes('You: Make me.'));
  assert.ok(staleRes.seedCaptions[0].text.includes('Jax: Get lost.'));
  assert.ok(!staleRes.seedCaptions[0].text.includes('Old line 1\n'));
  assert.ok(
    staleRes.seedCaptions[1].text.includes(
      'End of past history — 15 days have passed. Brand-new live call starting now on Dec 21, 11:53 AM.'
    )
  );

  // Text DM temporal boundary wording
  const dmNote = buildTemporalBoundaryNote({
    lastMessageAt: '2026-12-06T23:42:00.000Z',
    now,
    timeZone: tz,
    channel: 'text_dm',
  });
  assert.ok(dmNote.includes('15 days have passed'));
  assert.ok(dmNote.includes('Brand-new text exchange starting now on Dec 21, 11:53 AM.'));
});

test('memory consolidation uses gemini-3.5-flash-lite and parseMemoryConsolidationPayload sanitizes JSON, caps ~400 words, and preserves global memory when null', () => {
  assert.equal(MEMORY_CONSOLIDATION_MODEL, 'gemini-3.5-flash-lite');
  const sys = buildMemoryConsolidationSystemInstruction('Aoede');
  assert.ok(sys.includes('Aoede'));
  assert.ok(sys.includes('400'));

  // Markdown-fenced response with null globalMemory keeps existing global memory untouched
  const fenced = [
    '```json',
    JSON.stringify({
      personaMemory: '- Switched from React 18 to React 19\n- Likes concise replies',
      globalMemory: null,
      callSummary: 'Reviewed Phase 3 memory architecture and finalized the schema.',
    }),
    '```',
  ].join('\n');

  const parsed = parseMemoryConsolidationPayload(fenced, '- Based in Eastern Time');
  assert.equal(parsed.globalMemoryUpdated, false);
  assert.equal(parsed.globalMemory, '- Based in Eastern Time');
  assert.ok(parsed.personaMemory.includes('React 19'));
  assert.equal(
    parsed.callSummary,
    'Reviewed Phase 3 memory architecture and finalized the schema.'
  );

  // Oversized personaMemory is trimmed to <= 400 words
  const hugeWords = Array.from({ length: 480 }, (_, i) => `fact${i}`).join(' ');
  const parsedHuge = parseMemoryConsolidationPayload(
    JSON.stringify({
      personaMemory: hugeWords,
      globalMemory: '- Based in Eastern Time\n- Adopted a cat named Pixel',
      callSummary: 'Talked about adopting a cat named Pixel.',
    }),
    '- Based in Eastern Time'
  );
  const wordCount = parsedHuge.personaMemory.trim().split(/\s+/).length;
  assert.ok(wordCount <= 400, `Expected <= 400 words, got ${wordCount}`);
  assert.equal(parsedHuge.globalMemoryUpdated, true);
  assert.ok(parsedHuge.globalMemory.includes('Pixel'));

  // Rejects invalid / non-object JSON
  assert.throws(() => parseMemoryConsolidationPayload('not json'), /parse/);
  assert.throws(() => parseMemoryConsolidationPayload('[]'), /JSON object/);
});

test('sanitizeTranscriptForConsolidation strips non-text fields and caps to 60 lines', () => {
  const raw = Array.from({ length: 75 }, (_, i) => ({
    speaker: i % 2 === 0 ? 'user' : 'model',
    text: `Turn ${i + 1}`,
    imageDataUrl: 'data:image/jpeg;base64,HUGEPAYLOAD',
    imageThumbnail: 'data:image/jpeg;base64,THUMBNAIL',
  }));
  const cleaned = sanitizeTranscriptForConsolidation(raw, 60);
  assert.equal(cleaned.length, 60);
  assert.equal(cleaned[0].text, 'Turn 16');
  assert.equal(cleaned[59].text, 'Turn 75');
  assert.deepEqual(Object.keys(cleaned[0]).sort(), ['speaker', 'text']);
});

test('sortPersonasForSidebar sorts pinned first, then most recently active descending, and unpinning restores true chronological order', () => {
  const pOld = makePersona({
    id: 'p-old',
    name: 'Old Chat',
    lastMessageAt: '2026-12-10T10:00:00.000Z',
    sortOrder: 0,
  });
  const pRecent = makePersona({
    id: 'p-recent',
    name: 'Recent Chat',
    lastMessageAt: '2026-12-17T09:30:00.000Z',
    sortOrder: 1,
  });
  const pPinnedOlder = makePersona({
    id: 'p-pinned-old',
    name: 'Pinned Older',
    pinned: true,
    lastMessageAt: '2026-12-12T10:00:00.000Z',
    sortOrder: 2,
  });
  const pPinnedNewer = makePersona({
    id: 'p-pinned-new',
    name: 'Pinned Newer',
    pinned: true,
    lastMessageAt: '2026-12-16T10:00:00.000Z',
    sortOrder: 3,
  });
  const pNoMessages = makePersona({
    id: 'p-empty',
    name: 'Never Chatted',
    sortOrder: 0,
  });

  const sorted = sortPersonasForSidebar([pOld, pNoMessages, pPinnedOlder, pRecent, pPinnedNewer]);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['p-pinned-new', 'p-pinned-old', 'p-recent', 'p-old', 'p-empty']
  );

  // Live incoming spoken caption overrides older lastMessageAt immediately
  const pOldWithLiveMsg = {
    ...pOld,
    captions: [makeCaption('c1', 'user', 'Hey!', '2026-12-17T09:50:00.000Z')],
  };
  assert.equal(
    resolvePersonaLastActiveMs(pOldWithLiveMsg),
    Date.parse('2026-12-17T09:50:00.000Z')
  );
  const reSorted = sortPersonasForSidebar([pOldWithLiveMsg, pRecent]);
  assert.deepEqual(
    reSorted.map((p) => p.id),
    ['p-old', 'p-recent']
  );

  // Unpinning via updatePersonaInStore preserves lastMessageAt so persona returns to true chronological spot
  const store = {
    personas: [pRecent, pPinnedOlder, pOld],
    activePersonaId: pRecent.id,
  };
  const unpinnedStore = updatePersonaInStore(store, pPinnedOlder.id, { pinned: false });
  assert.equal(
    unpinnedStore.personas.find((p) => p.id === pPinnedOlder.id)?.lastMessageAt,
    '2026-12-12T10:00:00.000Z'
  );
  assert.deepEqual(
    sortPersonasForSidebar(unpinnedStore.personas).map((p) => p.id),
    ['p-recent', 'p-pinned-old', 'p-old']
  );

  // Sidebar search matches persona name and voiceName case-insensitively
  const filteredByName = filterPersonasByQuery([pOld, pRecent, pPinnedNewer], 'recent');
  assert.deepEqual(filteredByName.map((p) => p.id), ['p-recent']);
  const pGacrux = makePersona({ id: 'p-gacrux', name: 'Marcus', voiceName: 'Gacrux' });
  assert.deepEqual(
    filterPersonasByQuery([pOld, pGacrux], 'gac').map((p) => p.id),
    ['p-gacrux']
  );
});

test('formatRelativeLastActive formats now, minutes, hours, Yesterday, same-year date, and prior-year date', () => {
  const now = new Date(2026, 11, 17, 15, 0, 0).getTime(); // Dec 17, 2026 15:00 local

  assert.equal(formatRelativeLastActive(now - 20_000, now), 'now');
  assert.equal(formatRelativeLastActive(now - 5 * 60_000, now), '5m');
  assert.equal(formatRelativeLastActive(now - 2 * 3_600_000, now), '2h');
  assert.equal(
    formatRelativeLastActive(new Date(2026, 11, 16, 20, 0, 0).getTime(), now),
    'Yesterday'
  );
  assert.equal(
    formatRelativeLastActive(new Date(2026, 11, 15, 11, 0, 0).getTime(), now),
    'Dec 15'
  );
  assert.equal(
    formatRelativeLastActive(new Date(2025, 11, 15, 11, 0, 0).getTime(), now),
    'Dec 15, 2025'
  );
  assert.equal(formatRelativeLastActive(null, now), '');
});

test('splitTextByHighlightQuery splits literal case-insensitive matches safely even with regex special characters', () => {
  const segments = splitTextByHighlightQuery('Use [Live 1] or (Duplex 1) for [live 1] calls', '[live 1]');
  assert.deepEqual(segments, [
    { text: 'Use ', matched: false },
    { text: '[Live 1]', matched: true },
    { text: ' or (Duplex 1) for ', matched: false },
    { text: '[live 1]', matched: true },
    { text: ' calls', matched: false },
  ]);

  assert.deepEqual(splitTextByHighlightQuery('Hello world', ''), [
    { text: 'Hello world', matched: false },
  ]);
});
