import { useCallback, useEffect, useRef, useState } from 'react';
import {
  playCallEndedChime,
  playCallJoinedChime,
  playMuteChime,
} from '../audio/callChimes';
import { VoiceAudioEngine } from '../audio/voiceAudioEngine';
import { DEFAULT_VOICE_FX } from '../utils/voiceFx';
import type { VoiceFxConfig } from '../utils/voiceFx';
import { normalizeLiveModelId } from '../constants/defaultPrompt';
import type { LiveModelId } from '../constants/defaultPrompt';
import {
  appendActivityEvent,
  formatShortHandle,
} from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind } from '../utils/activityLog';
import {
  formatShortMicName,
} from '../utils/audioDevices';
import {
  DEFAULT_MIC_PROCESSING_SETTINGS,
  summarizeAppliedMicTrackSettings,
} from '../utils/micAudioSettings';
import type {
  ActiveMicCaptureSnapshot,
  MicProcessingSettings,
} from '../utils/micAudioSettings';
import {
  resetAudioLevels,
  setModelAudioLevel,
  setUserAudioLevel,
} from '../utils/audioLevelStore';
import {
  incrementCallDurationSeconds,
  resetCallDuration,
  setCallDurationSeconds,
} from '../utils/callDurationStore';
import {
  CALL_HEARTBEAT_INTERVAL_MS,
  createCallHeartbeatTracker,
} from '../utils/callHeartbeat';
import type { CallHeartbeatTracker } from '../utils/callHeartbeat';
import {
  classifyLiveFatalEndReason,
  isReconnectableLiveClose,
  resolveReconnectExhaustedEndReason,
  updatePendingReconnectEndHint,
} from '../utils/callEndReason';
import type { CallEndReason, PendingReconnectEndHint } from '../utils/callEndReason';
import {
  classifyMicHealthEvent,
  OS_MUTE_DEBOUNCE_MS,
  resolvePreferredReconnectDeviceId,
  toMicHealthWarning,
} from '../utils/micWatchdog';
import type { MicHealthResult, MicHealthWarning } from '../utils/micWatchdog';
import {
  appendCallEndedDivider,
  appendCallMemoryDivider,
  appendCaptionDelta,
  appendUserImageCaption,
  appendUserTextCaption,
  attachLinkPreviewToCaption,
  extractSpokenCaptions,
  finalizeModelCaption,
  isDividerEntry,
  markLatestModelCaptionGrounded,
  setInterimUserCaption,
} from '../utils/captions';
import type { CaptionEntry, CaptionRecalledMoment, SpokenCaptionLine } from '../utils/captions';
import {
  extractFirstHttpUrl,
  formatLinkPreviewForModel,
  toCaptionLinkPreview,
} from '../utils/linkPreview';
import { fetchCameoContinuity, fetchLinkPreview } from '../utils/syncClient';
import {
  advanceLiveContextOnCompression,
  createEmptyLiveContextState,
  createLiveContextOnConnect,
} from '../utils/contextWindow';
import type { LiveContextTrackingState } from '../utils/contextWindow';
import { createEmptyLiveCompressionStats } from '../utils/callContextStatus';
import type { LiveCompressionStats } from '../utils/callContextStatus';
import {
  captureSingleScreenFrame,
  hasVisionCropChanged,
  loadLiveVisionCadence,
  sanitizeLiveVisionCadence,
  saveLiveVisionCadence,
  ScreenWatchController,
} from '../utils/imageFrame';
import { detectHasMultipleVideoInputs } from '../utils/visionCamera';
import type {
  CameraFacingMode,
  LiveVisionCadenceSec,
  NormalizedCropRect,
  TransmittedVisionFrame,
  VisionWatchSource,
} from '../utils/imageFrame';
import type { VisionFrameCaptureInput } from '../utils/visionHistory';
import {
  prepareLiveSeedCaptionsForStart,
  resolveClientTimeZone,
} from '../utils/memoryHelpers';
import {
  getDefaultMuteKeepalivePcmBase64,
  MUTE_KEEPALIVE_INTERVAL_MS,
  shouldSendMuteKeepalivePulse,
} from '../utils/liveMuteKeepalive';
import type { Persona, PersonaThinkingLevel } from '../utils/personaStorage';
import { normalizePersonaThinkingLevel } from '../utils/personaStorage';
import { MAX_THOUGHT_TOKENS_COUNTER } from '../utils/usageTracking';
import {
  createReasoningTimerState,
  extractTurnTokenUsage,
  formatReasoningActivityDuration,
  mergeTurnMetrics,
  patchCaptionTurnMetricsById,
  sanitizeTurnMetrics,
  transitionReasoningTimer,
} from '../utils/turnMetrics';
import type { TurnMetrics } from '../utils/turnMetrics';
import {
  evaluateLastServerPacketState,
  evaluateTokenCompressionPeak,
  evaluateWaitingOnGoogleState,
  formatCompactTokenCount,
  formatPlainEnglishError,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
  shouldAcceptLiveTtfaSample,
  shouldArmThinkingOnMuteRelease,
  shouldReanchorTurnFromInputTranscript,
} from '../utils/telemetry';
import {
  isLiveCallIdleForSilentContext,
  TODAY_ARC_SILENT_MAX_CHARS,
  TODAY_ARC_SILENT_QUEUE_EXPIRE_MS,
} from '../utils/todayArc';
import type {
  TodayArcMidCallRefreshStatus,
  TodayArcMidCallSkipReason,
} from '../utils/todayArc';

export type CallStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'rolling_over';

export type CallPhase =
  | 'idle'
  | 'connecting'
  | 'loading_memory'
  | 'listening'
  | 'thinking'
  | 'waiting_on_google'
  | 'searching'
  | 'speaking'
  | 'rolling_over'
  | 'reconnecting';

export interface CallNotice {
  title: string;
  detail?: string;
  severity: 'error' | 'warning' | 'info' | 'success';
  action?: 'settings' | 'reconnect';
}

interface ServerWsMessage {
  type:
    | 'status'
    | 'audio'
    | 'input_transcript'
    | 'interim_input_transcript'
    | 'output_transcript'
    | 'interrupted'
    | 'turn_complete'
    | 'model_activity'
    | 'resumption_handle'
    | 'go_away'
    | 'ws_close'
    | 'searching'
    | 'usage'
    | 'grounding'
    | 'interaction_status'
    | 'error';
  status?:
    | 'connecting'
    | 'loading_memory'
    | 'connected'
    | 'reconnecting'
    | 'rolling_over'
    | 'disconnected'
    | 'IN_PROGRESS'
    | 'IDLE';
  data?: string;
  text?: string;
  finished?: boolean;
  handle?: string | null;
  resumable?: boolean;
  seededLines?: number;
  seededTranscript?: SpokenCaptionLine[];
  reseeded?: boolean;
  resumed?: boolean;
  keySource?: 'custom' | 'env';
  model?: string;
  thinkingLevel?: PersonaThinkingLevel | null;
  timeLeftMs?: number;
  code?: number | null;
  reason?: string;
  willReconnect?: boolean;
  fallbackFresh?: boolean;
  retryingHandle?: boolean;
  totalTokenCount?: number | null;
  reportedTotalTokenCount?: number | null;
  promptTokenCount?: number | null;
  responseTokenCount?: number | null;
  thoughtsTokenCount?: number | null;
  queries?: string[];
  message?: string;
  endReason?: CallEndReason;
  fatal?: boolean;
}

export interface CallEndedClientEvent {
  personaId: string;
  mode: 'live' | 'duplex';
  reason: CallEndReason;
  detail?: string | null;
  code?: number | null;
  startedAt?: string | null;
  endedAtMs: number;
  durationSec: number;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

export interface LiveContextCompressedEvent {
  personaId: string;
  droppedFromTokens: number | null;
  nextTokens: number;
  compressionCount: number;
  timestamp: number;
}

export interface LiveSessionConnectedEvent {
  personaId: string;
  mode: 'fresh' | 'resume_call' | 'reconnect';
  resumed: boolean;
  fallbackFresh: boolean;
  seededLines: number;
  seededTranscript?: SpokenCaptionLine[];
  effectiveSystemInstruction: string;
  hasCameoContinuity: boolean;
  atMs: number;
}

export interface UseLiveVoiceCallParams {
  activePersona: Persona;
  composedSystemInstruction?: string;
  /** Optional fresh resolver invoked at Start Call / reconnect so local date & time are never stale. */
  resolveSystemInstruction?: (
    personaId?: string,
    options?: { includeConversationGap?: boolean }
  ) => string;
  customApiKey: string;
  liveModel: LiveModelId;
  micDeviceId: string;
  micProcessing?: MicProcessingSettings;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  muteKeepaliveEnabled?: boolean;
  aiVolume: number;
  voiceFx?: VoiceFxConfig;
  onUpdatePersonaCaptions: (
    personaId: string,
    updater: (prev: CaptionEntry[]) => CaptionEntry[]
  ) => void;
  onUpdatePersonaHandle: (personaId: string, handle: string | null) => void;
  onVisionFrameSent?: (personaId: string, frame: VisionFrameCaptureInput) => void;
  onContextCompressed?: (event: LiveContextCompressedEvent) => void;
  onSessionConnected?: (event: LiveSessionConnectedEvent) => void;
  onCallEnded?: (event: CallEndedClientEvent) => void;
  onNotice?: (notice: CallNotice) => void;
}

export interface UseLiveVoiceCallResult {
  status: CallStatus;
  callPhase: CallPhase;
  activeLiveModel: LiveModelId;
  activeThinkingLevel: PersonaThinkingLevel;
  isModelReasoning: boolean;
  sessionThoughtsTokens: number;
  isCallActive: boolean;
  isMuted: boolean;
  isPttHolding: boolean;
  isModelSpeaking: boolean;
  isWatchingScreen: boolean;
  isWatchingCamera: boolean;
  watchSource: VisionWatchSource | null;
  watchStream: MediaStream | null;
  watchTrackLabel: string;
  cameraFacingMode: CameraFacingMode;
  hasMultipleCameras: boolean;
  lastSentFrame: TransmittedVisionFrame | null;
  skippedVisionFrames: number;
  inputAnalyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  isWakeLockActive: boolean;
  hasResumptionHandle: boolean;
  activeMicName: string;
  activeMicCapture: ActiveMicCaptureSnapshot | null;
  noMicSignalWarning: boolean;
  micHealth: MicHealthWarning | null;
  isReconnectingMic: boolean;
  loadingMemoryLines: number;
  thinkingElapsedSec: number;
  waitingOnGoogleSec: number | null;
  lastResponseLatencyMs: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
  tokenCount: number | null;
  recentlyCompressed: boolean;
  liveContextState: LiveContextTrackingState;
  compressionStats: LiveCompressionStats;
  lastArcRefresh: TodayArcMidCallRefreshStatus;
  goAwaySecondsLeft: number | null;
  watchNextFrameSeconds: number | null;
  visionCadenceSec: LiveVisionCadenceSec;
  setVisionCadenceSec: (nextSec: LiveVisionCadenceSec) => void;
  visionCropRect: NormalizedCropRect | null;
  setVisionCropRect: (next: NormalizedCropRect | null) => void;
  activityEvents: ActivityEvent[];
  errorMessage: string | null;
  startCall: (personaOverride?: Persona) => Promise<void>;
  endCall: () => void;
  reconnectCall: () => void;
  reconnectMic: (
    deviceIdOverride?: string,
    options?: { micProcessing?: MicProcessingSettings }
  ) => Promise<boolean>;
  getActiveMicTrack: () => MediaStreamTrack | null;
  setMuted: (muted: boolean, options?: { silent?: boolean }) => void;
  toggleMute: () => void;
  setPttHolding: (holding: boolean) => void;
  sendTextMessage: (
    text: string,
    options?: {
      recalledMoment?: CaptionRecalledMoment;
      recallLiveText?: string;
      recallSeedText?: string;
    }
  ) => boolean;
  /**
   * Injects a silent context turn into the open Live 1 session (triggering a natural spoken host
   * reaction without appending a duplicate "You:" caption bubble). Strictly verifies
   * `callPersonaIdRef.current === options.targetPersonaId` so switching sidebar views mid-request
   * still reaches the active host, while ending or switching calls safely no-ops.
   */
  injectContextTurn: (
    text: string,
    options?: {
      targetPersonaId?: string;
      seedText?: string;
      imageBase64?: string;
      activityLabel?: string;
    }
  ) => boolean;
  /**
   * Queues a silent mid-call context refresh (`clientContent` with `turnComplete: false`)
   * flushed only once the Live 1 session is genuinely idle for 1.5s.
   */
  queueSilentContextRefresh: (
    text: string,
    options: {
      targetPersonaId: string;
      beatsCount: number;
      estimatedTokens: number;
      beatLines?: string[];
      onSent?: (refreshedAtMs: number) => void;
      onExpired?: () => void;
      onCancelled?: (atMs: number) => void;
    }
  ) => boolean;
  cancelPendingSilentContextRefresh: () => void;
  recordArcRefreshSkip: (reason: Extract<TodayArcMidCallSkipReason, 'cooldown' | 'no_new_beats'>) => void;
  sendImageFrame: (
    base64Jpeg: string,
    options?: {
      thumbnailDataUrl?: string;
      fullDataUrl?: string;
      captionLabel?: string;
      dimensionsLabel?: string;
    }
  ) => boolean;
  snapScreen: () => Promise<boolean>;
  toggleWatchScreen: () => Promise<void>;
  switchWatchScreen: () => Promise<void>;
  toggleWatchCamera: () => Promise<void>;
  flipWatchCamera: () => Promise<void>;
  stopScreenWatch: () => void;
  clearError: () => void;
  clearActivityEvents: () => void;
  logActivityEvent: (kind: ActivityEventKind, message: string, detail?: string) => void;
  syncLiveSystemInstruction: (instruction: string) => void;
  setVoiceFxImmediate: (fx: VoiceFxConfig) => void;
}

const MANUAL_RECONNECT_WAIT_MS = 1500;
const NO_MIC_SIGNAL_DELAY_MS = 5000;
const MODEL_REASONING_STALE_MS = 45_000;
const LATE_USAGE_WINDOW_MS = 10_000;

interface PendingLiveTurnMetrics {
  model: LiveModelId;
  thinkingLevel: PersonaThinkingLevel;
  latencyMs: number | null;
  thinkTimeMs: number | null;
  promptTokens: number | null;
  outputTokens: number | null;
  thoughtsTokens: number | null;
  totalTokens: number | null;
  hasModelActivity: boolean;
  modelCaptionId: string | null;
}

interface FinalizedLiveTurnMetrics {
  personaId: string;
  captionId: string;
  finalizedAtPerfMs: number;
  metrics: TurnMetrics;
  awaitingIdle: boolean;
}

function getLiveWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/live`;
}

export function useLiveVoiceCall({
  activePersona,
  composedSystemInstruction,
  resolveSystemInstruction,
  customApiKey,
  liveModel,
  micDeviceId,
  micProcessing = DEFAULT_MIC_PROCESSING_SETTINGS,
  googleSearchEnabled,
  pushToTalkEnabled,
  callChimesEnabled,
  muteKeepaliveEnabled = true,
  aiVolume,
  voiceFx = DEFAULT_VOICE_FX,
  onUpdatePersonaCaptions,
  onUpdatePersonaHandle,
  onVisionFrameSent,
  onContextCompressed,
  onSessionConnected,
  onCallEnded,
  onNotice,
}: UseLiveVoiceCallParams): UseLiveVoiceCallResult {
  const [status, setStatus] = useState<CallStatus>('idle');
  const [activeLiveModel, setActiveLiveModel] = useState<LiveModelId>(liveModel);
  const activeLiveModelRef = useRef<LiveModelId>(liveModel);
  activeLiveModelRef.current = activeLiveModel;
  const [activeThinkingLevel, setActiveThinkingLevel] = useState<PersonaThinkingLevel>(() =>
    normalizePersonaThinkingLevel(activePersona.thinkingLevel)
  );
  const [isModelReasoning, setIsModelReasoning] = useState(false);
  const [sessionThoughtsTokens, setSessionThoughtsTokens] = useState(0);
  const [isLoadingMemory, setIsLoadingMemory] = useState(false);
  const [loadingMemoryLines, setLoadingMemoryLines] = useState(0);
  const [isThinking, setIsThinking] = useState(false);
  const [thinkingElapsedSec, setThinkingElapsedSec] = useState(0);
  const [waitingOnGoogleSec, setWaitingOnGoogleSec] = useState<number | null>(null);
  const [lastResponseLatencyMs, setLastResponseLatencyMs] = useState<number | null>(null);
  const [lastServerPacketAgoSec, setLastServerPacketAgoSec] = useState<number | null>(null);
  const [lastServerPacketTone, setLastServerPacketTone] = useState<'dim' | 'normal' | 'amber'>('dim');
  const [isSearchingWeb, setIsSearchingWeb] = useState(false);
  const [isMuted, setIsMuted] = useState(() => pushToTalkEnabled);
  const [isPttHolding, setIsPttHoldingState] = useState(false);
  const [isModelSpeaking, setIsModelSpeaking] = useState(false);
  const [watchSource, setWatchSource] = useState<VisionWatchSource | null>(null);
  const [watchStream, setWatchStream] = useState<MediaStream | null>(null);
  const [watchTrackLabel, setWatchTrackLabel] = useState('');
  const [cameraFacingMode, setCameraFacingMode] = useState<CameraFacingMode>('user');
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [lastSentFrame, setLastSentFrame] = useState<TransmittedVisionFrame | null>(null);
  const [skippedVisionFrames, setSkippedVisionFrames] = useState(0);
  const [inputAnalyser, setInputAnalyser] = useState<AnalyserNode | null>(null);
  const [outputAnalyser, setOutputAnalyser] = useState<AnalyserNode | null>(null);
  const [isWakeLockActive, setIsWakeLockActive] = useState(false);
  const [hasResumptionHandle, setHasResumptionHandle] = useState(
    Boolean(activePersona.resumptionHandle)
  );
  const [isModelAudible, setIsModelAudible] = useState(false);
  const [activeMicName, setActiveMicName] = useState('Default Mic');
  const [activeMicCapture, setActiveMicCapture] = useState<ActiveMicCaptureSnapshot | null>(null);
  const [noMicSignalWarning, setNoMicSignalWarning] = useState(false);
  const [micHealth, setMicHealth] = useState<MicHealthWarning | null>(null);
  const [isReconnectingMic, setIsReconnectingMic] = useState(false);
  const [tokenCount, setTokenCount] = useState<number | null>(null);
  const [recentlyCompressed, setRecentlyCompressed] = useState(false);
  const [liveContextState, setLiveContextState] = useState<LiveContextTrackingState>(() =>
    createEmptyLiveContextState()
  );
  const [compressionStats, setCompressionStats] = useState<LiveCompressionStats>(() =>
    createEmptyLiveCompressionStats()
  );
  const [lastArcRefresh, setLastArcRefresh] = useState<TodayArcMidCallRefreshStatus>({
    status: 'idle',
    refreshedAtMs: null,
    beatsCount: 0,
    estimatedTokens: 0,
    refreshedLines: [],
    lastSkipReason: null,
    lastAttemptAtMs: null,
  });
  const [goAwaySecondsLeft, setGoAwaySecondsLeft] = useState<number | null>(null);
  const [watchNextFrameSeconds, setWatchNextFrameSeconds] = useState<number | null>(null);
  const [visionCadenceSec, setVisionCadenceSecState] = useState<LiveVisionCadenceSec>(() =>
    loadLiveVisionCadence()
  );
  const [visionCropRect, setVisionCropRectState] = useState<NormalizedCropRect | null>(null);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activePersonaRef = useRef<Persona>(activePersona);
  activePersonaRef.current = activePersona;

  const composedSystemInstructionRef = useRef<string | undefined>(composedSystemInstruction);
  composedSystemInstructionRef.current = composedSystemInstruction;

  const cameoContinuityPromiseRef = useRef<Promise<string> | null>(null);
  const sessionCameoContinuityRef = useRef<string>('');
  const lastSentSystemInstructionRef = useRef<string>('');
  const lastSentHasCameoContinuityRef = useRef<boolean>(false);
  const lastSentSeedLinesRef = useRef<SpokenCaptionLine[]>([]);
  const resolveSystemInstructionRef = useRef<
    ((personaId?: string, options?: { includeConversationGap?: boolean }) => string) | undefined
  >(resolveSystemInstruction);
  resolveSystemInstructionRef.current = resolveSystemInstruction;

  const customApiKeyRef = useRef(customApiKey);
  customApiKeyRef.current = customApiKey;

  const liveModelRef = useRef<LiveModelId>(liveModel);
  liveModelRef.current = liveModel;

  const micDeviceIdRef = useRef(micDeviceId);
  micDeviceIdRef.current = micDeviceId;
  const micProcessingRef = useRef<MicProcessingSettings>(micProcessing);
  micProcessingRef.current = micProcessing;

  const googleSearchEnabledRef = useRef(googleSearchEnabled);
  googleSearchEnabledRef.current = googleSearchEnabled;

  const pushToTalkEnabledRef = useRef(pushToTalkEnabled);
  pushToTalkEnabledRef.current = pushToTalkEnabled;

  const callChimesEnabledRef = useRef(callChimesEnabled);
  callChimesEnabledRef.current = callChimesEnabled;

  const aiVolumeRef = useRef(aiVolume);
  aiVolumeRef.current = aiVolume;
  const voiceFxRef = useRef<VoiceFxConfig>(voiceFx);
  voiceFxRef.current = voiceFx;

  const onUpdateCaptionsRef = useRef(onUpdatePersonaCaptions);
  onUpdateCaptionsRef.current = onUpdatePersonaCaptions;

  const onUpdateHandleRef = useRef(onUpdatePersonaHandle);
  onUpdateHandleRef.current = onUpdatePersonaHandle;

  const onVisionFrameSentRef = useRef(onVisionFrameSent);
  onVisionFrameSentRef.current = onVisionFrameSent;

  const onContextCompressedRef = useRef(onContextCompressed);
  onContextCompressedRef.current = onContextCompressed;

  const onSessionConnectedRef = useRef(onSessionConnected);
  onSessionConnectedRef.current = onSessionConnected;

  const onCallEndedRef = useRef(onCallEnded);
  onCallEndedRef.current = onCallEnded;

  const callAttemptStartedAtIsoRef = useRef<string | null>(null);

  const liveContextStateRef = useRef<LiveContextTrackingState>(liveContextState);
  liveContextStateRef.current = liveContextState;

  const updateLiveContextState = useCallback((next: LiveContextTrackingState) => {
    liveContextStateRef.current = next;
    setLiveContextState(next);
  }, []);

  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  const statusRef = useRef<CallStatus>(status);
  statusRef.current = status;

  const wsRef = useRef<WebSocket | null>(null);
  const audioEngineRef = useRef<VoiceAudioEngine | null>(null);
  const screenWatchRef = useRef<ScreenWatchController | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const callActiveRef = useRef(false);
  const hasPlayedJoinChimeRef = useRef(false);
  const connectedAtMsRef = useRef<number | null>(null);
  const callHeartbeatRef = useRef<CallHeartbeatTracker | null>(null);
  const sleepHeartbeatTimerRef = useRef<number | null>(null);
  const sleepVisibilityCleanupRef = useRef<(() => void) | null>(null);
  const callPersonaIdRef = useRef<string | null>(null);
  const userEndedRef = useRef(false);
  const isMutedRef = useRef(pushToTalkEnabled);
  const isPttHoldingRef = useRef(false);
  const resumptionHandleRef = useRef<string | null>(activePersona.resumptionHandle);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsReconnectAttemptsRef = useRef(0);
  const pendingReconnectEndReasonRef = useRef<PendingReconnectEndHint | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const compressedTimerRef = useRef<number | null>(null);
  const thinkingTimerRef = useRef<number | null>(null);
  const speechEndDebounceRef = useRef<number | null>(null);
  const thinkingStartedAtRef = useRef<number | null>(null);
  const goAwayTimerRef = useRef<number | null>(null);
  const goAwayDeadlineRef = useRef<number | null>(null);
  const watchCountdownTimerRef = useRef<number | null>(null);
  const watchNextFrameAtRef = useRef<number | null>(null);
  const muteKeepaliveTimerRef = useRef<number | null>(null);
  const mutedSinceMsRef = useRef<number | null>(null);
  const muteKeepaliveCapLoggedRef = useRef(false);
  const muteKeepaliveEnabledRef = useRef(muteKeepaliveEnabled);
  muteKeepaliveEnabledRef.current = muteKeepaliveEnabled;
  const visionCadenceSecRef = useRef<LiveVisionCadenceSec>(visionCadenceSec);
  visionCadenceSecRef.current = visionCadenceSec;
  const visionCropRectRef = useRef<NormalizedCropRect | null>(visionCropRect);
  visionCropRectRef.current = visionCropRect;
  const visionTransitionSourceRef = useRef<VisionWatchSource | null>(null);
  const frameSeqRef = useRef(0);
  const cameraFacingModeRef = useRef<CameraFacingMode>('user');
  const noMicSignalTimerRef = useRef<number | null>(null);
  const hasSeenMicSignalRef = useRef(false);
  const micHealthRef = useRef<MicHealthWarning | null>(null);
  const isReconnectingMicRef = useRef(false);
  const micWatchdogCleanupRef = useRef<(() => void) | null>(null);
  const micMuteDebounceTimerRef = useRef<number | null>(null);
  const micMutedSinceRef = useRef<number | null>(null);
  const micTrackSyncMuteRef = useRef<(() => void) | null>(null);
  const hasActiveUserTurnTranscriptRef = useRef(false);
  const lastTokenCountRef = useRef<number | null>(null);
  const tokenPeakSinceCompressionRef = useRef<number | null>(null);
  const activeThinkingLevelRef = useRef<PersonaThinkingLevel>(
    normalizePersonaThinkingLevel(activePersona.thinkingLevel)
  );
  const isModelReasoningRef = useRef(false);
  const modelReasoningStartedAtRef = useRef<number | null>(null);
  const reasoningStartedAtPerfMsRef = useRef<number | null>(null);
  const sessionThoughtsTokensRef = useRef(0);
  const turnLastThoughtsRef = useRef(0);
  const pendingGroundedRef = useRef(false);
  const activeTurnMetricsRef = useRef<PendingLiveTurnMetrics | null>(null);
  const lastFinalizedTurnRef = useRef<FinalizedLiveTurnMetrics | null>(null);

  const resetTurnMetricsRefs = useCallback(() => {
    activeTurnMetricsRef.current = null;
    lastFinalizedTurnRef.current = null;
  }, []);

  const ensureActiveTurnMetrics = useCallback((): PendingLiveTurnMetrics => {
    if (activeTurnMetricsRef.current) {
      return activeTurnMetricsRef.current;
    }
    const model = activeLiveModelRef.current;
    const created: PendingLiveTurnMetrics = {
      model,
      thinkingLevel: model === 'gemini-live-1' ? activeThinkingLevelRef.current : 'minimal',
      latencyMs: null,
      thinkTimeMs: null,
      promptTokens: null,
      outputTokens: null,
      thoughtsTokens: null,
      totalTokens: null,
      hasModelActivity: false,
      modelCaptionId: null,
    };
    activeTurnMetricsRef.current = created;
    return created;
  }, []);

  // Real-time lag / TTFA / server packet tracking refs
  const modelLevelRef = useRef(0);
  const isModelSpeakingRef = useRef(false);
  const isSearchingWebRef = useRef(false);
  const modelTurnOpenRef = useRef(false);
  const modelTurnOpenedAtRef = useRef<number | null>(null);
  const lastModelAudibleAtRef = useRef<number | null>(null);
  const pendingReplySinceRef = useRef<number | null>(null);
  const hasExplicitPendingTurnRef = useRef(false);
  const turnRequestStartedAtRef = useRef<number | null>(null);
  const hasMeasuredAudioForCurrentTurnRef = useRef(false);
  const userWasSpeakingLocallyRef = useRef(false);
  const lastLocalSpeechAtRef = useRef<number | null>(null);
  const localSpeechStopTimerRef = useRef<number | null>(null);
  const lastServerPacketAtRef = useRef<number | null>(null);
  const telemetryTickTimerRef = useRef<number | null>(null);
  const compressionCountRef = useRef(0);
  const lastTurnActivityEdgeAtMsRef = useRef<number | null>(null);
  const pendingSilentContextRef = useRef<{
    targetPersonaId: string;
    text: string;
    beatsCount: number;
    estimatedTokens: number;
    beatLines: string[];
    queuedAtMs: number;
    onSent?: (refreshedAtMs: number) => void;
    onExpired?: () => void;
    onCancelled?: (atMs: number) => void;
  } | null>(null);

  const logActivityEvent = useCallback(
    (kind: ActivityEventKind, message: string, detail?: string) => {
      setActivityEvents((prev) => appendActivityEvent(prev, { kind, message, detail }));
    },
    []
  );

  const clearActivityEvents = useCallback(() => {
    setActivityEvents([]);
  }, []);

  const pushNotice = useCallback((notice: CallNotice) => {
    onNoticeRef.current?.(notice);
  }, []);

  // Resolve idle microphone display label from enumerateDevices when micDeviceId changes
  useEffect(() => {
    if (callActiveRef.current) return;
    let cancelled = false;
    const resolveIdleMicName = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) {
        setActiveMicName('Default Mic');
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const matched = micDeviceId
          ? inputs.find((d) => d.deviceId === micDeviceId)
          : inputs.find((d) => d.deviceId === 'default') ?? inputs[0];
        setActiveMicName(formatShortMicName(matched?.label));
      } catch {
        if (!cancelled) setActiveMicName('Default Mic');
      }
    };
    void resolveIdleMicName();
    return () => {
      cancelled = true;
    };
  }, [micDeviceId]);

  // Apply AI output volume immediately to live playback GainNode
  useEffect(() => {
    audioEngineRef.current?.setOutputVolume(aiVolume);
  }, [aiVolume]);

  // Apply Voice FX settings smoothly to the live VoiceFxChain
  useEffect(() => {
    audioEngineRef.current?.setVoiceFx(voiceFx);
  }, [voiceFx]);

  const setVoiceFxImmediate = useCallback((fx: VoiceFxConfig) => {
    voiceFxRef.current = fx;
    audioEngineRef.current?.setVoiceFx(fx);
  }, []);

  // Anti-AFK Mute Keepalive: send a 200ms pure-zero PCM16 pulse every 20s while connected & muted
  // (without re-sending audioStreamEnd: true), capped at 60m continuously muted.
  useEffect(() => {
    const clearTimer = () => {
      if (muteKeepaliveTimerRef.current !== null) {
        window.clearInterval(muteKeepaliveTimerRef.current);
        muteKeepaliveTimerRef.current = null;
      }
    };

    if (!isMuted) {
      mutedSinceMsRef.current = null;
      muteKeepaliveCapLoggedRef.current = false;
      clearTimer();
      return clearTimer;
    }

    if (status !== 'connected' || !callActiveRef.current || !muteKeepaliveEnabled) {
      clearTimer();
      return clearTimer;
    }

    if (mutedSinceMsRef.current === null) {
      mutedSinceMsRef.current = Date.now();
      muteKeepaliveCapLoggedRef.current = false;
    }

    clearTimer();
    muteKeepaliveTimerRef.current = window.setInterval(() => {
      const ws = wsRef.current;
      const evaluation = shouldSendMuteKeepalivePulse({
        enabled: muteKeepaliveEnabledRef.current,
        isConnected: callActiveRef.current && statusRef.current === 'connected',
        isMuted: isMutedRef.current,
        mutedSinceMs: mutedSinceMsRef.current,
        nowMs: Date.now(),
      });

      if (evaluation.capReached) {
        clearTimer();
        if (!muteKeepaliveCapLoggedRef.current) {
          muteKeepaliveCapLoggedRef.current = true;
          logActivityEvent('info', 'Mute keepalive paused after 60m continuously muted');
        }
        return;
      }

      if (!evaluation.shouldSend || userEndedRef.current) {
        return;
      }

      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }

      try {
        ws.send(JSON.stringify({ type: 'audio', data: getDefaultMuteKeepalivePcmBase64() }));
      } catch {
        // Ignore transient send errors
      }
    }, MUTE_KEEPALIVE_INTERVAL_MS);

    return clearTimer;
  }, [isMuted, logActivityEvent, muteKeepaliveEnabled, status]);

  // Keep activeLiveModel & activeThinkingLevel synced with Settings/Persona when idle
  useEffect(() => {
    if (!callActiveRef.current) {
      setActiveLiveModel(liveModel);
    }
  }, [liveModel]);

  useEffect(() => {
    if (!callActiveRef.current) {
      const nextLevel = normalizePersonaThinkingLevel(activePersona.thinkingLevel);
      activeThinkingLevelRef.current = nextLevel;
      setActiveThinkingLevel(nextLevel);
    }
  }, [activePersona.id, activePersona.thinkingLevel]);

  const clearModelReasoning = useCallback((options?: { keepTimer?: boolean }) => {
    isModelReasoningRef.current = false;
    modelReasoningStartedAtRef.current = null;
    if (!options?.keepTimer) {
      reasoningStartedAtPerfMsRef.current = createReasoningTimerState().startedAtPerfMs;
    }
    setIsModelReasoning(false);
  }, []);

  const stopThinkingTimer = useCallback((recordLatency: boolean) => {
    if (thinkingTimerRef.current !== null) {
      window.clearInterval(thinkingTimerRef.current);
      thinkingTimerRef.current = null;
    }
    if (speechEndDebounceRef.current !== null) {
      window.clearTimeout(speechEndDebounceRef.current);
      speechEndDebounceRef.current = null;
    }
    if (recordLatency && !hasMeasuredAudioForCurrentTurnRef.current) {
      const originPerf = turnRequestStartedAtRef.current ?? thinkingStartedAtRef.current;
      if (originPerf !== null) {
        const elapsedMs = Math.max(1, Math.round(performance.now() - originPerf));
        if (
          shouldAcceptLiveTtfaSample({
            elapsedMs,
            modelTurnAlreadyOpen: modelTurnOpenRef.current,
          })
        ) {
          setLastResponseLatencyMs(elapsedMs);
        }
        hasMeasuredAudioForCurrentTurnRef.current = true;
        turnRequestStartedAtRef.current = null;
      }
    }
    thinkingStartedAtRef.current = null;
    setIsThinking(false);
    setThinkingElapsedSec(0);
  }, []);

  const markUserTurnRequested = useCallback((options?: { startVisualThinking?: boolean; anchorPerfMs?: number; anchorDateMs?: number }) => {
    if (!callActiveRef.current || statusRef.current !== 'connected') {
      return;
    }
    const perfNow = options?.anchorPerfMs ?? performance.now();
    const dateNow = options?.anchorDateMs ?? Date.now();
    turnRequestStartedAtRef.current = perfNow;
    turnLastThoughtsRef.current = 0;
    hasMeasuredAudioForCurrentTurnRef.current = false;
    if (pendingReplySinceRef.current === null) {
      pendingReplySinceRef.current = dateNow;
    } else {
      // Refresh reply wait anchor as user continues speaking / updating transcript
      pendingReplySinceRef.current = dateNow;
    }
    if (options?.startVisualThinking) {
      if (speechEndDebounceRef.current !== null) {
        window.clearTimeout(speechEndDebounceRef.current);
        speechEndDebounceRef.current = null;
      }
      if (thinkingStartedAtRef.current === null) {
        thinkingStartedAtRef.current = perfNow;
        setIsThinking(true);
        setThinkingElapsedSec(0);
        if (thinkingTimerRef.current !== null) {
          window.clearInterval(thinkingTimerRef.current);
        }
        thinkingTimerRef.current = window.setInterval(() => {
          if (thinkingStartedAtRef.current === null) return;
          const sec = (performance.now() - thinkingStartedAtRef.current) / 1000;
          setThinkingElapsedSec(sec);
        }, 100);
      }
    }
  }, []);

  const startThinkingTimer = useCallback(() => {
    markUserTurnRequested({ startVisualThinking: true });
  }, [markUserTurnRequested]);

  const clearNoMicSignalTimer = useCallback(() => {
    if (noMicSignalTimerRef.current !== null) {
      window.clearTimeout(noMicSignalTimerRef.current);
      noMicSignalTimerRef.current = null;
    }
    setNoMicSignalWarning(false);
  }, []);

  const armNoMicSignalCheck = useCallback(() => {
    if (
      !callActiveRef.current ||
      statusRef.current !== 'connected' ||
      isMutedRef.current ||
      hasSeenMicSignalRef.current
    ) {
      return;
    }
    if (noMicSignalTimerRef.current !== null) {
      return;
    }
    noMicSignalTimerRef.current = window.setTimeout(() => {
      noMicSignalTimerRef.current = null;
      if (
        callActiveRef.current &&
        statusRef.current === 'connected' &&
        !isMutedRef.current &&
        !hasSeenMicSignalRef.current
      ) {
        setNoMicSignalWarning(true);
        logActivityEvent(
          'warning',
          'No microphone signal detected for 5s',
          'Check that your mic is unmuted in hardware or switch input in Settings > Audio Check.'
        );
      }
    }, NO_MIC_SIGNAL_DELAY_MS);
  }, [logActivityEvent]);

  const stopGoAwayCountdown = useCallback(() => {
    if (goAwayTimerRef.current !== null) {
      window.clearInterval(goAwayTimerRef.current);
      goAwayTimerRef.current = null;
    }
    goAwayDeadlineRef.current = null;
    setGoAwaySecondsLeft(null);
  }, []);

  const startGoAwayCountdown = useCallback(
    (timeLeftMs: number) => {
      stopGoAwayCountdown();
      const clampedMs = Math.max(1000, Number.isFinite(timeLeftMs) ? timeLeftMs : 30_000);
      const deadline = Date.now() + clampedMs;
      goAwayDeadlineRef.current = deadline;
      setGoAwaySecondsLeft(Math.max(0, Math.ceil(clampedMs / 1000)));
      goAwayTimerRef.current = window.setInterval(() => {
        if (goAwayDeadlineRef.current === null) return;
        const remaining = Math.max(0, Math.ceil((goAwayDeadlineRef.current - Date.now()) / 1000));
        setGoAwaySecondsLeft(remaining);
        if (remaining <= 0 && goAwayTimerRef.current !== null) {
          window.clearInterval(goAwayTimerRef.current);
          goAwayTimerRef.current = null;
        }
      }, 1000);
    },
    [stopGoAwayCountdown]
  );

  const stopWatchCountdown = useCallback(() => {
    if (watchCountdownTimerRef.current !== null) {
      window.clearInterval(watchCountdownTimerRef.current);
      watchCountdownTimerRef.current = null;
    }
    watchNextFrameAtRef.current = null;
    setWatchNextFrameSeconds(null);
  }, []);

  const resetWatchCountdown = useCallback((intervalMsOverride?: number) => {
    const intervalMs =
      typeof intervalMsOverride === 'number' &&
      Number.isFinite(intervalMsOverride) &&
      intervalMsOverride >= 250
        ? intervalMsOverride
        : visionCadenceSecRef.current * 1000;
    const nextAt = Date.now() + intervalMs;
    watchNextFrameAtRef.current = nextAt;
    setWatchNextFrameSeconds(Math.ceil(intervalMs / 1000));
    if (watchCountdownTimerRef.current !== null) {
      window.clearInterval(watchCountdownTimerRef.current);
      watchCountdownTimerRef.current = null;
    }
    watchCountdownTimerRef.current = window.setInterval(() => {
      if (watchNextFrameAtRef.current === null) return;
      const remaining = Math.max(1, Math.ceil((watchNextFrameAtRef.current - Date.now()) / 1000));
      setWatchNextFrameSeconds(remaining);
    }, 500);
  }, []);

  const setVisionCadenceSec = useCallback(
    (nextSec: LiveVisionCadenceSec) => {
      const safeSec = sanitizeLiveVisionCadence(nextSec);
      const prevSec = visionCadenceSecRef.current;
      visionCadenceSecRef.current = safeSec;
      setVisionCadenceSecState(safeSec);
      saveLiveVisionCadence(safeSec);

      const controller = screenWatchRef.current;
      if (
        controller?.isWatching() &&
        visionTransitionSourceRef.current === null &&
        callActiveRef.current
      ) {
        const restarted = controller.setIntervalMs(safeSec * 1000);
        if (restarted) {
          resetWatchCountdown(safeSec * 1000);
          if (prevSec !== safeSec) {
            logActivityEvent('vision', `Vision cadence set to 1 frame / ${safeSec}s`);
          }
        }
      }
    },
    [logActivityEvent, resetWatchCountdown]
  );

  const sendAudioStreamEnd = useCallback(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && callActiveRef.current && !userEndedRef.current) {
      try {
        ws.send(JSON.stringify({ type: 'audio_stream_end' }));
      } catch {
        // Ignore transient send errors
      }
    }
  }, []);

  const clearMicWatchdog = useCallback(() => {
    if (micMuteDebounceTimerRef.current !== null) {
      window.clearTimeout(micMuteDebounceTimerRef.current);
      micMuteDebounceTimerRef.current = null;
    }
    micMutedSinceRef.current = null;
    micTrackSyncMuteRef.current = null;
    if (micWatchdogCleanupRef.current) {
      const cleanup = micWatchdogCleanupRef.current;
      micWatchdogCleanupRef.current = null;
      cleanup();
    }
  }, []);

  const attachMicWatchdog = useCallback(
    (track: MediaStreamTrack | null, deviceIdHint?: string) => {
      clearMicWatchdog();
      if (!track || !callActiveRef.current || userEndedRef.current) {
        return;
      }

      const trackSettings = typeof track.getSettings === 'function' ? track.getSettings() : {};
      const activeTrackIdentity = {
        deviceId: trackSettings.deviceId || deviceIdHint || '',
        label: track.label || '',
      };

      let disposed = false;

      const clearMuteTimer = () => {
        if (micMuteDebounceTimerRef.current !== null) {
          window.clearTimeout(micMuteDebounceTimerRef.current);
          micMuteDebounceTimerRef.current = null;
        }
        micMutedSinceRef.current = null;
      };

      const applyMicHealth = (result: MicHealthResult, detail?: string) => {
        const warning = toMicHealthWarning(result);
        if (!warning) {
          if (micHealthRef.current !== null) {
            micHealthRef.current = null;
            setMicHealth(null);
          }
          return;
        }
        const changed =
          micHealthRef.current?.status !== warning.status ||
          micHealthRef.current?.message !== warning.message;
        micHealthRef.current = warning;
        setMicHealth(warning);
        if (changed) {
          logActivityEvent('warning', warning.message, detail);
        }
      };

      const armOsMuteTimer = () => {
        if (
          disposed ||
          !callActiveRef.current ||
          userEndedRef.current ||
          isMutedRef.current ||
          !track.muted
        ) {
          return;
        }
        if (micMuteDebounceTimerRef.current !== null) {
          return;
        }
        micMutedSinceRef.current = Date.now();
        micMuteDebounceTimerRef.current = window.setTimeout(() => {
          micMuteDebounceTimerRef.current = null;
          if (disposed || !callActiveRef.current || userEndedRef.current || !track.muted) {
            return;
          }
          const mutedDurationMs =
            micMutedSinceRef.current !== null
              ? Date.now() - micMutedSinceRef.current
              : OS_MUTE_DEBOUNCE_MS;
          const result = classifyMicHealthEvent({
            type: 'track_muted',
            appMuted: isMutedRef.current,
            mutedDurationMs,
          });
          if (result.status === 'os_muted' && micHealthRef.current?.status !== 'disconnected') {
            applyMicHealth(result, activeTrackIdentity.label || undefined);
          }
        }, OS_MUTE_DEBOUNCE_MS);
      };

      const syncMuteState = () => {
        if (disposed) return;
        if (isMutedRef.current) {
          clearMuteTimer();
        } else if (track.muted) {
          armOsMuteTimer();
        }
      };

      const handleEnded = () => {
        if (disposed || !callActiveRef.current || userEndedRef.current) return;
        clearMuteTimer();
        applyMicHealth(
          classifyMicHealthEvent({ type: 'track_ended' }),
          activeTrackIdentity.label || undefined
        );
      };

      const handleMute = () => {
        if (disposed || !callActiveRef.current || userEndedRef.current) return;
        armOsMuteTimer();
      };

      const handleUnmute = () => {
        if (disposed || !callActiveRef.current || userEndedRef.current) return;
        clearMuteTimer();
        const prevStatus = micHealthRef.current?.status ?? 'ok';
        const result = classifyMicHealthEvent({
          type: 'track_unmuted',
          currentStatus: prevStatus,
        });
        if (result.status === 'ok' && prevStatus === 'os_muted') {
          micHealthRef.current = null;
          setMicHealth(null);
          logActivityEvent('info', 'Microphone unmuted by OS/Bluetooth — audio recovered');
        }
      };

      const handleDeviceChange = () => {
        if (
          disposed ||
          !callActiveRef.current ||
          userEndedRef.current ||
          isReconnectingMicRef.current
        ) {
          return;
        }
        if (micHealthRef.current?.status === 'disconnected') {
          return;
        }
        if (!navigator.mediaDevices?.enumerateDevices) {
          return;
        }
        void navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => {
            if (
              disposed ||
              !callActiveRef.current ||
              userEndedRef.current ||
              isReconnectingMicRef.current
            ) {
              return;
            }
            if (micHealthRef.current?.status === 'disconnected') {
              return;
            }
            const result = classifyMicHealthEvent({
              type: 'device_change',
              activeTrack: activeTrackIdentity,
              availableInputs: devices,
            });
            if (result.status === 'device_changed') {
              applyMicHealth(
                result,
                activeTrackIdentity.label ? `Previous: ${activeTrackIdentity.label}` : undefined
              );
            }
          })
          .catch(() => {});
      };

      track.addEventListener('ended', handleEnded);
      track.addEventListener('mute', handleMute);
      track.addEventListener('unmute', handleUnmute);
      navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);

      micTrackSyncMuteRef.current = syncMuteState;
      micWatchdogCleanupRef.current = () => {
        disposed = true;
        clearMuteTimer();
        micTrackSyncMuteRef.current = null;
        track.removeEventListener('ended', handleEnded);
        track.removeEventListener('mute', handleMute);
        track.removeEventListener('unmute', handleUnmute);
        navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
      };

      if (track.readyState === 'ended') {
        handleEnded();
      } else if (track.muted && !isMutedRef.current) {
        armOsMuteTimer();
      }
    },
    [clearMicWatchdog, logActivityEvent]
  );

  // When Push-to-Talk is enabled, keep mic muted until Space is held
  useEffect(() => {
    if (pushToTalkEnabled) {
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);
      isMutedRef.current = true;
      setIsMuted(true);
      audioEngineRef.current?.setMuted(true);
      clearNoMicSignalTimer();
      micTrackSyncMuteRef.current?.();
    } else if (isPttHoldingRef.current) {
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);
    }
  }, [clearNoMicSignalTimer, pushToTalkEnabled]);

  const requestWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
    try {
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        setIsWakeLockActive(true);
        return;
      }
      const sentinel = await nav.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setIsWakeLockActive(true);
      sentinel.addEventListener?.('release', () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
        }
        setIsWakeLockActive(false);
      });
      logActivityEvent('info', 'Screen Wake Lock active');
    } catch {
      setIsWakeLockActive(false);
    }
  }, [logActivityEvent]);

  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    setIsWakeLockActive(false);
    if (sentinel && typeof sentinel.release === 'function') {
      void sentinel.release().catch(() => {});
    }
  }, []);

  // Re-acquire Wake Lock when mobile browser returns to foreground mid-call
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && callActiveRef.current && !userEndedRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [requestWakeLock]);

  const refreshCameraAvailability = useCallback(async () => {
    const multi = await detectHasMultipleVideoInputs();
    setHasMultipleCameras(multi);
  }, []);

  useEffect(() => {
    let active = true;
    const syncDevices = () => {
      void detectHasMultipleVideoInputs().then((multi) => {
        if (active) {
          setHasMultipleCameras(multi);
        }
      });
    };
    syncDevices();
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (mediaDevices && typeof mediaDevices.addEventListener === 'function') {
      mediaDevices.addEventListener('devicechange', syncDevices);
      return () => {
        active = false;
        mediaDevices.removeEventListener('devicechange', syncDevices);
      };
    }
    return () => {
      active = false;
    };
  }, []);

  const setVisionCropRect = useCallback(
    (next: NormalizedCropRect | null) => {
      const prev = visionCropRectRef.current;
      const changed = hasVisionCropChanged(prev, next);
      visionCropRectRef.current = next;
      setVisionCropRectState(next);
      if (changed) {
        screenWatchRef.current?.forceNextFrame();
        if (screenWatchRef.current?.isWatching() && callActiveRef.current) {
          logActivityEvent(
            'vision',
            next ? 'Vision crop region updated' : 'Vision crop region reset'
          );
        }
      }
    },
    [logActivityEvent]
  );

  const clearWatchUiState = useCallback(() => {
    setWatchSource(null);
    setWatchStream(null);
    setWatchTrackLabel('');
    setLastSentFrame(null);
    setSkippedVisionFrames(0);
    visionCropRectRef.current = null;
    setVisionCropRectState(null);
    stopWatchCountdown();
  }, [stopWatchCountdown]);

  const stopScreenWatch = useCallback(() => {
    visionTransitionSourceRef.current = null;
    screenWatchRef.current?.stop();
    clearWatchUiState();
  }, [clearWatchUiState]);

  const stopTimers = useCallback(() => {
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
    if (compressedTimerRef.current !== null) {
      window.clearTimeout(compressedTimerRef.current);
      compressedTimerRef.current = null;
    }
    if (localSpeechStopTimerRef.current !== null) {
      window.clearTimeout(localSpeechStopTimerRef.current);
      localSpeechStopTimerRef.current = null;
    }
    if (telemetryTickTimerRef.current !== null) {
      window.clearInterval(telemetryTickTimerRef.current);
      telemetryTickTimerRef.current = null;
    }
    if (sleepHeartbeatTimerRef.current !== null) {
      window.clearInterval(sleepHeartbeatTimerRef.current);
      sleepHeartbeatTimerRef.current = null;
    }
    if (sleepVisibilityCleanupRef.current) {
      sleepVisibilityCleanupRef.current();
      sleepVisibilityCleanupRef.current = null;
    }
    if (muteKeepaliveTimerRef.current !== null) {
      window.clearInterval(muteKeepaliveTimerRef.current);
      muteKeepaliveTimerRef.current = null;
    }
    mutedSinceMsRef.current = null;
    muteKeepaliveCapLoggedRef.current = false;
    stopThinkingTimer(false);
    stopGoAwayCountdown();
    stopWatchCountdown();
    clearNoMicSignalTimer();
  }, [clearNoMicSignalTimer, stopGoAwayCountdown, stopThinkingTimer, stopWatchCountdown]);

  const closeCurrentWebSocketCleanly = useCallback((notifyServer: boolean, reason: string) => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    if (notifyServer && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'stop' }));
      } catch {
        // Ignore send failure during teardown
      }
    }
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close(1000, reason);
    } catch {
      // Ignore close errors
    }
  }, []);

  const teardownCall = useCallback(
    (
      notifyServer: boolean,
      playEndChime = false,
      recordEndedDivider = true,
      endMeta?: { reason: CallEndReason; detail?: string | null; code?: number | null } | null
    ) => {
      const wasActive = callActiveRef.current;
      const wasConnected = hasPlayedJoinChimeRef.current || connectedAtMsRef.current !== null;
      const endedPersonaId = callPersonaIdRef.current;
      const connectedAtMs = connectedAtMsRef.current;
      const callStartedAtIso = callAttemptStartedAtIsoRef.current;
      const heartbeat = callHeartbeatRef.current;
      userEndedRef.current = true;
      callActiveRef.current = false;
      callPersonaIdRef.current = null;
      wsReconnectAttemptsRef.current = 0;
      pendingReconnectEndReasonRef.current = null;
      hasPlayedJoinChimeRef.current = false;
      connectedAtMsRef.current = null;
      callAttemptStartedAtIsoRef.current = null;
      callHeartbeatRef.current = null;
      cameoContinuityPromiseRef.current = null;
      sessionCameoContinuityRef.current = '';
      lastSentSystemInstructionRef.current = '';
      lastSentHasCameoContinuityRef.current = false;
      lastSentSeedLinesRef.current = [];

      const now = Date.now();
      const isHidden =
        typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const finalized = heartbeat?.finalize(now, isHidden) ?? null;
      const elapsedSec = finalized
        ? finalized.activeDurationSeconds
        : connectedAtMs !== null
          ? Math.max(0, Math.floor((now - connectedAtMs) / 1000))
          : 0;
      const dividerTs = finalized ? finalized.endedAtMs : now;

      if (recordEndedDivider && wasActive && wasConnected && endedPersonaId) {
        onUpdateCaptionsRef.current(endedPersonaId, (prev) =>
          appendCallEndedDivider(prev, elapsedSec, dividerTs)
        );
      }
      if (wasActive && endedPersonaId && endMeta) {
        onCallEndedRef.current?.({
          personaId: endedPersonaId,
          mode: 'live',
          reason: endMeta.reason,
          detail: endMeta.detail ?? null,
          code: endMeta.code ?? null,
          startedAt: callStartedAtIso,
          endedAtMs: dividerTs,
          durationSec: elapsedSec,
        });
      }
      pendingGroundedRef.current = false;
      hasActiveUserTurnTranscriptRef.current = false;
      hasSeenMicSignalRef.current = false;
      lastTokenCountRef.current = null;
      tokenPeakSinceCompressionRef.current = null;
      compressionCountRef.current = 0;
      lastTurnActivityEdgeAtMsRef.current = null;
      pendingSilentContextRef.current = null;
      modelLevelRef.current = 0;
      isModelSpeakingRef.current = false;
      isSearchingWebRef.current = false;
      modelTurnOpenRef.current = false;
      modelTurnOpenedAtRef.current = null;
      lastModelAudibleAtRef.current = null;
      pendingReplySinceRef.current = null;
      hasExplicitPendingTurnRef.current = false;
      turnRequestStartedAtRef.current = null;
      hasMeasuredAudioForCurrentTurnRef.current = false;
      userWasSpeakingLocallyRef.current = false;
      lastLocalSpeechAtRef.current = null;
      lastServerPacketAtRef.current = null;
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);

      stopScreenWatch();
      releaseWakeLock();
      clearMicWatchdog();
      stopTimers();
      closeCurrentWebSocketCleanly(notifyServer, 'User ended call');

      if (audioEngineRef.current) {
        audioEngineRef.current.stop();
        audioEngineRef.current = null;
      }
      setInputAnalyser(null);
      setOutputAnalyser(null);
      setActiveMicCapture(null);
      micHealthRef.current = null;
      setMicHealth(null);
      isReconnectingMicRef.current = false;
      setIsReconnectingMic(false);

      if (playEndChime && wasActive) {
        logActivityEvent('connection', 'Call ended by user');
        if (callChimesEnabledRef.current) {
          playCallEndedChime();
        }
      }

      setStatus('idle');
      setIsLoadingMemory(false);
      setLoadingMemoryLines(0);
      setIsSearchingWeb(false);
      setIsModelSpeaking(false);
      clearModelReasoning();
      turnLastThoughtsRef.current = 0;
      resetTurnMetricsRefs();
      setWaitingOnGoogleSec(null);
      setLastServerPacketAgoSec(null);
      setLastServerPacketTone('dim');
      setIsModelAudible(false);
      resetAudioLevels();
      resetCallDuration();
      setTokenCount(null);
      setRecentlyCompressed(false);
      setCompressionStats(createEmptyLiveCompressionStats());
      setLastArcRefresh({
        status: 'idle',
        refreshedAtMs: null,
        beatsCount: 0,
        estimatedTokens: 0,
        refreshedLines: [],
        lastSkipReason: null,
        lastAttemptAtMs: null,
      });
      updateLiveContextState(createEmptyLiveContextState());
      setLastResponseLatencyMs(null);
    },
    [
      clearMicWatchdog,
      clearModelReasoning,
      closeCurrentWebSocketCleanly,
      logActivityEvent,
      releaseWakeLock,
      stopScreenWatch,
      stopTimers,
      updateLiveContextState,
    ]
  );

  // Sync ref and only tear down if the call owner persona itself unexpectedly changes mid-call
  const prevPersonaIdRef = useRef<string>(activePersona.id);
  useEffect(() => {
    if (prevPersonaIdRef.current !== activePersona.id) {
      prevPersonaIdRef.current = activePersona.id;
      if (callActiveRef.current && callPersonaIdRef.current !== activePersona.id) {
        teardownCall(true, false);
      }
      setErrorMessage(null);
      if (!callActiveRef.current) {
        resumptionHandleRef.current = activePersona.resumptionHandle;
        setHasResumptionHandle(Boolean(activePersona.resumptionHandle));
      }
    } else if (!callActiveRef.current) {
      resumptionHandleRef.current = activePersona.resumptionHandle;
      setHasResumptionHandle(Boolean(activePersona.resumptionHandle));
    }
  }, [activePersona.id, activePersona.resumptionHandle, teardownCall]);

  const openWebSocket = useCallback(
    (options: {
      mode: 'fresh' | 'resume_call' | 'reconnect';
      seedCaptions?: SpokenCaptionLine[];
      expectReplyIfUserLast?: boolean;
    }) => {
      if (userEndedRef.current || !callActiveRef.current) {
        return;
      }

      const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
      const ws = new WebSocket(getLiveWebSocketUrl());
      wsRef.current = ws;

      ws.onopen = async () => {
        if (userEndedRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        const persona = activePersonaRef.current;

        const isReconnect = options.mode === 'reconnect';
        const isResumeCall = options.mode === 'resume_call';

        // Fresh & resume_call Live 1 starts: await the prefetched read-only cameo continuity (<= 1.5s, never throws).
        // Retain for the duration of the active call so mid-call reconnects/rollovers keep continuity.
        let cameoContinuityBlock = '';
        const prefetchedContinuity = cameoContinuityPromiseRef.current;
        cameoContinuityPromiseRef.current = null;
        if ((options.mode === 'fresh' || options.mode === 'resume_call') && prefetchedContinuity) {
          let resolvedBlock = '';
          try {
            resolvedBlock = (await prefetchedContinuity).trim();
          } catch {
            resolvedBlock = '';
          }
          if (
            wsRef.current !== ws ||
            userEndedRef.current ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          cameoContinuityBlock = resolvedBlock;
          sessionCameoContinuityRef.current = resolvedBlock;
        } else if (isReconnect && sessionCameoContinuityRef.current) {
          cameoContinuityBlock = sessionCameoContinuityRef.current;
        }
        const seedCaptions =
          options.seedCaptions ??
          (isReconnect ? extractSpokenCaptions(persona.captions, 30) : undefined);

        const selectedModel = liveModelRef.current;
        setActiveLiveModel(selectedModel);

        logActivityEvent(
          'connection',
          isReconnect
            ? `Reconnecting to ${persona.name} (${persona.voiceName} · ${selectedModel})`
            : `WebSocket open — connecting to ${persona.name} (${persona.voiceName} · ${selectedModel})`,
          customApiKeyRef.current.trim() ? 'Using Custom API Key' : 'Using Default API Key'
        );

        const baseInstruction =
          resolveSystemInstructionRef.current?.(targetPersonaId, {
            includeConversationGap: !isReconnect,
          }) ??
          composedSystemInstructionRef.current ??
          persona.systemInstruction;
        const effectiveSystemInstruction = cameoContinuityBlock
          ? `${baseInstruction}\n\n${cameoContinuityBlock}`
          : baseInstruction;
        lastSentSystemInstructionRef.current = effectiveSystemInstruction;
        lastSentHasCameoContinuityRef.current = Boolean(cameoContinuityBlock);
        lastSentSeedLinesRef.current =
          seedCaptions && seedCaptions.length > 0 ? seedCaptions : [];

        ws.send(
          JSON.stringify({
            type: 'start',
            personaId: targetPersonaId,
            ...(callAttemptStartedAtIsoRef.current
              ? { startedAt: callAttemptStartedAtIsoRef.current }
              : {}),
            customApiKey: customApiKeyRef.current,
            liveModel: selectedModel,
            voiceName: persona.voiceName,
            thinkingLevel: activeThinkingLevelRef.current,
            systemInstruction: effectiveSystemInstruction,
            timeZone: resolveClientTimeZone(),
            googleSearchEnabled: googleSearchEnabledRef.current,
            resumeHandle: isReconnect ? resumptionHandleRef.current : null,
            seedCaptions: seedCaptions && seedCaptions.length > 0 ? seedCaptions : undefined,
            seedMode: isResumeCall ? 'resume_call' : 'reconnect',
            seedMaxLines: 30,
            expectReplyIfUserLast: isReconnect ? Boolean(options.expectReplyIfUserLast) : false,
          })
        );
      };

      ws.onmessage = (event: MessageEvent<string>) => {
        if (userEndedRef.current || wsRef.current !== ws) return;

        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(event.data) as ServerWsMessage;
        } catch {
          return;
        }

        // Track every incoming packet from Gemini Live for the live "Last server packet: Xs ago" counter
        lastServerPacketAtRef.current = Date.now();
        setLastServerPacketAgoSec(0);
        setLastServerPacketTone('dim');

        switch (msg.type) {
          case 'status': {
            if (msg.status === 'loading_memory') {
              const count = typeof msg.seededLines === 'number' ? msg.seededLines : 0;
              setIsLoadingMemory(true);
              setLoadingMemoryLines(count);
              logActivityEvent(
                'memory',
                `Loading memory (${count} lines)...`,
                msg.fallbackFresh ? 'Fallback transcript re-seed after session reset' : undefined
              );
            } else if (msg.status === 'connected') {
              wsReconnectAttemptsRef.current = 0;
              pendingReconnectEndReasonRef.current = null;
              const connectedModel = msg.model
                ? normalizeLiveModelId(msg.model)
                : liveModelRef.current;
              activeLiveModelRef.current = connectedModel;
              setActiveLiveModel(connectedModel);
              if (msg.thinkingLevel !== undefined) {
                const echoedThinking = normalizePersonaThinkingLevel(msg.thinkingLevel);
                activeThinkingLevelRef.current = echoedThinking;
                setActiveThinkingLevel(echoedThinking);
              }
              setStatus('connected');
              setIsLoadingMemory(false);
              setLoadingMemoryLines(0);
              setErrorMessage(null);
              stopGoAwayCountdown();
              armNoMicSignalCheck();
              screenWatchRef.current?.forceNextFrame();

              // Fresh / fallback sessions start a brand-new context window; clear prior
              // token count baseline so the first usage packet isn't mislogged as compression.
              const connectedNowMs = Date.now();
              const seededCount = typeof msg.seededLines === 'number' ? msg.seededLines : 0;
              if (!msg.resumed) {
                lastTokenCountRef.current = null;
                tokenPeakSinceCompressionRef.current = null;
                updateLiveContextState(
                  createLiveContextOnConnect(
                    activePersonaRef.current.captions,
                    targetPersonaId,
                    seededCount
                  )
                );
                if (options.mode === 'reconnect') {
                  setCompressionStats((prev) => ({
                    ...prev,
                    lastSessionReset: {
                      kind: 'manual_reconnect',
                      atMs: connectedNowMs,
                      seededLines: seededCount,
                    },
                  }));
                } else if (msg.fallbackFresh) {
                  setCompressionStats((prev) => ({
                    ...prev,
                    lastSessionReset: {
                      kind: 'fallback_reseed',
                      atMs: connectedNowMs,
                      seededLines: seededCount,
                    },
                  }));
                }
              } else {
                setCompressionStats((prev) => ({
                  ...prev,
                  lastSeamlessResumeAtMs: connectedNowMs,
                }));
              }

              const resolvedSeededTranscript =
                Array.isArray(msg.seededTranscript) && msg.seededTranscript.length > 0
                  ? msg.seededTranscript
                  : seededCount > 0 && lastSentSeedLinesRef.current.length > 0
                    ? lastSentSeedLinesRef.current
                    : undefined;

              onSessionConnectedRef.current?.({
                personaId: targetPersonaId,
                mode: options.mode,
                resumed: Boolean(msg.resumed),
                fallbackFresh: Boolean(msg.fallbackFresh),
                seededLines: seededCount,
                ...(resolvedSeededTranscript ? { seededTranscript: resolvedSeededTranscript } : {}),
                effectiveSystemInstruction: lastSentSystemInstructionRef.current,
                hasCameoContinuity: lastSentHasCameoContinuityRef.current,
                atMs: connectedNowMs,
              });

              if (typeof msg.seededLines === 'number' && msg.seededLines > 0) {
                logActivityEvent(
                  'memory',
                  msg.fallbackFresh
                    ? `Re-seeded ${msg.seededLines} lines of live transcript into fresh session`
                    : `Seeded ${msg.seededLines} lines of past chat memory`,
                  msg.fallbackFresh
                    ? 'Fallback memory recovery after handle reset'
                    : 'turnComplete: false'
                );
              }
              logActivityEvent(
                'connection',
                msg.resumed
                  ? `Session resumed seamlessly via handle (${connectedModel})`
                  : `Connected to Gemini Live (${connectedModel})`,
                msg.keySource === 'custom' ? 'Key: Custom API Key' : 'Key: Default Key'
              );

              if (connectedAtMsRef.current === null) {
                const nowMs = Date.now();
                connectedAtMsRef.current = nowMs;
                callHeartbeatRef.current = createCallHeartbeatTracker(nowMs);
              }
              if (!hasPlayedJoinChimeRef.current) {
                hasPlayedJoinChimeRef.current = true;
                if (callChimesEnabledRef.current) {
                  playCallJoinedChime();
                }
              }
            } else if (msg.status === 'rolling_over') {
              setStatus('rolling_over');
              setIsLoadingMemory(false);
              clearModelReasoning();
              resetTurnMetricsRefs();
              const cancelledSilent = pendingSilentContextRef.current;
              pendingSilentContextRef.current = null;
              if (cancelledSilent) {
                const cancelledAtMs = Date.now();
                setLastArcRefresh((prev) => ({
                  ...prev,
                  status: 'skipped',
                  lastSkipReason: 'cancelled_rollover',
                  lastAttemptAtMs: cancelledAtMs,
                }));
                cancelledSilent.onCancelled?.(cancelledAtMs);
              } else {
                setLastArcRefresh((prev) =>
                  prev.status === 'queued'
                    ? { ...prev, status: prev.refreshedAtMs ? 'sent' : 'idle' }
                    : prev
                );
              }
              modelTurnOpenRef.current = false;
              modelTurnOpenedAtRef.current = null;
              pendingReplySinceRef.current = null;
              hasExplicitPendingTurnRef.current = false;
              setWaitingOnGoogleSec(null);
              stopThinkingTimer(false);
              isSearchingWebRef.current = false;
              setIsSearchingWeb(false);
              screenWatchRef.current?.forceNextFrame();
            } else if (msg.status === 'reconnecting') {
              setStatus('reconnecting');
              setIsLoadingMemory(false);
              clearModelReasoning();
              resetTurnMetricsRefs();
              const cancelledSilent = pendingSilentContextRef.current;
              pendingSilentContextRef.current = null;
              if (cancelledSilent) {
                const cancelledAtMs = Date.now();
                setLastArcRefresh((prev) => ({
                  ...prev,
                  status: 'skipped',
                  lastSkipReason: 'cancelled_rollover',
                  lastAttemptAtMs: cancelledAtMs,
                }));
                cancelledSilent.onCancelled?.(cancelledAtMs);
              } else {
                setLastArcRefresh((prev) =>
                  prev.status === 'queued'
                    ? { ...prev, status: prev.refreshedAtMs ? 'sent' : 'idle' }
                    : prev
                );
              }
              modelTurnOpenRef.current = false;
              modelTurnOpenedAtRef.current = null;
              pendingReplySinceRef.current = null;
              hasExplicitPendingTurnRef.current = false;
              setWaitingOnGoogleSec(null);
              stopThinkingTimer(false);
              isSearchingWebRef.current = false;
              setIsSearchingWeb(false);
              screenWatchRef.current?.forceNextFrame();
            } else if (msg.status === 'connecting') {
              setStatus('connecting');
            } else if (msg.status === 'disconnected') {
              setStatus('idle');
            }
            break;
          }
          case 'resumption_handle': {
            const nextHandle = msg.handle ?? null;
            resumptionHandleRef.current = nextHandle;
            setHasResumptionHandle(Boolean(nextHandle));
            onUpdateHandleRef.current(targetPersonaId, nextHandle);
            logActivityEvent(
              'resumption',
              nextHandle
                ? `Resumption handle updated (${formatShortHandle(nextHandle)})`
                : 'Resumption handle cleared for fresh session'
            );
            break;
          }
          case 'go_away': {
            const leftMs = typeof msg.timeLeftMs === 'number' ? msg.timeLeftMs : 30_000;
            const leftSec = Math.max(1, Math.ceil(leftMs / 1000));
            startGoAwayCountdown(leftMs);
            logActivityEvent(
              'warning',
              `Server goAway received — rolling over in ${leftSec}s`,
              'Silently reconnecting with saved resumption handle'
            );
            break;
          }
          case 'ws_close': {
            const code = typeof msg.code === 'number' ? msg.code : undefined;
            const reason = (msg.reason || '').trim();
            const willReconnect = Boolean(msg.willReconnect);
            const codeLabel = code ? `code ${code}` : 'unknown code';
            logActivityEvent(
              willReconnect ? 'warning' : 'error',
              msg.retryingHandle
                ? `Upstream WebSocket closed (${codeLabel}) — retrying saved handle once`
                : `Upstream WebSocket closed (${codeLabel})${willReconnect ? ' — reconnecting' : ''}`,
              reason ||
                (msg.retryingHandle
                  ? 'Waiting briefly for previous upstream session to release'
                  : msg.fallbackFresh
                    ? 'Resumption rejected — falling back to fresh session with 30-line transcript re-seed'
                    : undefined)
            );
            if (willReconnect) {
              const friendly = formatPlainEnglishError(reason, { code, willReconnect: true });
              pushNotice({
                title: friendly.title,
                detail: friendly.detail,
                severity: 'warning',
              });
            }
            break;
          }
          case 'searching': {
            isSearchingWebRef.current = true;
            setIsSearchingWeb(true);
            logActivityEvent('info', 'Searching web for live context...');
            break;
          }
          case 'interaction_status': {
            if (msg.status === 'IN_PROGRESS') {
              const transition = transitionReasoningTimer(
                { startedAtPerfMs: reasoningStartedAtPerfMsRef.current },
                'IN_PROGRESS',
                performance.now()
              );
              reasoningStartedAtPerfMsRef.current = transition.next.startedAtPerfMs;
              if (transition.didStart) {
                logActivityEvent('info', 'Background thinking started (IN_PROGRESS)');
                lastFinalizedTurnRef.current = null;
              }
              isModelReasoningRef.current = true;
              modelReasoningStartedAtRef.current = Date.now();
              setIsModelReasoning(true);
              setWaitingOnGoogleSec(null);
              const turn = ensureActiveTurnMetrics();
              turn.hasModelActivity = true;
              if (thinkingStartedAtRef.current === null && turnRequestStartedAtRef.current === null) {
                startThinkingTimer();
              }
            } else if (msg.status === 'IDLE') {
              const nowPerf = performance.now();
              const transition = transitionReasoningTimer(
                { startedAtPerfMs: reasoningStartedAtPerfMsRef.current },
                'IDLE',
                nowPerf
              );
              // Clear immediately so elapsed time can never carry over or accumulate
              reasoningStartedAtPerfMsRef.current = transition.next.startedAtPerfMs;
              if (transition.didFinish) {
                const durationLabel = formatReasoningActivityDuration(transition.rawElapsedMs ?? 0);
                logActivityEvent(
                  'info',
                  `Background thinking finished (IDLE · ${durationLabel})`,
                  transition.thinkTimeMs === null ? 'Omitted (< 50 ms)' : undefined
                );
                if (transition.thinkTimeMs !== null) {
                  const activeTurn = activeTurnMetricsRef.current;
                  const finalized = lastFinalizedTurnRef.current;
                  if (activeTurn && activeTurn.hasModelActivity) {
                    activeTurn.thinkTimeMs = transition.thinkTimeMs;
                  } else if (
                    finalized &&
                    finalized.personaId === targetPersonaId &&
                    finalized.awaitingIdle &&
                    nowPerf - finalized.finalizedAtPerfMs <= LATE_USAGE_WINDOW_MS
                  ) {
                    finalized.awaitingIdle = false;
                    const updatedMetrics = mergeTurnMetrics(finalized.metrics, {
                      thinkTimeMs: transition.thinkTimeMs,
                    });
                    if (updatedMetrics) {
                      finalized.metrics = updatedMetrics;
                      onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
                        patchCaptionTurnMetricsById(prev, finalized.captionId, {
                          thinkTimeMs: transition.thinkTimeMs!,
                        })
                      );
                    }
                  } else {
                    ensureActiveTurnMetrics().thinkTimeMs = transition.thinkTimeMs;
                  }
                }
              }
              clearModelReasoning();
            }
            break;
          }
          case 'usage': {
            const turnTokens = extractTurnTokenUsage(msg, 'live');
            const hasAnyTurnToken =
              turnTokens.promptTokens !== undefined ||
              turnTokens.outputTokens !== undefined ||
              turnTokens.thoughtsTokens !== undefined ||
              turnTokens.totalTokens !== undefined;
            if (hasAnyTurnToken) {
              const activeTurn = activeTurnMetricsRef.current;
              const finalized = lastFinalizedTurnRef.current;
              const canAttachToFinalized = Boolean(
                finalized &&
                  finalized.personaId === targetPersonaId &&
                  performance.now() - finalized.finalizedAtPerfMs <= LATE_USAGE_WINDOW_MS
              );
              if (activeTurn && (activeTurn.hasModelActivity || !canAttachToFinalized)) {
                if (turnTokens.promptTokens !== undefined) {
                  activeTurn.promptTokens = turnTokens.promptTokens;
                }
                if (turnTokens.outputTokens !== undefined) {
                  activeTurn.outputTokens = turnTokens.outputTokens;
                }
                if (turnTokens.thoughtsTokens !== undefined) {
                  activeTurn.thoughtsTokens = turnTokens.thoughtsTokens;
                }
                if (turnTokens.totalTokens !== undefined) {
                  activeTurn.totalTokens = turnTokens.totalTokens;
                }
              } else if (finalized && canAttachToFinalized) {
                const merged = mergeTurnMetrics(finalized.metrics, turnTokens);
                if (merged) {
                  finalized.metrics = merged;
                  onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
                    patchCaptionTurnMetricsById(prev, finalized.captionId, turnTokens)
                  );
                }
              }
            }
            if (typeof msg.thoughtsTokenCount === 'number' && Number.isFinite(msg.thoughtsTokenCount)) {
              const clampedTurnThoughts = Math.max(0, Math.floor(msg.thoughtsTokenCount));
              if (clampedTurnThoughts > turnLastThoughtsRef.current) {
                const delta = clampedTurnThoughts - turnLastThoughtsRef.current;
                turnLastThoughtsRef.current = clampedTurnThoughts;
                sessionThoughtsTokensRef.current = Math.min(
                  MAX_THOUGHT_TOKENS_COUNTER,
                  sessionThoughtsTokensRef.current + delta
                );
                setSessionThoughtsTokens(sessionThoughtsTokensRef.current);
              }
            }
            if (typeof msg.totalTokenCount === 'number' && Number.isFinite(msg.totalTokenCount)) {
              const next = msg.totalTokenCount;
              const compressionEval = evaluateTokenCompressionPeak(
                {
                  previousTokens: lastTokenCountRef.current,
                  peakTokens: tokenPeakSinceCompressionRef.current,
                },
                next
              );
              tokenPeakSinceCompressionRef.current = compressionEval.nextState.peakTokens;
              if (compressionEval.compressed) {
                const droppedFrom = compressionEval.droppedFromTokens ?? lastTokenCountRef.current;
                const compressedAtMs = Date.now();
                compressionCountRef.current += 1;
                const totalWipesNow = compressionCountRef.current;
                const safeBefore =
                  typeof droppedFrom === 'number' && Number.isFinite(droppedFrom)
                    ? Math.max(0, Math.round(droppedFrom))
                    : 0;
                const safeAfter = Math.max(0, Math.round(next));
                const wipeRatio =
                  safeBefore > 0 && safeAfter > 0
                    ? Math.max(0.1, Math.min(0.95, safeAfter / safeBefore))
                    : 8000 / 14000;
                setRecentlyCompressed(true);
                setCompressionStats((prev) => ({
                  ...prev,
                  totalWipesThisCall: totalWipesNow,
                  lastWipe: {
                    beforeTokens: safeBefore,
                    afterTokens: safeAfter,
                    ratio: wipeRatio,
                    atMs: compressedAtMs,
                  },
                }));
                screenWatchRef.current?.forceNextFrame();
                if (droppedFrom !== null) {
                  updateLiveContextState(
                    advanceLiveContextOnCompression(
                      liveContextStateRef.current,
                      activePersonaRef.current.captions,
                      droppedFrom,
                      next,
                      compressedAtMs
                    )
                  );
                }
                logActivityEvent(
                  'compression',
                  `Context compressed: ${formatCompactTokenCount(droppedFrom ?? 0)} → ${formatCompactTokenCount(next)} tokens`,
                  'Sliding window compression (14k trigger → 8k target)'
                );
                onContextCompressedRef.current?.({
                  personaId: targetPersonaId,
                  droppedFromTokens: droppedFrom,
                  nextTokens: next,
                  compressionCount: compressionCountRef.current,
                  timestamp: compressedAtMs,
                });
                if (compressedTimerRef.current !== null) {
                  window.clearTimeout(compressedTimerRef.current);
                }
                compressedTimerRef.current = window.setTimeout(() => {
                  compressedTimerRef.current = null;
                  setRecentlyCompressed(false);
                }, 4500);
              }
              lastTokenCountRef.current = next;
              setTokenCount(next);
            }
            break;
          }
          case 'grounding': {
            pendingGroundedRef.current = true;
            isSearchingWebRef.current = true;
            setIsSearchingWeb(true);
            const queryText =
              Array.isArray(msg.queries) && msg.queries.length > 0
                ? msg.queries.join(', ')
                : undefined;
            logActivityEvent('info', 'Web search grounding returned', queryText);
            onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
              markLatestModelCaptionGrounded(prev)
            );
            break;
          }
          case 'audio': {
            // Measure genuine Time-to-First-Audio ONLY when this turn has a real user-turn anchor.
            // Keep `reasoningStartedAtPerfMsRef` alive while filler audio plays so Talker+Thinker
            // finalizes `thinkTimeMs` strictly on `IDLE`.
            clearModelReasoning({ keepTimer: true });
            const wasModelTurnAlreadyOpen = modelTurnOpenRef.current;
            const originPerf = turnRequestStartedAtRef.current ?? thinkingStartedAtRef.current;
            const turn = ensureActiveTurnMetrics();
            turn.hasModelActivity = true;
            if (!hasMeasuredAudioForCurrentTurnRef.current && originPerf !== null && turn.latencyMs === null) {
              const elapsedMs = Math.max(1, Math.round(performance.now() - originPerf));
              if (
                shouldAcceptLiveTtfaSample({
                  elapsedMs,
                  modelTurnAlreadyOpen: wasModelTurnAlreadyOpen,
                })
              ) {
                turn.latencyMs = elapsedMs;
              }
            }
            stopThinkingTimer(originPerf !== null);
            pendingReplySinceRef.current = null;
            hasExplicitPendingTurnRef.current = false;
            const nowMs = Date.now();
            if (!modelTurnOpenRef.current) {
              modelTurnOpenRef.current = true;
              modelTurnOpenedAtRef.current = nowMs;
            }
            lastModelAudibleAtRef.current = nowMs;
            setWaitingOnGoogleSec(null);
            isSearchingWebRef.current = false;
            setIsSearchingWeb(false);
            hasActiveUserTurnTranscriptRef.current = false;
            if (msg.data && audioEngineRef.current) {
              audioEngineRef.current.enqueueModelAudio(msg.data);
            }
            break;
          }
          case 'model_activity': {
            // Track open model turn without prematurely clearing TTFA before first audio arrives
            const turn = ensureActiveTurnMetrics();
            turn.hasModelActivity = true;
            if (!modelTurnOpenRef.current) {
              modelTurnOpenRef.current = true;
              modelTurnOpenedAtRef.current = Date.now();
            }
            break;
          }
          case 'interrupted': {
            lastTurnActivityEdgeAtMsRef.current = Date.now();
            pendingGroundedRef.current = false;
            isSearchingWebRef.current = false;
            setIsSearchingWeb(false);
            clearModelReasoning();
            modelTurnOpenRef.current = false;
            modelTurnOpenedAtRef.current = null;
            pendingReplySinceRef.current = null;
            hasExplicitPendingTurnRef.current = false;
            hasMeasuredAudioForCurrentTurnRef.current = false;
            setWaitingOnGoogleSec(null);
            stopThinkingTimer(false);
            audioEngineRef.current?.interruptPlayback();
            const interruptedTurn = activeTurnMetricsRef.current;
            activeTurnMetricsRef.current = null;
            const interruptedMetrics = interruptedTurn
              ? sanitizeTurnMetrics({
                  engine: 'live1',
                  model: interruptedTurn.model,
                  thinkingLevel: interruptedTurn.thinkingLevel,
                  latencyMs: interruptedTurn.latencyMs ?? undefined,
                  thinkTimeMs: interruptedTurn.thinkTimeMs ?? undefined,
                  promptTokens: interruptedTurn.promptTokens ?? undefined,
                  outputTokens: interruptedTurn.outputTokens ?? undefined,
                  thoughtsTokens: interruptedTurn.thoughtsTokens ?? undefined,
                  totalTokens: interruptedTurn.totalTokens ?? undefined,
                })
              : null;
            const interruptedRef: { captionId: string | null } = {
              captionId: interruptedTurn?.modelCaptionId ?? null,
            };
            onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
              const lastEntry = prev[prev.length - 1];
              if (
                lastEntry &&
                !isDividerEntry(lastEntry) &&
                lastEntry.speaker === 'model' &&
                (!lastEntry.isFinal || lastEntry.id === interruptedTurn?.modelCaptionId)
              ) {
                interruptedRef.captionId = lastEntry.id;
              }
              const finalized = finalizeModelCaption(prev, true);
              return interruptedMetrics && interruptedRef.captionId
                ? patchCaptionTurnMetricsById(finalized, interruptedRef.captionId, interruptedMetrics)
                : finalized;
            });
            if (interruptedMetrics && interruptedRef.captionId) {
              lastFinalizedTurnRef.current = {
                personaId: targetPersonaId,
                captionId: interruptedRef.captionId,
                finalizedAtPerfMs: performance.now(),
                metrics: interruptedMetrics,
                awaitingIdle: false,
              };
            } else {
              lastFinalizedTurnRef.current = null;
            }
            break;
          }
          case 'turn_complete': {
            lastTurnActivityEdgeAtMsRef.current = Date.now();
            const wasGrounded = pendingGroundedRef.current;
            pendingGroundedRef.current = false;
            isSearchingWebRef.current = false;
            setIsSearchingWeb(false);
            modelTurnOpenRef.current = false;
            modelTurnOpenedAtRef.current = null;
            pendingReplySinceRef.current = null;
            hasExplicitPendingTurnRef.current = false;
            turnRequestStartedAtRef.current = null;
            hasMeasuredAudioForCurrentTurnRef.current = false;
            setWaitingOnGoogleSec(null);
            stopThinkingTimer(false);
            const completedTurn = activeTurnMetricsRef.current;
            activeTurnMetricsRef.current = null;
            const nowPerf = performance.now();
            const stillAwaitingIdle = reasoningStartedAtPerfMsRef.current !== null;
            const completedMetrics = completedTurn
              ? sanitizeTurnMetrics({
                  engine: 'live1',
                  model: completedTurn.model,
                  thinkingLevel: completedTurn.thinkingLevel,
                  latencyMs: completedTurn.latencyMs ?? undefined,
                  thinkTimeMs: completedTurn.thinkTimeMs ?? undefined,
                  promptTokens: completedTurn.promptTokens ?? undefined,
                  outputTokens: completedTurn.outputTokens ?? undefined,
                  thoughtsTokens: completedTurn.thoughtsTokens ?? undefined,
                  totalTokens: completedTurn.totalTokens ?? undefined,
                })
              : null;
            const completedRef: { captionId: string | null } = {
              captionId: completedTurn?.modelCaptionId ?? null,
            };
            onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
              const lastEntry = prev[prev.length - 1];
              if (
                lastEntry &&
                !isDividerEntry(lastEntry) &&
                lastEntry.speaker === 'model' &&
                (!lastEntry.isFinal || lastEntry.id === completedTurn?.modelCaptionId)
              ) {
                completedRef.captionId = lastEntry.id;
              }
              const finalized = finalizeModelCaption(prev, false);
              const withGrounded = wasGrounded ? markLatestModelCaptionGrounded(finalized) : finalized;
              return completedMetrics && completedRef.captionId
                ? patchCaptionTurnMetricsById(withGrounded, completedRef.captionId, completedMetrics)
                : withGrounded;
            });
            if (completedMetrics && completedRef.captionId) {
              lastFinalizedTurnRef.current = {
                personaId: targetPersonaId,
                captionId: completedRef.captionId,
                finalizedAtPerfMs: nowPerf,
                metrics: completedMetrics,
                awaitingIdle: stillAwaitingIdle,
              };
            }
            break;
          }
          case 'interim_input_transcript': {
            if (msg.text) {
              pendingGroundedRef.current = false;
              hasActiveUserTurnTranscriptRef.current = true;
              if (
                shouldReanchorTurnFromInputTranscript({
                  isFinal: false,
                  modelTurnOpen: modelTurnOpenRef.current,
                  isModelAudible: modelLevelRef.current > MODEL_AUDIBLE_THRESHOLD,
                })
              ) {
                reasoningStartedAtPerfMsRef.current = null;
                markUserTurnRequested({ startVisualThinking: false });
              }
              onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
                setInterimUserCaption(prev, msg.text!)
              );
            }
            break;
          }
          case 'input_transcript': {
            pendingGroundedRef.current = false;
            hasActiveUserTurnTranscriptRef.current = !msg.finished;
            const shouldReanchor = shouldReanchorTurnFromInputTranscript({
              isFinal: Boolean(msg.finished),
              modelTurnOpen: modelTurnOpenRef.current,
              isModelAudible: modelLevelRef.current > MODEL_AUDIBLE_THRESHOLD,
            });
            if (shouldReanchor) {
              reasoningStartedAtPerfMsRef.current = null;
              if (lastFinalizedTurnRef.current?.awaitingIdle) {
                lastFinalizedTurnRef.current.awaitingIdle = false;
              }
              markUserTurnRequested({ startVisualThinking: Boolean(msg.finished) });
            }
            onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
              appendCaptionDelta(prev, 'user', msg.text ?? '', Boolean(msg.finished))
            );
            if (!msg.finished && shouldReanchor) {
              // Arm a brief 550ms speech-pause debounce for visual Thinking feedback
              if (speechEndDebounceRef.current !== null) {
                window.clearTimeout(speechEndDebounceRef.current);
              }
              speechEndDebounceRef.current = window.setTimeout(() => {
                speechEndDebounceRef.current = null;
                if (hasActiveUserTurnTranscriptRef.current && callActiveRef.current) {
                  startThinkingTimer();
                }
              }, 550);
            }
            break;
          }
          case 'output_transcript': {
            const turn = ensureActiveTurnMetrics();
            turn.hasModelActivity = true;
            if (!modelTurnOpenRef.current) {
              modelTurnOpenRef.current = true;
              modelTurnOpenedAtRef.current = Date.now();
            }
            const shouldMarkGrounded = pendingGroundedRef.current;
            onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
              const updated = appendCaptionDelta(
                prev,
                'model',
                msg.text ?? '',
                Boolean(msg.finished)
              );
              const lastEntry = updated[updated.length - 1];
              if (lastEntry && !isDividerEntry(lastEntry) && lastEntry.speaker === 'model') {
                turn.modelCaptionId = lastEntry.id;
              }
              return shouldMarkGrounded ? markLatestModelCaptionGrounded(updated) : updated;
            });
            break;
          }
          case 'error': {
            const rawErr = msg.message || 'Connection to Gemini Live failed.';
            const errCode = typeof msg.code === 'number' ? msg.code : null;
            if (
              isReconnectableLiveClose({
                code: errCode,
                explicitEndReason: msg.endReason,
              })
            ) {
              pendingReconnectEndReasonRef.current = updatePendingReconnectEndHint(
                pendingReconnectEndReasonRef.current,
                {
                  code: errCode ?? 1012,
                  reason: rawErr,
                  explicitEndReason: msg.endReason,
                }
              );
              logActivityEvent(
                'warning',
                'Server restarting (code 1012) — auto-reconnecting with memory',
                rawErr || undefined
              );
              break;
            }
            const friendly = formatPlainEnglishError(rawErr, {
              code: errCode ?? undefined,
              willReconnect: false,
            });
            setErrorMessage(friendly.title);
            logActivityEvent('error', friendly.title, rawErr);
            pushNotice({
              title: friendly.title,
              detail: friendly.detail,
              severity: friendly.severity,
              action: friendly.action,
            });
            if (msg.fatal) {
              const classified = classifyLiveFatalEndReason({
                explicitEndReason: msg.endReason,
                code: errCode,
                message: rawErr,
              });
              if (classified.reason === 'server_restarted') {
                pendingReconnectEndReasonRef.current = updatePendingReconnectEndHint(
                  pendingReconnectEndReasonRef.current,
                  {
                    code: errCode ?? 1012,
                    reason: classified.detail || rawErr,
                    explicitEndReason: 'server_restarted',
                  }
                );
                break;
              }
              teardownCall(false, false, true, {
                reason: classified.reason,
                detail: classified.detail,
                code: errCode,
              });
            }
            break;
          }
        }
      };

      ws.onerror = () => {
        // onclose will handle silent reconnection if call is still active
      };

      ws.onclose = (closeEvent) => {
        if (userEndedRef.current || !callActiveRef.current || wsRef.current !== ws) {
          return;
        }
        wsRef.current = null;

        const code = closeEvent?.code;
        const reason = closeEvent?.reason || '';
        const numericCode = typeof code === 'number' && Number.isFinite(code) ? code : null;
        const isServerRestartClose = isReconnectableLiveClose({ code: numericCode });

        // Never hang up immediately on WS close 1012 (container swap / Cloudflare edge bounce).
        // Capture a non-terminal reconnect hint and let the normal auto-reconnect loop recover.
        pendingReconnectEndReasonRef.current = updatePendingReconnectEndHint(
          pendingReconnectEndReasonRef.current,
          { code: numericCode, reason }
        );

        wsReconnectAttemptsRef.current += 1;

        if (wsReconnectAttemptsRef.current > 8) {
          const finalEnd = resolveReconnectExhaustedEndReason(
            pendingReconnectEndReasonRef.current,
            { code: numericCode, reason }
          );
          const isRestartFailure = finalEnd.reason === 'server_restarted';
          const msg = isRestartFailure
            ? 'Server restarted / redeployed. Reconnect when ready.'
            : 'Connection dropped and could not be restored. Try starting the call again.';
          setErrorMessage(msg);
          logActivityEvent(
            'error',
            isRestartFailure
              ? `Server restarted / redeployed (code ${finalEnd.code ?? 1012}) — max reconnect retries reached`
              : `Client WebSocket closed (code ${code}) — max retries reached`,
            finalEnd.detail || reason || undefined
          );
          pushNotice({
            title: isRestartFailure ? 'Server restarted / redeployed' : msg,
            detail: isRestartFailure
              ? 'Could not restore your call after Vesper Voice restarted or updated.'
              : reason || `Last close code: ${code}`,
            severity: isRestartFailure ? 'warning' : 'error',
            action: 'reconnect',
          });
          teardownCall(false, false, true, {
            reason: finalEnd.reason,
            detail: finalEnd.detail,
            code: finalEnd.code,
          });
          return;
        }

        setStatus('reconnecting');
        stopThinkingTimer(false);
        setIsSearchingWeb(false);
        logActivityEvent(
          'warning',
          isServerRestartClose
            ? `Server restarting (code 1012) — auto-reconnecting (${wsReconnectAttemptsRef.current}/8)`
            : `Bridge socket dropped (code ${code}) — retrying (${wsReconnectAttemptsRef.current}/8)`,
          reason || undefined
        );
        if (isServerRestartClose) {
          pushNotice({
            title: 'Server restarting (code 1012) — auto-reconnecting with memory',
            detail: 'Your call will resume automatically as soon as the server is back.',
            severity: 'warning',
          });
        } else {
          const friendly = formatPlainEnglishError(reason, { code, willReconnect: true });
          pushNotice({
            title: friendly.title,
            detail: friendly.detail,
            severity: 'warning',
          });
        }

        const delayMs = Math.min(
          4000,
          400 * Math.pow(2, Math.min(wsReconnectAttemptsRef.current - 1, 4))
        );
        wsReconnectTimerRef.current = window.setTimeout(() => {
          wsReconnectTimerRef.current = null;
          openWebSocket({ mode: 'reconnect' });
        }, delayMs);
      };
    },
    [
      armNoMicSignalCheck,
      logActivityEvent,
      markUserTurnRequested,
      pushNotice,
      startGoAwayCountdown,
      startThinkingTimer,
      stopGoAwayCountdown,
      stopThinkingTimer,
      teardownCall,
      updateLiveContextState,
      resetTurnMetricsRefs,
      ensureActiveTurnMetrics,
    ]
  );

  const reconnectCall = useCallback(() => {
    if (!callActiveRef.current || userEndedRef.current) {
      return;
    }

    audioEngineRef.current?.interruptPlayback();
    stopThinkingTimer(false);
    setIsSearchingWeb(false);

    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }

    setStatus('reconnecting');
    setErrorMessage(null);
    logActivityEvent(
      'connection',
      'Manual reconnect requested (waiting 1.5s)',
      resumptionHandleRef.current
        ? `Using handle ${formatShortHandle(resumptionHandleRef.current)}`
        : 'Opening fresh session with last 30 lines'
    );

    // Cleanly close current WebSocket, wait 1.5s, then reconnect using latest handle
    // (with automatic fresh-session + last-30-captions fallback if resumption is rejected).
    closeCurrentWebSocketCleanly(true, 'Manual reconnect');

    const persona = activePersonaRef.current;
    const latestCaption = persona.captions[persona.captions.length - 1];
    const expectReplyIfUserLast = Boolean(
      latestCaption &&
        !isDividerEntry(latestCaption) &&
        latestCaption.speaker === 'user' &&
        !latestCaption.isFinal
    );

    wsReconnectTimerRef.current = window.setTimeout(() => {
      wsReconnectTimerRef.current = null;
      if (!callActiveRef.current || userEndedRef.current) {
        return;
      }
      openWebSocket({
        mode: 'reconnect',
        seedCaptions: extractSpokenCaptions(activePersonaRef.current.captions, 30),
        expectReplyIfUserLast,
      });
    }, MANUAL_RECONNECT_WAIT_MS);
  }, [closeCurrentWebSocketCleanly, logActivityEvent, openWebSocket, stopThinkingTimer]);

  const startCall = useCallback(async (personaOverride?: Persona) => {
    if (callActiveRef.current) return;

    const persona = personaOverride ?? activePersonaRef.current;
    prevPersonaIdRef.current = persona.id;
    activePersonaRef.current = persona;
    const pinnedThinkingLevel = normalizePersonaThinkingLevel(persona.thinkingLevel);
    activeThinkingLevelRef.current = pinnedThinkingLevel;
    setActiveThinkingLevel(pinnedThinkingLevel);
    clearModelReasoning();
    sessionThoughtsTokensRef.current = 0;
    turnLastThoughtsRef.current = 0;
    resetTurnMetricsRefs();
    setSessionThoughtsTokens(0);
    resumptionHandleRef.current = persona.resumptionHandle;
    setHasResumptionHandle(Boolean(persona.resumptionHandle));
    setErrorMessage(null);
    setStatus('connecting');
    setIsLoadingMemory(false);
    setLoadingMemoryLines(0);
    setIsSearchingWeb(false);
    setIsModelAudible(false);
    resetAudioLevels();
    resetCallDuration();
    setTokenCount(null);
    setRecentlyCompressed(false);
    setCompressionStats(createEmptyLiveCompressionStats());
    setLastResponseLatencyMs(null);
    setWaitingOnGoogleSec(null);
    setLastServerPacketAgoSec(null);
    setLastServerPacketTone('dim');
    setNoMicSignalWarning(false);
    clearMicWatchdog();
    micHealthRef.current = null;
    setMicHealth(null);
    isReconnectingMicRef.current = false;
    setIsReconnectingMic(false);
    hasSeenMicSignalRef.current = false;
    hasActiveUserTurnTranscriptRef.current = false;
    lastTokenCountRef.current = null;
    tokenPeakSinceCompressionRef.current = null;
    compressionCountRef.current = 0;
    lastTurnActivityEdgeAtMsRef.current = null;
    pendingSilentContextRef.current = null;
    setLastArcRefresh({
      status: 'idle',
      refreshedAtMs: null,
      beatsCount: 0,
      estimatedTokens: 0,
      refreshedLines: [],
      lastSkipReason: null,
      lastAttemptAtMs: null,
    });
    pendingGroundedRef.current = false;
    modelLevelRef.current = 0;
    isModelSpeakingRef.current = false;
    isSearchingWebRef.current = false;
    modelTurnOpenRef.current = false;
    modelTurnOpenedAtRef.current = null;
    lastModelAudibleAtRef.current = null;
    pendingReplySinceRef.current = null;
    turnRequestStartedAtRef.current = null;
    hasMeasuredAudioForCurrentTurnRef.current = false;
    userWasSpeakingLocallyRef.current = false;
    lastLocalSpeechAtRef.current = null;
    lastServerPacketAtRef.current = null;
    hasPlayedJoinChimeRef.current = false;
    connectedAtMsRef.current = null;
    callAttemptStartedAtIsoRef.current = new Date().toISOString();
    callHeartbeatRef.current = null;
    wsReconnectAttemptsRef.current = 0;
    pendingReconnectEndReasonRef.current = null;
    userEndedRef.current = false;
    callActiveRef.current = true;
    callPersonaIdRef.current = persona.id;

    // Enforce muted start when Push-to-Talk mode is enabled
    if (pushToTalkEnabledRef.current) {
      isMutedRef.current = true;
      setIsMuted(true);
    }

    const engine = new VoiceAudioEngine({
      onMicPcmBase64: (base64Pcm16k) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN && !userEndedRef.current) {
          ws.send(JSON.stringify({ type: 'audio', data: base64Pcm16k }));
        }
      },
      onUserLevel: (level, isClipping) => {
        setUserAudioLevel(level, isClipping);
        if (!isMutedRef.current && level > 0.008) {
          if (!hasSeenMicSignalRef.current) {
            hasSeenMicSignalRef.current = true;
            clearNoMicSignalTimer();
          }
        }
        // Track local mic speech end -> anchor TTFA and Waiting-on-Google even if inputTranscription is delayed
        if (!isMutedRef.current && level >= MIC_SPEECH_THRESHOLD) {
          userWasSpeakingLocallyRef.current = true;
          lastLocalSpeechAtRef.current = performance.now();
          if (speechEndDebounceRef.current !== null) {
            window.clearTimeout(speechEndDebounceRef.current);
            speechEndDebounceRef.current = null;
          }
          if (localSpeechStopTimerRef.current !== null) {
            window.clearTimeout(localSpeechStopTimerRef.current);
            localSpeechStopTimerRef.current = null;
          }
        } else if (userWasSpeakingLocallyRef.current && localSpeechStopTimerRef.current === null) {
          localSpeechStopTimerRef.current = window.setTimeout(() => {
            localSpeechStopTimerRef.current = null;
            if (!userWasSpeakingLocallyRef.current || !callActiveRef.current) return;
            userWasSpeakingLocallyRef.current = false;
            lastTurnActivityEdgeAtMsRef.current = Date.now();
            // Only anchor a new pending reply if model is not currently audibly speaking
            if (statusRef.current === 'connected' && modelLevelRef.current <= MODEL_AUDIBLE_THRESHOLD) {
              const speechEndPerf = lastLocalSpeechAtRef.current ?? performance.now();
              const elapsedSinceStopMs = Math.max(0, performance.now() - speechEndPerf);
              markUserTurnRequested({
                startVisualThinking: false,
                anchorPerfMs: speechEndPerf,
                anchorDateMs: Date.now() - elapsedSinceStopMs,
              });
            }
          }, 420);
        }
      },
      onModelLevel: (level) => {
        modelLevelRef.current = level;
        setModelAudioLevel(level);
        const audible = level > MODEL_AUDIBLE_THRESHOLD;
        setIsModelAudible((prev) => (prev === audible ? prev : audible));
        if (audible) {
          lastModelAudibleAtRef.current = Date.now();
          setWaitingOnGoogleSec(null);
        }
      },
      onModelSpeakingChange: (speaking) => {
        isModelSpeakingRef.current = speaking;
        setIsModelSpeaking(speaking);
        if (speaking) {
          isSearchingWebRef.current = false;
          setIsSearchingWeb(false);
        } else {
          lastTurnActivityEdgeAtMsRef.current = Date.now();
        }
      },
    });
    engine.setOutputVolume(aiVolumeRef.current);
    engine.setVoiceFx(voiceFxRef.current);
    engine.setMuted(isMutedRef.current);
    audioEngineRef.current = engine;

    let boundMicTrack: MediaStreamTrack | null = null;
    let boundMicDeviceId = '';
    // Prefetch read-only cross-room cameo continuity alongside mic acquisition (1.5s timeout, never throws).
    sessionCameoContinuityRef.current = '';
    cameoContinuityPromiseRef.current = fetchCameoContinuity(persona.id, {
      timeZone: resolveClientTimeZone(),
      timeoutMs: 1500,
    }).catch(() => '');
    try {
      const { micLabel, deviceId, track, requestedProcessing, appliedSettings } =
        await engine.start(micDeviceIdRef.current, {
          micProcessing: micProcessingRef.current,
        });
      boundMicTrack = track;
      boundMicDeviceId = deviceId;
      const shortMic = formatShortMicName(micLabel);
      setActiveMicName(shortMic);
      setActiveMicCapture({ requested: requestedProcessing, applied: appliedSettings });
      logActivityEvent(
        'info',
        `Microphone active: ${shortMic}`,
        summarizeAppliedMicTrackSettings(appliedSettings, requestedProcessing)
      );
    } catch (err) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : 'Could not access microphone. Check your browser microphone permissions.';
      const friendly = formatPlainEnglishError(rawMsg);
      setErrorMessage(friendly.title);
      logActivityEvent('error', friendly.title, rawMsg);
      pushNotice({
        title: friendly.title,
        detail: friendly.detail,
        severity: 'error',
        action: friendly.action,
      });
      teardownCall(false, false, false, {
        reason: 'error',
        detail: friendly.title,
      });
      return;
    }

    if (userEndedRef.current) {
      engine.stop();
      return;
    }

    setInputAnalyser(engine.getInputAnalyser());
    setOutputAnalyser(engine.getOutputAnalyser());
    attachMicWatchdog(boundMicTrack, boundMicDeviceId || micDeviceIdRef.current);

    void requestWakeLock();

    stopTimers();
    durationTimerRef.current = window.setInterval(() => {
      const tracker = callHeartbeatRef.current;
      if (tracker) {
        const isHidden =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        setCallDurationSeconds(tracker.getActiveSeconds(Date.now(), isHidden));
      } else {
        incrementCallDurationSeconds();
      }
    }, 1000);

    const runSleepCheck = () => {
      if (!callActiveRef.current) return;
      const tracker = callHeartbeatRef.current;
      if (!tracker) return;
      const isHidden =
        typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const res = tracker.tick(Date.now(), isHidden);
      if (res.sleepDetected) {
        const gapMins = Math.max(1, Math.round(res.gapMs / 60_000));
        logActivityEvent(
          'connection',
          `Call ended automatically after device sleep (~${gapMins}m gap)`
        );
        pushNotice({
          title: 'Call ended after sleep',
          detail: `Paused while your device was asleep (~${gapMins}m). Active duration kept accurately.`,
          severity: 'warning',
        });
        teardownCall(false, false, true, {
          reason: 'heartbeat_timeout',
          detail: `Device asleep (~${gapMins}m)`,
        });
      }
    };

    sleepHeartbeatTimerRef.current = window.setInterval(runSleepCheck, CALL_HEARTBEAT_INTERVAL_MS);

    const handleVisibilityChange = () => {
      const tracker = callHeartbeatRef.current;
      if (!tracker || !callActiveRef.current) return;
      if (document.visibilityState === 'hidden') {
        tracker.markHidden();
      } else {
        runSleepCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    sleepVisibilityCleanupRef.current = () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };

    // Live 250ms telemetry ticker for "Waiting on Google... (Xs)" & "Last server packet: Xs ago"
    telemetryTickTimerRef.current = window.setInterval(() => {
      if (!callActiveRef.current) return;
      const nowMs = Date.now();
      const isConnected = statusRef.current === 'connected';
      const isModelAudible = modelLevelRef.current > MODEL_AUDIBLE_THRESHOLD;

      const staleSincePerf = reasoningStartedAtPerfMsRef.current;
      if (
        (isModelReasoningRef.current &&
          nowMs - (modelReasoningStartedAtRef.current ?? nowMs) >= MODEL_REASONING_STALE_MS) ||
        (staleSincePerf !== null && performance.now() - staleSincePerf >= MODEL_REASONING_STALE_MS)
      ) {
        clearModelReasoning();
      }

      if (isModelReasoningRef.current && isConnected && !isModelAudible) {
        setWaitingOnGoogleSec(null);
      } else {
        const waitState = evaluateWaitingOnGoogleState({
          nowMs,
          isConnected,
          isModelAudible,
          modelTurnOpen: modelTurnOpenRef.current,
          lastModelAudibleAtMs: lastModelAudibleAtRef.current,
          modelTurnOpenedAtMs: modelTurnOpenedAtRef.current,
          pendingReplySinceMs: pendingReplySinceRef.current,
          isMuted: isMutedRef.current,
          hasPendingExplicitTurn: hasExplicitPendingTurnRef.current,
        });
        setWaitingOnGoogleSec(waitState.isWaiting ? waitState.waitSeconds : null);
      }

      const isTurnOpen =
        isModelReasoningRef.current ||
        modelTurnOpenRef.current ||
        (!isMutedRef.current && pendingReplySinceRef.current !== null) ||
        hasExplicitPendingTurnRef.current ||
        isSearchingWebRef.current;
      const packetState = evaluateLastServerPacketState(
        lastServerPacketAtRef.current,
        nowMs,
        isTurnOpen
      );
      setLastServerPacketAgoSec(packetState.secondsAgo);
      setLastServerPacketTone(packetState.tone);

      const pendingSilent = pendingSilentContextRef.current;
      if (pendingSilent) {
        if (pendingSilent.targetPersonaId !== callPersonaIdRef.current) {
          pendingSilentContextRef.current = null;
        } else if (nowMs - pendingSilent.queuedAtMs >= TODAY_ARC_SILENT_QUEUE_EXPIRE_MS) {
          pendingSilentContextRef.current = null;
          setLastArcRefresh((prev) => ({
            ...prev,
            status: 'deferred',
            lastSkipReason: 'expired_busy',
            lastAttemptAtMs: nowMs,
          }));
          logActivityEvent(
            'info',
            "Mid-call Today's Arc refresh deferred (call stayed busy)"
          );
          pendingSilent.onExpired?.();
        } else if (
          isLiveCallIdleForSilentContext({
            isConnected,
            wsOpen: wsRef.current?.readyState === WebSocket.OPEN,
            modelTurnOpen: modelTurnOpenRef.current,
            isModelSpeaking: isModelSpeakingRef.current,
            isModelAudible,
            isModelReasoning: isModelReasoningRef.current,
            hasActiveUserTranscript: hasActiveUserTurnTranscriptRef.current,
            userWasSpeakingLocally: userWasSpeakingLocallyRef.current,
            hasPendingReply: pendingReplySinceRef.current !== null,
            hasExplicitPendingTurn: hasExplicitPendingTurnRef.current,
            isSearchingWeb: isSearchingWebRef.current,
            lastActivityEdgeAtMs: lastTurnActivityEdgeAtMsRef.current,
            nowMs,
          })
        ) {
          const liveWs = wsRef.current;
          pendingSilentContextRef.current = null;
          if (liveWs && liveWs.readyState === WebSocket.OPEN) {
            try {
              liveWs.send(
                JSON.stringify({
                  type: 'silent_context',
                  text: pendingSilent.text,
                })
              );
              setLastArcRefresh({
                status: 'sent',
                refreshedAtMs: nowMs,
                beatsCount: pendingSilent.beatsCount,
                estimatedTokens: pendingSilent.estimatedTokens,
                refreshedLines: pendingSilent.beatLines,
                lastSkipReason: null,
                lastAttemptAtMs: nowMs,
              });
              logActivityEvent(
                'memory',
                `Mid-call Today's Arc refreshed (${pendingSilent.beatsCount} ${pendingSilent.beatsCount === 1 ? 'beat' : 'beats'} · ~${pendingSilent.estimatedTokens} tok)`,
                'Silent clientContent (turnComplete: false) after compression'
              );
              pendingSilent.onSent?.(nowMs);
            } catch {
              setLastArcRefresh((prev) => ({
                ...prev,
                status: 'deferred',
                lastSkipReason: 'expired_busy',
                lastAttemptAtMs: nowMs,
              }));
              pendingSilent.onExpired?.();
            }
          }
        }
      }
    }, 250);

    // Resume Memory on Start Call: if this persona already has saved captions,
    // insert a subtle divider and silently seed the new session via sendClientContent
    // (turnComplete: false) with temporal gap framing so stale multi-day banter never
    // looks like it happened seconds ago. Mid-call reconnects/rollovers are untouched.
    const preparedSeed = prepareLiveSeedCaptionsForStart(persona.captions, {
      now: new Date(),
      timeZone: resolveClientTimeZone(),
      personaName: persona.name,
      maxLines: 30,
    });
    updateLiveContextState(
      createLiveContextOnConnect(
        persona.captions,
        persona.id,
        Math.min(30, extractSpokenCaptions(persona.captions, 30).length)
      )
    );
    if (preparedSeed.seedCaptions.length > 0) {
      setLoadingMemoryLines(preparedSeed.seedCaptions.length);
      onUpdateCaptionsRef.current(persona.id, (prev) => appendCallMemoryDivider(prev));
      openWebSocket({
        mode: 'resume_call',
        seedCaptions: preparedSeed.seedCaptions,
        expectReplyIfUserLast: false,
      });
    } else {
      resumptionHandleRef.current = null;
      setHasResumptionHandle(false);
      openWebSocket({ mode: 'fresh' });
    }
  }, [
    attachMicWatchdog,
    clearMicWatchdog,
    clearNoMicSignalTimer,
    logActivityEvent,
    markUserTurnRequested,
    openWebSocket,
    pushNotice,
    requestWakeLock,
    resetTurnMetricsRefs,
    teardownCall,
    updateLiveContextState,
  ]);

  const reconnectMic = useCallback(async (
    deviceIdOverride?: string,
    options?: { micProcessing?: MicProcessingSettings }
  ): Promise<boolean> => {
    if (!callActiveRef.current || userEndedRef.current || isReconnectingMicRef.current) {
      return false;
    }
    const engine = audioEngineRef.current;
    if (!engine) {
      return false;
    }

    const previousWarning = micHealthRef.current;
    isReconnectingMicRef.current = true;
    setIsReconnectingMic(true);
    // Detach listeners before stopping old track so swap never triggers a spurious `ended` warning
    clearMicWatchdog();

    try {
      const requestedDeviceId =
        deviceIdOverride !== undefined ? deviceIdOverride : micDeviceIdRef.current;
      const requestedMicProcessing = options?.micProcessing ?? micProcessingRef.current;
      let preferredDeviceId: string | undefined = requestedDeviceId.trim() || undefined;
      if (navigator.mediaDevices?.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          preferredDeviceId = resolvePreferredReconnectDeviceId(requestedDeviceId, devices);
        } catch {
          preferredDeviceId = requestedDeviceId.trim() || undefined;
        }
      }

      if (!callActiveRef.current || userEndedRef.current || audioEngineRef.current !== engine) {
        return false;
      }

      const { micLabel, deviceId, track, requestedProcessing, appliedSettings } =
        await engine.replaceMicInput(preferredDeviceId, {
          micProcessing: requestedMicProcessing,
        });

      if (!callActiveRef.current || userEndedRef.current || audioEngineRef.current !== engine) {
        return false;
      }

      const shortMic = formatShortMicName(micLabel);
      setActiveMicName(shortMic);
      setActiveMicCapture({ requested: requestedProcessing, applied: appliedSettings });
      micHealthRef.current = null;
      setMicHealth(null);
      clearNoMicSignalTimer();
      hasSeenMicSignalRef.current = false;
      if (!isMutedRef.current && statusRef.current === 'connected') {
        armNoMicSignalCheck();
      }
      attachMicWatchdog(track, deviceId || preferredDeviceId);
      const processingDetail = summarizeAppliedMicTrackSettings(
        appliedSettings,
        requestedProcessing
      );
      logActivityEvent(
        'info',
        `Microphone updated: ${shortMic}`,
        `${processingDetail} · ${
          preferredDeviceId
            ? 'Re-bound saved input without dropping call'
            : 'Using system default without dropping call'
        }`
      );
      return true;
    } catch (err) {
      const remainingTrack = engine.getActiveMicTrack();
      if (
        callActiveRef.current &&
        !userEndedRef.current &&
        remainingTrack &&
        remainingTrack.readyState === 'live'
      ) {
        attachMicWatchdog(remainingTrack);
      }
      const rawMsg =
        err instanceof Error
          ? err.message
          : 'Could not reconnect microphone. Check permissions or connect a mic.';
      const friendly = formatPlainEnglishError(rawMsg);
      const nextWarning: MicHealthWarning = {
        status: previousWarning?.status ?? 'disconnected',
        message: friendly.title || rawMsg,
      };
      micHealthRef.current = nextWarning;
      setMicHealth(nextWarning);
      logActivityEvent('error', `Mic reconnect failed: ${friendly.title}`, rawMsg);
      pushNotice({
        title: friendly.title,
        detail: rawMsg,
        severity: 'error',
        action: friendly.action,
      });
      return false;
    } finally {
      isReconnectingMicRef.current = false;
      setIsReconnectingMic(false);
    }
  }, [
    armNoMicSignalCheck,
    attachMicWatchdog,
    clearMicWatchdog,
    clearNoMicSignalTimer,
    logActivityEvent,
    pushNotice,
  ]);

  const getActiveMicTrack = useCallback((): MediaStreamTrack | null => {
    return audioEngineRef.current?.getActiveMicTrack() ?? null;
  }, []);

  const endCall = useCallback(() => {
    teardownCall(true, true, true, { reason: 'user_ended' });
  }, [teardownCall]);

  const setMuted = useCallback(
    (next: boolean, options?: { silent?: boolean }) => {
      if (isMutedRef.current === next) return;
      isMutedRef.current = next;
      setIsMuted(next);
      audioEngineRef.current?.setMuted(next);

      if (!options?.silent && callChimesEnabledRef.current) {
        playMuteChime(next);
      }

      if (next) {
        clearNoMicSignalTimer();
        // Flush on Mute: send audioStreamEnd: true ONLY when Mute is engaged
        if (callActiveRef.current && statusRef.current === 'connected') {
          sendAudioStreamEnd();
          if (
            shouldArmThinkingOnMuteRelease({
              silent: options?.silent,
              hasActiveUserTranscript: hasActiveUserTurnTranscriptRef.current,
              lastLocalSpeechAtPerfMs: lastLocalSpeechAtRef.current,
              nowPerfMs: performance.now(),
            })
          ) {
            hasExplicitPendingTurnRef.current = true;
            startThinkingTimer();
          } else if (options?.silent) {
            pendingReplySinceRef.current = null;
            hasExplicitPendingTurnRef.current = false;
            setWaitingOnGoogleSec(null);
            stopThinkingTimer(false);
          }
          logActivityEvent('info', options?.silent ? 'Mic muted during mic test' : 'Mic muted — flushed audio turn');
        }
      } else if (callActiveRef.current && statusRef.current === 'connected') {
        armNoMicSignalCheck();
      }
      micTrackSyncMuteRef.current?.();
    },
    [
      armNoMicSignalCheck,
      clearNoMicSignalTimer,
      logActivityEvent,
      sendAudioStreamEnd,
      startThinkingTimer,
      stopThinkingTimer,
    ]
  );

  const toggleMute = useCallback(() => {
    setMuted(!isMutedRef.current);
  }, [setMuted]);

  const setPttHolding = useCallback(
    (holding: boolean) => {
      if (!pushToTalkEnabledRef.current || !callActiveRef.current) return;
      if (isPttHoldingRef.current === holding) return;

      isPttHoldingRef.current = holding;
      setIsPttHoldingState(holding);

      const nextMuted = !holding;
      isMutedRef.current = nextMuted;
      setIsMuted(nextMuted);
      audioEngineRef.current?.setMuted(nextMuted);

      if (holding) {
        armNoMicSignalCheck();
      } else {
        clearNoMicSignalTimer();
        // Releasing Space immediately flushes buffered audio cleanly & starts thinking timer
        // only when there was actual speech or transcript activity.
        if (statusRef.current === 'connected') {
          sendAudioStreamEnd();
          if (
            shouldArmThinkingOnMuteRelease({
              hasActiveUserTranscript: hasActiveUserTurnTranscriptRef.current,
              lastLocalSpeechAtPerfMs: lastLocalSpeechAtRef.current,
              nowPerfMs: performance.now(),
            })
          ) {
            hasExplicitPendingTurnRef.current = true;
            startThinkingTimer();
          }
        }
      }
      micTrackSyncMuteRef.current?.();
    },
    [armNoMicSignalCheck, clearNoMicSignalTimer, sendAudioStreamEnd, startThinkingTimer]
  );

  const sendTextMessage = useCallback(
    (
      rawText: string,
      options?: {
        recalledMoment?: CaptionRecalledMoment;
        recallLiveText?: string;
        recallSeedText?: string;
      }
    ): boolean => {
      const text = rawText.trim();
      const ws = wsRef.current;
      if (!text || !ws || ws.readyState !== WebSocket.OPEN || !callActiveRef.current) {
        return false;
      }
      const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
      const recalledMoment = options?.recalledMoment;
      const baseLiveText =
        typeof options?.recallLiveText === 'string' && options.recallLiveText.trim().length > 0
          ? options.recallLiveText.trim()
          : text;
      const baseSeedText =
        typeof options?.recallSeedText === 'string' && options.recallSeedText.trim().length > 0
          ? options.recallSeedText.trim()
          : undefined;
      const detectedUrl = extractFirstHttpUrl(text);

      // Fast synchronous path when message has no http/https URL
      if (!detectedUrl) {
        try {
          reasoningStartedAtPerfMsRef.current = null;
          ws.send(
            JSON.stringify({
              type: 'text',
              text: baseLiveText,
              ...(baseSeedText ? { seedText: baseSeedText } : {}),
            })
          );
          onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
            appendUserTextCaption(prev, text, Date.now(), {
              ...(recalledMoment ? { recalledMoment } : {}),
            })
          );
          hasExplicitPendingTurnRef.current = true;
          startThinkingTimer();
          logActivityEvent(
            'info',
            recalledMoment ? 'Sent text with recalled moment' : 'Sent text message',
            text.length > 48 ? `${text.slice(0, 48)}…` : text
          );
          return true;
        } catch {
          return false;
        }
      }

      // Non-blocking URL path: append ONE clean user bubble right away (carrying optional recalledMoment),
      // fetch SSRF-safe preview, attach compact card + send enriched text turn preserving recallLiveText/recallSeedText.
      const nowMs = Date.now();
      const captionId = `user-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
      reasoningStartedAtPerfMsRef.current = null;
      onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
        appendUserTextCaption(prev, text, nowMs, {
          id: captionId,
          ...(recalledMoment ? { recalledMoment } : {}),
        })
      );
      hasExplicitPendingTurnRef.current = true;
      startThinkingTimer();
      logActivityEvent('info', 'Reading shared link...', detectedUrl);

      void (async () => {
        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 6_800);
        try {
          const result = await fetchLinkPreview(detectedUrl, { signal: controller.signal });
          if (
            !callActiveRef.current ||
            userEndedRef.current ||
            callPersonaIdRef.current !== targetPersonaId
          ) {
            return;
          }

          const liveWs = wsRef.current;
          if (!liveWs || liveWs.readyState !== WebSocket.OPEN) {
            return;
          }

          if (result.ok) {
            const cardPreview = toCaptionLinkPreview(result.preview);
            onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
              attachLinkPreviewToCaption(prev, captionId, cardPreview)
            );
            const enrichedText = `${baseLiveText}\n\n${formatLinkPreviewForModel(result.preview)}`;
            const compactSeedText = `${baseSeedText ?? text} [Link: ${result.preview.title} (${result.preview.domain})]`;
            liveWs.send(
              JSON.stringify({
                type: 'text',
                text: enrichedText,
                seedText: compactSeedText,
              })
            );
            logActivityEvent(
              'info',
              `Read link: ${result.preview.title.slice(0, 64)}`,
              result.preview.domain
            );
          } else {
            liveWs.send(
              JSON.stringify({
                type: 'text',
                text: baseLiveText,
                ...(baseSeedText ? { seedText: baseSeedText } : {}),
              })
            );
            logActivityEvent('info', 'Link preview unavailable — sent URL as text', result.error);
          }
        } catch {
          if (
            callActiveRef.current &&
            !userEndedRef.current &&
            callPersonaIdRef.current === targetPersonaId &&
            wsRef.current &&
            wsRef.current.readyState === WebSocket.OPEN
          ) {
            try {
              wsRef.current.send(
                JSON.stringify({
                  type: 'text',
                  text: baseLiveText,
                  ...(baseSeedText ? { seedText: baseSeedText } : {}),
                })
              );
            } catch {
              // Ignore transient send error
            }
          }
        } finally {
          window.clearTimeout(timeoutId);
        }
      })();

      return true;
    },
    [logActivityEvent, startThinkingTimer]
  );

  const injectContextTurn = useCallback(
    (
      rawText: string,
      options?: {
        targetPersonaId?: string;
        seedText?: string;
        imageBase64?: string;
        activityLabel?: string;
      }
    ): boolean => {
      const text = rawText.trim();
      const ws = wsRef.current;
      if (
        !text ||
        !ws ||
        ws.readyState !== WebSocket.OPEN ||
        !callActiveRef.current ||
        userEndedRef.current
      ) {
        return false;
      }
      if (options?.targetPersonaId && callPersonaIdRef.current !== options.targetPersonaId) {
        return false;
      }
      const cleanSeedText =
        typeof options?.seedText === 'string' && options.seedText.trim().length > 0
          ? options.seedText.trim()
          : undefined;
      const cleanImageBase64 =
        typeof options?.imageBase64 === 'string' && options.imageBase64.trim().length > 0
          ? options.imageBase64.trim()
          : undefined;
      try {
        if (cleanImageBase64) {
          ws.send(
            JSON.stringify({
              type: 'video',
              data: cleanImageBase64,
              mimeType: 'image/jpeg',
            })
          );
        }
        ws.send(
          JSON.stringify({
            type: 'text',
            text,
            ...(cleanSeedText ? { seedText: cleanSeedText } : {}),
          })
        );
        reasoningStartedAtPerfMsRef.current = null;
        hasExplicitPendingTurnRef.current = true;
        startThinkingTimer();
        logActivityEvent(
          'info',
          options?.activityLabel || 'Shared cameo context with live host',
          (cleanSeedText || text).slice(0, 72)
        );
        return true;
      } catch {
        return false;
      }
    },
    [logActivityEvent, startThinkingTimer]
  );

  const queueSilentContextRefresh = useCallback(
    (
      rawText: string,
      options: {
        targetPersonaId: string;
        beatsCount: number;
        estimatedTokens: number;
        beatLines?: string[];
        onSent?: (refreshedAtMs: number) => void;
        onExpired?: () => void;
        onCancelled?: (atMs: number) => void;
      }
    ): boolean => {
      const text = rawText.trim().slice(0, TODAY_ARC_SILENT_MAX_CHARS);
      if (
        !text ||
        !callActiveRef.current ||
        userEndedRef.current ||
        statusRef.current !== 'connected' ||
        callPersonaIdRef.current !== options.targetPersonaId
      ) {
        return false;
      }
      pendingSilentContextRef.current = {
        targetPersonaId: options.targetPersonaId,
        text,
        beatsCount: Math.max(0, Math.floor(options.beatsCount)),
        estimatedTokens: Math.max(0, Math.floor(options.estimatedTokens)),
        beatLines: Array.isArray(options.beatLines) ? [...options.beatLines] : [],
        queuedAtMs: Date.now(),
        onSent: options.onSent,
        onExpired: options.onExpired,
        onCancelled: options.onCancelled,
      };
      setLastArcRefresh((prev) => ({
        ...prev,
        status: 'queued',
        beatsCount: Math.max(0, Math.floor(options.beatsCount)),
        estimatedTokens: Math.max(0, Math.floor(options.estimatedTokens)),
        lastSkipReason: null,
        lastAttemptAtMs: Date.now(),
      }));
      return true;
    },
    []
  );

  const cancelPendingSilentContextRefresh = useCallback(() => {
    if (!pendingSilentContextRef.current) return;
    pendingSilentContextRef.current = null;
    setLastArcRefresh((prev) => ({
      ...prev,
      status: prev.refreshedAtMs ? 'sent' : 'idle',
    }));
  }, []);

  const recordArcRefreshSkip = useCallback(
    (reason: Extract<TodayArcMidCallSkipReason, 'cooldown' | 'no_new_beats'>) => {
      setLastArcRefresh((prev) => {
        if (prev.status === 'queued') return prev;
        return {
          ...prev,
          status: 'skipped',
          lastSkipReason: reason,
          lastAttemptAtMs: Date.now(),
        };
      });
    },
    []
  );

  const sendImageFrame = useCallback(
    (
      base64Jpeg: string,
      options?: {
        thumbnailDataUrl?: string;
        fullDataUrl?: string;
        captionLabel?: string;
        dimensionsLabel?: string;
      }
    ): boolean => {
      const ws = wsRef.current;
      if (!base64Jpeg || !ws || ws.readyState !== WebSocket.OPEN || !callActiveRef.current) {
        return false;
      }
      const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
      try {
        ws.send(
          JSON.stringify({
            type: 'video',
            data: base64Jpeg,
            mimeType: 'image/jpeg',
          })
        );
        if (options?.thumbnailDataUrl) {
          onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
            appendUserImageCaption(
              prev,
              options.thumbnailDataUrl!,
              options.captionLabel ?? 'Shared a screen snapshot',
              Date.now(),
              options.fullDataUrl
            )
          );
        }
        logActivityEvent(
          'vision',
          options?.captionLabel || 'Sent vision frame',
          options?.dimensionsLabel || 'max 768px JPEG'
        );
        return true;
      } catch {
        return false;
      }
    },
    [logActivityEvent]
  );

  const snapScreen = useCallback(async (): Promise<boolean> => {
    if (!callActiveRef.current || statusRef.current !== 'connected') {
      return false;
    }
    try {
      const controller = screenWatchRef.current;
      const activeCrop = visionCropRectRef.current;
      if (controller?.isWatching()) {
        const activeFrame = controller.captureCurrentFrame(activeCrop);
        if (activeFrame) {
          const sourceLabel = controller.getSource() === 'camera' ? 'camera' : 'screen';
          return sendImageFrame(activeFrame.base64, {
            thumbnailDataUrl: activeFrame.thumbnailDataUrl,
            fullDataUrl: activeFrame.dataUrl,
            captionLabel: activeCrop
              ? `Snapped ${sourceLabel} (cropped)`
              : `Snapped ${sourceLabel}`,
            dimensionsLabel: `${activeFrame.width}×${activeFrame.height} JPEG`,
          });
        }
      }

      const frame = await captureSingleScreenFrame();
      return sendImageFrame(frame.base64, {
        thumbnailDataUrl: frame.thumbnailDataUrl,
        fullDataUrl: frame.dataUrl,
        captionLabel: 'Snapped screen',
        dimensionsLabel: `${frame.width}×${frame.height} JPEG — share track stopped`,
      });
    } catch (err) {
      // Ignore user-cancelled screen picker silently
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return false;
      }
      const msg = err instanceof Error ? err.message : 'Could not capture screen snapshot.';
      setErrorMessage(msg);
      logActivityEvent('error', 'Screen snap failed', msg);
      pushNotice({
        title: 'Screen snapshot failed',
        detail: msg,
        severity: 'error',
      });
      return false;
    }
  }, [logActivityEvent, pushNotice, sendImageFrame]);

  const startVisionWatch = useCallback(
    async (source: VisionWatchSource, facingMode: CameraFacingMode = cameraFacingModeRef.current): Promise<void> => {
      if (!callActiveRef.current || statusRef.current !== 'connected') {
        return;
      }
      if (visionTransitionSourceRef.current === source) {
        return;
      }
      if (!screenWatchRef.current) {
        screenWatchRef.current = new ScreenWatchController();
      }
      const controller = screenWatchRef.current;
      // Stop any existing opposite source cleanly before starting the new one
      if (controller.isWatching()) {
        controller.stop();
        clearWatchUiState();
      }

      const isCamera = source === 'camera';
      const activeCadenceSec = visionCadenceSecRef.current;
      const activeFpsLabel = `${Number((1 / activeCadenceSec).toFixed(3))} FPS`;
      visionTransitionSourceRef.current = source;
      setSkippedVisionFrames(0);
      try {
        await controller.start({
          source,
          facingMode,
          intervalMs: activeCadenceSec * 1000,
          getCropRect: () => visionCropRectRef.current,
          onFrame: (frame, isFirstFrame) => {
            resetWatchCountdown();
            const sent = sendImageFrame(
              frame.base64,
              isFirstFrame
                ? {
                    thumbnailDataUrl: frame.thumbnailDataUrl,
                    fullDataUrl: frame.dataUrl,
                    captionLabel: isCamera
                      ? `Started sharing camera (1 frame / ${activeCadenceSec}s)`
                      : `Started watching screen (1 frame / ${activeCadenceSec}s)`,
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG · ${activeFpsLabel}`,
                  }
                : {
                    captionLabel: isCamera ? 'Camera frame sent' : 'Watch Screen frame sent',
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG`,
                  }
            );
            if (sent) {
              const sentAt = Date.now();
              frameSeqRef.current += 1;
              setLastSentFrame({
                dataUrl: frame.dataUrl,
                width: frame.width,
                height: frame.height,
                byteSize: frame.byteSize,
                sentAt,
                seq: frameSeqRef.current,
              });
              const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
              onVisionFrameSentRef.current?.(targetPersonaId, {
                source,
                dataUrl: frame.dataUrl,
                width: frame.width,
                height: frame.height,
                byteLength: frame.byteSize,
                timestamp: sentAt,
              });
            }
          },
          onFrameSkipped: ({ totalSkipped }) => {
            resetWatchCountdown();
            setSkippedVisionFrames(totalSkipped);
          },
          onStopped: () => {
            clearWatchUiState();
            logActivityEvent('vision', isCamera ? 'Camera share ended' : 'Screen Watch ended');
          },
        });
        if (!controller.isWatching() || controller.getSource() !== source) {
          return;
        }
        setWatchSource(source);
        setWatchStream(controller.getStream());
        setWatchTrackLabel(controller.getTrackLabel());
        if (isCamera) {
          cameraFacingModeRef.current = controller.getFacingMode();
          setCameraFacingMode(controller.getFacingMode());
          void refreshCameraAvailability();
        }
      } catch (err) {
        clearWatchUiState();
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          if (isCamera) {
            pushNotice({
              title: 'Camera permission denied',
              detail: 'Allow camera access in your browser address bar and try again.',
              severity: 'warning',
            });
          }
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : isCamera
              ? 'Could not start camera share.'
              : 'Could not start screen watch.';
        setErrorMessage(msg);
        logActivityEvent('error', isCamera ? 'Camera share failed' : 'Screen Watch failed', msg);
        pushNotice({
          title: isCamera ? 'Could not start Camera Share' : 'Could not start Watch Screen',
          detail: msg,
          severity: 'error',
        });
      } finally {
        if (visionTransitionSourceRef.current === source) {
          visionTransitionSourceRef.current = null;
        }
      }
    },
    [clearWatchUiState, logActivityEvent, pushNotice, refreshCameraAvailability, resetWatchCountdown, sendImageFrame]
  );

  const toggleWatchScreen = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'screen') {
      visionTransitionSourceRef.current = null;
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Watch Screen (Low-FPS)');
      return;
    }
    await startVisionWatch('screen');
  }, [clearWatchUiState, logActivityEvent, startVisionWatch]);

  const switchWatchScreen = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (
      visionTransitionSourceRef.current !== null ||
      !controller ||
      controller.getSource() !== 'screen' ||
      !callActiveRef.current ||
      statusRef.current !== 'connected'
    ) {
      return;
    }
    visionTransitionSourceRef.current = 'screen';
    try {
      await controller.switchScreen();
      if (!controller.isWatching() || controller.getSource() !== 'screen') {
        clearWatchUiState();
        return;
      }
      visionCropRectRef.current = null;
      setVisionCropRectState(null);
      controller.forceNextFrame();
      setWatchStream(controller.getStream());
      setWatchTrackLabel(controller.getTrackLabel());
      logActivityEvent('vision', 'Switched shared screen/window', controller.getTrackLabel() || undefined);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Could not switch shared screen.';
      logActivityEvent('error', 'Switch screen failed', msg);
      pushNotice({
        title: 'Could not switch screen',
        detail: msg,
        severity: 'error',
      });
    } finally {
      if (visionTransitionSourceRef.current === 'screen') {
        visionTransitionSourceRef.current = null;
      }
    }
  }, [clearWatchUiState, logActivityEvent, pushNotice]);

  const toggleWatchCamera = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'camera') {
      visionTransitionSourceRef.current = null;
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Camera Share');
      return;
    }
    await startVisionWatch('camera', cameraFacingModeRef.current);
  }, [clearWatchUiState, logActivityEvent, startVisionWatch]);

  const flipWatchCamera = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (
      visionTransitionSourceRef.current !== null ||
      !controller ||
      controller.getSource() !== 'camera' ||
      !callActiveRef.current ||
      statusRef.current !== 'connected'
    ) {
      return;
    }
    visionTransitionSourceRef.current = 'camera';
    try {
      const nextFacing = await controller.flipCamera();
      if (!controller.isWatching() || controller.getSource() !== 'camera') {
        clearWatchUiState();
        return;
      }
      visionCropRectRef.current = null;
      setVisionCropRectState(null);
      controller.forceNextFrame();
      cameraFacingModeRef.current = nextFacing;
      setCameraFacingMode(nextFacing);
      setWatchStream(controller.getStream());
      setWatchTrackLabel(controller.getTrackLabel());
      void refreshCameraAvailability();
      logActivityEvent(
        'vision',
        nextFacing === 'environment' ? 'Switched to rear camera' : 'Switched to front camera'
      );
    } catch (err) {
      setWatchStream(controller.getStream());
      setWatchTrackLabel(controller.getTrackLabel());
      if (!controller.isWatching()) {
        clearWatchUiState();
      }
      const msg = err instanceof Error ? err.message : 'Could not switch camera lens.';
      logActivityEvent('warning', 'Camera flip unavailable', msg);
      pushNotice({
        title: 'Could not flip camera',
        detail: 'Only one camera may be available on this device.',
        severity: 'warning',
      });
    } finally {
      if (visionTransitionSourceRef.current === 'camera') {
        visionTransitionSourceRef.current = null;
      }
    }
  }, [clearWatchUiState, logActivityEvent, pushNotice, refreshCameraAvailability]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  const syncLiveSystemInstruction = useCallback((instruction: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && callActiveRef.current) {
      ws.send(
        JSON.stringify({
          type: 'update_system_instruction',
          systemInstruction: instruction,
          timeZone: resolveClientTimeZone(),
        })
      );
    }
  }, []);

  useEffect(() => {
    return () => {
      teardownCall(true, false, false, null);
    };
  }, [teardownCall]);

  // Derive unambiguous live CallPhase for Persona Card & Header
  // Strictly driven by real-time audio RMS threshold crossings and server stall timers so Speaking never freezes
  let callPhase: CallPhase = 'idle';
  if (status === 'connecting') {
    callPhase = isLoadingMemory ? 'loading_memory' : 'connecting';
  } else if (status === 'rolling_over') {
    callPhase = 'rolling_over';
  } else if (status === 'reconnecting') {
    callPhase = 'reconnecting';
  } else if (status === 'connected') {
    if (isLoadingMemory) {
      callPhase = 'loading_memory';
    } else if (isModelAudible) {
      callPhase = 'speaking';
    } else if (isModelReasoning) {
      callPhase = 'thinking';
    } else if (waitingOnGoogleSec !== null) {
      callPhase = 'waiting_on_google';
    } else if (isSearchingWeb) {
      callPhase = 'searching';
    } else if (isThinking) {
      callPhase = 'thinking';
    } else if (isModelSpeaking) {
      callPhase = 'speaking';
    } else {
      callPhase = 'listening';
    }
  }

  return {
    status,
    callPhase,
    activeLiveModel,
    activeThinkingLevel,
    isModelReasoning,
    sessionThoughtsTokens,
    isCallActive: status !== 'idle',
    isMuted,
    isPttHolding,
    isModelSpeaking,
    isWatchingScreen: watchSource === 'screen',
    isWatchingCamera: watchSource === 'camera',
    watchSource,
    watchStream,
    watchTrackLabel,
    cameraFacingMode,
    hasMultipleCameras,
    lastSentFrame,
    skippedVisionFrames,
    inputAnalyser,
    outputAnalyser,
    isWakeLockActive,
    hasResumptionHandle,
    activeMicName,
    activeMicCapture,
    noMicSignalWarning,
    micHealth,
    isReconnectingMic,
    loadingMemoryLines,
    thinkingElapsedSec,
    waitingOnGoogleSec,
    lastResponseLatencyMs,
    lastServerPacketAgoSec,
    lastServerPacketTone,
    tokenCount,
    recentlyCompressed,
    liveContextState,
    compressionStats,
    lastArcRefresh,
    goAwaySecondsLeft,
    watchNextFrameSeconds,
    visionCadenceSec,
    setVisionCadenceSec,
    visionCropRect,
    setVisionCropRect,
    activityEvents,
    errorMessage,
    startCall,
    endCall,
    reconnectCall,
    reconnectMic,
    getActiveMicTrack,
    setMuted,
    toggleMute,
    setPttHolding,
    sendTextMessage,
    injectContextTurn,
    queueSilentContextRefresh,
    cancelPendingSilentContextRefresh,
    recordArcRefreshSkip,
    sendImageFrame,
    snapScreen,
    toggleWatchScreen,
    switchWatchScreen,
    toggleWatchCamera,
    flipWatchCamera,
    stopScreenWatch,
    clearError,
    clearActivityEvents,
    logActivityEvent,
    syncLiveSystemInstruction,
    setVoiceFxImmediate,
  };
}
