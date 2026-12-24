import {
  getVisionCropFingerprint,
  hasVisionCropChanged,
  MIN_VISION_CROP_SIZE,
  resolveCropSourcePixels,
} from './imageFrame';
export { getVisionCropFingerprint, hasVisionCropChanged };
import type {
  CameraFacingMode,
  CropSourcePixels,
  NormalizedCropRect,
  VisionWatchSource,
} from './imageFrame';

export interface VideoInputDeviceLike {
  kind?: string | null;
  deviceId?: string | null;
  groupId?: string | null;
  label?: string | null;
}

export type CropResizeHandle = 'nw' | 'ne' | 'sw' | 'se';

export interface CameraMirrorPolicyInput {
  watchSource: VisionWatchSource | null;
  cameraFacingMode: CameraFacingMode;
  hasMultipleCameras: boolean;
  isMobileOrTouchDevice: boolean;
  isEditingCrop: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sanitizeNormalizedCropRect(rect: NormalizedCropRect): NormalizedCropRect {
  const w = clamp01(rect.w);
  const h = clamp01(rect.h);
  const x = Math.max(0, Math.min(1 - w, clamp01(rect.x)));
  const y = Math.max(0, Math.min(1 - h, clamp01(rect.y)));
  return { x, y, w, h };
}

/**
 * Counts actual `videoinput` devices from `navigator.mediaDevices.enumerateDevices()`,
 * deduplicating repeated non-empty `deviceId` entries while preserving distinct
 * pre-permission placeholder entries that carry an empty `deviceId`.
 */
export function countVideoInputDevices(
  devices: ReadonlyArray<VideoInputDeviceLike | null | undefined>
): number {
  const seenIds = new Set<string>();
  let count = 0;

  for (const device of devices) {
    if (!device || device.kind !== 'videoinput') continue;
    const id = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (id.length > 0) {
      if (seenIds.has(id)) continue;
      seenIds.add(id);
    }
    count += 1;
  }

  return count;
}

/**
 * Returns true only when 2 or more distinct `videoinput` cameras are available.
 */
export function hasMultipleVideoInputDevices(
  devices: ReadonlyArray<VideoInputDeviceLike | null | undefined>
): boolean {
  return countVideoInputDevices(devices) >= 2;
}

/**
 * Detects whether the current browser/device has 2+ `videoinput` devices.
 * Fail-closed (`false`) when `mediaDevices.enumerateDevices` is unavailable or throws.
 */
export async function detectHasMultipleVideoInputs(
  mediaDevices?: Pick<MediaDevices, 'enumerateDevices'> | null
): Promise<boolean> {
  const target =
    mediaDevices !== undefined
      ? mediaDevices
      : typeof navigator !== 'undefined'
        ? navigator.mediaDevices
        : null;
  if (!target || typeof target.enumerateDevices !== 'function') {
    return false;
  }
  try {
    const devices = await target.enumerateDevices();
    return hasMultipleVideoInputDevices(devices);
  } catch {
    return false;
  }
}

/**
 * Only show the single toolbar `Flip` button while sharing a camera on a device
 * with 2+ detected `videoinput` cameras.
 */
export function shouldShowCameraFlipButton(input: {
  watchSource: VisionWatchSource | null;
  hasMultipleCameras: boolean;
}): boolean {
  return input.watchSource === 'camera' && input.hasMultipleCameras === true;
}

/**
 * Formats the honest Vision stage source label:
 * - Screen share -> "Screen Share"
 * - Single-camera desktop -> "Camera" (avoids misleading "Front Camera")
 * - Multi-camera device -> "Front Camera" / "Rear Camera"
 */
export function formatVisionSourceLabel(input: {
  watchSource: VisionWatchSource | null;
  cameraFacingMode: CameraFacingMode;
  hasMultipleCameras: boolean;
}): string {
  if (input.watchSource !== 'camera') {
    return 'Screen Share';
  }
  if (!input.hasMultipleCameras) {
    return 'Camera';
  }
  return input.cameraFacingMode === 'environment' ? 'Rear Camera' : 'Front Camera';
}

/**
 * Determines whether the live `<video>` preview should be CSS-mirrored (`-scale-x-100`).
 *
 * Rules:
 * - Screen shares NEVER mirror.
 * - Rear cameras NEVER mirror.
 * - Desktop / single-camera webcams NEVER mirror so Live Video, Crop, and unmirrored AI Frame
 *   always match left-to-right.
 * - Crop Edit Mode NEVER mirrors so drawing/moving/resizing a crop box maps 1:1 to the
 *   unmirrored `<canvas>` capture sent to Gemini.
 * - Mobile/touch devices with 2+ cameras using the front ('user') camera outside Crop Edit
 *   Mode may mirror live preview (with crop overlay coordinates mapped via
 *   `mapSourceCropToDisplayCrop`).
 */
export function shouldMirrorCameraPreview(input: CameraMirrorPolicyInput): boolean {
  if (input.watchSource !== 'camera') return false;
  if (input.cameraFacingMode !== 'user') return false;
  if (!input.hasMultipleCameras) return false;
  if (!input.isMobileOrTouchDevice) return false;
  if (input.isEditingCrop) return false;
  return true;
}

/**
 * Maps a normalized crop rectangle from `<video>` display coordinates into unmirrored
 * source `<canvas>` coordinates.
 */
export function mapDisplayCropToSourceCrop(
  displayCrop: NormalizedCropRect,
  isDisplayMirrored: boolean
): NormalizedCropRect {
  const safe = sanitizeNormalizedCropRect(displayCrop);
  if (!isDisplayMirrored) {
    return safe;
  }
  return {
    x: Math.max(0, Math.min(1 - safe.w, 1 - safe.x - safe.w)),
    y: safe.y,
    w: safe.w,
    h: safe.h,
  };
}

/**
 * Maps an unmirrored source `<canvas>` crop rectangle into `<video>` display coordinates
 * for rendering overlays on either an unmirrored or CSS-mirrored `<video>` element.
 */
export function mapSourceCropToDisplayCrop(
  sourceCrop: NormalizedCropRect,
  isDisplayMirrored: boolean
): NormalizedCropRect {
  // Horizontal reflection is its own inverse
  return mapDisplayCropToSourceCrop(sourceCrop, isDisplayMirrored);
}

/**
 * End-to-end helper converting a display-space crop rectangle directly into unmirrored
 * `<canvas>` `drawImage` source pixels (`sx, sy, sw, sh`).
 */
export function mapDisplayCropToCanvasPixels(
  displayCrop: NormalizedCropRect | null | undefined,
  videoW: number,
  videoH: number,
  isDisplayMirrored: boolean
): CropSourcePixels {
  if (!displayCrop) {
    return resolveCropSourcePixels(videoW, videoH, null);
  }
  const sourceCrop = mapDisplayCropToSourceCrop(displayCrop, isDisplayMirrored);
  return resolveCropSourcePixels(videoW, videoH, sourceCrop);
}

/**
 * Resizes a normalized crop rectangle from one of its four corners (`nw`, `ne`, `sw`, `se`),
 * strictly clamping to `[0, 1]` and enforcing `minSize` without ever inverting opposite edges.
 */
export function resizeCropRect(
  baseRect: NormalizedCropRect,
  handle: CropResizeHandle,
  dxNorm: number,
  dyNorm: number,
  minSize = MIN_VISION_CROP_SIZE
): NormalizedCropRect {
  const safe = sanitizeNormalizedCropRect(baseRect);
  const dx = Number.isFinite(dxNorm) ? dxNorm : 0;
  const dy = Number.isFinite(dyNorm) ? dyNorm : 0;
  const safeMin =
    Number.isFinite(minSize) && minSize > 0 ? Math.min(1, minSize) : MIN_VISION_CROP_SIZE;

  let left = safe.x;
  let right = safe.x + safe.w;
  let top = safe.y;
  let bottom = safe.y + safe.h;

  if (handle === 'nw' || handle === 'sw') {
    const maxLeft = Math.max(0, right - safeMin);
    left = Math.max(0, Math.min(maxLeft, left + dx));
  } else {
    const minRight = Math.min(1, left + safeMin);
    right = Math.max(minRight, Math.min(1, right + dx));
  }

  if (handle === 'nw' || handle === 'ne') {
    const maxTop = Math.max(0, bottom - safeMin);
    top = Math.max(0, Math.min(maxTop, top + dy));
  } else {
    const minBottom = Math.min(1, top + safeMin);
    bottom = Math.max(minBottom, Math.min(1, bottom + dy));
  }

  return {
    x: left,
    y: top,
    w: Math.max(0, right - left),
    h: Math.max(0, bottom - top),
  };
}

/**
 * Detects whether the current client environment is a mobile/touch device (e.g. phone/tablet
 * with coarse pointer) rather than a desktop workstation.
 */
export function detectIsMobileOrTouchDevice(env?: {
  coarsePointer?: boolean;
  maxTouchPoints?: number;
  viewportWidth?: number;
}): boolean {
  const coarse =
    env?.coarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false);
  const maxTouchPoints =
    env?.maxTouchPoints ??
    (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? navigator.maxTouchPoints
      : 0);
  const viewportWidth =
    env?.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);

  return coarse && maxTouchPoints > 0 && viewportWidth < 1024;
}
