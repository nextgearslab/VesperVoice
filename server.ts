import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { GenerateContentResponse, LiveServerMessage, Session } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  buildCaptionSeedTurns,
  buildLiveConnectConfig,
  isFatalLiveError,
  parseGoAwayTimeLeftMs,
  resolveApiKey,
  shouldFallbackToFreshSession,
} from './src/server/liveConfig.ts';
import type { SeedCaptionLine, SeedMemoryMode } from './src/server/liveConfig.ts';
import { DEFAULT_LIVE_MODEL_ID, normalizeLiveModelId } from './src/constants/defaultPrompt.ts';
import type { LiveModelId } from './src/constants/defaultPrompt.ts';
import {
  buildOllamaPersonaGeneratorMessages,
  buildPersonaGeneratorSystemInstruction,
  MAX_PERSONA_DESCRIPTION_LENGTH,
  parseGeneratedPersonaPayload,
  PERSONA_GENERATOR_RESPONSE_SCHEMA,
} from './src/server/personaGenerator.ts';
import {
  AiCascadeError,
  getLocalLlmCapabilities,
  runGeminiWithProfileCascade,
  runOllamaJsonCompletion,
} from './src/server/aiCascade.ts';
import {
  buildVoicePreviewRequest,
  extractVoicePreviewAudio,
  VOICE_PREVIEW_MODEL,
  VOICE_PREVIEW_SAMPLE_TEXT,
} from './src/server/voicePreview.ts';
import {
  getStoredVoicePreview,
  listStoredVoicePreviewStatus,
  saveStoredVoicePreview,
} from './src/server/voicePreviewStore.ts';
import { GEMINI_LIVE_VOICES } from './src/constants/personas.ts';
import {
  buildVoicePreviewCacheKey,
  parseForceRefreshFlag,
  validateVoicePreviewAudioBytes,
  VoicePreviewRefreshLimiter,
} from './src/utils/voicePreviewCache.ts';
import { attachDuplexBridge } from './src/server/duplexBridge.ts';
import {
  authenticateWsUpgrade,
  createAuthRouter,
  getUserDecryptedApiKey,
  requireAdmin,
  requireAuth,
} from './src/server/auth.ts';
import type { RequestWithAuth } from './src/server/auth.ts';
import { createAdminRouter } from './src/server/adminRoutes.ts';
import { getBuildInfo } from './src/server/buildInfo.ts';
import { persistPersonaCallEnd } from './src/server/callEndStore.ts';
import { closeDatabase, getPool, initDatabase, isDbConfigured, isDbConnected } from './src/server/db.ts';
import { SLEEP_STALE_USAGE_SESSION_SECONDS } from './src/server/usageSessions.ts';
import {
  sanitizeCallEndDetail,
  shouldReplaceCallEndReason,
} from './src/utils/callEndReason.ts';
import type { CallEndReason } from './src/utils/callEndReason.ts';
import { extractGeminiUsageMetadata } from './src/server/memoryEngine.ts';
import { createStorageRouter } from './src/server/storageRoutes.ts';
import {
  AUDIO_TRANSCRIBE_ATTEMPT_TIMEOUT_MS,
  AUDIO_TRANSCRIBE_MODEL_CHAIN,
  AUDIO_TRANSCRIBE_PROMPT,
  cleanTranscribedText,
  validateTranscribeAudioPayload,
} from './src/utils/audioTranscribe.ts';
import { formatHumanReadableAiError } from './src/utils/aiCascadeProfiles.ts';
import {
  classifyCascadeError,
  isThinkingConfigUnsupportedError,
  resolveThinkingLevelForModel,
} from './src/utils/textChatCascade.ts';
import {
  ALREADY_CONNECTED_RETRY_DELAY_MS,
  decideResumptionFailureAction,
  LIVE_FALLBACK_SEED_MAX_LINES,
  LiveRollingTranscript,
  ROLLOVER_CLOSE_WAIT_TIMEOUT_MS,
  ROLLOVER_PRE_CLOSE_SETTLE_MS,
} from './src/utils/liveRollover.ts';
import {
  isValidIanaTimeZone,
  refreshSystemInstructionLocalTime,
} from './src/utils/memoryHelpers.ts';
import { normalizePersonaThinkingLevel } from './src/utils/personaStorage.ts';
import type { PersonaThinkingLevel } from './src/utils/personaStorage.ts';
import { isStaticAssetRequestPath } from './src/utils/chunkRecovery.ts';
import { isAllowedWsOrigin, redactSensitiveErrorText } from './src/utils/serverHardening.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Dedicated module-scope Live API client using v1beta (required for BidiGenerateContent)
const defaultLiveAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

function getLiveClient(customApiKey?: string | null): {
  client: GoogleGenAI | null;
  source: 'custom' | 'env' | 'none';
} {
  const { apiKey, source } = resolveApiKey(customApiKey, process.env.GEMINI_API_KEY);
  if (!apiKey || source === 'none') {
    return { client: null, source: 'none' };
  }
  if (source === 'custom') {
    return {
      source: 'custom',
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  if (defaultLiveAi) {
    return { client: defaultLiveAi, source: 'env' };
  }
  return {
    source: 'env',
    client: new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    }),
  };
}

// Standard Gemini client for structured text generation (Persona generator)
const defaultTextAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

function getTextClient(customApiKey?: string | null): {
  client: GoogleGenAI | null;
  source: 'custom' | 'env' | 'none';
} {
  const { apiKey, source } = resolveApiKey(customApiKey, process.env.GEMINI_API_KEY);
  if (!apiKey || source === 'none') {
    return { client: null, source: 'none' };
  }
  if (source === 'custom') {
    return {
      source: 'custom',
      client: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  if (defaultTextAi) {
    return { client: defaultTextAi, source: 'env' };
  }
  return {
    source: 'env',
    client: new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    }),
  };
}

// Dedicated module-scope TTS client with v1beta (required for speechConfig on @google/genai >= 3.0)
const defaultTtsAi = process.env.GEMINI_API_KEY?.trim()
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

function getTtsClient(customApiKey?: string | null): {
  client: GoogleGenAI | null;
  source: 'custom' | 'env' | 'none';
} {
  const { apiKey, source } = resolveApiKey(customApiKey, process.env.GEMINI_API_KEY);
  if (!apiKey || source === 'none') {
    return { client: null, source: 'none' };
  }
  if (source === 'custom') {
    return {
      source: 'custom',
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  if (defaultTtsAi) {
    return { client: defaultTtsAi, source: 'env' };
  }
  return {
    source: 'env',
    client: new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    }),
  };
}

interface ClientStartMessage {
  type: 'start';
  personaId?: string;
  startedAt?: string;
  customApiKey?: string;
  liveModel?: string;
  voiceName?: string;
  systemInstruction?: string;
  timeZone?: string;
  googleSearchEnabled?: boolean;
  thinkingLevel?: string | null;
  resumeHandle?: string | null;
  seedCaptions?: SeedCaptionLine[];
  seedMode?: SeedMemoryMode;
  seedMaxLines?: number;
  expectReplyIfUserLast?: boolean;
}

interface ClientAudioMessage {
  type: 'audio';
  data: string;
}

interface ClientAudioStreamEndMessage {
  type: 'audio_stream_end';
}

interface ClientTextMessage {
  type: 'text';
  text: string;
  /** Optional compact user-visible text stored in the 30-line fallback rolling transcript. */
  seedText?: string;
}

interface ClientSilentContextMessage {
  type: 'silent_context';
  text: string;
}

interface ClientVideoFrameMessage {
  type: 'video';
  data: string;
  mimeType?: string;
}

interface ClientUpdateSystemInstructionMessage {
  type: 'update_system_instruction';
  systemInstruction: string;
  timeZone?: string;
}

interface ClientStopMessage {
  type: 'stop';
}

type ClientMessage =
  | ClientStartMessage
  | ClientAudioMessage
  | ClientAudioStreamEndMessage
  | ClientTextMessage
  | ClientSilentContextMessage
  | ClientVideoFrameMessage
  | ClientUpdateSystemInstructionMessage
  | ClientStopMessage;

const LIVE_WS_HEARTBEAT_INTERVAL_MS = 30_000;
const LIVE_WS_HEARTBEAT_MAX_MISSED = 2;
const LIVE_WS_START_TIMEOUT_MS = 30_000;
const LIVE_UPSTREAM_SETUP_TIMEOUT_MS = 20_000;

interface TrackedLiveSession {
  userId: string | null;
  getPersonaId: () => string | null;
  markExternalCallEnd: (reason: CallEndReason, detail?: string | null) => void;
  shutdownForRestart: () => Promise<void>;
}

const activeLiveSessions = new Set<TrackedLiveSession>();
let isServerShuttingDown = false;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function attachLiveBridge(
  clientWs: WebSocket,
  options: {
    userId?: string | null;
    fallbackCustomApiKey?: string | null;
  } = {}
): void {
  const sessionUserId = options.userId ?? null;
  const fallbackCustomApiKey = options.fallbackCustomApiKey ?? null;
  let activeSession: Session | null = null;
  let activeSessionClosePromise: Promise<void> | null = null;
  let resolveActiveSessionClose: (() => void) | null = null;
  let sessionGeneration = 0;
  let userEnded = false;
  let isReconnecting = false;
  let reconnectAttempt = 0;
  let alreadyConnectedRetryCount = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let goAwayTimer: ReturnType<typeof setTimeout> | null = null;
  let setupTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let startTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let missedPongs = 0;
  let goAwayPending = false;
  let modelSpeaking = false;

  let currentPersonaId: string | null = null;
  let hasStartedCall = false;
  let callStartedAtMs: number | null = null;
  let callStartedAtIso: string | null = null;
  let authoritativeEndReason: CallEndReason | null = null;
  let authoritativeEndDetail: string | null = null;
  let authoritativeEndCode: number | null = null;
  let callEndPersisted = false;

  let currentCustomApiKey: string | null = null;
  let currentLiveModel: LiveModelId = DEFAULT_LIVE_MODEL_ID;
  let currentVoiceName: string | null = null;
  let currentSystemInstruction: string | null = null;
  let currentClientTimeZone: string | null = null;
  let currentGoogleSearchEnabled = false;
  let currentThinkingLevel: PersonaThinkingLevel = 'minimal';
  let latestResumptionHandle: string | null = null;
  let seedMemoryMode: SeedMemoryMode = 'reconnect';
  let seedMemoryMaxLines = LIVE_FALLBACK_SEED_MAX_LINES;
  let expectReplyIfUserLast = false;
  const rollingTranscript = new LiveRollingTranscript(LIVE_FALLBACK_SEED_MAX_LINES);

  // Buffer mic audio chunks briefly during silent ~10-minute session handoffs
  const MAX_BUFFERED_CHUNKS = 240;
  const pendingAudioChunks: string[] = [];

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  const setAuthoritativeEnd = (
    reason: CallEndReason,
    detail: string | null = null,
    code: number | null = null
  ) => {
    if (
      authoritativeEndReason === null ||
      shouldReplaceCallEndReason(authoritativeEndReason, reason)
    ) {
      authoritativeEndReason = reason;
      authoritativeEndDetail = sanitizeCallEndDetail(detail);
      authoritativeEndCode = code;
    } else if (authoritativeEndReason === reason) {
      if (!authoritativeEndDetail && detail) {
        authoritativeEndDetail = sanitizeCallEndDetail(detail);
      }
      if (authoritativeEndCode === null && code !== null) {
        authoritativeEndCode = code;
      }
    }
  };

  const persistCallEndOnce = async (
    fallbackReason: CallEndReason,
    fallbackDetail: string | null,
    fallbackCode: number | null,
    source: string
  ): Promise<void> => {
    if (!hasStartedCall || callEndPersisted) return;
    callEndPersisted = true;

    const reason = authoritativeEndReason ?? fallbackReason;
    const detail = authoritativeEndReason
      ? authoritativeEndDetail
      : sanitizeCallEndDetail(fallbackDetail);
    const code = authoritativeEndReason ? authoritativeEndCode : fallbackCode;
    const durationSec =
      callStartedAtMs !== null
        ? Math.max(0, Math.floor((Date.now() - callStartedAtMs) / 1000))
        : null;
    const endedAt = new Date().toISOString();

    if (isDbConnected() && sessionUserId && currentPersonaId) {
      await persistPersonaCallEnd(getPool(), {
        userId: sessionUserId,
        personaId: currentPersonaId,
        record: {
          reason,
          ...(detail ? { detail } : {}),
          endedAt,
          ...(callStartedAtIso ? { startedAt: callStartedAtIso } : {}),
          ...(durationSec !== null ? { durationSec } : {}),
          mode: 'live',
        },
        code,
        source,
      });
    } else {
      console.log(
        `[CallEnd] mode=live user=${sessionUserId ?? 'local'} persona=${currentPersonaId ?? 'unknown'} reason=${reason} code=${code ?? 'none'} durationSec=${durationSec ?? 'unknown'} source=${source}`
      );
    }
  };

  const stopHeartbeatTimer = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    missedPongs = 0;
  };

  const startHeartbeatTimer = () => {
    stopHeartbeatTimer();
    heartbeatTimer = setInterval(() => {
      if (userEnded || isServerShuttingDown || !hasStartedCall || clientWs.readyState !== WebSocket.OPEN) {
        stopHeartbeatTimer();
        return;
      }
      if (authoritativeEndReason === 'tab_closed' || authoritativeEndReason === 'user_ended') {
        stopHeartbeatTimer();
        return;
      }
      if (missedPongs >= LIVE_WS_HEARTBEAT_MAX_MISSED) {
        stopHeartbeatTimer();
        setAuthoritativeEnd('heartbeat_timeout', 'No client heartbeat for 60s', null);
        void persistCallEndOnce(
          'heartbeat_timeout',
          'No client heartbeat for 60s',
          null,
          'live_ws_heartbeat'
        );
        cleanupAll();
        try {
          clientWs.terminate();
        } catch {
          // Ignore terminate errors
        }
        return;
      }
      missedPongs += 1;
      try {
        clientWs.ping();
      } catch {
        // Ignore ping send errors
      }
    }, LIVE_WS_HEARTBEAT_INTERVAL_MS);
  };

  const trackedSession: TrackedLiveSession = {
    userId: sessionUserId,
    getPersonaId: () => currentPersonaId,
    markExternalCallEnd: (reason, detail) => {
      setAuthoritativeEnd(reason, detail ?? null, null);
      if (reason === 'tab_closed' || reason === 'user_ended') {
        callEndPersisted = true;
        stopHeartbeatTimer();
      }
    },
    shutdownForRestart: async () => {
      // Do NOT send a fatal error payload or prematurely persist `server_restarted` for Live 1:
      // closing cleanly with WS code 1012 lets Live 1 clients immediately enter auto-reconnect
      // across brief container swaps (`update.sh`) and only record `server_restarted` if
      // reconnect actually exhausts all retries.
      callEndPersisted = true;
      cleanupAll();
      try {
        if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
          clientWs.close(1012, 'Server restarted / redeployed');
        }
      } catch {
        // Ignore close errors during shutdown
      }
    },
  };
  activeLiveSessions.add(trackedSession);

  startTimeoutTimer = setTimeout(() => {
    startTimeoutTimer = null;
    if (!hasStartedCall && !userEnded && clientWs.readyState === WebSocket.OPEN) {
      cleanupAll();
      try {
        clientWs.close(1008, 'Start timeout');
      } catch {
        // Ignore close errors
      }
    }
  }, LIVE_WS_START_TIMEOUT_MS);

  clientWs.on('pong', () => {
    missedPongs = 0;
  });

  const clearSetupTimeout = () => {
    if (setupTimeoutTimer) {
      clearTimeout(setupTimeoutTimer);
      setupTimeoutTimer = null;
    }
  };

  const clearStartTimeout = () => {
    if (startTimeoutTimer) {
      clearTimeout(startTimeoutTimer);
      startTimeoutTimer = null;
    }
  };

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (goAwayTimer) {
      clearTimeout(goAwayTimer);
      goAwayTimer = null;
    }
    clearSetupTimeout();
  };

  const closeSessionQuietly = (session: Session | null) => {
    if (!session) return;
    try {
      session.close();
    } catch {
      // Ignore close errors during teardown
    }
  };

  const closeActiveSessionAndSettle = async (settleMs: number): Promise<void> => {
    const prev = activeSession;
    const prevClosePromise = activeSessionClosePromise;
    const prevResolve = resolveActiveSessionClose;
    activeSession = null;
    activeSessionClosePromise = null;
    resolveActiveSessionClose = null;
    modelSpeaking = false;

    if (!prev) {
      return;
    }

    closeSessionQuietly(prev);
    if (prevClosePromise) {
      await Promise.race([prevClosePromise, sleep(ROLLOVER_CLOSE_WAIT_TIMEOUT_MS)]);
    }
    prevResolve?.();

    if (settleMs > 0 && !userEnded && clientWs.readyState === WebSocket.OPEN) {
      await sleep(settleMs);
    }
  };

  const cleanupAll = () => {
    userEnded = true;
    clearTimers();
    clearStartTimeout();
    stopHeartbeatTimer();
    pendingAudioChunks.length = 0;
    const prev = activeSession;
    const prevResolve = resolveActiveSessionClose;
    activeSession = null;
    activeSessionClosePromise = null;
    resolveActiveSessionClose = null;
    sessionGeneration += 1;
    alreadyConnectedRetryCount = 0;
    rollingTranscript.clear();
    closeSessionQuietly(prev);
    prevResolve?.();
  };

  const flushPendingAudio = (session: Session) => {
    while (pendingAudioChunks.length > 0) {
      const chunk = pendingAudioChunks.shift();
      if (!chunk) continue;
      try {
        session.sendRealtimeInput({
          audio: {
            data: chunk,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch {
        break;
      }
    }
  };

  const scheduleReconnect = (
    reason: string,
    immediate = false,
    forceFresh = false,
    customDelayMs?: number
  ) => {
    if (userEnded || clientWs.readyState !== WebSocket.OPEN) {
      return;
    }
    if (isReconnecting && !immediate && !forceFresh && customDelayMs === undefined) {
      return;
    }
    isReconnecting = true;
    goAwayPending = false;
    clearTimers();

    if (forceFresh) {
      alreadyConnectedRetryCount = 0;
      latestResumptionHandle = null;
      sendJson(clientWs, {
        type: 'resumption_handle',
        handle: null,
        resumable: false,
      });
    }

    const isGoAwayRollover = reason.startsWith('go_away');
    sendJson(clientWs, {
      type: 'status',
      status: isGoAwayRollover ? 'rolling_over' : 'reconnecting',
      reason,
    });

    const delayMs =
      typeof customDelayMs === 'number' && Number.isFinite(customDelayMs) && customDelayMs >= 0
        ? customDelayMs
        : immediate || forceFresh
          ? 150
          : Math.min(4000, 400 * Math.pow(2, Math.min(reconnectAttempt, 4)));
    reconnectAttempt += 1;

    if (reconnectAttempt > 8) {
      setAuthoritativeEnd(
        'network_dropped',
        'Lost connection to Gemini Live after multiple reconnect attempts',
        null
      );
      void persistCallEndOnce(
        'network_dropped',
        'Lost connection to Gemini Live after multiple reconnect attempts',
        null,
        'live_ws_reconnect_limit'
      );
      sendJson(clientWs, {
        type: 'error',
        message: 'Lost connection to Gemini Live after multiple reconnect attempts.',
        endReason: 'network_dropped',
        fatal: true,
      });
      cleanupAll();
      return;
    }

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectUpstream(true, forceFresh);
    }, delayMs);
  };

  const connectUpstream = async (isSilentResume: boolean, forceFresh = false) => {
    if (userEnded || clientWs.readyState !== WebSocket.OPEN) {
      return;
    }

    const { client, source } = getLiveClient(currentCustomApiKey);
    if (!client) {
      sendJson(clientWs, {
        type: 'error',
        message:
          'No Gemini API key configured. Open Settings to paste your API key, or configure GEMINI_API_KEY on the server.',
        fatal: true,
      });
      return;
    }

    const myGen = ++sessionGeneration;
    rollingTranscript.finalizeAll();

    // Explicitly close and await the previous upstream Gemini Live WebSocket (plus a brief
    // settle pause) BEFORE opening the new upstream socket so sessionResumption never races
    // Google's active session lock with code 1008 ("already connected to an existing client").
    if (activeSession) {
      await closeActiveSessionAndSettle(ROLLOVER_PRE_CLOSE_SETTLE_MS);
      if (myGen !== sessionGeneration || userEnded || clientWs.readyState !== WebSocket.OPEN) {
        return;
      }
    }

    // Refresh "Current local date & time" using the client's real IANA timezone on every
    // initial connect, goAway rollover, and reconnect (never overwriting with container UTC).
    const refreshedInstruction = refreshSystemInstructionLocalTime(
      currentSystemInstruction,
      currentClientTimeZone,
      new Date()
    );
    currentSystemInstruction = refreshedInstruction;

    const resumeHandleToUse = forceFresh ? null : latestResumptionHandle;
    const attemptingResumeWithHandle = Boolean(resumeHandleToUse);
    const isMidCallFreshFallback = isSilentResume && !attemptingResumeWithHandle;
    const seedLinesForFreshSetup = !attemptingResumeWithHandle
      ? rollingTranscript.getFallbackSeedLines(LIVE_FALLBACK_SEED_MAX_LINES)
      : [];
    const shouldSeedOnFreshSetup = seedLinesForFreshSetup.length > 0;

    const { model, config } = buildLiveConnectConfig({
      model: currentLiveModel,
      voiceName: currentVoiceName,
      systemInstruction: currentSystemInstruction,
      googleSearchEnabled: currentGoogleSearchEnabled,
      thinkingLevel: currentThinkingLevel,
      resumeHandle: resumeHandleToUse,
    });

    let settledSetup = false;
    let finalizedConnected = false;
    let appliedFreshSeed = false;
    let fallbackTriggered = false;
    let setupTimedOut = false;

    let resolveThisSessionClose: (() => void) | null = null;
    const thisSessionClosePromise = new Promise<void>((resolve) => {
      resolveThisSessionClose = resolve;
    });
    const markThisSessionClosed = () => {
      const fn = resolveThisSessionClose;
      resolveThisSessionClose = null;
      fn?.();
    };

    const detachCurrentActiveSession = () => {
      const prev = activeSession;
      const prevResolve = resolveActiveSessionClose;
      activeSession = null;
      activeSessionClosePromise = null;
      resolveActiveSessionClose = null;
      modelSpeaking = false;
      closeSessionQuietly(prev);
      prevResolve?.();
    };

    const triggerResumptionRetrySameHandle = (reason: string) => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      clearSetupTimeout();
      alreadyConnectedRetryCount += 1;
      detachCurrentActiveSession();
      scheduleReconnect(reason, true, false, ALREADY_CONNECTED_RETRY_DELAY_MS);
    };

    const triggerResumptionFallback = (reason: string) => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      clearSetupTimeout();
      alreadyConnectedRetryCount = 0;
      detachCurrentActiveSession();
      scheduleReconnect(reason, true, true);
    };

    const applyFreshSeedIfNeeded = (
      session: Session
    ): { seededCount: number; seededTranscript: SeedCaptionLine[] } => {
      if (!shouldSeedOnFreshSetup || appliedFreshSeed) {
        return { seededCount: 0, seededTranscript: [] };
      }
      appliedFreshSeed = true;
      const effectiveMode: SeedMemoryMode = isMidCallFreshFallback ? 'reconnect' : seedMemoryMode;
      const effectiveMaxLines = isMidCallFreshFallback
        ? LIVE_FALLBACK_SEED_MAX_LINES
        : seedMemoryMaxLines;
      const shouldPromptReply = isMidCallFreshFallback
        ? !forceFresh && expectReplyIfUserLast
        : expectReplyIfUserLast;

      const payload = buildCaptionSeedTurns(seedLinesForFreshSetup, {
        maxLines: effectiveMaxLines,
        promptReplyIfUserLast: shouldPromptReply,
        mode: effectiveMode,
      });
      // Reset one-shot manual-reconnect reply flag, while preserving rollingTranscript for future rollovers
      expectReplyIfUserLast = false;
      if (!payload) {
        return { seededCount: 0, seededTranscript: [] };
      }
      const seededTranscript = seedLinesForFreshSetup
        .filter((line) => line && (line.speaker === 'user' || line.speaker === 'model') && typeof line.text === 'string')
        .map((line) => ({ speaker: line.speaker, text: line.text.trim() }))
        .filter((line) => line.text.length > 0)
        .slice(-effectiveMaxLines);
      sendJson(clientWs, {
        type: 'status',
        status: 'loading_memory',
        seededLines: payload.seededCount,
        fallbackFresh: isMidCallFreshFallback,
      });
      try {
        session.sendClientContent({
          turns: payload.turns,
          turnComplete: payload.turnComplete,
        });
        return { seededCount: payload.seededCount, seededTranscript };
      } catch {
        return { seededCount: 0, seededTranscript: [] };
      }
    };

    const finalizeConnectedSession = (session: Session) => {
      if (finalizedConnected) return;
      finalizedConnected = true;
      const { seededCount: seededLines, seededTranscript } = applyFreshSeedIfNeeded(session);
      flushPendingAudio(session);
      sendJson(clientWs, {
        type: 'status',
        status: 'connected',
        resumed: isSilentResume && attemptingResumeWithHandle,
        reseeded: seededLines > 0,
        fallbackFresh: isMidCallFreshFallback,
        seededLines,
        ...(seededLines > 0 ? { seededTranscript } : {}),
        keySource: source,
        model,
        thinkingLevel: model === 'gemini-live-1' ? currentThinkingLevel : 'minimal',
      });
    };

    clearSetupTimeout();
    setupTimeoutTimer = setTimeout(() => {
      setupTimeoutTimer = null;
      if (
        myGen !== sessionGeneration ||
        settledSetup ||
        userEnded ||
        fallbackTriggered ||
        clientWs.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      setupTimedOut = true;
      sessionGeneration += 1;
      detachCurrentActiveSession();
      markThisSessionClosed();
      scheduleReconnect('connect_timeout', false, false);
    }, LIVE_UPSTREAM_SETUP_TIMEOUT_MS);

    try {
      const nextSession = await client.live.connect({
        model,
        config,
        callbacks: {
          onopen: () => {
            if (myGen !== sessionGeneration || userEnded || setupTimedOut) {
              return;
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (myGen !== sessionGeneration || userEnded || setupTimedOut) {
              return;
            }

            if (message.setupComplete) {
              settledSetup = true;
              clearSetupTimeout();
              isReconnecting = false;
              reconnectAttempt = 0;
              alreadyConnectedRetryCount = 0;

              if (activeSession) {
                finalizeConnectedSession(activeSession);
              }
            }

            if (message.sessionResumptionUpdate) {
              const update = message.sessionResumptionUpdate;
              if (update.newHandle && update.newHandle.trim().length > 0) {
                latestResumptionHandle = update.newHandle.trim();
                alreadyConnectedRetryCount = 0;
                sendJson(clientWs, {
                  type: 'resumption_handle',
                  handle: latestResumptionHandle,
                  resumable: update.resumable !== false,
                });
              }
            }

            if (message.goAway) {
              const timeLeftMs = parseGoAwayTimeLeftMs(message.goAway.timeLeft);
              goAwayPending = true;
              sendJson(clientWs, {
                type: 'go_away',
                timeLeftMs,
                rawTimeLeft: message.goAway.timeLeft ?? null,
              });
              sendJson(clientWs, {
                type: 'status',
                status: 'rolling_over',
                reason: 'go_away',
              });
              if (!modelSpeaking) {
                scheduleReconnect('go_away', true, false);
              } else if (!goAwayTimer) {
                const safetyDelay = Math.max(500, Math.min(timeLeftMs - 5000, 12_000));
                goAwayTimer = setTimeout(() => {
                  goAwayTimer = null;
                  if (goAwayPending && !userEnded) {
                    scheduleReconnect('go_away_deadline', true, false);
                  }
                }, safetyDelay);
              }
            }

            if (message.toolCall) {
              sendJson(clientWs, {
                type: 'searching',
                queries: [],
              });
            }

            if (message.usageMetadata) {
              const rawTotalTokens = message.usageMetadata.totalTokenCount;
              const reportedTotalTokenCount =
                typeof rawTotalTokens === 'number' && Number.isFinite(rawTotalTokens)
                  ? Math.max(0, Math.floor(rawTotalTokens))
                  : null;
              const rawPromptTokens = message.usageMetadata.promptTokenCount;
              const promptTokenCount =
                typeof rawPromptTokens === 'number' && Number.isFinite(rawPromptTokens)
                  ? Math.max(0, Math.floor(rawPromptTokens))
                  : null;
              const rawResponseTokens = message.usageMetadata.responseTokenCount;
              const responseTokenCount =
                typeof rawResponseTokens === 'number' && Number.isFinite(rawResponseTokens)
                  ? Math.max(0, Math.floor(rawResponseTokens))
                  : null;
              const totalTokens = reportedTotalTokenCount ?? promptTokenCount;
              const rawThoughtsTokens = message.usageMetadata.thoughtsTokenCount;
              const thoughtsTokenCount =
                typeof rawThoughtsTokens === 'number' && Number.isFinite(rawThoughtsTokens)
                  ? Math.max(0, Math.floor(rawThoughtsTokens))
                  : null;
              if (
                totalTokens !== null ||
                promptTokenCount !== null ||
                responseTokenCount !== null ||
                thoughtsTokenCount !== null
              ) {
                sendJson(clientWs, {
                  type: 'usage',
                  totalTokenCount: totalTokens,
                  reportedTotalTokenCount,
                  promptTokenCount,
                  responseTokenCount,
                  thoughtsTokenCount,
                });
              }
            }

            const content = message.serverContent;
            if (content) {
              if (content.groundingMetadata) {
                const gm = content.groundingMetadata;
                const hasGrounding =
                  (Array.isArray(gm.webSearchQueries) && gm.webSearchQueries.length > 0) ||
                  (Array.isArray(gm.groundingChunks) && gm.groundingChunks.length > 0) ||
                  Boolean(gm.searchEntryPoint);
                if (hasGrounding) {
                  sendJson(clientWs, {
                    type: 'grounding',
                    queries: Array.isArray(gm.webSearchQueries)
                      ? gm.webSearchQueries.slice(0, 3)
                      : [],
                  });
                }
              }

              if (content.interrupted) {
                modelSpeaking = false;
                rollingTranscript.finalizeModelTurn();
                sendJson(clientWs, { type: 'interrupted' });
              }

              if (content.interimInputTranscription?.text) {
                sendJson(clientWs, {
                  type: 'interim_input_transcript',
                  text: content.interimInputTranscription.text,
                });
              }

              if (content.inputTranscription?.text) {
                rollingTranscript.appendInputTranscript(
                  content.inputTranscription.text,
                  Boolean(content.inputTranscription.finished)
                );
                sendJson(clientWs, {
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                  finished: Boolean(content.inputTranscription.finished),
                });
              }

              if (content.outputTranscription?.text) {
                rollingTranscript.appendOutputTranscript(
                  content.outputTranscription.text,
                  Boolean(content.outputTranscription.finished)
                );
                sendJson(clientWs, {
                  type: 'output_transcript',
                  text: content.outputTranscription.text,
                  finished: Boolean(content.outputTranscription.finished),
                });
              }

              const parts = content.modelTurn?.parts ?? [];
              let emittedAudio = false;
              for (const part of parts) {
                if (part.inlineData?.data) {
                  emittedAudio = true;
                  modelSpeaking = true;
                  sendJson(clientWs, {
                    type: 'audio',
                    data: part.inlineData.data,
                  });
                }
              }

              if (!emittedAudio && (content.modelTurn || content.generationComplete)) {
                sendJson(clientWs, { type: 'model_activity' });
              }

              if (
                content.interactionStatus === 'IN_PROGRESS' ||
                content.interactionStatus === 'IDLE'
              ) {
                sendJson(clientWs, {
                  type: 'interaction_status',
                  status: content.interactionStatus,
                });
              }

              if (content.turnComplete) {
                modelSpeaking = false;
                rollingTranscript.finalizeModelTurn();
                sendJson(clientWs, { type: 'turn_complete' });
                if (goAwayPending && !userEnded) {
                  scheduleReconnect('go_away_turn_complete', true, false);
                }
              }
            }
          },
          onerror: (errEvent) => {
            if (myGen !== sessionGeneration || userEnded || setupTimedOut) {
              return;
            }
            const errMessage =
              errEvent && typeof errEvent === 'object' && 'message' in errEvent
                ? String((errEvent as { message?: unknown }).message ?? '')
                : 'Upstream Gemini Live connection error.';
            const failureAction = decideResumptionFailureAction({
              attemptingResumeWithHandle,
              settledSetup,
              reason: errMessage,
              alreadyConnectedRetryCount,
              shouldFallbackToFresh: shouldFallbackToFreshSession(
                attemptingResumeWithHandle && !settledSetup,
                undefined,
                errMessage
              ),
            });
            if (failureAction === 'retry_same_handle') {
              triggerResumptionRetrySameHandle('resumption_already_connected_retry');
              return;
            }
            if (failureAction === 'fallback_fresh') {
              triggerResumptionFallback('resumption_rejected');
              return;
            }
            if (isFatalLiveError(undefined, errMessage)) {
              clearSetupTimeout();
              const safeFatalMsg =
                redactSensitiveErrorText(errMessage, 220) ||
                'Invalid API key or Gemini Live configuration error.';
              setAuthoritativeEnd('upstream_closed', safeFatalMsg, null);
              void persistCallEndOnce(
                'upstream_closed',
                safeFatalMsg,
                null,
                'live_ws_upstream_error'
              );
              sendJson(clientWs, {
                type: 'error',
                message: safeFatalMsg,
                endReason: 'upstream_closed',
                fatal: true,
              });
              cleanupAll();
            }
          },
          onclose: (closeEvent) => {
            // Always resolve close waiter even when this generation was intentionally superseded
            markThisSessionClosed();
            if (myGen !== sessionGeneration || userEnded || setupTimedOut) {
              return;
            }
            clearSetupTimeout();
            const code = closeEvent?.code;
            const rawReason = closeEvent?.reason ?? '';
            const reason = redactSensitiveErrorText(rawReason, 220);

            const failureAction = decideResumptionFailureAction({
              attemptingResumeWithHandle,
              settledSetup,
              code,
              reason: rawReason,
              alreadyConnectedRetryCount,
              shouldFallbackToFresh: shouldFallbackToFreshSession(
                attemptingResumeWithHandle && !settledSetup,
                code,
                rawReason
              ),
            });

            if (failureAction === 'retry_same_handle') {
              sendJson(clientWs, {
                type: 'ws_close',
                code: typeof code === 'number' ? code : null,
                reason,
                willReconnect: true,
                fallbackFresh: false,
                retryingHandle: true,
              });
              triggerResumptionRetrySameHandle('resumption_already_connected_retry');
              return;
            }

            // Fallback: if server rejects session resumption (e.g. close code 1011/1008)
            // before the resumed session settles, open a fresh session and re-seed memory
            // from the last 30 live transcript lines via sendClientContent.
            if (failureAction === 'fallback_fresh') {
              sendJson(clientWs, {
                type: 'ws_close',
                code: typeof code === 'number' ? code : null,
                reason,
                willReconnect: true,
                fallbackFresh: true,
                retryingHandle: false,
              });
              triggerResumptionFallback('resumption_rejected');
              return;
            }

            if (isFatalLiveError(code, rawReason)) {
              const readable =
                reason ||
                (code === 1008
                  ? 'Authentication failed. Check your Gemini API key in Settings.'
                  : `Gemini Live rejected the session (code ${code}).`);
              const upstreamDetail =
                typeof code === 'number' ? `code ${code} · ${readable}` : readable;
              setAuthoritativeEnd(
                'upstream_closed',
                upstreamDetail,
                typeof code === 'number' ? code : null
              );
              void persistCallEndOnce(
                'upstream_closed',
                upstreamDetail,
                typeof code === 'number' ? code : null,
                'live_ws_upstream_close'
              );
              sendJson(clientWs, {
                type: 'ws_close',
                code: typeof code === 'number' ? code : null,
                reason: readable,
                willReconnect: false,
                fallbackFresh: false,
                retryingHandle: false,
              });
              sendJson(clientWs, {
                type: 'error',
                message: readable,
                code: typeof code === 'number' ? code : undefined,
                endReason: 'upstream_closed',
                fatal: true,
              });
              cleanupAll();
              return;
            }

            // Unexpected WebSocket close (e.g., ~10-minute server timeout or transient drop)
            sendJson(clientWs, {
              type: 'ws_close',
              code: typeof code === 'number' ? code : null,
              reason,
              willReconnect: true,
              fallbackFresh: false,
              retryingHandle: false,
            });
            activeSession = null;
            activeSessionClosePromise = null;
            resolveActiveSessionClose = null;
            modelSpeaking = false;
            scheduleReconnect('socket_closed', false, false);
          },
        },
      });

      if (myGen !== sessionGeneration || userEnded || setupTimedOut) {
        closeSessionQuietly(nextSession);
        markThisSessionClosed();
        return;
      }

      activeSession = nextSession;
      activeSessionClosePromise = thisSessionClosePromise;
      resolveActiveSessionClose = markThisSessionClosed;

      if (settledSetup) {
        clearSetupTimeout();
        finalizeConnectedSession(nextSession);
      }
    } catch (err) {
      markThisSessionClosed();
      if (myGen !== sessionGeneration || userEnded || fallbackTriggered || setupTimedOut) {
        return;
      }
      clearSetupTimeout();
      const rawMessage = err instanceof Error ? err.message : 'Failed to connect to Gemini Live.';
      const safeMessage =
        redactSensitiveErrorText(rawMessage, 220) || 'Failed to connect to Gemini Live.';

      const failureAction = decideResumptionFailureAction({
        attemptingResumeWithHandle,
        settledSetup,
        reason: rawMessage,
        alreadyConnectedRetryCount,
        shouldFallbackToFresh: shouldFallbackToFreshSession(
          attemptingResumeWithHandle,
          undefined,
          rawMessage
        ),
      });
      if (failureAction === 'retry_same_handle') {
        triggerResumptionRetrySameHandle('resumption_already_connected_retry');
        return;
      }
      if (failureAction === 'fallback_fresh') {
        triggerResumptionFallback('resumption_connect_failed');
        return;
      }

      if (isFatalLiveError(undefined, rawMessage)) {
        setAuthoritativeEnd('upstream_closed', safeMessage, null);
        void persistCallEndOnce('upstream_closed', safeMessage, null, 'live_ws_connect_fatal');
        sendJson(clientWs, {
          type: 'error',
          message: safeMessage,
          endReason: 'upstream_closed',
          fatal: true,
        });
        cleanupAll();
        return;
      }
      if (isSilentResume || latestResumptionHandle) {
        scheduleReconnect('connect_retry', false, false);
      } else {
        setAuthoritativeEnd('error', safeMessage, null);
        void persistCallEndOnce('error', safeMessage, null, 'live_ws_connect_error');
        sendJson(clientWs, {
          type: 'error',
          message: safeMessage,
          endReason: 'error',
          fatal: true,
        });
        cleanupAll();
      }
    }
  };

  clientWs.on('message', (raw) => {
    missedPongs = 0;
    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }

    if (parsed.type === 'start') {
      clearTimers();
      clearStartTimeout();
      userEnded = false;
      isReconnecting = false;
      reconnectAttempt = 0;
      alreadyConnectedRetryCount = 0;
      goAwayPending = false;
      const incomingPersonaId =
        typeof parsed.personaId === 'string' && parsed.personaId.trim().length > 0
          ? parsed.personaId.trim().slice(0, 120)
          : null;
      if (incomingPersonaId) {
        currentPersonaId = incomingPersonaId;
      }
      const parsedStartMs =
        typeof parsed.startedAt === 'string' ? Date.parse(parsed.startedAt) : NaN;
      if (Number.isFinite(parsedStartMs) && parsedStartMs > 0) {
        callStartedAtMs = parsedStartMs;
        callStartedAtIso = new Date(parsedStartMs).toISOString();
      } else if (callStartedAtMs === null) {
        callStartedAtMs = Date.now();
        callStartedAtIso = new Date(callStartedAtMs).toISOString();
      }
      hasStartedCall = true;
      callEndPersisted = false;
      authoritativeEndReason = null;
      authoritativeEndDetail = null;
      authoritativeEndCode = null;
      startHeartbeatTimer();
      currentCustomApiKey =
        typeof parsed.customApiKey === 'string' && parsed.customApiKey.trim().length > 0
          ? parsed.customApiKey.trim()
          : typeof fallbackCustomApiKey === 'string' && fallbackCustomApiKey.trim().length > 0
            ? fallbackCustomApiKey.trim()
            : null;
      currentLiveModel = normalizeLiveModelId(parsed.liveModel);
      currentVoiceName =
        typeof parsed.voiceName === 'string' && parsed.voiceName.trim().length > 0
          ? parsed.voiceName.trim()
          : null;
      currentClientTimeZone = isValidIanaTimeZone(parsed.timeZone)
        ? parsed.timeZone.trim()
        : null;
      currentSystemInstruction =
        typeof parsed.systemInstruction === 'string' ? parsed.systemInstruction : null;
      currentGoogleSearchEnabled = parsed.googleSearchEnabled === true;
      currentThinkingLevel = normalizePersonaThinkingLevel(parsed.thinkingLevel);
      latestResumptionHandle =
        typeof parsed.resumeHandle === 'string' && parsed.resumeHandle.trim().length > 0
          ? parsed.resumeHandle.trim()
          : null;
      seedMemoryMode = parsed.seedMode === 'resume_call' ? 'resume_call' : 'reconnect';
      seedMemoryMaxLines =
        typeof parsed.seedMaxLines === 'number' && parsed.seedMaxLines > 0
          ? Math.min(LIVE_FALLBACK_SEED_MAX_LINES, Math.floor(parsed.seedMaxLines))
          : LIVE_FALLBACK_SEED_MAX_LINES;
      rollingTranscript.seedFromInitial(
        Array.isArray(parsed.seedCaptions) && parsed.seedCaptions.length > 0
          ? parsed.seedCaptions.slice(-seedMemoryMaxLines)
          : null
      );
      expectReplyIfUserLast =
        seedMemoryMode === 'resume_call' ? false : Boolean(parsed.expectReplyIfUserLast);

      const isReconnectFlow = Boolean(
        latestResumptionHandle || (rollingTranscript.size() > 0 && seedMemoryMode === 'reconnect')
      );
      sendJson(clientWs, {
        type: 'status',
        status: isReconnectFlow ? 'reconnecting' : 'connecting',
      });
      void connectUpstream(isReconnectFlow, !latestResumptionHandle);
      return;
    }

    if (parsed.type === 'audio') {
      if (userEnded || !parsed.data) return;
      if (activeSession && !isReconnecting) {
        try {
          activeSession.sendRealtimeInput({
            audio: {
              data: parsed.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          if (pendingAudioChunks.length < MAX_BUFFERED_CHUNKS) {
            pendingAudioChunks.push(parsed.data);
          }
        }
      } else {
        if (pendingAudioChunks.length >= MAX_BUFFERED_CHUNKS) {
          pendingAudioChunks.shift();
        }
        pendingAudioChunks.push(parsed.data);
      }
      return;
    }

    if (parsed.type === 'audio_stream_end') {
      if (userEnded || !activeSession || isReconnecting) return;
      try {
        activeSession.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore transient write errors
      }
      return;
    }

    if (parsed.type === 'text') {
      const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
      if (userEnded || !text || !activeSession || isReconnecting) return;
      const seedText =
        typeof parsed.seedText === 'string' && parsed.seedText.trim().length > 0
          ? parsed.seedText.trim()
          : text;
      try {
        activeSession.sendRealtimeInput({ text });
        rollingTranscript.appendUserText(seedText);
      } catch {
        // Ignore transient write errors
      }
      return;
    }

    if (parsed.type === 'silent_context') {
      const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, 2500) : '';
      if (
        userEnded ||
        !text ||
        !activeSession ||
        isReconnecting ||
        modelSpeaking ||
        goAwayPending
      ) {
        return;
      }
      try {
        activeSession.sendClientContent({
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[Vesper Live] Non-fatal silent_context send failed:', msg);
      }
      return;
    }

    if (parsed.type === 'video') {
      const data = typeof parsed.data === 'string' ? parsed.data.trim() : '';
      if (userEnded || !data || !activeSession || isReconnecting) return;
      try {
        activeSession.sendRealtimeInput({
          video: {
            data,
            mimeType: parsed.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/jpeg',
          },
        });
      } catch {
        // Ignore transient write errors
      }
      return;
    }

    if (parsed.type === 'update_system_instruction') {
      if (isValidIanaTimeZone(parsed.timeZone)) {
        currentClientTimeZone = parsed.timeZone.trim();
      }
      const nextInstruction =
        refreshSystemInstructionLocalTime(
          parsed.systemInstruction,
          currentClientTimeZone,
          new Date()
        ) ?? parsed.systemInstruction;
      currentSystemInstruction = nextInstruction;
      if (activeSession && !isReconnecting) {
        try {
          const maybeUpdate = activeSession as Session & {
            sendContextUpdate?: (params: { systemInstruction?: string }) => void;
          };
          if (typeof maybeUpdate.sendContextUpdate === 'function') {
            maybeUpdate.sendContextUpdate({ systemInstruction: nextInstruction });
          }
        } catch {
          // Will apply on next reconnect if live update is unavailable
        }
      }
      return;
    }

    if (parsed.type === 'stop') {
      setAuthoritativeEnd('user_ended', null, 1000);
      void persistCallEndOnce('user_ended', null, 1000, 'live_ws_stop');
      cleanupAll();
      sendJson(clientWs, { type: 'status', status: 'disconnected' });
    }
  });

  clientWs.on('close', (code) => {
    activeLiveSessions.delete(trackedSession);
    const closeCode = typeof code === 'number' && Number.isFinite(code) ? code : null;
    if (hasStartedCall && !callEndPersisted && !isServerShuttingDown) {
      void persistCallEndOnce(
        'network_dropped',
        closeCode && closeCode !== 1000 && closeCode !== 1005 ? `code ${closeCode}` : null,
        closeCode,
        'live_ws_close'
      );
    }
    cleanupAll();
  });

  clientWs.on('error', () => {
    activeLiveSessions.delete(trackedSession);
    if (hasStartedCall && !callEndPersisted && !isServerShuttingDown) {
      void persistCallEndOnce('network_dropped', 'WebSocket error', null, 'live_ws_error');
    }
    cleanupAll();
  });
}

async function startServer(): Promise<void> {
  await initDatabase();

  const app = express();
  app.set('trust proxy', 1);

  // Route-specific body limits BEFORE global 64kb JSON parser:
  // - POST /api/import supports up to 25mb for full-history multi-persona backups
  // - /api/personas routes (including POST /api/personas/:id/messages) allow up to 2mb for base64 JPEG thumbnails
  app.use('/api/import', express.json({ limit: '25mb' }));
  app.use('/api/transcribe-audio', express.json({ limit: '4mb' }));
  app.use('/api/personas', express.json({ limit: '2mb' }));
  app.use('/api/settings', express.json({ limit: '256kb' }));
  app.use(express.json({ limit: '64kb' }));

  const buildInfo = getBuildInfo();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasDefaultApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      dbConnected: isDbConnected(),
      authEnabled: isDbConfigured(),
      buildSha: buildInfo.buildSha,
      buildTime: buildInfo.buildTime,
    });
  });

  // Public auth endpoints
  app.use('/api/auth', createAuthRouter());

  // Safe read-only local LLM capability metadata (never exposes internal URLs)
  app.get('/api/ai/capabilities', requireAuth, (_req: RequestWithAuth, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getLocalLlmCapabilities());
  });

  // Protected persona generator (profile: persona_gen; explicit opt-in provider: 'ollama', zero silent fallback)
  app.post('/api/personas/generate', requireAuth, async (req: RequestWithAuth, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawDescription = typeof body.description === 'string' ? body.description.trim() : '';
    const provider: 'gemini' | 'ollama' = body.provider === 'ollama' ? 'ollama' : 'gemini';
    const clientCustomApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';

    if (!rawDescription) {
      res.status(400).json({ error: 'Describe a vibe, character, or dynamic first.' });
      return;
    }

    if (rawDescription.length > MAX_PERSONA_DESCRIPTION_LENGTH) {
      res.status(400).json({
        error: `Keep your description under ${MAX_PERSONA_DESCRIPTION_LENGTH} characters.`,
      });
      return;
    }

    if (provider === 'ollama') {
      try {
        const result = await runOllamaJsonCompletion({
          profile: 'persona_gen',
          messages: buildOllamaPersonaGeneratorMessages(rawDescription),
          parseResult: parseGeneratedPersonaPayload,
        });
        res.json({
          ...result.value,
          persona: result.value,
          modelUsed: result.modelUsed,
          provider: 'ollama',
          keySource: 'ollama',
          model: result.modelUsed,
          attemptsSummary: result.attemptsSummary,
        });
      } catch (err) {
        if (err instanceof AiCascadeError) {
          res.status(err.httpStatus).json({
            error: err.userMessage,
            provider: 'ollama',
            canTryLocal: false,
            attemptsSummary: err.attemptsSummary,
          });
          return;
        }
        res.status(502).json({
          error: 'Could not generate persona with local model. Please try again.',
          provider: 'ollama',
          canTryLocal: false,
        });
      }
      return;
    }

    const rawCustomApiKey =
      clientCustomApiKey || (await getUserDecryptedApiKey(req.authUser?.id)) || '';

    const { client, source } = getTextClient(rawCustomApiKey);
    if (!client) {
      const localCaps = getLocalLlmCapabilities();
      res.status(400).json({
        error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
        provider: 'gemini',
        canTryLocal: localCaps.ollamaAvailable,
      });
      return;
    }

    try {
      const result = await runGeminiWithProfileCascade({
        client,
        profile: 'persona_gen',
        contents: `Design a Discord voice call persona for this description:\n${rawDescription}`,
        useLightweightThinking: true,
        config: {
          systemInstruction: buildPersonaGeneratorSystemInstruction(),
          responseMimeType: 'application/json',
          responseSchema: PERSONA_GENERATOR_RESPONSE_SCHEMA,
        },
        parseResult: (response) => parseGeneratedPersonaPayload(response.text ?? ''),
      });

      res.json({
        ...result.value,
        persona: result.value,
        modelUsed: result.modelUsed,
        provider: 'gemini',
        keySource: source,
        model: result.modelUsed,
        attemptsSummary: result.attemptsSummary,
      });
    } catch (err) {
      const localCaps = getLocalLlmCapabilities();
      if (err instanceof AiCascadeError) {
        res.status(err.httpStatus).json({
          error: err.userMessage,
          provider: 'gemini',
          canTryLocal:
            localCaps.ollamaAvailable &&
            err.category !== 'auth' &&
            err.category !== 'bad_request',
          attemptsSummary: err.attemptsSummary,
        });
        return;
      }
      res.status(502).json({
        error: 'Could not reach Gemini right now. Please try again.',
        provider: 'gemini',
        canTryLocal: localCaps.ollamaAvailable,
      });
    }
  });

  const voicePreviewRefreshLimiter = new VoicePreviewRefreshLimiter();

  app.get('/api/voices/preview/status', requireAuth, async (_req: RequestWithAuth, res) => {
    try {
      const status = await listStoredVoicePreviewStatus(
        VOICE_PREVIEW_MODEL,
        VOICE_PREVIEW_SAMPLE_TEXT
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...status,
        totalVoices: GEMINI_LIVE_VOICES.length,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to read voice preview cache status.';
      console.warn(`[Vesper Voice Preview] Status read failed: ${message}`);
      res.status(500).json({ error: 'Could not read voice preview cache status.' });
    }
  });

  app.post('/api/voices/preview', requireAuth, async (req: RequestWithAuth, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const previewReq = buildVoicePreviewRequest(body.voiceName);
    if (!previewReq) {
      res.status(400).json({ error: 'Select a valid Gemini Live voice to preview.' });
      return;
    }

    const forceRefresh = parseForceRefreshFlag(req.query.refresh, body.forceRefresh);
    const cacheKey = buildVoicePreviewCacheKey(
      previewReq.voiceName,
      previewReq.model,
      VOICE_PREVIEW_SAMPLE_TEXT
    );

    if (!forceRefresh && cacheKey) {
      try {
        const cached = await getStoredVoicePreview(cacheKey);
        if (cached) {
          res.setHeader('X-Voice-Preview-Cache', 'hit');
          res.setHeader('Cache-Control', 'no-store');
          res.json({
            voiceName: cached.voiceName,
            audioBase64: cached.audioBytes.toString('base64'),
            mimeType: cached.mimeType,
            model: cached.model,
            cacheStatus: 'hit',
            updatedAt: cached.updatedAt,
            keySource: 'cache',
          });
          return;
        }
      } catch (cacheErr) {
        const cacheMsg = cacheErr instanceof Error ? cacheErr.message : String(cacheErr);
        console.warn(`[Vesper Voice Preview] Cache lookup skipped (${previewReq.voiceName}): ${cacheMsg}`);
      }
    }

    if (forceRefresh) {
      const actorKey = req.authUser?.id ?? req.ip ?? 'local';
      const limit = voicePreviewRefreshLimiter.checkAndRecord(actorKey, previewReq.voiceName);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error:
            limit.reason === 'voice_cooldown'
              ? `Just refreshed ${previewReq.voiceName} — wait ${limit.retryAfterSeconds}s before refreshing again.`
              : `Too many live voice refreshes — wait ${limit.retryAfterSeconds}s and try again.`,
        });
        return;
      }
    }

    const clientCustomApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';
    const rawCustomApiKey =
      clientCustomApiKey || (await getUserDecryptedApiKey(req.authUser?.id)) || '';

    const { client, source } = getTtsClient(rawCustomApiKey);
    if (!client) {
      res.status(400).json({
        error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
      });
      return;
    }

    try {
      const response = await client.models.generateContent({
        model: previewReq.model,
        contents: previewReq.contents,
        config: previewReq.config,
      });

      const audio = extractVoicePreviewAudio(response);
      if (!audio) {
        res.status(502).json({
          error: 'Voice preview returned no audio. Please try again.',
        });
        return;
      }

      const audioBytes = Buffer.from(audio.audioBase64, 'base64');
      const validation = validateVoicePreviewAudioBytes(audioBytes, audio.mimeType);
      if (!validation.ok) {
        res.status(502).json({
          error: 'Voice preview returned invalid audio. Please try again.',
        });
        return;
      }

      let updatedAt = new Date().toISOString();
      try {
        const stored = await saveStoredVoicePreview({
          voiceName: previewReq.voiceName,
          model: previewReq.model,
          sampleText: VOICE_PREVIEW_SAMPLE_TEXT,
          mimeType: validation.mimeType,
          audioBytes,
        });
        updatedAt = stored.updatedAt;
      } catch (saveErr) {
        const saveMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        console.warn(`[Vesper Voice Preview] Cache write failed (${previewReq.voiceName}): ${saveMsg}`);
      }

      const cacheStatus = forceRefresh ? 'refresh' : 'miss';
      res.setHeader('X-Voice-Preview-Cache', cacheStatus);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        voiceName: previewReq.voiceName,
        audioBase64: audio.audioBase64,
        mimeType: validation.mimeType,
        model: previewReq.model,
        cacheStatus,
        updatedAt,
        keySource: source,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Failed to preview voice.';
      const lower = rawMessage.toLowerCase();
      if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')) {
        res.status(429).json({
          error: 'Rate limit hit (429) — wait briefly or add your Custom API Key in Settings.',
        });
        return;
      }
      if (
        lower.includes('api_key_invalid') ||
        lower.includes('api key not valid') ||
        lower.includes('permission_denied') ||
        lower.includes('403') ||
        lower.includes('401')
      ) {
        res.status(401).json({
          error: 'API key rejected — check your Custom API Key in Settings.',
        });
        return;
      }
      res.status(500).json({
        error:
          redactSensitiveErrorText(rawMessage, 180) ||
          'Could not generate voice preview. Please try again.',
      });
    }
  });

  // Protected audio transcription for PersonaModal MediaRecorder dictation
  app.post('/api/transcribe-audio', requireAuth, async (req: RequestWithAuth, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const validated = validateTranscribeAudioPayload(req.body);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const clientCustomApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';
    const rawCustomApiKey =
      clientCustomApiKey || (await getUserDecryptedApiKey(req.authUser?.id)) || '';

    const { client } = getTextClient(rawCustomApiKey);
    if (!client) {
      res.status(400).json({
        error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
      });
      return;
    }

    let sawRateLimit = false;
    let lastHttpStatus = 502;
    let lastRetryAfterSec: number | null = null;
    let lastError: unknown = null;

    const invokeModel = async (
      model: string,
      includeThinking: boolean
    ): Promise<GenerateContentResponse> => {
      const level = includeThinking ? resolveThinkingLevelForModel(model) : null;
      const thinkingLevel =
        level === 'MINIMAL'
          ? ThinkingLevel.MINIMAL
          : level === 'LOW'
            ? ThinkingLevel.LOW
            : undefined;
      return client.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { text: AUDIO_TRANSCRIBE_PROMPT },
              {
                inlineData: {
                  mimeType: validated.mimeType,
                  data: validated.audioBase64,
                },
              },
            ],
          },
        ],
        config: {
          httpOptions: {
            timeout: AUDIO_TRANSCRIBE_ATTEMPT_TIMEOUT_MS,
          },
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        },
      });
    };

    for (const candidateModel of AUDIO_TRANSCRIBE_MODEL_CHAIN) {
      try {
        let response: GenerateContentResponse;
        try {
          response = await invokeModel(candidateModel, true);
        } catch (firstErr) {
          if (
            resolveThinkingLevelForModel(candidateModel) !== null &&
            isThinkingConfigUnsupportedError(firstErr)
          ) {
            response = await invokeModel(candidateModel, false);
          } else {
            throw firstErr;
          }
        }

        const transcript = cleanTranscribedText(response.text ?? '');
        const tokenUsage = extractGeminiUsageMetadata(response.usageMetadata);
        if (
          isDbConnected() &&
          req.authUser?.id &&
          (tokenUsage.inputTokens > 0 ||
            tokenUsage.outputTokens > 0 ||
            tokenUsage.totalTokens > 0)
        ) {
          try {
            const pool = getPool();
            await pool.query(
              `INSERT INTO ai_token_events (
                 id, user_id, persona_id, model, operation,
                 input_tokens, output_tokens, total_tokens, created_at
               )
               VALUES ($1, $2, NULL, $3, 'audio_transcribe', $4, $5, $6, NOW())`,
              [
                crypto.randomUUID(),
                req.authUser.id,
                candidateModel,
                tokenUsage.inputTokens,
                tokenUsage.outputTokens,
                tokenUsage.totalTokens,
              ]
            );
          } catch (tokenLogErr) {
            const msg = tokenLogErr instanceof Error ? tokenLogErr.message : String(tokenLogErr);
            console.warn('[Vesper TokenLog] Failed to persist audio_transcribe ai_token_events row:', msg);
          }
        }

        res.json({
          transcript,
          model: candidateModel,
        });
        return;
      } catch (err) {
        const classified = classifyCascadeError(err);
        if (classified.category === 'auth' || classified.category === 'bad_request') {
          const status = classified.category === 'auth' ? 401 : 400;
          res.status(status).json({
            error: formatHumanReadableAiError(err, { classified }),
          });
          return;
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
        lastError = err;
        lastHttpStatus = classified.httpStatus;
      }
    }

    const finalStatus = sawRateLimit
      ? 429
      : lastHttpStatus === 503
        ? 503
        : lastHttpStatus === 504
          ? 504
          : 502;
    res.status(finalStatus).json({
      error: formatHumanReadableAiError(lastError, {
        retryInSec: sawRateLimit ? lastRetryAfterSec : null,
        classified: lastError ? classifyCascadeError(lastError) : undefined,
      }),
    });
  });

  // Admin-only control panel routes (requireAuth + requireAdmin -> 403 for non-admins)
  app.use('/api/admin', requireAuth, requireAdmin, createAdminRouter());

  const storageShutdownHooks: Array<() => void> = [];

  // Protected Postgres persistence & sync endpoints (/api/personas*, /api/memory*, /api/settings, /api/import, /api/usage*, /api/stats)
  app.use(
    '/api',
    requireAuth,
    createStorageRouter({
      getTextClient,
      onCallEndRecorded: ({ userId, personaId, reason, detail }) => {
        for (const session of activeLiveSessions) {
          if (session.userId === userId && session.getPersonaId() === personaId) {
            session.markExternalCallEnd(reason, detail ?? null);
          }
        }
      },
      onRegisterShutdown: (hook) => {
        storageShutdownHooks.push(hook);
      },
    })
  );

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    const NO_STORE_HTML_CACHE_CONTROL = 'no-cache, no-store, must-revalidate';

    // Serve Vite-hashed assets with immutable 1-year caching; missing /assets/* files
    // return a clean 404 text/plain instead of falling through to index.html.
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        fallthrough: true,
      })
    );
    app.use('/assets', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).type('text/plain').send('Asset not found');
    });

    // Serve remaining dist/ static files (favicon, manifest.webmanifest, icons, etc.).
    // Disable implicit directory index so `/` always passes through the no-store HTML handler.
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (path.resolve(filePath) === indexHtmlPath) {
            res.setHeader('Cache-Control', NO_STORE_HTML_CACHE_CONTROL);
          }
        },
      })
    );

    // Express 4/5-safe SPA fallback (immune to wildcard syntax quirks; always matches `/`)
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return next();
      }
      if (
        req.path === '/api' ||
        req.path.startsWith('/api/') ||
        req.path === '/ws' ||
        req.path.startsWith('/ws/')
      ) {
        return next();
      }
      if (isStaticAssetRequestPath(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(404).type('text/plain').send('Asset not found');
      }
      res.setHeader('Cache-Control', NO_STORE_HTML_CACHE_CONTROL);
      return res.sendFile(indexHtmlPath, { cacheControl: false });
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });
  const duplexWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });

  const wsAuthContext = new WeakMap<
    http.IncomingMessage,
    { userId: string | null; fallbackCustomApiKey: string | null }
  >();

  server.on('upgrade', (request, socket, head) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    } catch {
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    if (url.pathname !== '/ws/live' && url.pathname !== '/ws/duplex') {
      socket.destroy();
      return;
    }

    if (
      !isAllowedWsOrigin({
        originHeader: request.headers.origin,
        hostHeader: request.headers.host,
        forwardedHostHeader: request.headers['x-forwarded-host'],
        isProduction: IS_PRODUCTION,
      })
    ) {
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    void (async () => {
      try {
        const authResult = await authenticateWsUpgrade(request);
        if (socket.destroyed) {
          return;
        }
        if (!authResult.ok) {
          const status = authResult.statusCode ?? 401;
          const statusText = status === 503 ? 'Service Unavailable' : 'Unauthorized';
          socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\n\r\n`);
          socket.destroy();
          return;
        }

        wsAuthContext.set(request, {
          userId: authResult.user?.id ?? null,
          fallbackCustomApiKey: authResult.fallbackCustomApiKey,
        });

        if (url.pathname === '/ws/live') {
          wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request);
          });
        } else {
          duplexWss.handleUpgrade(request, socket, head, (ws) => {
            duplexWss.emit('connection', ws, request);
          });
        }
      } catch {
        if (!socket.destroyed) {
          try {
            socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
          } catch {
            // Ignore write errors on closing socket
          }
          socket.destroy();
        }
      }
    })();
  });

  wss.on('connection', (clientWs, request) => {
    const ctx = wsAuthContext.get(request);
    attachLiveBridge(clientWs, {
      userId: ctx?.userId ?? null,
      fallbackCustomApiKey: ctx?.fallbackCustomApiKey ?? null,
    });
  });

  duplexWss.on('connection', (clientWs, request) => {
    const ctx = wsAuthContext.get(request);
    attachDuplexBridge(clientWs, ctx?.fallbackCustomApiKey ?? null);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Vesper Voice server listening on http://0.0.0.0:${PORT}`);
  });

  let shutdownPromise: Promise<void> | null = null;
  const handleGracefulShutdown = (signal: string) => {
    if (shutdownPromise) return;
    isServerShuttingDown = true;
    console.log(`[Vesper] Received ${signal} — persisting active call ends and shutting down...`);

    shutdownPromise = (async () => {
      const persistTasks: Promise<unknown>[] = [];

      // 0. Cancel background semantic indexer timers & in-flight Ollama embed requests
      for (const hook of storageShutdownHooks) {
        try {
          hook();
        } catch {
          // Ignore shutdown hook errors
        }
      }

      // 1. Cleanly close all tracked Live 1 WS sessions with close code 1012 (NO fatal client abort)
      //    so clients seamlessly auto-reconnect across brief container swaps (`update.sh`).
      for (const session of Array.from(activeLiveSessions)) {
        persistTasks.push(session.shutdownForRestart().catch(() => {}));
      }

      // 2. Notify any open Duplex 1 WS clients with close code 1012 (without touching duplexBridge.ts)
      for (const client of duplexWss.clients) {
        try {
          if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
            client.close(1012, 'Server restarted / redeployed');
          }
        } catch {
          // Ignore close errors during shutdown
        }
      }

      // 3. Persist `server_restarted` only for open recent Duplex 1 usage sessions (Duplex 1 does
      //    not auto-reconnect on 1012; Live 1 clients auto-reconnect and only record
      //    `server_restarted` if reconnect actually fails).
      if (isDbConnected()) {
        persistTasks.push(
          (async () => {
            try {
              const pool = getPool();
              const activeUsage = await pool.query<{
                user_id: string;
                persona_id: string;
                mode: string;
                started_at: Date | string;
                duration_seconds: number;
              }>(
                `SELECT user_id, persona_id, mode, started_at, duration_seconds
                 FROM usage_sessions
                 WHERE ended_at IS NULL
                   AND mode = 'duplex'
                   AND COALESCE(last_seen_at, started_at) >= NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds'`
              );
              const nowIso = new Date().toISOString();
              for (const row of activeUsage.rows) {
                if (!row.persona_id || row.persona_id === 'unknown') continue;
                const startedMs = new Date(row.started_at).getTime();
                const durationSec = Number.isFinite(startedMs)
                  ? Math.max(
                      Math.max(0, Number(row.duration_seconds) || 0),
                      Math.floor((Date.now() - startedMs) / 1000)
                    )
                  : Math.max(0, Number(row.duration_seconds) || 0);
                await persistPersonaCallEnd(pool, {
                  userId: row.user_id,
                  personaId: row.persona_id,
                  record: {
                    reason: 'server_restarted',
                    detail: 'Server restarted / redeployed',
                    endedAt: nowIso,
                    ...(Number.isFinite(startedMs)
                      ? { startedAt: new Date(startedMs).toISOString() }
                      : {}),
                    durationSec,
                    mode: row.mode === 'duplex' ? 'duplex' : 'live',
                  },
                  code: 1012,
                  source: 'server_shutdown',
                });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              console.warn('[Vesper] Shutdown call-end backfill failed:', msg);
            }
          })()
        );
      }

      // Bound shutdown persistence to 4s so Docker SIGTERM grace window is always respected
      await Promise.race([
        Promise.allSettled(persistTasks),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);

      try {
        wss.close();
      } catch {
        // Ignore WS server close errors
      }
      try {
        duplexWss.close();
      } catch {
        // Ignore Duplex WS server close errors
      }

      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
        setTimeout(resolve, 1000);
      });
      await closeDatabase(2000);
      process.exit(0);
    })();
  };

  process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));
}

void startServer();
