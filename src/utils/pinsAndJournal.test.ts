import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionEntry } from './captions.ts';
import {
  filterCallSummaries,
  formatCallJournalDuration,
  normalizeCallSummaryEntry,
  resolveCallSummaryJumpState,
} from './memoryHelpers.ts';
import type { CallSummaryEntry } from './memoryHelpers.ts';
import {
  loadLocalMemoryStore,
  MEMORY_STORAGE_KEY,
  saveLocalMemoryStore,
} from './memoryStorage.ts';
import {
  createPinnedMessageFromCaption,
  dedupeAndSortPinnedMessages,
  filterPinnedMessages,
  findLatestPinnableModelCaption,
  formatPinToastPreview,
  isPinnableCaption,
  loadLocalPinnedMessages,
  PINNED_MESSAGES_STORAGE_KEY,
  pruneOrphanedLocalPins,
  removePinnedMessage,
  sanitizePinnedMessageEntry,
  saveLocalPinnedMessages,
  sortPinnedMessages,
  togglePinnedMessageInList,
  upsertPinnedMessage,
} from './pinnedMessages.ts';
import type { PinnedMessageEntry } from './pinnedMessages.ts';
import type { StorageLike } from './settingsStorage.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeCaption(overrides: Partial<CaptionEntry> = {}): CaptionEntry {
  return {
    id: overrides.id ?? 'msg-1',
    speaker: overrides.speaker ?? 'model',
    text: overrides.text ?? 'Hello world',
    timestamp: overrides.timestamp ?? Date.parse('2026-12-18T15:00:00.000Z'),
    createdAt: overrides.createdAt ?? '2026-12-18T15:00:00.000Z',
    isFinal: overrides.isFinal ?? true,
    kind: overrides.kind ?? 'message',
    ...(overrides.cameoSpeaker ? { cameoSpeaker: overrides.cameoSpeaker } : {}),
    ...(overrides.imageThumbnail ? { imageThumbnail: overrides.imageThumbnail } : {}),
    ...(overrides.imageFullUrl ? { imageFullUrl: overrides.imageFullUrl } : {}),
  };
}

// ---- Pinned Messages Unit Tests ----

test('isPinnableCaption rejects dividers, system rows, streaming captions, and empty rows', () => {
  assert.equal(isPinnableCaption(null), false);
  assert.equal(isPinnableCaption(undefined), false);
  assert.equal(
    isPinnableCaption(makeCaption({ speaker: 'system', kind: 'divider', text: 'New call' })),
    false
  );
  assert.equal(
    isPinnableCaption(makeCaption({ speaker: 'user', kind: 'divider', text: 'Divider' })),
    false
  );
  assert.equal(isPinnableCaption(makeCaption({ isFinal: false, text: 'Streaming...' })), false);
  assert.equal(isPinnableCaption(makeCaption({ text: '   ' })), false);

  assert.equal(isPinnableCaption(makeCaption({ speaker: 'user', text: 'Remember this' })), true);
  assert.equal(
    isPinnableCaption(
      makeCaption({
        speaker: 'user',
        text: '',
        imageThumbnail: 'data:image/jpeg;base64,abc',
      })
    ),
    true
  );
});

test('sortPinnedMessages and dedupeAndSortPinnedMessages order newest-pinned-first and dedupe cleanly', () => {
  const raw: PinnedMessageEntry[] = [
    {
      id: 'm1',
      messageId: 'm1',
      role: 'user',
      text: 'Older pin',
      hasImage: false,
      createdAt: '2026-12-17T10:00:00.000Z',
      pinnedAt: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'm2',
      messageId: 'm2',
      role: 'model',
      text: 'Newest pin',
      hasImage: true,
      createdAt: '2026-12-17T09:00:00.000Z',
      pinnedAt: '2026-12-18T12:00:00.000Z',
    },
    {
      id: 'm1',
      messageId: 'm1',
      role: 'user',
      text: 'Older pin refreshed',
      hasImage: false,
      createdAt: '2026-12-17T10:00:00.000Z',
      pinnedAt: '2026-12-18T13:00:00.000Z',
    },
  ];

  const deduped = dedupeAndSortPinnedMessages(raw);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].messageId, 'm1');
  assert.equal(deduped[0].text, 'Older pin refreshed');
  assert.equal(deduped[1].messageId, 'm2');

  // Deterministic tie-breaking on identical pinnedAt
  const tied = sortPinnedMessages([
    { ...deduped[0], messageId: 'a', id: 'a', pinnedAt: '2026-12-18T12:00:00.000Z', createdAt: '2026-12-18T11:00:00.000Z' },
    { ...deduped[0], messageId: 'b', id: 'b', pinnedAt: '2026-12-18T12:00:00.000Z', createdAt: '2026-12-18T11:00:00.000Z' },
  ]);
  assert.deepEqual(
    tied.map((x) => x.messageId),
    ['b', 'a']
  );
});

test('togglePinnedMessageInList, upsertPinnedMessage, and removePinnedMessage behave idempotently', () => {
  const c1 = makeCaption({ id: 'msg-1', speaker: 'user', text: 'First pin' });
  const c2 = makeCaption({
    id: 'msg-2',
    speaker: 'model',
    text: 'Second pin',
    imageThumbnail: 'data:image/jpeg;base64,xyz',
  });

  const step1 = togglePinnedMessageInList([], c1, '2026-12-18T10:00:00.000Z');
  assert.equal(step1.pinned, true);
  assert.equal(step1.nextPins.length, 1);
  assert.equal(step1.nextPins[0].messageId, 'msg-1');

  const step2 = togglePinnedMessageInList(step1.nextPins, c2, '2026-12-18T10:05:00.000Z');
  assert.equal(step2.pinned, true);
  assert.deepEqual(
    step2.nextPins.map((p) => p.messageId),
    ['msg-2', 'msg-1']
  );
  assert.equal(step2.nextPins[0].hasImage, true);

  // Idempotent upsert preserves original pinnedAt
  const rePinnedC1 = createPinnedMessageFromCaption(c1, '2026-12-18T11:00:00.000Z')!;
  const afterUpsert = upsertPinnedMessage(step2.nextPins, rePinnedC1);
  assert.equal(afterUpsert.length, 2);
  assert.equal(afterUpsert.find((p) => p.messageId === 'msg-1')?.pinnedAt, '2026-12-18T10:00:00.000Z');

  // Toggle again unpins cleanly
  const step3 = togglePinnedMessageInList(afterUpsert, c2);
  assert.equal(step3.pinned, false);
  assert.deepEqual(
    step3.nextPins.map((p) => p.messageId),
    ['msg-1']
  );

  // Removing nonexistent ID returns the same reference
  assert.equal(removePinnedMessage(step3.nextPins, 'nonexistent'), step3.nextPins);
});

test('local-only pinned messages storage roundtrip, orphan pruning, and corrupt JSON resilience', () => {
  const storage = createMemoryStorage();
  const c1 = makeCaption({ id: 'u1', speaker: 'user', text: 'Keep me' });
  const c2 = makeCaption({ id: 'm1', speaker: 'model', text: 'Deleted later' });
  const pin1 = createPinnedMessageFromCaption(c1, '2026-12-18T10:00:00.000Z')!;
  const pin2 = createPinnedMessageFromCaption(c2, '2026-12-18T10:01:00.000Z')!;

  saveLocalPinnedMessages({ 'persona-a': [pin1, pin2], 'persona-empty': [] }, storage);
  const loaded = loadLocalPinnedMessages(storage);
  assert.deepEqual(Object.keys(loaded), ['persona-a']);
  assert.deepEqual(
    loaded['persona-a'].map((p) => p.messageId),
    ['m1', 'u1']
  );

  // Orphan pruning removes pins whose underlying message was deleted in local-only mode
  const pruned = pruneOrphanedLocalPins(loaded['persona-a'], [c1]);
  assert.deepEqual(
    pruned.map((p) => p.messageId),
    ['u1']
  );

  // Corrupt JSON fails gracefully to empty object
  storage.setItem(PINNED_MESSAGES_STORAGE_KEY, '{invalid-json');
  assert.deepEqual(loadLocalPinnedMessages(storage), {});

  // sanitizePinnedMessageEntry supports snake_case DB rows
  const fromSnake = sanitizePinnedMessageEntry({
    message_id: 'msg-99',
    role: 'model',
    text: 'Snake case test',
    has_image: true,
    created_at: '2026-12-18T08:00:00.000Z',
    pinned_at: '2026-12-18T09:00:00.000Z',
  });
  assert.ok(fromSnake);
  assert.equal(fromSnake.messageId, 'msg-99');
  assert.equal(fromSnake.hasImage, true);
});

// ---- Clickable Daily Call Journal Unit Tests ----

test('normalizeCallSummaryEntry handles new Call Journal fields, snake_case rows, and legacy null recaps', () => {
  const modern = normalizeCallSummaryEntry(
    {
      id: 'sum-1',
      personaId: 'p1',
      mode: 'live',
      summary: 'Planned the weekend hike and compared camera lenses.',
      durationSeconds: 8880,
      messageCount: 42,
      startMessageId: 'user-1700000000-1',
      startedAt: '2026-12-18T14:00:00.000Z',
      createdAt: '2026-12-18T16:28:00.000Z',
    },
    'fallback'
  );
  assert.ok(modern);
  assert.equal(modern.startMessageId, 'user-1700000000-1');
  assert.equal(modern.startedAt, '2026-12-18T14:00:00.000Z');
  assert.equal(modern.durationSeconds, 8880);
  assert.equal(modern.startMessageAvailable, true);

  // Legacy recap without startMessageId / startedAt defaults gracefully to null
  const legacy = normalizeCallSummaryEntry(
    {
      id: 'sum-legacy',
      mode: 'duplex',
      summary: 'Chatted about synth patches.',
      durationSeconds: -12,
      messageCount: 6,
      createdAt: '2026-11-10T20:00:00.000Z',
    },
    'p1'
  );
  assert.ok(legacy);
  assert.equal(legacy.personaId, 'p1');
  assert.equal(legacy.durationSeconds, 0);
  assert.equal(legacy.startMessageId, null);
  assert.equal(legacy.startedAt, null);
  assert.equal(legacy.startMessageAvailable, false);

  // Snake_case DB row where anchor message was deleted
  const deletedAnchor = normalizeCallSummaryEntry(
    {
      id: 'sum-deleted',
      persona_id: 'p2',
      mode: 'live',
      summary: 'Debugged WebSocket rollover.',
      duration_seconds: 915,
      message_count: 14,
      start_message_id: 'msg-gone',
      started_at: '2026-12-17T18:00:00.000Z',
      start_message_exists: false,
      created_at: '2026-12-17T18:15:15.000Z',
    },
    'fallback'
  );
  assert.ok(deletedAnchor);
  assert.equal(deletedAnchor.startMessageId, 'msg-gone');
  assert.equal(deletedAnchor.startMessageAvailable, false);
});

test('formatCallJournalDuration formats durations cleanly and hides non-positive values', () => {
  assert.equal(formatCallJournalDuration(0), null);
  assert.equal(formatCallJournalDuration(-5), null);
  assert.equal(formatCallJournalDuration(undefined), null);
  assert.equal(formatCallJournalDuration(42), '42s');
  assert.equal(formatCallJournalDuration(60), '1m');
  assert.equal(formatCallJournalDuration(840), '14m');
  assert.equal(formatCallJournalDuration(2 * 3600 + 28 * 60), '2h 28m');
});

test('resolveCallSummaryJumpState distinguishes jumpable, legacy, and deleted anchor states', () => {
  const validSummary: CallSummaryEntry = {
    id: 's1',
    personaId: 'p1',
    mode: 'live',
    summary: 'Talked through architecture.',
    durationSeconds: 1800,
    messageCount: 12,
    createdAt: '2026-12-18T12:30:00.000Z',
    startMessageId: 'msg-start-1',
    startedAt: '2026-12-18T12:00:00.000Z',
    startMessageAvailable: true,
  };

  // Synced mode allows deep-history jump even if anchor isn't currently in loaded captions
  assert.deepEqual(
    resolveCallSummaryJumpState(validSummary, {
      isSyncedMode: true,
      loadedCaptionIds: new Set(['msg-newer']),
    }),
    { canJump: true, unavailableReason: null }
  );

  // Local-only mode detects when the local anchor message was deleted
  assert.deepEqual(
    resolveCallSummaryJumpState(validSummary, {
      isSyncedMode: false,
      loadedCaptionIds: new Set(['msg-newer']),
    }),
    { canJump: false, unavailableReason: 'deleted' }
  );
  assert.deepEqual(
    resolveCallSummaryJumpState(validSummary, {
      isSyncedMode: false,
      loadedCaptionIds: new Set(['msg-start-1']),
    }),
    { canJump: true, unavailableReason: null }
  );

  // DB-verified deleted anchor
  assert.deepEqual(
    resolveCallSummaryJumpState({ ...validSummary, startMessageAvailable: false }, { isSyncedMode: true }),
    { canJump: false, unavailableReason: 'deleted' }
  );

  // Legacy recap without startMessageId
  assert.deepEqual(
    resolveCallSummaryJumpState({ startMessageId: null, startMessageAvailable: false }),
    { canJump: false, unavailableReason: 'legacy' }
  );
});

test('local memoryStorage persists Call Journal startMessageId and startedAt and filterCallSummaries searches duration', () => {
  const storage = createMemoryStorage();
  const entry: CallSummaryEntry = {
    id: 'sum-local-1',
    personaId: 'p1',
    mode: 'live',
    summary: 'Late-night movie discussion.',
    durationSeconds: 2 * 3600 + 28 * 60,
    messageCount: 22,
    createdAt: '2026-12-18T22:28:00.000Z',
    startMessageId: 'user-call-open-1',
    startedAt: '2026-12-18T20:00:00.000Z',
    startMessageAvailable: true,
  };

  saveLocalMemoryStore(
    {
      global: { content: '', updatedAt: null },
      byPersona: {
        p1: {
          memory: {
            personaId: 'p1',
            content: '',
            items: [],
            memoryEnabled: true,
            autoUpdate: true,
            useGlobalMemory: true,
            injectRecaps: false,
            updatedAt: null,
          },
          summaries: [entry],
        },
      },
    },
    storage
  );

  assert.ok(storage.getItem(MEMORY_STORAGE_KEY));
  const reloaded = loadLocalMemoryStore(storage);
  const reloadedSummary = reloaded.byPersona.p1.summaries[0];
  assert.equal(reloadedSummary.startMessageId, 'user-call-open-1');
  assert.equal(reloadedSummary.startedAt, '2026-12-18T20:00:00.000Z');
  assert.equal(reloadedSummary.durationSeconds, 2 * 3600 + 28 * 60);

  // filterCallSummaries matches formatted duration ("2h 28m")
  const filtered = filterCallSummaries([reloadedSummary], '2h 28m', { timeZone: 'UTC' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].summary.id, 'sum-local-1');
});

test('findLatestPinnableModelCaption skips streaming, transient, cameo, divider, and user entries', () => {
  const captions: CaptionEntry[] = [
    makeCaption({ id: 'model-1', speaker: 'model', text: 'First solid quote' }),
    makeCaption({ id: 'model-2', speaker: 'model', text: 'Second finalized quote' }),
    makeCaption({
      id: 'model-cameo-3',
      speaker: 'model',
      text: 'Cameo line',
      cameoSpeaker: { personaId: 'p2', name: 'Troll', color: '#ff0000' },
    }),
    makeCaption({ id: 'user-4', speaker: 'user', text: 'User reply after model' }),
    makeCaption({ id: 'sys-5', speaker: 'system', kind: 'divider', text: 'Divider' }),
    makeCaption({ id: 'model-6', speaker: 'model', text: '   ' }),
    makeCaption({ id: 'temp-model-7', speaker: 'model', text: 'Temp optimistic' }),
    makeCaption({ id: 'pending-8', speaker: 'model', text: 'Pending optimistic' }),
    makeCaption({ id: 'streaming-9', speaker: 'model', text: 'Streaming draft' }),
    makeCaption({ id: 'model-10', speaker: 'model', isFinal: false, text: 'Half-streamed...' }),
  ];

  const picked = findLatestPinnableModelCaption(captions);
  assert.ok(picked);
  assert.equal(picked.id, 'model-2');

  assert.equal(findLatestPinnableModelCaption([]), null);
  assert.equal(findLatestPinnableModelCaption(null), null);
  assert.equal(
    findLatestPinnableModelCaption([makeCaption({ id: 'user-1', speaker: 'user', text: 'Only user' })]),
    null
  );
});

test('formatPinToastPreview collapses whitespace, truncates cleanly, and labels image-only entries', () => {
  assert.equal(
    formatPinToastPreview(makeCaption({ text: '  Hello\n  world   from Maya  ' }), 48),
    'Hello world from Maya'
  );
  assert.equal(
    formatPinToastPreview(
      makeCaption({ text: 'This is a very long quote that definitely exceeds our compact toast limit.' }),
      24
    ),
    'This is a very long quo…'
  );
  assert.equal(
    formatPinToastPreview(
      makeCaption({ text: '   ', imageThumbnail: 'data:image/jpeg;base64,abc' })
    ),
    'Image attachment'
  );
});

test('filterPinnedMessages filters by text, speaker label, and image flag cleanly', () => {
  const pins: PinnedMessageEntry[] = [
    {
      id: 'p1',
      messageId: 'p1',
      role: 'model',
      text: 'Remember the rainy cafe in Kyoto',
      hasImage: false,
      createdAt: '2026-12-17T10:00:00.000Z',
      pinnedAt: '2026-12-18T10:00:00.000Z',
    },
    {
      id: 'p2',
      messageId: 'p2',
      role: 'user',
      text: 'Check out this desk setup',
      hasImage: true,
      createdAt: '2026-12-17T11:00:00.000Z',
      pinnedAt: '2026-12-18T11:00:00.000Z',
    },
    {
      id: 'p3',
      messageId: 'p3',
      role: 'model',
      text: 'Best synthwave playlist ever',
      hasImage: false,
      createdAt: '2026-12-17T12:00:00.000Z',
      pinnedAt: '2026-12-18T12:00:00.000Z',
    },
  ];

  assert.equal(filterPinnedMessages(pins, '', 'Maya').length, 3);
  assert.equal(filterPinnedMessages(pins, '   ', 'Maya').length, 3);
  assert.deepEqual(
    filterPinnedMessages(pins, 'KYOTO', 'Maya').map((p) => p.messageId),
    ['p1']
  );
  assert.deepEqual(
    filterPinnedMessages(pins, 'you', 'Maya').map((p) => p.messageId),
    ['p2']
  );
  assert.deepEqual(
    filterPinnedMessages(pins, 'maya', 'Maya').map((p) => p.messageId),
    ['p1', 'p3']
  );
  assert.deepEqual(
    filterPinnedMessages(pins, 'image', 'Maya').map((p) => p.messageId),
    ['p2']
  );
  assert.deepEqual(filterPinnedMessages(pins, 'nonexistent', 'Maya'), []);
});
