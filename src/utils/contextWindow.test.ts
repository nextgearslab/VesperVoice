import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionEntry } from './captions.ts';
import {
  advanceLiveContextOnCompression,
  computeContextWindowBoundary,
  createEmptyLiveContextState,
  createLiveContextOnConnect,
} from './contextWindow.ts';
import { DEFAULT_TEXT_CHAT_CONTEXT_WINDOW } from './textChat.ts';

function makeMsg(index: number, speaker: 'user' | 'model' = index % 2 === 1 ? 'user' : 'model'): CaptionEntry {
  const ts = 1_766_000_000_000 + index * 1000;
  return {
    id: `m-${index}`,
    speaker,
    text: `Message number ${index}`,
    timestamp: ts,
    createdAt: new Date(ts).toISOString(),
    isFinal: true,
    kind: 'message',
  };
}

function makeDivider(index: number): CaptionEntry {
  const ts = 1_766_000_000_000 + index * 1000 + 500;
  return {
    id: `div-${index}`,
    speaker: 'system',
    text: 'New call started (memory loaded)',
    timestamp: ts,
    createdAt: new Date(ts).toISOString(),
    isFinal: true,
    kind: 'divider',
  };
}

test('Off-Call Text DM hides boundary on short chats (<= 28 non-system messages even with dividers)', () => {
  assert.equal(DEFAULT_TEXT_CHAT_CONTEXT_WINDOW, 28);

  const captions: CaptionEntry[] = [];
  for (let i = 1; i <= 28; i += 1) {
    captions.push(makeMsg(i));
    if (i % 7 === 0) captions.push(makeDivider(i));
  }

  const boundary = computeContextWindowBoundary({
    captions,
    composerMode: 'text_dm',
    isViewingActiveLive1: false,
    viewedPersonaId: 'p1',
  });
  assert.equal(boundary, null);
});

test('Off-Call Text DM anchors strictly before the last 28 non-system messages', () => {
  const captions: CaptionEntry[] = [];
  for (let i = 1; i <= 35; i += 1) {
    captions.push(makeMsg(i));
    if (i === 10 || i === 25) captions.push(makeDivider(i));
  }

  const boundary = computeContextWindowBoundary({
    captions,
    composerMode: 'text_dm',
    isViewingActiveLive1: false,
    viewedPersonaId: 'p1',
  });

  assert.ok(boundary);
  assert.equal(boundary.mode, 'text_dm');
  assert.equal(boundary.isEstimate, false);
  // 35 total non-system msgs -> last 28 are m-8..m-35 -> 7 msgs outside (m-1..m-7)
  assert.equal(boundary.beforeCaptionId, 'm-8');
  assert.equal(boundary.messagesOutsideCount, 7);
  assert.equal(boundary.messagesInsideCount, 28);
  assert.equal(boundary.label, 'Text DM Context · last 28 msgs');
});

test('Live 1 pre-compression hides boundary when entire chat fits in 30-line seed', () => {
  const captions = Array.from({ length: 20 }, (_, i) => makeMsg(i + 1));
  const state = createLiveContextOnConnect(captions, 'p1', 20);

  const boundary = computeContextWindowBoundary({
    captions,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: state,
  });

  assert.equal(boundary, null);
});

test('Live 1 pre-compression anchors strictly at 30-line seed / session start boundary', () => {
  const captions = Array.from({ length: 50 }, (_, i) => makeMsg(i + 1));
  const sessionStartMs = 1_766_000_999_000;
  const state = createLiveContextOnConnect(captions, 'p1', 30, sessionStartMs);
  assert.equal(state.sessionStartedAtMs, sessionStartMs);

  // Add 4 new live turns after connecting
  const extended = [...captions, makeMsg(51), makeMsg(52), makeMsg(53), makeMsg(54)];

  const boundary = computeContextWindowBoundary({
    captions: extended,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: state,
  });

  assert.ok(boundary);
  assert.equal(boundary.mode, 'live_session_start');
  assert.equal(boundary.isEstimate, false);
  // Last 30 of 50 were m-21..m-50 -> anchor stays pinned at m-21
  assert.equal(boundary.beforeCaptionId, 'm-21');
  assert.equal(boundary.messagesOutsideCount, 20);
  assert.equal(boundary.messagesInsideCount, 34);
  assert.equal(boundary.label, 'Live Context · session start');
});

test('Live 1 fresh 0-seed session above older history anchors at the first new turn', () => {
  const older = Array.from({ length: 12 }, (_, i) => makeMsg(i + 1));
  const state = createLiveContextOnConnect(older, 'p1', 0);

  // Before any new turn arrives, no boundary renders yet
  assert.equal(
    computeContextWindowBoundary({
      captions: older,
      composerMode: 'live_call',
      isViewingActiveLive1: true,
      viewedPersonaId: 'p1',
      liveContextState: state,
    }),
    null
  );

  // First new turn arrives -> anchors strictly at m-13
  const withNewTurn = [...older, makeMsg(13)];
  const boundary = computeContextWindowBoundary({
    captions: withNewTurn,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: state,
  });

  assert.ok(boundary);
  assert.equal(boundary.beforeCaptionId, 'm-13');
  assert.equal(boundary.mode, 'live_session_start');
  assert.equal(boundary.label, 'Live Context · session start');
});

test('Live 1 post-compression shifts proportionally forward (afterTokens / beforeTokens) and labels honestly', () => {
  // Fresh call started on empty chat, now 20 turns deep
  const emptyState = createLiveContextOnConnect([], 'p1', 0);
  const twentyTurns = Array.from({ length: 20 }, (_, i) => makeMsg(i + 1));

  // Pre-compression: all 20 turns fit -> hidden
  assert.equal(
    computeContextWindowBoundary({
      captions: twentyTurns,
      composerMode: 'live_call',
      isViewingActiveLive1: true,
      viewedPersonaId: 'p1',
      liveContextState: emptyState,
    }),
    null
  );

  // Compression #1: 14,000 -> 8,000 (ratio = 0.5714 -> keep round(20 * 0.5714) = 11 -> anchor m-10)
  const compressed1 = advanceLiveContextOnCompression(emptyState, twentyTurns, 14_000, 8_000);
  const b1 = computeContextWindowBoundary({
    captions: twentyTurns,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: compressed1,
  });

  assert.ok(b1);
  assert.equal(b1.mode, 'live_compressed_estimate');
  assert.equal(b1.isEstimate, true);
  assert.equal(b1.label, '~ Est. Live Context · 14k→8k sliding window');
  assert.equal(b1.beforeCaptionId, 'm-10');
  assert.equal(b1.messagesOutsideCount, 9);
  assert.equal(b1.messagesInsideCount, 11);
  assert.match(b1.tooltipText, /audio, vision frames/i);
  assert.match(b1.tooltipText, /Living Memory/i);

  // Add 15 more turns (now 26 active turns m-10..m-35), then Compression #2: 14,100 -> 8,050
  const thirtyFiveTurns = Array.from({ length: 35 }, (_, i) => makeMsg(i + 1));
  const compressed2 = advanceLiveContextOnCompression(compressed1, thirtyFiveTurns, 14_100, 8_050);
  const b2 = computeContextWindowBoundary({
    captions: thirtyFiveTurns,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: compressed2,
  });

  assert.ok(b2);
  assert.equal(compressed2.compressionCount, 2);
  // keep = round(26 * (8050/14100)) = round(14.84) = 15 -> anchor m-21
  assert.equal(b2.beforeCaptionId, 'm-21');
  assert.equal(b2.messagesOutsideCount, 20);
  assert.equal(b2.messagesInsideCount, 15);

  // Deleting the exact anchored caption falls back cleanly to the next surviving caption by timestamp
  const withoutM21 = thirtyFiveTurns.filter((c) => c.id !== 'm-21');
  const bAfterDelete = computeContextWindowBoundary({
    captions: withoutM21,
    composerMode: 'live_call',
    isViewingActiveLive1: true,
    viewedPersonaId: 'p1',
    liveContextState: compressed2,
  });
  assert.ok(bAfterDelete);
  assert.equal(bAfterDelete.beforeCaptionId, 'm-22');
});

test('Active Duplex 1 call returns null (no misleading boundary)', () => {
  const captions = Array.from({ length: 40 }, (_, i) => makeMsg(i + 1));
  const boundary = computeContextWindowBoundary({
    captions,
    composerMode: 'duplex_locked',
    isViewingActiveLive1: false,
    viewedPersonaId: 'p1',
    liveContextState: createEmptyLiveContextState(),
  });
  assert.equal(boundary, null);
});
