export const MINI_CALL_PANEL_STORAGE_KEY = 'vesper_mini_call_panel_v1';

export const MINI_CALL_PANEL_VIEWPORT_MARGIN_PX = 12;
export const MINI_CALL_PANEL_DRAG_THRESHOLD_PX = 4;

export const INTERACTIVE_DRAG_IGNORE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [data-no-drag="true"]';

export interface MiniCallPanelPosition {
  x: number;
  y: number;
}

export interface MiniCallPanelState {
  /** Custom top-left viewport coordinates, or `null` for default bottom-right anchor. */
  position: MiniCallPanelPosition | null;
  /** Whether the floating card is collapsed into a slim 1-line pill. */
  collapsed: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getDefaultMiniCallPanelState(): MiniCallPanelState {
  return {
    position: null,
    collapsed: false,
  };
}

export function sanitizeMiniCallPanelPosition(value: unknown): MiniCallPanelPosition | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Partial<MiniCallPanelPosition>;
  if (
    typeof candidate.x !== 'number' ||
    typeof candidate.y !== 'number' ||
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y)
  ) {
    return null;
  }
  return {
    x: Math.round(candidate.x),
    y: Math.round(candidate.y),
  };
}

export function sanitizeMiniCallPanelState(input: unknown): MiniCallPanelState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return getDefaultMiniCallPanelState();
  }
  const candidate = input as Partial<MiniCallPanelState>;
  return {
    position: sanitizeMiniCallPanelPosition(candidate.position),
    collapsed: candidate.collapsed === true,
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

export function loadMiniCallPanelState(storage?: StorageLike | null): MiniCallPanelState {
  const target = resolveStorage(storage);
  if (!target) {
    return getDefaultMiniCallPanelState();
  }

  try {
    const raw = target.getItem(MINI_CALL_PANEL_STORAGE_KEY);
    if (!raw) {
      return getDefaultMiniCallPanelState();
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeMiniCallPanelState(parsed);
  } catch {
    return getDefaultMiniCallPanelState();
  }
}

export function saveMiniCallPanelState(
  state: MiniCallPanelState,
  storage?: StorageLike | null
): MiniCallPanelState {
  const normalized = sanitizeMiniCallPanelState(state);
  const target = resolveStorage(storage);

  if (target) {
    try {
      target.setItem(MINI_CALL_PANEL_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }

  return normalized;
}

/**
 * Returns true only when pointer movement exceeds the jitter threshold (default > 4px),
 * preventing tiny accidental hand movements from hijacking clicks.
 */
export function hasExceededDragThreshold(
  deltaX: number,
  deltaY: number,
  thresholdPx = MINI_CALL_PANEL_DRAG_THRESHOLD_PX
): boolean {
  if (
    typeof deltaX !== 'number' ||
    typeof deltaY !== 'number' ||
    !Number.isFinite(deltaX) ||
    !Number.isFinite(deltaY)
  ) {
    return false;
  }
  const safeThreshold =
    typeof thresholdPx === 'number' && Number.isFinite(thresholdPx) && thresholdPx >= 0
      ? thresholdPx
      : MINI_CALL_PANEL_DRAG_THRESHOLD_PX;
  return Math.hypot(deltaX, deltaY) > safeThreshold;
}

/**
 * Clamps floating panel top-left coordinates strictly inside the current viewport
 * with a safe edge margin so the panel can never get lost off-screen.
 */
export function clampMiniCallPanelPosition(params: {
  x: number;
  y: number;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  marginPx?: number;
}): MiniCallPanelPosition {
  const {
    x,
    y,
    panelWidth,
    panelHeight,
    viewportWidth,
    viewportHeight,
    marginPx = MINI_CALL_PANEL_VIEWPORT_MARGIN_PX,
  } = params;

  const safeMargin =
    typeof marginPx === 'number' && Number.isFinite(marginPx) && marginPx >= 0
      ? marginPx
      : MINI_CALL_PANEL_VIEWPORT_MARGIN_PX;

  const safeViewportW =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : 0;
  const safeViewportH =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : 0;

  const safePanelW =
    typeof panelWidth === 'number' && Number.isFinite(panelWidth) && panelWidth > 0
      ? panelWidth
      : 0;
  const safePanelH =
    typeof panelHeight === 'number' && Number.isFinite(panelHeight) && panelHeight > 0
      ? panelHeight
      : 0;

  const safeX = typeof x === 'number' && Number.isFinite(x) ? x : safeMargin;
  const safeY = typeof y === 'number' && Number.isFinite(y) ? y : safeMargin;

  const maxX = safeViewportW - safePanelW - safeMargin;
  const clampedX =
    maxX < safeMargin
      ? Math.max(0, Math.round((safeViewportW - safePanelW) / 2))
      : Math.round(Math.min(Math.max(safeX, safeMargin), maxX));

  const maxY = safeViewportH - safePanelH - safeMargin;
  const clampedY =
    maxY < safeMargin
      ? Math.max(0, Math.round((safeViewportH - safePanelH) / 2))
      : Math.round(Math.min(Math.max(safeY, safeMargin), maxY));

  return { x: clampedX, y: clampedY };
}

/**
 * Returns true if a pointer event originated inside an interactive control
 * (e.g., Mute, End Call, Return to Call, collapse chevron) so drags never hijack buttons.
 */
export function shouldIgnorePanelDragTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const maybeElement = target as { closest?: (selector: string) => unknown };
  if (typeof maybeElement.closest !== 'function') {
    return false;
  }
  return Boolean(maybeElement.closest(INTERACTIVE_DRAG_IGNORE_SELECTOR));
}
