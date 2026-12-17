import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Brain,
  Camera,
  CheckCircle2,
  Database,
  Globe,
  Loader2,
  Menu,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Phone,
  PhoneOff,
  PictureInPicture2,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActivityLogDrawer } from './components/ActivityLogDrawer';
import { AdminModal } from './components/AdminModal';
import { AuthScreen } from './components/AuthScreen';
import { LiveCaptions } from './components/LiveCaptions';
import { MemoryDrawer } from './components/MemoryDrawer';
import { MiniCallOverlay } from './components/MiniCallOverlay';
import { PersonaAvatar } from './components/PersonaAvatar';
import { PersonaModal } from './components/PersonaModal';
import { PersonaSidebar } from './components/PersonaSidebar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { StatsModal } from './components/StatsModal';
import { TelemetryStrip } from './components/TelemetryStrip';
import { VisionPreviewStage } from './components/VisionPreviewStage';
import { VoiceStage } from './components/VoiceStage';
import { DEFAULT_LIVE_MODEL_ID } from './constants/defaultPrompt';
import type { LiveModelId } from './constants/defaultPrompt';
import { DUPLEX_MODEL_ID } from './duplex/duplexClient';
import { hexToRgba } from './utils/visualizerMath';
import { useDocumentPip } from './hooks/useDocumentPip';
import { useDuplexVoiceCall } from './hooks/useDuplexVoiceCall';
import { useLiveVoiceCall } from './hooks/useLiveVoiceCall';
import type { CallNotice } from './hooks/useLiveVoiceCall';
import { useUsageSessionTracker } from './hooks/useUsageSessionTracker';
import { formatImportToastMessage } from './utils/backupTransfer';
import type { MergeImportResult } from './utils/backupTransfer';
import { deleteCaptionById, extractSpokenCaptions, formatCallDuration, isDividerEntry } from './utils/captions';
import type { CaptionEntry } from './utils/captions';
import { imageBlobToVisionFrame } from './utils/imageFrame';
import {
  composeSystemInstructionWithMemory,
  createDefaultPersonaMemory,
  createEmptyAboutYouProfile,
  formatMemoryInjectionLog,
  hasAboutYouProfileContent,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  rewritePersonaNameInMemoryText,
  sanitizeAboutYouProfile,
  shouldRunPostCallConsolidation,
} from './utils/memoryHelpers';
import type { AboutYouProfile, MemoryTranscriptLine } from './utils/memoryHelpers';
import {
  getPersonaMemoryBundle,
  loadLocalMemoryStore,
  resetPersonaMemoryInStore,
  saveLocalMemoryStore,
} from './utils/memoryStorage';
import type { LocalMemoryStoreState } from './utils/memoryStorage';
import {
  clearPersonaChatInStore,
  createPersonaInStore,
  createStarterPersonas,
  deletePersonaInStore,
  duplicatePersonaInStore,
  getActivePersona,
  loadPersonaStore,
  savePersonaStore,
  updatePersonaInStore,
} from './utils/personaStorage';
import type { Persona, PersonaDraftInput, PersonaMode, PersonaStoreState } from './utils/personaStorage';
import {
  deleteCustomTemplateFromList,
  loadLocalCustomTemplates,
  saveLocalCustomTemplates,
  upsertCustomTemplateInList,
} from './utils/personaTemplateStorage';
import type {
  CustomPersonaTemplate,
  CustomPersonaTemplateInput,
} from './utils/personaTemplateStorage';
import {
  clampScreenAudioVolume,
  DEFAULT_SCREEN_AUDIO_VOLUME,
  isDesktopScreenAudioSupported,
} from './utils/screenAudio';
import {
  loadVoiceSettings,
  saveVoiceSettings,
} from './utils/settingsStorage';
import type { VoiceEngineMode } from './utils/settingsStorage';
import {
  bulkImportToDb,
  consolidatePersonaMemory,
  createDbCustomTemplate,
  createDbPersona,
  deleteDbCallSummary,
  deleteDbCustomTemplate,
  deleteDbMessage,
  deleteDbPersona,
  detectLegacyLocalData,
  fetchAuthMe,
  fetchDbCustomTemplates,
  fetchDbGlobalMemory,
  fetchDbPersonaMemory,
  fetchDbPersonas,
  fetchDbSettings,
  fetchHealth,
  hasAcknowledgedLocalImport,
  logoutAccount,
  markLocalImportAcknowledged,
  resetDbPersona,
  saveDbGlobalMemory,
  saveDbMessage,
  saveDbPersonaMemory,
  saveDbSettings,
  updateDbCustomTemplate,
  updateDbPersona,
} from './utils/syncClient';
import type { AuthUser, LegacyLocalDataSummary } from './utils/syncClient';

interface ToastBanner extends CallNotice {
  id: string;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

export default function App() {
  const initialSettings = loadVoiceSettings();
  const [customApiKey, setCustomApiKey] = useState<string>(initialSettings.customApiKey);
  const [liveModel, setLiveModel] = useState<LiveModelId>(
    initialSettings.liveModel ?? DEFAULT_LIVE_MODEL_ID
  );
  const [micDeviceId, setMicDeviceId] = useState<string>(initialSettings.micDeviceId ?? '');
  const [googleSearchEnabled, setGoogleSearchEnabled] = useState<boolean>(
    initialSettings.googleSearchEnabled ?? false
  );
  const [pushToTalkEnabled, setPushToTalkEnabled] = useState<boolean>(
    initialSettings.pushToTalkEnabled ?? false
  );
  const [callChimesEnabled, setCallChimesEnabled] = useState<boolean>(
    initialSettings.callChimesEnabled ?? true
  );
  const [alwaysShowTelemetry, setAlwaysShowTelemetry] = useState<boolean>(
    initialSettings.alwaysShowTelemetry ?? false
  );
  const [aiVolume, setAiVolume] = useState<number>(initialSettings.aiVolume ?? 1);
  const lastNonZeroVolumeRef = useRef<number>(
    (initialSettings.aiVolume ?? 1) > 0 ? (initialSettings.aiVolume ?? 1) : 0.8
  );
  const desktopScreenAudioSupported = useMemo(() => isDesktopScreenAudioSupported(), []);
  const [includeScreenAudio, setIncludeScreenAudio] = useState<boolean>(
    initialSettings.includeScreenAudio ?? false
  );
  const [screenAudioVolume, setScreenAudioVolume] = useState<number>(
    initialSettings.screenAudioVolume ?? DEFAULT_SCREEN_AUDIO_VOLUME
  );
  const lastNonZeroScreenAudioVolumeRef = useRef<number>(
    (initialSettings.screenAudioVolume ?? DEFAULT_SCREEN_AUDIO_VOLUME) > 0
      ? (initialSettings.screenAudioVolume ?? DEFAULT_SCREEN_AUDIO_VOLUME)
      : DEFAULT_SCREEN_AUDIO_VOLUME
  );

  const [personaStore, setPersonaStore] = useState<PersonaStoreState>(() => loadPersonaStore());
  const [authChecked, setAuthChecked] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [hasUsers, setHasUsers] = useState(false);
  const [dbHydrated, setDbHydrated] = useState(false);
  const [hasSavedServerApiKey, setHasSavedServerApiKey] = useState(false);
  const [savedApiKeyPreview, setSavedApiKeyPreview] = useState<string | null>(null);
  const [legacyImportBanner, setLegacyImportBanner] = useState<LegacyLocalDataSummary | null>(null);
  const [isImportingLegacy, setIsImportingLegacy] = useState(false);
  const [buildStamp, setBuildStamp] = useState<{
    buildSha: string;
    buildTime: string;
    dbConnected: boolean;
  }>({
    buildSha: typeof __VESPER_BUILD_SHA__ !== 'undefined' ? __VESPER_BUILD_SHA__ : 'dev',
    buildTime: typeof __VESPER_BUILD_TIME__ !== 'undefined' ? __VESPER_BUILD_TIME__ : '',
    dbConnected: false,
  });
  const syncedMessageFingerprintsRef = useRef<Map<string, string>>(new Map());
  const personaStoreRef = useRef<PersonaStoreState>(personaStore);
  personaStoreRef.current = personaStore;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activityLogOpen, setActivityLogOpen] = useState(false);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [memoryStore, setMemoryStore] = useState<LocalMemoryStoreState>(() =>
    loadLocalMemoryStore()
  );
  const [customTemplates, setCustomTemplates] = useState<CustomPersonaTemplate[]>(() =>
    loadLocalCustomTemplates()
  );
  const customTemplatesRef = useRef<CustomPersonaTemplate[]>(customTemplates);
  customTemplatesRef.current = customTemplates;
  const memoryStoreRef = useRef<LocalMemoryStoreState>(memoryStore);
  memoryStoreRef.current = memoryStore;
  const [loadingMemoryPersonaId, setLoadingMemoryPersonaId] = useState<string | null>(null);
  const [consolidatingPersonaIds, setConsolidatingPersonaIds] = useState<string[]>([]);
  const consolidatingIdsRef = useRef<Set<string>>(new Set());
  const resetGenerationByPersonaRef = useRef<Map<string, number>>(new Map());
  const postCallConsolidationTimerRef = useRef<number | null>(null);
  const callStartSnapshotRef = useRef<{
    personaId: string;
    mode: PersonaMode;
    startedAtMs: number;
    existingIds: Set<string>;
    hadConnected: boolean;
    lastCheckpointTurnCount: number;
    resetGenerationAtStart: number;
    suppressedByReset?: boolean;
  } | null>(null);
  const [hasUnreadAlert, setHasUnreadAlert] = useState(false);
  const [mobilePersonasOpen, setMobilePersonasOpen] = useState(false);
  const [isSnappingScreen, setIsSnappingScreen] = useState(false);
  const [callImagesSentSeq, setCallImagesSentSeq] = useState(0);
  const [personaModalState, setPersonaModalState] = useState<{
    open: boolean;
    editing: Persona | null;
    initialTab?: 'custom' | 'templates';
  }>({ open: false, editing: null });
  const [toasts, setToasts] = useState<ToastBanner[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const activityLogOpenRef = useRef(activityLogOpen);
  activityLogOpenRef.current = activityLogOpen;

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (notice: CallNotice) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const banner: ToastBanner = { ...notice, id };
      setToasts((prev) => {
        // Deduplicate identical active titles so reconnect retries don't spam the stack
        const filtered = prev.filter((t) => t.title !== notice.title);
        return [...filtered.slice(-2), banner];
      });
      if ((notice.severity === 'error' || notice.severity === 'warning') && !activityLogOpenRef.current) {
        setHasUnreadAlert(true);
      }
      const durationMs = notice.severity === 'error' ? 10_000 : notice.severity === 'warning' ? 6500 : 4500;
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  const showToast = useCallback(
    (message: string) => {
      pushToast({ title: message, severity: 'success' });
    },
    [pushToast]
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const activePersona = getActivePersona(personaStore);

  const seedSyncedFingerprints = useCallback((personas: Persona[]) => {
    const map = new Map<string, string>();
    for (const p of personas) {
      for (const entry of p.captions) {
        if (entry.isFinal) {
          map.set(
            `${p.id}::${entry.id}`,
            `${entry.text}|${entry.interrupted ? 1 : 0}|${entry.grounded ? 1 : 0}|${entry.imageThumbnail ? entry.imageThumbnail.length : 0}`
          );
        }
      }
    }
    syncedMessageFingerprintsRef.current = map;
  }, []);

  // Bootstrap auth status and server health / build stamp on mount
  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const [authRes, healthRes] = await Promise.allSettled([fetchAuthMe(), fetchHealth()]);
      if (cancelled) return;

      if (healthRes.status === 'fulfilled') {
        setBuildStamp({
          buildSha: healthRes.value.buildSha || 'dev',
          buildTime: healthRes.value.buildTime || '',
          dbConnected: Boolean(healthRes.value.dbConnected),
        });
      }

      if (authRes.status === 'fulfilled') {
        setAuthEnabled(Boolean(authRes.value.authEnabled));
        setAuthUser(authRes.value.user);
        setAllowRegistration(Boolean(authRes.value.allowRegistration));
        setHasUsers(Boolean(authRes.value.hasUsers));
      } else {
        setAuthEnabled(false);
        setAuthUser(null);
      }
      setAuthChecked(true);
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  // Hydrate Postgres-backed personas & settings once authenticated
  useEffect(() => {
    if (!authEnabled || !authUser) {
      setDbHydrated(false);
      setLegacyImportBanner(null);
      return;
    }

    let cancelled = false;
    const hydrateFromDb = async () => {
      try {
        const [personasRes, settingsRes, globalMemRes, templatesRes] = await Promise.all([
          fetchDbPersonas(),
          fetchDbSettings(),
          fetchDbGlobalMemory().catch(() => ({
            content: '',
            profile: createEmptyAboutYouProfile(),
            updatedAt: null,
          })),
          fetchDbCustomTemplates().catch(() => ({ templates: [] })),
        ]);
        if (cancelled) return;
        setCustomTemplates(templatesRes.templates);

        // Apply synced user settings while preserving local per-device micDeviceId
        const s = settingsRes.settings;
        setLiveModel(s.liveModel);
        setGoogleSearchEnabled(s.googleSearchEnabled);
        setPushToTalkEnabled(s.pushToTalkEnabled);
        setCallChimesEnabled(s.callChimesEnabled);
        setAlwaysShowTelemetry(Boolean(s.alwaysShowTelemetry));
        setAiVolume(s.aiVolume);
        if (s.aiVolume > 0) {
          lastNonZeroVolumeRef.current = s.aiVolume;
        }
        setHasSavedServerApiKey(settingsRes.hasSavedCustomApiKey);
        setSavedApiKeyPreview(settingsRes.apiKeyPreview);
        if (settingsRes.hasSavedCustomApiKey) {
          setCustomApiKey('');
        }

        let loadedPersonas = personasRes.personas;
        if (loadedPersonas.length === 0) {
          // Seed starter personas into the new account so immediate edits/chats have FK rows
          const starters = createStarterPersonas();
          loadedPersonas = starters;
          void bulkImportToDb({
            personas: starters,
            activePersonaId: starters[0].id,
          }).catch(() => {});
        }

        seedSyncedFingerprints(loadedPersonas);
        const preferredActive =
          s.activePersonaId && loadedPersonas.some((p) => p.id === s.activePersonaId)
            ? s.activePersonaId
            : loadedPersonas[0].id;
        setPersonaStore({
          personas: loadedPersonas,
          activePersonaId: preferredActive,
        });

        const initialPersonaMem = await fetchDbPersonaMemory(preferredActive).catch(() => ({
          memory: createDefaultPersonaMemory(preferredActive),
          summaries: [],
        }));
        if (cancelled) return;

        setMemoryStore({
          global: globalMemRes,
          byPersona: {
            [preferredActive]: initialPersonaMem,
          },
        });
        setDbHydrated(true);

        // Offer 1-click legacy localStorage import whenever un-imported local personas/chats exist
        if (!hasAcknowledgedLocalImport(authUser.id)) {
          const legacy = detectLegacyLocalData();
          if (legacy.hasData) {
            setLegacyImportBanner(legacy);
          }
        }
      } catch (err) {
        if (!cancelled) {
          pushToast({
            title: 'Could not sync account data',
            detail: err instanceof Error ? err.message : 'Check your database connection.',
            severity: 'error',
          });
        }
      }
    };

    void hydrateFromDb();
    return () => {
      cancelled = true;
    };
  }, [authEnabled, authUser, pushToast, seedSyncedFingerprints]);

  // Persist persona store & memory store to localStorage ONLY in local fallback mode
  useEffect(() => {
    if (!authEnabled) {
      savePersonaStore(personaStore);
    }
  }, [authEnabled, personaStore]);

  useEffect(() => {
    if (!authEnabled) {
      saveLocalMemoryStore(memoryStore);
    }
  }, [authEnabled, memoryStore]);

  useEffect(() => {
    if (!authEnabled) {
      saveLocalCustomTemplates(customTemplates);
    }
  }, [authEnabled, customTemplates]);

  // Hydrate active persona's Living Memory from Postgres whenever switching personas or opening drawer
  useEffect(() => {
    if (!authEnabled || !authUser || !dbHydrated) return;
    const personaId = activePersona.id;
    let cancelled = false;
    const alreadyCached = Boolean(memoryStoreRef.current.byPersona[personaId]);
    if (!alreadyCached) {
      setLoadingMemoryPersonaId(personaId);
    }
    void fetchDbPersonaMemory(personaId)
      .then((bundle) => {
        if (cancelled) return;
        setMemoryStore((prev) => ({
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: bundle,
          },
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setLoadingMemoryPersonaId((curr) => (curr === personaId ? null : curr));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePersona.id, authEnabled, authUser, dbHydrated, memoryDrawerOpen]);

  // Sync newly finalized captions to Postgres automatically
  useEffect(() => {
    if (!authEnabled || !authUser || !dbHydrated) return;
    const syncedMap = syncedMessageFingerprintsRef.current;
    for (const persona of personaStore.personas) {
      for (const entry of persona.captions) {
        if (!entry.isFinal) continue;
        if (!entry.text.trim() && !entry.imageThumbnail) continue;
        const key = `${persona.id}::${entry.id}`;
        const fingerprint = `${entry.text}|${entry.interrupted ? 1 : 0}|${entry.grounded ? 1 : 0}|${entry.imageThumbnail ? entry.imageThumbnail.length : 0}`;
        if (syncedMap.get(key) !== fingerprint) {
          syncedMap.set(key, fingerprint);
          void saveDbMessage(persona.id, entry).catch(() => {});
        }
      }
    }
  }, [authEnabled, authUser, dbHydrated, personaStore.personas]);

  const handleUpdatePersonaCaptions = useCallback(
    (personaId: string, updater: (prev: CaptionEntry[]) => CaptionEntry[]) => {
      setPersonaStore((prev) => {
        const target = prev.personas.find((p) => p.id === personaId);
        if (!target) return prev;
        const nextCaptions = updater(target.captions);
        if (nextCaptions === target.captions) return prev;
        return updatePersonaInStore(prev, personaId, { captions: nextCaptions });
      });
    },
    []
  );

  const handleUpdatePersonaHandle = useCallback(
    (personaId: string, handle: string | null) => {
      setPersonaStore((prev) =>
        updatePersonaInStore(prev, personaId, { resumptionHandle: handle })
      );
    },
    []
  );

  const activeMemoryBundle = getPersonaMemoryBundle(memoryStore, activePersona.id);
  const buildSystemInstructionForActivePersona = useCallback(() => {
    const persona = getActivePersona(personaStoreRef.current);
    const currentMem = memoryStoreRef.current;
    const bundle = getPersonaMemoryBundle(currentMem, persona.id);
    return composeSystemInstructionWithMemory({
      baseInstruction: persona.systemInstruction,
      personaName: persona.name,
      now: new Date(),
      memoryEnabled: bundle.memory.memoryEnabled,
      globalMemory: currentMem.global.content,
      aboutYouProfile: currentMem.global.profile,
      personaMemory: bundle.memory.content,
      useGlobalMemory: bundle.memory.useGlobalMemory,
      injectRecaps: bundle.memory.injectRecaps,
      recentSummaries: bundle.summaries,
    });
  }, []);

  const effectiveSystemInstruction = useMemo(
    () =>
      composeSystemInstructionWithMemory({
        baseInstruction: activePersona.systemInstruction,
        personaName: activePersona.name,
        now: new Date(),
        memoryEnabled: activeMemoryBundle.memory.memoryEnabled,
        globalMemory: memoryStore.global.content,
        aboutYouProfile: memoryStore.global.profile,
        personaMemory: activeMemoryBundle.memory.content,
        useGlobalMemory: activeMemoryBundle.memory.useGlobalMemory,
        injectRecaps: activeMemoryBundle.memory.injectRecaps,
        recentSummaries: activeMemoryBundle.summaries,
      }),
    [
      activePersona.name,
      activePersona.systemInstruction,
      activeMemoryBundle.memory.content,
      activeMemoryBundle.memory.memoryEnabled,
      activeMemoryBundle.memory.useGlobalMemory,
      activeMemoryBundle.memory.injectRecaps,
      activeMemoryBundle.summaries,
      memoryStore.global.content,
      memoryStore.global.profile,
    ]
  );

  const effectiveIncludeScreenAudio = desktopScreenAudioSupported && includeScreenAudio;

  const liveCall = useLiveVoiceCall({
    activePersona,
    composedSystemInstruction: effectiveSystemInstruction,
    resolveSystemInstruction: buildSystemInstructionForActivePersona,
    customApiKey,
    liveModel,
    micDeviceId,
    googleSearchEnabled,
    pushToTalkEnabled,
    callChimesEnabled,
    aiVolume,
    includeScreenAudio: effectiveIncludeScreenAudio,
    screenAudioVolume,
    onUpdatePersonaCaptions: handleUpdatePersonaCaptions,
    onUpdatePersonaHandle: handleUpdatePersonaHandle,
    onNotice: pushToast,
  });

  const duplexCall = useDuplexVoiceCall({
    activePersona,
    composedSystemInstruction: effectiveSystemInstruction,
    resolveSystemInstruction: buildSystemInstructionForActivePersona,
    customApiKey,
    micDeviceId,
    pushToTalkEnabled,
    callChimesEnabled,
    aiVolume,
    includeScreenAudio: effectiveIncludeScreenAudio,
    screenAudioVolume,
    onUpdatePersonaCaptions: handleUpdatePersonaCaptions,
    onNotice: pushToast,
  });

  const isDuplexMode = activePersona.mode === 'duplex';
  const voiceMode: VoiceEngineMode = isDuplexMode ? 'duplex1' : 'live1';
  const status = isDuplexMode ? duplexCall.status : liveCall.status;
  const callPhase = isDuplexMode ? duplexCall.callPhase : liveCall.callPhase;
  const activeLiveModel = liveCall.activeLiveModel;
  const isCallActive = liveCall.isCallActive || duplexCall.isCallActive;
  const isMuted = isDuplexMode ? duplexCall.isMuted : liveCall.isMuted;
  const isPttHolding = isDuplexMode ? duplexCall.isPttHolding : liveCall.isPttHolding;
  const isModelSpeaking = isDuplexMode ? duplexCall.isModelSpeaking : liveCall.isModelSpeaking;
  const isWatchingScreen = isDuplexMode ? duplexCall.isWatchingScreen : liveCall.isWatchingScreen;
  const isWatchingCamera = isDuplexMode ? duplexCall.isWatchingCamera : liveCall.isWatchingCamera;
  const watchSource = isDuplexMode ? duplexCall.watchSource : liveCall.watchSource;
  const watchStream = isDuplexMode ? duplexCall.watchStream : liveCall.watchStream;
  const watchTrackLabel = isDuplexMode ? duplexCall.watchTrackLabel : liveCall.watchTrackLabel;
  const screenAudioStatus = isDuplexMode
    ? duplexCall.screenAudioStatus
    : liveCall.screenAudioStatus;
  const isScreenAudioMuted = isDuplexMode
    ? duplexCall.isScreenAudioMuted
    : liveCall.isScreenAudioMuted;
  const cameraFacingMode = isDuplexMode ? duplexCall.cameraFacingMode : liveCall.cameraFacingMode;
  const lastSentFrame = isDuplexMode ? duplexCall.lastSentFrame : liveCall.lastSentFrame;
  const inputAnalyser = isDuplexMode ? duplexCall.inputAnalyser : liveCall.inputAnalyser;
  const outputAnalyser = isDuplexMode ? duplexCall.outputAnalyser : liveCall.outputAnalyser;
  const isWakeLockActive = isDuplexMode ? duplexCall.isWakeLockActive : liveCall.isWakeLockActive;
  const hasResumptionHandle = isDuplexMode ? false : liveCall.hasResumptionHandle;
  const userLevel = isDuplexMode ? duplexCall.userLevel : liveCall.userLevel;
  const userClipping = isDuplexMode ? duplexCall.userClipping : liveCall.userClipping;
  const modelLevel = isDuplexMode ? duplexCall.modelLevel : liveCall.modelLevel;
  const activeMicName = isDuplexMode ? duplexCall.activeMicName : liveCall.activeMicName;
  const noMicSignalWarning = isDuplexMode ? duplexCall.noMicSignalWarning : liveCall.noMicSignalWarning;
  const durationSeconds = isDuplexMode ? duplexCall.durationSeconds : liveCall.durationSeconds;
  const loadingMemoryLines = isDuplexMode ? 0 : liveCall.loadingMemoryLines;
  const thinkingElapsedSec = isDuplexMode ? 0 : liveCall.thinkingElapsedSec;
  const waitingOnGoogleSec = isDuplexMode ? null : liveCall.waitingOnGoogleSec;
  const lastResponseLatencyMs = isDuplexMode
    ? duplexCall.lastResponseLatencyMs
    : liveCall.lastResponseLatencyMs;
  const lastServerPacketAgoSec = isDuplexMode
    ? duplexCall.lastServerPacketAgoSec
    : liveCall.lastServerPacketAgoSec;
  const lastServerPacketTone = isDuplexMode
    ? duplexCall.lastServerPacketTone
    : liveCall.lastServerPacketTone;
  const tokenCount = isDuplexMode ? null : liveCall.tokenCount;
  const recentlyCompressed = isDuplexMode ? false : liveCall.recentlyCompressed;
  const goAwaySecondsLeft = isDuplexMode ? null : liveCall.goAwaySecondsLeft;
  const watchNextFrameSeconds = isDuplexMode ? null : liveCall.watchNextFrameSeconds;
  const activityEvents = isDuplexMode ? duplexCall.activityEvents : liveCall.activityEvents;
  const logActiveActivityEvent = isDuplexMode
    ? duplexCall.logActivityEvent
    : liveCall.logActivityEvent;
  const rawStartCall = isDuplexMode ? duplexCall.startCall : liveCall.startCall;
  const startCall = useCallback(async () => {
    const bundle = getPersonaMemoryBundle(memoryStoreRef.current, activePersona.id);
    if (!bundle.memory.memoryEnabled) {
      logActiveActivityEvent('info', `Living Memory is OFF for ${activePersona.name} (stateless call)`);
    } else {
      const injectionMessage = formatMemoryInjectionLog({
        memoryEnabled: bundle.memory.memoryEnabled,
        personaMemory: bundle.memory.content,
        globalMemory: memoryStoreRef.current.global.content,
        aboutYouProfile: memoryStoreRef.current.global.profile,
        useGlobalMemory: bundle.memory.useGlobalMemory,
        injectRecaps: bundle.memory.injectRecaps,
        recapCount: bundle.summaries.length,
      });
      if (injectionMessage) {
        logActiveActivityEvent('info', injectionMessage);
      }
    }
    return rawStartCall();
  }, [activePersona.id, activePersona.name, logActiveActivityEvent, rawStartCall]);
  const endCall = isDuplexMode ? duplexCall.endCall : liveCall.endCall;
  const reconnectCall = isDuplexMode ? duplexCall.reconnectCall : liveCall.reconnectCall;
  const toggleMute = isDuplexMode ? duplexCall.toggleMute : liveCall.toggleMute;
  const setPttHolding = isDuplexMode ? duplexCall.setPttHolding : liveCall.setPttHolding;
  const sendTextMessage = useCallback(
    (text: string) => (isDuplexMode ? false : liveCall.sendTextMessage(text)),
    [isDuplexMode, liveCall]
  );
  const sendImageFrame = isDuplexMode ? duplexCall.sendImageFrame : liveCall.sendImageFrame;
  const snapScreen = isDuplexMode ? duplexCall.snapScreen : liveCall.snapScreen;
  const toggleWatchScreen = isDuplexMode ? duplexCall.toggleWatchScreen : liveCall.toggleWatchScreen;
  const switchWatchScreen = isDuplexMode ? duplexCall.switchWatchScreen : liveCall.switchWatchScreen;
  const rawToggleScreenAudioMute = isDuplexMode
    ? duplexCall.toggleScreenAudioMute
    : liveCall.toggleScreenAudioMute;
  const toggleWatchCamera = isDuplexMode ? duplexCall.toggleWatchCamera : liveCall.toggleWatchCamera;
  const flipWatchCamera = isDuplexMode ? duplexCall.flipWatchCamera : liveCall.flipWatchCamera;
  const stopScreenWatch = isDuplexMode ? duplexCall.stopScreenWatch : liveCall.stopScreenWatch;
  const documentPip = useDocumentPip({
    width: 340,
    height: 210,
    title: `${activePersona.name} · Vesper Voice`,
  });

  // Track voice call usage sessions reliably in Postgres (heartbeat + keepalive pagehide + server fallback)
  const activeSessionModel = isDuplexMode ? DUPLEX_MODEL_ID : activeLiveModel;
  const { flushEndUsageSession } = useUsageSessionTracker({
    authEnabled,
    isAuthenticated: Boolean(authUser),
    personaId: activePersona.id,
    personaName: activePersona.name,
    mode: activePersona.mode,
    model: activeSessionModel,
    captions: activePersona.captions,
    isCallActive,
    status,
    isWatchingScreen,
    isWatchingCamera,
    imagesSentSeq: callImagesSentSeq,
  });

  const runMemoryConsolidation = useCallback(
    async (
      personaId: string,
      options: {
        trigger: 'auto' | 'checkpoint' | 'manual';
        transcriptOverride?: MemoryTranscriptLine[];
        durationSeconds?: number;
        mode?: PersonaMode;
      }
    ): Promise<void> => {
      // Strictly guard against duplicate concurrent consolidation requests for the same persona
      if (consolidatingIdsRef.current.has(personaId)) {
        if (options.trigger === 'manual') {
          throw new Error('Memory consolidation is already running for this persona.');
        }
        return;
      }

      const persona = personaStoreRef.current.personas.find((p) => p.id === personaId);
      if (!persona) return;

      const currentMemState = memoryStoreRef.current;
      const currentBundle = getPersonaMemoryBundle(currentMemState, personaId);
      const isBackground = options.trigger === 'auto' || options.trigger === 'checkpoint';
      if (!currentBundle.memory.memoryEnabled) {
        if (options.trigger === 'manual') {
          throw new Error('Memory is turned off for this persona. Turn on Memory Enabled first.');
        }
        return;
      }
      if (isBackground && !currentBundle.memory.autoUpdate) {
        return;
      }

      // Text-only spoken caption lines (never include imageThumbnail / imageDataUrl)
      const transcript: MemoryTranscriptLine[] =
        options.transcriptOverride ??
        extractSpokenCaptions(persona.captions, MAX_CONSOLIDATION_TRANSCRIPT_LINES);

      const totalChars = transcript.reduce((sum, line) => sum + line.text.trim().length, 0);
      if (transcript.length < 2 || totalChars < 10) {
        if (options.trigger === 'manual') {
          throw new Error('Need at least 2 spoken conversation turns before consolidating memory.');
        }
        return;
      }

      const startResetGen = resetGenerationByPersonaRef.current.get(personaId) ?? 0;
      consolidatingIdsRef.current.add(personaId);
      setConsolidatingPersonaIds(Array.from(consolidatingIdsRef.current));

      try {
        const isDbMode = Boolean(authEnabled && authUser && dbHydrated);
        const result = await consolidatePersonaMemory(personaId, {
          personaName: persona.name,
          transcript,
          mode: options.mode ?? persona.mode,
          durationSeconds: options.durationSeconds ?? 0,
          skipCallSummary: options.trigger === 'checkpoint',
          customApiKey: customApiKey.trim() || undefined,
          ...(!isDbMode
            ? {
                existingGlobalMemory: currentMemState.global.content,
                existingPersonaMemory: currentBundle.memory.content,
                memoryEnabled: currentBundle.memory.memoryEnabled,
                autoUpdate: currentBundle.memory.autoUpdate,
                useGlobalMemory: currentBundle.memory.useGlobalMemory,
                injectRecaps: currentBundle.memory.injectRecaps,
              }
            : {}),
        });

        // If Clear Chat or Full Reset ran while distillation was in-flight, discard stale output
        if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) !== startResetGen) {
          return;
        }

        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, personaId);
          const nextSummaries = result.callSummary
            ? [
                result.callSummary,
                ...prevBundle.summaries.filter((s) => s.id !== result.callSummary!.id),
              ].slice(0, 50)
            : prevBundle.summaries;

          return {
            global: result.globalMemoryUpdated
              ? {
                  content: result.globalMemory.content,
                  profile: result.globalMemory.profile ?? prev.global.profile,
                  updatedAt: result.globalMemory.updatedAt ?? new Date().toISOString(),
                }
              : prev.global,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                memory: {
                  ...prevBundle.memory,
                  ...result.memory,
                },
                summaries: nextSummaries,
              },
            },
          };
        });

        if (options.trigger === 'checkpoint') {
          logActiveActivityEvent(
            'memory',
            'Living Memory checkpoint saved',
            `${transcript.length} finalized turns distilled`
          );
        } else if (options.trigger === 'manual') {
          showToast(
            result.globalMemoryUpdated
              ? `Updated ${persona.name}'s memory, global memory, and call recap.`
              : `Updated ${persona.name}'s memory and saved a call recap.`
          );
        }
      } catch (err) {
        if (isBackground) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[Vesper Memory] Background consolidation skipped for ${persona.name}:`, msg);
          return;
        }
        throw err;
      } finally {
        consolidatingIdsRef.current.delete(personaId);
        setConsolidatingPersonaIds(Array.from(consolidatingIdsRef.current));
      }
    },
    [authEnabled, authUser, customApiKey, dbHydrated, logActiveActivityEvent, showToast]
  );

  // Track call start/end lifecycle: mid-call checkpoints (~every 20 finalized turns) + post-call recap
  useEffect(() => {
    const MID_CALL_CHECKPOINT_TURNS = 20;

    if (isCallActive) {
      if (!callStartSnapshotRef.current) {
        callStartSnapshotRef.current = {
          personaId: activePersona.id,
          mode: activePersona.mode,
          startedAtMs: Date.now(),
          existingIds: new Set(activePersona.captions.map((c) => c.id)),
          hadConnected: status === 'connected',
          lastCheckpointTurnCount: 0,
          resetGenerationAtStart: resetGenerationByPersonaRef.current.get(activePersona.id) ?? 0,
          suppressedByReset: false,
        };
      } else {
        if (status === 'connected') {
          callStartSnapshotRef.current.hadConnected = true;
        }
        const snapshot = callStartSnapshotRef.current;
        const currentResetGen = resetGenerationByPersonaRef.current.get(snapshot.personaId) ?? 0;
        if (
          status === 'connected' &&
          snapshot.personaId === activePersona.id &&
          !snapshot.suppressedByReset &&
          currentResetGen === snapshot.resetGenerationAtStart &&
          !consolidatingIdsRef.current.has(snapshot.personaId)
        ) {
          const finalizedNewTurns: MemoryTranscriptLine[] = activePersona.captions
            .filter(
              (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
                !snapshot.existingIds.has(entry.id) &&
                entry.isFinal &&
                !isDividerEntry(entry) &&
                (entry.speaker === 'user' || entry.speaker === 'model') &&
                entry.text.trim().length > 0
            )
            .map((entry) => ({
              speaker: entry.speaker,
              text: entry.text.trim(),
            }));

          if (
            getPersonaMemoryBundle(memoryStoreRef.current, snapshot.personaId).memory.memoryEnabled &&
            finalizedNewTurns.length - snapshot.lastCheckpointTurnCount >=
              MID_CALL_CHECKPOINT_TURNS
          ) {
            snapshot.lastCheckpointTurnCount = finalizedNewTurns.length;
            const elapsedSec = Math.max(1, Math.round((Date.now() - snapshot.startedAtMs) / 1000));
            void runMemoryConsolidation(snapshot.personaId, {
              trigger: 'checkpoint',
              transcriptOverride: finalizedNewTurns.slice(-MAX_CONSOLIDATION_TRANSCRIPT_LINES),
              durationSeconds: elapsedSec,
              mode: snapshot.mode,
            });
          }
        }
      }
      return;
    }

    const snapshot = callStartSnapshotRef.current;
    if (!snapshot) return;
    callStartSnapshotRef.current = null;

    const currentResetGen = resetGenerationByPersonaRef.current.get(snapshot.personaId) ?? 0;
    const postCallMemoryEnabled = getPersonaMemoryBundle(
      memoryStoreRef.current,
      snapshot.personaId
    ).memory.memoryEnabled;
    if (
      !shouldRunPostCallConsolidation({
        hadConnected: snapshot.hadConnected,
        memoryEnabled: postCallMemoryEnabled,
        suppressedByReset: snapshot.suppressedByReset,
        resetGenerationAtStart: snapshot.resetGenerationAtStart,
        currentResetGeneration: currentResetGen,
      })
    ) {
      return;
    }

    const elapsedSec = Math.max(1, Math.round((Date.now() - snapshot.startedAtMs) / 1000));
    if (postCallConsolidationTimerRef.current !== null) {
      window.clearTimeout(postCallConsolidationTimerRef.current);
    }
    const timer = window.setTimeout(() => {
      postCallConsolidationTimerRef.current = null;
      if (
        (resetGenerationByPersonaRef.current.get(snapshot.personaId) ?? 0) !==
          snapshot.resetGenerationAtStart ||
        !getPersonaMemoryBundle(memoryStoreRef.current, snapshot.personaId).memory.memoryEnabled
      ) {
        return;
      }
      const targetPersona = personaStoreRef.current.personas.find(
        (p) => p.id === snapshot.personaId
      );
      if (!targetPersona) return;

      const newSpokenTurns: MemoryTranscriptLine[] = targetPersona.captions
        .filter(
          (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
            !snapshot.existingIds.has(entry.id) &&
            !isDividerEntry(entry) &&
            (entry.speaker === 'user' || entry.speaker === 'model') &&
            entry.text.trim().length > 0
        )
        .map((entry) => ({
          speaker: entry.speaker,
          text: entry.text.trim(),
        }))
        .slice(-MAX_CONSOLIDATION_TRANSCRIPT_LINES);

      if (newSpokenTurns.length >= 2) {
        void runMemoryConsolidation(snapshot.personaId, {
          trigger: 'auto',
          transcriptOverride: newSpokenTurns,
          durationSeconds: elapsedSec,
          mode: snapshot.mode,
        });
      }
    }, 200);
    postCallConsolidationTimerRef.current = timer;

    return () => {
      window.clearTimeout(timer);
      if (postCallConsolidationTimerRef.current === timer) {
        postCallConsolidationTimerRef.current = null;
      }
    };
  }, [activePersona.captions, activePersona.id, activePersona.mode, isCallActive, runMemoryConsolidation, status]);

  const handleSavePersonaMemory = useCallback(
    async (patch: {
      content?: string;
      memoryEnabled?: boolean;
      autoUpdate?: boolean;
      useGlobalMemory?: boolean;
      injectRecaps?: boolean;
    }) => {
      const personaId = activePersona.id;
      const nowIso = new Date().toISOString();
      if (authEnabled && authUser && dbHydrated) {
        const res = await saveDbPersonaMemory(personaId, patch);
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, personaId);
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                ...prevBundle,
                memory: res.memory,
              },
            },
          };
        });
      } else {
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, personaId);
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                ...prevBundle,
                memory: {
                  ...prevBundle.memory,
                  ...(patch.content !== undefined ? { content: patch.content.trim() } : {}),
                  ...(patch.memoryEnabled !== undefined
                    ? { memoryEnabled: patch.memoryEnabled }
                    : {}),
                  ...(patch.autoUpdate !== undefined ? { autoUpdate: patch.autoUpdate } : {}),
                  ...(patch.useGlobalMemory !== undefined
                    ? { useGlobalMemory: patch.useGlobalMemory }
                    : {}),
                  ...(patch.injectRecaps !== undefined
                    ? { injectRecaps: patch.injectRecaps }
                    : {}),
                  updatedAt: nowIso,
                },
              },
            },
          };
        });
      }
    },
    [activePersona.id, authEnabled, authUser, dbHydrated]
  );

  const handleSaveGlobalMemory = useCallback(
    async (patch: { content?: string; profile?: AboutYouProfile }) => {
      if (authEnabled && authUser && dbHydrated) {
        const saved = await saveDbGlobalMemory(patch);
        setMemoryStore((prev) => ({
          ...prev,
          global: saved,
        }));
      } else {
        setMemoryStore((prev) => ({
          ...prev,
          global: {
            content: patch.content !== undefined ? patch.content.trim() : prev.global.content,
            profile:
              patch.profile !== undefined
                ? sanitizeAboutYouProfile(patch.profile)
                : sanitizeAboutYouProfile(prev.global.profile),
            updatedAt: new Date().toISOString(),
          },
        }));
      }
    },
    [authEnabled, authUser, dbHydrated]
  );

  const handleDeleteCallSummary = useCallback(
    async (summaryId: string) => {
      const personaId = activePersona.id;
      if (authEnabled && authUser && dbHydrated) {
        await deleteDbCallSummary(personaId, summaryId);
      }
      setMemoryStore((prev) => {
        const prevBundle = getPersonaMemoryBundle(prev, personaId);
        return {
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: {
              ...prevBundle,
              summaries: prevBundle.summaries.filter((s) => s.id !== summaryId),
            },
          },
        };
      });
    },
    [activePersona.id, authEnabled, authUser, dbHydrated]
  );

  const handleConsolidateNow = useCallback(async () => {
    await runMemoryConsolidation(activePersona.id, {
      trigger: 'manual',
      mode: activePersona.mode,
    });
  }, [activePersona.id, activePersona.mode, runMemoryConsolidation]);

  const handleAuthenticated = useCallback((user: AuthUser) => {
    setAuthUser(user);
    setHasUsers(true);
  }, []);

  const handleLogout = useCallback(async () => {
    if (isCallActive) {
      endCall();
    }
    flushEndUsageSession({ keepalive: true });
    try {
      await logoutAccount();
    } catch {
      // Clear local session state even if network call fails
    }
    setAuthUser(null);
    setDbHydrated(false);
    setMemoryDrawerOpen(false);
    setStatsOpen(false);
    setAdminOpen(false);
    setMemoryStore({
      global: { content: '', profile: createEmptyAboutYouProfile(), updatedAt: null },
      byPersona: {},
    });
    setCustomTemplates([]);
    setHasSavedServerApiKey(false);
    setSavedApiKeyPreview(null);
    setCustomApiKey('');
    setLegacyImportBanner(null);
  }, [endCall, flushEndUsageSession, isCallActive]);

  const handleImportLegacyLocalData = useCallback(async () => {
    if (!authUser || !legacyImportBanner || isImportingLegacy) return;
    setIsImportingLegacy(true);
    try {
      const result = await bulkImportToDb({
        personas: legacyImportBanner.personas,
        activePersonaId: legacyImportBanner.activePersonaId,
      });
      const refreshed = await fetchDbPersonas();
      if (refreshed.personas.length > 0) {
        seedSyncedFingerprints(refreshed.personas);
        const preferredActive = refreshed.personas.some(
          (p) => p.id === legacyImportBanner.activePersonaId
        )
          ? legacyImportBanner.activePersonaId
          : refreshed.personas[0].id;
        setPersonaStore({
          personas: refreshed.personas,
          activePersonaId: preferredActive,
        });
      }
      markLocalImportAcknowledged(authUser.id);
      setLegacyImportBanner(null);
      showToast(
        `Imported ${result.importedPersonas} ${result.importedPersonas === 1 ? 'persona' : 'personas'} & ${result.importedMessages} ${result.importedMessages === 1 ? 'message' : 'messages'} into your account.`
      );
    } catch (err) {
      pushToast({
        title: 'Import failed',
        detail: err instanceof Error ? err.message : 'Could not import local personas & chats.',
        severity: 'error',
      });
    } finally {
      setIsImportingLegacy(false);
    }
  }, [authUser, isImportingLegacy, legacyImportBanner, pushToast, seedSyncedFingerprints, showToast]);

  const handleDismissLegacyImport = useCallback(() => {
    if (authUser) {
      markLocalImportAcknowledged(authUser.id);
    }
    setLegacyImportBanner(null);
  }, [authUser]);

  const handleClearSavedServerApiKey = useCallback(async () => {
    if (!authEnabled || !authUser) return;
    try {
      const res = await saveDbSettings({ clearCustomApiKey: true });
      setHasSavedServerApiKey(res.hasSavedCustomApiKey);
      setSavedApiKeyPreview(res.apiKeyPreview);
      setCustomApiKey('');
      showToast('Removed saved API key from your account.');
    } catch (err) {
      pushToast({
        title: 'Could not remove saved API key',
        detail: err instanceof Error ? err.message : 'Try again in Settings.',
        severity: 'error',
      });
    }
  }, [authEnabled, authUser, pushToast, showToast]);
  const clearActivityEvents = isDuplexMode
    ? duplexCall.clearActivityEvents
    : liveCall.clearActivityEvents;
  const syncLiveSystemInstruction = useCallback(
    (instruction: string) => {
      if (!isDuplexMode) {
        liveCall.syncLiveSystemInstruction(instruction);
      }
    },
    [isDuplexMode, liveCall]
  );

  const persistPrefs = useCallback(
    (patch: {
      customApiKey?: string;
      systemInstruction?: string;
      liveModel?: LiveModelId;
      micDeviceId?: string;
      googleSearchEnabled?: boolean;
      pushToTalkEnabled?: boolean;
      callChimesEnabled?: boolean;
      alwaysShowTelemetry?: boolean;
      aiVolume?: number;
      includeScreenAudio?: boolean;
      screenAudioVolume?: number;
    }) => {
      const saved = saveVoiceSettings({
        customApiKey: authEnabled ? '' : (patch.customApiKey ?? customApiKey),
        systemInstruction: patch.systemInstruction ?? activePersona.systemInstruction,
        liveModel: patch.liveModel ?? liveModel,
        micDeviceId: patch.micDeviceId ?? micDeviceId,
        googleSearchEnabled: patch.googleSearchEnabled ?? googleSearchEnabled,
        pushToTalkEnabled: patch.pushToTalkEnabled ?? pushToTalkEnabled,
        callChimesEnabled: patch.callChimesEnabled ?? callChimesEnabled,
        alwaysShowTelemetry: patch.alwaysShowTelemetry ?? alwaysShowTelemetry,
        aiVolume: patch.aiVolume ?? aiVolume,
        includeScreenAudio: patch.includeScreenAudio ?? includeScreenAudio,
        screenAudioVolume: patch.screenAudioVolume ?? screenAudioVolume,
      });

      if (authEnabled && authUser && dbHydrated) {
        const hasSyncedField =
          patch.liveModel !== undefined ||
          patch.googleSearchEnabled !== undefined ||
          patch.pushToTalkEnabled !== undefined ||
          patch.callChimesEnabled !== undefined ||
          patch.alwaysShowTelemetry !== undefined ||
          patch.aiVolume !== undefined ||
          (patch.customApiKey !== undefined && patch.customApiKey.trim().length > 0);
        if (hasSyncedField) {
          void saveDbSettings({
            settings: {
              liveModel: saved.liveModel,
              googleSearchEnabled: saved.googleSearchEnabled,
              pushToTalkEnabled: saved.pushToTalkEnabled,
              callChimesEnabled: saved.callChimesEnabled,
              alwaysShowTelemetry: saved.alwaysShowTelemetry,
              aiVolume: saved.aiVolume,
            },
            ...(patch.customApiKey && patch.customApiKey.trim().length > 0
              ? { customApiKey: patch.customApiKey.trim() }
              : {}),
          })
            .then((res) => {
              setHasSavedServerApiKey(res.hasSavedCustomApiKey);
              setSavedApiKeyPreview(res.apiKeyPreview);
              if (res.hasSavedCustomApiKey && patch.customApiKey?.trim()) {
                setCustomApiKey('');
              }
            })
            .catch(() => {});
        }
      }

      return saved;
    },
    [
      activePersona.systemInstruction,
      aiVolume,
      alwaysShowTelemetry,
      authEnabled,
      authUser,
      callChimesEnabled,
      customApiKey,
      dbHydrated,
      googleSearchEnabled,
      includeScreenAudio,
      liveModel,
      micDeviceId,
      pushToTalkEnabled,
      screenAudioVolume,
    ]
  );

  const handleSelectPersona = useCallback(
    (id: string) => {
      if (id === personaStore.activePersonaId) return;
      if (isCallActive) {
        endCall();
      }
      setPersonaStore((prev) => ({
        ...prev,
        activePersonaId: id,
      }));
      if (authEnabled && authUser && dbHydrated) {
        void saveDbSettings({ settings: { activePersonaId: id } }).catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated, endCall, isCallActive, personaStore.activePersonaId]
  );

  const handleSavePersonaModal = useCallback(
    (draft: PersonaDraftInput, editingId: string | null) => {
      if (editingId) {
        const prevPersona = personaStoreRef.current.personas.find((p) => p.id === editingId) ?? null;
        const trimmedNextName = draft.name.trim();
        const renamedFrom =
          prevPersona && trimmedNextName && prevPersona.name !== trimmedNextName
            ? prevPersona.name
            : null;
        const isEditingActive = editingId === activePersona.id;
        const modeChanged =
          isEditingActive && draft.mode !== undefined && draft.mode !== activePersona.mode;
        const instructionChanged =
          isEditingActive && draft.systemInstruction !== activePersona.systemInstruction;
        if (isCallActive && modeChanged) {
          endCall();
        }
        setPersonaStore((prev) => updatePersonaInStore(prev, editingId, draft));

        // Optimistically rewrite standalone references to the old name in local memory/recaps
        if (renamedFrom) {
          setMemoryStore((prev) => {
            const prevBundle = getPersonaMemoryBundle(prev, editingId);
            const nextMemContent = rewritePersonaNameInMemoryText(
              prevBundle.memory.content,
              renamedFrom,
              trimmedNextName
            );
            const nextSummaries = prevBundle.summaries.map((s) => ({
              ...s,
              summary: rewritePersonaNameInMemoryText(s.summary, renamedFrom, trimmedNextName),
            }));
            const changed =
              nextMemContent !== prevBundle.memory.content ||
              nextSummaries.some((s, idx) => s.summary !== prevBundle.summaries[idx]?.summary);
            if (!changed) return prev;
            return {
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [editingId]: {
                  memory: { ...prevBundle.memory, content: nextMemContent },
                  summaries: nextSummaries,
                },
              },
            };
          });
        }

        if (authEnabled && authUser && dbHydrated) {
          void updateDbPersona(editingId, draft)
            .then((res) => {
              if (res?.createdAt && prevPersona && !prevPersona.createdAt) {
                setPersonaStore((prev) =>
                  updatePersonaInStore(prev, editingId, { createdAt: res.createdAt })
                );
              }
              if (res?.memoryUpdated && (res.memory || res.summaries)) {
                setMemoryStore((prev) => {
                  const prevBundle = getPersonaMemoryBundle(prev, editingId);
                  return {
                    ...prev,
                    byPersona: {
                      ...prev.byPersona,
                      [editingId]: {
                        memory: res.memory ? { ...prevBundle.memory, ...res.memory } : prevBundle.memory,
                        summaries: res.summaries ?? prevBundle.summaries,
                      },
                    },
                  };
                });
              }
            })
            .catch(() => {});
        }
        if (isCallActive && !modeChanged && (instructionChanged || Boolean(renamedFrom))) {
          const latestBundle = getPersonaMemoryBundle(memoryStoreRef.current, editingId);
          syncLiveSystemInstruction(
            composeSystemInstructionWithMemory({
              baseInstruction: draft.systemInstruction,
              personaName: trimmedNextName || prevPersona?.name,
              now: new Date(),
              memoryEnabled: latestBundle.memory.memoryEnabled,
              globalMemory: memoryStoreRef.current.global.content,
              aboutYouProfile: memoryStoreRef.current.global.profile,
              personaMemory: latestBundle.memory.content,
              useGlobalMemory: latestBundle.memory.useGlobalMemory,
              injectRecaps: latestBundle.memory.injectRecaps,
              recentSummaries: latestBundle.summaries,
            })
          );
        }
      } else {
        if (isCallActive) {
          endCall();
        }
        const next = createPersonaInStore(personaStoreRef.current, draft);
        const createdPersona = next.personas[next.personas.length - 1] ?? null;
        const nextIndex = Math.max(0, next.personas.length - 1);
        setPersonaStore(next);
        if (authEnabled && authUser && dbHydrated && createdPersona) {
          void createDbPersona(createdPersona, nextIndex).catch(() => {});
          void saveDbSettings({ settings: { activePersonaId: createdPersona.id } }).catch(() => {});
        }
      }
    },
    [
      activePersona.id,
      activePersona.mode,
      activePersona.systemInstruction,
      authEnabled,
      authUser,
      dbHydrated,
      endCall,
      isCallActive,
      syncLiveSystemInstruction,
    ]
  );

  const handleDuplicatePersona = useCallback(
    (id: string) => {
      if (isCallActive) {
        endCall();
      }
      const next = duplicatePersonaInStore(personaStoreRef.current, id);
      const duplicatedIndex = next.personas.findIndex((p) => p.id === next.activePersonaId);
      const duplicatedPersona = next.personas[duplicatedIndex] ?? null;
      setPersonaStore(next);
      if (authEnabled && authUser && dbHydrated && duplicatedPersona) {
        void createDbPersona(duplicatedPersona, Math.max(0, duplicatedIndex)).catch(() => {});
        void saveDbSettings({ settings: { activePersonaId: duplicatedPersona.id } }).catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated, endCall, isCallActive]
  );

  const handleDeletePersona = useCallback(
    (id: string) => {
      if (id === activePersona.id && isCallActive) {
        endCall();
      }
      const current = personaStoreRef.current;
      const next = deletePersonaInStore(current, id);
      const deleted = next !== current;
      setPersonaStore(next);
      if (deleted) {
        setMemoryStore((prev) => {
          if (!(id in prev.byPersona)) return prev;
          const nextByPersona = { ...prev.byPersona };
          delete nextByPersona[id];
          return { ...prev, byPersona: nextByPersona };
        });
      }
      if (deleted && authEnabled && authUser && dbHydrated) {
        void deleteDbPersona(id).catch(() => {});
        void saveDbSettings({ settings: { activePersonaId: next.activePersonaId } }).catch(() => {});
      }
    },
    [activePersona.id, authEnabled, authUser, dbHydrated, endCall, isCallActive]
  );

  const handleTogglePinPersona = useCallback(
    (id: string) => {
      const target = personaStoreRef.current.personas.find((p) => p.id === id);
      if (!target) return;
      const nextPinned = !Boolean(target.pinned);
      // Pinning/unpinning never alters lastMessageAt or createdAt so unpinning restores true chronological spot
      setPersonaStore((prev) => updatePersonaInStore(prev, id, { pinned: nextPinned }));
      if (authEnabled && authUser && dbHydrated) {
        void updateDbPersona(id, { pinned: nextPinned })
          .then((res) => {
            if (res?.createdAt && !target.createdAt) {
              setPersonaStore((prev) =>
                updatePersonaInStore(prev, id, { createdAt: res.createdAt })
              );
            }
          })
          .catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated]
  );

  const handleQuickSwitchMode = useCallback(
    (nextMode: PersonaMode) => {
      if (isCallActive || nextMode === activePersona.mode) return;
      const id = activePersona.id;
      setPersonaStore((prev) => updatePersonaInStore(prev, id, { mode: nextMode }));
      if (authEnabled && authUser && dbHydrated) {
        void updateDbPersona(id, { mode: nextMode })
          .then((res) => {
            if (res?.createdAt && !activePersona.createdAt) {
              setPersonaStore((prev) =>
                updatePersonaInStore(prev, id, { createdAt: res.createdAt })
              );
            }
          })
          .catch(() => {});
      }
    },
    [activePersona.createdAt, activePersona.id, activePersona.mode, authEnabled, authUser, dbHydrated, isCallActive]
  );

  const handleSaveCustomTemplate = useCallback(
    async (
      input: CustomPersonaTemplateInput,
      editingTemplateId?: string | null
    ): Promise<CustomPersonaTemplate> => {
      if (authEnabled && authUser && dbHydrated) {
        const res = editingTemplateId
          ? await updateDbCustomTemplate(editingTemplateId, input)
          : await createDbCustomTemplate(input);
        setCustomTemplates((prev) => [
          res.template,
          ...prev.filter((t) => t.id !== res.template.id),
        ]);
        return res.template;
      }
      const next = upsertCustomTemplateInList(
        customTemplatesRef.current,
        input,
        editingTemplateId
      );
      setCustomTemplates(next.templates);
      return next.saved;
    },
    [authEnabled, authUser, dbHydrated]
  );

  const handleDeleteCustomTemplate = useCallback(
    async (templateId: string): Promise<void> => {
      if (authEnabled && authUser && dbHydrated) {
        await deleteDbCustomTemplate(templateId);
      }
      setCustomTemplates((prev) => deleteCustomTemplateFromList(prev, templateId));
    },
    [authEnabled, authUser, dbHydrated]
  );

  const openCustomizeActivePersona = useCallback(() => {
    setPersonaModalState({ open: true, editing: activePersona, initialTab: 'custom' });
  }, [activePersona]);

  const suppressConsolidationAndEndCallForReset = useCallback(
    (personaId: string): number => {
      const nextResetGen = (resetGenerationByPersonaRef.current.get(personaId) ?? 0) + 1;
      resetGenerationByPersonaRef.current.set(personaId, nextResetGen);
      if (postCallConsolidationTimerRef.current !== null) {
        window.clearTimeout(postCallConsolidationTimerRef.current);
        postCallConsolidationTimerRef.current = null;
      }
      if (callStartSnapshotRef.current && callStartSnapshotRef.current.personaId === personaId) {
        callStartSnapshotRef.current.suppressedByReset = true;
      }
      if (isCallActive) {
        endCall();
      }
      return nextResetGen;
    },
    [endCall, isCallActive]
  );

  const clearSyncedFingerprintsForPersona = useCallback((personaId: string) => {
    for (const key of Array.from(syncedMessageFingerprintsRef.current.keys())) {
      if (key.startsWith(`${personaId}::`)) {
        syncedMessageFingerprintsRef.current.delete(key);
      }
    }
  }, []);

  const handleClearChat = useCallback(() => {
    const personaId = activePersona.id;
    const personaName = activePersona.name;
    suppressConsolidationAndEndCallForReset(personaId);
    setPersonaStore((prev) => clearPersonaChatInStore(prev, personaId));
    clearSyncedFingerprintsForPersona(personaId);
    if (authEnabled && authUser && dbHydrated) {
      void resetDbPersona(personaId, 'chat').catch(() => {});
    }
    showToast(`Cleared chat for ${personaName} (memory kept).`);
  }, [
    activePersona.id,
    activePersona.name,
    authEnabled,
    authUser,
    clearSyncedFingerprintsForPersona,
    dbHydrated,
    showToast,
    suppressConsolidationAndEndCallForReset,
  ]);

  const handleFullReset = useCallback(() => {
    const personaId = activePersona.id;
    const personaName = activePersona.name;
    const resetGen = suppressConsolidationAndEndCallForReset(personaId);
    setPersonaStore((prev) => clearPersonaChatInStore(prev, personaId));
    clearSyncedFingerprintsForPersona(personaId);
    setMemoryStore((prev) => resetPersonaMemoryInStore(prev, personaId));
    if (authEnabled && authUser && dbHydrated) {
      void resetDbPersona(personaId, 'full')
        .then((res) => {
          if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) !== resetGen) {
            return;
          }
          if (res?.memory) {
            setMemoryStore((prev) => ({
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [personaId]: {
                  memory: res.memory!,
                  summaries: Array.isArray(res.summaries) ? res.summaries : [],
                },
              },
            }));
          }
        })
        .catch(() => {});
    }
    showToast(`Full reset complete for ${personaName} (transcript & persona memory wiped).`);
  }, [
    activePersona.id,
    activePersona.name,
    authEnabled,
    authUser,
    clearSyncedFingerprintsForPersona,
    dbHydrated,
    showToast,
    suppressConsolidationAndEndCallForReset,
  ]);

  const handleDeleteCaption = useCallback(
    (captionId: string) => {
      handleUpdatePersonaCaptions(activePersona.id, (prev) =>
        deleteCaptionById(prev, captionId)
      );
      if (authEnabled && authUser && dbHydrated) {
        syncedMessageFingerprintsRef.current.delete(`${activePersona.id}::${captionId}`);
        void deleteDbMessage(activePersona.id, captionId).catch(() => {});
      }
    },
    [activePersona.id, authEnabled, authUser, dbHydrated, handleUpdatePersonaCaptions]
  );

  const handleChangeLiveModel = useCallback(
    (nextModel: LiveModelId) => {
      const saved = persistPrefs({ liveModel: nextModel });
      setLiveModel(saved.liveModel ?? DEFAULT_LIVE_MODEL_ID);
    },
    [persistPrefs]
  );

  const handleChangeMicDeviceId = useCallback(
    (nextDeviceId: string) => {
      const saved = persistPrefs({ micDeviceId: nextDeviceId });
      setMicDeviceId(saved.micDeviceId ?? '');
    },
    [persistPrefs]
  );

  const handleChangeCallPreferences = useCallback(
    (patch: {
      googleSearchEnabled?: boolean;
      pushToTalkEnabled?: boolean;
      callChimesEnabled?: boolean;
      alwaysShowTelemetry?: boolean;
      includeScreenAudio?: boolean;
    }) => {
      const saved = persistPrefs(patch);
      setGoogleSearchEnabled(saved.googleSearchEnabled ?? false);
      setPushToTalkEnabled(saved.pushToTalkEnabled ?? false);
      setCallChimesEnabled(saved.callChimesEnabled ?? true);
      setAlwaysShowTelemetry(saved.alwaysShowTelemetry ?? false);
      setIncludeScreenAudio(saved.includeScreenAudio ?? false);
    },
    [persistPrefs]
  );

  const handleChangeScreenAudioVolume = useCallback(
    (nextVol: number) => {
      const clamped = clampScreenAudioVolume(nextVol, DEFAULT_SCREEN_AUDIO_VOLUME);
      if (clamped > 0) {
        lastNonZeroScreenAudioVolumeRef.current = clamped;
      }
      setScreenAudioVolume(clamped);
      persistPrefs({ screenAudioVolume: clamped });
      if (clamped > 0 && isScreenAudioMuted) {
        rawToggleScreenAudioMute();
      }
    },
    [isScreenAudioMuted, persistPrefs, rawToggleScreenAudioMute]
  );

  const handleToggleScreenAudioMute = useCallback(() => {
    if (!isScreenAudioMuted && screenAudioVolume === 0) {
      const restored = lastNonZeroScreenAudioVolumeRef.current || DEFAULT_SCREEN_AUDIO_VOLUME;
      setScreenAudioVolume(restored);
      persistPrefs({ screenAudioVolume: restored });
      return;
    }
    if (isScreenAudioMuted && screenAudioVolume === 0) {
      const restored = lastNonZeroScreenAudioVolumeRef.current || DEFAULT_SCREEN_AUDIO_VOLUME;
      setScreenAudioVolume(restored);
      persistPrefs({ screenAudioVolume: restored });
    }
    rawToggleScreenAudioMute();
  }, [isScreenAudioMuted, persistPrefs, rawToggleScreenAudioMute, screenAudioVolume]);

  const handleSwitchScreenWithAudio = useCallback(() => {
    setIncludeScreenAudio(true);
    persistPrefs({ includeScreenAudio: true });
    void switchWatchScreen(true);
  }, [persistPrefs, switchWatchScreen]);

  const handleDockScreenAudioClick = useCallback(() => {
    if (isWatchingScreen) {
      if (screenAudioStatus === 'active' || screenAudioStatus === 'muted') {
        handleToggleScreenAudioMute();
      } else {
        handleSwitchScreenWithAudio();
      }
      return;
    }
    const next = !includeScreenAudio;
    setIncludeScreenAudio(next);
    persistPrefs({ includeScreenAudio: next });
  }, [
    handleSwitchScreenWithAudio,
    handleToggleScreenAudioMute,
    includeScreenAudio,
    isWatchingScreen,
    persistPrefs,
    screenAudioStatus,
  ]);

  const handleChangeAiVolume = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(1, Math.round(nextVol * 100) / 100));
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
      }
      setAiVolume(clamped);
      persistPrefs({ aiVolume: clamped });
    },
    [persistPrefs]
  );

  const handleToggleAiVolumeMute = useCallback(() => {
    if (aiVolume > 0) {
      handleChangeAiVolume(0);
    } else {
      handleChangeAiVolume(lastNonZeroVolumeRef.current || 0.8);
    }
  }, [aiVolume, handleChangeAiVolume]);

  const handleImportBackup = useCallback(
    (result: MergeImportResult) => {
      if (
        isCallActive &&
        (result.importedPersonaIds.includes(activePersona.id) ||
          result.nextState.activePersonaId !== activePersona.id)
      ) {
        endCall();
      }
      setPersonaStore(result.nextState);
      if (authEnabled && authUser && dbHydrated) {
        const importedPersonas = result.nextState.personas.filter((p) =>
          result.importedPersonaIds.includes(p.id)
        );
        void bulkImportToDb({
          personas: importedPersonas,
          activePersonaId: result.nextState.activePersonaId,
        })
          .then((res) => {
            const createdMap = res?.createdAtById;
            if (!createdMap || Object.keys(createdMap).length === 0) return;
            setPersonaStore((prev) => ({
              ...prev,
              personas: prev.personas.map((p) =>
                !p.createdAt && createdMap[p.id] ? { ...p, createdAt: createdMap[p.id] } : p
              ),
            }));
          })
          .catch(() => {});
      }
      showToast(formatImportToastMessage(result));
    },
    [activePersona.id, authEnabled, authUser, dbHydrated, endCall, isCallActive, showToast]
  );

  const handleSaveSettings = useCallback(
    (payload: {
      customApiKey: string;
      liveModel: LiveModelId;
      micDeviceId: string;
    }) => {
      const saved = persistPrefs({
        customApiKey: payload.customApiKey,
        liveModel: payload.liveModel,
        micDeviceId: payload.micDeviceId,
      });
      setCustomApiKey(saved.customApiKey);
      setLiveModel(saved.liveModel ?? DEFAULT_LIVE_MODEL_ID);
      setMicDeviceId(saved.micDeviceId ?? '');
    },
    [persistPrefs]
  );

  const handleImageBlobSend = useCallback(
    async (blob: Blob, label: string) => {
      if (status !== 'connected') return;
      try {
        const frame = await imageBlobToVisionFrame(blob);
        const sent = sendImageFrame(frame.base64, {
          thumbnailDataUrl: frame.thumbnailDataUrl,
          captionLabel: label,
          dimensionsLabel: `${frame.width}×${frame.height} JPEG`,
        });
        if (sent) {
          setCallImagesSentSeq((n) => n + 1);
          showToast(`Sent image (${frame.width}×${frame.height} JPEG)`);
        }
      } catch (err) {
        pushToast({
          title: 'Could not process image',
          detail: err instanceof Error ? err.message : 'Try a PNG, JPEG, or WebP image.',
          severity: 'error',
        });
      }
    },
    [pushToast, sendImageFrame, showToast, status]
  );

  const handleSnapScreenClick = useCallback(async () => {
    if (isSnappingScreen || status !== 'connected') return;
    setIsSnappingScreen(true);
    try {
      const ok = await snapScreen();
      if (ok) {
        setCallImagesSentSeq((n) => n + 1);
        showToast('Sent 1 screen frame (768px JPEG) — screen share stopped.');
      }
    } finally {
      setIsSnappingScreen(false);
    }
  }, [isSnappingScreen, showToast, snapScreen, status]);

  // Global Ctrl+V image paste anywhere while on an active connected call
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (
        status !== 'connected' ||
        settingsOpen ||
        activityLogOpen ||
        memoryDrawerOpen ||
        statsOpen ||
        adminOpen ||
        personaModalState.open
      ) {
        return;
      }
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            event.preventDefault();
            void handleImageBlobSend(blob, 'Pasted an image');
            return;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activityLogOpen, adminOpen, handleImageBlobSend, memoryDrawerOpen, personaModalState.open, settingsOpen, statsOpen, status]);

  // Global keyboard shortcuts: M to toggle mute, Space for Push-to-Talk
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (settingsOpen || activityLogOpen || memoryDrawerOpen || statsOpen || adminOpen || personaModalState.open) return;
      if (isTypingTarget(event.target)) return;

      // Push-to-Talk: Hold Space to talk (ignore button focus so Space doesn't double-click)
      if (pushToTalkEnabled && isCallActive && event.code === 'Space') {
        const target = event.target as HTMLElement | null;
        if (target?.tagName === 'BUTTON') return;
        event.preventDefault();
        if (!event.repeat) {
          setPttHolding(true);
        }
        return;
      }

      if (
        !pushToTalkEnabled &&
        event.key.toLowerCase() === 'm' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        toggleMute();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (pushToTalkEnabled && event.code === 'Space') {
        setPttHolding(false);
      }
    };

    const handleWindowBlur = () => {
      if (pushToTalkEnabled) {
        setPttHolding(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [
    activityLogOpen,
    adminOpen,
    isCallActive,
    memoryDrawerOpen,
    personaModalState.open,
    pushToTalkEnabled,
    setPttHolding,
    settingsOpen,
    statsOpen,
    toggleMute,
  ]);

  const handleCallToggle = () => {
    if (isCallActive) {
      endCall();
    } else {
      void startCall();
    }
  };

  const hasCustomApiKey = customApiKey.trim().length > 0 || hasSavedServerApiKey;
  const isActivePersonaConsolidating = consolidatingPersonaIds.includes(activePersona.id);
  const isActivePersonaMemoryEnabled = activeMemoryBundle.memory.memoryEnabled !== false;
  const hasActiveLivingMemory = Boolean(
    isActivePersonaMemoryEnabled &&
      (activeMemoryBundle.memory.content.trim() ||
        (activeMemoryBundle.memory.useGlobalMemory &&
          (memoryStore.global.content.trim() ||
            hasAboutYouProfileContent(memoryStore.global.profile))) ||
        (activeMemoryBundle.memory.injectRecaps && activeMemoryBundle.summaries.length > 0))
  );
  const canConsolidateActivePersona =
    extractSpokenCaptions(activePersona.captions, MAX_CONSOLIDATION_TRANSCRIPT_LINES).length >= 2;

  if (!authChecked) {
    return (
      <div className="flex h-dvh items-center justify-center bg-canvas text-[#949BA4]">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
          <span>Loading Vesper Voice...</span>
        </div>
      </div>
    );
  }

  if (authEnabled && !authUser) {
    return (
      <AuthScreen
        allowRegistration={allowRegistration}
        hasUsers={hasUsers}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const isEmptyChat = activePersona.captions.length === 0;

  const modeSwitcherControl = (
    <div
      role="group"
      aria-label="Voice engine mode"
      data-testid="mode-quick-switcher"
      className="inline-flex h-8 shrink-0 items-center rounded-full border border-hairline bg-canvas/80 p-0.5 text-xs font-medium"
    >
      <button
        type="button"
        onClick={() => handleQuickSwitchMode('live')}
        aria-pressed={!isDuplexMode}
        title="Live 1: voice, hybrid text, memory & web search"
        className={`inline-flex h-7 items-center rounded-full px-2.5 transition-colors whitespace-nowrap ${
          !isDuplexMode
            ? 'bg-elevated-2 text-white shadow-xs'
            : 'text-[#8B909A] hover:text-[#DBDEE1]'
        }`}
      >
        Live 1
      </button>
      <button
        type="button"
        onClick={() => handleQuickSwitchMode('duplex')}
        aria-pressed={isDuplexMode}
        title="Duplex 1: full-duplex voice + 1 FPS live screen share"
        className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 transition-colors whitespace-nowrap ${
          isDuplexMode
            ? 'bg-[#5865F2]/25 text-[#D8DCFF] shadow-xs'
            : 'text-[#8B909A] hover:text-[#DBDEE1]'
        }`}
      >
        <Zap
          className={`h-3 w-3 shrink-0 ${isDuplexMode ? 'text-[#9BA6FA]' : 'text-[#6E737E]'}`}
          aria-hidden="true"
        />
        <span>Duplex 1</span>
      </button>
    </div>
  );

  const idleComposerAccessory = !isCallActive ? (
    <>
      {modeSwitcherControl}
      <button
        type="button"
        onClick={handleCallToggle}
        data-testid="idle-start-call-button"
        className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#23A55A] px-4 text-sm font-semibold text-white shadow-[0_4px_16px_rgba(35,165,90,0.28)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
      >
        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Start Call</span>
      </button>
    </>
  ) : null;

  const compactVolumeControl = (
    <div
      className="flex items-center gap-1.5 rounded-full border border-hairline bg-elevated px-2.5 py-1"
      title={`AI Volume: ${Math.round(aiVolume * 100)}%`}
    >
      <button
        type="button"
        onClick={handleToggleAiVolumeMute}
        aria-label={aiVolume === 0 ? 'Unmute AI audio' : 'Mute AI audio'}
        className="flex h-6 w-6 items-center justify-center rounded-full text-[#949BA4] transition-colors hover:text-[#F2F3F5]"
      >
        {aiVolume === 0 ? (
          <VolumeX className="h-3.5 w-3.5 text-[#F2797D]" aria-hidden="true" />
        ) : (
          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={Math.round(aiVolume * 100)}
        onChange={(e) => handleChangeAiVolume(Number(e.target.value) / 100)}
        aria-label="AI voice volume"
        className="h-1 w-14 cursor-pointer accent-[#5865F2] sm:w-16"
      />
    </div>
  );

  return (
    <div
      data-call-status={status}
      data-call-phase={callPhase}
      data-voice-mode={voiceMode}
      className="flex h-dvh overflow-hidden bg-canvas text-[#F2F3F5]"
    >
      <PersonaSidebar
        personas={personaStore.personas}
        activePersonaId={activePersona.id}
        isCallActive={isCallActive}
        mobileOpen={mobilePersonasOpen}
        authUser={authEnabled ? authUser : null}
        onLogout={authEnabled ? () => void handleLogout() : undefined}
        onOpenStats={() => setStatsOpen(true)}
        onOpenAdmin={
          authEnabled && authUser?.role === 'admin' ? () => setAdminOpen(true) : undefined
        }
        onCloseMobile={() => setMobilePersonasOpen(false)}
        onSelectPersona={handleSelectPersona}
        onCreatePersona={() =>
          setPersonaModalState({ open: true, editing: null, initialTab: 'custom' })
        }
        onCreateFromTemplate={() =>
          setPersonaModalState({ open: true, editing: null, initialTab: 'templates' })
        }
        onEditPersona={(persona) =>
          setPersonaModalState({ open: true, editing: persona, initialTab: 'custom' })
        }
        onDuplicatePersona={handleDuplicatePersona}
        onDeletePersona={handleDeletePersona}
        onTogglePinPersona={handleTogglePinPersona}
      />

      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
        {/* Tasteful 2-Layer Ambient Persona Room Theme Glow */}
        <div
          aria-hidden="true"
          data-testid="ambient-room-glow"
          className="pointer-events-none absolute inset-x-0 top-0 h-[440px] transition-all duration-500"
          style={{
            background: [
              `radial-gradient(ellipse 68% 54% at 50% -10%, ${hexToRgba(activePersona.avatarColor, 0.18)}, transparent 72%)`,
              `radial-gradient(ellipse 90% 52% at 50% 24%, ${hexToRgba(activePersona.avatarColor, 0.08)}, transparent 75%)`,
            ].join(', '),
          }}
        />

        {/* Decluttered Top Header */}
        <header className="safe-area-top relative z-10 flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-canvas/75 px-3 backdrop-blur-md sm:gap-3 sm:px-6">
          {/* Left: Mobile Menu + Clickable Persona Identity + 1-Click Customize */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setMobilePersonasOpen(true)}
              aria-label="Open personas menu"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#DBDEE1] transition-colors hover:bg-white/[0.07] lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={openCustomizeActivePersona}
              data-testid="header-persona-identity"
              title={`Customize ${activePersona.name} (avatar, accent color, voice, mode & prompt)`}
              className="group flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <PersonaAvatar
                name={activePersona.name}
                avatarColor={activePersona.avatarColor}
                avatarIcon={activePersona.avatarIcon}
                avatarImageUrl={activePersona.avatarImageUrl}
                size="sm"
                showRing={isCallActive}
              />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold tracking-tight text-[#F2F3F5] sm:text-[15px]">
                  {activePersona.name}
                </h1>
                <p className="flex items-center gap-1.5 truncate text-[11px] leading-tight text-[#8B909A]">
                  <span className="truncate">{activePersona.voiceName}</span>
                  <span aria-hidden="true" className="text-white/20">
                    ·
                  </span>
                  <span
                    data-testid="active-mode-badge"
                    className={isDuplexMode ? 'font-medium text-[#B4BDFF]' : ''}
                  >
                    {isDuplexMode ? 'Duplex 1' : 'Live 1'}
                  </span>
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={openCustomizeActivePersona}
              data-testid="header-customize-button"
              aria-label={`Customize ${activePersona.name}`}
              title={`Customize ${activePersona.name}`}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-white/[0.03] px-2.5 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#8B909A]" aria-hidden="true" />
              <span className="hidden sm:inline">Customize</span>
            </button>
          </div>

          {/* Right: Clean, Compact Icon-Button Toolbar */}
          <div className="flex shrink-0 items-center gap-1">
            {/* Pop Out (Document Picture-in-Picture — only shown while call is active or already popped out) */}
            {documentPip.isSupported && (isCallActive || documentPip.isOpen) && (
              <button
                type="button"
                onClick={() => void documentPip.togglePip()}
                aria-pressed={documentPip.isOpen}
                aria-label={documentPip.isOpen ? 'Close mini call overlay' : 'Pop out mini call overlay'}
                title={
                  documentPip.isOpen
                    ? 'Close floating mini call overlay'
                    : 'Pop out always-on-top mini call overlay'
                }
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                  documentPip.isOpen
                    ? 'bg-[#5865F2]/20 text-[#C5CCFF] hover:bg-[#5865F2]/30'
                    : 'text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
                }`}
              >
                <PictureInPicture2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            {/* Living Memory Button (shows clear "Memory: Off" badge when master toggle is disabled) */}
            <button
              type="button"
              onClick={() => setMemoryDrawerOpen(true)}
              aria-label={
                isActivePersonaMemoryEnabled
                  ? 'Open Living Memory'
                  : `Living Memory is off for ${activePersona.name} — click to configure`
              }
              aria-expanded={memoryDrawerOpen}
              data-testid="memory-drawer-button"
              title={
                !isActivePersonaMemoryEnabled
                  ? `Memory: Off for ${activePersona.name} (click to open Living Memory)`
                  : isActivePersonaConsolidating
                    ? `Consolidating ${activePersona.name}'s living memory...`
                    : hasActiveLivingMemory
                      ? `Living Memory active for ${activePersona.name}`
                      : `Open Living Memory for ${activePersona.name}`
              }
              className={`relative inline-flex h-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                !isActivePersonaMemoryEnabled
                  ? 'gap-1.5 border border-[#F0B232]/40 bg-[#262014] px-2.5 text-xs font-medium text-[#FCE4B3] hover:bg-[#312919]'
                  : memoryDrawerOpen
                    ? 'w-9 bg-[#5865F2]/20 text-[#C5CCFF]'
                    : 'w-9 text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
              }`}
            >
              {isActivePersonaConsolidating ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#9BA6FA]" aria-hidden="true" />
              ) : (
                <Brain
                  className={`h-4 w-4 ${
                    !isActivePersonaMemoryEnabled
                      ? 'text-[#F0B232]'
                      : hasActiveLivingMemory
                        ? 'text-[#9BA6FA]'
                        : ''
                  }`}
                  aria-hidden="true"
                />
              )}
              {!isActivePersonaMemoryEnabled && (
                <span data-testid="memory-off-badge" className="whitespace-nowrap">
                  Memory: Off
                </span>
              )}
              {isActivePersonaMemoryEnabled && (hasActiveLivingMemory || isActivePersonaConsolidating) && (
                <span
                  aria-hidden="true"
                  className={`absolute top-2 right-2 h-1.5 w-1.5 rounded-full ${
                    isActivePersonaConsolidating
                      ? 'animate-pulse bg-[#57F287]'
                      : 'bg-[#9BA6FA]'
                  }`}
                />
              )}
            </button>

            {/* Activity Log Drawer Toggle */}
            <button
              type="button"
              onClick={() => {
                setActivityLogOpen((open) => !open);
                setHasUnreadAlert(false);
              }}
              aria-label="Open Activity Log"
              aria-expanded={activityLogOpen}
              title="Live Activity Log"
              className={`relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                activityLogOpen
                  ? 'bg-white/[0.09] text-[#F2F3F5]'
                  : 'text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
              }`}
            >
              <Activity
                className={`h-4 w-4 ${hasUnreadAlert ? 'text-[#F0B232]' : ''}`}
                aria-hidden="true"
              />
              {hasUnreadAlert && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-[#F0B232]"
                />
              )}
            </button>

            {/* Settings Gear */}
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Open Settings"
              title={hasCustomApiKey ? 'Settings (Custom API key active)' : 'Settings'}
              className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
              {hasCustomApiKey && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-[#57F287]"
                />
              )}
            </button>
          </div>
        </header>

        {/* Main Content Workspace */}
        <main className="relative z-10 mx-auto flex min-h-0 min-w-0 w-full max-w-4xl flex-1 flex-col gap-3 px-3 pt-3 pb-3 sm:gap-3.5 sm:px-6 sm:pt-4 sm:pb-4">
          {/* 1-Click Legacy LocalStorage Migration Banner */}
          {legacyImportBanner && (
            <div
              data-testid="legacy-import-banner"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#5865F2]/35 bg-elevated/95 px-4 py-2.5 text-xs text-[#DBDEE1]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Database className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="leading-snug">
                  Found{' '}
                  <strong className="font-semibold text-white">
                    {legacyImportBanner.personaCount}{' '}
                    {legacyImportBanner.personaCount === 1 ? 'persona' : 'personas'}
                  </strong>
                  {legacyImportBanner.messageCount > 0 && (
                    <>
                      {' '}
                      &amp;{' '}
                      <strong className="font-semibold text-white">
                        {legacyImportBanner.messageCount}{' '}
                        {legacyImportBanner.messageCount === 1 ? 'message' : 'messages'}
                      </strong>
                    </>
                  )}{' '}
                  saved in this browser — import into your synced account?
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleImportLegacyLocalData()}
                  disabled={isImportingLegacy}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:opacity-60 whitespace-nowrap"
                >
                  {isImportingLegacy && (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  )}
                  <span>
                    {isImportingLegacy
                      ? 'Importing...'
                      : 'Import existing local personas & chats'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleDismissLegacyImport}
                  disabled={isImportingLegacy}
                  className="rounded-full px-2.5 py-1 text-xs text-[#949BA4] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] whitespace-nowrap"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {/* Voice Stage: revealed smoothly ONLY during an active call */}
          {isCallActive && (
            <VoiceStage
              persona={activePersona}
              status={status}
              callPhase={callPhase}
              isMuted={isMuted}
              pushToTalkEnabled={pushToTalkEnabled}
              isModelSpeaking={isModelSpeaking}
              userLevel={userLevel}
              userClipping={userClipping}
              modelLevel={modelLevel}
              inputAnalyser={inputAnalyser}
              outputAnalyser={outputAnalyser}
              activeMicName={activeMicName}
              noMicSignalWarning={noMicSignalWarning}
              loadingMemoryLines={loadingMemoryLines}
              thinkingElapsedSec={thinkingElapsedSec}
              waitingOnGoogleSec={waitingOnGoogleSec}
              lastResponseLatencyMs={lastResponseLatencyMs}
            />
          )}

          {isCallActive && (
            <TelemetryStrip
              voiceMode={voiceMode}
              liveModel={activeLiveModel}
              tokenCount={tokenCount}
              recentlyCompressed={recentlyCompressed}
              hasResumptionHandle={hasResumptionHandle}
              goAwaySecondsLeft={goAwaySecondsLeft}
              lastResponseLatencyMs={lastResponseLatencyMs}
              lastServerPacketAgoSec={lastServerPacketAgoSec}
              lastServerPacketTone={lastServerPacketTone}
              hasCustomApiKey={hasCustomApiKey}
              googleSearchEnabled={googleSearchEnabled}
              pushToTalkEnabled={pushToTalkEnabled}
              isWakeLockActive={isWakeLockActive}
              isWatchingScreen={isWatchingScreen}
              watchSource={watchSource}
              watchNextFrameSeconds={watchNextFrameSeconds}
              screenAudioStatus={screenAudioStatus}
              alwaysShowTelemetry={alwaysShowTelemetry}
            />
          )}

          {watchSource !== null && (
            <VisionPreviewStage
              watchSource={watchSource}
              watchStream={watchStream}
              watchTrackLabel={watchTrackLabel}
              cameraFacingMode={cameraFacingMode}
              lastSentFrame={lastSentFrame}
              voiceMode={voiceMode}
              watchNextFrameSeconds={watchNextFrameSeconds}
              screenAudioStatus={screenAudioStatus}
              isScreenAudioMuted={isScreenAudioMuted}
              screenAudioVolume={screenAudioVolume}
              onToggleScreenAudioMute={handleToggleScreenAudioMute}
              onChangeScreenAudioVolume={handleChangeScreenAudioVolume}
              onSwitchScreenWithAudio={
                desktopScreenAudioSupported ? handleSwitchScreenWithAudio : undefined
              }
              onSwitchScreen={() => void switchWatchScreen()}
              onFlipCamera={() => void flipWatchCamera()}
              onStopSharing={stopScreenWatch}
            />
          )}

          <LiveCaptions
            persona={activePersona}
            captions={activePersona.captions}
            status={status}
            voiceMode={voiceMode}
            onStartCall={() => void startCall()}
            onCustomize={openCustomizeActivePersona}
            modeSwitcher={!isCallActive ? modeSwitcherControl : undefined}
            composerAccessory={idleComposerAccessory}
            hideComposer={!isCallActive && isEmptyChat}
            hasPersonaMemory={
              activeMemoryBundle.memory.content.trim().length > 0 ||
              activeMemoryBundle.summaries.length > 0
            }
            onClearChat={handleClearChat}
            onFullReset={handleFullReset}
            onDeleteCaption={handleDeleteCaption}
            onSendText={sendTextMessage}
            onUploadImage={(file) => void handleImageBlobSend(file, 'Shared an image')}
          />
        </main>

        {/* Active Call Control Dock — ONLY rendered during an active call (zero dead buttons when idle) */}
        {isCallActive && (
          <footer
            data-testid="active-call-dock"
            className="animate-stage-reveal safe-area-bottom shrink-0 border-t border-hairline bg-sidebar/95 px-3 pt-2.5 backdrop-blur-md sm:px-6 sm:pt-3"
          >
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-3">
              {/* Mobile Row 1 / Desktop Left: Live Status Chip (+ mobile Volume) */}
              <div className="flex items-center justify-between gap-2 md:justify-start">
                <div
                  data-testid="connection-status"
                  aria-live="polite"
                  className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-hairline bg-elevated px-3 text-xs font-medium whitespace-nowrap"
                >
                  {callPhase === 'connecting' && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#949BA4]" aria-hidden="true" />
                      <span className="text-[#B5BAC1]">Connecting...</span>
                    </>
                  )}

                  {callPhase === 'loading_memory' && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                      <span className="truncate text-[#9BA6FA]">
                        {loadingMemoryLines > 0
                          ? `Memory (${loadingMemoryLines})...`
                          : 'Loading memory...'}
                      </span>
                    </>
                  )}

                  {callPhase === 'rolling_over' && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F0B232]" aria-hidden="true" />
                      <span className="text-[#F0B232]">Rolling over</span>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#8B909A]">
                        {formatCallDuration(durationSeconds)}
                      </span>
                    </>
                  )}

                  {callPhase === 'reconnecting' && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F0B232]" aria-hidden="true" />
                      <span className="text-[#F0B232]">Reconnecting</span>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#8B909A]">
                        {formatCallDuration(durationSeconds)}
                      </span>
                    </>
                  )}

                  {status === 'connected' && callPhase !== 'loading_memory' && (
                    <>
                      {callPhase === 'searching' ? (
                        <>
                          <Globe className="h-3.5 w-3.5 animate-pulse text-[#7DD3FC]" aria-hidden="true" />
                          <span className="text-[#7DD3FC]">Searching</span>
                        </>
                      ) : callPhase === 'waiting_on_google' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F0B232]" aria-hidden="true" />
                          <span className="tabular-nums text-[#F0B232]">
                            Waiting ({waitingOnGoogleSec ?? 1}s)
                          </span>
                        </>
                      ) : callPhase === 'thinking' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                          <span className="tabular-nums text-[#9BA6FA]">
                            Thinking ({thinkingElapsedSec.toFixed(1)}s)
                          </span>
                        </>
                      ) : (
                        <>
                          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[#23A55A]" />
                          <span className="text-[#57F287]">
                            {callPhase === 'speaking' ? 'Speaking' : 'Live'}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#8B909A]">
                        {formatCallDuration(durationSeconds)}
                      </span>
                    </>
                  )}
                </div>

                {/* Mobile AI Volume slider sits cleanly beside status chip */}
                <div className="md:hidden">{compactVolumeControl}</div>
              </div>

              {/* Mobile Row 2 / Desktop Center: Call Action Controls (wraps cleanly at 390px) */}
              <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                {/* Mute / Push-to-Talk Control */}
                <button
                  type="button"
                  onClick={pushToTalkEnabled ? undefined : toggleMute}
                  onPointerDown={pushToTalkEnabled ? () => setPttHolding(true) : undefined}
                  onPointerUp={pushToTalkEnabled ? () => setPttHolding(false) : undefined}
                  onPointerLeave={pushToTalkEnabled ? () => setPttHolding(false) : undefined}
                  aria-pressed={pushToTalkEnabled ? isPttHolding : isMuted}
                  aria-label={
                    pushToTalkEnabled
                      ? isPttHolding
                        ? 'Push-to-Talk active'
                        : 'Hold Space or press to talk'
                      : isMuted
                        ? 'Unmute microphone'
                        : 'Mute microphone'
                  }
                  title={
                    pushToTalkEnabled
                      ? 'Push-to-Talk: Hold Space (or press & hold button)'
                      : 'Toggle mute (M)'
                  }
                  className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:px-3.5 sm:text-sm ${
                    pushToTalkEnabled
                      ? isPttHolding
                        ? 'border-[#23A55A]/60 bg-[#182B20] text-[#B8F5CC]'
                        : 'border-[#5865F2]/45 bg-[#1D2030] text-[#DBDEE1] hover:bg-[#25293D]'
                      : isMuted
                        ? 'border-[#DA373C]/55 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                        : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                  }`}
                >
                  {isMuted ? (
                    <MicOff
                      className={`h-4 w-4 ${pushToTalkEnabled ? 'text-[#9BA6FA]' : 'text-[#F2797D]'}`}
                      aria-hidden="true"
                    />
                  ) : (
                    <Mic
                      className={`h-4 w-4 ${isPttHolding ? 'text-[#23A55A]' : 'text-[#B5BAC1]'}`}
                      aria-hidden="true"
                    />
                  )}
                  <span className="hidden sm:inline">
                    {pushToTalkEnabled
                      ? isPttHolding
                        ? 'Talking'
                        : 'Hold Space'
                      : isMuted
                        ? 'Unmute'
                        : 'Mute'}
                  </span>
                </button>

                {/* Low-Token Snap Screen */}
                <button
                  type="button"
                  onClick={() => void handleSnapScreenClick()}
                  disabled={status !== 'connected' || isSnappingScreen}
                  aria-label="Snap Screen"
                  title="Send 1 screen snapshot (768px JPEG) and immediately stop screen share"
                  className="inline-flex h-10 w-10 items-center justify-center gap-1.5 rounded-full border border-hairline bg-elevated text-xs font-medium text-[#F2F3F5] transition-colors duration-150 hover:bg-elevated-2 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:w-auto sm:px-3.5 sm:text-sm"
                >
                  <Camera className="h-4 w-4 text-[#B5BAC1]" aria-hidden="true" />
                  <span className="hidden lg:inline">Snap</span>
                </button>

                {/* Watch Screen (+ Desktop-Only Screen Audio Toggle) */}
                {desktopScreenAudioSupported ? (
                  <div
                    role="group"
                    aria-label="Watch screen and audio controls"
                    className={`inline-flex h-10 shrink-0 items-center overflow-hidden rounded-full border transition-colors duration-150 ${
                      isWatchingScreen
                        ? 'border-[#23A55A]/60 bg-[#182B20]'
                        : includeScreenAudio
                          ? 'border-[#23A55A]/40 bg-elevated'
                          : 'border-hairline bg-elevated'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void toggleWatchScreen()}
                      disabled={!isWatchingScreen && status !== 'connected'}
                      aria-pressed={isWatchingScreen}
                      aria-label={
                        isWatchingScreen
                          ? isDuplexMode
                            ? 'Stop Sharing Screen (1 FPS)'
                            : 'Stop watching screen'
                          : isDuplexMode
                            ? 'Share Screen (1 FPS)'
                            : 'Watch Screen (Low-FPS)'
                      }
                      title={
                        isDuplexMode
                          ? isWatchingScreen
                            ? 'Sharing Screen (1 FPS) — click to stop'
                            : includeScreenAudio
                              ? 'Share Screen + System/Tab Audio at 1 FPS'
                              : 'Share Screen at 1 FPS (768px JPEG, quality 0.7)'
                          : isWatchingScreen
                            ? 'Watching screen (1 frame / 8s) — click to stop'
                            : includeScreenAudio
                              ? 'Watch Screen + System/Tab Audio (1 frame / 8s)'
                              : 'Watch Screen at 0.125 FPS (1 frame every 8s to save tokens)'
                      }
                      className={`inline-flex h-full items-center justify-center gap-1.5 px-3 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] whitespace-nowrap sm:text-sm ${
                        isWatchingScreen
                          ? 'text-[#D2F7DE] hover:bg-[#2E1A1C] hover:text-[#F8D0D2]'
                          : 'text-[#F2F3F5] hover:bg-elevated-2'
                      }`}
                    >
                      {isWatchingScreen ? (
                        <>
                          <span aria-hidden="true" className="hidden h-2 w-2 rounded-full bg-[#23A55A] sm:inline-block" />
                          <MonitorOff className="h-4 w-4" aria-hidden="true" />
                          <span className="hidden lg:inline">Stop Watch</span>
                        </>
                      ) : (
                        <>
                          <Monitor className="h-4 w-4 text-[#B5BAC1]" aria-hidden="true" />
                          <span className="hidden lg:inline">Watch</span>
                        </>
                      )}
                    </button>

                    <span
                      aria-hidden="true"
                      className={`h-5 w-px shrink-0 ${
                        isWatchingScreen ? 'bg-[#23A55A]/30' : 'bg-white/[0.08]'
                      }`}
                    />

                    <button
                      type="button"
                      onClick={handleDockScreenAudioClick}
                      disabled={isWatchingScreen && status !== 'connected'}
                      data-testid="watch-screen-audio-toggle"
                      aria-pressed={
                        isWatchingScreen
                          ? screenAudioStatus === 'active'
                          : includeScreenAudio
                      }
                      aria-label={
                        isWatchingScreen
                          ? screenAudioStatus === 'active'
                            ? 'Mute shared screen audio'
                            : screenAudioStatus === 'muted'
                              ? 'Unmute shared screen audio'
                              : 'Switch screen share to include audio'
                          : includeScreenAudio
                            ? 'Include Screen Audio: ON (click to turn off)'
                            : 'Include Screen Audio: OFF (click to include tab/system audio)'
                      }
                      title={
                        isWatchingScreen
                          ? screenAudioStatus === 'active'
                            ? `Screen Audio ON (${Math.round(screenAudioVolume * 100)}%) — click to mute`
                            : screenAudioStatus === 'muted'
                              ? 'Screen Audio Muted — click to unmute'
                              : 'Video only — click to re-pick screen with audio'
                          : includeScreenAudio
                            ? 'Include Screen Audio: ON (will request tab/system audio on Watch)'
                            : 'Include Screen Audio: OFF (video only; click to mix tab/system audio)'
                      }
                      className={`inline-flex h-full items-center justify-center gap-1 px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] whitespace-nowrap ${
                        isWatchingScreen
                          ? screenAudioStatus === 'active'
                            ? 'bg-[#23A55A]/20 text-[#57F287] hover:bg-[#23A55A]/30'
                            : screenAudioStatus === 'muted' || screenAudioStatus === 'no_audio_shared'
                              ? 'text-[#F0B232] hover:bg-white/[0.06]'
                              : 'text-[#8B909A] hover:bg-white/[0.06] hover:text-[#DBDEE1]'
                          : includeScreenAudio
                            ? 'bg-[#23A55A]/15 text-[#57F287] hover:bg-[#23A55A]/25'
                            : 'text-[#80848E] hover:bg-elevated-2 hover:text-[#DBDEE1]'
                      }`}
                    >
                      {(isWatchingScreen ? screenAudioStatus === 'active' : includeScreenAudio) ? (
                        <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <VolumeX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span className="hidden xl:inline">
                        {isWatchingScreen
                          ? screenAudioStatus === 'active'
                            ? 'Audio'
                            : screenAudioStatus === 'muted'
                              ? 'Muted'
                              : '+ Audio'
                          : includeScreenAudio
                            ? '+ Audio'
                            : 'Audio'}
                      </span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void toggleWatchScreen()}
                    disabled={!isWatchingScreen && status !== 'connected'}
                    aria-pressed={isWatchingScreen}
                    aria-label={
                      isWatchingScreen
                        ? isDuplexMode
                          ? 'Stop Sharing Screen (1 FPS)'
                          : 'Stop watching screen'
                        : isDuplexMode
                          ? 'Share Screen (1 FPS)'
                          : 'Watch Screen (Low-FPS)'
                    }
                    title={
                      isDuplexMode
                        ? isWatchingScreen
                          ? 'Sharing Screen (1 FPS) — click to stop'
                          : 'Share Screen at 1 FPS (768px JPEG, quality 0.7)'
                        : isWatchingScreen
                          ? 'Watching screen (1 frame / 8s) — click to stop'
                          : 'Watch Screen at 0.125 FPS (1 frame every 8s to save tokens)'
                    }
                    className={`inline-flex h-10 w-10 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:w-auto sm:px-3.5 sm:text-sm ${
                      isWatchingScreen
                        ? 'border-[#23A55A]/60 bg-[#182B20] text-[#D2F7DE] hover:border-[#DA373C]/60 hover:bg-[#2E1A1C] hover:text-[#F8D0D2]'
                        : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                    }`}
                  >
                    {isWatchingScreen ? (
                      <>
                        <span aria-hidden="true" className="hidden h-2 w-2 rounded-full bg-[#23A55A] sm:inline-block" />
                        <MonitorOff className="h-4 w-4" aria-hidden="true" />
                        <span className="hidden lg:inline">Stop Watch</span>
                      </>
                    ) : (
                      <>
                        <Monitor className="h-4 w-4 text-[#B5BAC1]" aria-hidden="true" />
                        <span className="hidden lg:inline">Watch</span>
                      </>
                    )}
                  </button>
                )}

                {/* Camera Share */}
                <button
                  type="button"
                  onClick={() => void toggleWatchCamera()}
                  disabled={!isWatchingCamera && status !== 'connected'}
                  aria-pressed={isWatchingCamera}
                  aria-label={isWatchingCamera ? 'Stop camera share' : 'Share camera'}
                  title={
                    isWatchingCamera
                      ? `Sharing ${cameraFacingMode === 'environment' ? 'rear' : 'front'} camera — click to stop`
                      : isDuplexMode
                        ? 'Share camera at 1 FPS (768px JPEG)'
                        : 'Share camera at 0.125 FPS (1 frame every 8s)'
                  }
                  className={`inline-flex h-10 w-10 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:w-auto sm:px-3.5 sm:text-sm ${
                    isWatchingCamera
                      ? 'border-[#23A55A]/60 bg-[#182B20] text-[#D2F7DE] hover:border-[#DA373C]/60 hover:bg-[#2E1A1C] hover:text-[#F8D0D2]'
                      : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                  }`}
                >
                  {isWatchingCamera ? (
                    <>
                      <span aria-hidden="true" className="hidden h-2 w-2 rounded-full bg-[#23A55A] sm:inline-block" />
                      <VideoOff className="h-4 w-4" aria-hidden="true" />
                      <span className="hidden lg:inline">Stop Cam</span>
                    </>
                  ) : (
                    <>
                      <Video className="h-4 w-4 text-[#B5BAC1]" aria-hidden="true" />
                      <span className="hidden lg:inline">Camera</span>
                    </>
                  )}
                </button>

                {isWatchingCamera && (
                  <button
                    type="button"
                    onClick={() => void flipWatchCamera()}
                    aria-label="Flip front and rear camera"
                    title={`Flip camera (currently ${cameraFacingMode === 'environment' ? 'rear' : 'front'})`}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-hairline bg-elevated text-[#DBDEE1] transition-colors duration-150 hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] shrink-0"
                  >
                    <SwitchCamera className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}

                {/* Manual Reconnect */}
                <button
                  type="button"
                  onClick={reconnectCall}
                  disabled={status === 'reconnecting' || status === 'rolling_over'}
                  aria-label="Reconnect voice session"
                  title="Reconnect session cleanly without losing conversation memory"
                  className="inline-flex h-10 w-10 items-center justify-center gap-1.5 rounded-full border border-hairline bg-elevated text-xs font-medium text-[#F2F3F5] transition-colors duration-150 hover:bg-elevated-2 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:w-auto sm:px-3.5 sm:text-sm"
                >
                  <RefreshCw
                    className={`h-4 w-4 text-[#B5BAC1] ${
                      status === 'reconnecting' || status === 'rolling_over'
                        ? 'animate-spin text-[#F0B232]'
                        : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span className="hidden xl:inline">Reconnect</span>
                </button>

                {/* Desktop Volume + Primary Red End Call */}
                <div className="hidden md:block">{compactVolumeControl}</div>

                <button
                  type="button"
                  onClick={handleCallToggle}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-[#DA373C] px-4 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(218,55,60,0.3)] transition-all hover:bg-[#C12F34] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap shrink-0"
                >
                  <PhoneOff className="h-4 w-4" aria-hidden="true" />
                  <span>End</span>
                  <span className="hidden sm:inline">Call</span>
                </button>
              </div>
            </div>
          </footer>
        )}
      </div>

      <SettingsDrawer
        isOpen={settingsOpen}
        customApiKey={customApiKey}
        liveModel={liveModel}
        micDeviceId={micDeviceId}
        googleSearchEnabled={googleSearchEnabled}
        pushToTalkEnabled={pushToTalkEnabled}
        callChimesEnabled={callChimesEnabled}
        alwaysShowTelemetry={alwaysShowTelemetry}
        showScreenAudioOption={desktopScreenAudioSupported}
        includeScreenAudio={includeScreenAudio}
        personaStore={personaStore}
        activePersona={activePersona}
        isCallActive={isCallActive}
        authEnabled={authEnabled}
        hasSavedServerApiKey={hasSavedServerApiKey}
        savedApiKeyPreview={savedApiKeyPreview}
        buildStamp={buildStamp}
        onClearSavedServerApiKey={
          authEnabled && authUser ? () => void handleClearSavedServerApiKey() : undefined
        }
        onEditActivePersona={() =>
          setPersonaModalState({ open: true, editing: activePersona })
        }
        onClose={() => setSettingsOpen(false)}
        onChangeLiveModel={handleChangeLiveModel}
        onChangeMicDeviceId={handleChangeMicDeviceId}
        onChangeCallPreferences={handleChangeCallPreferences}
        onImportBackup={handleImportBackup}
        onNotifyToast={showToast}
        onSave={handleSaveSettings}
      />

      <StatsModal
        isOpen={statsOpen}
        isSyncedMode={Boolean(authEnabled && authUser && dbHydrated)}
        personas={personaStore.personas}
        memoryStore={memoryStore}
        onClose={() => setStatsOpen(false)}
      />

      {authEnabled && authUser?.role === 'admin' && (
        <AdminModal
          isOpen={adminOpen}
          onClose={() => setAdminOpen(false)}
          onConfigChanged={(nextAllowed) => setAllowRegistration(nextAllowed)}
          onNotifyToast={showToast}
        />
      )}

      <ActivityLogDrawer
        isOpen={activityLogOpen}
        events={activityEvents}
        onClose={() => setActivityLogOpen(false)}
        onClear={clearActivityEvents}
      />

      <MemoryDrawer
        isOpen={memoryDrawerOpen}
        persona={activePersona}
        globalMemory={memoryStore.global}
        personaMemory={activeMemoryBundle.memory}
        summaries={activeMemoryBundle.summaries}
        isConsolidating={isActivePersonaConsolidating}
        canConsolidate={canConsolidateActivePersona}
        isLoading={loadingMemoryPersonaId === activePersona.id}
        isSyncedMode={Boolean(authEnabled && authUser && dbHydrated)}
        onClose={() => setMemoryDrawerOpen(false)}
        onSavePersonaMemory={handleSavePersonaMemory}
        onSaveGlobalMemory={handleSaveGlobalMemory}
        onDeleteSummary={handleDeleteCallSummary}
        onConsolidateNow={handleConsolidateNow}
      />

      <PersonaModal
        isOpen={personaModalState.open}
        editingPersona={personaModalState.editing}
        initialTab={personaModalState.initialTab}
        customTemplates={customTemplates}
        customApiKey={customApiKey}
        onClose={() => setPersonaModalState({ open: false, editing: null })}
        onSave={handleSavePersonaModal}
        onSaveCustomTemplate={handleSaveCustomTemplate}
        onDeleteCustomTemplate={handleDeleteCustomTemplate}
        onNotifyToast={showToast}
      />

      {documentPip.pipContainer &&
        createPortal(
          <MiniCallOverlay
            persona={activePersona}
            voiceMode={voiceMode}
            status={status}
            callPhase={callPhase}
            isCallActive={isCallActive}
            isMuted={isMuted}
            pushToTalkEnabled={pushToTalkEnabled}
            isPttHolding={isPttHolding}
            isWatchingScreen={isWatchingScreen}
            isSnappingScreen={isSnappingScreen}
            userLevel={userLevel}
            userClipping={userClipping}
            modelLevel={modelLevel}
            durationSeconds={durationSeconds}
            onToggleMute={toggleMute}
            onSetPttHolding={setPttHolding}
            onToggleWatchScreen={() => void toggleWatchScreen()}
            onSnapScreen={() => void handleSnapScreenClick()}
            onToggleCall={handleCallToggle}
            onReturnToTab={documentPip.returnToTab}
          />,
          documentPip.pipContainer
        )}

      {/* Plain-English Dismissible Toast Stack (Errors, Warnings, & Confirmations) */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed right-4 bottom-20 z-[60] flex max-w-sm flex-col gap-2 sm:right-6"
        >
          {toasts.map((toast) => {
            const isError = toast.severity === 'error';
            const isWarning = toast.severity === 'warning';
            return (
              <div
                key={toast.id}
                role={isError ? 'alert' : 'status'}
                data-testid={isError ? 'error-toast' : isWarning ? 'warning-toast' : 'backup-toast'}
                className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs shadow-2xl ${
                  isError
                    ? 'border-[#DA373C]/55 bg-[#2A1719] text-[#F8D0D2]'
                    : isWarning
                      ? 'border-[#F0B232]/50 bg-[#272013] text-[#FCE4B3]'
                      : 'border-[#23A55A]/45 bg-[#18231D] text-[#D9F5E3]'
                }`}
              >
                {isError ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F2797D]" aria-hidden="true" />
                ) : isWarning ? (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F0B232]" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#23A55A]" aria-hidden="true" />
                )}

                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-medium leading-snug">{toast.title}</p>
                  {toast.detail && (
                    <p
                      className={`leading-snug ${
                        isError
                          ? 'text-[#EAB3B6]'
                          : isWarning
                            ? 'text-[#DEC48C]'
                            : 'text-[#A8DFBE]'
                      }`}
                    >
                      {toast.detail}
                    </p>
                  )}
                  {toast.action === 'settings' && (
                    <button
                      type="button"
                      onClick={() => {
                        dismissToast(toast.id);
                        setSettingsOpen(true);
                      }}
                      className="text-[11px] font-semibold text-white underline underline-offset-2 hover:text-[#DBDEE1]"
                    >
                      Open Settings
                    </button>
                  )}
                  {toast.action === 'reconnect' && isCallActive && (
                    <button
                      type="button"
                      onClick={() => {
                        dismissToast(toast.id);
                        reconnectCall();
                      }}
                      className="text-[11px] font-semibold text-white underline underline-offset-2 hover:text-[#DBDEE1]"
                    >
                      Reconnect now
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Dismiss notification"
                  className="rounded p-0.5 opacity-75 transition-opacity hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
