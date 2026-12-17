import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMemoryConsolidationSystemInstruction,
  composeSystemInstructionWithMemory,
  MEMORY_CONSOLIDATION_MODEL,
  parseMemoryConsolidationPayload,
  sanitizeTranscriptForConsolidation,
} from '../server/memoryEngine';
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

test('composeSystemInstructionWithMemory composes 3 layers cleanly, respects useGlobalMemory toggle, and caps summaries at 5 latest', () => {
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
  // Keeps only the 5 newest (#3..#7), excluding oldest (#1 and #2)
  assert.ok(!withGlobal.includes('Call recap #1'));
  assert.ok(!withGlobal.includes('Call recap #2'));
  assert.ok(withGlobal.includes('[2026-12-03] Call recap #3'));
  assert.ok(withGlobal.includes('[2026-12-07] Call recap #7'));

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
  assert.ok(withoutGlobal.includes('Call recap #1'));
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
