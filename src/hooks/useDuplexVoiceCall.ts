import { useCallback, useEffect, useRef, useState } from 'react';
import {
  playCallEndedChime,
  playCallJoinedChime,
  playMuteChime,
} from '../audio/callChimes';
import { VoiceAudioEngine } from '../audio/voiceAudioEngine';
import {
  DUPLEX_MODEL_ID,
  DUPLEX_SCREEN_SHARE_INTERVAL_MS,
  DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
  DuplexClient,
  isDisplayCaptureBlockedByPolicy,
  SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
} from '../duplex/duplexClient';
import type { CallNotice, CallPhase, CallStatus } from './useLiveVoiceCall';
import { appendActivityEvent } from '../utils/activityLog';
import type { ActivityEvent, ActivityEventKind } from '../utils/activityLog';
import { formatShortMicName } from '../utils/audioDevices';
import {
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

export interface UseDuplexVoiceCallParams {
  activePersona: Persona;
  composedSystemInstruction?: string;
  /** Optional fresh resolver invoked at Start Call so local date & time are never stale. */
  resolveSystemInstruction?: () => string;
  customApiKey: string;
  micDeviceId: string;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  aiVolume: number;
  includeScreenAudio?: boolean;
  screenAudioVolume?: number;
  onUpdatePersonaCaptions: (
    personaId: string,
    updater: (prev: CaptionEntry[]) => CaptionEntry[]
  ) => void;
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
  screenAudioStatus: ScreenAudioStatus;
  isScreenAudioMuted: boolean;
  cameraFacingMode: CameraFacingMode;
  lastSentFrame: TransmittedVisionFrame | null;
  inputAnalyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  isWakeLockActive: boolean;
  userLevel: number;
  userClipping: boolean;
  modelLevel: number;
  activeMicName: string;
  noMicSignalWarning: boolean;
  durationSeconds: number;
  lastResponseLatencyMs: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
  activityEvents: ActivityEvent[];
  errorMessage: string | null;
  startCall: () => Promise<void>;
  endCall: () => void;
  reconnectCall: () => void;
  toggleMute: () => void;
  setPttHolding: (holding: boolean) => void;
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
  pushToTalkEnabled,
  callChimesEnabled,
  aiVolume,
  includeScreenAudio = false,
  screenAudioVolume = DEFAULT_SCREEN_AUDIO_VOLUME,
  onUpdatePersonaCaptions,
  onNotice,
}: UseDuplexVoiceCallParams): UseDuplexVoiceCallResult {
  const [status, setStatus] = useState<CallStatus>('idle');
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
  const [userLevel, setUserLevel] = useState(0);
  const [userClipping, setUserClipping] = useState(false);
  const [modelLevel, setModelLevel] = useState(0);
  const [activeMicName, setActiveMicName] = useState('Default Mic');
  const [noMicSignalWarning, setNoMicSignalWarning] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [lastResponseLatencyMs, setLastResponseLatencyMs] = useState<number | null>(null);
  const [lastServerPacketAgoSec, setLastServerPacketAgoSec] = useState<number | null>(null);
  const [lastServerPacketTone, setLastServerPacketTone] = useState<'dim' | 'normal' | 'amber'>('dim');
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

  const micDeviceIdRef = useRef(micDeviceId);
  micDeviceIdRef.current = micDeviceId;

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
  const hasSeenMicSignalRef = useRef(false);
  const durationTimerRef = useRef<number | null>(null);
  const telemetryTickTimerRef = useRef<number | null>(null);
  const noMicSignalTimerRef = useRef<number | null>(null);
  const lastServerPacketAtRef = useRef<number | null>(null);
  const turnRequestStartedAtRef = useRef<number | null>(null);
  const hasMeasuredAudioForTurnRef = useRef(false);
  const userWasSpeakingLocallyRef = useRef(false);
  const lastLocalSpeechAtRef = useRef<number | null>(null);
  const localSpeechStopTimerRef = useRef<number | null>(null);
  const modelLevelRef = useRef(0);
  const screenFramesSentRef = useRef(0);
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
      duplexClientRef.current?.sendAudioStop();
      logActivityEvent('info', 'Screen audio volume set to 0% while mic muted (Duplex 1)');
    }
  }, [logActivityEvent, screenAudioVolume]);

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

  // Keep mic muted when Push-to-Talk is enabled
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
          duplexClientRef.current?.sendAudioStop();
          logActivityEvent(
            'info',
            options.reason || 'Screen audio ended while mic muted (Duplex 1)'
          );
        }
      }
    },
    [logActivityEvent]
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
          'Screen share audio mixing active (Duplex 1)',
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
          'Screen share started (Video only — no audio shared)',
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
        duplexClientRef.current?.sendAudioStop();
        logActivityEvent('info', 'Switched to video-only share while mic muted (Duplex 1)');
      }
    },
    [logActivityEvent, pushNotice]
  );

  const clearWatchUiState = useCallback(() => {
    detachScreenAudioAndResetState({
      flushIfAllSilent: true,
      reason: 'Screen share ended while mic muted (Duplex 1)',
    });
    setWatchSource(null);
    setWatchStream(null);
    setWatchTrackLabel('');
    setLastSentFrame(null);
    screenFramesSentRef.current = 0;
  }, [detachScreenAudioAndResetState]);

  const stopScreenWatch = useCallback(() => {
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
    if (localSpeechStopTimerRef.current !== null) {
      window.clearTimeout(localSpeechStopTimerRef.current);
      localSpeechStopTimerRef.current = null;
    }
    clearNoMicSignalTimer();
  }, [clearNoMicSignalTimer]);

  const teardownCall = useCallback(
    (playEndChime = false) => {
      const wasActive = callActiveRef.current;
      const endedPersonaId = callPersonaIdRef.current;
      userEndedRef.current = true;
      callActiveRef.current = false;
      callPersonaIdRef.current = null;
      if (endedPersonaId) {
        onUpdateCaptionsRef.current(endedPersonaId, (prev) => finalizeAllOpenCaptions(prev, false));
      }
      hasPlayedJoinChimeRef.current = false;
      hasSeenMicSignalRef.current = false;
      modelLevelRef.current = 0;
      lastServerPacketAtRef.current = null;
      turnRequestStartedAtRef.current = null;
      hasMeasuredAudioForTurnRef.current = false;
      userWasSpeakingLocallyRef.current = false;
      lastLocalSpeechAtRef.current = null;
      isPttHoldingRef.current = false;
      setIsPttHoldingState(false);

      stopScreenWatch();
      releaseWakeLock();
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
      setUserLevel(0);
      setUserClipping(false);
      setModelLevel(0);
      setLastResponseLatencyMs(null);
    },
    [logActivityEvent, releaseWakeLock, stopScreenWatch, stopTimers]
  );

  // Cleanly end any active Duplex 1 call if the user switches personas
  const prevPersonaIdRef = useRef<string>(activePersona.id);
  useEffect(() => {
    if (prevPersonaIdRef.current !== activePersona.id) {
      prevPersonaIdRef.current = activePersona.id;
      if (callActiveRef.current) {
        teardownCall(false);
      }
      setErrorMessage(null);
    }
  }, [activePersona.id, teardownCall]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      teardownCall(false);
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
        onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
          appendTrackedCaption(prev, captionId, role, text, finished, undefined, transcriptId)
        );
      },
      onTranscriptStop: ({ transcriptId, captionId }) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
          finalizeTrackedCaption(prev, transcriptId || captionId, false)
        );
      },
      onInputTranscript: (text, finished) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
          appendCaptionDelta(prev, 'user', text, finished)
        );
      },
      onOutputTranscript: (text, finished) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        onUpdateCaptionsRef.current(targetPersonaId, (prev) =>
          appendCaptionDelta(prev, 'model', text, finished)
        );
      },
      onTurnInterrupted: (eventType) => {
        if (userEndedRef.current || duplexClientRef.current !== client) return;
        hasMeasuredAudioForTurnRef.current = false;
        audioEngineRef.current?.interruptPlayback();
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => finalizeAllOpenCaptions(prev, true));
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
        onUpdateCaptionsRef.current(targetPersonaId, (prev) => finalizeModelCaption(prev, false));
      },
      onPacketReceived: () => {
        lastServerPacketAtRef.current = Date.now();
        setLastServerPacketAgoSec(0);
        setLastServerPacketTone('dim');
      },
      onServerLog: (kind, message, detail) => {
        logActivityEvent(kind, message, detail);
      },
      onSessionEnded: ({ classified, wasCleanUserClose }) => {
        if (userEndedRef.current || wasCleanUserClose) return;
        setErrorMessage(classified.title);
        pushNotice({
          title: classified.title,
          detail: classified.detail,
          severity: classified.severity,
          action: classified.action,
        });
        teardownCall(false);
      },
    });

    duplexClientRef.current = client;
    client.connect({
      customApiKey: customApiKeyRef.current,
      systemInstruction:
        resolveSystemInstructionRef.current?.() ??
        composedSystemInstructionRef.current ??
        persona.systemInstruction,
      voiceName: persona.voiceName,
    });
  }, [armNoMicSignalCheck, logActivityEvent, pushNotice, teardownCall]);

  const startCall = useCallback(async () => {
    if (callActiveRef.current) return;

    const persona = activePersonaRef.current;
    setErrorMessage(null);
    setStatus('connecting');
    setDurationSeconds(0);
    setLastResponseLatencyMs(null);
    setLastServerPacketAgoSec(null);
    setLastServerPacketTone('dim');
    setNoMicSignalWarning(false);
    hasSeenMicSignalRef.current = false;
    hasPlayedJoinChimeRef.current = false;
    modelLevelRef.current = 0;
    lastServerPacketAtRef.current = null;
    turnRequestStartedAtRef.current = null;
    hasMeasuredAudioForTurnRef.current = false;
    userWasSpeakingLocallyRef.current = false;
    lastLocalSpeechAtRef.current = null;
    userEndedRef.current = false;
    callActiveRef.current = true;
    callPersonaIdRef.current = persona.id;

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
        setUserLevel(level);
        setUserClipping(isClipping);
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
        setModelLevel(level);
      },
      onModelSpeakingChange: (speaking) => {
        setIsModelSpeaking(speaking);
      },
    });
    engine.setOutputVolume(aiVolumeRef.current);
    engine.setMuted(isMutedRef.current);
    engine.setScreenAudioVolume(screenAudioVolumeRef.current);
    engine.setScreenAudioMuted(false);
    audioEngineRef.current = engine;

    try {
      // Stream steady 60ms 16kHz mono Int16LE PCM chunks (960 samples/chunk, exact 3:1 ratio from 48kHz)
      const { micLabel } = await engine.start(micDeviceIdRef.current, { targetChunkMs: 60 });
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
      teardownCall(false);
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
  }, [clearNoMicSignalTimer, logActivityEvent, openDuplexConnection, pushNotice, requestWakeLock, teardownCall]);

  const endCall = useCallback(() => {
    teardownCall(true);
  }, [teardownCall]);

  const reconnectCall = useCallback(() => {
    if (!callActiveRef.current || userEndedRef.current) return;
    audioEngineRef.current?.interruptPlayback();
    setStatus('reconnecting');
    setErrorMessage(null);
    logActivityEvent('connection', 'Reconnecting Duplex 1 session...');
    duplexClientRef.current?.disconnect();
    duplexClientRef.current = null;
    openDuplexConnection();
  }, [logActivityEvent, openDuplexConnection]);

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
      if (callActiveRef.current && statusRef.current === 'connected') {
        if (shouldFlushAudioStreamEnd(prevState, nextState)) {
          duplexClientRef.current?.sendAudioStop();
          logActivityEvent('info', 'Mic muted (Duplex 1)');
        } else {
          logActivityEvent('info', 'Mic muted (Duplex 1 — screen audio still live)');
        }
      }
    } else if (callActiveRef.current && statusRef.current === 'connected') {
      armNoMicSignalCheck();
    }
  }, [armNoMicSignalCheck, clearNoMicSignalTimer, logActivityEvent]);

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
        const nextState: AudioCaptureTransmissionState = {
          ...prevState,
          isMicMuted: nextMuted,
        };
        if (statusRef.current === 'connected' && shouldFlushAudioStreamEnd(prevState, nextState)) {
          duplexClientRef.current?.sendAudioStop();
        }
      }
    },
    [armNoMicSignalCheck, clearNoMicSignalTimer]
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
      duplexClientRef.current?.sendAudioStop();
      logActivityEvent('info', 'Screen audio muted while mic muted (Duplex 1)');
    } else {
      logActivityEvent(
        'vision',
        nextScreenMuted ? 'Screen audio muted (Duplex 1)' : 'Screen audio unmuted (Duplex 1)'
      );
    }
  }, [logActivityEvent]);

  const sendImageFrame = useCallback(
    (
      base64Jpeg: string,
      options?: {
        thumbnailDataUrl?: string;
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
            options.captionLabel ?? 'Shared a screen snapshot'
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

  const startVisionWatch = useCallback(
    async (source: VisionWatchSource, facingMode: CameraFacingMode = cameraFacingModeRef.current): Promise<void> => {
      if (!callActiveRef.current || statusRef.current !== 'connected') {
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
      const shouldRequestAudio = !isCamera && includeScreenAudioRef.current;
      try {
        screenFramesSentRef.current = 0;
        await controller.start({
          source,
          facingMode,
          includeAudio: shouldRequestAudio,
          intervalMs: DUPLEX_SCREEN_SHARE_INTERVAL_MS,
          quality: DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
          onFrame: (frame, isFirstFrame) => {
            screenFramesSentRef.current += 1;
            const sent = sendImageFrame(
              frame.base64,
              isFirstFrame
                ? {
                    thumbnailDataUrl: frame.thumbnailDataUrl,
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
              reason: 'Screen audio track ended while mic muted (Duplex 1)',
            });
            logActivityEvent('vision', 'Screen audio track ended (continuing video only)');
          },
          onStopped: () => {
            clearWatchUiState();
            logActivityEvent('vision', isCamera ? 'Camera share (1 FPS) ended' : 'Screen share (1 FPS) ended');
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
      }
    },
    [
      clearWatchUiState,
      detachScreenAudioAndResetState,
      logActivityEvent,
      pushNotice,
      sendImageFrame,
      syncCapturedScreenAudio,
    ]
  );

  const toggleWatchScreen = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'screen') {
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Sharing Screen (1 FPS)');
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
        if (isDisplayCaptureBlockedByPolicy(err)) {
          logActivityEvent(
            'warning',
            'Screen share blocked by iframe Permissions Policy',
            SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE
          );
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
      }
    },
    [logActivityEvent, pushNotice, syncCapturedScreenAudio]
  );

  const toggleWatchCamera = useCallback(async (): Promise<void> => {
    const controller = screenWatchRef.current;
    if (controller?.isWatching() && controller.getSource() === 'camera') {
      controller.stop();
      clearWatchUiState();
      logActivityEvent('vision', 'Stopped Camera Share (1 FPS)');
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

  const callPhase: CallPhase = (() => {
    if (status === 'idle') return 'idle';
    if (status === 'connecting') return 'connecting';
    if (status === 'reconnecting') return 'reconnecting';
    if (status === 'rolling_over') return 'rolling_over';
    if (modelLevel > MODEL_AUDIBLE_THRESHOLD) return 'speaking';
    return 'listening';
  })();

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
    userLevel,
    userClipping,
    modelLevel,
    activeMicName,
    noMicSignalWarning,
    durationSeconds,
    lastResponseLatencyMs,
    lastServerPacketAgoSec,
    lastServerPacketTone,
    activityEvents,
    errorMessage,
    startCall,
    endCall,
    reconnectCall,
    toggleMute,
    setPttHolding,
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
  };
}
