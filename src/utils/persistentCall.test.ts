import assert from 'node:assert/strict';
import test from 'node:test';
import type { Persona } from './personaStorage.ts';
import {
  formatMiniCallStatus,
  resolveCallOwnership,
  resolveCallSwitchPrompt,
  shouldAllowMidCallMessaging,
  shouldAllowQuickModeSwitch,
  shouldEndCallOnPersonaMutation,
  shouldSyncLiveInstructionOnEdit,
} from './persistentCall.ts';

function makePersona(overrides: Partial<Persona> & { id: string; name: string }): Persona {
  return {
    voiceName: 'Aoede',
    mode: 'live',
    avatarColor: '#5865F2',
    avatarIcon: 'sparkles',
    systemInstruction: `You are ${overrides.name}.`,
    captions: [],
    resumptionHandle: null,
    ...overrides,
  };
}

const PERSONA_A = makePersona({ id: 'p-a', name: 'Vesper', mode: 'live' });
const PERSONA_B = makePersona({ id: 'p-b', name: 'Nova', mode: 'duplex' });
const PERSONA_C = makePersona({ id: 'p-c', name: 'Kai', mode: 'live' });
const ALL_PERSONAS = [PERSONA_A, PERSONA_B, PERSONA_C];

// ---------------------------------------------------------------------------
// 1. Call vs View Ownership Resolution
// ---------------------------------------------------------------------------

test('resolveCallOwnership tracks selectedPersona while idle', () => {
  const state = resolveCallOwnership({
    selectedPersonaId: 'p-b',
    callPersonaId: null,
    isCallActive: false,
    personas: ALL_PERSONAS,
  });

  assert.equal(state.selectedPersona?.id, 'p-b');
  assert.equal(state.callPersona?.id, 'p-b');
  assert.equal(state.activeCallPersonaId, null);
  assert.equal(state.isViewingCallPersona, false);
  assert.equal(state.isBrowsingOtherDuringCall, false);
});

test('resolveCallOwnership keeps callPersona pinned to callPersonaId while viewing another persona', () => {
  const sameView = resolveCallOwnership({
    selectedPersonaId: 'p-a',
    callPersonaId: 'p-a',
    isCallActive: true,
    personas: ALL_PERSONAS,
  });
  assert.equal(sameView.selectedPersona?.id, 'p-a');
  assert.equal(sameView.callPersona?.id, 'p-a');
  assert.equal(sameView.activeCallPersonaId, 'p-a');
  assert.equal(sameView.isViewingCallPersona, true);
  assert.equal(sameView.isBrowsingOtherDuringCall, false);

  const browsingOther = resolveCallOwnership({
    selectedPersonaId: 'p-b',
    callPersonaId: 'p-a',
    isCallActive: true,
    personas: ALL_PERSONAS,
  });
  assert.equal(browsingOther.selectedPersona?.id, 'p-b');
  assert.equal(browsingOther.callPersona?.id, 'p-a');
  assert.equal(browsingOther.activeCallPersonaId, 'p-a');
  assert.equal(browsingOther.isViewingCallPersona, false);
  assert.equal(browsingOther.isBrowsingOtherDuringCall, true);
});

test('resolveCallOwnership falls back safely if callPersonaId is missing', () => {
  const state = resolveCallOwnership({
    selectedPersonaId: 'p-b',
    callPersonaId: 'deleted-id',
    isCallActive: true,
    personas: ALL_PERSONAS,
  });

  assert.equal(state.selectedPersona?.id, 'p-b');
  assert.equal(state.callPersona?.id, 'p-b');
  assert.equal(state.activeCallPersonaId, 'p-b');
  assert.equal(state.isViewingCallPersona, true);
  assert.equal(state.isBrowsingOtherDuringCall, false);
});

// ---------------------------------------------------------------------------
// 2. Persona Mutation Guards (Strict Isolation)
// ---------------------------------------------------------------------------

test('shouldEndCallOnPersonaMutation never drops active call when browsing, creating, duplicating, or modifying an idle persona', () => {
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'select_persona',
      nextPersonaId: 'p-b',
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', { type: 'create_persona' }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'duplicate_persona',
      sourcePersonaId: 'p-a',
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'reset_persona',
      targetPersonaId: 'p-b',
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'delete_persona',
      targetPersonaId: 'p-b',
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'edit_persona_mode',
      targetPersonaId: 'p-b',
      modeChanged: true,
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'import_backup',
      importedPersonaIds: ['p-b', 'p-c'],
      nextPersonaIds: ['p-a', 'p-b', 'p-c'],
    }),
    false
  );
});

test('shouldEndCallOnPersonaMutation ends call when resetting, deleting, overwriting, changing mode of callPersonaId, or logging out', () => {
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'reset_persona',
      targetPersonaId: 'p-a',
    }),
    true
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'delete_persona',
      targetPersonaId: 'p-a',
    }),
    true
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'edit_persona_mode',
      targetPersonaId: 'p-a',
      modeChanged: true,
    }),
    true
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'edit_persona_mode',
      targetPersonaId: 'p-a',
      modeChanged: false,
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'import_backup',
      importedPersonaIds: ['p-a'],
      nextPersonaIds: ['p-a', 'p-b'],
    }),
    true
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-a', {
      type: 'import_backup',
      importedPersonaIds: ['p-c'],
      nextPersonaIds: ['p-b', 'p-c'],
    }),
    true
  );
  assert.equal(shouldEndCallOnPersonaMutation(true, 'p-a', { type: 'logout' }), true);
  assert.equal(shouldEndCallOnPersonaMutation(false, 'p-a', { type: 'logout' }), false);
});

// ---------------------------------------------------------------------------
// 3. Live Instruction Sync, Quick Mode Switch & Mid-Call Messaging Guards
// ---------------------------------------------------------------------------

test('shouldSyncLiveInstructionOnEdit syncs only edits to callPersonaId without mode change', () => {
  assert.equal(
    shouldSyncLiveInstructionOnEdit({
      isCallActive: true,
      callPersonaId: 'p-a',
      editedPersonaId: 'p-b',
      modeChanged: false,
      instructionChanged: true,
      renamed: false,
    }),
    false
  );
  assert.equal(
    shouldSyncLiveInstructionOnEdit({
      isCallActive: true,
      callPersonaId: 'p-a',
      editedPersonaId: 'p-a',
      modeChanged: false,
      instructionChanged: true,
      renamed: false,
    }),
    true
  );
  assert.equal(
    shouldSyncLiveInstructionOnEdit({
      isCallActive: true,
      callPersonaId: 'p-a',
      editedPersonaId: 'p-a',
      modeChanged: false,
      instructionChanged: false,
      renamed: true,
    }),
    true
  );
  assert.equal(
    shouldSyncLiveInstructionOnEdit({
      isCallActive: true,
      callPersonaId: 'p-a',
      editedPersonaId: 'p-a',
      modeChanged: true,
      instructionChanged: true,
      renamed: false,
    }),
    false
  );
});

test('shouldAllowQuickModeSwitch permits switching an idle viewed persona mid-call, but blocks callPersonaId', () => {
  assert.equal(
    shouldAllowQuickModeSwitch({
      isCallActive: true,
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-b',
      currentMode: 'duplex',
      nextMode: 'live',
    }),
    true
  );
  assert.equal(
    shouldAllowQuickModeSwitch({
      isCallActive: true,
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-a',
      currentMode: 'live',
      nextMode: 'duplex',
    }),
    false
  );
  assert.equal(
    shouldAllowQuickModeSwitch({
      isCallActive: false,
      callPersonaId: null,
      viewedPersonaId: 'p-a',
      currentMode: 'live',
      nextMode: 'live',
    }),
    false
  );
});

test('shouldAllowMidCallMessaging strictly blocks typing/image-paste while viewing another persona', () => {
  assert.equal(
    shouldAllowMidCallMessaging({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-a',
    }),
    true
  );
  assert.equal(
    shouldAllowMidCallMessaging({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-b',
    }),
    false
  );
  assert.equal(
    shouldAllowMidCallMessaging({
      isCallActive: true,
      callStatus: 'reconnecting',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-a',
    }),
    false
  );
});

// ---------------------------------------------------------------------------
// 4. Switch Call Confirmation Prompt & Mini Panel Status Formatting
// ---------------------------------------------------------------------------

test('resolveCallSwitchPrompt returns inline confirmation when viewing another persona during an active call', () => {
  const switchPrompt = resolveCallSwitchPrompt({
    isCallActive: true,
    callPersonaId: 'p-a',
    callPersonaName: 'Vesper',
    viewedPersonaId: 'p-b',
    viewedPersonaName: 'Nova',
  });
  assert.equal(switchPrompt.mode, 'confirm_switch');
  assert.equal(switchPrompt.buttonLabel, 'Switch Call to Nova');
  assert.equal(switchPrompt.confirmMessage, 'End call with Vesper and call Nova?');

  const idlePrompt = resolveCallSwitchPrompt({
    isCallActive: false,
    callPersonaId: null,
    callPersonaName: null,
    viewedPersonaId: 'p-b',
    viewedPersonaName: 'Nova',
  });
  assert.equal(idlePrompt.mode, 'start_direct');
  assert.equal(idlePrompt.buttonLabel, 'Start Call');
  assert.equal(idlePrompt.confirmMessage, null);
});

test('formatMiniCallStatus produces concise live labels for all call phases', () => {
  assert.equal(
    formatMiniCallStatus({ callPhase: 'speaking', isMuted: false, userTalking: false }).label,
    'Speaking'
  );
  assert.equal(
    formatMiniCallStatus({ callPhase: 'listening', isMuted: false, userTalking: false }).label,
    'Listening'
  );
  assert.equal(
    formatMiniCallStatus({ callPhase: 'listening', isMuted: true, userTalking: false }).label,
    'Muted'
  );
  assert.equal(
    formatMiniCallStatus({ callPhase: 'listening', isMuted: false, userTalking: true }).label,
    'You · Speaking'
  );
  const connecting = formatMiniCallStatus({
    callPhase: 'connecting',
    isMuted: false,
    userTalking: false,
  });
  assert.equal(connecting.label, 'Connecting...');
  assert.equal(connecting.showSpinner, true);

  const reconnecting = formatMiniCallStatus({
    callPhase: 'reconnecting',
    isMuted: false,
    userTalking: false,
  });
  assert.equal(reconnecting.label, 'Reconnecting...');
  assert.equal(reconnecting.showSpinner, true);
});
