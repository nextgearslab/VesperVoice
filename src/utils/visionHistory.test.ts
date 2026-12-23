import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendVisionHistoryForPersona,
  appendVisionHistoryFrame,
  buildStagedImageFromVisionFrame,
  buildVisionFrameFilename,
  classifyVisionFrameContextState,
  clearVisionHistoryForPersona,
  computeHorizontalWheelScrollDelta,
  countVisionHistoryContextStates,
  EMPTY_VISION_HISTORY,
  FILMSTRIP_NEAR_END_THRESHOLD_PX,
  FILMSTRIP_WHEEL_LINE_PX,
  formatVisionFrameMeta,
  formatVisionFrameTime,
  getVisionFrameContextTooltip,
  getVisionHistoryForPersona,
  isFilmstripNearEnd,
  MAX_VISION_HISTORY,
  resolveSelectedVisionFrame,
  resolveVisionFrameContextOptions,
  shouldAutoScrollFilmstripOnNewFrame,
  stepVisionFrameScrub,
  VISION_CONTEXT_TOOLTIP_LIKELY_TRIMMED,
  VISION_CONTEXT_TOOLTIP_PRIOR_CALL,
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

test('formatVisionFrameMeta renders exact #N · Camera/Screen · h:mm:ss AM/PM · WxH · KB format', () => {
  const ts = new Date(2026, 11, 18, 9, 5, 7).getTime();
  assert.equal(formatVisionFrameTime(ts), '9:05:07 AM');
  assert.equal(formatVisionFrameTime(ts, { includeSeconds: false }), '9:05 AM');
  assert.equal(formatVisionFrameTime(new Date(2026, 11, 18, 0, 0, 0).getTime()), '12:00:00 AM');
  assert.equal(formatVisionFrameTime(new Date(2026, 11, 18, 12, 0, 0).getTime()), '12:00:00 PM');
  assert.equal(formatVisionFrameTime(new Date(2026, 11, 18, 13, 57, 0).getTime()), '1:57:00 PM');
  assert.equal(
    formatVisionFrameTime(new Date(2026, 11, 18, 13, 57, 0).getTime(), { includeSeconds: false }),
    '1:57 PM'
  );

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

  assert.equal(formatVisionFrameMeta(frame), '#68 · Camera · 9:05:07 AM · 768×432 · 42.5 KB');
  assert.equal(
    formatVisionFrameMeta({ ...frame, frameNumber: 12, source: 'screen', byteLength: 102_400 }),
    '#12 · Screen · 9:05:07 AM · 768×432 · 100 KB'
  );
});

test('computeHorizontalWheelScrollDelta normalizes vertical wheel modes and preserves native gestures', () => {
  // Pixel mode: wheel down -> scroll right (+), wheel up -> scroll left (-)
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    120
  );
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 2,
      deltaY: -80,
      deltaMode: 0,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    -80
  );

  // Line mode (DOM_DELTA_LINE = 1) -> ~16px per line
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    3 * FILMSTRIP_WHEEL_LINE_PX
  );

  // Page mode (DOM_DELTA_PAGE = 2) -> clientWidth per page
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: -1,
      deltaMode: 2,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    -480
  );

  // Ignored cases: no overflow, horizontal trackpad swipe, Shift+Wheel, Ctrl/Cmd+Wheel, zero delta
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      shiftKey: false,
      scrollWidth: 480,
      clientWidth: 480,
    }),
    null
  );
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 60,
      deltaY: 15,
      deltaMode: 0,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    null
  );
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      shiftKey: true,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    null
  );
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      shiftKey: false,
      ctrlKey: true,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    null
  );
  assert.equal(
    computeHorizontalWheelScrollDelta({
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      shiftKey: false,
      scrollWidth: 1600,
      clientWidth: 480,
    }),
    null
  );
});

test('isFilmstripNearEnd and shouldAutoScrollFilmstripOnNewFrame never fight manual browsing or inspection', () => {
  // Non-overflowing strip is always near live end
  assert.equal(isFilmstripNearEnd(0, 500, 320), true);

  // Overflowing strip (maxScrollLeft = 1000)
  assert.equal(isFilmstripNearEnd(1000, 500, 1500), true);
  assert.equal(isFilmstripNearEnd(1000 - FILMSTRIP_NEAR_END_THRESHOLD_PX, 500, 1500), true);
  assert.equal(isFilmstripNearEnd(1000 - FILMSTRIP_NEAR_END_THRESHOLD_PX - 1, 500, 1500), false);
  assert.equal(isFilmstripNearEnd(200, 500, 1500), false);

  // Auto-scroll only when in Live mode (selectedFrameId === null) AND already near live end
  assert.equal(
    shouldAutoScrollFilmstripOnNewFrame({ selectedFrameId: null, wasNearLiveEnd: true }),
    true
  );
  assert.equal(
    shouldAutoScrollFilmstripOnNewFrame({ selectedFrameId: null, wasNearLiveEnd: false }),
    false
  );
  assert.equal(
    shouldAutoScrollFilmstripOnNewFrame({ selectedFrameId: 'vf-345-1', wasNearLiveEnd: true }),
    false
  );
  assert.equal(
    shouldAutoScrollFilmstripOnNewFrame({ selectedFrameId: 'vf-345-1', wasNearLiveEnd: false }),
    false
  );
});

test('selected frame stays locked to stable frame.id across 40-frame FIFO eviction shifts', () => {
  let frames: VisionHistoryFrame[] = [];
  for (let i = 1; i <= 35; i += 1) {
    frames = appendVisionHistoryFrame(frames, makeInput(i));
  }
  const target = frames.find((f) => f.frameNumber === 25);
  assert.ok(target);

  // Append 15 more frames so the 40-frame FIFO ring buffer evicts #1..#10 and shifts all array indices
  for (let i = 36; i <= 50; i += 1) {
    frames = appendVisionHistoryFrame(frames, makeInput(i));
  }
  assert.equal(frames.length, 40);
  assert.equal(frames[0].frameNumber, 11);

  const resolved = resolveSelectedVisionFrame(frames, target.id);
  assert.equal(resolved.wasEvicted, false);
  assert.equal(resolved.frame?.id, target.id);
  assert.equal(resolved.frame?.frameNumber, 25);
  assert.equal(frames[resolved.index].id, target.id);
});

test('classifyVisionFrameContextState distinguishes prior_call, likely_trimmed, and in_context at exact boundaries', () => {
  const sessionStart = 1_766_000_100_000;
  const compressionAt = 1_766_000_200_000;

  // Ended call: every frame is prior_call regardless of timestamps
  assert.equal(
    classifyVisionFrameContextState(compressionAt + 5_000, {
      isCallActive: false,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'prior_call'
  );
  assert.equal(
    classifyVisionFrameContextState(compressionAt + 5_000, {
      isCallActive: false,
      sessionStartedAtMs: null,
      lastCompressionAtMs: null,
    }),
    'prior_call'
  );

  // Active call: strictly before sessionStartedAtMs -> prior_call
  assert.equal(
    classifyVisionFrameContextState(sessionStart - 1, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: null,
    }),
    'prior_call'
  );
  // Exact boundary at sessionStartedAtMs -> in_context (when no compression has fired after it)
  assert.equal(
    classifyVisionFrameContextState(sessionStart, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: null,
    }),
    'in_context'
  );

  // Active call with compression: strictly before lastCompressionAtMs (but >= sessionStart) -> likely_trimmed
  assert.equal(
    classifyVisionFrameContextState(sessionStart, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'likely_trimmed'
  );
  assert.equal(
    classifyVisionFrameContextState(compressionAt - 1, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'likely_trimmed'
  );
  // Exact boundary at lastCompressionAtMs -> in_context
  assert.equal(
    classifyVisionFrameContextState(compressionAt, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'in_context'
  );
  // After lastCompressionAtMs -> in_context
  assert.equal(
    classifyVisionFrameContextState(compressionAt + 1_000, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'in_context'
  );

  // Prior call takes precedence over likely_trimmed when frame precedes session start
  assert.equal(
    classifyVisionFrameContextState(sessionStart - 100, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    'prior_call'
  );

  // Active call without session/compression timestamps (e.g. Duplex 1) -> in_context
  assert.equal(
    classifyVisionFrameContextState(sessionStart - 10_000, {
      isCallActive: true,
      sessionStartedAtMs: null,
      lastCompressionAtMs: null,
    }),
    'in_context'
  );

  // Tooltip helper matches honest UX copy
  assert.equal(getVisionFrameContextTooltip('prior_call'), VISION_CONTEXT_TOOLTIP_PRIOR_CALL);
  assert.equal(
    getVisionFrameContextTooltip('likely_trimmed'),
    VISION_CONTEXT_TOOLTIP_LIKELY_TRIMMED
  );
  assert.equal(getVisionFrameContextTooltip('in_context'), null);
});

test('countVisionHistoryContextStates summarizes mixed and all-prior ring buffers accurately', () => {
  const sessionStart = 1_766_000_100_000;
  const compressionAt = 1_766_000_200_000;
  const makeFrame = (n: number, timestamp: number): VisionHistoryFrame => ({
    id: `vf-${n}`,
    frameNumber: n,
    timestamp,
    source: 'screen',
    dataUrl: 'data:image/jpeg;base64,AAA',
    width: 768,
    height: 432,
    byteLength: 1024,
  });

  const frames = [
    makeFrame(1, sessionStart - 5_000), // prior_call
    makeFrame(2, sessionStart - 1), // prior_call
    makeFrame(3, sessionStart), // likely_trimmed
    makeFrame(4, compressionAt - 1), // likely_trimmed
    makeFrame(5, compressionAt), // in_context
    makeFrame(6, compressionAt + 8_000), // in_context
  ];

  assert.deepEqual(
    countVisionHistoryContextStates(frames, {
      isCallActive: true,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    { inContext: 2, likelyTrimmed: 2, priorCall: 2, total: 6 }
  );

  assert.deepEqual(
    countVisionHistoryContextStates(frames, {
      isCallActive: false,
      sessionStartedAtMs: sessionStart,
      lastCompressionAtMs: compressionAt,
    }),
    { inContext: 0, likelyTrimmed: 0, priorCall: 6, total: 6 }
  );
});

test('buildVisionFrameFilename and buildStagedImageFromVisionFrame sanitize frame action payloads', () => {
  assert.equal(buildVisionFrameFilename(42), 'vesper-frame-42.jpg');
  assert.equal(buildVisionFrameFilename(7.9), 'vesper-frame-7.jpg');
  assert.equal(buildVisionFrameFilename(-5), 'vesper-frame-0.jpg');
  assert.equal(buildVisionFrameFilename(Number.NaN), 'vesper-frame-0.jpg');

  const staged = buildStagedImageFromVisionFrame({
    frameNumber: 12,
    dataUrl: 'data:image/jpeg;base64,QUJD',
    width: 768,
    height: 432,
  });
  assert.deepEqual(staged, {
    thumbnailDataUrl: 'data:image/jpeg;base64,QUJD',
    fullDataUrl: 'data:image/jpeg;base64,QUJD',
    width: 768,
    height: 432,
  });

  // Rejects invalid URLs (including SVG) and non-positive dimensions
  assert.equal(
    buildStagedImageFromVisionFrame({
      frameNumber: 1,
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
      width: 768,
      height: 432,
    }),
    null
  );
  assert.equal(
    buildStagedImageFromVisionFrame({
      frameNumber: 1,
      dataUrl: 'data:image/jpeg;base64,QUJD',
      width: 0,
      height: 432,
    }),
    null
  );
});

test('resolveVisionFrameContextOptions marks prior Live 1 frames as prior_call during Duplex 1 calls', () => {
  const sessionStart = 1_700_000_010_000;
  const compressionAt = 1_700_000_060_000;

  // Duplex 1 active on same persona: must NOT classify prior Live 1 frames as in_context
  const duplexOpts = resolveVisionFrameContextOptions({
    isCallActive: true,
    isDuplexMode: true,
    callPersonaId: 'p-1',
    targetPersonaId: 'p-1',
    liveContextPersonaId: null,
    sessionStartedAtMs: null,
    lastCompressionAtMs: null,
  });
  assert.deepEqual(duplexOpts, {
    isCallActive: false,
    sessionStartedAtMs: null,
    lastCompressionAtMs: null,
  });
  assert.equal(classifyVisionFrameContextState(sessionStart + 5_000, duplexOpts), 'prior_call');

  // Active Live 1 call matching target persona forwards sessionStart + compression timestamp
  const liveOpts = resolveVisionFrameContextOptions({
    isCallActive: true,
    isDuplexMode: false,
    callPersonaId: 'p-1',
    targetPersonaId: 'p-1',
    liveContextPersonaId: 'p-1',
    sessionStartedAtMs: sessionStart,
    lastCompressionAtMs: compressionAt,
  });
  assert.deepEqual(liveOpts, {
    isCallActive: true,
    sessionStartedAtMs: sessionStart,
    lastCompressionAtMs: compressionAt,
  });
  assert.equal(classifyVisionFrameContextState(sessionStart + 5_000, liveOpts), 'likely_trimmed');
  assert.equal(classifyVisionFrameContextState(compressionAt + 1_000, liveOpts), 'in_context');

  // Browsing another persona while Live 1 is active on p-1 marks p-2 frames as prior_call
  const otherOpts = resolveVisionFrameContextOptions({
    isCallActive: true,
    isDuplexMode: false,
    callPersonaId: 'p-1',
    targetPersonaId: 'p-2',
    liveContextPersonaId: 'p-1',
    sessionStartedAtMs: sessionStart,
    lastCompressionAtMs: compressionAt,
  });
  assert.equal(otherOpts.isCallActive, false);
  assert.equal(classifyVisionFrameContextState(compressionAt + 5_000, otherOpts), 'prior_call');
});
