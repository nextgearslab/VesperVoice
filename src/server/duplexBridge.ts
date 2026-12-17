import { WebSocket } from 'ws';
import {
  DUPLEX_MODEL_ID,
  DUPLEX_WS_UPSTREAM_BASE,
  sanitizeDuplexErrorText,
} from '../duplex/duplexClient.ts';
import { resolveApiKey } from './liveConfig.ts';

interface DuplexProxyConnectMessage {
  type: 'duplex.connect';
  customApiKey?: unknown;
  interactionCreate?: Record<string, unknown>;
}

interface DuplexProxyClientEventMessage {
  event_type:
    | 'interaction.create'
    | 'input.audio.append'
    | 'input.video.append'
    | 'input.audio.stop'
    | 'interaction.update'
    | 'interaction.disconnect';
  data?: unknown;
  system_instruction?: unknown;
  generation_config?: unknown;
  response_modalities?: unknown;
}

interface DuplexProxyStopMessage {
  type: 'stop';
}

type DuplexProxyClientMessage =
  | DuplexProxyConnectMessage
  | DuplexProxyClientEventMessage
  | DuplexProxyStopMessage;

const MAX_DUPLEX_MEDIA_BASE64_CHARS = 4_000_000;
const MAX_SYSTEM_INSTRUCTION_CHARS = 64_000;

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function extractValidatedVoice(genConfigRaw: unknown): string {
  const genConfig = asRecord(genConfigRaw);
  const rawSpeechConfig = genConfig?.speech_config;
  const firstSpeechItem = Array.isArray(rawSpeechConfig)
    ? asRecord(rawSpeechConfig[0])
    : asRecord(rawSpeechConfig);
  return typeof firstSpeechItem?.voice === 'string' && firstSpeechItem.voice.trim()
    ? firstSpeechItem.voice.trim().slice(0, 64)
    : 'Aoede';
}

function buildValidatedInteractionCreate(raw: Record<string, unknown> | null) {
  const voice = extractValidatedVoice(raw?.generation_config);
  const systemInstruction =
    typeof raw?.system_instruction === 'string'
      ? raw.system_instruction.slice(0, MAX_SYSTEM_INSTRUCTION_CHARS)
      : '';

  return {
    event_type: 'interaction.create' as const,
    model: DUPLEX_MODEL_ID,
    store: false as const,
    system_instruction: systemInstruction,
    response_modalities: ['audio'] as const,
    generation_config: {
      speech_config: [{ voice }],
    },
  };
}

/**
 * Isolated server-side WebSocket bridge for Duplex 1 (`gemini-live-duplex-1`).
 * Connects upstream to Google's official Live Interactions API WebSocket:
 *   wss://generativelanguage.googleapis.com/v1beta/interactions/live
 * authenticating via the `x-goog-api-key` HTTP upgrade header and allowlisting:
 *   interaction.create, input.audio.append, input.video.append,
 *   input.audio.stop, interaction.update, interaction.disconnect.
 */
export function attachDuplexBridge(
  clientWs: WebSocket,
  fallbackCustomApiKey?: string | null
): void {
  // Disable TCP Nagle buffering on the browser <-> proxy socket for low-jitter audio streaming
  const clientSocket = (clientWs as unknown as { _socket?: { setNoDelay?: (noDelay?: boolean) => void } })._socket;
  clientSocket?.setNoDelay?.(true);

  let upstreamWs: WebSocket | null = null;
  let userEnded = false;
  let resolvedKeySource: 'custom' | 'env' = 'env';
  let interactionStartInjected = false;

  const closeUpstream = () => {
    const prev = upstreamWs;
    upstreamWs = null;
    if (!prev) return;
    prev.removeAllListeners();
    try {
      if (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING) {
        prev.close(1000, 'Client disconnected');
      }
    } catch {
      // Ignore close errors
    }
  };

  const cleanup = () => {
    userEnded = true;
    closeUpstream();
  };

  clientWs.on('message', (raw) => {
    if (userEnded) return;

    let parsed: DuplexProxyClientMessage;
    try {
      parsed = JSON.parse(raw.toString('utf8')) as DuplexProxyClientMessage;
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== 'object') return;

    if ('type' in parsed && parsed.type === 'stop') {
      cleanup();
      return;
    }

    if ('type' in parsed && parsed.type === 'duplex.connect') {
      closeUpstream();
      userEnded = false;
      interactionStartInjected = false;

      const rawCustomKey =
        typeof parsed.customApiKey === 'string' && parsed.customApiKey.trim().length > 0
          ? parsed.customApiKey.trim().slice(0, 256)
          : typeof fallbackCustomApiKey === 'string'
            ? fallbackCustomApiKey.trim().slice(0, 256)
            : '';
      const { apiKey, source } = resolveApiKey(rawCustomKey, process.env.GEMINI_API_KEY);

      if (!apiKey || source === 'none') {
        sendJson(clientWs, {
          event_type: 'error',
          error: {
            code: 401,
            status: 'UNAUTHENTICATED',
            message:
              'No Gemini API key configured. Open Settings to paste your API key, or configure GEMINI_API_KEY on the server.',
          },
        });
        return;
      }

      resolvedKeySource = source;

      // Enforce exact official top-level `interaction.create` schema and hardcoded model ID
      const interactionCreatePayload = buildValidatedInteractionCreate(
        asRecord(parsed.interactionCreate)
      );

      // Hardcoded official Live Interactions API WebSocket endpoint (NO /ws/ in path, NO key in URL)
      // Disable perMessageDeflate so high-frequency 16kHz PCM audio frames never stall in zlib buffers
      const nextUpstream = new WebSocket(DUPLEX_WS_UPSTREAM_BASE, {
        headers: {
          'x-goog-api-key': apiKey,
          'User-Agent': 'aistudio-build',
        },
        perMessageDeflate: false,
      });
      upstreamWs = nextUpstream;

      nextUpstream.on('open', () => {
        if (userEnded || upstreamWs !== nextUpstream) {
          nextUpstream.close();
          return;
        }
        const upstreamSocket = (
          nextUpstream as unknown as { _socket?: { setNoDelay?: (noDelay?: boolean) => void } }
        )._socket;
        upstreamSocket?.setNoDelay?.(true);
        try {
          nextUpstream.send(JSON.stringify(interactionCreatePayload));
        } catch (err) {
          const msg = sanitizeDuplexErrorText(
            err instanceof Error ? err.message : 'Failed to send interaction.create to Duplex 1.'
          );
          sendJson(clientWs, {
            event_type: 'error',
            error: { message: msg },
          });
          closeUpstream();
        }
      });

      nextUpstream.on('message', (upstreamRaw) => {
        if (userEnded || upstreamWs !== nextUpstream || clientWs.readyState !== WebSocket.OPEN) {
          return;
        }
        const text =
          typeof upstreamRaw === 'string' ? upstreamRaw : upstreamRaw.toString('utf8');

        // Annotate interaction.start with keySource (custom vs env) while preserving exact server payload
        if (!interactionStartInjected && text.includes('"interaction.start"')) {
          try {
            const obj = JSON.parse(text) as Record<string, unknown>;
            if (obj && obj.event_type === 'interaction.start') {
              interactionStartInjected = true;
              clientWs.send(JSON.stringify({ ...obj, keySource: resolvedKeySource }));
              return;
            }
          } catch {
            // Fall through to verbatim forward
          }
        }

        clientWs.send(text);
      });

      nextUpstream.on('unexpected-response', (_req, res) => {
        if (userEnded || upstreamWs !== nextUpstream) return;
        const statusCode = res.statusCode ?? 502;
        const statusText = typeof res.statusMessage === 'string' ? res.statusMessage.trim() : '';
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          if (chunks.length < 16) chunks.push(chunk);
        });
        res.on('end', () => {
          const bodyText = sanitizeDuplexErrorText(Buffer.concat(chunks).toString('utf8').trim());
          let parsedBody: Record<string, unknown> | null = null;
          try {
            const candidate = JSON.parse(bodyText);
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
              parsedBody = candidate as Record<string, unknown>;
            }
          } catch {
            parsedBody = null;
          }

          if (parsedBody && parsedBody.error && typeof parsedBody.error === 'object') {
            sendJson(clientWs, {
              event_type: 'error',
              code: statusCode,
              status: statusText || undefined,
              error: parsedBody.error,
            });
          } else {
            const fallbackMsg = statusText
              ? `Upstream HTTP ${statusCode} ${statusText} rejecting Live Interactions WebSocket.`
              : `Upstream HTTP ${statusCode} rejecting Live Interactions WebSocket.`;
            sendJson(clientWs, {
              event_type: 'error',
              code: statusCode,
              status: statusText || undefined,
              error: {
                code: statusCode,
                status: statusText || undefined,
                message: bodyText || fallbackMsg,
              },
            });
          }
          closeUpstream();
        });
      });

      nextUpstream.on('error', (err) => {
        if (userEnded || upstreamWs !== nextUpstream) return;
        const msg = sanitizeDuplexErrorText(
          err instanceof Error ? err.message : 'Upstream Duplex 1 WebSocket error.'
        );
        sendJson(clientWs, {
          event_type: 'error',
          error: { message: msg },
        });
      });

      nextUpstream.on('close', (code, reasonBuf) => {
        if (userEnded || upstreamWs !== nextUpstream) return;
        upstreamWs = null;
        const reason = sanitizeDuplexErrorText(reasonBuf ? reasonBuf.toString('utf8') : '');
        sendJson(clientWs, {
          event_type: 'proxy.close',
          code: typeof code === 'number' ? code : undefined,
          reason,
        });
      });

      return;
    }

    if (!('event_type' in parsed) || typeof parsed.event_type !== 'string') {
      return;
    }

    // Handle interaction.disconnect cleanly (forward to upstream before closing)
    if (parsed.event_type === 'interaction.disconnect') {
      if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
        try {
          upstreamWs.send(JSON.stringify({ event_type: 'interaction.disconnect' }));
        } catch {
          // Ignore send errors during teardown
        }
      }
      cleanup();
      return;
    }

    if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) return;

    switch (parsed.event_type) {
      case 'interaction.create': {
        const createPayload = buildValidatedInteractionCreate(asRecord(parsed));
        try {
          upstreamWs.send(JSON.stringify(createPayload));
        } catch {
          // Ignore transient upstream send errors
        }
        return;
      }

      case 'input.audio.append': {
        const data = typeof parsed.data === 'string' ? parsed.data : '';
        if (!data || data.length > MAX_DUPLEX_MEDIA_BASE64_CHARS) {
          return;
        }
        try {
          upstreamWs.send(
            JSON.stringify({
              event_type: 'input.audio.append',
              data,
            })
          );
        } catch {
          // Ignore transient upstream send errors
        }
        return;
      }

      case 'input.video.append': {
        const data = typeof parsed.data === 'string' ? parsed.data : '';
        if (!data || data.length > MAX_DUPLEX_MEDIA_BASE64_CHARS) {
          return;
        }
        try {
          upstreamWs.send(
            JSON.stringify({
              event_type: 'input.video.append',
              data,
            })
          );
        } catch {
          // Ignore transient upstream send errors
        }
        return;
      }

      case 'input.audio.stop': {
        try {
          upstreamWs.send(JSON.stringify({ event_type: 'input.audio.stop' }));
        } catch {
          // Ignore transient upstream send errors
        }
        return;
      }

      case 'interaction.update': {
        const updatePayload: Record<string, unknown> = {
          event_type: 'interaction.update',
        };
        if (typeof parsed.system_instruction === 'string') {
          updatePayload.system_instruction = parsed.system_instruction.slice(
            0,
            MAX_SYSTEM_INSTRUCTION_CHARS
          );
        }
        if (parsed.generation_config !== undefined) {
          updatePayload.generation_config = {
            speech_config: [{ voice: extractValidatedVoice(parsed.generation_config) }],
          };
        }
        try {
          upstreamWs.send(JSON.stringify(updatePayload));
        } catch {
          // Ignore transient upstream send errors
        }
        return;
      }

      default:
        // Reject any unlisted client event_type
        return;
    }
  });

  clientWs.on('close', cleanup);
  clientWs.on('error', cleanup);
}
