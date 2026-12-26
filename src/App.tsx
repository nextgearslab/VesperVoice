import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BarChart3,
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
  MoreHorizontal,
  Phone,
  PhoneOff,
  PictureInPicture2,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { ActiveCallMiniPanel } from './components/ActiveCallMiniPanel';
import { ActivityLogDrawer } from './components/ActivityLogDrawer';
import { LazyPanelErrorBoundary } from './components/AppErrorBoundary';
import { AuthScreen } from './components/AuthScreen';
import { CallDurationLabel } from './components/CallDurationLabel';
import { CallPopoutPanel } from './components/CallPopoutPanel';
import { ClonePersonaModal } from './components/ClonePersonaModal';
import { ContextPreviewPopover } from './components/ContextPreviewPopover';
import { GroupOrganizerModal } from './components/GroupOrganizerModal';
import type { MessageSearchResultItem } from './utils/messageSearch';
import { LiveCaptions } from './components/LiveCaptions';
import type { JumpHighlightTarget, StagedTextChatImage } from './components/LiveCaptions';
import { MobileHeaderMoreMenu } from './components/MobileHeaderMoreMenu';
import type { MobileContextPillTone } from './components/MobileHeaderMoreMenu';
import { PersonaAvatar } from './components/PersonaAvatar';
import { PasswordConfirmModal } from './components/PasswordConfirmModal';
import { PersonaSidebar } from './components/PersonaSidebar';
import { PersonaStatsModal } from './components/PersonaStatsModal';
import { PinnedMessagesDialog } from './components/PinnedMessagesDialog';
import type { SettingsTab } from './components/SettingsDrawer';
import { ShortcutsLegendDialog } from './components/ShortcutsLegendDialog';
import { SnowfallOverlay } from './components/SnowfallOverlay';
import { TelemetryStrip } from './components/TelemetryStrip';
import { VisionPreviewStage } from './components/VisionPreviewStage';
import { VoiceFxPopover } from './components/VoiceFxPopover';
import { VoiceStage } from './components/VoiceStage';
import { WorkspaceBootShell } from './components/WorkspaceBootShell';
import { getCallDurationSeconds, subscribeCallDuration } from './utils/callDurationStore';
import { selectDirtyPersonasForCaptionSync } from './utils/captionSyncCache';
import { setChunkRecoveryActiveCall } from './utils/chunkRecovery';

const AdminModal = lazy(() =>
  import('./components/AdminModal').then((m) => ({ default: m.AdminModal }))
);
const GlobalSearchModal = lazy(() =>
  import('./components/GlobalSearchModal').then((m) => ({ default: m.GlobalSearchModal }))
);
const MemoryDrawer = lazy(() =>
  import('./components/MemoryDrawer').then((m) => ({ default: m.MemoryDrawer }))
);
const PersonaModal = lazy(() =>
  import('./components/PersonaModal').then((m) => ({ default: m.PersonaModal }))
);
const SettingsDrawer = lazy(() =>
  import('./components/SettingsDrawer').then((m) => ({ default: m.SettingsDrawer }))
);
const StatsModal = lazy(() =>
  import('./components/StatsModal').then((m) => ({ default: m.StatsModal }))
);
const VisionTimelineDialog = lazy(() =>
  import('./components/VisionTimelineDialog').then((m) => ({ default: m.VisionTimelineDialog }))
);
import { DEFAULT_LIVE_MODEL_ID } from './constants/defaultPrompt';
import type { LiveModelId } from './constants/defaultPrompt';
import { DUPLEX_MODEL_ID } from './duplex/duplexClient';
import { hexToRgba } from './utils/visualizerMath';
import { useDocumentPip } from './hooks/useDocumentPip';
import { useDuplexVoiceCall } from './hooks/useDuplexVoiceCall';
import type { DuplexSessionConnectedEvent } from './hooks/useDuplexVoiceCall';
import { useLiveVoiceCall } from './hooks/useLiveVoiceCall';
import type {
  CallEndedClientEvent,
  CallNotice,
  CallStatus,
  LiveContextCompressedEvent,
  LiveSessionConnectedEvent,
} from './hooks/useLiveVoiceCall';
import {
  getCallEndReasonLabel,
  isAbnormalCallEndReason,
  mergeCallEndRecord,
  shouldGuardBeforeUnload,
} from './utils/callEndReason';
import type { CallEndReason, CallEndRecord } from './utils/callEndReason';
import { useUsageSessionTracker } from './hooks/useUsageSessionTracker';
import {
  buildBackupFilename,
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
  downloadBackupJson,
  downloadBlobFile,
  formatImportToastMessage,
  mergeImportedMemoryAndPins,
} from './utils/backupTransfer';
import type { MergeImportResult } from './utils/backupTransfer';
import {
  appendRecalledMomentDivider,
  countNonDividerCaptions,
  deleteCaptionById,
  extractSpokenCaptions,
  formatCallDuration,
  getOldestPaginationCursor,
  isDividerEntry,
  prependOlderCaptions,
} from './utils/captions';
import type { CaptionEntry } from './utils/captions';
import { computeContextWindowBoundary } from './utils/contextWindow';
import { formatPipWindowTitle } from './utils/documentPip';
import { imageBlobToVisionFrame } from './utils/imageFrame';
import {
  appendVisionHistoryForPersona,
  buildStagedImageFromVisionFrame,
  clearVisionHistoryForPersona,
  getVisionHistoryForPersona,
  resolveVisionFrameContextOptions,
} from './utils/visionHistory';
import type {
  VisionFrameActionTarget,
  VisionFrameCaptureInput,
  VisionHistoryByPersona,
} from './utils/visionHistory';
import {
  computeSplitWidthFromPointer,
  DEFAULT_VISION_RIGHT_WIDTH_PCT,
  isVisionSplitActive as resolveVisionSplitActive,
  loadVisionLayout,
  MAX_VISION_RIGHT_WIDTH_PCT,
  MIN_VISION_RIGHT_WIDTH_PCT,
  saveVisionLayout,
  stepSplitWidthByKeyboard,
  VISION_SPLIT_KEYBOARD_LARGE_STEP_PCT,
  VISION_SPLIT_KEYBOARD_STEP_PCT,
  VISION_SPLIT_MIN_VIEWPORT_PX,
} from './utils/visionLayout';
import type { VisionLayoutState } from './utils/visionLayout';
import {
  addMemoryBulletItem,
  addMemoryItem,
  buildCurrentLocalDateTimeLine,
  buildMemoryInjectionPreview,
  buildTimeAndGapContextSummary,
  composeSystemInstructionWithMemory,
  createDefaultPersonaMemory,
  createEmptyAboutYouProfile,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  formatMemoryInjectionLog,
  getLatestSavedMessageTimestamp,
  hasAboutYouProfileContent,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  MAX_GLOBAL_MEMORY_CHARS,
  prepareLiveSeedCaptionsForStart,
  reconcileMemoryItemsWithRawText,
  refreshSystemInstructionLocalTime,
  resolveClientTimeZone,
  resolveMemoryItems,
  rewritePersonaNameInMemoryItems,
  rewritePersonaNameInMemoryText,
  sanitizeAboutYouProfile,
  sanitizeMemoryItems,
  serializeMemoryItemsToContent,
  shouldRunPostCallConsolidation,
  togglePinMemoryItemById,
} from './utils/memoryHelpers';
import type { AboutYouProfile, MemoryItem, MemoryTranscriptLine } from './utils/memoryHelpers';
import {
  buildRestoreSnapshotPlan,
  createPersonaMemorySnapshot,
  diffMemoryItems,
  getSnapshotReasonMeta,
  MAX_MEMORY_SNAPSHOTS,
  pruneMemorySnapshots,
  resolveConsolidationSnapshotReason,
} from './utils/memoryHistory';
import type { PersonaMemorySnapshot } from './utils/memoryHistory';
import {
  getPersonaMemoryBundle,
  loadLocalMemoryStore,
  resetPersonaMemoryInStore,
  saveLocalMemoryStore,
} from './utils/memoryStorage';
import type { LocalMemoryStoreState } from './utils/memoryStorage';
import {
  enterHistoricalJumpView,
  findLocalDateAnchorMessageId,
  isCurrentDateAnchorRequest,
  resolveJumpTargetMode,
  shouldExitHistoricalJumpViewOnEvent,
} from './utils/messageSearch';
import type { HistoricalJumpViewState } from './utils/messageSearch';
import {
  loadMicProcessingSettings,
  saveMicProcessingSettings,
} from './utils/micAudioSettings';
import type { MicProcessingSettings } from './utils/micAudioSettings';
import {
  buildLiveRecallInjection,
  buildTextDmRecallContext,
  extractMomentRecall,
  REMIND_TEXT_DM_PROMPT,
  toCaptionRecalledMoment,
} from './utils/momentRecall';
import type { StagedMomentRecall } from './utils/momentRecall';
import {
  resolveCallOwnership,
  shouldAllowMidCallMessaging,
  shouldAllowQuickModeSwitch,
  shouldEndCallOnPersonaMutation,
  shouldSyncLiveInstructionOnEdit,
} from './utils/persistentCall';
import {
  buildLiveCameoInjectionText,
  resolveCameoReplyPlan,
  resolveLiveCallCameoTargets,
} from './utils/cameoMentions';
import type {
  CameoReplyTarget,
  CaptionCameoSpeaker,
  LiveCameoExchangeReply,
} from './utils/cameoMentions';
import {
  parseImageDataUrl,
  resolveComposerChannel,
  TEXT_DM_AUTO_CONSOLIDATE_TURNS,
  trimTextChatHistory,
} from './utils/textChat';
import { formatTextChatModelLabel } from './utils/textChatCascade';
import { buildLocalInboundBlock, buildLocalOutboundBlock } from './utils/cameoContinuity';
import { parseComposerSlashCommand } from './utils/composerCommands';
import { removeComposerDraft } from './utils/composerDrafts';
import {
  formatPersonaMarkdownExport,
  sanitizeMarkdownExportFilename,
} from './utils/markdownExport';
import {
  applyGroupUpdatesToStore,
  collectUniqueGroupNames,
} from './utils/personaGroups';
import type { PersonaGroupUpdate } from './utils/personaGroups';
import {
  buildClonedPersona,
  buildUniqueCloneName,
  clearPersonaChatInStore,
  createPersonaInStore,
  createStarterPersonas,
  deletePersonaInStore,
  formatThinkingLevelBadge,
  getActivePersona,
  insertClonedPersonaInStore,
  loadPersonaStore,
  normalizePersonaThinkingLevel,
  savePersonaStore,
  serializePersonaThinkingLevelPatch,
  toNullablePersonaThinkingLevel,
  updatePersonaInStore,
} from './utils/personaStorage';
import type { Persona, PersonaDraftInput, PersonaMode, PersonaStoreState } from './utils/personaStorage';
import {
  deleteVoiceFxCustomPreset,
  formatVoiceFxSummaryBadge,
  loadCustomVoiceFxPresets,
  MAX_VOICE_FX_CUSTOM_PRESETS,
  resolveVoiceFx,
  saveCustomVoiceFxPresets,
  serializePersonaVoiceFxPatch,
  updateVoiceFxParams,
  upsertVoiceFxCustomPreset,
} from './utils/voiceFx';
import type { VoiceFxConfig, VoiceFxCustomPreset } from './utils/voiceFx';
import { hasProtectedLockedPersonaFieldChange } from './utils/serverHardening';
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
  createPinnedMessageFromCaption,
  dedupeAndSortPinnedMessages,
  findLatestPinnableModelCaption,
  formatPinToastPreview,
  isPinnableCaption,
  loadLocalPinnedMessages,
  pruneOrphanedLocalPins,
  removePinnedMessage,
  saveLocalPinnedMessages,
  upsertPinnedMessage,
} from './utils/pinnedMessages';
import type { PinnedMessageEntry, PinnedMessagesByPersona } from './utils/pinnedMessages';
import {
  AI_VOLUME_DEFAULT,
  clampAiVolume,
  loadVoiceSettings,
  saveVoiceSettings,
} from './utils/settingsStorage';
import type { VoiceEngineMode } from './utils/settingsStorage';
import {
  computeClientFallbackStats,
  extractActivePersonaStats,
  formatHeaderPersonaStatsLabel,
} from './utils/statsHelpers';
import type { UserStatsResponse } from './utils/statsHelpers';
import {
  bulkImportToDb,
  checkpointPersonaTodayArc,
  clearDbTodayArc,
  cloneDbPersona,
  consolidatePersonaMemory,
  createDbCustomTemplate,
  createDbPersona,
  deleteDbCallSummary,
  deleteDbCustomTemplate,
  deleteDbMessage,
  deleteDbPersona,
  deleteDbTodayArcBeat,
  detectLegacyLocalData,
  exportDbBackupJson,
  exportDbPersonaMarkdown,
  fetchAiCapabilities,
  fetchAuthMe,
  fetchDbCustomTemplates,
  fetchDbGlobalMemory,
  fetchDbMessageDateAnchor,
  fetchDbMessagesAround,
  fetchDbPersonaMemory,
  fetchDbPersonaMemoryHistory,
  fetchDbPersonas,
  fetchDbPinnedMessages,
  fetchDbSettings,
  fetchDbStats,
  fetchHealth,
  fetchOlderDbMessages,
  fetchSemanticSearchStatus,
  hasAcknowledgedLocalImport,
  logoutAccount,
  markLocalImportAcknowledged,
  pinDbMessage,
  recordDbPersonaCallEnd,
  resetDbPersona,
  restoreDbPersonaMemorySnapshot,
  saveDbGlobalMemory,
  saveDbMessage,
  saveDbPersonaMemory,
  saveDbSettings,
  sendPersonaCallEndBeacon,
  sendPersonaTextChat,
  unpinDbMessage,
  updateDbCustomTemplate,
  updateDbPersona,
} from './utils/syncClient';
import {
  canSyncWorkspaceToDb,
  resolveWorkspaceBootView,
  shouldPersistWorkspaceLocally,
} from './utils/workspaceBoot';
import type { DbHydrationState } from './utils/workspaceBoot';
import type { SemanticSearchStatusResponse } from './utils/semanticSearch';
import type {
  AuthUser,
  BulkImportPersonaPayload,
  LegacyLocalDataSummary,
} from './utils/syncClient';
import { buildTurnMetricsFingerprint } from './utils/turnMetrics';
import {
  buildSilentMidCallArcRefreshText,
  computeTodayArcVersionKey,
  countUnsummarizedTodayArcTurns,
  createEmptyTodayArcState,
  formatTodayArcPromptLines,
  resolveActiveTodayArc,
  shouldTriggerMidCallArcRefresh,
  shouldTriggerTodayArcCheckpoint,
} from './utils/todayArc';
import type { PersonaTodayArcState, TodayArcCheckpointTrigger } from './utils/todayArc';
import {
  appendSessionContextEvent,
  buildSeededLinesFromTranscript,
  diffMemoryInjectionPreviews,
  estimateSeededChatTokens,
  estimateTextTokens,
} from './utils/callContextStatus';
import type {
  ActiveCallContextSnapshot,
  PreCallContextDetails,
  SessionContextEvent,
} from './utils/callContextStatus';
import { formatCompactTokenCount } from './utils/telemetry';
import {
  DEFAULT_USER_PROFILE,
  sanitizeUserProfileAppearance,
} from './utils/userProfile';
import type { UserAvatarType, UserProfileAppearance } from './utils/userProfile';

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

function buildSyncedMessageFingerprint(entry: CaptionEntry): string {
  return `${entry.text}|${entry.interrupted ? 1 : 0}|${entry.grounded ? 1 : 0}|${entry.imageThumbnail ? entry.imageThumbnail.length : 0}|${entry.linkPreview ? `${entry.linkPreview.finalUrl}::${entry.linkPreview.title}` : ''}|${entry.model ?? ''}|${entry.fallback ?? ''}|${entry.cameoSpeaker?.personaId ?? ''}|${entry.recalledMoment?.messageId ?? ''}|${entry.recalledMoment?.excerptLines?.length ?? 0}|${buildTurnMetricsFingerprint(entry.turnMetrics)}`;
}

function resolveBrowserTimeZone(): string {
  return resolveClientTimeZone() ?? 'UTC';
}

const EMPTY_SESSION_CONTEXT_EVENTS: readonly SessionContextEvent[] = [];

export default function App() {
  const initialSettings = loadVoiceSettings();
  const [customApiKey, setCustomApiKey] = useState<string>(initialSettings.customApiKey);
  const [liveModel, setLiveModel] = useState<LiveModelId>(
    initialSettings.liveModel ?? DEFAULT_LIVE_MODEL_ID
  );
  const [micDeviceId, setMicDeviceId] = useState<string>(initialSettings.micDeviceId ?? '');
  const [micProcessing, setMicProcessing] = useState<MicProcessingSettings>(() =>
    loadMicProcessingSettings()
  );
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
  const [todayArcEnabled, setTodayArcEnabled] = useState<boolean>(
    initialSettings.todayArcEnabled ?? true
  );
  const todayArcEnabledRef = useRef<boolean>(todayArcEnabled);
  todayArcEnabledRef.current = todayArcEnabled;
  const [todayArcMidCallRefreshEnabled, setTodayArcMidCallRefreshEnabled] = useState<boolean>(
    initialSettings.todayArcMidCallRefreshEnabled ?? false
  );
  const todayArcMidCallRefreshEnabledRef = useRef<boolean>(todayArcMidCallRefreshEnabled);
  todayArcMidCallRefreshEnabledRef.current = todayArcMidCallRefreshEnabled;
  const [snowfallEnabled, setSnowfallEnabled] = useState<boolean>(
    initialSettings.snowfallEnabled ?? true
  );
  const [muteKeepaliveEnabled, setMuteKeepaliveEnabled] = useState<boolean>(
    initialSettings.muteKeepaliveEnabled ?? true
  );
  const [aiVolume, setAiVolume] = useState<number>(initialSettings.aiVolume ?? 1);
  const [userProfile, setUserProfile] = useState<UserProfileAppearance>(() =>
    sanitizeUserProfileAppearance({
      userAvatarType: initialSettings.userAvatarType,
      userAvatarValue: initialSettings.userAvatarValue,
      userAccentColor: initialSettings.userAccentColor,
    })
  );
  const lastNonZeroVolumeRef = useRef<number>(
    (initialSettings.aiVolume ?? 1) > 0 ? (initialSettings.aiVolume ?? 1) : 0.8
  );
  const [voiceFxPopoverOpen, setVoiceFxPopoverOpen] = useState(false);
  const [voiceFxAnchorEl, setVoiceFxAnchorEl] = useState<HTMLElement | null>(null);
  const [contextPreviewOpen, setContextPreviewOpen] = useState(false);
  const [contextPreviewOpenedAtMs, setContextPreviewOpenedAtMs] = useState<number>(() => Date.now());
  const [contextPreviewAnchorEl, setContextPreviewAnchorEl] = useState<HTMLElement | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const mobileMoreButtonRef = useRef<HTMLButtonElement | null>(null);
  const [activeCallContextSnapshot, setActiveCallContextSnapshot] =
    useState<ActiveCallContextSnapshot | null>(null);
  const [sessionContextEventsState, setSessionContextEventsState] = useState<{
    personaId: string | null;
    events: SessionContextEvent[];
  }>({ personaId: null, events: [] });
  const retainPostDropEventsForPersonaRef = useRef<string | null>(null);
  const lastEndedCallByPersonaRef = useRef<
    Map<string, { reason: CallEndReason; detail: string | null; endedAtMs: number }>
  >(new Map());
  const [liveVoiceFxPreview, setLiveVoiceFxPreview] = useState<{
    personaId: string;
    fx: VoiceFxConfig;
  } | null>(null);
  const [customVoiceFxPresets, setCustomVoiceFxPresets] = useState<VoiceFxCustomPreset[]>(() =>
    loadCustomVoiceFxPresets()
  );
  const customVoiceFxPresetsRef = useRef<VoiceFxCustomPreset[]>(customVoiceFxPresets);
  customVoiceFxPresetsRef.current = customVoiceFxPresets;
  const pendingVoiceFxSaveRef = useRef<{
    personaId: string;
    fx: VoiceFxConfig;
    timerId: number;
  } | null>(null);

  const [personaStore, setPersonaStore] = useState<PersonaStoreState>(() => loadPersonaStore());
  const [authChecked, setAuthChecked] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [hasUsers, setHasUsers] = useState(false);
  const [localLlm, setLocalLlm] = useState<{ ollamaAvailable: boolean; ollamaModel: string | null }>({
    ollamaAvailable: false,
    ollamaModel: null,
  });
  const [dbHydrationState, setDbHydrationState] = useState<DbHydrationState>('loading');
  const [dbHydrationError, setDbHydrationError] = useState<string | null>(null);
  const [dbHydrationAttempt, setDbHydrationAttempt] = useState(0);
  const dbHydrated = canSyncWorkspaceToDb({
    dbEnabled: authEnabled,
    isAuthenticated: Boolean(authUser),
    dbHydrationState,
  });
  const workspaceBootView = resolveWorkspaceBootView({
    dbEnabled: authEnabled,
    isAuthenticated: Boolean(authUser),
    dbHydrationState,
  });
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
  const prevSyncedCaptionRefsRef = useRef<Map<string, readonly CaptionEntry[]>>(new Map());
  const personaStoreRef = useRef<PersonaStoreState>(personaStore);
  personaStoreRef.current = personaStore;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('call');
  const openSettings = useCallback((tab: SettingsTab = 'call') => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);
  const [activityLogOpen, setActivityLogOpen] = useState(false);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [globalSearchState, setGlobalSearchState] = useState<{
    open: boolean;
    personaId: string;
    openSeq: number;
  }>({ open: false, personaId: 'all', openSeq: 0 });
  const globalSearchOpen = globalSearchState.open;
  const closeGlobalSearch = useCallback(() => {
    setGlobalSearchState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);
  const [shortcutsLegendOpen, setShortcutsLegendOpen] = useState(false);
  const [openedLazyModals, setOpenedLazyModals] = useState({
    persona: false,
    memory: false,
    settings: false,
    stats: false,
    globalSearch: false,
    admin: false,
    visionTimeline: false,
  });
  const [semanticStatus, setSemanticStatus] = useState<SemanticSearchStatusResponse | null>(null);
  const [historicalJumpView, setHistoricalJumpView] = useState<HistoricalJumpViewState | null>(null);
  const historicalJumpViewRef = useRef<HistoricalJumpViewState | null>(null);
  historicalJumpViewRef.current = historicalJumpView;
  const [isLoadingJumpView, setIsLoadingJumpView] = useState(false);
  const [jumpHighlight, setJumpHighlight] = useState<JumpHighlightTarget | null>(null);
  const jumpRequestIdRef = useRef(0);
  const jumpAbortRef = useRef<AbortController | null>(null);
  const [personaStatsOpen, setPersonaStatsOpen] = useState(false);
  const [personaStatsTargetId, setPersonaStatsTargetId] = useState<string | null>(null);
  const [loadingOlderPersonaIds, setLoadingOlderPersonaIds] = useState<string[]>([]);
  const loadingOlderIdsRef = useRef<Set<string>>(new Set());
  const [visionTimelineOpen, setVisionTimelineOpen] = useState(false);
  const [visionHistoryByPersona, setVisionHistoryByPersona] = useState<VisionHistoryByPersona>({});
  const [visionLayout, setVisionLayout] = useState<VisionLayoutState>(() => loadVisionLayout());
  const visionLayoutMountedRef = useRef(false);
  const [isWideDesktop, setIsWideDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(`(min-width: ${VISION_SPLIT_MIN_VIEWPORT_PX}px)`).matches;
  });
  const [isDraggingVisionSplit, setIsDraggingVisionSplit] = useState(false);
  const isDraggingVisionSplitRef = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [pinsDialogOpen, setPinsDialogOpen] = useState(false);
  const [pinnedMessagesByPersona, setPinnedMessagesByPersona] = useState<PinnedMessagesByPersona>(
    () => loadLocalPinnedMessages()
  );
  const pinnedMessagesByPersonaRef = useRef<PinnedMessagesByPersona>(pinnedMessagesByPersona);
  pinnedMessagesByPersonaRef.current = pinnedMessagesByPersona;
  const [loadingPinsPersonaId, setLoadingPinsPersonaId] = useState<string | null>(null);
  const [pinningMessageIds, setPinningMessageIds] = useState<string[]>([]);
  const pinningIdsRef = useRef<Set<string>>(new Set());
  const [cachedAllTimeStats, setCachedAllTimeStats] = useState<UserStatsResponse | null>(null);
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
  const [callPersonaId, setCallPersonaId] = useState<string | null>(null);
  const callPersonaIdRef = useRef<string | null>(null);
  callPersonaIdRef.current = callPersonaId;
  const [activeCallStartedAtMs, setActiveCallStartedAtMs] = useState<number | null>(null);
  const activeCallStartedAtMsRef = useRef<number | null>(null);
  activeCallStartedAtMsRef.current = activeCallStartedAtMs;
  const [loadingMemoryPersonaId, setLoadingMemoryPersonaId] = useState<string | null>(null);
  const [memoryHistoryByPersona, setMemoryHistoryByPersona] = useState<
    Record<string, PersonaMemorySnapshot[]>
  >({});
  const memoryHistoryByPersonaRef = useRef<Record<string, PersonaMemorySnapshot[]>>(
    memoryHistoryByPersona
  );
  memoryHistoryByPersonaRef.current = memoryHistoryByPersona;
  const [loadingMemoryHistoryPersonaId, setLoadingMemoryHistoryPersonaId] = useState<string | null>(
    null
  );
  const [consolidatingPersonaIds, setConsolidatingPersonaIds] = useState<string[]>([]);
  const consolidatingIdsRef = useRef<Set<string>>(new Set());
  const [sendingTextChatPersonaIds, setSendingTextChatPersonaIds] = useState<string[]>([]);
  const sendingTextChatIdsRef = useRef<Set<string>>(new Set());
  const [textChatTypingTargetByRoom, setTextChatTypingTargetByRoom] = useState<
    Record<string, CaptionCameoSpeaker | null>
  >({});
  const [stagedTextChatImageByPersona, setStagedTextChatImageByPersona] = useState<
    Record<string, StagedTextChatImage | null>
  >({});
  const stagedTextChatImageByPersonaRef = useRef<Record<string, StagedTextChatImage | null>>({});
  stagedTextChatImageByPersonaRef.current = stagedTextChatImageByPersona;
  const [stagedRecallByPersona, setStagedRecallByPersona] = useState<
    Record<string, StagedMomentRecall | null>
  >({});
  const stagedRecallByPersonaRef = useRef<Record<string, StagedMomentRecall | null>>({});
  stagedRecallByPersonaRef.current = stagedRecallByPersona;
  const pendingTextChatMsgKeysRef = useRef<Set<string>>(new Set());
  const textDmTurnsSinceConsolidationRef = useRef<Map<string, number>>(new Map());
  const [failedDraftRestore, setFailedDraftRestore] = useState<{
    personaId: string;
    text: string;
    seq: number;
  } | null>(null);
  const [draftClearSignal, setDraftClearSignal] = useState<{
    personaId: string;
    seq: number;
  } | null>(null);
  const draftClearSeqRef = useRef(0);
  const dateAnchorSeqRef = useRef(0);
  const notifyClearComposerDraft = useCallback((personaId: string) => {
    removeComposerDraft(personaId);
    draftClearSeqRef.current += 1;
    setDraftClearSignal({ personaId, seq: draftClearSeqRef.current });
  }, []);
  const resetGenerationByPersonaRef = useRef<Map<string, number>>(new Map());
  const postCallConsolidationTimersRef = useRef<Map<string, number>>(new Map());
  const todayArcInFlightIdsRef = useRef<Set<string>>(new Set());
  const lastActiveCallDurationSecRef = useRef<number>(0);
  const isCallActiveRef = useRef<boolean>(false);
  const isDuplexModeRef = useRef<boolean>(false);
  const callStatusRef = useRef<CallStatus>('idle');
  const midCallArcRefreshTrackerRef = useRef<{
    personaId: string | null;
    lastRefreshedCompressionId: number;
    lastRefreshedVersionKey: string;
    lastRefreshedAtMs: number | null;
  }>({
    personaId: null,
    lastRefreshedCompressionId: 0,
    lastRefreshedVersionKey: '',
    lastRefreshedAtMs: null,
  });
  const onLiveContextCompressedRef = useRef<((event: LiveContextCompressedEvent) => void) | null>(
    null
  );
  const handleLiveContextCompressedStable = useCallback((event: LiveContextCompressedEvent) => {
    onLiveContextCompressedRef.current?.(event);
  }, []);
  const onLiveSessionConnectedRef = useRef<((event: LiveSessionConnectedEvent) => void) | null>(
    null
  );
  const handleLiveSessionConnectedStable = useCallback((event: LiveSessionConnectedEvent) => {
    onLiveSessionConnectedRef.current?.(event);
  }, []);
  const onDuplexSessionConnectedRef = useRef<
    ((event: DuplexSessionConnectedEvent) => void) | null
  >(null);
  const handleDuplexSessionConnectedStable = useCallback((event: DuplexSessionConnectedEvent) => {
    onDuplexSessionConnectedRef.current?.(event);
  }, []);
  const onCallEndedHandlerRef = useRef<((event: CallEndedClientEvent) => void) | null>(null);
  const handleCallEndedStable = useCallback((event: CallEndedClientEvent) => {
    onCallEndedHandlerRef.current?.(event);
  }, []);
  const pushSessionContextEvent = useCallback(
    (event: Omit<SessionContextEvent, 'id'>, personaIdOverride?: string | null) => {
      setSessionContextEventsState((prev) => {
        const targetPersonaId =
          personaIdOverride ?? callPersonaIdRef.current ?? prev.personaId ?? null;
        if (!targetPersonaId) return prev;
        const baseEvents = prev.personaId === targetPersonaId ? prev.events : [];
        return {
          personaId: targetPersonaId,
          events: appendSessionContextEvent(baseEvents, event),
        };
      });
    },
    []
  );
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
  const [cloneTargetPersona, setCloneTargetPersona] = useState<Persona | null>(null);
  const [groupOrganizerState, setGroupOrganizerState] = useState<{
    open: boolean;
    initialGroupName: string | null;
    mode: 'assign' | 'sync_members';
  }>({ open: false, initialGroupName: null, mode: 'assign' });
  const [passwordConfirmState, setPasswordConfirmState] = useState<{
    open: boolean;
    action: 'delete_persona' | 'clear_chat' | 'full_reset' | 'unlock_persona' | 'edit_persona';
    personaId: string;
    personaName: string;
    messageCount: number;
    pendingEditDraft?: PersonaDraftInput | null;
    error: string | null;
    isSubmitting: boolean;
  }>({
    open: false,
    action: 'unlock_persona',
    personaId: '',
    personaName: '',
    messageCount: 0,
    pendingEditDraft: null,
    error: null,
    isSubmitting: false,
  });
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
    const consolidationTimers = postCallConsolidationTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      for (const timer of consolidationTimers.values()) {
        window.clearTimeout(timer);
      }
      consolidationTimers.clear();
      jumpAbortRef.current?.abort();
    };
  }, []);

  const activePersona = getActivePersona(personaStore);
  const activePersonaRef = useRef(activePersona);
  activePersonaRef.current = activePersona;
  const callPersona = useMemo(() => {
    if (!callPersonaId) return activePersona;
    return personaStore.personas.find((p) => p.id === callPersonaId) ?? activePersona;
  }, [activePersona, callPersonaId, personaStore.personas]);
  const effectiveCallVoiceFx = useMemo(() => {
    if (liveVoiceFxPreview && liveVoiceFxPreview.personaId === callPersona.id) {
      return liveVoiceFxPreview.fx;
    }
    return resolveVoiceFx(callPersona.voiceFx);
  }, [callPersona.id, callPersona.voiceFx, liveVoiceFxPreview]);

  const seedSyncedFingerprints = useCallback((personas: Persona[]) => {
    const map = new Map<string, string>();
    for (const p of personas) {
      for (const entry of p.captions) {
        if (entry.isFinal) {
          map.set(`${p.id}::${entry.id}`, buildSyncedMessageFingerprint(entry));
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

  // Fetch safe read-only local LLM capability metadata once authenticated (or in local-only dev mode)
  useEffect(() => {
    if (!authChecked) return;
    if (authEnabled && !authUser) {
      setLocalLlm({ ollamaAvailable: false, ollamaModel: null });
      return;
    }
    let cancelled = false;
    fetchAiCapabilities()
      .then((caps) => {
        if (cancelled) return;
        setLocalLlm({
          ollamaAvailable: Boolean(caps.ollamaAvailable),
          ollamaModel: typeof caps.ollamaModel === 'string' && caps.ollamaModel.trim()
            ? caps.ollamaModel.trim()
            : null,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLocalLlm({ ollamaAvailable: false, ollamaModel: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authChecked, authEnabled, authUser]);

  // Hydrate Postgres-backed personas & settings once authenticated
  useEffect(() => {
    if (!authEnabled || !authUser) {
      setDbHydrationState('loading');
      setDbHydrationError(null);
      setLegacyImportBanner(null);
      return;
    }

    let cancelled = false;
    setDbHydrationState('loading');
    setDbHydrationError(null);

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
        setTodayArcEnabled(s.todayArcEnabled !== false);
        setTodayArcMidCallRefreshEnabled(Boolean(s.todayArcMidCallRefreshEnabled));
        setAiVolume(s.aiVolume);
        if (Array.isArray(s.voiceFxPresets)) {
          const syncedPresets = saveCustomVoiceFxPresets(s.voiceFxPresets);
          customVoiceFxPresetsRef.current = syncedPresets;
          setCustomVoiceFxPresets(syncedPresets);
        }
        setUserProfile(
          sanitizeUserProfileAppearance({
            userAvatarType: s.userAvatarType,
            userAvatarValue: s.userAvatarValue,
            userAccentColor: s.userAccentColor,
          })
        );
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
          // Seed starter personas only when Postgres genuinely returns 0 personas for a brand-new account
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
        setPinnedMessagesByPersona({});
        setDbHydrationError(null);
        setDbHydrationState('ready');

        // Offer 1-click legacy localStorage import whenever un-imported local personas/chats exist
        if (!hasAcknowledgedLocalImport(authUser.id)) {
          const legacy = detectLegacyLocalData();
          if (legacy.hasData) {
            setLegacyImportBanner(legacy);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setDbHydrationError(
            err instanceof Error
              ? err.message
              : 'Could not reach your synced database. Check your connection and try again.'
          );
          setDbHydrationState('error');
        }
      }
    };

    void hydrateFromDb();
    return () => {
      cancelled = true;
    };
  }, [authEnabled, authUser, dbHydrationAttempt, seedSyncedFingerprints]);

  // Persist persona store & memory store to localStorage ONLY once confirmed in local fallback mode
  useEffect(() => {
    if (shouldPersistWorkspaceLocally({ authChecked, dbEnabled: authEnabled })) {
      savePersonaStore(personaStore);
    }
  }, [authChecked, authEnabled, personaStore]);

  useEffect(() => {
    if (shouldPersistWorkspaceLocally({ authChecked, dbEnabled: authEnabled })) {
      saveLocalMemoryStore(memoryStore);
    }
  }, [authChecked, authEnabled, memoryStore]);

  useEffect(() => {
    if (shouldPersistWorkspaceLocally({ authChecked, dbEnabled: authEnabled })) {
      saveLocalCustomTemplates(customTemplates);
    }
  }, [authChecked, authEnabled, customTemplates]);

  useEffect(() => {
    if (shouldPersistWorkspaceLocally({ authChecked, dbEnabled: authEnabled })) {
      saveLocalPinnedMessages(pinnedMessagesByPersona);
    }
  }, [authChecked, authEnabled, pinnedMessagesByPersona]);

  // Hydrate active persona's Pinned Messages from Postgres on persona switch or dialog open
  useEffect(() => {
    if (!authEnabled || !authUser || !dbHydrated) return;
    const personaId = activePersona.id;
    let cancelled = false;
    const controller = new AbortController();
    const alreadyCached = Object.prototype.hasOwnProperty.call(
      pinnedMessagesByPersonaRef.current,
      personaId
    );
    if (!alreadyCached) {
      setLoadingPinsPersonaId(personaId);
    }
    void fetchDbPinnedMessages(personaId, { signal: controller.signal })
      .then((res) => {
        if (cancelled) return;
        setPinnedMessagesByPersona((prev) => ({
          ...prev,
          [personaId]: dedupeAndSortPinnedMessages(res.pins ?? []),
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setLoadingPinsPersonaId((curr) => (curr === personaId ? null : curr));
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activePersona.id, authEnabled, authUser, dbHydrated, pinsDialogOpen]);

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

  // Sync newly finalized captions to Postgres automatically (O(1) skip for unchanged caption arrays)
  useEffect(() => {
    if (!authEnabled || !authUser || !dbHydrated) return;
    const { dirtyPersonas, nextCaptionRefs } = selectDirtyPersonasForCaptionSync(
      personaStore.personas,
      prevSyncedCaptionRefsRef.current
    );
    prevSyncedCaptionRefsRef.current = nextCaptionRefs;
    if (dirtyPersonas.length === 0) return;

    const syncedMap = syncedMessageFingerprintsRef.current;
    const pendingTextChatKeys = pendingTextChatMsgKeysRef.current;
    for (const persona of dirtyPersonas) {
      for (const entry of persona.captions) {
        if (!entry.isFinal) continue;
        if (!entry.text.trim() && !entry.imageThumbnail) continue;
        const key = `${persona.id}::${entry.id}`;
        if (pendingTextChatKeys.has(key)) continue;
        const fingerprint = buildSyncedMessageFingerprint(entry);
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

  const handleVisionFrameSent = useCallback(
    (personaId: string, frame: VisionFrameCaptureInput) => {
      setVisionHistoryByPersona((prev) => appendVisionHistoryForPersona(prev, personaId, frame));
    },
    []
  );

  const handleClearVisionHistory = useCallback(
    (personaId: string, personaName?: string) => {
      setVisionHistoryByPersona((prev) => clearVisionHistoryForPersona(prev, personaId));
      setVisionTimelineOpen(false);
      if (personaName) {
        showToast(`Cleared vision frame history for ${personaName}.`);
      }
    },
    [showToast]
  );

  const activeMemoryBundle = getPersonaMemoryBundle(memoryStore, activePersona.id);
  const callMemoryBundle = getPersonaMemoryBundle(memoryStore, callPersona.id);

  // Hydrate active persona's Memory History when Living Memory drawer is open or after memory updates
  // Lightly check optional Ollama semantic indexing status on synced boot (silent fallback)
  useEffect(() => {
    if (!authEnabled || !authUser || !dbHydrated) {
      setSemanticStatus(null);
      return;
    }
    const controller = new AbortController();
    void fetchSemanticSearchStatus({ signal: controller.signal })
      .then((status) => {
        if (controller.signal.aborted) return;
        setSemanticStatus(status);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSemanticStatus(null);
      });
    return () => {
      controller.abort();
    };
  }, [authEnabled, authUser, dbHydrated]);

  useEffect(() => {
    if (!memoryDrawerOpen || !authEnabled || !authUser || !dbHydrated) return;
    const personaId = activePersona.id;
    let cancelled = false;
    const alreadyCached = Boolean(memoryHistoryByPersonaRef.current[personaId]);
    if (!alreadyCached) {
      setLoadingMemoryHistoryPersonaId(personaId);
    }
    void fetchDbPersonaMemoryHistory(personaId)
      .then((res) => {
        if (cancelled) return;
        setMemoryHistoryByPersona((prev) => ({
          ...prev,
          [personaId]: Array.isArray(res.snapshots) ? res.snapshots : [],
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setLoadingMemoryHistoryPersonaId((curr) => (curr === personaId ? null : curr));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeMemoryBundle.memory.updatedAt,
    activePersona.id,
    authEnabled,
    authUser,
    dbHydrated,
    memoryDrawerOpen,
  ]);

  const isDbModeRef = useRef(false);
  isDbModeRef.current = Boolean(authEnabled && authUser && dbHydrated);

  const buildSystemInstructionForPersona = useCallback(
    (personaId?: string, options?: { includeConversationGap?: boolean }) => {
      const store = personaStoreRef.current;
      const targetId = personaId ?? callPersonaIdRef.current ?? store.activePersonaId;
      const persona =
        store.personas.find((p) => p.id === targetId) ?? getActivePersona(store);
      const currentMem = memoryStoreRef.current;
      const bundle = getPersonaMemoryBundle(currentMem, persona.id);
      const lastMessageAt = options?.includeConversationGap
        ? getLatestSavedMessageTimestamp(persona.captions)
        : null;
      const isPersonaInCall = Boolean(
        isCallActiveRef.current && callPersonaIdRef.current === persona.id
      );
      const composed = composeSystemInstructionWithMemory({
        baseInstruction: persona.systemInstruction,
        personaName: persona.name,
        now: new Date(),
        timeZone: resolveClientTimeZone(),
        lastMessageAt,
        memoryEnabled: bundle.memory.memoryEnabled,
        globalMemory: currentMem.global.content,
        aboutYouProfile: currentMem.global.profile,
        personaMemory: bundle.memory.content,
        useGlobalMemory: bundle.memory.useGlobalMemory,
        injectRecaps: bundle.memory.injectRecaps,
        todayArcEnabled: todayArcEnabledRef.current,
        todayArc: bundle.todayArc,
        isInActiveCall: isPersonaInCall,
        callStartedAtMs: isPersonaInCall ? activeCallStartedAtMsRef.current : null,
        recentSummaries: bundle.summaries,
      });
      // Local-only mode: derive read-only outbound cameo continuity on fresh starts from memory.
      // (DB mode fetches it from Postgres via `/cameo-continuity` inside the live call hook.)
      if (options?.includeConversationGap && !isDbModeRef.current) {
        const localBlock = buildLocalOutboundBlock(store.personas, persona.id, {
          timeZone: resolveClientTimeZone(),
          lastPrivateDmAt: lastMessageAt,
        });
        if (localBlock) return `${composed}\n\n${localBlock}`;
      }
      return composed;
    },
    []
  );

  const callEffectiveSystemInstruction = useMemo(
    () =>
      composeSystemInstructionWithMemory({
        baseInstruction: callPersona.systemInstruction,
        personaName: callPersona.name,
        now: new Date(),
        timeZone: resolveClientTimeZone(),
        memoryEnabled: callMemoryBundle.memory.memoryEnabled,
        globalMemory: memoryStore.global.content,
        aboutYouProfile: memoryStore.global.profile,
        personaMemory: callMemoryBundle.memory.content,
        useGlobalMemory: callMemoryBundle.memory.useGlobalMemory,
        injectRecaps: callMemoryBundle.memory.injectRecaps,
        todayArcEnabled,
        todayArc: callMemoryBundle.todayArc,
        isInActiveCall: Boolean(callPersonaId && callPersonaId === callPersona.id),
        callStartedAtMs:
          callPersonaId && callPersonaId === callPersona.id ? activeCallStartedAtMs : null,
        recentSummaries: callMemoryBundle.summaries,
      }),
    [
      activeCallStartedAtMs,
      callPersona.id,
      callPersona.name,
      callPersona.systemInstruction,
      callPersonaId,
      callMemoryBundle.memory.content,
      callMemoryBundle.memory.memoryEnabled,
      callMemoryBundle.memory.useGlobalMemory,
      callMemoryBundle.memory.injectRecaps,
      callMemoryBundle.summaries,
      callMemoryBundle.todayArc,
      todayArcEnabled,
      memoryStore.global.content,
      memoryStore.global.profile,
    ]
  );

  const liveCall = useLiveVoiceCall({
    activePersona: callPersona,
    composedSystemInstruction: callEffectiveSystemInstruction,
    resolveSystemInstruction: buildSystemInstructionForPersona,
    customApiKey,
    liveModel,
    micDeviceId,
    micProcessing,
    googleSearchEnabled,
    pushToTalkEnabled,
    callChimesEnabled,
    muteKeepaliveEnabled,
    aiVolume,
    voiceFx: effectiveCallVoiceFx,
    onUpdatePersonaCaptions: handleUpdatePersonaCaptions,
    onUpdatePersonaHandle: handleUpdatePersonaHandle,
    onVisionFrameSent: handleVisionFrameSent,
    onContextCompressed: handleLiveContextCompressedStable,
    onSessionConnected: handleLiveSessionConnectedStable,
    onCallEnded: handleCallEndedStable,
    onNotice: pushToast,
  });

  const duplexCall = useDuplexVoiceCall({
    activePersona: callPersona,
    composedSystemInstruction: callEffectiveSystemInstruction,
    resolveSystemInstruction: buildSystemInstructionForPersona,
    customApiKey,
    micDeviceId,
    micProcessing,
    pushToTalkEnabled,
    callChimesEnabled,
    aiVolume,
    voiceFx: effectiveCallVoiceFx,
    onUpdatePersonaCaptions: handleUpdatePersonaCaptions,
    onVisionFrameSent: handleVisionFrameSent,
    onSessionConnected: handleDuplexSessionConnectedStable,
    onCallEnded: handleCallEndedStable,
    onNotice: pushToast,
  });

  const activeCallEngine: PersonaMode | null = duplexCall.isCallActive
    ? 'duplex'
    : liveCall.isCallActive
      ? 'live'
      : null;
  const isCallActive = activeCallEngine !== null;
  const ownership = resolveCallOwnership({
    selectedPersonaId: activePersona.id,
    callPersonaId,
    isCallActive,
    personas: personaStore.personas,
  });
  const resolvedCallPersona = ownership.callPersona ?? callPersona;
  const activeCallPersonaId = ownership.activeCallPersonaId;
  const isViewingCallPersona = ownership.isViewingCallPersona;
  const isBrowsingOtherDuringCall = ownership.isBrowsingOtherDuringCall;

  const cancelPendingVoiceFxSave = useCallback((personaId?: string) => {
    const pending = pendingVoiceFxSaveRef.current;
    if (!pending) return;
    if (personaId && pending.personaId !== personaId) return;
    window.clearTimeout(pending.timerId);
    pendingVoiceFxSaveRef.current = null;
  }, []);

  const commitVoiceFxToPersona = useCallback(
    (personaId: string, fx: VoiceFxConfig) => {
      const patch = serializePersonaVoiceFxPatch(fx);
      setPersonaStore((prev) => updatePersonaInStore(prev, personaId, patch));
      setLiveVoiceFxPreview((prev) => (prev && prev.personaId === personaId ? null : prev));
      if (authEnabled && authUser && dbHydrated) {
        void updateDbPersona(personaId, patch).catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated]
  );

  const flushPendingVoiceFxSave = useCallback(
    (personaId?: string) => {
      const pending = pendingVoiceFxSaveRef.current;
      if (!pending) return;
      if (personaId && pending.personaId !== personaId) return;
      window.clearTimeout(pending.timerId);
      pendingVoiceFxSaveRef.current = null;
      commitVoiceFxToPersona(pending.personaId, pending.fx);
    },
    [commitVoiceFxToPersona]
  );

  // Flush any pending Voice FX save on unmount
  useEffect(() => {
    return () => {
      const pending = pendingVoiceFxSaveRef.current;
      if (pending) {
        window.clearTimeout(pending.timerId);
        pendingVoiceFxSaveRef.current = null;
        const patch = serializePersonaVoiceFxPatch(pending.fx);
        if (isDbModeRef.current) {
          void updateDbPersona(pending.personaId, patch).catch(() => {});
        }
      }
    };
  }, []);

  // Reset callPersonaId & close/flush dock FX popover when returning to idle (or leaving call view)
  useEffect(() => {
    if (!isCallActive) {
      flushPendingVoiceFxSave();
      setVoiceFxPopoverOpen(false);
      setLiveVoiceFxPreview(null);
      setActiveCallContextSnapshot(null);
      setSessionContextEventsState((prev) =>
        prev.personaId && prev.personaId === retainPostDropEventsForPersonaRef.current
          ? prev
          : { personaId: null, events: [] }
      );
      if (callPersonaId !== null) {
        callPersonaIdRef.current = null;
        setCallPersonaId(null);
      }
      if (activeCallStartedAtMs !== null) {
        activeCallStartedAtMsRef.current = null;
        setActiveCallStartedAtMs(null);
      }
    }
  }, [activeCallStartedAtMs, callPersonaId, flushPendingVoiceFxSave, isCallActive]);

  useEffect(() => {
    if (!isViewingCallPersona && voiceFxPopoverOpen) {
      flushPendingVoiceFxSave();
      setVoiceFxPopoverOpen(false);
    }
  }, [flushPendingVoiceFxSave, isViewingCallPersona, voiceFxPopoverOpen]);

  const isDuplexMode = activeCallEngine
    ? activeCallEngine === 'duplex'
    : resolvedCallPersona.mode === 'duplex';
  const voiceMode: VoiceEngineMode = isDuplexMode ? 'duplex1' : 'live1';
  const viewedIsDuplexMode = activePersona.mode === 'duplex';
  const viewedVoiceMode: VoiceEngineMode = viewedIsDuplexMode ? 'duplex1' : 'live1';
  const status = isDuplexMode ? duplexCall.status : liveCall.status;
  const callPhase = isDuplexMode ? duplexCall.callPhase : liveCall.callPhase;
  const activeLiveModel = liveCall.activeLiveModel;
  const isMuted = isDuplexMode ? duplexCall.isMuted : liveCall.isMuted;
  const isPttHolding = isDuplexMode ? duplexCall.isPttHolding : liveCall.isPttHolding;
  const isModelSpeaking = isDuplexMode ? duplexCall.isModelSpeaking : liveCall.isModelSpeaking;
  const isWatchingScreen = isDuplexMode ? duplexCall.isWatchingScreen : liveCall.isWatchingScreen;
  const isWatchingCamera = isDuplexMode ? duplexCall.isWatchingCamera : liveCall.isWatchingCamera;
  const watchSource = isDuplexMode ? duplexCall.watchSource : liveCall.watchSource;
  const watchStream = isDuplexMode ? duplexCall.watchStream : liveCall.watchStream;
  const watchTrackLabel = isDuplexMode ? duplexCall.watchTrackLabel : liveCall.watchTrackLabel;
  const cameraFacingMode = isDuplexMode ? duplexCall.cameraFacingMode : liveCall.cameraFacingMode;
  const hasMultipleCameras = isDuplexMode
    ? duplexCall.hasMultipleCameras
    : liveCall.hasMultipleCameras;
  const lastSentFrame = isDuplexMode ? duplexCall.lastSentFrame : liveCall.lastSentFrame;
  const skippedVisionFrames = isDuplexMode
    ? duplexCall.skippedVisionFrames
    : liveCall.skippedVisionFrames;
  const inputAnalyser = isDuplexMode ? duplexCall.inputAnalyser : liveCall.inputAnalyser;
  const outputAnalyser = isDuplexMode ? duplexCall.outputAnalyser : liveCall.outputAnalyser;
  const isWakeLockActive = isDuplexMode ? duplexCall.isWakeLockActive : liveCall.isWakeLockActive;
  const hasResumptionHandle = isDuplexMode ? false : liveCall.hasResumptionHandle;
  const activeMicName = isDuplexMode ? duplexCall.activeMicName : liveCall.activeMicName;
  const activeMicCapture = isDuplexMode ? duplexCall.activeMicCapture : liveCall.activeMicCapture;
  const noMicSignalWarning = isDuplexMode ? duplexCall.noMicSignalWarning : liveCall.noMicSignalWarning;
  const micHealth = isDuplexMode ? duplexCall.micHealth : liveCall.micHealth;
  const isReconnectingMic = isDuplexMode ? duplexCall.isReconnectingMic : liveCall.isReconnectingMic;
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
  const startCallForPersona = useCallback(
    async (targetPersona: Persona) => {
      if (authEnabled && authUser && dbHydrated && !memoryStoreRef.current.byPersona[targetPersona.id]) {
        try {
          const fetched = await fetchDbPersonaMemory(targetPersona.id);
          setMemoryStore((prev) => ({
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [targetPersona.id]: fetched,
            },
          }));
          memoryStoreRef.current = {
            ...memoryStoreRef.current,
            byPersona: {
              ...memoryStoreRef.current.byPersona,
              [targetPersona.id]: fetched,
            },
          };
        } catch {
          // Proceed with default memory bundle if hydration fails
        }
      }

      const targetIsDuplex = targetPersona.mode === 'duplex';
      const targetEngine = targetIsDuplex ? duplexCall : liveCall;
      const bundle = getPersonaMemoryBundle(memoryStoreRef.current, targetPersona.id);
      if (!bundle.memory.memoryEnabled) {
        targetEngine.logActivityEvent(
          'info',
          `Living Memory is OFF for ${targetPersona.name} (stateless call)`
        );
      } else {
        const activeArcForLog = resolveActiveTodayArc(bundle.todayArc, {
          now: new Date(),
          isInActiveCall: false,
        });
        const injectionMessage = formatMemoryInjectionLog({
          memoryEnabled: bundle.memory.memoryEnabled,
          personaMemory: bundle.memory.content,
          globalMemory: memoryStoreRef.current.global.content,
          aboutYouProfile: memoryStoreRef.current.global.profile,
          useGlobalMemory: bundle.memory.useGlobalMemory,
          injectRecaps: bundle.memory.injectRecaps,
          recapCount: bundle.summaries.length,
          todayArcEnabled: todayArcEnabledRef.current,
          todayArcBeatCount: activeArcForLog.beats.length,
        });
        if (injectionMessage) {
          targetEngine.logActivityEvent('info', injectionMessage);
        }
      }

      lastActiveCallDurationSecRef.current = 0;
      const startNow = new Date();
      const startTz = resolveClientTimeZone();
      const startArcForSeed = resolveActiveTodayArc(bundle.todayArc, {
        now: startNow,
        isInActiveCall: false,
      });
      const startTodayArcVersionKey =
        !targetIsDuplex && bundle.memory.memoryEnabled && todayArcEnabledRef.current
          ? computeTodayArcVersionKey(startArcForSeed.beats)
          : '';
      const startPreviewSnapshot = buildMemoryInjectionPreview({
        now: startNow,
        timeZone: startTz,
        memoryEnabled: bundle.memory.memoryEnabled !== false,
        globalMemory: memoryStoreRef.current.global.content,
        aboutYouProfile: memoryStoreRef.current.global.profile,
        personaMemory: bundle.memory.content,
        useGlobalMemory: bundle.memory.useGlobalMemory,
        injectRecaps: bundle.memory.injectRecaps,
        todayArcEnabled: todayArcEnabledRef.current,
        todayArc: bundle.todayArc,
        isInActiveCall: false,
        recentSummaries: bundle.summaries,
      });
      const startLastMessageAt = getLatestSavedMessageTimestamp(targetPersona.captions);
      const startTimeAndGap = buildTimeAndGapContextSummary({
        now: startNow,
        timeZone: startTz,
        lastMessageAt: startLastMessageAt,
        includeGap: true,
      });
      const startPreparedSeed = targetIsDuplex
        ? null
        : prepareLiveSeedCaptionsForStart(targetPersona.captions, {
            now: startNow,
            timeZone: startTz,
            personaName: targetPersona.name,
            maxLines: 30,
          });
      const startSeededLines = startPreparedSeed ? startPreparedSeed.displayLines : [];
      const startSystemInstruction = buildSystemInstructionForPersona(targetPersona.id, {
        includeConversationGap: true,
      });
      const startHasLocalCameo =
        !isDbModeRef.current &&
        startSystemInstruction.includes('[RECENT CAMEO APPEARANCES IN OTHER CHATS');
      retainPostDropEventsForPersonaRef.current = null;
      setSessionContextEventsState({ personaId: targetPersona.id, events: [] });
      setActiveCallContextSnapshot({
        personaId: targetPersona.id,
        engine: targetIsDuplex ? 'duplex' : 'live',
        capturedAtMs: startNow.getTime(),
        source: 'start_call',
        preview: startPreviewSnapshot,
        todayArcVersionKey: startTodayArcVersionKey,
        seededTranscriptLines: startSeededLines.length,
        timeAnchorLine: startTimeAndGap.currentTimeLine,
        gapAnchorLine: startTimeAndGap.gapLine,
        lastMessageAtMs: startTimeAndGap.lastMessageAtMs,
        seededLines: startSeededLines,
        seededEstimatedTokens: estimateSeededChatTokens(startSeededLines, 'resume_call'),
        seedGapKind: startPreparedSeed ? startPreparedSeed.gapKind : 'none',
        effectiveSystemInstruction: startSystemInstruction,
        effectiveSystemPromptTokens: estimateTextTokens(startSystemInstruction),
        hasCameoContinuity: startHasLocalCameo,
      });
      midCallArcRefreshTrackerRef.current = {
        personaId: targetPersona.id,
        lastRefreshedCompressionId: 0,
        lastRefreshedVersionKey: startTodayArcVersionKey,
        lastRefreshedAtMs: null,
      };
      callPersonaIdRef.current = targetPersona.id;
      setCallPersonaId(targetPersona.id);
      activeCallStartedAtMsRef.current = startNow.getTime();
      setActiveCallStartedAtMs(startNow.getTime());
      return targetEngine.startCall(targetPersona);
    },
    [authEnabled, authUser, buildSystemInstructionForPersona, dbHydrated, duplexCall, liveCall]
  );
  const startCall = useCallback(
    async () => startCallForPersona(activePersona),
    [activePersona, startCallForPersona]
  );
  const endCall = isDuplexMode ? duplexCall.endCall : liveCall.endCall;
  const reconnectCall = isDuplexMode ? duplexCall.reconnectCall : liveCall.reconnectCall;
  const reconnectMic = isDuplexMode ? duplexCall.reconnectMic : liveCall.reconnectMic;
  const setCallMuted = isDuplexMode ? duplexCall.setMuted : liveCall.setMuted;
  const toggleMute = isDuplexMode ? duplexCall.toggleMute : liveCall.toggleMute;
  const setPttHolding = isDuplexMode ? duplexCall.setPttHolding : liveCall.setPttHolding;
  const composerMode = resolveComposerChannel({
    isCallActive,
    callStatus: status,
    callPersonaId: activeCallPersonaId,
    viewedPersonaId: activePersona.id,
    isCallDuplex: isDuplexMode,
  });
  const sendImageFrame = isDuplexMode ? duplexCall.sendImageFrame : liveCall.sendImageFrame;
  const snapScreen = isDuplexMode ? duplexCall.snapScreen : liveCall.snapScreen;
  const toggleWatchScreen = isDuplexMode ? duplexCall.toggleWatchScreen : liveCall.toggleWatchScreen;
  const switchWatchScreen = isDuplexMode ? duplexCall.switchWatchScreen : liveCall.switchWatchScreen;
  const toggleWatchCamera = isDuplexMode ? duplexCall.toggleWatchCamera : liveCall.toggleWatchCamera;
  const flipWatchCamera = isDuplexMode ? duplexCall.flipWatchCamera : liveCall.flipWatchCamera;
  const stopScreenWatch = isDuplexMode ? duplexCall.stopScreenWatch : liveCall.stopScreenWatch;
  const documentPip = useDocumentPip({
    title: formatPipWindowTitle(resolvedCallPersona.name, callPhase),
    hasMicHealthAlert: micHealth !== null,
    hasVisionPreview: watchSource !== null && lastSentFrame !== null,
    isActive: isCallActive,
  });

  const handleTogglePip = useCallback(async () => {
    const result = await documentPip.togglePip();
    if (!result.ok) {
      pushToast({
        title: 'Could not open mini pop-out',
        detail:
          result.error ||
          'Allow pop-ups for this site or try clicking Pop-Out again during an active call.',
        severity: 'warning',
      });
    }
  }, [documentPip, pushToast]);

  // Track voice call usage sessions reliably in Postgres — strictly pinned to callPersonaId
  const activeSessionModel = isDuplexMode ? DUPLEX_MODEL_ID : activeLiveModel;
  const activeSessionThinkingLevel = isDuplexMode
    ? null
    : toNullablePersonaThinkingLevel(liveCall.activeThinkingLevel);
  const { flushEndUsageSession, markBaselineCaptionIds } = useUsageSessionTracker({
    authEnabled,
    isAuthenticated: Boolean(authUser && dbHydrated),
    personaId: resolvedCallPersona.id,
    personaName: resolvedCallPersona.name,
    mode: resolvedCallPersona.mode,
    model: activeSessionModel,
    thinkingLevel: activeSessionThinkingLevel,
    thoughtsTokensTotal: isDuplexMode ? 0 : liveCall.sessionThoughtsTokens,
    captions: resolvedCallPersona.captions,
    isCallActive,
    status,
    isWatchingScreen,
    isWatchingCamera,
    imagesSentSeq: callImagesSentSeq,
  });

  const isCallUnloadGuarded = shouldGuardBeforeUnload({ isCallActive, status });

  // Prevent stale-chunk recovery from auto-reloading the tab while a live voice call is active
  useEffect(() => {
    setChunkRecoveryActiveCall(isCallActive);
    return () => {
      setChunkRecoveryActiveCall(false);
    };
  }, [isCallActive]);

  // Part 1 & 2: Mid-call tab-close / refresh guard (`beforeunload`) + `pagehide` beacon (`tab_closed`).
  // Strictly active ONLY while a Live 1 or Duplex 1 call is connecting, connected, reconnecting, or rolling over.
  // Requires zero password prompts (including on `is_locked = true` personas) and cleans up immediately when idle.
  useEffect(() => {
    if (!isCallUnloadGuarded) return;

    let pageHideRecorded = false;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };

    const handlePageHide = () => {
      if (pageHideRecorded) return;
      pageHideRecorded = true;
      const targetPersonaId = callPersonaIdRef.current ?? activeCallPersonaId;
      if (!targetPersonaId) return;

      const liveDurationSec = getCallDurationSeconds();
      const startedMs = activeCallStartedAtMsRef.current;
      const fallbackElapsed =
        startedMs !== null ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000)) : 0;
      const durationSec = Math.max(
        0,
        liveDurationSec || lastActiveCallDurationSecRef.current || fallbackElapsed
      );
      const record: CallEndRecord = {
        reason: 'tab_closed',
        endedAt: new Date().toISOString(),
        ...(startedMs !== null ? { startedAt: new Date(startedMs).toISOString() } : {}),
        durationSec,
        mode: activeCallEngine ?? 'live',
      };

      if (isDbModeRef.current) {
        sendPersonaCallEndBeacon(targetPersonaId, record);
      } else {
        const currentStore = personaStoreRef.current;
        const target = currentStore.personas.find((p) => p.id === targetPersonaId);
        if (target) {
          const merged = mergeCallEndRecord(target.lastCallEnd, record).record;
          savePersonaStore(updatePersonaInStore(currentStore, targetPersonaId, { lastCallEnd: merged }));
        }
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [activeCallEngine, activeCallPersonaId, isCallUnloadGuarded]);

  onCallEndedHandlerRef.current = (event: CallEndedClientEvent) => {
    const incomingRecord: CallEndRecord = {
      reason: event.reason,
      ...(event.detail ? { detail: event.detail } : {}),
      endedAt: new Date(event.endedAtMs).toISOString(),
      ...(event.startedAt
        ? { startedAt: event.startedAt }
        : activeCallStartedAtMsRef.current !== null
          ? { startedAt: new Date(activeCallStartedAtMsRef.current).toISOString() }
          : {}),
      durationSec: Math.max(0, Math.floor(event.durationSec)),
      mode: event.mode,
    };

    lastEndedCallByPersonaRef.current.set(event.personaId, {
      reason: event.reason,
      detail: event.detail ?? null,
      endedAtMs: event.endedAtMs,
    });

    setPersonaStore((prev) => {
      const target = prev.personas.find((p) => p.id === event.personaId);
      if (!target) return prev;
      const merged = mergeCallEndRecord(target.lastCallEnd, incomingRecord);
      if (!merged.changed) return prev;
      return updatePersonaInStore(prev, event.personaId, { lastCallEnd: merged.record });
    });

    if (isAbnormalCallEndReason(event.reason)) {
      retainPostDropEventsForPersonaRef.current = event.personaId;
      pushSessionContextEvent(
        {
          kind: 'call_ended',
          atMs: event.endedAtMs,
          label: `Call ended · ${getCallEndReasonLabel(event.reason)}`,
          ...(event.detail ? { detail: event.detail } : {}),
        },
        event.personaId
      );
    } else if (retainPostDropEventsForPersonaRef.current === event.personaId) {
      retainPostDropEventsForPersonaRef.current = null;
    }

    if (isDbModeRef.current) {
      void recordDbPersonaCallEnd(event.personaId, incomingRecord, {
        code: event.code ?? null,
        source: 'client_api',
      })
        .then((res) => {
          if (!res?.lastCallEnd) return;
          setPersonaStore((prev) => {
            const target = prev.personas.find((p) => p.id === event.personaId);
            if (!target) return prev;
            const merged = mergeCallEndRecord(target.lastCallEnd, res.lastCallEnd!);
            if (!merged.changed) return prev;
            return updatePersonaInStore(prev, event.personaId, { lastCallEnd: merged.record });
          });
        })
        .catch(() => {});
    }
  };

  const runMemoryConsolidation = useCallback(
    async (
      personaId: string,
      options: {
        trigger: 'auto' | 'checkpoint' | 'manual';
        transcriptOverride?: MemoryTranscriptLine[];
        durationSeconds?: number;
        totalTurnCount?: number;
        startMessageId?: string | null;
        startedAt?: string | null;
        endReason?: CallEndReason | null;
        endDetail?: string | null;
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

      // Text-only spoken caption lines (never include imageThumbnail / imageDataUrl or cameo guest lines)
      const transcript: MemoryTranscriptLine[] =
        options.transcriptOverride ??
        extractSpokenCaptions(
          persona.captions.filter((entry) => !entry.cameoSpeaker),
          MAX_CONSOLIDATION_TRANSCRIPT_LINES
        );

      const totalChars = transcript.reduce((sum, line) => sum + line.text.trim().length, 0);
      if (transcript.length < 2 || totalChars < 10) {
        if (options.trigger === 'manual') {
          throw new Error('Need at least 2 conversation turns before consolidating memory.');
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
          ...(typeof options.totalTurnCount === 'number' && options.totalTurnCount > 0
            ? { totalTurnCount: options.totalTurnCount }
            : {}),
          ...(options.startMessageId ? { startMessageId: options.startMessageId } : {}),
          ...(options.startedAt ? { startedAt: options.startedAt } : {}),
          ...(options.endReason ? { endReason: options.endReason } : {}),
          ...(options.endDetail ? { endDetail: options.endDetail } : {}),
          skipCallSummary: options.trigger === 'checkpoint',
          trigger: options.trigger,
          customApiKey: customApiKey.trim() || undefined,
          ...(!isDbMode
            ? {
                existingGlobalMemory: currentMemState.global.content,
                existingPersonaMemory: currentBundle.memory.content,
                existingPersonaItems: resolveMemoryItems(
                  currentBundle.memory.items,
                  currentBundle.memory.content,
                  currentBundle.memory.updatedAt
                ),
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

          let nextLocalSnapshots = prevBundle.snapshots;
          if (!isDbMode) {
            const prevItems = resolveMemoryItems(
              prevBundle.memory.items,
              prevBundle.memory.content,
              prevBundle.memory.updatedAt
            );
            const nextItems = resolveMemoryItems(
              result.memory.items,
              result.memory.content,
              result.memory.updatedAt
            );
            const diff = diffMemoryItems(prevItems, nextItems, {
              compactedIds: result.compactedItemIds,
              source: 'consolidation',
            });
            if (diff.hasChanges) {
              const snapReason = resolveConsolidationSnapshotReason(options.trigger, diff);
              const snapId =
                typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                  ? crypto.randomUUID()
                  : `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
              const snap = createPersonaMemorySnapshot({
                id: snapId,
                personaId,
                reason: snapReason,
                prevContent: prevBundle.memory.content,
                prevItems,
                nextItems,
                compactedIds: result.compactedItemIds,
                source: 'consolidation',
              });
              if (snap) {
                nextLocalSnapshots = pruneMemorySnapshots(
                  [snap, ...(prevBundle.snapshots ?? [])],
                  MAX_MEMORY_SNAPSHOTS
                );
              }
            }
          }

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
                ...(prevBundle.todayArc ? { todayArc: prevBundle.todayArc } : {}),
                ...(nextLocalSnapshots ? { snapshots: nextLocalSnapshots } : {}),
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

  // Track latest active call duration without triggering re-renders so post-call recaps
  // never fall back to 1s after teardownCall() resets callDurationStore synchronously.
  isCallActiveRef.current = isCallActive;
  isDuplexModeRef.current = isDuplexMode;
  callStatusRef.current = status;
  useEffect(() => {
    if (!isCallActive) {
      midCallArcRefreshTrackerRef.current = {
        personaId: null,
        lastRefreshedCompressionId: 0,
        lastRefreshedVersionKey: '',
        lastRefreshedAtMs: null,
      };
    }
  }, [isCallActive]);
  useEffect(() => {
    return subscribeCallDuration(() => {
      if (!isCallActiveRef.current) return;
      const currentSec = getCallDurationSeconds();
      if (currentSec > 0) {
        lastActiveCallDurationSecRef.current = currentSec;
      }
    });
  }, []);

  const runTodayArcCheckpoint = useCallback(
    async (
      personaId: string,
      options: {
        trigger: TodayArcCheckpointTrigger;
        callStartedAtMs?: number | null;
        isMidCall?: boolean;
      }
    ): Promise<PersonaTodayArcState | null> => {
      if (todayArcInFlightIdsRef.current.has(personaId)) {
        return null;
      }

      const persona = personaStoreRef.current.personas.find((p) => p.id === personaId);
      if (!persona) return null;

      const currentBundle = getPersonaMemoryBundle(memoryStoreRef.current, personaId);
      const currentArc = currentBundle.todayArc ?? createEmptyTodayArcState(personaId);
      const unsummarized = countUnsummarizedTodayArcTurns(persona.captions, {
        lastSummarizedMessageId: currentArc.lastSummarizedMessageId,
        lastSummarizedCreatedAt: currentArc.lastSummarizedCreatedAt,
        callStartedAtMs: options.callStartedAtMs ?? null,
      });

      if (
        !shouldTriggerTodayArcCheckpoint({
          trigger: options.trigger,
          unsummarizedTurnCount: unsummarized.count,
          memoryEnabled: currentBundle.memory.memoryEnabled,
          todayArcEnabled: todayArcEnabledRef.current,
          isInFlight: false,
        })
      ) {
        return null;
      }

      const startResetGen = resetGenerationByPersonaRef.current.get(personaId) ?? 0;
      todayArcInFlightIdsRef.current.add(personaId);

      try {
        const isDbMode = Boolean(authEnabled && authUser && dbHydrated);
        if (isDbMode) {
          // Flush any newly finalized captions for this persona before querying Postgres
          const syncedMap = syncedMessageFingerprintsRef.current;
          const pendingTextChatKeys = pendingTextChatMsgKeysRef.current;
          const flushPromises: Array<Promise<unknown>> = [];
          for (const entry of persona.captions) {
            if (!entry.isFinal) continue;
            if (!entry.text.trim() && !entry.imageThumbnail) continue;
            const key = `${persona.id}::${entry.id}`;
            if (pendingTextChatKeys.has(key)) continue;
            const fingerprint = buildSyncedMessageFingerprint(entry);
            if (syncedMap.get(key) !== fingerprint) {
              syncedMap.set(key, fingerprint);
              flushPromises.push(saveDbMessage(persona.id, entry).catch(() => {}));
            }
          }
          if (flushPromises.length > 0) {
            await Promise.allSettled(flushPromises);
          }
        }

        const result = await checkpointPersonaTodayArc(personaId, {
          personaName: persona.name,
          trigger: options.trigger,
          isMidCall:
            options.isMidCall === true ||
            options.trigger === 'mid_call' ||
            options.trigger === 'compression',
          callStartedAt:
            typeof options.callStartedAtMs === 'number' && Number.isFinite(options.callStartedAtMs)
              ? new Date(options.callStartedAtMs).toISOString()
              : null,
          timeZone: resolveClientTimeZone(),
          customApiKey: customApiKey.trim() || undefined,
          ...(!isDbMode
            ? {
                memoryEnabled: currentBundle.memory.memoryEnabled,
                todayArcEnabled: todayArcEnabledRef.current,
                existingTodayArc: currentArc,
                transcript: unsummarized.turns,
              }
            : {}),
        });

        if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) !== startResetGen) {
          return null;
        }

        if (!result.skipped && result.todayArc) {
          const updatedArc = result.todayArc;
          setMemoryStore((prev) => {
            const prevBundle = getPersonaMemoryBundle(prev, personaId);
            return {
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [personaId]: {
                  ...prevBundle,
                  todayArc: updatedArc,
                },
              },
            };
          });
          if (result.newBeat) {
            logActiveActivityEvent(
              'memory',
              "Today's Arc beat saved",
              `${result.newBeat.turnCount} turns · ${result.newBeat.timeLabel}`
            );
            const isMidCallCheckpoint =
              options.isMidCall === true ||
              options.trigger === 'mid_call' ||
              options.trigger === 'compression';
            if (isMidCallCheckpoint && isCallActiveRef.current && callPersonaIdRef.current === personaId) {
              pushSessionContextEvent({
                kind: 'mid_call_arc_checkpoint',
                atMs: Date.now(),
                label: "Today's Arc checkpoint saved",
                detail: `${result.newBeat.turnCount} turns · Saved for next call / next refresh`,
              });
            }
          }
          return updatedArc;
        }
        return null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Vesper TodayArc] Background checkpoint skipped for ${persona.name}:`, msg);
        return null;
      } finally {
        todayArcInFlightIdsRef.current.delete(personaId);
      }
    },
    [authEnabled, authUser, customApiKey, dbHydrated, logActiveActivityEvent, pushSessionContextEvent]
  );

  // Live 1 ONLY: after 14k->8k compression, record the wipe event, optionally checkpoint >=15
  // new turns, and queue an idle-gated silent Today's Arc refresh when genuinely new beats exist.
  const handleLiveContextCompressed = useCallback(
    async (event: LiveContextCompressedEvent) => {
      const personaId = event.personaId;
      if (
        !isCallActiveRef.current ||
        isDuplexModeRef.current ||
        callPersonaIdRef.current !== personaId
      ) {
        return;
      }

      const beforeLabel =
        typeof event.droppedFromTokens === 'number' && event.droppedFromTokens > 0
          ? formatCompactTokenCount(event.droppedFromTokens)
          : '14k';
      const afterLabel = formatCompactTokenCount(event.nextTokens);
      pushSessionContextEvent({
        kind: 'compression_wipe',
        atMs: event.timestamp,
        label: `14k→8k wipe · ${beforeLabel} → ${afterLabel}`,
        detail: `Wipe #${event.compressionCount} · Start Call system prompt stays pinned`,
      });

      if (!todayArcEnabledRef.current || !todayArcMidCallRefreshEnabledRef.current) {
        return;
      }

      const initialBundle = getPersonaMemoryBundle(memoryStoreRef.current, personaId);
      if (!initialBundle.memory.memoryEnabled) {
        return;
      }

      // 1. Try an incremental compression checkpoint first if >= 15 unsummarized turns exist
      const activeCallStartMs =
        activeCallStartedAtMsRef.current ?? callStartSnapshotRef.current?.startedAtMs ?? null;
      let latestArc = initialBundle.todayArc ?? createEmptyTodayArcState(personaId);
      const checkpointedArc = await runTodayArcCheckpoint(personaId, {
        trigger: 'compression',
        callStartedAtMs: activeCallStartMs,
        isMidCall: true,
      });
      if (checkpointedArc) {
        latestArc = checkpointedArc;
      } else {
        latestArc =
          getPersonaMemoryBundle(memoryStoreRef.current, personaId).todayArc ?? latestArc;
      }

      // 2. Re-verify live call, Live 1 engine, persona match, and toggles AFTER async checkpoint
      if (
        !isCallActiveRef.current ||
        isDuplexModeRef.current ||
        callStatusRef.current !== 'connected' ||
        callPersonaIdRef.current !== personaId ||
        !todayArcEnabledRef.current ||
        !todayArcMidCallRefreshEnabledRef.current
      ) {
        return;
      }

      const freshBundle = getPersonaMemoryBundle(memoryStoreRef.current, personaId);
      if (!freshBundle.memory.memoryEnabled) {
        return;
      }

      const activeArc = resolveActiveTodayArc(latestArc, {
        now: new Date(),
        isInActiveCall: true,
        callStartedAtMs: activeCallStartMs,
      });
      const tracker =
        midCallArcRefreshTrackerRef.current.personaId === personaId
          ? midCallArcRefreshTrackerRef.current
          : {
              personaId,
              lastRefreshedCompressionId: 0,
              lastRefreshedVersionKey: '',
              lastRefreshedAtMs: null,
            };

      const decision = shouldTriggerMidCallArcRefresh({
        isLive1: !isDuplexModeRef.current,
        isConnected: callStatusRef.current === 'connected',
        memoryEnabled: freshBundle.memory.memoryEnabled,
        todayArcEnabled: todayArcEnabledRef.current,
        midCallRefreshEnabled: todayArcMidCallRefreshEnabledRef.current,
        beats: activeArc.beats,
        compressionEventId: event.compressionCount,
        lastRefreshedCompressionId: tracker.lastRefreshedCompressionId,
        lastRefreshedVersionKey: tracker.lastRefreshedVersionKey,
        lastRefreshedAtMs: tracker.lastRefreshedAtMs,
        nowMs: Date.now(),
      });

      if (!decision.shouldRefresh) {
        if (decision.reason === 'cooldown' || decision.reason === 'no_new_beats') {
          liveCall.recordArcRefreshSkip(decision.reason);
          pushSessionContextEvent({
            kind: 'mid_call_refresh_skipped',
            atMs: Date.now(),
            label:
              decision.reason === 'cooldown'
                ? 'Mid-call refresh skipped (cooldown)'
                : 'Mid-call refresh skipped (no new beats)',
            detail:
              decision.reason === 'cooldown'
                ? 'Within 90s refresh cooldown'
                : 'No new Today’s Arc beats since Start Call / last refresh',
          });
        }
        return;
      }

      const refreshText = buildSilentMidCallArcRefreshText(activeArc.beats);
      if (!refreshText) {
        return;
      }

      const beatWord = activeArc.beats.length === 1 ? 'beat' : 'beats';
      const queued = liveCall.queueSilentContextRefresh(refreshText, {
        targetPersonaId: personaId,
        beatsCount: activeArc.beats.length,
        estimatedTokens: decision.estimatedTokens,
        beatLines: formatTodayArcPromptLines(activeArc.beats),
        onSent: (sentAtMs) => {
          if (midCallArcRefreshTrackerRef.current.personaId === personaId) {
            midCallArcRefreshTrackerRef.current = {
              personaId,
              lastRefreshedCompressionId: event.compressionCount,
              lastRefreshedVersionKey: decision.versionKey,
              lastRefreshedAtMs: sentAtMs,
            };
          }
          pushSessionContextEvent({
            kind: 'mid_call_refresh_sent',
            atMs: sentAtMs,
            label: `Mid-call refresh sent · ${activeArc.beats.length} ${beatWord}`,
            detail: `~${decision.estimatedTokens}t silent clientContent (turnComplete: false)`,
          });
        },
        onExpired: () => {
          pushSessionContextEvent({
            kind: 'mid_call_refresh_deferred',
            atMs: Date.now(),
            label: 'Mid-call refresh deferred',
            detail: 'Call stayed busy for 45s window (expired_busy)',
          });
        },
        onCancelled: (cancelledAtMs) => {
          pushSessionContextEvent({
            kind: 'mid_call_refresh_cancelled',
            atMs: cancelledAtMs,
            label: 'Mid-call refresh cancelled',
            detail: 'Queued refresh dropped on session rollover',
          });
        },
      });
      if (queued) {
        pushSessionContextEvent({
          kind: 'mid_call_refresh_queued',
          atMs: Date.now(),
          label: `Mid-call refresh queued · ${activeArc.beats.length} ${beatWord}`,
          detail: `~${decision.estimatedTokens}t · waiting for 1.5s pause`,
        });
      }
    },
    [liveCall, pushSessionContextEvent, runTodayArcCheckpoint]
  );
  onLiveContextCompressedRef.current = (event) => {
    void handleLiveContextCompressed(event);
  };
  onLiveSessionConnectedRef.current = (event) => {
    if (callPersonaIdRef.current !== event.personaId) return;
    const tz = resolveClientTimeZone();
    const persona = personaStoreRef.current.personas.find((p) => p.id === event.personaId);
    const personaName = persona?.name ?? 'Assistant';
    const personaCaptions = persona?.captions ?? [];
    const refreshedClockLine = buildCurrentLocalDateTimeLine(event.atMs, tz);

    if (event.mode === 'reconnect') {
      if (event.resumed) {
        setActiveCallContextSnapshot((prev) => {
          if (!prev || prev.personaId !== event.personaId) return prev;
          const nextPrompt =
            refreshSystemInstructionLocalTime(prev.effectiveSystemInstruction, tz, event.atMs) ??
            prev.effectiveSystemInstruction;
          return {
            ...prev,
            timeAnchorLine: refreshedClockLine || prev.timeAnchorLine,
            effectiveSystemInstruction: nextPrompt,
            effectiveSystemPromptTokens: estimateTextTokens(nextPrompt),
          };
        });
        pushSessionContextEvent({
          kind: 'manual_reconnect',
          atMs: event.atMs,
          label: 'Manual reconnect (resumed via handle)',
          detail: 'Preserved upstream context · local clock refreshed',
        });
        return;
      }

      // Manual Reconnect (fresh session) re-runs buildSystemInstructionForPersona with latest Memory & Arc
      const currentMem = memoryStoreRef.current;
      const bundle = getPersonaMemoryBundle(currentMem, event.personaId);
      const now = new Date(event.atMs);
      const reconnectCallStartMs =
        activeCallStartedAtMsRef.current ?? callStartSnapshotRef.current?.startedAtMs ?? null;
      const activeArc = resolveActiveTodayArc(bundle.todayArc, {
        now,
        isInActiveCall: true,
        callStartedAtMs: reconnectCallStartMs,
      });
      const freshPreview = buildMemoryInjectionPreview({
        now,
        timeZone: tz,
        memoryEnabled: bundle.memory.memoryEnabled !== false,
        globalMemory: currentMem.global.content,
        aboutYouProfile: currentMem.global.profile,
        personaMemory: bundle.memory.content,
        useGlobalMemory: bundle.memory.useGlobalMemory,
        injectRecaps: bundle.memory.injectRecaps,
        todayArcEnabled: todayArcEnabledRef.current,
        todayArc: bundle.todayArc,
        isInActiveCall: true,
        callStartedAtMs: reconnectCallStartMs,
        recentSummaries: bundle.summaries,
      });
      const freshVersionKey =
        bundle.memory.memoryEnabled && todayArcEnabledRef.current
          ? computeTodayArcVersionKey(activeArc.beats)
          : '';
      const reconnectSeededLines = buildSeededLinesFromTranscript(
        event.seededTranscript,
        personaName,
        personaCaptions
      );
      const effectivePrompt =
        refreshSystemInstructionLocalTime(event.effectiveSystemInstruction, tz, event.atMs) ??
        event.effectiveSystemInstruction;
      setActiveCallContextSnapshot({
        personaId: event.personaId,
        engine: 'live',
        capturedAtMs: event.atMs,
        source: 'manual_reconnect',
        preview: freshPreview,
        todayArcVersionKey: freshVersionKey,
        seededTranscriptLines: event.seededLines,
        timeAnchorLine: refreshedClockLine,
        gapAnchorLine: '',
        lastMessageAtMs: null,
        seededLines: reconnectSeededLines,
        seededEstimatedTokens: estimateSeededChatTokens(reconnectSeededLines, 'reconnect'),
        seedGapKind: reconnectSeededLines.length > 0 ? 'recent' : 'none',
        effectiveSystemInstruction: effectivePrompt,
        effectiveSystemPromptTokens: estimateTextTokens(effectivePrompt),
        hasCameoContinuity: event.hasCameoContinuity,
      });
      if (midCallArcRefreshTrackerRef.current.personaId === event.personaId) {
        midCallArcRefreshTrackerRef.current = {
          ...midCallArcRefreshTrackerRef.current,
          lastRefreshedVersionKey: freshVersionKey,
        };
      }
      pushSessionContextEvent({
        kind: 'manual_reconnect',
        atMs: event.atMs,
        label: `Manual reconnect · ~${freshPreview.estimatedTokens}t memory`,
        detail: `${event.seededLines} seeded ${event.seededLines === 1 ? 'line' : 'lines'} · loaded latest Living Memory`,
      });
      return;
    }

    if (event.resumed) {
      setActiveCallContextSnapshot((prev) => {
        if (!prev || prev.personaId !== event.personaId) return prev;
        const nextPrompt =
          refreshSystemInstructionLocalTime(prev.effectiveSystemInstruction, tz, event.atMs) ??
          prev.effectiveSystemInstruction;
        return {
          ...prev,
          timeAnchorLine: refreshedClockLine || prev.timeAnchorLine,
          effectiveSystemInstruction: nextPrompt,
          effectiveSystemPromptTokens: estimateTextTokens(nextPrompt),
        };
      });
      pushSessionContextEvent({
        kind: 'seamless_resume',
        atMs: event.atMs,
        label: 'Seamless resume via handle',
        detail: 'Upstream context preserved · local clock refreshed',
      });
      return;
    }

    if (event.fallbackFresh) {
      const fallbackLines = buildSeededLinesFromTranscript(
        event.seededTranscript,
        personaName,
        personaCaptions
      );
      setActiveCallContextSnapshot((prev) => {
        if (!prev || prev.personaId !== event.personaId) return prev;
        const nextPrompt =
          refreshSystemInstructionLocalTime(prev.effectiveSystemInstruction, tz, event.atMs) ??
          prev.effectiveSystemInstruction;
        return {
          ...prev,
          seededTranscriptLines: event.seededLines,
          seededLines: fallbackLines,
          seededEstimatedTokens: estimateSeededChatTokens(fallbackLines, 'reconnect'),
          seedGapKind: fallbackLines.length > 0 ? 'recent' : 'none',
          timeAnchorLine: refreshedClockLine || prev.timeAnchorLine,
          effectiveSystemInstruction: nextPrompt,
          effectiveSystemPromptTokens: estimateTextTokens(nextPrompt),
        };
      });
      pushSessionContextEvent({
        kind: 'fallback_reseed',
        atMs: event.atMs,
        label: `Fallback re-seed · ${event.seededLines} ${event.seededLines === 1 ? 'line' : 'lines'}`,
        detail: 'Kept Start Call system prompt & memory (local clock refreshed)',
      });
      return;
    }

    // Initial Start Call connected (exact final system prompt incl. any DB cameo continuity + seeded count)
    const startEffectivePrompt =
      refreshSystemInstructionLocalTime(event.effectiveSystemInstruction, tz, event.atMs) ??
      event.effectiveSystemInstruction;
    let startMemTokens = 0;
    setActiveCallContextSnapshot((prev) => {
      if (!prev || prev.personaId !== event.personaId) return prev;
      startMemTokens = prev.preview.estimatedTokens;
      const nextSeededLines =
        event.seededLines === 0
          ? []
          : prev.seededLines.length === event.seededLines
            ? prev.seededLines
            : buildSeededLinesFromTranscript(event.seededTranscript, personaName, personaCaptions);
      return {
        ...prev,
        seededTranscriptLines: event.seededLines,
        seededLines: nextSeededLines,
        seededEstimatedTokens: estimateSeededChatTokens(nextSeededLines, 'resume_call'),
        timeAnchorLine: refreshedClockLine || prev.timeAnchorLine,
        effectiveSystemInstruction: startEffectivePrompt || prev.effectiveSystemInstruction,
        effectiveSystemPromptTokens: estimateTextTokens(
          startEffectivePrompt || prev.effectiveSystemInstruction
        ),
        hasCameoContinuity: event.hasCameoContinuity || prev.hasCameoContinuity,
      };
    });
    const currentMemBundle = getPersonaMemoryBundle(memoryStoreRef.current, event.personaId);
    const fallbackPreviewTok =
      startMemTokens ||
      buildMemoryInjectionPreview({
        now: new Date(event.atMs),
        timeZone: tz,
        memoryEnabled: currentMemBundle.memory.memoryEnabled !== false,
        globalMemory: memoryStoreRef.current.global.content,
        aboutYouProfile: memoryStoreRef.current.global.profile,
        personaMemory: currentMemBundle.memory.content,
        useGlobalMemory: currentMemBundle.memory.useGlobalMemory,
        injectRecaps: currentMemBundle.memory.injectRecaps,
        todayArcEnabled: todayArcEnabledRef.current,
        todayArc: currentMemBundle.todayArc,
        isInActiveCall: false,
        recentSummaries: currentMemBundle.summaries,
      }).estimatedTokens;
    pushSessionContextEvent({
      kind: 'start_call',
      atMs: event.atMs,
      label: `Start Call · ~${fallbackPreviewTok}t memory`,
      detail: `${event.seededLines} seeded ${event.seededLines === 1 ? 'line' : 'lines'}${
        event.hasCameoContinuity ? ' · +cameo continuity' : ''
      }`,
    });
  };

  onDuplexSessionConnectedRef.current = (event) => {
    if (callPersonaIdRef.current !== event.personaId) return;
    const tz = resolveClientTimeZone();
    const currentMem = memoryStoreRef.current;
    const bundle = getPersonaMemoryBundle(currentMem, event.personaId);
    const now = new Date(event.atMs);
    const persona = personaStoreRef.current.personas.find((p) => p.id === event.personaId);
    const lastMessageAt = persona ? getLatestSavedMessageTimestamp(persona.captions) : null;
    const timeAndGap = buildTimeAndGapContextSummary({
      now,
      timeZone: tz,
      lastMessageAt,
      includeGap: true,
    });

    if (event.isReconnect) {
      const reconnectCallStartMs =
        activeCallStartedAtMsRef.current ?? callStartSnapshotRef.current?.startedAtMs ?? null;
      const freshPreview = buildMemoryInjectionPreview({
        now,
        timeZone: tz,
        memoryEnabled: bundle.memory.memoryEnabled !== false,
        globalMemory: currentMem.global.content,
        aboutYouProfile: currentMem.global.profile,
        personaMemory: bundle.memory.content,
        useGlobalMemory: bundle.memory.useGlobalMemory,
        injectRecaps: bundle.memory.injectRecaps,
        todayArcEnabled: todayArcEnabledRef.current,
        todayArc: bundle.todayArc,
        isInActiveCall: true,
        callStartedAtMs: reconnectCallStartMs,
        recentSummaries: bundle.summaries,
      });
      setActiveCallContextSnapshot({
        personaId: event.personaId,
        engine: 'duplex',
        capturedAtMs: event.atMs,
        source: 'manual_reconnect',
        preview: freshPreview,
        todayArcVersionKey: '',
        seededTranscriptLines: 0,
        timeAnchorLine: timeAndGap.currentTimeLine,
        gapAnchorLine: timeAndGap.gapLine,
        lastMessageAtMs: timeAndGap.lastMessageAtMs,
        seededLines: [],
        seededEstimatedTokens: 0,
        seedGapKind: 'none',
        effectiveSystemInstruction: event.effectiveSystemInstruction,
        effectiveSystemPromptTokens: estimateTextTokens(event.effectiveSystemInstruction),
        hasCameoContinuity: false,
      });
      pushSessionContextEvent({
        kind: 'manual_reconnect',
        atMs: event.atMs,
        label: `Manual reconnect (Duplex 1) · ~${freshPreview.estimatedTokens}t memory`,
        detail: '0 seeded lines · loaded latest Living Memory',
      });
      return;
    }

    const startPreview = buildMemoryInjectionPreview({
      now,
      timeZone: tz,
      memoryEnabled: bundle.memory.memoryEnabled !== false,
      globalMemory: currentMem.global.content,
      aboutYouProfile: currentMem.global.profile,
      personaMemory: bundle.memory.content,
      useGlobalMemory: bundle.memory.useGlobalMemory,
      injectRecaps: bundle.memory.injectRecaps,
      todayArcEnabled: todayArcEnabledRef.current,
      todayArc: bundle.todayArc,
      isInActiveCall: false,
      recentSummaries: bundle.summaries,
    });
    setActiveCallContextSnapshot((prev) =>
      prev && prev.personaId === event.personaId
        ? {
            ...prev,
            timeAnchorLine: timeAndGap.currentTimeLine,
            gapAnchorLine: timeAndGap.gapLine,
            effectiveSystemInstruction: event.effectiveSystemInstruction || prev.effectiveSystemInstruction,
            effectiveSystemPromptTokens: estimateTextTokens(
              event.effectiveSystemInstruction || prev.effectiveSystemInstruction
            ),
          }
        : prev
    );
    pushSessionContextEvent({
      kind: 'start_call',
      atMs: event.atMs,
      label: `Start Call (Duplex 1) · ~${startPreview.estimatedTokens}t memory`,
      detail: '0 seeded lines (Duplex 1 uses system prompt & Living Memory only)',
    });
  };

  const schedulePostCallConsolidation = useCallback(
    (
      snapshot: NonNullable<typeof callStartSnapshotRef.current>
    ) => {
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

      const liveDurationSec = getCallDurationSeconds();
      const wallClockSec = Math.max(1, Math.round((Date.now() - snapshot.startedAtMs) / 1000));
      const elapsedSec = Math.max(
        1,
        liveDurationSec || lastActiveCallDurationSecRef.current || wallClockSec
      );
      const existingTimer = postCallConsolidationTimersRef.current.get(snapshot.personaId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }

      const timer = window.setTimeout(() => {
        if (postCallConsolidationTimersRef.current.get(snapshot.personaId) === timer) {
          postCallConsolidationTimersRef.current.delete(snapshot.personaId);
        }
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

        const callEntries = targetPersona.captions.filter(
          (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
            !snapshot.existingIds.has(entry.id) &&
            !isDividerEntry(entry) &&
            !entry.cameoSpeaker &&
            (entry.speaker === 'user' || entry.speaker === 'model') &&
            entry.text.trim().length > 0
        );
        const startMessageId = callEntries[0]?.id ?? null;
        const startedAt = new Date(snapshot.startedAtMs).toISOString();

        const newSpokenTurns: MemoryTranscriptLine[] = callEntries
          .map((entry) => ({
            speaker: entry.speaker,
            text: entry.text.trim(),
          }))
          .slice(-MAX_CONSOLIDATION_TRANSCRIPT_LINES);

        if (newSpokenTurns.length >= 2) {
          const lastEnded = lastEndedCallByPersonaRef.current.get(snapshot.personaId);
          const matchingEndMeta =
            lastEnded && lastEnded.endedAtMs >= snapshot.startedAtMs - 10_000 ? lastEnded : null;
          void runMemoryConsolidation(snapshot.personaId, {
            trigger: 'auto',
            transcriptOverride: newSpokenTurns,
            durationSeconds: elapsedSec,
            totalTurnCount: callEntries.length,
            startMessageId,
            startedAt,
            ...(matchingEndMeta
              ? { endReason: matchingEndMeta.reason, endDetail: matchingEndMeta.detail }
              : {}),
            mode: snapshot.mode,
          });
        }

        if (todayArcEnabledRef.current) {
          void runTodayArcCheckpoint(snapshot.personaId, {
            trigger: 'call_end',
            callStartedAtMs: snapshot.startedAtMs,
            isMidCall: false,
          });
        }
      }, 250);
      postCallConsolidationTimersRef.current.set(snapshot.personaId, timer);
    },
    [runMemoryConsolidation, runTodayArcCheckpoint]
  );

  // Track call start/end lifecycle strictly for callPersonaId: mid-call 20-turn checkpoints + post-call recap
  useEffect(() => {
    const MID_CALL_CHECKPOINT_TURNS = 20;

    if (isCallActive) {
      if (!callStartSnapshotRef.current) {
        callStartSnapshotRef.current = {
          personaId: resolvedCallPersona.id,
          mode: resolvedCallPersona.mode,
          startedAtMs: activeCallStartedAtMsRef.current ?? Date.now(),
          existingIds: new Set(resolvedCallPersona.captions.map((c) => c.id)),
          hadConnected: status === 'connected',
          lastCheckpointTurnCount: 0,
          resetGenerationAtStart:
            resetGenerationByPersonaRef.current.get(resolvedCallPersona.id) ?? 0,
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
          snapshot.personaId === resolvedCallPersona.id &&
          !snapshot.suppressedByReset &&
          currentResetGen === snapshot.resetGenerationAtStart &&
          !consolidatingIdsRef.current.has(snapshot.personaId)
        ) {
          const finalizedNewTurns: MemoryTranscriptLine[] = resolvedCallPersona.captions
            .filter(
              (entry): entry is CaptionEntry & { speaker: 'user' | 'model' } =>
                !snapshot.existingIds.has(entry.id) &&
                entry.isFinal &&
                !isDividerEntry(entry) &&
                !entry.cameoSpeaker &&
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
            const elapsedSec = Math.max(1, Math.round(getCallDurationSeconds()));
            void runMemoryConsolidation(snapshot.personaId, {
              trigger: 'checkpoint',
              transcriptOverride: finalizedNewTurns.slice(-MAX_CONSOLIDATION_TRANSCRIPT_LINES),
              durationSeconds: elapsedSec,
              mode: snapshot.mode,
            });
          }
        }

        // Incremental Today's Arc mid-call checkpoint (~55 unsummarized finalized turns)
        if (
          status === 'connected' &&
          snapshot.personaId === resolvedCallPersona.id &&
          !snapshot.suppressedByReset &&
          currentResetGen === snapshot.resetGenerationAtStart &&
          todayArcEnabledRef.current &&
          !todayArcInFlightIdsRef.current.has(snapshot.personaId)
        ) {
          const arcBundle = getPersonaMemoryBundle(memoryStoreRef.current, snapshot.personaId);
          const currentArc = arcBundle.todayArc ?? createEmptyTodayArcState(snapshot.personaId);
          const unsummarizedArc = countUnsummarizedTodayArcTurns(resolvedCallPersona.captions, {
            lastSummarizedMessageId: currentArc.lastSummarizedMessageId,
            lastSummarizedCreatedAt: currentArc.lastSummarizedCreatedAt,
            callStartedAtMs: snapshot.startedAtMs,
          });
          if (
            shouldTriggerTodayArcCheckpoint({
              trigger: 'mid_call',
              unsummarizedTurnCount: unsummarizedArc.count,
              memoryEnabled: arcBundle.memory.memoryEnabled,
              todayArcEnabled: todayArcEnabledRef.current,
              isInFlight: false,
            })
          ) {
            void runTodayArcCheckpoint(snapshot.personaId, {
              trigger: 'mid_call',
              callStartedAtMs: snapshot.startedAtMs,
              isMidCall: true,
            });
          }
        }
      }
      return;
    }

    const snapshot = callStartSnapshotRef.current;
    if (!snapshot) return;
    callStartSnapshotRef.current = null;
    schedulePostCallConsolidation(snapshot);
  }, [
    isCallActive,
    resolvedCallPersona.captions,
    resolvedCallPersona.id,
    resolvedCallPersona.mode,
    runMemoryConsolidation,
    runTodayArcCheckpoint,
    schedulePostCallConsolidation,
    status,
  ]);

  const handleConfirmSwitchCall = useCallback(
    async (targetPersona: Persona) => {
      if (isCallActive) {
        // 1. Cleanly tear down outgoing call (finalizes open captions synchronously)
        endCall();
        // 2. Flush outgoing usage session before callPersonaId switches
        flushEndUsageSession();
        // 3. Schedule outgoing persona's post-call memory recap independently
        const outgoingSnapshot = callStartSnapshotRef.current;
        callStartSnapshotRef.current = null;
        if (outgoingSnapshot) {
          schedulePostCallConsolidation(outgoingSnapshot);
        }
        callPersonaIdRef.current = null;
        setCallPersonaId(null);
        activeCallStartedAtMsRef.current = null;
        setActiveCallStartedAtMs(null);
      }

      // 4. Start new call for the target persona
      await startCallForPersona(targetPersona);
    },
    [
      endCall,
      flushEndUsageSession,
      isCallActive,
      schedulePostCallConsolidation,
      startCallForPersona,
    ]
  );

  const savePersonaMemoryForId = useCallback(
    async (
      personaId: string,
      patch: {
        content?: string;
        items?: MemoryItem[];
        memoryEnabled?: boolean;
        autoUpdate?: boolean;
        useGlobalMemory?: boolean;
        injectRecaps?: boolean;
      }
    ) => {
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
          const existingItems = resolveMemoryItems(
            prevBundle.memory.items,
            prevBundle.memory.content,
            prevBundle.memory.updatedAt
          );
          let nextItems = existingItems;
          let nextContent = prevBundle.memory.content;
          const hasContentMutation = Array.isArray(patch.items) || patch.content !== undefined;
          if (Array.isArray(patch.items)) {
            nextItems = sanitizeMemoryItems(patch.items, nowIso);
            nextContent = serializeMemoryItemsToContent(nextItems);
          } else if (patch.content !== undefined) {
            nextItems = reconcileMemoryItemsWithRawText(existingItems, patch.content, nowIso);
            nextContent = serializeMemoryItemsToContent(nextItems);
          }
          let nextLocalSnapshots = prevBundle.snapshots;
          if (hasContentMutation) {
            const snapId =
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? crypto.randomUUID()
                : `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const snap = createPersonaMemorySnapshot({
              id: snapId,
              personaId,
              reason: 'edit',
              prevContent: prevBundle.memory.content,
              prevItems: existingItems,
              nextItems,
              createdAt: nowIso,
              source: 'manual',
            });
            if (snap) {
              nextLocalSnapshots = pruneMemorySnapshots(
                [snap, ...(prevBundle.snapshots ?? [])],
                MAX_MEMORY_SNAPSHOTS
              );
            }
          }
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                ...prevBundle,
                ...(nextLocalSnapshots ? { snapshots: nextLocalSnapshots } : {}),
                memory: {
                  ...prevBundle.memory,
                  content: nextContent,
                  items: nextItems,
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
    [authEnabled, authUser, dbHydrated]
  );

  const handleSavePersonaMemory = useCallback(
    async (patch: {
      content?: string;
      items?: MemoryItem[];
      memoryEnabled?: boolean;
      autoUpdate?: boolean;
      useGlobalMemory?: boolean;
      injectRecaps?: boolean;
    }) => {
      await savePersonaMemoryForId(activePersona.id, patch);
    },
    [activePersona.id, savePersonaMemoryForId]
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

  const handleDeleteTodayArcBeat = useCallback(
    async (beatId: string) => {
      const personaId = activePersona.id;
      if (authEnabled && authUser && dbHydrated) {
        const res = await deleteDbTodayArcBeat(personaId, beatId);
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, personaId);
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                ...prevBundle,
                todayArc: res.todayArc,
              },
            },
          };
        });
        return;
      }

      setMemoryStore((prev) => {
        const prevBundle = getPersonaMemoryBundle(prev, personaId);
        const currentArc = prevBundle.todayArc ?? createEmptyTodayArcState(personaId);
        const nextBeats = currentArc.beats.filter((b) => b.id !== beatId);
        return {
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: {
              ...prevBundle,
              todayArc: {
                ...currentArc,
                beats: nextBeats,
                wakingDayStartedAt: nextBeats.length > 0 ? nextBeats[0].startedAt : null,
                updatedAt: new Date().toISOString(),
              },
            },
          },
        };
      });
    },
    [activePersona.id, authEnabled, authUser, dbHydrated]
  );

  const handleClearTodayArc = useCallback(async () => {
    const personaId = activePersona.id;
    if (authEnabled && authUser && dbHydrated) {
      const res = await clearDbTodayArc(personaId);
      setMemoryStore((prev) => {
        const prevBundle = getPersonaMemoryBundle(prev, personaId);
        return {
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: {
              ...prevBundle,
              todayArc: res.todayArc,
            },
          },
        };
      });
      return;
    }

    const nowIso = new Date().toISOString();
    setMemoryStore((prev) => {
      const prevBundle = getPersonaMemoryBundle(prev, personaId);
      return {
        ...prev,
        byPersona: {
          ...prev.byPersona,
          [personaId]: {
            ...prevBundle,
            todayArc: {
              personaId,
              beats: [],
              wakingDayStartedAt: null,
              lastActivityAt: null,
              lastSummarizedMessageId: null,
              lastSummarizedCreatedAt: nowIso,
              updatedAt: nowIso,
            },
          },
        },
      };
    });
  }, [activePersona.id, authEnabled, authUser, dbHydrated]);

  const handleRestorePersonaMemorySnapshot = useCallback(
    async (snapshotId: string) => {
      const personaId = activePersona.id;
      const personaName = activePersona.name;
      const isViewingActiveCall = Boolean(isCallActive && activeCallPersonaId === personaId);
      const isDbMode = Boolean(authEnabled && authUser && dbHydrated);

      const currentSnapshots = isDbMode
        ? (memoryHistoryByPersonaRef.current[personaId] ?? [])
        : (getPersonaMemoryBundle(memoryStoreRef.current, personaId).snapshots ?? []);
      const targetSnapshot = currentSnapshots.find((s) => s.id === snapshotId) ?? null;
      const reasonLabel = targetSnapshot ? getSnapshotReasonMeta(targetSnapshot.reason).label : null;

      if (isDbMode) {
        const res = await restoreDbPersonaMemorySnapshot(personaId, snapshotId);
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
        setMemoryHistoryByPersona((prev) => ({
          ...prev,
          [personaId]: Array.isArray(res.snapshots) ? res.snapshots : [],
        }));
      } else {
        if (!targetSnapshot) {
          throw new Error('Memory snapshot not found.');
        }
        const nowIso = new Date().toISOString();
        const backupId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, personaId);
          const plan = buildRestoreSnapshotPlan({
            personaId,
            currentContent: prevBundle.memory.content,
            currentItems: resolveMemoryItems(
              prevBundle.memory.items,
              prevBundle.memory.content,
              prevBundle.memory.updatedAt
            ),
            targetSnapshot,
            existingSnapshots: prevBundle.snapshots ?? [],
            backupSnapshotId: backupId,
            now: nowIso,
            maxSnapshots: MAX_MEMORY_SNAPSHOTS,
          });
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [personaId]: {
                ...prevBundle,
                memory: {
                  ...prevBundle.memory,
                  content: plan.restoredContent,
                  items: plan.restoredItems,
                  updatedAt: nowIso,
                },
                snapshots: plan.nextSnapshots,
              },
            },
          };
        });
      }

      logActiveActivityEvent(
        'memory',
        `Restored ${personaName}'s memory`,
        reasonLabel
          ? `Reverted ${reasonLabel} snapshot (previous state backed up in History)`
          : 'Previous state backed up in History'
      );

      showToast(
        isViewingActiveCall
          ? `Restored ${personaName}'s memory (current state backed up). Applies on your next call/reconnect or Text DM.`
          : `Restored ${personaName}'s memory (previous state backed up in History).`
      );
    },
    [
      activeCallPersonaId,
      activePersona.id,
      activePersona.name,
      authEnabled,
      authUser,
      dbHydrated,
      isCallActive,
      logActiveActivityEvent,
      showToast,
    ]
  );

  const handleAuthenticated = useCallback((user: AuthUser) => {
    setDbHydrationState('loading');
    setDbHydrationError(null);
    setAuthUser(user);
    setHasUsers(true);
  }, []);

  const handleRetryDbHydration = useCallback(() => {
    setDbHydrationError(null);
    setDbHydrationState('loading');
    setDbHydrationAttempt((attempt) => attempt + 1);
  }, []);

  const handleLogout = useCallback(async () => {
    if (shouldEndCallOnPersonaMutation(isCallActive, activeCallPersonaId, { type: 'logout' })) {
      endCall();
    }
    callPersonaIdRef.current = null;
    setCallPersonaId(null);
    activeCallStartedAtMsRef.current = null;
    setActiveCallStartedAtMs(null);
    flushEndUsageSession({ keepalive: true });
    try {
      await logoutAccount();
    } catch {
      // Clear local session state even if network call fails
    }
    setAuthUser(null);
    setLocalLlm({ ollamaAvailable: false, ollamaModel: null });
    setDbHydrationState('loading');
    setDbHydrationError(null);
    setMemoryDrawerOpen(false);
    setStatsOpen(false);
    closeGlobalSearch();
    setShortcutsLegendOpen(false);
    jumpRequestIdRef.current += 1;
    jumpAbortRef.current?.abort();
    jumpAbortRef.current = null;
    setIsLoadingJumpView(false);
    setHistoricalJumpView(null);
    setJumpHighlight(null);
    setPersonaStatsOpen(false);
    setPersonaStatsTargetId(null);
    loadingOlderIdsRef.current.clear();
    setLoadingOlderPersonaIds([]);
    setVisionTimelineOpen(false);
    setVisionHistoryByPersona({});
    setPinsDialogOpen(false);
    setPinnedMessagesByPersona({});
    setLoadingPinsPersonaId(null);
    pinningIdsRef.current.clear();
    setPinningMessageIds([]);
    setCachedAllTimeStats(null);
    setAdminOpen(false);
    setMemoryStore({
      global: { content: '', profile: createEmptyAboutYouProfile(), updatedAt: null },
      byPersona: {},
    });
    setMemoryHistoryByPersona({});
    setLoadingMemoryHistoryPersonaId(null);
    setCustomTemplates([]);
    setHasSavedServerApiKey(false);
    setSavedApiKeyPreview(null);
    setCustomApiKey('');
    setUserProfile({ ...DEFAULT_USER_PROFILE });
    setLegacyImportBanner(null);
    sendingTextChatIdsRef.current.clear();
    setSendingTextChatPersonaIds([]);
    setTextChatTypingTargetByRoom({});
    setStagedTextChatImageByPersona({});
    setStagedRecallByPersona({});
    pendingTextChatMsgKeysRef.current.clear();
    textDmTurnsSinceConsolidationRef.current.clear();
    setFailedDraftRestore(null);
  }, [activeCallPersonaId, endCall, flushEndUsageSession, isCallActive]);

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
    if (!dbHydrated) return;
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
  }, [dbHydrated, pushToast, showToast]);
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
      todayArcEnabled?: boolean;
      todayArcMidCallRefreshEnabled?: boolean;
      snowfallEnabled?: boolean;
      muteKeepaliveEnabled?: boolean;
      aiVolume?: number;
      userAvatarType?: UserAvatarType;
      userAvatarValue?: string | null;
      userAccentColor?: string | null;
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
        todayArcEnabled: patch.todayArcEnabled ?? todayArcEnabled,
        todayArcMidCallRefreshEnabled:
          patch.todayArcMidCallRefreshEnabled ?? todayArcMidCallRefreshEnabled,
        snowfallEnabled: patch.snowfallEnabled ?? snowfallEnabled,
        muteKeepaliveEnabled: patch.muteKeepaliveEnabled ?? muteKeepaliveEnabled,
        aiVolume: patch.aiVolume ?? aiVolume,
        userAvatarType: patch.userAvatarType ?? userProfile.avatarType,
        userAvatarValue:
          patch.userAvatarValue !== undefined ? patch.userAvatarValue : userProfile.avatarValue,
        userAccentColor:
          patch.userAccentColor !== undefined ? patch.userAccentColor : userProfile.accentColor,
      });

      if (authEnabled && authUser && dbHydrated) {
        const hasProfilePatch =
          patch.userAvatarType !== undefined ||
          patch.userAvatarValue !== undefined ||
          patch.userAccentColor !== undefined;
        const hasSyncedField =
          patch.liveModel !== undefined ||
          patch.googleSearchEnabled !== undefined ||
          patch.pushToTalkEnabled !== undefined ||
          patch.callChimesEnabled !== undefined ||
          patch.alwaysShowTelemetry !== undefined ||
          patch.todayArcEnabled !== undefined ||
          patch.todayArcMidCallRefreshEnabled !== undefined ||
          patch.aiVolume !== undefined ||
          hasProfilePatch ||
          (patch.customApiKey !== undefined && patch.customApiKey.trim().length > 0);
        if (hasSyncedField) {
          void saveDbSettings({
            settings: {
              liveModel: saved.liveModel,
              googleSearchEnabled: saved.googleSearchEnabled,
              pushToTalkEnabled: saved.pushToTalkEnabled,
              callChimesEnabled: saved.callChimesEnabled,
              alwaysShowTelemetry: saved.alwaysShowTelemetry,
              todayArcEnabled: saved.todayArcEnabled,
              todayArcMidCallRefreshEnabled: saved.todayArcMidCallRefreshEnabled,
              aiVolume: saved.aiVolume,
              ...(hasProfilePatch
                ? {
                    userAvatarType: saved.userAvatarType,
                    userAvatarValue: saved.userAvatarValue,
                    userAccentColor: saved.userAccentColor,
                  }
                : {}),
            },
            ...(patch.customApiKey && patch.customApiKey.trim().length > 0
              ? { customApiKey: patch.customApiKey.trim() }
              : {}),
          })
            .then((res) => {
              setHasSavedServerApiKey(res.hasSavedCustomApiKey);
              setSavedApiKeyPreview(res.apiKeyPreview);
              if (patch.customApiKey?.trim() && res.hasSavedCustomApiKey) {
                setCustomApiKey('');
              }
              if (hasProfilePatch && res.settings) {
                setUserProfile(
                  sanitizeUserProfileAppearance({
                    userAvatarType: res.settings.userAvatarType,
                    userAvatarValue: res.settings.userAvatarValue,
                    userAccentColor: res.settings.userAccentColor,
                  })
                );
              }
            })
            .catch((err) => {
              if (hasProfilePatch) {
                pushToast({
                  title: 'Could not save profile settings',
                  detail: err instanceof Error ? err.message : 'Try again in Settings.',
                  severity: 'error',
                });
              }
            });
        }
      }

      return saved;
    },
    [
      activePersona.systemInstruction,
      aiVolume,
      alwaysShowTelemetry,
      todayArcEnabled,
      todayArcMidCallRefreshEnabled,
      authEnabled,
      authUser,
      callChimesEnabled,
      customApiKey,
      dbHydrated,
      googleSearchEnabled,
      liveModel,
      micDeviceId,
      pushToTalkEnabled,
      snowfallEnabled,
      muteKeepaliveEnabled,
      userProfile,
      pushToast,
    ]
  );

  const handleToggleTodayArcEnabled = useCallback(
    (enabled: boolean) => {
      setTodayArcEnabled(enabled);
      todayArcEnabledRef.current = enabled;
      if (!enabled) {
        liveCall.cancelPendingSilentContextRefresh();
      }
      persistPrefs({ todayArcEnabled: enabled });
    },
    [liveCall, persistPrefs]
  );

  const handleToggleTodayArcMidCallRefresh = useCallback(
    (enabled: boolean) => {
      setTodayArcMidCallRefreshEnabled(enabled);
      todayArcMidCallRefreshEnabledRef.current = enabled;
      if (!enabled) {
        liveCall.cancelPendingSilentContextRefresh();
      }
      persistPrefs({ todayArcMidCallRefreshEnabled: enabled });
    },
    [liveCall, persistPrefs]
  );

  const exitHistoricalJumpView = useCallback(() => {
    jumpRequestIdRef.current += 1;
    jumpAbortRef.current?.abort();
    jumpAbortRef.current = null;
    setIsLoadingJumpView(false);
    setHistoricalJumpView(null);
  }, []);

  const switchViewedPersonaOnly = useCallback(
    (id: string) => {
      if (id === personaStoreRef.current.activePersonaId) return;
      // Discord-style persistent calls: switching the viewed persona never drops an active call
      setPersonaStore((prev) => ({
        ...prev,
        activePersonaId: id,
      }));
      if (authEnabled && authUser && dbHydrated) {
        void saveDbSettings({ settings: { activePersonaId: id } }).catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated]
  );

  const handleSelectPersona = useCallback(
    (id: string) => {
      if (
        shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
          type: 'persona_switch',
          nextPersonaId: id,
        })
      ) {
        exitHistoricalJumpView();
      } else if (id !== personaStoreRef.current.activePersonaId) {
        jumpRequestIdRef.current += 1;
        jumpAbortRef.current?.abort();
        jumpAbortRef.current = null;
        setIsLoadingJumpView(false);
      }
      switchViewedPersonaOnly(id);
    },
    [exitHistoricalJumpView, switchViewedPersonaOnly]
  );

  const handleJumpToMessage = useCallback(
    async (
      targetPersonaId: string,
      targetMessageId: string,
      options?: { source?: 'search' | 'pin' | 'call_journal' | 'date_anchor' }
    ) => {
      closeGlobalSearch();
      setPinsDialogOpen(false);

      const resolution = resolveJumpTargetMode({
        personas: personaStoreRef.current.personas,
        targetPersonaId,
        targetMessageId,
      });
      if (resolution.kind === 'missing_persona') {
        pushToast({
          title: 'Persona no longer exists',
          severity: 'warning',
        });
        return;
      }

      if (resolution.kind === 'loaded_in_memory') {
        // Fast path: message is already loaded in memory — switch persona (call-safe) & scroll
        exitHistoricalJumpView();
        switchViewedPersonaOnly(resolution.personaId);
        setJumpHighlight({
          personaId: resolution.personaId,
          messageId: resolution.messageId,
          seq: Date.now(),
        });
        return;
      }

      // Deep history path: fetch a 50-message non-destructive read-only slice around the anchor
      if (!authEnabled || !authUser || !dbHydrated) {
        if (options?.source === 'call_journal') {
          setMemoryStore((prev) => {
            const prevBundle = getPersonaMemoryBundle(prev, targetPersonaId);
            return {
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [targetPersonaId]: {
                  ...prevBundle,
                  summaries: prevBundle.summaries.map((s) =>
                    s.startMessageId === targetMessageId
                      ? { ...s, startMessageAvailable: false }
                      : s
                  ),
                },
              },
            };
          });
          pushToast({
            title: 'Opening message is no longer in chat history',
            severity: 'warning',
          });
          return;
        }
        pushToast({
          title: 'Message is outside local history',
          severity: 'warning',
        });
        return;
      }

      const reqId = jumpRequestIdRef.current + 1;
      jumpRequestIdRef.current = reqId;
      jumpAbortRef.current?.abort();
      const controller = new AbortController();
      jumpAbortRef.current = controller;

      const startResetGen = resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0;
      setIsLoadingJumpView(true);
      switchViewedPersonaOnly(targetPersonaId);

      try {
        const aroundRes = await fetchDbMessagesAround(targetPersonaId, targetMessageId, {
          before: 25,
          after: 25,
          signal: controller.signal,
        });
        if (controller.signal.aborted || reqId !== jumpRequestIdRef.current) {
          return;
        }
        if ((resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) !== startResetGen) {
          return;
        }

        // Store strictly in read-only historicalJumpView — NEVER mutates personaStore captions,
        // auto-sync fingerprints, active-call turn counts, or memory checkpoints.
        const nextJumpView = enterHistoricalJumpView(targetPersonaId, aroundRes);
        setHistoricalJumpView(nextJumpView);
        setJumpHighlight({
          personaId: targetPersonaId,
          messageId: aroundRes.anchorMessageId,
          seq: Date.now(),
        });
      } catch (err) {
        if (controller.signal.aborted || reqId !== jumpRequestIdRef.current) {
          return;
        }
        const errMsg = err instanceof Error ? err.message : 'Message may have been deleted.';
        if (options?.source === 'call_journal' && errMsg.toLowerCase().includes('not found')) {
          setMemoryStore((prev) => {
            const prevBundle = getPersonaMemoryBundle(prev, targetPersonaId);
            return {
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [targetPersonaId]: {
                  ...prevBundle,
                  summaries: prevBundle.summaries.map((s) =>
                    s.startMessageId === targetMessageId
                      ? { ...s, startMessageAvailable: false }
                      : s
                  ),
                },
              },
            };
          });
          pushToast({
            title: 'Opening message is no longer in chat history',
            severity: 'warning',
          });
          return;
        }
        pushToast({
          title: 'Could not jump to message',
          detail: errMsg,
          severity: 'error',
        });
      } finally {
        if (reqId === jumpRequestIdRef.current) {
          setIsLoadingJumpView(false);
        }
      }
    },
    [authEnabled, authUser, dbHydrated, exitHistoricalJumpView, pushToast, switchViewedPersonaOnly]
  );

  const handleJumpToDateAnchor = useCallback(
    async (
      targetPersonaId: string,
      anchor: { edge: 'oldest' } | { date: string }
    ): Promise<{ found: boolean; message?: string }> => {
      const requestSeq = dateAnchorSeqRef.current + 1;
      dateAnchorSeqRef.current = requestSeq;
      const isStillCurrent = () =>
        isCurrentDateAnchorRequest({
          expectedSeq: requestSeq,
          currentSeq: dateAnchorSeqRef.current,
          expectedPersonaId: targetPersonaId,
          currentPersonaId: personaStoreRef.current.activePersonaId,
        });

      const timeZone = resolveBrowserTimeZone();
      let messageId: string | null = null;

      try {
        if (authEnabled && authUser && dbHydrated) {
          const res =
            'edge' in anchor
              ? await fetchDbMessageDateAnchor(targetPersonaId, { edge: 'oldest' })
              : await fetchDbMessageDateAnchor(targetPersonaId, {
                  date: anchor.date,
                  timeZone,
                });
          messageId = res.messageId;
        } else {
          const target = personaStoreRef.current.personas.find((p) => p.id === targetPersonaId);
          messageId = target ? findLocalDateAnchorMessageId(target.captions, anchor) : null;
        }
      } catch (err) {
        if (!isStillCurrent()) {
          return { found: false };
        }
        const msg = err instanceof Error ? err.message : 'Could not resolve that date anchor.';
        pushToast({ title: msg, severity: 'error' });
        return { found: false, message: msg };
      }

      if (!isStillCurrent()) {
        return { found: false };
      }

      if (!messageId) {
        const msg =
          'edge' in anchor
            ? 'No messages in this room yet.'
            : `No messages on or after ${anchor.date}.`;
        pushToast({ title: msg, severity: 'warning' });
        return { found: false, message: msg };
      }

      await handleJumpToMessage(targetPersonaId, messageId, { source: 'date_anchor' });
      return { found: true };
    },
    [authEnabled, authUser, dbHydrated, handleJumpToMessage, pushToast]
  );

  const handleTogglePinMessage = useCallback(
    async (
      personaId: string,
      entry: CaptionEntry
    ): Promise<{ ok: boolean; pinned: boolean } | null> => {
      if (!isPinnableCaption(entry)) return null;
      const busyKey = `${personaId}::${entry.id}`;
      if (pinningIdsRef.current.has(busyKey)) return null;

      const currentPins = pinnedMessagesByPersonaRef.current[personaId] ?? [];
      const wasPinned = currentPins.some((item) => item.messageId === entry.id);
      const isDbMode = Boolean(authEnabled && authUser && dbHydrated);

      if (!isDbMode) {
        setPinnedMessagesByPersona((prev) => {
          const existing = prev[personaId] ?? [];
          const nextList = wasPinned
            ? removePinnedMessage(existing, entry.id)
            : (() => {
                const created = createPinnedMessageFromCaption(entry);
                return created ? upsertPinnedMessage(existing, created) : existing;
              })();
          return { ...prev, [personaId]: nextList };
        });
        return { ok: true, pinned: !wasPinned };
      }

      const prevPinsSnapshot = currentPins;
      const optimisticPin = wasPinned ? null : createPinnedMessageFromCaption(entry);
      setPinnedMessagesByPersona((prev) => {
        const existing = prev[personaId] ?? [];
        const nextList = wasPinned
          ? removePinnedMessage(existing, entry.id)
          : optimisticPin
            ? upsertPinnedMessage(existing, optimisticPin)
            : existing;
        return { ...prev, [personaId]: nextList };
      });

      pinningIdsRef.current.add(busyKey);
      setPinningMessageIds((prev) => (prev.includes(entry.id) ? prev : [...prev, entry.id]));
      const startResetGen = resetGenerationByPersonaRef.current.get(personaId) ?? 0;

      try {
        if (wasPinned) {
          await unpinDbMessage(personaId, entry.id);
        } else {
          let pinRes;
          try {
            pinRes = await pinDbMessage(personaId, entry.id);
          } catch (pinErr) {
            const msg = pinErr instanceof Error ? pinErr.message : '';
            if (msg.toLowerCase().includes('not found')) {
              // Ensure brand-new finalized caption is persisted before pinning
              await saveDbMessage(personaId, entry);
              syncedMessageFingerprintsRef.current.set(
                `${personaId}::${entry.id}`,
                buildSyncedMessageFingerprint(entry)
              );
              pinRes = await pinDbMessage(personaId, entry.id);
            } else {
              throw pinErr;
            }
          }
          if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) !== startResetGen) {
            return null;
          }
          if (pinRes?.pin) {
            setPinnedMessagesByPersona((prev) => ({
              ...prev,
              [personaId]: upsertPinnedMessage(prev[personaId] ?? [], pinRes.pin),
            }));
          }
        }
        return { ok: true, pinned: !wasPinned };
      } catch (err) {
        if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) === startResetGen) {
          setPinnedMessagesByPersona((prev) => ({
            ...prev,
            [personaId]: prevPinsSnapshot,
          }));
        }
        pushToast({
          title: wasPinned ? 'Could not unpin message' : 'Could not pin message',
          detail: err instanceof Error ? err.message : 'Please try again.',
          severity: 'error',
        });
        return { ok: false, pinned: wasPinned };
      } finally {
        pinningIdsRef.current.delete(busyKey);
        setPinningMessageIds((prev) => prev.filter((id) => id !== entry.id));
      }
    },
    [authEnabled, authUser, dbHydrated, pushToast]
  );

  const latestCallPinnableCaption = useMemo(
    () => (isCallActive ? findLatestPinnableModelCaption(resolvedCallPersona.captions) : null),
    [isCallActive, resolvedCallPersona.captions]
  );

  const isLatestCallCaptionPinned = useMemo(() => {
    if (!latestCallPinnableCaption) return false;
    return (pinnedMessagesByPersona[resolvedCallPersona.id] ?? []).some(
      (item) => item.messageId === latestCallPinnableCaption.id
    );
  }, [latestCallPinnableCaption, pinnedMessagesByPersona, resolvedCallPersona.id]);

  const isPinningLatestCallCaption = Boolean(
    latestCallPinnableCaption && pinningMessageIds.includes(latestCallPinnableCaption.id)
  );

  const handlePinLatestCallCaption = useCallback(async () => {
    if (!isCallActive) return;
    const targetPersonaId = resolvedCallPersona.id;
    const targetCaption = findLatestPinnableModelCaption(resolvedCallPersona.captions);
    if (!targetCaption) {
      showToast('No finalized reply to pin yet.');
      return;
    }
    const result = await handleTogglePinMessage(targetPersonaId, targetCaption);
    if (!result?.ok) return;
    if (result.pinned) {
      showToast(`Pinned: "${formatPinToastPreview(targetCaption)}"`);
    } else {
      showToast('Unpinned latest reply.');
    }
  }, [
    handleTogglePinMessage,
    isCallActive,
    resolvedCallPersona.captions,
    resolvedCallPersona.id,
    showToast,
  ]);

  const handleUnpinMessage = useCallback(
    async (personaId: string, messageId: string) => {
      const busyKey = `${personaId}::${messageId}`;
      if (pinningIdsRef.current.has(busyKey)) return;

      const prevPinsSnapshot = pinnedMessagesByPersonaRef.current[personaId] ?? [];
      setPinnedMessagesByPersona((prev) => ({
        ...prev,
        [personaId]: removePinnedMessage(prev[personaId] ?? [], messageId),
      }));

      const isDbMode = Boolean(authEnabled && authUser && dbHydrated);
      if (!isDbMode) return;

      pinningIdsRef.current.add(busyKey);
      setPinningMessageIds((prev) => (prev.includes(messageId) ? prev : [...prev, messageId]));
      const startResetGen = resetGenerationByPersonaRef.current.get(personaId) ?? 0;

      try {
        await unpinDbMessage(personaId, messageId);
      } catch (err) {
        if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) === startResetGen) {
          setPinnedMessagesByPersona((prev) => ({
            ...prev,
            [personaId]: prevPinsSnapshot,
          }));
        }
        pushToast({
          title: 'Could not unpin message',
          detail: err instanceof Error ? err.message : 'Please try again.',
          severity: 'error',
        });
      } finally {
        pinningIdsRef.current.delete(busyKey);
        setPinningMessageIds((prev) => prev.filter((id) => id !== messageId));
      }
    },
    [authEnabled, authUser, dbHydrated, pushToast]
  );

  const applyPersonaEditLocally = useCallback(
    (
      editingId: string,
      normalizedDraft: PersonaDraftInput,
      dbResponse?: Awaited<ReturnType<typeof updateDbPersona>> | null
    ) => {
      const prevPersona = personaStoreRef.current.personas.find((p) => p.id === editingId) ?? null;
      const trimmedNextName = normalizedDraft.name.trim();
      const renamedFrom =
        prevPersona && trimmedNextName && prevPersona.name !== trimmedNextName
          ? prevPersona.name
          : null;
      const modeChanged =
        Boolean(prevPersona) &&
        normalizedDraft.mode !== undefined &&
        normalizedDraft.mode !== prevPersona?.mode;
      const instructionChanged =
        Boolean(prevPersona) &&
        normalizedDraft.systemInstruction !== prevPersona?.systemInstruction;
      const thinkingLevelChanged =
        Boolean(prevPersona) &&
        normalizePersonaThinkingLevel(normalizedDraft.thinkingLevel) !==
          normalizePersonaThinkingLevel(prevPersona?.thinkingLevel);
      const isEditingActiveLiveCall =
        isCallActive && activeCallPersonaId === editingId && !isDuplexMode && !modeChanged;

      // Cancel any pending debounced dock FX write so it can't overwrite this explicit modal save.
      cancelPendingVoiceFxSave(editingId);
      setLiveVoiceFxPreview((prev) => (prev && prev.personaId === editingId ? null : prev));
      if (
        shouldEndCallOnPersonaMutation(isCallActive, activeCallPersonaId, {
          type: 'edit_persona_mode',
          targetPersonaId: editingId,
          modeChanged,
        })
      ) {
        endCall();
      }
      if (isCallActive && activeCallPersonaId === editingId && !modeChanged) {
        const nextFx = resolveVoiceFx(normalizedDraft.voiceFx);
        if (isDuplexMode) {
          duplexCall.setVoiceFxImmediate(nextFx);
        } else {
          liveCall.setVoiceFxImmediate(nextFx);
        }
      }
      setPersonaStore((prev) =>
        updatePersonaInStore(
          prev,
          editingId,
          thinkingLevelChanged
            ? {
                ...normalizedDraft,
                resumptionHandle: null,
                ...(dbResponse?.createdAt && prevPersona && !prevPersona.createdAt
                  ? { createdAt: dbResponse.createdAt }
                  : {}),
              }
            : {
                ...normalizedDraft,
                ...(dbResponse?.createdAt && prevPersona && !prevPersona.createdAt
                  ? { createdAt: dbResponse.createdAt }
                  : {}),
              }
        )
      );
      if (isEditingActiveLiveCall && thinkingLevelChanged) {
        showToast('Thinking level saved — end & restart the call to apply.');
      }

      if (dbResponse?.memoryUpdated && (dbResponse.memory || dbResponse.summaries)) {
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, editingId);
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [editingId]: {
                memory: dbResponse.memory
                  ? { ...prevBundle.memory, ...dbResponse.memory }
                  : prevBundle.memory,
                summaries: dbResponse.summaries ?? prevBundle.summaries,
              },
            },
          };
        });
      } else if (renamedFrom) {
        // Optimistically rewrite standalone references to the old name in local memory/recaps
        setMemoryStore((prev) => {
          const prevBundle = getPersonaMemoryBundle(prev, editingId);
          const existingItems = resolveMemoryItems(
            prevBundle.memory.items,
            prevBundle.memory.content,
            prevBundle.memory.updatedAt
          );
          const rewrittenItems = rewritePersonaNameInMemoryItems(
            existingItems,
            renamedFrom,
            trimmedNextName
          );
          const nextMemContent =
            existingItems.length > 0
              ? rewrittenItems.content
              : rewritePersonaNameInMemoryText(
                  prevBundle.memory.content,
                  renamedFrom,
                  trimmedNextName
                );
          const nextSummaries = prevBundle.summaries.map((s) => ({
            ...s,
            summary: rewritePersonaNameInMemoryText(s.summary, renamedFrom, trimmedNextName),
          }));
          const changed =
            rewrittenItems.changed ||
            nextMemContent !== prevBundle.memory.content ||
            nextSummaries.some((s, idx) => s.summary !== prevBundle.summaries[idx]?.summary);
          if (!changed) return prev;
          return {
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [editingId]: {
                memory: {
                  ...prevBundle.memory,
                  content: nextMemContent,
                  items: rewrittenItems.items,
                },
                summaries: nextSummaries,
              },
            },
          };
        });
      }

      if (
        shouldSyncLiveInstructionOnEdit({
          isCallActive,
          callPersonaId: activeCallPersonaId,
          editedPersonaId: editingId,
          modeChanged,
          instructionChanged,
          renamed: Boolean(renamedFrom),
        })
      ) {
        const latestBundle = getPersonaMemoryBundle(memoryStoreRef.current, editingId);
        syncLiveSystemInstruction(
          composeSystemInstructionWithMemory({
            baseInstruction: normalizedDraft.systemInstruction,
            personaName: trimmedNextName || prevPersona?.name,
            now: new Date(),
            timeZone: resolveClientTimeZone(),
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
    },
    [
      activeCallPersonaId,
      cancelPendingVoiceFxSave,
      duplexCall,
      endCall,
      isCallActive,
      isDuplexMode,
      liveCall,
      showToast,
      syncLiveSystemInstruction,
    ]
  );

  const handleSavePersonaModal = useCallback(
    (draft: PersonaDraftInput, editingId: string | null) => {
      if (editingId) {
        const prevPersona = personaStoreRef.current.personas.find((p) => p.id === editingId) ?? null;
        const voiceFxPatch = serializePersonaVoiceFxPatch(draft.voiceFx);
        const normalizedDraft: PersonaDraftInput = {
          ...draft,
          ...serializePersonaThinkingLevelPatch(draft.thinkingLevel),
          ...voiceFxPatch,
        };

        // Locked persona protection: require account password when saving changes to
        // protected identity/prompt fields (lock-safe fields like groupName, sidebarNote,
        // voiceFx, thinkingLevel save immediately with zero password prompt).
        if (
          prevPersona?.isLocked &&
          authEnabled &&
          authUser &&
          dbHydrated &&
          hasProtectedLockedPersonaFieldChange(prevPersona, normalizedDraft)
        ) {
          setPasswordConfirmState({
            open: true,
            action: 'edit_persona',
            personaId: prevPersona.id,
            personaName: prevPersona.name,
            messageCount: 0,
            pendingEditDraft: normalizedDraft,
            error: null,
            isSubmitting: false,
          });
          return;
        }

        applyPersonaEditLocally(editingId, normalizedDraft);

        if (authEnabled && authUser && dbHydrated) {
          void updateDbPersona(editingId, normalizedDraft)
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
      } else {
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
    [applyPersonaEditLocally, authEnabled, authUser, dbHydrated]
  );

  const handleRequestClonePersona = useCallback((persona: Persona) => {
    const latest =
      personaStoreRef.current.personas.find((p) => p.id === persona.id) ?? persona;
    setPersonaModalState({ open: false, editing: null });
    setCloneTargetPersona(latest);
  }, []);

  const performLocalPersonaDeletion = useCallback(
    (id: string) => {
      if (
        shouldEndCallOnPersonaMutation(isCallActive, activeCallPersonaId, {
          type: 'delete_persona',
          targetPersonaId: id,
        })
      ) {
        endCall();
      }
      const current = personaStoreRef.current;
      const next = deletePersonaInStore(current, id);
      const deleted = next !== current;
      setPersonaStore(next);
      if (deleted) {
        if (
          shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
            type: 'delete_persona',
            personaId: id,
          })
        ) {
          exitHistoricalJumpView();
          setJumpHighlight(null);
        }
        textDmTurnsSinceConsolidationRef.current.delete(id);
        notifyClearComposerDraft(id);
        setVisionHistoryByPersona((prev) => clearVisionHistoryForPersona(prev, id));
        setStagedTextChatImageByPersona((prev) => {
          if (!(id in prev)) return prev;
          const nextMap = { ...prev };
          delete nextMap[id];
          return nextMap;
        });
        setStagedRecallByPersona((prev) => {
          if (!(id in prev)) return prev;
          const nextMap = { ...prev };
          delete nextMap[id];
          return nextMap;
        });
        setMemoryStore((prev) => {
          if (!(id in prev.byPersona)) return prev;
          const nextByPersona = { ...prev.byPersona };
          delete nextByPersona[id];
          return { ...prev, byPersona: nextByPersona };
        });
        setPinnedMessagesByPersona((prev) => {
          if (!(id in prev)) return prev;
          const nextMap = { ...prev };
          delete nextMap[id];
          return nextMap;
        });
        setMemoryHistoryByPersona((prev) => {
          if (!(id in prev)) return prev;
          const nextMap = { ...prev };
          delete nextMap[id];
          return nextMap;
        });
      }
      return { deleted, nextActivePersonaId: next.activePersonaId };
    },
    [activeCallPersonaId, endCall, exitHistoricalJumpView, isCallActive]
  );

  const openPasswordConfirmForPersona = useCallback(
    (
      action: 'delete_persona' | 'clear_chat' | 'full_reset' | 'unlock_persona',
      persona: Persona
    ) => {
      const msgCount =
        typeof persona.totalMessageCount === 'number' && Number.isFinite(persona.totalMessageCount)
          ? Math.max(persona.totalMessageCount, countNonDividerCaptions(persona.captions))
          : countNonDividerCaptions(persona.captions);
      setPasswordConfirmState({
        open: true,
        action,
        personaId: persona.id,
        personaName: persona.name,
        messageCount: msgCount,
        error: null,
        isSubmitting: false,
      });
    },
    []
  );

  const handleDeletePersona = useCallback(
    (id: string) => {
      const target = personaStoreRef.current.personas.find((p) => p.id === id);
      if (target?.isLocked) {
        openPasswordConfirmForPersona('delete_persona', target);
        return;
      }
      const { deleted, nextActivePersonaId } = performLocalPersonaDeletion(id);
      if (deleted && authEnabled && authUser && dbHydrated) {
        void deleteDbPersona(id).catch(() => {});
        void saveDbSettings({ settings: { activePersonaId: nextActivePersonaId } }).catch(() => {});
      }
    },
    [authEnabled, authUser, dbHydrated, openPasswordConfirmForPersona, performLocalPersonaDeletion]
  );

  const handleToggleLockPersona = useCallback(
    (persona: Persona, nextLocked: boolean) => {
      if (nextLocked) {
        // Locking is 1-click — no password required
        setPersonaStore((prev) => updatePersonaInStore(prev, persona.id, { isLocked: true }));
        setPersonaModalState((prev) =>
          prev.editing && prev.editing.id === persona.id
            ? { ...prev, editing: { ...prev.editing, isLocked: true } }
            : prev
        );
        if (authEnabled && authUser && dbHydrated) {
          void updateDbPersona(persona.id, { isLocked: true }).catch(() => {});
        }
        showToast(`Locked ${persona.name} — password required to delete, clear, or reset.`);
        return;
      }
      openPasswordConfirmForPersona('unlock_persona', persona);
    },
    [authEnabled, authUser, dbHydrated, openPasswordConfirmForPersona, showToast]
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

  const handleSetPersonaGroup = useCallback(
    (id: string, groupName: string | null) => {
      const target = personaStoreRef.current.personas.find((p) => p.id === id);
      if (!target) return;
      // Only send groupName so isLocked is never touched or accidentally unset.
      setPersonaStore((prev) => updatePersonaInStore(prev, id, { groupName }));
      setPersonaModalState((prev) =>
        prev.editing && prev.editing.id === id
          ? { ...prev, editing: { ...prev.editing, groupName: groupName ?? undefined } }
          : prev
      );
      if (authEnabled && authUser && dbHydrated) {
        void updateDbPersona(id, { groupName }).catch(() => {});
      }
      showToast(
        groupName
          ? `Moved ${target.name} to "${groupName}".`
          : `Removed ${target.name} from group.`
      );
    },
    [authEnabled, authUser, dbHydrated, showToast]
  );

  const handleBatchUpdatePersonaGroups = useCallback(
    (updates: PersonaGroupUpdate[], summaryLabel?: string) => {
      if (updates.length === 0) return;
      const updateMap = new Map(updates.map((u) => [u.id, u.groupName]));
      // Batch update only groupName so isLocked is strictly preserved on every persona.
      setPersonaStore((prev) => applyGroupUpdatesToStore(prev, updates));
      setPersonaModalState((prev) => {
        if (!prev.editing || !updateMap.has(prev.editing.id)) return prev;
        const nextGroup = updateMap.get(prev.editing.id) ?? undefined;
        return { ...prev, editing: { ...prev.editing, groupName: nextGroup } };
      });
      if (authEnabled && authUser && dbHydrated) {
        for (const update of updates) {
          void updateDbPersona(update.id, { groupName: update.groupName }).catch(() => {});
        }
      }
      showToast(
        summaryLabel ??
          `Updated group for ${updates.length} ${updates.length === 1 ? 'persona' : 'personas'}.`
      );
    },
    [authEnabled, authUser, dbHydrated, showToast]
  );

  const handleQuickSwitchMode = useCallback(
    (nextMode: PersonaMode) => {
      if (
        !shouldAllowQuickModeSwitch({
          isCallActive,
          callPersonaId: activeCallPersonaId,
          viewedPersonaId: activePersona.id,
          currentMode: activePersona.mode,
          nextMode,
        })
      ) {
        return;
      }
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
    [
      activeCallPersonaId,
      activePersona.createdAt,
      activePersona.id,
      activePersona.mode,
      authEnabled,
      authUser,
      dbHydrated,
      isCallActive,
    ]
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

  const handleExportPersonaMarkdown = useCallback(
    async (persona: Persona): Promise<void> => {
      const target =
        personaStoreRef.current.personas.find((p) => p.id === persona.id) ?? persona;
      const timeZone = resolveClientTimeZone();
      try {
        let markdown: string;
        let filename: string;
        if (authEnabled && authUser && dbHydrated) {
          const exported = await exportDbPersonaMarkdown(target.id, {
            personaName: target.name,
            timeZone,
            includeGlobal: false,
          });
          markdown = exported.markdown;
          filename = exported.filename;
        } else {
          const now = new Date();
          const memBundle = getPersonaMemoryBundle(memoryStoreRef.current, target.id);
          const localPins = pruneOrphanedLocalPins(
            pinnedMessagesByPersonaRef.current[target.id] ?? [],
            target.captions
          );
          markdown = formatPersonaMarkdownExport({
            persona: {
              id: target.id,
              name: target.name,
              voiceName: target.voiceName,
              mode: target.mode,
              systemInstruction: target.systemInstruction,
              groupName: target.groupName ?? null,
              sidebarNote: target.sidebarNote ?? null,
              thinkingLevel: target.thinkingLevel ?? null,
              voiceFx: target.voiceFx ?? null,
            },
            exportedAt: now,
            timeZone,
            totalMessageCount: countNonDividerCaptions(target.captions),
            includeGlobalMemory: false,
            personaMemory: {
              content: memBundle.memory.content,
              items: memBundle.memory.items,
              updatedAt: memBundle.memory.updatedAt,
            },
            todayArc: memBundle.todayArc ?? null,
            isInActiveCall: Boolean(isCallActive && activeCallPersonaId === target.id),
            callStartedAtMs:
              isCallActive && activeCallPersonaId === target.id ? activeCallStartedAtMs : null,
            pinnedMessages: localPins,
            callSummaries: memBundle.summaries,
            messages: target.captions,
          });
          filename = sanitizeMarkdownExportFilename(target.name, now, timeZone);
        }

        const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);

        showToast(`Exported ${target.name} to ${filename}`);
      } catch (err) {
        pushToast({
          title: `Could not export ${target.name}`,
          detail: err instanceof Error ? err.message : 'Please try again.',
          severity: 'error',
        });
      }
    },
    [
      activeCallPersonaId,
      activeCallStartedAtMs,
      authEnabled,
      authUser,
      dbHydrated,
      isCallActive,
      pushToast,
      showToast,
    ]
  );

  const handleClonePersona = useCallback(
    async (
      sourcePersona: Persona,
      options: { name?: string; copyMemory: boolean }
    ): Promise<void> => {
      const currentStore = personaStoreRef.current;
      const source =
        currentStore.personas.find((p) => p.id === sourcePersona.id) ?? sourcePersona;
      const existingNames = currentStore.personas.map((p) => p.name);
      const requestedName =
        typeof options.name === 'string' ? options.name.trim().replace(/\s+/g, ' ') : '';
      const resolvedCloneName =
        requestedName || buildUniqueCloneName(source.name, existingNames);
      const isDbMode = Boolean(authEnabled && authUser && dbHydrated);

      let clonedPersona: Persona;
      let memoryCopied = false;

      if (isDbMode) {
        const res = await cloneDbPersona(source.id, {
          name: resolvedCloneName,
          copyMemory: options.copyMemory,
        });
        clonedPersona = {
          ...res.persona,
          captions: [],
          totalMessageCount: 0,
          hasOlderMessages: false,
          resumptionHandle: null,
        };
        memoryCopied = Boolean(res.memoryCopied);

        if (memoryCopied) {
          try {
            const bundle = await fetchDbPersonaMemory(clonedPersona.id);
            setMemoryStore((prev) => ({
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [clonedPersona.id]: bundle,
              },
            }));
          } catch {
            // Active-persona memory effect will hydrate on switch
          }
        } else {
          setMemoryStore((prev) => ({
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [clonedPersona.id]: {
                memory: createDefaultPersonaMemory(clonedPersona.id),
                summaries: [],
                todayArc: createEmptyTodayArcState(clonedPersona.id),
              },
            },
          }));
        }

        void saveDbSettings({ settings: { activePersonaId: clonedPersona.id } }).catch(() => {});
      } else {
        clonedPersona = buildClonedPersona(source, {
          name: resolvedCloneName,
          existingNames,
        });

        if (options.copyMemory) {
          const sourceBundle = getPersonaMemoryBundle(memoryStoreRef.current, source.id);
          const sourceItems = resolveMemoryItems(
            sourceBundle.memory.items,
            sourceBundle.memory.content,
            sourceBundle.memory.updatedAt
          );
          const copiedContent =
            sourceItems.length > 0
              ? serializeMemoryItemsToContent(sourceItems)
              : sourceBundle.memory.content;
          const hasSourceMemoryToCopy =
            copiedContent.trim().length > 0 ||
            sourceItems.length > 0 ||
            !sourceBundle.memory.memoryEnabled ||
            !sourceBundle.memory.autoUpdate ||
            !sourceBundle.memory.useGlobalMemory ||
            sourceBundle.memory.injectRecaps;
          memoryCopied = hasSourceMemoryToCopy;
          const nowIso = new Date().toISOString();

          setMemoryStore((prev) => ({
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [clonedPersona.id]: {
                memory: {
                  personaId: clonedPersona.id,
                  content: copiedContent,
                  items: sourceItems.map((item) => ({ ...item })),
                  memoryEnabled: sourceBundle.memory.memoryEnabled,
                  autoUpdate: sourceBundle.memory.autoUpdate,
                  useGlobalMemory: sourceBundle.memory.useGlobalMemory,
                  injectRecaps: sourceBundle.memory.injectRecaps,
                  updatedAt: hasSourceMemoryToCopy ? nowIso : null,
                },
                summaries: [],
                snapshots: [],
                todayArc: createEmptyTodayArcState(clonedPersona.id),
              },
            },
          }));
        } else {
          setMemoryStore((prev) => ({
            ...prev,
            byPersona: {
              ...prev.byPersona,
              [clonedPersona.id]: {
                memory: createDefaultPersonaMemory(clonedPersona.id),
                summaries: [],
                snapshots: [],
                todayArc: createEmptyTodayArcState(clonedPersona.id),
              },
            },
          }));
        }
      }

      if (
        shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
          type: 'persona_switch',
          nextPersonaId: clonedPersona.id,
        })
      ) {
        exitHistoricalJumpView();
        setJumpHighlight(null);
      }

      setPinnedMessagesByPersona((prev) => ({
        ...prev,
        [clonedPersona.id]: [],
      }));

      // Insert clone and switch viewed activePersonaId without disrupting any active voice call
      setPersonaStore((prev) => insertClonedPersonaInStore(prev, clonedPersona, source.id));
      setPersonaModalState({ open: false, editing: null });
      setCloneTargetPersona(null);

      showToast(
        memoryCopied
          ? `Cloned "${source.name}" as "${clonedPersona.name}" (Config + Living Memory, fresh chat).`
          : `Cloned "${source.name}" as "${clonedPersona.name}" (Config Only, fresh chat).`
      );
    },
    [authEnabled, authUser, dbHydrated, exitHistoricalJumpView, showToast]
  );

  const openCustomizeActivePersona = useCallback(() => {
    setPersonaModalState({ open: true, editing: activePersona, initialTab: 'custom' });
  }, [activePersona]);

  const suppressConsolidationAndEndCallForReset = useCallback(
    (personaId: string): number => {
      const nextResetGen = (resetGenerationByPersonaRef.current.get(personaId) ?? 0) + 1;
      resetGenerationByPersonaRef.current.set(personaId, nextResetGen);
      const pendingTimer = postCallConsolidationTimersRef.current.get(personaId);
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        postCallConsolidationTimersRef.current.delete(personaId);
      }
      if (callStartSnapshotRef.current && callStartSnapshotRef.current.personaId === personaId) {
        callStartSnapshotRef.current.suppressedByReset = true;
      }
      if (
        shouldEndCallOnPersonaMutation(isCallActive, activeCallPersonaId, {
          type: 'reset_persona',
          targetPersonaId: personaId,
        })
      ) {
        endCall();
      }
      return nextResetGen;
    },
    [activeCallPersonaId, endCall, isCallActive]
  );

  const clearSyncedFingerprintsForPersona = useCallback((personaId: string) => {
    for (const key of Array.from(syncedMessageFingerprintsRef.current.keys())) {
      if (key.startsWith(`${personaId}::`)) {
        syncedMessageFingerprintsRef.current.delete(key);
      }
    }
  }, []);

  const performLocalClearChat = useCallback(
    (personaId: string, personaName: string) => {
      if (
        shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
          type: 'reset_or_clear',
          personaId,
        })
      ) {
        exitHistoricalJumpView();
        setJumpHighlight(null);
      }
      suppressConsolidationAndEndCallForReset(personaId);
      textDmTurnsSinceConsolidationRef.current.delete(personaId);
      notifyClearComposerDraft(personaId);
      setStagedTextChatImageByPersona((prev) =>
        prev[personaId] ? { ...prev, [personaId]: null } : prev
      );
      setStagedRecallByPersona((prev) =>
        prev[personaId] ? { ...prev, [personaId]: null } : prev
      );
      setPersonaStore((prev) => clearPersonaChatInStore(prev, personaId));
      clearSyncedFingerprintsForPersona(personaId);
      setPinnedMessagesByPersona((prev) => ({
        ...prev,
        [personaId]: [],
      }));
      setMemoryStore((prev) => {
        const prevBundle = getPersonaMemoryBundle(prev, personaId);
        if (prevBundle.summaries.length === 0) return prev;
        return {
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: {
              ...prevBundle,
              summaries: prevBundle.summaries.map((s) =>
                s.startMessageId ? { ...s, startMessageAvailable: false } : s
              ),
            },
          },
        };
      });
      showToast(`Cleared chat for ${personaName} (memory kept).`);
    },
    [
      clearSyncedFingerprintsForPersona,
      exitHistoricalJumpView,
      showToast,
      suppressConsolidationAndEndCallForReset,
    ]
  );

  const performLocalFullReset = useCallback(
    (personaId: string, personaName: string) => {
      if (
        shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
          type: 'reset_or_clear',
          personaId,
        })
      ) {
        exitHistoricalJumpView();
        setJumpHighlight(null);
      }
      const resetGen = suppressConsolidationAndEndCallForReset(personaId);
      textDmTurnsSinceConsolidationRef.current.delete(personaId);
      notifyClearComposerDraft(personaId);
      setStagedTextChatImageByPersona((prev) =>
        prev[personaId] ? { ...prev, [personaId]: null } : prev
      );
      setStagedRecallByPersona((prev) =>
        prev[personaId] ? { ...prev, [personaId]: null } : prev
      );
      setPersonaStore((prev) =>
        updatePersonaInStore(clearPersonaChatInStore(prev, personaId), personaId, {
          lastCallEnd: null,
        })
      );
      if (retainPostDropEventsForPersonaRef.current === personaId) {
        retainPostDropEventsForPersonaRef.current = null;
      }
      setSessionContextEventsState((prev) =>
        prev.personaId === personaId ? { personaId: null, events: [] } : prev
      );
      clearSyncedFingerprintsForPersona(personaId);
      setPinnedMessagesByPersona((prev) => ({
        ...prev,
        [personaId]: [],
      }));
      setVisionHistoryByPersona((prev) => clearVisionHistoryForPersona(prev, personaId));
      setVisionTimelineOpen(false);
      setMemoryStore((prev) => resetPersonaMemoryInStore(prev, personaId));
      setMemoryHistoryByPersona((prev) => ({
        ...prev,
        [personaId]: [],
      }));
      showToast(`Full reset complete for ${personaName} (transcript & persona memory wiped).`);
      return resetGen;
    },
    [
      clearSyncedFingerprintsForPersona,
      exitHistoricalJumpView,
      showToast,
      suppressConsolidationAndEndCallForReset,
    ]
  );

  const handleClearChat = useCallback(() => {
    const personaId = activePersona.id;
    const personaName = activePersona.name;
    if (activePersona.isLocked) {
      openPasswordConfirmForPersona('clear_chat', activePersona);
      return;
    }
    performLocalClearChat(personaId, personaName);
    if (authEnabled && authUser && dbHydrated) {
      void resetDbPersona(personaId, 'chat').catch(() => {});
    }
  }, [
    activePersona,
    authEnabled,
    authUser,
    dbHydrated,
    openPasswordConfirmForPersona,
    performLocalClearChat,
  ]);

  const handleFullReset = useCallback(() => {
    const personaId = activePersona.id;
    const personaName = activePersona.name;
    if (activePersona.isLocked) {
      openPasswordConfirmForPersona('full_reset', activePersona);
      return;
    }
    const resetGen = performLocalFullReset(personaId, personaName);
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
  }, [
    activePersona,
    authEnabled,
    authUser,
    dbHydrated,
    openPasswordConfirmForPersona,
    performLocalFullReset,
  ]);

  const handlePasswordConfirmSubmit = useCallback(
    async (password: string) => {
      const { action, personaId, personaName, pendingEditDraft } = passwordConfirmState;
      if (!personaId) return;
      const isDbSynced = authEnabled && authUser && dbHydrated;

      setPasswordConfirmState((prev) => ({ ...prev, isSubmitting: true, error: null }));

      try {
        if (action === 'edit_persona') {
          if (!pendingEditDraft) return;
          let dbRes: Awaited<ReturnType<typeof updateDbPersona>> | null = null;
          if (isDbSynced) {
            dbRes = await updateDbPersona(personaId, { ...pendingEditDraft, password });
          }
          applyPersonaEditLocally(personaId, pendingEditDraft, dbRes);
          showToast(`Saved changes to ${pendingEditDraft.name.trim() || personaName}.`);
        } else if (action === 'unlock_persona') {
          if (isDbSynced) {
            await updateDbPersona(personaId, { isLocked: false, password });
          }
          setPersonaStore((prev) => updatePersonaInStore(prev, personaId, { isLocked: false }));
          setPersonaModalState((prev) =>
            prev.editing && prev.editing.id === personaId
              ? { ...prev, editing: { ...prev.editing, isLocked: false } }
              : prev
          );
          showToast(`Unlocked ${personaName}.`);
        } else if (action === 'delete_persona') {
          if (isDbSynced) {
            await deleteDbPersona(personaId, { password });
          }
          const { deleted, nextActivePersonaId } = performLocalPersonaDeletion(personaId);
          if (deleted && isDbSynced) {
            void saveDbSettings({ settings: { activePersonaId: nextActivePersonaId } }).catch(
              () => {}
            );
          }
          if (deleted) {
            setPersonaModalState((prev) =>
              prev.editing && prev.editing.id === personaId
                ? { open: false, editing: null }
                : prev
            );
            showToast(`Deleted ${personaName}.`);
          }
        } else if (action === 'clear_chat') {
          if (isDbSynced) {
            await resetDbPersona(personaId, 'chat', { password });
          }
          performLocalClearChat(personaId, personaName);
        } else if (action === 'full_reset') {
          let resetResponse: Awaited<ReturnType<typeof resetDbPersona>> | null = null;
          if (isDbSynced) {
            resetResponse = await resetDbPersona(personaId, 'full', { password });
          }
          const resetGen = performLocalFullReset(personaId, personaName);
          if (
            resetResponse?.memory &&
            (resetGenerationByPersonaRef.current.get(personaId) ?? 0) === resetGen
          ) {
            setMemoryStore((prev) => ({
              ...prev,
              byPersona: {
                ...prev.byPersona,
                [personaId]: {
                  memory: resetResponse!.memory!,
                  summaries: Array.isArray(resetResponse!.summaries)
                    ? resetResponse!.summaries
                    : [],
                },
              },
            }));
          }
        }

        setPasswordConfirmState((prev) => ({
          ...prev,
          open: false,
          pendingEditDraft: null,
          error: null,
          isSubmitting: false,
        }));
      } catch (err) {
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Verification failed. Please try again.';
        setPasswordConfirmState((prev) => ({
          ...prev,
          isSubmitting: false,
          error: message,
        }));
      }
    },
    [
      applyPersonaEditLocally,
      authEnabled,
      authUser,
      dbHydrated,
      passwordConfirmState,
      performLocalClearChat,
      performLocalFullReset,
      performLocalPersonaDeletion,
      showToast,
    ]
  );

  const handleDeleteCaption = useCallback(
    (captionId: string) => {
      const personaId = activePersona.id;
      handleUpdatePersonaCaptions(personaId, (prev) => deleteCaptionById(prev, captionId));
      setPinnedMessagesByPersona((prev) => {
        const existing = prev[personaId];
        if (!existing || existing.length === 0) return prev;
        const next = removePinnedMessage(existing, captionId);
        return next === existing ? prev : { ...prev, [personaId]: next };
      });
      setMemoryStore((prev) => {
        const prevBundle = getPersonaMemoryBundle(prev, personaId);
        if (!prevBundle.summaries.some((s) => s.startMessageId === captionId)) return prev;
        return {
          ...prev,
          byPersona: {
            ...prev.byPersona,
            [personaId]: {
              ...prevBundle,
              summaries: prevBundle.summaries.map((s) =>
                s.startMessageId === captionId ? { ...s, startMessageAvailable: false } : s
              ),
            },
          },
        };
      });
      if (authEnabled && authUser && dbHydrated) {
        syncedMessageFingerprintsRef.current.delete(`${personaId}::${captionId}`);
        void deleteDbMessage(personaId, captionId).catch(() => {});
      }
    },
    [activePersona.id, authEnabled, authUser, dbHydrated, handleUpdatePersonaCaptions]
  );

  const handleLoadOlderMessages = useCallback(
    async (personaId: string): Promise<boolean> => {
      if (!authEnabled || !authUser || !dbHydrated) return false;
      if (loadingOlderIdsRef.current.has(personaId)) return false;

      const targetPersona = personaStoreRef.current.personas.find((p) => p.id === personaId);
      if (!targetPersona) return false;

      const cursor = getOldestPaginationCursor(targetPersona.captions);
      if (!cursor) return false;

      const startResetGen = resetGenerationByPersonaRef.current.get(personaId) ?? 0;
      loadingOlderIdsRef.current.add(personaId);
      setLoadingOlderPersonaIds(Array.from(loadingOlderIdsRef.current));

      try {
        const res = await fetchOlderDbMessages(personaId, {
          beforeCreatedAt: cursor.beforeCreatedAt,
          beforeId: cursor.beforeId,
          limit: 200,
        });

        // Discard if Clear Chat / Full Reset ran while the page fetch was in-flight
        if ((resetGenerationByPersonaRef.current.get(personaId) ?? 0) !== startResetGen) {
          return false;
        }

        const fetchedMessages = Array.isArray(res.messages) ? res.messages : [];
        const fetchedIds = fetchedMessages.map((entry) => entry.id);

        // Seed synced fingerprints BEFORE updating state so auto-sync never re-POSTs historical rows
        for (const entry of fetchedMessages) {
          if (entry.isFinal) {
            syncedMessageFingerprintsRef.current.set(
              `${personaId}::${entry.id}`,
              buildSyncedMessageFingerprint(entry)
            );
          }
        }

        // Guard mid-call memory checkpoints & usage turn counters from counting prepended history
        if (callStartSnapshotRef.current?.personaId === personaId) {
          for (const id of fetchedIds) {
            callStartSnapshotRef.current.existingIds.add(id);
          }
        }
        markBaselineCaptionIds(personaId, fetchedIds);

        let addedCount = 0;
        setPersonaStore((prev) => {
          const current = prev.personas.find((p) => p.id === personaId);
          if (!current) return prev;
          const merged = prependOlderCaptions(current.captions, fetchedMessages);
          addedCount = Math.max(0, merged.length - current.captions.length);
          const mergedLoadedCount = countNonDividerCaptions(merged);
          const serverTotal = Math.max(
            mergedLoadedCount,
            Number.isFinite(res.totalCount) ? Math.floor(res.totalCount) : mergedLoadedCount
          );
          const nextHasOlder = Boolean(res.hasMore) && serverTotal > mergedLoadedCount;
          return updatePersonaInStore(prev, personaId, {
            captions: merged,
            totalMessageCount: res.hasMore ? serverTotal : mergedLoadedCount,
            hasOlderMessages: nextHasOlder,
          });
        });

        return addedCount > 0;
      } catch (err) {
        pushToast({
          title: 'Could not load older messages',
          detail: err instanceof Error ? err.message : 'Please try again.',
          severity: 'error',
        });
        return false;
      } finally {
        loadingOlderIdsRef.current.delete(personaId);
        setLoadingOlderPersonaIds(Array.from(loadingOlderIdsRef.current));
      }
    },
    [authEnabled, authUser, dbHydrated, markBaselineCaptionIds, pushToast]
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

  const handleChangeMicProcessing = useCallback((next: MicProcessingSettings) => {
    const saved = saveMicProcessingSettings(next);
    setMicProcessing(saved);
  }, []);

  const handleSwitchMicNow = useCallback(
    async (
      nextDeviceId: string,
      nextMicProcessing?: MicProcessingSettings
    ): Promise<boolean> => {
      const saved = persistPrefs({ micDeviceId: nextDeviceId });
      const resolvedId = saved.micDeviceId ?? '';
      setMicDeviceId(resolvedId);
      const resolvedProcessing = nextMicProcessing
        ? saveMicProcessingSettings(nextMicProcessing)
        : micProcessing;
      if (nextMicProcessing) {
        setMicProcessing(resolvedProcessing);
      }
      return reconnectMic(resolvedId, { micProcessing: resolvedProcessing });
    },
    [micProcessing, persistPrefs, reconnectMic]
  );

  const handleChangeCallPreferences = useCallback(
    (patch: {
      googleSearchEnabled?: boolean;
      pushToTalkEnabled?: boolean;
      callChimesEnabled?: boolean;
      alwaysShowTelemetry?: boolean;
      todayArcEnabled?: boolean;
      todayArcMidCallRefreshEnabled?: boolean;
      snowfallEnabled?: boolean;
      muteKeepaliveEnabled?: boolean;
    }) => {
      const saved = persistPrefs(patch);
      setGoogleSearchEnabled(saved.googleSearchEnabled ?? false);
      setPushToTalkEnabled(saved.pushToTalkEnabled ?? false);
      setCallChimesEnabled(saved.callChimesEnabled ?? true);
      setAlwaysShowTelemetry(saved.alwaysShowTelemetry ?? false);
      setSnowfallEnabled(saved.snowfallEnabled ?? true);
      setMuteKeepaliveEnabled(saved.muteKeepaliveEnabled ?? true);
    },
    [persistPrefs]
  );

  const handleChangeAiVolume = useCallback(
    (nextVol: number) => {
      const clamped = clampAiVolume(nextVol, AI_VOLUME_DEFAULT);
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

  const handleDockVoiceFxChange = useCallback(
    (nextFx: VoiceFxConfig) => {
      const targetId = activeCallPersonaId ?? resolvedCallPersona.id;
      if (!targetId) return;
      // Apply instantly at 0ms to the active call engine (Live 1 or Duplex 1)
      if (isDuplexMode) {
        duplexCall.setVoiceFxImmediate(nextFx);
      } else {
        liveCall.setVoiceFxImmediate(nextFx);
      }
      setLiveVoiceFxPreview({ personaId: targetId, fx: nextFx });

      // Debounced auto-save pinned strictly to the active call persona
      const existingPending = pendingVoiceFxSaveRef.current;
      if (existingPending) {
        window.clearTimeout(existingPending.timerId);
        if (existingPending.personaId !== targetId) {
          commitVoiceFxToPersona(existingPending.personaId, existingPending.fx);
        }
      }
      const timerId = window.setTimeout(() => {
        if (pendingVoiceFxSaveRef.current?.timerId !== timerId) return;
        pendingVoiceFxSaveRef.current = null;
        commitVoiceFxToPersona(targetId, nextFx);
      }, 350);
      pendingVoiceFxSaveRef.current = { personaId: targetId, fx: nextFx, timerId };
    },
    [
      activeCallPersonaId,
      commitVoiceFxToPersona,
      duplexCall,
      isDuplexMode,
      liveCall,
      resolvedCallPersona.id,
    ]
  );

  const handlePreviewVoiceFx = useCallback(
    (targetPersonaId: string, fx: VoiceFxConfig | null) => {
      // Strictly isolate preview so editing an idle persona never affects the active call.
      if (!isCallActive || activeCallPersonaId !== targetPersonaId) return;
      if (fx === null) {
        const pending = pendingVoiceFxSaveRef.current;
        const savedPersona = personaStoreRef.current.personas.find(
          (p) => p.id === targetPersonaId
        );
        const revertedFx =
          pending && pending.personaId === targetPersonaId
            ? pending.fx
            : resolveVoiceFx(savedPersona?.voiceFx);
        setLiveVoiceFxPreview((prev) =>
          prev && prev.personaId === targetPersonaId ? null : prev
        );
        if (isDuplexMode) {
          duplexCall.setVoiceFxImmediate(revertedFx);
        } else {
          liveCall.setVoiceFxImmediate(revertedFx);
        }
        return;
      }
      setLiveVoiceFxPreview({ personaId: targetPersonaId, fx });
      if (isDuplexMode) {
        duplexCall.setVoiceFxImmediate(fx);
      } else {
        liveCall.setVoiceFxImmediate(fx);
      }
    },
    [activeCallPersonaId, duplexCall, isCallActive, isDuplexMode, liveCall]
  );

  const handleToggleVoiceFxPopover = useCallback((triggerEl: HTMLElement) => {
    setVoiceFxAnchorEl(triggerEl);
    setVoiceFxPopoverOpen((prev) => !prev);
  }, []);

  const handleToggleActiveCallVoiceFxBypass = useCallback(() => {
    if (!isCallActive) return;
    handleDockVoiceFxChange(
      updateVoiceFxParams(effectiveCallVoiceFx, {
        enabled: !effectiveCallVoiceFx.enabled,
      })
    );
  }, [effectiveCallVoiceFx, handleDockVoiceFxChange, isCallActive]);

  const handleSaveCustomVoiceFxPreset = useCallback(
    (rawName: string, fx: VoiceFxConfig) => {
      const result = upsertVoiceFxCustomPreset(customVoiceFxPresetsRef.current, rawName, fx);
      if (result.limitReached) {
        showToast(
          `Preset limit reached (${MAX_VOICE_FX_CUSTOM_PRESETS}). Delete one or overwrite an existing name.`
        );
        return;
      }
      if (!result.saved) return;
      const savedList = saveCustomVoiceFxPresets(result.presets);
      customVoiceFxPresetsRef.current = savedList;
      setCustomVoiceFxPresets(savedList);
      showToast(`Saved Voice FX preset "${result.saved.name}".`);
      if (authEnabled && authUser && dbHydrated) {
        void saveDbSettings({ settings: { voiceFxPresets: savedList } }).catch(() => {
          showToast('Saved locally — failed to sync Voice FX preset.');
        });
      }
    },
    [authEnabled, authUser, dbHydrated, showToast]
  );

  const handleDeleteCustomVoiceFxPreset = useCallback(
    (presetId: string) => {
      const removed = customVoiceFxPresetsRef.current.find((p) => p.id === presetId);
      const next = deleteVoiceFxCustomPreset(customVoiceFxPresetsRef.current, presetId);
      const savedList = saveCustomVoiceFxPresets(next);
      customVoiceFxPresetsRef.current = savedList;
      setCustomVoiceFxPresets(savedList);
      if (removed) {
        showToast(`Deleted Voice FX preset "${removed.name}".`);
      }
      if (authEnabled && authUser && dbHydrated) {
        void saveDbSettings({ settings: { voiceFxPresets: savedList } }).catch(() => {
          showToast('Removed locally — failed to sync preset deletion.');
        });
      }
    },
    [authEnabled, authUser, dbHydrated, showToast]
  );

  const handleApplyVoiceFxToAll = useCallback(
    (fx: VoiceFxConfig) => {
      const targets = personaStoreRef.current.personas;
      if (targets.length === 0) return;

      cancelPendingVoiceFxSave();
      setLiveVoiceFxPreview(null);

      const patch = serializePersonaVoiceFxPatch(fx);
      const resolvedNextFx = resolveVoiceFx(patch.voiceFx);

      if (isCallActive) {
        if (isDuplexMode) {
          duplexCall.setVoiceFxImmediate(resolvedNextFx);
        } else {
          liveCall.setVoiceFxImmediate(resolvedNextFx);
        }
      }

      setPersonaStore((prev) => {
        let next = prev;
        for (const persona of prev.personas) {
          next = updatePersonaInStore(next, persona.id, patch);
        }
        return next;
      });

      if (authEnabled && authUser && dbHydrated) {
        void Promise.allSettled(
          targets.map((persona) => updateDbPersona(persona.id, patch))
        ).then((outcomes) => {
          const failedCount = outcomes.filter((o) => o.status === 'rejected').length;
          if (failedCount > 0) {
            showToast(
              `Applied Voice FX locally — ${failedCount} of ${targets.length} failed to sync.`
            );
          } else {
            showToast(`Applied Voice FX to all ${targets.length} personas.`);
          }
        });
      } else {
        showToast(`Applied Voice FX to all ${targets.length} personas.`);
      }
    },
    [
      authEnabled,
      authUser,
      cancelPendingVoiceFxSave,
      dbHydrated,
      duplexCall,
      isCallActive,
      isDuplexMode,
      liveCall,
      showToast,
    ]
  );

  const handleExportAllBackup = useCallback(async (): Promise<void> => {
    if (authEnabled && authUser && dbHydrated) {
      const { blob, filename } = await exportDbBackupJson({ scope: 'all' });
      downloadBlobFile(filename, blob);
      const count = personaStoreRef.current.personas.length;
      showToast(
        `Exported full account backup (${count} ${count === 1 ? 'persona' : 'personas'}) to ${filename} — API key excluded.`
      );
      return;
    }

    const now = new Date();
    const store = personaStoreRef.current;
    const mem = memoryStoreRef.current;
    const pinsByPersona: PinnedMessagesByPersona = {};
    for (const p of store.personas) {
      pinsByPersona[p.id] = pruneOrphanedLocalPins(
        pinnedMessagesByPersonaRef.current[p.id] ?? [],
        p.captions
      );
    }
    const payload = buildFullBackupPayload(store, now, {
      memoryByPersona: mem.byPersona,
      globalMemory: mem.global,
      pinsByPersona,
    });
    const filename = buildBackupFilename('full', undefined, now);
    downloadBackupJson(filename, payload);
    const count = payload.personas.length;
    showToast(
      `Exported full account backup (${count} ${count === 1 ? 'persona' : 'personas'}) to ${filename} — API key excluded.`
    );
  }, [authEnabled, authUser, dbHydrated, showToast]);

  const handleExportSingleBackup = useCallback(
    async (persona: Persona): Promise<void> => {
      const target =
        personaStoreRef.current.personas.find((p) => p.id === persona.id) ?? persona;
      if (authEnabled && authUser && dbHydrated) {
        const { blob, filename } = await exportDbBackupJson({
          scope: 'single',
          personaId: target.id,
          personaName: target.name,
        });
        downloadBlobFile(filename, blob);
        showToast(
          `Exported ${target.name} backup to ${filename} (API key excluded).`
        );
        return;
      }

      const now = new Date();
      const memBundle = getPersonaMemoryBundle(memoryStoreRef.current, target.id);
      const localPins = pruneOrphanedLocalPins(
        pinnedMessagesByPersonaRef.current[target.id] ?? [],
        target.captions
      );
      const payload = buildSingleChatBackupPayload(target, now, {
        memory: memBundle.memory,
        callSummaries: memBundle.summaries,
        todayArc: memBundle.todayArc ?? null,
        pinnedMessages: localPins,
      });
      const filename = buildBackupFilename('single', target.name, now);
      downloadBackupJson(filename, payload);
      showToast(`Exported ${target.name} backup to ${filename} (API key excluded).`);
    },
    [authEnabled, authUser, dbHydrated, showToast]
  );

  const handleImportBackup = useCallback(
    async (result: MergeImportResult): Promise<void> => {
      if (
        shouldEndCallOnPersonaMutation(isCallActive, activeCallPersonaId, {
          type: 'import_backup',
          importedPersonaIds: result.importedPersonaIds,
          nextPersonaIds: result.nextState.personas.map((p) => p.id),
        })
      ) {
        endCall();
      }

      if (authEnabled && authUser && dbHydrated) {
        const importedPersonas: BulkImportPersonaPayload[] = result.nextState.personas
          .filter((p) => result.importedPersonaIds.includes(p.id))
          .map((p) => {
            const extras = result.extrasByPersona[p.id];
            return extras ? { ...p, ...extras } : p;
          });

        const importResponse = await bulkImportToDb({
          personas: importedPersonas,
          activePersonaId: result.nextState.activePersonaId,
          ...(result.kind === 'full' && result.globalMemory
            ? { globalMemory: result.globalMemory }
            : {}),
        });

        const refreshed = await fetchDbPersonas();
        if (refreshed.personas.length > 0) {
          seedSyncedFingerprints(refreshed.personas);
          const preferredActive = refreshed.personas.some(
            (p) => p.id === result.nextState.activePersonaId
          )
            ? result.nextState.activePersonaId
            : refreshed.personas[0].id;
          setPersonaStore({
            personas: refreshed.personas,
            activePersonaId: preferredActive,
          });

          const [nextGlobal, nextActiveBundle, nextActivePins] = await Promise.all([
            fetchDbGlobalMemory().catch(() => null),
            fetchDbPersonaMemory(preferredActive).catch(() => null),
            fetchDbPinnedMessages(preferredActive).catch(() => null),
          ]);

          setMemoryStore((prev) => {
            const nextByPersona = { ...prev.byPersona };
            for (const importedId of result.importedPersonaIds) {
              if (importedId !== preferredActive) {
                delete nextByPersona[importedId];
              }
            }
            if (nextActiveBundle) {
              nextByPersona[preferredActive] = nextActiveBundle;
            }
            return {
              global: nextGlobal ?? prev.global,
              byPersona: nextByPersona,
            };
          });

          if (nextActivePins) {
            setPinnedMessagesByPersona((prev) => {
              const nextMap = { ...prev };
              for (const importedId of result.importedPersonaIds) {
                if (importedId !== preferredActive) {
                  delete nextMap[importedId];
                }
              }
              nextMap[preferredActive] = nextActivePins.pins;
              return nextMap;
            });
          }
        } else {
          setPersonaStore(result.nextState);
        }

        const skippedLocked = Array.isArray(importResponse.skippedLockedPersonas)
          ? importResponse.skippedLockedPersonas
          : [];
        const baseToast = formatImportToastMessage(result);
        showToast(
          skippedLocked.length > 0
            ? `${baseToast} (Skipped locked: ${skippedLocked.join(', ')})`
            : baseToast
        );
        return;
      }

      // Local-only mode: merge personas, memory layers, and pins cleanly
      setPersonaStore(result.nextState);
      const { nextMemory, nextPinsByPersona } = mergeImportedMemoryAndPins(
        memoryStoreRef.current,
        pinnedMessagesByPersonaRef.current,
        result
      );
      setMemoryStore(nextMemory);
      setPinnedMessagesByPersona(nextPinsByPersona);
      showToast(formatImportToastMessage(result));
    },
    [
      activeCallPersonaId,
      authEnabled,
      authUser,
      dbHydrated,
      endCall,
      isCallActive,
      seedSyncedFingerprints,
      showToast,
    ]
  );

  const handleSaveSettings = useCallback(
    (payload: {
      customApiKey: string;
      liveModel: LiveModelId;
      micDeviceId: string;
      userAvatarType: UserAvatarType;
      userAvatarValue: string | null;
      userAccentColor: string | null;
    }) => {
      const saved = persistPrefs({
        customApiKey: payload.customApiKey,
        liveModel: payload.liveModel,
        micDeviceId: payload.micDeviceId,
        userAvatarType: payload.userAvatarType,
        userAvatarValue: payload.userAvatarValue,
        userAccentColor: payload.userAccentColor,
      });
      setCustomApiKey(saved.customApiKey);
      setLiveModel(saved.liveModel ?? DEFAULT_LIVE_MODEL_ID);
      setMicDeviceId(saved.micDeviceId ?? '');
      setUserProfile(
        sanitizeUserProfileAppearance({
          userAvatarType: saved.userAvatarType,
          userAvatarValue: saved.userAvatarValue,
          userAccentColor: saved.userAccentColor,
        })
      );
    },
    [persistPrefs]
  );

  const sendOffCallTextChat = useCallback(
    (
      targetPersonaId: string,
      rawText: string,
      options?: {
        liveCallCameoTargets?: CameoReplyTarget<Persona>[];
        skipStagedImage?: boolean;
      }
    ): boolean => {
      if (sendingTextChatIdsRef.current.has(targetPersonaId)) {
        return false;
      }

      const targetPersona = personaStoreRef.current.personas.find((p) => p.id === targetPersonaId);
      if (!targetPersona) return false;

      const stagedImage = options?.skipStagedImage
        ? null
        : (stagedTextChatImageByPersonaRef.current[targetPersonaId] ?? null);
      const stagedRecall = stagedRecallByPersonaRef.current[targetPersonaId] ?? null;
      const cleanedText = rawText.trim();
      if (!cleanedText && !stagedImage) {
        return false;
      }

      const recallContext = stagedRecall ? buildTextDmRecallContext(stagedRecall) : null;
      const recalledMoment = stagedRecall ? toCaptionRecalledMoment(stagedRecall) : null;

      const isLiveCallCameo = Boolean(
        options?.liveCallCameoTargets && options.liveCallCameoTargets.length > 0
      );
      const nowMs = Date.now();
      const optimisticUserId = `user-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
      const optimisticKey = `${targetPersonaId}::${optimisticUserId}`;
      const startResetGen = resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0;
      const priorCaptions = targetPersona.captions;
      const replyPlan = isLiveCallCameo
        ? {
            mode: 'cameo_mentions' as const,
            hasAnyCameo: true,
            targets: options!.liveCallCameoTargets!,
          }
        : resolveCameoReplyPlan({
            text: cleanedText,
            personas: personaStoreRef.current.personas,
            roomPersonaId: targetPersonaId,
          });

      sendingTextChatIdsRef.current.add(targetPersonaId);
      setSendingTextChatPersonaIds(Array.from(sendingTextChatIdsRef.current));
      if (replyPlan.targets[0]) {
        setTextChatTypingTargetByRoom((prev) => ({
          ...prev,
          [targetPersonaId]: {
            personaId: replyPlan.targets[0].personaId,
            name: replyPlan.targets[0].name,
            color: replyPlan.targets[0].color,
          },
        }));
      }
      pendingTextChatMsgKeysRef.current.add(optimisticKey);

      if (stagedImage) {
        setStagedTextChatImageByPersona((prev) => ({
          ...prev,
          [targetPersonaId]: null,
        }));
      }
      if (stagedRecall) {
        setStagedRecallByPersona((prev) => ({
          ...prev,
          [targetPersonaId]: null,
        }));
      }

      const optimisticEntry: CaptionEntry = {
        id: optimisticUserId,
        speaker: 'user',
        text: cleanedText || 'Shared an image',
        timestamp: nowMs,
        createdAt: new Date(nowMs).toISOString(),
        isFinal: true,
        inputMode: 'text',
        ...(recalledMoment ? { recalledMoment } : {}),
        ...(stagedImage
          ? {
              imageThumbnail: stagedImage.thumbnailDataUrl,
              imageFullUrl: stagedImage.fullDataUrl,
            }
          : {}),
        kind: 'message',
      };

      setPersonaStore((prev) => {
        const current = prev.personas.find((p) => p.id === targetPersonaId);
        if (!current) return prev;
        const combined = [...current.captions, optimisticEntry];
        return updatePersonaInStore(prev, targetPersonaId, {
          captions: combined,
          lastMessageAt: optimisticEntry.createdAt,
        });
      });

      const isDbMode = Boolean(authEnabled && authUser && dbHydrated);
      const currentMemState = memoryStoreRef.current;
      const currentRoomBundle = getPersonaMemoryBundle(currentMemState, targetPersonaId);
      const localLastMessageAt = !isDbMode
        ? getLatestSavedMessageTimestamp(priorCaptions)
        : undefined;

      void (async () => {
        let persistedUserEntry: CaptionEntry | null = null;
        let localRollingCaptions: CaptionEntry[] = [...priorCaptions];
        let completedAnyReply = false;
        let warnedOllamaImageOmitted = false;
        const succeededCameoReplies: LiveCameoExchangeReply[] = [];

        try {
          for (let stepIdx = 0; stepIdx < replyPlan.targets.length; stepIdx += 1) {
            // Safe Clear Chat / Full Reset guard before each sequential cameo request
            if ((resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) !== startResetGen) {
              break;
            }

            const target = replyPlan.targets[stepIdx];
            const isFollowupTurn = stepIdx > 0;
            setTextChatTypingTargetByRoom((prev) => ({
              ...prev,
              [targetPersonaId]: {
                personaId: target.personaId,
                name: target.name,
                color: target.color,
              },
            }));

            const localHistory = !isDbMode
              ? trimTextChatHistory(localRollingCaptions).map((item) => ({
                  ...(item.id ? { id: item.id } : {}),
                  role: item.role,
                  text: item.text,
                  ...(item.cameoSpeaker ? { cameoSpeaker: item.cameoSpeaker } : {}),
                }))
              : undefined;

            const cameoPersonaObj =
              !isDbMode && target.isCameo && target.persona
                ? (() => {
                    const cameoBundle = getPersonaMemoryBundle(
                      memoryStoreRef.current,
                      target.personaId
                    );
                    return {
                      id: target.persona.id,
                      name: target.persona.name,
                      color: target.persona.avatarColor,
                      systemInstruction: target.persona.systemInstruction,
                      memoryContext: {
                        memoryEnabled: cameoBundle.memory.memoryEnabled,
                        useGlobalMemory: cameoBundle.memory.useGlobalMemory,
                        injectRecaps: cameoBundle.memory.injectRecaps,
                        globalMemory: memoryStoreRef.current.global.content,
                        aboutYouProfile: memoryStoreRef.current.global.profile,
                        personaMemory: cameoBundle.memory.content,
                        recentSummaries: cameoBundle.summaries
                          .slice(0, DEFAULT_MAX_INJECTED_SUMMARIES)
                          .map((s) => ({
                            summary: s.summary,
                            createdAt: s.createdAt,
                          })),
                      },
                    };
                  })()
                : undefined;

            try {
              const result = await sendPersonaTextChat(targetPersonaId, {
                text: cleanedText,
                // Always send compressed 768px JPEG data URL from imageBlobToVisionFrame (never raw PNG)
                imageDataUrl: stagedImage?.fullDataUrl ?? null,
                userMessageId: persistedUserEntry?.id ?? optimisticUserId,
                ...(target.isCameo ? { cameoPersonaId: target.personaId } : {}),
                ...(isFollowupTurn ? { reuseExistingUserMessage: true } : {}),
                ...(recallContext ? { recallContext } : {}),
                ...(!isFollowupTurn && recalledMoment ? { recalledMoment } : {}),
                timeZone: resolveBrowserTimeZone(),
                customApiKey: customApiKey.trim() || undefined,
                ...(!isDbMode
                  ? {
                      personaName: targetPersona.name,
                      roomPersonaName: targetPersona.name,
                      systemInstruction: targetPersona.systemInstruction,
                      history: localHistory,
                      lastMessageAt: localLastMessageAt,
                      ...(() => {
                        const localPersonas = personaStoreRef.current.personas;
                        const blocks = target.isCameo
                          ? [
                              buildLocalInboundBlock(localPersonas, target.personaId),
                              buildLocalOutboundBlock(localPersonas, target.personaId, {
                                timeZone: resolveBrowserTimeZone(),
                                excludeRoomPersonaId: targetPersonaId,
                              }),
                            ].filter(Boolean)
                          : [
                              buildLocalOutboundBlock(localPersonas, target.personaId, {
                                timeZone: resolveBrowserTimeZone(),
                                lastPrivateDmAt: localLastMessageAt,
                              }),
                            ].filter(Boolean);
                        return blocks.length > 0 ? { continuityBlocks: blocks } : {};
                      })(),
                      ...(isFollowupTurn
                        ? { existingLinkPreview: persistedUserEntry?.linkPreview ?? null }
                        : {}),
                      ...(cameoPersonaObj ? { cameoPersona: cameoPersonaObj } : {}),
                      memoryContext: {
                        memoryEnabled: currentRoomBundle.memory.memoryEnabled,
                        useGlobalMemory: currentRoomBundle.memory.useGlobalMemory,
                        injectRecaps: currentRoomBundle.memory.injectRecaps,
                        todayArcEnabled: todayArcEnabledRef.current,
                        todayArc: currentRoomBundle.todayArc ?? null,
                        globalMemory: currentMemState.global.content,
                        aboutYouProfile: currentMemState.global.profile,
                        personaMemory: currentRoomBundle.memory.content,
                        recentSummaries: currentRoomBundle.summaries
                          .slice(0, DEFAULT_MAX_INJECTED_SUMMARIES)
                          .map((s) => ({
                            summary: s.summary,
                            createdAt: s.createdAt,
                            startedAt: s.startedAt ?? null,
                          })),
                      },
                    }
                  : {}),
              });

              if (stepIdx === 0) {
                pendingTextChatMsgKeysRef.current.delete(optimisticKey);
              }

              // Safe Clear Chat / Full Reset guard before appending each sequential reply
              if ((resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) !== startResetGen) {
                return;
              }

              const finalModelEntry: CaptionEntry = result.modelMessage;
              let finalUserEntry: CaptionEntry | null = null;
              if (stepIdx === 0) {
                finalUserEntry = {
                  ...result.userMessage,
                  ...(stagedImage
                    ? {
                        imageThumbnail: stagedImage.thumbnailDataUrl,
                        imageFullUrl: stagedImage.fullDataUrl,
                      }
                    : {}),
                };
                persistedUserEntry = finalUserEntry;
                syncedMessageFingerprintsRef.current.set(
                  `${targetPersonaId}::${finalUserEntry.id}`,
                  buildSyncedMessageFingerprint(finalUserEntry)
                );
              }
              syncedMessageFingerprintsRef.current.set(
                `${targetPersonaId}::${finalModelEntry.id}`,
                buildSyncedMessageFingerprint(finalModelEntry)
              );

              if (finalUserEntry) {
                localRollingCaptions = [...localRollingCaptions, finalUserEntry, finalModelEntry];
              } else {
                localRollingCaptions = [...localRollingCaptions, finalModelEntry];
              }

              setPersonaStore((prev) => {
                const current = prev.personas.find((p) => p.id === targetPersonaId);
                if (!current) return prev;
                if (finalUserEntry) {
                  const replaced = current.captions.map((c) =>
                    c.id === optimisticUserId ? finalUserEntry : c
                  );
                  const hasUser = replaced.some((c) => c.id === finalUserEntry.id);
                  const withBoth = hasUser
                    ? [...replaced, finalModelEntry]
                    : [...replaced, finalUserEntry, finalModelEntry];
                  return updatePersonaInStore(prev, targetPersonaId, {
                    captions: withBoth,
                    lastMessageAt: result.lastMessageAt,
                  });
                }
                return updatePersonaInStore(prev, targetPersonaId, {
                  captions: [...current.captions, finalModelEntry],
                  lastMessageAt: result.lastMessageAt,
                });
              });

              completedAnyReply = true;
              if (target.isCameo && finalModelEntry.text.trim().length > 0) {
                succeededCameoReplies.push({
                  cameoName: target.name,
                  replyText: finalModelEntry.text,
                });
              }

              const modelLabel = formatTextChatModelLabel(result.model, result.fallback ?? null);
              if (modelLabel) {
                const speakerTag = target.isCameo
                  ? `${target.name} (Cameo in ${targetPersona.name})`
                  : targetPersona.name;
                logActiveActivityEvent(
                  result.fallback === 'ollama' ? 'warning' : 'info',
                  `Text DM · ${modelLabel}`,
                  result.fallback === 'ollama'
                    ? `Local Ollama fallback (${result.model}) — Gemini models busy`
                    : `${speakerTag} · ${result.model}`
                );
              }
              if (
                !warnedOllamaImageOmitted &&
                result.fallback === 'ollama' &&
                result.imageOmittedByFallback
              ) {
                warnedOllamaImageOmitted = true;
                pushToast({
                  title: `Replied via local ${modelLabel} (text-only fallback)`,
                  detail:
                    'Gemini models were unavailable, so the local fallback replied to your text without viewing the attached image.',
                  severity: 'warning',
                });
              }
            } catch (stepErr) {
              if (stepIdx === 0) {
                pendingTextChatMsgKeysRef.current.delete(optimisticKey);
                if (
                  (resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) === startResetGen
                ) {
                  setPersonaStore((prev) => {
                    const current = prev.personas.find((p) => p.id === targetPersonaId);
                    if (!current) return prev;
                    return updatePersonaInStore(prev, targetPersonaId, {
                      captions: deleteCaptionById(current.captions, optimisticUserId),
                    });
                  });
                  if (stagedImage) {
                    setStagedTextChatImageByPersona((prev) => ({
                      ...prev,
                      [targetPersonaId]: prev[targetPersonaId] ?? stagedImage,
                    }));
                  }
                  if (stagedRecall) {
                    setStagedRecallByPersona((prev) => ({
                      ...prev,
                      [targetPersonaId]: prev[targetPersonaId] ?? stagedRecall,
                    }));
                  }
                  if (cleanedText) {
                    setFailedDraftRestore({
                      personaId: targetPersonaId,
                      text: cleanedText,
                      seq: Date.now(),
                    });
                  }
                }
                pushToast({
                  title: `Could not message ${target.name}`,
                  detail: stepErr instanceof Error ? stepErr.message : 'Please try again.',
                  severity: 'error',
                });
              } else {
                // Earlier cameo reply + user message already persisted; preserve them and surface partial error cleanly
                if (
                  (resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) === startResetGen
                ) {
                  pushToast({
                    title: `Could not get cameo reply from ${target.name}`,
                    detail: stepErr instanceof Error ? stepErr.message : 'Please try again.',
                    severity: 'error',
                  });
                }
              }
              break;
            }
          }

          // Active Live 1 call cameo handoff: inject ONE compact combined context note into the open
          // Live 1 session (strictly checking reset generation + callPersonaIdRef inside injectContextTurn).
          // Turn 1 failure produces 0 succeededCameoReplies (no injection); Turn 2+ partial failure still
          // injects Turn 1's saved cameo reply so the host reacts out loud cleanly.
          if (
            isLiveCallCameo &&
            succeededCameoReplies.length > 0 &&
            (resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) === startResetGen
          ) {
            const injection = buildLiveCameoInjectionText({
              userText: cleanedText,
              replies: succeededCameoReplies,
              hasImage: Boolean(stagedImage),
              ...(stagedRecall
                ? {
                    recalledSummary: `Recalled ${stagedRecall.whenLabel}: "${stagedRecall.preview}"`,
                  }
                : {}),
            });
            if (injection) {
              const parsedStagedJpeg = stagedImage?.fullDataUrl
                ? parseImageDataUrl(stagedImage.fullDataUrl)
                : null;
              const cameoNamesLabel = succeededCameoReplies.map((r) => r.cameoName).join(', ');
              liveCall.injectContextTurn(injection.liveText, {
                targetPersonaId,
                seedText: injection.seedText,
                ...(parsedStagedJpeg?.mimeType === 'image/jpeg'
                  ? { imageBase64: parsedStagedJpeg.data }
                  : {}),
                activityLabel: `Live cameo (${cameoNamesLabel}) → ${targetPersona.name}`,
              });
            }
          }

          // Memory safety: strictly exclude cameo exchanges from triggering room A's background checkpoints
          // and never write room A's thread into cameo persona B's memory.
          if (
            completedAnyReply &&
            !replyPlan.hasAnyCameo &&
            (resetGenerationByPersonaRef.current.get(targetPersonaId) ?? 0) === startResetGen
          ) {
            const nextTurnCount =
              (textDmTurnsSinceConsolidationRef.current.get(targetPersonaId) ?? 0) + 2;
            const latestBundle = getPersonaMemoryBundle(memoryStoreRef.current, targetPersonaId);
            if (
              nextTurnCount >= TEXT_DM_AUTO_CONSOLIDATE_TURNS &&
              latestBundle.memory.memoryEnabled &&
              latestBundle.memory.autoUpdate &&
              !consolidatingIdsRef.current.has(targetPersonaId)
            ) {
              textDmTurnsSinceConsolidationRef.current.set(targetPersonaId, 0);
              void runMemoryConsolidation(targetPersonaId, {
                trigger: 'checkpoint',
                mode: targetPersona.mode,
              });
            } else {
              textDmTurnsSinceConsolidationRef.current.set(targetPersonaId, nextTurnCount);
            }
          }
        } finally {
          pendingTextChatMsgKeysRef.current.delete(optimisticKey);
          sendingTextChatIdsRef.current.delete(targetPersonaId);
          setSendingTextChatPersonaIds(Array.from(sendingTextChatIdsRef.current));
          setTextChatTypingTargetByRoom((prev) => ({
            ...prev,
            [targetPersonaId]: null,
          }));
        }
      })();

      return true;
    },
    [
      authEnabled,
      authUser,
      customApiKey,
      dbHydrated,
      liveCall,
      logActiveActivityEvent,
      pushToast,
      runMemoryConsolidation,
    ]
  );

  const handleComposerSlashCommand = useCallback(
    (rawText: string): boolean | null => {
      const parsed = parseComposerSlashCommand(rawText);
      if (!parsed) return null;

      if (parsed.type === 'help') {
        showToast(
          'Slash commands: /mem <fact> (pin to persona memory) · /global <fact> (add to Global Memory) · /help'
        );
        return true;
      }

      if (parsed.type === 'mem_empty') {
        pushToast({
          title: `Usage: ${parsed.command} <fact>`,
          detail: `Pins a bullet directly to ${activePersona.name}'s memory (no API call).`,
          severity: 'info',
        });
        return false;
      }

      if (parsed.type === 'global_empty') {
        pushToast({
          title: 'Usage: /global <fact>',
          detail: 'Adds a bullet directly to Global Memory (no API call).',
          severity: 'info',
        });
        return false;
      }

      if (parsed.type === 'mem') {
        const targetPersonaId = activePersona.id;
        const targetPersonaName = activePersona.name;
        const fact = parsed.fact;
        const preview = fact.length > 72 ? `${fact.slice(0, 71)}…` : fact;

        void (async () => {
          try {
            let bundle = getPersonaMemoryBundle(memoryStoreRef.current, targetPersonaId);
            if (
              authEnabled &&
              authUser &&
              dbHydrated &&
              !memoryStoreRef.current.byPersona[targetPersonaId]
            ) {
              const hydrated = await fetchDbPersonaMemory(targetPersonaId);
              bundle = hydrated;
              setMemoryStore((prev) => ({
                ...prev,
                byPersona: {
                  ...prev.byPersona,
                  [targetPersonaId]: hydrated,
                },
              }));
            }

            const existingItems = resolveMemoryItems(
              bundle.memory.items,
              bundle.memory.content,
              bundle.memory.updatedAt
            );
            const addedRes = addMemoryItem(existingItems, fact);
            if (addedRes.added) {
              const pinnedItems = addedRes.items.map((item, idx) =>
                idx === addedRes.items.length - 1 ? { ...item, pinned: true } : item
              );
              const nextContent = serializeMemoryItemsToContent(pinnedItems);
              await savePersonaMemoryForId(targetPersonaId, {
                items: pinnedItems,
                content: nextContent,
              });
              showToast(`Pinned to ${targetPersonaName}'s memory: "${preview}"`);
              logActiveActivityEvent(
                'memory',
                `Pinned via ${parsed.command} to ${targetPersonaName}`,
                fact
              );
            } else if (addedRes.duplicate) {
              const normalizedFact = fact.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').toLowerCase();
              const matching = existingItems.find(
                (item) =>
                  item.text.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').toLowerCase() ===
                  normalizedFact
              );
              if (matching && !matching.pinned) {
                const pinnedRes = togglePinMemoryItemById(existingItems, matching.id);
                await savePersonaMemoryForId(targetPersonaId, {
                  items: pinnedRes.items,
                  content: pinnedRes.content,
                });
                showToast(`Pinned existing memory for ${targetPersonaName}: "${preview}"`);
                logActiveActivityEvent(
                  'memory',
                  `Pinned existing fact via ${parsed.command} for ${targetPersonaName}`,
                  fact
                );
              } else {
                showToast(`Already pinned in ${targetPersonaName}'s memory.`);
              }
            }
          } catch (err) {
            pushToast({
              title: `Could not save to ${targetPersonaName}'s memory`,
              detail: err instanceof Error ? err.message : 'Please try again.',
              severity: 'error',
            });
          }
        })();

        return true;
      }

      if (parsed.type === 'global') {
        const fact = parsed.fact;
        const preview = fact.length > 72 ? `${fact.slice(0, 71)}…` : fact;

        void (async () => {
          try {
            const currentGlobalContent = memoryStoreRef.current.global.content;
            const addedRes = addMemoryBulletItem(
              currentGlobalContent,
              fact,
              MAX_GLOBAL_MEMORY_CHARS
            );
            if (addedRes.duplicate) {
              showToast('Already saved in Global Memory.');
              return;
            }
            if (addedRes.added) {
              await handleSaveGlobalMemory({ content: addedRes.content });
              showToast(`Saved to Global Memory: "${preview}"`);
              logActiveActivityEvent('memory', 'Added via /global', fact);
            }
          } catch (err) {
            pushToast({
              title: 'Could not save to Global Memory',
              detail: err instanceof Error ? err.message : 'Please try again.',
              severity: 'error',
            });
          }
        })();

        return true;
      }

      return null;
    },
    [
      activePersona.id,
      activePersona.name,
      authEnabled,
      authUser,
      dbHydrated,
      handleSaveGlobalMemory,
      logActiveActivityEvent,
      pushToast,
      savePersonaMemoryForId,
      showToast,
    ]
  );

  const handleRecallFromSearch = useCallback(
    async (item: MessageSearchResultItem) => {
      // Duplex 1 stays voice + 1 FPS video only; never stage recall while locked
      if (isCallActive && activeCallPersonaId === item.personaId && isDuplexMode) {
        return;
      }

      const targetPersona = personaStoreRef.current.personas.find((p) => p.id === item.personaId);
      if (!targetPersona) {
        pushToast({
          title: 'Persona no longer exists',
          severity: 'warning',
        });
        return;
      }

      const timeZone = resolveBrowserTimeZone();
      let snapshot: StagedMomentRecall | null = null;

      if (authEnabled && authUser && dbHydrated) {
        const startResetGen = resetGenerationByPersonaRef.current.get(item.personaId) ?? 0;
        try {
          const aroundRes = await fetchDbMessagesAround(item.personaId, item.id, {
            before: 6,
            after: 6,
          });
          if ((resetGenerationByPersonaRef.current.get(item.personaId) ?? 0) !== startResetGen) {
            return;
          }
          snapshot = extractMomentRecall({
            targetMessageId: aroundRes.anchorMessageId,
            captions: aroundRes.messages,
            roomPersonaName: targetPersona.name,
            timeZone,
          });
        } catch (err) {
          pushToast({
            title: 'Could not load that message for recall',
            detail:
              err instanceof Error
                ? err.message
                : 'The message may have been deleted or could not be fetched.',
            severity: 'warning',
          });
          return;
        }
      } else {
        snapshot = extractMomentRecall({
          targetMessageId: item.id,
          captions: targetPersona.captions,
          roomPersonaName: targetPersona.name,
          timeZone,
        });
      }

      if (!snapshot) {
        pushToast({
          title: 'Message is no longer available to recall',
          severity: 'warning',
        });
        return;
      }

      closeGlobalSearch();
      setPinsDialogOpen(false);
      exitHistoricalJumpView();
      switchViewedPersonaOnly(item.personaId);
      setStagedRecallByPersona((prev) => ({
        ...prev,
        [item.personaId]: snapshot,
      }));
    },
    [
      activeCallPersonaId,
      authEnabled,
      authUser,
      dbHydrated,
      exitHistoricalJumpView,
      isCallActive,
      isDuplexMode,
      pushToast,
      switchViewedPersonaOnly,
    ]
  );

  const handleStageMomentRecall = useCallback(
    (
      targetPersonaId: string,
      targetMessageId: string,
      sourceCaptions: readonly CaptionEntry[]
    ) => {
      // Duplex 1 stays voice + 1 FPS video only; never stage recall while locked
      if (isCallActive && activeCallPersonaId === targetPersonaId && isDuplexMode) {
        return;
      }
      const targetPersona = personaStoreRef.current.personas.find((p) => p.id === targetPersonaId);
      if (!targetPersona) return;

      // Snapshot target + ±4 surrounding non-divider messages BEFORE exiting historicalJumpView
      const snapshot = extractMomentRecall({
        targetMessageId,
        captions: sourceCaptions,
        roomPersonaName: targetPersona.name,
        timeZone: resolveBrowserTimeZone(),
      });
      if (!snapshot) return;

      if (historicalJumpViewRef.current?.personaId === targetPersonaId) {
        exitHistoricalJumpView();
      }

      setStagedRecallByPersona((prev) => ({
        ...prev,
        [targetPersonaId]: snapshot,
      }));
    },
    [activeCallPersonaId, exitHistoricalJumpView, isCallActive, isDuplexMode]
  );

  const handleRemindStagedRecall = useCallback(
    (targetPersonaId: string) => {
      const stagedRecall = stagedRecallByPersonaRef.current[targetPersonaId] ?? null;
      if (!stagedRecall) return;

      // Strictly verify the active Live 1 call matches targetPersonaId before calling injectContextTurn,
      // so recalling inside another persona's Text DM while on a call with someone else stays isolated.
      const isTargetLive1Call =
        composerMode === 'live_call' &&
        !isDuplexMode &&
        activeCallPersonaId === targetPersonaId &&
        shouldAllowMidCallMessaging({
          isCallActive,
          callStatus: status,
          callPersonaId: activeCallPersonaId,
          viewedPersonaId: targetPersonaId,
        });

      if (isTargetLive1Call) {
        const injection = buildLiveRecallInjection({ recall: stagedRecall });
        const injected = liveCall.injectContextTurn(injection.liveText, {
          targetPersonaId,
          seedText: injection.seedText,
          activityLabel: 'Recalled past moment',
        });
        if (injected) {
          const recalledMoment = toCaptionRecalledMoment(stagedRecall);
          handleUpdatePersonaCaptions(targetPersonaId, (prev) =>
            appendRecalledMomentDivider(prev, recalledMoment)
          );
          setStagedRecallByPersona((prev) => ({
            ...prev,
            [targetPersonaId]: null,
          }));
          if (
            shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
              type: 'send_message',
              personaId: targetPersonaId,
            })
          ) {
            exitHistoricalJumpView();
          }
        }
        return;
      }

      if (composerMode === 'duplex_locked' && activeCallPersonaId === targetPersonaId) {
        return;
      }

      if (composerMode === 'text_dm') {
        const sent = sendOffCallTextChat(targetPersonaId, REMIND_TEXT_DM_PROMPT, {
          skipStagedImage: true,
        });
        if (
          sent &&
          shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
            type: 'send_message',
            personaId: targetPersonaId,
          })
        ) {
          exitHistoricalJumpView();
        }
      }
    },
    [
      activeCallPersonaId,
      composerMode,
      exitHistoricalJumpView,
      handleUpdatePersonaCaptions,
      isCallActive,
      isDuplexMode,
      liveCall,
      sendOffCallTextChat,
      status,
    ]
  );

  const sendTextMessage = useCallback(
    (text: string) => {
      const slashHandled = handleComposerSlashCommand(text);
      if (slashHandled !== null) {
        return slashHandled;
      }
      if (composerMode === 'live_call') {
        if (
          !shouldAllowMidCallMessaging({
            isCallActive,
            callStatus: status,
            callPersonaId: activeCallPersonaId,
            viewedPersonaId: activePersona.id,
          })
        ) {
          return false;
        }
        const liveCameoTargets = isDuplexMode
          ? []
          : resolveLiveCallCameoTargets({
              text,
              personas: personaStoreRef.current.personas,
              hostPersonaId: activePersona.id,
            });
        let sent = false;
        if (!isDuplexMode) {
          if (liveCameoTargets.length > 0) {
            sent = sendOffCallTextChat(activePersona.id, text, {
              liveCallCameoTargets: liveCameoTargets,
            });
          } else {
            const stagedImage = stagedTextChatImageByPersonaRef.current[activePersona.id] ?? null;
            const stagedRecall = stagedRecallByPersonaRef.current[activePersona.id] ?? null;
            const cleanedText = text.trim();

            if (stagedImage) {
              const parsed = parseImageDataUrl(stagedImage.fullDataUrl);
              if (!parsed) {
                pushToast({
                  title: 'Could not send attached image',
                  detail: 'Remove the attachment and try attaching the image again.',
                  severity: 'error',
                });
                return false;
              }
              const imageSent = sendImageFrame(parsed.data, {
                thumbnailDataUrl: stagedImage.thumbnailDataUrl,
                fullDataUrl: stagedImage.fullDataUrl,
                captionLabel: 'Shared an image',
                dimensionsLabel: `${stagedImage.width}×${stagedImage.height} JPEG`,
              });
              if (!imageSent) {
                return false;
              }
              setStagedTextChatImageByPersona((prev) => ({
                ...prev,
                [activePersona.id]: null,
              }));
              setCallImagesSentSeq((n) => n + 1);

              if (stagedRecall) {
                const note = cleanedText || 'Take a look at this image.';
                const injection = buildLiveRecallInjection({
                  recall: stagedRecall,
                  userNote: note,
                });
                const recalledMoment = toCaptionRecalledMoment(stagedRecall);
                const textSent = liveCall.sendTextMessage(note, {
                  recalledMoment,
                  recallLiveText: injection.liveText,
                  recallSeedText: injection.seedText,
                });
                if (textSent) {
                  setStagedRecallByPersona((prev) => ({
                    ...prev,
                    [activePersona.id]: null,
                  }));
                }
                sent = textSent;
              } else if (cleanedText) {
                sent = liveCall.sendTextMessage(cleanedText);
              } else {
                showToast(`Sent image (${stagedImage.width}×${stagedImage.height} JPEG)`);
                sent = true;
              }
            } else if (stagedRecall) {
              const injection = buildLiveRecallInjection({
                recall: stagedRecall,
                userNote: text,
              });
              const recalledMoment = toCaptionRecalledMoment(stagedRecall);
              sent = liveCall.sendTextMessage(text, {
                recalledMoment,
                recallLiveText: injection.liveText,
                recallSeedText: injection.seedText,
              });
              if (sent) {
                setStagedRecallByPersona((prev) => ({
                  ...prev,
                  [activePersona.id]: null,
                }));
              }
            } else {
              sent = liveCall.sendTextMessage(text);
            }
          }
        }
        if (
          sent &&
          shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
            type: 'send_message',
            personaId: activePersona.id,
          })
        ) {
          exitHistoricalJumpView();
        }
        return sent;
      }
      if (composerMode === 'text_dm') {
        const sent = sendOffCallTextChat(activePersona.id, text);
        if (
          sent &&
          shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
            type: 'send_message',
            personaId: activePersona.id,
          })
        ) {
          exitHistoricalJumpView();
        }
        return sent;
      }
      return false;
    },
    [
      activeCallPersonaId,
      activePersona.id,
      composerMode,
      exitHistoricalJumpView,
      handleComposerSlashCommand,
      isCallActive,
      isDuplexMode,
      liveCall,
      pushToast,
      sendImageFrame,
      sendOffCallTextChat,
      showToast,
      status,
    ]
  );

  const handleImageBlobSend = useCallback(
    async (blob: Blob, label: string) => {
      if (composerMode === 'live_call') {
        if (
          !shouldAllowMidCallMessaging({
            isCallActive,
            callStatus: status,
            callPersonaId: activeCallPersonaId,
            viewedPersonaId: activePersona.id,
          })
        ) {
          return;
        }
        try {
          const frame = await imageBlobToVisionFrame(blob);
          const sent = sendImageFrame(frame.base64, {
            thumbnailDataUrl: frame.thumbnailDataUrl,
            fullDataUrl: frame.dataUrl,
            captionLabel: label,
            dimensionsLabel: `${frame.width}×${frame.height} JPEG`,
          });
          if (sent) {
            if (
              shouldExitHistoricalJumpViewOnEvent(historicalJumpViewRef.current, {
                type: 'send_message',
                personaId: activePersona.id,
              })
            ) {
              exitHistoricalJumpView();
            }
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
        return;
      }

      if (composerMode === 'text_dm') {
        const targetId = activePersona.id;
        if (sendingTextChatIdsRef.current.has(targetId)) return;
        try {
          // Always compress via imageBlobToVisionFrame (768px max-edge JPEG) before staging/sending
          const frame = await imageBlobToVisionFrame(blob);
          setStagedTextChatImageByPersona((prev) => ({
            ...prev,
            [targetId]: {
              thumbnailDataUrl: frame.thumbnailDataUrl,
              fullDataUrl: frame.dataUrl,
              width: frame.width,
              height: frame.height,
            },
          }));
        } catch (err) {
          pushToast({
            title: 'Could not attach image',
            detail: err instanceof Error ? err.message : 'Try a PNG, JPEG, or WebP image.',
            severity: 'error',
          });
        }
      }
    },
    [
      activeCallPersonaId,
      activePersona.id,
      composerMode,
      exitHistoricalJumpView,
      isCallActive,
      pushToast,
      sendImageFrame,
      showToast,
      status,
    ]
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

  // Latch lazy modals once opened so chunks never load until first open, while preserving state on reopen
  useEffect(() => {
    setOpenedLazyModals((prev) => {
      const nextPersona = prev.persona || personaModalState.open;
      const nextMemory = prev.memory || memoryDrawerOpen;
      const nextSettings = prev.settings || settingsOpen;
      const nextStats = prev.stats || statsOpen;
      const nextGlobalSearch = prev.globalSearch || globalSearchOpen;
      const nextAdmin = prev.admin || adminOpen;
      const nextVisionTimeline = prev.visionTimeline || visionTimelineOpen;
      if (
        nextPersona === prev.persona &&
        nextMemory === prev.memory &&
        nextSettings === prev.settings &&
        nextStats === prev.stats &&
        nextGlobalSearch === prev.globalSearch &&
        nextAdmin === prev.admin &&
        nextVisionTimeline === prev.visionTimeline
      ) {
        return prev;
      }
      return {
        persona: nextPersona,
        memory: nextMemory,
        settings: nextSettings,
        stats: nextStats,
        globalSearch: nextGlobalSearch,
        admin: nextAdmin,
        visionTimeline: nextVisionTimeline,
      };
    });
  }, [
    adminOpen,
    globalSearchOpen,
    memoryDrawerOpen,
    personaModalState.open,
    settingsOpen,
    statsOpen,
    visionTimelineOpen,
  ]);

  // Global Ctrl+V image paste: sends immediately on connected Live 1 call, or stages compressed JPEG for off-call Text DM
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      if (
        workspaceBootView !== 'ready' ||
        (composerMode !== 'live_call' && composerMode !== 'text_dm') ||
        settingsOpen ||
        activityLogOpen ||
        memoryDrawerOpen ||
        statsOpen ||
        globalSearchOpen ||
        shortcutsLegendOpen ||
        personaStatsOpen ||
        visionTimelineOpen ||
        pinsDialogOpen ||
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
  }, [
    activityLogOpen,
    adminOpen,
    composerMode,
    globalSearchOpen,
    handleImageBlobSend,
    memoryDrawerOpen,
    personaModalState.open,
    personaStatsOpen,
    pinsDialogOpen,
    settingsOpen,
    shortcutsLegendOpen,
    statsOpen,
    visionTimelineOpen,
    workspaceBootView,
  ]);

  // Global Ctrl+K / Cmd+K shortcut for Discord-style Global Message Search
  useEffect(() => {
    const handleGlobalSearchShortcut = (event: KeyboardEvent) => {
      if (workspaceBootView !== 'ready') {
        return;
      }
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.key.toLowerCase() !== 'k'
      ) {
        return;
      }

      // Never steal Ctrl+K when another modal, drawer, or native lightbox <dialog> is open
      if (
        settingsOpen ||
        activityLogOpen ||
        memoryDrawerOpen ||
        statsOpen ||
        shortcutsLegendOpen ||
        personaStatsOpen ||
        visionTimelineOpen ||
        pinsDialogOpen ||
        adminOpen ||
        personaModalState.open
      ) {
        return;
      }

      const otherOpenDialog = document.querySelector(
        'dialog[open]:not([data-testid="global-search-modal"])'
      );
      if (otherOpenDialog) {
        return;
      }

      const targetEl = event.target as HTMLElement | null;
      if (!globalSearchOpen && targetEl?.closest('[role="dialog"], dialog')) {
        return;
      }

      event.preventDefault();
      setGlobalSearchState((prev) =>
        prev.open
          ? { ...prev, open: false }
          : { open: true, personaId: 'all', openSeq: prev.openSeq + 1 }
      );
    };

    window.addEventListener('keydown', handleGlobalSearchShortcut);
    return () => window.removeEventListener('keydown', handleGlobalSearchShortcut);
  }, [
    activityLogOpen,
    adminOpen,
    globalSearchOpen,
    memoryDrawerOpen,
    personaModalState.open,
    personaStatsOpen,
    pinsDialogOpen,
    settingsOpen,
    shortcutsLegendOpen,
    statsOpen,
    visionTimelineOpen,
    workspaceBootView,
  ]);

  // Global keyboard shortcuts: M mute, Space PTT, F Voice FX bypass, Alt+M Living Memory, Shift+? Legend
  // (Explicitly NO bare V or S to avoid accidental screen-share picker popups.)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (workspaceBootView !== 'ready') {
        return;
      }
      if (isTypingTarget(event.target)) return;

      const anyOtherModalOpen =
        settingsOpen ||
        activityLogOpen ||
        statsOpen ||
        globalSearchOpen ||
        personaStatsOpen ||
        visionTimelineOpen ||
        pinsDialogOpen ||
        adminOpen ||
        personaModalState.open;

      // Alt+M: Toggle Living Memory drawer (allowed to close itself when already open)
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key.toLowerCase() === 'm'
      ) {
        if (anyOtherModalOpen || shortcutsLegendOpen) return;
        if (event.repeat) return;
        event.preventDefault();
        setMemoryDrawerOpen((open) => !open);
        return;
      }

      // Shift+?: Toggle keyboard shortcuts legend (allowed to close itself when already open)
      if (
        event.key === '?' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        if (anyOtherModalOpen || memoryDrawerOpen) return;
        if (event.repeat) return;
        event.preventDefault();
        setShortcutsLegendOpen((open) => !open);
        return;
      }

      if (anyOtherModalOpen || memoryDrawerOpen || shortcutsLegendOpen) {
        return;
      }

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

      // Alt+P: Pin/Unpin active call persona's latest finalized reply (active call only)
      if (
        isCallActive &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'p'
      ) {
        if (event.repeat) return;
        event.preventDefault();
        void handlePinLatestCallCaption();
        return;
      }

      // F: Toggle active call Voice FX On/Bypass (active call only)
      if (
        isCallActive &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'f'
      ) {
        if (event.repeat) return;
        event.preventDefault();
        handleToggleActiveCallVoiceFxBypass();
        return;
      }

      if (
        !pushToTalkEnabled &&
        event.key.toLowerCase() === 'm' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (event.repeat) return;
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
    globalSearchOpen,
    handlePinLatestCallCaption,
    handleToggleActiveCallVoiceFxBypass,
    isCallActive,
    memoryDrawerOpen,
    personaModalState.open,
    personaStatsOpen,
    pinsDialogOpen,
    pushToTalkEnabled,
    setPttHolding,
    settingsOpen,
    shortcutsLegendOpen,
    statsOpen,
    toggleMute,
    visionTimelineOpen,
    workspaceBootView,
  ]);

  const handleCallToggle = useCallback(() => {
    if (isCallActive) {
      endCall();
    } else {
      void startCall();
    }
  }, [endCall, isCallActive, startCall]);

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
    extractSpokenCaptions(
      activePersona.captions.filter((entry) => !entry.cameoSpeaker),
      MAX_CONSOLIDATION_TRANSCRIPT_LINES
    ).length >= 2;

  const isSyncedDbMode = Boolean(authEnabled && authUser && dbHydrated);
  const activePersonaLoadedCaptionIds = useMemo(
    () => new Set(activePersona.captions.map((c) => c.id)),
    [activePersona.captions]
  );
  const activePersonaPinnedMessages = useMemo(() => {
    const raw = pinnedMessagesByPersona[activePersona.id] ?? [];
    return isSyncedDbMode ? raw : pruneOrphanedLocalPins(raw, activePersona.captions);
  }, [activePersona.captions, activePersona.id, isSyncedDbMode, pinnedMessagesByPersona]);
  const pinningMessageIdSet = useMemo(() => new Set(pinningMessageIds), [pinningMessageIds]);
  const prevCallActiveForStatsRef = useRef(isCallActive);

  // Hydrate lightweight all-time stats once on DB login and refresh shortly after a call ends
  useEffect(() => {
    if (!isSyncedDbMode) {
      setCachedAllTimeStats(null);
      return;
    }
    let cancelled = false;
    const tz = (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } catch {
        return 'UTC';
      }
    })();
    void fetchDbStats({ range: 'all', timeZone: tz })
      .then((data) => {
        if (!cancelled) {
          setCachedAllTimeStats(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isSyncedDbMode]);

  useEffect(() => {
    const wasActive = prevCallActiveForStatsRef.current;
    prevCallActiveForStatsRef.current = isCallActive;
    if (!wasActive || isCallActive || !isSyncedDbMode) return;

    let cancelled = false;
    const tz = (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } catch {
        return 'UTC';
      }
    })();
    const timer = window.setTimeout(() => {
      void fetchDbStats({ range: 'all', timeZone: tz })
        .then((data) => {
          if (!cancelled) {
            setCachedAllTimeStats(data);
          }
        })
        .catch(() => {});
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isCallActive, isSyncedDbMode]);

  const handleStatsSnapshotLoaded = useCallback((loaded: UserStatsResponse) => {
    if (loaded.timeframe === 'all') {
      setCachedAllTimeStats(loaded);
    }
  }, []);

  const localAllTimeStats = useMemo(
    () =>
      isSyncedDbMode
        ? null
        : computeClientFallbackStats(personaStore.personas, memoryStore, new Date(), {
            timeframe: 'all',
          }),
    [isSyncedDbMode, memoryStore, personaStore.personas]
  );

  const activePersonaHeaderStats = useMemo(
    () =>
      extractActivePersonaStats(
        isSyncedDbMode ? cachedAllTimeStats : localAllTimeStats,
        activePersona
      ),
    [activePersona, cachedAllTimeStats, isSyncedDbMode, localAllTimeStats]
  );

  const headerPersonaStatsLabel = formatHeaderPersonaStatsLabel(
    activePersonaHeaderStats.totalDurationSeconds
  );

  const statsModalPersona = useMemo(() => {
    if (!personaStatsTargetId) return activePersona;
    return personaStore.personas.find((p) => p.id === personaStatsTargetId) ?? activePersona;
  }, [activePersona, personaStatsTargetId, personaStore.personas]);

  const modalEditingPersonaStatsLabel = useMemo(() => {
    const target = personaModalState.editing;
    if (!target) return undefined;
    const stats = extractActivePersonaStats(
      isSyncedDbMode ? cachedAllTimeStats : localAllTimeStats,
      target
    );
    return formatHeaderPersonaStatsLabel(stats.totalDurationSeconds);
  }, [cachedAllTimeStats, isSyncedDbMode, localAllTimeStats, personaModalState.editing]);

  // Track wide-desktop (>= 1280px / xl:) media query safely for Dock Right split vision mode
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(`(min-width: ${VISION_SPLIT_MIN_VIEWPORT_PX}px)`);
    const updateMatches = (matches: boolean) => {
      setIsWideDesktop(matches);
    };
    updateMatches(mql.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      updateMatches(event.matches);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql.removeEventListener('change', handleChange);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(handleChange);
      return () => mql.removeListener(handleChange);
    }
  }, []);

  // Persist vision layout preference once finalized (skip per-frame writes while actively dragging)
  useEffect(() => {
    if (!visionLayoutMountedRef.current) {
      visionLayoutMountedRef.current = true;
      return;
    }
    if (isDraggingVisionSplit) return;
    saveVisionLayout(visionLayout);
  }, [isDraggingVisionSplit, visionLayout]);

  const handleToggleVisionDock = useCallback(() => {
    setVisionLayout((prev) => ({
      ...prev,
      mode: prev.mode === 'dock-right' ? 'stack' : 'dock-right',
    }));
  }, []);

  const handleVisionSplitPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors on synthetic pointer events
    }
    isDraggingVisionSplitRef.current = true;
    setIsDraggingVisionSplit(true);
  }, []);

  const handleVisionSplitPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDraggingVisionSplitRef.current) return;
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const nextPct = computeSplitWidthFromPointer({
      clientX: event.clientX,
      containerLeft: rect.left,
      containerWidth: rect.width,
    });
    setVisionLayout((prev) =>
      prev.rightWidthPct === nextPct ? prev : { ...prev, rightWidthPct: nextPct }
    );
  }, []);

  const handleVisionSplitPointerEnd = useCallback(() => {
    if (!isDraggingVisionSplitRef.current) return;
    isDraggingVisionSplitRef.current = false;
    setIsDraggingVisionSplit(false);
  }, []);

  const handleVisionSplitDoubleClick = useCallback(() => {
    setVisionLayout((prev) =>
      prev.rightWidthPct === DEFAULT_VISION_RIGHT_WIDTH_PCT
        ? prev
        : { ...prev, rightWidthPct: DEFAULT_VISION_RIGHT_WIDTH_PCT }
    );
  }, []);

  const handleVisionSplitKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const step = event.shiftKey
      ? VISION_SPLIT_KEYBOARD_LARGE_STEP_PCT
      : VISION_SPLIT_KEYBOARD_STEP_PCT;
    setVisionLayout((prev) => {
      const nextPct = stepSplitWidthByKeyboard(prev.rightWidthPct, event.key, step);
      if (nextPct === null || nextPct === prev.rightWidthPct) return prev;
      return { ...prev, rightWidthPct: nextPct };
    });
  }, []);

  const isVisionStageActive = isViewingCallPersona && watchSource !== null;
  const isVisionSplitActive = resolveVisionSplitActive({
    isVisionStageActive,
    mode: visionLayout.mode,
    isWideDesktop,
  });

  useEffect(() => {
    if (!isVisionSplitActive && isDraggingVisionSplitRef.current) {
      isDraggingVisionSplitRef.current = false;
      setIsDraggingVisionSplit(false);
    }
  }, [isVisionSplitActive]);

  const activePersonaVisionFrames = useMemo(
    () => getVisionHistoryForPersona(visionHistoryByPersona, activePersona.id),
    [activePersona.id, visionHistoryByPersona]
  );
  const callPersonaVisionFrames = useMemo(
    () => getVisionHistoryForPersona(visionHistoryByPersona, resolvedCallPersona.id),
    [resolvedCallPersona.id, visionHistoryByPersona]
  );
  const callVisionContextOptions = useMemo(
    () =>
      resolveVisionFrameContextOptions({
        isCallActive,
        isDuplexMode,
        callPersonaId: resolvedCallPersona.id,
        targetPersonaId: resolvedCallPersona.id,
        liveContextPersonaId: liveCall.liveContextState.personaId,
        sessionStartedAtMs: liveCall.liveContextState.sessionStartedAtMs,
        lastCompressionAtMs: liveCall.liveContextState.lastCompression?.atMs ?? null,
      }),
    [
      isCallActive,
      isDuplexMode,
      liveCall.liveContextState.lastCompression?.atMs,
      liveCall.liveContextState.personaId,
      liveCall.liveContextState.sessionStartedAtMs,
      resolvedCallPersona.id,
    ]
  );
  const activeVisionContextOptions = useMemo(
    () =>
      resolveVisionFrameContextOptions({
        isCallActive,
        isDuplexMode,
        callPersonaId: activeCallPersonaId,
        targetPersonaId: activePersona.id,
        liveContextPersonaId: liveCall.liveContextState.personaId,
        sessionStartedAtMs: liveCall.liveContextState.sessionStartedAtMs,
        lastCompressionAtMs: liveCall.liveContextState.lastCompression?.atMs ?? null,
      }),
    [
      activeCallPersonaId,
      activePersona.id,
      isCallActive,
      isDuplexMode,
      liveCall.liveContextState.lastCompression?.atMs,
      liveCall.liveContextState.personaId,
      liveCall.liveContextState.sessionStartedAtMs,
    ]
  );
  const activeContextBoundary = useMemo(
    () =>
      computeContextWindowBoundary({
        captions: activePersona.captions,
        composerMode,
        isViewingActiveLive1: isViewingCallPersona && !isDuplexMode && status !== 'idle',
        viewedPersonaId: activePersona.id,
        liveContextState: liveCall.liveContextState,
      }),
    [
      activePersona.captions,
      activePersona.id,
      composerMode,
      isDuplexMode,
      isViewingCallPersona,
      liveCall.liveContextState,
      status,
    ]
  );

  const modeSwitcherControl = useMemo(
    () => (
      <div
        role="group"
        aria-label="Voice engine mode"
        data-testid="mode-quick-switcher"
        className="inline-flex h-8 shrink-0 items-center rounded-full border border-hairline bg-canvas/80 p-0.5 text-xs font-medium"
      >
        <button
          type="button"
          onClick={() => handleQuickSwitchMode('live')}
          aria-pressed={!viewedIsDuplexMode}
          title="Live 1: voice, hybrid text, memory & web search"
          className={`inline-flex h-7 items-center rounded-full px-2.5 transition-colors whitespace-nowrap ${
            !viewedIsDuplexMode
              ? 'bg-elevated-2 text-white shadow-xs'
              : 'text-[#8B909A] hover:text-[#DBDEE1]'
          }`}
        >
          Live 1
        </button>
        <button
          type="button"
          onClick={() => handleQuickSwitchMode('duplex')}
          aria-pressed={viewedIsDuplexMode}
          title="Duplex 1: full-duplex voice + 1 FPS live screen share"
          className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 transition-colors whitespace-nowrap ${
            viewedIsDuplexMode
              ? 'bg-[#5865F2]/25 text-[#D8DCFF] shadow-xs'
              : 'text-[#8B909A] hover:text-[#DBDEE1]'
          }`}
        >
          <Zap
            className={`h-3 w-3 shrink-0 ${viewedIsDuplexMode ? 'text-[#9BA6FA]' : 'text-[#6E737E]'}`}
            aria-hidden="true"
          />
          <span>Duplex 1</span>
        </button>
      </div>
    ),
    [handleQuickSwitchMode, viewedIsDuplexMode]
  );

  const activeContextInjectionPreview = useMemo(() => {
    const previewNow = contextPreviewOpen ? new Date(contextPreviewOpenedAtMs) : new Date();
    const isViewedInActiveCall = Boolean(isCallActive && activeCallPersonaId === activePersona.id);
    return buildMemoryInjectionPreview({
      now: previewNow,
      timeZone: resolveClientTimeZone(),
      memoryEnabled: activeMemoryBundle.memory.memoryEnabled !== false,
      globalMemory: memoryStore.global.content,
      aboutYouProfile: memoryStore.global.profile,
      personaMemory: activeMemoryBundle.memory.content,
      useGlobalMemory: activeMemoryBundle.memory.useGlobalMemory,
      injectRecaps: activeMemoryBundle.memory.injectRecaps,
      todayArcEnabled,
      todayArc: activeMemoryBundle.todayArc,
      isInActiveCall: isViewedInActiveCall,
      callStartedAtMs: isViewedInActiveCall ? activeCallStartedAtMs : null,
      recentSummaries: activeMemoryBundle.summaries,
    });
  }, [
    activeCallPersonaId,
    activeCallStartedAtMs,
    activeMemoryBundle.memory.content,
    activeMemoryBundle.memory.injectRecaps,
    activeMemoryBundle.memory.memoryEnabled,
    activeMemoryBundle.memory.useGlobalMemory,
    activeMemoryBundle.summaries,
    activeMemoryBundle.todayArc,
    activePersona.id,
    contextPreviewOpen,
    contextPreviewOpenedAtMs,
    isCallActive,
    memoryStore.global.content,
    memoryStore.global.profile,
    todayArcEnabled,
  ]);

  const preCallContextDetails = useMemo<PreCallContextDetails | null>(() => {
    if (!contextPreviewOpen) return null;
    const now = new Date(contextPreviewOpenedAtMs);
    const tz = resolveClientTimeZone();
    const isSyncedDb = Boolean(authEnabled && authUser && dbHydrated);
    const engine: 'live' | 'duplex' = activePersona.mode === 'duplex' ? 'duplex' : 'live';
    const lastMessageAt = getLatestSavedMessageTimestamp(activePersona.captions);
    const timeAndGap = buildTimeAndGapContextSummary({
      now,
      timeZone: tz,
      lastMessageAt,
      includeGap: true,
    });
    const preparedSeed =
      engine === 'duplex'
        ? null
        : prepareLiveSeedCaptionsForStart(activePersona.captions, {
            now,
            timeZone: tz,
            personaName: activePersona.name,
            maxLines: 30,
          });
    const seededLines = preparedSeed ? preparedSeed.displayLines : [];
    const composedBase = composeSystemInstructionWithMemory({
      baseInstruction: activePersona.systemInstruction,
      personaName: activePersona.name,
      now,
      timeZone: tz,
      lastMessageAt,
      memoryEnabled: activeMemoryBundle.memory.memoryEnabled !== false,
      globalMemory: memoryStore.global.content,
      aboutYouProfile: memoryStore.global.profile,
      personaMemory: activeMemoryBundle.memory.content,
      useGlobalMemory: activeMemoryBundle.memory.useGlobalMemory,
      injectRecaps: activeMemoryBundle.memory.injectRecaps,
      todayArcEnabled,
      todayArc: activeMemoryBundle.todayArc,
      isInActiveCall: false,
      recentSummaries: activeMemoryBundle.summaries,
    });
    const localCameoBlock =
      engine === 'live' && !isSyncedDb
        ? buildLocalOutboundBlock(personaStore.personas, activePersona.id, {
            now,
            timeZone: tz,
            lastPrivateDmAt: lastMessageAt,
          })
        : '';
    const effectiveSystemInstruction = localCameoBlock
      ? `${composedBase}\n\n${localCameoBlock}`
      : composedBase;

    return {
      engine,
      capturedAtMs: now.getTime(),
      timeAnchorLine: timeAndGap.currentTimeLine,
      gapAnchorLine: timeAndGap.gapLine,
      lastMessageAtMs: timeAndGap.lastMessageAtMs,
      seededLines,
      seededEstimatedTokens: estimateSeededChatTokens(seededLines, 'resume_call'),
      seedGapKind: preparedSeed ? preparedSeed.gapKind : 'none',
      effectiveSystemInstruction,
      effectiveSystemPromptTokens: estimateTextTokens(effectiveSystemInstruction),
      hasCameoContinuity: Boolean(localCameoBlock),
      mayFetchDbCameoContinuity: engine === 'live' && isSyncedDb,
    };
  }, [
    activeMemoryBundle.memory.content,
    activeMemoryBundle.memory.injectRecaps,
    activeMemoryBundle.memory.memoryEnabled,
    activeMemoryBundle.memory.useGlobalMemory,
    activeMemoryBundle.summaries,
    activeMemoryBundle.todayArc,
    activePersona.captions,
    activePersona.id,
    activePersona.mode,
    activePersona.name,
    activePersona.systemInstruction,
    authEnabled,
    authUser,
    contextPreviewOpen,
    contextPreviewOpenedAtMs,
    dbHydrated,
    memoryStore.global.content,
    memoryStore.global.profile,
    personaStore.personas,
    todayArcEnabled,
  ]);

  useEffect(() => {
    setContextPreviewOpen(false);
    setMobileMoreOpen(false);
  }, [activePersona.id]);

  const activeSessionContextSnapshotForViewed = useMemo(
    () =>
      isViewingCallPersona &&
      activeCallContextSnapshot &&
      activeCallContextSnapshot.personaId === activePersona.id
        ? activeCallContextSnapshot
        : null,
    [activeCallContextSnapshot, activePersona.id, isViewingCallPersona]
  );

  const hasActiveSessionContextDrift = useMemo(() => {
    if (!activeSessionContextSnapshotForViewed) return false;
    return diffMemoryInjectionPreviews(
      activeSessionContextSnapshotForViewed.preview,
      activeContextInjectionPreview
    ).hasChanges;
  }, [activeContextInjectionPreview, activeSessionContextSnapshotForViewed]);

  const handleToggleContextPreview = useCallback((triggerEl: HTMLElement) => {
    setContextPreviewAnchorEl(triggerEl);
    setContextPreviewOpen((prev) => {
      const next = !prev;
      if (next) {
        setContextPreviewOpenedAtMs(Date.now());
      }
      return next;
    });
  }, []);

  const handleOpenContextPreviewFromMobileMore = useCallback(() => {
    const anchor = mobileMoreButtonRef.current;
    if (anchor) {
      setContextPreviewAnchorEl(anchor);
    }
    setContextPreviewOpenedAtMs(Date.now());
    setContextPreviewOpen(true);
  }, []);

  const contextPeekMeta = useMemo(() => {
    const displayedPreview = activeSessionContextSnapshotForViewed
      ? activeSessionContextSnapshotForViewed.preview
      : activeContextInjectionPreview;
    const hasArcBeats = displayedPreview.todayArcBeatCount > 0;
    const isMemOff = !displayedPreview.memoryEnabled;
    const tokCount = displayedPreview.estimatedTokens;
    const compactTokLabel = isMemOff ? 'Off' : tokCount > 0 ? `~${tokCount}t` : '0t';

    const inLive1Call = Boolean(isViewingCallPersona && !isDuplexMode);
    const liveWipeAtMs = inLive1Call ? liveCall.compressionStats.lastWipe?.atMs ?? null : null;
    const liveRefreshStatus = inLive1Call ? liveCall.lastArcRefresh : null;
    const isRefreshQueued = inLive1Call && liveRefreshStatus?.status === 'queued';
    const isWipedSinceRefresh = Boolean(
      inLive1Call &&
        liveWipeAtMs !== null &&
        (!liveRefreshStatus?.refreshedAtMs || liveWipeAtMs > liveRefreshStatus.refreshedAtMs)
    );
    const isRefreshedAfterWipe = Boolean(
      inLive1Call &&
        liveRefreshStatus?.refreshedAtMs &&
        (liveWipeAtMs === null || liveRefreshStatus.refreshedAtMs >= liveWipeAtMs)
    );

    const showAmberTone = isViewingCallPersona
      ? isWipedSinceRefresh || hasActiveSessionContextDrift
      : hasArcBeats;
    const dotClass = isRefreshQueued
      ? 'bg-[#8E9BFF] animate-pulse'
      : showAmberTone
        ? 'bg-[#F0B232]'
        : isRefreshedAfterWipe
          ? 'bg-[#57F287]'
          : hasArcBeats
            ? 'bg-[#F0B232]'
            : null;

    const tone: MobileContextPillTone = isRefreshQueued
      ? 'indigo'
      : showAmberTone
        ? 'amber'
        : isRefreshedAfterWipe
          ? 'emerald'
          : isMemOff
            ? 'muted'
            : 'default';

    const triggerTitle = isViewingCallPersona
      ? isRefreshQueued
        ? 'Active call context (mid-call refresh queued)'
        : isWipedSinceRefresh
          ? 'Active call context (14k→8k wipe occurred — click to inspect)'
          : hasActiveSessionContextDrift
            ? 'Active call context (live memory changed since Start Call)'
            : 'Inspect active call Living Memory & Today’s Arc snapshot'
      : 'Preview exact Living Memory injected at Start Call';

    return {
      compactTokLabel,
      dotClass,
      tone,
      isRefreshQueued,
      showAmberTone,
      isRefreshedAfterWipe,
      isMemOff,
      triggerTitle,
    };
  }, [
    activeContextInjectionPreview,
    activeSessionContextSnapshotForViewed,
    hasActiveSessionContextDrift,
    isDuplexMode,
    isViewingCallPersona,
    liveCall.compressionStats.lastWipe?.atMs,
    liveCall.lastArcRefresh,
  ]);

  const contextPeekTrigger = useMemo(() => {
    const {
      compactTokLabel,
      dotClass,
      isRefreshQueued,
      showAmberTone,
      isRefreshedAfterWipe,
      isMemOff,
      triggerTitle,
    } = contextPeekMeta;

    return (
      <button
        type="button"
        onClick={(e) => handleToggleContextPreview(e.currentTarget)}
        aria-expanded={contextPreviewOpen}
        aria-haspopup="true"
        data-context-preview-trigger="true"
        data-testid="precall-context-peek-trigger"
        title={triggerTitle}
        className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-2 font-mono text-[10px] font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:gap-1.5 sm:px-2.5 sm:text-[11px] ${
          contextPreviewOpen
            ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF]'
            : isRefreshQueued
              ? 'border-[#5865F2]/45 bg-[#1B1F36]/90 text-[#D8DCFF] hover:border-[#5865F2]/70'
              : showAmberTone
                ? 'border-[#F0B232]/40 bg-[#262014]/85 text-[#FCE4B3] hover:border-[#F0B232]/60 hover:bg-[#312817]'
                : isRefreshedAfterWipe
                  ? 'border-[#23A55A]/40 bg-[#14241B]/85 text-[#8CF5AE] hover:border-[#23A55A]/60'
                  : isMemOff
                    ? 'border-hairline bg-canvas/70 text-[#80848E] hover:bg-white/[0.06] hover:text-[#DBDEE1]'
                    : 'border-hairline bg-white/[0.03] text-[#B5BAC1] hover:border-[#5865F2]/40 hover:bg-white/[0.08] hover:text-[#F2F3F5]'
        }`}
      >
        {dotClass && (
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
          />
        )}
        <span className="hidden sm:inline">Ctx · </span>
        <span>{compactTokLabel}</span>
      </button>
    );
  }, [contextPeekMeta, contextPreviewOpen, handleToggleContextPreview]);

  const idleComposerAccessory = useMemo(
    () =>
      !isCallActive ? (
        <>
          {modeSwitcherControl}
          <button
            type="button"
            onClick={handleCallToggle}
            data-testid="idle-start-call-button"
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#23A55A] px-3.5 text-sm font-semibold text-white shadow-[0_4px_16px_rgba(35,165,90,0.28)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap sm:px-4"
          >
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Start Call</span>
          </button>
        </>
      ) : isBrowsingOtherDuringCall ? (
        <>{modeSwitcherControl}</>
      ) : null,
    [handleCallToggle, isBrowsingOtherDuringCall, isCallActive, modeSwitcherControl]
  );

  const handleOpenGlobalSearch = useCallback(() => {
    setGlobalSearchState((prev) => ({
      open: true,
      personaId: 'all',
      openSeq: prev.openSeq + 1,
    }));
  }, []);
  const handleOpenTranscriptSearch = useCallback((personaId: string) => {
    setGlobalSearchState((prev) => ({
      open: true,
      personaId,
      openSeq: prev.openSeq + 1,
    }));
  }, []);
  const handleOpenStats = useCallback(() => setStatsOpen(true), []);
  const handleOpenAdmin = useCallback(() => setAdminOpen(true), []);
  const handleCloseMobileSidebar = useCallback(() => setMobilePersonasOpen(false), []);
  const handleCreatePersona = useCallback(
    () => setPersonaModalState({ open: true, editing: null, initialTab: 'custom' }),
    []
  );
  const handleCreatePersonaFromTemplate = useCallback(
    () => setPersonaModalState({ open: true, editing: null, initialTab: 'templates' }),
    []
  );
  const handleEditPersona = useCallback(
    (persona: Persona) =>
      setPersonaModalState({ open: true, editing: persona, initialTab: 'custom' }),
    []
  );
  const handleOpenGroupOrganizer = useCallback(
    (options?: { initialGroupName?: string | null; mode?: 'assign' | 'sync_members' }) =>
      setGroupOrganizerState({
        open: true,
        initialGroupName: options?.initialGroupName ?? null,
        mode: options?.mode ?? 'assign',
      }),
    []
  );
  const handleSidebarLogout = useCallback(() => {
    void handleLogout();
  }, [handleLogout]);
  const handleReconnectMicClick = useCallback(() => {
    void reconnectMic();
  }, [reconnectMic]);
  const handleSwitchWatchScreenClick = useCallback(() => {
    void switchWatchScreen();
  }, [switchWatchScreen]);
  const handleFlipWatchCameraClick = useCallback(() => {
    void flipWatchCamera();
  }, [flipWatchCamera]);
  const handleClearCallVisionHistory = useCallback(() => {
    handleClearVisionHistory(resolvedCallPersona.id, resolvedCallPersona.name);
  }, [handleClearVisionHistory, resolvedCallPersona.id, resolvedCallPersona.name]);
  const handleLoadActiveOlderMessages = useCallback(
    () => handleLoadOlderMessages(activePersonaRef.current.id),
    [handleLoadOlderMessages]
  );
  const handleClearActiveStagedImage = useCallback(() => {
    const id = activePersonaRef.current.id;
    setStagedTextChatImageByPersona((prev) => ({ ...prev, [id]: null }));
  }, []);
  const handleRecallActiveMoment = useCallback(
    (messageId: string, sourceCaptions: readonly CaptionEntry[]) =>
      handleStageMomentRecall(activePersonaRef.current.id, messageId, sourceCaptions),
    [handleStageMomentRecall]
  );
  const handleRemindActiveStagedRecall = useCallback(
    () => handleRemindStagedRecall(activePersonaRef.current.id),
    [handleRemindStagedRecall]
  );
  const handleClearActiveStagedRecall = useCallback(() => {
    const id = activePersonaRef.current.id;
    setStagedRecallByPersona((prev) => ({ ...prev, [id]: null }));
  }, []);
  const handleStartActiveCall = useCallback(() => {
    void startCall();
  }, [startCall]);
  const handleConfirmActiveSwitchCall = useCallback(() => {
    void handleConfirmSwitchCall(activePersonaRef.current);
  }, [handleConfirmSwitchCall]);
  const handleOpenVisionTimeline = useCallback(() => setVisionTimelineOpen(true), []);
  const handleSelectPersonaFromStats = useCallback((personaId: string) => {
    const exists = personaStoreRef.current.personas.some((p) => p.id === personaId);
    if (!exists) return;
    setPersonaStatsTargetId(personaId);
    setStatsOpen(false);
    setPersonaStatsOpen(true);
  }, []);
  const isActivePersonaDuplexLocked = Boolean(
    isCallActive && activeCallPersonaId === activePersona.id && isDuplexMode
  );
  const handleAttachVisionFrame = useCallback(
    (frame: VisionFrameActionTarget) => {
      if (isActivePersonaDuplexLocked) return;
      const staged = buildStagedImageFromVisionFrame(frame);
      if (!staged) {
        showToast('Could not attach vision frame.');
        return;
      }
      const targetPersonaId = activePersonaRef.current.id;
      setStagedTextChatImageByPersona((prev) => ({
        ...prev,
        [targetPersonaId]: staged,
      }));
      showToast(`Attached frame #${frame.frameNumber} to composer`);
    },
    [isActivePersonaDuplexLocked, showToast]
  );
  const handleToggleActivePinMessage = useCallback(
    (entry: CaptionEntry) => {
      void handleTogglePinMessage(activePersonaRef.current.id, entry);
    },
    [handleTogglePinMessage]
  );
  const handleOpenPinsDialog = useCallback(() => setPinsDialogOpen(true), []);
  const handleRequestActiveLockedClearChat = useCallback(
    () => openPasswordConfirmForPersona('clear_chat', activePersonaRef.current),
    [openPasswordConfirmForPersona]
  );
  const handleRequestActiveLockedFullReset = useCallback(
    () => openPasswordConfirmForPersona('full_reset', activePersonaRef.current),
    [openPasswordConfirmForPersona]
  );
  const handleUploadActiveImage = useCallback(
    (file: File) => {
      void handleImageBlobSend(file, 'Shared an image');
    },
    [handleImageBlobSend]
  );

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

  if (workspaceBootView !== 'ready') {
    return (
      <WorkspaceBootShell
        mode={workspaceBootView}
        authUser={authEnabled ? authUser : null}
        snowfallEnabled={snowfallEnabled}
        errorMessage={dbHydrationError}
        onRetry={handleRetryDbHydration}
        onLogout={authEnabled ? () => void handleLogout() : undefined}
      />
    );
  }

  const isEmptyChat = activePersona.captions.length === 0;

  const activeVoiceFxSummary = formatVoiceFxSummaryBadge(effectiveCallVoiceFx);
  const isAiVolumeBoosted = aiVolume > 1;
  const aiVolumePercent = Math.round(aiVolume * 100);
  const compactVolumeControl = (
    <div className="flex shrink-0 items-center gap-1">
      <div
        className={`flex h-8 shrink-0 items-center gap-1 rounded-full border px-1.5 transition-colors sm:gap-1.5 sm:px-2.5 ${
          isAiVolumeBoosted
            ? 'border-[#F0B232]/45 bg-[#261E0F]/80'
            : 'border-hairline bg-elevated'
        }`}
        title={
          isAiVolumeBoosted
            ? `AI Volume: ${aiVolumePercent}% (boosted up to +3.5 dB — may clip loud audio). Double-click slider to reset to 100%.`
            : `AI Volume: ${aiVolumePercent}%. Double-click slider to reset to 100%.`
        }
      >
        <button
          type="button"
          onClick={handleToggleAiVolumeMute}
          aria-label={aiVolume === 0 ? 'Unmute AI audio' : 'Mute AI audio'}
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:text-[#F2F3F5] ${
            isAiVolumeBoosted ? 'text-[#F6C860]' : 'text-[#949BA4]'
          }`}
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
          max={150}
          step={1}
          value={aiVolumePercent}
          onChange={(e) => handleChangeAiVolume(Number(e.target.value) / 100)}
          onDoubleClick={() => handleChangeAiVolume(AI_VOLUME_DEFAULT)}
          title={
            isAiVolumeBoosted
              ? `Boosted (${aiVolumePercent}%) — high levels may clip. Double-click to snap to 100%.`
              : 'AI voice volume (0–150%). Double-click to snap to 100%.'
          }
          aria-label="AI voice volume"
          className={`h-1 w-12 cursor-pointer sm:w-28 md:w-32 ${
            isAiVolumeBoosted ? 'accent-[#F0B232]' : 'accent-[#5865F2]'
          }`}
        />
        <span
          aria-hidden="true"
          className={`min-w-[4ch] shrink-0 select-none text-right font-mono text-[11px] leading-none tabular-nums ${
            aiVolume === 0
              ? 'text-[#F2797D]'
              : isAiVolumeBoosted
                ? 'text-[#F6C860]'
                : 'text-[#B5BAC1]'
          }`}
        >
          {aiVolumePercent}%
        </span>
      </div>

      {isCallActive && (
        <button
          type="button"
          onClick={(e) => {
            if (e.shiftKey) {
              e.preventDefault();
              handleToggleActiveCallVoiceFxBypass();
              return;
            }
            handleToggleVoiceFxPopover(e.currentTarget);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            handleToggleActiveCallVoiceFxBypass();
          }}
          aria-expanded={voiceFxPopoverOpen}
          aria-haspopup="dialog"
          aria-label={`Voice FX for ${resolvedCallPersona.name} (${activeVoiceFxSummary})`}
          title={`Voice FX · ${resolvedCallPersona.name}: ${activeVoiceFxSummary} (Shift/Right-click: Bypass [F])`}
          data-voice-fx-trigger="true"
          data-testid="dock-voice-fx-button"
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
            effectiveCallVoiceFx.enabled
              ? 'border-[#5865F2]/55 bg-[#5865F2]/20 text-[#C5CCFF] hover:bg-[#5865F2]/30'
              : voiceFxPopoverOpen
                ? 'border-[#4E5058] bg-elevated-2 text-[#F2F3F5]'
                : 'border-hairline bg-elevated text-[#949BA4] hover:bg-elevated-2 hover:text-[#F2F3F5]'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );

  return (
    <div
      data-call-status={status}
      data-call-phase={callPhase}
      data-voice-mode={voiceMode}
      data-snowfall={snowfallEnabled ? 'on' : 'off'}
      className="flex h-dvh overflow-hidden bg-canvas text-[#F2F3F5]"
    >
      <PersonaSidebar
        personas={personaStore.personas}
        activePersonaId={activePersona.id}
        callPersonaId={activeCallPersonaId}
        isCallActive={isCallActive}
        mobileOpen={mobilePersonasOpen}
        authUser={authEnabled ? authUser : null}
        userProfile={userProfile}
        semanticStatus={isSyncedDbMode ? semanticStatus : null}
        onLogout={authEnabled ? handleSidebarLogout : undefined}
        onOpenSettings={openSettings}
        onOpenGlobalSearch={handleOpenGlobalSearch}
        onOpenStats={handleOpenStats}
        onOpenAdmin={authEnabled && authUser?.role === 'admin' ? handleOpenAdmin : undefined}
        onCloseMobile={handleCloseMobileSidebar}
        onSelectPersona={handleSelectPersona}
        onCreatePersona={handleCreatePersona}
        onCreateFromTemplate={handleCreatePersonaFromTemplate}
        onEditPersona={handleEditPersona}
        onRequestClonePersona={handleRequestClonePersona}
        onDeletePersona={handleDeletePersona}
        onTogglePinPersona={handleTogglePinPersona}
        onToggleLockPersona={handleToggleLockPersona}
        onSetPersonaGroup={handleSetPersonaGroup}
        onBatchUpdatePersonaGroups={handleBatchUpdatePersonaGroups}
        onOpenGroupOrganizer={handleOpenGroupOrganizer}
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

        {/* Optional Decorative Snowfall Overlay (pointer-events-none, pauses when tab hidden) */}
        <SnowfallOverlay enabled={snowfallEnabled} />

        {/* Decluttered Top Header */}
        <header className="safe-area-top relative z-10 flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-hairline bg-canvas/75 px-3 backdrop-blur-md sm:gap-3 sm:px-6">
          {/* Left: Mobile Menu + Clickable Persona Identity + 1-Click Customize */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setMobilePersonasOpen(true)}
              aria-label="Open personas menu"
              className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#DBDEE1] transition-colors hover:bg-white/[0.07] lg:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
              {isBrowsingOtherDuringCall && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#23A55A] ring-2 ring-canvas"
                />
              )}
            </button>

            <button
              type="button"
              onClick={openCustomizeActivePersona}
              data-testid="header-persona-identity"
              title={`Customize ${activePersona.name} (avatar, accent color, voice, mode & prompt)`}
              className="group flex min-w-0 items-center gap-2 rounded-xl px-1 py-1 text-left transition-colors hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:gap-2.5 sm:px-1.5"
            >
              <PersonaAvatar
                name={activePersona.name}
                avatarColor={activePersona.avatarColor}
                avatarIcon={activePersona.avatarIcon}
                avatarImageUrl={activePersona.avatarImageUrl}
                size="sm"
                showRing={isViewingCallPersona}
              />
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold tracking-tight text-[#F2F3F5] sm:text-[15px]">
                  {activePersona.name}
                </h1>
                <p className="flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-[#8B909A]">
                  <span className="hidden truncate sm:inline">{activePersona.voiceName}</span>
                  <span aria-hidden="true" className="hidden shrink-0 text-white/20 sm:inline">
                    ·
                  </span>
                  <span
                    data-testid="active-mode-badge"
                    className={`min-w-0 truncate whitespace-nowrap sm:shrink-0 ${viewedIsDuplexMode ? 'font-medium text-[#B4BDFF]' : ''}`}
                  >
                    {viewedIsDuplexMode ? 'Duplex 1' : 'Live 1'}
                  </span>
                  {(() => {
                    if (viewedIsDuplexMode) return null;
                    const isViewingActiveLive = isViewingCallPersona && !isDuplexMode;
                    const displayedLevel = isViewingActiveLive
                      ? liveCall.activeThinkingLevel
                      : activePersona.thinkingLevel;
                    const savedLevel = normalizePersonaThinkingLevel(activePersona.thinkingLevel);
                    const hasPendingRestart =
                      isViewingActiveLive && savedLevel !== liveCall.activeThinkingLevel;
                    const badge = formatThinkingLevelBadge(displayedLevel);
                    if (!badge && !hasPendingRestart) return null;
                    const pendingLabel =
                      savedLevel === 'minimal'
                        ? 'Minimal'
                        : savedLevel === 'low'
                          ? 'Low'
                          : savedLevel === 'medium'
                            ? 'Med'
                            : 'High';
                    return (
                      <span
                        data-testid="header-thinking-badge"
                        title={
                          hasPendingRestart
                            ? `Running ${displayedLevel ?? 'minimal'} · Saved ${pendingLabel} (end & restart call to apply)`
                            : `${badge?.label} (Live 1 reasoning level)`
                        }
                        className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none whitespace-nowrap ${
                          badge?.tone === 'amber'
                            ? 'border-[#F0B232]/40 bg-[#F0B232]/15 text-[#F6C860]'
                            : badge?.tone === 'indigo'
                              ? 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#C5CCFF]'
                              : 'border-[#F0B232]/35 bg-[#F0B232]/10 text-[#F6C860]'
                        }`}
                      >
                        {badge ? badge.label : 'Think: Min'}
                        {hasPendingRestart ? ' *' : ''}
                      </span>
                    );
                  })()}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={openCustomizeActivePersona}
              data-testid="header-customize-button"
              aria-label={`Customize ${activePersona.name}`}
              title={`Customize ${activePersona.name}`}
              className="hidden h-8 w-8 shrink-0 items-center justify-center gap-1.5 rounded-full border border-hairline bg-white/[0.03] px-0 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:inline-flex sm:w-auto sm:px-2.5"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#8B909A]" aria-hidden="true" />
              <span className="hidden sm:inline">Customize</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPersonaStatsTargetId(activePersona.id);
                setPersonaStatsOpen(true);
              }}
              data-testid="header-persona-stats-button"
              aria-label={`View stats for ${activePersona.name}`}
              title={
                activePersonaHeaderStats.totalDurationSeconds > 0
                  ? `${activePersona.name}: ${headerPersonaStatsLabel} talk time (${activePersonaHeaderStats.callCount} ${activePersonaHeaderStats.callCount === 1 ? 'call' : 'calls'}) — click for details`
                  : `View detailed stats for ${activePersona.name}`
              }
              className="hidden h-8 shrink-0 items-center justify-center gap-1.5 rounded-full border border-hairline bg-white/[0.03] px-2.5 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:inline-flex"
            >
              <BarChart3 className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
              <span
                className={
                  activePersonaHeaderStats.totalDurationSeconds > 0
                    ? 'font-mono tabular-nums text-[#DBDEE1]'
                    : undefined
                }
              >
                {headerPersonaStatsLabel}
              </span>
            </button>

            <div className="hidden sm:contents">{contextPeekTrigger}</div>
          </div>

          {/* Right: Clean, Compact Icon-Button Toolbar */}
          <div className="flex shrink-0 items-center gap-1">
            {/* Mobile-only Idle Emerald Call Button (kept physically away from bottom-right chat Send) */}
            {!isCallActive && (
              <button
                type="button"
                onClick={handleCallToggle}
                data-testid="mobile-header-call-button"
                aria-label={`Start voice call with ${activePersona.name}`}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#23A55A] px-3 text-xs font-semibold text-white shadow-[0_4px_14px_rgba(35,165,90,0.28)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap sm:hidden"
              >
                <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Call</span>
              </button>
            )}

            {/* Living Memory Button (shows clear "Memory: Off" badge on desktop, compact amber cue on mobile) */}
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
                  ? 'w-9 border border-[#F0B232]/40 bg-[#262014] text-xs font-medium text-[#FCE4B3] hover:bg-[#312919] sm:w-auto sm:gap-1.5 sm:px-2.5'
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
                <>
                  <span data-testid="memory-off-badge" className="hidden whitespace-nowrap sm:inline">
                    Memory: Off
                  </span>
                  <span
                    aria-hidden="true"
                    className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-[#F0B232] sm:hidden"
                  />
                </>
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

            {/* Mobile-only More (⋯) Menu Button */}
            <button
              ref={mobileMoreButtonRef}
              type="button"
              onClick={() => {
                setMobileMoreOpen((open) => {
                  const next = !open;
                  if (next) setContextPreviewOpen(false);
                  return next;
                });
              }}
              aria-label="More options"
              aria-haspopup="menu"
              aria-expanded={mobileMoreOpen}
              data-mobile-header-more-trigger="true"
              data-testid="mobile-header-more-button"
              className={`relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:hidden ${
                mobileMoreOpen
                  ? 'bg-white/[0.1] text-[#F2F3F5]'
                  : 'text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
              }`}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              {hasUnreadAlert && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 h-1.5 w-1.5 rounded-full bg-[#F0B232]"
                />
              )}
            </button>

            {/* Activity Log Drawer Toggle (Desktop >= sm) */}
            <button
              type="button"
              onClick={() => {
                setActivityLogOpen((open) => !open);
                setHasUnreadAlert(false);
              }}
              aria-label="Open Activity Log"
              aria-expanded={activityLogOpen}
              title="Live Activity Log"
              className={`relative hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:inline-flex ${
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

            {/* Settings Gear (Desktop >= sm) */}
            <button
              type="button"
              onClick={() => openSettings('call')}
              aria-label="Open Settings"
              title={hasCustomApiKey ? 'Settings (Custom API key active)' : 'Settings'}
              className="relative hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:inline-flex"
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
        <main
          data-vision-split={isVisionSplitActive ? 'dock-right' : 'stack'}
          className={
            isVisionSplitActive
              ? 'relative z-10 flex min-h-0 min-w-0 w-full max-w-none flex-1 flex-col gap-3 px-4 pt-3 pb-3 sm:gap-3.5 sm:pt-4 sm:pb-4'
              : `relative z-10 mx-auto flex min-h-0 min-w-0 w-full max-w-4xl flex-1 flex-col gap-2.5 px-3 pt-2.5 sm:gap-3.5 sm:px-6 sm:pt-4 sm:pb-4 ${
                  !isCallActive ? 'pb-0' : 'pb-2.5'
                }`
          }
        >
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

          {/* Zero-remount stage container: vertical stack (< 1280px or Stack mode) vs. 3-col resizable CSS Grid (Dock Right on xl+) */}
          <div
            ref={splitContainerRef}
            data-testid="workspace-split-stage"
            className={
              isVisionSplitActive
                ? `grid min-h-0 min-w-0 flex-1 gap-y-3 sm:gap-y-3.5 ${
                    isDraggingVisionSplit ? 'cursor-col-resize select-none' : ''
                  }`
                : 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 sm:gap-3.5'
            }
            style={
              isVisionSplitActive
                ? {
                    gridTemplateColumns: `minmax(0, ${100 - visionLayout.rightWidthPct}fr) 14px minmax(0, ${visionLayout.rightWidthPct}fr)`,
                    gridTemplateRows: 'auto auto minmax(0, 1fr)',
                  }
                : undefined
            }
          >
            {/* Voice Stage, Telemetry & Vision Preview: revealed ONLY when viewing the active call persona */}
            {isViewingCallPersona && (
              <div className={isVisionSplitActive ? 'col-start-1 row-start-1 min-w-0' : 'shrink-0'}>
                <VoiceStage
                  persona={resolvedCallPersona}
                  userProfile={userProfile}
                  userDisplayName={authUser?.username ?? 'You'}
                  status={status}
                  callPhase={callPhase}
                  isMuted={isMuted}
                  pushToTalkEnabled={pushToTalkEnabled}
                  isModelSpeaking={isModelSpeaking}
                  inputAnalyser={inputAnalyser}
                  outputAnalyser={outputAnalyser}
                  activeMicName={activeMicName}
                  noMicSignalWarning={noMicSignalWarning}
                  micHealth={micHealth}
                  isReconnectingMic={isReconnectingMic}
                  onReconnectMic={handleReconnectMicClick}
                  loadingMemoryLines={loadingMemoryLines}
                  thinkingElapsedSec={thinkingElapsedSec}
                  waitingOnGoogleSec={waitingOnGoogleSec}
                  lastResponseLatencyMs={lastResponseLatencyMs}
                />
              </div>
            )}

            {isViewingCallPersona && (
              <div className={isVisionSplitActive ? 'col-start-1 row-start-2 min-w-0' : 'shrink-0'}>
                <TelemetryStrip
                  voiceMode={voiceMode}
                  liveModel={activeLiveModel}
                  thinkingLevel={isDuplexMode ? null : liveCall.activeThinkingLevel}
                  sessionThoughtsTokens={isDuplexMode ? 0 : liveCall.sessionThoughtsTokens}
                  showHighThinkingVisionWarning={
                    !isDuplexMode &&
                    liveCall.activeThinkingLevel === 'high' &&
                    (isWatchingScreen || isWatchingCamera)
                  }
                  tokenCount={tokenCount}
                  recentlyCompressed={recentlyCompressed}
                  compressionStats={isDuplexMode ? null : liveCall.compressionStats}
                  todayArcMidCallRefreshEnabled={todayArcMidCallRefreshEnabled}
                  liveArcRefreshStatus={isDuplexMode ? null : liveCall.lastArcRefresh}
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
                  visionCadenceSec={isDuplexMode ? null : liveCall.visionCadenceSec}
                  alwaysShowTelemetry={alwaysShowTelemetry}
                />
              </div>
            )}

            {isVisionStageActive && (
              <div
                className={
                  isVisionSplitActive
                    ? 'col-start-3 row-start-1 row-span-3 flex min-h-0 min-w-0 flex-col'
                    : 'shrink-0'
                }
              >
                <VisionPreviewStage
                  watchSource={watchSource}
                  watchStream={watchStream}
                  watchTrackLabel={watchTrackLabel}
                  cameraFacingMode={cameraFacingMode}
                  hasMultipleCameras={hasMultipleCameras}
                  highThinkingWarning={
                    !isDuplexMode && liveCall.activeThinkingLevel === 'high'
                  }
                  lastSentFrame={lastSentFrame}
                  skippedFrameCount={skippedVisionFrames}
                  visionFrames={callPersonaVisionFrames}
                  voiceMode={voiceMode}
                  watchNextFrameSeconds={watchNextFrameSeconds}
                  visionCadenceSec={liveCall.visionCadenceSec}
                  isCallActive={callVisionContextOptions.isCallActive}
                  sessionStartedAtMs={callVisionContextOptions.sessionStartedAtMs}
                  lastCompressionAtMs={callVisionContextOptions.lastCompressionAtMs}
                  onChangeVisionCadence={liveCall.setVisionCadenceSec}
                  visionCropRect={isDuplexMode ? null : liveCall.visionCropRect}
                  onChangeVisionCropRect={isDuplexMode ? undefined : liveCall.setVisionCropRect}
                  isDockedRight={isVisionSplitActive}
                  onToggleDockRight={handleToggleVisionDock}
                  onSwitchScreen={handleSwitchWatchScreenClick}
                  onFlipCamera={handleFlipWatchCameraClick}
                  onStopSharing={stopScreenWatch}
                  onClearVisionHistory={handleClearCallVisionHistory}
                  onOpenVisionTimeline={isViewingCallPersona ? handleOpenVisionTimeline : undefined}
                  onAttachFrame={isActivePersonaDuplexLocked ? undefined : handleAttachVisionFrame}
                  onNotifyToast={showToast}
                />
              </div>
            )}

            {isVisionSplitActive && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize transcript and vision preview split"
                aria-valuemin={MIN_VISION_RIGHT_WIDTH_PCT}
                aria-valuemax={MAX_VISION_RIGHT_WIDTH_PCT}
                aria-valuenow={Math.round(visionLayout.rightWidthPct)}
                aria-valuetext={`${Math.round(visionLayout.rightWidthPct)}% vision preview width`}
                tabIndex={0}
                data-testid="vision-split-divider"
                title="Drag to resize · Arrow keys to adjust · Double-click to reset to 44%"
                onPointerDown={handleVisionSplitPointerDown}
                onPointerMove={handleVisionSplitPointerMove}
                onPointerUp={handleVisionSplitPointerEnd}
                onPointerCancel={handleVisionSplitPointerEnd}
                onLostPointerCapture={handleVisionSplitPointerEnd}
                onDoubleClick={handleVisionSplitDoubleClick}
                onKeyDown={handleVisionSplitKeyDown}
                className="group col-start-2 row-start-1 row-span-3 flex cursor-col-resize touch-none select-none items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
              >
                <span
                  aria-hidden="true"
                  className={`relative flex h-full w-[2px] items-center justify-center rounded-full transition-colors ${
                    isDraggingVisionSplit
                      ? 'bg-[#5865F2]'
                      : 'bg-white/[0.06] group-hover:bg-[#5865F2]/60 group-focus-visible:bg-[#5865F2]'
                  }`}
                >
                  <span
                    className={`h-10 w-1 rounded-full transition-colors ${
                      isDraggingVisionSplit
                        ? 'bg-[#C5CCFF]'
                        : 'bg-white/15 group-hover:bg-[#9BA6FA] group-focus-visible:bg-[#C5CCFF]'
                    }`}
                  />
                </span>
              </div>
            )}

            <div
              className={
                isVisionSplitActive
                  ? 'col-start-1 row-start-3 flex min-h-0 min-w-0 flex-col'
                  : 'flex min-h-0 min-w-0 flex-1 flex-col'
              }
            >
              <LiveCaptions
                persona={activePersona}
                personas={personaStore.personas}
                userProfile={userProfile}
                userDisplayName={authUser?.username ?? 'You'}
                captions={activePersona.captions}
                totalMessageCount={activePersona.totalMessageCount}
                hasOlderMessages={activePersona.hasOlderMessages}
                isLoadingOlderMessages={loadingOlderPersonaIds.includes(activePersona.id)}
                onLoadOlderMessages={
                  isSyncedDbMode ? handleLoadActiveOlderMessages : undefined
                }
                historicalJumpView={historicalJumpView}
                isLoadingJumpView={isLoadingJumpView}
                jumpHighlight={jumpHighlight}
                onOpenSearch={handleOpenTranscriptSearch}
                onJumpToMessage={handleJumpToMessage}
                onJumpToDateAnchor={handleJumpToDateAnchor}
                onExitHistoricalJumpView={exitHistoricalJumpView}
                status={isViewingCallPersona ? status : 'idle'}
                voiceMode={isViewingCallPersona ? voiceMode : viewedVoiceMode}
                composerMode={composerMode}
                isTextChatSending={sendingTextChatPersonaIds.includes(activePersona.id)}
                typingTarget={textChatTypingTargetByRoom[activePersona.id] ?? null}
                stagedImage={stagedTextChatImageByPersona[activePersona.id] ?? null}
                onClearStagedImage={handleClearActiveStagedImage}
                stagedRecall={stagedRecallByPersona[activePersona.id] ?? null}
                onRecallMoment={handleRecallActiveMoment}
                onRemindStagedRecall={handleRemindActiveStagedRecall}
                onClearStagedRecall={handleClearActiveStagedRecall}
                showComposerSwitchCall={!isEmptyChat}
                failedDraftRestore={failedDraftRestore}
                draftClearSignal={draftClearSignal}
                otherCallPersonaName={isBrowsingOtherDuringCall ? resolvedCallPersona.name : null}
                onStartCall={handleStartActiveCall}
                onConfirmSwitchCall={handleConfirmActiveSwitchCall}
                onCustomize={openCustomizeActivePersona}
                modeSwitcher={!isViewingCallPersona ? modeSwitcherControl : undefined}
                composerAccessory={
                  isEmptyChat
                    ? !isViewingCallPersona
                      ? contextPeekTrigger
                      : null
                    : idleComposerAccessory
                }
                hideComposer={false}
                useSafeAreaBottom={!isCallActive}
                hasPersonaMemory={
                  activeMemoryBundle.memory.content.trim().length > 0 ||
                  activeMemoryBundle.summaries.length > 0
                }
                visionFrameCount={activePersonaVisionFrames.length}
                onOpenVisionTimeline={handleOpenVisionTimeline}
                pinnedMessages={activePersonaPinnedMessages}
                pinningMessageIds={pinningMessageIdSet}
                onTogglePinMessage={handleToggleActivePinMessage}
                onOpenPinsDialog={handleOpenPinsDialog}
                contextBoundary={activeContextBoundary}
                layoutPinKey={
                  isVisionSplitActive
                    ? `dock-right:${visionLayout.rightWidthPct}`
                    : 'stack'
                }
                onClearChat={handleClearChat}
                onFullReset={handleFullReset}
                isPersonaLocked={Boolean(activePersona.isLocked)}
                onRequestLockedClearChat={handleRequestActiveLockedClearChat}
                onRequestLockedFullReset={handleRequestActiveLockedFullReset}
                onDeleteCaption={handleDeleteCaption}
                onSendText={sendTextMessage}
                onUploadImage={handleUploadActiveImage}
              />
            </div>
          </div>
        </main>

        {/* Discord-Style Mini Active Call Panel — shown ONLY when browsing another persona mid-call */}
        {isBrowsingOtherDuringCall && (
          <ActiveCallMiniPanel
            persona={resolvedCallPersona}
            voiceMode={voiceMode}
            callPhase={callPhase}
            isMuted={isMuted}
            pushToTalkEnabled={pushToTalkEnabled}
            isPttHolding={isPttHolding}
            watchSource={watchSource}
            lastSentFrame={lastSentFrame}
            skippedVisionFrames={skippedVisionFrames}
            lastResponseLatencyMs={lastResponseLatencyMs}
            hasResumptionHandle={hasResumptionHandle}
            goAwaySecondsLeft={goAwaySecondsLeft}
            lastServerPacketAgoSec={lastServerPacketAgoSec}
            lastServerPacketTone={lastServerPacketTone}
            micHealth={micHealth}
            isReconnectingMic={isReconnectingMic}
            onReconnectMic={() => void reconnectMic()}
            onToggleMute={toggleMute}
            onSetPttHolding={setPttHolding}
            onReturnToCall={() => handleSelectPersona(resolvedCallPersona.id)}
            onEndCall={endCall}
          />
        )}

        {/* Active Call Control Dock — ONLY rendered when viewing the active call persona */}
        {isViewingCallPersona && (
          <footer
            data-testid="active-call-dock"
            className="vesper-frost-dock animate-stage-reveal safe-area-bottom relative z-10 shrink-0 border-t border-white/[0.1] bg-sidebar/95 px-2.5 pt-2.5 shadow-[0_-8px_24px_rgba(0,0,0,0.32)] backdrop-blur-md sm:border-hairline sm:px-4 sm:pt-3 sm:shadow-none lg:px-5"
          >
            <div className="mx-auto flex w-full max-w-none flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-2 lg:gap-3">
              {/* Mobile Row 1 / Desktop Left: Live Status Chip (+ mobile Volume) */}
              <div className="flex items-center justify-between gap-1.5 sm:gap-2 md:shrink-0 md:justify-start">
                <div
                  data-testid="connection-status"
                  aria-live="polite"
                  className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-hairline bg-elevated px-2.5 text-xs font-medium tabular-nums whitespace-nowrap sm:px-3"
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
                      <CallDurationLabel
                        format={formatCallDuration}
                        className="font-mono tabular-nums text-[#8B909A]"
                      />
                    </>
                  )}

                  {callPhase === 'reconnecting' && (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F0B232]" aria-hidden="true" />
                      <span className="text-[#F0B232]">Reconnecting</span>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <CallDurationLabel
                        format={formatCallDuration}
                        className="font-mono tabular-nums text-[#8B909A]"
                      />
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
                      <CallDurationLabel
                        format={formatCallDuration}
                        className="font-mono tabular-nums text-[#8B909A]"
                      />
                    </>
                  )}
                </div>

                {/* Mobile AI Volume slider sits cleanly beside status chip */}
                <div className="md:hidden">{compactVolumeControl}</div>
              </div>

              {/* Mobile Row 2 / Desktop Right: Call Action Controls + Volume + End Call */}
              <div className="flex min-w-0 flex-wrap items-center justify-center gap-1 sm:gap-1.5 md:justify-end xl:gap-2">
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
                  className={`inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border px-0 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm ${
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
                  className="inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-elevated text-xs font-medium text-[#F2F3F5] transition-colors duration-150 hover:bg-elevated-2 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm"
                >
                  <Camera className="h-4 w-4 text-[#B5BAC1]" aria-hidden="true" />
                  <span className="hidden lg:inline">Snap</span>
                </button>

                {/* Watch Screen */}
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
                  className={`inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm ${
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

                {/* Camera Share */}
                <button
                  type="button"
                  onClick={() => void toggleWatchCamera()}
                  disabled={!isWatchingCamera && status !== 'connected'}
                  aria-pressed={isWatchingCamera}
                  aria-label={isWatchingCamera ? 'Stop camera share' : 'Share camera'}
                  title={
                    isWatchingCamera
                      ? hasMultipleCameras
                        ? `Sharing ${cameraFacingMode === 'environment' ? 'rear' : 'front'} camera — click to stop`
                        : 'Sharing camera — click to stop'
                      : isDuplexMode
                        ? 'Share camera at 1 FPS (768px JPEG)'
                        : 'Share camera at 0.125 FPS (1 frame every 8s)'
                  }
                  className={`inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm ${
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

                {/* Manual Reconnect */}
                <button
                  type="button"
                  onClick={reconnectCall}
                  disabled={status === 'reconnecting' || status === 'rolling_over'}
                  aria-label="Reconnect voice session"
                  title="Reconnect session cleanly without losing conversation memory"
                  className="inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border border-hairline bg-elevated text-xs font-medium text-[#F2F3F5] transition-colors duration-150 hover:bg-elevated-2 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm"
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

                {/* Always-On-Top Mini Pop-Out (Chromium Document PiP — strictly inside active call dock) */}
                {documentPip.isSupported && (
                  <button
                    type="button"
                    onClick={() => void handleTogglePip()}
                    aria-pressed={documentPip.isOpen}
                    aria-label={
                      documentPip.isOpen
                        ? 'Close always-on-top mini pop-out'
                        : 'Pop out always-on-top mini call strip'
                    }
                    title={
                      documentPip.isOpen
                        ? 'Close always-on-top mini pop-out'
                        : 'Pop out always-on-top mini call strip'
                    }
                    data-testid="dock-popout-button"
                    className={`inline-flex h-9 w-9 items-center justify-center gap-1.5 rounded-full border text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-10 sm:w-auto sm:px-3 sm:text-sm ${
                      documentPip.isOpen
                        ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#C5CCFF] hover:bg-[#5865F2]/30'
                        : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2'
                    }`}
                  >
                    <PictureInPicture2
                      className={`h-4 w-4 ${documentPip.isOpen ? 'text-[#9BA6FA]' : 'text-[#B5BAC1]'}`}
                      aria-hidden="true"
                    />
                    <span className="hidden xl:inline">
                      {documentPip.isOpen ? 'Popped Out' : 'Pop-Out'}
                    </span>
                  </button>
                )}

                {/* Desktop Volume + Primary Red End Call */}
                <div className="hidden md:block">{compactVolumeControl}</div>

                <button
                  type="button"
                  onClick={handleCallToggle}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[#DA373C] px-3 text-xs font-semibold text-white shadow-[0_4px_14px_rgba(218,55,60,0.3)] transition-all hover:bg-[#C12F34] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap shrink-0 sm:h-10 sm:px-4 sm:text-sm"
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

      {/* Single shared mid-call Voice FX Popover — always scoped to active call persona */}
      <VoiceFxPopover
        isOpen={isCallActive && voiceFxPopoverOpen}
        anchorEl={voiceFxAnchorEl}
        personaName={resolvedCallPersona.name}
        value={effectiveCallVoiceFx}
        customPresets={customVoiceFxPresets}
        onSaveCustomPreset={handleSaveCustomVoiceFxPreset}
        onDeleteCustomPreset={handleDeleteCustomVoiceFxPreset}
        onApplyToAll={handleApplyVoiceFxToAll}
        personaCount={personaStore.personas.length}
        onChange={handleDockVoiceFxChange}
        onClose={() => {
          flushPendingVoiceFxSave();
          setVoiceFxPopoverOpen(false);
        }}
      />

      {/* Mobile-only Header More (⋯) Menu */}
      <MobileHeaderMoreMenu
        isOpen={mobileMoreOpen}
        anchorEl={mobileMoreButtonRef.current}
        personaName={activePersona.name}
        isDuplexMode={viewedIsDuplexMode}
        isModeSwitchDisabled={isViewingCallPersona}
        contextTokLabel={contextPeekMeta.compactTokLabel}
        contextDotClass={contextPeekMeta.dotClass}
        contextTone={contextPeekMeta.tone}
        hasUnreadAlert={hasUnreadAlert}
        hasCustomApiKey={hasCustomApiKey}
        onSelectMode={handleQuickSwitchMode}
        onOpenContext={handleOpenContextPreviewFromMobileMore}
        onOpenCustomize={openCustomizeActivePersona}
        onOpenActivityLog={() => {
          setActivityLogOpen(true);
          setHasUnreadAlert(false);
        }}
        onOpenSettings={() => openSettings('call')}
        onClose={() => setMobileMoreOpen(false)}
      />

      {/* Persistent pre-call & in-call Living Memory quick-peek popover (no backdrop, no <dialog>) */}
      <ContextPreviewPopover
        isOpen={contextPreviewOpen}
        anchorEl={contextPreviewAnchorEl}
        personaId={activePersona.id}
        personaName={activePersona.name}
        personaColor={activePersona.avatarColor}
        preview={activeContextInjectionPreview}
        preCallDetails={preCallContextDetails}
        isInActiveCall={isViewingCallPersona}
        callEngine={isViewingCallPersona ? activeCallEngine : null}
        sessionSnapshot={activeSessionContextSnapshotForViewed}
        sessionEvents={
          sessionContextEventsState.personaId === activePersona.id
            ? sessionContextEventsState.events
            : EMPTY_SESSION_CONTEXT_EVENTS
        }
        liveCompressionStats={
          isViewingCallPersona && !isDuplexMode ? liveCall.compressionStats : null
        }
        todayArcMidCallRefreshEnabled={todayArcMidCallRefreshEnabled}
        liveArcRefreshStatus={
          isViewingCallPersona && !isDuplexMode ? liveCall.lastArcRefresh : null
        }
        watchSource={isViewingCallPersona ? watchSource : null}
        visionCadenceSec={isViewingCallPersona && !isDuplexMode ? liveCall.visionCadenceSec : null}
        visionHistoryCount={activePersonaVisionFrames.length}
        onClearTodayArc={handleClearTodayArc}
        onOpenLivingMemory={() => setMemoryDrawerOpen(true)}
        onClose={() => setContextPreviewOpen(false)}
      />

      {(openedLazyModals.settings || settingsOpen) && (
        <LazyPanelErrorBoundary
          panelName="Settings"
          isOpen={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          resetKey={settingsOpen ? 'open' : 'closed'}
        >
          <Suspense fallback={null}>
            <SettingsDrawer
              isOpen={settingsOpen}
              initialTab={settingsInitialTab}
              customApiKey={customApiKey}
              liveModel={liveModel}
              micDeviceId={micDeviceId}
              micProcessing={micProcessing}
              activeMicCapture={activeMicCapture}
              googleSearchEnabled={googleSearchEnabled}
              pushToTalkEnabled={pushToTalkEnabled}
              callChimesEnabled={callChimesEnabled}
              alwaysShowTelemetry={alwaysShowTelemetry}
              snowfallEnabled={snowfallEnabled}
              muteKeepaliveEnabled={muteKeepaliveEnabled}
              userProfile={userProfile}
              authUser={authEnabled ? authUser : null}
              personaStore={personaStore}
              activePersona={activePersona}
              isCallActive={isCallActive}
              isCallMuted={isMuted}
              onSetCallMuted={setCallMuted}
              isSwitchingMic={isReconnectingMic}
              onSwitchMicNow={handleSwitchMicNow}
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
              onChangeMicProcessing={handleChangeMicProcessing}
              onChangeCallPreferences={handleChangeCallPreferences}
              onExportAllBackup={handleExportAllBackup}
              onExportSingleBackup={handleExportSingleBackup}
              onImportBackup={handleImportBackup}
              onNotifyToast={showToast}
              onSave={handleSaveSettings}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      {(openedLazyModals.stats || statsOpen) && (
        <LazyPanelErrorBoundary
          panelName="Stats & Insights"
          isOpen={statsOpen}
          onClose={() => setStatsOpen(false)}
          resetKey={statsOpen ? 'open' : 'closed'}
        >
          <Suspense fallback={null}>
            <StatsModal
              isOpen={statsOpen}
              isSyncedMode={isSyncedDbMode}
              personas={personaStore.personas}
              memoryStore={memoryStore}
              onStatsLoaded={handleStatsSnapshotLoaded}
              onSelectPersona={handleSelectPersonaFromStats}
              onClose={() => setStatsOpen(false)}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      {(openedLazyModals.globalSearch || globalSearchOpen) && (
        <LazyPanelErrorBoundary
          panelName="Global Search"
          isOpen={globalSearchOpen}
          onClose={closeGlobalSearch}
          resetKey={globalSearchState.openSeq}
        >
          <Suspense fallback={null}>
            <GlobalSearchModal
              isOpen={globalSearchOpen}
              isSyncedMode={isSyncedDbMode}
              personas={personaStore.personas}
              initialPersonaId={globalSearchState.personaId}
              openSeq={globalSearchState.openSeq}
              duplexLockedPersonaId={isCallActive && isDuplexMode ? activeCallPersonaId : null}
              initialSemanticStatus={isSyncedDbMode ? semanticStatus : null}
              onSemanticStatusChange={setSemanticStatus}
              onJumpToMessage={(personaId, messageId) => {
                void handleJumpToMessage(personaId, messageId);
              }}
              onRecallMessage={handleRecallFromSearch}
              onClose={closeGlobalSearch}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      <ShortcutsLegendDialog
        isOpen={shortcutsLegendOpen}
        onClose={() => setShortcutsLegendOpen(false)}
      />

      <PersonaStatsModal
        isOpen={personaStatsOpen}
        isSyncedMode={isSyncedDbMode}
        persona={statsModalPersona}
        personas={personaStore.personas}
        memoryStore={memoryStore}
        cachedAllTimeStats={cachedAllTimeStats}
        onStatsLoaded={handleStatsSnapshotLoaded}
        onOpenFullStats={() => setStatsOpen(true)}
        onClose={() => setPersonaStatsOpen(false)}
      />

      {(openedLazyModals.visionTimeline || visionTimelineOpen) && (
        <LazyPanelErrorBoundary
          panelName="Vision History"
          isOpen={visionTimelineOpen}
          onClose={() => setVisionTimelineOpen(false)}
          resetKey={visionTimelineOpen ? 'open' : 'closed'}
        >
          <Suspense fallback={null}>
            <VisionTimelineDialog
              isOpen={visionTimelineOpen}
              personaName={activePersona.name}
              frames={activePersonaVisionFrames}
              isCallActive={activeVisionContextOptions.isCallActive}
              sessionStartedAtMs={activeVisionContextOptions.sessionStartedAtMs}
              lastCompressionAtMs={activeVisionContextOptions.lastCompressionAtMs}
              onAttachFrame={isActivePersonaDuplexLocked ? undefined : handleAttachVisionFrame}
              onNotifyToast={showToast}
              onClearHistory={() => handleClearVisionHistory(activePersona.id, activePersona.name)}
              onClose={() => setVisionTimelineOpen(false)}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      <PinnedMessagesDialog
        isOpen={pinsDialogOpen}
        isSyncedMode={isSyncedDbMode}
        isDuplexLocked={Boolean(
          isCallActive && activeCallPersonaId === activePersona.id && isDuplexMode
        )}
        persona={activePersona}
        pins={activePersonaPinnedMessages}
        isLoading={loadingPinsPersonaId === activePersona.id}
        busyMessageIds={pinningMessageIdSet}
        onJumpToMessage={(personaId, messageId) => {
          void handleJumpToMessage(personaId, messageId, { source: 'pin' });
        }}
        onRecallMessage={(pin: PinnedMessageEntry) =>
          handleRecallFromSearch({
            id: pin.messageId,
            personaId: activePersona.id,
            personaName: activePersona.name,
            personaAvatar: { color: activePersona.avatarColor },
            role: pin.role,
            text: pin.text,
            hasImage: pin.hasImage,
            createdAt: pin.createdAt,
          })
        }
        onUnpinMessage={(messageId) => {
          void handleUnpinMessage(activePersona.id, messageId);
        }}
        onClose={() => setPinsDialogOpen(false)}
      />

      {authEnabled && authUser?.role === 'admin' && (openedLazyModals.admin || adminOpen) && (
        <LazyPanelErrorBoundary
          panelName="Admin"
          isOpen={adminOpen}
          onClose={() => setAdminOpen(false)}
          resetKey={adminOpen ? 'open' : 'closed'}
        >
          <Suspense fallback={null}>
            <AdminModal
              isOpen={adminOpen}
              onClose={() => setAdminOpen(false)}
              onConfigChanged={(nextAllowed) => setAllowRegistration(nextAllowed)}
              onNotifyToast={showToast}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      <ActivityLogDrawer
        isOpen={activityLogOpen}
        events={activityEvents}
        onClose={() => setActivityLogOpen(false)}
        onClear={clearActivityEvents}
      />

      {(openedLazyModals.memory || memoryDrawerOpen) && (
        <LazyPanelErrorBoundary
          panelName="Living Memory"
          isOpen={memoryDrawerOpen}
          onClose={() => setMemoryDrawerOpen(false)}
          resetKey={memoryDrawerOpen ? 'open' : 'closed'}
        >
          <Suspense fallback={null}>
            <MemoryDrawer
              isOpen={memoryDrawerOpen}
              persona={activePersona}
              globalMemory={memoryStore.global}
              personaMemory={activeMemoryBundle.memory}
              summaries={activeMemoryBundle.summaries}
              todayArc={activeMemoryBundle.todayArc}
              todayArcEnabled={todayArcEnabled}
              todayArcMidCallRefreshEnabled={todayArcMidCallRefreshEnabled}
              liveArcRefreshStatus={
                isCallActive && !isDuplexMode && activeCallPersonaId === activePersona.id
                  ? liveCall.lastArcRefresh
                  : null
              }
              liveCompressionStats={
                isCallActive && !isDuplexMode && activeCallPersonaId === activePersona.id
                  ? liveCall.compressionStats
                  : null
              }
              hasActiveSessionDrift={hasActiveSessionContextDrift}
              isActivePersonaDuplex={
                Boolean(isCallActive && activeCallPersonaId === activePersona.id && isDuplexMode)
              }
              snapshots={
                isSyncedDbMode
                  ? (memoryHistoryByPersona[activePersona.id] ?? [])
                  : (activeMemoryBundle.snapshots ?? [])
              }
              isLoadingHistory={loadingMemoryHistoryPersonaId === activePersona.id}
              isActivePersonaInCall={Boolean(isCallActive && activeCallPersonaId === activePersona.id)}
              activeCallStartedAtMs={
                isCallActive && activeCallPersonaId === activePersona.id
                  ? activeCallStartedAtMs
                  : null
              }
              isConsolidating={isActivePersonaConsolidating}
              canConsolidate={canConsolidateActivePersona}
              isLoading={loadingMemoryPersonaId === activePersona.id}
              isSyncedMode={Boolean(authEnabled && authUser && dbHydrated)}
              loadedCaptionIds={activePersonaLoadedCaptionIds}
              onClose={() => setMemoryDrawerOpen(false)}
              onSavePersonaMemory={handleSavePersonaMemory}
              onSaveGlobalMemory={handleSaveGlobalMemory}
              onDeleteSummary={handleDeleteCallSummary}
              onToggleTodayArcEnabled={handleToggleTodayArcEnabled}
              onToggleTodayArcMidCallRefresh={handleToggleTodayArcMidCallRefresh}
              onDeleteTodayArcBeat={handleDeleteTodayArcBeat}
              onClearTodayArc={handleClearTodayArc}
              onConsolidateNow={handleConsolidateNow}
              onRestoreSnapshot={handleRestorePersonaMemorySnapshot}
              onJumpToCallStart={(personaId, startMessageId) => {
                void handleJumpToMessage(personaId, startMessageId, { source: 'call_journal' });
              }}
              onNotifyToast={showToast}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      {(openedLazyModals.persona || personaModalState.open) && (
        <LazyPanelErrorBoundary
          panelName="Customize Persona"
          isOpen={personaModalState.open}
          onClose={() => setPersonaModalState({ open: false, editing: null })}
          resetKey={personaModalState.open ? (personaModalState.editing?.id ?? 'new') : 'closed'}
        >
          <Suspense fallback={null}>
            <PersonaModal
              isOpen={personaModalState.open}
              editingPersona={personaModalState.editing}
              initialTab={personaModalState.initialTab}
              customTemplates={customTemplates}
              existingPersonaNames={personaStore.personas.map((p) => p.name)}
              existingGroupNames={collectUniqueGroupNames(personaStore.personas)}
              activeCallInfo={
                isCallActive && activeCallPersonaId
                  ? {
                      personaId: activeCallPersonaId,
                      isDuplex: isDuplexMode,
                      activeThinkingLevel: liveCall.activeThinkingLevel,
                    }
                  : null
              }
              customApiKey={customApiKey}
              micDeviceId={micDeviceId}
              micProcessing={micProcessing}
              isCallMuted={isMuted}
              onSetCallMuted={setCallMuted}
              getActiveCallMicTrack={
                isDuplexMode ? duplexCall.getActiveMicTrack : liveCall.getActiveMicTrack
              }
              ollamaAvailable={localLlm.ollamaAvailable}
              ollamaModel={localLlm.ollamaModel}
              personaStatsLabel={modalEditingPersonaStatsLabel}
              onOpenPersonaStats={(targetPersona) => {
                setPersonaModalState({ open: false, editing: null });
                setPersonaStatsTargetId(targetPersona.id);
                setPersonaStatsOpen(true);
              }}
              onClose={() => setPersonaModalState({ open: false, editing: null })}
              onSave={handleSavePersonaModal}
              onPreviewVoiceFx={handlePreviewVoiceFx}
              customVoiceFxPresets={customVoiceFxPresets}
              onSaveCustomVoiceFxPreset={handleSaveCustomVoiceFxPreset}
              onDeleteCustomVoiceFxPreset={handleDeleteCustomVoiceFxPreset}
              onApplyVoiceFxToAll={handleApplyVoiceFxToAll}
              onToggleLockPersona={handleToggleLockPersona}
              onSaveCustomTemplate={handleSaveCustomTemplate}
              onDeleteCustomTemplate={handleDeleteCustomTemplate}
              onExportMarkdown={handleExportPersonaMarkdown}
              onRequestClonePersona={handleRequestClonePersona}
              onNotifyToast={showToast}
            />
          </Suspense>
        </LazyPanelErrorBoundary>
      )}

      <ClonePersonaModal
        persona={cloneTargetPersona}
        existingPersonaNames={personaStore.personas.map((p) => p.name)}
        onConfirm={handleClonePersona}
        onClose={() => setCloneTargetPersona(null)}
      />

      <GroupOrganizerModal
        isOpen={groupOrganizerState.open}
        personas={personaStore.personas}
        initialGroupName={groupOrganizerState.initialGroupName}
        mode={groupOrganizerState.mode}
        onApply={(updates, groupName) =>
          handleBatchUpdatePersonaGroups(
            updates,
            groupName
              ? `Updated ${updates.length} ${updates.length === 1 ? 'persona' : 'personas'} for "${groupName}".`
              : `Updated ${updates.length} ${updates.length === 1 ? 'persona' : 'personas'}.`
          )
        }
        onClose={() =>
          setGroupOrganizerState({ open: false, initialGroupName: null, mode: 'assign' })
        }
      />

      <PasswordConfirmModal
        isOpen={passwordConfirmState.open}
        title={
          passwordConfirmState.action === 'edit_persona'
            ? 'Save Changes to Locked Persona'
            : passwordConfirmState.action === 'unlock_persona'
              ? 'Unlock Persona'
              : passwordConfirmState.action === 'delete_persona'
                ? 'Delete Locked Persona'
                : passwordConfirmState.action === 'full_reset'
                  ? 'Full Reset Locked Persona'
                  : 'Clear Chat (Locked Persona)'
        }
        actionLabel={
          passwordConfirmState.action === 'edit_persona'
            ? 'Save Changes'
            : passwordConfirmState.action === 'unlock_persona'
              ? 'Unlock Persona'
              : passwordConfirmState.action === 'delete_persona'
                ? 'Delete Persona'
                : passwordConfirmState.action === 'full_reset'
                  ? 'Confirm Full Reset'
                  : 'Clear Chat'
        }
        personaName={passwordConfirmState.personaName}
        description={
          passwordConfirmState.action === 'edit_persona'
            ? 'Enter your account password to save prompt, voice, mode, or identity changes to this locked persona.'
            : passwordConfirmState.action === 'unlock_persona'
              ? 'Enter your account password to remove the lock and re-enable delete/reset controls.'
              : passwordConfirmState.action === 'delete_persona'
                ? 'This permanently removes the persona, all chat history, pins, and persona memory.'
                : passwordConfirmState.action === 'full_reset'
                  ? 'This wipes the visible transcript, persona memory notes, and call recaps. Global Memory and prompt stay intact.'
                  : 'This clears the visible transcript only. Persona prompt and saved memory stay intact.'
        }
        messageCount={
          passwordConfirmState.action === 'unlock_persona' ||
          passwordConfirmState.action === 'edit_persona'
            ? undefined
            : passwordConfirmState.messageCount
        }
        destructive={
          passwordConfirmState.action !== 'unlock_persona' &&
          passwordConfirmState.action !== 'edit_persona'
        }
        requirePassword={Boolean(authEnabled && authUser && dbHydrated)}
        error={passwordConfirmState.error}
        isSubmitting={passwordConfirmState.isSubmitting}
        onConfirm={handlePasswordConfirmSubmit}
        onCancel={() =>
          setPasswordConfirmState((prev) => ({
            ...prev,
            open: false,
            pendingEditDraft: null,
            error: null,
            isSubmitting: false,
          }))
        }
      />

      {isCallActive &&
        documentPip.pipContainer &&
        createPortal(
          <CallPopoutPanel
            persona={resolvedCallPersona}
            voiceMode={voiceMode}
            status={status}
            callPhase={callPhase}
            isMuted={isMuted}
            pushToTalkEnabled={pushToTalkEnabled}
            isPttHolding={isPttHolding}
            watchSource={watchSource}
            lastSentFrame={lastSentFrame}
            skippedVisionFrames={skippedVisionFrames}
            lastResponseLatencyMs={lastResponseLatencyMs}
            hasResumptionHandle={hasResumptionHandle}
            goAwaySecondsLeft={goAwaySecondsLeft}
            lastServerPacketAgoSec={lastServerPacketAgoSec}
            lastServerPacketTone={lastServerPacketTone}
            isSnappingScreen={isSnappingScreen}
            micHealth={micHealth}
            isReconnectingMic={isReconnectingMic}
            voiceFxEnabled={effectiveCallVoiceFx.enabled}
            onToggleVoiceFxBypass={handleToggleActiveCallVoiceFxBypass}
            canPinLatest={Boolean(latestCallPinnableCaption)}
            isLatestPinned={isLatestCallCaptionPinned}
            isPinningLatest={isPinningLatestCallCaption}
            onPinLatest={() => void handlePinLatestCallCaption()}
            onReconnectMic={() => void reconnectMic()}
            onResizeForVisionDebug={documentPip.resizePipForVisionDebug}
            onToggleMute={toggleMute}
            onSetPttHolding={setPttHolding}
            onSnapScreen={() => void handleSnapScreenClick()}
            onToggleWatchScreen={() => void toggleWatchScreen()}
            onStopVision={stopScreenWatch}
            onFocusMainWindow={() => {
              if (activeCallPersonaId) {
                handleSelectPersona(activeCallPersonaId);
              }
              documentPip.focusMainWindow();
            }}
            onEndCall={endCall}
          />,
          documentPip.pipContainer
        )}

      {/* Plain-English Dismissible Toast Stack (Errors, Warnings, & Confirmations) */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className={`fixed right-4 z-[60] flex max-w-sm flex-col gap-2 sm:right-6 ${
            isBrowsingOtherDuringCall ? 'bottom-24 md:bottom-52' : 'bottom-20'
          }`}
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
                        openSettings('call');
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
