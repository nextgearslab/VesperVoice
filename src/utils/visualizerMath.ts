/**
 * Pure math helpers for the 60fps mirrored <canvas> audio visualizers.
 * Kept framework- and DOM-free so they can be verified directly with node --test.
 */

export interface MirroredBarOptions {
  attack?: number;
  decay?: number;
  fallbackLevel?: number;
}

/**
 * Converts a CSS hex color (#RGB or #RRGGBB) to an rgba() string safely.
 * Falls back to Discord Blurple (#5865F2) if the input is malformed.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  const trimmed = (hex || '').trim().replace(/^#/, '');

  let r = 88;
  let g = 101;
  let b = 242;

  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    r = parseInt(trimmed[0] + trimmed[0], 16);
    g = parseInt(trimmed[1] + trimmed[1], 16);
    b = parseInt(trimmed[2] + trimmed[2], 16);
  } else if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    r = parseInt(trimmed.slice(0, 2), 16);
    g = parseInt(trimmed.slice(2, 4), 16);
    b = parseInt(trimmed.slice(4, 6), 16);
  }

  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

/**
 * Computes normalized [0..1] mirrored bar heights from Web Audio frequency bins.
 * Voice formants sit mostly in the lower ~65% of the FFT spectrum, so we sample
 * that active range from center outward and mirror left/right symmetrically.
 */
export function computeMirroredBarLevels(
  frequencyData: ArrayLike<number> | null,
  barCount: number,
  previousLevels?: number[],
  options?: MirroredBarOptions
): number[] {
  const safeCount = Math.max(3, Math.floor(barCount));
  const attack = options?.attack ?? 0.55;
  const decay = options?.decay ?? 0.22;
  const fallbackLevel = Math.max(0, Math.min(1, options?.fallbackLevel ?? 0));

  const halfCount = Math.ceil(safeCount / 2);
  const centerIdx = (safeCount - 1) / 2;
  const result = new Array<number>(safeCount);

  const binLength = frequencyData ? frequencyData.length : 0;
  // Focus on lower ~65% of bins where speech fundamentals & harmonics live
  const usableBins = Math.max(1, Math.floor(binLength * 0.65));

  for (let i = 0; i < safeCount; i += 1) {
    const distFromCenter = Math.abs(i - centerIdx);
    const normalizedDist = halfCount > 1 ? distFromCenter / (halfCount - 1) : 0;
    // Gentle center-weighted envelope so mirrored waveform tapers naturally at edges
    const envelope = 1 - normalizedDist * 0.42;

    let target = 0;
    if (frequencyData && binLength > 0) {
      // Skip bin 0 (DC offset) when possible
      const startBin = Math.min(
        usableBins - 1,
        1 + Math.floor(normalizedDist * Math.max(1, usableBins - 2))
      );
      const endBin = Math.min(usableBins, startBin + Math.max(1, Math.floor(usableBins / halfCount)));
      let sum = 0;
      let count = 0;
      for (let b = startBin; b < endBin; b += 1) {
        const val = Number(frequencyData[b]) || 0;
        sum += val;
        count += 1;
      }
      const avgNorm = count > 0 ? Math.min(1, sum / count / 255) : 0;
      // Slight perceptual lift so normal conversational speech reads clearly
      const boosted = Math.pow(avgNorm, 0.82) * 1.15;
      target = Math.min(1, boosted * envelope);
    } else if (fallbackLevel > 0) {
      target = Math.min(1, fallbackLevel * envelope);
    }

    const prev = previousLevels && i < previousLevels.length ? previousLevels[i] : 0;
    const rate = target >= prev ? attack : decay;
    const smoothed = prev + (target - prev) * rate;
    result[i] = smoothed < 0.004 ? 0 : Math.min(1, smoothed);
  }

  return result;
}

/**
 * Returns true if any bar still holds visible animation energy above epsilon.
 * Used to cleanly stop requestAnimationFrame once decay-to-flat completes.
 */
export function hasActiveVisualizerEnergy(levels: number[], epsilon = 0.008): boolean {
  for (let i = 0; i < levels.length; i += 1) {
    if (levels[i] > epsilon) {
      return true;
    }
  }
  return false;
}
