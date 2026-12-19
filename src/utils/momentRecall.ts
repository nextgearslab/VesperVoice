import {
  isDividerEntry,
  resolveCaptionTimestamp,
  stripInlineFormatting,
} from './captions.ts';
import type { CaptionEntry } from './captions.ts';

export const DEFAULT_RECALL_WINDOW_RADIUS = 4;
export const MAX_RECALL_CONTEXT_CHARS = 1_100;
export const MAX_SERVER_RECALL_CONTEXT_CHARS = 1_400;
export const MAX_RECALLED_MOMENT_ID_CHARS = 140;
export const MAX_RECALLED_MOMENT_WHEN_CHARS = 48;
export const MAX_RECALLED_MOMENT_PREVIEW_CHARS = 120;
export const MAX_RECALL_CHIP_PREVIEW_CHARS = 80;
export const REMIND_TEXT_DM_PROMPT = 'Remember this?';

const MAX_TARGET_LINE_CHARS = 340;
const MAX_NEIGHBOR_LINE_CHARS = 180;
const MAX_LIVE_RECALL_SEED_CHARS = 900;

const LIVE_RECALL_REMIND_CUE =
  'React naturally out loud in character to this recalled moment without reading bracketed labels literally.';
const LIVE_RECALL_REPLY_CUE =
  'Respond naturally in character without reading bracketed labels literally.';
const TEXT_DM_RECALL_FOOTER =
  'End of recalled moment — read-only context for the user\'s message below. Respond naturally without reading bracketed labels literally.';

export interface CaptionRecalledMoment {
  messageId: string;
  whenLabel: string;
  preview: string;
}

export interface StagedMomentRecall {
  messageId: string;
  whenLabel: string;
  preview: string;
  nearbyCount: number;
  excerptLines: string[];
  excerptText: string;
  stagedAt: number;
}

export interface LiveRecallInjectionResult {
  liveText: string;
  seedText: string;
}

function collapseSingleLine(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateWithEllipsis(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Strictly validates and sanitizes lightweight `recalledMoment` metadata for `messages.meta_json`
 * and client persistence. Strips all unknown keys, never stores full recalled snippets or blobs,
 * and caps `preview` strictly at 120 chars.
 */
export function sanitizeRecalledMoment(raw: unknown): CaptionRecalledMoment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const messageId =
    typeof obj.messageId === 'string'
      ? obj.messageId.trim().slice(0, MAX_RECALLED_MOMENT_ID_CHARS)
      : '';
  const whenLabel =
    typeof obj.whenLabel === 'string'
      ? collapseSingleLine(obj.whenLabel).slice(0, MAX_RECALLED_MOMENT_WHEN_CHARS)
      : '';
  const rawPreview =
    typeof obj.preview === 'string' ? collapseSingleLine(obj.preview) : '';

  if (!messageId || !whenLabel) {
    return null;
  }

  return {
    messageId,
    whenLabel,
    preview: truncateWithEllipsis(rawPreview, MAX_RECALLED_MOMENT_PREVIEW_CHARS),
  };
}

/**
 * Sanitizes and clamps server-side `recallContext` strictly to `<= 1,400` chars.
 */
export function sanitizeRecallContext(
  raw: unknown,
  maxChars = MAX_SERVER_RECALL_CONTEXT_CHARS
): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;
  const safeMax = Number.isFinite(maxChars)
    ? Math.max(100, Math.min(MAX_SERVER_RECALL_CONTEXT_CHARS, Math.floor(maxChars)))
    : MAX_SERVER_RECALL_CONTEXT_CHARS;
  return normalized.length <= safeMax
    ? normalized
    : truncateWithEllipsis(normalized, safeMax);
}

function getCalendarDayParts(
  timestampMs: number,
  timeZone?: string
): { year: number; month: number; day: number } {
  const date = new Date(timestampMs);
  if (timeZone) {
    try {
      const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
      });
      const parts = formatter.formatToParts(date);
      const year = Number(parts.find((p) => p.type === 'year')?.value);
      const month = Number(parts.find((p) => p.type === 'month')?.value);
      const day = Number(parts.find((p) => p.type === 'day')?.value);
      if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
        return { year, month, day };
      }
    } catch {
      // Fall through to local date parts if timeZone is invalid
    }
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

/**
 * Formats a human-friendly local timestamp label for a recalled moment:
 * - Same local day: `Today 11:10 AM`
 * - Previous local day: `Yesterday 11:10 AM`
 * - Same year: `Dec 17 · 6:18 PM`
 * - Prior year: `Dec 17, 2025 · 6:18 PM`
 */
export function formatRecallWhenLabel(
  timestampMs: number,
  options: { now?: number; timeZone?: string } = {}
): string {
  const safeTs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const safeNow = Number.isFinite(options.now) ? options.now! : Date.now();
  const tz =
    typeof options.timeZone === 'string' && options.timeZone.trim().length > 0
      ? options.timeZone.trim()
      : undefined;

  const targetDate = new Date(safeTs);
  const targetParts = getCalendarDayParts(safeTs, tz);
  const nowParts = getCalendarDayParts(safeNow, tz);

  const targetUtcDay = Date.UTC(targetParts.year, targetParts.month - 1, targetParts.day);
  const nowUtcDay = Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day);
  const diffDays = Math.round((nowUtcDay - targetUtcDay) / 86_400_000);

  let timePart = '';
  try {
    timePart = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      ...(tz ? { timeZone: tz } : {}),
    }).format(targetDate);
  } catch {
    timePart = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(targetDate);
  }

  if (diffDays === 0) return `Today ${timePart}`;
  if (diffDays === 1) return `Yesterday ${timePart}`;

  const sameYear = targetParts.year === nowParts.year;
  let datePart = '';
  try {
    datePart = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      ...(tz ? { timeZone: tz } : {}),
    }).format(targetDate);
  } catch {
    datePart = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(targetDate);
  }

  return `${datePart} · ${timePart}`;
}

function resolveRecallSpeakerName(entry: CaptionEntry, roomPersonaName: string): string {
  if (entry.speaker === 'user') return 'You';
  const cameoName =
    typeof entry.cameoSpeaker?.name === 'string'
      ? collapseSingleLine(entry.cameoSpeaker.name)
      : '';
  if (cameoName) return cameoName;
  const roomName = collapseSingleLine(roomPersonaName || '');
  return roomName || 'AI';
}

function resolveRecallLineText(entry: CaptionEntry): string {
  const rawText = typeof entry.text === 'string' ? collapseSingleLine(entry.text) : '';
  if (rawText) return rawText;
  if (entry.imageThumbnail || entry.imageFullUrl) {
    return '[Shared an image]';
  }
  return '';
}

/**
 * Extracts a target message plus up to ±`radius` (default 4 → max 9 lines) surrounding
 * non-divider messages from an ordered caption window (`historicalJumpView.messages` or live `captions`).
 * Preserves speaker attribution (`You`, `roomPersonaName`, and `cameoSpeaker.name`) and uses
 * target-centered length clamping so the formatted recall context stays safely within ~200–300 tokens
 * (`<= 1,100` chars) without ever truncating away the target moment.
 */
export function extractMomentRecall(input: {
  targetMessageId: string;
  captions: readonly CaptionEntry[];
  roomPersonaName: string;
  radius?: number;
  now?: number;
  timeZone?: string;
}): StagedMomentRecall | null {
  const targetId = typeof input.targetMessageId === 'string' ? input.targetMessageId.trim() : '';
  if (!targetId || !Array.isArray(input.captions) || input.captions.length === 0) {
    return null;
  }

  const safeRadius = Number.isFinite(input.radius ?? DEFAULT_RECALL_WINDOW_RADIUS)
    ? Math.max(0, Math.min(8, Math.floor(input.radius ?? DEFAULT_RECALL_WINDOW_RADIUS)))
    : DEFAULT_RECALL_WINDOW_RADIUS;

  const nonDividers: Array<{ entry: CaptionEntry; text: string }> = [];
  for (const entry of input.captions) {
    if (!entry || isDividerEntry(entry)) continue;
    if (entry.speaker !== 'user' && entry.speaker !== 'model') continue;
    const text = resolveRecallLineText(entry);
    if (!text) continue;
    nonDividers.push({ entry, text });
  }

  const targetIndex = nonDividers.findIndex((item) => item.entry.id === targetId);
  if (targetIndex < 0) {
    return null;
  }

  const sliceStart = Math.max(0, targetIndex - safeRadius);
  const sliceEnd = Math.min(nonDividers.length, targetIndex + safeRadius + 1);
  const windowSlice = nonDividers.slice(sliceStart, sliceEnd);
  const targetOffsetInWindow = targetIndex - sliceStart;

  const targetItem = windowSlice[targetOffsetInWindow];
  const targetTs = resolveCaptionTimestamp(targetItem.entry);
  const whenLabel = formatRecallWhenLabel(targetTs, {
    now: input.now,
    timeZone: input.timeZone,
  }).slice(0, MAX_RECALLED_MOMENT_WHEN_CHARS);

  // Reserve room for wrapper framing so buildLiveRecallInjection & buildTextDmRecallContext stay <= 1,100 chars
  const maxExcerptChars = Math.max(
    300,
    MAX_RECALL_CONTEXT_CHARS -
      `[Recalled past moment from ${whenLabel}:\n\n${TEXT_DM_RECALL_FOOTER}]`.length -
      24
  );

  const formattedCandidates = windowSlice.map((item, idx) => {
    const speaker = resolveRecallSpeakerName(item.entry, input.roomPersonaName);
    const isTarget = idx === targetOffsetInWindow;
    const perLineCap = isTarget ? MAX_TARGET_LINE_CHARS : MAX_NEIGHBOR_LINE_CHARS;
    const clampedText = truncateWithEllipsis(item.text, perLineCap);
    return {
      idx,
      line: `${speaker}: ${clampedText}`,
    };
  });

  // Always keep target first, then expand symmetrically (±1, ±2, ±3, ±4) within budget
  const keptIndices = new Set<number>();
  const targetCandidate = formattedCandidates[targetOffsetInWindow];
  const safeTargetLine = truncateWithEllipsis(targetCandidate.line, maxExcerptChars);
  formattedCandidates[targetOffsetInWindow] = {
    idx: targetOffsetInWindow,
    line: safeTargetLine,
  };
  keptIndices.add(targetOffsetInWindow);
  let usedChars = safeTargetLine.length;

  for (let dist = 1; dist <= safeRadius; dist += 1) {
    const neighbors = [targetOffsetInWindow - dist, targetOffsetInWindow + dist];
    for (const neighborIdx of neighbors) {
      if (neighborIdx < 0 || neighborIdx >= formattedCandidates.length) continue;
      const line = formattedCandidates[neighborIdx].line;
      const additionCost = line.length + 1; // +1 for '\n'
      if (usedChars + additionCost <= maxExcerptChars) {
        keptIndices.add(neighborIdx);
        usedChars += additionCost;
      }
    }
  }

  const excerptLines = formattedCandidates
    .filter((item) => keptIndices.has(item.idx))
    .map((item) => item.line);
  const excerptText = excerptLines.join('\n');

  const plainTargetPreview = collapseSingleLine(stripInlineFormatting(targetItem.text));
  const preview = truncateWithEllipsis(
    plainTargetPreview || targetItem.text,
    MAX_RECALL_CHIP_PREVIEW_CHARS
  );

  return {
    messageId: targetItem.entry.id,
    whenLabel,
    preview,
    nearbyCount: Math.max(0, excerptLines.length - 1),
    excerptLines,
    excerptText,
    stagedAt: Number.isFinite(input.now) ? input.now! : Date.now(),
  };
}

/**
 * Projects a staged recall snapshot into the ultra-lean `meta_json.recalledMoment` shape
 * (`{ messageId, whenLabel, preview }`, preview capped <= 120 chars, zero full snippets/blobs).
 */
export function toCaptionRecalledMoment(
  recall: Pick<StagedMomentRecall, 'messageId' | 'whenLabel' | 'preview'>
): CaptionRecalledMoment {
  const sanitized = sanitizeRecalledMoment({
    messageId: recall.messageId,
    whenLabel: recall.whenLabel,
    preview: recall.preview,
  });
  return (
    sanitized ?? {
      messageId: recall.messageId.trim().slice(0, MAX_RECALLED_MOMENT_ID_CHARS),
      whenLabel: collapseSingleLine(recall.whenLabel || 'earlier').slice(
        0,
        MAX_RECALLED_MOMENT_WHEN_CHARS
      ),
      preview: truncateWithEllipsis(
        collapseSingleLine(recall.preview || ''),
        MAX_RECALLED_MOMENT_PREVIEW_CHARS
      ),
    }
  );
}

function buildRecalledMomentHeader(
  recall: Pick<StagedMomentRecall, 'whenLabel' | 'excerptText'>,
  maxTotalChars: number
): string {
  const when = collapseSingleLine(recall.whenLabel || 'earlier');
  const prefix = `[Recalled past moment from ${when}:\n`;
  const suffix = ']';
  const bodyBudget = Math.max(40, maxTotalChars - prefix.length - suffix.length);
  const body = truncateWithEllipsis((recall.excerptText || '').trim(), bodyBudget);
  return `${prefix}${body}${suffix}`;
}

/**
 * Builds the Live 1 WebSocket payload (`liveText` + compact rollover `seedText`):
 * - Without `userNote` (1-click Remind): recalled block + natural in-character reaction cue.
 * - With `userNote` (typed reply + staged recall): pairs recalled block with `User's message now: "<userNote>"`.
 */
export function buildLiveRecallInjection(input: {
  recall: StagedMomentRecall;
  userNote?: string | null;
}): LiveRecallInjectionResult {
  const cleanNote =
    typeof input.userNote === 'string' ? collapseSingleLine(input.userNote) : '';
  const when = collapseSingleLine(input.recall.whenLabel || 'earlier');
  const shortPreview = truncateWithEllipsis(
    collapseSingleLine(input.recall.preview || ''),
    100
  );

  if (!cleanNote) {
    const blockBudget = Math.max(
      200,
      MAX_RECALL_CONTEXT_CHARS - LIVE_RECALL_REMIND_CUE.length - 1
    );
    const header = buildRecalledMomentHeader(input.recall, blockBudget);
    const liveText = `${header}\n${LIVE_RECALL_REMIND_CUE}`;
    const seedText = truncateWithEllipsis(
      `[Recalled past moment from ${when}: "${shortPreview}"]`,
      MAX_LIVE_RECALL_SEED_CHARS
    );
    return { liveText, seedText };
  }

  const escapedNote = cleanNote.replace(/"/g, "'");
  const noteLine = `User's message now: "${escapedNote}"`;
  // Keep the recalled block itself strictly <= 1,100 chars (shrinking gently if note is present so combined prompt stays lean)
  const blockBudget = Math.max(
    240,
    Math.min(
      MAX_RECALL_CONTEXT_CHARS,
      MAX_RECALL_CONTEXT_CHARS - Math.min(280, noteLine.length + LIVE_RECALL_REPLY_CUE.length + 2)
    )
  );
  const header = buildRecalledMomentHeader(input.recall, blockBudget);
  const liveText = `${header}\n${noteLine}\n${LIVE_RECALL_REPLY_CUE}`;
  const seedText = truncateWithEllipsis(
    `[Recalled ${when}: "${shortPreview}"] ${cleanNote}`,
    MAX_LIVE_RECALL_SEED_CHARS
  );

  return { liveText, seedText };
}

/**
 * Builds the compact read-only context block prepended strictly to a single Off-Call Text DM turn
 * (both Gemini cascade and local Ollama fallback). Guaranteed `<= 1,100` chars.
 */
export function buildTextDmRecallContext(recall: StagedMomentRecall): string {
  const when = collapseSingleLine(recall.whenLabel || 'earlier');
  const prefix = `[Recalled past moment from ${when}:\n`;
  const suffix = `\n${TEXT_DM_RECALL_FOOTER}]`;
  const bodyBudget = Math.max(80, MAX_RECALL_CONTEXT_CHARS - prefix.length - suffix.length);
  const body = truncateWithEllipsis((recall.excerptText || '').trim(), bodyBudget);
  return `${prefix}${body}${suffix}`;
}
