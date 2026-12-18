import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCaptionDelta,
  appendTrackedCaption,
  appendUserImageCaption,
  appendUserTextCaption,
  computeHonestMessageCounts,
  countNonDividerCaptions,
  deleteCaptionById,
  extractSpokenCaptions,
  formatMessageCount,
  getOldestPaginationCursor,
  parsePaginationCursorTimestamp,
  prependOlderCaptions,
  reconcileTotalMessageCountOnCaptionsChange,
  startTrackedCaption,
} from './captions.ts';
import type { CaptionEntry } from './captions.ts';
import {
  clearPersonaChatInStore,
  createStarterPersonas,
  updatePersonaInStore,
} from './personaStorage.ts';
import type { PersonaStoreState } from './personaStorage.ts';
import { trimTextChatHistory } from './textChat.ts';

function makeCaption(
  id: string,
  timestamp: number,
  speaker: 'user' | 'model' | 'system' = 'user',
  text = `Line ${id}`,
  extra: Partial<CaptionEntry> = {}
): CaptionEntry {
  return {
    id,
    speaker,
    text,
    timestamp,
    createdAt: new Date(timestamp).toISOString(),
    isFinal: true,
    kind: speaker === 'system' ? 'divider' : 'message',
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. Keyset Pagination Cursor Parsing & Extraction
// ---------------------------------------------------------------------------

test('parsePaginationCursorTimestamp parses ms numbers, ms strings, and ISO timestamps', () => {
  const expectedMs = Date.UTC(2026, 11, 18, 12, 0, 0, 123);

  const fromNum = parsePaginationCursorTimestamp(expectedMs);
  assert.ok(fromNum instanceof Date);
  assert.equal(fromNum.getTime(), expectedMs);

  const fromNumericString = parsePaginationCursorTimestamp(String(expectedMs));
  assert.ok(fromNumericString instanceof Date);
  assert.equal(fromNumericString.getTime(), expectedMs);

  const fromIso = parsePaginationCursorTimestamp('2026-12-18T12:00:00.123Z');
  assert.ok(fromIso instanceof Date);
  assert.equal(fromIso.getTime(), expectedMs);

  assert.equal(parsePaginationCursorTimestamp(''), null);
  assert.equal(parsePaginationCursorTimestamp('   '), null);
  assert.equal(parsePaginationCursorTimestamp('not-a-timestamp'), null);
  assert.equal(parsePaginationCursorTimestamp(0), null);
  assert.equal(parsePaginationCursorTimestamp(-100), null);
  assert.equal(parsePaginationCursorTimestamp(Number.NaN), null);
  assert.equal(parsePaginationCursorTimestamp(null), null);
});

test('getOldestPaginationCursor selects oldest entry with deterministic id tie-breaking', () => {
  assert.equal(getOldestPaginationCursor([]), null);

  const t0 = Date.UTC(2026, 11, 18, 10, 0, 0);
  const entries = [
    makeCaption('msg-b', t0, 'user', 'Second at same ms'),
    makeCaption('msg-a', t0, 'model', 'First at same ms'),
    makeCaption('msg-c', t0 + 1000, 'user', 'Later turn'),
  ];

  const cursor = getOldestPaginationCursor(entries);
  assert.deepEqual(cursor, {
    beforeCreatedAt: new Date(t0).toISOString(),
    beforeId: 'msg-a',
  });
});

// ---------------------------------------------------------------------------
// 2. Prepend Merge, Deduplication & Duplicate-Timestamp Ordering
// ---------------------------------------------------------------------------

test('prependOlderCaptions deduplicates overlapping ids, preserves existing entries, and orders duplicate timestamps', () => {
  const t1 = Date.UTC(2026, 11, 17, 9, 0, 0);
  const t2 = Date.UTC(2026, 11, 17, 10, 0, 0);

  const existing = [
    makeCaption('m-3', t2, 'user', 'Existing overlapping row', {
      imageThumbnail: 'data:image/jpeg;base64,THUMB',
      imageFullUrl: 'data:image/jpeg;base64,FULL768',
    }),
    makeCaption('m-4', t2 + 1000, 'model', 'Latest reply'),
  ];

  // Unsorted older page with duplicate timestamp (m-2 & m-1 both at t1), a duplicate id inside page,
  // and an overlapping id 'm-3' already loaded on the client.
  const olderPage = [
    makeCaption('m-2', t1, 'model', 'Second at t1'),
    makeCaption('m-1', t1, 'user', 'First at t1'),
    makeCaption('m-1', t1, 'user', 'Duplicate in older page'),
    makeCaption('m-3', t2, 'user', 'Server copy without imageFullUrl'),
  ];

  const merged = prependOlderCaptions(existing, olderPage);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['m-1', 'm-2', 'm-3', 'm-4']
  );
  // Existing entry with client-side imageFullUrl is preserved untouched
  assert.equal(merged[2].imageFullUrl, 'data:image/jpeg;base64,FULL768');

  // Empty or duplicate-only page returns same reference
  assert.equal(prependOlderCaptions(existing, []), existing);
  assert.equal(prependOlderCaptions(existing, [makeCaption('m-3', t2)]), existing);
});

// ---------------------------------------------------------------------------
// 3. Non-Destructive Caption Appending After Older Pages (> 300 Lines)
// ---------------------------------------------------------------------------

test('appending new voice/text/image/tracked turns never re-chops loaded history back to 300 lines', () => {
  const baseTs = Date.UTC(2026, 11, 10, 12, 0, 0);
  const initial300: CaptionEntry[] = Array.from({ length: 300 }, (_, i) =>
    makeCaption(
      `m-${String(201 + i).padStart(4, '0')}`,
      baseTs + (201 + i) * 1000,
      i % 2 === 0 ? 'user' : 'model',
      `Recent line ${201 + i}`
    )
  );
  const older200: CaptionEntry[] = Array.from({ length: 200 }, (_, i) =>
    makeCaption(
      `m-${String(1 + i).padStart(4, '0')}`,
      baseTs + (1 + i) * 1000,
      i % 2 === 0 ? 'user' : 'model',
      `Older line ${1 + i}`
    )
  );

  let entries = prependOlderCaptions(initial300, older200);
  assert.equal(entries.length, 500);
  assert.equal(entries[0].id, 'm-0001');
  assert.equal(entries[499].id, 'm-0500');

  // Append via every live/text/image/Duplex helper — NONE may trim back to 300
  entries = appendCaptionDelta(entries, 'user', 'Live voice line 501', true, baseTs + 600_000);
  assert.equal(entries.length, 501);

  entries = appendUserTextCaption(entries, 'Typed text line 502', baseTs + 601_000);
  assert.equal(entries.length, 502);

  entries = appendUserImageCaption(
    entries,
    'data:image/jpeg;base64,THUMB',
    'Shared an image',
    baseTs + 602_000,
    'data:image/jpeg;base64,FULL'
  );
  assert.equal(entries.length, 503);

  entries = startTrackedCaption(entries, 'duplex-504', 'model', baseTs + 603_000, 'tr_504');
  entries = appendTrackedCaption(
    entries,
    'duplex-504',
    'model',
    'Duplex response 504',
    true,
    baseTs + 603_500,
    'tr_504'
  );
  assert.equal(entries.length, 504);

  entries = appendTrackedCaption(
    entries,
    'duplex-505',
    'user',
    'Duplex user 505',
    true,
    baseTs + 604_000,
    'tr_505'
  );
  assert.equal(entries.length, 505);
  assert.equal(entries[0].id, 'm-0001', 'Oldest loaded message must remain preserved');

  // Live 1 30-line re-seed & Text DM 28-message rolling window invariants remain untouched
  const liveSeed = extractSpokenCaptions(entries, 30);
  assert.equal(liveSeed.length, 30);
  assert.equal(liveSeed[29].text, 'Duplex user 505');

  const dmWindow = trimTextChatHistory(entries);
  assert.equal(dmWindow.length, 28);
  assert.equal(dmWindow[27].text, 'Duplex user 505');
});

// ---------------------------------------------------------------------------
// 4. Honest Message Counts & Store Reconciliation
// ---------------------------------------------------------------------------

test('computeHonestMessageCounts and formatMessageCount report loaded, total, and remaining counts accurately', () => {
  const baseTs = Date.UTC(2026, 11, 15, 10, 0, 0);
  const loaded300: CaptionEntry[] = Array.from({ length: 300 }, (_, i) =>
    makeCaption(`c-${i + 1}`, baseTs + i * 1000, i % 2 === 0 ? 'user' : 'model')
  );
  const withDividers: CaptionEntry[] = [
    ...loaded300,
    makeCaption('div-1', baseTs + 400_000, 'system', 'New call started (memory loaded)'),
  ];

  assert.equal(countNonDividerCaptions(withDividers), 300);
  assert.equal(formatMessageCount(1428), '1,428');
  assert.equal(formatMessageCount(0), '0');

  const initialCounts = computeHonestMessageCounts({
    captions: withDividers,
    totalMessageCount: 1428,
    hasOlderMessages: true,
  });
  assert.deepEqual(initialCounts, {
    loadedCount: 300,
    totalCount: 1428,
    remainingCount: 1128,
    hasOlder: true,
  });

  // When server confirms no older pages exist, hasOlder is strictly false
  const allLoadedCounts = computeHonestMessageCounts({
    captions: withDividers,
    totalMessageCount: 300,
    hasOlderMessages: false,
  });
  assert.deepEqual(allLoadedCounts, {
    loadedCount: 300,
    totalCount: 300,
    remainingCount: 0,
    hasOlder: false,
  });

  // Local fallback mode (no server totalMessageCount) uses full loaded count
  const localCounts = computeHonestMessageCounts({ captions: withDividers });
  assert.deepEqual(localCounts, {
    loadedCount: 300,
    totalCount: 300,
    remainingCount: 0,
    hasOlder: false,
  });
});

test('reconcileTotalMessageCountOnCaptionsChange and personaStorage keep counts honest across turns, deletes, pagination, and resets', () => {
  const baseTs = Date.UTC(2026, 11, 16, 10, 0, 0);
  const starters = createStarterPersonas();
  const initial300: CaptionEntry[] = Array.from({ length: 300 }, (_, i) =>
    makeCaption(`p-${i + 1}`, baseTs + (1129 + i) * 1000, i % 2 === 0 ? 'user' : 'model')
  );

  let store: PersonaStoreState = {
    personas: starters.map((p, idx) =>
      idx === 0
        ? {
            ...p,
            captions: initial300,
            totalMessageCount: 1428,
            hasOlderMessages: true,
          }
        : p
    ),
    activePersonaId: starters[0].id,
  };
  const personaId = starters[0].id;

  // 1. New turn appended (+1) -> totalMessageCount bumps from 1428 to 1429, remaining stays 1128
  const afterNewTurn = appendUserTextCaption(
    store.personas[0].captions,
    'Hello again',
    baseTs + 2_000_000
  );
  store = updatePersonaInStore(store, personaId, { captions: afterNewTurn });
  assert.equal(store.personas[0].totalMessageCount, 1429);
  assert.equal(store.personas[0].hasOlderMessages, true);
  assert.equal(
    computeHonestMessageCounts({
      captions: store.personas[0].captions,
      totalMessageCount: store.personas[0].totalMessageCount,
      hasOlderMessages: store.personas[0].hasOlderMessages,
    }).remainingCount,
    1128
  );

  // 2. Delete a single message (-1) -> totalMessageCount drops from 1429 to 1428
  const afterDelete = deleteCaptionById(store.personas[0].captions, 'p-300');
  store = updatePersonaInStore(store, personaId, { captions: afterDelete });
  assert.equal(store.personas[0].totalMessageCount, 1428);
  assert.equal(store.personas[0].hasOlderMessages, true);

  // 3. Load 200 older messages (explicit totalMessageCount from server prevents double-adding)
  const older200: CaptionEntry[] = Array.from({ length: 200 }, (_, i) =>
    makeCaption(`old-${i + 1}`, baseTs + (929 + i) * 1000, i % 2 === 0 ? 'user' : 'model')
  );
  const merged = prependOlderCaptions(store.personas[0].captions, older200);
  store = updatePersonaInStore(store, personaId, {
    captions: merged,
    totalMessageCount: 1428,
    hasOlderMessages: true,
  });
  assert.equal(store.personas[0].captions.length, 500);
  assert.equal(store.personas[0].totalMessageCount, 1428);
  assert.equal(
    computeHonestMessageCounts({
      captions: store.personas[0].captions,
      totalMessageCount: store.personas[0].totalMessageCount,
      hasOlderMessages: store.personas[0].hasOlderMessages,
    }).remainingCount,
    928
  );

  // 4. Streaming delta on an existing bubble does NOT bump totalMessageCount
  const reconciledNoDelta = reconcileTotalMessageCountOnCaptionsChange({
    prevCaptions: store.personas[0].captions,
    nextCaptions: [
      ...store.personas[0].captions.slice(0, -1),
      { ...store.personas[0].captions[499], text: 'Updated streaming text' },
    ],
    prevTotalMessageCount: 1428,
    prevHasOlderMessages: true,
  });
  assert.equal(reconciledNoDelta.totalMessageCount, 1428);

  // 5. Clear Chat / Full Reset resets captions, totalMessageCount, and hasOlderMessages to 0 / false
  store = clearPersonaChatInStore(store, personaId);
  assert.equal(store.personas[0].captions.length, 0);
  assert.equal(store.personas[0].totalMessageCount, 0);
  assert.equal(store.personas[0].hasOlderMessages, false);
});
