export const COMPRESSION_TRIGGER_LIMIT = 14000;
export const COMPRESSION_AMBER_THRESHOLD = 12000;
export const MIC_SPEECH_THRESHOLD = 0.08;
export const MIC_LOUD_THRESHOLD = 0.72;
export const MIC_CLIPPING_THRESHOLD = 0.95;
export const MODEL_AUDIBLE_THRESHOLD = 0.015;
export const WAITING_MID_TURN_SILENCE_MS = 600;
export const WAITING_AFTER_SPEECH_MS = 1500;
export const RECENT_LOCAL_SPEECH_MUTE_WINDOW_MS = 4000;
export const MIN_VALID_LIVE_TTFA_MS = 25;
export const SERVER_PACKET_DIM_SEC = 3;
export const SERVER_PACKET_AMBER_SEC = 8;

export type MicMeterZone = 'idle' | 'normal' | 'loud' | 'clipping';

export interface WaitingOnGoogleInput {
  nowMs: number;
  isConnected: boolean;
  isModelAudible: boolean;
  modelTurnOpen: boolean;
  lastModelAudibleAtMs: number | null;
  modelTurnOpenedAtMs: number | null;
  pendingReplySinceMs: number | null;
  isMuted?: boolean;
  hasPendingExplicitTurn?: boolean;
}

export interface WaitingOnGoogleState {
  isWaiting: boolean;
  waitSeconds: number;
  reason: 'mid_turn_silence' | 'awaiting_reply' | null;
}

export interface LastServerPacketState {
  secondsAgo: number | null;
  tone: 'dim' | 'normal' | 'amber';
}

export interface PlainEnglishError {
  title: string;
  detail: string;
  severity: 'error' | 'warning';
  action?: 'settings' | 'reconnect';
}

export type TelemetryTooltipKey =
  | 'context'
  | 'resume_ready'
  | 'resume_pending'
  | 'rollover'
  | 'duplex_engine'
  | 'duplex_limits'
  | 'latency'
  | 'last_packet'
  | 'model'
  | 'key_custom'
  | 'key_default'
  | 'search'
  | 'ptt'
  | 'wakelock'
  | 'watch_live'
  | 'camera_live'
  | 'watch_duplex'
  | 'camera_duplex'
  | 'thinking';

export const TELEMETRY_TOOLTIPS: Record<TelemetryTooltipKey, string> = {
  context:
    'Live 1 conversation buffer; when it hits 14k tokens, Gemini trims older turns down to ~8k so long calls stay responsive.',
  resume_ready:
    'A session handle is saved so Vesper can seamlessly roll over your call every ~10 minutes without losing context.',
  resume_pending:
    'Waiting for Gemini to issue a session handle for seamless ~10-minute call rollovers.',
  rollover:
    'Gemini is rotating the live connection soon; Vesper will reconnect automatically and keep your conversation going.',
  duplex_engine:
    'Full-duplex voice and 1 FPS vision engine that lets you and the AI talk naturally over each other.',
  duplex_limits:
    'Duplex 1 enforces a 15-minute maximum session cap and disconnects after 60 seconds of silence.',
  latency:
    'Time from when you finish speaking until the AI starts playing its first audio response.',
  last_packet:
    'Seconds since the last server packet arrived from Gemini; turns amber after 8s if a reply looks stalled.',
  model:
    'The exact Gemini real-time model currently powering this live voice session.',
  key_custom:
    'This call is authenticated with your personal Gemini API key saved in Settings.',
  key_default:
    'This call uses the server default API key; add your own key in Settings for dedicated quota.',
  search:
    'Live Google Search grounding is enabled so the AI can check current web info during this call.',
  ptt:
    'Push-to-Talk is enabled—hold Space or the mic button to talk so background noise stays muted.',
  wakelock:
    'Keeps your screen awake so the call and mic stay active without your device sleeping.',
  watch_live:
    'Sends one 768px screen frame to the AI on the selected cadence; the timer shows seconds until the next frame.',
  camera_live:
    'Sends one 768px camera frame to the AI on the selected cadence; the timer shows seconds until the next frame.',
  watch_duplex:
    'Streams your shared screen to Duplex 1 continuously at 1 frame per second.',
  camera_duplex:
    'Streams your camera feed to Duplex 1 continuously at 1 frame per second.',
  thinking:
    'Per-persona Live 1 reasoning depth. Low/Med add slight latency for coaching; High uses deeper reasoning and can approach Free Tier 65k TPM faster with continuous Watch/Camera.',
};

export interface TelemetryVisionBadgeInfo {
  kind: 'screen' | 'camera';
  label: string;
  tooltipKey: TelemetryTooltipKey;
}

/**
 * Returns the cadence-accurate tooltip text for Live 1 and Duplex 1 vision badges.
 */
export function getTelemetryVisionTooltip(
  tooltipKey: TelemetryTooltipKey,
  visionCadenceSec?: number | null
): string {
  if (tooltipKey === 'watch_live' || tooltipKey === 'camera_live') {
    const safeSec =
      typeof visionCadenceSec === 'number' &&
      Number.isFinite(visionCadenceSec) &&
      visionCadenceSec >= 1
        ? Math.round(visionCadenceSec)
        : 8;
    const sourceWord = tooltipKey === 'camera_live' ? 'camera' : 'screen';
    return `Sends one 768px ${sourceWord} frame to the AI every ${safeSec} seconds; the timer shows seconds until the next frame.`;
  }
  return TELEMETRY_TOOLTIPS[tooltipKey];
}

/**
 * Formats an unambiguous vision cadence badge for the expanded TelemetryStrip
 * (e.g., "Camera · Next 2s", "Watch · Next 4s", "Watch · 1f/2s", "Screen · 1 FPS").
 */
export function formatTelemetryVisionLabel(options: {
  isDuplex: boolean;
  isWatchingScreen: boolean;
  watchSource: 'screen' | 'camera' | null;
  watchNextFrameSeconds: number | null;
  visionCadenceSec?: number | null;
}): TelemetryVisionBadgeInfo | null {
  const { isDuplex, isWatchingScreen, watchSource, watchNextFrameSeconds, visionCadenceSec } =
    options;
  const isCamera = watchSource === 'camera';
  const isScreen = !isCamera && (isWatchingScreen || watchSource === 'screen');
  if (!isCamera && !isScreen) {
    return null;
  }

  if (isDuplex) {
    return isCamera
      ? { kind: 'camera', label: 'Camera · 1 FPS', tooltipKey: 'camera_duplex' }
      : { kind: 'screen', label: 'Screen · 1 FPS', tooltipKey: 'watch_duplex' };
  }

  const hasCountdown =
    watchNextFrameSeconds !== null && Number.isFinite(watchNextFrameSeconds);
  const secs = hasCountdown ? Math.max(0, Math.round(watchNextFrameSeconds)) : null;
  const safeCadenceSec =
    typeof visionCadenceSec === 'number' &&
    Number.isFinite(visionCadenceSec) &&
    visionCadenceSec >= 1
      ? Math.round(visionCadenceSec)
      : 8;

  if (isCamera) {
    return {
      kind: 'camera',
      label: secs !== null ? `Camera · Next ${secs}s` : `Camera · 1f/${safeCadenceSec}s`,
      tooltipKey: 'camera_live',
    };
  }

  return {
    kind: 'screen',
    label: secs !== null ? `Watch · Next ${secs}s` : `Watch · 1f/${safeCadenceSec}s`,
    tooltipKey: 'watch_live',
  };
}

/**
 * Formats a token count compactly (e.g. 9200 -> "9.2k", 14000 -> "14k", 840 -> "840").
 */
export function formatCompactTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe < 1000) {
    return String(safe);
  }
  const thousands = safe / 1000;
  const rounded = Math.round(thousands * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
}

/**
 * Builds the subtle live telemetry label (e.g., "~9.2k / 14k" or "9.2k / 14k").
 */
export function formatTokenTelemetryLabel(
  totalTokens: number | null,
  triggerLimit = COMPRESSION_TRIGGER_LIMIT
): string | null {
  if (totalTokens === null || !Number.isFinite(totalTokens) || totalTokens <= 0) {
    return null;
  }
  return `~${formatCompactTokenCount(totalTokens)} / ${formatCompactTokenCount(triggerLimit)}`;
}

/**
 * Formats the progress-bar gauge label (e.g. "9.1k / 14k" or "0 / 14k").
 */
export function formatContextGaugeLabel(
  totalTokens: number | null,
  triggerLimit = COMPRESSION_TRIGGER_LIMIT
): string {
  const safe =
    totalTokens !== null && Number.isFinite(totalTokens) && totalTokens > 0 ? totalTokens : 0;
  return `${formatCompactTokenCount(safe)} / ${formatCompactTokenCount(triggerLimit)}`;
}

/**
 * Returns clamped 0..100 percentage of context tokens against the 14k compression trigger.
 */
export function getContextUsagePercent(
  totalTokens: number | null,
  triggerLimit = COMPRESSION_TRIGGER_LIMIT
): number {
  if (totalTokens === null || !Number.isFinite(totalTokens) || totalTokens <= 0 || triggerLimit <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((totalTokens / triggerLimit) * 100)));
}

/**
 * Returns true when context usage crosses the amber threshold (above 12k tokens).
 */
export function isContextNearCompression(
  totalTokens: number | null,
  amberThreshold = COMPRESSION_AMBER_THRESHOLD
): boolean {
  return (
    totalTokens !== null &&
    Number.isFinite(totalTokens) &&
    totalTokens > amberThreshold
  );
}

/**
 * Detects a meaningful sliding-window token drop caused by contextWindowCompression
 * (requires prior tokens >= 2000 and a drop of at least 1000 tokens).
 */
export function detectTokenCompressionDrop(
  previousTokens: number | null,
  nextTokens: number
): boolean {
  if (previousTokens === null || !Number.isFinite(previousTokens) || !Number.isFinite(nextTokens)) {
    return false;
  }
  return previousTokens >= 2000 && nextTokens > 0 && previousTokens - nextTokens >= 1000;
}

export interface TokenCompressionPeakState {
  previousTokens: number | null;
  peakTokens: number | null;
}

export interface TokenCompressionEvaluation {
  compressed: boolean;
  droppedFromTokens: number | null;
  nextState: TokenCompressionPeakState;
}

/**
 * Evaluates incoming Live 1 token usage against the highest token count observed since the
 * last compression (or session start), catching both single-step 14k→8k drops and stepped
 * multi-packet reductions where each individual drop is < 1000 tokens.
 * Resets the peak to `nextTokens` whenever compression fires.
 */
export function evaluateTokenCompressionPeak(
  state: TokenCompressionPeakState,
  nextTokens: number
): TokenCompressionEvaluation {
  if (!Number.isFinite(nextTokens) || nextTokens <= 0) {
    return {
      compressed: false,
      droppedFromTokens: null,
      nextState: {
        previousTokens: state.previousTokens,
        peakTokens: state.peakTokens,
      },
    };
  }

  const prev =
    state.previousTokens !== null && Number.isFinite(state.previousTokens) && state.previousTokens > 0
      ? state.previousTokens
      : null;
  const peak =
    state.peakTokens !== null && Number.isFinite(state.peakTokens) && state.peakTokens > 0
      ? state.peakTokens
      : null;
  const baseline =
    prev === null && peak === null ? null : Math.max(prev ?? 0, peak ?? 0);

  if (detectTokenCompressionDrop(baseline, nextTokens)) {
    return {
      compressed: true,
      droppedFromTokens: baseline,
      nextState: {
        previousTokens: nextTokens,
        peakTokens: nextTokens,
      },
    };
  }

  const nextPeak = peak === null ? nextTokens : Math.max(peak, nextTokens);
  return {
    compressed: false,
    droppedFromTokens: null,
    nextState: {
      previousTokens: nextTokens,
      peakTokens: nextPeak,
    },
  };
}

/**
 * Formats Time-to-First-Audio latency compactly (e.g. "410ms", "1.4s").
 */
export function formatLatencyMs(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) {
    return null;
  }
  const rounded = Math.round(ms);
  if (rounded < 1000) {
    return `${rounded}ms`;
  }
  return `${(rounded / 1000).toFixed(1)}s`;
}

/**
 * Classifies mic loudness into Discord-style meter color zones:
 * muted/silent -> idle, normal speech -> green, loud -> yellow, clipping -> red.
 */
export function classifyMicMeterZone(
  level: number,
  isMuted: boolean,
  isClipping = false
): MicMeterZone {
  if (isMuted || !Number.isFinite(level) || level <= 0.01) {
    return 'idle';
  }
  if (isClipping || level >= MIC_CLIPPING_THRESHOLD) {
    return 'clipping';
  }
  if (level >= MIC_LOUD_THRESHOLD) {
    return 'loud';
  }
  return 'normal';
}

/**
 * Decides whether engaging Mute or releasing PTT should start the Thinking / Waiting-on-Google
 * timer. Returns false for silent auto-mute (e.g. mid-call mic test) or when there was no recent
 * unmuted speech/transcript activity, preventing fake stall banners while muted and idle.
 */
export function shouldArmThinkingOnMuteRelease(input: {
  silent?: boolean;
  hasActiveUserTranscript: boolean;
  lastLocalSpeechAtPerfMs: number | null;
  nowPerfMs: number;
  recentSpeechWindowMs?: number;
}): boolean {
  if (input.silent) return false;
  if (input.hasActiveUserTranscript) return true;
  if (
    input.lastLocalSpeechAtPerfMs === null ||
    !Number.isFinite(input.lastLocalSpeechAtPerfMs) ||
    !Number.isFinite(input.nowPerfMs)
  ) {
    return false;
  }
  const windowMs = input.recentSpeechWindowMs ?? RECENT_LOCAL_SPEECH_MUTE_WINDOW_MS;
  const elapsed = input.nowPerfMs - input.lastLocalSpeechAtPerfMs;
  return elapsed >= 0 && elapsed <= windowMs;
}

/**
 * Guards Live 1 TTFA anchor resets from late/bleed `interim_input_transcript` or non-final
 * `input_transcript` events arriving while a model turn is already open and streaming audio.
 */
export function shouldReanchorTurnFromInputTranscript(input: {
  isFinal: boolean;
  modelTurnOpen: boolean;
  isModelAudible: boolean;
}): boolean {
  if (input.isFinal) return true;
  if (input.modelTurnOpen || input.isModelAudible) return false;
  return true;
}

/**
 * Rejects bogus sub-25ms Live 1 audio latency samples caused by mid-turn transcript echoes
 * clobbering the turn start timestamp right before an already-streaming PCM chunk arrives.
 */
export function shouldAcceptLiveTtfaSample(input: {
  elapsedMs: number;
  modelTurnAlreadyOpen: boolean;
  minValidMs?: number;
}): boolean {
  if (!Number.isFinite(input.elapsedMs) || input.elapsedMs < 0) return false;
  if (input.modelTurnAlreadyOpen && input.elapsedMs < (input.minValidMs ?? MIN_VALID_LIVE_TTFA_MS)) {
    return false;
  }
  return true;
}

/**
 * Evaluates whether the AI Persona should transition from Speaking/Thinking/Listening
 * into "Waiting on Google... (Xs)" so the UI never freezes on a fake solid green bar:
 * 1. Audio playback went silent / finished for >600ms while turnComplete still hasn't arrived.
 * 2. User finished speaking (or sent input) and no model audio arrived for >1.5s.
 * Muted idle sessions with no explicit pending turn never falsely trigger Waiting on Google.
 */
export function evaluateWaitingOnGoogleState(
  input: WaitingOnGoogleInput
): WaitingOnGoogleState {
  if (!input.isConnected || input.isModelAudible) {
    return { isWaiting: false, waitSeconds: 0, reason: null };
  }

  if (input.isMuted && !input.modelTurnOpen && !input.hasPendingExplicitTurn) {
    return { isWaiting: false, waitSeconds: 0, reason: null };
  }

  if (input.modelTurnOpen) {
    const silenceStart = input.lastModelAudibleAtMs ?? input.modelTurnOpenedAtMs;
    if (silenceStart !== null) {
      const silentMs = Math.max(0, input.nowMs - silenceStart);
      if (silentMs > WAITING_MID_TURN_SILENCE_MS) {
        return {
          isWaiting: true,
          waitSeconds: Math.max(1, Math.floor(silentMs / 1000)),
          reason: 'mid_turn_silence',
        };
      }
    }
  }

  if (input.pendingReplySinceMs !== null) {
    const waitingMs = Math.max(0, input.nowMs - input.pendingReplySinceMs);
    if (waitingMs > WAITING_AFTER_SPEECH_MS) {
      return {
        isWaiting: true,
        waitSeconds: Math.max(1, Math.floor(waitingMs / 1000)),
        reason: 'awaiting_reply',
      };
    }
  }

  return { isWaiting: false, waitSeconds: 0, reason: null };
}

/**
 * Computes the live "Last server packet: Xs ago" telemetry readout and color tone:
 * - dim under 3s
 * - amber if >8s with no packets during an open turn
 * - neutral otherwise
 */
export function evaluateLastServerPacketState(
  lastPacketAtMs: number | null,
  nowMs: number,
  isTurnOpen: boolean
): LastServerPacketState {
  if (lastPacketAtMs === null || !Number.isFinite(lastPacketAtMs)) {
    return { secondsAgo: null, tone: 'dim' };
  }
  const secondsAgo = Math.max(0, Math.floor((nowMs - lastPacketAtMs) / 1000));
  if (secondsAgo > SERVER_PACKET_AMBER_SEC && isTurnOpen) {
    return { secondsAgo, tone: 'amber' };
  }
  if (secondsAgo < SERVER_PACKET_DIM_SEC) {
    return { secondsAgo, tone: 'dim' };
  }
  return { secondsAgo, tone: 'normal' };
}

const INACTIVITY_CLOSE_PATTERN = /inactivit|idle/i;

/**
 * Detects Gemini Live close reasons caused by client inactivity or idle timeouts
 * (sent with WebSocket close code 1008 after ~60s of muted/silent input).
 * Intentionally narrowed to avoid matching generic network/request timeouts.
 */
export function isInactivityCloseError(reason?: string): boolean {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return false;
  return INACTIVITY_CLOSE_PATTERN.test(text);
}

/**
 * Converts raw WebSocket close codes, Gemini Live API errors, and browser mic errors
 * into clear, plain-English toast messages with suggested next actions.
 */
export function formatPlainEnglishError(
  rawMessage: string,
  options?: { code?: number; willReconnect?: boolean }
): PlainEnglishError {
  const msg = (rawMessage || '').trim();
  const lower = msg.toLowerCase();
  const code = options?.code;
  const willReconnect = Boolean(options?.willReconnect);

  // Rate limit / quota exhaustion (429)
  if (
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests')
  ) {
    return {
      title: 'Rate limit hit (429) — wait ~30s and click Reconnect',
      detail: 'Your Gemini API key hit its per-minute quota. Wait briefly or switch keys in Settings.',
      severity: 'error',
      action: 'settings',
    };
  }

  // Mic permission or hardware errors
  if (
    lower.includes('permission was denied') ||
    lower.includes('permission denied') ||
    lower.includes('notallowederror')
  ) {
    return {
      title: 'Mic permission denied',
      detail: 'Allow microphone access in your browser address bar, then click Start Call again.',
      severity: 'error',
    };
  }

  if (lower.includes('no microphone detected') || lower.includes('notfounderror')) {
    return {
      title: 'No microphone found',
      detail: 'Plug in a microphone or pick another input device in Settings > Audio Check.',
      severity: 'error',
      action: 'settings',
    };
  }

  if (lower.includes('in use by another app') || lower.includes('notreadableerror')) {
    return {
      title: 'Microphone busy',
      detail: 'Another app is holding your mic exclusively. Close it or pick another mic in Settings.',
      severity: 'error',
      action: 'settings',
    };
  }

  // Inactivity / idle session close (Gemini Live sends code 1008 after ~60s muted/silent)
  // Must run BEFORE the generic code === 1008 auth rejection fallback.
  if (isInactivityCloseError(msg)) {
    return {
      title: 'Call ended due to inactivity',
      detail: 'Stay unmuted or keep Mute Keepalive enabled to avoid idle disconnects.',
      severity: 'warning',
    };
  }

  // Missing or invalid API key / auth rejection (1008)
  if (
    lower.includes('no gemini api key') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid key') ||
    lower.includes('permission_denied') ||
    lower.includes('authentication') ||
    lower.includes('unauthenticated') ||
    code === 1008
  ) {
    const codeTag = code ? ` (code ${code})` : '';
    return {
      title: `API key rejected${codeTag} — check your key in Settings`,
      detail: msg || 'Open Settings to enter a valid Gemini API key.',
      severity: 'error',
      action: 'settings',
    };
  }

  // Upstream server drop (code 1011) or abnormal close (code 1006)
  if (code === 1011 || lower.includes('1011')) {
    return {
      title: willReconnect
        ? 'Connection dropped (code 1011) — auto-reconnecting with memory'
        : 'Connection dropped (code 1011) — click Reconnect to resume',
      detail: msg && msg !== '1011' ? msg : 'Gemini Live closed the stream unexpectedly.',
      severity: willReconnect ? 'warning' : 'error',
      action: willReconnect ? undefined : 'reconnect',
    };
  }

  if (code === 1006 || lower.includes('1006')) {
    return {
      title: willReconnect
        ? 'Network hiccup (code 1006) — auto-reconnecting with memory'
        : 'Network connection lost (code 1006)',
      detail: 'Your WebSocket dropped unexpectedly. Memory is preserved.',
      severity: willReconnect ? 'warning' : 'error',
      action: willReconnect ? undefined : 'reconnect',
    };
  }

  if (typeof code === 'number' && code !== 1000) {
    return {
      title: willReconnect
        ? `Connection closed (code ${code}) — auto-reconnecting with memory`
        : `Connection closed (code ${code})`,
      detail: msg || 'The live voice session closed unexpectedly.',
      severity: willReconnect ? 'warning' : 'error',
      action: willReconnect ? undefined : 'reconnect',
    };
  }

  return {
    title: msg || 'Voice connection error',
    detail: 'Try clicking Reconnect or checking your API key in Settings.',
    severity: 'error',
    action: 'reconnect',
  };
}

const COMPACT_VISION_TOKENS_PER_FRAME = 258;

export interface CompactCallDebugInput {
  voiceMode: 'live1' | 'duplex1';
  lastResponseLatencyMs: number | null;
  hasResumptionHandle: boolean;
  goAwaySecondsLeft: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
  watchSource: 'screen' | 'camera' | null;
  skippedVisionFrames: number;
}

export interface CompactCallDebugSummary {
  engineLabel: 'Live 1' | 'Duplex 1';
  latencyLabel: string;
  sessionStatusLabel: string;
  sessionStatusTone: 'good' | 'amber' | 'muted';
  packetAgeLabel: string;
  packetTone: 'dim' | 'normal' | 'amber';
  visionDedupLabel: string | null;
}

export interface CompactVisionFrameMetaInput {
  seq: number;
  width: number;
  height: number;
  sentAt: number;
}

/**
 * Formats a concise single-line dedup readout for mini/PiP Vision & Debug panels,
 * e.g. `Skipped 12 · ~3.1k tok saved` or `Skipped 0 · ~0 tok saved`.
 */
export function formatCompactVisionDedupLabel(skippedFrameCount: number): string {
  const safeCount =
    Number.isFinite(skippedFrameCount) && skippedFrameCount > 0
      ? Math.floor(skippedFrameCount)
      : 0;
  const savedTokens = safeCount * COMPACT_VISION_TOKENS_PER_FRAME;
  return `Skipped ${safeCount} · ~${formatCompactTokenCount(savedTokens)} tok saved`;
}

/**
 * Formats compact metadata for the latest transmitted AI Frame inside mini/PiP panels:
 * `#seq · Screen/Cam · W×H · h:mm:ss AM/PM`
 */
export function formatCompactVisionFrameMeta(
  frame: CompactVisionFrameMetaInput,
  watchSource: 'screen' | 'camera' | null
): string {
  const seq = Number.isFinite(frame.seq) && frame.seq > 0 ? Math.floor(frame.seq) : 1;
  const sourceLabel = watchSource === 'camera' ? 'Cam' : 'Screen';
  const width = Number.isFinite(frame.width) && frame.width > 0 ? Math.round(frame.width) : 0;
  const height = Number.isFinite(frame.height) && frame.height > 0 ? Math.round(frame.height) : 0;
  const date = new Date(frame.sentAt);
  let timeLabel = '--:--:--';
  if (Number.isFinite(date.getTime())) {
    const rawHours = date.getHours();
    const period = rawHours >= 12 ? 'PM' : 'AM';
    const hour12 = rawHours % 12 || 12;
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    timeLabel = `${hour12}:${mm}:${ss} ${period}`;
  }
  return `#${seq} · ${sourceLabel} · ${width}×${height} · ${timeLabel}`;
}

/**
 * Builds a concise 1-2 line telemetry summary reusing existing live call state
 * for the collapsed-by-default Vision & Debug drawer in mini and PiP call panels.
 */
export function buildCompactCallDebugSummary(
  input: CompactCallDebugInput
): CompactCallDebugSummary {
  const isDuplex = input.voiceMode === 'duplex1';
  const engineLabel = isDuplex ? 'Duplex 1' : 'Live 1';
  const latencyLabel = formatLatencyMs(input.lastResponseLatencyMs) ?? '—';

  let sessionStatusLabel: string;
  let sessionStatusTone: 'good' | 'amber' | 'muted';

  if (isDuplex) {
    sessionStatusLabel = '15m cap';
    sessionStatusTone = 'muted';
  } else if (
    input.goAwaySecondsLeft !== null &&
    Number.isFinite(input.goAwaySecondsLeft)
  ) {
    sessionStatusLabel = `Rollover ${Math.max(0, Math.round(input.goAwaySecondsLeft))}s`;
    sessionStatusTone = 'amber';
  } else if (input.hasResumptionHandle) {
    sessionStatusLabel = 'Resume Ready';
    sessionStatusTone = 'good';
  } else {
    sessionStatusLabel = 'Resume pending';
    sessionStatusTone = 'muted';
  }

  const packetAgeLabel =
    input.lastServerPacketAgoSec !== null && Number.isFinite(input.lastServerPacketAgoSec)
      ? `Packet ${Math.max(0, Math.floor(input.lastServerPacketAgoSec))}s`
      : 'Packet —';

  const visionDedupLabel =
    input.watchSource !== null
      ? formatCompactVisionDedupLabel(input.skippedVisionFrames)
      : null;

  return {
    engineLabel,
    latencyLabel,
    sessionStatusLabel,
    sessionStatusTone,
    packetAgeLabel,
    packetTone: input.lastServerPacketTone,
    visionDedupLabel,
  };
}
