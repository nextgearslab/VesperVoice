import {
  classifyCascadeError,
  DEFAULT_TEXT_CHAT_MODEL_CHAIN,
  isCascadeTimeoutError,
  parseTextChatModelChain,
  resolveGeminiAttemptTimeoutMs,
  resolveOllamaFallbackConfig,
} from './textChatCascade.ts';
import type { CascadeErrorCategory, ClassifiedCascadeError } from './textChatCascade.ts';
import { redactSensitiveErrorText } from './serverHardening.ts';

export type AiCascadeProfile = 'text_dm' | 'persona_gen' | 'memory_bg';
export type AiProvider = 'gemini' | 'ollama';

/**
 * Creative-first Gemini ladder for the Persona Generator button:
 * prioritizes high-craft persona writing, then high-RPD Flash-Lite reliability.
 * Does NOT auto-fallback to Ollama.
 */
export const DEFAULT_PERSONA_GEN_MODEL_CHAIN = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

/**
 * Fast, high-RPD Gemini-only ladder for background Living Memory consolidation.
 * Strictly NO Ollama fallback and NO slow/low-RPD 3.8-flash or 4-hydrogen.
 */
export const DEFAULT_MEMORY_BG_MODEL_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
] as const;

/** 25s headroom prevents premature timeouts on structured JSON persona generation. */
export const DEFAULT_PERSONA_GEN_TIMEOUT_MS = 25_000;
/** 18s bounded timeout for background Living Memory consolidation. */
export const DEFAULT_MEMORY_BG_TIMEOUT_MS = 18_000;

export const AI_PROFILE_ALLOW_AUTO_OLLAMA: Readonly<Record<AiCascadeProfile, boolean>> = {
  text_dm: true,
  persona_gen: false,
  memory_bg: false,
};

const SAFE_GEMINI_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{1,79}$/i;

export interface LocalLlmCapabilities {
  ollamaAvailable: boolean;
  ollamaModel: string | null;
}

export interface ResolveProfileChainOptions {
  textChatEnvChain?: unknown;
  textChatLegacyEnvModel?: unknown;
  personaGenEnvChain?: unknown;
  requestedModel?: unknown;
}

function parseModelListEnv(raw: unknown, fallback: readonly string[]): string[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return [...fallback];
  }
  const parsed: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const candidate = part.trim();
    if (!candidate || !SAFE_GEMINI_MODEL_PATTERN.test(candidate)) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    parsed.push(candidate);
  }
  return parsed.length > 0 ? parsed : [...fallback];
}

/**
 * Resolves the task-specific ordered Gemini model list for a logical profile.
 * - `text_dm`: preserves existing `TEXT_CHAT_MODEL_CHAIN` / `TEXT_CHAT_MODEL` / request overrides.
 * - `persona_gen`: respects optional `PERSONA_GEN_MODEL_CHAIN` override.
 * - `memory_bg`: strictly locked to fast, high-RPD Flash-Lite + 3.6-flash (never 3.8/4-hydrogen).
 */
export function resolveProfileModelChain(
  profile: AiCascadeProfile,
  options: ResolveProfileChainOptions = {}
): string[] {
  if (profile === 'text_dm') {
    return parseTextChatModelChain({
      envChain: options.textChatEnvChain,
      legacyEnvModel: options.textChatLegacyEnvModel,
      requestedModel: options.requestedModel,
    });
  }
  if (profile === 'persona_gen') {
    return parseModelListEnv(options.personaGenEnvChain, DEFAULT_PERSONA_GEN_MODEL_CHAIN);
  }
  return [...DEFAULT_MEMORY_BG_MODEL_CHAIN];
}

export function resolveProfileAttemptTimeoutMs(
  profile: AiCascadeProfile,
  envTimeoutMs?: unknown
): number {
  if (profile === 'text_dm') {
    return resolveGeminiAttemptTimeoutMs(envTimeoutMs);
  }
  if (profile === 'persona_gen') {
    return DEFAULT_PERSONA_GEN_TIMEOUT_MS;
  }
  return DEFAULT_MEMORY_BG_TIMEOUT_MS;
}

/**
 * Returns true for retryable Gemini failures (`503`, `429`, `500`/`502`/`504`, `408`,
 * `404`, timeout/network errors) where falling through to the next model makes sense.
 * Auth (`401`/`403`) and non-thinking `400` bad requests return false to abort immediately.
 */
export function isRetryableGeminiError(err: unknown, nowMs = Date.now()): boolean {
  const classified = classifyCascadeError(err, nowMs);
  return classified.shouldFallThrough;
}

export interface FormatAiErrorOptions {
  provider?: AiProvider;
  model?: string | null;
  retryInSec?: number | null;
  classified?: ClassifiedCascadeError;
}

function stripNestedJsonNoise(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Try extracting inner message if error is a JSON blob (e.g. Google SDK ApiError string)
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1 && trimmed.includes('"error"')) {
    const candidate = trimmed.slice(jsonStart);
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const inner =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as Record<string, unknown>)
          : parsed;
      if (typeof inner.message === 'string' && inner.message.trim()) {
        return inner.message.replace(/\s+/g, ' ').trim();
      }
    } catch {
      return '';
    }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return '';
  }
  return trimmed.replace(/\s+/g, ' ').trim();
}

/**
 * Converts SDK / HTTP / nested-JSON AI errors into short, safe, human-readable messages.
 * Guarantees raw JSON error blobs are never surfaced to the UI.
 */
export function formatHumanReadableAiError(
  err: unknown,
  options: FormatAiErrorOptions = {}
): string {
  const provider: AiProvider = options.provider ?? 'gemini';
  const modelLabel =
    typeof options.model === 'string' && options.model.trim()
      ? options.model.trim().slice(0, 64)
      : null;

  if (provider === 'ollama') {
    const target = modelLabel ? `Local model (${modelLabel})` : 'Local model';
    const rawMsg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const lower = rawMsg.toLowerCase();
    if (isCascadeTimeoutError(err)) {
      return `${target} timed out before finishing. Try again in a moment.`;
    }
    if (lower.includes('parse') || lower.includes('invalid') || lower.includes('missing') || lower.includes('empty')) {
      return `${target} returned an invalid response. Please try again.`;
    }
    return `${target} is unavailable right now. Make sure Ollama is running and try again.`;
  }

  const classified = options.classified ?? classifyCascadeError(err);
  const category: CascadeErrorCategory = classified.category;

  if (category === 'auth') {
    return 'API key rejected — check your Custom API Key in Settings.';
  }

  if (category === 'rate_limit_daily' || category === 'rate_limit_burst') {
    const retryHint =
      typeof options.retryInSec === 'number' && options.retryInSec > 0
        ? ` Try again in ~${Math.ceil(options.retryInSec)}s.`
        : ' Wait briefly and try again.';
    return `Gemini rate limit hit (429).${retryHint}`;
  }

  if (category === 'model_unavailable') {
    return 'The requested Gemini model is temporarily unavailable. Please try again.';
  }

  if (category === 'bad_request') {
    const clean = redactSensitiveErrorText(stripNestedJsonNoise(classified.rawMessage), 160);
    if (clean && clean.length <= 160 && !clean.includes('{')) {
      return clean;
    }
    return 'Request was rejected by Gemini (400). Please tweak your input and try again.';
  }

  if (isCascadeTimeoutError(err)) {
    return 'Gemini timed out before responding. Please try again in a moment.';
  }

  if (classified.httpStatus === 503 || /unavailable|high demand|overloaded/i.test(classified.rawMessage)) {
    return 'Gemini is temporarily busy (503). Please try again in a moment.';
  }

  if (
    classified.httpStatus === 500 ||
    classified.httpStatus === 502 ||
    classified.httpStatus === 504
  ) {
    return `Gemini hit a temporary server error (${classified.httpStatus}). Please try again.`;
  }

  if (category === 'transient') {
    return 'Gemini is temporarily unavailable. Please try again in a moment.';
  }

  const cleanFallback = redactSensitiveErrorText(stripNestedJsonNoise(classified.rawMessage), 140);
  if (cleanFallback && cleanFallback.length <= 140 && !cleanFallback.includes('{')) {
    return cleanFallback;
  }
  return 'Could not reach Gemini right now. Please try again.';
}

/**
 * Returns safe read-only local Ollama availability metadata derived from env vars.
 * NEVER exposes raw internal URLs.
 */
export function buildLocalLlmCapabilities(
  envUrl?: unknown,
  envModel?: unknown
): LocalLlmCapabilities {
  const cfg = resolveOllamaFallbackConfig(envUrl, envModel);
  if (!cfg) {
    return {
      ollamaAvailable: false,
      ollamaModel: null,
    };
  }
  return {
    ollamaAvailable: true,
    ollamaModel: cfg.model,
  };
}

function sanitizeLogToken(value: string, maxLen = 80): string {
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/"/g, "'")
    .trim();
  if (!cleaned) return 'unknown';
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * Formats a concise single-line `[AI:<profile>]` attempt log with zero keys, URLs, or prompt text.
 */
export function formatAiAttemptLog(input: {
  profile: AiCascadeProfile;
  reqId: string;
  model: string;
  outcome: string;
  elapsedMs: number;
  reason?: string | null;
  next?: string | null;
  tokens?: { inputTokens: number; outputTokens: number } | null;
}): string {
  const parts = [
    `[AI:${input.profile}] attempt`,
    `req=${sanitizeLogToken(input.reqId, 16)}`,
    `model=${sanitizeLogToken(input.model, 80)}`,
    `outcome=${sanitizeLogToken(input.outcome, 32)}`,
    `elapsed=${Math.max(0, Math.round(input.elapsedMs))}ms`,
  ];
  if (input.tokens && (input.tokens.inputTokens > 0 || input.tokens.outputTokens > 0)) {
    parts.push(
      `tokens=${Math.max(0, Math.round(input.tokens.inputTokens))}/${Math.max(0, Math.round(input.tokens.outputTokens))}`
    );
  }
  if (input.reason && input.reason.trim()) {
    parts.push(`reason="${sanitizeLogToken(input.reason, 80)}"`);
  }
  if (input.next && input.next.trim()) {
    parts.push(`next=${sanitizeLogToken(input.next, 80)}`);
  }
  return parts.join(' ');
}

export function formatAiSummaryLog(input: {
  profile: AiCascadeProfile;
  reqId: string;
  status: number;
  provider: AiProvider | 'none';
  winner: string;
  attempts: number;
  totalMs: number;
}): string {
  return [
    `[AI:${input.profile}] done`,
    `req=${sanitizeLogToken(input.reqId, 16)}`,
    `status=${Math.round(input.status)}`,
    `provider=${input.provider}`,
    `winner=${sanitizeLogToken(input.winner, 80)}`,
    `attempts=${Math.max(0, Math.round(input.attempts))}`,
    `total=${Math.max(0, Math.round(input.totalMs))}ms`,
  ].join(' ');
}

export { DEFAULT_TEXT_CHAT_MODEL_CHAIN };
