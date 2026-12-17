import { useCallback, useEffect, useRef, useState } from 'react';
import {
  playCallEndedChime,
  playCallJoinedChime,
  playMuteChime,
} from '../audio/callChimes';
import { VoiceAudioEngine } from '../audio/voiceAudioEngine';
import { normalizeLiveModelId } from '../constants/defaultPrompt';
import type { LiveModelId } from '../constants/defaultPrompt';
import {
  appendActivityEvent,
  formatShortHandle,
} from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind } from '../utils/activityLog';
import { formatShortMicName } from '../utils/audioDevices';
import {
  appendCallMemoryDivider,
  appendCaptionDelta,
  appendUserImageCaption,
  appendUserTextCaption,
  extractSpokenCaptions,
  finalizeModelCaption,
  isDividerEntry,
  markLatestModelCaptionGrounded,
  setInterimUserCaption,
} from '../utils/captions';
import type { CaptionEntry, SpokenCaptionLine } from '../utils/captions';
import {
  captureSingleScreenFrame,
  ScreenWatchController,
  WATCH_SCREEN_INTERVAL_MS,
} from '../utils/imageFrame';
import type {
  CameraFacingMode,
  TransmittedVisionFrame,
  VisionWatchSource,
} from '../utils/imageFrame';
import type { Persona } from '../utils/personaStorage';
import {
  clampScreenAudioVolume,
  DEFAULT_SCREEN_AUDIO_VOLUME,
  deriveScreenAudioStatus,
  shouldFlushAudioStreamEnd,
} from '../utils/screenAudio';
import type {
  AudioCaptureTransmissionState,
  ScreenAudioStatus,
} from '../utils/screenAudio';
import {
  detectTokenCompressionDrop,
  evaluateLastServerPacketState,
  evaluateWaitingOnGoogleState,
  formatCompactTokenCount,
  formatPlainEnglishError,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
} from '../utils/telemetry';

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
    | 'error';
  status?:
    | 'connecting'
    | 'loading_memory'
    | 'connected'
    | 'reconnecting'
    | 'rolling_over'
    | 'disconnected';
  data?: string;
  text?: string;
  finished?: boolean;
  handle?: string | null;
  resumable?: boolean;
  seededLines?: number;
  reseeded?: boolean;
  resumed?: boolean;
  keySource?: 'custom' | 'env';
  model?: string;
  timeLeftMs?: number;
  code?: number | null;
  reason?: string;
  willReconnect?: boolean;
  fallbackFresh?: boolean;
  totalTokenCount?: number;
  queries?: string[];
  message?: string;
  fatal?: boolean;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

export interface UseLiveVoiceCallParams {
  activePersona: Persona;
  composedSystemInstruction?: string;
  /** Optional fresh resolver invoked at Start Call / reconnect so local date & time are never stale. */
  resolveSystemInstruction?: () => string;
  customApiKey: string;
  liveModel: LiveModelId;
  micDeviceId: string;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  aiVolume: number;
  includeScreenAudio?: boolean;
  screenAudioVolume?: number;
  onUpdatePersonaCaptions: (
    personaId: string,
    updater: (prev: CaptionEntry[]) => CaptionEntry[]
  ) => void;
  onUpdatePersonaHandle: (personaId: string, handle: string | null) => void;
  onNotice?: (notice: CallNotice) => void;
}

export interface UseLiveVoiceCallResult {
  status: CallStatus;
  callPhase: CallPhase;
  activeLiveModel: LiveModelId;
  isCallActive: boolean;
  isMuted: boolean;
  isPttHolding: boolean;
  isModelSpeaking: boolean;
  isWatchingScreen: boolean;
  isWatchingCamera: boolean;
  watchSource: VisionWatchSource | null;
  watchStream: MediaStream | null;
  watchTrackLabel: string;
  screenAudioStatus: ScreenAudioStatus;
  isScreenAudioMuted: boolean;
  cameraFacingMode: CameraFacingMode;
  lastSentFrame: TransmittedVisionFrame | null;
  inputAnalyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  isWakeLockActive: boolean;
  hasResumptionHandle: boolean;
  userLevel: number;
  userClipping: boolean;
  modelLevel: number;
  activeMicName: string;
  noMicSignalWarning: boolean;
  durationSeconds: number;
  loadingMemoryLines: number;
  thinkingElapsedSec: number;
  waitingOnGoogleSec: number | null;
  lastResponseLatencyMs: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
  tokenCount: number | null;
  recentlyCompressed: boolean;
  goAwaySecondsLeft: number | null;
  watchNextFrameSeconds: number | null;
  activityEvents: ActivityEvent[];
  errorMessage: string | null;
  startCall: () => Promise<void>;
  endCall: () => void;
  reconnectCall: () => void;
  toggleMute: () => void;
  setPttHolding: (holding: boolean) => void;
  sendTextMessage: (text: string) => boolean;
  sendImageFrame: (
    base64Jpeg: string,
    options?: { thumbnailDataUrl?: string; captionLabel?: string; dimensionsLabel?: string }
  ) => boolean;
  snapScreen: () => Promise<boolean>;
  toggleWatchScreen: () => Promise<void>;
  switchWatchScreen: (overrideIncludeAudio?: boolean) => Promise<void>;
  toggleScreenAudioMute: () => void;
  toggleWatchCamera: () => Promise<void>;
  flipWatchCamera: () => Promise<void>;
  stopScreenWatch: () => void;
  clearError: () => void;
  clearActivityEvents: () => void;
  logActivityEvent: (kind: ActivityEventKind, message: string, detail?: string) => void;
  syncLiveSystemInstruction: (instruction: string) => void;
}

const MANUAL_RECONNECT_WAIT_MS = 1500;
const NO_MIC_SIGNAL_DELAY_MS = 5000;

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
  googleSearchEnabled,
  pushToTalkEnabled,
  callChimesEnabled,
  aiVolume,
  includeScreenAudio = false,
  screenAudioVolume = DEFAULT_SCREEN_AUDIO_VOLUME,
  onUpdatePersonaCaptions,
  onUpdatePersonaHandle,
  onNotice,
}: UseLiveVoiceCallParams): UseLiveVoiceCallResult {
  const [status, setStatus] = useState<CallStatus>('idle');
  const [activeLiveModel, setActiveLiveModel] = useState<LiveModelId>(liveModel);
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
  const [hasScreenAudioTrack, setHasScreenAudioTrack] = useState(false);
  const [isScreenAudioMuted, setIsScreenAudioMuted] = useState(false);
  const [screenAudioRequested, setScreenAudioRequested] = useState(false);
  const [cameraFacingMode, setCameraFacingMode] = useState<CameraFacingMode>('user');
  const [lastSentFrame, setLastSentFrame] = useState<TransmittedVisionFrame | null>(null);
  const [inputAnalyser, setInputAnalyser] = useState<AnalyserNode | null>(null);
  const [outputAnalyser, setOutputAnalyser] = useState<AnalyserNode | null>(null);
  const [isWakeLockActive, setIsWakeLockActive] = useState(false);
  const [hasResumptionHandle, setHasResumptionHandle] = useState(
    Boolean(activePersona.resumptionHandle)
  );
  const [userLevel, setUserLevel] = useState(0);
  const [userClipping, setUserClipping] = useState(false);
  const [modelLevel, setModelLevel] = useState(0);
  const [activeMicName, setActiveMicName] = useState('Default Mic');
  const [noMicSignalWarning, setNoMicSignalWarning] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [tokenCount, setTokenCount] = useState<number | null>(null);
  const [recentlyCompressed, setRecentlyCompressed] = useState(false);
  const [goAwaySecondsLeft, setGoAwaySecondsLeft] = useState<number | null>(null);
  const [watchNextFrameSeconds, setWatchNextFrameSeconds] = useState<number | null>(null);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activePersonaRef = useRef<Persona>(activePersona);
  activePersonaRef.current = activePersona;

  const composedSystemInstructionRef = useRef<string | undefined>(composedSystemInstruction);
  composedSystemInstructionRef.current = composedSystemInstruction;

  const resolveSystemInstructionRef = useRef<(() => string) | undefined>(resolveSystemInstruction);
  resolveSystemInstructionRef.current = resolveSystemInstruction;

  const customApiKeyRef = useRef(customApiKey);
  customApiKeyRef.current = customApiKey;

  const liveModelRef = useRef<LiveModelId>(liveModel);
  liveModelRef.current = liveModel;

  const micDeviceIdRef = useRef(micDeviceId);
  micDeviceIdRef.current = micDeviceId;

  const googleSearchEnabledRef = useRef(googleSearchEnabled);
  googleSearchEnabledRef.current = googleSearchEnabled;

  const pushToTalkEnabledRef = useRef(pushToTalkEnabled);
  pushToTalkEnabledRef.current = pushToTalkEnabled;

  const callChimesEnabledRef = useRef(callChimesEnabled);
  callChimesEnabledRef.current = callChimesEnabled;

  const aiVolumeRef = useRef(aiVolume);
  aiVolumeRef.current = aiVolume;

  const includeScreenAudioRef = useRef(Boolean(includeScreenAudio));
  includeScreenAudioRef.current = Boolean(includeScreenAudio);

  const screenAudioVolumeRef = useRef(
    clampScreenAudioVolume(screenAudioVolume, DEFAULT_SCREEN_AUDIO_VOLUME)
  );
  const hasScreenAudioTrackRef = useRef(false);
  const isScreenAudioMutedRef = useRef(false);
  const screenAudioRequestedRef = useRef(false);

  const onUpdateCaptionsRef = useRef(onUpdatePersonaCaptions);
  onUpdateCaptionsRef.current = onUpdatePersonaCaptions;

  const onUpdateHandleRef = useRef(onUpdatePersonaHandle);
  onUpdateHandleRef.current = onUpdatePersonaHandle;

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
  const callPersonaIdRef = useRef<string | null>(null);
  const userEndedRef = useRef(false);
  const isMutedRef = useRef(pushToTalkEnabled);
  const isPttHoldingRef = useRef(false);
  const resumptionHandleRef = useRef<string | null>(activePersona.resumptionHandle);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsReconnectAttemptsRef = useRef(0);
  const durationTimerRef = useRef<number | null>(null);
  const compressedTimerRef = useRef<number | null>(null);
  const thinkingTimerRef = useRef<number | null>(null);
  const speechEndDebounceRef = useRef<number | null>(null);
  const thinkingStartedAtRef = useRef<number | null>(null);
  const goAwayTimerRef = useRef<number | null>(null);
  const goAwayDeadlineRef = useRef<number | null>(null);
  const watchCountdownTimerRef = useRef<number | null>(null);
  const watchNextFrameAtRef = useRef<number | null>(null);
  const frameSeqRef = useRef(0);
  const cameraFacingModeRef = useRef<CameraFacingMode>('user');
  const noMicSignalTimerRef = useRef<number | null>(null);
  const hasSeenMicSignalRef = useRef(false);
  const hasActiveUserTurnTranscriptRef = useRef(false);
  const lastTokenCountRef = useRef<number | null>(null);
  const pendingGroundedRef = useRef(false);

  // Real-time lag / TTFA / server packet tracking refs
  const modelLevelRef = useRef(0);
  const isSearchingWebRef = useRef(false);
  const modelTurnOpenRef = useRef(false);
  const modelTurnOpenedAtRef = useRef<number | null>(null);
  const lastModelAudibleAtRef = useRef<number | null>(null);
  const pendingReplySinceRef = useRef<number | null>(null);
  const turnRequestStartedAtRef = useRef<number | null>(null);
  const hasMeasuredAudioForCurrentTurnRef = useRef(false);
  const userWasSpeakingLocallyRef = useRef(false);
  const lastLocalSpeechAtRef = useRef<number | null>(null);
  const localSpeechStopTimerRef = useRef<number | null>(null);
  const lastServerPacketAtRef = useRef<number | null>(null);
  const telemetryTickTimerRef = useRef<number | null>(null);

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

  // Keep activeLiveModel synced with Settings when idle
  useEffect(() => {
    if (!callActiveRef.current) {
      setActiveLiveModel(liveModel);
    }
  }, [liveModel]);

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
        setLastResponseLatencyMs(elapsedMs);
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

  const resetWatchCountdown = useCallback(() => {
    const nextAt = Date.now() + WATCH_SCREEN_INTERVAL_MS;
    watchNextFrameAtRef.current = nextAt;
    setWatchNextFrameSeconds(Math.ceil(WATCH_SCREEN_INTERVAL_MS / 1000));
    if (watchCountdownTimerRef.current === null) {
      watchCountdownTimerRef.current = window.setInterval(() => {
        if (watchNextFrameAtRef.current === null) return;
        const remaining = Math.max(1, Math.ceil((watchNextFrameAtRef.current - Date.now()) / 1000));
        setWatchNextFrameSeconds(remaining);
      }, 500);
    }
  }, []);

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

  // Apply Screen Audio volume immediately to live mixer GainNode (and flush if zeroed while mic muted)
  useEffect(() => {
    const nextVol = clampScreenAudioVolume(screenAudioVolume, DEFAULT_SCREEN_AUDIO_VOLUME);
    const prevState: AudioCaptureTransmissionState = {
      isMicMuted: isMutedRef.current,
      hasScreenAudioTrack: hasScreenAudioTrackRef.current,
      isScreenAudioMuted: isScreenAudioMutedRef.current,
      screenAudioVolume: screenAudioVolumeRef.current,
    };
    screenAudioVolumeRef.current = nextVol;
    audioEngineRef.current?.setScreenAudioVolume(nextVol);
    const nextState: AudioCaptureTransmissionState = {
      ...prevState,
      screenAudioVolume: nextVol,
    };
    if (
      callActiveRef.current &&
      statusRef.current === 'connected' &&
      shouldFlushAudioStreamEnd(prevState, nextState)
    ) {
      sendAudioStreamEnd();
      startThinkingTimer();
      logActivityEvent('info', 'Screen audio volume set to 0% while mic muted — flushed audio turn');
    }
  }, [logActivityEvent, screenAudioVolume, sendAudioStreamEnd, startThinkingTimer]);

  // When Push-to-Talk is enabled, keep mic muted until Space is held
  useEffect(() => {
    if (pushToTalkEnabled) {
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);
      isMutedRef.current = true;
      setIsMuted(true);
      audioEngineRef.current?.setMuted(true);
      clearNoMicSignalTimer();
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

  const detachScreenAudioAndResetState = useCallback(
    (options?: { flushIfAllSilent?: boolean; reason?: string; preserveRequested?: boolean }) => {
      const prevState: AudioCaptureTransmissionState = {
        isMicMuted: isMutedRef.current,
        hasScreenAudioTrack: hasScreenAudioTrackRef.current,
        isScreenAudioMuted: isScreenAudioMutedRef.current,
        screenAudioVolume: screenAudioVolumeRef.current,
      };
      audioEngineRef.current?.detachScreenAudio();
      hasScreenAudioTrackRef.current = false;
      setHasScreenAudioTrack(false);
      isScreenAudioMutedRef.current = false;
      setIsScreenAudioMuted(false);
      audioEngineRef.current?.setScreenAudioMuted(false);
      if (!options?.preserveRequested) {
        screenAudioRequestedRef.current = false;
        setScreenAudioRequested(false);
      }
      if (options?.flushIfAllSilent && callActiveRef.current && statusRef.current === 'connected') {
        const nextState: AudioCaptureTransmissionState = {
          ...prevState,
          hasScreenAudioTrack: false,
          isScreenAudioMuted: false,
        };
        if (shouldFlushAudioStreamEnd(prevState, nextState)) {
          sendAudioStreamEnd();
          startThinkingTimer();
          logActivityEvent(
            'info',
            options.reason || 'Screen audio ended while mic muted — flushed audio turn'
          );
        }
      }
    },
    [logActivityEvent, sendAudioStreamEnd, startThinkingTimer]
  );

  const syncCapturedScreenAudio = useCallback(
    (controller: ScreenWatchController, requestedAudio: boolean) => {
      const prevState: AudioCaptureTransmissionState = {
        isMicMuted: isMutedRef.current,
        hasScreenAudioTrack: hasScreenAudioTrackRef.current,
        isScreenAudioMuted: isScreenAudioMutedRef.current,
        screenAudioVolume: screenAudioVolumeRef.current,
      };

      const audioTrack = controller.getAudioTrack();
      screenAudioRequestedRef.current = requestedAudio;
      setScreenAudioRequested(requestedAudio);

      if (audioTrack && audioEngineRef.current?.attachScreenAudioTrack(audioTrack)) {
        hasScreenAudioTrackRef.current = true;
        setHasScreenAudioTrack(true);
        isScreenAudioMutedRef.current = false;
        setIsScreenAudioMuted(false);
        audioEngineRef.current.setScreenAudioMuted(false);
        audioEngineRef.current.setScreenAudioVolume(screenAudioVolumeRef.current);
        logActivityEvent(
          'vision',
          'Screen Watch audio mixing active',
          `Volume ${Math.round(screenAudioVolumeRef.current * 100)}% (restrictOwnAudio enabled)`
        );
        return;
      }

      audioEngineRef.current?.detachScreenAudio();
      hasScreenAudioTrackRef.current = false;
      setHasScreenAudioTrack(false);
      isScreenAudioMutedRef.current = false;
      setIsScreenAudioMuted(false);
      audioEngineRef.current?.setScreenAudioMuted(false);

      if (requestedAudio) {
        logActivityEvent(
          'vision',
          'Screen Watch started (Video only — no audio shared)',
          'Check "Share audio" in Chrome’s screen picker to mix tab/system audio.'
        );
        pushNotice({
          title: 'Video only — no audio shared',
          detail:
            'No audio track was shared. Click Switch and check "Share audio" in Chrome’s picker to mix tab or system audio.',
          severity: 'info',
        });
      }

      const nextState: AudioCaptureTransmissionState = {
        ...prevState,
        hasScreenAudioTrack: false,
        isScreenAudioMuted: false,
      };
      if (
        callActiveRef.current &&
        statusRef.current === 'connected' &&
        shouldFlushAudioStreamEnd(prevState, nextState)
      ) {
        sendAudioStreamEnd();
        startThinkingTimer();
        logActivityEvent('info', 'Switched to video-only share while mic muted — flushed audio turn');
      }
    },
    [logActivityEvent, pushNotice, sendAudioStreamEnd, startThinkingTimer]
  );

  const clearWatchUiState = useCallback(() => {
    detachScreenAudioAndResetState({
      flushIfAllSilent: true,
      reason: 'Screen share ended while mic muted — flushed audio turn',
    });
    setWatchSource(null);
    setWatchStream(null);
    setWatchTrackLabel('');
    setLastSentFrame(null);
    stopWatchCountdown();
  }, [detachScreenAudioAndResetState, stopWatchCountdown]);

  const stopScreenWatch = useCallback(() => {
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
    (notifyServer: boolean, playEndChime = false) => {
      const wasActive = callActiveRef.current;
      userEndedRef.current = true;
      callActiveRef.current = false;
      callPersonaIdRef.current = null;
      wsReconnectAttemptsRef.current = 0;
      hasPlayedJoinChimeRef.current = false;
      pendingGroundedRef.current = false;
      hasActiveUserTurnTranscriptRef.current = false;
      hasSeenMicSignalRef.current = false;
      lastTokenCountRef.current = null;
      modelLevelRef.current = 0;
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
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);

      stopScreenWatch();
      releaseWakeLock();
      stopTimers();
      closeCurrentWebSocketCleanly(notifyServer, 'User ended call');

      if (audioEngineRef.current) {
        audioEngineRef.current.stop();
        audioEngineRef.current = null;
      }
      setInputAnalyser(null);
      setOutputAnalyser(null);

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
      setWaitingOnGoogleSec(null);
      setLastServerPacketAgoSec(null);
      setLastServerPacketTone('dim');
      setUserLevel(0);
      setUserClipping(false);
      setModelLevel(0);
      setTokenCount(null);
      setRecentlyCompressed(false);
      setLastResponseLatencyMs(null);
    },
    [closeCurrentWebSocketCleanly, logActivityEvent, releaseWakeLock, stopScreenWatch, stopTimers]
  );

  // Sync ref and cleanly end any active call whenever the active persona changes
  const prevPersonaIdRef = useRef<string>(activePersona.id);
  useEffect(() => {
    if (prevPersonaIdRef.current !== activePersona.id) {
      prevPersonaIdRef.current = activePersona.id;
      if (callActiveRef.current) {
        teardownCall(true, false);
      }
      setErrorMessage(null);
      resumptionHandleRef.current = activePersona.resumptionHandle;
      setHasResumptionHandle(Boolean(activePersona.resumptionHandle));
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

      ws.onopen = () => {
        if (userEndedRef.current || wsRef.current !== ws) {
          ws.close();
          return;
        }
        wsReconnectAttemptsRef.current = 0;
        const persona = activePersonaRef.current;

        const isReconnect = options.mode === 'reconnect';
        const isResumeCall = options.mode === 'resume_call';
        const seedCaptions =
          options.seedCaptions ??
          (isReconnect ? extractSpokenCaptions(persona.captions, 20) : undefined);

        const selectedModel = liveModelRef.current;
        setActiveLiveModel(selectedModel);

        logActivityEvent(
          'connection',
          isReconnect
            ? `Reconnecting to ${persona.name} (${persona.voiceName} · ${selectedModel})`
            : `WebSocket open — connecting to ${persona.name} (${persona.voiceName} · ${selectedModel})`,
          customApiKeyRef.current.trim() ? 'Using Custom API Key' : 'Using Default API Key'
        );

        ws.send(
          JSON.stringify({
            type: 'start',
            customApiKey: customApiKeyRef.current,
            liveModel: selectedModel,
            voiceName: persona.voiceName,
            systemInstruction:
              resolveSystemInstructionRef.current?.() ??
              composedSystemInstructionRef.current ??
              persona.systemInstruction,
            googleSearchEnabled: googleSearchEnabledRef.current,
            resumeHandle: isReconnect ? resumptionHandleRef.current : null,
            seedCaptions: seedCaptions && seedCaptions.length > 0 ? seedCaptions : undefined,
            seedMode: isResumeCall ? 'resume_call' : 'reconnect',
            seedMaxLines: isResumeCall ? 30 : 20,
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
              logActivityEvent('memory', `Loading memory (${count} lines)...`);
            } else if (msg.status === 'connected') {
              const connectedModel = msg.model
                ? normalizeLiveModelId(msg.model)
                : liveModelRef.current;
              setActiveLiveModel(connectedModel);
              setStatus('connected');
              setIsLoadingMemory(false);
              setLoadingMemoryLines(0);
              setErrorMessage(null);
              stopGoAwayCountdown();
              armNoMicSignalCheck();

              if (typeof msg.seededLines === 'number' && msg.seededLines > 0) {
                logActivityEvent(
                  'memory',
                  `Seeded ${msg.seededLines} lines of past chat memory`,
                  'turnComplete: false'
                );
              }
              logActivityEvent(
                'connection',
                msg.resumed
                  ? `Session resumed seamlessly via handle (${connectedModel})`
                  : `Connected to Gemini Live (${connectedModel})`,
                msg.keySource === 'custom' ? 'Key: Custom API Key' : 'Key: Default Key'
              );

              if (!hasPlayedJoinChimeRef.current) {
                hasPlayedJoinChimeRef.current = true;
                if (callChimesEnabledRef.current) {
                  playCallJoinedChime();
                }
              }
            } else if (msg.status === 'rolling_over') {
              setStatus('rolling_over');
              setIsLoadingMemory(false);
              modelTurnOpenRef.current = false;
              modelTurnOpenedAtRef.current = null;
              pendingReplySinceRef.current = null;
              setWaitingOnGoogleSec(null);
              stopThinkingTimer(false);
              isSearchingWebRef.current = false;
              setIsSearchingWeb(false);
            } else if (msg.status === 'reconnecting') {
              setStatus('reconnecting');
              setIsLoadingMemory(false);
              modelTurnOpenRef.current = false;
              modelTurnOpenedAtRef.current = null;
              pendingReplySinceRef.current = null;
              setWaitingOnGoogleSec(null);
              stopThinkingTimer(false);
              isSearchingWebRef.current = false;
              setIsSearchingWeb(false);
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
              `Upstream WebSocket closed (${codeLabel})${willReconnect ? ' — reconnecting' : ''}`,
              reason || (msg.fallbackFresh ? 'Resumption rejected — falling back to fresh session with memory' : undefined)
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
          case 'usage': {
            if (typeof msg.totalTokenCount === 'number' && Number.isFinite(msg.totalTokenCount)) {
              const prev = lastTokenCountRef.current;
              const next = msg.totalTokenCount;
              if (detectTokenCompressionDrop(prev, next)) {
                setRecentlyCompressed(true);
                logActivityEvent(
                  'compression',
                  `Context compressed: ${formatCompactTokenCount(prev ?? 0)} → ${formatCompactTokenCount(next)} tokens`,
                  'Sliding window compression (14k trigger → 8k target)'
                );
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
            // Measure genuine Time-to-First-Audio on the very first modelTurn audio chunk
            stopThinkingTimer(true);
            pendingReplySinceRef.current = null;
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
            if (!modelTurnOpenRef.current) {
              modelTurnOpenRef.current = true;
              modelTurnOpenedAtRef.current = Date.now();
            }
            break;
          }
          case 'interrupted': {
            pendingGroundedRef.current = false;
            isSearchingWebRef.current = false;
            setIsSearchingWeb(false);
            modelTurnOpenRef.current = false;
            modelTurnOpenedAtRef.current = null;
            pendingReplySinceRef.current = null;
            hasMeasuredAudioForCurrentTurnRef.current = false;
            setWaitingOnGoogleSec(null);
            stopThinkingTimer(false);
            audioEngineRef.current?.interruptPlayback();
            onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
              finalizeModelCaption(prev, true)
            );
            break;
          }
          case 'turn_complete': {
            const wasGrounded = pendingGroundedRef.current;
            pendingGroundedRef.current = false;
            isSearchingWebRef.current = false;
            setIsSearchingWeb(false);
            modelTurnOpenRef.current = false;
            modelTurnOpenedAtRef.current = null;
            pendingReplySinceRef.current = null;
            turnRequestStartedAtRef.current = null;
            hasMeasuredAudioForCurrentTurnRef.current = false;
            setWaitingOnGoogleSec(null);
            stopThinkingTimer(false);
            onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
              const finalized = finalizeModelCaption(prev, false);
              return wasGrounded ? markLatestModelCaptionGrounded(finalized) : finalized;
            });
            break;
          }
          case 'interim_input_transcript': {
            if (msg.text) {
              pendingGroundedRef.current = false;
              hasActiveUserTurnTranscriptRef.current = true;
              markUserTurnRequested({ startVisualThinking: false });
              onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
                setInterimUserCaption(prev, msg.text!)
              );
            }
            break;
          }
          case 'input_transcript': {
            pendingGroundedRef.current = false;
            hasActiveUserTurnTranscriptRef.current = !msg.finished;
            markUserTurnRequested({ startVisualThinking: Boolean(msg.finished) });
            onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
              appendCaptionDelta(prev, 'user', msg.text ?? '', Boolean(msg.finished))
            );
            if (!msg.finished) {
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
              return shouldMarkGrounded ? markLatestModelCaptionGrounded(updated) : updated;
            });
            break;
          }
          case 'error': {
            const rawErr = msg.message || 'Connection to Gemini Live failed.';
            const friendly = formatPlainEnglishError(rawErr, {
              code: typeof msg.code === 'number' ? msg.code : undefined,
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
              teardownCall(false, false);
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
        wsReconnectAttemptsRef.current += 1;

        const code = closeEvent?.code;
        const reason = closeEvent?.reason || '';

        if (wsReconnectAttemptsRef.current > 8) {
          const msg = 'Connection dropped and could not be restored. Try starting the call again.';
          setErrorMessage(msg);
          logActivityEvent('error', `Client WebSocket closed (code ${code}) — max retries reached`, reason);
          pushNotice({
            title: msg,
            detail: reason || `Last close code: ${code}`,
            severity: 'error',
            action: 'reconnect',
          });
          teardownCall(false, false);
          return;
        }

        setStatus('reconnecting');
        stopThinkingTimer(false);
        setIsSearchingWeb(false);
        logActivityEvent(
          'warning',
          `Bridge socket dropped (code ${code}) — retrying (${wsReconnectAttemptsRef.current}/8)`,
          reason || undefined
        );
        const friendly = formatPlainEnglishError(reason, { code, willReconnect: true });
        pushNotice({
          title: friendly.title,
          detail: friendly.detail,
          severity: 'warning',
        });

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
        : 'Opening fresh session with last 20 lines'
    );

    // Cleanly close current WebSocket, wait 1.5s, then reconnect using latest handle
    // (with automatic fresh-session + last-20-captions fallback if resumption is rejected).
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
        seedCaptions: extractSpokenCaptions(activePersonaRef.current.captions, 20),
        expectReplyIfUserLast,
      });
    }, MANUAL_RECONNECT_WAIT_MS);
  }, [closeCurrentWebSocketCleanly, logActivityEvent, openWebSocket, stopThinkingTimer]);

  const startCall = useCallback(async () => {
    if (callActiveRef.current) return;

    const persona = activePersonaRef.current;
    setErrorMessage(null);
    setStatus('connecting');
    setIsLoadingMemory(false);
    setLoadingMemoryLines(0);
    setIsSearchingWeb(false);
    setDurationSeconds(0);
    setTokenCount(null);
    setRecentlyCompressed(false);
    setLastResponseLatencyMs(null);
    setWaitingOnGoogleSec(null);
    setLastServerPacketAgoSec(null);
    setLastServerPacketTone('dim');
    setNoMicSignalWarning(false);
    hasSeenMicSignalRef.current = false;
    hasActiveUserTurnTranscriptRef.current = false;
    lastTokenCountRef.current = null;
    pendingGroundedRef.current = false;
    modelLevelRef.current = 0;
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
        setUserLevel(level);
        setUserClipping(isClipping);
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
        setModelLevel(level);
        if (level > MODEL_AUDIBLE_THRESHOLD) {
          lastModelAudibleAtRef.current = Date.now();
          setWaitingOnGoogleSec(null);
        }
      },
      onModelSpeakingChange: (speaking) => {
        setIsModelSpeaking(speaking);
        if (speaking) {
          isSearchingWebRef.current = false;
          setIsSearchingWeb(false);
        }
      },
    });
    engine.setOutputVolume(aiVolumeRef.current);
    engine.setMuted(isMutedRef.current);
    engine.setScreenAudioVolume(screenAudioVolumeRef.current);
    engine.setScreenAudioMuted(false);
    audioEngineRef.current = engine;

    try {
      const { micLabel } = await engine.start(micDeviceIdRef.current);
      const shortMic = formatShortMicName(micLabel);
      setActiveMicName(shortMic);
      logActivityEvent('info', `Microphone active: ${shortMic}`);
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
      teardownCall(false, false);
      return;
    }

    if (userEndedRef.current) {
      engine.stop();
      return;
    }

    setInputAnalyser(engine.getInputAnalyser());
    setOutputAnalyser(engine.getOutputAnalyser());

    void requestWakeLock();

    durationTimerRef.current = window.setInterval(() => {
      setDurationSeconds((sec) => sec + 1);
    }, 1000);

    // Live 250ms telemetry ticker for "Waiting on Google... (Xs)" & "Last server packet: Xs ago"
    telemetryTickTimerRef.current = window.setInterval(() => {
      if (!callActiveRef.current) return;
      const nowMs = Date.now();
      const isConnected = statusRef.current === 'connected';
      const isModelAudible = modelLevelRef.current > MODEL_AUDIBLE_THRESHOLD;

      const waitState = evaluateWaitingOnGoogleState({
        nowMs,
        isConnected,
        isModelAudible,
        modelTurnOpen: modelTurnOpenRef.current,
        lastModelAudibleAtMs: lastModelAudibleAtRef.current,
        modelTurnOpenedAtMs: modelTurnOpenedAtRef.current,
        pendingReplySinceMs: pendingReplySinceRef.current,
      });
      setWaitingOnGoogleSec(waitState.isWaiting ? waitState.waitSeconds : null);

      const isTurnOpen =
        modelTurnOpenRef.current ||
        pendingReplySinceRef.current !== null ||
        isSearchingWebRef.current;
      const packetState = evaluateLastServerPacketState(
        lastServerPacketAtRef.current,
        nowMs,
        isTurnOpen
      );
      setLastServerPacketAgoSec(packetState.secondsAgo);
      setLastServerPacketTone(packetState.tone);
    }, 250);

    // Resume Memory on Start Call: if this persona already has saved captions,
    // insert a subtle divider and silently seed the new session with the last 30 lines
    // via sendClientContent (turnComplete: false) so the AI remembers without auto-speaking.
    const existingSpokenHistory = extractSpokenCaptions(activePersonaRef.current.captions, 30);
    if (existingSpokenHistory.length > 0) {
      setLoadingMemoryLines(existingSpokenHistory.length);
      onUpdateCaptionsRef.current(persona.id, (prev) => appendCallMemoryDivider(prev));
      openWebSocket({
        mode: 'resume_call',
        seedCaptions: existingSpokenHistory,
        expectReplyIfUserLast: false,
      });
    } else {
      resumptionHandleRef.current = null;
      setHasResumptionHandle(false);
      openWebSocket({ mode: 'fresh' });
    }
  }, [clearNoMicSignalTimer, logActivityEvent, markUserTurnRequested, openWebSocket, pushNotice, requestWakeLock, teardownCall]);

  const endCall = useCallback(() => {
    teardownCall(true, true);
  }, [teardownCall]);

  const toggleMute = useCallback(() => {
    const prevMuted = isMutedRef.current;
    const next = !prevMuted;
    const prevState: AudioCaptureTransmissionState = {
      isMicMuted: prevMuted,
      hasScreenAudioTrack: hasScreenAudioTrackRef.current,
      isScreenAudioMuted: isScreenAudioMutedRef.current,
      screenAudioVolume: screenAudioVolumeRef.current,
    };
    const nextState: AudioCaptureTransmissionState = {
      ...prevState,
      isMicMuted: next,
    };

    isMutedRef.current = next;
    setIsMuted(next);
    audioEngineRef.current?.setMuted(next);

    if (callChimesEnabledRef.current) {
      playMuteChime(next);
    }

    if (next) {
      clearNoMicSignalTimer();
      // Flush on Mute: send audioStreamEnd: true ONLY when both mic & active screen audio become silent
      if (callActiveRef.current && statusRef.current === 'connected') {
        if (shouldFlushAudioStreamEnd(prevState, nextState)) {
          sendAudioStreamEnd();
          startThinkingTimer();
          logActivityEvent('info', 'Mic muted — flushed audio turn');
        } else {
          logActivityEvent('info', 'Mic muted (screen audio still live)');
        }
      }
    } else if (callActiveRef.current && statusRef.current === 'connected') {
      armNoMicSignalCheck();
    }
  }, [armNoMicSignalCheck, clearNoMicSignalTimer, logActivityEvent, sendAudioStreamEnd, startThinkingTimer]);

  const setPttHolding = useCallback(
    (holding: boolean) => {
      if (!pushToTalkEnabledRef.current || !callActiveRef.current) return;
      if (isPttHoldingRef.current === holding) return;

      const prevState: AudioCaptureTransmissionState = {
        isMicMuted: isMutedRef.current,
        hasScreenAudioTrack: hasScreenAudioTrackRef.current,
        isScreenAudioMuted: isScreenAudioMutedRef.current,
        screenAudioVolume: screenAudioVolumeRef.current,
      };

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
        // Releasing Space flushes buffered audio only when no active screen audio keeps the stream live
        const nextState: AudioCaptureTransmissionState = {
          ...prevState,
          isMicMuted: nextMuted,
        };
        if (statusRef.current === 'connected' && shouldFlushAudioStreamEnd(prevState, nextState)) {
          sendAudioStreamEnd();
          startThinkingTimer();
        }
      }
    },
    [armNoMicSignalCheck, clearNoMicSignalTimer, sendAudioStreamEnd, startThinkingTimer]
  );

  const toggleScreenAudioMute = useCallback(() => {
    if (!hasScreenAudioTrackRef.current) return;
    const prevScreenMuted = isScreenAudioMutedRef.current;
    const nextScreenMuted = !prevScreenMuted;
    const prevState: AudioCaptureTransmissionState = {
      isMicMuted: isMutedRef.current,
      hasScreenAudioTrack: hasScreenAudioTrackRef.current,
      isScreenAudioMuted: prevScreenMuted,
      screenAudioVolume: screenAudioVolumeRef.current,
    };
    const nextState: AudioCaptureTransmissionState = {
      ...prevState,
      isScreenAudioMuted: nextScreenMuted,
    };

    isScreenAudioMutedRef.current = nextScreenMuted;
    setIsScreenAudioMuted(nextScreenMuted);
    audioEngineRef.current?.setScreenAudioMuted(nextScreenMuted);

    if (
      callActiveRef.current &&
      statusRef.current === 'connected' &&
      shouldFlushAudioStreamEnd(prevState, nextState)
    ) {
      sendAudioStreamEnd();
      startThinkingTimer();
      logActivityEvent('info', 'Screen audio muted while mic muted — flushed audio turn');
    } else {
      logActivityEvent('vision', nextScreenMuted ? 'Screen audio muted' : 'Screen audio unmuted');
    }
  }, [logActivityEvent, sendAudioStreamEnd, startThinkingTimer]);

  const sendTextMessage = useCallback(
    (rawText: string): boolean => {
      const text = rawText.trim();
      const ws = wsRef.current;
      if (!text || !ws || ws.readyState !== WebSocket.OPEN || !callActiveRef.current) {
        return false;
      }
      const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
      try {
        ws.send(JSON.stringify({ type: 'text', text }));
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => appendUserTextCaption(prev, text));
        startThinkingTimer();
        logActivityEvent('info', 'Sent text message', text.length > 48 ? `${text.slice(0, 48)}…` : text);
        return true;
      } catch {
        return false;
      }
    },
    [logActivityEvent, startThinkingTimer]
  );

  const sendImageFrame = useCallback(
    (
      base64Jpeg: string,
      options?: { thumbnailDataUrl?: string; captionLabel?: string; dimensionsLabel?: string }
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
              options.captionLabel ?? 'Shared a screen snapshot'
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
      const frame = await captureSingleScreenFrame();
      return sendImageFrame(frame.base64, {
        thumbnailDataUrl: frame.thumbnailDataUrl,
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
      const shouldRequestAudio = !isCamera && includeScreenAudioRef.current;
      try {
        await controller.start({
          source,
          facingMode,
          includeAudio: shouldRequestAudio,
          onFrame: (frame, isFirstFrame) => {
            resetWatchCountdown();
            const sent = sendImageFrame(
              frame.base64,
              isFirstFrame
                ? {
                    thumbnailDataUrl: frame.thumbnailDataUrl,
                    captionLabel: isCamera
                      ? 'Started sharing camera (1 frame / 8s)'
                      : 'Started watching screen (1 frame / 8s)',
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG · 0.125 FPS`,
                  }
                : {
                    captionLabel: isCamera ? 'Camera frame sent' : 'Watch Screen frame sent',
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG`,
                  }
            );
            if (sent) {
              frameSeqRef.current += 1;
              setLastSentFrame({
                dataUrl: frame.dataUrl,
                width: frame.width,
                height: frame.height,
                byteSize: frame.byteSize,
                sentAt: Date.now(),
                seq: frameSeqRef.current,
              });
            }
          },
          onAudioTrackEnded: () => {
            detachScreenAudioAndResetState({
              flushIfAllSilent: true,
              preserveRequested: true,
              reason: 'Screen audio track ended while mic muted — flushed audio turn',
            });
            logActivityEvent('vision', 'Screen audio track ended (continuing video only)');
          },
          onStopped: () => {
            clearWatchUiState();
            logActivityEvent('vision', isCamera ? 'Camera share ended' : 'Screen Watch ended');
          },
        });
        setWatchSource(source);
        setWatchStream(controller.getStream());
        setWatchTrackLabel(controller.getTrackLabel());
        if (isCamera) {
          cameraFacingModeRef.current = controller.getFacingMode();
          setCameraFacingMode(controller.getFacingMode());
          detachScreenAudioAndResetState({ flushIfAllSilent: false });
        } else {
          syncCapturedScreenAudio(controller, shouldRequestAudio);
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
      }
    },
    [
      clearWatchUiState,
      detachScreenAudioAndResetState,
      logActivityEvent,
      pushNotice,
      resetWatchCountdown,
      sendImageFrame,
      syncCapturedScreenAudio,
    ]
  );

  const toggleWatchScreen = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'screen') {
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Watch Screen (Low-FPS)');
      return;
    }
    await startVisionWatch('screen');
  }, [clearWatchUiState, logActivityEvent, startVisionWatch]);

  const switchWatchScreen = useCallback(
    async (overrideIncludeAudio?: boolean): Promise<void> => {
      const controller = screenWatchRef.current;
      if (
        !controller ||
        controller.getSource() !== 'screen' ||
        !callActiveRef.current ||
        statusRef.current !== 'connected'
      ) {
        return;
      }
      const shouldRequestAudio =
        overrideIncludeAudio !== undefined
          ? Boolean(overrideIncludeAudio)
          : includeScreenAudioRef.current;
      try {
        await controller.switchScreen(shouldRequestAudio);
        setWatchStream(controller.getStream());
        setWatchTrackLabel(controller.getTrackLabel());
        syncCapturedScreenAudio(controller, shouldRequestAudio);
        logActivityEvent(
          'vision',
          'Switched shared screen/window',
          controller.getTrackLabel() || undefined
        );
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
      }
    },
    [logActivityEvent, pushNotice, syncCapturedScreenAudio]
  );

  const toggleWatchCamera = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'camera') {
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Camera Share');
      return;
    }
    await startVisionWatch('camera', cameraFacingModeRef.current);
  }, [clearWatchUiState, logActivityEvent, startVisionWatch]);

  const flipWatchCamera = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (!controller || controller.getSource() !== 'camera' || !callActiveRef.current || statusRef.current !== 'connected') {
      return;
    }
    try {
      const nextFacing = await controller.flipCamera();
      cameraFacingModeRef.current = nextFacing;
      setCameraFacingMode(nextFacing);
      setWatchStream(controller.getStream());
      setWatchTrackLabel(controller.getTrackLabel());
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
    }
  }, [clearWatchUiState, logActivityEvent, pushNotice]);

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
        })
      );
    }
  }, []);

  useEffect(() => {
    return () => {
      teardownCall(true, false);
    };
  }, [teardownCall]);

  // Derive unambiguous live CallPhase for Persona Card & Header
  // Strictly driven by real-time audio RMS and server stall timers so Speaking never freezes
  const isModelAudible = modelLevel > MODEL_AUDIBLE_THRESHOLD;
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

  const screenAudioStatus: ScreenAudioStatus =
    watchSource === 'screen'
      ? deriveScreenAudioStatus({
          requestedAudio: screenAudioRequested,
          hasAudioTrack: hasScreenAudioTrack,
          isMuted: isScreenAudioMuted,
          volume: screenAudioVolume,
        })
      : 'off';

  return {
    status,
    callPhase,
    activeLiveModel,
    isCallActive: status !== 'idle',
    isMuted,
    isPttHolding,
    isModelSpeaking,
    isWatchingScreen: watchSource === 'screen',
    isWatchingCamera: watchSource === 'camera',
    watchSource,
    watchStream,
    watchTrackLabel,
    screenAudioStatus,
    isScreenAudioMuted,
    cameraFacingMode,
    lastSentFrame,
    inputAnalyser,
    outputAnalyser,
    isWakeLockActive,
    hasResumptionHandle,
    userLevel,
    userClipping,
    modelLevel,
    activeMicName,
    noMicSignalWarning,
    durationSeconds,
    loadingMemoryLines,
    thinkingElapsedSec,
    waitingOnGoogleSec,
    lastResponseLatencyMs,
    lastServerPacketAgoSec,
    lastServerPacketTone,
    tokenCount,
    recentlyCompressed,
    goAwaySecondsLeft,
    watchNextFrameSeconds,
    activityEvents,
    errorMessage,
    startCall,
    endCall,
    reconnectCall,
    toggleMute,
    setPttHolding,
    sendTextMessage,
    sendImageFrame,
    snapScreen,
    toggleWatchScreen,
    switchWatchScreen,
    toggleScreenAudioMute,
    toggleWatchCamera,
    flipWatchCamera,
    stopScreenWatch,
    clearError,
    clearActivityEvents,
    logActivityEvent,
    syncLiveSystemInstruction,
  };
}
