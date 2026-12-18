import type { SeedCaptionLine } from '../server/liveConfig.ts';

export const ROLLOVER_PRE_CLOSE_SETTLE_MS = 400;
export const ROLLOVER_CLOSE_WAIT_TIMEOUT_MS = 1500;
export const ALREADY_CONNECTED_RETRY_DELAY_MS = 650;
export const MAX_ALREADY_CONNECTED_RETRIES = 1;
export const LIVE_FALLBACK_SEED_MAX_LINES = 30;

const ALREADY_CONNECTED_PATTERN =
  /already\s+connected|existing\s+client|session\s+is\s+already\s+active/i;

/**
 * Detects Gemini Live `code 1008` rejections caused by attempting to resume a
 * session handle before Google's backend has finished releasing the previous
 * upstream WebSocket connection.
 */
export function isAlreadyConnectedResumptionError(
  code?: number,
  reason?: string
): boolean {
  if (typeof code === 'number' && code !== 1008) {
    return false;
  }
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return false;
  return ALREADY_CONNECTED_PATTERN.test(text);
}

export type ResumptionFailureAction = 'retry_same_handle' | 'fallback_fresh' | 'none';

export interface ResumptionFailureDecisionInput {
  attemptingResumeWithHandle: boolean;
  settledSetup: boolean;
  code?: number;
  reason?: string;
  alreadyConnectedRetryCount: number;
  shouldFallbackToFresh: boolean;
}

/**
 * Pure decision table for an upstream error/close during a Live 1 sessionResumption attempt:
 * - `'retry_same_handle'`: retry ONCE after a short settle delay when Google reports
 *   `code 1008` ("already connected to an existing client") so we don't discard a valid handle.
 * - `'fallback_fresh'`: discard the handle and open a fresh session with 30-line transcript re-seed.
 * - `'none'`: not a resumable failure (e.g. fresh session or fatal API key/quota error).
 */
export function decideResumptionFailureAction(
  input: ResumptionFailureDecisionInput
): ResumptionFailureAction {
  if (!input.attemptingResumeWithHandle || input.settledSetup) {
    return 'none';
  }
  if (!input.shouldFallbackToFresh) {
    return 'none';
  }
  if (
    isAlreadyConnectedResumptionError(input.code, input.reason) &&
    input.alreadyConnectedRetryCount < MAX_ALREADY_CONNECTED_RETRIES
  ) {
    return 'retry_same_handle';
  }
  return 'fallback_fresh';
}

interface TrackedTranscriptLine {
  speaker: 'user' | 'model';
  text: string;
  isFinal: boolean;
}

function mergeTranscriptDeltaText(existing: string, incoming: string): string {
  if (!existing) return incoming;
  if (!incoming) return existing;
  if (incoming.startsWith(existing)) return incoming;
  if (existing.endsWith(incoming)) return existing;
  const needsSpace =
    !/\s$/.test(existing) &&
    !/^\s/.test(incoming) &&
    !/^[,.;:!?'"’)\]-]/.test(incoming) &&
    !/[('"‘\[/-]$/.test(existing);
  return needsSpace ? `${existing} ${incoming}` : `${existing}${incoming}`;
}

/**
 * Server-side rolling transcript buffer for a Live 1 call bridge.
 * Keeps up to `maxLines` (default 30) recent user/model turns continuously synced
 * across the entire call so any mid-call fresh-session fallback can immediately
 * re-seed recent context without amnesia or an extra client round-trip.
 */
export class LiveRollingTranscript {
  private readonly maxLines: number;
  private lines: TrackedTranscriptLine[] = [];

  constructor(maxLines = LIVE_FALLBACK_SEED_MAX_LINES) {
    this.maxLines = Math.max(1, Math.floor(maxLines));
  }

  private trimToMax(): void {
    if (this.lines.length > this.maxLines) {
      this.lines = this.lines.slice(-this.maxLines);
    }
  }

  private finalizeOpenSpeaker(speaker?: 'user' | 'model'): void {
    for (let i = this.lines.length - 1; i >= 0; i -= 1) {
      const entry = this.lines[i];
      if (!entry.isFinal && (!speaker || entry.speaker === speaker)) {
        entry.isFinal = true;
      }
    }
  }

  /**
   * Resets and seeds the rolling buffer from initial client `seedCaptions`.
   */
  seedFromInitial(initialLines?: SeedCaptionLine[] | null): void {
    this.lines = [];
    if (!Array.isArray(initialLines) || initialLines.length === 0) {
      return;
    }
    for (const raw of initialLines) {
      if (!raw || (raw.speaker !== 'user' && raw.speaker !== 'model')) continue;
      const text = typeof raw.text === 'string' ? raw.text.trim() : '';
      if (!text) continue;
      this.lines.push({
        speaker: raw.speaker,
        text,
        isFinal: true,
      });
    }
    this.trimToMax();
  }

  private appendDelta(speaker: 'user' | 'model', rawText: string, finished: boolean): void {
    const cleanChunk = typeof rawText === 'string' ? rawText : '';
    const trimmedChunk = cleanChunk.trim();

    // Close the opposite speaker's open turn cleanly when turn-taking flips
    const opposite: 'user' | 'model' = speaker === 'user' ? 'model' : 'user';
    this.finalizeOpenSpeaker(opposite);

    const last = this.lines[this.lines.length - 1];
    if (!trimmedChunk) {
      if (finished && last && last.speaker === speaker && !last.isFinal) {
        last.isFinal = true;
      }
      return;
    }

    if (last && last.speaker === speaker && !last.isFinal) {
      last.text = mergeTranscriptDeltaText(last.text, cleanChunk).trim();
      if (finished) {
        last.isFinal = true;
      }
      return;
    }

    this.lines.push({
      speaker,
      text: trimmedChunk,
      isFinal: finished,
    });
    this.trimToMax();
  }

  appendInputTranscript(text: string, finished: boolean): void {
    this.appendDelta('user', text, finished);
  }

  appendOutputTranscript(text: string, finished: boolean): void {
    this.appendDelta('model', text, finished);
  }

  appendUserText(rawText: string): void {
    const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
    if (!trimmed) return;
    this.finalizeAll();
    this.lines.push({
      speaker: 'user',
      text: trimmed,
      isFinal: true,
    });
    this.trimToMax();
  }

  finalizeModelTurn(): void {
    this.finalizeOpenSpeaker('model');
  }

  finalizeAll(): void {
    this.finalizeOpenSpeaker();
  }

  /**
   * Returns a non-destructive snapshot of the latest `maxLines` spoken/typed turns
   * for `buildCaptionSeedTurns` so repeated rollovers over multi-hour calls retain history.
   */
  getFallbackSeedLines(maxLines = this.maxLines): SeedCaptionLine[] {
    const limit = Math.max(1, Math.floor(maxLines));
    return this.lines
      .map((line) => ({
        speaker: line.speaker,
        text: line.text.trim(),
      }))
      .filter((line) => line.text.length > 0)
      .slice(-limit);
  }

  size(): number {
    return this.lines.length;
  }

  clear(): void {
    this.lines = [];
  }
}
