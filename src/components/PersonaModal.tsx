import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  LockOpen,
  Mic,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt';
import {
  AVATAR_COLOR_OPTIONS,
  GEMINI_LIVE_VOICES,
  getDefaultPromptForPersonaId,
  isValidVoiceName,
} from '../constants/personas';
import type { GeminiLiveVoiceName } from '../constants/personas';
import { PERSONA_LIBRARY_TEMPLATES } from '../constants/personaTemplates';
import {
  buildMicTrackConstraints,
  formatMicError,
} from '../utils/audioDevices';
import {
  AUDIO_TRANSCRIBE_BITRATE_BPS,
  AUDIO_TRANSCRIBE_MAX_DURATION_MS,
  extractBase64FromDataUrl,
  formatDictationElapsed,
  isOverconstrainedMicError,
  normalizeTranscribeAudioMimeType,
  shouldDiscardShortDictation,
  validateTranscribeAudioPayload,
} from '../utils/audioTranscribe';
import {
  createInitialMicTestMuteState,
  pickSupportedRecorderMimeType,
  transitionMicTestMuteState,
} from '../utils/micTest';
import type { MicTestMuteEvent, MicTestMuteState } from '../utils/micTest';
import {
  estimateDataUrlDecodedBytes,
  PERSONA_AVATAR_ICONS,
  resizeAvatarImageFile,
} from '../utils/personaAvatar';
import type { PersonaAvatarIconId } from '../utils/personaAvatar';
import {
  buildUniqueCloneName,
  DEFAULT_PERSONA_THINKING_LEVEL,
  MAX_PERSONA_GROUP_CHARS,
  MAX_PERSONA_NOTE_CHARS,
  MAX_PERSONA_VIBE_PROMPT_CHARS,
  normalizePersonaGroupName,
  normalizePersonaSidebarNote,
  normalizePersonaThinkingLevel,
  normalizePersonaVibePrompt,
  PERSONA_THINKING_LEVELS,
  serializePersonaThinkingLevelPatch,
  STARTER_PERSONA_GROUPS,
} from '../utils/personaStorage';
import type {
  Persona,
  PersonaDraftInput,
  PersonaMode,
  PersonaThinkingLevel,
} from '../utils/personaStorage';
import {
  buildPersonaDraftFromTemplate,
  createTemplateInputFromPersona,
  isCustomPersonaTemplate,
  MAX_TEMPLATE_TAGLINE_CHARS,
  MAX_TEMPLATE_TITLE_CHARS,
} from '../utils/personaTemplateStorage';
import type {
  AnyPersonaTemplate,
  CustomPersonaTemplate,
  CustomPersonaTemplateInput,
} from '../utils/personaTemplateStorage';
import { hexToRgba } from '../utils/visualizerMath';
import {
  DEFAULT_VOICE_FX,
  formatVoiceFxSummaryBadge,
  resolveVoiceFx,
  serializePersonaVoiceFxPatch,
} from '../utils/voiceFx';
import type { VoiceFxConfig, VoiceFxCustomPreset } from '../utils/voiceFx';
import { VoiceFxControls } from './VoiceFxControls';
import {
  filterVoicesByGender,
  formatVoiceGenderLabel,
  formatVoiceGenderSymbol,
  formatVoiceOptionLabel,
  getVoiceById,
  getVoiceCatalogCounts,
  getVoicePositionInFilter,
  stepVoiceInFilter,
} from '../utils/voiceCatalog';
import type { VoiceGenderFilter } from '../utils/voiceCatalog';
import {
  createPlayableAudioBlob,
  getCachedVoicePreview,
  listPersistedVoicePreviewNames,
  loadPersistedVoicePreview,
  savePersistedVoicePreview,
  setCachedVoicePreview,
} from '../utils/voicePreviewCache';
import { PERSONA_ICON_COMPONENTS, PersonaAvatar } from './PersonaAvatar';

interface PersonaModalProps {
  isOpen: boolean;
  editingPersona: Persona | null;
  initialTab?: ModalTab;
  customTemplates?: CustomPersonaTemplate[];
  existingPersonaNames?: string[];
  existingGroupNames?: string[];
  activeCallInfo?: {
    personaId: string;
    isDuplex: boolean;
    activeThinkingLevel: PersonaThinkingLevel;
  } | null;
  customApiKey: string;
  micDeviceId?: string;
  isCallMuted?: boolean;
  onSetCallMuted?: (muted: boolean, options?: { silent?: boolean }) => void;
  getActiveCallMicTrack?: () => MediaStreamTrack | null;
  ollamaAvailable?: boolean;
  ollamaModel?: string | null;
  personaStatsLabel?: string;
  onOpenPersonaStats?: (persona: Persona) => void;
  onClose: () => void;
  onSave: (draft: PersonaDraftInput, editingId: string | null) => void;
  onPreviewVoiceFx?: (personaId: string, fx: VoiceFxConfig | null) => void;
  customVoiceFxPresets?: readonly VoiceFxCustomPreset[];
  onSaveCustomVoiceFxPreset?: (name: string, fx: VoiceFxConfig) => void;
  onDeleteCustomVoiceFxPreset?: (presetId: string) => void;
  onApplyVoiceFxToAll?: (fx: VoiceFxConfig) => void;
  onToggleLockPersona?: (persona: Persona, nextLocked: boolean) => void;
  onSaveCustomTemplate?: (
    input: CustomPersonaTemplateInput,
    editingTemplateId?: string | null
  ) => Promise<CustomPersonaTemplate>;
  onDeleteCustomTemplate?: (templateId: string) => Promise<void>;
  onExportMarkdown?: (persona: Persona) => Promise<void>;
  onClonePersona?: (persona: Persona, options: { copyMemory: boolean }) => Promise<void>;
  onNotifyToast?: (message: string) => void;
}

type ModalTab = 'custom' | 'templates';
type AvatarPickerMode = 'letter' | 'icon' | 'image';

interface GeneratePersonaResponse {
  persona?: {
    name: string;
    avatarColor: string;
    voiceName: string;
    systemInstruction: string;
  };
  modelUsed?: string;
  model?: string;
  provider?: 'gemini' | 'ollama';
  canTryLocal?: boolean;
  attemptsSummary?: string;
  error?: string;
}

const AI_PROMPT_MAX_LENGTH = MAX_PERSONA_VIBE_PROMPT_CHARS;

type DictationState = 'idle' | 'starting' | 'recording' | 'transcribing';

interface TranscribeAudioResponse {
  transcript?: string;
  model?: string;
  error?: string;
}

function appendDictatedTranscript(
  basePrompt: string,
  spokenTranscript: string,
  maxLength = AI_PROMPT_MAX_LENGTH
): string {
  const cleanedSpoken = spokenTranscript.replace(/\s+/g, ' ').trim();
  if (!cleanedSpoken) {
    return basePrompt.slice(0, maxLength);
  }
  const trimmedRightBase = basePrompt.replace(/\s+$/, '');
  if (!trimmedRightBase) {
    return cleanedSpoken.slice(0, maxLength);
  }
  return `${trimmedRightBase} ${cleanedSpoken}`.slice(0, maxLength);
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(extractBase64FromDataUrl(reader.result));
      } else {
        reject(new Error('Could not read recorded audio.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Could not read recorded audio.'));
    };
    reader.readAsDataURL(blob);
  });
}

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

export function PersonaModal({
  isOpen,
  editingPersona,
  initialTab = 'custom',
  customTemplates = [],
  existingPersonaNames = [],
  existingGroupNames = [],
  activeCallInfo = null,
  customApiKey,
  micDeviceId = '',
  isCallMuted = false,
  onSetCallMuted,
  getActiveCallMicTrack,
  ollamaAvailable = false,
  ollamaModel = null,
  personaStatsLabel,
  onOpenPersonaStats,
  onClose,
  onSave,
  onPreviewVoiceFx,
  customVoiceFxPresets = [],
  onSaveCustomVoiceFxPreset,
  onDeleteCustomVoiceFxPreset,
  onApplyVoiceFxToAll,
  onToggleLockPersona,
  onSaveCustomTemplate,
  onDeleteCustomTemplate,
  onExportMarkdown,
  onClonePersona,
  onNotifyToast,
}: PersonaModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('custom');
  const [name, setName] = useState('');
  const [groupName, setGroupName] = useState('');
  const [sidebarNote, setSidebarNote] = useState('');
  const [avatarColor, setAvatarColor] = useState<string>(AVATAR_COLOR_OPTIONS[0].hex);
  const [avatarMode, setAvatarMode] = useState<AvatarPickerMode>('letter');
  const [avatarIcon, setAvatarIcon] = useState<PersonaAvatarIconId>('sparkles');
  const [avatarImageUrl, setAvatarImageUrl] = useState<string | null>(null);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
  const [isProcessingAvatar, setIsProcessingAvatar] = useState(false);

  const [voiceName, setVoiceName] = useState<GeminiLiveVoiceName>('Aoede');
  const [voiceGenderFilter, setVoiceGenderFilter] = useState<VoiceGenderFilter>('all');
  const [autoPreviewOnStep, setAutoPreviewOnStep] = useState(true);
  const [mode, setMode] = useState<PersonaMode>('live');
  const [thinkingLevel, setThinkingLevel] = useState<PersonaThinkingLevel>(
    DEFAULT_PERSONA_THINKING_LEVEL
  );
  const [voiceFx, setVoiceFx] = useState<VoiceFxConfig>(() => ({ ...DEFAULT_VOICE_FX }));
  const [voiceFxExpanded, setVoiceFxExpanded] = useState(false);
  const [systemInstruction, setSystemInstruction] = useState(DEFAULT_SYSTEM_INSTRUCTIONS);

  const [aiPrompt, setAiPrompt] = useState('');
  const [generateProvider, setGenerateProvider] = useState<'gemini' | 'ollama'>('gemini');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generateCanTryLocal, setGenerateCanTryLocal] = useState(false);
  const [generateSuccess, setGenerateSuccess] = useState<string | null>(null);
  const [generatedModelMeta, setGeneratedModelMeta] = useState<{
    modelUsed: string;
    provider: 'gemini' | 'ollama';
  } | null>(null);
  const [dictationState, setDictationState] = useState<DictationState>('idle');
  const [dictationElapsedMs, setDictationElapsedMs] = useState(0);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [expandedTemplateId, setExpandedTemplateId] = useState<string | null>(null);

  // Custom Template save/edit/delete state
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateTitle, setTemplateTitle] = useState('');
  const [templateTagline, setTemplateTagline] = useState('');
  const [editingTemplate, setEditingTemplate] = useState<CustomPersonaTemplate | null>(null);
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<string | null>(null);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);

  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isRefreshingPreview, setIsRefreshingPreview] = useState(false);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [cachedVoicesSet, setCachedVoicesSet] = useState<Set<GeminiLiveVoiceName>>(
    () => new Set()
  );
  const [isExportingMarkdown, setIsExportingMarkdown] = useState(false);
  const [clonePanelOpen, setClonePanelOpen] = useState(false);
  const [cloneCopyMemory, setCloneCopyMemory] = useState(true);
  const [isCloning, setIsCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [footerMoreMenuOpen, setFooterMoreMenuOpen] = useState(false);
  const [isCompactFooter, setIsCompactFooter] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 639px)').matches;
  });

  const footerMoreMenuRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const templateTitleInputRef = useRef<HTMLInputElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);
  const autoPreviewTimerRef = useRef<number | null>(null);
  const previewRequestIdRef = useRef(0);
  const serverUpdatedAtByVoiceRef = useRef<Record<string, string>>({});
  const modalSessionIdRef = useRef(0);
  const dictationGenRef = useRef(0);
  const dictationRecorderRef = useRef<MediaRecorder | null>(null);
  const dictationStreamRef = useRef<MediaStream | null>(null);
  const dictationChunksRef = useRef<BlobPart[]>([]);
  const dictationStartedAtRef = useRef(0);
  const dictationChosenMimeRef = useRef('');
  const dictationElapsedTimerRef = useRef<number | null>(null);
  const dictationAutoStopTimerRef = useRef<number | null>(null);
  const dictationAbortRef = useRef<AbortController | null>(null);
  const dictationMuteStateRef = useRef<MicTestMuteState>(createInitialMicTestMuteState());
  const aiPromptRef = useRef(aiPrompt);
  aiPromptRef.current = aiPrompt;
  const dictationBasePromptRef = useRef('');
  const isCallActive = Boolean(activeCallInfo);
  const isCallActiveRef = useRef(isCallActive);
  isCallActiveRef.current = isCallActive;
  const isCallMutedRef = useRef(isCallMuted);
  isCallMutedRef.current = isCallMuted;
  const onSetCallMutedRef = useRef(onSetCallMuted);
  onSetCallMutedRef.current = onSetCallMuted;
  const getActiveCallMicTrackRef = useRef(getActiveCallMicTrack);
  getActiveCallMicTrackRef.current = getActiveCallMicTrack;
  const micDeviceIdRef = useRef(micDeviceId);
  micDeviceIdRef.current = micDeviceId;
  const customApiKeyRef = useRef(customApiKey);
  customApiKeyRef.current = customApiKey;
  const isMediaRecorderSupported = typeof MediaRecorder !== 'undefined';

  const applyDictationMuteEvent = useCallback((event: MicTestMuteEvent) => {
    const { nextState, callMuteAction } = transitionMicTestMuteState(
      dictationMuteStateRef.current,
      event
    );
    dictationMuteStateRef.current = nextState;
    if (callMuteAction !== null) {
      onSetCallMutedRef.current?.(callMuteAction, { silent: true });
    }
  }, []);

  const clearDictationTimers = useCallback(() => {
    if (dictationElapsedTimerRef.current !== null) {
      window.clearInterval(dictationElapsedTimerRef.current);
      dictationElapsedTimerRef.current = null;
    }
    if (dictationAutoStopTimerRef.current !== null) {
      window.clearTimeout(dictationAutoStopTimerRef.current);
      dictationAutoStopTimerRef.current = null;
    }
  }, []);

  const stopOwnedDictationStream = useCallback(() => {
    const stream = dictationStreamRef.current;
    if (!stream) return;
    dictationStreamRef.current = null;
    for (const track of stream.getTracks()) {
      track.onended = null;
      try {
        track.stop();
      } catch {
        // Ignore track stop errors
      }
    }
  }, []);

  const stopDictation = useCallback(
    (options?: { abort?: boolean }) => {
      if (options?.abort) {
        dictationGenRef.current += 1;
        clearDictationTimers();
        dictationAbortRef.current?.abort();
        dictationAbortRef.current = null;

        const recorder = dictationRecorderRef.current;
        dictationRecorderRef.current = null;
        dictationChunksRef.current = [];
        dictationChosenMimeRef.current = '';
        if (recorder && recorder.state !== 'inactive') {
          recorder.ondataavailable = null;
          recorder.onerror = null;
          recorder.onstop = null;
          try {
            recorder.stop();
          } catch {
            // Ignore stop errors on abort
          }
        }
        stopOwnedDictationStream();
        applyDictationMuteEvent({
          type: 'stop',
          isCallActive: isCallActiveRef.current,
        });
        setDictationElapsedMs(0);
        setDictationState('idle');
        return;
      }

      clearDictationTimers();
      const recorder = dictationRecorderRef.current;
      if (recorder && recorder.state === 'recording') {
        try {
          recorder.stop();
        } catch {
          stopOwnedDictationStream();
          applyDictationMuteEvent({
            type: 'stop',
            isCallActive: isCallActiveRef.current,
          });
          setDictationElapsedMs(0);
          setDictationState('idle');
        }
      } else {
        stopOwnedDictationStream();
        applyDictationMuteEvent({
          type: 'stop',
          isCallActive: isCallActiveRef.current,
        });
        setDictationElapsedMs(0);
        setDictationState('idle');
      }
    },
    [applyDictationMuteEvent, clearDictationTimers, stopOwnedDictationStream]
  );

  // Clear auto-mute flag cleanly if the active call ends mid-dictation
  useEffect(() => {
    if (!isCallActive && (dictationMuteStateRef.current.didAutoMute || dictationMuteStateRef.current.wasAlreadyMuted)) {
      applyDictationMuteEvent({ type: 'call_ended' });
    }
  }, [applyDictationMuteEvent, isCallActive]);

  const processAvatarImageFile = useCallback(async (file: File) => {
    const sessionId = modalSessionIdRef.current;
    setAvatarMode('image');
    setAvatarUploadError(null);
    setIsProcessingAvatar(true);
    try {
      const dataUrl = await resizeAvatarImageFile(file);
      if (modalSessionIdRef.current !== sessionId) return;
      setAvatarImageUrl(dataUrl);
      setAvatarMode('image');
    } catch (err) {
      if (modalSessionIdRef.current !== sessionId) return;
      setAvatarUploadError(
        err instanceof Error ? err.message : 'Could not process image. Try PNG, JPEG, or WebP.'
      );
    } finally {
      if (modalSessionIdRef.current === sessionId) {
        setIsProcessingAvatar(false);
      }
    }
  }, []);

  const stopVoicePreview = useCallback(() => {
    previewRequestIdRef.current += 1;
    if (autoPreviewTimerRef.current !== null) {
      window.clearTimeout(autoPreviewTimerRef.current);
      autoPreviewTimerRef.current = null;
    }
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    if (previewAudioRef.current) {
      previewAudioRef.current.onended = null;
      previewAudioRef.current.onerror = null;
      previewAudioRef.current.pause();
      previewAudioRef.current.src = '';
      previewAudioRef.current = null;
    }
    if (previewObjectUrlRef.current) {
      URL.revokeObjectURL(previewObjectUrlRef.current);
      previewObjectUrlRef.current = null;
    }
    setIsPreviewLoading(false);
    setIsRefreshingPreview(false);
    setIsPreviewPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopVoicePreview();
      stopDictation({ abort: true });
    };
  }, [stopDictation, stopVoicePreview]);

  useEffect(() => {
    modalSessionIdRef.current += 1;
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      stopVoicePreview();
      stopDictation({ abort: true });
      return;
    }
    setActiveTab(editingPersona ? 'custom' : initialTab);
    setAiPrompt(editingPersona ? editingPersona.vibePrompt ?? '' : '');
    setGenerateProvider('gemini');
    setIsGenerating(false);
    setGenerateError(null);
    setGenerateCanTryLocal(false);
    setGenerateSuccess(null);
    setGeneratedModelMeta(null);
    setDictationError(null);
    stopDictation({ abort: true });
    setVoiceGenderFilter('all');
    setPreviewError(null);
    setAvatarUploadError(null);
    setIsProcessingAvatar(false);
    setExpandedTemplateId(null);
    setSaveTemplateOpen(false);
    setTemplateTitle('');
    setTemplateTagline('');
    setEditingTemplate(null);
    setIsSavingTemplate(false);
    setTemplateError(null);
    setConfirmDeleteTemplateId(null);
    setDeletingTemplateId(null);
    setIsExportingMarkdown(false);
    setClonePanelOpen(false);
    setCloneCopyMemory(true);
    setIsCloning(false);
    setCloneError(null);
    stopVoicePreview();

    if (editingPersona) {
      setName(editingPersona.name);
      setGroupName(editingPersona.groupName ?? '');
      setSidebarNote(editingPersona.sidebarNote ?? '');
      setAvatarColor(editingPersona.avatarColor);
      if (editingPersona.avatarImageUrl) {
        setAvatarMode('image');
        setAvatarImageUrl(editingPersona.avatarImageUrl);
        setAvatarIcon(editingPersona.avatarIcon ?? 'sparkles');
      } else if (editingPersona.avatarIcon) {
        setAvatarMode('icon');
        setAvatarIcon(editingPersona.avatarIcon);
        setAvatarImageUrl(null);
      } else {
        setAvatarMode('letter');
        setAvatarIcon('sparkles');
        setAvatarImageUrl(null);
      }
      setVoiceName(editingPersona.voiceName);
      setMode(editingPersona.mode ?? 'live');
      setThinkingLevel(normalizePersonaThinkingLevel(editingPersona.thinkingLevel));
      setVoiceFx(resolveVoiceFx(editingPersona.voiceFx));
      setVoiceFxExpanded(false);
      setSystemInstruction(editingPersona.systemInstruction);
    } else {
      setName('');
      setGroupName('');
      setSidebarNote('');
      setAvatarColor(AVATAR_COLOR_OPTIONS[2].hex);
      setAvatarMode('letter');
      setAvatarIcon('sparkles');
      setAvatarImageUrl(null);
      setVoiceName('Aoede');
      setMode('live');
      setThinkingLevel(DEFAULT_PERSONA_THINKING_LEVEL);
      setVoiceFx({ ...DEFAULT_VOICE_FX });
      setVoiceFxExpanded(false);
      setSystemInstruction(DEFAULT_SYSTEM_INSTRUCTIONS);
    }
    window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
  }, [isOpen, editingPersona, initialTab, stopDictation, stopVoicePreview]);

  // Stop voice dictation cleanly if user leaves the Custom/Edit persona form
  useEffect(() => {
    if (!isOpen) return;
    if ((!editingPersona && activeTab === 'templates') || editingTemplate) {
      stopDictation({ abort: true });
    }
  }, [activeTab, editingPersona, editingTemplate, isOpen, stopDictation]);

  // Global Ctrl+V clipboard image paste for Avatar while PersonaModal form is open
  // Only intercepts image/* clipboard items — never blocks normal text paste in inputs/textareas
  useEffect(() => {
    if (!isOpen) return;
    const isShowingTemplatesList = !editingPersona && !editingTemplate && activeTab === 'templates';
    if (isShowingTemplatesList) return;

    const handlePaste = (event: ClipboardEvent) => {
      const imageFile = extractClipboardImageFile(event.clipboardData);
      if (!imageFile) {
        return;
      }
      event.preventDefault();
      void processAvatarImageFile(imageFile);
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeTab, editingPersona, editingTemplate, isOpen, processAvatarImageFile]);

  // Hydrate persistent voice preview cache status on modal open (no audio bytes fetched)
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch('/api/voices/preview/status', {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          cachedVoices?: string[];
          updatedAtByVoice?: Record<string, string>;
          persistent?: boolean;
        };
        if (cancelled) return;

        const nextSet = new Set<GeminiLiveVoiceName>();
        if (Array.isArray(data.cachedVoices)) {
          for (const voice of data.cachedVoices) {
            if (isValidVoiceName(voice)) {
              nextSet.add(voice);
            }
          }
        }
        serverUpdatedAtByVoiceRef.current =
          data.updatedAtByVoice && typeof data.updatedAtByVoice === 'object'
            ? data.updatedAtByVoice
            : {};

        // In local-only dev mode (non-DB), also include browser IndexedDB cached voices
        if (!data.persistent) {
          const localCached = await listPersistedVoicePreviewNames();
          if (cancelled) return;
          for (const voice of localCached) {
            nextSet.add(voice);
          }
        }

        setCachedVoicesSet(nextSet);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (cancelled) return;
        const localCached = await listPersistedVoicePreviewNames();
        if (!cancelled && localCached.length > 0) {
          setCachedVoicesSet(new Set(localCached));
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const handleChange = () => setIsCompactFooter(mq.matches);
    handleChange();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  useEffect(() => {
    if (!isCompactFooter || !isOpen || clonePanelOpen || saveTemplateOpen) {
      setFooterMoreMenuOpen(false);
    }
  }, [clonePanelOpen, isCompactFooter, isOpen, saveTemplateOpen]);

  useEffect(() => {
    if (!footerMoreMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        footerMoreMenuRef.current &&
        !footerMoreMenuRef.current.contains(event.target as Node)
      ) {
        setFooterMoreMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [footerMoreMenuOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (footerMoreMenuOpen) {
          event.preventDefault();
          event.stopPropagation();
          setFooterMoreMenuOpen(false);
          return;
        }
        if (clonePanelOpen) {
          if (!isCloning) {
            setClonePanelOpen(false);
            setCloneError(null);
          }
          return;
        }
        if (saveTemplateOpen) {
          setSaveTemplateOpen(false);
          setTemplateError(null);
          return;
        }
        if (editingTemplate) {
          setEditingTemplate(null);
          setTemplateError(null);
          setActiveTab('templates');
          return;
        }
        if (editingPersona && activeCallInfo?.personaId === editingPersona.id) {
          onPreviewVoiceFx?.(editingPersona.id, null);
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeCallInfo?.personaId, clonePanelOpen, editingPersona, editingTemplate, footerMoreMenuOpen, isCloning, isOpen, onClose, onPreviewVoiceFx, saveTemplateOpen]);

  if (!isOpen) return null;

  const isCreateMode = !editingPersona;
  const isEditingCustomTemplate = Boolean(editingTemplate);
  const totalTemplatesCount = customTemplates.length + PERSONA_LIBRARY_TEMPLATES.length;
  const defaultPrompt = editingPersona
    ? getDefaultPromptForPersonaId(editingPersona.id)
    : DEFAULT_SYSTEM_INSTRUCTIONS;
  const isDefaultPrompt = systemInstruction.trim() === defaultPrompt.trim();

  const effectivePreviewIcon = avatarMode === 'icon' ? avatarIcon : null;
  const effectivePreviewImage = avatarMode === 'image' ? avatarImageUrl : null;
  const previewName = isEditingCustomTemplate
    ? templateTitle.trim() || editingTemplate?.title || 'Edit Template'
    : name.trim() || (editingPersona ? editingPersona.name : 'New Persona');
  const uploadedKb = avatarImageUrl
    ? Math.max(1, Math.round(estimateDataUrlDecodedBytes(avatarImageUrl) / 1024))
    : null;
  const voiceCounts = getVoiceCatalogCounts();
  const selectedVoiceMeta = getVoiceById(voiceName) ?? GEMINI_LIVE_VOICES[0];
  const femaleVoices = filterVoicesByGender('female');
  const maleVoices = filterVoicesByGender('male');
  const voicePosition = getVoicePositionInFilter(voiceName, voiceGenderFilter);
  const isSelectedVoiceCached =
    cachedVoicesSet.has(voiceName) ||
    Boolean(getCachedVoicePreview(voiceName, serverUpdatedAtByVoiceRef.current[voiceName] ?? null));

  const handleAvatarFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await processAvatarImageFile(file);
  };

  const acquireGetUserMediaStream = async (): Promise<MediaStream> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser context.');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: buildMicTrackConstraints(micDeviceIdRef.current),
        video: false,
      });
    } catch (err) {
      if (isOverconstrainedMicError(err)) {
        return await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
      }
      throw err;
    }
  };

  const acquireDictationStream = async (): Promise<{ stream: MediaStream; isCloned: boolean }> => {
    if (isCallActiveRef.current) {
      const liveTrack = getActiveCallMicTrackRef.current?.() ?? null;
      if (liveTrack && liveTrack.readyState === 'live' && typeof liveTrack.clone === 'function') {
        try {
          const clonedTrack = liveTrack.clone();
          clonedTrack.enabled = true;
          return { stream: new MediaStream([clonedTrack]), isCloned: true };
        } catch {
          // Fall through cleanly to getUserMedia if clone fails
        }
      }
    }
    const stream = await acquireGetUserMediaStream();
    return { stream, isCloned: false };
  };

  const createConfiguredMediaRecorder = (
    stream: MediaStream,
    preferredMime: string
  ): MediaRecorder => {
    const withBitrate: MediaRecorderOptions = {
      audioBitsPerSecond: AUDIO_TRANSCRIBE_BITRATE_BPS,
      ...(preferredMime ? { mimeType: preferredMime } : {}),
    };
    try {
      return new MediaRecorder(stream, withBitrate);
    } catch {
      return preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    }
  };

  const transcribeRecordedClip = async (
    blob: Blob,
    resolvedMimeRaw: string,
    durationMs: number,
    gen: number
  ) => {
    if (gen !== dictationGenRef.current) return;

    if (shouldDiscardShortDictation(durationMs, blob.size)) {
      setDictationState('idle');
      setDictationElapsedMs(0);
      setDictationError('Recording too short — speak briefly and try again.');
      return;
    }

    const mimeType = normalizeTranscribeAudioMimeType(resolvedMimeRaw);
    if (!mimeType) {
      setDictationState('idle');
      setDictationElapsedMs(0);
      setDictationError('Unsupported audio format recorded by this browser.');
      return;
    }

    setDictationState('transcribing');
    setDictationElapsedMs(0);

    try {
      const audioBase64 = await readBlobAsBase64(blob);
      if (gen !== dictationGenRef.current) return;

      const validated = validateTranscribeAudioPayload({ audioBase64, mimeType });
      if (!validated.ok) {
        setDictationState('idle');
        setDictationError(validated.error);
        return;
      }

      const controller = new AbortController();
      dictationAbortRef.current = controller;

      const response = await fetch('/api/transcribe-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: validated.audioBase64,
          mimeType: validated.mimeType,
          customApiKey: customApiKeyRef.current.trim() || undefined,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as TranscribeAudioResponse;
      if (gen !== dictationGenRef.current) return;

      if (!response.ok) {
        throw new Error(payload.error || `Transcription failed (HTTP ${response.status}).`);
      }

      const transcript = typeof payload.transcript === 'string' ? payload.transcript.trim() : '';
      if (!transcript) {
        setDictationError('No speech detected — tap the mic and try again.');
      } else {
        const combined = appendDictatedTranscript(dictationBasePromptRef.current, transcript);
        setAiPrompt(combined);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (gen !== dictationGenRef.current) return;
      setDictationError(
        err instanceof Error ? err.message : 'Could not transcribe audio. Please try again.'
      );
    } finally {
      if (gen === dictationGenRef.current) {
        dictationAbortRef.current = null;
        setDictationState('idle');
        setDictationElapsedMs(0);
      }
    }
  };

  const handleToggleDictation = async () => {
    if (isGenerating || dictationState === 'starting' || dictationState === 'transcribing') {
      return;
    }
    if (dictationState === 'recording') {
      stopDictation();
      return;
    }
    if (!isMediaRecorderSupported) {
      setDictationError('Audio recording (MediaRecorder) is not supported in this browser.');
      return;
    }

    stopDictation({ abort: true });
    const gen = ++dictationGenRef.current;
    setDictationError(null);
    setGenerateError(null);
    setDictationElapsedMs(0);
    setDictationState('starting');
    dictationBasePromptRef.current = aiPromptRef.current;

    let stream: MediaStream | null = null;
    let isCloned = false;
    try {
      const acquired = await acquireDictationStream();
      stream = acquired.stream;
      isCloned = acquired.isCloned;
    } catch (err) {
      if (gen !== dictationGenRef.current) return;
      setDictationState('idle');
      setDictationError(formatMicError(err));
      return;
    }

    // If modal closed or cancelled while getUserMedia was pending, release tracks immediately
    if (gen !== dictationGenRef.current) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      return;
    }

    const preferredMime = pickSupportedRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = createConfiguredMediaRecorder(stream, preferredMime);
    } catch {
      if (isCloned) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        try {
          stream = await acquireGetUserMediaStream();
          isCloned = false;
          if (gen !== dictationGenRef.current) {
            for (const track of stream.getTracks()) {
              try {
                track.stop();
              } catch {
                // Ignore
              }
            }
            return;
          }
          recorder = createConfiguredMediaRecorder(stream, preferredMime);
        } catch (fallbackErr) {
          if (gen !== dictationGenRef.current) return;
          setDictationState('idle');
          setDictationError(formatMicError(fallbackErr));
          return;
        }
      } else {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        setDictationState('idle');
        setDictationError('Could not initialize audio recorder in this browser.');
        return;
      }
    }

    const startRecorder = (activeStream: MediaStream, activeRecorder: MediaRecorder) => {
      dictationStreamRef.current = activeStream;
      dictationRecorderRef.current = activeRecorder;
      dictationChunksRef.current = [];
      dictationChosenMimeRef.current = preferredMime;
      dictationStartedAtRef.current = Date.now();

      for (const track of activeStream.getTracks()) {
        track.onended = () => {
          if (gen !== dictationGenRef.current) return;
          if (dictationRecorderRef.current?.state === 'recording') {
            stopDictation();
          }
        };
      }

      activeRecorder.ondataavailable = (event) => {
        if (gen !== dictationGenRef.current) return;
        if (event.data && event.data.size > 0) {
          dictationChunksRef.current.push(event.data);
        }
      };

      activeRecorder.onerror = () => {
        if (gen !== dictationGenRef.current) return;
        clearDictationTimers();
        dictationRecorderRef.current = null;
        dictationChunksRef.current = [];
        stopOwnedDictationStream();
        applyDictationMuteEvent({
          type: 'stop',
          isCallActive: isCallActiveRef.current,
        });
        setDictationElapsedMs(0);
        setDictationState('idle');
        setDictationError('Audio recording encountered an unexpected error. Try again.');
      };

      activeRecorder.onstop = () => {
        const durationMs = Math.min(
          AUDIO_TRANSCRIBE_MAX_DURATION_MS,
          Math.max(0, Date.now() - dictationStartedAtRef.current)
        );
        const chunks = dictationChunksRef.current;
        const chosenMime = dictationChosenMimeRef.current;
        const recorderMime = activeRecorder.mimeType;

        clearDictationTimers();
        dictationRecorderRef.current = null;
        dictationChunksRef.current = [];
        dictationChosenMimeRef.current = '';
        stopOwnedDictationStream();
        applyDictationMuteEvent({
          type: 'stop',
          isCallActive: isCallActiveRef.current,
        });

        if (gen !== dictationGenRef.current) return;

        const blobTypeHint = chosenMime || recorderMime || 'audio/webm';
        const blob = new Blob(chunks, { type: blobTypeHint });
        const resolvedMimeRaw =
          blob.type || recorderMime || chosenMime || 'audio/webm';
        void transcribeRecordedClip(blob, resolvedMimeRaw, durationMs, gen);
      };

      // Engage silent call auto-mute strictly AFTER stream acquisition succeeds
      applyDictationMuteEvent({
        type: 'start',
        phase: 'recording',
        isCallActive: isCallActiveRef.current,
        isCallMuted: isCallMutedRef.current,
      });

      activeRecorder.start();
      setDictationState('recording');
      setDictationElapsedMs(0);

      dictationElapsedTimerRef.current = window.setInterval(() => {
        if (gen !== dictationGenRef.current) return;
        const elapsed = Math.min(
          AUDIO_TRANSCRIBE_MAX_DURATION_MS,
          Date.now() - dictationStartedAtRef.current
        );
        setDictationElapsedMs(elapsed);
      }, 100);

      dictationAutoStopTimerRef.current = window.setTimeout(() => {
        if (gen !== dictationGenRef.current) return;
        if (dictationRecorderRef.current?.state === 'recording') {
          setDictationElapsedMs(AUDIO_TRANSCRIBE_MAX_DURATION_MS);
          stopDictation();
        }
      }, AUDIO_TRANSCRIBE_MAX_DURATION_MS);
    };

    try {
      startRecorder(stream, recorder);
    } catch {
      clearDictationTimers();
      dictationRecorderRef.current = null;
      applyDictationMuteEvent({
        type: 'stop',
        isCallActive: isCallActiveRef.current,
      });
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      if (isCloned) {
        try {
          const fallbackStream = await acquireGetUserMediaStream();
          if (gen !== dictationGenRef.current) {
            for (const track of fallbackStream.getTracks()) {
              try {
                track.stop();
              } catch {
                // Ignore
              }
            }
            return;
          }
          const fallbackRecorder = createConfiguredMediaRecorder(fallbackStream, preferredMime);
          startRecorder(fallbackStream, fallbackRecorder);
          return;
        } catch (fallbackErr) {
          if (gen !== dictationGenRef.current) return;
          setDictationState('idle');
          setDictationError(formatMicError(fallbackErr));
          return;
        }
      }
      setDictationState('idle');
      setDictationError('Could not start audio recording. Check microphone permissions.');
    }
  };

  const handleGenerateWithAi = async (overrideProvider?: 'gemini' | 'ollama') => {
    stopDictation({ abort: true });
    setDictationError(null);
    const description = aiPrompt.trim();
    if (!description || isGenerating) return;

    const targetProvider: 'gemini' | 'ollama' =
      overrideProvider === 'ollama' || (!overrideProvider && generateProvider === 'ollama')
        ? ollamaAvailable
          ? 'ollama'
          : 'gemini'
        : 'gemini';

    if (overrideProvider) {
      setGenerateProvider(targetProvider);
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsGenerating(true);
    setGenerateError(null);
    setGenerateCanTryLocal(false);
    setGenerateSuccess(null);
    setGeneratedModelMeta(null);

    try {
      const response = await fetch('/api/personas/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description,
          provider: targetProvider,
          customApiKey: customApiKey.trim() || undefined,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as GeneratePersonaResponse;
      if (!response.ok || !payload.persona) {
        const shouldOfferLocal =
          targetProvider === 'gemini' && ollamaAvailable && payload.canTryLocal !== false;
        setGenerateCanTryLocal(shouldOfferLocal);
        throw new Error(payload.error || `Generation failed (HTTP ${response.status}).`);
      }

      const generated = payload.persona;
      setName(generated.name.slice(0, 32));
      setAvatarColor(generated.avatarColor || AVATAR_COLOR_OPTIONS[0].hex);
      if (isValidVoiceName(generated.voiceName)) {
        setVoiceName(generated.voiceName);
        setVoiceGenderFilter('all');
      }
      setSystemInstruction(generated.systemInstruction);
      const resolvedModel =
        (typeof payload.modelUsed === 'string' && payload.modelUsed.trim()) ||
        (typeof payload.model === 'string' && payload.model.trim()) ||
        (targetProvider === 'ollama' ? ollamaModel || 'local' : 'gemini');
      const resolvedProvider: 'gemini' | 'ollama' =
        payload.provider === 'ollama' ? 'ollama' : targetProvider;
      setGeneratedModelMeta({
        modelUsed: resolvedModel,
        provider: resolvedProvider,
      });
      setGenerateSuccess(
        `Auto-filled "${generated.name}" (${generated.voiceName} voice) — review or tweak below.`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setGenerateError(
        err instanceof Error ? err.message : 'Could not generate persona. Try again.'
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsGenerating(false);
    }
  };

  const playCachedPreviewAudio = async (
    audioBase64: string,
    mimeType: string,
    requestId: number
  ) => {
    if (previewRequestIdRef.current !== requestId) {
      return;
    }

    const blob = createPlayableAudioBlob(audioBase64, mimeType);
    const objectUrl = URL.createObjectURL(blob);
    previewObjectUrlRef.current = objectUrl;

    const audio = new Audio(objectUrl);
    previewAudioRef.current = audio;
    setIsPreviewPlaying(true);

    audio.onended = () => {
      if (previewRequestIdRef.current === requestId) {
        stopVoicePreview();
      }
    };
    audio.onerror = () => {
      if (previewRequestIdRef.current === requestId) {
        stopVoicePreview();
        setPreviewError('Could not play voice sample in this browser.');
      }
    };

    try {
      await audio.play();
      if (previewRequestIdRef.current !== requestId) {
        audio.pause();
        audio.src = '';
        URL.revokeObjectURL(objectUrl);
      }
    } catch {
      if (previewRequestIdRef.current === requestId) {
        stopVoicePreview();
        setPreviewError('Playback was blocked by the browser. Click Preview again.');
      } else {
        audio.pause();
        audio.src = '';
        URL.revokeObjectURL(objectUrl);
      }
    }
  };

  const fetchAndPlayVoicePreview = async (
    targetVoice: GeminiLiveVoiceName,
    options: { forceRefresh?: boolean; requestId: number }
  ) => {
    const { forceRefresh = false, requestId } = options;
    if (previewRequestIdRef.current !== requestId) {
      return;
    }

    const controller = new AbortController();
    previewAbortRef.current = controller;
    setIsPreviewLoading(true);
    setIsRefreshingPreview(forceRefresh);

    try {
      const endpoint = forceRefresh
        ? '/api/voices/preview?refresh=1'
        : '/api/voices/preview';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceName: targetVoice,
          forceRefresh: forceRefresh || undefined,
          customApiKey: customApiKey.trim() || undefined,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        audioBase64?: string;
        mimeType?: string;
        updatedAt?: string;
        error?: string;
      };

      if (!response.ok || !payload.audioBase64) {
        throw new Error(payload.error || `Voice preview failed (HTTP ${response.status}).`);
      }

      const mimeType = payload.mimeType || 'audio/wav';
      const updatedAt =
        typeof payload.updatedAt === 'string' && payload.updatedAt.trim().length > 0
          ? payload.updatedAt.trim()
          : null;

      const cacheEntry = {
        voiceName: targetVoice,
        audioBase64: payload.audioBase64,
        mimeType,
        updatedAt,
      };
      setCachedVoicePreview(cacheEntry);
      void savePersistedVoicePreview(cacheEntry);
      if (updatedAt) {
        serverUpdatedAtByVoiceRef.current[targetVoice] = updatedAt;
      }
      setCachedVoicesSet((prev) => {
        if (prev.has(targetVoice)) return prev;
        const next = new Set(prev);
        next.add(targetVoice);
        return next;
      });

      if (previewRequestIdRef.current !== requestId || previewAbortRef.current !== controller) {
        return;
      }
      previewAbortRef.current = null;
      setIsPreviewLoading(false);
      setIsRefreshingPreview(false);
      await playCachedPreviewAudio(payload.audioBase64, mimeType, requestId);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (previewRequestIdRef.current !== requestId) {
        return;
      }
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
      }
      setIsPreviewLoading(false);
      setIsRefreshingPreview(false);
      setIsPreviewPlaying(false);
      setPreviewError(
        err instanceof Error ? err.message : 'Could not preview this voice right now.'
      );
    }
  };

  const startVoicePreviewFor = (
    targetVoice: GeminiLiveVoiceName,
    options?: { debounceMs?: number; forceRefresh?: boolean }
  ) => {
    stopVoicePreview();
    const requestId = previewRequestIdRef.current;
    setPreviewError(null);

    const forceRefresh = options?.forceRefresh === true;
    const serverUpdatedAt = serverUpdatedAtByVoiceRef.current[targetVoice] ?? null;

    if (!forceRefresh) {
      const memCached = getCachedVoicePreview(targetVoice, serverUpdatedAt);
      if (memCached) {
        void playCachedPreviewAudio(memCached.audioBase64, memCached.mimeType, requestId);
        return;
      }
    }

    const executeLoad = async () => {
      if (previewRequestIdRef.current !== requestId) {
        return;
      }
      if (!forceRefresh) {
        const persisted = await loadPersistedVoicePreview(targetVoice, serverUpdatedAt);
        if (previewRequestIdRef.current !== requestId) {
          return;
        }
        if (persisted) {
          setCachedVoicePreview(persisted);
          await playCachedPreviewAudio(persisted.audioBase64, persisted.mimeType, requestId);
          return;
        }
      }
      await fetchAndPlayVoicePreview(targetVoice, { forceRefresh, requestId });
    };

    const debounceMs = forceRefresh ? 0 : (options?.debounceMs ?? 0);
    if (debounceMs > 0) {
      autoPreviewTimerRef.current = window.setTimeout(() => {
        autoPreviewTimerRef.current = null;
        void executeLoad();
      }, debounceMs);
      return;
    }

    void executeLoad();
  };

  const handleToggleVoicePreview = () => {
    if (isPreviewPlaying || isPreviewLoading) {
      stopVoicePreview();
      return;
    }
    startVoicePreviewFor(voiceName);
  };

  const handleForceRefreshVoicePreview = () => {
    if (isPreviewLoading) return;
    startVoicePreviewFor(voiceName, { forceRefresh: true });
  };

  const handleStepVoice = (direction: -1 | 1) => {
    const stepped = stepVoiceInFilter(voiceName, direction, voiceGenderFilter);
    if (!stepped) return;
    setVoiceName(stepped.voice.id);
    setPreviewError(null);
    if (autoPreviewOnStep) {
      const isKnownCached = cachedVoicesSet.has(stepped.voice.id);
      startVoicePreviewFor(stepped.voice.id, {
        debounceMs: isKnownCached ? 100 : 260,
      });
    } else {
      stopVoicePreview();
    }
  };

  const handleQuickAddTemplate = (template: AnyPersonaTemplate) => {
    const draft = buildPersonaDraftFromTemplate(template, mode);
    onSave(draft, null);
    const modeSuffix = draft.mode === 'duplex' ? ' · Duplex 1' : '';
    onNotifyToast?.(
      `Added "${draft.name}" (${draft.voiceName}${modeSuffix}) from Templates`
    );
    onClose();
  };

  const handleLoadTemplateIntoEditor = (template: AnyPersonaTemplate) => {
    const draft = buildPersonaDraftFromTemplate(template, mode);
    setEditingTemplate(null);
    setSaveTemplateOpen(false);
    setTemplateError(null);
    setName(draft.name);
    setAiPrompt('');
    setAvatarColor(draft.avatarColor);
    if (draft.avatarImageUrl) {
      setAvatarMode('image');
      setAvatarImageUrl(draft.avatarImageUrl);
      setAvatarIcon(draft.avatarIcon ?? 'sparkles');
    } else if (draft.avatarIcon) {
      setAvatarMode('icon');
      setAvatarIcon(draft.avatarIcon);
      setAvatarImageUrl(null);
    } else {
      setAvatarMode('letter');
      setAvatarIcon('sparkles');
      setAvatarImageUrl(null);
    }
    setVoiceName(draft.voiceName);
    setVoiceGenderFilter('all');
    if (isCustomPersonaTemplate(template)) {
      setMode(draft.mode ?? 'live');
    }
    setSystemInstruction(draft.systemInstruction);
    setGenerateError(null);
    setGenerateCanTryLocal(false);
    setGeneratedModelMeta(null);
    setGenerateSuccess(
      `Loaded "${template.title}" — review, tweak anything below, then click Create Persona.`
    );
    setActiveTab('custom');
    window.setTimeout(() => nameInputRef.current?.focus(), 20);
  };

  const handleStartEditCustomTemplate = (template: CustomPersonaTemplate) => {
    setEditingTemplate(template);
    setSaveTemplateOpen(false);
    setTemplateError(null);
    setGenerateError(null);
    setGenerateCanTryLocal(false);
    setGeneratedModelMeta(null);
    setGenerateSuccess(null);
    setTemplateTitle(template.title);
    setTemplateTagline(template.tagline);
    setName(template.defaultName);
    setAvatarColor(template.avatarColor);
    if (template.avatarImageUrl) {
      setAvatarMode('image');
      setAvatarImageUrl(template.avatarImageUrl);
      setAvatarIcon(template.avatarIcon ?? 'sparkles');
    } else if (template.avatarIcon) {
      setAvatarMode('icon');
      setAvatarIcon(template.avatarIcon);
      setAvatarImageUrl(null);
    } else {
      setAvatarMode('letter');
      setAvatarIcon('sparkles');
      setAvatarImageUrl(null);
    }
    setVoiceName(template.voiceName);
    setVoiceGenderFilter('all');
    setMode(template.mode ?? 'live');
    setSystemInstruction(template.systemInstruction);
    setActiveTab('custom');
    window.setTimeout(() => templateTitleInputRef.current?.focus(), 20);
  };

  const handleCancelEditCustomTemplate = () => {
    setEditingTemplate(null);
    setTemplateError(null);
    setActiveTab('templates');
  };

  const handleOpenSaveAsTemplate = () => {
    setClonePanelOpen(false);
    setCloneError(null);
    setTemplateError(null);
    setTemplateTitle((prev) => prev.trim() || name.trim() || editingPersona?.name || '');
    setTemplateTagline('');
    setSaveTemplateOpen(true);
    window.setTimeout(() => templateTitleInputRef.current?.focus(), 20);
  };

  const handleSaveCurrentAsTemplate = async () => {
    if (!onSaveCustomTemplate || isSavingTemplate) return;
    const trimmedTitle = templateTitle.trim();
    const fallbackName = name.trim() || editingPersona?.name || '';
    if (!trimmedTitle && !fallbackName) {
      setTemplateError('Enter a template title before saving.');
      templateTitleInputRef.current?.focus();
      return;
    }

    setIsSavingTemplate(true);
    setTemplateError(null);
    try {
      const input = createTemplateInputFromPersona(
        {
          name: fallbackName || trimmedTitle,
          avatarColor,
          avatarIcon: avatarMode === 'icon' ? avatarIcon : null,
          avatarImageUrl: avatarMode === 'image' && avatarImageUrl ? avatarImageUrl : null,
          voiceName,
          mode,
          systemInstruction:
            systemInstruction.trim().length > 0 ? systemInstruction : defaultPrompt,
        },
        {
          title: trimmedTitle || fallbackName,
          tagline: templateTagline,
        }
      );
      const saved = await onSaveCustomTemplate(input, editingTemplate?.id ?? null);
      if (editingTemplate) {
        onNotifyToast?.(`Updated custom template "${saved.title}"`);
        setEditingTemplate(null);
        setActiveTab('templates');
      } else {
        onNotifyToast?.(`Saved "${saved.title}" to Custom Templates`);
        setSaveTemplateOpen(false);
        setTemplateTitle('');
        setTemplateTagline('');
      }
    } catch (err) {
      setTemplateError(
        err instanceof Error ? err.message : 'Could not save custom template.'
      );
    } finally {
      setIsSavingTemplate(false);
    }
  };

  const handleDeleteTemplateClick = async (template: CustomPersonaTemplate) => {
    if (!onDeleteCustomTemplate || deletingTemplateId) return;
    setDeletingTemplateId(template.id);
    setTemplateError(null);
    try {
      await onDeleteCustomTemplate(template.id);
      setConfirmDeleteTemplateId(null);
      if (expandedTemplateId === template.id) {
        setExpandedTemplateId(null);
      }
      onNotifyToast?.(`Deleted template "${template.title}"`);
    } catch (err) {
      setTemplateError(
        err instanceof Error ? err.message : 'Could not delete custom template.'
      );
    } finally {
      setDeletingTemplateId(null);
    }
  };

  const handleExportMarkdownClick = async () => {
    if (!editingPersona || !onExportMarkdown || isExportingMarkdown) return;
    setIsExportingMarkdown(true);
    try {
      await onExportMarkdown(editingPersona);
    } finally {
      setIsExportingMarkdown(false);
    }
  };

  const handleConfirmCloneClick = async () => {
    if (!editingPersona || !onClonePersona || isCloning) return;
    setIsCloning(true);
    setCloneError(null);
    try {
      await onClonePersona(editingPersona, { copyMemory: cloneCopyMemory });
    } catch (err) {
      setCloneError(
        err instanceof Error ? err.message : 'Could not clone persona right now.'
      );
    } finally {
      setIsCloning(false);
    }
  };

  const handleCancelAndRevert = () => {
    if (editingPersona && activeCallInfo?.personaId === editingPersona.id) {
      onPreviewVoiceFx?.(editingPersona.id, null);
    }
    onClose();
  };

  const handleVoiceFxChange = (nextFx: VoiceFxConfig) => {
    setVoiceFx(nextFx);
    if (editingPersona && activeCallInfo?.personaId === editingPersona.id) {
      onPreviewVoiceFx?.(editingPersona.id, nextFx);
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (isEditingCustomTemplate) {
      void handleSaveCurrentAsTemplate();
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setActiveTab('custom');
      window.setTimeout(() => nameInputRef.current?.focus(), 10);
      return;
    }
    onSave(
      {
        name: trimmedName,
        groupName: normalizePersonaGroupName(groupName),
        sidebarNote: normalizePersonaSidebarNote(sidebarNote),
        vibePrompt: normalizePersonaVibePrompt(aiPrompt),
        avatarColor,
        avatarIcon: avatarMode === 'icon' ? avatarIcon : null,
        avatarImageUrl: avatarMode === 'image' && avatarImageUrl ? avatarImageUrl : null,
        voiceName,
        mode,
        ...serializePersonaThinkingLevelPatch(thinkingLevel),
        ...serializePersonaVoiceFxPatch(voiceFx),
        systemInstruction:
          systemInstruction.trim().length > 0 ? systemInstruction : defaultPrompt,
      },
      editingPersona ? editingPersona.id : null
    );
    onClose();
  };

  return (
    <div
      data-testid="persona-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[3px] sm:p-4"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose) {
          handleCancelAndRevert();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="persona-modal-title"
        data-testid="persona-modal"
        className="flex max-h-[92dvh] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated text-[#F2F3F5] shadow-2xl"
      >
        {/* Sleek Live Profile Card Header with Ambient Accent Glow */}
        <div
          className="relative flex items-center justify-between gap-3 border-b border-hairline px-5 py-4 transition-[background] duration-300 sm:px-6"
          style={{
            background: `radial-gradient(ellipse 65% 130% at 10% 0%, ${hexToRgba(avatarColor, 0.26)}, transparent 72%), linear-gradient(180deg, rgba(255,255,255,0.02), transparent)`,
          }}
        >
          <div className="flex min-w-0 items-center gap-3.5">
            <PersonaAvatar
              name={previewName}
              avatarColor={avatarColor}
              avatarIcon={effectivePreviewIcon}
              avatarImageUrl={effectivePreviewImage}
              size="lg"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="persona-modal-title"
                  className="truncate text-base font-semibold tracking-tight text-[#F2F3F5] sm:text-lg"
                >
                  {previewName}
                </h2>
                <span
                  className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide"
                  style={{
                    borderColor: hexToRgba(avatarColor, 0.45),
                    backgroundColor: hexToRgba(avatarColor, 0.14),
                    color: '#E6E8FF',
                  }}
                >
                  {isEditingCustomTemplate
                    ? 'Edit Template'
                    : editingPersona
                      ? 'Profile'
                      : 'New'}
                </span>
                {editingPersona && !isEditingCustomTemplate && editingPersona.isLocked && (
                  <span
                    data-testid="persona-modal-locked-badge"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#5865F2]/45 bg-[#1C2038] px-2 py-0.5 text-[10px] font-semibold text-[#C9D0FF]"
                  >
                    <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    <span>Locked</span>
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[#949BA4]">
                <span>
                  {voiceName} ({formatVoiceGenderLabel(selectedVoiceMeta.gender)})
                </span>
                <span aria-hidden="true">·</span>
                <span className={mode === 'duplex' ? 'font-medium text-[#B4BDFF]' : ''}>
                  {mode === 'duplex' ? 'Duplex 1' : 'Live 1'}
                </span>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                <span className="hidden text-[#80848E] sm:inline">
                  Room glow preview active
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {editingPersona && !isEditingCustomTemplate && onOpenPersonaStats && (
              <button
                type="button"
                onClick={() => onOpenPersonaStats(editingPersona)}
                data-testid="persona-modal-stats-button"
                aria-label={`View stats for ${editingPersona.name}`}
                title={`View detailed stats for ${editingPersona.name}`}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-canvas/70 px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/45 hover:bg-white/[0.09] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
              >
                <BarChart3 className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                <span className="font-mono tabular-nums">{personaStatsLabel || 'Stats'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCancelAndRevert}
              aria-label="Close persona editor"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/10 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Engine Mode selector (+ Create Tabs when creating a new persona) */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-sidebar px-5 py-2.5 sm:px-6">
          {isEditingCustomTemplate ? (
            <div className="flex items-center gap-2 text-xs text-[#949BA4]">
              <button
                type="button"
                onClick={handleCancelEditCustomTemplate}
                className="inline-flex items-center gap-1 rounded-md border border-hairline bg-elevated px-2 py-1 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Templates</span>
              </button>
              <span className="font-medium text-[#DBDEE1]">Editing Custom Template</span>
            </div>
          ) : isCreateMode ? (
            <div
              role="tablist"
              aria-label="Create persona mode"
              className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'custom'}
                onClick={() => setActiveTab('custom')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'custom'
                    ? 'bg-elevated-2 text-[#F2F3F5]'
                    : 'text-[#949BA4] hover:text-[#F2F3F5]'
                }`}
              >
                Custom
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'templates'}
                data-testid="persona-templates-tab"
                onClick={() => setActiveTab('templates')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'templates'
                    ? 'bg-elevated-2 text-[#F2F3F5]'
                    : 'text-[#949BA4] hover:text-[#F2F3F5]'
                }`}
              >
                <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Templates ({totalTemplatesCount})</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[#949BA4]">
              <span className="font-medium text-[#DBDEE1]">Engine Mode</span>
              <span className="hidden sm:inline text-[#6D717A]">·</span>
              <span className="hidden sm:inline text-[#80848E]">
                {mode === 'duplex'
                  ? 'Full-duplex voice + 1 FPS screen share'
                  : 'Voice, text, memory & search'}
              </span>
            </div>
          )}

          {/* Sleek [ Live 1 | Duplex 1 ] Per-Persona Mode Selector */}
          <div className="flex items-center gap-2">
            {isCreateMode && (
              <span className="hidden text-xs font-medium text-[#80848E] sm:inline">Mode</span>
            )}
            <div
              role="group"
              aria-label="Persona engine mode"
              data-testid="persona-mode-toggle"
              className="inline-flex h-8 shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5"
            >
              <button
                type="button"
                onClick={() => setMode('live')}
                aria-pressed={mode === 'live'}
                data-testid="persona-mode-live-btn"
                className={`h-full rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                  mode === 'live'
                    ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                Live 1
              </button>
              <button
                type="button"
                onClick={() => setMode('duplex')}
                aria-pressed={mode === 'duplex'}
                data-testid="persona-mode-duplex-btn"
                className={`inline-flex h-full items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                  mode === 'duplex'
                    ? 'bg-[#5865F2] text-white shadow-xs'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                <Zap className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Duplex 1</span>
              </button>
            </div>
          </div>
        </div>

        {/* Templates Tab View (Create Mode Only) */}
        {isCreateMode && !isEditingCustomTemplate && activeTab === 'templates' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
              <p className="text-xs text-[#949BA4]">
                Load any template into the editor to review and tweak before creating, or use{' '}
                <strong className="text-[#DBDEE1]">Quick Add</strong> for 1-click creation.
              </p>

              {templateError && (
                <div
                  role="alert"
                  className="flex items-start gap-1.5 rounded-lg border border-[#DA373C]/50 bg-[#2A1719] px-3 py-2 text-xs text-[#F8D0D2]"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{templateError}</span>
                </div>
              )}

              {/* User's Saved Custom Templates */}
              <div className="space-y-2.5" data-testid="custom-persona-templates-section">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold tracking-wide text-[#DBDEE1] uppercase">
                    Your Templates ({customTemplates.length})
                  </h3>
                  {customTemplates.length === 0 && (
                    <span className="text-[11px] text-[#80848E]">
                      Save any persona via Customize → Save as Template
                    </span>
                  )}
                </div>

                {customTemplates.length > 0 && (
                  <div className="space-y-2.5" data-testid="custom-persona-templates-list">
                    {customTemplates.map((template) => {
                      const isExpanded = expandedTemplateId === template.id;
                      const isConfirmingDelete = confirmDeleteTemplateId === template.id;
                      const isDeleting = deletingTemplateId === template.id;
                      return (
                        <div
                          key={template.id}
                          data-testid={`custom-template-card-${template.id}`}
                          className="rounded-xl border border-[#2F3346] bg-sidebar p-3.5 transition-colors hover:border-[#434963]"
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div className="flex min-w-0 items-start gap-3">
                              <PersonaAvatar
                                name={template.defaultName}
                                avatarColor={template.avatarColor}
                                avatarIcon={template.avatarIcon}
                                avatarImageUrl={template.avatarImageUrl}
                                size="sm"
                                className="mt-0.5"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                  <h4 className="text-sm font-semibold text-[#F2F3F5]">
                                    {template.title}
                                  </h4>
                                  <span className="rounded-full border border-[#5865F2]/40 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[#C9D0FF]">
                                    Custom
                                  </span>
                                  <span className="text-xs text-[#80848E]">
                                    {template.voiceName}
                                  </span>
                                  <span
                                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                                      template.mode === 'duplex'
                                        ? 'bg-[#5865F2]/20 text-[#B4BDFF]'
                                        : 'bg-elevated-2 text-[#B5BAC1]'
                                    }`}
                                  >
                                    {template.mode === 'duplex' ? 'Duplex 1' : 'Live 1'}
                                  </span>
                                </div>
                                <p className="mt-0.5 text-xs leading-relaxed text-[#949BA4]">
                                  {template.tagline || `Default name: ${template.defaultName}`}
                                </p>
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:justify-start">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedTemplateId(isExpanded ? null : template.id)
                                }
                                aria-expanded={isExpanded}
                                aria-label={`Preview ${template.title}`}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 whitespace-nowrap"
                              >
                                <span>Preview</span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>

                              {onSaveCustomTemplate && (
                                <button
                                  type="button"
                                  onClick={() => handleStartEditCustomTemplate(template)}
                                  aria-label={`Edit template ${template.title}`}
                                  title="Edit template"
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white"
                                >
                                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              )}

                              {onDeleteCustomTemplate &&
                                (isConfirmingDelete ? (
                                  <div className="inline-flex items-center gap-1 rounded-lg border border-[#DA373C]/50 bg-[#2A1719] px-1.5 py-0.5">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteTemplateClick(template)}
                                      disabled={isDeleting}
                                      className="px-1.5 py-0.5 text-[11px] font-semibold text-[#F8D0D2] hover:text-white disabled:opacity-50"
                                    >
                                      {isDeleting ? 'Deleting...' : 'Delete'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteTemplateId(null)}
                                      disabled={isDeleting}
                                      className="px-1 py-0.5 text-[11px] text-[#949BA4] hover:text-white"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteTemplateId(template.id)}
                                    aria-label={`Delete template ${template.title}`}
                                    title="Delete template"
                                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D]"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                ))}

                              <button
                                type="button"
                                onClick={() => handleQuickAddTemplate(template)}
                                aria-label={`Quick add ${template.title}`}
                                title="Create persona immediately with 1 click"
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Quick Add</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleLoadTemplateIntoEditor(template)}
                                aria-label={`Use template ${template.title}`}
                                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#5865F2] px-3 text-xs font-medium text-white transition-colors hover:bg-[#4752C4] whitespace-nowrap"
                              >
                                <span>Use Template</span>
                              </button>
                            </div>
                          </div>

                          {isExpanded && (
                            <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#80848E]">
                                <span>
                                  Default name:{' '}
                                  <strong className="text-[#DBDEE1]">{template.defaultName}</strong>{' '}
                                  · Voice:{' '}
                                  <strong className="text-[#DBDEE1]">{template.voiceName}</strong> ·
                                  Mode:{' '}
                                  <strong className="text-[#DBDEE1]">
                                    {template.mode === 'duplex' ? 'Duplex 1' : 'Live 1'}
                                  </strong>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleLoadTemplateIntoEditor(template)}
                                  className="font-medium text-[#9BA6FA] transition-colors hover:text-white whitespace-nowrap"
                                >
                                  Open in Editor →
                                </button>
                              </div>
                              <pre className="max-h-40 overflow-y-auto rounded-lg border border-hairline bg-canvas p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-[#B5BAC1]">
                                {template.systemInstruction}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Built-in Starter Templates */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold tracking-wide text-[#DBDEE1] uppercase">
                  Starter Templates ({PERSONA_LIBRARY_TEMPLATES.length})
                </h3>

                <div className="space-y-2.5" data-testid="persona-templates-list">
                  {PERSONA_LIBRARY_TEMPLATES.map((template) => {
                    const isExpanded = expandedTemplateId === template.id;
                    return (
                      <div
                        key={template.id}
                        data-testid={`template-card-${template.id}`}
                        className="rounded-xl border border-hairline bg-sidebar p-3.5 transition-colors hover:border-[#343740]"
                      >
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="flex min-w-0 items-start gap-3">
                            <PersonaAvatar
                              name={template.defaultName}
                              avatarColor={template.avatarColor}
                              size="sm"
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <h4 className="text-sm font-semibold text-[#F2F3F5]">
                                  {template.title}
                                </h4>
                                <span className="text-xs text-[#80848E]">
                                  {template.voiceName}
                                </span>
                              </div>
                              <p className="mt-0.5 text-xs leading-relaxed text-[#949BA4]">
                                {template.tagline}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:justify-start">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedTemplateId(isExpanded ? null : template.id)
                              }
                              aria-expanded={isExpanded}
                              aria-label={`Preview ${template.title}`}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 whitespace-nowrap"
                            >
                              <span>Preview</span>
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => handleQuickAddTemplate(template)}
                              aria-label={`Quick add ${template.title}`}
                              title="Create persona immediately with 1 click"
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Quick Add</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleLoadTemplateIntoEditor(template)}
                              aria-label={`Use template ${template.title}`}
                              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#5865F2] px-3 text-xs font-medium text-white transition-colors hover:bg-[#4752C4] whitespace-nowrap"
                            >
                              <span>Use Template</span>
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#80848E]">
                              <span>
                                Default name:{' '}
                                <strong className="text-[#DBDEE1]">{template.defaultName}</strong> ·
                                Voice:{' '}
                                <strong className="text-[#DBDEE1]">{template.voiceName}</strong>
                              </span>
                              <button
                                type="button"
                                onClick={() => handleLoadTemplateIntoEditor(template)}
                                className="font-medium text-[#9BA6FA] transition-colors hover:text-white whitespace-nowrap"
                              >
                                Edit &amp; Create →
                              </button>
                            </div>
                            <pre className="max-h-40 overflow-y-auto rounded-lg border border-hairline bg-canvas p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-[#B5BAC1]">
                              {template.systemInstruction}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-hairline px-6 py-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] whitespace-nowrap"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          /* Custom / Edit Persona (or Edit Custom Template) Profile Form */
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
              {isEditingCustomTemplate && (
                <div
                  data-testid="edit-custom-template-meta"
                  className="grid grid-cols-1 gap-3 rounded-xl border border-[#5865F2]/35 bg-[#181B2C] p-3.5 sm:grid-cols-2"
                >
                  <div className="space-y-1">
                    <label
                      htmlFor="custom-template-title"
                      className="block text-xs font-medium text-[#E0E4FF]"
                    >
                      Template Title
                    </label>
                    <input
                      ref={templateTitleInputRef}
                      id="custom-template-title"
                      type="text"
                      required
                      maxLength={MAX_TEMPLATE_TITLE_CHARS}
                      value={templateTitle}
                      onChange={(e) => setTemplateTitle(e.target.value)}
                      placeholder="e.g. Late-Night Co-Pilot"
                      className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="custom-template-tagline"
                      className="block text-xs font-medium text-[#E0E4FF]"
                    >
                      Description / Tagline
                    </label>
                    <input
                      id="custom-template-tagline"
                      type="text"
                      maxLength={MAX_TEMPLATE_TAGLINE_CHARS}
                      value={templateTagline}
                      onChange={(e) => setTemplateTagline(e.target.value)}
                      placeholder="Optional short description"
                      className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  {templateError && (
                    <p
                      role="alert"
                      className="flex items-start gap-1.5 text-xs text-[#F2797D] sm:col-span-2"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{templateError}</span>
                    </p>
                  )}
                </div>
              )}

              {/* Compact "Generate with AI" Bar */}
              {!isEditingCustomTemplate && (
                <div
                  data-testid="ai-persona-generator"
                  className="rounded-xl border border-[#2C2F3E] bg-[#14151B] p-3"
                >
                  <div className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap sm:gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
                      <Sparkles className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                      <input
                        type="text"
                        value={aiPrompt}
                        onChange={(e) => {
                          if (dictationState !== 'idle') {
                            stopDictation({ abort: true });
                          }
                          if (dictationError) {
                            setDictationError(null);
                          }
                          setAiPrompt(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleGenerateWithAi();
                          }
                        }}
                        disabled={isGenerating || dictationState !== 'idle'}
                        maxLength={AI_PROMPT_MAX_LENGTH}
                        placeholder={
                          dictationState === 'starting'
                            ? 'Starting microphone...'
                            : dictationState === 'recording'
                              ? isCallActive
                                ? 'Recording... (call mic muted)'
                                : 'Recording... click stop when done'
                              : dictationState === 'transcribing'
                                ? 'Transcribing audio...'
                                : 'Describe any vibe, character, or dynamic...'
                        }
                        aria-label="Describe persona to generate with AI"
                        className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6D717A] focus:outline-none disabled:opacity-60"
                      />
                      {aiPrompt && !isGenerating && dictationState === 'idle' && (
                        <button
                          type="button"
                          onClick={() => {
                            if (dictationError) {
                              setDictationError(null);
                            }
                            setAiPrompt('');
                          }}
                          aria-label="Clear vibe description"
                          data-testid="ai-prompt-clear"
                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/10 hover:text-white"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 ml-auto sm:ml-0">
                      {ollamaAvailable && (
                        <div
                          role="radiogroup"
                          aria-label="Persona generator source"
                          data-testid="ai-provider-toggle"
                          className="inline-flex h-8 shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-medium"
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={generateProvider === 'gemini'}
                            disabled={isGenerating}
                            onClick={() => setGenerateProvider('gemini')}
                            title="Generate with Gemini cascade"
                            className={`inline-flex h-full items-center rounded-md px-2 transition-colors disabled:opacity-50 ${
                              generateProvider === 'gemini'
                                ? 'bg-[#5865F2] text-white'
                                : 'text-[#949BA4] hover:text-[#F2F3F5]'
                            }`}
                          >
                            Gemini
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={generateProvider === 'ollama'}
                            disabled={isGenerating}
                            onClick={() => setGenerateProvider('ollama')}
                            title={
                              ollamaModel
                                ? `Use local model: ${ollamaModel}`
                                : 'Use local Ollama model'
                            }
                            data-testid="ai-provider-local"
                            className={`inline-flex h-full items-center rounded-md px-2 transition-colors disabled:opacity-50 ${
                              generateProvider === 'ollama'
                                ? 'bg-[#3C4261] text-white'
                                : 'text-[#949BA4] hover:text-[#F2F3F5]'
                            }`}
                          >
                            Local
                          </button>
                        </div>
                      )}
                      {isMediaRecorderSupported && (
                        <button
                          type="button"
                          onClick={() => void handleToggleDictation()}
                          disabled={
                            isGenerating ||
                            dictationState === 'starting' ||
                            dictationState === 'transcribing'
                          }
                          aria-pressed={dictationState === 'recording'}
                          aria-label={
                            dictationState === 'recording'
                              ? 'Stop recording'
                              : dictationState === 'transcribing'
                                ? 'Transcribing audio'
                                : 'Dictate persona prompt with voice'
                          }
                          title={
                            dictationState === 'recording'
                              ? isCallActive
                                ? 'Recording (call mic muted) — click to stop'
                                : 'Recording... click to stop (max 90s)'
                              : dictationState === 'transcribing'
                                ? 'Transcribing audio...'
                                : 'Dictate prompt with voice (max 90s)'
                          }
                          data-testid="ai-dictate-button"
                          className={`relative inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] disabled:cursor-not-allowed disabled:opacity-60 ${
                            dictationState === 'recording'
                              ? 'border-[#DA373C]/70 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                              : dictationState === 'transcribing'
                                ? 'border-[#5865F2]/50 bg-[#1F2335] text-[#C9D0FF]'
                                : 'w-8 border-hairline bg-elevated px-0 text-[#B5BAC1] hover:border-[#5865F2]/50 hover:bg-elevated-2 hover:text-white'
                          }`}
                        >
                          {dictationState === 'recording' ? (
                            <>
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#F2797D]"
                              />
                              <Square className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
                              <span className="font-mono text-[11px] tabular-nums">
                                {formatDictationElapsed(dictationElapsedMs)}
                              </span>
                            </>
                          ) : dictationState === 'transcribing' ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                              <span className="hidden text-[11px] sm:inline">Transcribing...</span>
                            </>
                          ) : dictationState === 'starting' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleGenerateWithAi()}
                        disabled={
                          isGenerating ||
                          dictationState !== 'idle' ||
                          aiPrompt.trim().length === 0
                        }
                        data-testid="ai-generate-button"
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#5865F2] px-2.5 text-xs font-medium text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-[#262834] disabled:text-[#6D717A] whitespace-nowrap sm:px-3"
                      >
                        {isGenerating ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>Generating...</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Generate</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {dictationError && (
                    <p
                      role="status"
                      aria-live="polite"
                      data-testid="ai-dictate-error"
                      className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-[#F0B232]"
                    >
                      <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{dictationError}</span>
                    </p>
                  )}

                  {generateError && (
                    <div
                      role="alert"
                      data-testid="ai-generate-error"
                      className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#DA373C]/35 bg-[#2A1719] px-2.5 py-2 text-xs text-[#F2797D]"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 break-words">{generateError}</span>
                      {generateCanTryLocal && ollamaAvailable && (
                        <button
                          type="button"
                          onClick={() => void handleGenerateWithAi('ollama')}
                          disabled={isGenerating || aiPrompt.trim().length === 0}
                          data-testid="ai-try-local-button"
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#5865F2]/50 bg-[#1F2335] px-2.5 py-1 text-[11px] font-medium text-[#E0E4FF] transition-colors hover:border-[#7B86FA] hover:bg-[#2A304A] disabled:opacity-50"
                        >
                          {ollamaModel ? `Try Local (${ollamaModel})` : 'Try Local'}
                        </button>
                      )}
                    </div>
                  )}

                  {generateSuccess && (
                    <div
                      role="status"
                      data-testid="ai-generate-success"
                      className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#57F287]"
                    >
                      <span className="inline-flex items-start gap-1.5">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{generateSuccess}</span>
                      </span>
                      {generatedModelMeta && (
                        <span
                          data-testid="ai-generate-model-pill"
                          className="inline-flex items-center rounded-full border border-[#2E3242] bg-[#1A1C24] px-2 py-0.5 text-[10px] font-medium text-[#B5BAC1]"
                        >
                          {generatedModelMeta.provider === 'ollama'
                            ? `Generated with ${generatedModelMeta.modelUsed} (Local)`
                            : `Generated with ${generatedModelMeta.modelUsed}`}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Persona Name */}
              <div className="space-y-1.5">
                <label htmlFor="persona-name" className="text-sm font-medium text-[#F2F3F5]">
                  {isEditingCustomTemplate ? 'Default Persona Name' : 'Persona Name'}
                </label>
                <input
                  ref={nameInputRef}
                  id="persona-name"
                  type="text"
                  required
                  maxLength={32}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Nova"
                  className="w-full rounded-lg border border-hairline bg-canvas px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                />
              </div>

              {/* Compact Organization Row: Group + Quick-Pick Chips & Optional Sidebar Note */}
              {!isEditingCustomTemplate && (
                <div
                  data-testid="persona-organization-section"
                  className="rounded-xl border border-hairline bg-sidebar p-3.5 space-y-2.5"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="persona-group" className="block text-xs font-medium text-[#DBDEE1]">
                        Group <span className="font-normal text-[#6D717A]">(optional)</span>
                      </label>
                      <div className="relative flex items-center">
                        <input
                          id="persona-group"
                          type="text"
                          maxLength={MAX_PERSONA_GROUP_CHARS}
                          value={groupName}
                          onChange={(e) => setGroupName(e.target.value)}
                          placeholder="e.g. Serious, General, Tests"
                          data-testid="persona-group-input"
                          className="w-full rounded-lg border border-hairline bg-canvas py-2 pl-3 pr-8 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                        />
                        {groupName && (
                          <button
                            type="button"
                            onClick={() => setGroupName('')}
                            aria-label="Clear group"
                            data-testid="persona-group-clear"
                            className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/10 hover:text-white"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="persona-note" className="block text-xs font-medium text-[#DBDEE1]">
                        Note <span className="font-normal text-[#6D717A]">(optional subtitle)</span>
                      </label>
                      <input
                        id="persona-note"
                        type="text"
                        maxLength={MAX_PERSONA_NOTE_CHARS}
                        value={sidebarNote}
                        onChange={(e) => setSidebarNote(e.target.value)}
                        placeholder='e.g. "Comm coach"'
                        data-testid="persona-note-input"
                        className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-xs text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-medium uppercase tracking-wide text-[#6D717A]">
                      Quick pick:
                    </span>
                    {(existingGroupNames.length > 0
                      ? existingGroupNames
                      : [...STARTER_PERSONA_GROUPS]
                    ).map((chip) => {
                      const isSelected =
                        groupName.trim().toLowerCase() === chip.trim().toLowerCase();
                      return (
                        <button
                          key={chip}
                          type="button"
                          onClick={() => setGroupName(isSelected ? '' : chip)}
                          aria-pressed={isSelected}
                          data-testid={`persona-group-chip-${chip.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                            isSelected
                              ? 'border-[#5865F2]/70 bg-[#5865F2]/25 text-[#E0E4FF]'
                              : 'border-hairline bg-elevated text-[#949BA4] hover:border-[#3A3D45] hover:text-[#F2F3F5]'
                          }`}
                        >
                          {chip}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Gemini Live Voice Picker, Gender Filter & Rapid Auditioning */}
              <div
                data-testid="voice-picker-section"
                className="space-y-3 rounded-xl border border-hairline bg-sidebar p-3.5 sm:p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="persona-voice" className="text-sm font-medium text-[#F2F3F5]">
                      Gemini Live Voice
                    </label>
                    <span
                      data-testid="selected-voice-gender-badge"
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none ${
                        selectedVoiceMeta.gender === 'female'
                          ? 'border-[#EC4899]/35 bg-[#EC4899]/12 text-[#F9A8D4]'
                          : 'border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#7DD3FC]'
                      }`}
                    >
                      <span aria-hidden="true">
                        {formatVoiceGenderSymbol(selectedVoiceMeta.gender)}
                      </span>
                      <span>{formatVoiceGenderLabel(selectedVoiceMeta.gender)}</span>
                    </span>
                    <span
                      data-testid="voice-filter-position"
                      className="text-[11px] tabular-nums text-[#80848E]"
                    >
                      {voicePosition.inFilter
                        ? `${voicePosition.index + 1} / ${voicePosition.total}`
                        : `Outside filter · press ▶ for ${voiceGenderFilter} (${voicePosition.total})`}
                    </span>
                    {isSelectedVoiceCached && (
                      <span
                        data-testid="voice-cache-status"
                        title={`Saved in voice cache (${Math.max(cachedVoicesSet.size, 1)}/${GEMINI_LIVE_VOICES.length} cached) — plays instantly with 0 API calls`}
                        className="inline-flex items-center gap-1 rounded-full border border-[#23A55A]/30 bg-[#23A55A]/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#7BD89E]"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-[#3BA55D]"
                          aria-hidden="true"
                        />
                        <span>Cached</span>
                      </span>
                    )}
                  </div>

                  {/* All (30) | Female (14) | Male (16) Segmented Filter */}
                  <div
                    role="group"
                    aria-label="Filter voices by gender"
                    data-testid="voice-gender-filter"
                    className="inline-flex h-8 shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5"
                  >
                    {(
                      [
                        { id: 'all', label: `All (${voiceCounts.all})` },
                        { id: 'female', label: `Female (${voiceCounts.female})` },
                        { id: 'male', label: `Male (${voiceCounts.male})` },
                      ] as const
                    ).map((item) => {
                      const active = voiceGenderFilter === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setVoiceGenderFilter(item.id)}
                          aria-pressed={active}
                          data-testid={`voice-filter-${item.id}`}
                          className={`h-full rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                            active
                              ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <select
                    id="persona-voice"
                    value={voiceName}
                    onChange={(e) => {
                      stopVoicePreview();
                      setPreviewError(null);
                      setVoiceName(e.target.value as GeminiLiveVoiceName);
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-3 py-2.5 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                  >
                    {voiceGenderFilter === 'all' ? (
                      <>
                        <optgroup
                          label={`♀ Female (${femaleVoices.length})`}
                          className="bg-elevated text-[#949BA4]"
                        >
                          {femaleVoices.map((voice) => (
                            <option
                              key={voice.id}
                              value={voice.id}
                              className="bg-elevated text-[#F2F3F5]"
                            >
                              {formatVoiceOptionLabel(voice)}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup
                          label={`♂ Male (${maleVoices.length})`}
                          className="bg-elevated text-[#949BA4]"
                        >
                          {maleVoices.map((voice) => (
                            <option
                              key={voice.id}
                              value={voice.id}
                              className="bg-elevated text-[#F2F3F5]"
                            >
                              {formatVoiceOptionLabel(voice)}
                            </option>
                          ))}
                        </optgroup>
                      </>
                    ) : (
                      <>
                        {!voicePosition.inFilter && (
                          <optgroup
                            label="Current selection (outside filter)"
                            className="bg-elevated text-[#949BA4]"
                          >
                            <option
                              value={selectedVoiceMeta.id}
                              className="bg-elevated text-[#F2F3F5]"
                            >
                              {formatVoiceOptionLabel(selectedVoiceMeta)}
                            </option>
                          </optgroup>
                        )}
                        <optgroup
                          label={
                            voiceGenderFilter === 'female'
                              ? `♀ Female (${femaleVoices.length})`
                              : `♂ Male (${maleVoices.length})`
                          }
                          className="bg-elevated text-[#949BA4]"
                        >
                          {(voiceGenderFilter === 'female' ? femaleVoices : maleVoices).map(
                            (voice) => (
                              <option
                                key={voice.id}
                                value={voice.id}
                                className="bg-elevated text-[#F2F3F5]"
                              >
                                {formatVoiceOptionLabel(voice)}
                              </option>
                            )
                          )}
                        </optgroup>
                      </>
                    )}
                  </select>

                  {/* Rapid Auditioning Controls: Prev/Next Stepper + Preview + Auto-preview + Force Refresh */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <div
                      role="group"
                      aria-label="Step through voices"
                      className="inline-flex h-[42px] shrink-0 items-center overflow-hidden rounded-lg border border-hairline bg-elevated"
                    >
                      <button
                        type="button"
                        onClick={() => handleStepVoice(-1)}
                        data-testid="voice-prev-button"
                        aria-label={`Previous ${voiceGenderFilter === 'all' ? '' : `${voiceGenderFilter} `}voice`}
                        title="Previous voice"
                        className="flex h-full w-8 items-center justify-center text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] sm:w-9"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <span className="h-5 w-px bg-hairline" aria-hidden="true" />
                      <button
                        type="button"
                        onClick={() => handleStepVoice(1)}
                        data-testid="voice-next-button"
                        aria-label={`Next ${voiceGenderFilter === 'all' ? '' : `${voiceGenderFilter} `}voice`}
                        title="Next voice"
                        className="flex h-full w-8 items-center justify-center text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] sm:w-9"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleToggleVoicePreview}
                      data-testid="voice-preview-button"
                      aria-label={
                        isPreviewPlaying
                          ? `Stop ${voiceName} voice preview`
                          : `Preview ${voiceName} voice`
                      }
                      title={
                        isPreviewPlaying
                          ? 'Stop preview'
                          : isSelectedVoiceCached
                            ? `Play cached sample of ${voiceName} (instant, 0 API calls)`
                            : `Hear a short sample of ${voiceName} (cached after first play)`
                      }
                      className={`inline-flex h-[42px] flex-1 shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:flex-none sm:px-3 ${
                        isPreviewPlaying
                          ? 'border-[#23A55A]/60 bg-[#1B3324] text-[#B8F5CC] hover:bg-[#23402D]'
                          : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                      }`}
                    >
                      {isPreviewLoading ? (
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]"
                          aria-hidden="true"
                        />
                      ) : isPreviewPlaying ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                      )}
                      <span>
                        {isPreviewLoading ? 'Loading' : isPreviewPlaying ? 'Stop' : 'Preview'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAutoPreviewOnStep((prev) => {
                          const next = !prev;
                          if (!next && autoPreviewTimerRef.current !== null) {
                            window.clearTimeout(autoPreviewTimerRef.current);
                            autoPreviewTimerRef.current = null;
                          }
                          return next;
                        });
                      }}
                      aria-pressed={autoPreviewOnStep}
                      data-testid="voice-auto-preview-toggle"
                      title={
                        autoPreviewOnStep
                          ? 'Auto-preview ON: stepping ◀ / ▶ plays each voice automatically'
                          : 'Auto-preview OFF: stepping ◀ / ▶ switches silently until you click Preview'
                      }
                      className={`inline-flex h-[42px] shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:px-2.5 ${
                        autoPreviewOnStep
                          ? 'border-[#5865F2]/55 bg-[#5865F2]/18 text-[#DCE0FF] hover:bg-[#5865F2]/26'
                          : 'border-hairline bg-elevated text-[#80848E] hover:bg-elevated-2 hover:text-[#DBDEE1]'
                      }`}
                    >
                      {autoPreviewOnStep ? (
                        <Volume2 className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                      ) : (
                        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Auto</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleForceRefreshVoicePreview}
                      disabled={isPreviewLoading}
                      data-testid="voice-refresh-preview-button"
                      aria-label={`Re-fetch live sample for ${voiceName} (bypass cache)`}
                      title="Re-fetch live sample (bypass cache)"
                      className="inline-flex h-[42px] w-9 shrink-0 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${isRefreshingPreview ? 'animate-spin text-[#9BA6FA]' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>

                {previewError && (
                  <p
                    role="alert"
                    data-testid="voice-preview-error"
                    className="flex items-start gap-1 text-[11px] leading-snug text-[#F2797D]"
                  >
                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{previewError}</span>
                  </p>
                )}
              </div>

              {/* Avatar Style & Accent Room Theme Card */}
              <div className="space-y-4 rounded-xl border border-hairline bg-sidebar p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="block text-sm font-medium text-[#F2F3F5]">
                      Avatar &amp; Room Theme
                    </span>
                    <p className="text-[11px] text-[#80848E]">
                      Choose a letter, crisp icon, or uploaded photo (or Ctrl+V to paste) — accent color tints the room glow.
                    </p>
                  </div>

                  {/* 3-Mode Avatar Picker */}
                  <div
                    role="tablist"
                    aria-label="Avatar style"
                    data-testid="avatar-mode-tabs"
                    className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={avatarMode === 'letter'}
                      onClick={() => {
                        setAvatarMode('letter');
                        setAvatarUploadError(null);
                      }}
                      className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        avatarMode === 'letter'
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
                      aria-selected={avatarMode === 'icon'}
                      onClick={() => {
                        setAvatarMode('icon');
                        setAvatarUploadError(null);
                      }}
                      className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        avatarMode === 'icon'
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
                      aria-selected={avatarMode === 'image'}
                      onClick={() => {
                        setAvatarMode('image');
                        setAvatarUploadError(null);
                      }}
                      className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        avatarMode === 'image'
                          ? 'bg-elevated-2 text-[#F2F3F5]'
                          : 'text-[#80848E] hover:text-[#DBDEE1]'
                      }`}
                    >
                      <ImagePlus className="h-3 w-3" aria-hidden="true" />
                      <span>Upload</span>
                    </button>
                  </div>
                </div>

                {/* Curated Icon Grid */}
                {avatarMode === 'icon' && (
                  <div
                    role="radiogroup"
                    aria-label="Persona avatar icon"
                    data-testid="avatar-icon-grid"
                    className="grid grid-cols-6 gap-2 sm:grid-cols-9"
                  >
                    {PERSONA_AVATAR_ICONS.map((item) => {
                      const IconComp = PERSONA_ICON_COMPONENTS[item.id];
                      const selected = avatarIcon === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={item.label}
                          title={item.label}
                          onClick={() => setAvatarIcon(item.id)}
                          className={`flex h-9 w-full items-center justify-center rounded-lg border transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                            selected
                              ? 'border-white/75 text-white shadow-sm'
                              : 'border-hairline bg-elevated text-[#949BA4] hover:border-[#3A3D45] hover:text-[#F2F3F5]'
                          }`}
                          style={
                            selected
                              ? {
                                  backgroundColor: hexToRgba(avatarColor, 0.28),
                                  borderColor: avatarColor,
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

                {/* Upload Image Panel */}
                {avatarMode === 'image' && (
                  <div className="space-y-2">
                    <input
                      ref={avatarFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => void handleAvatarFileChange(e)}
                      aria-label="Upload persona avatar image"
                      className="sr-only"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#343740] bg-canvas p-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <PersonaAvatar
                          name={previewName}
                          avatarColor={avatarColor}
                          avatarImageUrl={avatarImageUrl}
                          size="md"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-[#F2F3F5]">
                            {avatarImageUrl
                              ? `Custom image ready (${uploadedKb ?? 1} KB · 256×256)`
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
                          data-testid="avatar-upload-button"
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#5865F2]/50 bg-[#5865F2]/15 px-3 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white disabled:opacity-50 whitespace-nowrap"
                        >
                          {isProcessingAvatar ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{avatarImageUrl ? 'Replace' : 'Choose Image'}</span>
                        </button>
                        {avatarImageUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              setAvatarImageUrl(null);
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

                {/* Curated Accent Color Swatches */}
                <div className="space-y-2 border-t border-hairline pt-3">
                  <span className="block text-xs font-medium text-[#B5BAC1]">
                    Accent &amp; Room Glow Color
                  </span>
                  <div
                    role="radiogroup"
                    aria-label="Avatar color"
                    className="flex flex-wrap items-center gap-2.5"
                  >
                    {AVATAR_COLOR_OPTIONS.map((option) => {
                      const selected = avatarColor.toLowerCase() === option.hex.toLowerCase();
                      return (
                        <button
                          key={option.hex}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={option.label}
                          title={option.label}
                          onClick={() => setAvatarColor(option.hex)}
                          className={`flex h-7 w-7 items-center justify-center rounded-full transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                            selected
                              ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#141518]'
                              : 'hover:scale-105'
                          }`}
                          style={{
                            backgroundColor: option.hex,
                            boxShadow: selected
                              ? `0 0 12px ${hexToRgba(option.hex, 0.55)}`
                              : undefined,
                          }}
                        >
                          {selected && <Check className="h-3.5 w-3.5 text-white" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Live 1 Thinking Level Selector */}
              <div
                data-testid="persona-thinking-section"
                className="rounded-xl border border-hairline bg-sidebar p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="text-xs font-medium text-[#DBDEE1]">
                      Live 1 Thinking
                    </label>
                    <p className="text-[11px] text-[#80848E]">
                      {mode === 'duplex'
                        ? 'Applies to Live 1 only — Duplex 1 ignores thinking level.'
                        : thinkingLevel === 'minimal'
                          ? 'Fast default — instant banter, lowest Free Tier TPM usage.'
                          : thinkingLevel === 'low'
                            ? 'Brief reasoning — ideal for coaching & interview prep. Slight delay.'
                            : thinkingLevel === 'medium'
                              ? 'Balanced reasoning — good for technical/strategy chats. Watch 65k TPM.'
                              : 'Deep reasoning — best audio-only; continuous Watch/Camera can hit Free Tier 65k TPM.'}
                    </p>
                  </div>

                  <div
                    role="group"
                    aria-label="Live 1 thinking level"
                    data-testid="persona-thinking-toggle"
                    className="inline-flex h-8 shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5"
                  >
                    {PERSONA_THINKING_LEVELS.map((level) => {
                      const selected = thinkingLevel === level;
                      const label =
                        level === 'minimal'
                          ? 'Minimal'
                          : level === 'low'
                            ? 'Low'
                            : level === 'medium'
                              ? 'Med'
                              : 'High';
                      const fullLabel =
                        level === 'minimal'
                          ? 'Minimal (Fast Default)'
                          : level === 'low'
                            ? 'Low'
                            : level === 'medium'
                              ? 'Medium'
                              : 'High';
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => setThinkingLevel(level)}
                          aria-pressed={selected}
                          aria-label={`Live 1 Thinking: ${fullLabel}`}
                          data-testid={`persona-thinking-${level}-btn`}
                          className={`h-full rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                            selected
                              ? level === 'high'
                                ? 'bg-[#F0B232]/20 text-[#F6C860] ring-1 ring-inset ring-[#F0B232]/40'
                                : level === 'low' || level === 'medium'
                                  ? 'bg-[#5865F2]/25 text-[#C9D0FF] ring-1 ring-inset ring-[#5865F2]/45'
                                  : 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {editingPersona &&
                  activeCallInfo &&
                  !activeCallInfo.isDuplex &&
                  activeCallInfo.personaId === editingPersona.id &&
                  mode === 'live' &&
                  thinkingLevel !== activeCallInfo.activeThinkingLevel && (
                    <p
                      data-testid="persona-thinking-restart-hint"
                      className="rounded-lg border border-[#F0B232]/35 bg-[#F0B232]/10 px-2.5 py-1.5 text-[11px] font-medium text-[#F6C860]"
                    >
                      Will apply on your next call — end &amp; restart the active call to switch
                      (running: {activeCallInfo.activeThinkingLevel}).
                    </p>
                  )}
              </div>

              {/* Voice Mastering / FX (Live 1 & Duplex 1 — 0ms client-side Web Audio) */}
              {!isEditingCustomTemplate && (
                <div
                  data-testid="persona-voice-fx-section"
                  className="rounded-xl border border-hairline bg-sidebar"
                >
                  <button
                    type="button"
                    onClick={() => setVoiceFxExpanded((prev) => !prev)}
                    aria-expanded={voiceFxExpanded}
                    data-testid="persona-voice-fx-toggle"
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-3 text-left transition-colors hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <SlidersHorizontal
                        className={`h-3.5 w-3.5 shrink-0 ${
                          voiceFx.enabled ? 'text-[#9BA6FA]' : 'text-[#80848E]'
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-[#DBDEE1]">
                            Voice Mastering / FX
                          </span>
                          <span
                            data-testid="persona-voice-fx-badge"
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${
                              voiceFx.enabled
                                ? 'border-[#5865F2]/45 bg-[#5865F2]/18 text-[#C5CCFF]'
                                : 'border-hairline bg-canvas text-[#80848E]'
                            }`}
                          >
                            {formatVoiceFxSummaryBadge(voiceFx)}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#80848E]">
                          {editingPersona && activeCallInfo?.personaId === editingPersona.id
                            ? 'Live preview active — changes play instantly and revert on Cancel.'
                            : 'Warm up raw AI voice output with zero latency on Live 1 & Duplex 1.'}
                        </p>
                      </div>
                    </div>
                    {voiceFxExpanded ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-[#949BA4]" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[#949BA4]" aria-hidden="true" />
                    )}
                  </button>

                  {voiceFxExpanded && (
                    <div className="border-t border-hairline px-3.5 py-3">
                      <VoiceFxControls
                        value={voiceFx}
                        onChange={handleVoiceFxChange}
                        customPresets={customVoiceFxPresets}
                        onSaveCustomPreset={onSaveCustomVoiceFxPreset}
                        onDeleteCustomPreset={onDeleteCustomVoiceFxPreset}
                        onApplyToAll={
                          onApplyVoiceFxToAll
                            ? (fx) => {
                                setVoiceFx(fx);
                                onApplyVoiceFxToAll(fx);
                              }
                            : undefined
                        }
                        personaCount={existingPersonaNames.length}
                        testIdPrefix="modal-voice-fx"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* System Instructions */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="persona-instructions"
                    className="text-sm font-medium text-[#F2F3F5]"
                  >
                    System Instructions
                  </label>
                  <button
                    type="button"
                    onClick={() => setSystemInstruction(defaultPrompt)}
                    disabled={isDefaultPrompt}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] disabled:pointer-events-none disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset to Default
                  </button>
                </div>
                <textarea
                  id="persona-instructions"
                  value={systemInstruction}
                  onChange={(e) => setSystemInstruction(e.target.value)}
                  rows={12}
                  className="min-h-[240px] h-[32vh] w-full resize-y rounded-lg border border-hairline bg-canvas px-4 py-3 text-[14px] leading-relaxed text-[#DBDEE1] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                />
              </div>
            </div>

            {/* Inline "Save as Template" Bar */}
            {!isEditingCustomTemplate && saveTemplateOpen && onSaveCustomTemplate && (
              <div
                data-testid="save-as-template-panel"
                className="border-t border-[#32364C] bg-[#161824] px-5 py-3 sm:px-6"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                  <div className="min-w-0 flex-1 space-y-1">
                    <label
                      htmlFor="save-template-title"
                      className="block text-[11px] font-medium text-[#C9D0FF]"
                    >
                      Template Title
                    </label>
                    <input
                      ref={templateTitleInputRef}
                      id="save-template-title"
                      type="text"
                      maxLength={MAX_TEMPLATE_TITLE_CHARS}
                      value={templateTitle}
                      onChange={(e) => setTemplateTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveCurrentAsTemplate();
                        }
                      }}
                      placeholder="e.g. Dry Late-Night Co-Pilot"
                      className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <label
                      htmlFor="save-template-tagline"
                      className="block text-[11px] font-medium text-[#B5BAC1]"
                    >
                      Description (optional)
                    </label>
                    <input
                      id="save-template-tagline"
                      type="text"
                      maxLength={MAX_TEMPLATE_TAGLINE_CHARS}
                      value={templateTagline}
                      onChange={(e) => setTemplateTagline(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveCurrentAsTemplate();
                        }
                      }}
                      placeholder="Short note about vibe or role"
                      className="h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                    />
                  </div>
                  <div className="flex shrink-0 items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSaveTemplateOpen(false);
                        setTemplateError(null);
                      }}
                      disabled={isSavingTemplate}
                      className="h-8 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] hover:bg-elevated-2 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveCurrentAsTemplate()}
                      disabled={isSavingTemplate}
                      data-testid="confirm-save-template-button"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:opacity-50 whitespace-nowrap"
                    >
                      {isSavingTemplate ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{isSavingTemplate ? 'Saving...' : 'Save Template'}</span>
                    </button>
                  </div>
                </div>
                {templateError && (
                  <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-[#F2797D]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{templateError}</span>
                  </p>
                )}
              </div>
            )}

            {/* Inline "Clone Persona" Confirm / Options Row */}
            {editingPersona && !isEditingCustomTemplate && clonePanelOpen && onClonePersona && (
              <div
                data-testid="clone-persona-panel"
                className="border-t border-[#32364C] bg-[#161824] px-5 py-3 sm:px-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="truncate text-xs text-[#DBDEE1]">
                      Clone as{' '}
                      <span className="font-semibold text-white">
                        {buildUniqueCloneName(editingPersona.name, existingPersonaNames)}
                      </span>
                      <span className="text-[#80848E]"> · empty chat</span>
                    </span>
                    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-[#DBDEE1]">
                      <input
                        type="checkbox"
                        checked={cloneCopyMemory}
                        onChange={(e) => setCloneCopyMemory(e.target.checked)}
                        disabled={isCloning}
                        data-testid="clone-copy-memory-checkbox"
                        className="h-3.5 w-3.5 rounded border-[#3A3D45] bg-canvas accent-[#5865F2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                      />
                      <span>Copy memory</span>
                    </label>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setClonePanelOpen(false);
                        setCloneError(null);
                      }}
                      disabled={isCloning}
                      className="h-8 rounded-lg px-2.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmCloneClick()}
                      disabled={isCloning}
                      data-testid="confirm-clone-persona-button"
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:opacity-50 whitespace-nowrap"
                    >
                      {isCloning ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{isCloning ? 'Cloning...' : 'Create Clone'}</span>
                    </button>
                  </div>
                </div>
                {cloneError && (
                  <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-[#F2797D]">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{cloneError}</span>
                  </p>
                )}
              </div>
            )}

            {(() => {
              const showSaveTemplateAction = !isEditingCustomTemplate && Boolean(onSaveCustomTemplate);
              const showExportAction = Boolean(editingPersona && !isEditingCustomTemplate && onExportMarkdown);
              const showCloneAction = Boolean(editingPersona && !isEditingCustomTemplate && onClonePersona);
              const showLockAction = Boolean(editingPersona && !isEditingCustomTemplate && onToggleLockPersona);
              const hasAnySecondaryAction =
                showSaveTemplateAction || showExportAction || showCloneAction || showLockAction;

              const handleTriggerSaveTemplate = () => {
                setFooterMoreMenuOpen(false);
                if (saveTemplateOpen) {
                  setSaveTemplateOpen(false);
                } else {
                  handleOpenSaveAsTemplate();
                }
              };

              const handleTriggerClone = () => {
                setFooterMoreMenuOpen(false);
                if (clonePanelOpen) {
                  if (!isCloning) {
                    setClonePanelOpen(false);
                    setCloneError(null);
                  }
                } else {
                  setSaveTemplateOpen(false);
                  setTemplateError(null);
                  setCloneError(null);
                  setCloneCopyMemory(true);
                  setClonePanelOpen(true);
                }
              };

              return (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-sidebar px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:gap-2.5 sm:px-6 sm:py-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {isCompactFooter ? (
                      hasAnySecondaryAction && (
                        <div ref={footerMoreMenuRef} className="relative shrink-0">
                          <button
                            type="button"
                            onClick={() => setFooterMoreMenuOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={footerMoreMenuOpen}
                            data-testid="persona-footer-more-button"
                            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                              footerMoreMenuOpen
                                ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF]'
                                : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                            }`}
                          >
                            <MoreHorizontal className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                            <span>More</span>
                            <ChevronUp
                              className={`h-3 w-3 text-[#8B909A] transition-transform ${
                                footerMoreMenuOpen ? 'rotate-180' : ''
                              }`}
                              aria-hidden="true"
                            />
                          </button>

                          {footerMoreMenuOpen && (
                            <div
                              role="menu"
                              aria-label="More persona actions"
                              data-testid="persona-footer-more-menu"
                              className="absolute bottom-full left-0 z-30 mb-2 w-52 overflow-hidden rounded-xl border border-[#2F323C] bg-[#14161B] p-1 shadow-[0_14px_36px_rgba(0,0,0,0.65)] backdrop-blur-md"
                            >
                              {showSaveTemplateAction && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={handleTriggerSaveTemplate}
                                  data-testid="save-as-template-button"
                                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                                    saveTemplateOpen
                                      ? 'bg-[#5865F2]/20 text-[#E0E4FF]'
                                      : 'text-[#DBDEE1] hover:bg-white/[0.07] hover:text-white'
                                  }`}
                                >
                                  <BookmarkPlus className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                  <span>Save as Template</span>
                                </button>
                              )}

                              {showExportAction && editingPersona && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setFooterMoreMenuOpen(false);
                                    void handleExportMarkdownClick();
                                  }}
                                  disabled={isExportingMarkdown}
                                  data-testid="persona-export-markdown-button"
                                  aria-label={`Export ${editingPersona.name} complete dossier as Markdown`}
                                  title={`Download complete ${editingPersona.name} dossier (.md): System Instructions, Persona Memory, Today's Arc, Pinned Messages, Call Recaps & full transcript`}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-55"
                                >
                                  {isExportingMarkdown ? (
                                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                  )}
                                  <span>{isExportingMarkdown ? 'Exporting...' : 'Export .md'}</span>
                                </button>
                              )}

                              {showCloneAction && editingPersona && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={handleTriggerClone}
                                  disabled={isCloning}
                                  data-testid="persona-clone-button"
                                  aria-expanded={clonePanelOpen}
                                  aria-label={`Clone ${editingPersona.name}`}
                                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                                    clonePanelOpen
                                      ? 'bg-[#5865F2]/20 text-[#E0E4FF]'
                                      : 'text-[#DBDEE1] hover:bg-white/[0.07] hover:text-white'
                                  }`}
                                >
                                  <Copy className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                  <span>Clone</span>
                                </button>
                              )}

                              {showLockAction && editingPersona && onToggleLockPersona && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setFooterMoreMenuOpen(false);
                                    onToggleLockPersona(editingPersona, !editingPersona.isLocked);
                                  }}
                                  data-testid="persona-lock-toggle-button"
                                  aria-pressed={Boolean(editingPersona.isLocked)}
                                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                                    editingPersona.isLocked
                                      ? 'bg-[#5865F2]/20 text-[#E0E4FF] hover:bg-[#5865F2]/30'
                                      : 'text-[#DBDEE1] hover:bg-white/[0.07] hover:text-white'
                                  }`}
                                >
                                  {editingPersona.isLocked ? (
                                    <>
                                      <LockOpen className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                      <span>Unlock</span>
                                    </>
                                  ) : (
                                    <>
                                      <Lock className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                      <span>Lock</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    ) : (
                      <>
                        {showSaveTemplateAction && (
                          <button
                            type="button"
                            onClick={handleTriggerSaveTemplate}
                            data-testid="save-as-template-button"
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                              saveTemplateOpen
                                ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF]'
                                : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                            }`}
                          >
                            <BookmarkPlus className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                            <span>Save as Template</span>
                          </button>
                        )}

                        {showExportAction && editingPersona && (
                          <button
                            type="button"
                            onClick={() => void handleExportMarkdownClick()}
                            disabled={isExportingMarkdown}
                            data-testid="persona-export-markdown-button"
                            aria-label={`Export ${editingPersona.name} complete dossier as Markdown`}
                            title={`Download complete ${editingPersona.name} dossier (.md): System Instructions, Persona Memory, Today's Arc, Pinned Messages, Call Recaps & full transcript`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-elevated px-3 py-2 text-xs font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                          >
                            {isExportingMarkdown ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                            ) : (
                              <Download className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                            )}
                            <span>{isExportingMarkdown ? 'Exporting...' : 'Export .md'}</span>
                          </button>
                        )}

                        {showCloneAction && editingPersona && (
                          <button
                            type="button"
                            onClick={handleTriggerClone}
                            disabled={isCloning}
                            data-testid="persona-clone-button"
                            aria-expanded={clonePanelOpen}
                            aria-label={`Clone ${editingPersona.name}`}
                            title={`Clone ${editingPersona.name} to safely test prompt, voice, or Duplex tweaks`}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] disabled:cursor-not-allowed disabled:opacity-55 whitespace-nowrap ${
                              clonePanelOpen
                                ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF]'
                                : 'border-hairline bg-elevated text-[#DBDEE1] hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white'
                            }`}
                          >
                            <Copy className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                            <span>Clone</span>
                          </button>
                        )}

                        {showLockAction && editingPersona && onToggleLockPersona && (
                          <button
                            type="button"
                            onClick={() => onToggleLockPersona(editingPersona, !editingPersona.isLocked)}
                            data-testid="persona-lock-toggle-button"
                            aria-pressed={Boolean(editingPersona.isLocked)}
                            title={
                              editingPersona.isLocked
                                ? 'Unlock persona (requires your password)'
                                : 'Lock persona to protect against accidental delete or reset'
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                              editingPersona.isLocked
                                ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#E0E4FF] hover:bg-[#5865F2]/30'
                                : 'border-hairline bg-elevated text-[#DBDEE1] hover:border-[#5865F2]/45 hover:bg-elevated-2 hover:text-white'
                            }`}
                          >
                            {editingPersona.isLocked ? (
                              <>
                                <LockOpen className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                                <span>Unlock</span>
                              </>
                            ) : (
                              <>
                                <Lock className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                                <span>Lock</span>
                              </>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 sm:gap-3">
                    <button
                      type="button"
                      onClick={
                        isEditingCustomTemplate
                          ? handleCancelEditCustomTemplate
                          : handleCancelAndRevert
                      }
                      className="h-9 rounded-lg px-3 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-auto sm:px-4 sm:py-2"
                    >
                      {isEditingCustomTemplate ? 'Back to Templates' : 'Cancel'}
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingTemplate || isCloning}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3.5 text-sm font-medium text-white transition-colors hover:bg-[#4752C4] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:h-auto sm:px-4 sm:py-2"
                    >
                      {isSavingTemplate && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>
                        {isEditingCustomTemplate
                          ? isSavingTemplate
                            ? 'Saving...'
                            : 'Save Template'
                          : editingPersona
                            ? 'Save Persona'
                            : 'Create Persona'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })()}
          </form>
        )}
      </div>
    </div>
  );
}
