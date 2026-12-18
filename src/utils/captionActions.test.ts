import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cancelCaptionDeleteConfirm,
  confirmCaptionDelete,
  DELETE_CONFIRM_AUTO_RESET_MS,
  dismissCaptionActions,
  INITIAL_CAPTION_ACTION_STATE,
  isCaptionActionsRevealed,
  requestCaptionDeleteConfirm,
  shouldToggleCaptionActionsOnBubbleTap,
  toggleCaptionActionReveal,
} from './captions.ts';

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
