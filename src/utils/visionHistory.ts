import { formatByteSizeKb } from './imageFrame.ts';
import type { VisionWatchSource } from './imageFrame.ts';

/** Maximum number of transmitted vision frames retained per persona in client RAM (never persisted). */
export const MAX_VISION_HISTORY = 40;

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
 * Formats a frame timestamp as zero-padded 24-hour local `HH:MM:SS`.
 */
export function formatVisionFrameTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '00:00:00';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatVisionFrameSourceLabel(source: VisionFrameSource): string {
  return source === 'camera' ? 'Camera' : 'Screen';
}

/**
 * Formats complete single-line vision frame metadata:
 * e.g. `#68 · Camera · 14:05:22 · 768×432 · 38.4 KB`
 */
export function formatVisionFrameMeta(frame: VisionHistoryFrame): string {
  return `#${frame.frameNumber} · ${formatVisionFrameSourceLabel(frame.source)} · ${formatVisionFrameTime(frame.timestamp)} · ${frame.width}×${frame.height} · ${formatByteSizeKb(frame.byteLength)}`;
}
