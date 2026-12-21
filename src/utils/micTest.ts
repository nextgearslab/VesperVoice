/**
 * Pure, DOM-free helpers for the client-side Mic Test (Record & Playback) widget
 * inside Settings -> Voice & Audio.
 */
export { computeRmsLevel } from './audioCodec.ts';

/** Hard cap for a single Mic Test recording clip (10 seconds). */
export const MIC_TEST_MAX_DURATION_MS = 10_000;

/** Ordered MIME type preferences for desktop Chrome, Android PWA, and Safari fallbacks. */
export const MIC_TEST_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const;

/**
 * Picks the best supported MediaRecorder MIME type in priority order.
 * Returns `''` when none match (or `isTypeSupported` is unavailable/throws)
 * so `new MediaRecorder(stream)` falls back to the browser's default format.
 */
export function pickSupportedRecorderMimeType(
  isTypeSupported?: ((mimeType: string) => boolean) | null
): string {
  const checker =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : typeof MediaRecorder !== 'undefined' &&
          typeof MediaRecorder.isTypeSupported === 'function'
        ? (mime: string) => MediaRecorder.isTypeSupported(mime)
        : null;

  if (!checker) {
    return '';
  }

  for (const candidate of MIC_TEST_MIME_CANDIDATES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore browser-specific errors from isTypeSupported
    }
  }

  return '';
}

/**
 * Formats a Mic Test duration in milliseconds as `0:00` through `0:10`,
 * clamped to `[0, maxMs]`.
 */
export function formatMicTestDuration(
  elapsedMs: number,
  maxMs: number = MIC_TEST_MAX_DURATION_MS
): string {
  const safeMax = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : MIC_TEST_MAX_DURATION_MS;
  const clamped = Number.isFinite(elapsedMs)
    ? Math.max(0, Math.min(safeMax, elapsedMs))
    : 0;
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
