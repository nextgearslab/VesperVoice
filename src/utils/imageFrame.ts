export const MAX_VISION_DIMENSION = 768;
export const VISION_JPEG_QUALITY = 0.75;
export const THUMBNAIL_MAX_DIMENSION = 180;
export const WATCH_SCREEN_INTERVAL_MS = 8000; // 0.125 FPS (1 frame every 8 seconds)
export const MIN_VISION_CROP_SIZE = 0.1;

export type NormalizedCropRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export interface RenderedMediaContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CropSourcePixels {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface PointerPoint {
  x: number;
  y: number;
}

export const LIVE_VISION_CADENCE_OPTIONS = [8, 4, 2] as const;
export type LiveVisionCadenceSec = 8 | 4 | 2;
export const DEFAULT_LIVE_VISION_CADENCE_SEC: LiveVisionCadenceSec = 8;
export const LIVE_VISION_CADENCE_STORAGE_KEY = 'vesper_live_vision_cadence_v1';
export const LIVE_VISION_KEEPALIVE_TARGET_SEC = 64;

export interface CadenceStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Strictly normalizes an unknown value into a supported Live 1 vision cadence (8, 4, or 2 sec).
 */
export function sanitizeLiveVisionCadence(raw: unknown): LiveVisionCadenceSec {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : NaN;
  if (num === 8 || num === 4 || num === 2) {
    return num;
  }
  return DEFAULT_LIVE_VISION_CADENCE_SEC;
}

/**
 * Computes the max consecutive unchanged ticks that may be skipped before sending a
 * keepalive refresh frame, keeping the refresh cadence roughly time-based (~64s).
 * 8s -> 7 skips, 4s -> 15 skips, 2s -> 31 skips.
 */
export function computeMaxConsecutiveVisionSkips(
  intervalSec: LiveVisionCadenceSec,
  keepaliveTargetSec = LIVE_VISION_KEEPALIVE_TARGET_SEC
): number {
  const safeInterval = sanitizeLiveVisionCadence(intervalSec);
  const safeTarget =
    typeof keepaliveTargetSec === 'number' &&
    Number.isFinite(keepaliveTargetSec) &&
    keepaliveTargetSec > 0
      ? keepaliveTargetSec
      : LIVE_VISION_KEEPALIVE_TARGET_SEC;
  return Math.max(0, Math.ceil(safeTarget / safeInterval) - 1);
}

function resolveCadenceStorage(storage?: CadenceStorageLike | null): CadenceStorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }
  return null;
}

export function loadLiveVisionCadence(storage?: CadenceStorageLike | null): LiveVisionCadenceSec {
  const target = resolveCadenceStorage(storage);
  if (!target) {
    return DEFAULT_LIVE_VISION_CADENCE_SEC;
  }
  try {
    return sanitizeLiveVisionCadence(target.getItem(LIVE_VISION_CADENCE_STORAGE_KEY));
  } catch {
    return DEFAULT_LIVE_VISION_CADENCE_SEC;
  }
}

export function saveLiveVisionCadence(
  cadenceSec: LiveVisionCadenceSec,
  storage?: CadenceStorageLike | null
): void {
  const target = resolveCadenceStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.setItem(LIVE_VISION_CADENCE_STORAGE_KEY, String(sanitizeLiveVisionCadence(cadenceSec)));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export const VISION_DIFF_WIDTH = 32;
export const VISION_DIFF_HEIGHT = 18;
export const VISION_DIFF_CELL_COUNT = VISION_DIFF_WIDTH * VISION_DIFF_HEIGHT;
export const VISION_TOKENS_PER_FRAME = 258;
export const MAX_CONSECUTIVE_VISION_SKIPS = 7;

export const VISION_DIFF_THRESHOLDS = {
  screen: {
    meanDiff: 1.5,
    changedRatio: 0.015,
    cellDelta: 12,
  },
  camera: {
    meanDiff: 4.5,
    changedRatio: 0.06,
    cellDelta: 18,
  },
} as const;

export const VISION_ZOOM_MIN = 1;
export const VISION_ZOOM_MAX = 4;
export const VISION_ZOOM_STEP = 0.25;
export const VISION_ZOOM_PRESETS = [1, 1.5, 2] as const;

export interface VisionPanOffset {
  x: number;
  y: number;
}

export function clampVisionZoom(scale: number): number {
  if (!Number.isFinite(scale)) return VISION_ZOOM_MIN;
  const clamped = Math.max(VISION_ZOOM_MIN, Math.min(VISION_ZOOM_MAX, scale));
  return Math.round(clamped * 100) / 100;
}

export function stepVisionZoom(
  current: number,
  direction: 'in' | 'out',
  step = VISION_ZOOM_STEP
): number {
  const safeCurrent = clampVisionZoom(current);
  const safeStep = Number.isFinite(step) && step > 0 ? step : VISION_ZOOM_STEP;
  return clampVisionZoom(direction === 'in' ? safeCurrent + safeStep : safeCurrent - safeStep);
}

/**
 * Clamps pan offsets relative to the fitted lightbox viewport so zoomed media
 * stays reachable and automatically centers when zoomed back to Fit (1x).
 */
export function clampVisionPan(
  pan: VisionPanOffset,
  scale: number,
  viewport: { width: number; height: number }
): VisionPanOffset {
  const safeScale = clampVisionZoom(scale);
  if (
    safeScale <= VISION_ZOOM_MIN ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { x: 0, y: 0 };
  }
  const maxX = ((safeScale - 1) * viewport.width) / 2;
  const maxY = ((safeScale - 1) * viewport.height) / 2;
  const x = Number.isFinite(pan.x) ? Math.max(-maxX, Math.min(maxX, pan.x)) : 0;
  const y = Number.isFinite(pan.y) ? Math.max(-maxY, Math.min(maxY, pan.y)) : 0;
  return { x, y };
}

export function formatVisionZoomPercent(scale: number): string {
  return `${Math.round(clampVisionZoom(scale) * 100)}%`;
}

export type VisionWatchSource = 'screen' | 'camera';
export type CameraFacingMode = 'user' | 'environment';

export interface VisionFrameDiffResult {
  meanDiff: number;
  changedRatio: number;
}

export type VisionFrameSendReason =
  | 'initial'
  | 'forced'
  | 'keepalive'
  | 'changed'
  | 'unchanged';

export interface ShouldSendVisionFrameInput {
  source: VisionWatchSource;
  prevLuma: Uint8Array | null;
  nextLuma: Uint8Array;
  consecutiveSkips: number;
  maxConsecutiveSkips?: number;
  forceSend?: boolean;
}

export interface ShouldSendVisionFrameDecision {
  shouldSend: boolean;
  reason: VisionFrameSendReason;
  meanDiff: number;
  changedRatio: number;
}

export interface VisionFrameSkippedInfo {
  source: VisionWatchSource;
  consecutiveSkips: number;
  totalSkipped: number;
  meanDiff: number;
  changedRatio: number;
  timestamp: number;
}

/**
 * Converts RGBA pixel data into packed Rec.601 grayscale luma bytes (0..255).
 */
export function rgbaToLuma(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const pixelCount = Math.floor(rgba.length / 4);
  const luma = new Uint8Array(pixelCount);
  for (let p = 0, i = 0; p < pixelCount; p += 1, i += 4) {
    luma[p] = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2] + 128) >> 8;
  }
  return luma;
}

/**
 * Computes average absolute luma delta and fraction of cells exceeding `cellDeltaThreshold`
 * between two downsampled grayscale frames (e.g. 32x18 = 576 cells).
 */
export function computeVisionFrameDiff(
  prevLuma: Uint8Array,
  nextLuma: Uint8Array,
  cellDeltaThreshold: number = VISION_DIFF_THRESHOLDS.screen.cellDelta
): VisionFrameDiffResult {
  if (prevLuma.length === 0 && nextLuma.length === 0) {
    return { meanDiff: 0, changedRatio: 0 };
  }
  if (prevLuma.length === 0 || nextLuma.length === 0 || prevLuma.length !== nextLuma.length) {
    return { meanDiff: 255, changedRatio: 1 };
  }

  const safeThreshold =
    Number.isFinite(cellDeltaThreshold) && cellDeltaThreshold >= 0
      ? cellDeltaThreshold
      : VISION_DIFF_THRESHOLDS.screen.cellDelta;

  let totalDiff = 0;
  let changedCells = 0;
  const len = prevLuma.length;

  for (let i = 0; i < len; i += 1) {
    const delta = Math.abs(nextLuma[i] - prevLuma[i]);
    totalDiff += delta;
    if (delta >= safeThreshold) {
      changedCells += 1;
    }
  }

  return {
    meanDiff: totalDiff / len,
    changedRatio: changedCells / len,
  };
}

export interface VisionDedupState {
  prevLuma: Uint8Array | null;
  consecutiveSkips: number;
  forceNextFrame: boolean;
}

/**
 * Resets the unchanged-frame deduplication baseline so the very next cadence tick
 * always sends 1 fresh frame (e.g. after Live 1 context compression, rollover, or reconnect).
 */
export function resetVisionDedupState(): VisionDedupState {
  return {
    prevLuma: null,
    consecutiveSkips: 0,
    forceNextFrame: true,
  };
}

/**
 * Decides whether a Watch Screen / Camera tick should be encoded and sent to the AI
 * based on source-specific perceptual diff thresholds, keepalive ceiling, and force-send flags.
 */
export function shouldSendVisionFrame({
  source,
  prevLuma,
  nextLuma,
  consecutiveSkips,
  maxConsecutiveSkips = MAX_CONSECUTIVE_VISION_SKIPS,
  forceSend = false,
}: ShouldSendVisionFrameInput): ShouldSendVisionFrameDecision {
  if (!prevLuma || prevLuma.length === 0) {
    return {
      shouldSend: true,
      reason: 'initial',
      meanDiff: 0,
      changedRatio: 0,
    };
  }

  const thresholds = VISION_DIFF_THRESHOLDS[source];
  const { meanDiff, changedRatio } = computeVisionFrameDiff(
    prevLuma,
    nextLuma,
    thresholds.cellDelta
  );

  if (forceSend) {
    return {
      shouldSend: true,
      reason: 'forced',
      meanDiff,
      changedRatio,
    };
  }

  if (meanDiff >= thresholds.meanDiff || changedRatio >= thresholds.changedRatio) {
    return {
      shouldSend: true,
      reason: 'changed',
      meanDiff,
      changedRatio,
    };
  }

  const safeSkips =
    Number.isFinite(consecutiveSkips) && consecutiveSkips > 0 ? Math.floor(consecutiveSkips) : 0;
  const effectiveMaxSkips =
    typeof maxConsecutiveSkips === 'number' &&
    Number.isFinite(maxConsecutiveSkips) &&
    maxConsecutiveSkips >= 0
      ? Math.floor(maxConsecutiveSkips)
      : MAX_CONSECUTIVE_VISION_SKIPS;
  if (safeSkips >= effectiveMaxSkips) {
    return {
      shouldSend: true,
      reason: 'keepalive',
      meanDiff,
      changedRatio,
    };
  }

  return {
    shouldSend: false,
    reason: 'unchanged',
    meanDiff,
    changedRatio,
  };
}

/**
 * Estimates total vision tokens saved by skipped unchanged frames (258 tokens/frame).
 */
export function estimateSavedVisionTokens(skippedFrameCount: number): number {
  if (!Number.isFinite(skippedFrameCount) || skippedFrameCount <= 0) {
    return 0;
  }
  return Math.floor(skippedFrameCount) * VISION_TOKENS_PER_FRAME;
}

/**
 * Formats a compact savings badge readout (e.g. "Skipped 12 unchanged · ~3.1k tok saved").
 */
export function formatVisionSkippedSummary(skippedFrameCount: number): string | null {
  const count = Number.isFinite(skippedFrameCount) ? Math.floor(skippedFrameCount) : 0;
  if (count <= 0) {
    return null;
  }
  const savedTokens = count * VISION_TOKENS_PER_FRAME;
  let tokenLabel: string;
  if (savedTokens < 1000) {
    tokenLabel = String(savedTokens);
  } else {
    const rounded = Math.round((savedTokens / 1000) * 10) / 10;
    tokenLabel = Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
  }
  return `Skipped ${count} unchanged · ~${tokenLabel} tok saved`;
}

export interface ScaledDimensions {
  width: number;
  height: number;
}

export interface CapturedVisionFrame {
  base64: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
  byteSize: number;
}

export interface TransmittedVisionFrame {
  dataUrl: string;
  width: number;
  height: number;
  byteSize: number;
  sentAt: number;
  seq: number;
}

/**
 * Estimates exact decoded byte size from a base64 string (or data URL).
 */
export function estimateBase64ByteSize(base64OrDataUrl: string): number {
  if (!base64OrDataUrl) return 0;
  const commaIdx = base64OrDataUrl.indexOf(',');
  const raw = (commaIdx >= 0 ? base64OrDataUrl.slice(commaIdx + 1) : base64OrDataUrl).replace(
    /\s+/g,
    ''
  );
  if (!raw) return 0;
  let padding = 0;
  if (raw.endsWith('==')) {
    padding = 2;
  } else if (raw.endsWith('=')) {
    padding = 1;
  }
  return Math.max(0, Math.floor((raw.length * 3) / 4) - padding);
}

/**
 * Formats byte size into a compact KB readout (e.g. "42.5 KB", "118 KB").
 */
export function formatByteSizeKb(byteSize: number): string {
  const safe = Number.isFinite(byteSize) && byteSize > 0 ? byteSize : 0;
  const kb = safe / 1024;
  if (kb >= 100) {
    return `${Math.round(kb)} KB`;
  }
  return `${kb.toFixed(1)} KB`;
}

/**
 * Builds MediaTrackConstraints for desktop/mobile camera sharing with front/rear facingMode.
 */
export function buildCameraTrackConstraints(
  facingMode: CameraFacingMode = 'user'
): MediaTrackConstraints {
  return {
    facingMode: { ideal: facingMode },
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 15, max: 30 },
  };
}

/**
 * Scales width/height proportionally so the longest edge never exceeds maxDimension,
 * while never upscaling images smaller than maxDimension.
 */
export function computeScaledDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxDimension = MAX_VISION_DIMENSION
): ScaledDimensions {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  const maxEdge = Math.max(safeW, safeH);
  if (maxEdge <= maxDimension) {
    return { width: safeW, height: safeH };
  }
  const scale = maxDimension / maxEdge;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * Computes the exact rendered media rectangle ({ left, top, width, height }) inside
 * an `object-contain` container, accounting for letterbox/pillarbox bars.
 */
export function getRenderedMediaContentRect(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number
): RenderedMediaContentRect {
  if (
    !Number.isFinite(containerW) ||
    !Number.isFinite(containerH) ||
    !Number.isFinite(mediaW) ||
    !Number.isFinite(mediaH) ||
    containerW <= 0 ||
    containerH <= 0 ||
    mediaW <= 0 ||
    mediaH <= 0
  ) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  const containerAspect = containerW / containerH;
  const mediaAspect = mediaW / mediaH;

  if (mediaAspect > containerAspect) {
    const width = containerW;
    const height = containerW / mediaAspect;
    return {
      left: 0,
      top: (containerH - height) / 2,
      width,
      height,
    };
  }

  const height = containerH;
  const width = containerH * mediaAspect;
  return {
    left: (containerW - width) / 2,
    top: 0,
    width,
    height,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Clamps pointer drag endpoints strictly inside `contentRect`, normalizes to 0..1,
 * and rejects crops smaller than `minSize` (default 10% width or height).
 */
export function normalizePointerCropRect(
  startPt: PointerPoint,
  endPt: PointerPoint,
  contentRect: RenderedMediaContentRect,
  minSize = MIN_VISION_CROP_SIZE
): NormalizedCropRect | null {
  if (
    !Number.isFinite(contentRect.width) ||
    !Number.isFinite(contentRect.height) ||
    !Number.isFinite(contentRect.left) ||
    !Number.isFinite(contentRect.top) ||
    contentRect.width <= 0 ||
    contentRect.height <= 0 ||
    !Number.isFinite(startPt.x) ||
    !Number.isFinite(startPt.y) ||
    !Number.isFinite(endPt.x) ||
    !Number.isFinite(endPt.y)
  ) {
    return null;
  }

  const minX = contentRect.left;
  const maxX = contentRect.left + contentRect.width;
  const minY = contentRect.top;
  const maxY = contentRect.top + contentRect.height;

  const x1 = Math.max(minX, Math.min(maxX, startPt.x));
  const y1 = Math.max(minY, Math.min(maxY, startPt.y));
  const x2 = Math.max(minX, Math.min(maxX, endPt.x));
  const y2 = Math.max(minY, Math.min(maxY, endPt.y));

  const x = clamp01((Math.min(x1, x2) - contentRect.left) / contentRect.width);
  const y = clamp01((Math.min(y1, y2) - contentRect.top) / contentRect.height);
  const w = Math.max(0, Math.min(1 - x, Math.abs(x2 - x1) / contentRect.width));
  const h = Math.max(0, Math.min(1 - y, Math.abs(y2 - y1) / contentRect.height));

  const safeMin =
    Number.isFinite(minSize) && minSize > 0 ? Math.min(1, minSize) : MIN_VISION_CROP_SIZE;
  if (w < safeMin || h < safeMin) {
    return null;
  }

  return { x, y, w, h };
}

/**
 * Translates a normalized crop rectangle by `(dxNorm, dyNorm)`, clamping `x` within
 * `[0, 1 - rect.w]` and `y` within `[0, 1 - rect.h]` while preserving `rect.w` and `rect.h`.
 */
export function translateCropRect(
  rect: NormalizedCropRect,
  dxNorm: number,
  dyNorm: number
): NormalizedCropRect {
  const safeW = clamp01(rect.w);
  const safeH = clamp01(rect.h);
  const dx = Number.isFinite(dxNorm) ? dxNorm : 0;
  const dy = Number.isFinite(dyNorm) ? dyNorm : 0;
  const maxX = Math.max(0, 1 - safeW);
  const maxY = Math.max(0, 1 - safeH);
  const x = Math.max(0, Math.min(maxX, (Number.isFinite(rect.x) ? rect.x : 0) + dx));
  const y = Math.max(0, Math.min(maxY, (Number.isFinite(rect.y) ? rect.y : 0) + dy));
  return { x, y, w: safeW, h: safeH };
}

/**
 * Builds a stable string fingerprint for an optional crop rect so deduplication logic
 * can immediately detect any applied, adjusted, or reset crop region.
 */
export function getVisionCropFingerprint(cropRect?: NormalizedCropRect | null): string {
  if (!cropRect) return 'full';
  const w = clamp01(cropRect.w);
  const h = clamp01(cropRect.h);
  const x = Math.max(0, Math.min(1 - w, clamp01(cropRect.x)));
  const y = Math.max(0, Math.min(1 - h, clamp01(cropRect.y)));
  return `${x.toFixed(4)},${y.toFixed(4)},${w.toFixed(4)},${h.toFixed(4)}`;
}

/**
 * Returns true whenever a crop rect was applied, adjusted, or reset compared to `prev`.
 */
export function hasVisionCropChanged(
  prev: NormalizedCropRect | null | undefined,
  next: NormalizedCropRect | null | undefined
): boolean {
  return getVisionCropFingerprint(prev) !== getVisionCropFingerprint(next);
}

/**
 * Converts an optional normalized crop rect (0..1) into integer source pixels
 * strictly clamped within `videoW × videoH`.
 */
export function resolveCropSourcePixels(
  videoW: number,
  videoH: number,
  cropRect?: NormalizedCropRect | null
): CropSourcePixels {
  const safeW = Math.max(1, Math.round(Number.isFinite(videoW) ? videoW : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(videoH) ? videoH : 1));

  if (!cropRect) {
    return { sx: 0, sy: 0, sw: safeW, sh: safeH };
  }

  const x1 = clamp01(cropRect.x);
  const y1 = clamp01(cropRect.y);
  const x2 = clamp01(cropRect.x + (Number.isFinite(cropRect.w) ? cropRect.w : 0));
  const y2 = clamp01(cropRect.y + (Number.isFinite(cropRect.h) ? cropRect.h : 0));

  if (x2 <= x1 || y2 <= y1) {
    return { sx: 0, sy: 0, sw: safeW, sh: safeH };
  }

  const sx = Math.max(0, Math.min(safeW - 1, Math.floor(x1 * safeW)));
  const sy = Math.max(0, Math.min(safeH - 1, Math.floor(y1 * safeH)));
  const sw = Math.max(1, Math.min(safeW - sx, Math.round((x2 - x1) * safeW)));
  const sh = Math.max(1, Math.min(safeH - sy, Math.round((y2 - y1) * safeH)));

  return { sx, sy, sw, sh };
}

/**
 * Computes output dimensions for a cropped source region, preserving aspect ratio
 * with `max(width, height) <= maxDim` and never upscaling smaller crops.
 */
export function computeCroppedOutputDimensions(
  sw: number,
  sh: number,
  maxDim = MAX_VISION_DIMENSION
): ScaledDimensions {
  return computeScaledDimensions(sw, sh, maxDim);
}

function drawScaledJpegDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
  quality: number,
  cropRect?: NormalizedCropRect | null
): { dataUrl: string; width: number; height: number } {
  const { sx, sy, sw, sh } = resolveCropSourcePixels(srcWidth, srcHeight, cropRect);
  const { width, height } = computeCroppedOutputDimensions(sw, sh, maxDimension);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, width, height };
}

function stripDataUrlPrefix(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function encodeSourceToVisionFrame(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  quality = VISION_JPEG_QUALITY,
  cropRect?: NormalizedCropRect | null
): CapturedVisionFrame {
  const full = drawScaledJpegDataUrl(
    source,
    srcWidth,
    srcHeight,
    MAX_VISION_DIMENSION,
    quality,
    cropRect
  );
  const thumb = drawScaledJpegDataUrl(
    source,
    srcWidth,
    srcHeight,
    THUMBNAIL_MAX_DIMENSION,
    0.65,
    cropRect
  );
  const base64 = stripDataUrlPrefix(full.dataUrl);
  return {
    base64,
    dataUrl: full.dataUrl,
    thumbnailDataUrl: thumb.dataUrl,
    width: full.width,
    height: full.height,
    byteSize: estimateBase64ByteSize(base64),
  };
}

/**
 * Converts a pasted or uploaded image File/Blob into a 768px max-edge JPEG frame
 * plus a compact thumbnail data URL for Live Captions.
 */
export async function imageBlobToVisionFrame(blob: Blob): Promise<CapturedVisionFrame> {
  if (!blob.type.startsWith('image/')) {
    throw new Error('Selected file is not an image.');
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = objectUrl;
    });
    return encodeSourceToVisionFrame(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function waitForVideoReady(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      reject(new Error('Timed out waiting for screen video frame.'));
    }, 5000);
    const onReady = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        window.clearTimeout(timeout);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('playing', onReady);
        resolve();
      }
    };
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('playing', onReady);
  });
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore stop errors
    }
  }
}

/**
 * Prompts getDisplayMedia, grabs 1 single 768px JPEG frame, and IMMEDIATELY stops
 * the screen capture track for zero ongoing token burn.
 */
export async function captureSingleScreenFrame(options?: {
  quality?: number;
}): Promise<CapturedVisionFrame> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    throw new Error('Screen capture is not supported in this browser.');
  }

  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 5 } },
      audio: false,
    });
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    await waitForVideoReady(video);
    const frame = encodeSourceToVisionFrame(
      video,
      video.videoWidth,
      video.videoHeight,
      options?.quality ?? VISION_JPEG_QUALITY
    );
    video.pause();
    video.srcObject = null;
    return frame;
  } finally {
    // CRITICAL: immediately stop screen capture track after 1 single frame
    stopStreamTracks(stream);
  }
}

interface WatchRuntimeOptions {
  onFrame: (
    frame: CapturedVisionFrame,
    isFirstFrame: boolean,
    reason?: VisionFrameSendReason
  ) => void;
  onFrameSkipped?: (info: VisionFrameSkippedInfo) => void;
  onStopped: () => void;
  getCropRect?: () => NormalizedCropRect | null;
  intervalMs: number;
  quality: number;
}

export interface IntervalTimerApi<THandle = number> {
  setInterval: (callback: () => void, intervalMs: number) => THandle;
  clearInterval: (handle: THandle) => void;
}

/**
 * Single guarded interval slot: starting a new interval ALWAYS clears any
 * existing timer first so overlapping capture loops can never accumulate.
 */
export class SingleIntervalGuard<THandle = number> {
  private handle: THandle | null = null;
  private readonly api: IntervalTimerApi<THandle>;

  constructor(api?: IntervalTimerApi<THandle>) {
    this.api = api ?? {
      setInterval: (callback, intervalMs) =>
        window.setInterval(callback, intervalMs) as unknown as THandle,
      clearInterval: (handle) => {
        window.clearInterval(handle as unknown as number);
      },
    };
  }

  start(callback: () => void, intervalMs: number): THandle {
    this.clear();
    const nextHandle = this.api.setInterval(callback, intervalMs);
    this.handle = nextHandle;
    return nextHandle;
  }

  clear(): void {
    if (this.handle !== null) {
      const prev = this.handle;
      this.handle = null;
      this.api.clearInterval(prev);
    }
  }

  isActive(): boolean {
    return this.handle !== null;
  }
}

/**
 * Configurable Screen/Camera Watch controller: defaults to 1 scaled 768px JPEG frame every 8s
 * (0.125 FPS for Live 1), or 1 FPS (1000ms, quality 0.7) when configured for Duplex 1.
 * Enforces a single guarded interval and monotonic async generation checks so overlapping
 * starts, flips, screen switches, or stops can never leak duplicate timers.
 */
export class ScreenWatchController {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private readonly captureInterval = new SingleIntervalGuard<number>();
  private operationSeq = 0;
  private onStoppedCallback: (() => void) | null = null;
  private source: VisionWatchSource | null = null;
  private facingMode: CameraFacingMode = 'user';
  private activeOptions: WatchRuntimeOptions | null = null;
  private activeTickFn: (() => void) | null = null;
  private diffCanvas: HTMLCanvasElement | null = null;
  private diffCtx: CanvasRenderingContext2D | null = null;
  private lastSentLuma: Uint8Array | null = null;
  private lastSentCropFingerprint: string | null = null;
  private consecutiveSkips = 0;
  private totalSkipped = 0;
  private forceNextFrameFlag = false;

  private sampleVideoLuma(
    video: HTMLVideoElement,
    cropRect?: NormalizedCropRect | null
  ): Uint8Array | null {
    if (!this.diffCanvas) {
      const canvas = document.createElement('canvas');
      canvas.width = VISION_DIFF_WIDTH;
      canvas.height = VISION_DIFF_HEIGHT;
      this.diffCanvas = canvas;
      this.diffCtx = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.diffCtx) {
      return null;
    }
    const { sx, sy, sw, sh } = resolveCropSourcePixels(
      video.videoWidth,
      video.videoHeight,
      cropRect
    );
    this.diffCtx.drawImage(video, sx, sy, sw, sh, 0, 0, VISION_DIFF_WIDTH, VISION_DIFF_HEIGHT);
    const imageData = this.diffCtx.getImageData(0, 0, VISION_DIFF_WIDTH, VISION_DIFF_HEIGHT);
    return rgbaToLuma(imageData.data);
  }

  /**
   * Synchronously encodes a single frame from the active watch video element,
   * optionally applying the current crop region. Returns null if no stream is active.
   */
  captureCurrentFrame(
    cropRect?: NormalizedCropRect | null,
    quality = this.activeOptions?.quality ?? VISION_JPEG_QUALITY
  ): CapturedVisionFrame | null {
    if (!this.video || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
      return null;
    }
    return encodeSourceToVisionFrame(
      this.video,
      this.video.videoWidth,
      this.video.videoHeight,
      quality,
      cropRect
    );
  }

  /**
   * Resets the perceptual deduplication baseline and forces the next capture tick to
   * send a fresh frame (e.g. after a Live 1 reconnect/rollover or 14k -> 8k context compression drop).
   */
  forceNextFrame(): void {
    const reset = resetVisionDedupState();
    this.lastSentLuma = reset.prevLuma;
    this.lastSentCropFingerprint = null;
    this.consecutiveSkips = reset.consecutiveSkips;
    this.forceNextFrameFlag = reset.forceNextFrame;
  }

  /**
   * Restarts only the single guarded capture interval at a new intervalMs without
   * stopping or re-prompting the active MediaStream.
   */
  setIntervalMs(nextIntervalMs: number): boolean {
    if (
      !this.stream ||
      !this.activeOptions ||
      !this.activeTickFn ||
      typeof nextIntervalMs !== 'number' ||
      !Number.isFinite(nextIntervalMs) ||
      nextIntervalMs < 250
    ) {
      return false;
    }
    this.activeOptions = {
      ...this.activeOptions,
      intervalMs: nextIntervalMs,
    };
    this.captureInterval.start(this.activeTickFn, nextIntervalMs);
    return true;
  }

  private async acquireStream(
    source: VisionWatchSource,
    facingMode: CameraFacingMode
  ): Promise<MediaStream> {
    if (source === 'camera') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Camera capture is not supported in this browser.');
      }
      return navigator.mediaDevices.getUserMedia({
        video: buildCameraTrackConstraints(facingMode),
        audio: false,
      });
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('Screen capture is not supported in this browser.');
    }
    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 1, max: 5 } },
      audio: false,
    });
  }

  private clearActiveMediaOnly(): void {
    this.captureInterval.clear();
    if (this.video) {
      try {
        this.video.pause();
        this.video.srcObject = null;
      } catch {
        // Ignore video teardown errors
      }
      this.video = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
      }
      stopStreamTracks(this.stream);
      this.stream = null;
    }
  }

  private disposeDetachedMedia(video: HTMLVideoElement, stream: MediaStream): void {
    try {
      video.pause();
      video.srcObject = null;
    } catch {
      // Ignore video teardown errors
    }
    for (const track of stream.getTracks()) {
      track.onended = null;
    }
    stopStreamTracks(stream);
  }

  private async bindStreamAndCapture(
    stream: MediaStream,
    source: VisionWatchSource,
    facingMode: CameraFacingMode,
    runtime: WatchRuntimeOptions,
    emitAsFirstFrame: boolean,
    opSeq: number
  ): Promise<boolean> {
    if (opSeq !== this.operationSeq) {
      stopStreamTracks(stream);
      return false;
    }

    this.captureInterval.clear();

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    this.stream = stream;
    this.video = video;
    this.source = source;
    this.facingMode = facingMode;
    this.onStoppedCallback = runtime.onStopped;
    this.activeOptions = runtime;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => {
        if (this.stream === stream && this.operationSeq === opSeq) {
          this.stop();
        }
      };
    }

    try {
      await video.play();
      await waitForVideoReady(video);
      if (opSeq !== this.operationSeq || this.stream !== stream) {
        this.disposeDetachedMedia(video, stream);
        return false;
      }
      const initialCrop = runtime.getCropRect?.() ?? null;
      const initialLuma = this.sampleVideoLuma(video, initialCrop);
      const firstFrame = encodeSourceToVisionFrame(
        video,
        video.videoWidth,
        video.videoHeight,
        runtime.quality,
        initialCrop
      );
      this.lastSentLuma = initialLuma;
      this.lastSentCropFingerprint = getVisionCropFingerprint(initialCrop);
      this.consecutiveSkips = 0;
      this.forceNextFrameFlag = false;
      runtime.onFrame(firstFrame, emitAsFirstFrame, emitAsFirstFrame ? 'initial' : 'forced');
    } catch (err) {
      if (opSeq === this.operationSeq && this.stream === stream) {
        this.stop();
      } else {
        this.disposeDetachedMedia(video, stream);
      }
      throw err;
    }

    if (opSeq !== this.operationSeq || this.stream !== stream) {
      this.disposeDetachedMedia(video, stream);
      return false;
    }

    const tick = () => {
      if (opSeq !== this.operationSeq || this.stream !== stream) {
        this.captureInterval.clear();
        return;
      }
      if (!this.video || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
        return;
      }
      try {
        const cropRect = this.activeOptions?.getCropRect?.() ?? runtime.getCropRect?.() ?? null;
        const nextCropFingerprint = getVisionCropFingerprint(cropRect);
        const cropChangedSinceLastSend =
          this.lastSentCropFingerprint !== null &&
          nextCropFingerprint !== this.lastSentCropFingerprint;
        if (cropChangedSinceLastSend) {
          this.lastSentLuma = null;
          this.consecutiveSkips = 0;
          this.forceNextFrameFlag = true;
        }
        const nextLuma = this.sampleVideoLuma(this.video, cropRect);
        if (nextLuma) {
          const activeIntervalMs = this.activeOptions?.intervalMs ?? runtime.intervalMs;
          const intervalSec = Math.round(activeIntervalMs / 1000);
          const maxConsecutiveSkips =
            intervalSec === 8 || intervalSec === 4 || intervalSec === 2
              ? computeMaxConsecutiveVisionSkips(intervalSec)
              : MAX_CONSECUTIVE_VISION_SKIPS;
          const decision = shouldSendVisionFrame({
            source,
            prevLuma: this.lastSentLuma,
            nextLuma,
            consecutiveSkips: this.consecutiveSkips,
            maxConsecutiveSkips,
            forceSend: this.forceNextFrameFlag,
          });
          if (!decision.shouldSend) {
            this.consecutiveSkips += 1;
            this.totalSkipped += 1;
            runtime.onFrameSkipped?.({
              source,
              consecutiveSkips: this.consecutiveSkips,
              totalSkipped: this.totalSkipped,
              meanDiff: decision.meanDiff,
              changedRatio: decision.changedRatio,
              timestamp: Date.now(),
            });
            return;
          }
          const frame = encodeSourceToVisionFrame(
            this.video,
            this.video.videoWidth,
            this.video.videoHeight,
            runtime.quality,
            cropRect
          );
          this.lastSentLuma = nextLuma;
          this.lastSentCropFingerprint = nextCropFingerprint;
          this.consecutiveSkips = 0;
          this.forceNextFrameFlag = false;
          runtime.onFrame(frame, false, decision.reason);
          return;
        }

        const frame = encodeSourceToVisionFrame(
          this.video,
          this.video.videoWidth,
          this.video.videoHeight,
          runtime.quality,
          cropRect
        );
        this.lastSentCropFingerprint = nextCropFingerprint;
        this.consecutiveSkips = 0;
        this.forceNextFrameFlag = false;
        runtime.onFrame(frame, false, this.lastSentLuma ? 'forced' : 'initial');
      } catch {
        // Ignore transient frame draw errors
      }
    };
    this.activeTickFn = tick;
    this.captureInterval.start(tick, runtime.intervalMs);

    return true;
  }

  async start(options: {
    onFrame: (
      frame: CapturedVisionFrame,
      isFirstFrame: boolean,
      reason?: VisionFrameSendReason
    ) => void;
    onFrameSkipped?: (info: VisionFrameSkippedInfo) => void;
    onStopped: () => void;
    getCropRect?: () => NormalizedCropRect | null;
    intervalMs?: number;
    quality?: number;
    source?: VisionWatchSource;
    facingMode?: CameraFacingMode;
  }): Promise<void> {
    this.stop();
    const opSeq = ++this.operationSeq;

    const source: VisionWatchSource = options.source ?? 'screen';
    const facingMode: CameraFacingMode = options.facingMode ?? this.facingMode;
    const intervalMs =
      typeof options.intervalMs === 'number' && options.intervalMs >= 250
        ? options.intervalMs
        : WATCH_SCREEN_INTERVAL_MS;
    const quality =
      typeof options.quality === 'number' && options.quality > 0 && options.quality <= 1
        ? options.quality
        : VISION_JPEG_QUALITY;

    const stream = await this.acquireStream(source, facingMode);
    if (opSeq !== this.operationSeq) {
      stopStreamTracks(stream);
      return;
    }
    await this.bindStreamAndCapture(
      stream,
      source,
      facingMode,
      {
        onFrame: options.onFrame,
        onFrameSkipped: options.onFrameSkipped,
        onStopped: options.onStopped,
        getCropRect: options.getCropRect,
        intervalMs,
        quality,
      },
      true,
      opSeq
    );
  }

  /**
   * Acquires a new screen/window stream first; if the user cancels the picker,
   * the existing screen share continues uninterrupted.
   */
  async switchScreen(): Promise<void> {
    if (this.source !== 'screen' || !this.activeOptions) {
      return;
    }
    const baseSeq = this.operationSeq;
    const runtime = this.activeOptions;
    const nextStream = await this.acquireStream('screen', this.facingMode);
    if (this.operationSeq !== baseSeq || this.source !== 'screen' || !this.activeOptions) {
      stopStreamTracks(nextStream);
      return;
    }
    const opSeq = ++this.operationSeq;
    this.clearActiveMediaOnly();
    await this.bindStreamAndCapture(nextStream, 'screen', this.facingMode, runtime, false, opSeq);
  }

  /**
   * Flips between front ('user') and rear ('environment') camera.
   * Stops the active camera track before opening the opposite lens to avoid mobile hardware locks.
   */
  async flipCamera(nextFacingMode?: CameraFacingMode): Promise<CameraFacingMode> {
    if (this.source !== 'camera' || !this.activeOptions) {
      return this.facingMode;
    }
    const opSeq = ++this.operationSeq;
    const prevFacing = this.facingMode;
    const targetFacing: CameraFacingMode =
      nextFacingMode ?? (prevFacing === 'user' ? 'environment' : 'user');
    const runtime = this.activeOptions;

    this.clearActiveMediaOnly();
    try {
      const nextStream = await this.acquireStream('camera', targetFacing);
      if (opSeq !== this.operationSeq) {
        stopStreamTracks(nextStream);
        return this.facingMode;
      }
      await this.bindStreamAndCapture(nextStream, 'camera', targetFacing, runtime, false, opSeq);
      return targetFacing;
    } catch (err) {
      if (opSeq !== this.operationSeq) {
        throw err;
      }
      // Attempt to restore previous camera if flip failed (e.g. single-camera device)
      try {
        const fallbackStream = await this.acquireStream('camera', prevFacing);
        if (opSeq !== this.operationSeq) {
          stopStreamTracks(fallbackStream);
          throw err;
        }
        await this.bindStreamAndCapture(fallbackStream, 'camera', prevFacing, runtime, false, opSeq);
      } catch {
        if (opSeq === this.operationSeq) {
          this.stop();
        }
      }
      throw err;
    }
  }

  isWatching(): boolean {
    return this.stream !== null;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getSource(): VisionWatchSource | null {
    return this.stream ? this.source : null;
  }

  getFacingMode(): CameraFacingMode {
    return this.facingMode;
  }

  getTrackLabel(): string {
    return this.stream?.getVideoTracks()[0]?.label?.trim() || '';
  }

  stop(): void {
    this.operationSeq += 1;
    const hadStream = this.stream !== null;
    this.clearActiveMediaOnly();
    this.source = null;
    this.activeOptions = null;
    this.activeTickFn = null;
    this.lastSentLuma = null;
    this.lastSentCropFingerprint = null;
    this.consecutiveSkips = 0;
    this.totalSkipped = 0;
    this.forceNextFrameFlag = false;

    const cb = this.onStoppedCallback;
    this.onStoppedCallback = null;
    if (hadStream && cb) {
      cb();
    }
  }
}
