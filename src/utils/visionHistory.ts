import { formatByteSizeKb } from './imageFrame.ts';
import type { VisionWatchSource } from './imageFrame.ts';

/** Maximum number of transmitted vision frames retained per persona in client RAM (never persisted). */
export const MAX_VISION_HISTORY = 40;

/** Approximate pixel height per line when translating DOM_DELTA_LINE wheel events horizontally. */
export const FILMSTRIP_WHEEL_LINE_PX = 16;

/** Distance (px) from the rightmost edge of the filmstrip considered "pinned near Live". */
export const FILMSTRIP_NEAR_END_THRESHOLD_PX = 48;

export interface HorizontalWheelScrollInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  scrollWidth: number;
  clientWidth: number;
}

/**
 * Translates a primarily vertical wheel gesture over an overflowing horizontal filmstrip into a
 * horizontal pixel scroll delta. Returns `null` when native browser scrolling/zooming should be
 * left untouched (no overflow, horizontal trackpad swipe, Shift+Wheel, or Ctrl/Cmd+Wheel).
 */
export function computeHorizontalWheelScrollDelta(
  input: HorizontalWheelScrollInput
): number | null {
  const {
    deltaX,
    deltaY,
    deltaMode,
    shiftKey,
    ctrlKey = false,
    metaKey = false,
    scrollWidth,
    clientWidth,
  } = input;

  if (
    !Number.isFinite(scrollWidth) ||
    !Number.isFinite(clientWidth) ||
    scrollWidth <= clientWidth
  ) {
    return null;
  }
  if (shiftKey || ctrlKey || metaKey) return null;
  if (!Number.isFinite(deltaY) || !Number.isFinite(deltaX)) return null;
  if (Math.abs(deltaY) <= Math.abs(deltaX)) return null;

  let multiplier = 1;
  if (deltaMode === 1) {
    // DOM_DELTA_LINE
    multiplier = FILMSTRIP_WHEEL_LINE_PX;
  } else if (deltaMode === 2) {
    // DOM_DELTA_PAGE
    multiplier = Math.max(1, clientWidth);
  }

  const delta = deltaY * multiplier;
  return delta === 0 ? null : delta;
}

/**
 * Returns true when a horizontal filmstrip is scrolled at or near its live (rightmost) end,
 * or when it does not overflow horizontally.
 */
export function isFilmstripNearEnd(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  thresholdPx = FILMSTRIP_NEAR_END_THRESHOLD_PX
): boolean {
  if (
    !Number.isFinite(scrollLeft) ||
    !Number.isFinite(clientWidth) ||
    !Number.isFinite(scrollWidth)
  ) {
    return true;
  }
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  if (maxScrollLeft === 0) return true;
  const safeThreshold =
    Number.isFinite(thresholdPx) && thresholdPx >= 0
      ? thresholdPx
      : FILMSTRIP_NEAR_END_THRESHOLD_PX;
  return maxScrollLeft - scrollLeft <= safeThreshold;
}

/**
 * Decides whether a newly arrived live frame should auto-scroll the filmstrip to the live end.
 * Never auto-scrolls when inspecting a past frame or when the user has manually scrolled left.
 */
export function shouldAutoScrollFilmstripOnNewFrame(options: {
  selectedFrameId: string | null;
  wasNearLiveEnd: boolean;
}): boolean {
  return options.selectedFrameId === null && options.wasNearLiveEnd;
}

export type VisionFrameSource = VisionWatchSource;

export interface VisionHistoryFrame {
  id: string;
  frameNumber: number;
  timestamp: number;
  source: VisionFrameSource;
  dataUrl: string;
  width: number;
  height: number;
  byteLength: number;
}

export interface VisionFrameCaptureInput {
  source: VisionFrameSource;
  dataUrl: string;
  width: number;
  height: number;
  byteLength: number;
  timestamp?: number;
  frameNumber?: number;
  id?: string;
}

export type VisionHistoryByPersona = Record<string, VisionHistoryFrame[]>;

export const EMPTY_VISION_HISTORY: readonly VisionHistoryFrame[] = Object.freeze([]);

/**
 * Appends a transmitted Watch Screen / Camera frame to a persona's chronological ring buffer,
 * assigning a monotonic `frameNumber` and evicting the oldest frame FIFO when exceeding `maxFrames` (default 40).
 */
export function appendVisionHistoryFrame(
  frames: readonly VisionHistoryFrame[],
  input: VisionFrameCaptureInput,
  maxFrames = MAX_VISION_HISTORY
): VisionHistoryFrame[] {
  const safeMax =
    Number.isFinite(maxFrames) && maxFrames >= 1 ? Math.floor(maxFrames) : MAX_VISION_HISTORY;
  const timestamp =
    typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)
      ? Math.floor(input.timestamp)
      : Date.now();
  const prevLastNumber = frames.length > 0 ? frames[frames.length - 1].frameNumber : 0;
  const frameNumber =
    typeof input.frameNumber === 'number' &&
    Number.isFinite(input.frameNumber) &&
    input.frameNumber > 0
      ? Math.floor(input.frameNumber)
      : prevLastNumber + 1;
  const id = input.id?.trim() || `vf-${frameNumber}-${timestamp}`;

  const nextFrame: VisionHistoryFrame = {
    id,
    frameNumber,
    timestamp,
    source: input.source === 'camera' ? 'camera' : 'screen',
    dataUrl: input.dataUrl,
    width: Math.max(1, Math.round(Number.isFinite(input.width) ? input.width : 1)),
    height: Math.max(1, Math.round(Number.isFinite(input.height) ? input.height : 1)),
    byteLength: Math.max(0, Math.round(Number.isFinite(input.byteLength) ? input.byteLength : 0)),
  };

  const combined = [...frames, nextFrame];
  return combined.length > safeMax ? combined.slice(combined.length - safeMax) : combined;
}

/**
 * Immutably appends a captured vision frame to the specified persona's RAM ring buffer.
 */
export function appendVisionHistoryForPersona(
  map: VisionHistoryByPersona,
  personaId: string,
  input: VisionFrameCaptureInput,
  maxFrames = MAX_VISION_HISTORY
): VisionHistoryByPersona {
  if (!personaId) return map;
  const existing = map[personaId] ?? EMPTY_VISION_HISTORY;
  return {
    ...map,
    [personaId]: appendVisionHistoryFrame(existing, input, maxFrames),
  };
}

/**
 * Clears a single persona's RAM vision frame history, returning the original map reference if already empty.
 */
export function clearVisionHistoryForPersona(
  map: VisionHistoryByPersona,
  personaId: string
): VisionHistoryByPersona {
  if (!personaId || !(personaId in map)) return map;
  const next: VisionHistoryByPersona = { ...map };
  delete next[personaId];
  return next;
}

/**
 * Returns the captured frames for a persona (or a stable empty readonly array).
 */
export function getVisionHistoryForPersona(
  map: VisionHistoryByPersona,
  personaId: string
): readonly VisionHistoryFrame[] {
  if (!personaId) return EMPTY_VISION_HISTORY;
  return map[personaId] ?? EMPTY_VISION_HISTORY;
}

export interface ResolvedVisionFrameSelection {
  frame: VisionHistoryFrame | null;
  index: number;
  isLive: boolean;
  wasEvicted: boolean;
}

/**
 * Resolves the currently displayed frame from a persona's ring buffer.
 * - `selectedFrameId === null` tracks the newest frame (Live mode).
 * - If a previously pinned frame was evicted by FIFO, clamps gracefully to the oldest remaining frame.
 */
export function resolveSelectedVisionFrame(
  frames: readonly VisionHistoryFrame[],
  selectedFrameId: string | null
): ResolvedVisionFrameSelection {
  if (frames.length === 0) {
    return {
      frame: null,
      index: -1,
      isLive: selectedFrameId === null,
      wasEvicted: false,
    };
  }

  if (selectedFrameId === null) {
    const latestIdx = frames.length - 1;
    return {
      frame: frames[latestIdx],
      index: latestIdx,
      isLive: true,
      wasEvicted: false,
    };
  }

  const foundIdx = frames.findIndex((frame) => frame.id === selectedFrameId);
  if (foundIdx >= 0) {
    return {
      frame: frames[foundIdx],
      index: foundIdx,
      isLive: false,
      wasEvicted: false,
    };
  }

  return {
    frame: frames[0],
    index: 0,
    isLive: false,
    wasEvicted: true,
  };
}

/**
 * Pure keyboard/button scrubber (`←` / `→`) across the vision ring buffer.
 * Returns the next `selectedFrameId` (or `null` to return to Live when `allowReturnToLive` is true).
 */
export function stepVisionFrameScrub(options: {
  frames: readonly VisionHistoryFrame[];
  selectedFrameId: string | null;
  direction: 'prev' | 'next';
  allowReturnToLive: boolean;
  fromLiveVideo?: boolean;
}): string | null {
  const { frames, selectedFrameId, direction, allowReturnToLive, fromLiveVideo = false } = options;
  if (frames.length === 0) return null;

  if (selectedFrameId === null) {
    if (direction === 'prev') {
      if (fromLiveVideo) {
        return frames[frames.length - 1].id;
      }
      return frames.length >= 2 ? frames[frames.length - 2].id : frames[0].id;
    }
    return allowReturnToLive ? null : frames[frames.length - 1].id;
  }

  const currentIdx = frames.findIndex((frame) => frame.id === selectedFrameId);
  if (currentIdx === -1) {
    if (direction === 'prev') {
      return frames[0].id;
    }
    if (frames.length > 1) {
      return frames[1].id;
    }
    return allowReturnToLive ? null : frames[0].id;
  }

  if (direction === 'prev') {
    return frames[Math.max(0, currentIdx - 1)].id;
  }

  if (currentIdx >= frames.length - 1) {
    return allowReturnToLive ? null : frames[frames.length - 1].id;
  }
  return frames[currentIdx + 1].id;
}

/**
 * Formats a frame timestamp as 12-hour local `h:mm:ss AM/PM` (or `h:mm AM/PM` when `includeSeconds` is false).
 */
export function formatVisionFrameTime(
  timestamp: number,
  options?: { includeSeconds?: boolean }
): string {
  const includeSeconds = options?.includeSeconds ?? true;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return includeSeconds ? '--:--:--' : '--:--';
  }
  const rawHours = date.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hour12 = rawHours % 12 || 12;
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (!includeSeconds) {
    return `${hour12}:${mm} ${period}`;
  }
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hour12}:${mm}:${ss} ${period}`;
}

export function formatVisionFrameSourceLabel(source: VisionFrameSource): string {
  return source === 'camera' ? 'Camera' : 'Screen';
}

/**
 * Formats complete single-line vision frame metadata:
 * e.g. `#68 · Camera · 2:05:22 PM · 768×432 · 38.4 KB`
 */
export function formatVisionFrameMeta(frame: VisionHistoryFrame): string {
  return `#${frame.frameNumber} · ${formatVisionFrameSourceLabel(frame.source)} · ${formatVisionFrameTime(frame.timestamp)} · ${frame.width}×${frame.height} · ${formatByteSizeKb(frame.byteLength)}`;
}

export type VisionFrameContextState = 'in_context' | 'likely_trimmed' | 'prior_call';

export interface VisionFrameContextOptions {
  isCallActive: boolean;
  sessionStartedAtMs?: number | null;
  lastCompressionAtMs?: number | null;
}

export interface ResolveVisionFrameContextInput {
  isCallActive: boolean;
  isDuplexMode: boolean;
  callPersonaId?: string | null;
  targetPersonaId: string;
  liveContextPersonaId?: string | null;
  sessionStartedAtMs?: number | null;
  lastCompressionAtMs?: number | null;
}

/**
 * Resolves safe `VisionFrameContextOptions` for Live 1 vs Duplex 1 calls.
 * Duplex 1 does not expose Live 1's sliding-window compression tracker, so prior Live 1
 * RAM frames are strictly reported as `prior_call` rather than falsely labeled `in_context`.
 */
export function resolveVisionFrameContextOptions(
  input: ResolveVisionFrameContextInput
): VisionFrameContextOptions {
  const isMatchingLive1Call = Boolean(
    input.isCallActive &&
      !input.isDuplexMode &&
      input.targetPersonaId &&
      (input.callPersonaId == null || input.callPersonaId === input.targetPersonaId)
  );
  if (!isMatchingLive1Call) {
    return {
      isCallActive: false,
      sessionStartedAtMs: null,
      lastCompressionAtMs: null,
    };
  }
  const hasLiveContextForTarget = input.liveContextPersonaId === input.targetPersonaId;
  return {
    isCallActive: true,
    sessionStartedAtMs: hasLiveContextForTarget ? (input.sessionStartedAtMs ?? null) : null,
    lastCompressionAtMs: hasLiveContextForTarget ? (input.lastCompressionAtMs ?? null) : null,
  };
}

export interface VisionHistoryContextCounts {
  inContext: number;
  likelyTrimmed: number;
  priorCall: number;
  total: number;
}

/**
 * Classifies whether a RAM-cached vision frame is still likely inside Live 1's active context,
 * likely flushed by a 14k→8k sliding-window compression drop, or captured before the current call.
 */
export function classifyVisionFrameContextState(
  frameCapturedAtMs: number,
  options: VisionFrameContextOptions
): VisionFrameContextState {
  if (
    !options.isCallActive ||
    (options.sessionStartedAtMs != null && frameCapturedAtMs < options.sessionStartedAtMs)
  ) {
    return 'prior_call';
  }
  if (options.lastCompressionAtMs != null && frameCapturedAtMs < options.lastCompressionAtMs) {
    return 'likely_trimmed';
  }
  return 'in_context';
}

/**
 * Summarizes how many retained vision frames fall into each context state.
 */
export function countVisionHistoryContextStates(
  frames: readonly VisionHistoryFrame[],
  options: VisionFrameContextOptions
): VisionHistoryContextCounts {
  let inContext = 0;
  let likelyTrimmed = 0;
  let priorCall = 0;
  for (const frame of frames) {
    const state = classifyVisionFrameContextState(frame.timestamp, options);
    if (state === 'prior_call') {
      priorCall += 1;
    } else if (state === 'likely_trimmed') {
      likelyTrimmed += 1;
    } else {
      inContext += 1;
    }
  }
  return { inContext, likelyTrimmed, priorCall, total: frames.length };
}

export const VISION_CONTEXT_TOOLTIP_PRIOR_CALL =
  'Sent before the current live session — not in active context';
export const VISION_CONTEXT_TOOLTIP_LIKELY_TRIMMED =
  'Sent before the latest 14k→8k compression drop — likely compressed out of live context';

export function getVisionFrameContextTooltip(state: VisionFrameContextState): string | null {
  if (state === 'prior_call') return VISION_CONTEXT_TOOLTIP_PRIOR_CALL;
  if (state === 'likely_trimmed') return VISION_CONTEXT_TOOLTIP_LIKELY_TRIMMED;
  return null;
}

export interface VisionFrameActionTarget {
  frameNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface StagedVisionFrameImage {
  thumbnailDataUrl: string;
  fullDataUrl: string;
  width: number;
  height: number;
}

/**
 * Generates a clean download filename for a captured RAM vision frame.
 */
export function buildVisionFrameFilename(frameNumber: number): string {
  const safeNumber =
    typeof frameNumber === 'number' && Number.isFinite(frameNumber) && frameNumber >= 0
      ? Math.floor(frameNumber)
      : 0;
  return `vesper-frame-${safeNumber}.jpg`;
}

/**
 * Converts a RAM-cached vision frame directly into a composer staged image object
 * without re-encoding or persisting to Postgres.
 */
export function buildStagedImageFromVisionFrame(
  frame: VisionFrameActionTarget | null | undefined
): StagedVisionFrameImage | null {
  if (!frame || typeof frame.dataUrl !== 'string') return null;
  const trimmedUrl = frame.dataUrl.trim();
  if (!/^data:image\/(?:jpeg|jpg|png|webp|gif);base64,/i.test(trimmedUrl)) {
    return null;
  }
  const width =
    typeof frame.width === 'number' && Number.isFinite(frame.width) && frame.width > 0
      ? Math.round(frame.width)
      : 0;
  const height =
    typeof frame.height === 'number' && Number.isFinite(frame.height) && frame.height > 0
      ? Math.round(frame.height)
      : 0;
  if (width <= 0 || height <= 0) return null;
  return {
    thumbnailDataUrl: trimmedUrl,
    fullDataUrl: trimmedUrl,
    width,
    height,
  };
}

/**
 * Triggers a direct client-side download of a JPEG vision frame data URL.
 */
export function saveVisionFrameToFile(
  frame: Pick<VisionFrameActionTarget, 'frameNumber' | 'dataUrl'>
): boolean {
  if (typeof document === 'undefined' || !frame.dataUrl) return false;
  try {
    const link = document.createElement('a');
    link.href = frame.dataUrl;
    link.download = buildVisionFrameFilename(frame.frameNumber);
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    return true;
  } catch {
    return false;
  }
}

/**
 * Decodes an image data URL onto an offscreen canvas and encodes it as a PNG Blob
 * (required by Chromium/Safari `ClipboardItem` image writes).
 */
export async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('Clipboard image conversion is unavailable in this environment.');
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode vision frame image.'));
    el.src = dataUrl;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error('Vision frame has invalid dimensions.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas context.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((next) => resolve(next), 'image/png');
  });
  if (!blob) {
    throw new Error('Could not encode PNG image for clipboard.');
  }
  return blob;
}

/**
 * Copies a JPEG vision frame data URL to the system clipboard as `image/png`.
 */
export async function copyVisionFrameAsPng(
  dataUrl: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return {
      ok: false,
      error: 'Image clipboard copy is not supported in this browser.',
    };
  }

  try {
    const blob = await dataUrlToPngBlob(dataUrl);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error && err.message.trim()
          ? err.message
          : 'Could not copy image to clipboard.',
    };
  }
}
