import { useCallback, useEffect, useRef, useState } from 'react';
import {
  playCallEndedChime,
  playCallJoinedChime,
  playMuteChime,
} from '../audio/callChimes';
import { VoiceAudioEngine } from '../audio/voiceAudioEngine';
import { DEFAULT_VOICE_FX } from '../utils/voiceFx';
import type { VoiceFxConfig } from '../utils/voiceFx';
import {
  DUPLEX_MODEL_ID,
  DUPLEX_SCREEN_SHARE_INTERVAL_MS,
  DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
  DuplexClient,
  isDisplayCaptureBlockedByPolicy,
  SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
} from '../duplex/duplexClient';
import type { CallEndedClientEvent, CallNotice, CallPhase, CallStatus } from './useLiveVoiceCall';
import { classifyDuplexSessionEndReason } from '../utils/callEndReason';
import type { CallEndReason } from '../utils/callEndReason';
import { appendActivityEvent } from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind } from '../utils/activityLog';
import { formatShortMicName } from '../utils/audioDevices';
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
  classifyMicHealthEvent,
  OS_MUTE_DEBOUNCE_MS,
  resolvePreferredReconnectDeviceId,
  toMicHealthWarning,
} from '../utils/micWatchdog';
import type { MicHealthResult, MicHealthWarning } from '../utils/micWatchdog';
import {
  appendCallEndedDivider,
  appendCaptionDelta,
  appendTrackedCaption,
  appendUserImageCaption,
  finalizeAllOpenCaptions,
  finalizeModelCaption,
  finalizeTrackedCaption,
} from '../utils/captions';
import type { CaptionEntry } from '../utils/captions';
import {
  captureSingleScreenFrame,
  ScreenWatchController,
} from '../utils/imageFrame';
import { detectHasMultipleVideoInputs } from '../utils/visionCamera';
import type {
  CameraFacingMode,
  TransmittedVisionFrame,
  VisionWatchSource,
} from '../utils/imageFrame';
import type { VisionFrameCaptureInput } from '../utils/visionHistory';
import type { Persona } from '../utils/personaStorage';
import {
  patchCaptionTurnMetricsById,
  sanitizeTurnMetrics,
} from '../utils/turnMetrics';
import {
  evaluateLastServerPacketState,
  formatPlainEnglishError,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
} from '../utils/telemetry';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

export interface DuplexSessionConnectedEvent {
  personaId: string;
  isReconnect: boolean;
  effectiveSystemInstruction: string;
  atMs: number;
}

export interface UseDuplexVoiceCallParams {
  activePersona: Persona;
  composedSystemInstruction?: string;
  /** Optional fresh resolver invoked at Start Call so local date & time are never stale. */
  resolveSystemInstruction?: (
    personaId?: string,
    options?: { includeConversationGap?: boolean }
  ) => string;
  customApiKey: string;
  micDeviceId: string;
  micProcessing?: MicProcessingSettings;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  aiVolume: number;
  voiceFx?: VoiceFxConfig;
  onUpdatePersonaCaptions: (
    personaId: string,
    updater: (prev: CaptionEntry[]) => CaptionEntry[]
  ) => void;
  onVisionFrameSent?: (personaId: string, frame: VisionFrameCaptureInput) => void;
  onSessionConnected?: (event: DuplexSessionConnectedEvent) => void;
  onCallEnded?: (event: CallEndedClientEvent) => void;
  onNotice?: (notice: CallNotice) => void;
}

export interface UseDuplexVoiceCallResult {
  status: CallStatus;
  callPhase: CallPhase;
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
  activeMicName: string;
  activeMicCapture: ActiveMicCaptureSnapshot | null;
  noMicSignalWarning: boolean;
  micHealth: MicHealthWarning | null;
  isReconnectingMic: boolean;
  lastResponseLatencyMs: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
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
  setVoiceFxImmediate: (fx: VoiceFxConfig) => void;
}

const NO_MIC_SIGNAL_DELAY_MS = 5000;

/**
 * Isolated voice call hook for Duplex 1 (`gemini-live-duplex-1` via Live Interactions API).
 * Shares the app's existing VoiceAudioEngine (16kHz PCM capture, 24kHz PCM playback,
 * GainNode volume slider, AnalyserNode speaking rings), Wake Lock, chimes, and captions
 * without touching the Live 1 (`BidiGenerateContent`) hook or engine.
 */
export function useDuplexVoiceCall({
  activePersona,
  composedSystemInstruction,
  resolveSystemInstruction,
  customApiKey,
  micDeviceId,
  micProcessing = DEFAULT_MIC_PROCESSING_SETTINGS,
  pushToTalkEnabled,
  callChimesEnabled,
  aiVolume,
  voiceFx = DEFAULT_VOICE_FX,
  onUpdatePersonaCaptions,
  onVisionFrameSent,
  onSessionConnected,
  onCallEnded,
  onNotice,
}: UseDuplexVoiceCallParams): UseDuplexVoiceCallResult {
  const [status, setStatus] = useState<CallStatus>('idle');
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
  const [isModelAudible, setIsModelAudible] = useState(false);
  const [activeMicName, setActiveMicName] = useState('Default Mic');
  const [activeMicCapture, setActiveMicCapture] = useState<ActiveMicCaptureSnapshot | null>(null);
  const [noMicSignalWarning, setNoMicSignalWarning] = useState(false);
  const [micHealth, setMicHealth] = useState<MicHealthWarning | null>(null);
  const [isReconnectingMic, setIsReconnectingMic] = useState(false);
  const [lastResponseLatencyMs, setLastResponseLatencyMs] = useState<number | null>(null);
  const [lastServerPacketAgoSec, setLastServerPacketAgoSec] = useState<number | null>(null);
  const [lastServerPacketTone, setLastServerPacketTone] = useState<'dim' | 'normal' | 'amber'>('dim');
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activePersonaRef = useRef<Persona>(activePersona);
  activePersonaRef.current = activePersona;

  const composedSystemInstructionRef = useRef<string | undefined>(composedSystemInstruction);
  composedSystemInstructionRef.current = composedSystemInstruction;

  const resolveSystemInstructionRef = useRef<
    ((personaId?: string, options?: { includeConversationGap?: boolean }) => string) | undefined
  >(resolveSystemInstruction);
  resolveSystemInstructionRef.current = resolveSystemInstruction;

  const customApiKeyRef = useRef(customApiKey);
  customApiKeyRef.current = customApiKey;

  const micDeviceIdRef = useRef(micDeviceId);
  micDeviceIdRef.current = micDeviceId;
  const micProcessingRef = useRef<MicProcessingSettings>(micProcessing);
  micProcessingRef.current = micProcessing;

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

  const onVisionFrameSentRef = useRef(onVisionFrameSent);
  onVisionFrameSentRef.current = onVisionFrameSent;

  const onSessionConnectedRef = useRef(onSessionConnected);
  onSessionConnectedRef.current = onSessionConnected;

  const onCallEndedRef = useRef(onCallEnded);
  onCallEndedRef.current = onCallEnded;

  const callAttemptStartedAtIsoRef = useRef<string | null>(null);

  const lastSentSystemInstructionRef = useRef<string>('');
  const isReconnectAttemptRef = useRef<boolean>(false);

  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;

  const statusRef = useRef<CallStatus>(status);
  statusRef.current = status;

  const duplexClientRef = useRef<DuplexClient | null>(null);
  const audioEngineRef = useRef<VoiceAudioEngine | null>(null);
  const screenWatchRef = useRef<ScreenWatchController | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const callActiveRef = useRef(false);
  const callPersonaIdRef = useRef<string | null>(null);
  const userEndedRef = useRef(false);
  const isMutedRef = useRef(pushToTalkEnabled);
  const isPttHoldingRef = useRef(false);
  const hasPlayedJoinChimeRef = useRef(false);
  const connectedAtMsRef = useRef<number | null>(null);
  const callHeartbeatRef = useRef<CallHeartbeatTracker | null>(null);
  const sleepHeartbeatTimerRef = useRef<number | null>(null);
  const sleepVisibilityCleanupRef = useRef<(() => void) | null>(null);
  const hasSeenMicSignalRef = useRef(false);
  const micHealthRef = useRef<MicHealthWarning | null>(null);
  const isReconnectingMicRef = useRef(false);
  const micWatchdogCleanupRef = useRef<(() => void) | null>(null);
  const micMuteDebounceTimerRef = useRef<number | null>(null);
  const micMutedSinceRef = useRef<number | null>(null);
  const micTrackSyncMuteRef = useRef<(() => void) | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const telemetryTickTimerRef = useRef<number | null>(null);
  const noMicSignalTimerRef = useRef<number | null>(null);
  const lastServerPacketAtRef = useRef<number | null>(null);
  const turnRequestStartedAtRef = useRef<number | null>(null);
  const hasMeasuredAudioForTurnRef = useRef(false);
  const activeTurnLatencyMsRef = useRef<number | null>(null);
  const activeModelCaptionIdRef = useRef<string | null>(null);
  const activeModelTranscriptIdRef = useRef<string | null>(null);
  const userWasSpeakingLocallyRef = useRef(false);
  const lastLocalSpeechAtRef = useRef<number | null>(null);
  const localSpeechStopTimerRef = useRef<number | null>(null);
  const modelLevelRef = useRef(0);
  const screenFramesSentRef = useRef(0);
  const visionTransitionSourceRef = useRef<VisionWatchSource | null>(null);
  const frameSeqRef = useRef(0);
  const cameraFacingModeRef = useRef<CameraFacingMode>('user');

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

  // Resolve idle microphone display label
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

  // Apply AI volume immediately to GainNode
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
    if (noMicSignalTimerRef.current !== null) return;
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
          'Check that your mic is unmuted or switch input in Settings > Audio Check.'
        );
      }
    }, NO_MIC_SIGNAL_DELAY_MS);
  }, [logActivityEvent]);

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

  // Keep mic muted when Push-to-Talk is enabled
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

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && callActiveRef.current && !userEndedRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [requestWakeLock]);

  const clearWatchUiState = useCallback(() => {
    setWatchSource(null);
    setWatchStream(null);
    setWatchTrackLabel('');
    setLastSentFrame(null);
    setSkippedVisionFrames(0);
    screenFramesSentRef.current = 0;
  }, []);

  const stopScreenWatch = useCallback(() => {
    visionTransitionSourceRef.current = null;
    screenWatchRef.current?.stop();
    clearWatchUiState();
  }, [clearWatchUiState]);

  const stopTimers = useCallback(() => {
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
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
    if (localSpeechStopTimerRef.current !== null) {
      window.clearTimeout(localSpeechStopTimerRef.current);
      localSpeechStopTimerRef.current = null;
    }
    clearNoMicSignalTimer();
  }, [clearNoMicSignalTimer]);

  const teardownCall = useCallback(
    (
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
      hasPlayedJoinChimeRef.current = false;
      connectedAtMsRef.current = null;
      callAttemptStartedAtIsoRef.current = null;
      callHeartbeatRef.current = null;
      lastSentSystemInstructionRef.current = '';
      isReconnectAttemptRef.current = false;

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

      if (endedPersonaId) {
        const shouldAppendEnded = recordEndedDivider && wasActive && wasConnected;
        onUpdateCaptionsRef.current(endedPersonaId, (prev) => {
          const finalizedCaptions = finalizeAllOpenCaptions(prev, false);
          return shouldAppendEnded
            ? appendCallEndedDivider(finalizedCaptions, elapsedSec, dividerTs)
            : finalizedCaptions;
        });
      }
      if (wasActive && endedPersonaId && endMeta) {
        onCallEndedRef.current?.({
          personaId: endedPersonaId,
          mode: 'duplex',
          reason: endMeta.reason,
          detail: endMeta.detail ?? null,
          code: endMeta.code ?? null,
          startedAt: callStartedAtIso,
          endedAtMs: dividerTs,
          durationSec: elapsedSec,
        });
      }
      hasSeenMicSignalRef.current = false;
      modelLevelRef.current = 0;
      lastServerPacketAtRef.current = null;
      turnRequestStartedAtRef.current = null;
      hasMeasuredAudioForTurnRef.current = false;
      activeTurnLatencyMsRef.current = null;
      activeModelCaptionIdRef.current = null;
      activeModelTranscriptIdRef.current = null;
      userWasSpeakingLocallyRef.current = false;
      lastLocalSpeechAtRef.current = null;
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);

      stopScreenWatch();
      releaseWakeLock();
      clearMicWatchdog();
      stopTimers();

      if (duplexClientRef.current) {
        duplexClientRef.current.disconnect();
        duplexClientRef.current = null;
      }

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
        logActivityEvent('connection', 'Duplex 1 call ended by user');
        if (callChimesEnabledRef.current) {
          playCallEndedChime();
        }
      }

      setStatus('idle');
      setIsModelSpeaking(false);
      setLastServerPacketAgoSec(null);
      setLastServerPacketTone('dim');
      setIsModelAudible(false);
      resetAudioLevels();
      resetCallDuration();
      setLastResponseLatencyMs(null);
    },
    [clearMicWatchdog, logActivityEvent, releaseWakeLock, stopScreenWatch, stopTimers]
  );

  // Only tear down if the call owner persona itself unexpectedly changes mid-call
  const prevPersonaIdRef = useRef<string>(activePersona.id);
  useEffect(() => {
    if (prevPersonaIdRef.current !== activePersona.id) {
      prevPersonaIdRef.current = activePersona.id;
      if (callActiveRef.current && callPersonaIdRef.current !== activePersona.id) {
        teardownCall(false);
      }
      setErrorMessage(null);
    }
  }, [activePersona.id, teardownCall]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      teardownCall(false, false, null);
    };
  }, [teardownCall]);

  const openDuplexConnection = useCallback(() => {
    if (userEndedRef.current || !callActiveRef.current) return;

    const persona = activePersonaRef.current;
    const targetPersonaId = callPersonaIdRef.current ?? persona.id;

    logActivityEvent(
      'connection',
      `Connecting Duplex 1 to ${persona.name} (${persona.voiceName} · ${DUPLEX_MODEL_ID})`,
      customApiKeyRef.current.trim() ? 'Using Custom API Key' : 'Using Default API Key'
    );

    const client = new DuplexClient({
      onSessionStarted: ({ interactionId, keySource }) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        setStatus('connected');
        setErrorMessage(null);
        armNoMicSignalCheck();
        screenWatchRef.current?.forceNextFrame();
        logActivityEvent(
          'connection',
          `Connected to Duplex 1 (${DUPLEX_MODEL_ID})`,
          [
            keySource === 'custom' ? 'Key: Custom API Key' : 'Key: Default Key',
            interactionId ? `interaction.id: ${interactionId}` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        );
        if (connectedAtMsRef.current === null) {
          const nowMs = Date.now();
          connectedAtMsRef.current = nowMs;
          callHeartbeatRef.current = createCallHeartbeatTracker(nowMs);
        }
        onSessionConnectedRef.current?.({
          personaId: targetPersonaId,
          isReconnect: isReconnectAttemptRef.current,
          effectiveSystemInstruction: lastSentSystemInstructionRef.current,
          atMs: Date.now(),
        });
        if (!hasPlayedJoinChimeRef.current) {
          hasPlayedJoinChimeRef.current = true;
          if (callChimesEnabledRef.current) {
            playCallJoinedChime();
          }
        }
      },
      onAudioStreamStart: (_streamId, _sampleRate) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        audioEngineRef.current?.resumeOutputContext();
      },
      onAudioDelta: (base64Pcm, sampleRate) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        if (!hasMeasuredAudioForTurnRef.current && turnRequestStartedAtRef.current !== null) {
          const latencyMs = Math.max(1, Math.round(performance.now() - turnRequestStartedAtRef.current));
          setLastResponseLatencyMs(latencyMs);
          activeTurnLatencyMsRef.current = latencyMs;
          hasMeasuredAudioForTurnRef.current = true;
          turnRequestStartedAtRef.current = null;
        }
        audioEngineRef.current?.enqueueModelAudio(base64Pcm, sampleRate);
      },
      onAudioStreamStop: () => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        // Let all already-queued audio buffers finish smoothly; only reset turn latency tracking
        hasMeasuredAudioForTurnRef.current = false;
        turnRequestStartedAtRef.current = null;
      },
      onTranscriptStart: () => {
        // Saved in DuplexClient's per-session transcript_id -> role Map; never create a blank bubble here.
      },
      onTranscriptAppend: ({ transcriptId, captionId, role, text, finished }) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        if (!text && !finished) return;
        if (role === 'model' && captionId) {
          activeModelCaptionIdRef.current = captionId;
          activeModelTranscriptIdRef.current = transcriptId || captionId;
        }
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
          const updated = appendTrackedCaption(prev, captionId, role, text, finished, undefined, transcriptId);
          if (role === 'model' && finished && captionId) {
            const metrics = sanitizeTurnMetrics({
              engine: 'duplex1',
              model: DUPLEX_MODEL_ID,
              latencyMs: activeTurnLatencyMsRef.current ?? undefined,
            });
            return metrics ? patchCaptionTurnMetricsById(updated, captionId, metrics) : updated;
          }
          return updated;
        });
      },
      onTranscriptStop: ({ transcriptId, captionId }) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        const idOrTranscript = transcriptId || captionId;
        const isActiveModel =
          Boolean(idOrTranscript) &&
          (idOrTranscript === activeModelTranscriptIdRef.current ||
            idOrTranscript === activeModelCaptionIdRef.current);
        const targetModelCaptionId = isActiveModel ? activeModelCaptionIdRef.current : null;
        const latencyMs = isActiveModel ? activeTurnLatencyMsRef.current : null;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
          const finalized = finalizeTrackedCaption(prev, idOrTranscript, false);
          if (!targetModelCaptionId) return finalized;
          const metrics = sanitizeTurnMetrics({
            engine: 'duplex1',
            model: DUPLEX_MODEL_ID,
            latencyMs: latencyMs ?? undefined,
          });
          return metrics ? patchCaptionTurnMetricsById(finalized, targetModelCaptionId, metrics) : finalized;
        });
        if (isActiveModel) {
          activeTurnLatencyMsRef.current = null;
          activeModelCaptionIdRef.current = null;
          activeModelTranscriptIdRef.current = null;
        }
      },
      onInputTranscript: (text, finished) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
          appendCaptionDelta(prev, 'user', text, finished)
        );
      },
      onOutputTranscript: (text, finished) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
          const updated = appendCaptionDelta(prev, 'model', text, finished);
          const lastEntry = updated[updated.length - 1];
          if (lastEntry && lastEntry.speaker === 'model') {
            activeModelCaptionIdRef.current = lastEntry.id;
          }
          return updated;
        });
      },
      onTurnInterrupted: (eventType) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        hasMeasuredAudioForTurnRef.current = false;
        const interruptedCaptionId = activeModelCaptionIdRef.current;
        const interruptedLatencyMs = activeTurnLatencyMsRef.current;
        activeTurnLatencyMsRef.current = null;
        activeModelCaptionIdRef.current = null;
        activeModelTranscriptIdRef.current = null;
        audioEngineRef.current?.interruptPlayback();
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
          const finalized = finalizeAllOpenCaptions(prev, true);
          if (!interruptedCaptionId) return finalized;
          const metrics = sanitizeTurnMetrics({
            engine: 'duplex1',
            model: DUPLEX_MODEL_ID,
            latencyMs: interruptedLatencyMs ?? undefined,
          });
          return metrics ? patchCaptionTurnMetricsById(finalized, interruptedCaptionId, metrics) : finalized;
        });
        logActivityEvent(
          'info',
          'Duplex 1 barge-in — playback interrupted immediately',
          eventType ? `event_type: ${eventType}` : undefined
        );
      },
      onTurnComplete: () => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        hasMeasuredAudioForTurnRef.current = false;
        turnRequestStartedAtRef.current = null;
        const completedCaptionId = activeModelCaptionIdRef.current;
        const completedLatencyMs = activeTurnLatencyMsRef.current;
        activeTurnLatencyMsRef.current = null;
        activeModelCaptionIdRef.current = null;
        activeModelTranscriptIdRef.current = null;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => {
          const finalized = finalizeModelCaption(prev, false);
          if (!completedCaptionId) return finalized;
          const metrics = sanitizeTurnMetrics({
            engine: 'duplex1',
            model: DUPLEX_MODEL_ID,
            latencyMs: completedLatencyMs ?? undefined,
          });
          return metrics ? patchCaptionTurnMetricsById(finalized, completedCaptionId, metrics) : finalized;
        });
      },
      onPacketReceived: () => {
        lastServerPacketAtRef.current = Date.now();
        setLastServerPacketAgoSec(0);
        setLastServerPacketTone('dim');
      },
      onServerLog: (kind, message, detail) => {
        logActivityEvent(kind, message, detail);
      },
      onSessionEnded: ({ classified, code, wasCleanUserClose }) => {
        if (userEndedRef.current || wasCleanUserClose || duplexClientRef.current !== client) return;
        const mapped = classifyDuplexSessionEndReason({
          category: classified.category,
          title: classified.title,
          detail: classified.detail,
          code,
        });
        setErrorMessage(
          mapped.reason === 'server_restarted' ? 'Server restarted / redeployed.' : classified.title
        );
        pushNotice({
          title:
            mapped.reason === 'server_restarted'
              ? 'Server restarted / redeployed'
              : classified.title,
          detail:
            mapped.reason === 'server_restarted'
              ? 'Your call ended because Vesper Voice restarted or updated.'
              : classified.detail,
          severity: classified.severity,
          action: classified.action,
        });
        teardownCall(false, true, {
          reason: mapped.reason,
          detail: mapped.detail,
          code: typeof code === 'number' ? code : null,
        });
      },
    });

    duplexClientRef.current = client;
    const effectiveSystemInstruction =
      resolveSystemInstructionRef.current?.(targetPersonaId, {
        includeConversationGap: true,
      }) ??
      composedSystemInstructionRef.current ??
      persona.systemInstruction;
    lastSentSystemInstructionRef.current = effectiveSystemInstruction;
    client.connect({
      customApiKey: customApiKeyRef.current,
      systemInstruction: effectiveSystemInstruction,
      voiceName: persona.voiceName,
    });
  }, [armNoMicSignalCheck, logActivityEvent, pushNotice, teardownCall]);

  const startCall = useCallback(async (personaOverride?: Persona) => {
    if (callActiveRef.current) return;

    const persona = personaOverride ?? activePersonaRef.current;
    prevPersonaIdRef.current = persona.id;
    activePersonaRef.current = persona;
    setErrorMessage(null);
    setStatus('connecting');
    setIsModelAudible(false);
    resetAudioLevels();
    resetCallDuration();
    setLastResponseLatencyMs(null);
    setLastServerPacketAgoSec(null);
    setLastServerPacketTone('dim');
    setNoMicSignalWarning(false);
    clearMicWatchdog();
    micHealthRef.current = null;
    setMicHealth(null);
    isReconnectingMicRef.current = false;
    setIsReconnectingMic(false);
    hasSeenMicSignalRef.current = false;
    hasPlayedJoinChimeRef.current = false;
    connectedAtMsRef.current = null;
    callAttemptStartedAtIsoRef.current = new Date().toISOString();
    callHeartbeatRef.current = null;
    modelLevelRef.current = 0;
    lastServerPacketAtRef.current = null;
    turnRequestStartedAtRef.current = null;
    hasMeasuredAudioForTurnRef.current = false;
    userWasSpeakingLocallyRef.current = false;
    lastLocalSpeechAtRef.current = null;
    userEndedRef.current = false;
    callActiveRef.current = true;
    callPersonaIdRef.current = persona.id;
    isReconnectAttemptRef.current = false;

    if (pushToTalkEnabledRef.current) {
      isMutedRef.current = true;
      setIsMuted(true);
    }

    const engine = new VoiceAudioEngine({
      onMicPcmBase64: (base64Pcm16k) => {
        if (!userEndedRef.current) {
          duplexClientRef.current?.sendAudioChunk(base64Pcm16k);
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
        if (!isMutedRef.current && level >= MIC_SPEECH_THRESHOLD) {
          userWasSpeakingLocallyRef.current = true;
          lastLocalSpeechAtRef.current = performance.now();
          if (localSpeechStopTimerRef.current !== null) {
            window.clearTimeout(localSpeechStopTimerRef.current);
            localSpeechStopTimerRef.current = null;
          }
        } else if (userWasSpeakingLocallyRef.current && localSpeechStopTimerRef.current === null) {
          localSpeechStopTimerRef.current = window.setTimeout(() => {
            localSpeechStopTimerRef.current = null;
            if (!userWasSpeakingLocallyRef.current || !callActiveRef.current) return;
            userWasSpeakingLocallyRef.current = false;
            if (statusRef.current === 'connected' && modelLevelRef.current <= MODEL_AUDIBLE_THRESHOLD) {
              turnRequestStartedAtRef.current = lastLocalSpeechAtRef.current ?? performance.now();
              hasMeasuredAudioForTurnRef.current = false;
            }
          }, 350);
        }
      },
      onModelLevel: (level) => {
        modelLevelRef.current = level;
        setModelAudioLevel(level);
        const audible = level > MODEL_AUDIBLE_THRESHOLD;
        setIsModelAudible((prev) => (prev === audible ? prev : audible));
      },
      onModelSpeakingChange: (speaking) => {
        setIsModelSpeaking(speaking);
      },
    });
    engine.setOutputVolume(aiVolumeRef.current);
    engine.setVoiceFx(voiceFxRef.current);
    engine.setMuted(isMutedRef.current);
    audioEngineRef.current = engine;

    let boundMicTrack: MediaStreamTrack | null = null;
    let boundMicDeviceId = '';
    try {
      // Stream steady 60ms 16kHz mono Int16LE PCM chunks (960 samples/chunk, exact 3:1 ratio from 48kHz)
      const { micLabel, deviceId, track, requestedProcessing, appliedSettings } =
        await engine.start(micDeviceIdRef.current, {
          targetChunkMs: 60,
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
      teardownCall(false, false, {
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
          `Duplex 1 call ended automatically after device sleep (~${gapMins}m gap)`
        );
        pushNotice({
          title: 'Call ended after sleep',
          detail: `Paused while your device was asleep (~${gapMins}m). Active duration kept accurately.`,
          severity: 'warning',
        });
        teardownCall(false, true, {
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

    telemetryTickTimerRef.current = window.setInterval(() => {
      if (!callActiveRef.current) return;
      const packetState = evaluateLastServerPacketState(
        lastServerPacketAtRef.current,
        Date.now(),
        false
      );
      setLastServerPacketAgoSec(packetState.secondsAgo);
      setLastServerPacketTone(packetState.tone);
    }, 500);

    openDuplexConnection();
  }, [
    attachMicWatchdog,
    clearMicWatchdog,
    clearNoMicSignalTimer,
    logActivityEvent,
    openDuplexConnection,
    pushNotice,
    requestWakeLock,
    teardownCall,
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
    teardownCall(true, true, { reason: 'user_ended' });
  }, [teardownCall]);

  const reconnectCall = useCallback(() => {
    if (!callActiveRef.current || userEndedRef.current) return;
    isReconnectAttemptRef.current = true;
    audioEngineRef.current?.interruptPlayback();
    setStatus('reconnecting');
    setErrorMessage(null);
    logActivityEvent('connection', 'Reconnecting Duplex 1 session...');
    duplexClientRef.current?.disconnect();
    duplexClientRef.current = null;
    openDuplexConnection();
  }, [logActivityEvent, openDuplexConnection]);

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
        if (callActiveRef.current && statusRef.current === 'connected') {
          duplexClientRef.current?.sendAudioStop();
          logActivityEvent('info', options?.silent ? 'Mic muted during mic test (Duplex 1)' : 'Mic muted (Duplex 1)');
        }
      } else if (callActiveRef.current && statusRef.current === 'connected') {
        armNoMicSignalCheck();
      }
      micTrackSyncMuteRef.current?.();
    },
    [armNoMicSignalCheck, clearNoMicSignalTimer, logActivityEvent]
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
        if (statusRef.current === 'connected') {
          duplexClientRef.current?.sendAudioStop();
        }
      }
      micTrackSyncMuteRef.current?.();
    },
    [armNoMicSignalCheck, clearNoMicSignalTimer]
  );

  const sendImageFrame = useCallback(
    (
      base64Jpeg: string,
      options?: {
        thumbnailDataUrl?: string;
        fullDataUrl?: string;
        captionLabel?: string;
        dimensionsLabel?: string;
        quietLog?: boolean;
      }
    ): boolean => {
      if (!base64Jpeg || !callActiveRef.current || !duplexClientRef.current?.isSessionReady()) {
        return false;
      }
      const sent = duplexClientRef.current.sendImageFrame(base64Jpeg);
      if (!sent) return false;

      const targetPersonaId = callPersonaIdRef.current ?? activePersonaRef.current.id;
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
      if (!options?.quietLog) {
        logActivityEvent(
          'vision',
          options?.captionLabel || 'Sent vision frame (Duplex 1)',
          options?.dimensionsLabel || '768px JPEG'
        );
      }
      return true;
    },
    [logActivityEvent]
  );

  const snapScreen = useCallback(async (): Promise<boolean> => {
    if (!callActiveRef.current || statusRef.current !== 'connected') {
      return false;
    }
    try {
      const frame = await captureSingleScreenFrame({
        quality: DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
      });
      return sendImageFrame(frame.base64, {
        thumbnailDataUrl: frame.thumbnailDataUrl,
        fullDataUrl: frame.dataUrl,
        captionLabel: 'Snapped screen',
        dimensionsLabel: `${frame.width}×${frame.height} JPEG (q0.7) — share track stopped`,
      });
    } catch (err) {
      if (isDisplayCaptureBlockedByPolicy(err)) {
        logActivityEvent('warning', 'Screen share blocked by iframe Permissions Policy', SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE);
        pushNotice({
          title: SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
          severity: 'warning',
        });
        return false;
      }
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
      if (controller.isWatching()) {
        controller.stop();
        clearWatchUiState();
      }

      const isCamera = source === 'camera';
      visionTransitionSourceRef.current = source;
      setSkippedVisionFrames(0);
      try {
        screenFramesSentRef.current = 0;
        await controller.start({
          source,
          facingMode,
          intervalMs: DUPLEX_SCREEN_SHARE_INTERVAL_MS,
          quality: DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
          onFrame: (frame, isFirstFrame) => {
            screenFramesSentRef.current += 1;
            const sent = sendImageFrame(
              frame.base64,
              isFirstFrame
                ? {
                    thumbnailDataUrl: frame.thumbnailDataUrl,
                    fullDataUrl: frame.dataUrl,
                    captionLabel: isCamera ? 'Sharing Camera (1 FPS)' : 'Sharing Screen (1 FPS)',
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG · quality 0.7 · 1 FPS`,
                  }
                : {
                    // Avoid flooding the 60-event Activity Log at 1 FPS; log every 15s heartbeat
                    quietLog: screenFramesSentRef.current % 15 !== 0,
                    captionLabel: isCamera
                      ? `Camera streaming (${screenFramesSentRef.current} frames sent)`
                      : `Screen share streaming (${screenFramesSentRef.current} frames sent)`,
                    dimensionsLabel: `${frame.width}×${frame.height} JPEG · 1 FPS`,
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
            setSkippedVisionFrames(totalSkipped);
          },
          onStopped: () => {
            clearWatchUiState();
            logActivityEvent('vision', isCamera ? 'Camera share (1 FPS) ended' : 'Screen share (1 FPS) ended');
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
        if (!isCamera && isDisplayCaptureBlockedByPolicy(err)) {
          logActivityEvent('warning', 'Screen share blocked by iframe Permissions Policy', SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE);
          pushNotice({
            title: SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
            severity: 'warning',
          });
          return;
        }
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
              ? 'Could not start 1 FPS camera share.'
              : 'Could not start 1 FPS screen share.';
        setErrorMessage(msg);
        logActivityEvent('error', isCamera ? 'Camera share (1 FPS) failed' : 'Screen share (1 FPS) failed', msg);
        pushNotice({
          title: isCamera ? 'Could not start Camera Share (1 FPS)' : 'Could not start Screen Share (1 FPS)',
          detail: msg,
          severity: 'error',
        });
      } finally {
        if (visionTransitionSourceRef.current === source) {
          visionTransitionSourceRef.current = null;
        }
      }
    },
    [clearWatchUiState, logActivityEvent, pushNotice, refreshCameraAvailability, sendImageFrame]
  );

  const toggleWatchScreen = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'screen') {
      visionTransitionSourceRef.current = null;
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Sharing Screen (1 FPS)');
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
      setWatchStream(controller.getStream());
      setWatchTrackLabel(controller.getTrackLabel());
      logActivityEvent('vision', 'Switched shared screen/window', controller.getTrackLabel() || undefined);
    } catch (err) {
      if (isDisplayCaptureBlockedByPolicy(err)) {
        logActivityEvent('warning', 'Screen share blocked by iframe Permissions Policy', SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE);
        pushNotice({
          title: SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
          severity: 'warning',
        });
        return;
      }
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
      logActivityEvent('vision', 'Stopped Camera Share (1 FPS)');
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

  const callPhase: CallPhase = (() => {
    if (status === 'idle') return 'idle';
    if (status === 'connecting') return 'connecting';
    if (status === 'reconnecting') return 'reconnecting';
    if (status === 'rolling_over') return 'rolling_over';
    if (isModelAudible) return 'speaking';
    return 'listening';
  })();

  return {
    status,
    callPhase,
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
    activeMicName,
    activeMicCapture,
    noMicSignalWarning,
    micHealth,
    isReconnectingMic,
    lastResponseLatencyMs,
    lastServerPacketAgoSec,
    lastServerPacketTone,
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
    setVoiceFxImmediate,
  };
}
