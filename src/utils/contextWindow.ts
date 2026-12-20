import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import type { CaptionEntry } from './captions.ts';
import { formatCompactTokenCount } from './telemetry.ts';
import { DEFAULT_TEXT_CHAT_CONTEXT_WINDOW } from './textChat.ts';
import type { ComposerChannelMode } from './textChat.ts';

export type ContextBoundaryMode = 'text_dm' | 'live_session_start' | 'live_compressed_estimate';

export interface LiveContextCompressionEvent {
  beforeTokens: number;
  afterTokens: number;
  ratio: number;
  atMs: number;
}

export interface LiveContextTrackingState {
  /** Persona ID owning this active Live 1 context tracker, or null when idle. */
  personaId: string | null;
  /** Wall-clock timestamp (ms) when this active Live 1 session or fresh fallback reset began. */
  sessionStartedAtMs: number | null;
  /** Exact or estimated first caption ID inside the active Live 1 context window. */
  anchorCaptionId: string | null;
  /** Fallback timestamp if `anchorCaptionId` is manually deleted from the transcript. */
  anchorTimestamp: number | null;
  /**
   * When a fresh 0-seed Live 1 session starts above older transcript lines,
   * tracks the last older caption so the boundary snaps right before the first new turn.
   */
  freshAfterCaptionId: string | null;
  /** Number of 14k -> 8k sliding-window compressions observed since session start / fresh re-seed. */
  compressionCount: number;
  /** Latest compression drop telemetry, if any. */
  lastCompression: LiveContextCompressionEvent | null;
}

export interface ContextWindowBoundaryResult {
  /** Caption ID immediately BEFORE which the subtle hairline divider should render. */
  beforeCaptionId: string;
  mode: ContextBoundaryMode;
  label: string;
  tooltipTitle: string;
  tooltipText: string;
  messagesOutsideCount: number;
  messagesInsideCount: number;
  isEstimate: boolean;
}

/**
 * Matches `trimTextChatHistory` strictly: only non-system user/model turns with
 * non-empty text or an image count toward the model context window.
 */
export function isContextEligibleCaption(entry: CaptionEntry): boolean {
  if (!entry || isDividerEntry(entry)) return false;
  if (entry.speaker !== 'user' && entry.speaker !== 'model') return false;
  return (
    entry.text.trim().length > 0 ||
    Boolean(entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim())
  );
}

export function createEmptyLiveContextState(): LiveContextTrackingState {
  return {
    personaId: null,
    sessionStartedAtMs: null,
    anchorCaptionId: null,
    anchorTimestamp: null,
    freshAfterCaptionId: null,
    compressionCount: 0,
    lastCompression: null,
  };
}

/**
 * Anchors Live 1 context tracking at initial connect or fresh fallback re-seed.
 * Do NOT call on seamless handle resumption (`msg.resumed === true`), which preserves server context.
 */
export function createLiveContextOnConnect(
  captions: readonly CaptionEntry[],
  personaId: string,
  seededLines: number,
  nowMs = Date.now()
): LiveContextTrackingState {
  const eligible = captions.filter(isContextEligibleCaption);
  const safeSeeded = Number.isFinite(seededLines) ? Math.max(0, Math.floor(seededLines)) : 0;

  if (safeSeeded > 0 && eligible.length > 0) {
    const anchorIndex = Math.max(0, eligible.length - safeSeeded);
    const anchor = eligible[anchorIndex];
    return {
      personaId,
      sessionStartedAtMs: nowMs,
      anchorCaptionId: anchor.id,
      anchorTimestamp: resolveCaptionTimestamp(anchor),
      freshAfterCaptionId: null,
      compressionCount: 0,
      lastCompression: null,
    };
  }

  if (eligible.length > 0) {
    const lastOlder = eligible[eligible.length - 1];
    return {
      personaId,
      sessionStartedAtMs: nowMs,
      anchorCaptionId: null,
      anchorTimestamp: nowMs,
      freshAfterCaptionId: lastOlder.id,
      compressionCount: 0,
      lastCompression: null,
    };
  }

  return {
    personaId,
    sessionStartedAtMs: nowMs,
    anchorCaptionId: null,
    anchorTimestamp: nowMs,
    freshAfterCaptionId: null,
    compressionCount: 0,
    lastCompression: null,
  };
}

function resolveLiveAnchorIndex(
  eligible: readonly CaptionEntry[],
  state: LiveContextTrackingState
): number {
  if (eligible.length === 0) return -1;

  if (state.anchorCaptionId) {
    const exactIdx = eligible.findIndex((entry) => entry.id === state.anchorCaptionId);
    if (exactIdx >= 0) {
      return exactIdx;
    }
    if (state.anchorTimestamp !== null) {
      const fallbackIdx = eligible.findIndex(
        (entry) => resolveCaptionTimestamp(entry) >= state.anchorTimestamp!
      );
      return fallbackIdx;
    }
    return -1;
  }

  if (state.freshAfterCaptionId) {
    const prevIdx = eligible.findIndex((entry) => entry.id === state.freshAfterCaptionId);
    if (prevIdx >= 0) {
      return prevIdx + 1 < eligible.length ? prevIdx + 1 : -1;
    }
    if (state.anchorTimestamp !== null) {
      return eligible.findIndex(
        (entry) => resolveCaptionTimestamp(entry) >= state.anchorTimestamp!
      );
    }
    return -1;
  }

  // Fresh call started on an empty transcript: everything from index 0 is inside context
  return 0;
}

/**
 * Proportionally shifts the Live 1 context boundary forward across the current session's
 * active turns whenever Gemini's 14k -> 8k sliding window compression fires (`beforeTokens -> afterTokens`).
 */
export function advanceLiveContextOnCompression(
  state: LiveContextTrackingState,
  captions: readonly CaptionEntry[],
  beforeTokens: number,
  afterTokens: number,
  nowMs = Date.now()
): LiveContextTrackingState {
  if (!state.personaId) return state;

  const rawRatio =
    Number.isFinite(beforeTokens) &&
    Number.isFinite(afterTokens) &&
    beforeTokens > 0 &&
    afterTokens > 0
      ? afterTokens / beforeTokens
      : 8000 / 14000;
  const ratio = Math.max(0.1, Math.min(0.95, rawRatio));

  const eligible = captions.filter(isContextEligibleCaption);
  const resolvedIdx = resolveLiveAnchorIndex(eligible, state);
  const startIdx = resolvedIdx >= 0 ? resolvedIdx : 0;
  const activeTurns = eligible.slice(startIdx);

  let nextAnchorCaptionId = state.anchorCaptionId;
  let nextAnchorTimestamp = state.anchorTimestamp;

  if (activeTurns.length >= 2) {
    const keepCount = Math.max(
      1,
      Math.min(activeTurns.length - 1, Math.round(activeTurns.length * ratio))
    );
    const nextAnchor = activeTurns[activeTurns.length - keepCount];
    nextAnchorCaptionId = nextAnchor.id;
    nextAnchorTimestamp = resolveCaptionTimestamp(nextAnchor);
  } else if (activeTurns.length === 1) {
    nextAnchorCaptionId = activeTurns[0].id;
    nextAnchorTimestamp = resolveCaptionTimestamp(activeTurns[0]);
  }

  return {
    ...state,
    anchorCaptionId: nextAnchorCaptionId,
    anchorTimestamp: nextAnchorTimestamp,
    freshAfterCaptionId: null,
    compressionCount: state.compressionCount + 1,
    lastCompression: {
      beforeTokens: Math.max(0, Math.round(beforeTokens)),
      afterTokens: Math.max(0, Math.round(afterTokens)),
      ratio,
      atMs: nowMs,
    },
  };
}

/**
 * Calculates where the active model context window begins in the visible transcript.
 * Returns `null` whenever the entire chat fits inside the window (zero clutter on short chats)
 * or when viewing an engine without a meaningful transcript cutoff (e.g. Duplex 1).
 */
export function computeContextWindowBoundary(input: {
  captions: readonly CaptionEntry[];
  composerMode: ComposerChannelMode;
  isViewingActiveLive1: boolean;
  viewedPersonaId: string;
  liveContextState?: LiveContextTrackingState | null;
  textDmWindowSize?: number;
}): ContextWindowBoundaryResult | null {
  const eligible = input.captions.filter(isContextEligibleCaption);
  if (eligible.length === 0) return null;

  // 1. Active Live 1 call (exact at session start / 30-line re-seed; honest estimate after 14k->8k drop)
  if (input.isViewingActiveLive1) {
    const state = input.liveContextState;
    if (!state || state.personaId !== input.viewedPersonaId) {
      return null;
    }

    const anchorIdx = resolveLiveAnchorIndex(eligible, state);
    if (anchorIdx <= 0) {
      // Entire visible transcript fits inside the live context window
      return null;
    }

    const anchor = eligible[anchorIdx];
    const messagesOutsideCount = anchorIdx;
    const messagesInsideCount = eligible.length - anchorIdx;

    if (state.compressionCount > 0) {
      const dropDetail =
        state.lastCompression &&
        state.lastCompression.beforeTokens > 0 &&
        state.lastCompression.afterTokens > 0
          ? ` (latest trim: ${formatCompactTokenCount(state.lastCompression.beforeTokens)}→${formatCompactTokenCount(state.lastCompression.afterTokens)} tokens)`
          : '';
      return {
        beforeCaptionId: anchor.id,
        mode: 'live_compressed_estimate',
        label: '~ Est. Live Context · 14k→8k sliding window',
        tooltipTitle: 'Estimated Live Context Window',
        tooltipText: `Gemini compresses live audio, vision frames, and text server-side via its 14k→8k sliding window${dropDetail}. Because audio & video tokens vary per turn, this marker is an estimate—messages above rely on Living Memory.`,
        messagesOutsideCount,
        messagesInsideCount,
        isEstimate: true,
      };
    }

    return {
      beforeCaptionId: anchor.id,
      mode: 'live_session_start',
      label: 'Live Context · session start',
      tooltipTitle: 'Live 1 Session Context',
      tooltipText:
        'Exact start of this Live 1 session’s active context (including any 30-line transcript seed on connect or fallback re-seed). Older messages above this line aren’t in the live buffer and rely on Living Memory.',
      messagesOutsideCount,
      messagesInsideCount,
      isEstimate: false,
    };
  }

  // 2. Off-Call Text DM (exact last N non-system messages, default 28)
  if (input.composerMode === 'text_dm') {
    const windowSize =
      typeof input.textDmWindowSize === 'number' &&
      Number.isFinite(input.textDmWindowSize) &&
      input.textDmWindowSize >= 1
        ? Math.floor(input.textDmWindowSize)
        : DEFAULT_TEXT_CHAT_CONTEXT_WINDOW;

    if (eligible.length <= windowSize) {
      return null;
    }

    const cutoffIdx = eligible.length - windowSize;
    const anchor = eligible[cutoffIdx];
    return {
      beforeCaptionId: anchor.id,
      mode: 'text_dm',
      label: `Text DM Context · last ${windowSize} msgs`,
      tooltipTitle: 'Off-Call Text DM Context',
      tooltipText: `Off-call Text DMs send the last ${windowSize} non-system messages directly to Gemini. Older messages above this line aren’t sent verbatim and rely on Living Memory.`,
      messagesOutsideCount: cutoffIdx,
      messagesInsideCount: windowSize,
      isEstimate: false,
    };
  }

  // 3. Duplex 1 / connecting transition: no misleading boundary
  return null;
}
