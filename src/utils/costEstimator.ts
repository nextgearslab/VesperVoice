export type CostTimeframe = 'today' | '7d' | '30d' | 'all';

export const ESTIMATED_PAID_VALUE_BADGE = 'Est. Paid-API Value · Free Tier $0';

/**
 * Centralized Paid-Tier reference rates used strictly for informational
 * "Est. Paid-API Value · Free Tier $0" analytics (never for billing).
 */
export const PAID_TIER_REFERENCE_RATES = {
  flashLite: {
    model: 'gemini-3.5-flash-lite',
    inputPerMillionUsd: 0.3,
    outputPerMillionUsd: 2.5,
  },
  duplex1: {
    model: 'gemini-live-duplex-1',
    audioOnlyPerMinuteUsd: 0.09,
    withVisionPerMinuteUsd: 0.105,
  },
  live1: {
    models: ['gemini-live-1', 'gemini-4-live'] as const,
    /** Audio input: ~32 tokens/sec (1,920 tok/min) @ $3.00 / 1M */
    audioInputTokensPerMinute: 1920,
    audioInputPerMillionUsd: 3.0,
    /** Audio output: ~35% AI speech duty cycle (672 tok/min) + per-turn bursts @ $12.00 / 1M */
    audioOutputTokensPerMinute: 672,
    audioOutputTokensPerAiTurn: 96,
    audioOutputPerMillionUsd: 12.0,
    /**
     * Compressed rolling text context (14k trigger / 8k target -> ~6k avg tokens per AI turn)
     * with ~75% implicit context caching discount:
     * 0.25 * $0.50 + 0.75 * $0.125 = $0.21875 / 1M effective text input tokens.
     */
    contextTokensPerAiTurn: 6000,
    userTurnTextTokens: 80,
    uncachedTextInputPerMillionUsd: 0.5,
    cachedTextInputPerMillionUsd: 0.125,
    contextCacheHitRatio: 0.75,
    /** Vision / images: ~258 tokens/frame @ $3.00 / 1M media input tokens */
    tokensPerImageFrame: 258,
    /** Live 1 Watch Screen / Camera sends 1 frame / 8s (7.5 frames/min) with 50% session duty factor */
    watchFramesPerMinute: 7.5,
    watchSessionDutyFactor: 0.5,
    mediaInputPerMillionUsd: 3.0,
  },
} as const;

export interface ModelTokenUsageRow {
  model: string;
  operation: string;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface FlashLiteUsageStats {
  model: string;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  memoryRuns?: number;
  textChatRuns?: number;
  arcRuns?: number;
  memoryTokens?: number;
  textChatTokens?: number;
  arcTokens?: number;
  textChatInputTokens?: number;
  textChatOutputTokens?: number;
  byModel?: ModelTokenUsageRow[];
}

export interface TokenEventLogEntry {
  model?: string | null;
  operation?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
}

export interface AggregatedFlashLiteEvents extends FlashLiteUsageStats {
  flashLiteCost: number;
}

export interface Live1CostEstimateInput {
  durationSeconds?: number;
  visionDurationSeconds?: number;
  userTurns?: number;
  aiTurns?: number;
  imagesSent?: number;
}

export interface Duplex1CostEstimateInput {
  audioOnlySeconds?: number;
  visionSeconds?: number;
}

export interface PaidApiCostEstimateInput {
  timeframe?: CostTimeframe;
  observedSpanDays?: number;
  flashLiteInputTokens?: number;
  flashLiteOutputTokens?: number;
  /** Optional exact per-model USD sum overriding flat Flash-Lite rate calculation. */
  textModelCostOverride?: number;
  live1DurationSeconds?: number;
  live1VisionDurationSeconds?: number;
  live1UserTurns?: number;
  live1AiTurns?: number;
  live1ImagesSent?: number;
  duplex1AudioOnlySeconds?: number;
  duplex1VisionSeconds?: number;
}

export interface PaidApiCostBreakdown {
  live1Cost: number;
  duplex1Cost: number;
  flashLiteCost: number;
  totalEstimatedCost: number;
  dailyAverageCost: number;
  projectedMonthlyCost: number;
  windowDays: number;
}

function clampNonNegative(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num;
}

function roundUsd(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * 1_000_000) / 1_000_000;
}

export const TEXT_MODEL_REFERENCE_RATES: Record<
  string,
  { inputPerMillionUsd: number; outputPerMillionUsd: number }
> = {
  'gemini-4-hydrogen': { inputPerMillionUsd: 0.5, outputPerMillionUsd: 3.0 },
  'gemini-3.8-flash': { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  'gemini-3.6-flash': { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  'gemini-3.5-flash-lite': { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  'gemini-3.1-flash-lite': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4 },
};

/**
 * Exact billed math for gemini-3.5-flash-lite from logged token counts
 * ($0.30 / 1M input, $2.50 / 1M output).
 */
export function calculateFlashLiteCost(inputTokens: number, outputTokens: number): number {
  const safeIn = clampNonNegative(inputTokens);
  const safeOut = clampNonNegative(outputTokens);
  if (safeIn === 0 && safeOut === 0) return 0;

  const inputUsd = (safeIn / 1_000_000) * PAID_TIER_REFERENCE_RATES.flashLite.inputPerMillionUsd;
  const outputUsd = (safeOut / 1_000_000) * PAID_TIER_REFERENCE_RATES.flashLite.outputPerMillionUsd;
  return roundUsd(inputUsd + outputUsd);
}

/**
 * Reference Paid-Tier cost estimator for any logged Text DM or consolidation model.
 * Local Ollama fallback models always return $0.
 */
export function calculateTextModelCost(
  model: string | null | undefined,
  inputTokens: number,
  outputTokens: number
): number {
  const normalized = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (normalized && !normalized.startsWith('gemini-')) {
    return 0;
  }
  const safeIn = clampNonNegative(inputTokens);
  const safeOut = clampNonNegative(outputTokens);
  if (safeIn === 0 && safeOut === 0) return 0;

  const rate =
    (normalized ? TEXT_MODEL_REFERENCE_RATES[normalized] : undefined) ??
    PAID_TIER_REFERENCE_RATES.flashLite;
  const inputUsd = (safeIn / 1_000_000) * rate.inputPerMillionUsd;
  const outputUsd = (safeOut / 1_000_000) * rate.outputPerMillionUsd;
  return roundUsd(inputUsd + outputUsd);
}

/**
 * Transparent estimate for gemini-live-1 / gemini-4-live from tracked duration,
 * You / AI turns, 14k/8k compression + caching baseline, and vision/image activity.
 */
export function estimateLive1Cost(input: Live1CostEstimateInput): number {
  const durationSeconds = clampNonNegative(input.durationSeconds);
  const visionDurationSeconds = Math.min(
    durationSeconds > 0 ? durationSeconds : Number.MAX_SAFE_INTEGER,
    clampNonNegative(input.visionDurationSeconds)
  );
  const userTurns = clampNonNegative(input.userTurns);
  const aiTurns = clampNonNegative(input.aiTurns);
  const imagesSent = clampNonNegative(input.imagesSent);

  if (
    durationSeconds === 0 &&
    visionDurationSeconds === 0 &&
    userTurns === 0 &&
    aiTurns === 0 &&
    imagesSent === 0
  ) {
    return 0;
  }

  const r = PAID_TIER_REFERENCE_RATES.live1;
  const durationMinutes = durationSeconds / 60;
  const visionMinutes = visionDurationSeconds / 60;

  const audioInputTokens = durationMinutes * r.audioInputTokensPerMinute;
  const audioInputUsd = (audioInputTokens / 1_000_000) * r.audioInputPerMillionUsd;

  const audioOutputTokens =
    durationMinutes * r.audioOutputTokensPerMinute + aiTurns * r.audioOutputTokensPerAiTurn;
  const audioOutputUsd = (audioOutputTokens / 1_000_000) * r.audioOutputPerMillionUsd;

  const effectiveTextInputPerMillionUsd =
    (1 - r.contextCacheHitRatio) * r.uncachedTextInputPerMillionUsd +
    r.contextCacheHitRatio * r.cachedTextInputPerMillionUsd;
  const contextTokens = aiTurns * r.contextTokensPerAiTurn + userTurns * r.userTurnTextTokens;
  const contextInputUsd = (contextTokens / 1_000_000) * effectiveTextInputPerMillionUsd;

  const watchFrameCount = visionMinutes * r.watchSessionDutyFactor * r.watchFramesPerMinute;
  const mediaTokens = (imagesSent + watchFrameCount) * r.tokensPerImageFrame;
  const mediaInputUsd = (mediaTokens / 1_000_000) * r.mediaInputPerMillionUsd;

  return roundUsd(audioInputUsd + audioOutputUsd + contextInputUsd + mediaInputUsd);
}

/**
 * Duration-based Paid-Tier estimate for gemini-live-duplex-1:
 * $0.09/min audio-only, $0.105/min when screenWatchUsed || cameraUsed.
 */
export function estimateDuplex1Cost(input: Duplex1CostEstimateInput): number {
  const audioOnlySeconds = clampNonNegative(input.audioOnlySeconds);
  const visionSeconds = clampNonNegative(input.visionSeconds);
  if (audioOnlySeconds === 0 && visionSeconds === 0) return 0;

  const r = PAID_TIER_REFERENCE_RATES.duplex1;
  const audioOnlyUsd = (audioOnlySeconds / 60) * r.audioOnlyPerMinuteUsd;
  const visionUsd = (visionSeconds / 60) * r.withVisionPerMinuteUsd;
  return roundUsd(audioOnlyUsd + visionUsd);
}

export function resolveProjectionWindowDays(
  timeframe: CostTimeframe = 'all',
  observedSpanDays?: number
): number {
  if (timeframe === 'today') return 1;
  if (timeframe === '7d') return 7;
  if (timeframe === '30d') return 30;
  const span = Math.floor(Number(observedSpanDays) || 1);
  return Math.max(1, span);
}

/**
 * Computes full per-component Paid-API reference breakdown, daily pace, and projected 30-day pace.
 */
export function estimatePaidApiCost(input: PaidApiCostEstimateInput): PaidApiCostBreakdown {
  const live1Cost = estimateLive1Cost({
    durationSeconds: input.live1DurationSeconds,
    visionDurationSeconds: input.live1VisionDurationSeconds,
    userTurns: input.live1UserTurns,
    aiTurns: input.live1AiTurns,
    imagesSent: input.live1ImagesSent,
  });

  const duplex1Cost = estimateDuplex1Cost({
    audioOnlySeconds: input.duplex1AudioOnlySeconds,
    visionSeconds: input.duplex1VisionSeconds,
  });

  const flashLiteCost =
    typeof input.textModelCostOverride === 'number' &&
    Number.isFinite(input.textModelCostOverride) &&
    input.textModelCostOverride >= 0
      ? roundUsd(input.textModelCostOverride)
      : calculateFlashLiteCost(
          input.flashLiteInputTokens ?? 0,
          input.flashLiteOutputTokens ?? 0
        );

  const totalEstimatedCost = roundUsd(live1Cost + duplex1Cost + flashLiteCost);
  const windowDays = resolveProjectionWindowDays(input.timeframe ?? 'all', input.observedSpanDays);
  const dailyAverageCost = totalEstimatedCost > 0 ? roundUsd(totalEstimatedCost / windowDays) : 0;
  const projectedMonthlyCost =
    dailyAverageCost > 0 ? roundUsd(dailyAverageCost * 30) : 0;

  return {
    live1Cost,
    duplex1Cost,
    flashLiteCost,
    totalEstimatedCost,
    dailyAverageCost,
    projectedMonthlyCost,
    windowDays,
  };
}

/**
 * Aggregates raw `ai_token_events` rows (spanning memory consolidations and `text_chat`
 * off-call DM replies) into exact totals, operation splits, and exact Paid-Tier reference USD.
 */
export function aggregateFlashLiteTokenEvents(
  events: readonly TokenEventLogEntry[],
  model: string = PAID_TIER_REFERENCE_RATES.flashLite.model
): AggregatedFlashLiteEvents {
  let runs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let memoryRuns = 0;
  let textChatRuns = 0;
  let arcRuns = 0;
  let memoryTokens = 0;
  let textChatTokens = 0;
  let arcTokens = 0;
  let textChatInputTokens = 0;
  let textChatOutputTokens = 0;

  if (Array.isArray(events)) {
    for (const evt of events) {
      if (!evt || typeof evt !== 'object') continue;
      const inTok = Math.floor(clampNonNegative(evt.inputTokens));
      const outTok = Math.floor(clampNonNegative(evt.outputTokens));
      const totTok = Math.max(inTok + outTok, Math.floor(clampNonNegative(evt.totalTokens)));
      const op = typeof evt.operation === 'string' ? evt.operation.trim().toLowerCase() : '';

      runs += 1;
      inputTokens += inTok;
      outputTokens += outTok;
      totalTokens += totTok;

      if (op === 'text_chat') {
        textChatRuns += 1;
        textChatTokens += totTok;
        textChatInputTokens += inTok;
        textChatOutputTokens += outTok;
      } else if (op === 'today_arc') {
        arcRuns += 1;
        arcTokens += totTok;
      } else if (op !== 'audio_transcribe') {
        memoryRuns += 1;
        memoryTokens += totTok;
      }
    }
  }

  return {
    model,
    runs,
    inputTokens,
    outputTokens,
    totalTokens,
    memoryRuns,
    textChatRuns,
    arcRuns,
    memoryTokens,
    textChatTokens,
    arcTokens,
    textChatInputTokens,
    textChatOutputTokens,
    flashLiteCost: calculateFlashLiteCost(inputTokens, outputTokens),
  };
}

/**
 * Aggregates grouped `(model, operation)` `ai_token_events` rows using exact
 * per-model reference rates via `calculateTextModelCost()` (local Ollama models = $0).
 */
export function aggregateTokenEventsByModel(
  rows: readonly {
    model?: string | null;
    operation?: string | null;
    runs?: number | string | null;
    inputTokens?: number | string | null;
    outputTokens?: number | string | null;
    totalTokens?: number | string | null;
  }[]
): { byModel: ModelTokenUsageRow[]; totalCostUsd: number } {
  const buckets = new Map<
    string,
    {
      model: string;
      operation: string;
      runs: number;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  >();

  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const model =
        typeof row.model === 'string' && row.model.trim()
          ? row.model.trim().toLowerCase()
          : PAID_TIER_REFERENCE_RATES.flashLite.model;
      const operation =
        typeof row.operation === 'string' && row.operation.trim()
          ? row.operation.trim().toLowerCase()
          : 'memory';
      const key = `${model}::${operation}`;
      const runs = Math.max(0, Math.floor(clampNonNegative(row.runs)));
      const inTok = Math.floor(clampNonNegative(row.inputTokens));
      const outTok = Math.floor(clampNonNegative(row.outputTokens));
      const totTok = Math.max(inTok + outTok, Math.floor(clampNonNegative(row.totalTokens)));

      const prev = buckets.get(key);
      if (prev) {
        prev.runs += runs;
        prev.inputTokens += inTok;
        prev.outputTokens += outTok;
        prev.totalTokens += totTok;
      } else {
        buckets.set(key, {
          model,
          operation,
          runs,
          inputTokens: inTok,
          outputTokens: outTok,
          totalTokens: totTok,
        });
      }
    }
  }

  let totalCostUsd = 0;
  const byModel: ModelTokenUsageRow[] = Array.from(buckets.values()).map((bucket) => {
    const costUsd = calculateTextModelCost(bucket.model, bucket.inputTokens, bucket.outputTokens);
    totalCostUsd += costUsd;
    return {
      ...bucket,
      costUsd,
    };
  });

  byModel.sort((a, b) => {
    if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
    if (b.runs !== a.runs) return b.runs - a.runs;
    const modelCmp = a.model.localeCompare(b.model);
    return modelCmp !== 0 ? modelCmp : a.operation.localeCompare(b.operation);
  });

  return {
    byModel,
    totalCostUsd: roundUsd(totalCostUsd),
  };
}

/**
 * Formats USD amounts cleanly: "$0.00" for zero, 4 decimals (e.g. "$0.0014") for sub-cent
 * exact Flash-Lite values so small real token costs never look zeroed out, and "$X.XX" otherwise.
 */
export function formatUsd(amount: number): string {
  const safe = clampNonNegative(amount);
  if (safe === 0) return '$0.00';
  if (safe < 0.01) {
    return `$${safe.toFixed(4)}`;
  }
  return `$${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Formats token counts compactly (e.g. "842", "12.4K", "1.25M").
 */
export function formatCompactTokens(tokens: number): string {
  const safe = Math.floor(clampNonNegative(tokens));
  if (safe < 1_000) return safe.toLocaleString('en-US');
  if (safe < 1_000_000) {
    const k = safe / 1_000;
    return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}K`;
  }
  const m = safe / 1_000_000;
  return `${m >= 100 ? Math.round(m) : Math.round(m * 100) / 100}M`;
}
