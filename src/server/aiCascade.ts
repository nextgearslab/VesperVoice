import crypto from 'node:crypto';
import { ThinkingLevel } from '@google/genai';
import type { GenerateContentConfig, GenerateContentResponse, GoogleGenAI } from '@google/genai';
import {
  buildLocalLlmCapabilities,
  formatAiAttemptLog,
  formatAiSummaryLog,
  formatHumanReadableAiError,
  resolveProfileAttemptTimeoutMs,
  resolveProfileModelChain,
} from '../utils/aiCascadeProfiles.ts';
import type {
  AiCascadeProfile,
  AiProvider,
  LocalLlmCapabilities,
} from '../utils/aiCascadeProfiles.ts';
import {
  buildOllamaRequestBody,
  classifyCascadeError,
  extractOllamaReplyText,
  formatCascadeAttemptOutcome,
  isCascadeTimeoutError,
  isThinkingConfigUnsupportedError,
  OLLAMA_FALLBACK_TIMEOUT_MS,
  resolveOllamaFallbackConfig,
  resolveThinkingLevelForModel,
} from '../utils/textChatCascade.ts';
import type { CascadeErrorCategory, OllamaChatMessage } from '../utils/textChatCascade.ts';
import { extractGeminiUsageMetadata } from './memoryEngine.ts';
import type { GeminiTokenUsage } from './memoryEngine.ts';

/** Guarantees explicit local Ollama JSON generations get at least 35s under GPU queueing. */
export const EXPLICIT_OLLAMA_JSON_TIMEOUT_MS = Math.max(OLLAMA_FALLBACK_TIMEOUT_MS, 35_000);

export class AiCascadeError extends Error {
  readonly category: CascadeErrorCategory;
  readonly httpStatus: number;
  readonly userMessage: string;
  readonly provider: AiProvider;
  readonly attemptsSummary: string;
  readonly sawRateLimit: boolean;
  readonly retryInSec: number | null;

  constructor(params: {
    category: CascadeErrorCategory;
    httpStatus: number;
    userMessage: string;
    provider: AiProvider;
    attemptsSummary: string;
    sawRateLimit?: boolean;
    retryInSec?: number | null;
  }) {
    super(params.userMessage);
    this.name = 'AiCascadeError';
    this.category = params.category;
    this.httpStatus = params.httpStatus;
    this.userMessage = params.userMessage;
    this.provider = params.provider;
    this.attemptsSummary = params.attemptsSummary;
    this.sawRateLimit = Boolean(params.sawRateLimit);
    this.retryInSec = params.retryInSec ?? null;
  }
}

export function getLocalLlmCapabilities(): LocalLlmCapabilities {
  return buildLocalLlmCapabilities(
    process.env.OLLAMA_FALLBACK_URL,
    process.env.OLLAMA_FALLBACK_MODEL
  );
}

export interface RunGeminiProfileOptions<T> {
  client: GoogleGenAI;
  profile: AiCascadeProfile;
  contents: string;
  config?: Omit<GenerateContentConfig, 'httpOptions'>;
  /** Optional parser/validator run per model; throwing falls through to the next model cleanly. */
  parseResult: (response: GenerateContentResponse) => T;
  /**
   * When true, applies lightweight per-model `thinkingConfig` (`MINIMAL` for flash-lite,
   * `LOW` for `3.8-flash`/`4-*`) and retries once without it on HTTP 400 rejection.
   */
  useLightweightThinking?: boolean;
  /** Optional explicit override chain (used primarily for testing). */
  modelChainOverride?: readonly string[];
  /** Optional explicit per-attempt timeout ms override. */
  attemptTimeoutMsOverride?: number;
  reqId?: string;
}

export interface AiCascadeResult<T> {
  value: T;
  modelUsed: string;
  provider: AiProvider;
  usage: GeminiTokenUsage;
  attemptsSummary: string;
  elapsedMs: number;
}

function toThinkingLevelEnum(level: 'MINIMAL' | 'LOW' | null): ThinkingLevel | undefined {
  if (level === 'MINIMAL') return ThinkingLevel.MINIMAL;
  if (level === 'LOW') return ThinkingLevel.LOW;
  return undefined;
}

/**
 * Executes a Gemini request across a task-specific profile ladder with per-attempt timeouts,
 * retryable error fallthrough (`503`/`429`/`500`/`502`/`504`/`404`/timeout), optional
 * lightweight thinkingConfig + 400 retry, and concise structured timing logs.
 * NEVER auto-falls back to Ollama.
 */
export async function runGeminiWithProfileCascade<T>(
  options: RunGeminiProfileOptions<T>
): Promise<AiCascadeResult<T>> {
  const reqId = options.reqId ?? crypto.randomUUID().slice(0, 6);
  const overallStartMs = Date.now();
  const chain =
    options.modelChainOverride && options.modelChainOverride.length > 0
      ? [...options.modelChainOverride]
      : resolveProfileModelChain(options.profile, {
          textChatEnvChain: process.env.TEXT_CHAT_MODEL_CHAIN,
          textChatLegacyEnvModel: process.env.TEXT_CHAT_MODEL,
          personaGenEnvChain: process.env.PERSONA_GEN_MODEL_CHAIN,
        });

  const attemptTimeoutMs =
    typeof options.attemptTimeoutMsOverride === 'number' &&
    Number.isFinite(options.attemptTimeoutMsOverride) &&
    options.attemptTimeoutMsOverride > 0
      ? Math.round(options.attemptTimeoutMsOverride)
      : resolveProfileAttemptTimeoutMs(options.profile, process.env.TEXT_CHAT_ATTEMPT_TIMEOUT_MS);

  const attemptNotes: string[] = [];
  let attemptCount = 0;
  let sawRateLimit = false;
  let lastError: unknown = null;
  let lastCategory: CascadeErrorCategory = 'transient';
  let lastHttpStatus = 502;
  let lastRetryAfterSec: number | null = null;

  const invokeModel = async (model: string, includeThinking: boolean) => {
    const level =
      includeThinking && options.useLightweightThinking
        ? toThinkingLevelEnum(resolveThinkingLevelForModel(model))
        : undefined;
    const baseConfig = options.config ?? {};
    const mergedConfig: GenerateContentConfig = {
      ...baseConfig,
      httpOptions: {
        timeout: attemptTimeoutMs,
      },
      ...(level
        ? {
            thinkingConfig: {
              thinkingLevel: level,
            },
          }
        : {}),
    };

    return options.client.models.generateContent({
      model,
      contents: options.contents,
      config: mergedConfig,
    });
  };

  for (let idx = 0; idx < chain.length; idx += 1) {
    const candidateModel = chain[idx];
    const nextTarget = idx + 1 < chain.length ? chain[idx + 1] : 'none';
    attemptCount += 1;
    let attemptStartMs = Date.now();

    try {
      let response: GenerateContentResponse;
      try {
        response = await invokeModel(candidateModel, true);
      } catch (firstErr) {
        if (
          options.useLightweightThinking &&
          resolveThinkingLevelForModel(candidateModel) !== null &&
          isThinkingConfigUnsupportedError(firstErr)
        ) {
          console.warn(
            formatAiAttemptLog({
              profile: options.profile,
              reqId,
              model: candidateModel,
              outcome: 'HTTP_400',
              elapsedMs: Date.now() - attemptStartMs,
              reason: 'thinkingConfig not supported by model',
              next: 'retry_no_thinking',
            })
          );
          attemptNotes.push(`${candidateModel}:400_no_thinking`);
          attemptCount += 1;
          attemptStartMs = Date.now();
          response = await invokeModel(candidateModel, false);
        } else {
          throw firstErr;
        }
      }

      const elapsedMs = Date.now() - attemptStartMs;
      let parsedValue: T;
      try {
        parsedValue = options.parseResult(response);
      } catch (parseErr) {
        const parseMsg = parseErr instanceof Error ? parseErr.message : 'Invalid model output';
        lastError = parseErr;
        lastCategory = 'transient';
        lastHttpStatus = 502;
        attemptNotes.push(`${candidateModel}:invalid_output`);
        console.warn(
          formatAiAttemptLog({
            profile: options.profile,
            reqId,
            model: candidateModel,
            outcome: 'HTTP_502',
            elapsedMs,
            reason: parseMsg.slice(0, 72),
            next: nextTarget,
          })
        );
        continue;
      }

      const usage = extractGeminiUsageMetadata(response.usageMetadata);
      attemptNotes.push(`${candidateModel}:ok`);
      console.log(
        formatAiAttemptLog({
          profile: options.profile,
          reqId,
          model: candidateModel,
          outcome: 'ok',
          elapsedMs,
          tokens: usage,
        })
      );
      const totalMs = Date.now() - overallStartMs;
      console.log(
        formatAiSummaryLog({
          profile: options.profile,
          reqId,
          status: 200,
          provider: 'gemini',
          winner: candidateModel,
          attempts: attemptCount,
          totalMs,
        })
      );
      return {
        value: parsedValue,
        modelUsed: candidateModel,
        provider: 'gemini',
        usage,
        attemptsSummary: attemptNotes.join(' -> '),
        elapsedMs: totalMs,
      };
    } catch (modelErr) {
      const elapsedMs = Date.now() - attemptStartMs;
      const classified = classifyCascadeError(modelErr);
      const outcome = formatCascadeAttemptOutcome(classified, modelErr);

      if (classified.category === 'auth' || classified.category === 'bad_request') {
        attemptNotes.push(`${candidateModel}:${outcome}`);
        const status = classified.category === 'auth' ? 401 : 400;
        console.warn(
          formatAiAttemptLog({
            profile: options.profile,
            reqId,
            model: candidateModel,
            outcome,
            elapsedMs,
            reason: classified.reason,
            next: 'abort',
          })
        );
        console.log(
          formatAiSummaryLog({
            profile: options.profile,
            reqId,
            status,
            provider: 'none',
            winner: 'none',
            attempts: attemptCount,
            totalMs: Date.now() - overallStartMs,
          })
        );
        throw new AiCascadeError({
          category: classified.category,
          httpStatus: status,
          userMessage: formatHumanReadableAiError(modelErr, { classified }),
          provider: 'gemini',
          attemptsSummary: attemptNotes.join(' -> '),
        });
      }

      if (
        classified.category === 'rate_limit_daily' ||
        classified.category === 'rate_limit_burst'
      ) {
        sawRateLimit = true;
      }
      if (classified.retryAfterMs && classified.retryAfterMs > 0) {
        const secs = Math.max(1, Math.ceil(classified.retryAfterMs / 1000));
        if (lastRetryAfterSec === null || secs < lastRetryAfterSec) {
          lastRetryAfterSec = secs;
        }
      }
      lastError = modelErr;
      lastCategory = classified.category;
      lastHttpStatus = classified.httpStatus;
      attemptNotes.push(`${candidateModel}:${outcome}`);
      console.warn(
        formatAiAttemptLog({
          profile: options.profile,
          reqId,
          model: candidateModel,
          outcome,
          elapsedMs,
          reason: classified.reason,
          next: nextTarget,
        })
      );
    }
  }

  const finalStatus = sawRateLimit
    ? 429
    : lastHttpStatus === 503
      ? 503
      : lastHttpStatus === 504
        ? 504
        : 502;
  const userMessage = formatHumanReadableAiError(lastError, {
    retryInSec: sawRateLimit ? lastRetryAfterSec : null,
    classified: lastError ? classifyCascadeError(lastError) : undefined,
  });

  console.log(
    formatAiSummaryLog({
      profile: options.profile,
      reqId,
      status: finalStatus,
      provider: 'none',
      winner: 'none',
      attempts: attemptCount,
      totalMs: Date.now() - overallStartMs,
    })
  );

  throw new AiCascadeError({
    category: sawRateLimit ? 'rate_limit_burst' : lastCategory,
    httpStatus: finalStatus,
    userMessage,
    provider: 'gemini',
    attemptsSummary: attemptNotes.join(' -> '),
    sawRateLimit,
    retryInSec: lastRetryAfterSec,
  });
}

export interface RunOllamaJsonOptions<T> {
  profile: AiCascadeProfile;
  messages: OllamaChatMessage[];
  parseResult: (rawText: string) => T;
  timeoutMs?: number;
  reqId?: string;
}

/**
 * Explicit local Ollama OpenAI-compatible JSON completion helper (non-thinking `think: false`
 * with HTTP 400 retry fallback and `>= 35s` timeout for `OLLAMA_NUM_PARALLEL=1` queueing).
 * Only called when explicitly requested by the user (`provider: 'ollama'`).
 */
export async function runOllamaJsonCompletion<T>(
  options: RunOllamaJsonOptions<T>
): Promise<AiCascadeResult<T>> {
  const ollamaConfig = resolveOllamaFallbackConfig(
    process.env.OLLAMA_FALLBACK_URL,
    process.env.OLLAMA_FALLBACK_MODEL
  );
  if (!ollamaConfig) {
    throw new AiCascadeError({
      category: 'bad_request',
      httpStatus: 400,
      userMessage: 'Local Ollama model is not configured on this server.',
      provider: 'ollama',
      attemptsSummary: 'ollama:not_configured',
    });
  }

  const reqId = options.reqId ?? crypto.randomUUID().slice(0, 6);
  const startMs = Date.now();
  const timeoutMs = Math.max(options.timeoutMs ?? EXPLICIT_OLLAMA_JSON_TIMEOUT_MS, 35_000);
  const modelTag = `ollama:${ollamaConfig.model}`;
  let httpStatus: number | null = null;

  try {
    const runReq = async (disableThinking: boolean) =>
      fetch(ollamaConfig.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildOllamaRequestBody({
            model: ollamaConfig.model,
            messages: options.messages,
            disableThinking,
          })
        ),
        signal: AbortSignal.timeout(timeoutMs),
      });

    let res = await runReq(true);
    if (res.status === 400) {
      res = await runReq(false);
    }
    if (!res.ok) {
      httpStatus = res.status;
      throw new Error(`Local Ollama returned HTTP ${res.status}`);
    }

    const payload = (await res.json().catch(() => null)) as unknown;
    const rawText = extractOllamaReplyText(payload);
    if (!rawText) {
      httpStatus = 502;
      throw new Error('Local Ollama returned an empty response.');
    }

    const parsedValue = options.parseResult(rawText);
    const totalMs = Date.now() - startMs;
    console.log(
      formatAiAttemptLog({
        profile: options.profile,
        reqId,
        model: modelTag,
        outcome: 'ok',
        elapsedMs: totalMs,
      })
    );
    console.log(
      formatAiSummaryLog({
        profile: options.profile,
        reqId,
        status: 200,
        provider: 'ollama',
        winner: ollamaConfig.model,
        attempts: 1,
        totalMs,
      })
    );
    return {
      value: parsedValue,
      modelUsed: ollamaConfig.model,
      provider: 'ollama',
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      attemptsSummary: `${modelTag}:ok`,
      elapsedMs: totalMs,
    };
  } catch (err) {
    const totalMs = Date.now() - startMs;
    const timedOut = isCascadeTimeoutError(err);
    const outcome = timedOut ? 'timeout' : httpStatus ? `HTTP_${httpStatus}` : 'error';
    const status = timedOut ? 504 : httpStatus === 502 ? 502 : 502;
    console.warn(
      formatAiAttemptLog({
        profile: options.profile,
        reqId,
        model: modelTag,
        outcome,
        elapsedMs: totalMs,
        reason: timedOut ? `Local Ollama timed out (${Math.round(timeoutMs / 1000)}s)` : 'Local Ollama error',
        next: 'none',
      })
    );
    console.log(
      formatAiSummaryLog({
        profile: options.profile,
        reqId,
        status,
        provider: 'none',
        winner: 'none',
        attempts: 1,
        totalMs,
      })
    );
    throw new AiCascadeError({
      category: 'transient',
      httpStatus: status,
      userMessage: formatHumanReadableAiError(err, {
        provider: 'ollama',
        model: ollamaConfig.model,
      }),
      provider: 'ollama',
      attemptsSummary: `${modelTag}:${outcome}`,
    });
  }
}
