import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionEntry } from './captions.ts';
import {
  buildTurnMetricsFingerprint,
  buildTurnMetricsRows,
  createReasoningTimerState,
  extractTurnTokenUsage,
  formatReasoningActivityDuration,
  formatTurnDurationMs,
  formatTurnEngineLabel,
  formatTurnMetricsHeader,
  formatTurnThinkingLabel,
  formatTurnTokenCount,
  hasDisplayableTurnMetrics,
  mergeTurnMetrics,
  MIN_RECORDED_THINK_TIME_MS,
  patchCaptionTurnMetricsById,
  sanitizeTurnMetrics,
  transitionReasoningTimer,
} from './turnMetrics.ts';

test('sanitizeTurnMetrics allowlists keys, clamps numbers, and returns null when empty', () => {
  assert.equal(sanitizeTurnMetrics(null), null);
  assert.equal(sanitizeTurnMetrics(undefined), null);
  assert.equal(sanitizeTurnMetrics({}), null);
  assert.equal(
    sanitizeTurnMetrics({
      engine: 'invalid',
      latencyMs: -5,
      promptTokens: Number.NaN,
      thoughtsTokens: null,
      extraSecret: 'nope',
    }),
    null
  );

  const cleaned = sanitizeTurnMetrics({
    engine: 'LIVE1',
    model: '  gemini-live-1  ',
    fallback: 'ollama',
    thinkingLevel: 'MEDIUM',
    latencyMs: 412.6,
    thinkTimeMs: 1280.2,
    promptTokens: 3200.9,
    outputTokens: 140.4,
    thoughtsTokens: 64.9,
    totalTokens: 3404.2,
    bogus: true,
  });

  assert.deepEqual(cleaned, {
    engine: 'live1',
    model: 'gemini-live-1',
    fallback: 'ollama',
    thinkingLevel: 'medium',
    latencyMs: 413,
    thinkTimeMs: 1280,
    promptTokens: 3200,
    outputTokens: 140,
    thoughtsTokens: 64,
    totalTokens: 3404,
  });
  assert.equal('bogus' in (cleaned as object), false);
});

test('mergeTurnMetrics preserves prior timing fields when late usageMetadata arrives', () => {
  const initial = {
    engine: 'live1' as const,
    model: 'gemini-live-1',
    thinkingLevel: 'high' as const,
    latencyMs: 650,
    thinkTimeMs: 1900,
  };
  const lateUsage = {
    promptTokens: 4100,
    outputTokens: 210,
    thoughtsTokens: 340,
    totalTokens: 4650,
  };
  const merged = mergeTurnMetrics(initial, lateUsage);
  assert.deepEqual(merged, {
    engine: 'live1',
    model: 'gemini-live-1',
    thinkingLevel: 'high',
    latencyMs: 650,
    thinkTimeMs: 1900,
    promptTokens: 4100,
    outputTokens: 210,
    thoughtsTokens: 340,
    totalTokens: 4650,
  });

  // Never overwrite real non-null fields with null/undefined
  const afterEmptyPatch = mergeTurnMetrics(merged, {
    latencyMs: undefined,
    thoughtsTokens: null as unknown as number,
  });
  assert.deepEqual(afterEmptyPatch, merged);
});

test('extractTurnTokenUsage handles Live vs REST schemas without fabricating totalTokens', () => {
  const liveWithFallbackOnly = extractTurnTokenUsage(
    {
      promptTokenCount: 2500,
      responseTokenCount: 120,
      thoughtsTokenCount: 45,
      totalTokenCount: 2500, // server fallback for TelemetryStrip
      reportedTotalTokenCount: null, // Google actually omitted totalTokenCount
    },
    'live'
  );
  assert.deepEqual(liveWithFallbackOnly, {
    promptTokens: 2500,
    outputTokens: 120,
    thoughtsTokens: 45,
  });

  const liveReported = extractTurnTokenUsage(
    {
      promptTokenCount: 2500,
      responseTokenCount: 120,
      thoughtsTokenCount: 0,
      reportedTotalTokenCount: 2620,
    },
    'live'
  );
  assert.deepEqual(liveReported, {
    promptTokens: 2500,
    outputTokens: 120,
    thoughtsTokens: 0,
    totalTokens: 2620,
  });

  const rest = extractTurnTokenUsage(
    {
      promptTokenCount: 1800,
      candidatesTokenCount: 240,
      thoughtsTokenCount: 90,
      totalTokenCount: 2130,
    },
    'generate_content'
  );
  assert.deepEqual(rest, {
    promptTokens: 1800,
    outputTokens: 240,
    thoughtsTokens: 90,
    totalTokens: 2130,
  });
});

test('patchCaptionTurnMetricsById targets exact model bubble and ignores user/divider rows', () => {
  const entries: CaptionEntry[] = [
    {
      id: 'u1',
      speaker: 'user',
      text: 'hi',
      timestamp: 1,
      isFinal: true,
      kind: 'message',
    },
    {
      id: 'm1',
      speaker: 'model',
      text: 'hey',
      timestamp: 2,
      isFinal: true,
      kind: 'message',
      turnMetrics: { engine: 'live1', model: 'gemini-live-1', latencyMs: 520 },
    },
    {
      id: 'sys1',
      speaker: 'system',
      text: 'Call ended',
      timestamp: 3,
      isFinal: true,
      kind: 'divider',
    },
    {
      id: 'm2',
      speaker: 'model',
      text: 'second',
      timestamp: 4,
      isFinal: true,
      kind: 'message',
    },
  ];

  // Never touches user or divider rows
  assert.equal(patchCaptionTurnMetricsById(entries, 'u1', { latencyMs: 100 }), entries);
  assert.equal(patchCaptionTurnMetricsById(entries, 'sys1', { latencyMs: 100 }), entries);
  assert.equal(patchCaptionTurnMetricsById(entries, 'missing', { latencyMs: 100 }), entries);

  // Patches exact model row m1 while leaving m2 untouched
  const patched = patchCaptionTurnMetricsById(entries, 'm1', {
    promptTokens: 1024,
    thoughtsTokens: 88,
  });
  assert.notEqual(patched, entries);
  assert.deepEqual(patched[1].turnMetrics, {
    engine: 'live1',
    model: 'gemini-live-1',
    latencyMs: 520,
    promptTokens: 1024,
    thoughtsTokens: 88,
  });
  assert.equal(patched[3].turnMetrics, undefined);

  // Idempotent: same metrics return original reference
  assert.equal(
    patchCaptionTurnMetricsById(patched, 'm1', {
      promptTokens: 1024,
      thoughtsTokens: 88,
    }),
    patched
  );
});

test('buildTurnMetricsRows hides absent fields and never fakes 0ms thinkTime on Minimal', () => {
  const minimalRows = buildTurnMetricsRows({
    engine: 'live1',
    model: 'gemini-live-1',
    thinkingLevel: 'minimal',
    latencyMs: 380,
  });
  assert.deepEqual(
    minimalRows.map((r) => [r.key, r.value]),
    [
      ['thinking', 'Minimal'],
      ['latency', '380 ms'],
    ]
  );

  const highRows = buildTurnMetricsRows({
    engine: 'live1',
    model: 'gemini-live-1',
    thinkingLevel: 'high',
    latencyMs: 1420,
    thinkTimeMs: 2850,
    thoughtsTokens: 412,
    outputTokens: 185,
    promptTokens: 12450,
    totalTokens: 13047,
  });
  assert.deepEqual(
    highRows.map((r) => [r.key, r.value, r.section]),
    [
      ['thinking', 'High', 'timing'],
      ['latency', '1.42 s', 'timing'],
      ['thinkTime', '2.85 s', 'timing'],
      ['thoughts', '412', 'tokens'],
      ['output', '185', 'tokens'],
      ['prompt', '12,450', 'tokens'],
      ['total', '13,047', 'tokens'],
    ]
  );

  const duplexRows = buildTurnMetricsRows({
    engine: 'duplex1',
    model: 'gemini-live-duplex-1',
    latencyMs: 495,
  });
  assert.deepEqual(
    duplexRows.map((r) => r.key),
    ['latency']
  );

  assert.equal(hasDisplayableTurnMetrics(null), false);
  assert.equal(hasDisplayableTurnMetrics({}), false);
  assert.equal(hasDisplayableTurnMetrics({ engine: 'duplex1', model: 'gemini-live-duplex-1' }), true);
});

test('formatting helpers and fingerprint stay crisp and deterministic', () => {
  assert.equal(formatTurnEngineLabel('live1'), 'Live 1');
  assert.equal(formatTurnEngineLabel('duplex1'), 'Duplex 1');
  assert.equal(formatTurnEngineLabel('text_dm'), 'Text DM');
  assert.equal(formatTurnEngineLabel('cameo'), 'Cameo');
  assert.equal(formatTurnThinkingLabel('minimal'), 'Minimal');
  assert.equal(formatTurnThinkingLabel('low'), 'Low');
  assert.equal(formatTurnThinkingLabel('medium'), 'Med');
  assert.equal(formatTurnThinkingLabel('high'), 'High');
  assert.equal(formatTurnThinkingLabel(null), null);
  assert.equal(formatTurnDurationMs(0), '0 ms');
  assert.equal(formatTurnDurationMs(999), '999 ms');
  assert.equal(formatTurnDurationMs(1000), '1.00 s');
  assert.equal(formatTurnDurationMs(12460), '12.5 s');
  assert.equal(formatTurnTokenCount(12450), '12,450');
  assert.equal(
    formatTurnMetricsHeader({ engine: 'text_dm', model: 'qwen3.5:9b', fallback: 'ollama' }),
    'Text DM · qwen3.5:9b · local'
  );
  assert.notEqual(
    buildTurnMetricsFingerprint({ engine: 'live1', latencyMs: 400 }),
    buildTurnMetricsFingerprint({ engine: 'live1', latencyMs: 400, thoughtsTokens: 120 })
  );
});

test('transitionReasoningTimer tracks strict IN_PROGRESS -> IDLE without cumulative filler inflation', () => {
  // Initial idle state ignores duplicate IDLE frames
  const idle0 = createReasoningTimerState();
  const dupIdle = transitionReasoningTimer(idle0, 'IDLE', 1000);
  assert.equal(dupIdle.didStart, false);
  assert.equal(dupIdle.didFinish, false);
  assert.equal(dupIdle.thinkTimeMs, null);
  assert.equal(dupIdle.next.startedAtPerfMs, null);

  // First IN_PROGRESS arms the timer
  const started = transitionReasoningTimer(idle0, 'IN_PROGRESS', 1000);
  assert.equal(started.didStart, true);
  assert.equal(started.didFinish, false);
  assert.equal(started.next.startedAtPerfMs, 1000);

  // Duplicate IN_PROGRESS frames while already reasoning never overwrite start time or re-log
  const dupInProgress = transitionReasoningTimer(started.next, 'IN_PROGRESS', 5710);
  assert.equal(dupInProgress.didStart, false);
  assert.equal(dupInProgress.didFinish, false);
  assert.equal(dupInProgress.next.startedAtPerfMs, 1000);

  // Intermediate filler turn_complete does NOT touch the timer (still armed at 1000)
  // Final IDLE resolves ONE clean duration and resets timer to null
  const finished = transitionReasoningTimer(dupInProgress.next, 'IDLE', 3400);
  assert.equal(finished.didStart, false);
  assert.equal(finished.didFinish, true);
  assert.equal(finished.rawElapsedMs, 2400);
  assert.equal(finished.thinkTimeMs, 2400);
  assert.equal(finished.next.startedAtPerfMs, null);
  assert.equal(formatReasoningActivityDuration(finished.rawElapsedMs!), '2.4s');

  // Subsequent turn starts fresh and can never accumulate to 24.6s
  const nextStart = transitionReasoningTimer(finished.next, 'IN_PROGRESS', 25_000);
  assert.equal(nextStart.didStart, true);
  assert.equal(nextStart.next.startedAtPerfMs, 25_000);
  const nextFinish = transitionReasoningTimer(nextStart.next, 'IDLE', 25_600);
  assert.equal(nextFinish.thinkTimeMs, 600);
  assert.equal(nextFinish.next.startedAtPerfMs, null);
  assert.equal(formatReasoningActivityDuration(nextFinish.rawElapsedMs!), '600ms');
});

test('transitionReasoningTimer omits sub-50ms noise and resets cleanly on cancellation', () => {
  const s0 = createReasoningTimerState();
  const s1 = transitionReasoningTimer(s0, 'IN_PROGRESS', 1000);

  // Sub-50ms IDLE still clears timer and reports didFinish, but omits thinkTimeMs
  const tiny = transitionReasoningTimer(s1.next, 'IDLE', 1000 + MIN_RECORDED_THINK_TIME_MS - 1);
  assert.equal(tiny.didFinish, true);
  assert.equal(tiny.rawElapsedMs, 49);
  assert.equal(tiny.thinkTimeMs, null);
  assert.equal(tiny.next.startedAtPerfMs, null);

  // Reset on interrupt / new user turn / teardown / staleness timeout clears state completely
  const s2 = transitionReasoningTimer(tiny.next, 'IN_PROGRESS', 5000);
  assert.equal(s2.next.startedAtPerfMs, 5000);
  const reset = createReasoningTimerState();
  const idleAfterReset = transitionReasoningTimer(reset, 'IDLE', 29_600);
  assert.equal(idleAfterReset.didFinish, false);
  assert.equal(idleAfterReset.thinkTimeMs, null);
  assert.equal(idleAfterReset.next.startedAtPerfMs, null);
});
