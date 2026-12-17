import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import type { LiveServerMessage, Session } from '@google/genai';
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
  buildPersonaGeneratorSystemInstruction,
  MAX_PERSONA_DESCRIPTION_LENGTH,
  parseGeneratedPersonaPayload,
  PERSONA_GENERATOR_MODEL,
  PERSONA_GENERATOR_RESPONSE_SCHEMA,
} from './src/server/personaGenerator.ts';
import {
  buildVoicePreviewRequest,
  extractVoicePreviewAudio,
} from './src/server/voicePreview.ts';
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
import { initDatabase, isDbConfigured, isDbConnected } from './src/server/db.ts';
import { createStorageRouter } from './src/server/storageRoutes.ts';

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
  customApiKey?: string;
  liveModel?: string;
  voiceName?: string;
  systemInstruction?: string;
  googleSearchEnabled?: boolean;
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
}

interface ClientVideoFrameMessage {
  type: 'video';
  data: string;
  mimeType?: string;
}

interface ClientUpdateSystemInstructionMessage {
  type: 'update_system_instruction';
  systemInstruction: string;
}

interface ClientStopMessage {
  type: 'stop';
}

type ClientMessage =
  | ClientStartMessage
  | ClientAudioMessage
  | ClientAudioStreamEndMessage
  | ClientTextMessage
  | ClientVideoFrameMessage
  | ClientUpdateSystemInstructionMessage
  | ClientStopMessage;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function attachLiveBridge(
  clientWs: WebSocket,
  fallbackCustomApiKey?: string | null
): void {
  let activeSession: Session | null = null;
  let sessionGeneration = 0;
  let userEnded = false;
  let isReconnecting = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let goAwayTimer: ReturnType<typeof setTimeout> | null = null;
  let goAwayPending = false;
  let modelSpeaking = false;

  let currentCustomApiKey: string | null = null;
  let currentLiveModel: LiveModelId = DEFAULT_LIVE_MODEL_ID;
  let currentVoiceName: string | null = null;
  let currentSystemInstruction: string | null = null;
  let currentGoogleSearchEnabled = false;
  let latestResumptionHandle: string | null = null;
  let fallbackSeedCaptions: SeedCaptionLine[] | null = null;
  let seedMemoryMode: SeedMemoryMode = 'reconnect';
  let seedMemoryMaxLines = 20;
  let expectReplyIfUserLast = false;

  // Buffer mic audio chunks briefly during silent ~10-minute session handoffs
  const MAX_BUFFERED_CHUNKS = 240;
  const pendingAudioChunks: string[] = [];

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (goAwayTimer) {
      clearTimeout(goAwayTimer);
      goAwayTimer = null;
    }
  };

  const closeSessionQuietly = (session: Session | null) => {
    if (!session) return;
    try {
      session.close();
    } catch {
      // Ignore close errors during teardown
    }
  };

  const cleanupAll = () => {
    userEnded = true;
    clearTimers();
    pendingAudioChunks.length = 0;
    const prev = activeSession;
    activeSession = null;
    sessionGeneration += 1;
    closeSessionQuietly(prev);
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

  const scheduleReconnect = (reason: string, immediate = false, forceFresh = false) => {
    if (userEnded || clientWs.readyState !== WebSocket.OPEN) {
      return;
    }
    if (isReconnecting && !immediate && !forceFresh) {
      return;
    }
    isReconnecting = true;
    goAwayPending = false;
    clearTimers();

    if (forceFresh) {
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

    const delayMs = immediate || forceFresh
      ? 150
      : Math.min(4000, 400 * Math.pow(2, Math.min(reconnectAttempt, 4)));
    reconnectAttempt += 1;

    if (reconnectAttempt > 8) {
      sendJson(clientWs, {
        type: 'error',
        message: 'Lost connection to Gemini Live after multiple reconnect attempts.',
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
    const previousSession = activeSession;
    const resumeHandleToUse = forceFresh ? null : latestResumptionHandle;
    const attemptingResumeWithHandle = Boolean(resumeHandleToUse);
    const shouldSeedOnFreshSetup =
      !attemptingResumeWithHandle &&
      Array.isArray(fallbackSeedCaptions) &&
      fallbackSeedCaptions.length > 0;

    const { model, config } = buildLiveConnectConfig({
      model: currentLiveModel,
      voiceName: currentVoiceName,
      systemInstruction: currentSystemInstruction,
      googleSearchEnabled: currentGoogleSearchEnabled,
      resumeHandle: resumeHandleToUse,
    });

    let settledSetup = false;
    let appliedFreshSeed = false;
    let fallbackTriggered = false;

    const triggerResumptionFallback = (reason: string) => {
      if (fallbackTriggered) return;
      fallbackTriggered = true;
      activeSession = null;
      modelSpeaking = false;
      scheduleReconnect(reason, true, true);
    };

    const applyFreshSeedIfNeeded = (session: Session): number => {
      if (!shouldSeedOnFreshSetup || appliedFreshSeed) {
        return 0;
      }
      appliedFreshSeed = true;
      const payload = buildCaptionSeedTurns(fallbackSeedCaptions, {
        maxLines: seedMemoryMaxLines,
        promptReplyIfUserLast: expectReplyIfUserLast,
        mode: seedMemoryMode,
      });
      // Clear one-shot fallback captions after seeding
      fallbackSeedCaptions = null;
      expectReplyIfUserLast = false;
      if (!payload) {
        return 0;
      }
      sendJson(clientWs, {
        type: 'status',
        status: 'loading_memory',
        seededLines: payload.seededCount,
      });
      try {
        session.sendClientContent({
          turns: payload.turns,
          turnComplete: payload.turnComplete,
        });
        return payload.seededCount;
      } catch {
        return 0;
      }
    };

    try {
      const nextSession = await client.live.connect({
        model,
        config,
        callbacks: {
          onopen: () => {
            if (myGen !== sessionGeneration || userEnded) {
              return;
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (myGen !== sessionGeneration || userEnded) {
              return;
            }

            if (message.setupComplete) {
              settledSetup = true;
              isReconnecting = false;
              reconnectAttempt = 0;

              let seededLines = 0;
              if (activeSession) {
                seededLines = applyFreshSeedIfNeeded(activeSession);
                flushPendingAudio(activeSession);
              }

              sendJson(clientWs, {
                type: 'status',
                status: 'connected',
                resumed: isSilentResume && attemptingResumeWithHandle,
                reseeded: seededLines > 0,
                seededLines,
                keySource: source,
                model,
              });
            }

            if (message.sessionResumptionUpdate) {
              const update = message.sessionResumptionUpdate;
              if (update.newHandle && update.newHandle.trim().length > 0) {
                latestResumptionHandle = update.newHandle.trim();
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
              const totalTokens =
                message.usageMetadata.totalTokenCount ?? message.usageMetadata.promptTokenCount;
              if (typeof totalTokens === 'number' && Number.isFinite(totalTokens)) {
                sendJson(clientWs, {
                  type: 'usage',
                  totalTokenCount: totalTokens,
                  promptTokenCount: message.usageMetadata.promptTokenCount ?? null,
                  responseTokenCount: message.usageMetadata.responseTokenCount ?? null,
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
                sendJson(clientWs, { type: 'interrupted' });
              }

              if (content.interimInputTranscription?.text) {
                sendJson(clientWs, {
                  type: 'interim_input_transcript',
                  text: content.interimInputTranscription.text,
                });
              }

              if (content.inputTranscription?.text) {
                sendJson(clientWs, {
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                  finished: Boolean(content.inputTranscription.finished),
                });
              }

              if (content.outputTranscription?.text) {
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

              if (content.turnComplete) {
                modelSpeaking = false;
                sendJson(clientWs, { type: 'turn_complete' });
                if (goAwayPending && !userEnded) {
                  scheduleReconnect('go_away_turn_complete', true, false);
                }
              }
            }
          },
          onerror: (errEvent) => {
            if (myGen !== sessionGeneration || userEnded) {
              return;
            }
            const errMessage =
              errEvent && typeof errEvent === 'object' && 'message' in errEvent
                ? String((errEvent as { message?: unknown }).message ?? '')
                : 'Upstream Gemini Live connection error.';
            if (shouldFallbackToFreshSession(attemptingResumeWithHandle && !settledSetup, undefined, errMessage)) {
              triggerResumptionFallback('resumption_rejected');
              return;
            }
            if (isFatalLiveError(undefined, errMessage)) {
              sendJson(clientWs, {
                type: 'error',
                message: errMessage || 'Invalid API key or Gemini Live configuration error.',
                fatal: true,
              });
              cleanupAll();
            }
          },
          onclose: (closeEvent) => {
            if (myGen !== sessionGeneration || userEnded) {
              return;
            }
            const code = closeEvent?.code;
            const reason = closeEvent?.reason ?? '';

            // Fallback: if server rejects session resumption (e.g. close code 1011/1008)
            // before the resumed session settles, open a fresh session and re-seed memory
            // from the last 20 Live Captions lines via sendClientContent.
            if (
              shouldFallbackToFreshSession(
                attemptingResumeWithHandle && !settledSetup,
                code,
                reason
              )
            ) {
              sendJson(clientWs, {
                type: 'ws_close',
                code: typeof code === 'number' ? code : null,
                reason,
                willReconnect: true,
                fallbackFresh: true,
              });
              triggerResumptionFallback('resumption_rejected');
              return;
            }

            if (isFatalLiveError(code, reason)) {
              const readable =
                reason ||
                (code === 1008
                  ? 'Authentication failed. Check your Gemini API key in Settings.'
                  : `Gemini Live rejected the session (code ${code}).`);
              sendJson(clientWs, {
                type: 'ws_close',
                code: typeof code === 'number' ? code : null,
                reason: readable,
                willReconnect: false,
                fallbackFresh: false,
              });
              sendJson(clientWs, {
                type: 'error',
                message: readable,
                code: typeof code === 'number' ? code : undefined,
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
            });
            activeSession = null;
            modelSpeaking = false;
            scheduleReconnect('socket_closed', false, false);
          },
        },
      });

      if (myGen !== sessionGeneration || userEnded) {
        closeSessionQuietly(nextSession);
        return;
      }

      activeSession = nextSession;
      if (previousSession && previousSession !== nextSession) {
        closeSessionQuietly(previousSession);
      }

      if (settledSetup) {
        const seededLines = applyFreshSeedIfNeeded(nextSession);
        if (seededLines > 0) {
          sendJson(clientWs, {
            type: 'status',
            status: 'connected',
            resumed: false,
            reseeded: true,
            seededLines,
            keySource: source,
            model,
          });
        }
        flushPendingAudio(nextSession);
      }
    } catch (err) {
      if (myGen !== sessionGeneration || userEnded || fallbackTriggered) {
        return;
      }
      const message = err instanceof Error ? err.message : 'Failed to connect to Gemini Live.';

      if (shouldFallbackToFreshSession(attemptingResumeWithHandle, undefined, message)) {
        triggerResumptionFallback('resumption_connect_failed');
        return;
      }

      if (isFatalLiveError(undefined, message)) {
        sendJson(clientWs, {
          type: 'error',
          message,
          fatal: true,
        });
        cleanupAll();
        return;
      }
      if (isSilentResume || latestResumptionHandle) {
        scheduleReconnect('connect_retry', false, false);
      } else {
        sendJson(clientWs, {
          type: 'error',
          message,
          fatal: true,
        });
        cleanupAll();
      }
    }
  };

  clientWs.on('message', (raw) => {
    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      return;
    }

    if (parsed.type === 'start') {
      userEnded = false;
      isReconnecting = false;
      reconnectAttempt = 0;
      goAwayPending = false;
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
      currentSystemInstruction =
        typeof parsed.systemInstruction === 'string' ? parsed.systemInstruction : null;
      currentGoogleSearchEnabled = parsed.googleSearchEnabled === true;
      latestResumptionHandle =
        typeof parsed.resumeHandle === 'string' && parsed.resumeHandle.trim().length > 0
          ? parsed.resumeHandle.trim()
          : null;
      seedMemoryMode = parsed.seedMode === 'resume_call' ? 'resume_call' : 'reconnect';
      seedMemoryMaxLines =
        typeof parsed.seedMaxLines === 'number' && parsed.seedMaxLines > 0
          ? Math.min(30, Math.floor(parsed.seedMaxLines))
          : seedMemoryMode === 'resume_call'
            ? 30
            : 20;
      fallbackSeedCaptions =
        Array.isArray(parsed.seedCaptions) && parsed.seedCaptions.length > 0
          ? parsed.seedCaptions.slice(-seedMemoryMaxLines)
          : null;
      expectReplyIfUserLast =
        seedMemoryMode === 'resume_call' ? false : Boolean(parsed.expectReplyIfUserLast);

      const isReconnectFlow = Boolean(
        latestResumptionHandle || (fallbackSeedCaptions && seedMemoryMode === 'reconnect')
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
      try {
        activeSession.sendRealtimeInput({ text });
      } catch {
        // Ignore transient write errors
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
      currentSystemInstruction = parsed.systemInstruction;
      if (activeSession && !isReconnecting) {
        try {
          const maybeUpdate = activeSession as Session & {
            sendContextUpdate?: (params: { systemInstruction?: string }) => void;
          };
          if (typeof maybeUpdate.sendContextUpdate === 'function') {
            maybeUpdate.sendContextUpdate({ systemInstruction: parsed.systemInstruction });
          }
        } catch {
          // Will apply on next reconnect if live update is unavailable
        }
      }
      return;
    }

    if (parsed.type === 'stop') {
      cleanupAll();
      sendJson(clientWs, { type: 'status', status: 'disconnected' });
    }
  });

  clientWs.on('close', () => {
    cleanupAll();
  });

  clientWs.on('error', () => {
    cleanupAll();
  });
}

async function startServer(): Promise<void> {
  await initDatabase();

  const app = express();
  app.set('trust proxy', 1);

  // Route-specific body limits BEFORE global 64kb JSON parser:
  // - POST /api/import supports up to 15mb for bulk backup/localStorage imports
  // - /api/personas routes (including POST /api/personas/:id/messages) allow up to 2mb for base64 JPEG thumbnails
  app.use('/api/import', express.json({ limit: '15mb' }));
  app.use('/api/personas', express.json({ limit: '2mb' }));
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

  // Protected persona generator (falls back to authenticated user's decrypted DB customApiKey)
  app.post('/api/personas/generate', requireAuth, async (req: RequestWithAuth, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawDescription = typeof body.description === 'string' ? body.description.trim() : '';
    const clientCustomApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';
    const rawCustomApiKey =
      clientCustomApiKey || (await getUserDecryptedApiKey(req.authUser?.id)) || '';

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

    const { client, source } = getTextClient(rawCustomApiKey);
    if (!client) {
      res.status(400).json({
        error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
      });
      return;
    }

    try {
      const response = await client.models.generateContent({
        model: PERSONA_GENERATOR_MODEL,
        contents: `Design a Discord voice call persona for this description:\n${rawDescription}`,
        config: {
          systemInstruction: buildPersonaGeneratorSystemInstruction(),
          responseMimeType: 'application/json',
          responseSchema: PERSONA_GENERATOR_RESPONSE_SCHEMA,
        },
      });

      const persona = parseGeneratedPersonaPayload(response.text ?? '');
      res.json({
        persona,
        keySource: source,
        model: PERSONA_GENERATOR_MODEL,
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Failed to generate persona.';
      const lower = rawMessage.toLowerCase();
      if (lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted')) {
        res.status(429).json({
          error: 'Rate limit hit (429) — wait ~30s or add your own Custom API Key in Settings.',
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
        error: rawMessage || 'Could not generate persona. Please try again.',
      });
    }
  });

  app.post('/api/voices/preview', requireAuth, async (req: RequestWithAuth, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const previewReq = buildVoicePreviewRequest(body.voiceName);
    if (!previewReq) {
      res.status(400).json({ error: 'Select a valid Gemini Live voice to preview.' });
      return;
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

      res.json({
        voiceName: previewReq.voiceName,
        audioBase64: audio.audioBase64,
        mimeType: audio.mimeType,
        model: previewReq.model,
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
        error: rawMessage || 'Could not generate voice preview. Please try again.',
      });
    }
  });

  // Admin-only control panel routes (requireAuth + requireAdmin -> 403 for non-admins)
  app.use('/api/admin', requireAuth, requireAdmin, createAdminRouter());

  // Protected Postgres persistence & sync endpoints (/api/personas*, /api/memory*, /api/settings, /api/import, /api/usage*, /api/stats)
  app.use('/api', requireAuth, createStorageRouter({ getTextClient }));

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const duplexWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });

  const wsAuthContext = new WeakMap<http.IncomingMessage, { fallbackCustomApiKey: string | null }>();

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (url.pathname !== '/ws/live' && url.pathname !== '/ws/duplex') {
      socket.destroy();
      return;
    }

    void (async () => {
      const authResult = await authenticateWsUpgrade(request);
      if (!authResult.ok) {
        const status = authResult.statusCode ?? 401;
        const statusText = status === 503 ? 'Service Unavailable' : 'Unauthorized';
        socket.write(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }

      wsAuthContext.set(request, { fallbackCustomApiKey: authResult.fallbackCustomApiKey });

      if (url.pathname === '/ws/live') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        duplexWss.handleUpgrade(request, socket, head, (ws) => {
          duplexWss.emit('connection', ws, request);
        });
      }
    })();
  });

  wss.on('connection', (clientWs, request) => {
    const ctx = wsAuthContext.get(request);
    attachLiveBridge(clientWs, ctx?.fallbackCustomApiKey ?? null);
  });

  duplexWss.on('connection', (clientWs, request) => {
    const ctx = wsAuthContext.get(request);
    attachDuplexBridge(clientWs, ctx?.fallbackCustomApiKey ?? null);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Vesper Voice server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
