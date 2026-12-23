import type { CaptionCameoSpeaker } from './cameoMentions.ts';
import type { CaptionLinkPreview } from './linkPreview.ts';
import type { CaptionRecalledMoment } from './momentRecall.ts';
import type { TurnMetrics } from './turnMetrics.ts';

export type { CaptionCameoSpeaker, CaptionRecalledMoment, TurnMetrics };

export type CaptionSpeaker = 'user' | 'model' | 'system';

export type CaptionInputMode = 'voice' | 'text';

export interface CaptionEntry {
  id: string;
  transcriptId?: string;
  speaker: CaptionSpeaker;
  text: string;
  timestamp: number;
  createdAt?: string;
  isFinal: boolean;
  interrupted?: boolean;
  grounded?: boolean;
  hasImage?: boolean;
  imageThumbnail?: string;
  imageFullUrl?: string;
  linkPreview?: CaptionLinkPreview;
  inputMode?: CaptionInputMode;
  model?: string;
  fallback?: 'ollama' | null;
  cameoSpeaker?: CaptionCameoSpeaker;
  recalledMoment?: CaptionRecalledMoment;
  turnMetrics?: TurnMetrics;
  kind?: 'message' | 'divider';
}

export type CaptionTimelineItem =
  | {
      kind: 'day_divider';
      key: string;
      dayKey: string;
      label: string;
      dateIso: string;
    }
  | {
      kind: 'entry';
      entry: CaptionEntry;
    };

export interface SpokenCaptionLine {
  speaker: 'user' | 'model';
  text: string;
}

let captionCounter = 0;

function createCaptionId(speaker: CaptionSpeaker, now: number): string {
  captionCounter += 1;
  return `${speaker}-${now}-${captionCounter}`;
}

export function isDividerEntry(entry: CaptionEntry): boolean {
  return entry.kind === 'divider' || entry.speaker === 'system';
}

/**
 * Extracts only spoken user/model caption lines (excluding UI call dividers),
 * capped to the latest `maxLines` entries for Gemini Live memory seeding.
 */
export function extractSpokenCaptions(
  entries: CaptionEntry[],
  maxLines = 30
): SpokenCaptionLine[] {
  return entries
    .filter(
      (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
        !isDividerEntry(entry) &&
        (entry.speaker === 'user' || entry.speaker === 'model') &&
        entry.text.trim().length > 0
    )
    .map((entry) => ({
      speaker: entry.speaker,
      text: entry.text.trim(),
    }))
    .slice(-maxLines);
}

/**
 * Inserts a subtle call-resume divider when starting a new call with existing chat history.
 * Avoids duplicating consecutive dividers if no spoken lines occurred since the last divider.
 */
export function appendCallMemoryDivider(
  entries: CaptionEntry[],
  now = Date.now(),
  label = 'New call started (memory loaded)'
): CaptionEntry[] {
  const spokenCount = extractSpokenCaptions(entries, 1).length;
  if (spokenCount === 0) {
    return entries;
  }

  // Finalize any previously open message cleanly before the divider
  const finalized = entries.map((entry) => (entry.isFinal ? entry : { ...entry, isFinal: true }));
  const last = finalized[finalized.length - 1];
  if (
    last &&
    isDividerEntry(last) &&
    !last.text.startsWith('Call ended') &&
    !last.recalledMoment
  ) {
    return [
      ...finalized.slice(0, -1),
      {
        ...last,
        text: label,
        timestamp: now,
        createdAt: new Date(now).toISOString(),
      },
    ];
  }

  return [
    ...finalized,
    {
      id: createCaptionId('system', now),
      speaker: 'system',
      text: label,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: true,
      kind: 'divider',
    },
  ];
}

/**
 * Formats a compact call duration for the persistent `Call ended` divider:
 * - `>= 60s`: `49m`, `1h`, or `1h 12m`
 * - `1s..59s`: `18s`
 * - `<= 0s`: null (omit duration segment)
 */
function formatCallEndedDuration(durationSec: number): string | null {
  if (!Number.isFinite(durationSec)) return null;
  const safeSec = Math.max(0, Math.floor(durationSec));
  if (safeSec <= 0) return null;
  if (safeSec < 60) return `${safeSec}s`;
  const totalMinutes = Math.floor(safeSec / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${totalMinutes}m`;
}

/**
 * Inserts a persistent `Call ended` divider with optional compact duration and
 * the app's 12-hour AM/PM clock time. Avoids duplicate trailing `Call ended`
 * dividers if call teardown fires more than once.
 */
export function appendCallEndedDivider(
  entries: CaptionEntry[],
  durationSec: number,
  now = Date.now()
): CaptionEntry[] {
  const finalized = entries.map((entry) => (entry.isFinal ? entry : { ...entry, isFinal: true }));
  const last = finalized[finalized.length - 1];
  if (last && isDividerEntry(last) && last.text.startsWith('Call ended')) {
    return finalized;
  }

  const timeLabel = formatCaptionTime(now);
  const durationLabel = formatCallEndedDuration(durationSec);
  const label = durationLabel
    ? `Call ended · ${durationLabel} · ${timeLabel}`
    : `Call ended · ${timeLabel}`;

  return [
    ...finalized,
    {
      id: createCaptionId('system', now),
      speaker: 'system',
      text: label,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: true,
      kind: 'divider',
    },
  ];
}

/**
 * Inserts a subtle, persistent divider marking a 1-click Live 1 Episodic Moment Recall
 * between host bubbles without creating a fake "You:" turn.
 */
export function appendRecalledMomentDivider(
  entries: CaptionEntry[],
  recalledMoment: CaptionRecalledMoment,
  now = Date.now()
): CaptionEntry[] {
  const finalized = entries.map((entry) => (entry.isFinal ? entry : { ...entry, isFinal: true }));
  return [
    ...finalized,
    {
      id: createCaptionId('system', now),
      speaker: 'system',
      text: `Recalled ${recalledMoment.whenLabel}`,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: true,
      recalledMoment,
      kind: 'divider',
    },
  ];
}

/**
 * Appends an incremental transcription delta from Gemini Live to the rolling
 * live captions feed, merging contiguous deltas from the same active speaker turn.
 */
export function appendCaptionDelta(
  entries: CaptionEntry[],
  speaker: 'user' | 'model',
  deltaText: string,
  isFinal = false,
  now = Date.now()
): CaptionEntry[] {
  if (!deltaText) {
    if (isFinal && entries.length > 0) {
      const last = entries[entries.length - 1];
      if (!isDividerEntry(last) && last.speaker === speaker && !last.isFinal) {
        return [...entries.slice(0, -1), { ...last, isFinal: true }];
      }
    }
    return entries;
  }

  const last = entries[entries.length - 1];

  // If the other speaker was still open, close their turn cleanly before opening ours
  const normalizedEntries =
    last && !isDividerEntry(last) && last.speaker !== speaker && !last.isFinal
      ? [...entries.slice(0, -1), { ...last, isFinal: true }]
      : entries;

  const latest = normalizedEntries[normalizedEntries.length - 1];
  if (latest && !isDividerEntry(latest) && latest.speaker === speaker && !latest.isFinal) {
    const updated: CaptionEntry = {
      ...latest,
      text: `${latest.text}${deltaText}`,
      isFinal,
    };
    return [...normalizedEntries.slice(0, -1), updated];
  }

  const trimmedStart = deltaText.replace(/^\s+/, '');
  if (!trimmedStart) {
    return normalizedEntries;
  }

  const nextEntry: CaptionEntry = {
    id: createCaptionId(speaker, now),
    speaker,
    text: trimmedStart,
    timestamp: now,
    createdAt: new Date(now).toISOString(),
    isFinal,
    ...(speaker === 'user' ? { inputMode: 'voice' as const } : {}),
    kind: 'message',
  };

  return [...normalizedEntries, nextEntry];
}

/**
 * Updates an interim user transcript line in place (replaces active non-final user entry).
 */
export function setInterimUserCaption(
  entries: CaptionEntry[],
  interimText: string,
  now = Date.now()
): CaptionEntry[] {
  const cleaned = interimText.trim();
  if (!cleaned) return entries;

  const last = entries[entries.length - 1];
  if (last && !isDividerEntry(last) && last.speaker === 'user' && !last.isFinal) {
    return [...entries.slice(0, -1), { ...last, text: cleaned }];
  }

  const normalized =
    last && !last.isFinal ? [...entries.slice(0, -1), { ...last, isFinal: true }] : entries;

  return [
    ...normalized,
    {
      id: createCaptionId('user', now),
      speaker: 'user',
      text: cleaned,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: false,
      inputMode: 'voice',
      kind: 'message',
    },
  ];
}

/**
 * Marks the latest open model caption turn as finished (optionally flagged as interrupted).
 */
export function finalizeModelCaption(
  entries: CaptionEntry[],
  interrupted = false
): CaptionEntry[] {
  if (entries.length === 0) return entries;
  const lastIndex = entries.length - 1;
  const last = entries[lastIndex];
  if (isDividerEntry(last) || last.speaker !== 'model') {
    return entries;
  }
  if (last.isFinal && !interrupted) {
    return entries;
  }
  return [
    ...entries.slice(0, lastIndex),
    {
      ...last,
      isFinal: true,
      interrupted: interrupted || last.interrupted,
    },
  ];
}

/**
 * Flags the latest model caption entry as web-search grounded (shows subtle "Searched web" pill).
 */
export function markLatestModelCaptionGrounded(entries: CaptionEntry[]): CaptionEntry[] {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (isDividerEntry(entry)) break;
    if (entry.speaker === 'model') {
      if (entry.grounded) return entries;
      return [
        ...entries.slice(0, i),
        { ...entry, grounded: true },
        ...entries.slice(i + 1),
      ];
    }
    if (entry.speaker === 'user') break;
  }
  return entries;
}

/**
 * Appends a finalized user text message sent via the hybrid text input bar.
 */
export function appendUserTextCaption(
  entries: CaptionEntry[],
  text: string,
  now = Date.now(),
  options?: { id?: string; linkPreview?: CaptionLinkPreview; recalledMoment?: CaptionRecalledMoment }
): CaptionEntry[] {
  const cleaned = text.trim();
  if (!cleaned) return entries;
  const finalized = entries.map((e) => (e.isFinal ? e : { ...e, isFinal: true }));
  return [
    ...finalized,
    {
      id: options?.id?.trim() || createCaptionId('user', now),
      speaker: 'user',
      text: cleaned,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: true,
      ...(options?.linkPreview ? { linkPreview: options.linkPreview } : {}),
      ...(options?.recalledMoment ? { recalledMoment: options.recalledMoment } : {}),
      inputMode: 'text',
      kind: 'message',
    },
  ];
}

/**
 * Attaches a fetched `CaptionLinkPreview` card to an existing caption entry by ID
 * (used when an active Live 1 call finishes fetching a URL preview asynchronously).
 * Returns the original array unchanged if the entry no longer exists.
 */
export function attachLinkPreviewToCaption(
  entries: CaptionEntry[],
  captionId: string,
  linkPreview: CaptionLinkPreview
): CaptionEntry[] {
  if (!captionId) return entries;
  const index = entries.findIndex((entry) => entry.id === captionId);
  if (index < 0) return entries;
  const existing = entries[index];
  if (
    existing.linkPreview &&
    existing.linkPreview.finalUrl === linkPreview.finalUrl &&
    existing.linkPreview.title === linkPreview.title
  ) {
    return entries;
  }
  return [
    ...entries.slice(0, index),
    {
      ...existing,
      linkPreview,
    },
    ...entries.slice(index + 1),
  ];
}

/**
 * Appends a finalized user visual share entry with a tiny thumbnail in Live Captions.
 */
export function appendUserImageCaption(
  entries: CaptionEntry[],
  thumbnailDataUrl: string,
  label = 'Shared a screen snapshot',
  now = Date.now(),
  fullDataUrl?: string
): CaptionEntry[] {
  const finalized = entries.map((e) => (e.isFinal ? e : { ...e, isFinal: true }));
  return [
    ...finalized,
    {
      id: createCaptionId('user', now),
      speaker: 'user',
      text: label,
      timestamp: now,
      createdAt: new Date(now).toISOString(),
      isFinal: true,
      imageThumbnail: thumbnailDataUrl,
      ...(fullDataUrl ? { imageFullUrl: fullDataUrl } : {}),
      kind: 'message',
    },
  ];
}

/**
 * Creates a new caption entry tracked by an explicit `captionId` (used by Duplex 1 `transcript_id`
 * streams so user and model turns never merge into one bubble even during full-duplex overlap).
 */
export function startTrackedCaption(
  entries: CaptionEntry[],
  captionId: string,
  speaker: 'user' | 'model',
  now = Date.now(),
  transcriptId?: string
): CaptionEntry[] {
  if (!captionId) return entries;
  if (entries.some((entry) => entry.id === captionId)) {
    return entries;
  }
  const nextEntry: CaptionEntry = {
    id: captionId,
    ...(transcriptId ? { transcriptId } : {}),
    speaker,
    text: '',
    timestamp: now,
    createdAt: new Date(now).toISOString(),
    isFinal: false,
    ...(speaker === 'user' ? { inputMode: 'voice' as const } : {}),
    kind: 'message',
  };
  return [...entries, nextEntry];
}

/**
 * Finds the most recent open (non-final) caption bubble matching an explicit `transcriptId`
 * (or `captionId` fallback) so overlapping full-duplex deltas update ONLY their matching bubble
 * and never mutate a finalized bubble from an earlier call that reused `tr_0`.
 */
function findOpenTrackedCaptionIndex(
  entries: CaptionEntry[],
  captionId: string,
  transcriptId?: string
): number {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.isFinal) continue;
    if (transcriptId && entry.transcriptId === transcriptId) {
      return i;
    }
    if (captionId && (entry.id === captionId || entry.transcriptId === captionId)) {
      return i;
    }
  }
  return -1;
}

/**
 * Appends incremental text strictly to the open caption bubble matching `transcriptId` (or `captionId`).
 * If no matching open bubble exists and `deltaText` is non-empty, creates a brand-new caption bubble
 * saving `transcriptId` so subsequent deltas append ONLY to it. Never creates blank bubbles.
 */
export function appendTrackedCaption(
  entries: CaptionEntry[],
  captionId: string,
  speaker: 'user' | 'model',
  deltaText: string,
  isFinal = false,
  now = Date.now(),
  transcriptId?: string
): CaptionEntry[] {
  const effectiveTranscriptId = transcriptId || captionId;
  if (!effectiveTranscriptId) {
    return appendCaptionDelta(entries, speaker, deltaText, isFinal, now);
  }

  const index = findOpenTrackedCaptionIndex(entries, captionId, effectiveTranscriptId);
  if (index >= 0) {
    const existing = entries[index];
    if (!deltaText && !isFinal) {
      return entries;
    }
    const nextText =
      existing.text.length === 0 ? deltaText.replace(/^\s+/, '') : `${existing.text}${deltaText}`;
    if (isFinal && nextText.trim().length === 0 && !existing.imageThumbnail) {
      return [...entries.slice(0, index), ...entries.slice(index + 1)];
    }
    const updated: CaptionEntry = {
      ...existing,
      transcriptId: existing.transcriptId ?? effectiveTranscriptId,
      text: nextText,
      isFinal: isFinal || existing.isFinal,
    };
    return [...entries.slice(0, index), updated, ...entries.slice(index + 1)];
  }

  const trimmedStart = deltaText.replace(/^\s+/, '');
  if (!trimmedStart) {
    return entries;
  }
  const nextEntry: CaptionEntry = {
    id: captionId || createCaptionId(speaker, now),
    transcriptId: effectiveTranscriptId,
    speaker,
    text: trimmedStart,
    timestamp: now,
    createdAt: new Date(now).toISOString(),
    isFinal,
    ...(speaker === 'user' ? { inputMode: 'voice' as const } : {}),
    kind: 'message',
  };
  return [...entries, nextEntry];
}

/**
 * Finalizes ONLY the open caption bubble matching `idOrTranscriptId` (stopping its blinking cursor).
 * If the entry never received any non-whitespace text, removes it cleanly so no ghost row remains.
 */
export function finalizeTrackedCaption(
  entries: CaptionEntry[],
  idOrTranscriptId: string,
  interrupted = false
): CaptionEntry[] {
  if (!idOrTranscriptId) return entries;
  const index = findOpenTrackedCaptionIndex(entries, idOrTranscriptId, idOrTranscriptId);
  if (index < 0) return entries;

  const existing = entries[index];
  if (existing.text.trim().length === 0 && !existing.imageThumbnail) {
    return [...entries.slice(0, index), ...entries.slice(index + 1)];
  }
  const updated: CaptionEntry = {
    ...existing,
    isFinal: true,
    interrupted: interrupted || existing.interrupted,
  };
  return [...entries.slice(0, index), updated, ...entries.slice(index + 1)];
}

/**
 * Finalizes all open non-final captions (removing any empty placeholders) on call teardown.
 */
export function finalizeAllOpenCaptions(
  entries: CaptionEntry[],
  interruptedModel = false
): CaptionEntry[] {
  let changed = false;
  const result: CaptionEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFinal) {
      changed = true;
      if (entry.text.trim().length === 0 && !entry.imageThumbnail) {
        continue;
      }
      result.push({
        ...entry,
        isFinal: true,
        interrupted:
          interruptedModel && entry.speaker === 'model' ? true : entry.interrupted,
      });
    } else {
      result.push(entry);
    }
  }
  return changed ? result : entries;
}

/**
 * Deletes a single caption entry by ID so misheard transcripts do not pollute future memory seeding.
 */
export function deleteCaptionById(entries: CaptionEntry[], entryId: string): CaptionEntry[] {
  if (!entryId) return entries;
  const next = entries.filter((entry) => entry.id !== entryId);
  return next.length === entries.length ? entries : next;
}

/**
 * Formats elapsed call seconds as MM:SS (or H:MM:SS for calls over an hour).
 */
export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Formats a caption timestamp as compact 12-hour AM/PM time with no leading hour zero (e.g. "1:57 PM").
 */
export function formatCaptionTime(timestamp: number): string {
  const date = new Date(timestamp);
  const rawHours = date.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hour12 = rawHours % 12 || 12;
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hour12}:${mm} ${period}`;
}

/**
 * Formats a message header timestamp for the transcript:
 * - Today (same local calendar day): crisp 12h clock (e.g. "11:53 AM")
 * - Yesterday: "Yesterday, 6:42 PM"
 * - Older, same calendar year: "Dec 6, 6:42 PM"
 * - Different calendar year: "Dec 6, 2025, 6:42 PM"
 */
export function formatCaptionMessageTimestamp(timestamp: number, now = Date.now()): string {
  const timeLabel = formatCaptionTime(timestamp);
  const targetDate = new Date(timestamp);
  const nowDate = new Date(now);

  const startOfTarget = new Date(
    targetDate.getFullYear(),
    targetDate.getMonth(),
    targetDate.getDate()
  );
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);

  if (diffDays === 0) {
    return timeLabel;
  }
  if (diffDays === 1) {
    return `Yesterday, ${timeLabel}`;
  }

  const sameYear = targetDate.getFullYear() === nowDate.getFullYear();
  const dateLabel = new Intl.DateTimeFormat(
    'en-US',
    sameYear
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' }
  ).format(targetDate);
  return `${dateLabel}, ${timeLabel}`;
}

/**
 * Resolves a numeric epoch timestamp from a CaptionEntry, honoring ISO `createdAt`
 * when present while staying backward-compatible with legacy numeric-only entries.
 */
export function resolveCaptionTimestamp(
  entry: Pick<CaptionEntry, 'timestamp' | 'createdAt'>
): number {
  if (typeof entry.createdAt === 'string' && entry.createdAt.trim().length > 0) {
    const parsed = Date.parse(entry.createdAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now();
}

/**
 * Returns a local calendar day key ("YYYY-MM-DD") for grouping chat messages by day.
 */
export function getLocalCalendarDayKey(timestamp: number): string {
  const d = new Date(timestamp);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Formats a Discord-style date divider label: "Today", "Yesterday", or "December 17, 2026".
 */
export function formatDayDividerLabel(timestamp: number, now = Date.now()): string {
  const targetDate = new Date(timestamp);
  const nowDate = new Date(now);

  const startOfTarget = new Date(
    targetDate.getFullYear(),
    targetDate.getMonth(),
    targetDate.getDate()
  );
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);

  if (diffDays === 0) {
    return 'Today';
  }
  if (diffDays === 1) {
    return 'Yesterday';
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(targetDate);
}

/**
 * Interleaves Discord-style day divider items between captions on different local calendar days.
 * Pure & non-mutating: preserves every CaptionEntry and its Duplex `transcriptId` untouched.
 */
export function groupCaptionsWithDayDividers(
  entries: CaptionEntry[],
  now = Date.now()
): CaptionTimelineItem[] {
  if (entries.length === 0) return [];
  const items: CaptionTimelineItem[] = [];
  let lastDayKey: string | null = null;

  for (const entry of entries) {
    const ts = resolveCaptionTimestamp(entry);
    const dayKey = getLocalCalendarDayKey(ts);
    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      items.push({
        kind: 'day_divider',
        key: `day-${dayKey}`,
        dayKey,
        label: formatDayDividerLabel(ts, now),
        dateIso: new Date(ts).toISOString(),
      });
    }
    items.push({
      kind: 'entry',
      entry,
    });
  }

  return items;
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

/**
 * Splits caption text into literal matched/unmatched segments for safe `<mark>` rendering
 * without regex injection or `dangerouslySetInnerHTML`.
 */
export function splitTextByHighlightQuery(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [{ text, matched: false }];
  }

  const lower = text.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = lower.indexOf(needle, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), matched: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), matched: false });
    }
    segments.push({ text: text.slice(idx, idx + needle.length), matched: true });
    cursor = idx + needle.length;
  }

  return segments;
}

export type InlineTextTokenType = 'text' | 'italic' | 'bold' | 'code';

export type CaptionBlock =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'code';
      language: string | null;
      code: string;
      isClosed: boolean;
    };

const CODE_FENCE_OPEN_PATTERN = /^ {0,3}(`{3,})([^\s`]{0,24})[ \t]*$/;
const CODE_FENCE_CLOSE_PATTERN = /^ {0,3}(`{3,})[ \t]*$/;

/**
 * Splits a caption message into safe alternating prose and fenced code blocks (```` ```lang ... ``` ````).
 * - Fast path returns immediately when no triple-backtick fence exists.
 * - Zero HTML emission and zero regex backtracking risk (strict line-by-line scan).
 * - Handles unclosed fences during live streaming gracefully (`isClosed: false`).
 * - Trims only a single fence-adjacent separator newline between prose and code blocks.
 */
export function splitCaptionBlocks(text: string): CaptionBlock[] {
  if (!text) return [];
  if (!text.includes('```')) {
    return [{ type: 'text', text }];
  }

  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: CaptionBlock[] = [];
  let proseLines: string[] = [];
  let codeLines: string[] = [];
  let openFenceLen = 0;
  let openLanguage: string | null = null;

  const flushProse = () => {
    if (proseLines.length === 0) return;
    const joined = proseLines.join('\n');
    if (joined.length > 0) {
      blocks.push({ type: 'text', text: joined });
    }
    proseLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (openFenceLen === 0) {
      const openMatch = CODE_FENCE_OPEN_PATTERN.exec(line);
      if (openMatch) {
        flushProse();
        openFenceLen = openMatch[1].length;
        const lang = openMatch[2].trim().toLowerCase();
        openLanguage = lang.length > 0 ? lang : null;
        codeLines = [];
        continue;
      }
      proseLines.push(line);
    } else {
      const closeMatch = CODE_FENCE_CLOSE_PATTERN.exec(line);
      if (closeMatch && closeMatch[1].length >= openFenceLen) {
        blocks.push({
          type: 'code',
          language: openLanguage,
          code: codeLines.join('\n'),
          isClosed: true,
        });
        openFenceLen = 0;
        openLanguage = null;
        codeLines = [];
        continue;
      }
      codeLines.push(line);
    }
  }

  if (openFenceLen > 0) {
    blocks.push({
      type: 'code',
      language: openLanguage,
      code: codeLines.join('\n'),
      isClosed: false,
    });
  } else {
    flushProse();
  }

  return blocks.length > 0 ? blocks : [{ type: 'text', text }];
}

export interface InlineTextToken {
  type: InlineTextTokenType;
  text: string;
}

export interface HighlightedInlineToken {
  type: InlineTextTokenType;
  segments: HighlightSegment[];
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

/**
 * Safely parses lightweight inline formatting (`*italic*`, `**bold**`, and `` `inline code` ``)
 * into plain text tokens for pure React node rendering (never emits HTML or block-level markup).
 * Unmatched delimiters and spaced math asterisks (e.g. `2 * 3 * 4`) stay literal text.
 */
export function parseInlineFormatting(text: string): InlineTextToken[] {
  if (!text) return [];
  const tokens: InlineTextToken[] = [];
  let plainStart = 0;
  let i = 0;

  const flushPlain = (endIndex: number) => {
    if (endIndex <= plainStart) return;
    const chunk = text.slice(plainStart, endIndex);
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += chunk;
    } else {
      tokens.push({ type: 'text', text: chunk });
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // 1. Inline code: `code` (content inside backticks is kept literal)
    if (ch === '`') {
      const closeIdx = text.indexOf('`', i + 1);
      if (closeIdx > i + 1) {
        const inner = text.slice(i + 1, closeIdx);
        if (!inner.includes('\n')) {
          flushPlain(i);
          tokens.push({ type: 'code', text: inner });
          i = closeIdx + 1;
          plainStart = i;
          continue;
        }
      }
      i += 1;
      continue;
    }

    // 2. Bold: **bold** (opening ** not followed by space, closing ** not preceded by space)
    if (ch === '*' && text[i + 1] === '*') {
      const firstInner = text[i + 2];
      if (firstInner !== undefined && !isWhitespaceChar(firstInner) && firstInner !== '*') {
        let searchFrom = i + 2;
        let closeIdx = -1;
        while (searchFrom < text.length) {
          const candidate = text.indexOf('**', searchFrom);
          if (candidate === -1) break;
          const prevChar = text[candidate - 1];
          if (candidate > i + 2 && !isWhitespaceChar(prevChar)) {
            closeIdx = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }
        if (closeIdx > i + 2) {
          const inner = text.slice(i + 2, closeIdx);
          if (!inner.includes('\n')) {
            flushPlain(i);
            tokens.push({ type: 'bold', text: inner });
            i = closeIdx + 2;
            plainStart = i;
            continue;
          }
        }
      }
      i += 2;
      continue;
    }

    // 3. Italic: *italic* (single *, not part of **, no leading/trailing space inside)
    if (ch === '*') {
      const prevChar = i > 0 ? text[i - 1] : undefined;
      const firstInner = text[i + 1];
      if (
        prevChar !== '*' &&
        firstInner !== undefined &&
        !isWhitespaceChar(firstInner) &&
        firstInner !== '*'
      ) {
        let searchFrom = i + 1;
        let closeIdx = -1;
        while (searchFrom < text.length) {
          const candidate = text.indexOf('*', searchFrom);
          if (candidate === -1) break;
          if (text[candidate + 1] === '*') {
            searchFrom = candidate + 2;
            continue;
          }
          const beforeClose = text[candidate - 1];
          if (candidate > i + 1 && !isWhitespaceChar(beforeClose) && beforeClose !== '*') {
            closeIdx = candidate;
            break;
          }
          searchFrom = candidate + 1;
        }
        if (closeIdx > i + 1) {
          const inner = text.slice(i + 1, closeIdx);
          if (!inner.includes('\n')) {
            flushPlain(i);
            tokens.push({ type: 'italic', text: inner });
            i = closeIdx + 1;
            plainStart = i;
            continue;
          }
        }
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  flushPlain(text.length);
  return tokens;
}

/**
 * Returns the rendered plain-text content of an inline-formatted string (for search matching).
 */
export function stripInlineFormatting(text: string): string {
  if (!text) return '';
  return parseInlineFormatting(text)
    .map((token) => token.text)
    .join('');
}

/**
 * Parses lightweight inline formatting AND applies case-insensitive search `<mark>` highlight
 * segments across the visible text (even when a query spans formatting boundaries).
 */
export function tokenizeInlineFormattingWithHighlight(
  text: string,
  query = ''
): HighlightedInlineToken[] {
  const tokens = parseInlineFormatting(text);
  if (tokens.length === 0) return [];

  const needle = query.trim().toLowerCase();
  if (!needle) {
    return tokens.map((token) => ({
      type: token.type,
      segments: [{ text: token.text, matched: false }],
    }));
  }

  const visiblePlain = tokens.map((token) => token.text).join('');
  const lowerPlain = visiblePlain.toLowerCase();
  const matchRanges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < lowerPlain.length) {
    const idx = lowerPlain.indexOf(needle, cursor);
    if (idx === -1) break;
    matchRanges.push({ start: idx, end: idx + needle.length });
    cursor = idx + needle.length;
  }

  if (matchRanges.length === 0) {
    return tokens.map((token) => ({
      type: token.type,
      segments: [{ text: token.text, matched: false }],
    }));
  }

  const result: HighlightedInlineToken[] = [];
  let offset = 0;
  let rangeIdx = 0;

  for (const token of tokens) {
    const tokenStart = offset;
    const tokenEnd = offset + token.text.length;
    offset = tokenEnd;

    while (rangeIdx < matchRanges.length && matchRanges[rangeIdx].end <= tokenStart) {
      rangeIdx += 1;
    }

    const segments: HighlightSegment[] = [];
    let localPos = tokenStart;
    let scanIdx = rangeIdx;

    while (scanIdx < matchRanges.length && matchRanges[scanIdx].start < tokenEnd) {
      const range = matchRanges[scanIdx];
      const matchStart = Math.max(tokenStart, range.start);
      const matchEnd = Math.min(tokenEnd, range.end);

      if (matchStart > localPos) {
        segments.push({
          text: token.text.slice(localPos - tokenStart, matchStart - tokenStart),
          matched: false,
        });
      }
      if (matchEnd > matchStart) {
        segments.push({
          text: token.text.slice(matchStart - tokenStart, matchEnd - tokenStart),
          matched: true,
        });
      }
      localPos = matchEnd;
      if (range.end <= tokenEnd) {
        scanIdx += 1;
      } else {
        break;
      }
    }

    if (localPos < tokenEnd) {
      segments.push({
        text: token.text.slice(localPos - tokenStart),
        matched: false,
      });
    }

    result.push({
      type: token.type,
      segments: segments.length > 0 ? segments : [{ text: token.text, matched: false }],
    });
  }

  return result;
}

export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export const AUTO_SCROLL_UNPIN_DISTANCE_PX = 88;
export const AUTO_SCROLL_REPIN_DISTANCE_PX = 36;
export const AUTO_SCROLL_MIN_UPWARD_DELTA_PX = 4;

/**
 * Computes pixels remaining below the current scroll viewport (clamped to >= 0).
 */
export function computeDistanceFromBottom(metrics: ScrollMetrics): number {
  const height = Number.isFinite(metrics.scrollHeight) ? metrics.scrollHeight : 0;
  const top = Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0;
  const client = Number.isFinite(metrics.clientHeight) ? metrics.clientHeight : 0;
  return Math.max(0, height - top - client);
}

/**
 * Returns true ONLY when the user genuinely scrolled upward far enough to read history.
 * Never returns true during programmatic scrolls or downward layout growth (streaming deltas,
 * newly loaded image thumbnails, or container height changes).
 */
export function shouldPauseAutoScrollOnScroll(params: {
  prevScrollTop: number;
  nextScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  isProgrammaticScroll: boolean;
  unpinThresholdPx?: number;
  minUpwardDeltaPx?: number;
}): boolean {
  if (params.isProgrammaticScroll) {
    return false;
  }
  const unpinThreshold = params.unpinThresholdPx ?? AUTO_SCROLL_UNPIN_DISTANCE_PX;
  const minUpwardDelta = params.minUpwardDeltaPx ?? AUTO_SCROLL_MIN_UPWARD_DELTA_PX;
  const scrolledUpward = params.prevScrollTop - params.nextScrollTop >= minUpwardDelta;
  if (!scrolledUpward) {
    return false;
  }
  const distance = computeDistanceFromBottom({
    scrollHeight: params.scrollHeight,
    scrollTop: params.nextScrollTop,
    clientHeight: params.clientHeight,
  });
  return distance >= unpinThreshold;
}

/**
 * Returns true when the viewport is back within the bottom threshold so scroll-paused
 * auto-follow can cleanly re-engage.
 */
export function shouldResumeAutoScrollOnScroll(params: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  repinThresholdPx?: number;
}): boolean {
  const repinThreshold = params.repinThresholdPx ?? AUTO_SCROLL_REPIN_DISTANCE_PX;
  return computeDistanceFromBottom(params) <= repinThreshold;
}

const MESSAGE_COUNT_FORMATTER = new Intl.NumberFormat('en-US');

/**
 * Formats integer message counts cleanly with thousands separators (e.g. `1,428`).
 */
export function formatMessageCount(count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return MESSAGE_COUNT_FORMATTER.format(safe);
}

/**
 * Counts non-divider user/model messages across the entire loaded caption list
 * (never capped at 300), matching Postgres `role IN ('user', 'model')` message semantics.
 */
export function countNonDividerCaptions(entries: readonly CaptionEntry[]): number {
  let count = 0;
  for (const entry of entries) {
    if (!entry || isDividerEntry(entry)) continue;
    if (entry.speaker !== 'user' && entry.speaker !== 'model') continue;
    if (
      entry.text.trim().length > 0 ||
      Boolean(entry.imageThumbnail?.trim() || entry.imageFullUrl?.trim())
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Parses a keyset pagination timestamp query param accepting either numeric epoch ms
 * (number or all-digit string) or an ISO-8601 date string.
 */
export function parsePaginationCursorTimestamp(raw: unknown): Date | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    const date = new Date(raw);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d{10,16}$/.test(trimmed)) {
    const ms = Number(trimmed);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date : null;
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  const date = new Date(parsedMs);
  return Number.isFinite(date.getTime()) ? date : null;
}

export interface PaginationCursor {
  beforeCreatedAt: string;
  beforeId: string;
}

/**
 * Returns the oldest loaded caption's `(beforeCreatedAt, beforeId)` keyset cursor
 * for fetching the previous page from Postgres without skipping duplicate timestamps.
 */
export function getOldestPaginationCursor(
  entries: readonly CaptionEntry[]
): PaginationCursor | null {
  if (entries.length === 0) return null;
  let oldest = entries[0];
  let oldestTs = resolveCaptionTimestamp(oldest);

  for (let i = 1; i < entries.length; i += 1) {
    const candidate = entries[i];
    const candidateTs = resolveCaptionTimestamp(candidate);
    if (candidateTs < oldestTs || (candidateTs === oldestTs && candidate.id < oldest.id)) {
      oldest = candidate;
      oldestTs = candidateTs;
    }
  }

  const iso =
    typeof oldest.createdAt === 'string' && Number.isFinite(Date.parse(oldest.createdAt))
      ? oldest.createdAt
      : new Date(oldestTs).toISOString();

  return {
    beforeCreatedAt: iso,
    beforeId: oldest.id,
  };
}

/**
 * Non-destructively prepends an older page of captions ahead of existing loaded captions,
 * deduplicating by `id` (keeping existing entries intact) and ordering older rows oldest → newest
 * with deterministic `(timestamp, id)` tie-breaking.
 */
export function prependOlderCaptions(
  existing: readonly CaptionEntry[],
  olderPage: readonly CaptionEntry[]
): CaptionEntry[] {
  if (olderPage.length === 0) {
    return existing as CaptionEntry[];
  }
  const existingIds = new Set(existing.map((entry) => entry.id));
  const seenOlderIds = new Set<string>();
  const uniqueOlder: CaptionEntry[] = [];

  for (const entry of olderPage) {
    if (!entry || !entry.id) continue;
    if (existingIds.has(entry.id) || seenOlderIds.has(entry.id)) {
      continue;
    }
    seenOlderIds.add(entry.id);
    uniqueOlder.push(entry);
  }

  if (uniqueOlder.length === 0) {
    return existing as CaptionEntry[];
  }

  uniqueOlder.sort((a, b) => {
    const tsDiff = resolveCaptionTimestamp(a) - resolveCaptionTimestamp(b);
    if (tsDiff !== 0) return tsDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return [...uniqueOlder, ...existing];
}

export interface HonestMessageCounts {
  loadedCount: number;
  totalCount: number;
  remainingCount: number;
  hasOlder: boolean;
}

/**
 * Computes honest loaded, total, and remaining message counts for sidebar and transcript UI.
 * Falls back cleanly to `loadedCount` in local-only mode where no server total exists.
 */
export function computeHonestMessageCounts(params: {
  captions: readonly CaptionEntry[];
  totalMessageCount?: number | null;
  hasOlderMessages?: boolean | null;
}): HonestMessageCounts {
  const loadedCount = countNonDividerCaptions(params.captions);
  const rawTotal =
    typeof params.totalMessageCount === 'number' && Number.isFinite(params.totalMessageCount)
      ? Math.max(0, Math.floor(params.totalMessageCount))
      : loadedCount;
  const totalCount = Math.max(loadedCount, rawTotal);
  const remainingCount = Math.max(0, totalCount - loadedCount);
  const hasOlder = params.hasOlderMessages === false ? false : remainingCount > 0;

  return {
    loadedCount,
    totalCount,
    remainingCount,
    hasOlder,
  };
}

/**
 * Keeps a persona's `totalMessageCount` and `hasOlderMessages` accurate when client captions
 * grow (new voice/text turns) or shrink (deleted caption / failed optimistic rollback).
 */
export function reconcileTotalMessageCountOnCaptionsChange(params: {
  prevCaptions: readonly CaptionEntry[];
  nextCaptions: readonly CaptionEntry[];
  prevTotalMessageCount?: number | null;
  prevHasOlderMessages?: boolean | null;
}): { totalMessageCount: number; hasOlderMessages: boolean } {
  const prevLoaded = countNonDividerCaptions(params.prevCaptions);
  const nextLoaded = countNonDividerCaptions(params.nextCaptions);
  const delta = nextLoaded - prevLoaded;

  const baseTotal =
    typeof params.prevTotalMessageCount === 'number' &&
    Number.isFinite(params.prevTotalMessageCount)
      ? Math.max(prevLoaded, Math.floor(params.prevTotalMessageCount))
      : prevLoaded;

  const nextTotal = Math.max(nextLoaded, baseTotal + delta);
  const nextHasOlder =
    params.prevHasOlderMessages === false ? false : nextTotal > nextLoaded;

  return {
    totalMessageCount: nextTotal,
    hasOlderMessages: nextHasOlder,
  };
}

export const DELETE_CONFIRM_AUTO_RESET_MS = 4000;

export interface CaptionActionState {
  activeActionCaptionId: string | null;
  confirmingDeleteCaptionId: string | null;
}

export const INITIAL_CAPTION_ACTION_STATE: CaptionActionState = {
  activeActionCaptionId: null,
  confirmingDeleteCaptionId: null,
};

/**
 * Determines whether tapping/clicking a message bubble should toggle touch tap-to-reveal
 * controls without interfering with desktop mouse clicks, links, buttons, image thumbnails,
 * drag-scrolling, or text selection.
 */
export function shouldToggleCaptionActionsOnBubbleTap(params: {
  pointerType: string | null | undefined;
  isCoarsePointer?: boolean;
  isInteractiveTarget: boolean;
  hasTextSelection: boolean;
  movedTooFar?: boolean;
}): boolean {
  if (params.isInteractiveTarget || params.hasTextSelection || params.movedTooFar) {
    return false;
  }
  if (params.pointerType === 'touch' || params.pointerType === 'pen') {
    return true;
  }
  if (!params.pointerType && params.isCoarsePointer) {
    return true;
  }
  return false;
}

/**
 * Toggles touch tap-to-reveal controls for `captionId`.
 * Tapping the same caption dismisses both its revealed actions and any pending delete confirm;
 * tapping a different caption switches focus to the new caption and clears prior delete confirm.
 */
export function toggleCaptionActionReveal(
  state: CaptionActionState,
  captionId: string
): CaptionActionState {
  if (!captionId) {
    return INITIAL_CAPTION_ACTION_STATE;
  }
  if (state.activeActionCaptionId === captionId) {
    return {
      activeActionCaptionId: null,
      confirmingDeleteCaptionId:
        state.confirmingDeleteCaptionId === captionId ? null : state.confirmingDeleteCaptionId,
    };
  }
  return {
    activeActionCaptionId: captionId,
    confirmingDeleteCaptionId: null,
  };
}

/**
 * Step 1 of 2-step inline delete confirmation: arms confirmation for `captionId` without deleting.
 * Preserves touch-revealed state if this caption was already revealed, without leaving a sticky
 * mobile reveal behind on desktop hover clicks.
 */
export function requestCaptionDeleteConfirm(
  state: CaptionActionState,
  captionId: string
): CaptionActionState {
  if (!captionId) return state;
  return {
    activeActionCaptionId: state.activeActionCaptionId === captionId ? captionId : null,
    confirmingDeleteCaptionId: captionId,
  };
}

/**
 * Step 2 of 2-step inline delete confirmation: only permits deletion when `captionId` is
 * actively armed in `confirmingDeleteCaptionId`, then resets action state cleanly.
 */
export function confirmCaptionDelete(
  state: CaptionActionState,
  captionId: string
): { nextState: CaptionActionState; shouldDelete: boolean } {
  if (!captionId || state.confirmingDeleteCaptionId !== captionId) {
    return { nextState: state, shouldDelete: false };
  }
  return {
    nextState: INITIAL_CAPTION_ACTION_STATE,
    shouldDelete: true,
  };
}

/**
 * Discord-style Shift+Click instant-delete decision for individual transcript messages:
 * skips the 2-step inline confirmation strictly when Shift is held AND the message is
 * currently eligible to be deleted (e.g. not read-only historical view and not streaming).
 */
export function resolveCaptionDeleteClick(
  state: CaptionActionState,
  captionId: string,
  options: { shiftKey?: boolean; canInstantDelete?: boolean } = {}
): { nextState: CaptionActionState; shouldDelete: boolean } {
  if (!captionId) {
    return { nextState: state, shouldDelete: false };
  }
  if (options.shiftKey === true && options.canInstantDelete !== false) {
    return {
      nextState: INITIAL_CAPTION_ACTION_STATE,
      shouldDelete: true,
    };
  }
  return {
    nextState: requestCaptionDeleteConfirm(state, captionId),
    shouldDelete: false,
  };
}

/**
 * Cancels pending inline delete confirmation (on cancel button, 4s timeout, copy click, or
 * desktop mouse-leave) while preserving touch-revealed Copy/Delete controls if active.
 */
export function cancelCaptionDeleteConfirm(
  state: CaptionActionState,
  captionId?: string | null
): CaptionActionState {
  if (!state.confirmingDeleteCaptionId) return state;
  if (captionId && state.confirmingDeleteCaptionId !== captionId) return state;
  return {
    ...state,
    confirmingDeleteCaptionId: null,
  };
}

/**
 * Dismisses all revealed caption actions and pending delete confirmations (outside tap, Esc,
 * persona switch, or view mode change).
 */
export function dismissCaptionActions(): CaptionActionState {
  return INITIAL_CAPTION_ACTION_STATE;
}

/**
 * Returns true when a caption's action controls must be explicitly visible and interactive
 * (touch-revealed or armed for 2-step delete confirmation).
 */
export function isCaptionActionsRevealed(
  state: CaptionActionState,
  captionId: string
): boolean {
  if (!captionId) return false;
  return (
    state.activeActionCaptionId === captionId ||
    state.confirmingDeleteCaptionId === captionId
  );
}
