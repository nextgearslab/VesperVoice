import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  Database,
  Download,
  Eye,
  EyeOff,
  FileDown,
  Headphones,
  ImagePlus,
  KeyRound,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Snowflake,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  User,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  CSSProperties,
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react';
import { AudioCheckEngine } from '../audio/audioCheckEngine';
import type { RecordedMicClip } from '../audio/audioCheckEngine';
import { LIVE_MODEL_OPTIONS } from '../constants/defaultPrompt';
import type { LiveModelId } from '../constants/defaultPrompt';
import { AVATAR_COLOR_OPTIONS } from '../constants/personas';
import { normalizeAudioInputDevices } from '../utils/audioDevices';
import type { AudioInputOption } from '../utils/audioDevices';
import {
  buildBackupFilename,
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
  downloadBackupJson,
  mergeImportedPersonas,
  parseAndValidateBackupJson,
} from '../utils/backupTransfer';
import type { MergeImportResult } from '../utils/backupTransfer';
import { computeHonestMessageCounts, formatMessageCount } from '../utils/captions';
import {
  computeMicMeterReading,
  dbfsToMeterPercent,
  DEFAULT_MIC_PROCESSING_SETTINGS,
  diffAppliedMicProcessing,
  formatMicMeterDbfs,
  formatMicProcessingSummary,
  isDefaultMicProcessing,
  isRawMicProcessing,
  MIC_METER_CLIP_PEAK_DBFS,
  MIC_METER_CLIP_PERCENT,
  MIC_METER_FLOOR_DBFS,
  MIC_METER_LOUD_PERCENT,
  MIC_PROCESSING_SHORT_LABELS,
  micProcessingEquals,
  RAW_MIC_PROCESSING_SETTINGS,
  sanitizeMicProcessingSettings,
  smoothMicMeterDbfs,
  summarizeAppliedMicTrackSettings,
} from '../utils/micAudioSettings';
import type {
  ActiveMicCaptureSnapshot,
  MicMeterReading,
  MicMeterSample,
  MicMeterZone,
  MicProcessingKey,
  MicProcessingSettings,
} from '../utils/micAudioSettings';
import {
  createInitialMicTestMuteState,
  formatMicTestDuration,
  formatMidCallMicTestError,
  MIC_TEST_MAX_DURATION_MS,
  transitionMicTestMuteState,
} from '../utils/micTest';
import type { MicTestMuteEvent, MicTestMuteState } from '../utils/micTest';
import {
  estimateDataUrlDecodedBytes,
  getReadableUserAccentColor,
  PERSONA_AVATAR_ICONS,
  resizeAvatarImageFile,
  sanitizeAvatarIcon,
} from '../utils/personaAvatar';
import type { PersonaAvatarIconId } from '../utils/personaAvatar';
import type { Persona, PersonaStoreState } from '../utils/personaStorage';
import { changeAccountPassword } from '../utils/syncClient';
import type { AuthUser } from '../utils/syncClient';
import {
  hasCustomUserProfileAppearance,
  PASSWORD_MIN_LENGTH,
  toPersonaAvatarProps,
  validatePasswordChange,
} from '../utils/userProfile';
import type { UserAvatarType, UserProfileAppearance } from '../utils/userProfile';
import { hexToRgba } from '../utils/visualizerMath';
import { PERSONA_ICON_COMPONENTS, PersonaAvatar } from './PersonaAvatar';

export type SettingsTab = 'profile' | 'account' | 'call' | 'voice' | 'backups';

interface SettingsTabMeta {
  id: SettingsTab;
  label: string;
  shortLabel: string;
  icon: typeof User;
}

const SETTINGS_TABS: readonly SettingsTabMeta[] = [
  { id: 'profile', label: 'Profile', shortLabel: 'Profile', icon: User },
  { id: 'account', label: 'Account', shortLabel: 'Account', icon: Shield },
  { id: 'call', label: 'Call & Engine', shortLabel: 'Call', icon: SlidersHorizontal },
  { id: 'voice', label: 'Voice & Audio', shortLabel: 'Audio', icon: Mic },
  { id: 'backups', label: 'Data & Backups', shortLabel: 'Backups', icon: Database },
];

const DEFAULT_PREVIEW_ACCENT = '#5865F2';

function extractClipboardImageFile(clipboardData: DataTransfer | null): File | null {
  if (!clipboardData) return null;
  const items = clipboardData.items;
  if (items) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }
  const files = clipboardData.files;
  if (files) {
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (file && file.type.startsWith('image/')) {
        return file;
      }
    }
  }
  return null;
}

interface SettingsDrawerProps {
  isOpen: boolean;
  initialTab?: SettingsTab;
  customApiKey: string;
  liveModel: LiveModelId;
  micDeviceId: string;
  micProcessing?: MicProcessingSettings;
  activeMicCapture?: ActiveMicCaptureSnapshot | null;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  alwaysShowTelemetry: boolean;
  snowfallEnabled: boolean;
  muteKeepaliveEnabled: boolean;
  userProfile: UserProfileAppearance;
  authUser?: AuthUser | null;
  personaStore: PersonaStoreState;
  activePersona: Persona;
  isCallActive: boolean;
  isCallMuted?: boolean;
  onSetCallMuted?: (muted: boolean, options?: { silent?: boolean }) => void;
  isSwitchingMic?: boolean;
  onSwitchMicNow?: (
    deviceId: string,
    micProcessing?: MicProcessingSettings
  ) => Promise<boolean>;
  authEnabled?: boolean;
  hasSavedServerApiKey?: boolean;
  savedApiKeyPreview?: string | null;
  buildStamp?: { buildSha: string; buildTime: string; dbConnected?: boolean };
  onClearSavedServerApiKey?: () => void;
  onEditActivePersona: () => void;
  onClose: () => void;
  onChangeLiveModel: (model: LiveModelId) => void;
  onChangeMicDeviceId: (deviceId: string) => void;
  onChangeMicProcessing?: (settings: MicProcessingSettings) => void;
  onChangeCallPreferences: (patch: {
    googleSearchEnabled?: boolean;
    pushToTalkEnabled?: boolean;
    callChimesEnabled?: boolean;
    alwaysShowTelemetry?: boolean;
    snowfallEnabled?: boolean;
    muteKeepaliveEnabled?: boolean;
  }) => void;
  onExportAllBackup?: () => Promise<void> | void;
  onExportSingleBackup?: (persona: Persona) => Promise<void> | void;
  onImportBackup: (result: MergeImportResult) => Promise<void> | void;
  onNotifyToast: (message: string) => void;
  onSave: (payload: {
    customApiKey: string;
    liveModel: LiveModelId;
    micDeviceId: string;
    userAvatarType: UserAvatarType;
    userAvatarValue: string | null;
    userAccentColor: string | null;
  }) => void;
}

export function SettingsDrawer({
  isOpen,
  initialTab = 'call',
  customApiKey,
  liveModel,
  micDeviceId,
  micProcessing = DEFAULT_MIC_PROCESSING_SETTINGS,
  activeMicCapture = null,
  googleSearchEnabled,
  pushToTalkEnabled,
  callChimesEnabled,
  alwaysShowTelemetry,
  snowfallEnabled,
  muteKeepaliveEnabled,
  userProfile,
  authUser = null,
  personaStore,
  activePersona,
  isCallActive,
  isCallMuted = false,
  onSetCallMuted,
  isSwitchingMic = false,
  onSwitchMicNow,
  authEnabled = false,
  hasSavedServerApiKey = false,
  savedApiKeyPreview = null,
  buildStamp,
  onClearSavedServerApiKey,
  onEditActivePersona,
  onClose,
  onChangeLiveModel,
  onChangeMicDeviceId,
  onChangeMicProcessing,
  onChangeCallPreferences,
  onExportAllBackup,
  onExportSingleBackup,
  onImportBackup,
  onNotifyToast,
  onSave,
}: SettingsDrawerProps) {
  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pointerDownOnDialogBackdropRef = useRef(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioCheckRef = useRef<AudioCheckEngine | null>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const recordedUrlRef = useRef<string | null>(null);
  const hearMyselfRef = useRef(false);
  const wasOpenRef = useRef(false);
  const isOpenRef = useRef(isOpen);
  const isCallActiveRef = useRef(isCallActive);
  const isCallMutedRef = useRef(isCallMuted);
  const onSetCallMutedRef = useRef(onSetCallMuted);
  const prevCallActiveRef = useRef(isCallActive);
  const micTestMuteStateRef = useRef<MicTestMuteState>(createInitialMicTestMuteState());
  const micTestOpSeqRef = useRef(0);
  const activeTabRef = useRef<SettingsTab>(initialTab);

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [isCallMutedByTest, setIsCallMutedByTest] = useState(false);
  activeTabRef.current = activeTab;
  isOpenRef.current = isOpen;
  isCallActiveRef.current = isCallActive;
  isCallMutedRef.current = isCallMuted;
  onSetCallMutedRef.current = onSetCallMuted;

  // Draft settings (committed on "Save Settings")
  const [draftApiKey, setDraftApiKey] = useState(customApiKey);
  const [draftLiveModel, setDraftLiveModel] = useState<LiveModelId>(liveModel);
  const [draftMicDeviceId, setDraftMicDeviceId] = useState(micDeviceId);
  const [draftMicProcessing, setDraftMicProcessing] = useState<MicProcessingSettings>(() =>
    sanitizeMicProcessingSettings(micProcessing)
  );
  const [showApiKey, setShowApiKey] = useState(false);

  // Draft Profile state (committed on "Save Settings")
  const [draftAvatarType, setDraftAvatarType] = useState<UserAvatarType>(userProfile.avatarType);
  const [draftAvatarIcon, setDraftAvatarIcon] = useState<PersonaAvatarIconId>(
    () => sanitizeAvatarIcon(userProfile.avatarValue) ?? 'sparkles'
  );
  const [draftAvatarImageUrl, setDraftAvatarImageUrl] = useState<string | null>(
    userProfile.avatarType === 'image' ? userProfile.avatarValue : null
  );
  const [draftAccentColor, setDraftAccentColor] = useState<string | null>(userProfile.accentColor);
  const [isProcessingAvatar, setIsProcessingAvatar] = useState(false);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);

  // Account tab: Change Password state (saves immediately via POST /api/auth/change-password)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // Audio Check & Mic Test (Record & Playback) state
  const [audioDevices, setAudioDevices] = useState<AudioInputOption[]>([]);
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [hearMyself, setHearMyself] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micMeterReading, setMicMeterReading] = useState<MicMeterReading>({
    percent: 0,
    dbfs: MIC_METER_FLOOR_DBFS,
    peakDbfs: MIC_METER_FLOOR_DBFS,
    zone: 'idle',
  });
  const smoothedMeterDbfsRef = useRef<number>(MIC_METER_FLOOR_DBFS);
  const smoothedPeakDbfsRef = useRef<number>(MIC_METER_FLOOR_DBFS);
  const lastMeterFrameAtRef = useRef<number | null>(null);
  const [testMicCapture, setTestMicCapture] = useState<ActiveMicCaptureSnapshot | null>(null);
  const [isPlayingTone, setIsPlayingTone] = useState(false);
  const [audioCheckError, setAudioCheckError] = useState<string | null>(null);

  const [isRecordingMic, setIsRecordingMic] = useState(false);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);
  const [recordedClip, setRecordedClip] = useState<{
    url: string;
    durationMs: number;
    mimeType: string;
  } | null>(null);
  const [isPlayingRecording, setIsPlayingRecording] = useState(false);
  const [playbackCurrentMs, setPlaybackCurrentMs] = useState(0);
  const [micRecordError, setMicRecordError] = useState<string | null>(null);

  // Backup & Transfer state
  const [importError, setImportError] = useState<string | null>(null);
  const [isExportingAll, setIsExportingAll] = useState(false);
  const [isExportingSingle, setIsExportingSingle] = useState(false);
  const [isImportingBackup, setIsImportingBackup] = useState(false);

  hearMyselfRef.current = hearMyself;

  const getAudioCheckEngine = useCallback(() => {
    if (!audioCheckRef.current) {
      audioCheckRef.current = new AudioCheckEngine();
    }
    return audioCheckRef.current;
  }, []);

  const applyMicTestMuteEvent = useCallback((event: MicTestMuteEvent) => {
    const { nextState, callMuteAction } = transitionMicTestMuteState(
      micTestMuteStateRef.current,
      event
    );
    micTestMuteStateRef.current = nextState;
    setIsCallMutedByTest(nextState.didAutoMute);
    if (callMuteAction !== null) {
      onSetCallMutedRef.current?.(callMuteAction, { silent: true });
    }
  }, []);

  const stopPlayback = useCallback(() => {
    const audio = playbackAudioRef.current;
    if (audio) {
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        // Ignore media element errors
      }
      audio.onended = null;
      audio.ontimeupdate = null;
      audio.onerror = null;
      playbackAudioRef.current = null;
    }
    setIsPlayingRecording(false);
    setPlaybackCurrentMs(0);
  }, []);

  const clearRecordedClip = useCallback(
    (releaseMute = true) => {
      stopPlayback();
      if (recordedUrlRef.current) {
        try {
          URL.revokeObjectURL(recordedUrlRef.current);
        } catch {
          // Ignore revoke error
        }
        recordedUrlRef.current = null;
      }
      setRecordedClip(null);
      setRecordingElapsedMs(0);
      if (releaseMute && micTestMuteStateRef.current.phase === 'playback') {
        applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      }
    },
    [applyMicTestMuteEvent, stopPlayback]
  );

  const resetMicMeter = useCallback(() => {
    smoothedMeterDbfsRef.current = MIC_METER_FLOOR_DBFS;
    smoothedPeakDbfsRef.current = MIC_METER_FLOOR_DBFS;
    lastMeterFrameAtRef.current = null;
    setMicLevel(0);
    setMicMeterReading((prev) =>
      prev.percent === 0 && prev.zone === 'idle' && prev.dbfs === MIC_METER_FLOOR_DBFS
        ? prev
        : {
            percent: 0,
            dbfs: MIC_METER_FLOOR_DBFS,
            peakDbfs: MIC_METER_FLOOR_DBFS,
            zone: 'idle',
          }
    );
  }, []);

  const handleMicMeterSample = useCallback((sample: MicMeterSample) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dtMs =
      lastMeterFrameAtRef.current === null ? 16.67 : Math.max(0, Math.min(100, now - lastMeterFrameAtRef.current));
    lastMeterFrameAtRef.current = now;

    const raw = computeMicMeterReading(sample.rms, sample.peak);
    const nextDbfs = smoothMicMeterDbfs(smoothedMeterDbfsRef.current, raw.dbfs, dtMs);
    const nextPeakDbfs = smoothMicMeterDbfs(smoothedPeakDbfsRef.current, raw.peakDbfs, dtMs);
    smoothedMeterDbfsRef.current = nextDbfs;
    smoothedPeakDbfsRef.current = nextPeakDbfs;

    const percent = dbfsToMeterPercent(nextDbfs);
    let zone: MicMeterZone = 'idle';
    if (percent >= MIC_METER_CLIP_PERCENT || nextPeakDbfs >= MIC_METER_CLIP_PEAK_DBFS) {
      zone = 'clip';
    } else if (percent >= MIC_METER_LOUD_PERCENT) {
      zone = 'loud';
    } else if (percent > 0) {
      zone = 'good';
    }
    const roundedDbfs = Math.round(nextDbfs * 10) / 10;
    const roundedPeakDbfs = Math.round(nextPeakDbfs * 10) / 10;

    setMicMeterReading((prev) => {
      if (
        prev.percent === percent &&
        prev.zone === zone &&
        Math.round(prev.dbfs) === Math.round(roundedDbfs)
      ) {
        return prev;
      }
      return { percent, dbfs: roundedDbfs, peakDbfs: roundedPeakDbfs, zone };
    });
  }, []);

  const stopMicHardware = useCallback(() => {
    micTestOpSeqRef.current += 1;
    audioCheckRef.current?.stopAll();
    setIsTestingMic(false);
    setIsRecordingMic(false);
    resetMicMeter();
    setTestMicCapture(null);
    setIsPlayingTone(false);
    setRecordingElapsedMs(0);
  }, [resetMicMeter]);

  const cleanupAllMedia = useCallback(() => {
    stopMicHardware();
    clearRecordedClip(false);
    applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
  }, [applyMicTestMuteEvent, clearRecordedClip, stopMicHardware]);

  const playRecordedClipUrl = useCallback(
    (url: string) => {
      // Switching into playback stops any live/recording test without releasing auto-mute
      stopMicHardware();
      stopPlayback();
      setMicRecordError(null);

      applyMicTestMuteEvent({
        type: 'start',
        phase: 'playback',
        isCallActive: isCallActiveRef.current,
        isCallMuted: isCallMutedRef.current,
      });

      const audio = new Audio(url);
      playbackAudioRef.current = audio;

      audio.ontimeupdate = () => {
        setPlaybackCurrentMs(Math.round(audio.currentTime * 1000));
      };
      audio.onended = () => {
        setIsPlayingRecording(false);
        setPlaybackCurrentMs(0);
        if (playbackAudioRef.current === audio) {
          playbackAudioRef.current = null;
        }
        if (micTestMuteStateRef.current.phase === 'playback') {
          applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
        }
      };
      audio.onerror = () => {
        setIsPlayingRecording(false);
        setPlaybackCurrentMs(0);
        if (playbackAudioRef.current === audio) {
          playbackAudioRef.current = null;
        }
        setMicRecordError('Could not play back the recorded clip in this browser.');
        if (micTestMuteStateRef.current.phase === 'playback') {
          applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
        }
      };

      setIsPlayingRecording(true);
      void audio.play().catch(() => {
        setIsPlayingRecording(false);
        setPlaybackCurrentMs(0);
        if (playbackAudioRef.current === audio) {
          playbackAudioRef.current = null;
        }
        setMicRecordError('Playback was blocked. Tap Play to listen to your recording.');
        if (micTestMuteStateRef.current.phase === 'playback') {
          applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
        }
      });
    },
    [applyMicTestMuteEvent, stopMicHardware, stopPlayback]
  );

  const attachAndPlayClip = useCallback(
    (clip: RecordedMicClip, autoPlay: boolean) => {
      clearRecordedClip(false);
      const url = URL.createObjectURL(clip.blob);
      recordedUrlRef.current = url;
      setRecordedClip({
        url,
        durationMs: Math.max(100, clip.durationMs),
        mimeType: clip.mimeType,
      });
      if (autoPlay) {
        playRecordedClipUrl(url);
      } else {
        applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      }
    },
    [applyMicTestMuteEvent, clearRecordedClip, playRecordedClipUrl]
  );

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      setAudioDevices([]);
      return;
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices(normalizeAudioInputDevices(list));
    } catch {
      // Ignore transient enumeration errors
    }
  }, []);

  // Reset drafts cleanly on open transition and tear down all media on close
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      setActiveTab(initialTab);
      setDraftApiKey(authEnabled ? '' : customApiKey);
      setDraftLiveModel(liveModel);
      setDraftMicDeviceId(micDeviceId);
      setDraftMicProcessing(sanitizeMicProcessingSettings(micProcessing));
      setShowApiKey(false);

      setDraftAvatarType(userProfile.avatarType);
      setDraftAvatarIcon(sanitizeAvatarIcon(userProfile.avatarValue) ?? 'sparkles');
      setDraftAvatarImageUrl(userProfile.avatarType === 'image' ? userProfile.avatarValue : null);
      setDraftAccentColor(userProfile.accentColor);
      setAvatarUploadError(null);
      setIsProcessingAvatar(false);

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setPasswordError(null);
      setPasswordSuccess(null);
      setIsUpdatingPassword(false);

      setAudioCheckError(null);
      setMicRecordError(null);
      setImportError(null);
      void refreshDevices();
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      cleanupAllMedia();
    }
  }, [
    isOpen,
    initialTab,
    authEnabled,
    customApiKey,
    liveModel,
    micDeviceId,
    micProcessing,
    userProfile,
    refreshDevices,
    cleanupAllMedia,
  ]);

  // Sync native top-layer <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    }
  }, [isOpen]);

  // Stop all mic test & playback whenever leaving the Voice & Audio tab
  useEffect(() => {
    if (isOpen && activeTab !== 'voice') {
      cleanupAllMedia();
    }
  }, [isOpen, activeTab, cleanupAllMedia]);

  // Handle remote call end while a mic test is running without touching dead call mute state
  useEffect(() => {
    const wasActive = prevCallActiveRef.current;
    prevCallActiveRef.current = isCallActive;
    if (wasActive && !isCallActive) {
      applyMicTestMuteEvent({ type: 'call_ended' });
    }
  }, [isCallActive, applyMicTestMuteEvent]);

  // Live updates when microphones are plugged/unplugged while modal is open
  useEffect(() => {
    if (!isOpen || !navigator.mediaDevices?.addEventListener) return;
    const handleDeviceChange = () => {
      void refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [isOpen, refreshDevices]);

  // Guarantee cleanup on unmount
  useEffect(() => {
    return () => {
      micTestOpSeqRef.current += 1;
      audioCheckRef.current?.stopAll();
      if (playbackAudioRef.current) {
        try {
          playbackAudioRef.current.pause();
        } catch {
          // Ignore
        }
        playbackAudioRef.current = null;
      }
      if (recordedUrlRef.current) {
        try {
          URL.revokeObjectURL(recordedUrlRef.current);
        } catch {
          // Ignore
        }
        recordedUrlRef.current = null;
      }
      const { nextState, callMuteAction } = transitionMicTestMuteState(
        micTestMuteStateRef.current,
        { type: 'stop', isCallActive: isCallActiveRef.current }
      );
      micTestMuteStateRef.current = nextState;
      if (callMuteAction !== null) {
        onSetCallMutedRef.current?.(callMuteAction, { silent: true });
      }
    };
  }, []);

  const processAvatarFile = useCallback(async (file: File) => {
    setAvatarUploadError(null);
    setIsProcessingAvatar(true);
    try {
      const compressed = await resizeAvatarImageFile(file);
      setDraftAvatarImageUrl(compressed);
      setDraftAvatarType('image');
    } catch (err) {
      setAvatarUploadError(
        err instanceof Error ? err.message : 'Could not process image.'
      );
    } finally {
      setIsProcessingAvatar(false);
    }
  }, []);

  // Guardrail #2: Ctrl+V clipboard image paste runs ONLY when modal is open AND Profile tab is active
  // and only intercepts image clipboard items so normal text pasting is untouched.
  useEffect(() => {
    if (!isOpen || activeTab !== 'profile') return;
    const handleWindowPaste = (event: ClipboardEvent) => {
      const imageFile = extractClipboardImageFile(event.clipboardData);
      if (!imageFile) return;
      event.preventDefault();
      void processAvatarFile(imageFile);
    };
    window.addEventListener('paste', handleWindowPaste);
    return () => window.removeEventListener('paste', handleWindowPaste);
  }, [isOpen, activeTab, processAvatarFile]);

  const handleCloseModal = useCallback(() => {
    cleanupAllMedia();
    onClose();
  }, [cleanupAllMedia, onClose]);

  const handleDialogClose = useCallback(() => {
    // Handles Esc, closedby="any" light dismiss, and browser close events
    cleanupAllMedia();
    if (isOpen) {
      onClose();
    }
  }, [cleanupAllMedia, isOpen, onClose]);

  const handleDialogPointerDown = (event: ReactMouseEvent<HTMLDialogElement>) => {
    pointerDownOnDialogBackdropRef.current = event.target === event.currentTarget;
  };

  const handleDialogPointerUp = (event: ReactMouseEvent<HTMLDialogElement>) => {
    const shouldClose =
      pointerDownOnDialogBackdropRef.current && event.target === event.currentTarget;
    pointerDownOnDialogBackdropRef.current = false;
    if (shouldClose) {
      handleCloseModal();
    }
  };

  const handleSelectTab = (nextTab: SettingsTab) => {
    if (nextTab === activeTab) return;
    if (activeTab === 'voice') {
      cleanupAllMedia();
    }
    setActiveTab(nextTab);
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = SETTINGS_TABS.length;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % count;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + count) % count;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = count - 1;
    }
    if (nextIdx === null) return;
    event.preventDefault();
    const target = SETTINGS_TABS[nextIdx];
    handleSelectTab(target.id);
    tabRefs.current[nextIdx]?.focus();
  };

  const handleAvatarFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await processAvatarFile(file);
  };

  const handleProfileAreaPaste = (event: ReactClipboardEvent<HTMLElement>) => {
    if (activeTabRef.current !== 'profile') return;
    const imageFile = extractClipboardImageFile(event.clipboardData);
    if (!imageFile) return;
    event.preventDefault();
    event.stopPropagation();
    void processAvatarFile(imageFile);
  };

  const handleChangePasswordSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    const validation = validatePasswordChange({
      currentPassword,
      newPassword,
      confirmPassword,
    });
    if (!validation.ok) {
      setPasswordError(validation.error);
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const res = await changeAccountPassword({
        currentPassword: validation.currentPassword,
        newPassword: validation.newPassword,
        confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      const revoked = res.revokedOtherSessions ?? 0;
      const suffix =
        revoked > 0
          ? ` Signed out ${revoked} other ${revoked === 1 ? 'session' : 'sessions'}.`
          : ' Your current session stayed signed in.';
      setPasswordSuccess(`Password updated.${suffix}`);
      onNotifyToast('Account password updated.');
    } catch (err) {
      setPasswordError(
        err instanceof Error ? err.message : 'Could not update password. Please try again.'
      );
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  // ---- Audio Check & Mic Test handlers ----

  const startMicTestForDevice = async (
    targetDeviceId: string,
    loopback: boolean,
    targetProcessing: MicProcessingSettings = draftMicProcessing
  ) => {
    setAudioCheckError(null);
    setMicRecordError(null);
    setTestMicCapture(null);
    clearRecordedClip(false);
    const opSeq = ++micTestOpSeqRef.current;

    // Auto-mute cleanly before/as the test starts so nothing leaks to the active call
    applyMicTestMuteEvent({
      type: 'start',
      phase: 'live',
      isCallActive: isCallActiveRef.current,
      isCallMuted: isCallMutedRef.current,
    });

    try {
      const engine = getAudioCheckEngine();
      engine.cancelMicRecording();
      setIsRecordingMic(false);
      const captureSnapshot = await engine.startMicTest({
        deviceId: targetDeviceId,
        micProcessing: targetProcessing,
        loopback,
        onLevel: (level) => {
          setMicLevel(level);
        },
        onMeter: handleMicMeterSample,
      });
      // Close/tab-switch/supersede guard while getUserMedia was pending
      if (
        opSeq !== micTestOpSeqRef.current ||
        !isOpenRef.current ||
        activeTabRef.current !== 'voice'
      ) {
        engine.stopMicTest();
        if (opSeq === micTestOpSeqRef.current) {
          setIsTestingMic(false);
          resetMicMeter();
          setTestMicCapture(null);
          applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
        }
        return;
      }
      setTestMicCapture(captureSnapshot);
      setIsTestingMic(true);
      void refreshDevices();
    } catch (err) {
      if (opSeq !== micTestOpSeqRef.current) return;
      audioCheckRef.current?.stopMicTest();
      setIsTestingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      const baseMsg = err instanceof Error ? err.message : 'Could not access microphone.';
      setAudioCheckError(formatMidCallMicTestError(baseMsg, isCallActiveRef.current, err));
    }
  };

  const handleToggleMicTest = () => {
    if (isTestingMic) {
      micTestOpSeqRef.current += 1;
      audioCheckRef.current?.stopMicTest();
      setIsTestingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      return;
    }
    void startMicTestForDevice(draftMicDeviceId, hearMyselfRef.current, draftMicProcessing);
  };

  const handleToggleHearMyself = () => {
    setHearMyself((prev) => {
      const next = !prev;
      if (isTestingMic) {
        audioCheckRef.current?.setLoopback(next);
      }
      return next;
    });
  };

  const handleStartMicRecording = async () => {
    setAudioCheckError(null);
    setMicRecordError(null);
    clearRecordedClip(false);
    setIsTestingMic(false);
    resetMicMeter();
    setTestMicCapture(null);
    setRecordingElapsedMs(0);

    const opSeq = ++micTestOpSeqRef.current;

    // Auto-mute cleanly before/as recording starts so nothing leaks to the active call
    applyMicTestMuteEvent({
      type: 'start',
      phase: 'recording',
      isCallActive: isCallActiveRef.current,
      isCallMuted: isCallMutedRef.current,
    });

    try {
      const engine = getAudioCheckEngine();
      const captureSnapshot = await engine.startMicRecording({
        deviceId: draftMicDeviceId,
        micProcessing: draftMicProcessing,
        maxDurationMs: MIC_TEST_MAX_DURATION_MS,
        onLevel: (level) => setMicLevel(level),
        onMeter: handleMicMeterSample,
        onElapsed: (elapsedMs) => setRecordingElapsedMs(elapsedMs),
        onAutoStopped: (clip) => {
          setIsRecordingMic(false);
          resetMicMeter();
          setTestMicCapture(null);
          attachAndPlayClip(clip, true);
        },
        onError: (msg) => {
          setIsRecordingMic(false);
          resetMicMeter();
          setTestMicCapture(null);
          setMicRecordError(msg);
          if (micTestMuteStateRef.current.phase === 'recording') {
            applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
          }
        },
      });
      // Close/tab-switch/supersede guard while getUserMedia was pending
      if (
        opSeq !== micTestOpSeqRef.current ||
        !isOpenRef.current ||
        activeTabRef.current !== 'voice'
      ) {
        engine.cancelMicRecording();
        if (opSeq === micTestOpSeqRef.current) {
          setIsRecordingMic(false);
          resetMicMeter();
          setTestMicCapture(null);
          applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
        }
        return;
      }
      setTestMicCapture(captureSnapshot);
      setIsRecordingMic(true);
      void refreshDevices();
    } catch (err) {
      if (opSeq !== micTestOpSeqRef.current) return;
      audioCheckRef.current?.cancelMicRecording();
      setIsRecordingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      const baseMsg = err instanceof Error ? err.message : 'Could not start recording.';
      setMicRecordError(formatMidCallMicTestError(baseMsg, isCallActiveRef.current, err));
    }
  };

  const handleStopAndPlayRecording = async () => {
    const engine = audioCheckRef.current;
    if (!engine) return;
    setIsRecordingMic(false);
    resetMicMeter();
    setTestMicCapture(null);
    const clip = await engine.stopMicRecording();
    if (!isOpenRef.current || activeTabRef.current !== 'voice') {
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      return;
    }
    if (clip) {
      attachAndPlayClip(clip, true);
    } else if (micTestMuteStateRef.current.phase === 'recording') {
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
    }
  };

  const handleTogglePlayback = () => {
    if (!recordedClip) return;
    if (isPlayingRecording) {
      stopPlayback();
      if (micTestMuteStateRef.current.phase === 'playback') {
        applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
      }
      return;
    }
    playRecordedClipUrl(recordedClip.url);
  };

  const handleSelectMicDevice = (nextDeviceId: string) => {
    setDraftMicDeviceId(nextDeviceId);
    onChangeMicDeviceId(nextDeviceId);
    if (isRecordingMic) {
      micTestOpSeqRef.current += 1;
      audioCheckRef.current?.cancelMicRecording();
      setIsRecordingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      setRecordingElapsedMs(0);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
    }
    if (isTestingMic) {
      void startMicTestForDevice(nextDeviceId, hearMyselfRef.current, draftMicProcessing);
    }
  };

  const handleUpdateMicProcessing = (next: MicProcessingSettings) => {
    const sanitized = sanitizeMicProcessingSettings(next);
    setDraftMicProcessing(sanitized);
    onChangeMicProcessing?.(sanitized);
    if (isRecordingMic) {
      micTestOpSeqRef.current += 1;
      audioCheckRef.current?.cancelMicRecording();
      setIsRecordingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      setRecordingElapsedMs(0);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
    }
    if (isTestingMic) {
      void startMicTestForDevice(draftMicDeviceId, hearMyselfRef.current, sanitized);
    }
  };

  const handleToggleMicProcessingKey = (key: MicProcessingKey) => {
    handleUpdateMicProcessing({
      ...draftMicProcessing,
      [key]: !draftMicProcessing[key],
    });
  };

  const handleSwitchMicNowClick = async () => {
    if (!onSwitchMicNow || !isCallActive || isSwitchingMic) return;
    // Cleanly stop any in-progress mic test/recording before hot-swapping the live call mic
    if (isTestingMic || isRecordingMic || isPlayingRecording) {
      micTestOpSeqRef.current += 1;
      stopPlayback();
      audioCheckRef.current?.stopAll();
      setIsTestingMic(false);
      setIsRecordingMic(false);
      resetMicMeter();
      setTestMicCapture(null);
      setRecordingElapsedMs(0);
      applyMicTestMuteEvent({ type: 'stop', isCallActive: isCallActiveRef.current });
    }
    const ok = await onSwitchMicNow(draftMicDeviceId, draftMicProcessing);
    if (ok) {
      onNotifyToast('Applied mic & filter settings live without dropping the call.');
    }
  };

  const handlePlaySpeakerTone = () => {
    setAudioCheckError(null);
    const engine = getAudioCheckEngine();
    if (isPlayingTone) {
      engine.stopSpeakerTestTone();
      setIsPlayingTone(false);
      return;
    }
    setIsPlayingTone(true);
    void engine
      .playSpeakerTestTone(() => {
        setIsPlayingTone(false);
      })
      .catch(() => {
        setIsPlayingTone(false);
        setAudioCheckError('Could not play speaker test tone.');
      });
  };

  const handleSelectLiveModel = (nextModel: LiveModelId) => {
    setDraftLiveModel(nextModel);
    onChangeLiveModel(nextModel);
  };

  const handleSaveAllSettings = () => {
    cleanupAllMedia();
    const resolvedAvatarType: UserAvatarType =
      draftAvatarType === 'image' && draftAvatarImageUrl
        ? 'image'
        : draftAvatarType === 'icon'
          ? 'icon'
          : 'letter';
    const resolvedAvatarValue: string | null =
      resolvedAvatarType === 'image'
        ? draftAvatarImageUrl
        : resolvedAvatarType === 'icon'
          ? draftAvatarIcon
          : null;

    onSave({
      customApiKey: draftApiKey.trim(),
      liveModel: draftLiveModel,
      micDeviceId: draftMicDeviceId,
      userAvatarType: resolvedAvatarType,
      userAvatarValue: resolvedAvatarValue,
      userAccentColor: draftAccentColor,
    });
    onClose();
  };

  // ---- Backup & Transfer handlers ----

  const handleExportAll = async () => {
    if (isExportingAll) return;
    setImportError(null);
    setIsExportingAll(true);
    try {
      if (onExportAllBackup) {
        await onExportAllBackup();
      } else {
        const payload = buildFullBackupPayload(personaStore);
        const filename = buildBackupFilename('full');
        downloadBackupJson(filename, payload);
        const count = payload.personas.length;
        onNotifyToast(
          `Exported ${count} ${count === 1 ? 'persona' : 'personas'} (API key excluded).`
        );
      }
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Could not export full account backup.'
      );
    } finally {
      setIsExportingAll(false);
    }
  };

  const handleExportCurrentChat = async () => {
    if (isExportingSingle) return;
    setImportError(null);
    setIsExportingSingle(true);
    try {
      if (onExportSingleBackup) {
        await onExportSingleBackup(activePersona);
      } else {
        const payload = buildSingleChatBackupPayload(activePersona);
        const filename = buildBackupFilename('single', activePersona.name);
        downloadBackupJson(filename, payload);
        onNotifyToast(`Exported ${activePersona.name}'s chat & persona (API key excluded).`);
      }
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : `Could not export ${activePersona.name} backup.`
      );
    } finally {
      setIsExportingSingle(false);
    }
  };

  const handleImportFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || isImportingBackup) return;

    setImportError(null);
    setIsImportingBackup(true);
    try {
      const rawText = await file.text();
      const parsed = parseAndValidateBackupJson(rawText);
      if (!parsed.ok) {
        setImportError(parsed.error);
        return;
      }
      const merged = mergeImportedPersonas(personaStore, parsed);
      await onImportBackup(merged);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Could not read or import the selected file.'
      );
    } finally {
      setIsImportingBackup(false);
    }
  };

  // ---- Derived UI values ----

  const hasCustomKey = draftApiKey.trim().length > 0;
  const displayUsername = authUser?.username ?? 'You';
  const previewProfile: UserProfileAppearance = {
    avatarType:
      draftAvatarType === 'image' && draftAvatarImageUrl
        ? 'image'
        : draftAvatarType === 'icon'
          ? 'icon'
          : 'letter',
    avatarValue:
      draftAvatarType === 'image'
        ? draftAvatarImageUrl
        : draftAvatarType === 'icon'
          ? draftAvatarIcon
          : null,
    accentColor: draftAccentColor,
  };
  const hasPreviewCustomization = hasCustomUserProfileAppearance(previewProfile);
  const previewAvatarProps = toPersonaAvatarProps(previewProfile);
  const effectivePreviewColor = draftAccentColor ?? DEFAULT_PREVIEW_ACCENT;
  const readablePreviewAccent = draftAccentColor
    ? getReadableUserAccentColor(draftAccentColor)
    : '#F2F3F5';
  const uploadedAvatarKb = draftAvatarImageUrl
    ? Math.max(1, Math.round(estimateDataUrlDecodedBytes(draftAvatarImageUrl) / 1024))
    : null;

  const selectedDeviceMissing =
    draftMicDeviceId.length > 0 &&
    !audioDevices.some((device) => device.deviceId === draftMicDeviceId);

  const meterPercent = isTestingMic || isRecordingMic
    ? micMeterReading.percent
    : Math.min(100, Math.round(micLevel * 100));
  const meterZone: MicMeterZone = micMeterReading.zone;
  const meterFillColor =
    meterZone === 'clip'
      ? 'bg-[#DA373C]'
      : meterZone === 'loud'
        ? 'bg-[#F0B232]'
        : 'bg-[#23A55A]';
  const meterDbfsTextColor =
    meterZone === 'clip'
      ? 'text-[#F2797D]'
      : meterZone === 'loud'
        ? 'text-[#FCE4B3]'
        : meterZone === 'good'
          ? 'text-[#7DD3A0]'
          : 'text-[#8B909A]';

  const recordProgressPct = Math.min(
    100,
    Math.round((recordingElapsedMs / MIC_TEST_MAX_DURATION_MS) * 100)
  );
  const playbackProgressPct =
    recordedClip && recordedClip.durationMs > 0
      ? Math.min(100, Math.round((playbackCurrentMs / recordedClip.durationMs) * 100))
      : 0;

  const effectiveBuildSha =
    buildStamp?.buildSha ||
    (typeof __VESPER_BUILD_SHA__ !== 'undefined' ? __VESPER_BUILD_SHA__ : 'dev');
  const effectiveBuildTime =
    buildStamp?.buildTime ||
    (typeof __VESPER_BUILD_TIME__ !== 'undefined' ? __VESPER_BUILD_TIME__ : '');
  const formattedBuildTime = (() => {
    const ms = Date.parse(effectiveBuildTime);
    if (!Number.isFinite(ms)) return effectiveBuildTime || 'local';
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  })();

  const activeTabMeta = SETTINGS_TABS.find((tab) => tab.id === activeTab) ?? SETTINGS_TABS[2];
  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="settings-drawer-backdrop"
      onClose={handleDialogClose}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto h-[min(92dvh,820px)] max-h-[92dvh] w-[calc(100vw-0.75rem)] max-w-[840px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-[0_24px_80px_rgba(0,0,0,0.74)] backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex sm:h-[min(88dvh,820px)] sm:max-h-[min(88dvh,820px)] sm:w-[calc(100vw-1.5rem)]"
    >
      {isOpen && (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Desktop Left Sidebar */}
          <aside className="hidden w-[218px] shrink-0 flex-col border-r border-hairline bg-sidebar md:flex">
            {/* Compact User Card */}
            <div className="border-b border-hairline px-3.5 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {hasPreviewCustomization ? (
                  <PersonaAvatar
                    name={displayUsername}
                    avatarColor={effectivePreviewColor}
                    avatarIcon={previewAvatarProps.avatarIcon}
                    avatarImageUrl={previewAvatarProps.avatarImageUrl}
                    size="sm"
                    className="!h-9 !w-9"
                  />
                ) : (
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline bg-elevated-2 text-sm font-semibold text-[#F2F3F5]">
                    {(displayUsername[0] || 'Y').toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-[#F2F3F5]">
                    {displayUsername}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px] text-[#8B909A]">
                    {authEnabled && authUser ? (
                      <>
                        <span className="h-1.5 w-1.5 rounded-full bg-[#57F287]" aria-hidden="true" />
                        <span>{authUser.role === 'admin' ? 'Admin' : 'Member'}</span>
                      </>
                    ) : (
                      <span>Local Mode</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Vertical Navigation Tabs */}
            <nav
              aria-label="Settings categories"
              role="tablist"
              aria-orientation="vertical"
              className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-3"
            >
              <div className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-[#6D717A] uppercase">
                User Settings
              </div>
              {SETTINGS_TABS.slice(0, 2).map((tab, idx) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`settings-tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`settings-panel-${tab.id}`}
                    data-testid={`settings-tab-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleSelectTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] ${
                      selected
                        ? 'bg-white/[0.09] text-white'
                        : 'text-[#949BA4] hover:bg-white/[0.05] hover:text-[#E3E5E8]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${selected ? 'text-[#9BA6FA]' : 'text-[#80848E]'}`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}

              <div className="my-2 border-t border-hairline" />

              <div className="px-2 pb-1.5 text-[10px] font-semibold tracking-wider text-[#6D717A] uppercase">
                App Settings
              </div>
              {SETTINGS_TABS.slice(2).map((tab, offset) => {
                const idx = offset + 2;
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabRefs.current[idx] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`settings-tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`settings-panel-${tab.id}`}
                    data-testid={`settings-tab-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleSelectTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] ${
                      selected
                        ? 'bg-white/[0.09] text-white'
                        : 'text-[#949BA4] hover:bg-white/[0.05] hover:text-[#E3E5E8]'
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${selected ? 'text-[#9BA6FA]' : 'text-[#80848E]'}`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="border-t border-hairline px-3.5 py-2.5 font-mono text-[10px] tabular-nums text-[#6D717A]">
              v · {effectiveBuildSha}
            </div>
          </aside>

          {/* Right Pane (Header + Mobile Tab Strip + Scrollable Tab Content + Sticky Footer) */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Header */}
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-4 py-3 md:px-6 md:py-3.5">
              <div className="min-w-0">
                <h2
                  id={modalTitleId}
                  className="truncate text-base font-semibold text-[#F2F3F5]"
                >
                  {activeTabMeta.label}
                </h2>
                <p className="mt-0.5 truncate text-xs text-[#8B909A]">
                  {authEnabled
                    ? 'Synced to your account · Mic device, filters & snowfall stay local'
                    : 'Saved locally in this browser'}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                aria-label="Close settings"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>

            {/* Mobile Horizontal Scrollable Tab Bar (< md) */}
            <div
              role="tablist"
              aria-label="Settings categories"
              aria-orientation="horizontal"
              className="flex shrink-0 gap-1 overflow-x-auto border-b border-hairline bg-sidebar/75 px-3 py-2 md:hidden"
            >
              {SETTINGS_TABS.map((tab, idx) => {
                const Icon = tab.icon;
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`settings-panel-${tab.id}`}
                    data-testid={`settings-mobile-tab-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => handleSelectTab(tab.id)}
                    onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                      selected
                        ? 'bg-[#5865F2]/20 text-white ring-1 ring-[#5865F2]/40'
                        : 'text-[#949BA4] hover:bg-white/[0.06] hover:text-[#E3E5E8]'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-[#9BA6FA]' : 'text-[#80848E]'}`}
                      aria-hidden="true"
                    />
                    <span>{tab.shortLabel}</span>
                  </button>
                );
              })}
            </div>

            {/* Active Tab Content */}
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-4">
              {/* TAB 1: PROFILE */}
              {activeTab === 'profile' && (
                <div
                  role="tabpanel"
                  id="settings-panel-profile"
                  aria-labelledby="settings-tab-profile"
                  data-testid="settings-panel-profile"
                  onPaste={handleProfileAreaPaste}
                  className="space-y-5"
                >
                  {/* Read-only username + Live Preview Card */}
                  <section className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-medium text-[#F2F3F5]">Live Preview</span>
                        <p className="text-xs text-[#8B909A]">
                          How <strong className="text-[#DBDEE1]">You</strong> appear on call cards,
                          sidebar, and transcripts
                        </p>
                      </div>
                      <span className="rounded-md border border-hairline bg-elevated px-2.5 py-1 font-mono text-xs text-[#DBDEE1]">
                        {displayUsername}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {/* Call Card Preview */}
                      <div
                        className="flex items-center gap-3 rounded-xl border bg-elevated/90 px-3.5 py-3"
                        style={{
                          borderColor: draftAccentColor
                            ? hexToRgba(draftAccentColor, 0.35)
                            : undefined,
                          backgroundImage: draftAccentColor
                            ? `radial-gradient(ellipse 80% 120% at 0% 0%, ${hexToRgba(draftAccentColor, 0.14)}, transparent 65%)`
                            : undefined,
                        }}
                      >
                        {hasPreviewCustomization ? (
                          <PersonaAvatar
                            name={displayUsername}
                            avatarColor={effectivePreviewColor}
                            avatarIcon={previewAvatarProps.avatarIcon}
                            avatarImageUrl={previewAvatarProps.avatarImageUrl}
                            size="md"
                          />
                        ) : (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-elevated-2 text-[#DBDEE1]">
                            <User className="h-5 w-5" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-[#F2F3F5]">You</div>
                          <div className="truncate text-xs text-[#8B909A]">Call Card · Ready</div>
                        </div>
                      </div>

                      {/* Transcript Preview */}
                      <div className="flex flex-col justify-center rounded-xl border border-hairline bg-canvas/85 px-3.5 py-3">
                        <div className="flex items-center gap-1.5">
                          {hasPreviewCustomization && (
                            <PersonaAvatar
                              name={displayUsername}
                              avatarColor={effectivePreviewColor}
                              avatarIcon={previewAvatarProps.avatarIcon}
                              avatarImageUrl={previewAvatarProps.avatarImageUrl}
                              size="xs"
                              showRing={false}
                            />
                          )}
                          <span
                            style={
                              draftAccentColor ? { color: readablePreviewAccent } : undefined
                            }
                            className={`text-sm font-semibold ${draftAccentColor ? '' : 'text-[#F2F3F5]'}`}
                          >
                            You
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[#6D717A]">
                            3:42 PM
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-[#D1D4DA]">
                          Ready for a late-night hangout?
                        </p>
                      </div>
                    </div>
                  </section>

                  {/* Avatar Picker (matching PersonaModal conventions) */}
                  <section className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div>
                        <span className="block text-sm font-medium text-[#F2F3F5]">Avatar</span>
                        <p className="text-xs text-[#8B909A]">
                          Letter, icon, or photo (upload or press Ctrl+V to paste)
                        </p>
                      </div>

                      <div
                        role="tablist"
                        aria-label="User avatar style"
                        className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={draftAvatarType === 'letter'}
                          onClick={() => {
                            setDraftAvatarType('letter');
                            setAvatarUploadError(null);
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                            draftAvatarType === 'letter'
                              ? 'bg-elevated-2 text-[#F2F3F5]'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          <Type className="h-3 w-3" aria-hidden="true" />
                          <span>Letter</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={draftAvatarType === 'icon'}
                          onClick={() => {
                            setDraftAvatarType('icon');
                            setAvatarUploadError(null);
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                            draftAvatarType === 'icon'
                              ? 'bg-elevated-2 text-[#F2F3F5]'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>Icon</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={draftAvatarType === 'image'}
                          onClick={() => {
                            setDraftAvatarType('image');
                            setAvatarUploadError(null);
                          }}
                          className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                            draftAvatarType === 'image'
                              ? 'bg-elevated-2 text-[#F2F3F5]'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          <ImagePlus className="h-3 w-3" aria-hidden="true" />
                          <span>Upload</span>
                        </button>
                      </div>
                    </div>

                    {draftAvatarType === 'icon' && (
                      <div
                        role="radiogroup"
                        aria-label="User avatar icon"
                        className="grid grid-cols-6 gap-2 sm:grid-cols-9"
                      >
                        {PERSONA_AVATAR_ICONS.map((item) => {
                          const IconComp = PERSONA_ICON_COMPONENTS[item.id];
                          const selected = draftAvatarIcon === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              aria-label={item.label}
                              title={item.label}
                              onClick={() => setDraftAvatarIcon(item.id)}
                              className={`flex h-9 w-full items-center justify-center rounded-lg border transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                                selected
                                  ? 'border-white/75 text-white shadow-sm'
                                  : 'border-hairline bg-elevated text-[#949BA4] hover:border-[#3A3D45] hover:text-[#F2F3F5]'
                              }`}
                              style={
                                selected
                                  ? {
                                      backgroundColor: hexToRgba(effectivePreviewColor, 0.28),
                                      borderColor: effectivePreviewColor,
                                    }
                                  : undefined
                              }
                            >
                              <IconComp className="h-4 w-4" aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {draftAvatarType === 'image' && (
                      <div className="space-y-2">
                        <input
                          ref={avatarFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => void handleAvatarFileChange(e)}
                          aria-label="Upload user avatar image"
                          className="sr-only"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#343740] bg-canvas p-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <PersonaAvatar
                              name={displayUsername}
                              avatarColor={effectivePreviewColor}
                              avatarImageUrl={draftAvatarImageUrl}
                              size="md"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#F2F3F5]">
                                {draftAvatarImageUrl
                                  ? `Custom image ready (${uploadedAvatarKb ?? 1} KB · 256×256)`
                                  : 'Upload or press Ctrl+V to paste a photo'}
                              </p>
                              <p className="text-[11px] text-[#80848E]">
                                Auto center-cropped &amp; compressed under 60 KB for instant sync.
                              </p>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => avatarFileInputRef.current?.click()}
                              disabled={isProcessingAvatar}
                              data-testid="user-avatar-upload-button"
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#5865F2]/50 bg-[#5865F2]/15 px-3 text-xs font-medium text-[#D8DCFF] whitespace-nowrap transition-colors hover:bg-[#5865F2]/25 hover:text-white disabled:opacity-50"
                            >
                              {isProcessingAvatar ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>{draftAvatarImageUrl ? 'Replace' : 'Choose Image'}</span>
                            </button>
                            {draftAvatarImageUrl && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDraftAvatarImageUrl(null);
                                  setAvatarUploadError(null);
                                }}
                                aria-label="Remove uploaded avatar image"
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        {avatarUploadError && (
                          <p role="alert" className="flex items-start gap-1.5 text-xs text-[#F2797D]">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{avatarUploadError}</span>
                          </p>
                        )}
                      </div>
                    )}

                    {/* Accent Color Swatches */}
                    <div className="space-y-2 border-t border-hairline pt-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#B5BAC1]">Accent Color</span>
                        {draftAccentColor && (
                          <button
                            type="button"
                            onClick={() => setDraftAccentColor(null)}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[#949BA4] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5]"
                          >
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                            <span>Reset default</span>
                          </button>
                        )}
                      </div>
                      <div
                        role="radiogroup"
                        aria-label="User accent color"
                        className="flex flex-wrap items-center gap-2.5"
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={draftAccentColor === null}
                          aria-label="Default neutral color"
                          title="Default neutral"
                          onClick={() => setDraftAccentColor(null)}
                          className={`flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-elevated-2 text-[#B5BAC1] transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                            draftAccentColor === null
                              ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#13151A]'
                              : 'hover:scale-105'
                          }`}
                        >
                          {draftAccentColor === null ? (
                            <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />
                          ) : (
                            <Circle className="h-3 w-3 opacity-60" aria-hidden="true" />
                          )}
                        </button>
                        {AVATAR_COLOR_OPTIONS.map((option) => {
                          const selected =
                            draftAccentColor?.toLowerCase() === option.hex.toLowerCase();
                          return (
                            <button
                              key={option.hex}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              aria-label={option.label}
                              title={option.label}
                              onClick={() => setDraftAccentColor(option.hex)}
                              className={`flex h-7 w-7 items-center justify-center rounded-full transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                                selected
                                  ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#13151A]'
                                  : 'hover:scale-105'
                              }`}
                              style={{
                                backgroundColor: option.hex,
                                boxShadow: selected
                                  ? `0 0 12px ${hexToRgba(option.hex, 0.55)}`
                                  : undefined,
                              }}
                            >
                              {selected && (
                                <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </section>

                  <p className="text-xs leading-relaxed text-[#80848E]">
                    Looking for facts personas remember about you? Manage those in{' '}
                    <strong className="text-[#B5BAC1]">Living Memory → About You</strong>.
                  </p>
                </div>
              )}

              {/* TAB 2: ACCOUNT */}
              {activeTab === 'account' && (
                <div
                  role="tabpanel"
                  id="settings-panel-account"
                  aria-labelledby="settings-tab-account"
                  data-testid="settings-panel-account"
                  className="space-y-5"
                >
                  {/* Account Summary */}
                  <section className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#8B909A]">Username</div>
                        <div className="mt-0.5 truncate text-base font-semibold text-[#F2F3F5]">
                          {authEnabled && authUser ? authUser.username : 'Local Mode'}
                        </div>
                      </div>
                      {authEnabled && authUser ? (
                        <span
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
                            authUser.role === 'admin'
                              ? 'border-[#5865F2]/45 bg-[#5865F2]/15 text-[#C5CCFF]'
                              : 'border-hairline bg-elevated text-[#DBDEE1]'
                          }`}
                        >
                          <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{authUser.role === 'admin' ? 'Admin' : 'Member'}</span>
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-elevated px-2.5 py-1 text-xs font-medium text-[#949BA4]">
                          No Auth
                        </span>
                      )}
                    </div>
                  </section>

                  {/* Change Password Form (independent <form>, saves immediately) */}
                  <section className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4 text-[#9BA6FA]" aria-hidden="true" />
                        <h3 className="text-sm font-medium text-[#F2F3F5]">Change Password</h3>
                      </div>
                      {authEnabled && authUser && (
                        <span className="text-[11px] text-[#8B909A]">Saves immediately</span>
                      )}
                    </div>

                    {authEnabled && authUser ? (
                      <form onSubmit={(e) => void handleChangePasswordSubmit(e)} className="space-y-3">
                        <input
                          type="text"
                          name="username"
                          value={authUser.username}
                          autoComplete="username"
                          readOnly
                          tabIndex={-1}
                          aria-hidden="true"
                          className="sr-only"
                        />
                        <div className="space-y-1.5">
                          <label
                            htmlFor="settings-current-password"
                            className="block text-xs font-medium text-[#B5BAC1]"
                          >
                            Current Password
                          </label>
                          <div className="relative flex items-center">
                            <input
                              id="settings-current-password"
                              type={showCurrentPassword ? 'text' : 'password'}
                              value={currentPassword}
                              onChange={(e) => {
                                setCurrentPassword(e.target.value);
                                setPasswordError(null);
                                setPasswordSuccess(null);
                              }}
                              autoComplete="current-password"
                              placeholder="Enter current password"
                              className="w-full rounded-lg border border-hairline bg-canvas py-2 pr-10 pl-3 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowCurrentPassword((prev) => !prev)}
                              aria-label={
                                showCurrentPassword ? 'Hide current password' : 'Show current password'
                              }
                              className="absolute right-2 flex h-7 w-7 items-center justify-center rounded text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                            >
                              {showCurrentPassword ? (
                                <EyeOff className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <Eye className="h-4 w-4" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <label
                              htmlFor="settings-new-password"
                              className="block text-xs font-medium text-[#B5BAC1]"
                            >
                              New Password
                            </label>
                            <div className="relative flex items-center">
                              <input
                                id="settings-new-password"
                                type={showNewPassword ? 'text' : 'password'}
                                value={newPassword}
                                onChange={(e) => {
                                  setNewPassword(e.target.value);
                                  setPasswordError(null);
                                  setPasswordSuccess(null);
                                }}
                                autoComplete="new-password"
                                minLength={PASSWORD_MIN_LENGTH}
                                placeholder={`Min ${PASSWORD_MIN_LENGTH} characters`}
                                className="w-full rounded-lg border border-hairline bg-canvas py-2 pr-10 pl-3 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setShowNewPassword((prev) => !prev)}
                                aria-label={
                                  showNewPassword ? 'Hide new password' : 'Show new password'
                                }
                                className="absolute right-2 flex h-7 w-7 items-center justify-center rounded text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                              >
                                {showNewPassword ? (
                                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="h-4 w-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <label
                              htmlFor="settings-confirm-password"
                              className="block text-xs font-medium text-[#B5BAC1]"
                            >
                              Confirm New Password
                            </label>
                            <input
                              id="settings-confirm-password"
                              type={showNewPassword ? 'text' : 'password'}
                              value={confirmPassword}
                              onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                setPasswordError(null);
                                setPasswordSuccess(null);
                              }}
                              autoComplete="new-password"
                              placeholder="Re-enter new password"
                              className="w-full rounded-lg border border-hairline bg-canvas py-2 px-3 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                            />
                          </div>
                        </div>

                        {passwordError && (
                          <p
                            role="alert"
                            className="flex items-start gap-1.5 rounded-lg border border-[#DA373C]/35 bg-[#2E1A1C] px-3 py-2 text-xs text-[#F8D0D2]"
                          >
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
                            <span>{passwordError}</span>
                          </p>
                        )}

                        {passwordSuccess && (
                          <p
                            role="status"
                            className="flex items-start gap-1.5 rounded-lg border border-[#23A55A]/35 bg-[#15291E] px-3 py-2 text-xs text-[#C8F5D6]"
                          >
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#57F287]" aria-hidden="true" />
                            <span>{passwordSuccess}</span>
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <p className="text-[11px] text-[#80848E]">
                            Keeps this device signed in and signs out other sessions.
                          </p>
                          <button
                            type="submit"
                            disabled={isUpdatingPassword}
                            data-testid="settings-change-password-submit"
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                          >
                            {isUpdatingPassword && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            )}
                            <span>{isUpdatingPassword ? 'Updating…' : 'Update Password'}</span>
                          </button>
                        </div>
                      </form>
                    ) : (
                      <p className="rounded-lg border border-hairline bg-canvas px-3 py-2.5 text-xs leading-relaxed text-[#949BA4]">
                        Account security and password changes require a connected PostgreSQL database
                        with authentication enabled. You are currently in local-only mode.
                      </p>
                    )}
                  </section>
                </div>
              )}

              {/* TAB 3: CALL & ENGINE */}
              {activeTab === 'call' && (
                <div
                  role="tabpanel"
                  id="settings-panel-call"
                  aria-labelledby="settings-tab-call"
                  data-testid="settings-panel-call"
                  className="space-y-4"
                >
                  {/* Custom API Key */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <label
                        htmlFor="custom-api-key"
                        className="text-sm font-medium text-[#F2F3F5]"
                      >
                        Custom Gemini API Key
                      </label>
                      <span className="text-xs text-[#949BA4]">
                        {hasCustomKey
                          ? 'Custom key active'
                          : hasSavedServerApiKey
                            ? `Account key saved${savedApiKeyPreview ? ` (${savedApiKeyPreview})` : ''}`
                            : 'Using default key'}
                      </span>
                    </div>

                    <div className="relative flex items-center">
                      <input
                        id="custom-api-key"
                        name="vesper-api-key-entry"
                        type="text"
                        value={draftApiKey}
                        onChange={(e) => setDraftApiKey(e.target.value)}
                        placeholder={
                          hasSavedServerApiKey
                            ? 'Saved encrypted in account (paste new key to replace)'
                            : 'AIza... (leave blank to use default key)'
                        }
                        autoComplete="off"
                        spellCheck={false}
                        autoCorrect="off"
                        autoCapitalize="off"
                        data-lpignore="true"
                        data-1p-ignore
                        data-bwignore
                        data-form-type="other"
                        style={
                          {
                            WebkitTextSecurity: showApiKey ? 'none' : 'disc',
                          } as CSSProperties
                        }
                        className="w-full rounded-lg border border-hairline bg-canvas py-2.5 pr-20 pl-3.5 font-mono text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                      />
                      <div className="absolute right-2 flex items-center gap-1">
                        {draftApiKey.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setDraftApiKey('')}
                            aria-label="Clear API key"
                            className="rounded px-1.5 py-1 text-xs text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowApiKey((prev) => !prev)}
                          aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                          className="flex h-7 w-7 items-center justify-center rounded text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]"
                        >
                          {showApiKey ? (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    {hasSavedServerApiKey && onClearSavedServerApiKey && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-[#57F287]">
                          Encrypted at rest (AES-256-GCM) · never exposed in backups
                        </span>
                        <button
                          type="button"
                          onClick={onClearSavedServerApiKey}
                          className="shrink-0 font-medium text-[#F2797D] underline underline-offset-2 hover:text-[#F8D0D2]"
                        >
                          Remove saved key (immediate)
                        </button>
                      </div>
                    )}

                    <p className="text-xs leading-relaxed text-[#80848E]">
                      If filled in, this key is always used instead of any default environment
                      key—so you can plug in your own Free Tier Gemini API key.
                      {isCallActive ? ' API key changes apply on your next call.' : ''}
                    </p>
                  </div>

                  {/* Live Model Selector */}
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <label
                        htmlFor="settings-live-model"
                        className="text-sm font-medium text-[#F2F3F5]"
                      >
                        Live Model
                      </label>
                      <span className="text-xs text-[#949BA4]">
                        {LIVE_MODEL_OPTIONS.find((opt) => opt.id === draftLiveModel)?.shortTag ??
                          'GA Default'}
                      </span>
                    </div>
                    <select
                      id="settings-live-model"
                      data-testid="settings-live-model"
                      value={draftLiveModel}
                      onChange={(e) => handleSelectLiveModel(e.target.value as LiveModelId)}
                      className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                    >
                      {LIVE_MODEL_OPTIONS.map((option) => (
                        <option
                          key={option.id}
                          value={option.id}
                          className="bg-elevated text-[#F2F3F5]"
                        >
                          {option.label} —{' '}
                          {option.id === 'gemini-live-1' ? 'Default (GA)' : 'Legacy fallback'}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs leading-relaxed text-[#80848E]">
                      {LIVE_MODEL_OPTIONS.find((opt) => opt.id === draftLiveModel)?.description ??
                        'Default — GA, warmer voice & long-session stability'}
                      {isCallActive ? ' · Applies on next call or reconnect.' : ''}
                    </p>
                  </div>

                  {/* Call Preferences Toggles */}
                  <section
                    aria-label="Call Preferences"
                    className="divide-y divide-white/[0.06] rounded-xl border border-hairline bg-sidebar px-4 py-0.5"
                  >
                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-[#F2F3F5]">
                            Google Search Grounding
                          </span>
                          <span
                            data-testid="search-paid-only-label"
                            className="rounded border border-[#F0B232]/35 bg-[#F0B232]/10 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-[#F0B232]"
                          >
                            Paid API key only
                          </span>
                        </div>
                        <p className="text-xs text-[#80848E]">
                          Look up live news, prices, scores, or facts mid-call (off by default)
                          {isCallActive ? ' — applies on next call or reconnect' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={googleSearchEnabled}
                        aria-label="Toggle Google Search Grounding"
                        onClick={() =>
                          onChangeCallPreferences({ googleSearchEnabled: !googleSearchEnabled })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          googleSearchEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            googleSearchEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#F2F3F5]">
                          Push-to-Talk (Hold Space)
                        </div>
                        <p className="text-xs text-[#80848E]">
                          Keep mic muted until you hold Space; release flushes turn
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={pushToTalkEnabled}
                        aria-label="Toggle Push-to-Talk Mode"
                        onClick={() =>
                          onChangeCallPreferences({ pushToTalkEnabled: !pushToTalkEnabled })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          pushToTalkEnabled ? 'bg-[#5865F2]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            pushToTalkEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#F2F3F5]">Subtle Call Chimes</div>
                        <p className="text-xs text-[#80848E]">
                          Soft Web Audio tones for Join, End Call, and Mute
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={callChimesEnabled}
                        aria-label="Toggle Subtle Call Chimes"
                        onClick={() =>
                          onChangeCallPreferences({ callChimesEnabled: !callChimesEnabled })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          callChimesEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            callChimesEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#F2F3F5]">
                          Always show Pro Telemetry
                        </div>
                        <p className="text-xs text-[#80848E]">
                          Keep full context tokens, packet age, and engine badges expanded during
                          calls
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={alwaysShowTelemetry}
                        aria-label="Toggle Always show Pro Telemetry"
                        data-testid="toggle-always-telemetry"
                        onClick={() =>
                          onChangeCallPreferences({ alwaysShowTelemetry: !alwaysShowTelemetry })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          alwaysShowTelemetry ? 'bg-[#5865F2]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            alwaysShowTelemetry ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-[#F2F3F5]">
                          <Snowflake
                            className="h-3.5 w-3.5 shrink-0 text-[#93C5FD]"
                            aria-hidden="true"
                          />
                          <span>Snowfall Effect</span>
                        </div>
                        <p className="text-xs text-[#80848E]">
                          Gentle winter snowfall and subtle frost accent across the stage (local
                          device)
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={snowfallEnabled}
                        aria-label="Toggle Snowfall Effect"
                        data-testid="toggle-snowfall-effect"
                        onClick={() =>
                          onChangeCallPreferences({ snowfallEnabled: !snowfallEnabled })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          snowfallEnabled ? 'bg-[#5865F2]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            snowfallEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#F2F3F5]">
                          Keep call alive while muted
                        </div>
                        <p className="text-xs text-[#80848E]">
                          Sends a tiny silent pulse every 20s while muted on Live 1 (stops after 60m
                          idle)
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={muteKeepaliveEnabled}
                        aria-label="Toggle Keep call alive while muted"
                        data-testid="toggle-mute-keepalive"
                        onClick={() =>
                          onChangeCallPreferences({ muteKeepaliveEnabled: !muteKeepaliveEnabled })
                        }
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                          muteKeepaliveEnabled ? 'bg-[#23A55A]' : 'bg-elevated-2'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
                            muteKeepaliveEnabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  </section>

                  {/* Active Persona Shortcut Card */}
                  <section
                    aria-label="Active Persona"
                    data-testid="settings-active-persona-card"
                    className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-sidebar p-3.5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <PersonaAvatar
                        name={activePersona.name}
                        avatarColor={activePersona.avatarColor}
                        avatarIcon={activePersona.avatarIcon}
                        avatarImageUrl={activePersona.avatarImageUrl}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[#F2F3F5]">
                          {activePersona.name}
                        </div>
                        <p className="truncate text-xs text-[#80848E]">
                          {activePersona.voiceName} ·{' '}
                          {activePersona.mode === 'duplex' ? 'Duplex 1' : 'Live 1'} · Avatar &amp;
                          Prompt
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        handleCloseModal();
                        onEditActivePersona();
                      }}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium whitespace-nowrap text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      <Pencil className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                      <span>Edit Persona</span>
                    </button>
                  </section>

                  {/* Build Stamp */}
                  <div
                    data-testid="build-stamp-badge"
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3 text-[11px] text-[#6D717A]"
                  >
                    <span className="font-mono tabular-nums">
                      v · {effectiveBuildSha} · {formattedBuildTime}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${
                          buildStamp?.dbConnected ? 'bg-[#23A55A]' : 'bg-[#4E5058]'
                        }`}
                      />
                      <span>{buildStamp?.dbConnected ? 'Postgres synced' : 'Local mode'}</span>
                    </span>
                  </div>
                </div>
              )}

              {/* TAB 4: VOICE & AUDIO */}
              {activeTab === 'voice' && (
                <div
                  role="tabpanel"
                  id="settings-panel-voice"
                  aria-labelledby="settings-tab-voice"
                  data-testid="settings-panel-voice"
                  className="space-y-5"
                >
                  {/* Microphone Selection & Live Audio Check */}
                  <section
                    aria-label="Audio Check"
                    className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#F2F3F5]">
                        Input &amp; Output Check
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handlePlaySpeakerTone}
                          aria-label="Play 1-second speaker test tone"
                          className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                            isPlayingTone
                              ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#C7CCFF]'
                              : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                          }`}
                        >
                          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{isPlayingTone ? 'Playing…' : 'Test Speaker'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void refreshDevices()}
                          aria-label="Refresh microphones"
                          title="Refresh microphones"
                          className="flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="settings-mic-device"
                        className="block text-xs font-medium text-[#949BA4]"
                      >
                        Microphone (saved to this browser)
                      </label>
                      <select
                        id="settings-mic-device"
                        value={draftMicDeviceId}
                        onChange={(e) => handleSelectMicDevice(e.target.value)}
                        className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                      >
                        <option value="" className="bg-elevated text-[#F2F3F5]">
                          System Default
                        </option>
                        {selectedDeviceMissing && (
                          <option value={draftMicDeviceId} className="bg-elevated text-[#F2F3F5]">
                            Saved Microphone (currently unplugged)
                          </option>
                        )}
                        {audioDevices.map((device) => (
                          <option
                            key={device.deviceId}
                            value={device.deviceId}
                            className="bg-elevated text-[#F2F3F5]"
                          >
                            {device.label}
                          </option>
                        ))}
                      </select>
                      {isCallActive && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <p
                            data-testid="mic-device-live-swap-note"
                            className="text-[11px] text-[#8B909A]"
                          >
                            Live call active — hot-swap your mic without dropping the call.
                          </p>
                          {onSwitchMicNow && (
                            <button
                              type="button"
                              onClick={() => void handleSwitchMicNowClick()}
                              disabled={isSwitchingMic}
                              data-testid="switch-mic-now-button"
                              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-[#5865F2]/45 bg-[#5865F2]/18 px-2.5 text-[11px] font-semibold text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/28 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
                            >
                              {isSwitchingMic ? (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <Mic className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>
                                {isSwitchingMic
                                  ? 'Applying...'
                                  : isCallActive &&
                                      activeMicCapture &&
                                      !micProcessingEquals(
                                        draftMicProcessing,
                                        activeMicCapture.requested
                                      )
                                    ? 'Apply to live call'
                                    : 'Switch mic now'}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={handleToggleMicTest}
                        aria-pressed={isTestingMic}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                          isTestingMic
                            ? 'border-[#DA373C]/60 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                            : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                        }`}
                      >
                        {isTestingMic ? (
                          <>
                            <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                            <span>Stop Live Test</span>
                          </>
                        ) : (
                          <>
                            <Mic className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                            <span>Live Mic Test</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleToggleHearMyself}
                        aria-pressed={hearMyself}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                          hearMyself
                            ? 'border-[#5865F2]/70 bg-[#5865F2]/20 text-[#D8DCFF]'
                            : 'border-hairline bg-elevated text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
                        }`}
                      >
                        <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Hear myself</span>
                      </button>
                    </div>

                    {isCallMutedByTest && (
                      <p
                        role="status"
                        data-testid="mic-test-auto-muted-indicator"
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#F0B232]/30 bg-[#262014] px-2.5 py-1 text-[11px] font-medium text-[#FCE4B3]"
                      >
                        <MicOff className="h-3 w-3 shrink-0 text-[#F0B232]" aria-hidden="true" />
                        <span>Call muted during mic test</span>
                      </p>
                    )}

                    {/* Perceptual dBFS Level Meter */}
                    <div className="flex items-center gap-2.5">
                      <div
                        role="meter"
                        aria-label="Microphone input level"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={meterPercent}
                        aria-valuetext={
                          isTestingMic || isRecordingMic
                            ? formatMicMeterDbfs(micMeterReading.dbfs)
                            : `${meterPercent}%`
                        }
                        className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-elevated-2"
                      >
                        <div
                          className={`h-full rounded-full transition-[width,background-color] duration-75 ${meterFillColor}`}
                          style={{ width: `${meterPercent}%` }}
                        />
                      </div>
                      {(isTestingMic || isRecordingMic) && (
                        <span
                          data-testid="mic-meter-dbfs-readout"
                          className={`w-12 shrink-0 text-right font-mono text-[11px] tabular-nums ${meterDbfsTextColor}`}
                        >
                          {formatMicMeterDbfs(micMeterReading.dbfs)}
                        </span>
                      )}
                    </div>

                    {audioCheckError && (
                      <p role="alert" className="text-xs text-[#F2797D]">
                        {audioCheckError}
                      </p>
                    )}
                  </section>

                  {/* Per-browser WebRTC Mic Processing Controls */}
                  {(() => {
                    const isRawPreset = isRawMicProcessing(draftMicProcessing);
                    const isDefaultPreset = isDefaultMicProcessing(draftMicProcessing);
                    const hasPendingLiveFilterChange =
                      isCallActive &&
                      activeMicCapture !== null &&
                      !micProcessingEquals(draftMicProcessing, activeMicCapture.requested);
                    const liveOverrides =
                      isCallActive && activeMicCapture
                        ? diffAppliedMicProcessing(
                            activeMicCapture.requested,
                            activeMicCapture.applied
                          )
                        : [];
                    const testOverrides = testMicCapture
                      ? diffAppliedMicProcessing(testMicCapture.requested, testMicCapture.applied)
                      : [];
                    const filterRows: ReadonlyArray<{
                      key: MicProcessingKey;
                      label: string;
                      hint: string;
                    }> = [
                      {
                        key: 'echoCancellation',
                        label: 'Echo Cancellation',
                        hint: 'Stops speaker bleed on open speakers',
                      },
                      {
                        key: 'noiseSuppression',
                        label: 'Noise Suppression',
                        hint: 'Can gate your voice over white noise',
                      },
                      {
                        key: 'autoGainControl',
                        label: 'Auto Gain Control',
                        hint: 'Auto-adjusts mic input volume',
                      },
                    ];

                    return (
                      <section
                        aria-label="Browser Mic Filters"
                        data-testid="browser-mic-filters-section"
                        className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-sm font-medium text-[#F2F3F5]">
                              Browser Mic Filters
                            </h3>
                            <p className="text-[11px] text-[#8B909A]">
                              Saved to this browser · Keep on for phone speakerphone, off for headphones
                            </p>
                          </div>
                          <div
                            role="group"
                            aria-label="Mic filter presets"
                            className="inline-flex shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5"
                          >
                            <button
                              type="button"
                              aria-pressed={isRawPreset}
                              data-testid="mic-filter-preset-raw"
                              onClick={() =>
                                handleUpdateMicProcessing({ ...RAW_MIC_PROCESSING_SETTINGS })
                              }
                              className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                isRawPreset
                                  ? 'bg-[#5865F2] text-white'
                                  : 'text-[#949BA4] hover:text-[#F2F3F5]'
                              }`}
                            >
                              Raw (All Off)
                            </button>
                            <button
                              type="button"
                              aria-pressed={isDefaultPreset}
                              data-testid="mic-filter-preset-default"
                              onClick={() =>
                                handleUpdateMicProcessing({ ...DEFAULT_MIC_PROCESSING_SETTINGS })
                              }
                              className={`rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                isDefaultPreset
                                  ? 'bg-[#5865F2] text-white'
                                  : 'text-[#949BA4] hover:text-[#F2F3F5]'
                              }`}
                            >
                              Browser Default (All On)
                            </button>
                          </div>
                        </div>

                        <div className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline bg-canvas">
                          {filterRows.map((row) => {
                            const checked = draftMicProcessing[row.key];
                            const code = MIC_PROCESSING_SHORT_LABELS[row.key];
                            return (
                              <button
                                key={row.key}
                                type="button"
                                role="switch"
                                aria-checked={checked}
                                data-testid={`mic-filter-toggle-${row.key}`}
                                onClick={() => handleToggleMicProcessingKey(row.key)}
                                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-elevated/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#5865F2]"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs font-medium text-[#F2F3F5]">
                                      {row.label}
                                    </span>
                                    <span className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-[#949BA4]">
                                      {code}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-[11px] text-[#8B909A]">{row.hint}</p>
                                </div>
                                <span
                                  aria-hidden="true"
                                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                                    checked ? 'bg-[#5865F2]' : 'bg-[#3F4147]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                                      checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
                                    }`}
                                  />
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        {hasPendingLiveFilterChange && (
                          <div
                            role="status"
                            data-testid="mic-filters-pending-banner"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F0B232]/35 bg-[#262014] px-3 py-2 text-[11px] text-[#FCE4B3]"
                          >
                            <span>Pending — click Apply to update active call without dropping</span>
                            {onSwitchMicNow && (
                              <button
                                type="button"
                                onClick={() => void handleSwitchMicNowClick()}
                                disabled={isSwitchingMic}
                                data-testid="mic-filters-apply-live-button"
                                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[#F0B232]/50 bg-[#F0B232]/15 px-2.5 text-[11px] font-semibold text-[#FCE4B3] transition-colors hover:bg-[#F0B232]/25 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
                              >
                                {isSwitchingMic && (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                )}
                                <span>{isSwitchingMic ? 'Applying…' : 'Apply to live call'}</span>
                              </button>
                            )}
                          </div>
                        )}

                        <div
                          data-testid="mic-filters-readout"
                          className="space-y-1 rounded-lg border border-hairline bg-canvas/70 px-3 py-2 text-[11px] leading-relaxed"
                        >
                          <p className="text-[#949BA4]">
                            <span className="font-medium text-[#B5BAC1]">Requested:</span>{' '}
                            <span className="font-mono">
                              {formatMicProcessingSummary(draftMicProcessing)}
                            </span>
                          </p>
                          {isCallActive && activeMicCapture && (
                            <p
                              data-testid="mic-filters-live-readout"
                              className={
                                liveOverrides.length > 0 ? 'text-[#FCE4B3]' : 'text-[#7DD3A0]'
                              }
                            >
                              <span className="font-medium">Live mic:</span>{' '}
                              <span className="font-mono">
                                {summarizeAppliedMicTrackSettings(
                                  activeMicCapture.applied,
                                  activeMicCapture.requested
                                )}
                              </span>
                            </p>
                          )}
                          {(isTestingMic || isRecordingMic) && testMicCapture && (
                            <p
                              data-testid="mic-filters-test-readout"
                              className={
                                testOverrides.length > 0 ? 'text-[#FCE4B3]' : 'text-[#C7CCFF]'
                              }
                            >
                              <span className="font-medium">
                                {isRecordingMic ? 'Recording:' : 'Test mic:'}
                              </span>{' '}
                              <span className="font-mono">
                                {summarizeAppliedMicTrackSettings(
                                  testMicCapture.applied,
                                  testMicCapture.requested
                                )}
                              </span>
                            </p>
                          )}
                          <p className="text-[10px] text-[#72767D]">
                            Applies to Live 1, Duplex 1, Mic Test, and Dictation.
                          </p>
                        </div>
                      </section>
                    );
                  })()}

                  {/* NEW Client-Side Mic Test (Record & Playback, max 10s) */}
                  <section
                    aria-label="Mic Test Record and Playback"
                    data-testid="mic-record-test-section"
                    className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-medium text-[#F2F3F5]">
                          Mic Test (Record &amp; Playback)
                        </h3>
                        <p className="text-xs text-[#8B909A]">
                          Record up to 10 seconds to hear exactly how you sound
                        </p>
                      </div>
                      <span className="font-mono text-xs tabular-nums text-[#949BA4]">
                        {isRecordingMic
                          ? `${formatMicTestDuration(recordingElapsedMs)} / 0:10`
                          : recordedClip
                            ? `${formatMicTestDuration(isPlayingRecording ? playbackCurrentMs : recordedClip.durationMs)} / ${formatMicTestDuration(recordedClip.durationMs)}`
                            : '0:00 / 0:10'}
                      </span>
                    </div>

                    {/* Recording/Playback Progress Bar */}
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated-2">
                      <div
                        className={`h-full rounded-full transition-[width] duration-100 ${
                          isRecordingMic ? 'bg-[#DA373C]' : 'bg-[#5865F2]'
                        }`}
                        style={{
                          width: `${
                            isRecordingMic
                              ? recordProgressPct
                              : isPlayingRecording
                                ? playbackProgressPct
                                : recordedClip
                                  ? 100
                                  : 0
                          }%`,
                        }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isRecordingMic ? (
                        <button
                          type="button"
                          onClick={() => void handleStopAndPlayRecording()}
                          data-testid="mic-record-stop-button"
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[#DA373C]/60 bg-[#2E1A1C] px-3 text-xs font-semibold whitespace-nowrap text-[#F8D0D2] transition-colors hover:bg-[#3A2023] focus-visible:outline-2 focus-visible:outline-[#DA373C]"
                        >
                          <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                          <span>Stop &amp; Play</span>
                        </button>
                      ) : recordedClip ? (
                        <>
                          <button
                            type="button"
                            onClick={handleTogglePlayback}
                            data-testid="mic-record-play-button"
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold whitespace-nowrap text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                          >
                            {isPlayingRecording ? (
                              <>
                                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                                <span>Stop</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                                <span>Play</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleStartMicRecording()}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 text-xs font-medium whitespace-nowrap text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                          >
                            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Record Again</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => clearRecordedClip()}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-2.5 text-xs font-medium whitespace-nowrap text-[#949BA4] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Clear</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleStartMicRecording()}
                          data-testid="mic-record-start-button"
                          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[#5865F2]/50 bg-[#5865F2]/15 px-3 text-xs font-semibold whitespace-nowrap text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Record Clip</span>
                        </button>
                      )}
                    </div>

                    {micRecordError && (
                      <p role="alert" className="text-xs text-[#F2797D]">
                        {micRecordError}
                      </p>
                    )}
                  </section>
                </div>
              )}
              {/* ==================== TAB 5: DATA & BACKUPS ==================== */}
              {activeTab === 'backups' && (() => {
                const activeMsgCounts = computeHonestMessageCounts(activePersona);
                const personaCount = personaStore.personas.length;
                return (
                  <div
                    id="settings-panel-backups"
                    role="tabpanel"
                    aria-labelledby="settings-tab-backups"
                    data-testid="settings-panel-backups"
                    className="space-y-4"
                  >
                    {/* Full Account Backup */}
                    <section
                      aria-label="Full Account Backup"
                      className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-sm font-medium text-[#F2F3F5]">
                          Full Account Backup
                        </span>
                        <span className="text-[11px] text-[#80848E]">API key never exported</span>
                      </div>
                      <p className="text-xs leading-relaxed text-[#949BA4]">
                        Exports all {personaCount} {personaCount === 1 ? 'persona' : 'personas'}{' '}
                        with complete chat history, prompts, Voice FX, Persona Memory, Today&apos;s
                        Arc, Call Recaps, Pinned Messages, and Global Memory.
                      </p>
                      <div>
                        <button
                          type="button"
                          onClick={() => void handleExportAll()}
                          disabled={isExportingAll || isImportingBackup}
                          data-testid="backup-export-all-button"
                          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-hairline bg-elevated px-3.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-[#5865F2] sm:w-auto"
                        >
                          {isExportingAll ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                          ) : (
                            <Download className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                          )}
                          <span>
                            {isExportingAll
                              ? 'Exporting Full Account...'
                              : 'Export Full Account (.json)'}
                          </span>
                        </button>
                      </div>
                    </section>

                    {/* Current Persona Backup */}
                    <section
                      aria-label="Current Persona Backup"
                      className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                    >
                      <div className="flex items-center gap-2.5">
                        <PersonaAvatar
                          name={activePersona.name}
                          avatarColor={activePersona.avatarColor}
                          avatarIcon={activePersona.avatarIcon}
                          avatarImageUrl={activePersona.avatarImageUrl}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-[#F2F3F5]">
                            {activePersona.name}
                          </div>
                          <div className="truncate text-[11px] text-[#80848E]">
                            {formatMessageCount(activeMsgCounts.totalCount)}{' '}
                            {activeMsgCounts.totalCount === 1 ? 'message' : 'messages'} · Prompt, Voice
                            FX, Memory, Today&apos;s Arc, Recaps &amp; Pins
                          </div>
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-[#949BA4]">
                        Exports a self-contained backup of{' '}
                        <span className="font-medium text-[#DBDEE1]">{activePersona.name}</span>{' '}
                        with its complete history and memories (works on locked personas without
                        unlocking).
                      </p>
                      <div>
                        <button
                          type="button"
                          onClick={() => void handleExportCurrentChat()}
                          disabled={isExportingSingle || isImportingBackup}
                          data-testid="backup-export-single-button"
                          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-hairline bg-elevated px-3.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-[#5865F2] sm:w-auto"
                        >
                          {isExportingSingle ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                          ) : (
                            <FileDown className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                          )}
                          <span className="truncate">
                            {isExportingSingle
                              ? `Exporting ${activePersona.name}...`
                              : `Export "${activePersona.name}" (.json)`}
                          </span>
                        </button>
                      </div>
                    </section>

                    {/* Import Backup */}
                    <section
                      aria-label="Import Backup"
                      className="space-y-3 rounded-xl border border-hairline bg-sidebar p-4"
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-sm font-medium text-[#F2F3F5]">
                          Import Backup (.json)
                        </span>
                        <span className="text-[11px] text-[#80848E]">v1 &amp; v2 · max 25 MB</span>
                      </div>
                      <p className="text-xs leading-relaxed text-[#949BA4]">
                        Auto-detects Full Account or Single Persona backups. Restores full chat
                        history, Persona Memory, Today&apos;s Arc, Call Recaps, Pinned Messages,
                        and Global Memory safely without overwriting your API key.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <input
                          ref={importFileInputRef}
                          type="file"
                          accept=".json,application/json"
                          onChange={(e) => void handleImportFileChange(e)}
                          aria-label="Import backup JSON file"
                          className="sr-only"
                        />
                        <button
                          type="button"
                          onClick={() => importFileInputRef.current?.click()}
                          disabled={isImportingBackup || isExportingAll || isExportingSingle}
                          data-testid="backup-import-button"
                          className="inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/15 px-3.5 text-xs font-medium whitespace-nowrap text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-[#5865F2] sm:w-auto"
                        >
                          {isImportingBackup ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {isImportingBackup ? 'Importing Backup...' : 'Import Backup (.json)'}
                          </span>
                        </button>
                      </div>

                      {importError && (
                        <p
                          role="alert"
                          data-testid="backup-import-error"
                          className="flex items-start gap-1.5 text-xs text-[#F2797D]"
                        >
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{importError}</span>
                        </p>
                      )}
                    </section>
                  </div>
                );
              })()}
            </div>

            {/* Sticky Honest Footer */}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-hairline bg-elevated px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] md:px-6 md:py-3.5">
              <p className="min-w-0 text-[11px] leading-snug text-[#80848E]">
                {activeTab === 'account'
                  ? 'Password updates save immediately.'
                  : activeTab === 'profile'
                    ? 'Save Settings applies avatar & accent color.'
                    : activeTab === 'voice'
                      ? 'Mic & filter settings save immediately · Save Settings closes.'
                      : activeTab === 'backups'
                        ? 'Exports download immediately · Imports merge into your account.'
                        : 'Toggles & key removal save immediately · Save Settings commits API key.'}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="rounded-lg px-3.5 py-2 text-sm font-medium whitespace-nowrap text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveAllSettings}
                  data-testid="settings-save-button"
                  className="rounded-lg bg-[#5865F2] px-4 py-2 text-sm font-medium whitespace-nowrap text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                >
                  Save Settings
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </dialog>
  );
}
