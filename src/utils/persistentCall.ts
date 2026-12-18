import type { CallPhase, CallStatus } from '../hooks/useLiveVoiceCall';
import type { Persona, PersonaMode } from './personaStorage';

export interface CallOwnershipInput {
  selectedPersonaId: string;
  callPersonaId: string | null;
  isCallActive: boolean;
  personas: Persona[];
}

export interface CallOwnershipState {
  selectedPersona: Persona | null;
  callPersona: Persona | null;
  /** Non-null only while a call is active and its owner exists (or falls back). */
  activeCallPersonaId: string | null;
  /** True when a call is active AND the user is currently viewing the call persona. */
  isViewingCallPersona: boolean;
  /** True when a call is active AND the user is browsing a different persona. */
  isBrowsingOtherDuringCall: boolean;
}

/**
 * Resolves the viewed persona (`selectedPersona`) independently from the active
 * voice call owner (`callPersona`). While idle (`!isCallActive`), `callPersona`
 * tracks `selectedPersona` so Start Call targets the currently viewed persona.
 */
export function resolveCallOwnership(input: CallOwnershipInput): CallOwnershipState {
  const { selectedPersonaId, callPersonaId, isCallActive, personas } = input;
  const selectedPersona =
    personas.find((p) => p.id === selectedPersonaId) ?? personas[0] ?? null;

  if (!isCallActive) {
    return {
      selectedPersona,
      callPersona: selectedPersona,
      activeCallPersonaId: null,
      isViewingCallPersona: false,
      isBrowsingOtherDuringCall: false,
    };
  }

  const matchedCallPersona = callPersonaId
    ? personas.find((p) => p.id === callPersonaId) ?? null
    : null;
  const resolvedCallPersona = matchedCallPersona ?? selectedPersona;
  const activeCallPersonaId = resolvedCallPersona?.id ?? null;
  const isViewingCallPersona = Boolean(
    activeCallPersonaId && selectedPersona && activeCallPersonaId === selectedPersona.id
  );
  const isBrowsingOtherDuringCall = Boolean(
    activeCallPersonaId && selectedPersona && activeCallPersonaId !== selectedPersona.id
  );

  return {
    selectedPersona,
    callPersona: resolvedCallPersona,
    activeCallPersonaId,
    isViewingCallPersona,
    isBrowsingOtherDuringCall,
  };
}

export type PersonaMutationEvent =
  | { type: 'select_persona'; nextPersonaId: string }
  | { type: 'create_persona' }
  | { type: 'duplicate_persona'; sourcePersonaId: string }
  | { type: 'reset_persona'; targetPersonaId: string }
  | { type: 'delete_persona'; targetPersonaId: string }
  | { type: 'edit_persona_mode'; targetPersonaId: string; modeChanged: boolean }
  | { type: 'import_backup'; importedPersonaIds: string[]; nextPersonaIds: string[] }
  | { type: 'logout' };

/**
 * Pure transition guard determining whether a persona or UI mutation should
 * terminate an active voice call.
 *
 * Discord-style persistent calls:
 * - Browsing, creating, duplicating, resetting, deleting, or editing an IDLE persona
 *   NEVER interrupts an active call belonging to `callPersonaId`.
 * - Resetting, deleting, overwriting via backup, or changing the engine mode of
 *   `callPersonaId` (or logging out) cleanly ends the active call.
 */
export function shouldEndCallOnPersonaMutation(
  isCallActive: boolean,
  callPersonaId: string | null,
  event: PersonaMutationEvent
): boolean {
  if (!isCallActive) return false;

  switch (event.type) {
    case 'select_persona':
    case 'create_persona':
    case 'duplicate_persona':
      return false;
    case 'reset_persona':
    case 'delete_persona':
      return Boolean(callPersonaId && event.targetPersonaId === callPersonaId);
    case 'edit_persona_mode':
      return Boolean(
        callPersonaId && event.targetPersonaId === callPersonaId && event.modeChanged
      );
    case 'import_backup':
      if (!callPersonaId) return false;
      return (
        event.importedPersonaIds.includes(callPersonaId) ||
        !event.nextPersonaIds.includes(callPersonaId)
      );
    case 'logout':
      return true;
  }
}

/**
 * Returns true only when editing the persona that currently owns an active call
 * without changing its engine mode (so Live 1 hot-syncs the updated instruction).
 */
export function shouldSyncLiveInstructionOnEdit(input: {
  isCallActive: boolean;
  callPersonaId: string | null;
  editedPersonaId: string;
  modeChanged: boolean;
  instructionChanged: boolean;
  renamed: boolean;
}): boolean {
  if (!input.isCallActive || !input.callPersonaId) return false;
  if (input.editedPersonaId !== input.callPersonaId) return false;
  if (input.modeChanged) return false;
  return input.instructionChanged || input.renamed;
}

/**
 * Allows switching a viewed persona between Live 1 and Duplex 1 whenever that
 * specific persona is NOT the one currently on an active call.
 */
export function shouldAllowQuickModeSwitch(input: {
  isCallActive: boolean;
  callPersonaId: string | null;
  viewedPersonaId: string;
  currentMode: PersonaMode;
  nextMode: PersonaMode;
}): boolean {
  if (input.currentMode === input.nextMode) return false;
  if (input.isCallActive && input.callPersonaId === input.viewedPersonaId) {
    return false;
  }
  return true;
}

/**
 * Strict isolation guard for mid-call text messaging, image upload, and global
 * Ctrl+V image paste: only permitted when the active call is connected AND the
 * user is currently viewing `callPersonaId`.
 */
export function shouldAllowMidCallMessaging(input: {
  isCallActive: boolean;
  callStatus: CallStatus;
  callPersonaId: string | null;
  viewedPersonaId: string;
}): boolean {
  return Boolean(
    input.isCallActive &&
      input.callStatus === 'connected' &&
      input.callPersonaId &&
      input.callPersonaId === input.viewedPersonaId
  );
}

export interface CallSwitchPromptState {
  mode: 'start_direct' | 'confirm_switch';
  buttonLabel: string;
  confirmMessage: string | null;
}

/**
 * Computes the primary call action label and inline confirmation prompt for the
 * currently viewed persona. Prevents accidental drops when another call is live.
 */
export function resolveCallSwitchPrompt(input: {
  isCallActive: boolean;
  callPersonaId: string | null;
  callPersonaName: string | null;
  viewedPersonaId: string;
  viewedPersonaName: string;
}): CallSwitchPromptState {
  const viewedName = input.viewedPersonaName.trim() || 'this persona';
  if (
    input.isCallActive &&
    input.callPersonaId &&
    input.callPersonaId !== input.viewedPersonaId
  ) {
    const currentName = (input.callPersonaName ?? '').trim() || 'current call';
    return {
      mode: 'confirm_switch',
      buttonLabel: `Switch Call to ${viewedName}`,
      confirmMessage: `End call with ${currentName} and call ${viewedName}?`,
    };
  }

  return {
    mode: 'start_direct',
    buttonLabel: 'Start Call',
    confirmMessage: null,
  };
}

export interface MiniCallStatusMeta {
  label: string;
  dotClass: string;
  textClass: string;
  showSpinner: boolean;
}

/**
 * Compact, glanceable live status readout for the Discord-style Mini Active Call Panel.
 */
export function formatMiniCallStatus(input: {
  callPhase: CallPhase;
  isMuted: boolean;
  userTalking: boolean;
}): MiniCallStatusMeta {
  const { callPhase, isMuted, userTalking } = input;
  switch (callPhase) {
    case 'speaking':
      return {
        label: 'Speaking',
        dotClass: 'bg-[#23A55A]',
        textClass: 'text-[#57F287]',
        showSpinner: false,
      };
    case 'connecting':
      return {
        label: 'Connecting...',
        dotClass: 'bg-[#949BA4]',
        textClass: 'text-[#B5BAC1]',
        showSpinner: true,
      };
    case 'loading_memory':
      return {
        label: 'Loading memory...',
        dotClass: 'bg-[#9BA6FA]',
        textClass: 'text-[#9BA6FA]',
        showSpinner: true,
      };
    case 'thinking':
      return {
        label: 'Thinking...',
        dotClass: 'bg-[#9BA6FA]',
        textClass: 'text-[#9BA6FA]',
        showSpinner: true,
      };
    case 'searching':
      return {
        label: 'Searching...',
        dotClass: 'bg-[#7DD3FC]',
        textClass: 'text-[#7DD3FC]',
        showSpinner: false,
      };
    case 'waiting_on_google':
      return {
        label: 'Waiting...',
        dotClass: 'bg-[#F0B232]',
        textClass: 'text-[#F0B232]',
        showSpinner: true,
      };
    case 'reconnecting':
      return {
        label: 'Reconnecting...',
        dotClass: 'bg-[#F0B232]',
        textClass: 'text-[#F0B232]',
        showSpinner: true,
      };
    case 'rolling_over':
      return {
        label: 'Rolling over...',
        dotClass: 'bg-[#F0B232]',
        textClass: 'text-[#F0B232]',
        showSpinner: true,
      };
    case 'listening':
      if (isMuted) {
        return {
          label: 'Muted',
          dotClass: 'bg-[#DA373C]',
          textClass: 'text-[#F2797D]',
          showSpinner: false,
        };
      }
      if (userTalking) {
        return {
          label: 'You · Speaking',
          dotClass: 'bg-[#23A55A]',
          textClass: 'text-[#57F287]',
          showSpinner: false,
        };
      }
      return {
        label: 'Listening',
        dotClass: 'bg-[#23A55A]',
        textClass: 'text-[#B5BAC1]',
        showSpinner: false,
      };
    case 'idle':
    default:
      return {
        label: 'Standby',
        dotClass: 'bg-[#4E5058]',
        textClass: 'text-[#80848E]',
        showSpinner: false,
      };
  }
}
