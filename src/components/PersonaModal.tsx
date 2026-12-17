import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Layers,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Type,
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
import type { PersonaLibraryTemplate } from '../constants/personaTemplates';
import {
  estimateDataUrlDecodedBytes,
  PERSONA_AVATAR_ICONS,
  resizeAvatarImageFile,
} from '../utils/personaAvatar';
import type { PersonaAvatarIconId } from '../utils/personaAvatar';
import type { Persona, PersonaDraftInput, PersonaMode } from '../utils/personaStorage';
import { hexToRgba } from '../utils/visualizerMath';
import {
  createPlayableAudioBlob,
  getCachedVoicePreview,
  setCachedVoicePreview,
} from '../utils/voicePreviewCache';
import { PERSONA_ICON_COMPONENTS, PersonaAvatar } from './PersonaAvatar';

interface PersonaModalProps {
  isOpen: boolean;
  editingPersona: Persona | null;
  initialTab?: ModalTab;
  customApiKey: string;
  onClose: () => void;
  onSave: (draft: PersonaDraftInput, editingId: string | null) => void;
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
  error?: string;
}

export function PersonaModal({
  isOpen,
  editingPersona,
  initialTab = 'custom',
  customApiKey,
  onClose,
  onSave,
  onNotifyToast,
}: PersonaModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('custom');
  const [name, setName] = useState('');
  const [avatarColor, setAvatarColor] = useState<string>(AVATAR_COLOR_OPTIONS[0].hex);
  const [avatarMode, setAvatarMode] = useState<AvatarPickerMode>('letter');
  const [avatarIcon, setAvatarIcon] = useState<PersonaAvatarIconId>('sparkles');
  const [avatarImageUrl, setAvatarImageUrl] = useState<string | null>(null);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
  const [isProcessingAvatar, setIsProcessingAvatar] = useState(false);

  const [voiceName, setVoiceName] = useState<GeminiLiveVoiceName>('Aoede');
  const [mode, setMode] = useState<PersonaMode>('live');
  const [systemInstruction, setSystemInstruction] = useState(DEFAULT_SYSTEM_INSTRUCTIONS);

  const [aiPrompt, setAiPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generateSuccess, setGenerateSuccess] = useState<string | null>(null);
  const [expandedTemplateId, setExpandedTemplateId] = useState<string | null>(null);

  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const backdropMouseDownRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);

  const stopVoicePreview = useCallback(() => {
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
    setIsPreviewPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopVoicePreview();
    };
  }, [stopVoicePreview]);

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      stopVoicePreview();
      return;
    }
    setActiveTab(editingPersona ? 'custom' : initialTab);
    setAiPrompt('');
    setIsGenerating(false);
    setGenerateError(null);
    setGenerateSuccess(null);
    setPreviewError(null);
    setAvatarUploadError(null);
    setIsProcessingAvatar(false);
    setExpandedTemplateId(null);
    stopVoicePreview();

    if (editingPersona) {
      setName(editingPersona.name);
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
      setSystemInstruction(editingPersona.systemInstruction);
    } else {
      setName('');
      setAvatarColor(AVATAR_COLOR_OPTIONS[2].hex);
      setAvatarMode('letter');
      setAvatarIcon('sparkles');
      setAvatarImageUrl(null);
      setVoiceName('Aoede');
      setMode('live');
      setSystemInstruction(DEFAULT_SYSTEM_INSTRUCTIONS);
    }
    window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
  }, [isOpen, editingPersona, initialTab, stopVoicePreview]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isCreateMode = !editingPersona;
  const defaultPrompt = editingPersona
    ? getDefaultPromptForPersonaId(editingPersona.id)
    : DEFAULT_SYSTEM_INSTRUCTIONS;
  const isDefaultPrompt = systemInstruction.trim() === defaultPrompt.trim();

  const effectivePreviewIcon = avatarMode === 'icon' ? avatarIcon : null;
  const effectivePreviewImage = avatarMode === 'image' ? avatarImageUrl : null;
  const previewName = name.trim() || (editingPersona ? editingPersona.name : 'New Persona');
  const uploadedKb = avatarImageUrl
    ? Math.max(1, Math.round(estimateDataUrlDecodedBytes(avatarImageUrl) / 1024))
    : null;

  const handleAvatarFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setAvatarUploadError(null);
    setIsProcessingAvatar(true);
    try {
      const dataUrl = await resizeAvatarImageFile(file);
      setAvatarImageUrl(dataUrl);
      setAvatarMode('image');
    } catch (err) {
      setAvatarUploadError(
        err instanceof Error ? err.message : 'Could not process image. Try PNG, JPEG, or WebP.'
      );
    } finally {
      setIsProcessingAvatar(false);
    }
  };

  const handleGenerateWithAi = async () => {
    const description = aiPrompt.trim();
    if (!description || isGenerating) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsGenerating(true);
    setGenerateError(null);
    setGenerateSuccess(null);

    try {
      const response = await fetch('/api/personas/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description,
          customApiKey: customApiKey.trim() || undefined,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as GeneratePersonaResponse;
      if (!response.ok || !payload.persona) {
        throw new Error(payload.error || `Generation failed (HTTP ${response.status}).`);
      }

      const generated = payload.persona;
      setName(generated.name.slice(0, 32));
      setAvatarColor(generated.avatarColor || AVATAR_COLOR_OPTIONS[0].hex);
      if (isValidVoiceName(generated.voiceName)) {
        setVoiceName(generated.voiceName);
      }
      setSystemInstruction(generated.systemInstruction);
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

  const playCachedPreviewAudio = async (audioBase64: string, mimeType: string) => {
    stopVoicePreview();
    const blob = createPlayableAudioBlob(audioBase64, mimeType);
    const objectUrl = URL.createObjectURL(blob);
    previewObjectUrlRef.current = objectUrl;

    const audio = new Audio(objectUrl);
    previewAudioRef.current = audio;
    setIsPreviewPlaying(true);

    audio.onended = () => {
      stopVoicePreview();
    };
    audio.onerror = () => {
      stopVoicePreview();
      setPreviewError('Could not play voice sample in this browser.');
    };

    try {
      await audio.play();
    } catch {
      stopVoicePreview();
      setPreviewError('Playback was blocked by the browser. Click Preview again.');
    }
  };

  const handleToggleVoicePreview = async () => {
    if (isPreviewPlaying || isPreviewLoading) {
      stopVoicePreview();
      return;
    }

    setPreviewError(null);
    const cached = getCachedVoicePreview(voiceName);
    if (cached) {
      await playCachedPreviewAudio(cached.audioBase64, cached.mimeType);
      return;
    }

    const controller = new AbortController();
    previewAbortRef.current = controller;
    setIsPreviewLoading(true);

    try {
      const response = await fetch('/api/voices/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          voiceName,
          customApiKey: customApiKey.trim() || undefined,
        }),
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        audioBase64?: string;
        mimeType?: string;
        error?: string;
      };

      if (!response.ok || !payload.audioBase64) {
        throw new Error(payload.error || `Voice preview failed (HTTP ${response.status}).`);
      }

      const mimeType = payload.mimeType || 'audio/wav';
      setCachedVoicePreview({
        voiceName,
        audioBase64: payload.audioBase64,
        mimeType,
      });

      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
      }
      setIsPreviewLoading(false);
      await playCachedPreviewAudio(payload.audioBase64, mimeType);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
      }
      setIsPreviewLoading(false);
      setIsPreviewPlaying(false);
      setPreviewError(
        err instanceof Error ? err.message : 'Could not preview this voice right now.'
      );
    }
  };

  const handleQuickAddTemplate = (template: PersonaLibraryTemplate) => {
    onSave(
      {
        name: template.defaultName,
        avatarColor: template.avatarColor,
        avatarIcon: null,
        avatarImageUrl: null,
        voiceName: template.voiceName,
        mode,
        systemInstruction: template.systemInstruction,
      },
      null
    );
    const modeSuffix = mode === 'duplex' ? ' · Duplex 1' : '';
    onNotifyToast?.(
      `Added "${template.defaultName}" (${template.voiceName}${modeSuffix}) from Templates`
    );
    onClose();
  };

  const handleLoadTemplateIntoEditor = (template: PersonaLibraryTemplate) => {
    setName(template.defaultName);
    setAvatarColor(template.avatarColor);
    setAvatarMode('letter');
    setAvatarImageUrl(null);
    setVoiceName(template.voiceName);
    setSystemInstruction(template.systemInstruction);
    setGenerateError(null);
    setGenerateSuccess(`Loaded "${template.title}" template — customize anything below.`);
    setActiveTab('custom');
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setActiveTab('custom');
      window.setTimeout(() => nameInputRef.current?.focus(), 10);
      return;
    }
    onSave(
      {
        name: trimmedName,
        avatarColor,
        avatarIcon: avatarMode === 'icon' ? avatarIcon : null,
        avatarImageUrl: avatarMode === 'image' && avatarImageUrl ? avatarImageUrl : null,
        voiceName,
        mode,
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
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="persona-modal-title"
        data-testid="persona-modal"
        className="flex max-h-[92vh] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated text-[#F2F3F5] shadow-2xl"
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
                  {editingPersona ? 'Profile' : 'New'}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[#949BA4]">
                <span>{voiceName} voice</span>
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

          <button
            type="button"
            onClick={onClose}
            aria-label="Close persona editor"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-white/10 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Engine Mode selector (+ Create Tabs when creating a new persona) */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-hairline bg-sidebar px-5 py-2.5 sm:px-6">
          {isCreateMode ? (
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
                <span>Templates ({PERSONA_LIBRARY_TEMPLATES.length})</span>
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
        {isCreateMode && activeTab === 'templates' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 py-4 sm:px-6">
              <p className="text-xs text-[#949BA4]">
                Preview any starter persona and add it to your sidebar with one click.
              </p>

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
                              <h3 className="text-sm font-semibold text-[#F2F3F5]">
                                {template.title}
                              </h3>
                              <span className="text-xs text-[#80848E]">
                                {template.voiceName}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs leading-relaxed text-[#949BA4]">
                              {template.tagline}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center justify-end gap-1.5 sm:justify-start">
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
                            aria-label={`Add ${template.title}`}
                            className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#5865F2] px-3 text-xs font-medium text-white transition-colors hover:bg-[#4752C4] whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Add</span>
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="mt-3 space-y-2.5 border-t border-hairline pt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#80848E]">
                            <span>
                              Default name: <strong className="text-[#DBDEE1]">{template.defaultName}</strong> · Voice:{' '}
                              <strong className="text-[#DBDEE1]">{template.voiceName}</strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => handleLoadTemplateIntoEditor(template)}
                              className="font-medium text-[#9BA6FA] transition-colors hover:text-white whitespace-nowrap"
                            >
                              Customize in Editor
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
          /* Custom / Edit Persona Profile Form */
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
              {/* Compact "Generate with AI" Bar */}
              <div
                data-testid="ai-persona-generator"
                className="rounded-xl border border-[#2C2F3E] bg-[#14151B] p-3"
              >
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleGenerateWithAi();
                      }
                    }}
                    disabled={isGenerating}
                    maxLength={600}
                    placeholder="Describe any vibe, character, or dynamic..."
                    aria-label="Describe persona to generate with AI"
                    className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6D717A] focus:outline-none disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => void handleGenerateWithAi()}
                    disabled={isGenerating || aiPrompt.trim().length === 0}
                    data-testid="ai-generate-button"
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3 text-xs font-medium text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-[#262834] disabled:text-[#6D717A] whitespace-nowrap"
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

                {generateError && (
                  <p
                    role="alert"
                    data-testid="ai-generate-error"
                    className="mt-2 flex items-start gap-1.5 text-xs text-[#F2797D]"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{generateError}</span>
                  </p>
                )}

                {generateSuccess && (
                  <p
                    role="status"
                    data-testid="ai-generate-success"
                    className="mt-2 flex items-start gap-1.5 text-xs text-[#57F287]"
                  >
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{generateSuccess}</span>
                  </p>
                )}
              </div>

              {/* Name & Voice Row */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="persona-name" className="text-sm font-medium text-[#F2F3F5]">
                    Persona Name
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

                <div className="space-y-1.5">
                  <label htmlFor="persona-voice" className="text-sm font-medium text-[#F2F3F5]">
                    Gemini Live Voice
                  </label>
                  <div className="flex items-center gap-2">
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
                      {GEMINI_LIVE_VOICES.map((voice) => (
                        <option key={voice.id} value={voice.id} className="bg-elevated text-[#F2F3F5]">
                          {voice.label} — {voice.note}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleToggleVoicePreview()}
                      data-testid="voice-preview-button"
                      aria-label={
                        isPreviewPlaying
                          ? `Stop ${voiceName} voice preview`
                          : `Preview ${voiceName} voice`
                      }
                      title={
                        isPreviewPlaying
                          ? 'Stop preview'
                          : `Hear a short sample of ${voiceName} (cached after first play)`
                      }
                      className={`inline-flex h-[42px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                        isPreviewPlaying
                          ? 'border-[#23A55A]/60 bg-[#1B3324] text-[#B8F5CC] hover:bg-[#23402D]'
                          : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                      }`}
                    >
                      {isPreviewLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                      ) : isPreviewPlaying ? (
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                      )}
                      <span>
                        {isPreviewLoading ? 'Loading' : isPreviewPlaying ? 'Stop' : 'Preview'}
                      </span>
                    </button>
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
              </div>

              {/* Avatar Style & Accent Room Theme Card */}
              <div className="space-y-4 rounded-xl border border-hairline bg-sidebar p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="block text-sm font-medium text-[#F2F3F5]">
                      Avatar &amp; Room Theme
                    </span>
                    <p className="text-[11px] text-[#80848E]">
                      Choose a letter, crisp icon, or uploaded photo — accent color tints the room glow.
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
                              : 'Upload a square or portrait photo'}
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

            <div className="flex items-center justify-end gap-3 border-t border-hairline bg-sidebar px-5 py-3.5 sm:px-6">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#5865F2] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
              >
                {editingPersona ? 'Save Persona' : 'Create Persona'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
