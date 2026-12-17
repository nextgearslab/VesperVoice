export const DUPLEX_MODEL_ID = 'gemini-live-duplex-1' as const;
export const DUPLEX_WS_UPSTREAM_BASE =
  'wss://generativelanguage.googleapis.com/v1beta/interactions/live';
export const DUPLEX_SCREEN_SHARE_FPS = 1;
export const DUPLEX_SCREEN_SHARE_INTERVAL_MS = 1000;
export const DUPLEX_SCREEN_SHARE_JPEG_QUALITY = 0.7;

export interface DuplexInteractionCreateEvent {
  event_type: 'interaction.create';
  model: typeof DUPLEX_MODEL_ID;
  store: false;
  system_instruction: string;
  response_modalities: ['audio'];
  generation_config: {
    speech_config: [{ voice: string }];
  };
}

export interface DuplexAudioAppendPayload {
  event_type: 'input.audio.append';
  data: string;
}

export interface DuplexVideoAppendPayload {
  event_type: 'input.video.append';
  data: string;
}

export interface DuplexAudioStopPayload {
  event_type: 'input.audio.stop';
}

export interface DuplexDisconnectPayload {
  event_type: 'interaction.disconnect';
}

export interface DuplexConnectEnvelope {
  type: 'duplex.connect';
  customApiKey?: string;
  interactionCreate: DuplexInteractionCreateEvent;
}

export type ParsedDuplexServerEvent =
  | {
      kind: 'interaction.start';
      interactionId?: string;
      keySource?: 'custom' | 'env';
      raw: Record<string, unknown>;
    }
  | {
      kind: 'audio.start';
      streamId: string;
      mimeType?: string;
      sampleRate: number;
      raw: Record<string, unknown>;
    }
  | {
      kind: 'audio.delta';
      data: string;
      streamId?: string;
      mimeType?: string;
      sampleRate?: number;
    }
  | {
      kind: 'audio.stop';
      streamId: string;
      raw: Record<string, unknown>;
    }
  | {
      kind: 'transcript.start';
      transcriptId: string;
      role: 'user' | 'model';
      streamId?: string;
      source?: string;
      raw: Record<string, unknown>;
    }
  | {
      kind: 'transcript.append';
      transcriptId?: string;
      text: string;
      roleHint?: 'user' | 'model';
      finished: boolean;
    }
  | {
      kind: 'transcript.stop';
      transcriptId?: string;
      roleHint?: 'user' | 'model';
      raw: Record<string, unknown>;
    }
  | {
      kind: 'output.transcript';
      text: string;
      finished: boolean;
    }
  | {
      kind: 'input.transcript';
      text: string;
      finished: boolean;
    }
  | {
      kind: 'interrupted';
      eventType: string;
      streamId?: string;
      raw: Record<string, unknown>;
    }
  | {
      kind: 'turn.complete';
      raw: Record<string, unknown>;
    }
  | {
      kind: 'interaction.complete';
      reason: string;
      code?: number;
      status?: string;
      rawSummary: string;
    }
  | {
      kind: 'error';
      message: string;
      code?: number;
      status?: string;
      rawSummary: string;
    }
  | {
      kind: 'proxy.close';
      code?: number;
      reason: string;
      rawSummary: string;
    }
  | {
      kind: 'unknown';
      eventType: string;
      deltaType?: string;
      keys: string[];
      summary: string;
    };

export interface ClassifiedDuplexError {
  title: string;
  detail: string;
  severity: 'error' | 'warning';
  category: 'idle_timeout' | 'session_cap' | 'quota_rpd' | 'auth' | 'invalid_argument' | 'generic';
  action?: 'settings' | 'reconnect';
}

/**
 * Strips any accidental API key query params or x-goog-api-key header values from error text
 * so API keys can never appear in logs or toast notifications.
 */
export function sanitizeDuplexErrorText(input: string): string {
  return input
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s"',;]+/gi, '$1[REDACTED]');
}

export const DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE = 24000;
export const DUPLEX_INITIAL_PACKET_LOG_LIMIT = 10;
export const SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE =
  "Screen share is blocked inside AI Studio's Preview iframe — Publish the app or run it locally to unlock Watch (1 FPS) & Snap Screen.";

/**
 * Detects whether a `getDisplayMedia` failure was caused by an iframe Permissions Policy
 * blocking `display-capture` (e.g. inside AI Studio's Preview iframe).
 */
export function isDisplayCaptureBlockedByPolicy(
  err: unknown,
  isInIframe = typeof window !== 'undefined' && window.self !== window.top
): boolean {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const message =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : typeof err === 'string'
          ? err
          : '';
  const lower = message.toLowerCase();

  if (
    lower.includes('permissions policy') ||
    lower.includes('permission policy') ||
    lower.includes('display-capture') ||
    lower.includes('not allowed in this document') ||
    lower.includes('disallowed by')
  ) {
    return true;
  }

  if (name === 'NotAllowedError' && isInIframe) {
    const explicitlyCancelledByUser =
      lower.includes('permission denied by user') ||
      lower.includes('user cancelled') ||
      lower.includes('user canceled');
    return !explicitlyCancelledByUser;
  }

  return false;
}

/**
 * Resolves speaker role on Duplex 1 transcript events:
 * Google sends `source: "model"` (or `"assistant"`) and `stream_id: "out_*"` for AI speech,
 * while user speech uses a different `source` value (not necessarily `"user"`).
 */
export function resolveDuplexTranscriptRole(
  obj: Record<string, unknown>,
  eventType = ''
): 'user' | 'model' {
  const eventTypeLower = eventType.toLowerCase();
  if (eventTypeLower.startsWith('input.')) {
    return 'user';
  }
  const source = typeof obj.source === 'string' ? obj.source.trim().toLowerCase() : '';
  const role = typeof obj.role === 'string' ? obj.role.trim().toLowerCase() : '';
  const streamId = typeof obj.stream_id === 'string' ? obj.stream_id.trim().toLowerCase() : '';

  const isModel =
    source === 'model' ||
    source === 'assistant' ||
    role === 'model' ||
    role === 'assistant' ||
    (!source && !role && streamId.startsWith('out'));

  return isModel ? 'model' : 'user';
}

/**
 * Extracts PCM sample rate from a `mime_type` string (e.g. `audio/pcm;rate=24000`),
 * defaulting to 24000Hz when missing or outside valid Web Audio bounds.
 */
export function parseAudioSampleRateFromMimeType(mimeType?: string): number {
  if (!mimeType || typeof mimeType !== 'string') {
    return DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE;
  }
  const match = mimeType.match(/rate\s*=\s*(\d+)/i);
  if (!match) {
    return DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE;
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed) || parsed < 8000 || parsed > 96000) {
    return DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE;
  }
  return parsed;
}

/**
 * Produces a concise, safe JSON summary of an incoming server payload with all raw base64
 * binary blobs redacted so Activity Logs stay readable and fast.
 */
export function summarizeDuplexPayloadSafe(obj: Record<string, unknown>): string {
  const redact = (value: unknown, keyName?: string, depth = 0): unknown => {
    if (depth > 4) return '[…]';
    if (typeof value === 'string') {
      const lowerKey = (keyName || '').toLowerCase();
      if (
        (lowerKey === 'data' || lowerKey === 'audio' || lowerKey === 'image') &&
        value.length > 0
      ) {
        return `[base64:${value.length} chars]`;
      }
      if (value.length > 400) {
        return `${sanitizeDuplexErrorText(value.slice(0, 400))}…`;
      }
      return sanitizeDuplexErrorText(value);
    }
    if (Array.isArray(value)) {
      return value.slice(0, 8).map((item) => redact(item, keyName, depth + 1));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = redact(v, k, depth + 1);
      }
      return out;
    }
    return value;
  };

  try {
    return JSON.stringify(redact(obj));
  } catch {
    return '{}';
  }
}

/**
 * Formats a concise, redacted diagnostic entry for the first N server messages received in a
 * Duplex 1 call, surfacing `event_type`, top-level keys, and `delta.type` / `status` / `mime_type`
 * while always redacting any base64 `data` field.
 */
export function formatDuplexPacketDiagnostic(
  obj: Record<string, unknown>,
  packetIndex: number
): { label: string; detail: string } {
  const eventType =
    typeof obj.event_type === 'string' && obj.event_type
      ? obj.event_type
      : typeof obj.type === 'string' && obj.type
        ? obj.type
        : 'unknown';

  const keys = Object.keys(obj).filter((k) => k !== 'keySource');
  const deltaObj =
    obj.delta && typeof obj.delta === 'object' && !Array.isArray(obj.delta)
      ? (obj.delta as Record<string, unknown>)
      : null;
  const interactionObj =
    obj.interaction && typeof obj.interaction === 'object' && !Array.isArray(obj.interaction)
      ? (obj.interaction as Record<string, unknown>)
      : null;

  const deltaType = typeof deltaObj?.type === 'string' && deltaObj.type ? deltaObj.type : undefined;
  const status =
    typeof obj.status === 'string' && obj.status
      ? obj.status
      : typeof interactionObj?.status === 'string' && interactionObj.status
        ? interactionObj.status
        : undefined;
  const mimeType =
    typeof deltaObj?.mime_type === 'string' && deltaObj.mime_type
      ? deltaObj.mime_type
      : typeof obj.mime_type === 'string' && obj.mime_type
        ? obj.mime_type
        : undefined;

  const metaParts: string[] = [`keys=[${keys.join(', ')}]`];
  if (deltaType) metaParts.push(`delta.type=${sanitizeDuplexErrorText(deltaType)}`);
  if (status) metaParts.push(`status=${sanitizeDuplexErrorText(status)}`);
  if (mimeType) metaParts.push(`mime_type=${sanitizeDuplexErrorText(mimeType)}`);

  return {
    label: `Duplex rx #${packetIndex}: ${sanitizeDuplexErrorText(eventType)}`,
    detail: `${metaParts.join(' · ')} · ${summarizeDuplexPayloadSafe(obj)}`,
  };
}

/**
 * Builds the exact official `v1beta/interactions/live` `interaction.create` JSON event
 * with top-level fields for `gemini-live-duplex-1`.
 */
export function buildDuplexInteractionCreatePayload(options: {
  systemInstruction: string;
  voiceName: string;
}): DuplexInteractionCreateEvent {
  const voice = options.voiceName.trim() || 'Aoede';
  return {
    event_type: 'interaction.create',
    model: DUPLEX_MODEL_ID,
    store: false,
    system_instruction: options.systemInstruction,
    response_modalities: ['audio'],
    generation_config: {
      speech_config: [{ voice }],
    },
  };
}

/**
 * Builds an `input.audio.append` event carrying 16kHz PCM16 base64 audio.
 */
export function buildDuplexAudioAppendPayload(base64Pcm: string): DuplexAudioAppendPayload {
  return {
    event_type: 'input.audio.append',
    data: base64Pcm,
  };
}

/**
 * Builds an `input.video.append` event carrying a resized 768px JPEG frame.
 */
export function buildDuplexVideoAppendPayload(base64Jpeg: string): DuplexVideoAppendPayload {
  return {
    event_type: 'input.video.append',
    data: base64Jpeg,
  };
}

/**
 * Builds an `input.audio.stop` event sent when muting the microphone in Duplex 1 mode.
 */
export function buildDuplexAudioStopPayload(): DuplexAudioStopPayload {
  return {
    event_type: 'input.audio.stop',
  };
}

/**
 * Builds an `interaction.disconnect` event sent before cleanly closing a Duplex 1 call.
 */
export function buildDuplexDisconnectPayload(): DuplexDisconnectPayload {
  return {
    event_type: 'interaction.disconnect',
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function extractErrorDetails(obj: Record<string, unknown>): {
  message: string;
  code?: number;
  status?: string;
} {
  const nested = asRecord(obj.error);
  const interactionObj = asRecord(obj.interaction);
  const interactionError = asRecord(interactionObj?.error);

  const rawMessage =
    (typeof nested?.message === 'string' && nested.message) ||
    (typeof interactionError?.message === 'string' && interactionError.message) ||
    (typeof obj.message === 'string' && obj.message) ||
    (typeof obj.reason === 'string' && obj.reason) ||
    (typeof interactionObj?.status_message === 'string' && interactionObj.status_message) ||
    'Duplex 1 session error.';

  const code =
    typeof nested?.code === 'number'
      ? nested.code
      : typeof interactionError?.code === 'number'
        ? interactionError.code
        : typeof obj.code === 'number'
          ? obj.code
          : undefined;

  const status =
    typeof nested?.status === 'string'
      ? nested.status
      : typeof interactionError?.status === 'string'
        ? interactionError.status
        : typeof obj.status === 'string'
          ? obj.status
          : typeof interactionObj?.status === 'string'
            ? interactionObj.status
            : undefined;

  return {
    message: sanitizeDuplexErrorText(rawMessage),
    code,
    status,
  };
}

function isInterruptionEventType(eventType: string): boolean {
  const lower = eventType.toLowerCase();
  return (
    lower === 'output.audio.cancel' ||
    lower === 'output.audio.clear' ||
    lower === 'output.audio.interrupt' ||
    lower === 'turn.interrupted' ||
    lower === 'content.interrupted' ||
    lower === 'interaction.interrupted' ||
    lower === 'turn.cancelled' ||
    lower === 'turn.canceled' ||
    lower === 'content.cancelled' ||
    lower === 'content.canceled' ||
    lower === 'response.cancelled' ||
    lower === 'response.canceled' ||
    lower === 'interrupted' ||
    lower.endsWith('.interrupted') ||
    lower.endsWith('.interrupt') ||
    lower.endsWith('.cancel') ||
    lower.endsWith('.cancelled') ||
    lower.endsWith('.canceled') ||
    lower.endsWith('.clear')
  );
}

export interface DuplexTranscriptRef {
  transcriptId: string;
  captionId: string;
  role: 'user' | 'model';
}

/**
 * Tracks active Duplex 1 audio streams (per-`stream_id` sample rate) and transcript streams
 * (per-`transcript_id` caption ID + speaker role) so overlapping full-duplex audio and captions
 * never lose sample rate context or merge user & model text into the same bubble.
 */
export class DuplexSessionStreamState {
  private audioRates = new Map<string, number>();
  private transcripts = new Map<string, DuplexTranscriptRef>();
  private counter = 0;

  reset(): void {
    this.audioRates.clear();
    this.transcripts.clear();
  }

  startAudioStream(streamId: string, sampleRate: number): number {
    const key = streamId || 'default';
    this.audioRates.set(key, sampleRate);
    return sampleRate;
  }

  resolveAudioSampleRate(
    streamId?: string,
    explicitMimeType?: string,
    fallbackRate?: number
  ): number {
    if (explicitMimeType) {
      return parseAudioSampleRateFromMimeType(explicitMimeType);
    }
    if (streamId && this.audioRates.has(streamId)) {
      return this.audioRates.get(streamId)!;
    }
    if (!streamId && this.audioRates.has('default')) {
      return this.audioRates.get('default')!;
    }
    if (typeof fallbackRate === 'number' && Number.isFinite(fallbackRate)) {
      return fallbackRate;
    }
    return DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE;
  }

  stopAudioStream(streamId?: string): void {
    if (streamId) {
      this.audioRates.delete(streamId);
    } else {
      this.audioRates.clear();
    }
  }

  startTranscript(
    transcriptId: string,
    role: 'user' | 'model',
    now = Date.now()
  ): DuplexTranscriptRef {
    const id = transcriptId || `tr_${++this.counter}`;
    const existing = this.transcripts.get(id);
    if (existing && existing.role === role) {
      return existing;
    }
    this.counter += 1;
    const ref: DuplexTranscriptRef = {
      transcriptId: id,
      captionId: `duplex-${role}-${now}-${this.counter}`,
      role,
    };
    this.transcripts.set(id, ref);
    return ref;
  }

  getOrCreateTranscript(
    transcriptId: string,
    fallbackRole: 'user' | 'model',
    now = Date.now()
  ): { ref: DuplexTranscriptRef; created: boolean } {
    const existing = this.transcripts.get(transcriptId);
    if (existing) {
      return { ref: existing, created: false };
    }
    return {
      ref: this.startTranscript(transcriptId, fallbackRole, now),
      created: true,
    };
  }

  stopTranscript(transcriptId: string): DuplexTranscriptRef | null {
    const existing = this.transcripts.get(transcriptId) ?? null;
    if (existing) {
      this.transcripts.delete(transcriptId);
    }
    return existing;
  }

  getActiveTranscriptCount(): number {
    return this.transcripts.size;
  }
}

function extractInteractionId(obj: Record<string, unknown>): string | undefined {
  const interactionObj = asRecord(obj.interaction);
  const sessionObj = asRecord(obj.session);
  if (typeof interactionObj?.id === 'string' && interactionObj.id) return interactionObj.id;
  if (typeof obj.interaction_id === 'string' && obj.interaction_id) return obj.interaction_id;
  if (typeof obj.session_id === 'string' && obj.session_id) return obj.session_id;
  if (typeof sessionObj?.id === 'string' && sessionObj.id) return sessionObj.id;
  const eventType = typeof obj.event_type === 'string' ? obj.event_type : '';
  if (eventType.startsWith('interaction.') && typeof obj.id === 'string' && obj.id) {
    return obj.id;
  }
  return undefined;
}

function extractKeySource(obj: Record<string, unknown>): 'custom' | 'env' | undefined {
  return obj.keySource === 'custom' || obj.keySource === 'env' ? obj.keySource : undefined;
}

function hasObjectError(obj: Record<string, unknown>): boolean {
  if (obj.error) return true;
  const interactionObj = asRecord(obj.interaction);
  if (interactionObj?.error) return true;
  const status =
    typeof obj.status === 'string'
      ? obj.status.toLowerCase()
      : typeof interactionObj?.status === 'string'
        ? interactionObj.status.toLowerCase()
        : '';
  return status === 'failed' || status === 'error';
}

function isReadyEventType(eventType: string): boolean {
  return (
    eventType === 'interaction.start' ||
    eventType === 'interaction.created' ||
    eventType === 'interaction.connected' ||
    eventType === 'interaction.status_update' ||
    eventType === 'session.started' ||
    eventType === 'content.start'
  );
}

function extractTextFromTranscriptContainer(
  container: unknown,
  fallbackFinished: boolean
): { text: string; finished: boolean } | null {
  if (typeof container === 'string' && container) {
    return { text: container, finished: fallbackFinished };
  }
  const rec = asRecord(container);
  if (!rec) return null;
  const text =
    (typeof rec.text === 'string' && rec.text) ||
    (typeof rec.transcript === 'string' && rec.transcript) ||
    '';
  if (!text) return null;
  return {
    text,
    finished: Boolean(rec.finished ?? rec.is_final ?? fallbackFinished),
  };
}

/**
 * Determines whether an incoming server packet should immediately transition Duplex 1 from
 * `Connecting...` to `Connected` / `Listening`. Returns `ready: true` for ANY non-error server
 * event after `interaction.create` (including `interaction.start`, `interaction.created`,
 * `interaction.connected`, `interaction.status_update`, `session.started`, `content.start`,
 * `content.delta`, or any server message containing `interaction` / `interaction_id`).
 */
export function shouldMarkDuplexSessionReady(
  obj: Record<string, unknown>,
  parsedEvents: ParsedDuplexServerEvent[]
): { ready: boolean; interactionId?: string; keySource?: 'custom' | 'env' } {
  if (
    parsedEvents.some(
      (evt) =>
        evt.kind === 'error' ||
        evt.kind === 'interaction.complete' ||
        evt.kind === 'proxy.close'
    )
  ) {
    return { ready: false };
  }

  if (hasObjectError(obj)) {
    return { ready: false };
  }

  return {
    ready: true,
    interactionId: extractInteractionId(obj),
    keySource: extractKeySource(obj),
  };
}

/**
 * Parses an incoming official `v1beta/interactions/live` WebSocket JSON message by inspecting
 * `msg.event_type` (with graceful fallback to `msg.type` for proxy control envelopes).
 */
export function parseDuplexServerEvents(rawData: string): ParsedDuplexServerEvent[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return [];
  }

  const obj = asRecord(parsed);
  if (!obj) return [];

  const eventType =
    typeof obj.event_type === 'string'
      ? obj.event_type
      : typeof obj.type === 'string'
        ? obj.type
        : '';
  const eventTypeLower = eventType.toLowerCase();

  // 1. Proxy close envelope (check before generic ready/error handling)
  if (eventType === 'proxy.close') {
    return [
      {
        kind: 'proxy.close',
        code: typeof obj.code === 'number' ? obj.code : undefined,
        reason: sanitizeDuplexErrorText(typeof obj.reason === 'string' ? obj.reason : ''),
        rawSummary: summarizeDuplexPayloadSafe(obj),
      },
    ];
  }

  // 2. interaction.complete / session.ended -> surface exact reason / error
  if (eventType === 'interaction.complete' || eventType === 'session.ended') {
    const interactionObj = asRecord(obj.interaction);
    const nestedErr = asRecord(obj.error) ?? asRecord(interactionObj?.error);
    const status =
      typeof nestedErr?.status === 'string'
        ? nestedErr.status
        : typeof interactionObj?.status === 'string'
          ? interactionObj.status
          : typeof obj.status === 'string'
            ? obj.status
            : undefined;
    const code =
      typeof nestedErr?.code === 'number'
        ? nestedErr.code
        : typeof obj.code === 'number'
          ? obj.code
          : undefined;
    const reason = sanitizeDuplexErrorText(
      (typeof nestedErr?.message === 'string' && nestedErr.message) ||
        (typeof obj.reason === 'string' && obj.reason) ||
        (typeof obj.message === 'string' && obj.message) ||
        (typeof interactionObj?.status_message === 'string' && interactionObj.status_message) ||
        (status ? `Interaction ended (${status})` : 'Interaction completed by server')
    );

    return [
      {
        kind: 'interaction.complete',
        reason,
        code,
        status,
        rawSummary: summarizeDuplexPayloadSafe(obj),
      },
    ];
  }

  // 3. Error events (including status_update with failed/error status or embedded error object)
  if (eventType === 'error' || hasObjectError(obj)) {
    const { message, code, status } = extractErrorDetails(obj);
    return [
      {
        kind: 'error',
        message,
        code,
        status,
        rawSummary: summarizeDuplexPayloadSafe(obj),
      },
    ];
  }

  // 4. Session / interaction lifecycle ready events
  if (isReadyEventType(eventType)) {
    return [
      {
        kind: 'interaction.start',
        interactionId: extractInteractionId(obj),
        keySource: extractKeySource(obj),
        raw: obj,
      },
    ];
  }

  const deltaObj = asRecord(obj.delta);
  const contentObj = asRecord(obj.content);
  const streamId = typeof obj.stream_id === 'string' && obj.stream_id ? obj.stream_id : undefined;
  const transcriptId =
    (typeof obj.transcript_id === 'string' && obj.transcript_id) ||
    (typeof deltaObj?.transcript_id === 'string' && deltaObj.transcript_id) ||
    undefined;
  const topKeys = Object.keys(obj).filter((k) => k !== 'keySource');

  // 5. Interruption / barge-in events (including output.audio.cancel/clear/interrupt and
  // output.audio.stop or content.stop with interrupted: true / reason: "interrupted")
  if (
    isInterruptionEventType(eventType) ||
    obj.interrupted === true ||
    deltaObj?.interrupted === true ||
    contentObj?.interrupted === true ||
    (typeof obj.reason === 'string' && obj.reason.toLowerCase() === 'interrupted')
  ) {
    return [
      {
        kind: 'interrupted',
        eventType: eventType || 'interrupted',
        ...(streamId ? { streamId } : {}),
        raw: obj,
      },
    ];
  }

  // 6. Google Live Interactions audio stream lifecycle events (output.audio.start / append / stop)
  if (eventType === 'output.audio.start') {
    const mimeType = typeof obj.mime_type === 'string' ? obj.mime_type : undefined;
    return [
      {
        kind: 'audio.start',
        streamId: streamId || 'default',
        ...(mimeType ? { mimeType } : {}),
        sampleRate: parseAudioSampleRateFromMimeType(mimeType),
        raw: obj,
      },
    ];
  }

  if (eventType === 'output.audio.append') {
    const audioData =
      (typeof obj.data === 'string' && obj.data) ||
      (typeof deltaObj?.data === 'string' && deltaObj.data) ||
      '';
    if (!audioData) {
      return [];
    }
    const mimeType = typeof obj.mime_type === 'string' ? obj.mime_type : undefined;
    return [
      {
        kind: 'audio.delta',
        data: audioData,
        ...(streamId ? { streamId } : {}),
        ...(mimeType ? { mimeType, sampleRate: parseAudioSampleRateFromMimeType(mimeType) } : {}),
      },
    ];
  }

  if (eventType === 'output.audio.stop') {
    return [
      {
        kind: 'audio.stop',
        streamId: streamId || 'default',
        raw: obj,
      },
    ];
  }

  // 7. Google Live Interactions transcript lifecycle events:
  //    start / delta / append / end / stop / complete (with or without output./input. prefix)
  const isTranscriptStartEvent =
    eventTypeLower === 'transcript.start' ||
    eventTypeLower === 'output.transcript.start' ||
    eventTypeLower === 'input.transcript.start' ||
    eventTypeLower === 'transcription.start' ||
    eventTypeLower === 'output.transcription.start' ||
    eventTypeLower === 'input.transcription.start';

  if (isTranscriptStartEvent) {
    const rawSource = typeof obj.source === 'string' && obj.source ? obj.source : undefined;
    const role = resolveDuplexTranscriptRole(obj, eventType);
    return [
      {
        kind: 'transcript.start',
        transcriptId: transcriptId || (typeof obj.id === 'string' ? obj.id : ''),
        role,
        ...(streamId ? { streamId } : {}),
        ...(rawSource ? { source: rawSource } : {}),
        raw: obj,
      },
    ];
  }

  const isTranscriptDeltaEvent =
    eventTypeLower === 'transcript.delta' ||
    eventTypeLower === 'output.transcript.delta' ||
    eventTypeLower === 'input.transcript.delta' ||
    eventTypeLower === 'transcript.append' ||
    eventTypeLower === 'output.transcript.append' ||
    eventTypeLower === 'input.transcript.append' ||
    eventTypeLower === 'transcription.delta' ||
    eventTypeLower === 'output.transcription.delta' ||
    eventTypeLower === 'input.transcription.delta' ||
    eventTypeLower === 'transcription.append' ||
    eventTypeLower === 'output.transcription.append' ||
    eventTypeLower === 'input.transcription.append';

  if (isTranscriptDeltaEvent) {
    const text =
      (typeof obj.text === 'string' && obj.text) ||
      (typeof obj.delta === 'string' && obj.delta) ||
      (typeof obj.transcript === 'string' && obj.transcript) ||
      (typeof deltaObj?.text === 'string' && deltaObj.text) ||
      (typeof deltaObj?.transcript === 'string' && deltaObj.transcript) ||
      (typeof deltaObj?.delta === 'string' && deltaObj.delta) ||
      (typeof contentObj?.text === 'string' && contentObj.text) ||
      '';
    const hasExplicitRoleSignal =
      eventTypeLower.startsWith('input.') ||
      typeof obj.source === 'string' ||
      typeof obj.role === 'string' ||
      Boolean(streamId);
    const roleHint: 'user' | 'model' | undefined = hasExplicitRoleSignal
      ? resolveDuplexTranscriptRole(obj, eventType)
      : undefined;
    const finished = Boolean(obj.finished ?? obj.is_final ?? deltaObj?.finished ?? false);
    if (!text && !finished) {
      return [];
    }
    return [
      {
        kind: 'transcript.append',
        ...(transcriptId ? { transcriptId } : {}),
        text,
        ...(roleHint ? { roleHint } : {}),
        finished,
      },
    ];
  }

  const isTranscriptEndEvent =
    eventTypeLower === 'transcript.stop' ||
    eventTypeLower === 'output.transcript.stop' ||
    eventTypeLower === 'input.transcript.stop' ||
    eventTypeLower === 'transcript.end' ||
    eventTypeLower === 'output.transcript.end' ||
    eventTypeLower === 'input.transcript.end' ||
    eventTypeLower === 'transcript.complete' ||
    eventTypeLower === 'output.transcript.complete' ||
    eventTypeLower === 'input.transcript.complete' ||
    eventTypeLower === 'transcript.done' ||
    eventTypeLower === 'output.transcript.done' ||
    eventTypeLower === 'input.transcript.done' ||
    eventTypeLower === 'transcription.stop' ||
    eventTypeLower === 'output.transcription.stop' ||
    eventTypeLower === 'input.transcription.stop' ||
    eventTypeLower === 'transcription.end' ||
    eventTypeLower === 'output.transcription.end' ||
    eventTypeLower === 'input.transcription.end' ||
    eventTypeLower === 'transcription.complete' ||
    eventTypeLower === 'output.transcription.complete' ||
    eventTypeLower === 'input.transcription.complete' ||
    eventTypeLower === 'transcription.done' ||
    eventTypeLower === 'output.transcription.done' ||
    eventTypeLower === 'input.transcription.done';

  if (isTranscriptEndEvent) {
    const hasExplicitRoleSignal =
      eventTypeLower.startsWith('input.') ||
      typeof obj.source === 'string' ||
      typeof obj.role === 'string' ||
      Boolean(streamId);
    const roleHint: 'user' | 'model' | undefined = hasExplicitRoleSignal
      ? resolveDuplexTranscriptRole(obj, eventType)
      : undefined;
    return [
      {
        kind: 'transcript.stop',
        ...(transcriptId ? { transcriptId } : {}),
        ...(roleHint ? { roleHint } : {}),
        raw: obj,
      },
    ];
  }

  // 8. Turn / content stop events (non-interrupted)
  if (
    eventType === 'turn.complete' ||
    eventType === 'turn.completed' ||
    eventType === 'content.stop' ||
    eventType === 'response.done'
  ) {
    return [{ kind: 'turn.complete', raw: obj }];
  }

  // 9. Audio & transcript delta parsing (resilient to v1beta field variations)
  const delta = deltaObj ?? obj;
  const deltaType = typeof delta.type === 'string' ? delta.type : '';
  const deltaTypeLower = deltaType.toLowerCase();
  const mimeType =
    (typeof delta.mime_type === 'string' && delta.mime_type) ||
    (typeof obj.mime_type === 'string' && obj.mime_type) ||
    undefined;
  const isFinished = Boolean(
    delta.finished ?? delta.is_final ?? obj.finished ?? obj.is_final ?? false
  );

  const isKnownDeltaEvent =
    eventType === 'content.delta' ||
    eventType === 'output.audio.delta' ||
    eventType === 'output.text.delta' ||
    eventType === 'transcript.delta' ||
    eventType === 'input.transcription' ||
    eventType === 'output.transcription' ||
    eventType === 'input.audio.transcription' ||
    eventType === 'output.audio.transcription' ||
    eventType === 'input.transcript' ||
    eventType === 'output.transcript' ||
    eventType === 'input.audio.transcript' ||
    eventType === 'output.audio.transcript' ||
    eventTypeLower.endsWith('.delta') ||
    eventTypeLower.includes('transcript');

  const isAudioPayload =
    eventType === 'output.audio.delta' ||
    deltaTypeLower === 'audio' ||
    Boolean(mimeType?.toLowerCase().startsWith('audio/')) ||
    typeof delta.audio === 'string' ||
    Boolean(asRecord(delta.audio)?.data);

  const hasTranscriptPayload =
    Boolean(obj.input_transcription) ||
    Boolean(deltaObj?.input_transcription) ||
    Boolean(obj.output_transcription) ||
    Boolean(deltaObj?.output_transcription) ||
    typeof deltaObj?.text === 'string' ||
    typeof deltaObj?.transcript === 'string' ||
    typeof obj.text === 'string' ||
    typeof obj.transcript === 'string';

  if (isKnownDeltaEvent || isAudioPayload || hasTranscriptPayload) {
    const events: ParsedDuplexServerEvent[] = [];

    // Inline barge-in / interruption inside a delta event
    if (
      deltaTypeLower === 'interrupted' ||
      deltaTypeLower === 'cancelled' ||
      deltaTypeLower === 'canceled'
    ) {
      events.push({
        kind: 'interrupted',
        eventType: `${eventType || 'content.delta'}:${deltaTypeLower}`,
        ...(streamId ? { streamId } : {}),
        raw: obj,
      });
    }

    // 9a. Audio PCM delta (check msg.delta?.data || msg.data with dynamic sample rate)
    const audioData = isAudioPayload
      ? (typeof deltaObj?.data === 'string' && deltaObj.data) ||
        (typeof obj.data === 'string' && obj.data) ||
        (typeof delta.audio === 'string' && delta.audio) ||
        (typeof obj.audio === 'string' && obj.audio) ||
        (typeof asRecord(delta.audio)?.data === 'string'
          ? String(asRecord(delta.audio)?.data)
          : null)
      : null;

    if (audioData) {
      events.push({
        kind: 'audio.delta',
        data: audioData,
        ...(streamId ? { streamId } : {}),
        mimeType,
        sampleRate: parseAudioSampleRateFromMimeType(mimeType),
      });
    }

    // 9b. Structured input/output transcription containers
    const parsedInputContainer =
      extractTextFromTranscriptContainer(obj.input_transcription, isFinished) ??
      extractTextFromTranscriptContainer(deltaObj?.input_transcription, isFinished);
    if (parsedInputContainer) {
      events.push({
        kind: 'input.transcript',
        text: parsedInputContainer.text,
        finished: parsedInputContainer.finished,
      });
    }

    const parsedOutputContainer =
      extractTextFromTranscriptContainer(obj.output_transcription, isFinished) ??
      extractTextFromTranscriptContainer(deltaObj?.output_transcription, isFinished);
    if (parsedOutputContainer) {
      events.push({
        kind: 'output.transcript',
        text: parsedOutputContainer.text,
        finished: parsedOutputContainer.finished,
      });
    }

    // 9c. Direct text / transcript fields (msg.delta?.text, msg.delta?.transcript, msg.text, msg.transcript)
    const directText =
      (typeof deltaObj?.text === 'string' && deltaObj.text) ||
      (typeof deltaObj?.transcript === 'string' && deltaObj.transcript) ||
      (typeof obj.text === 'string' && obj.text) ||
      (typeof obj.transcript === 'string' && obj.transcript) ||
      '';

    if (directText) {
      // If a transcript_id is present on any delta event, route through transcript.append
      // so DuplexClient always resolves the speaker role from the transcript_id lookup Map first.
      if (transcriptId) {
        const hasExplicitRoleSignal =
          eventTypeLower.startsWith('input.') ||
          typeof obj.source === 'string' ||
          typeof obj.role === 'string' ||
          typeof deltaObj?.role === 'string' ||
          Boolean(streamId);
        const roleHint: 'user' | 'model' | undefined = hasExplicitRoleSignal
          ? resolveDuplexTranscriptRole(
              {
                ...obj,
                ...(typeof deltaObj?.role === 'string' && !obj.role ? { role: deltaObj.role } : {}),
              },
              eventType
            )
          : undefined;
        events.push({
          kind: 'transcript.append',
          transcriptId,
          text: directText,
          ...(roleHint ? { roleHint } : {}),
          finished: isFinished,
        });
      } else {
        const isUserRole =
          obj.role === 'user' ||
          obj.source === 'user' ||
          deltaObj?.role === 'user' ||
          eventTypeLower.startsWith('input.') ||
          eventTypeLower.includes('user') ||
          deltaTypeLower.includes('input') ||
          deltaTypeLower.includes('user');

        if (isUserRole) {
          if (!parsedInputContainer) {
            events.push({
              kind: 'input.transcript',
              text: directText,
              finished: isFinished,
            });
          }
        } else if (!parsedOutputContainer) {
          events.push({
            kind: 'output.transcript',
            text: directText,
            finished: isFinished,
          });
        }
      }
    }

    if (events.length > 0) {
      return events;
    }

    // Known delta event with an unhandled delta.type (e.g. thought_signature) -> log safely
    if (deltaType) {
      return [
        {
          kind: 'unknown',
          eventType: eventType || 'content.delta',
          deltaType,
          keys: topKeys,
          summary: summarizeDuplexPayloadSafe(obj),
        },
      ];
    }
  }

  // 10. Any other unrecognized event_type -> report safely without raw base64
  return [
    {
      kind: 'unknown',
      eventType: eventType || 'unknown',
      deltaType: deltaType || undefined,
      keys: topKeys,
      summary: summarizeDuplexPayloadSafe(obj),
    },
  ];
}

/**
 * Classifies Duplex 1 errors, interaction.complete reasons, and WebSocket close codes into clear
 * plain-English notifications (specifically highlighting 60s idle timeout, 15m cap, and
 * 5 RPD Free Tier quota).
 */
export function classifyDuplexError(
  rawMessage: string,
  options?: { code?: number; status?: string }
): ClassifiedDuplexError {
  const safeMsg = sanitizeDuplexErrorText((rawMessage || '').trim());
  const combined = `${safeMsg} ${options?.status ?? ''}`.toLowerCase();
  const code = options?.code;

  // 1. 60-second idle timeout
  if (
    combined.includes('idle') ||
    combined.includes('inactivity') ||
    combined.includes('60s') ||
    combined.includes('60 second') ||
    combined.includes('timed out due to no') ||
    combined.includes('silence timeout')
  ) {
    return {
      title: 'Duplex 1 ended — 60s idle timeout',
      detail:
        safeMsg ||
        'Duplex 1 automatically closes after 60 seconds of inactivity. Click Start Call to reconnect.',
      severity: 'warning',
      category: 'idle_timeout',
    };
  }

  // 2. 15-minute max session duration cap
  if (
    combined.includes('15 min') ||
    combined.includes('15m') ||
    combined.includes('max duration') ||
    combined.includes('maximum duration') ||
    combined.includes('session duration') ||
    combined.includes('session limit') ||
    combined.includes('maximum session') ||
    combined.includes('time limit')
  ) {
    return {
      title: 'Duplex 1 reached its 15-minute session cap',
      detail:
        safeMsg ||
        'Duplex 1 sessions are capped at 15 minutes max. Click Start Call to begin a fresh session.',
      severity: 'warning',
      category: 'session_cap',
    };
  }

  // 3. 5 RPD Free Tier quota / 429 / RESOURCE_EXHAUSTED
  if (
    combined.includes('429') ||
    combined.includes('resource_exhausted') ||
    combined.includes('quota') ||
    combined.includes('rate limit') ||
    combined.includes('rpd') ||
    combined.includes('too many requests') ||
    combined.includes('daily limit') ||
    code === 429
  ) {
    return {
      title: 'Duplex 1 quota limit hit (Free Tier: 5 RPD)',
      detail:
        safeMsg ||
        'Free Tier allows 5 Duplex 1 sessions/day. Add a billing-enabled Custom API Key in Settings or switch to Live 1.',
      severity: 'error',
      category: 'quota_rpd',
      action: 'settings',
    };
  }

  // 4. API key / auth / permission errors
  if (
    combined.includes('no gemini api key') ||
    combined.includes('api key') ||
    combined.includes('api_key') ||
    combined.includes('unauthenticated') ||
    combined.includes('unauthorized') ||
    combined.includes('permission_denied') ||
    code === 401 ||
    code === 403 ||
    code === 1008
  ) {
    return {
      title: `Duplex 1 authentication rejected${code ? ` (${code})` : ''}`,
      detail: safeMsg || 'Check your Gemini API key in Settings.',
      severity: 'error',
      category: 'auth',
      action: 'settings',
    };
  }

  // 5. Invalid argument / unsupported model or config
  if (
    combined.includes('invalid_argument') ||
    combined.includes('not_found') ||
    code === 1007 ||
    code === 400 ||
    code === 404
  ) {
    return {
      title: `Duplex 1 rejected session config${code ? ` (${code})` : ''}`,
      detail: safeMsg || 'Check the Activity Log for the exact server error payload.',
      severity: 'error',
      category: 'invalid_argument',
    };
  }

  return {
    title: safeMsg
      ? `Duplex 1 disconnected: ${safeMsg.slice(0, 72)}`
      : `Duplex 1 disconnected${code ? ` (code ${code})` : ''}`,
    detail: safeMsg || 'Check the Activity Log for the exact server response.',
    severity: 'error',
    category: 'generic',
    action: 'reconnect',
  };
}

export interface DuplexClientCallbacks {
  onSessionStarted: (info: {
    interactionId?: string;
    keySource?: 'custom' | 'env';
  }) => void;
  onAudioStreamStart?: (streamId: string, sampleRate: number) => void;
  onAudioDelta: (base64Pcm: string, sampleRate: number) => void;
  onAudioStreamStop?: (streamId: string) => void;
  onTranscriptStart?: (info: DuplexTranscriptRef) => void;
  onTranscriptAppend?: (info: DuplexTranscriptRef & { text: string; finished: boolean }) => void;
  onTranscriptStop?: (info: DuplexTranscriptRef) => void;
  onInputTranscript: (text: string, finished: boolean) => void;
  onOutputTranscript: (text: string, finished: boolean) => void;
  onTurnInterrupted: (eventType?: string) => void;
  onTurnComplete: () => void;
  onPacketReceived: () => void;
  onServerLog: (kind: 'info' | 'warning' | 'error', message: string, detail?: string) => void;
  onSessionEnded: (info: {
    classified: ClassifiedDuplexError;
    rawJson: string;
    code?: number;
    wasCleanUserClose: boolean;
  }) => void;
}

export interface DuplexConnectOptions {
  customApiKey?: string;
  systemInstruction: string;
  voiceName: string;
}

function getDuplexProxyWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/duplex`;
}

/**
 * Isolated transport client for Google's Live Interactions API (`gemini-live-duplex-1`).
 * Connects via our server-side `/ws/duplex` WebSocket proxy to
 * `wss://generativelanguage.googleapis.com/v1beta/interactions/live`
 * authenticating via `x-goog-api-key` header and speaking the official `event_type` protocol
 * (`interaction.create`, `input.audio.append`, `input.video.append`, `input.audio.stop`,
 * `interaction.disconnect`).
 */
export class DuplexClient {
  private ws: WebSocket | null = null;
  private isClosedByUser = false;
  private hasStartedSession = false;
  private usedCustomApiKey = false;
  private seenUnknownEventKeys = new Set<string>();
  private streamState = new DuplexSessionStreamState();
  private callbacks: DuplexClientCallbacks;

  constructor(callbacks: DuplexClientCallbacks) {
    this.callbacks = callbacks;
  }

  isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  isSessionReady(): boolean {
    return this.isOpen() && this.hasStartedSession;
  }

  connect(options: DuplexConnectOptions): void {
    this.disconnectQuietly();
    this.isClosedByUser = false;
    this.hasStartedSession = false;
    this.usedCustomApiKey = Boolean(options.customApiKey?.trim());
    this.seenUnknownEventKeys.clear();
    this.streamState.reset();

    const ws = new WebSocket(getDuplexProxyWebSocketUrl());
    this.ws = ws;

    const interactionCreate = buildDuplexInteractionCreatePayload({
      systemInstruction: options.systemInstruction,
      voiceName: options.voiceName,
    });

    ws.onopen = () => {
      if (this.isClosedByUser || this.ws !== ws) {
        ws.close();
        return;
      }

      const connectEnvelope: DuplexConnectEnvelope = {
        type: 'duplex.connect',
        customApiKey: options.customApiKey?.trim() || undefined,
        interactionCreate,
      };
      ws.send(JSON.stringify(connectEnvelope));
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      if (this.isClosedByUser || this.ws !== ws) return;
      const rawText = typeof event.data === 'string' ? event.data : '';
      if (!rawText) return;

      this.callbacks.onPacketReceived();

      let rawObj: Record<string, unknown> | null = null;
      try {
        rawObj = asRecord(JSON.parse(rawText));
      } catch {
        return;
      }
      if (!rawObj) return;

      const parsedEvents = parseDuplexServerEvents(rawText);

      // Immediately transition from Connecting -> Connected/Listening on ANY non-error server event
      if (!this.hasStartedSession) {
        const readyCheck = shouldMarkDuplexSessionReady(rawObj, parsedEvents);
        if (readyCheck.ready) {
          this.hasStartedSession = true;
          this.callbacks.onSessionStarted({
            interactionId: readyCheck.interactionId,
            keySource: readyCheck.keySource ?? (this.usedCustomApiKey ? 'custom' : 'env'),
          });
        }
      }

      for (const parsed of parsedEvents) {
        switch (parsed.kind) {
          case 'interaction.start': {
            if (!this.hasStartedSession) {
              this.hasStartedSession = true;
              this.callbacks.onSessionStarted({
                interactionId: parsed.interactionId,
                keySource: parsed.keySource ?? (this.usedCustomApiKey ? 'custom' : 'env'),
              });
            }
            break;
          }
          case 'audio.start': {
            const rate = this.streamState.startAudioStream(parsed.streamId, parsed.sampleRate);
            this.callbacks.onAudioStreamStart?.(parsed.streamId, rate);
            break;
          }
          case 'audio.delta': {
            const rate = this.streamState.resolveAudioSampleRate(
              parsed.streamId,
              parsed.mimeType,
              parsed.sampleRate
            );
            this.callbacks.onAudioDelta(parsed.data, rate);
            break;
          }
          case 'audio.stop': {
            // Mark stream finished cleanly — do NOT interrupt queued playback buffers
            this.streamState.stopAudioStream(parsed.streamId);
            this.callbacks.onAudioStreamStop?.(parsed.streamId);
            break;
          }
          case 'transcript.start': {
            const ref = this.streamState.startTranscript(parsed.transcriptId, parsed.role);
            const meta = [
              `transcript_id=${ref.transcriptId}`,
              `stream_id=${parsed.streamId ?? 'none'}`,
              `source=${parsed.source ?? 'none'}`,
              `role=${ref.role}`,
            ].join(' · ');
            this.callbacks.onServerLog('info', 'Duplex 1 transcript.start', meta);
            this.callbacks.onTranscriptStart?.(ref);
            break;
          }
          case 'transcript.append': {
            if (parsed.transcriptId && this.callbacks.onTranscriptAppend) {
              // ALWAYS look up the saved role from the transcript_id Map first so a saved "user"
              // role is never overwritten with "model" when source is omitted on the delta.
              const { ref } = this.streamState.getOrCreateTranscript(
                parsed.transcriptId,
                parsed.roleHint ?? 'model'
              );
              this.callbacks.onTranscriptAppend({
                ...ref,
                text: parsed.text,
                finished: parsed.finished,
              });
            } else if (parsed.roleHint === 'user') {
              this.callbacks.onInputTranscript(parsed.text, parsed.finished);
            } else {
              this.callbacks.onOutputTranscript(parsed.text, parsed.finished);
            }
            break;
          }
          case 'transcript.stop': {
            if (parsed.transcriptId && this.callbacks.onTranscriptStop) {
              const ref = this.streamState.stopTranscript(parsed.transcriptId);
              this.callbacks.onTranscriptStop(
                ref ?? {
                  transcriptId: parsed.transcriptId,
                  captionId: parsed.transcriptId,
                  role: parsed.roleHint ?? 'model',
                }
              );
            } else if (parsed.roleHint !== 'user') {
              this.callbacks.onTurnComplete();
            }
            break;
          }
          case 'input.transcript': {
            this.callbacks.onInputTranscript(parsed.text, parsed.finished);
            break;
          }
          case 'output.transcript': {
            this.callbacks.onOutputTranscript(parsed.text, parsed.finished);
            break;
          }
          case 'interrupted': {
            this.streamState.stopAudioStream(parsed.streamId);
            this.callbacks.onTurnInterrupted(parsed.eventType);
            break;
          }
          case 'turn.complete': {
            this.callbacks.onTurnComplete();
            break;
          }
          case 'interaction.complete': {
            const classified = classifyDuplexError(parsed.reason, {
              code: parsed.code,
              status: parsed.status,
            });
            this.callbacks.onServerLog(
              classified.severity === 'warning' ? 'warning' : 'error',
              'Duplex 1 interaction.complete',
              parsed.rawSummary
            );
            this.disconnectQuietly();
            this.callbacks.onSessionEnded({
              classified,
              rawJson: parsed.rawSummary,
              code: parsed.code,
              wasCleanUserClose: false,
            });
            return;
          }
          case 'error': {
            const classified = classifyDuplexError(parsed.message, {
              code: parsed.code,
              status: parsed.status,
            });
            this.callbacks.onServerLog(
              'error',
              `Duplex 1 server error${parsed.code ? ` (${parsed.code})` : ''}`,
              parsed.rawSummary
            );
            this.disconnectQuietly();
            this.callbacks.onSessionEnded({
              classified,
              rawJson: parsed.rawSummary,
              code: parsed.code,
              wasCleanUserClose: false,
            });
            return;
          }
          case 'proxy.close': {
            const classified = classifyDuplexError(parsed.reason, { code: parsed.code });
            this.callbacks.onServerLog(
              classified.severity === 'warning' ? 'warning' : 'error',
              `Duplex 1 upstream closed (${parsed.code ?? 'no code'})`,
              parsed.rawSummary
            );
            this.disconnectQuietly();
            this.callbacks.onSessionEnded({
              classified,
              rawJson: parsed.rawSummary,
              code: parsed.code,
              wasCleanUserClose: false,
            });
            return;
          }
          case 'unknown': {
            const dedupeKey = parsed.deltaType
              ? `${parsed.eventType}:${parsed.deltaType}`
              : parsed.eventType;
            if (
              dedupeKey &&
              dedupeKey !== 'pong' &&
              dedupeKey !== 'heartbeat' &&
              !this.seenUnknownEventKeys.has(dedupeKey)
            ) {
              this.seenUnknownEventKeys.add(dedupeKey);
              const label = parsed.deltaType
                ? `Duplex 1 unrecognized event: ${parsed.eventType} (delta.type=${parsed.deltaType})`
                : `Duplex 1 unrecognized event: ${parsed.eventType}`;
              this.callbacks.onServerLog(
                'info',
                label,
                `keys=[${parsed.keys.join(', ')}] · ${parsed.summary}`
              );
            }
            break;
          }
        }
      }
    };

    ws.onerror = () => {
      // onclose handles cleanup and user-facing reporting
    };

    ws.onclose = (closeEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.hasStartedSession = false;
      this.streamState.reset();

      if (this.isClosedByUser) {
        return;
      }

      const code = closeEvent?.code;
      const reason = sanitizeDuplexErrorText(closeEvent?.reason || '');
      const rawJson = JSON.stringify({ event_type: 'ws.close', code: code ?? null, reason });
      const classified = classifyDuplexError(reason, { code });
      this.callbacks.onServerLog(
        classified.severity === 'warning' ? 'warning' : 'error',
        `Duplex 1 WebSocket closed (${code ?? 'unknown'})`,
        rawJson
      );
      this.callbacks.onSessionEnded({
        classified,
        rawJson,
        code,
        wasCleanUserClose: false,
      });
    };
  }

  sendAudioChunk(base64Pcm16k: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.hasStartedSession) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(buildDuplexAudioAppendPayload(base64Pcm16k)));
      return true;
    } catch {
      return false;
    }
  }

  sendAudioStop(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.hasStartedSession) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(buildDuplexAudioStopPayload()));
      return true;
    } catch {
      return false;
    }
  }

  sendImageFrame(base64Jpeg: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.hasStartedSession) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(buildDuplexVideoAppendPayload(base64Jpeg)));
      return true;
    } catch {
      return false;
    }
  }

  disconnect(): void {
    this.isClosedByUser = true;
    this.disconnectQuietly(true);
  }

  private disconnectQuietly(notifyServer = false): void {
    const ws = this.ws;
    this.ws = null;
    this.hasStartedSession = false;
    this.streamState.reset();
    if (!ws) return;

    if (notifyServer && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(buildDuplexDisconnectPayload()));
      } catch {
        // Ignore teardown send errors
      }
    }

    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(1000, 'User ended Duplex 1 session');
    } catch {
      // Ignore close errors
    }
  }
}
