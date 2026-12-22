import type { CaptionEntry } from './captions.ts';
import { isDividerEntry } from './captions.ts';

export type TurnMetricsEngine = 'live1' | 'duplex1' | 'text_dm' | 'cameo';
export type TurnMetricsThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface TurnMetrics {
  engine?: TurnMetricsEngine;
  model?: string;
  fallback?: 'ollama';
  thinkingLevel?: TurnMetricsThinkingLevel;
  latencyMs?: number;
  thinkTimeMs?: number;
  promptTokens?: number;
  outputTokens?: number;
  thoughtsTokens?: number;
  totalTokens?: number;
}

export interface TurnTokenUsageFields {
  promptTokens?: number;
  outputTokens?: number;
  thoughtsTokens?: number;
  totalTokens?: number;
}

export interface TurnMetricsRow {
  key: 'thinking' | 'latency' | 'thinkTime' | 'thoughts' | 'output' | 'prompt' | 'total';
  section: 'timing' | 'tokens';
  label: string;
  value: string;
  tone?: 'default' | 'indigo' | 'amber';
}

const VALID_ENGINES = new Set<TurnMetricsEngine>(['live1', 'duplex1', 'text_dm', 'cameo']);
const VALID_THINKING_LEVELS = new Set<TurnMetricsThinkingLevel>([
  'minimal',
  'low',
  'medium',
  'high',
]);

const MAX_MODEL_CHARS = 120;
const MAX_DURATION_MS = 10 * 60 * 1000; // 10m sanity cap
const MAX_TOKEN_COUNT = 50_000_000;
export const MIN_RECORDED_THINK_TIME_MS = 50;

export interface ReasoningTimerState {
  startedAtPerfMs: number | null;
}

export interface ReasoningTimerTransitionResult {
  next: ReasoningTimerState;
  didStart: boolean;
  didFinish: boolean;
  rawElapsedMs: number | null;
  thinkTimeMs: number | null;
}

export function createReasoningTimerState(): ReasoningTimerState {
  return { startedAtPerfMs: null };
}

/**
 * Strict `IN_PROGRESS -> IDLE` transition helper for Talker+Thinker background reasoning.
 * - Arms `startedAtPerfMs` ONLY on the transition from not-reasoning -> `IN_PROGRESS`
 *   (duplicate `IN_PROGRESS` frames never overwrite the start timestamp).
 * - Finalizes `thinkTimeMs` ONLY when `IDLE` arrives, unconditionally clearing
 *   `startedAtPerfMs` back to `null` so elapsed time can never carry over or accumulate.
 * - Omits sub-50ms noise (`thinkTimeMs = null` when `rawElapsedMs < minThinkTimeMs`).
 */
export function transitionReasoningTimer(
  current: ReasoningTimerState,
  event: 'IN_PROGRESS' | 'IDLE',
  nowPerfMs: number,
  options?: { minThinkTimeMs?: number }
): ReasoningTimerTransitionResult {
  const minMs = options?.minThinkTimeMs ?? MIN_RECORDED_THINK_TIME_MS;

  if (event === 'IN_PROGRESS') {
    if (current.startedAtPerfMs !== null) {
      return {
        next: current,
        didStart: false,
        didFinish: false,
        rawElapsedMs: null,
        thinkTimeMs: null,
      };
    }
    return {
      next: { startedAtPerfMs: nowPerfMs },
      didStart: true,
      didFinish: false,
      rawElapsedMs: null,
      thinkTimeMs: null,
    };
  }

  if (current.startedAtPerfMs === null) {
    return {
      next: current,
      didStart: false,
      didFinish: false,
      rawElapsedMs: null,
      thinkTimeMs: null,
    };
  }

  const rawElapsedMs = Math.max(0, Math.round(nowPerfMs - current.startedAtPerfMs));
  const thinkTimeMs = rawElapsedMs >= minMs ? Math.min(MAX_DURATION_MS, rawElapsedMs) : null;

  return {
    next: { startedAtPerfMs: null },
    didStart: false,
    didFinish: true,
    rawElapsedMs,
    thinkTimeMs,
  };
}

/**
 * Formats the concise Live Activity Log duration suffix for an `IDLE` finish event
 * (e.g. `2.4s`, `12.5s`, `420ms`).
 */
export function formatReasoningActivityDuration(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) {
    return `${safe}ms`;
  }
  return `${(safe / 1000).toFixed(1)}s`;
}

function toNonNegInt(value: unknown, max: number): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.min(max, Math.floor(num));
}

function toPositiveOrZeroDurationMs(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  if (typeof value === 'boolean') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.min(MAX_DURATION_MS, Math.round(num));
}

/**
 * Strictly validates and normalizes a `TurnMetrics` object using an explicit allowlist.
 * Omits all `null`, `undefined`, and invalid fields so Postgres never stores fake zeros
 * or empty noise. Returns `null` when no meaningful fields remain.
 */
export function sanitizeTurnMetrics(raw: unknown): TurnMetrics | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const out: TurnMetrics = {};

  if (typeof obj.engine === 'string') {
    const engine = obj.engine.trim().toLowerCase() as TurnMetricsEngine;
    if (VALID_ENGINES.has(engine)) {
      out.engine = engine;
    }
  }

  if (typeof obj.model === 'string') {
    const model = obj.model.trim().slice(0, MAX_MODEL_CHARS);
    if (model) {
      out.model = model;
    }
  }

  if (obj.fallback === 'ollama') {
    out.fallback = 'ollama';
  }

  if (typeof obj.thinkingLevel === 'string') {
    const level = obj.thinkingLevel.trim().toLowerCase() as TurnMetricsThinkingLevel;
    if (VALID_THINKING_LEVELS.has(level)) {
      out.thinkingLevel = level;
    }
  }

  const latencyMs = toPositiveOrZeroDurationMs(obj.latencyMs);
  if (latencyMs !== undefined) out.latencyMs = latencyMs;

  const thinkTimeMs = toPositiveOrZeroDurationMs(obj.thinkTimeMs);
  if (thinkTimeMs !== undefined) out.thinkTimeMs = thinkTimeMs;

  const promptTokens = toNonNegInt(obj.promptTokens, MAX_TOKEN_COUNT);
  if (promptTokens !== undefined) out.promptTokens = promptTokens;

  const outputTokens = toNonNegInt(obj.outputTokens, MAX_TOKEN_COUNT);
  if (outputTokens !== undefined) out.outputTokens = outputTokens;

  const thoughtsTokens = toNonNegInt(obj.thoughtsTokens, MAX_TOKEN_COUNT);
  if (thoughtsTokens !== undefined) out.thoughtsTokens = thoughtsTokens;

  const totalTokens = toNonNegInt(obj.totalTokens, MAX_TOKEN_COUNT);
  if (totalTokens !== undefined) out.totalTokens = totalTokens;

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Omission-safe merge: preserves real populated fields from `base` and layers only
 * valid populated fields from `patch`. Never overwrites an existing value with `null`/`undefined`.
 */
export function mergeTurnMetrics(
  base: TurnMetrics | null | undefined,
  patch: TurnMetrics | null | undefined
): TurnMetrics | null {
  const cleanBase = sanitizeTurnMetrics(base);
  const cleanPatch = sanitizeTurnMetrics(patch);
  if (!cleanBase) return cleanPatch;
  if (!cleanPatch) return cleanBase;
  return {
    ...cleanBase,
    ...cleanPatch,
  };
}

/**
 * Extracts honest per-turn token counts from either:
 * - `'live'`: Gemini Live API `usageMetadata` or WS `usage` frame
 *   (`promptTokenCount`, `responseTokenCount`, `thoughtsTokenCount`, `reportedTotalTokenCount`)
 * - `'generate_content'`: Gemini REST `response.usageMetadata`
 *   (`promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`)
 *
 * Never fabricates `totalTokens` from `promptTokens` if Google omitted `totalTokenCount`.
 */
export function extractTurnTokenUsage(
  raw: unknown,
  variant: 'live' | 'generate_content'
): TurnTokenUsageFields {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const meta = raw as Record<string, unknown>;
  const out: TurnTokenUsageFields = {};

  const promptTokens = toNonNegInt(meta.promptTokenCount, MAX_TOKEN_COUNT);
  if (promptTokens !== undefined) out.promptTokens = promptTokens;

  const rawOutput =
    variant === 'live' ? meta.responseTokenCount : meta.candidatesTokenCount;
  const outputTokens = toNonNegInt(rawOutput, MAX_TOKEN_COUNT);
  if (outputTokens !== undefined) out.outputTokens = outputTokens;

  const thoughtsTokens = toNonNegInt(meta.thoughtsTokenCount, MAX_TOKEN_COUNT);
  if (thoughtsTokens !== undefined) out.thoughtsTokens = thoughtsTokens;

  // For Live WS frames, prefer strictly `reportedTotalTokenCount` when present so we never
  // mistake the server's TelemetryStrip fallback (`total ?? prompt`) for a real total.
  const rawTotal =
    variant === 'live' && 'reportedTotalTokenCount' in meta
      ? meta.reportedTotalTokenCount
      : meta.totalTokenCount;
  const totalTokens = toNonNegInt(rawTotal, MAX_TOKEN_COUNT);
  if (totalTokens !== undefined) out.totalTokens = totalTokens;

  return out;
}

/**
 * Returns true if `metrics` contains any real data worth showing behind the `(i)` button.
 */
export function hasDisplayableTurnMetrics(
  metrics: TurnMetrics | null | undefined
): metrics is TurnMetrics {
  return sanitizeTurnMetrics(metrics) !== null;
}

/**
 * Compact deterministic fingerprint segment used by `App.tsx` auto-sync so late
 * `usageMetadata` / `IDLE` `thinkTimeMs` patches trigger a Postgres upsert cleanly.
 */
export function buildTurnMetricsFingerprint(
  metrics: TurnMetrics | null | undefined
): string {
  const m = sanitizeTurnMetrics(metrics);
  if (!m) return '';
  return [
    m.engine ?? '',
    m.model ?? '',
    m.fallback ?? '',
    m.thinkingLevel ?? '',
    m.latencyMs ?? '',
    m.thinkTimeMs ?? '',
    m.promptTokens ?? '',
    m.outputTokens ?? '',
    m.thoughtsTokens ?? '',
    m.totalTokens ?? '',
  ].join(':');
}

function areTurnMetricsEqual(
  a: TurnMetrics | null | undefined,
  b: TurnMetrics | null | undefined
): boolean {
  return buildTurnMetricsFingerprint(a) === buildTurnMetricsFingerprint(b);
}

/**
 * Immutably merges `patch` onto the exact assistant/model caption matching `captionId`.
 * Never touches user bubbles, dividers, or unrelated model turns. Returns the original
 * array reference if `captionId` is missing or metrics did not change.
 */
export function patchCaptionTurnMetricsById(
  entries: CaptionEntry[],
  captionId: string | null | undefined,
  patch: TurnMetrics | null | undefined
): CaptionEntry[] {
  if (!captionId) return entries;
  const cleanPatch = sanitizeTurnMetrics(patch);
  if (!cleanPatch) return entries;

  const index = entries.findIndex(
    (entry) =>
      entry.id === captionId && !isDividerEntry(entry) && entry.speaker === 'model'
  );
  if (index < 0) return entries;

  const existing = entries[index];
  const merged = mergeTurnMetrics(existing.turnMetrics, cleanPatch);
  if (!merged || areTurnMetricsEqual(existing.turnMetrics, merged)) {
    return entries;
  }

  return [
    ...entries.slice(0, index),
    { ...existing, turnMetrics: merged },
    ...entries.slice(index + 1),
  ];
}

export function formatTurnEngineLabel(
  engine: TurnMetricsEngine | null | undefined
): string {
  switch (engine) {
    case 'live1':
      return 'Live 1';
    case 'duplex1':
      return 'Duplex 1';
    case 'text_dm':
      return 'Text DM';
    case 'cameo':
      return 'Cameo';
    default:
      return 'Turn';
  }
}

export function formatTurnThinkingLabel(
  level: TurnMetricsThinkingLevel | null | undefined
): string | null {
  switch (level) {
    case 'minimal':
      return 'Minimal';
    case 'low':
      return 'Low';
    case 'medium':
      return 'Med';
    case 'high':
      return 'High';
    default:
      return null;
  }
}

export function formatTurnDurationMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) {
    return `${safe} ms`;
  }
  const seconds = safe / 1000;
  return `${seconds.toFixed(seconds >= 10 ? 1 : 2)} s`;
}

const TOKEN_COUNT_FORMATTER = new Intl.NumberFormat('en-US');

export function formatTurnTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.floor(tokens));
  return TOKEN_COUNT_FORMATTER.format(safe);
}

/**
 * Formats the popover header string combining engine + model + optional local fallback marker.
 */
export function formatTurnMetricsHeader(metrics: TurnMetrics): string {
  const parts: string[] = [];
  if (metrics.engine) {
    parts.push(formatTurnEngineLabel(metrics.engine));
  }
  if (metrics.model) {
    parts.push(metrics.model);
  }
  if (metrics.fallback === 'ollama') {
    parts.push('local');
  }
  return parts.length > 0 ? parts.join(' · ') : 'Turn Info';
}

/**
 * Builds only the real, populated display rows for `TurnInfoPopover`.
 * Absent fields (e.g. `thinkTimeMs` on `Minimal`, tokens on Duplex 1/Ollama) are strictly omitted.
 */
export function buildTurnMetricsRows(metrics: TurnMetrics): TurnMetricsRow[] {
  const clean = sanitizeTurnMetrics(metrics);
  if (!clean) return [];

  const rows: TurnMetricsRow[] = [];

  if (clean.thinkingLevel) {
    const label = formatTurnThinkingLabel(clean.thinkingLevel);
    if (label) {
      rows.push({
        key: 'thinking',
        section: 'timing',
        label: 'Thinking',
        value: label,
        tone:
          clean.thinkingLevel === 'high'
            ? 'amber'
            : clean.thinkingLevel === 'low' || clean.thinkingLevel === 'medium'
              ? 'indigo'
              : 'default',
      });
    }
  }

  if (clean.latencyMs !== undefined) {
    rows.push({
      key: 'latency',
      section: 'timing',
      label: 'Latency',
      value: formatTurnDurationMs(clean.latencyMs),
    });
  }

  if (clean.thinkTimeMs !== undefined) {
    rows.push({
      key: 'thinkTime',
      section: 'timing',
      label: 'Think time',
      value: formatTurnDurationMs(clean.thinkTimeMs),
      tone: 'indigo',
    });
  }

  if (clean.thoughtsTokens !== undefined) {
    rows.push({
      key: 'thoughts',
      section: 'tokens',
      label: 'Thought',
      value: formatTurnTokenCount(clean.thoughtsTokens),
      tone: 'indigo',
    });
  }

  if (clean.outputTokens !== undefined) {
    rows.push({
      key: 'output',
      section: 'tokens',
      label: 'Output',
      value: formatTurnTokenCount(clean.outputTokens),
    });
  }

  if (clean.promptTokens !== undefined) {
    rows.push({
      key: 'prompt',
      section: 'tokens',
      label: 'Prompt',
      value: formatTurnTokenCount(clean.promptTokens),
    });
  }

  if (clean.totalTokens !== undefined) {
    rows.push({
      key: 'total',
      section: 'tokens',
      label: 'Total',
      value: formatTurnTokenCount(clean.totalTokens),
    });
  }

  return rows;
}
