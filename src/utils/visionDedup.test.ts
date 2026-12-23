import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMaxConsecutiveVisionSkips,
  computeVisionFrameDiff,
  DEFAULT_LIVE_VISION_CADENCE_SEC,
  estimateSavedVisionTokens,
  formatVisionSkippedSummary,
  LIVE_VISION_CADENCE_OPTIONS,
  LIVE_VISION_CADENCE_STORAGE_KEY,
  loadLiveVisionCadence,
  MAX_CONSECUTIVE_VISION_SKIPS,
  resetVisionDedupState,
  rgbaToLuma,
  sanitizeLiveVisionCadence,
  saveLiveVisionCadence,
  shouldSendVisionFrame,
  VISION_DIFF_CELL_COUNT,
  VISION_DIFF_THRESHOLDS,
  VISION_TOKENS_PER_FRAME,
} from './imageFrame.ts';

function makeUniformLuma(value: number, length = VISION_DIFF_CELL_COUNT): Uint8Array {
  const buf = new Uint8Array(length);
  buf.fill(value);
  return buf;
}

test('rgbaToLuma converts RGBA pixels accurately into Rec.601 grayscale bytes', () => {
  const rgba = new Uint8ClampedArray([
    0, 0, 0, 255, // black -> 0
    255, 255, 255, 255, // white -> 255
    120, 120, 120, 255, // neutral gray -> 120
    255, 0, 0, 255, // red -> ~77
    0, 255, 0, 255, // green -> ~149
    0, 0, 255, 255, // blue -> ~29
  ]);
  const luma = rgbaToLuma(rgba);
  assert.equal(luma.length, 6);
  assert.equal(luma[0], 0);
  assert.equal(luma[1], 255);
  assert.equal(luma[2], 120);
  assert.ok(luma[3] >= 75 && luma[3] <= 78);
  assert.ok(luma[4] >= 148 && luma[4] <= 151);
  assert.ok(luma[5] >= 28 && luma[5] <= 30);
});

test('computeVisionFrameDiff computes exact meanDiff, changedRatio, and handles edge cases', () => {
  const base = makeUniformLuma(100);
  const same = makeUniformLuma(100);
  assert.deepEqual(computeVisionFrameDiff(base, same), { meanDiff: 0, changedRatio: 0 });

  // Modify 10 cells by +20 (>= 12) and 5 cells by +6 (< 12)
  const modified = makeUniformLuma(100);
  for (let i = 0; i < 10; i += 1) modified[i] = 120;
  for (let i = 10; i < 15; i += 1) modified[i] = 106;

  const diff = computeVisionFrameDiff(base, modified, 12);
  assert.ok(Math.abs(diff.meanDiff - (10 * 20 + 5 * 6) / VISION_DIFF_CELL_COUNT) < 1e-9);
  assert.ok(Math.abs(diff.changedRatio - 10 / VISION_DIFF_CELL_COUNT) < 1e-9);

  // Empty and mismatched buffers stay finite and safe
  assert.deepEqual(computeVisionFrameDiff(new Uint8Array(0), new Uint8Array(0)), {
    meanDiff: 0,
    changedRatio: 0,
  });
  assert.deepEqual(computeVisionFrameDiff(new Uint8Array(10), new Uint8Array(12)), {
    meanDiff: 255,
    changedRatio: 1,
  });
});

test('shouldSendVisionFrame sends initial frame and skips identical frames in screen & camera modes', () => {
  const frameA = makeUniformLuma(80);
  const initialScreen = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: null,
    nextLuma: frameA,
    consecutiveSkips: 0,
  });
  assert.equal(initialScreen.shouldSend, true);
  assert.equal(initialScreen.reason, 'initial');

  const sameScreen = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: frameA,
    nextLuma: makeUniformLuma(80),
    consecutiveSkips: 0,
  });
  assert.equal(sameScreen.shouldSend, false);
  assert.equal(sameScreen.reason, 'unchanged');
  assert.equal(sameScreen.meanDiff, 0);
  assert.equal(sameScreen.changedRatio, 0);

  const sameCamera = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: frameA,
    nextLuma: makeUniformLuma(80),
    consecutiveSkips: 0,
  });
  assert.equal(sameCamera.shouldSend, false);
  assert.equal(sameCamera.reason, 'unchanged');
});

test('screen mode ignores 1-2 blinking cursor or taskbar clock cells', () => {
  const prev = makeUniformLuma(30);
  const next = makeUniformLuma(30);
  // Simulate high-contrast blinking cursor (cell 105) + taskbar clock tick (cell 574)
  next[105] = 230;
  next[574] = 210;

  const decision = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: prev,
    nextLuma: next,
    consecutiveSkips: 2,
  });
  assert.equal(decision.shouldSend, false);
  assert.equal(decision.reason, 'unchanged');
  assert.ok(decision.meanDiff < VISION_DIFF_THRESHOLDS.screen.meanDiff);
  assert.ok(decision.changedRatio < VISION_DIFF_THRESHOLDS.screen.changedRatio);
});

test('screen mode triggers immediately on screen scroll or localized terminal/region output', () => {
  // 1) Broad screen scroll: subtle +2 luma shift across screen (meanDiff = 2 >= 1.5)
  const prev = makeUniformLuma(60);
  const scrolled = makeUniformLuma(62);
  const scrollDecision = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: prev,
    nextLuma: scrolled,
    consecutiveSkips: 0,
  });
  assert.equal(scrollDecision.shouldSend, true);
  assert.equal(scrollDecision.reason, 'changed');
  assert.ok(scrollDecision.meanDiff >= VISION_DIFF_THRESHOLDS.screen.meanDiff);

  // 2) Localized terminal line output: 10 cells (~1.74% >= 1.5%) change by +20 (>= 12)
  const terminalNext = makeUniformLuma(60);
  for (let i = 0; i < 10; i += 1) {
    terminalNext[200 + i] = 80;
  }
  const regionDecision = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: prev,
    nextLuma: terminalNext,
    consecutiveSkips: 0,
  });
  assert.equal(regionDecision.shouldSend, true);
  assert.equal(regionDecision.reason, 'changed');
  assert.ok(regionDecision.changedRatio >= VISION_DIFF_THRESHOLDS.screen.changedRatio);
});

test('camera mode ignores webcam sensor grain & auto-exposure flicker, but sends real movement', () => {
  const prev = makeUniformLuma(120);
  // Sensor grain + mild exposure flicker: +/- 3 across all cells and 10 cells at +/- 12 (< 18)
  const grainy = new Uint8Array(VISION_DIFF_CELL_COUNT);
  for (let i = 0; i < VISION_DIFF_CELL_COUNT; i += 1) {
    grainy[i] = i % 2 === 0 ? 123 : 117;
  }
  for (let i = 0; i < 10; i += 1) {
    grainy[i] = 132;
  }

  const grainDecision = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: prev,
    nextLuma: grainy,
    consecutiveSkips: 1,
  });
  assert.equal(grainDecision.shouldSend, false);
  assert.equal(grainDecision.reason, 'unchanged');

  // Real movement: 40 cells (~6.94% >= 6%) move by +25 (>= 18)
  const moved = makeUniformLuma(120);
  for (let i = 0; i < 40; i += 1) {
    moved[100 + i] = 145;
  }
  const moveDecision = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: prev,
    nextLuma: moved,
    consecutiveSkips: 1,
  });
  assert.equal(moveDecision.shouldSend, true);
  assert.equal(moveDecision.reason, 'changed');
  assert.ok(moveDecision.changedRatio >= VISION_DIFF_THRESHOLDS.camera.changedRatio);

  // Broad lighting / camera pan shift (meanDiff = 5.0 >= 4.5)
  const panned = makeUniformLuma(125);
  const panDecision = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: prev,
    nextLuma: panned,
    consecutiveSkips: 0,
  });
  assert.equal(panDecision.shouldSend, true);
  assert.equal(panDecision.reason, 'changed');
});

test('keepalive ceiling force-sends 1 refresh frame after MAX_CONSECUTIVE_VISION_SKIPS (7) skips', () => {
  assert.equal(MAX_CONSECUTIVE_VISION_SKIPS, 7);
  const staticFrame = makeUniformLuma(95);

  // Ticks 0..6 (7 consecutive skips) stay skipped
  for (let skips = 0; skips < MAX_CONSECUTIVE_VISION_SKIPS; skips += 1) {
    const res = shouldSendVisionFrame({
      source: 'screen',
      prevLuma: staticFrame,
      nextLuma: makeUniformLuma(95),
      consecutiveSkips: skips,
    });
    assert.equal(res.shouldSend, false, `expected skip at consecutiveSkips=${skips}`);
    assert.equal(res.reason, 'unchanged');
  }

  // Once 7 consecutive ticks have been skipped, the next tick force-sends as keepalive
  const keepaliveScreen = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: staticFrame,
    nextLuma: makeUniformLuma(95),
    consecutiveSkips: MAX_CONSECUTIVE_VISION_SKIPS,
  });
  assert.equal(keepaliveScreen.shouldSend, true);
  assert.equal(keepaliveScreen.reason, 'keepalive');

  const keepaliveCamera = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: staticFrame,
    nextLuma: makeUniformLuma(95),
    consecutiveSkips: MAX_CONSECUTIVE_VISION_SKIPS,
  });
  assert.equal(keepaliveCamera.shouldSend, true);
  assert.equal(keepaliveCamera.reason, 'keepalive');

  // If the scene actually changed on the keepalive tick, reason reflects 'changed'
  const changedOnKeepalive = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: staticFrame,
    nextLuma: makeUniformLuma(110),
    consecutiveSkips: MAX_CONSECUTIVE_VISION_SKIPS,
  });
  assert.equal(changedOnKeepalive.shouldSend, true);
  assert.equal(changedOnKeepalive.reason, 'changed');
});

test('forceSend bypasses deduplication on identical frames after compression or reconnect', () => {
  const frame = makeUniformLuma(140);

  const forcedScreen = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: frame,
    nextLuma: makeUniformLuma(140),
    consecutiveSkips: 0,
    forceSend: true,
  });
  assert.equal(forcedScreen.shouldSend, true);
  assert.equal(forcedScreen.reason, 'forced');

  const forcedCamera = shouldSendVisionFrame({
    source: 'camera',
    prevLuma: frame,
    nextLuma: makeUniformLuma(140),
    consecutiveSkips: 0,
    forceSend: true,
  });
  assert.equal(forcedCamera.shouldSend, true);
  assert.equal(forcedCamera.reason, 'forced');
});

test('estimateSavedVisionTokens and formatVisionSkippedSummary format quiet savings readouts accurately', () => {
  assert.equal(VISION_TOKENS_PER_FRAME, 258);
  assert.equal(estimateSavedVisionTokens(0), 0);
  assert.equal(estimateSavedVisionTokens(-3), 0);
  assert.equal(estimateSavedVisionTokens(12), 3096);

  assert.equal(formatVisionSkippedSummary(0), null);
  assert.equal(formatVisionSkippedSummary(1), 'Skipped 1 unchanged · ~258 tok saved');
  assert.equal(formatVisionSkippedSummary(4), 'Skipped 4 unchanged · ~1k tok saved');
  assert.equal(formatVisionSkippedSummary(12), 'Skipped 12 unchanged · ~3.1k tok saved');
});

test('sanitizeLiveVisionCadence strictly allows 8, 4, or 2 and defaults to 8', () => {
  assert.deepEqual(LIVE_VISION_CADENCE_OPTIONS, [8, 4, 2]);
  assert.equal(DEFAULT_LIVE_VISION_CADENCE_SEC, 8);
  assert.equal(sanitizeLiveVisionCadence(8), 8);
  assert.equal(sanitizeLiveVisionCadence(4), 4);
  assert.equal(sanitizeLiveVisionCadence(2), 2);
  assert.equal(sanitizeLiveVisionCadence('4'), 4);
  assert.equal(sanitizeLiveVisionCadence('2'), 2);
  assert.equal(sanitizeLiveVisionCadence(1), 8);
  assert.equal(sanitizeLiveVisionCadence(16), 8);
  assert.equal(sanitizeLiveVisionCadence(0), 8);
  assert.equal(sanitizeLiveVisionCadence(-4), 8);
  assert.equal(sanitizeLiveVisionCadence(''), 8);
  assert.equal(sanitizeLiveVisionCadence(null), 8);
  assert.equal(sanitizeLiveVisionCadence(undefined), 8);
  assert.equal(sanitizeLiveVisionCadence(true), 8);
  assert.equal(sanitizeLiveVisionCadence(NaN), 8);
});

test('loadLiveVisionCadence and saveLiveVisionCadence persist fail-safely', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  assert.equal(loadLiveVisionCadence(mockStorage), 8);
  saveLiveVisionCadence(4, mockStorage);
  assert.equal(store.get(LIVE_VISION_CADENCE_STORAGE_KEY), '4');
  assert.equal(loadLiveVisionCadence(mockStorage), 4);

  saveLiveVisionCadence(2, mockStorage);
  assert.equal(loadLiveVisionCadence(mockStorage), 2);

  // Corrupted stored value falls back cleanly to 8
  store.set(LIVE_VISION_CADENCE_STORAGE_KEY, '99');
  assert.equal(loadLiveVisionCadence(mockStorage), 8);

  // Throwing storage never throws
  const brokenStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.equal(loadLiveVisionCadence(brokenStorage), 8);
  assert.doesNotThrow(() => saveLiveVisionCadence(4, brokenStorage));
  assert.equal(loadLiveVisionCadence(null), 8);
});

test('computeMaxConsecutiveVisionSkips keeps keepalive target ~64s across cadences', () => {
  assert.equal(computeMaxConsecutiveVisionSkips(8), 7);
  assert.equal(computeMaxConsecutiveVisionSkips(4), 15);
  assert.equal(computeMaxConsecutiveVisionSkips(2), 31);
  // Invalid target falls back to 64s
  assert.equal(computeMaxConsecutiveVisionSkips(4, 0), 15);
  assert.equal(computeMaxConsecutiveVisionSkips(2, Number.NaN), 31);
});

test('shouldSendVisionFrame honors custom maxConsecutiveSkips for 4s (15) and 2s (31)', () => {
  const staticFrame = makeUniformLuma(90);

  const skips4s = computeMaxConsecutiveVisionSkips(4);
  assert.equal(skips4s, 15);
  assert.equal(
    shouldSendVisionFrame({
      source: 'screen',
      prevLuma: staticFrame,
      nextLuma: makeUniformLuma(90),
      consecutiveSkips: 7,
      maxConsecutiveSkips: skips4s,
    }).shouldSend,
    false
  );
  assert.equal(
    shouldSendVisionFrame({
      source: 'screen',
      prevLuma: staticFrame,
      nextLuma: makeUniformLuma(90),
      consecutiveSkips: 14,
      maxConsecutiveSkips: skips4s,
    }).shouldSend,
    false
  );
  const keepalive4s = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: staticFrame,
    nextLuma: makeUniformLuma(90),
    consecutiveSkips: 15,
    maxConsecutiveSkips: skips4s,
  });
  assert.equal(keepalive4s.shouldSend, true);
  assert.equal(keepalive4s.reason, 'keepalive');

  const skips2s = computeMaxConsecutiveVisionSkips(2);
  assert.equal(skips2s, 31);
  assert.equal(
    shouldSendVisionFrame({
      source: 'screen',
      prevLuma: staticFrame,
      nextLuma: makeUniformLuma(90),
      consecutiveSkips: 30,
      maxConsecutiveSkips: skips2s,
    }).shouldSend,
    false
  );
  const keepalive2s = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: staticFrame,
    nextLuma: makeUniformLuma(90),
    consecutiveSkips: 31,
    maxConsecutiveSkips: skips2s,
  });
  assert.equal(keepalive2s.shouldSend, true);
  assert.equal(keepalive2s.reason, 'keepalive');
});

test('resetVisionDedupState clears baseline and skip count so next frame sends fresh', () => {
  const staticFrame = makeUniformLuma(110);
  const reset = resetVisionDedupState();
  assert.equal(reset.prevLuma, null);
  assert.equal(reset.consecutiveSkips, 0);
  assert.equal(reset.forceNextFrame, true);

  const nextDecision = shouldSendVisionFrame({
    source: 'screen',
    prevLuma: reset.prevLuma,
    nextLuma: staticFrame,
    consecutiveSkips: reset.consecutiveSkips,
    forceSend: reset.forceNextFrame,
  });
  assert.equal(nextDecision.shouldSend, true);
  assert.equal(nextDecision.reason, 'initial');
});
