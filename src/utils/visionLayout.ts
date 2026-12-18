export const VISION_LAYOUT_STORAGE_KEY = 'vesper_vision_layout_v1';

export type VisionLayoutMode = 'stack' | 'dock-right';

export const DEFAULT_VISION_LAYOUT_MODE: VisionLayoutMode = 'stack';
export const DEFAULT_VISION_RIGHT_WIDTH_PCT = 44;
export const MIN_VISION_RIGHT_WIDTH_PCT = 30;
export const MAX_VISION_RIGHT_WIDTH_PCT = 65;
export const VISION_SPLIT_MIN_VIEWPORT_PX = 1280;
export const VISION_SPLIT_KEYBOARD_STEP_PCT = 2;
export const VISION_SPLIT_KEYBOARD_LARGE_STEP_PCT = 5;

export interface VisionLayoutState {
  mode: VisionLayoutMode;
  rightWidthPct: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function normalizeVisionLayoutMode(value: unknown): VisionLayoutMode {
  return value === 'dock-right' ? 'dock-right' : 'stack';
}

export function clampVisionRightWidthPct(
  value: unknown,
  fallback = DEFAULT_VISION_RIGHT_WIDTH_PCT
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.max(MIN_VISION_RIGHT_WIDTH_PCT, Math.min(MAX_VISION_RIGHT_WIDTH_PCT, fallback))
      : DEFAULT_VISION_RIGHT_WIDTH_PCT;

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.round(safeFallback * 10) / 10;
  }

  const clamped = Math.max(
    MIN_VISION_RIGHT_WIDTH_PCT,
    Math.min(MAX_VISION_RIGHT_WIDTH_PCT, value)
  );
  return Math.round(clamped * 10) / 10;
}

export function getDefaultVisionLayout(): VisionLayoutState {
  return {
    mode: DEFAULT_VISION_LAYOUT_MODE,
    rightWidthPct: DEFAULT_VISION_RIGHT_WIDTH_PCT,
  };
}

export function sanitizeVisionLayout(input: unknown): VisionLayoutState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return getDefaultVisionLayout();
  }
  const candidate = input as Partial<VisionLayoutState>;
  return {
    mode: normalizeVisionLayoutMode(candidate.mode),
    rightWidthPct: clampVisionRightWidthPct(
      candidate.rightWidthPct,
      DEFAULT_VISION_RIGHT_WIDTH_PCT
    ),
  };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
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

export function loadVisionLayout(storage?: StorageLike | null): VisionLayoutState {
  const target = resolveStorage(storage);
  if (!target) {
    return getDefaultVisionLayout();
  }

  try {
    const raw = target.getItem(VISION_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return getDefaultVisionLayout();
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeVisionLayout(parsed);
  } catch {
    return getDefaultVisionLayout();
  }
}

export function saveVisionLayout(
  layout: VisionLayoutState,
  storage?: StorageLike | null
): VisionLayoutState {
  const normalized = sanitizeVisionLayout(layout);
  const target = resolveStorage(storage);

  if (target) {
    try {
      target.setItem(VISION_LAYOUT_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }

  return normalized;
}

/**
 * Computes the clamped right-pane width percentage (`30..65`) from pointer coordinates
 * relative to the split container's bounding box.
 */
export function computeSplitWidthFromPointer(params: {
  clientX: number;
  containerLeft: number;
  containerWidth: number;
}): number {
  const { clientX, containerLeft, containerWidth } = params;
  if (
    typeof clientX !== 'number' ||
    typeof containerLeft !== 'number' ||
    typeof containerWidth !== 'number' ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(containerLeft) ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0
  ) {
    return DEFAULT_VISION_RIGHT_WIDTH_PCT;
  }

  const rightPx = containerLeft + containerWidth - clientX;
  const rawPct = (rightPx / containerWidth) * 100;
  return clampVisionRightWidthPct(rawPct, DEFAULT_VISION_RIGHT_WIDTH_PCT);
}

/**
 * Adjusts right-pane width percentage via keyboard navigation on the vertical separator.
 * `ArrowLeft` moves the divider left (growing the right pane); `ArrowRight` moves it right
 * (shrinking the right pane); `Home`/`End` snap to the outer bounds.
 */
export function stepSplitWidthByKeyboard(
  currentRightWidthPct: number,
  key: string,
  stepPct = VISION_SPLIT_KEYBOARD_STEP_PCT
): number | null {
  const safeCurrent = clampVisionRightWidthPct(currentRightWidthPct);
  const safeStep =
    typeof stepPct === 'number' && Number.isFinite(stepPct) && stepPct > 0
      ? stepPct
      : VISION_SPLIT_KEYBOARD_STEP_PCT;

  if (key === 'ArrowLeft') {
    return clampVisionRightWidthPct(safeCurrent + safeStep);
  }
  if (key === 'ArrowRight') {
    return clampVisionRightWidthPct(safeCurrent - safeStep);
  }
  if (key === 'Home') {
    return MAX_VISION_RIGHT_WIDTH_PCT;
  }
  if (key === 'End') {
    return MIN_VISION_RIGHT_WIDTH_PCT;
  }
  return null;
}

export function isVisionSplitActive(params: {
  isVisionStageActive: boolean;
  mode: VisionLayoutMode;
  isWideDesktop: boolean;
}): boolean {
  return Boolean(
    params.isVisionStageActive && params.mode === 'dock-right' && params.isWideDesktop
  );
}
