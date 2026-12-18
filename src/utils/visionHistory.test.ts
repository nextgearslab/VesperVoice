import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendVisionHistoryForPersona,
  appendVisionHistoryFrame,
  clearVisionHistoryForPersona,
  EMPTY_VISION_HISTORY,
  formatVisionFrameMeta,
  formatVisionFrameTime,
  getVisionHistoryForPersona,
  MAX_VISION_HISTORY,
  resolveSelectedVisionFrame,
  stepVisionFrameScrub,
} from './visionHistory.ts';
import type { VisionHistoryByPersona, VisionHistoryFrame } from './visionHistory.ts';

function makeInput(idx: number, source: 'screen' | 'camera' = 'screen') {
  return {
    source,
    dataUrl: `data:image/jpeg;base64,FRAME_${idx}`,
    width: 768,
    height: 432,
    byteLength: 32_768 + idx * 100,
    timestamp: Date.UTC(2026, 11, 18, 12, 0, idx % 60) + idx * 1000,
  };
}

test('appendVisionHistoryFrame enforces MAX_VISION_HISTORY=40 FIFO eviction and chronological ordering', () => {
  assert.equal(MAX_VISION_HISTORY, 40);

  let frames: VisionHistoryFrame[] = [];
  for (let i = 1; i <= 45; i += 1) {
    frames = appendVisionHistoryFrame(frames, makeInput(i, i % 2 === 0 ? 'camera' : 'screen'));
  }

  assert.equal(frames.length, 40);
  // FIFO eviction dropped #1..#5 and retained #6..#45 in oldest -> newest order
  assert.equal(frames[0].frameNumber, 6);
  assert.equal(frames[frames.length - 1].frameNumber, 45);
  assert.equal(frames[0].dataUrl, 'data:image/jpeg;base64,FRAME_6');
  assert.equal(frames[frames.length - 1].dataUrl, 'data:image/jpeg;base64,FRAME_45');

  // Monotonically increasing frame numbers
  for (let i = 1; i < frames.length; i += 1) {
    assert.equal(frames[i].frameNumber, frames[i - 1].frameNumber + 1);
  }
});

test('per-persona map isolates frames across personas and clears only the target persona', () => {
  let map: VisionHistoryByPersona = {};
  assert.equal(getVisionHistoryForPersona(map, 'persona-a'), EMPTY_VISION_HISTORY);

  map = appendVisionHistoryForPersona(map, 'persona-a', makeInput(1, 'screen'));
  map = appendVisionHistoryForPersona(map, 'persona-a', makeInput(2, 'camera'));
  map = appendVisionHistoryForPersona(map, 'persona-b', makeInput(1, 'camera'));

  assert.equal(getVisionHistoryForPersona(map, 'persona-a').length, 2);
  assert.equal(getVisionHistoryForPersona(map, 'persona-b').length, 1);

  const cleared = clearVisionHistoryForPersona(map, 'persona-a');
  assert.equal(getVisionHistoryForPersona(cleared, 'persona-a').length, 0);
  assert.equal(getVisionHistoryForPersona(cleared, 'persona-b').length, 1);

  // Clearing an already-empty persona returns the exact same map reference
  assert.equal(clearVisionHistoryForPersona(cleared, 'persona-a'), cleared);

  // Next frame added after clear starts cleanly at #1
  const restarted = appendVisionHistoryForPersona(cleared, 'persona-a', makeInput(99, 'screen'));
  assert.equal(getVisionHistoryForPersona(restarted, 'persona-a')[0].frameNumber, 1);
});

test('resolveSelectedVisionFrame tracks Live and safely clamps evicted frames', () => {
  let frames: VisionHistoryFrame[] = [];
  for (let i = 1; i <= 5; i += 1) {
    frames = appendVisionHistoryFrame(frames, makeInput(i));
  }

  // Live mode (null) resolves newest frame
  const liveRes = resolveSelectedVisionFrame(frames, null);
  assert.equal(liveRes.isLive, true);
  assert.equal(liveRes.index, 4);
  assert.equal(liveRes.frame?.frameNumber, 5);

  // Explicit historical selection
  const histRes = resolveSelectedVisionFrame(frames, frames[1].id);
  assert.equal(histRes.isLive, false);
  assert.equal(histRes.index, 1);
  assert.equal(histRes.wasEvicted, false);
  assert.equal(histRes.frame?.frameNumber, 2);

  // Evicted selection clamps cleanly to oldest remaining frame
  const evictedRes = resolveSelectedVisionFrame(frames, 'vf-evicted-old');
  assert.equal(evictedRes.isLive, false);
  assert.equal(evictedRes.wasEvicted, true);
  assert.equal(evictedRes.index, 0);
  assert.equal(evictedRes.frame?.frameNumber, 1);
});

test('stepVisionFrameScrub supports arrow-key scrubbing in both Live-return and bounded timeline modes', () => {
  let frames: VisionHistoryFrame[] = [];
  for (let i = 1; i <= 4; i += 1) {
    frames = appendVisionHistoryFrame(frames, makeInput(i));
  }

  // From Live AI Frame (null), Left steps to second-to-last (#3)
  const step1 = stepVisionFrameScrub({
    frames,
    selectedFrameId: null,
    direction: 'prev',
    allowReturnToLive: true,
  });
  assert.equal(step1, frames[2].id);

  // From Live Video, Left steps into the newest AI frame (#4)
  const fromLiveVideo = stepVisionFrameScrub({
    frames,
    selectedFrameId: null,
    direction: 'prev',
    allowReturnToLive: true,
    fromLiveVideo: true,
  });
  assert.equal(fromLiveVideo, frames[3].id);

  // Right from newest frame returns to Live (null) when allowReturnToLive is true
  const backToLive = stepVisionFrameScrub({
    frames,
    selectedFrameId: frames[3].id,
    direction: 'next',
    allowReturnToLive: true,
  });
  assert.equal(backToLive, null);

  // Bounded mode (post-stop dialog): clamps cleanly at ends
  const clampedStart = stepVisionFrameScrub({
    frames,
    selectedFrameId: frames[0].id,
    direction: 'prev',
    allowReturnToLive: false,
  });
  assert.equal(clampedStart, frames[0].id);

  const clampedEnd = stepVisionFrameScrub({
    frames,
    selectedFrameId: frames[3].id,
    direction: 'next',
    allowReturnToLive: false,
  });
  assert.equal(clampedEnd, frames[3].id);
});

test('formatVisionFrameMeta renders exact #N · Camera/Screen · HH:MM:SS · WxH · KB format', () => {
  const ts = new Date(2026, 11, 18, 9, 5, 7).getTime();
  assert.equal(formatVisionFrameTime(ts), '09:05:07');

  const frame: VisionHistoryFrame = {
    id: 'vf-68',
    frameNumber: 68,
    timestamp: ts,
    source: 'camera',
    dataUrl: 'data:image/jpeg;base64,AAA',
    width: 768,
    height: 432,
    byteLength: 43_520, // 42.5 KB
  };

  assert.equal(formatVisionFrameMeta(frame), '#68 · Camera · 09:05:07 · 768×432 · 42.5 KB');
  assert.equal(
    formatVisionFrameMeta({ ...frame, frameNumber: 12, source: 'screen', byteLength: 102_400 }),
    '#12 · Screen · 09:05:07 · 768×432 · 100 KB'
  );
});
