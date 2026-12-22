import { EndSensitivity, Modality, StartSensitivity, ThinkingLevel } from '@google/genai';
import type { LiveConnectConfig } from '@google/genai';
import {
  COMPRESSION_TARGET_TOKENS,
  COMPRESSION_TRIGGER_TOKENS,
  DEFAULT_SYSTEM_INSTRUCTIONS,
  LIVE_VOICE_NAME,
  normalizeLiveModelId,
} from '../constants/defaultPrompt.ts';
import type { LiveModelId } from '../constants/defaultPrompt.ts';

import { normalizePersonaThinkingLevel } from '../utils/personaStorage.ts';

export interface BuildLiveConfigOptions {
  model?: string | null;
  systemInstruction?: string | null;
  resumeHandle?: string | null;
  voiceName?: string | null;
  googleSearchEnabled?: boolean;
  thinkingLevel?: string | null;
}

const NON_MINIMAL_THINKING_LEVEL_MAP: Record<'low' | 'medium' | 'high', ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

/**
 * Resolves which Gemini API key to use.
 * If the user supplied a custom API key in Settings, it ALWAYS takes precedence
 * over any environment/default key.
 */
export function resolveApiKey(
  customApiKey?: string | null,
  envApiKey?: string | null
): { apiKey: string | null; source: 'custom' | 'env' | 'none' } {
  const trimmedCustom = typeof customApiKey === 'string' ? customApiKey.trim() : '';
  if (trimmedCustom.length > 0) {
    return { apiKey: trimmedCustom, source: 'custom' };
  }
  const trimmedEnv = typeof envApiKey === 'string' ? envApiKey.trim() : '';
  if (trimmedEnv.length > 0) {
    return { apiKey: trimmedEnv, source: 'env' };
  }
  return { apiKey: null, source: 'none' };
}

/**
 * Builds the official Gemini Live API configuration (defaulting to gemini-live-1
 * with gemini-4-live legacy fallback), Aoede voice, ThinkingLevel.MINIMAL,
 * sliding-window context compression, audio transcriptions, and session resumption.
 */
export function buildLiveConnectConfig(options: BuildLiveConfigOptions = {}): {
  model: LiveModelId;
  config: LiveConnectConfig;
} {
  const instructionText =
    typeof options.systemInstruction === 'string' && options.systemInstruction.trim().length > 0
      ? options.systemInstruction
      : DEFAULT_SYSTEM_INSTRUCTIONS;

  const trimmedHandle =
    typeof options.resumeHandle === 'string' && options.resumeHandle.trim().length > 0
      ? options.resumeHandle.trim()
      : undefined;

  const trimmedVoice =
    typeof options.voiceName === 'string' && options.voiceName.trim().length > 0
      ? options.voiceName.trim()
      : LIVE_VOICE_NAME;

  const googleSearchEnabled = options.googleSearchEnabled === true;
  const resolvedModel = normalizeLiveModelId(options.model);
  const requestedThinkingLevel = normalizePersonaThinkingLevel(options.thinkingLevel);
  const resolvedThinkingLevel =
    resolvedModel === 'gemini-live-1' && requestedThinkingLevel !== 'minimal'
      ? NON_MINIMAL_THINKING_LEVEL_MAP[requestedThinkingLevel]
      : ThinkingLevel.MINIMAL;

  const config: LiveConnectConfig = {
    responseModalities: [Modality.AUDIO],
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: trimmedVoice,
        },
      },
    },
    thinkingConfig: {
      thinkingLevel: resolvedThinkingLevel,
    },
    systemInstruction: instructionText,
    ...(googleSearchEnabled ? { tools: [{ googleSearch: {} }] } : {}),
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
        endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
        prefixPaddingMs: 200,
        silenceDurationMs: 500,
      },
    },
    contextWindowCompression: {
      triggerTokens: COMPRESSION_TRIGGER_TOKENS,
      slidingWindow: {
        targetTokens: COMPRESSION_TARGET_TOKENS,
      },
    },
    sessionResumption: trimmedHandle ? { handle: trimmedHandle } : {},
  };

  return {
    model: resolvedModel,
    config,
  };
}

/**
 * Parses protobuf Duration strings such as "60s", "45.5s", or "1200ms" into milliseconds.
 */
export function parseGoAwayTimeLeftMs(timeLeft?: string | null): number {
  if (!timeLeft || typeof timeLeft !== 'string') {
    return 30_000;
  }
  const trimmed = timeLeft.trim();
  const msMatch = trimmed.match(/^(\d+(?:\.\d+)?)ms$/i);
  if (msMatch) {
    return Math.max(0, Math.round(Number(msMatch[1])));
  }
  const secMatch = trimmed.match(/^(\d+(?:\.\d+)?)s$/i);
  if (secMatch) {
    return Math.max(0, Math.round(Number(secMatch[1]) * 1000));
  }
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.round(numeric * 1000);
  }
  return 30_000;
}

/**
 * Classifies whether a WebSocket close reason indicates a definitive API key,
 * billing, or quota error where retrying/falling back cannot succeed.
 */
export function isApiKeyOrQuotaError(reason?: string): boolean {
  const lower = (reason ?? '').toLowerCase();
  return (
    lower.includes('api key') ||
    lower.includes('api_key') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    lower.includes('unauthorized') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('not_found')
  );
}

/**
 * Classifies whether a WebSocket close code / reason represents a non-recoverable
 * configuration or authentication error on a fresh (non-resumed) session.
 */
export function isFatalLiveError(code?: number, reason?: string): boolean {
  if (isApiKeyOrQuotaError(reason)) {
    return true;
  }
  const lower = (reason ?? '').toLowerCase();
  if (lower.includes('invalid_argument')) {
    return true;
  }
  // 1007 = Invalid frame payload / INVALID_ARGUMENT, 1008 = Policy Violation / Auth failure
  if (code === 1007 || code === 1008) {
    return true;
  }
  return false;
}

/**
 * Returns true when an upstream close/error during a sessionResumption attempt
 * should fall back to opening a fresh session and re-seeding memory with captions.
 * Covers expired/rejected handles (e.g., 1011, 1008, 1007) while still bubbling up
 * genuine invalid API key or quota errors.
 */
export function shouldFallbackToFreshSession(
  wasResumingWithHandle: boolean,
  code?: number,
  reason?: string
): boolean {
  if (!wasResumingWithHandle) {
    return false;
  }
  if (isApiKeyOrQuotaError(reason)) {
    return false;
  }
  const lower = (reason ?? '').toLowerCase();
  if (
    code === 1011 ||
    code === 1008 ||
    code === 1007 ||
    lower.includes('resum') ||
    lower.includes('handle') ||
    lower.includes('session not found') ||
    lower.includes('expired')
  ) {
    return true;
  }
  return true;
}

export interface SeedCaptionLine {
  speaker: 'user' | 'model';
  text: string;
}

export interface ClientContentSeedPayload {
  turns: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  turnComplete: boolean;
  seededCount: number;
}

export type SeedMemoryMode = 'reconnect' | 'resume_call';

/**
 * Builds a Gemini Live `sendClientContent` payload from the last N live caption lines
 * so a new or fallback session inherits recent conversation memory.
 *
 * - In `'resume_call'` mode (Start Call with saved chat history): ALWAYS sets
 *   `turnComplete: false` so the AI absorbs the last 30 lines silently without
 *   auto-speaking over the user.
 * - In `'reconnect'` mode (Reconnect fallback): sets `turnComplete: true` only when
 *   the latest line was spoken by the user and `promptReplyIfUserLast` is true.
 */
export function buildCaptionSeedTurns(
  captions: SeedCaptionLine[] | undefined | null,
  options?: {
    maxLines?: number;
    promptReplyIfUserLast?: boolean;
    mode?: SeedMemoryMode;
  }
): ClientContentSeedPayload | null {
  if (!Array.isArray(captions) || captions.length === 0) {
    return null;
  }

  const mode: SeedMemoryMode = options?.mode ?? 'reconnect';
  const maxLines = options?.maxLines ?? (mode === 'resume_call' ? 30 : 20);
  const cleaned = captions
    .filter((c) => c && (c.speaker === 'user' || c.speaker === 'model') && typeof c.text === 'string')
    .map((c) => ({ speaker: c.speaker, text: c.text.trim() }))
    .filter((c) => c.text.length > 0)
    .slice(-maxLines);

  if (cleaned.length === 0) {
    return null;
  }

  const lastSpeaker = cleaned[cleaned.length - 1].speaker;
  const shouldTriggerReply =
    mode === 'resume_call'
      ? false
      : Boolean(options?.promptReplyIfUserLast) && lastSpeaker === 'user';

  const merged: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const line of cleaned) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === line.speaker) {
      prev.parts[0].text = `${prev.parts[0].text}\n${line.text}`;
    } else {
      merged.push({
        role: line.speaker,
        parts: [{ text: line.text }],
      });
    }
  }

  const framingNote =
    mode === 'resume_call'
      ? '[Previous voice call history loaded as memory. Absorb this context silently and wait for me to speak — do not greet from scratch or mention loading memory.]'
      : '[Voice call reconnected cleanly — continue naturally from our recent conversation without mentioning the reconnect.]';

  if (merged[0].role === 'model') {
    merged.unshift({
      role: 'user',
      parts: [{ text: framingNote }],
    });
  } else {
    merged[0].parts[0].text = `${framingNote}\n${merged[0].parts[0].text}`;
  }

  return {
    turns: merged,
    turnComplete: shouldTriggerReply,
    seededCount: cleaned.length,
  };
}
