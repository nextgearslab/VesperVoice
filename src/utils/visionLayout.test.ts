import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampVisionRightWidthPct,
  computeSplitWidthFromPointer,
  DEFAULT_VISION_LAYOUT_MODE,
  DEFAULT_VISION_RIGHT_WIDTH_PCT,
  getDefaultVisionLayout,
  isVisionSplitActive,
  loadVisionLayout,
  MAX_VISION_RIGHT_WIDTH_PCT,
  MIN_VISION_RIGHT_WIDTH_PCT,
  sanitizeVisionLayout,
  saveVisionLayout,
  stepSplitWidthByKeyboard,
  VISION_LAYOUT_STORAGE_KEY,
} from './visionLayout.ts';
import type { StorageLike } from './visionLayout.ts';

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

test('clampVisionRightWidthPct enforces 30..65 bounds and handles non-finite inputs', () => {
  assert.equal(MIN_VISION_RIGHT_WIDTH_PCT, 30);
  assert.equal(MAX_VISION_RIGHT_WIDTH_PCT, 65);
  assert.equal(DEFAULT_VISION_RIGHT_WIDTH_PCT, 44);

  assert.equal(clampVisionRightWidthPct(30), 30);
  assert.equal(clampVisionRightWidthPct(44), 44);
  assert.equal(clampVisionRightWidthPct(65), 65);
  assert.equal(clampVisionRightWidthPct(48.26), 48.3);

  assert.equal(clampVisionRightWidthPct(10), 30);
  assert.equal(clampVisionRightWidthPct(-25), 30);
  assert.equal(clampVisionRightWidthPct(80), 65);
  assert.equal(clampVisionRightWidthPct(999), 65);

  assert.equal(clampVisionRightWidthPct(Number.NaN), 44);
  assert.equal(clampVisionRightWidthPct(Number.POSITIVE_INFINITY), 44);
  assert.equal(clampVisionRightWidthPct(Number.NEGATIVE_INFINITY), 44);
  assert.equal(clampVisionRightWidthPct('50'), 44);
  assert.equal(clampVisionRightWidthPct(null), 44);
  assert.equal(clampVisionRightWidthPct(undefined), 44);
});

test('computeSplitWidthFromPointer computes right-pane percentage and clamps edge bounds', () => {
  // Exact midpoint of a 1000px container starting at x=200 => 50%
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 700,
      containerLeft: 200,
      containerWidth: 1000,
    }),
    50
  );

  // Default 44% right width => pointer at 56% from left edge
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 760,
      containerLeft: 200,
      containerWidth: 1000,
    }),
    44
  );

  // Pointer past left edge => clamped to 65%
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 50,
      containerLeft: 200,
      containerWidth: 1000,
    }),
    65
  );

  // Pointer past right edge => clamped to 30%
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 1350,
      containerLeft: 200,
      containerWidth: 1000,
    }),
    30
  );

  // Zero-width, negative-width, and non-finite guards return default 44%
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 500,
      containerLeft: 200,
      containerWidth: 0,
    }),
    44
  );
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: 500,
      containerLeft: 200,
      containerWidth: -400,
    }),
    44
  );
  assert.equal(
    computeSplitWidthFromPointer({
      clientX: Number.NaN,
      containerLeft: 200,
      containerWidth: 1000,
    }),
    44
  );
});

test('stepSplitWidthByKeyboard adjusts divider directionally and clamps cleanly', () => {
  // ArrowLeft moves divider left => grows right pane
  assert.equal(stepSplitWidthByKeyboard(44, 'ArrowLeft'), 46);
  assert.equal(stepSplitWidthByKeyboard(64, 'ArrowLeft'), 65);
  assert.equal(stepSplitWidthByKeyboard(65, 'ArrowLeft'), 65);

  // ArrowRight moves divider right => shrinks right pane
  assert.equal(stepSplitWidthByKeyboard(44, 'ArrowRight'), 42);
  assert.equal(stepSplitWidthByKeyboard(31, 'ArrowRight'), 30);
  assert.equal(stepSplitWidthByKeyboard(30, 'ArrowRight'), 30);

  // Custom step size (e.g. Shift+Arrow)
  assert.equal(stepSplitWidthByKeyboard(44, 'ArrowLeft', 5), 49);
  assert.equal(stepSplitWidthByKeyboard(44, 'ArrowRight', 5), 39);

  // Home / End snap to outer bounds
  assert.equal(stepSplitWidthByKeyboard(44, 'Home'), 65);
  assert.equal(stepSplitWidthByKeyboard(44, 'End'), 30);

  // Unhandled keys return null
  assert.equal(stepSplitWidthByKeyboard(44, 'Enter'), null);
  assert.equal(stepSplitWidthByKeyboard(44, 'Tab'), null);
});

test('loadVisionLayout & saveVisionLayout sanitize malformed JSON, out-of-range values, and throwing storage', () => {
  assert.deepEqual(getDefaultVisionLayout(), {
    mode: DEFAULT_VISION_LAYOUT_MODE,
    rightWidthPct: 44,
  });

  // Missing entry => defaults
  const emptyStorage = createMemoryStorage();
  assert.deepEqual(loadVisionLayout(emptyStorage), { mode: 'stack', rightWidthPct: 44 });

  // Malformed JSON => defaults
  const malformedStorage = createMemoryStorage({
    [VISION_LAYOUT_STORAGE_KEY]: '{not valid json',
  });
  assert.deepEqual(loadVisionLayout(malformedStorage), { mode: 'stack', rightWidthPct: 44 });

  // Non-object / array JSON => defaults
  assert.deepEqual(sanitizeVisionLayout(null), { mode: 'stack', rightWidthPct: 44 });
  assert.deepEqual(sanitizeVisionLayout(['dock-right', 50]), {
    mode: 'stack',
    rightWidthPct: 44,
  });

  // Unknown mode & out-of-range width => sanitized
  const dirtyStorage = createMemoryStorage({
    [VISION_LAYOUT_STORAGE_KEY]: JSON.stringify({
      mode: 'dock-left',
      rightWidthPct: 92,
    }),
  });
  assert.deepEqual(loadVisionLayout(dirtyStorage), { mode: 'stack', rightWidthPct: 65 });

  // Save clamps before persisting and loads back cleanly
  const saved = saveVisionLayout({ mode: 'dock-right', rightWidthPct: 12 }, emptyStorage);
  assert.deepEqual(saved, { mode: 'dock-right', rightWidthPct: 30 });
  assert.deepEqual(loadVisionLayout(emptyStorage), { mode: 'dock-right', rightWidthPct: 30 });

  // Throwing storage (private mode / quota exceeded) never throws
  const brokenStorage: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadVisionLayout(brokenStorage), { mode: 'stack', rightWidthPct: 44 });
  assert.deepEqual(saveVisionLayout({ mode: 'dock-right', rightWidthPct: 52 }, brokenStorage), {
    mode: 'dock-right',
    rightWidthPct: 52,
  });
  assert.deepEqual(loadVisionLayout(null), { mode: 'stack', rightWidthPct: 44 });
});

test('isVisionSplitActive activates only when vision is active, mode is dock-right, and viewport is xl+', () => {
  assert.equal(
    isVisionSplitActive({ isVisionStageActive: true, mode: 'dock-right', isWideDesktop: true }),
    true
  );
  assert.equal(
    isVisionSplitActive({ isVisionStageActive: true, mode: 'stack', isWideDesktop: true }),
    false
  );
  assert.equal(
    isVisionSplitActive({ isVisionStageActive: true, mode: 'dock-right', isWideDesktop: false }),
    false
  );
  assert.equal(
    isVisionSplitActive({ isVisionStageActive: false, mode: 'dock-right', isWideDesktop: true }),
    false
  );
});
