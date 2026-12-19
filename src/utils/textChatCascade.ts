import {
  formatCameoHistory,
  formatCameoThreadLine,
  formatRoomHistoryWithCameos,
} from './cameoMentions.ts';
import {
  DEFAULT_TEXT_CHAT_CONTEXT_WINDOW,
  MAX_TEXT_CHAT_MESSAGE_CHARS,
  trimTextChatHistory,
} from './textChat.ts';
import type { TextChatCameoContext, TextChatHistoryItem } from './textChat.ts';

/**
 * Default Off-Call Text DM cascade ladder (verified active Gemini API model IDs):
 * 1. gemini-4-hydrogen       (Free Tier flagship, ~20 RPD)
 * 2. gemini-3.8-flash        (Free Tier, ~20 RPD)
 * 3. gemini-3.6-flash        (Free Tier legacy bucket)
 * 4. gemini-3.5-flash-lite   (500 RPD workhorse)
 * 5. gemini-3.1-flash-lite   (500 RPD backup)
 */
export const DEFAULT_TEXT_CHAT_MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

export const DEFAULT_OLLAMA_FALLBACK_MODEL = 'qwen3.5:9b';
export const DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS = 14_000;
export const MIN_GEMINI_ATTEMPT_TIMEOUT_MS = 3_000;
export const MAX_GEMINI_ATTEMPT_TIMEOUT_MS = 60_000;
export const OLLAMA_FALLBACK_TIMEOUT_MS = 45_000;
export const OLLAMA_MAX_CONTEXT_CHARS = 10_000;
export const OLLAMA_MAX_SYSTEM_CHARS = 4_200;

export const DAILY_QUOTA_COOLDOWN_MS = 60 * 60 * 1000; // 60m
export const MAX_DAILY_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6h cap
export const BURST_RATE_LIMIT_COOLDOWN_MS = 90 * 1000; // 90s
export const MIN_BURST_COOLDOWN_MS = 15 * 1000; // 15s
export const TRANSIENT_ERROR_COOLDOWN_MS = 60 * 1000; // 60s
export const MODEL_UNAVAILABLE_COOLDOWN_MS = 60 * 60 * 1000; // 60m

const SAFE_GEMINI_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{1,79}$/i;
const SAFE_OLLAMA_MODEL_PATTERN = /^[a-z0-9][a-z0-9._:/-]{0,119}$/i;

export type TextChatThinkingLevel = 'MINIMAL' | 'LOW' | null;

export type TextChatFallbackKind = 'ollama' | null;

export type CascadeErrorCategory =
  | 'auth'
  | 'thinking_unsupported'
  | 'rate_limit_daily'
  | 'rate_limit_burst'
  | 'model_unavailable'
  | 'transient'
  | 'bad_request'
  | 'unknown';

export interface ClassifiedCascadeError {
  category: CascadeErrorCategory;
  shouldFallThrough: boolean;
  retryWithoutThinking: boolean;
  cooldownMs: number;
  httpStatus: number;
  retryAfterMs: number | null;
  reason: string;
  rawMessage: string;
}

export interface CooldownEntry {
  expiresAtMs: number;
  reason: string;
  category: CascadeErrorCategory;
}

export interface CascadeCandidateSelection {
  active: string[];
  skippedCoolingDown: Array<{
    model: string;
    retryInSec: number;
    reason: string;
  }>;
}

export interface OllamaFallbackConfig {
  url: string;
  model: string;
}

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface BuiltOllamaMessagesResult {
  messages: OllamaChatMessage[];
  droppedHistoryCount: number;
  imageOmitted: boolean;
}

function isValidGeminiModelId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_GEMINI_MODEL_PATTERN.test(value.trim());
}

/**
 * Resolves the ordered list of Gemini models for Off-Call Text DM replies:
 * - Explicit single-model request override (`requestedModel`) wins and runs solo.
 * - Else comma-separated `TEXT_CHAT_MODEL_CHAIN` (`envChain`) overrides the default ladder.
 * - Else legacy `TEXT_CHAT_MODEL` (`legacyEnvModel`) is prepended ahead of the default ladder.
 * - Else `DEFAULT_TEXT_CHAT_MODEL_CHAIN`.
 */
export function parseTextChatModelChain(options: {
  envChain?: unknown;
  requestedModel?: unknown;
  legacyEnvModel?: unknown;
} = {}): string[] {
  if (isValidGeminiModelId(options.requestedModel)) {
    return [options.requestedModel.trim()];
  }

  if (typeof options.envChain === 'string' && options.envChain.trim().length > 0) {
    const parsed: string[] = [];
    const seen = new Set<string>();
    for (const part of options.envChain.split(',')) {
      const candidate = part.trim();
      if (!candidate || !SAFE_GEMINI_MODEL_PATTERN.test(candidate)) continue;
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      parsed.push(candidate);
    }
    if (parsed.length > 0) {
      return parsed;
    }
  }

  if (isValidGeminiModelId(options.legacyEnvModel)) {
    const preferred = options.legacyEnvModel.trim();
    return [
      preferred,
      ...DEFAULT_TEXT_CHAT_MODEL_CHAIN.filter((model) => model !== preferred),
    ];
  }

  return [...DEFAULT_TEXT_CHAT_MODEL_CHAIN];
}

/**
 * Selects the safe default `thinkingLevel` for a given Gemini text model:
 * - `flash-lite` models (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`): `'MINIMAL'`
 * - `gemini-4-hydrogen` / `gemini-4-*` / `gemini-3.8-flash`: `'LOW'`
 * - `gemini-3.6-flash` (legacy bucket) and unknown models: `null` (omit `thinkingConfig`)
 */
export function resolveThinkingLevelForModel(model: string): TextChatThinkingLevel {
  const lower = model.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('flash-lite')) {
    return 'MINIMAL';
  }
  if (lower === 'gemini-4-hydrogen' || lower.startsWith('gemini-4-') || lower === 'gemini-3.8-flash') {
    return 'LOW';
  }
  if (lower === 'gemini-3.6-flash') {
    return null;
  }
  return null;
}

function extractRawErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name || 'Unknown error';
  }
  if (typeof err === 'string') {
    return err;
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message;
    }
    if (rec.error && typeof rec.error === 'object') {
      const inner = rec.error as Record<string, unknown>;
      if (typeof inner.message === 'string' && inner.message.trim()) {
        return inner.message;
      }
    }
  }
  return 'Unknown error';
}

function extractErrorHttpStatus(err: unknown, rawMessage: string): number | null {
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    for (const candidate of [
      rec.status,
      rec.statusCode,
      rec.code,
      (rec.response as Record<string, unknown> | undefined)?.status,
      (rec.error as Record<string, unknown> | undefined)?.code,
    ]) {
      const num = Number(candidate);
      if (Number.isInteger(num) && num >= 100 && num <= 599) {
        return num;
      }
    }
  }

  const jsonCodeMatch = /"code"\s*:\s*(\d{3})/.exec(rawMessage);
  if (jsonCodeMatch) {
    const num = Number(jsonCodeMatch[1]);
    if (num >= 400 && num <= 599) return num;
  }

  const statusMatch = /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(rawMessage);
  if (statusMatch) {
    return Number(statusMatch[1]);
  }

  return null;
}

function readHeaderCaseInsensitive(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const target = name.toLowerCase();
  const maybeHeaders = headers as { get?: (key: string) => string | null };
  if (typeof maybeHeaders.get === 'function') {
    const val = maybeHeaders.get(name) ?? maybeHeaders.get(target);
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target && typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/**
 * Parses `Retry-After` headers (seconds or HTTP date) or retry delay hints embedded
 * in Gemini API error messages (e.g. `"retryDelay": "45s"`, `"Please retry in 32.5s"`).
 */
export function parseRetryAfterMs(err: unknown, rawMessage = '', nowMs = Date.now()): number | null {
  let headerVal: string | null = null;
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    headerVal =
      readHeaderCaseInsensitive(rec.headers, 'retry-after') ??
      readHeaderCaseInsensitive(
        (rec.response as Record<string, unknown> | undefined)?.headers,
        'retry-after'
      );
  }

  if (headerVal) {
    const seconds = Number(headerVal);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000);
    }
    const parsedDate = Date.parse(headerVal);
    if (Number.isFinite(parsedDate) && parsedDate > nowMs) {
      return Math.round(parsedDate - nowMs);
    }
  }

  const retryDelayMatch =
    /(?:"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"|retry\s+in\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)\b)/i.exec(
      rawMessage
    );
  const rawSeconds = retryDelayMatch?.[1] ?? retryDelayMatch?.[2];
  if (rawSeconds) {
    const seconds = Number(rawSeconds);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.round(seconds * 1000);
    }
  }

  return null;
}

/**
 * Returns true when an error indicates the model rejected `thinkingConfig` / `thinkingLevel`
 * (so the caller can retry the exact same model once without `thinkingConfig`).
 */
export function isThinkingConfigUnsupportedError(err: unknown): boolean {
  const rawMessage = extractRawErrorMessage(err);
  const status = extractErrorHttpStatus(err, rawMessage);
  if (status !== null && status !== 400) {
    return false;
  }
  const lower = rawMessage.toLowerCase();
  const mentionsThinking =
    lower.includes('thinkingconfig') ||
    lower.includes('thinking_config') ||
    lower.includes('thinkinglevel') ||
    lower.includes('thinking_level') ||
    lower.includes('thinking budget') ||
    lower.includes('thinking mode') ||
    (lower.includes('thinking') &&
      (lower.includes('not supported') ||
        lower.includes('unsupported') ||
        lower.includes('invalid') ||
        lower.includes('unknown field')));
  return mentionsThinking;
}

/**
 * Classifies a Gemini text-chat error into cascade routing & cooldown rules:
 * - 401/403 auth errors: abort immediately (do NOT burn through the chain).
 * - 400 thinkingConfig errors: retry the same model once without thinkingConfig.
 * - 429 / RESOURCE_EXHAUSTED: 60m cooldown for daily quota or 90s (or Retry-After) for RPM burst, fall through.
 * - 404 / model unavailable: 60m cooldown, fall through.
 * - 500/502/503/504 / timeout / transient: 60s cooldown, fall through.
 * - Other 400 bad requests: abort immediately.
 */
export function classifyCascadeError(err: unknown, nowMs = Date.now()): ClassifiedCascadeError {
  const rawMessage = extractRawErrorMessage(err);
  const lower = rawMessage.toLowerCase();
  const status = extractErrorHttpStatus(err, rawMessage);
  const retryAfterMs = parseRetryAfterMs(err, rawMessage, nowMs);
  const errName =
    err instanceof Error
      ? err.name.toLowerCase()
      : err && typeof err === 'object' && typeof (err as Record<string, unknown>).name === 'string'
        ? String((err as Record<string, unknown>).name).toLowerCase()
        : '';

  // 1. Auth errors (401/403): never burn through the chain
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated')
  ) {
    return {
      category: 'auth',
      shouldFallThrough: false,
      retryWithoutThinking: false,
      cooldownMs: 0,
      httpStatus: 401,
      retryAfterMs: null,
      reason: 'API key rejected',
      rawMessage,
    };
  }

  // 2. Thinking config rejected by this model: retry same model without thinkingConfig
  if (isThinkingConfigUnsupportedError(err)) {
    return {
      category: 'thinking_unsupported',
      shouldFallThrough: false,
      retryWithoutThinking: true,
      cooldownMs: 0,
      httpStatus: 400,
      retryAfterMs: null,
      reason: 'thinkingConfig not supported by model',
      rawMessage,
    };
  }

  // 3. Rate limit / quota exhaustion (429 / RESOURCE_EXHAUSTED)
  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('rate limit') ||
    lower.includes('quota')
  ) {
    const looksDaily =
      lower.includes('per day') ||
      lower.includes('per_day') ||
      lower.includes('daily') ||
      lower.includes('requestsperday') ||
      lower.includes('generaterequestsperday') ||
      /\brpd\b/.test(lower);

    if (looksDaily) {
      const cooldownMs = Math.min(
        MAX_DAILY_QUOTA_COOLDOWN_MS,
        Math.max(DAILY_QUOTA_COOLDOWN_MS, retryAfterMs ?? DAILY_QUOTA_COOLDOWN_MS)
      );
      return {
        category: 'rate_limit_daily',
        shouldFallThrough: true,
        retryWithoutThinking: false,
        cooldownMs,
        httpStatus: 429,
        retryAfterMs,
        reason: 'Daily quota exhausted (429)',
        rawMessage,
      };
    }

    const cooldownMs = Math.min(
      DAILY_QUOTA_COOLDOWN_MS,
      Math.max(MIN_BURST_COOLDOWN_MS, retryAfterMs ?? BURST_RATE_LIMIT_COOLDOWN_MS)
    );
    return {
      category: 'rate_limit_burst',
      shouldFallThrough: true,
      retryWithoutThinking: false,
      cooldownMs,
      httpStatus: 429,
      retryAfterMs,
      reason: 'Rate limited (429)',
      rawMessage,
    };
  }

  // 4. Model unavailable / not found (404)
  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('model not found') ||
    lower.includes('not supported for generatecontent')
  ) {
    return {
      category: 'model_unavailable',
      shouldFallThrough: true,
      retryWithoutThinking: false,
      cooldownMs: MODEL_UNAVAILABLE_COOLDOWN_MS,
      httpStatus: 404,
      retryAfterMs: null,
      reason: 'Model unavailable (404)',
      rawMessage,
    };
  }

  // 5. Transient upstream / timeout / network errors (500/502/503/504/timeout)
  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    errName === 'aborterror' ||
    errName === 'timeouterror' ||
    lower.includes('unavailable') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('overloaded') ||
    lower.includes('internal error') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('socket hang up')
  ) {
    const cooldownMs = Math.min(
      DAILY_QUOTA_COOLDOWN_MS,
      Math.max(MIN_BURST_COOLDOWN_MS, retryAfterMs ?? TRANSIENT_ERROR_COOLDOWN_MS)
    );
    return {
      category: 'transient',
      shouldFallThrough: true,
      retryWithoutThinking: false,
      cooldownMs,
      httpStatus: status ?? 503,
      retryAfterMs,
      reason: `Transient error (${status ?? 'timeout'})`,
      rawMessage,
    };
  }

  // 6. Client payload errors (400): do not blindly burn through remaining models
  if (status === 400 || lower.includes('invalid_argument')) {
    return {
      category: 'bad_request',
      shouldFallThrough: false,
      retryWithoutThinking: false,
      cooldownMs: 0,
      httpStatus: 400,
      retryAfterMs: null,
      reason: 'Invalid request payload (400)',
      rawMessage,
    };
  }

  return {
    category: 'unknown',
    shouldFallThrough: true,
    retryWithoutThinking: false,
    cooldownMs: TRANSIENT_ERROR_COOLDOWN_MS,
    httpStatus: status ?? 502,
    retryAfterMs,
    reason: 'Upstream error',
    rawMessage,
  };
}

/**
 * Bounded in-memory per-user/per-model cooldown tracker for the Off-Call Text DM cascade.
 */
export class ModelCooldownTracker {
  private readonly entries = new Map<string, CooldownEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = Math.max(10, Math.floor(maxEntries));
  }

  private buildKey(scopeKey: string, model: string): string {
    return `${scopeKey || 'local'}::${model}`;
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(key);
      }
    }
  }

  getCooldown(scopeKey: string, model: string, nowMs = Date.now()): CooldownEntry | null {
    const key = this.buildKey(scopeKey, model);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  isCoolingDown(scopeKey: string, model: string, nowMs = Date.now()): boolean {
    return this.getCooldown(scopeKey, model, nowMs) !== null;
  }

  markCooldown(
    scopeKey: string,
    model: string,
    cooldownMs: number,
    reason: string,
    category: CascadeErrorCategory = 'rate_limit_burst',
    nowMs = Date.now()
  ): void {
    if (!Number.isFinite(cooldownMs) || cooldownMs <= 0) return;
    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired(nowMs);
      while (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (!oldestKey) break;
        this.entries.delete(oldestKey);
      }
    }
    const key = this.buildKey(scopeKey, model);
    this.entries.set(key, {
      expiresAtMs: nowMs + Math.round(cooldownMs),
      reason,
      category,
    });
  }

  clearCooldown(scopeKey: string, model: string): void {
    this.entries.delete(this.buildKey(scopeKey, model));
  }

  selectCandidates(
    chain: readonly string[],
    scopeKey: string,
    nowMs = Date.now()
  ): CascadeCandidateSelection {
    const active: string[] = [];
    const skippedCoolingDown: CascadeCandidateSelection['skippedCoolingDown'] = [];

    for (const model of chain) {
      const entry = this.getCooldown(scopeKey, model, nowMs);
      if (entry) {
        skippedCoolingDown.push({
          model,
          retryInSec: Math.max(1, Math.ceil((entry.expiresAtMs - nowMs) / 1000)),
          reason: entry.reason,
        });
      } else {
        active.push(model);
      }
    }

    return { active, skippedCoolingDown };
  }

  getSoonestRetrySeconds(
    chain: readonly string[],
    scopeKey: string,
    nowMs = Date.now()
  ): number | null {
    let minMs: number | null = null;
    for (const model of chain) {
      const entry = this.getCooldown(scopeKey, model, nowMs);
      if (!entry) return 0;
      const remaining = Math.max(0, entry.expiresAtMs - nowMs);
      if (minMs === null || remaining < minMs) {
        minMs = remaining;
      }
    }
    return minMs === null ? null : Math.max(1, Math.ceil(minMs / 1000));
  }

  size(): number {
    return this.entries.size;
  }
}

// ---- Optional Local Ollama Last-Resort Fallback ----

/**
 * Resolves strictly opt-in Ollama OpenAI-compatible fallback config from env vars.
 * Returns `null` when `OLLAMA_FALLBACK_URL` is unset/invalid so local dev stays Gemini-only.
 */
export function resolveOllamaFallbackConfig(
  envUrl?: unknown,
  envModel?: unknown
): OllamaFallbackConfig | null {
  if (typeof envUrl !== 'string' || !envUrl.trim()) {
    return null;
  }
  const trimmedUrl = envUrl.trim();
  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
  } catch {
    return null;
  }

  const rawModel = typeof envModel === 'string' ? envModel.trim() : '';
  const model =
    rawModel && SAFE_OLLAMA_MODEL_PATTERN.test(rawModel)
      ? rawModel
      : DEFAULT_OLLAMA_FALLBACK_MODEL;

  return {
    url: trimmedUrl,
    model,
  };
}

function trimSystemInstructionForOllama(systemInstruction: string, maxChars: number): string {
  const cleaned = systemInstruction.trim();
  if (!cleaned || cleaned.length <= maxChars) return cleaned;
  const dmMarkerIdx = cleaned.lastIndexOf('[TEXT DM MODE]');
  if (dmMarkerIdx > 0) {
    const tail = cleaned.slice(dmMarkerIdx);
    const headBudget = Math.max(400, maxChars - tail.length - 16);
    if (headBudget < dmMarkerIdx) {
      return `${cleaned.slice(0, headBudget).trimEnd()}\n…\n\n${tail}`.slice(0, maxChars);
    }
  }
  return `${cleaned.slice(0, Math.max(200, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds an OpenAI-compatible text-only `messages` array trimmed to fit cleanly inside
 * a ~4096-token local Ollama context window, dropping oldest turns first and adding a clear
 * note if the user attached an image that the local fallback cannot view.
 */
export function buildOllamaChatMessages(input: {
  systemInstruction: string;
  history: readonly TextChatHistoryItem[] | null | undefined;
  currentText?: string | null;
  linkContext?: string | null;
  recallContext?: string | null;
  hasImage?: boolean;
  cameoContext?: TextChatCameoContext | null;
  reuseExistingUserMessage?: boolean;
  existingUserMessageId?: string | null;
  maxContextChars?: number;
  maxSystemChars?: number;
}): BuiltOllamaMessagesResult {
  const maxContextChars = Math.max(
    1_500,
    Math.floor(input.maxContextChars ?? OLLAMA_MAX_CONTEXT_CHARS)
  );
  const maxSystemChars = Math.min(
    Math.floor(maxContextChars * 0.5),
    Math.max(400, Math.floor(input.maxSystemChars ?? OLLAMA_MAX_SYSTEM_CHARS))
  );

  const imageOmitted = Boolean(input.hasImage);
  const imageFallbackNote = imageOmitted
    ? '\n\n[LOCAL TEXT-ONLY FALLBACK NOTE: The user attached an image to their latest message, but you are running in local text-only fallback mode and cannot see images. Briefly acknowledge naturally that you cannot view the image right now and respond to their text.]'
    : '';

  const trimmedSystem = trimSystemInstructionForOllama(
    input.systemInstruction || '',
    Math.max(300, maxSystemChars - imageFallbackNote.length)
  );
  const finalSystem = `${trimmedSystem}${imageFallbackNote}`.trim();

  const cleanedText =
    typeof input.currentText === 'string'
      ? input.currentText.trim().slice(0, MAX_TEXT_CHAT_MESSAGE_CHARS)
      : '';
  const cleanedLinkContext =
    typeof input.linkContext === 'string' ? input.linkContext.trim() : '';
  const cleanedRecallContext =
    typeof input.recallContext === 'string' ? input.recallContext.trim() : '';

  const isCameoResponder = Boolean(input.cameoContext);
  const targetUserId = input.existingUserMessageId?.trim() || null;
  const shouldReuseExistingUser = Boolean(input.reuseExistingUserMessage);

  const rawTrimmedHistory = trimTextChatHistory(input.history, DEFAULT_TEXT_CHAT_CONTEXT_WINDOW);
  const enrichedHistory =
    shouldReuseExistingUser && targetUserId && (cleanedRecallContext || cleanedLinkContext)
      ? rawTrimmedHistory.map((turn) => {
          if (turn.role !== 'user' || turn.id !== targetUserId) return turn;
          let nextText = turn.text;
          if (cleanedRecallContext) {
            nextText = `${cleanedRecallContext}\n\n${nextText}`;
          }
          if (cleanedLinkContext) {
            nextText = `${nextText}\n\n${cleanedLinkContext}`;
          }
          return { ...turn, text: nextText };
        })
      : rawTrimmedHistory;

  const formattedHistory = isCameoResponder
    ? formatCameoHistory(enrichedHistory, {
        roomPersonaName: input.cameoContext!.roomPersonaName,
        cameoPersonaId: input.cameoContext!.cameoPersonaId,
        targetUserMessageId: targetUserId,
      })
    : formatRoomHistoryWithCameos(enrichedHistory, {
        targetUserMessageId: targetUserId,
      }).turns;

  const hasReusedUserInHistory =
    shouldReuseExistingUser && formattedHistory.some((turn) => turn.containsTargetUserMessage);

  let userTurnText = '';
  if (!hasReusedUserInHistory) {
    userTurnText = cleanedText
      ? isCameoResponder
        ? formatCameoThreadLine('You', cleanedText)
        : cleanedText
      : '';
    if (!userTurnText && imageOmitted) {
      userTurnText = isCameoResponder
        ? formatCameoThreadLine(
            'You',
            '[Attached an image, but local text-only fallback cannot view images.]'
          )
        : '[User attached an image, but local text-only fallback cannot view images.]';
    }
    if (cleanedRecallContext) {
      userTurnText = userTurnText
        ? `${cleanedRecallContext}\n\n${userTurnText}`
        : cleanedRecallContext;
    }
    if (cleanedLinkContext) {
      userTurnText = userTurnText ? `${userTurnText}\n\n${cleanedLinkContext}` : cleanedLinkContext;
    }

    // Reserve space for system + current user turn; trim current user turn only if massive
    const maxUserTurnChars = Math.max(600, maxContextChars - finalSystem.length);
    if (userTurnText.length > maxUserTurnChars) {
      userTurnText = `${userTurnText.slice(0, maxUserTurnChars - 1).trimEnd()}…`;
    }
  }

  const remainingHistoryBudget = Math.max(
    0,
    maxContextChars - finalSystem.length - userTurnText.length
  );

  const keptReversed: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let usedHistoryChars = 0;

  for (let i = formattedHistory.length - 1; i >= 0; i -= 1) {
    const turn = formattedHistory[i];
    const role: 'user' | 'assistant' = turn.role === 'model' ? 'assistant' : 'user';
    const content = turn.text.trim();
    if (!content) continue;
    const cost = content.length + 24;
    if (usedHistoryChars + cost > remainingHistoryBudget) {
      // If we are reusing the existing user turn and haven't kept any history yet, keep a trimmed slice of the latest turn
      if (keptReversed.length === 0 && hasReusedUserInHistory && remainingHistoryBudget > 200) {
        const sliced = content.slice(-Math.max(200, remainingHistoryBudget - 24)).trim();
        if (sliced) {
          keptReversed.push({ role, content: sliced });
        }
      }
      break;
    }
    usedHistoryChars += cost;
    keptReversed.push({ role, content });
  }

  const keptHistory = keptReversed.reverse();
  const droppedHistoryCount = Math.max(0, formattedHistory.length - keptHistory.length);

  const messages: OllamaChatMessage[] = [];
  if (finalSystem) {
    messages.push({ role: 'system', content: finalSystem });
  }

  const pushMergedMessage = (role: 'user' | 'assistant', content: string) => {
    const cleaned = content.trim();
    if (!cleaned) return;
    const prev = messages[messages.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${cleaned}`;
    } else {
      messages.push({ role, content: cleaned });
    }
  };

  for (const item of keptHistory) {
    pushMergedMessage(item.role, item.content);
  }
  if (userTurnText) {
    pushMergedMessage('user', userTurnText);
  }

  return {
    messages,
    droppedHistoryCount,
    imageOmitted,
  };
}

export function buildOllamaRequestBody(input: {
  model: string;
  messages: OllamaChatMessage[];
  disableThinking?: boolean;
}): Record<string, unknown> {
  return {
    model: input.model,
    messages: input.messages,
    stream: false,
    ...(input.disableThinking !== false ? { think: false } : {}),
  };
}

/**
 * Strips leaked `<think>...</think>` reasoning blocks from local reasoning models (e.g. Qwen3/3.5).
 */
export function stripThinkingTags(raw: string): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  // Guard against truncated unclosed <think> block at start
  cleaned = cleaned.replace(/<think>[\s\S]*$/gi, '');
  return cleaned.trim();
}

export function extractOllamaReplyText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const obj = payload as Record<string, unknown>;
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  const first = choices[0];
  if (first && typeof first === 'object') {
    const message = (first as Record<string, unknown>).message;
    if (message && typeof message === 'object') {
      const content = (message as Record<string, unknown>).content;
      if (typeof content === 'string') {
        return stripThinkingTags(content).slice(0, 32_000);
      }
    }
    const text = (first as Record<string, unknown>).text;
    if (typeof text === 'string') {
      return stripThinkingTags(text).slice(0, 32_000);
    }
  }
  // Fallback for native Ollama /api/chat shape if someone points there
  if (obj.message && typeof obj.message === 'object') {
    const content = (obj.message as Record<string, unknown>).content;
    if (typeof content === 'string') {
      return stripThinkingTags(content).slice(0, 32_000);
    }
  }
  return '';
}

/**
 * Formats a compact, quiet display badge for a Text DM reply's resolved model.
 */
export function formatTextChatModelLabel(
  model?: string | null,
  fallback?: TextChatFallbackKind
): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (!trimmed) return '';
  if (fallback === 'ollama') {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'gemini-4-hydrogen') return 'Hydrogen';
  if (lower === 'gemini-3.8-flash') return '3.8 Flash';
  if (lower === 'gemini-3.6-flash') return '3.6 Flash';
  if (lower === 'gemini-3.5-flash-lite') return 'Flash-Lite';
  if (lower === 'gemini-3.1-flash-lite') return '3.1 Flash-Lite';

  const withoutPrefix = trimmed.replace(/^gemini-/i, '');
  return withoutPrefix.length <= 24 ? withoutPrefix : `${withoutPrefix.slice(0, 23)}…`;
}

// ---- Per-Attempt Timeout & Structured [TextDM] Log Formatting ----

/**
 * Resolves the per-attempt cloud Gemini timeout (ms) for Text DM cascade attempts.
 * Defaults to 14s (clamped 3s–60s) so a stalled cloud model falls through cleanly
 * without cutting off normal slow responses or affecting local Ollama generation.
 */
export function resolveGeminiAttemptTimeoutMs(envTimeoutMs?: unknown): number {
  const raw =
    typeof envTimeoutMs === 'number'
      ? envTimeoutMs
      : typeof envTimeoutMs === 'string' && envTimeoutMs.trim()
        ? Number(envTimeoutMs.trim())
        : NaN;
  if (!Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS;
  }
  return Math.min(
    MAX_GEMINI_ATTEMPT_TIMEOUT_MS,
    Math.max(MIN_GEMINI_ATTEMPT_TIMEOUT_MS, Math.round(raw))
  );
}

/**
 * Returns true when an error was caused by an attempt timeout or abort.
 */
export function isCascadeTimeoutError(err: unknown): boolean {
  if (!err) return false;
  const rawMessage = extractRawErrorMessage(err);
  const lower = rawMessage.toLowerCase();
  const status = extractErrorHttpStatus(err, rawMessage);
  const errName =
    err instanceof Error
      ? err.name.toLowerCase()
      : typeof err === 'object' && typeof (err as Record<string, unknown>).name === 'string'
        ? String((err as Record<string, unknown>).name).toLowerCase()
        : '';

  return (
    status === 408 ||
    status === 504 ||
    errName === 'aborterror' ||
    errName === 'timeouterror' ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('etimedout') ||
    lower.includes('aborted')
  );
}

/**
 * Maps a classified cascade error into a crisp single-token outcome label
 * (`timeout` or `HTTP_<status>`).
 */
export function formatCascadeAttemptOutcome(
  classified: ClassifiedCascadeError,
  err?: unknown
): string {
  if (
    classified.category === 'transient' &&
    (isCascadeTimeoutError(err) || classified.reason.toLowerCase().includes('timeout'))
  ) {
    return 'timeout';
  }
  if (Number.isInteger(classified.httpStatus) && classified.httpStatus >= 100 && classified.httpStatus <= 599) {
    return `HTTP_${classified.httpStatus}`;
  }
  return 'error';
}

function sanitizeLogToken(value: string, maxLen = 96): string {
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/"/g, "'")
    .trim();
  if (!cleaned) return 'unknown';
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * Formats a crisp single-line `[TextDM]` start log (never includes API keys, auth headers, URLs, or user text).
 */
export function formatTextDmStartLog(input: {
  reqId: string;
  personaId: string;
  chain: readonly string[];
  hasImage: boolean;
  hasUrl: boolean;
  ollamaModel?: string | null;
  attemptTimeoutMs: number;
}): string {
  const parts = [
    `[TextDM] start`,
    `req=${sanitizeLogToken(input.reqId, 16)}`,
    `persona=${sanitizeLogToken(input.personaId, 64)}`,
    `image=${input.hasImage ? 'true' : 'false'}`,
    `url=${input.hasUrl ? 'true' : 'false'}`,
    `timeout=${Math.max(0, Math.round(input.attemptTimeoutMs))}ms`,
    `chain=${input.chain.map((m) => sanitizeLogToken(m, 64)).join(',') || 'none'}`,
    `ollama=${input.ollamaModel ? sanitizeLogToken(input.ollamaModel, 64) : 'off'}`,
  ];
  return parts.join(' ');
}

/**
 * Formats a crisp single-line `[TextDM]` per-attempt log (ok / timeout / HTTP_<status> / skipped_cooldown).
 */
export function formatTextDmAttemptLog(input: {
  reqId: string;
  model: string;
  outcome: string;
  elapsedMs: number;
  cooldownSec?: number | null;
  retryInSec?: number | null;
  reason?: string | null;
  next?: string | null;
  tokens?: { inputTokens: number; outputTokens: number } | null;
}): string {
  const parts = [
    `[TextDM] attempt`,
    `req=${sanitizeLogToken(input.reqId, 16)}`,
    `model=${sanitizeLogToken(input.model, 80)}`,
    `outcome=${sanitizeLogToken(input.outcome, 32)}`,
    `elapsed=${Math.max(0, Math.round(input.elapsedMs))}ms`,
  ];
  if (typeof input.cooldownSec === 'number' && input.cooldownSec > 0) {
    parts.push(`cooldown=${Math.round(input.cooldownSec)}s`);
  }
  if (typeof input.retryInSec === 'number' && input.retryInSec > 0) {
    parts.push(`retryIn=${Math.round(input.retryInSec)}s`);
  }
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

/**
 * Formats a crisp single-line `[TextDM]` final summary log.
 */
export function formatTextDmSummaryLog(input: {
  reqId: string;
  personaId: string;
  status: number;
  winner: string;
  attempts: number;
  skipped?: number;
  prepMs: number;
  linkMs?: number | null;
  totalMs: number;
  memCheckpoint: boolean;
}): string {
  const parts = [
    `[TextDM] done`,
    `req=${sanitizeLogToken(input.reqId, 16)}`,
    `persona=${sanitizeLogToken(input.personaId, 64)}`,
    `status=${Math.round(input.status)}`,
    `winner=${sanitizeLogToken(input.winner, 80)}`,
    `attempts=${Math.max(0, Math.round(input.attempts))}`,
    `skipped=${Math.max(0, Math.round(input.skipped ?? 0))}`,
    `prep=${Math.max(0, Math.round(input.prepMs))}ms`,
  ];
  if (typeof input.linkMs === 'number' && Number.isFinite(input.linkMs) && input.linkMs >= 0) {
    parts.push(`link=${Math.round(input.linkMs)}ms`);
  }
  parts.push(`total=${Math.max(0, Math.round(input.totalMs))}ms`);
  parts.push(`memCheckpoint=${input.memCheckpoint ? 'true' : 'false'}`);
  return parts.join(' ');
}
