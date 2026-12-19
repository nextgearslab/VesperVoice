import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampMiniCallPanelPosition,
  getDefaultMiniCallPanelState,
  hasExceededDragThreshold,
  loadMiniCallPanelState,
  MINI_CALL_PANEL_DRAG_THRESHOLD_PX,
  MINI_CALL_PANEL_STORAGE_KEY,
  MINI_CALL_PANEL_VIEWPORT_MARGIN_PX,
  sanitizeMiniCallPanelPosition,
  sanitizeMiniCallPanelState,
  saveMiniCallPanelState,
  shouldIgnorePanelDragTarget,
} from './miniCallPanel.ts';
import type { StorageLike } from './miniCallPanel.ts';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test('clampMiniCallPanelPosition keeps floating panel strictly inside viewport bounds', () => {
  assert.equal(MINI_CALL_PANEL_VIEWPORT_MARGIN_PX, 12);

  // In-bounds position stays intact (rounded)
  assert.deepEqual(
    clampMiniCallPanelPosition({
      x: 420.4,
      y: 250.6,
      panelWidth: 340,
      panelHeight: 112,
      viewportWidth: 1440,
      viewportHeight: 900,
    }),
    { x: 420, y: 251 }
  );

  // Negative / top-left overflow clamps to margin
  assert.deepEqual(
    clampMiniCallPanelPosition({
      x: -120,
      y: -40,
      panelWidth: 340,
      panelHeight: 112,
      viewportWidth: 1440,
      viewportHeight: 900,
    }),
    { x: 12, y: 12 }
  );

  // Bottom-right overflow (e.g. after window shrink) clamps cleanly inside viewport
  assert.deepEqual(
    clampMiniCallPanelPosition({
      x: 1350,
      y: 880,
      panelWidth: 340,
      panelHeight: 112,
      viewportWidth: 1024,
      viewportHeight: 720,
    }),
    { x: 1024 - 340 - 12, y: 720 - 112 - 12 }
  );

  // Very narrow viewport where panel + 2*margin > viewport centers cleanly without negative coordinates
  assert.deepEqual(
    clampMiniCallPanelPosition({
      x: 500,
      y: 500,
      panelWidth: 340,
      panelHeight: 112,
      viewportWidth: 350,
      viewportHeight: 120,
    }),
    { x: 5, y: 4 }
  );

  // Panel larger than viewport pins at 0
  assert.deepEqual(
    clampMiniCallPanelPosition({
      x: -50,
      y: 200,
      panelWidth: 340,
      panelHeight: 140,
      viewportWidth: 300,
      viewportHeight: 100,
    }),
    { x: 0, y: 0 }
  );
});

test('hasExceededDragThreshold ignores tiny <= 4px jitter and triggers above threshold', () => {
  assert.equal(MINI_CALL_PANEL_DRAG_THRESHOLD_PX, 4);

  assert.equal(hasExceededDragThreshold(0, 0), false);
  assert.equal(hasExceededDragThreshold(4, 0), false);
  assert.equal(hasExceededDragThreshold(0, -4), false);
  assert.equal(hasExceededDragThreshold(2.8, 2.8), false); // hypot ~3.96 <= 4

  assert.equal(hasExceededDragThreshold(4.1, 0), true);
  assert.equal(hasExceededDragThreshold(3, 3), true); // hypot ~4.24 > 4
  assert.equal(hasExceededDragThreshold(-5, 0), true);

  // Non-finite guards
  assert.equal(hasExceededDragThreshold(Number.NaN, 10), false);
  assert.equal(hasExceededDragThreshold(10, Number.POSITIVE_INFINITY), false);
});

test('loadMiniCallPanelState & saveMiniCallPanelState handle defaults, malformed JSON, and storage errors', () => {
  assert.deepEqual(getDefaultMiniCallPanelState(), {
    position: null,
    collapsed: false,
  });

  // Missing key => defaults
  const storage = createMemoryStorage();
  assert.deepEqual(loadMiniCallPanelState(storage), { position: null, collapsed: false });

  // Malformed JSON => defaults
  const malformed = createMemoryStorage({
    [MINI_CALL_PANEL_STORAGE_KEY]: '{broken',
  });
  assert.deepEqual(loadMiniCallPanelState(malformed), { position: null, collapsed: false });

  // Invalid shapes => sanitized safely
  assert.deepEqual(sanitizeMiniCallPanelState(null), { position: null, collapsed: false });
  assert.deepEqual(sanitizeMiniCallPanelState([]), { position: null, collapsed: false });
  assert.equal(sanitizeMiniCallPanelPosition({ x: '10', y: 20 }), null);
  assert.equal(sanitizeMiniCallPanelPosition({ x: Number.NaN, y: 20 }), null);

  // Partial/dirty payload keeps valid fields and discards invalid position
  const dirty = createMemoryStorage({
    [MINI_CALL_PANEL_STORAGE_KEY]: JSON.stringify({
      position: { x: 100, y: 'bad' },
      collapsed: true,
    }),
  });
  assert.deepEqual(loadMiniCallPanelState(dirty), { position: null, collapsed: true });

  // Valid round-trip save & load (rounds fractional coordinates)
  const saved = saveMiniCallPanelState(
    { position: { x: 245.7, y: 98.2 }, collapsed: true },
    storage
  );
  assert.deepEqual(saved, { position: { x: 246, y: 98 }, collapsed: true });
  assert.deepEqual(loadMiniCallPanelState(storage), {
    position: { x: 246, y: 98 },
    collapsed: true,
  });

  // Resetting position to null persists default anchor while preserving collapsed state
  saveMiniCallPanelState({ position: null, collapsed: false }, storage);
  assert.deepEqual(loadMiniCallPanelState(storage), { position: null, collapsed: false });

  // Throwing storage never throws
  const brokenStorage: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadMiniCallPanelState(brokenStorage), { position: null, collapsed: false });
  assert.deepEqual(
    saveMiniCallPanelState({ position: { x: 40, y: 60 }, collapsed: true }, brokenStorage),
    { position: { x: 40, y: 60 }, collapsed: true }
  );
  assert.deepEqual(loadMiniCallPanelState(null), { position: null, collapsed: false });
});

test('shouldIgnorePanelDragTarget skips interactive controls and allows drag surface', () => {
  const buttonTarget = {
    closest: (selector: string) => (selector.includes('button') ? {} : null),
  } as unknown as EventTarget;
  const plainDivTarget = {
    closest: () => null,
  } as unknown as EventTarget;

  assert.equal(shouldIgnorePanelDragTarget(buttonTarget), true);
  assert.equal(shouldIgnorePanelDragTarget(plainDivTarget), false);
  assert.equal(shouldIgnorePanelDragTarget(null), false);
});
