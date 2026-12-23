import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCallEndedDivider,
  appendCallMemoryDivider,
  cancelCaptionDeleteConfirm,
  confirmCaptionDelete,
  DELETE_CONFIRM_AUTO_RESET_MS,
  dismissCaptionActions,
  extractSpokenCaptions,
  formatCaptionMessageTimestamp,
  formatCaptionTime,
  INITIAL_CAPTION_ACTION_STATE,
  isCaptionActionsRevealed,
  isDividerEntry,
  requestCaptionDeleteConfirm,
  resolveCaptionDeleteClick,
  shouldToggleCaptionActionsOnBubbleTap,
  splitCaptionBlocks,
  splitTextByHighlightQuery,
  toggleCaptionActionReveal,
} from './captions.ts';
import type { CaptionEntry } from './captions.ts';
import { extractMomentRecall } from './momentRecall.ts';

test('shouldToggleCaptionActionsOnBubbleTap enables touch/pen taps without interfering with links, thumbnails, selection, or mouse', () => {
  // Touch and pen taps on non-interactive message body toggle reveal
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'touch',
      isInteractiveTarget: false,
      hasTextSelection: false,
    }),
    true
  );
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'pen',
      isInteractiveTarget: false,
      hasTextSelection: false,
    }),
    true
  );

  // Fallback for synthetic/coarse-pointer touch clicks without pointerType
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: undefined,
      isCoarsePointer: true,
      isInteractiveTarget: false,
      hasTextSelection: false,
    }),
    true
  );

  // Desktop mouse clicks stay hover/focus-driven rather than sticking revealed
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'mouse',
      isInteractiveTarget: false,
      hasTextSelection: false,
    }),
    false
  );

  // Never interfere with links, buttons, image thumbnails, text selection, or scroll drags
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'touch',
      isInteractiveTarget: true,
      hasTextSelection: false,
    }),
    false
  );
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'touch',
      isInteractiveTarget: false,
      hasTextSelection: true,
    }),
    false
  );
  assert.equal(
    shouldToggleCaptionActionsOnBubbleTap({
      pointerType: 'touch',
      isInteractiveTarget: false,
      hasTextSelection: false,
      movedTooFar: true,
    }),
    false
  );
});

test('toggleCaptionActionReveal reveals on first tap, dismisses on second tap, and switches cleanly between messages', () => {
  assert.equal(isCaptionActionsRevealed(INITIAL_CAPTION_ACTION_STATE, 'msg-1'), false);

  // Tap msg-1 to reveal Copy & Delete
  const revealed1 = toggleCaptionActionReveal(INITIAL_CAPTION_ACTION_STATE, 'msg-1');
  assert.deepEqual(revealed1, {
    activeActionCaptionId: 'msg-1',
    confirmingDeleteCaptionId: null,
  });
  assert.equal(isCaptionActionsRevealed(revealed1, 'msg-1'), true);
  assert.equal(isCaptionActionsRevealed(revealed1, 'msg-2'), false);

  // Arm delete on msg-1, then tap msg-2 -> switches active reveal to msg-2 and clears msg-1 delete confirm
  const armed1 = requestCaptionDeleteConfirm(revealed1, 'msg-1');
  const switchedTo2 = toggleCaptionActionReveal(armed1, 'msg-2');
  assert.deepEqual(switchedTo2, {
    activeActionCaptionId: 'msg-2',
    confirmingDeleteCaptionId: null,
  });
  assert.equal(isCaptionActionsRevealed(switchedTo2, 'msg-1'), false);
  assert.equal(isCaptionActionsRevealed(switchedTo2, 'msg-2'), true);

  // Tap msg-2 again -> dismisses reveal cleanly
  const collapsed = toggleCaptionActionReveal(switchedTo2, 'msg-2');
  assert.deepEqual(collapsed, INITIAL_CAPTION_ACTION_STATE);

  // Tap msg-1 while armed on msg-1 -> collapses both reveal and pending confirmation
  const collapsedArmed = toggleCaptionActionReveal(armed1, 'msg-1');
  assert.deepEqual(collapsedArmed, INITIAL_CAPTION_ACTION_STATE);
});

test('2-step inline delete confirmation requires arming first and never deletes on a single tap', () => {
  assert.equal(DELETE_CONFIRM_AUTO_RESET_MS, 4000);

  // Cannot confirm delete before step 1 arms confirmingDeleteCaptionId
  const premature = confirmCaptionDelete(INITIAL_CAPTION_ACTION_STATE, 'msg-1');
  assert.equal(premature.shouldDelete, false);
  assert.deepEqual(premature.nextState, INITIAL_CAPTION_ACTION_STATE);

  // Desktop hover flow: step 1 arms confirm pill without leaving sticky mobile activeActionCaptionId
  const desktopArmed = requestCaptionDeleteConfirm(INITIAL_CAPTION_ACTION_STATE, 'msg-1');
  assert.deepEqual(desktopArmed, {
    activeActionCaptionId: null,
    confirmingDeleteCaptionId: 'msg-1',
  });
  assert.equal(isCaptionActionsRevealed(desktopArmed, 'msg-1'), true);

  // Confirming a mismatched message ID is rejected
  const wrongId = confirmCaptionDelete(desktopArmed, 'msg-2');
  assert.equal(wrongId.shouldDelete, false);
  assert.deepEqual(wrongId.nextState, desktopArmed);

  // Step 2 confirms deletion and resets state cleanly
  const confirmed = confirmCaptionDelete(desktopArmed, 'msg-1');
  assert.equal(confirmed.shouldDelete, true);
  assert.deepEqual(confirmed.nextState, INITIAL_CAPTION_ACTION_STATE);
});

test('canceling or auto-resetting delete confirmation preserves mobile tap-reveal while cleanly resetting desktop', () => {
  // Mobile flow: tap bubble -> tap trash -> cancel / 4s timeout -> Copy & Delete remain revealed
  const mobileRevealed = toggleCaptionActionReveal(INITIAL_CAPTION_ACTION_STATE, 'msg-1');
  const mobileArmed = requestCaptionDeleteConfirm(mobileRevealed, 'msg-1');
  assert.deepEqual(mobileArmed, {
    activeActionCaptionId: 'msg-1',
    confirmingDeleteCaptionId: 'msg-1',
  });

  // Canceling a non-matching caption ID is a no-op
  assert.deepEqual(cancelCaptionDeleteConfirm(mobileArmed, 'msg-other'), mobileArmed);

  // Canceling msg-1 clears only confirmingDeleteCaptionId
  const mobileCanceled = cancelCaptionDeleteConfirm(mobileArmed, 'msg-1');
  assert.deepEqual(mobileCanceled, {
    activeActionCaptionId: 'msg-1',
    confirmingDeleteCaptionId: null,
  });

  // Outside tap / Escape dismisses everything
  assert.deepEqual(dismissCaptionActions(), INITIAL_CAPTION_ACTION_STATE);

  // Desktop flow: arm -> mouse-leave / 4s timeout -> fully hidden again
  const desktopArmed = requestCaptionDeleteConfirm(INITIAL_CAPTION_ACTION_STATE, 'msg-2');
  const desktopCanceled = cancelCaptionDeleteConfirm(desktopArmed, 'msg-2');
  assert.deepEqual(desktopCanceled, INITIAL_CAPTION_ACTION_STATE);
  assert.equal(isCaptionActionsRevealed(desktopCanceled, 'msg-2'), false);
});

test('appendCallEndedDivider formats durations with 12-hour AM/PM clock and avoids duplicate trailing dividers', () => {
  const at501pm = new Date(2026, 11, 20, 17, 1, 0).getTime();
  const expectedClock = formatCaptionTime(at501pm);
  assert.equal(expectedClock, '5:01 PM');

  const openMessages: CaptionEntry[] = [
    {
      id: 'u-1',
      speaker: 'user',
      text: 'All right, I am going to recall you, okay?',
      timestamp: at501pm - 10_000,
      createdAt: new Date(at501pm - 10_000).toISOString(),
      isFinal: true,
      kind: 'message',
    },
    {
      id: 'm-1',
      speaker: 'model',
      text: 'Got it. I will be right here.',
      timestamp: at501pm - 2_000,
      createdAt: new Date(at501pm - 2_000).toISOString(),
      isFinal: false,
      kind: 'message',
    },
  ];

  // 49m call
  const with49m = appendCallEndedDivider(openMessages, 49 * 60 + 12, at501pm);
  assert.equal(with49m.length, 3);
  assert.equal(with49m[1].isFinal, true);
  assert.equal(with49m[2].speaker, 'system');
  assert.equal(with49m[2].kind, 'divider');
  assert.equal(with49m[2].isFinal, true);
  assert.equal(isDividerEntry(with49m[2]), true);
  assert.equal(with49m[2].text, 'Call ended · 49m · 5:01 PM');

  // Calling again does not append a duplicate trailing Call ended divider
  const deduped = appendCallEndedDivider(with49m, 49 * 60 + 15, at501pm + 3_000);
  assert.equal(deduped.length, 3);
  assert.equal(deduped[2].text, 'Call ended · 49m · 5:01 PM');

  // 1h 12m call
  const with1h12m = appendCallEndedDivider(openMessages, 72 * 60 + 5, at501pm);
  assert.equal(with1h12m[2].text, 'Call ended · 1h 12m · 5:01 PM');

  // Exact 1h call omits redundant 0m
  const with1h = appendCallEndedDivider(openMessages, 3600, at501pm);
  assert.equal(with1h[2].text, 'Call ended · 1h · 5:01 PM');

  // Short call (< 60s) shows seconds
  const with18s = appendCallEndedDivider(openMessages, 18, at501pm);
  assert.equal(with18s[2].text, 'Call ended · 18s · 5:01 PM');

  // 0s edge case omits duration segment
  const with0s = appendCallEndedDivider(openMessages, 0, at501pm);
  assert.equal(with0s[2].text, 'Call ended · 5:01 PM');

  // Starting a new call later does NOT overwrite the Call ended divider
  const afterNextCall = appendCallMemoryDivider(with49m, at501pm + 60_000);
  assert.equal(afterNextCall.length, 4);
  assert.equal(afterNextCall[2].text, 'Call ended · 49m · 5:01 PM');
  assert.equal(afterNextCall[3].text, 'New call started (memory loaded)');
});

test('formatCaptionMessageTimestamp keeps today crisp and adds date for yesterday, older, and cross-year messages', () => {
  const now = new Date(2026, 11, 21, 11, 53, 0).getTime(); // Dec 21, 2026 11:53 AM local
  const todayMsg = new Date(2026, 11, 21, 9, 5, 0).getTime();
  const yesterdayMsg = new Date(2026, 11, 20, 18, 42, 0).getTime();
  const dec6Msg = new Date(2026, 11, 6, 18, 42, 0).getTime();
  const lastYearMsg = new Date(2025, 11, 6, 18, 42, 0).getTime();

  assert.equal(formatCaptionMessageTimestamp(todayMsg, now), '9:05 AM');
  assert.equal(formatCaptionMessageTimestamp(yesterdayMsg, now), 'Yesterday, 6:42 PM');
  assert.equal(formatCaptionMessageTimestamp(dec6Msg, now), 'Dec 6, 6:42 PM');
  assert.equal(formatCaptionMessageTimestamp(lastYearMsg, now), 'Dec 6, 2025, 6:42 PM');
  // formatCaptionTime stays pure 12h clock time
  assert.equal(formatCaptionTime(dec6Msg), '6:42 PM');
});

test('appendCallEndedDivider is excluded from extractSpokenCaptions and extractMomentRecall', () => {
  const now = new Date(2026, 11, 20, 17, 1, 0).getTime();
  const entries = appendCallEndedDivider(
    [
      {
        id: 'u-1',
        speaker: 'user',
        text: 'That game wrecked me',
        timestamp: now - 30_000,
        createdAt: new Date(now - 30_000).toISOString(),
        isFinal: true,
        kind: 'message',
      },
      {
        id: 'm-1',
        speaker: 'model',
        text: 'Worth every second though.',
        timestamp: now - 10_000,
        createdAt: new Date(now - 10_000).toISOString(),
        isFinal: true,
        kind: 'message',
      },
    ],
    2940,
    now
  );

  const spoken = extractSpokenCaptions(entries, 30);
  assert.equal(spoken.length, 2);
  assert.equal(spoken.some((line) => line.text.includes('Call ended')), false);

  const recall = extractMomentRecall({
    targetMessageId: 'u-1',
    captions: entries,
    roomPersonaName: 'Maya',
    now,
  });
  assert.ok(recall);
  assert.equal(recall.excerptLines.length, 2);
  assert.equal(recall.excerptText.includes('Call ended'), false);
});

test('splitCaptionBlocks handles plain fast path, fenced code blocks, CRLF, nested backticks, and unclosed streaming fences', () => {
  // Empty and plain prose fast path
  assert.deepEqual(splitCaptionBlocks(''), []);
  assert.deepEqual(splitCaptionBlocks('line 1\nline 2'), [{ type: 'text', text: 'line 1\nline 2' }]);

  // Inline triple-backtick mid-sentence stays prose (never swallowed as a block fence)
  assert.deepEqual(splitCaptionBlocks('Use ```foo``` inline here'), [
    { type: 'text', text: 'Use ```foo``` inline here' },
  ]);

  // Single fenced code block with language tag, prose before/after, and CRLF line endings
  const parsed = splitCaptionBlocks(
    'Before line\r\n```TypeScript\r\nconst a = 1;\r\n  const b = `ok`;\r\n```\r\nAfter line'
  );
  assert.deepEqual(parsed, [
    { type: 'text', text: 'Before line' },
    { type: 'code', language: 'typescript', code: 'const a = 1;\n  const b = `ok`;', isClosed: true },
    { type: 'text', text: 'After line' },
  ]);

  // Search highlighting continues working cleanly inside parsed code blocks
  assert.deepEqual(splitTextByHighlightQuery(parsed[1].type === 'code' ? parsed[1].code : '', 'const b'), [
    { text: 'const a = 1;\n  ', matched: false },
    { text: 'const b', matched: true },
    { text: ' = `ok`;', matched: false },
  ]);

  // Multiple blocks + no-language fence + 4-backtick outer fence containing ``` inside
  const multi = splitCaptionBlocks('````md\n```js\nconsole.log(1)\n```\n````\n```\nplain\n```');
  assert.deepEqual(multi, [
    { type: 'code', language: 'md', code: '```js\nconsole.log(1)\n```', isClosed: true },
    { type: 'code', language: null, code: 'plain', isClosed: true },
  ]);

  // Unclosed fence during live streaming renders safely with isClosed: false
  const streaming = splitCaptionBlocks('Here is a snippet:\n```py\ndef hi():\n    return 42');
  assert.deepEqual(streaming, [
    { type: 'text', text: 'Here is a snippet:' },
    { type: 'code', language: 'py', code: 'def hi():\n    return 42', isClosed: false },
  ]);

  // Bare unclosed opening fence with no lines yet never throws or drops prose
  assert.deepEqual(splitCaptionBlocks('Wait:\n```js'), [
    { type: 'text', text: 'Wait:' },
    { type: 'code', language: 'js', code: '', isClosed: false },
  ]);
});

test('resolveCaptionDeleteClick supports Discord-style Shift+Click instant delete while keeping 2-step confirm for normal clicks and ineligible messages', () => {
  // Normal click arms 2-step confirmation without deleting
  const normal = resolveCaptionDeleteClick(INITIAL_CAPTION_ACTION_STATE, 'msg-1', {
    shiftKey: false,
    canInstantDelete: true,
  });
  assert.equal(normal.shouldDelete, false);
  assert.deepEqual(normal.nextState, {
    activeActionCaptionId: null,
    confirmingDeleteCaptionId: 'msg-1',
  });

  // Shift+Click on an eligible message skips confirmation, deletes immediately, and clears any open confirm state
  const armedOther = requestCaptionDeleteConfirm(INITIAL_CAPTION_ACTION_STATE, 'msg-other');
  const instant = resolveCaptionDeleteClick(armedOther, 'msg-1', {
    shiftKey: true,
    canInstantDelete: true,
  });
  assert.equal(instant.shouldDelete, true);
  assert.deepEqual(instant.nextState, INITIAL_CAPTION_ACTION_STATE);

  // Shift+Click when not eligible (e.g. streaming or read-only) NEVER instant-deletes
  const blocked = resolveCaptionDeleteClick(INITIAL_CAPTION_ACTION_STATE, 'msg-stream', {
    shiftKey: true,
    canInstantDelete: false,
  });
  assert.equal(blocked.shouldDelete, false);
  assert.equal(blocked.nextState.confirmingDeleteCaptionId, 'msg-stream');
});
