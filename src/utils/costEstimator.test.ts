import assert from 'node:assert/strict';
import test from 'node:test';
import { extractGeminiUsageMetadata } from '../server/memoryEngine.ts';
import {
  aggregateFlashLiteTokenEvents,
  aggregateTokenEventsByModel,
  calculateFlashLiteCost,
  ESTIMATED_PAID_VALUE_BADGE,
  estimateDuplex1Cost,
  estimateLive1Cost,
  estimatePaidApiCost,
  formatCompactTokens,
  formatUsd,
  PAID_TIER_REFERENCE_RATES,
  resolveProjectionWindowDays,
} from './costEstimator.ts';

test('calculateFlashLiteCost applies exact $0.30/1M input and $2.50/1M output reference rates', () => {
  assert.equal(ESTIMATED_PAID_VALUE_BADGE, 'Est. Paid-API Value · Free Tier $0');
  assert.equal(PAID_TIER_REFERENCE_RATES.flashLite.inputPerMillionUsd, 0.3);
  assert.equal(PAID_TIER_REFERENCE_RATES.flashLite.outputPerMillionUsd, 2.5);

  // 1M input + 1M output = $0.30 + $2.50 = $2.80
  assert.equal(calculateFlashLiteCost(1_000_000, 1_000_000), 2.8);

  // Typical consolidation run: 2,000 input + 400 output
  // = (2000/1e6)*0.30 + (400/1e6)*2.50 = 0.0006 + 0.001 = $0.0016
  assert.equal(calculateFlashLiteCost(2_000, 400), 0.0016);

  // Zero and negative inputs safely clamp to 0
  assert.equal(calculateFlashLiteCost(0, 0), 0);
  assert.equal(calculateFlashLiteCost(-500, Number.NaN), 0);
});

test('extractGeminiUsageMetadata normalizes prompt, candidates, thoughts, and total token counts', () => {
  const standard = extractGeminiUsageMetadata({
    promptTokenCount: 1850,
    candidatesTokenCount: 320,
    totalTokenCount: 2170,
  });
  assert.deepEqual(standard, {
    inputTokens: 1850,
    outputTokens: 320,
    totalTokens: 2170,
  });

  // Thoughts tokens are rolled into billed outputTokens cleanly
  const withThoughts = extractGeminiUsageMetadata({
    promptTokenCount: 1000,
    candidatesTokenCount: 250,
    thoughtsTokenCount: 150,
    totalTokenCount: 1400,
  });
  assert.deepEqual(withThoughts, {
    inputTokens: 1000,
    outputTokens: 400,
    totalTokens: 1400,
  });

  // Missing or malformed metadata returns safe zeros
  assert.deepEqual(extractGeminiUsageMetadata(undefined), {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  });
  assert.deepEqual(extractGeminiUsageMetadata({ promptTokenCount: -10 }), {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  });
});

test('estimateDuplex1Cost distinguishes audio-only ($0.09/min) and vision-active ($0.105/min) durations', () => {
  // 10 min audio-only = $0.90
  assert.equal(estimateDuplex1Cost({ audioOnlySeconds: 600, visionSeconds: 0 }), 0.9);

  // 10 min with screen/camera active = $1.05
  assert.equal(estimateDuplex1Cost({ audioOnlySeconds: 0, visionSeconds: 600 }), 1.05);

  // Mixed: 10 min audio-only ($0.90) + 20 min vision ($2.10) = $3.00
  assert.equal(estimateDuplex1Cost({ audioOnlySeconds: 600, visionSeconds: 1200 }), 3);

  // Zero / negative safely returns 0
  assert.equal(estimateDuplex1Cost({ audioOnlySeconds: -60, visionSeconds: 0 }), 0);
});

test('estimateLive1Cost scales transparently with duration, You/AI turns, caching baseline, and vision/images', () => {
  assert.equal(estimateLive1Cost({}), 0);

  // 10 minutes pure duration baseline (no turns/vision)
  // Audio in: 10 * 1920 / 1e6 * 3.00 = $0.0576
  // Audio out: 10 * 672 / 1e6 * 12.00 = $0.08064
  // Total = $0.13824
  const durationOnly = estimateLive1Cost({ durationSeconds: 600 });
  assert.equal(durationOnly, 0.13824);

  // Adding You/AI turns increases cost via compressed/cached context + AI speech burst
  const withTurns = estimateLive1Cost({
    durationSeconds: 600,
    userTurns: 25,
    aiTurns: 25,
  });
  assert.ok(withTurns > durationOnly);

  // Adding pasted images & Live 1 Watch/Camera vision duration increases cost further
  const withVision = estimateLive1Cost({
    durationSeconds: 600,
    visionDurationSeconds: 600,
    userTurns: 25,
    aiTurns: 25,
    imagesSent: 10,
  });
  assert.ok(withVision > withTurns);

  // Heavy 6h 36m (396 min) Live 1 day with 825 user / 824 AI turns, 17 images, 3h vision lands in realistic ~$7-$9 range
  const heavyDay = estimateLive1Cost({
    durationSeconds: 396 * 60,
    visionDurationSeconds: 180 * 60,
    userTurns: 825,
    aiTurns: 824,
    imagesSent: 17,
  });
  assert.ok(heavyDay >= 6 && heavyDay <= 10, `Expected realistic Live 1 heavy-day estimate, got $${heavyDay}`);
});

test('estimatePaidApiCost computes per-component breakdown and timeframe projections (today, 7d, 30d, all)', () => {
  assert.equal(resolveProjectionWindowDays('today', 45), 1);
  assert.equal(resolveProjectionWindowDays('7d', 45), 7);
  assert.equal(resolveProjectionWindowDays('30d', 45), 30);
  assert.equal(resolveProjectionWindowDays('all', 15), 15);
  assert.equal(resolveProjectionWindowDays('all', 0), 1);

  // Today (1-day basis): projectedMonthlyCost === totalEstimatedCost * 30
  const todayEst = estimatePaidApiCost({
    timeframe: 'today',
    live1DurationSeconds: 600, // $0.13824
    duplex1AudioOnlySeconds: 600, // $0.90
    duplex1VisionSeconds: 600, // $1.05
    flashLiteInputTokens: 1_000_000, // $0.30
    flashLiteOutputTokens: 100_000, // $0.25
  });
  assert.equal(todayEst.live1Cost, 0.13824);
  assert.equal(todayEst.duplex1Cost, 1.95);
  assert.equal(todayEst.flashLiteCost, 0.55);
  assert.equal(todayEst.totalEstimatedCost, 2.63824);
  assert.equal(todayEst.windowDays, 1);
  assert.equal(todayEst.dailyAverageCost, 2.63824);
  assert.equal(todayEst.projectedMonthlyCost, 79.1472);

  // 7D basis: dailyAverage = total / 7, projectedMonthly = dailyAverage * 30
  const weekEst = estimatePaidApiCost({
    timeframe: '7d',
    duplex1AudioOnlySeconds: 7 * 600, // 7 * $0.90 = $6.30 -> $0.90/day -> $27.00/mo
  });
  assert.equal(weekEst.totalEstimatedCost, 6.3);
  assert.equal(weekEst.windowDays, 7);
  assert.equal(weekEst.dailyAverageCost, 0.9);
  assert.equal(weekEst.projectedMonthlyCost, 27);

  // 30D basis: projectedMonthly === totalEstimatedCost
  const monthEst = estimatePaidApiCost({
    timeframe: '30d',
    duplex1AudioOnlySeconds: 30 * 600, // $27.00
  });
  assert.equal(monthEst.windowDays, 30);
  assert.equal(monthEst.dailyAverageCost, 0.9);
  assert.equal(monthEst.projectedMonthlyCost, 27);

  // All-Time with 10 observed days: dailyAverage = total / 10, projectedMonthly = total * 3
  const allEst = estimatePaidApiCost({
    timeframe: 'all',
    observedSpanDays: 10,
    duplex1AudioOnlySeconds: 10 * 600, // $9.00 -> $0.90/day -> $27.00/mo
  });
  assert.equal(allEst.windowDays, 10);
  assert.equal(allEst.dailyAverageCost, 0.9);
  assert.equal(allEst.projectedMonthlyCost, 27);
});

test('formatUsd and formatCompactTokens format exact sub-cent costs, dollars, and token counts cleanly', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(-1), '$0.00');
  assert.equal(formatUsd(0.0016), '$0.0016');
  assert.equal(formatUsd(0.0099), '$0.0099');
  assert.equal(formatUsd(0.01), '$0.01');
  assert.equal(formatUsd(8.034), '$8.03');
  assert.equal(formatUsd(1234.5), '$1,234.50');

  assert.equal(formatCompactTokens(0), '0');
  assert.equal(formatCompactTokens(842), '842');
  assert.equal(formatCompactTokens(12_450), '12.5K');
  assert.equal(formatCompactTokens(450_000), '450K');
  assert.equal(formatCompactTokens(1_250_000), '1.25M');
});

test('aggregateTokenEventsByModel bills each (model, operation) at exact reference rates and zero-prices Ollama', () => {
  const result = aggregateTokenEventsByModel([
    // 1M in + 1M out on gemini-4-hydrogen ($0.50 + $3.00 = $3.50)
    {
      model: 'gemini-4-hydrogen',
      operation: 'text_chat',
      runs: 10,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      totalTokens: 2_000_000,
    },
    // 1M in + 1M out on gemini-3.1-flash-lite ($0.10 + $0.40 = $0.50)
    {
      model: 'gemini-3.1-flash-lite',
      operation: 'text_chat',
      runs: 20,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      totalTokens: 2_000_000,
    },
    // 200k in + 40k out on gemini-3.5-flash-lite memory ($0.06 + $0.10 = $0.16)
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'memory_auto',
      runs: 5,
      inputTokens: 200_000,
      outputTokens: 40_000,
      totalTokens: 240_000,
    },
    // Local Ollama fallback is always $0
    {
      model: 'qwen3.5:9b',
      operation: 'text_chat',
      runs: 3,
      inputTokens: 50_000,
      outputTokens: 10_000,
      totalTokens: 60_000,
    },
  ]);

  assert.equal(result.byModel.length, 4);
  assert.equal(result.totalCostUsd, 4.16);
  const ollamaRow = result.byModel.find((r) => r.model === 'qwen3.5:9b');
  assert.equal(ollamaRow?.costUsd, 0);

  // estimatePaidApiCost respects textModelCostOverride when provided
  const overridden = estimatePaidApiCost({
    timeframe: 'today',
    flashLiteInputTokens: 2_250_000,
    flashLiteOutputTokens: 2_050_000,
    textModelCostOverride: result.totalCostUsd,
  });
  assert.equal(overridden.flashLiteCost, 4.16);
  assert.equal(overridden.totalEstimatedCost, 4.16);
});

test('aggregateFlashLiteTokenEvents counts audio_transcribe in totals without inflating memory counts', () => {
  const aggregated = aggregateFlashLiteTokenEvents([
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'memory_auto',
      inputTokens: 1_000,
      outputTokens: 200,
      totalTokens: 1_200,
    },
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'text_chat',
      inputTokens: 500,
      outputTokens: 100,
      totalTokens: 600,
    },
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'audio_transcribe',
      inputTokens: 2_000,
      outputTokens: 40,
      totalTokens: 2_040,
    },
  ]);

  assert.equal(aggregated.runs, 3);
  assert.equal(aggregated.inputTokens, 3_500);
  assert.equal(aggregated.outputTokens, 340);
  assert.equal(aggregated.totalTokens, 3_840);
  assert.equal(aggregated.memoryRuns, 1);
  assert.equal(aggregated.memoryTokens, 1_200);
  assert.equal(aggregated.textChatRuns, 1);
  assert.equal(aggregated.textChatTokens, 600);
  assert.ok(aggregated.flashLiteCost > 0);
});

test('aggregateFlashLiteTokenEvents tracks today_arc separately without inflating memoryRuns or skewing cost', () => {
  const aggregated = aggregateFlashLiteTokenEvents([
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'memory_auto',
      inputTokens: 1_000,
      outputTokens: 200,
      totalTokens: 1_200,
    },
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'today_arc',
      inputTokens: 2_000,
      outputTokens: 150,
      totalTokens: 2_150,
    },
    {
      model: 'gemini-3.5-flash-lite',
      operation: 'text_chat',
      inputTokens: 500,
      outputTokens: 100,
      totalTokens: 600,
    },
  ]);

  assert.equal(aggregated.runs, 3);
  assert.equal(aggregated.inputTokens, 3_500);
  assert.equal(aggregated.outputTokens, 450);
  assert.equal(aggregated.totalTokens, 3_950);
  assert.equal(aggregated.memoryRuns, 1);
  assert.equal(aggregated.memoryTokens, 1_200);
  assert.equal(aggregated.arcRuns, 1);
  assert.equal(aggregated.arcTokens, 2_150);
  assert.equal(aggregated.textChatRuns, 1);
  assert.equal(aggregated.textChatTokens, 600);
  assert.equal(aggregated.flashLiteCost, calculateFlashLiteCost(3_500, 450));
});
