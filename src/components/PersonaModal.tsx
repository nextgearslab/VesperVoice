import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Layers,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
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
import type { Persona, PersonaDraftInput, PersonaMode } from '../utils/personaStorage';
import {
  createPlayableAudioBlob,
  getCachedVoicePreview,
  setCachedVoicePreview,
} from '../utils/voicePreviewCache';

interface PersonaModalProps {
  isOpen: boolean;
  editingPersona: Persona | null;
  customApiKey: string;
  onClose: () => void;
  onSave: (draft: PersonaDraftInput, editingId: string | null) => void;
  onNotifyToast?: (message: string) => void;
}

type ModalTab = 'custom' | 'templates';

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
  customApiKey,
  onClose,
  onSave,
  onNotifyToast,
}: PersonaModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('custom');
  const [name, setName] = useState('');
  const [avatarColor, setAvatarColor] = useState<string>(AVATAR_COLOR_OPTIONS[0].hex);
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
    setActiveTab('custom');
    setAiPrompt('');
    setIsGenerating(false);
    setGenerateError(null);
    setGenerateSuccess(null);
    setPreviewError(null);
    setExpandedTemplateId(null);
    stopVoicePreview();

    if (editingPersona) {
      setName(editingPersona.name);
      setAvatarColor(editingPersona.avatarColor);
      setVoiceName(editingPersona.voiceName);
      setMode(editingPersona.mode ?? 'live');
      setSystemInstruction(editingPersona.systemInstruction);
    } else {
      setName('');
      setAvatarColor(AVATAR_COLOR_OPTIONS[5].hex);
      setVoiceName('Aoede');
      setMode('live');
      setSystemInstruction(DEFAULT_SYSTEM_INSTRUCTIONS);
    }
    window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
  }, [isOpen, editingPersona, stopVoicePreview]);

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
  const previewInitial = (name.trim()[0] || '?').toUpperCase();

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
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
        className="flex max-h-[90vh] w-[92vw] max-w-[820px] flex-col rounded-2xl border border-[#26282D] bg-[#1A1B1E] text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#26282D] px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-semibold text-white"
              style={{ backgroundColor: avatarColor }}
            >
              {previewInitial}
            </div>
            <div className="min-w-0">
              <h2
                id="persona-modal-title"
                className="truncate text-base font-semibold text-[#F2F3F5]"
              >
                {editingPersona ? `Edit ${editingPersona.name}` : 'Create Persona'}
              </h2>
              <p className="truncate text-xs text-[#949BA4]">
                {voiceName} voice · {mode === 'duplex' ? 'Duplex 1' : 'Live 1'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close persona editor"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Engine Mode selector (+ Create Tabs when creating a new persona) */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#26282D] bg-[#16171A] px-5 py-2.5 sm:px-6">
          {isCreateMode ? (
            <div
              role="tablist"
              aria-label="Create persona mode"
              className="inline-flex items-center gap-0.5 rounded-lg border border-[#2B2D31] bg-[#111214] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'custom'}
                onClick={() => setActiveTab('custom')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === 'custom'
                    ? 'bg-[#2B2D31] text-[#F2F3F5]'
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
                    ? 'bg-[#2B2D31] text-[#F2F3F5]'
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
              className="inline-flex h-8 shrink-0 items-center rounded-lg border border-[#2B2D31] bg-[#111214] p-0.5"
            >
              <button
                type="button"
                onClick={() => setMode('live')}
                aria-pressed={mode === 'live'}
                data-testid="persona-mode-live-btn"
                className={`h-full rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                  mode === 'live'
                    ? 'bg-[#2B2D31] text-[#F2F3F5] shadow-xs'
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
                      className="rounded-xl border border-[#26282D] bg-[#141518] p-3.5 transition-colors hover:border-[#343740]"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex min-w-0 items-start gap-3">
                          <div
                            className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
                            style={{ backgroundColor: template.avatarColor }}
                          >
                            {template.defaultName[0].toUpperCase()}
                          </div>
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
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-2.5 text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] whitespace-nowrap"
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
                        <div className="mt-3 space-y-2.5 border-t border-[#232428] pt-3">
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
                          <pre className="max-h-40 overflow-y-auto rounded-lg border border-[#232428] bg-[#111214] p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-[#B5BAC1]">
                            {template.systemInstruction}
                          </pre>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-[#26282D] px-6 py-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] whitespace-nowrap"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          /* Custom / Edit Persona Form with compact "✨ Generate with AI" bar */
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
              {/* Compact "✨ Generate with AI" Bar */}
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
                    className="w-full rounded-lg border border-[#2B2D31] bg-[#111214] px-3.5 py-2.5 text-sm text-[#F2F3F5] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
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
                      className="min-w-0 flex-1 rounded-lg border border-[#2B2D31] bg-[#111214] px-3 py-2.5 text-sm text-[#F2F3F5] transition-colors focus:border-[#5865F2] focus:outline-none"
                    >
                      {GEMINI_LIVE_VOICES.map((voice) => (
                        <option key={voice.id} value={voice.id} className="bg-[#1A1B1E] text-[#F2F3F5]">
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
                          : 'border-[#2B2D31] bg-[#1E1F22] text-[#DBDEE1] hover:bg-[#2B2D31] hover:text-white'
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

              <div className="space-y-2">
                <span className="block text-sm font-medium text-[#F2F3F5]">Avatar Color</span>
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
                        onClick={() => setAvatarColor(option.hex)}
                        className={`h-8 w-8 rounded-full transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                          selected
                            ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#1A1B1E]'
                            : 'hover:scale-105'
                        }`}
                        style={{ backgroundColor: option.hex }}
                      />
                    );
                  })}
                </div>
              </div>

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
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] disabled:pointer-events-none disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Reset to Default
                  </button>
                </div>
                <textarea
                  id="persona-instructions"
                  value={systemInstruction}
                  onChange={(e) => setSystemInstruction(e.target.value)}
                  rows={14}
                  className="min-h-[300px] h-[38vh] w-full resize-y rounded-lg border border-[#2B2D31] bg-[#111214] px-4 py-3.5 text-[14px] leading-relaxed text-[#DBDEE1] placeholder-[#6D717A] transition-colors focus:border-[#5865F2] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-[#26282D] px-6 py-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-[#B5BAC1] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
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
