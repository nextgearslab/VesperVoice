import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCroppedOutputDimensions,
  getRenderedMediaContentRect,
  MAX_VISION_DIMENSION,
  MIN_VISION_CROP_SIZE,
  normalizePointerCropRect,
  resolveCropSourcePixels,
  translateCropRect,
} from './imageFrame.ts';

function assertNear(actual: number, expected: number, eps = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('getRenderedMediaContentRect handles exact fit, letterboxing (wide media), and pillarboxing (tall media)', () => {
  // Exact 16:9 fit
  const exact = getRenderedMediaContentRect(640, 360, 1920, 1080);
  assertNear(exact.left, 0);
  assertNear(exact.top, 0);
  assertNear(exact.width, 640);
  assertNear(exact.height, 360);

  // Wide 16:9 video inside a taller 400x400 square container -> horizontal letterbox bars top & bottom
  const letterboxed = getRenderedMediaContentRect(400, 400, 1600, 900);
  assertNear(letterboxed.left, 0);
  assertNear(letterboxed.width, 400);
  assertNear(letterboxed.height, 225);
  assertNear(letterboxed.top, 87.5);

  // Tall 9:16 video inside a wide 800x400 container -> vertical pillarbox bars left & right
  const pillarboxed = getRenderedMediaContentRect(800, 400, 900, 1600);
  assertNear(pillarboxed.top, 0);
  assertNear(pillarboxed.height, 400);
  assertNear(pillarboxed.width, 225);
  assertNear(pillarboxed.left, 287.5);

  // Guard invalid / zero inputs
  assert.deepEqual(getRenderedMediaContentRect(0, 400, 1920, 1080), {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  assert.deepEqual(getRenderedMediaContentRect(400, 400, 0, 1080), {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  assert.deepEqual(getRenderedMediaContentRect(Number.NaN, 400, 1920, 1080), {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
});

test('normalizePointerCropRect handles normal drag, reverse drag, bar clamping, and min-size rejection', () => {
  const contentRect = { left: 50, top: 100, width: 400, height: 200 };

  // Normal top-left -> bottom-right drag
  const normal = normalizePointerCropRect(
    { x: 150, y: 150 },
    { x: 350, y: 250 },
    contentRect
  );
  assert.ok(normal !== null);
  assertNear(normal.x, 0.25);
  assertNear(normal.y, 0.25);
  assertNear(normal.w, 0.5);
  assertNear(normal.h, 0.5);

  // Reverse bottom-right -> top-left drag yields identical rect
  const reversed = normalizePointerCropRect(
    { x: 350, y: 250 },
    { x: 150, y: 150 },
    contentRect
  );
  assert.deepEqual(reversed, normal);

  // Drag starting/ending outside letterbox/pillarbox bars clamps strictly to contentRect
  const clamped = normalizePointerCropRect(
    { x: 0, y: 20 },
    { x: 999, y: 999 },
    contentRect
  );
  assert.deepEqual(clamped, { x: 0, y: 0, w: 1, h: 1 });

  // Partial bar clamp: start inside left bar, end halfway down-right
  const partialClamp = normalizePointerCropRect(
    { x: 10, y: 150 },
    { x: 250, y: 250 },
    contentRect
  );
  assert.ok(partialClamp !== null);
  assertNear(partialClamp.x, 0);
  assertNear(partialClamp.y, 0.25);
  assertNear(partialClamp.w, 0.5);
  assertNear(partialClamp.h, 0.5);

  // Accidental tiny click (< 10% width or height) returns null
  assert.equal(
    normalizePointerCropRect({ x: 100, y: 120 }, { x: 105, y: 124 }, contentRect),
    null
  );
  // Wide enough but too thin vertically (< 10% height)
  assert.equal(
    normalizePointerCropRect({ x: 100, y: 120 }, { x: 300, y: 139 }, contentRect),
    null
  );
  // Tall enough but too narrow horizontally (< 10% width)
  assert.equal(
    normalizePointerCropRect({ x: 100, y: 120 }, { x: 139, y: 240 }, contentRect),
    null
  );

  // Exact boundary (10% x 10%) succeeds
  const exactMin = normalizePointerCropRect(
    { x: 50, y: 100 },
    { x: 50 + 400 * MIN_VISION_CROP_SIZE, y: 100 + 200 * MIN_VISION_CROP_SIZE },
    contentRect
  );
  assert.ok(exactMin !== null);
  assertNear(exactMin.w, MIN_VISION_CROP_SIZE);
  assertNear(exactMin.h, MIN_VISION_CROP_SIZE);

  // Invalid contentRect returns null
  assert.equal(
    normalizePointerCropRect(
      { x: 10, y: 10 },
      { x: 50, y: 50 },
      { left: 0, top: 0, width: 0, height: 0 }
    ),
    null
  );
});

test('resolveCropSourcePixels returns clamped integer pixel bounds within video dimensions', () => {
  // No crop returns full frame
  assert.deepEqual(resolveCropSourcePixels(1920, 1080, null), {
    sx: 0,
    sy: 0,
    sw: 1920,
    sh: 1080,
  });
  assert.deepEqual(resolveCropSourcePixels(1920, 1080, undefined), {
    sx: 0,
    sy: 0,
    sw: 1920,
    sh: 1080,
  });

  // Standard center-ish crop
  const crop = resolveCropSourcePixels(1920, 1080, {
    x: 0.25,
    y: 0.25,
    w: 0.5,
    h: 0.5,
  });
  assert.deepEqual(crop, { sx: 480, sy: 270, sw: 960, sh: 540 });

  // Out-of-bounds crop gets safely clamped within 1920x1080
  const overflow = resolveCropSourcePixels(1920, 1080, {
    x: 0.8,
    y: 0.7,
    w: 0.5,
    h: 0.8,
  });
  assert.ok(Number.isInteger(overflow.sx));
  assert.ok(Number.isInteger(overflow.sy));
  assert.ok(Number.isInteger(overflow.sw));
  assert.ok(Number.isInteger(overflow.sh));
  assert.ok(overflow.sx >= 0 && overflow.sy >= 0);
  assert.ok(overflow.sw >= 1 && overflow.sh >= 1);
  assert.ok(overflow.sx + overflow.sw <= 1920);
  assert.ok(overflow.sy + overflow.sh <= 1080);

  // Degenerate zero-area crop safely falls back to full frame
  assert.deepEqual(resolveCropSourcePixels(1280, 720, { x: 0.5, y: 0.5, w: 0, h: 0.4 }), {
    sx: 0,
    sy: 0,
    sw: 1280,
    sh: 720,
  });
});

test('computeCroppedOutputDimensions preserves aspect ratio, caps at 768px, and never upscales', () => {
  // Large wide crop scales longest edge to 768
  const wide = computeCroppedOutputDimensions(1600, 800, MAX_VISION_DIMENSION);
  assert.deepEqual(wide, { width: 768, height: 384 });

  // Large tall crop scales longest edge to 768
  const tall = computeCroppedOutputDimensions(600, 1200, MAX_VISION_DIMENSION);
  assert.deepEqual(tall, { width: 384, height: 768 });

  // Crop already smaller than 768px must NOT upscale
  const small = computeCroppedOutputDimensions(420, 315, MAX_VISION_DIMENSION);
  assert.deepEqual(small, { width: 420, height: 315 });

  // Exact max dimension stays unchanged
  const exact = computeCroppedOutputDimensions(768, 512, MAX_VISION_DIMENSION);
  assert.deepEqual(exact, { width: 768, height: 512 });

  // Custom maxDim works properly
  const custom = computeCroppedOutputDimensions(1000, 500, 500);
  assert.deepEqual(custom, { width: 500, height: 250 });
});

test('translateCropRect moves a crop rect while clamping to all 4 edges and preserving w/h', () => {
  const base = { x: 0.25, y: 0.3, w: 0.4, h: 0.3 };

  // Normal move inside bounds
  const moved = translateCropRect(base, 0.1, -0.05);
  assertNear(moved.x, 0.35);
  assertNear(moved.y, 0.25);
  assertNear(moved.w, 0.4);
  assertNear(moved.h, 0.3);

  // Clamp left & top edges
  const topLeft = translateCropRect(base, -1.5, -2.0);
  assert.deepEqual(topLeft, { x: 0, y: 0, w: 0.4, h: 0.3 });

  // Clamp right & bottom edges
  const bottomRight = translateCropRect(base, 2.0, 2.0);
  assertNear(bottomRight.x, 0.6);
  assertNear(bottomRight.y, 0.7);
  assertNear(bottomRight.w, 0.4);
  assertNear(bottomRight.h, 0.3);

  // Non-finite deltas act as no-op
  const noop = translateCropRect(base, Number.NaN, Number.POSITIVE_INFINITY);
  assert.deepEqual(noop, base);
});
