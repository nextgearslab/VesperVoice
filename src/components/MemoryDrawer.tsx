import {
  Brain,
  Check,
  Clock,
  Globe,
  Loader2,
  Save,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatCallDuration } from '../utils/captions';
import {
  countWords,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_WORDS,
} from '../utils/memoryHelpers';
import type {
  CallSummaryEntry,
  GlobalMemoryState,
  PersonaMemoryState,
} from '../utils/memoryHelpers';
import type { Persona } from '../utils/personaStorage';

type MemoryTab = 'persona' | 'global' | 'summaries';

interface MemoryDrawerProps {
  isOpen: boolean;
  persona: Persona;
  globalMemory: GlobalMemoryState;
  personaMemory: PersonaMemoryState;
  summaries: CallSummaryEntry[];
  isConsolidating: boolean;
  canConsolidate: boolean;
  isLoading?: boolean;
  isSyncedMode: boolean;
  onClose: () => void;
  onSavePersonaMemory: (patch: {
    content?: string;
    autoUpdate?: boolean;
    useGlobalMemory?: boolean;
  }) => Promise<void>;
  onSaveGlobalMemory: (content: string) => Promise<void>;
  onDeleteSummary: (summaryId: string) => Promise<void>;
  onConsolidateNow: () => Promise<void>;
}

function formatSummaryDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function MemoryDrawer({
  isOpen,
  persona,
  globalMemory,
  personaMemory,
  summaries,
  isConsolidating,
  canConsolidate,
  isLoading = false,
  isSyncedMode,
  onClose,
  onSavePersonaMemory,
  onSaveGlobalMemory,
  onDeleteSummary,
  onConsolidateNow,
}: MemoryDrawerProps) {
  const [activeTab, setActiveTab] = useState<MemoryTab>('persona');
  const [personaDraft, setPersonaDraft] = useState(personaMemory.content);
  const [globalDraft, setGlobalDraft] = useState(globalMemory.content);
  const [savingPersona, setSavingPersona] = useState(false);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savedPersonaFlash, setSavedPersonaFlash] = useState(false);
  const [savedGlobalFlash, setSavedGlobalFlash] = useState(false);
  const [deletingSummaryId, setDeletingSummaryId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const backdropMouseDownRef = useRef(false);

  // Sync drafts when switching personas or when consolidation/hydration updates memory
  useEffect(() => {
    setPersonaDraft(personaMemory.content);
  }, [persona.id, personaMemory.content, personaMemory.updatedAt]);

  useEffect(() => {
    setGlobalDraft(globalMemory.content);
  }, [globalMemory.content, globalMemory.updatedAt]);

  useEffect(() => {
    if (!isOpen) {
      setInlineError(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const personaDirty = personaDraft.trim() !== personaMemory.content.trim();
  const globalDirty = globalDraft.trim() !== globalMemory.content.trim();
  const personaWordCount = countWords(personaDraft);

  const handleSavePersonaClick = async () => {
    setSavingPersona(true);
    setInlineError(null);
    try {
      await onSavePersonaMemory({ content: personaDraft });
      setSavedPersonaFlash(true);
      window.setTimeout(() => setSavedPersonaFlash(false), 1600);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save persona memory.');
    } finally {
      setSavingPersona(false);
    }
  };

  const handleSaveGlobalClick = async () => {
    setSavingGlobal(true);
    setInlineError(null);
    try {
      await onSaveGlobalMemory(globalDraft);
      setSavedGlobalFlash(true);
      window.setTimeout(() => setSavedGlobalFlash(false), 1600);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to save global memory.');
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleToggleAutoUpdate = async () => {
    setInlineError(null);
    try {
      await onSavePersonaMemory({ autoUpdate: !personaMemory.autoUpdate });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleToggleUseGlobal = async () => {
    setInlineError(null);
    try {
      await onSavePersonaMemory({ useGlobalMemory: !personaMemory.useGlobalMemory });
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Failed to update preference.');
    }
  };

  const handleConsolidateClick = async () => {
    setInlineError(null);
    try {
      await onConsolidateNow();
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Memory consolidation failed.');
    }
  };

  const handleDeleteSummaryClick = async (summaryId: string) => {
    setDeletingSummaryId(summaryId);
    setInlineError(null);
    try {
      await onDeleteSummary(summaryId);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : 'Could not delete call summary.');
    } finally {
      setDeletingSummaryId(null);
    }
  };

  return (
    <div
      data-testid="memory-drawer-backdrop"
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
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
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Living Memory"
        data-testid="memory-drawer"
        className="flex h-full w-full max-w-lg flex-col border-l border-[#2B2D31] bg-[#18191D] text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#26282D] px-5 py-4 safe-area-top">
          <div className="flex min-w-0 items-center gap-2.5">
            <Brain className="h-4 w-4 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[#F2F3F5]">Living Memory</h2>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#2B2D31] bg-[#1E1F22] px-2 py-0.5 text-[11px] font-medium text-[#B5BAC1]">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: persona.avatarColor }}
                    aria-hidden="true"
                  />
                  <span className="max-w-[110px] truncate">{persona.name}</span>
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-[#80848E]">
                Injected automatically at Start Call · {isSyncedMode ? 'Synced to account' : 'Saved locally'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Living Memory"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#26282D] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Memory layers"
          className="grid shrink-0 grid-cols-3 gap-1 border-b border-[#26282D] bg-[#141518] px-4 py-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'persona'}
            onClick={() => setActiveTab('persona')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'persona'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-[#1E1F22] hover:text-[#F2F3F5]'
            }`}
          >
            <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Persona</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'global'}
            onClick={() => setActiveTab('global')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'global'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-[#1E1F22] hover:text-[#F2F3F5]'
            }`}
          >
            <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Global</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'summaries'}
            onClick={() => setActiveTab('summaries')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
              activeTab === 'summaries'
                ? 'bg-[#23263A] text-[#E0E4FF] shadow-sm'
                : 'text-[#949BA4] hover:bg-[#1E1F22] hover:text-[#F2F3F5]'
            }`}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Recaps</span>
            {summaries.length > 0 && (
              <span className="rounded-full bg-[#2B2D31] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[#DBDEE1]">
                {summaries.length}
              </span>
            )}
          </button>
        </div>

        {/* Inline Error Banner */}
        {inlineError && (
          <div
            role="alert"
            className="mx-5 mt-3 rounded-lg border border-[#DA373C]/50 bg-[#2A1719] px-3 py-2 text-xs text-[#F8D0D2]"
          >
            {inlineError}
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 safe-area-bottom">
          {isLoading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs text-[#949BA4]">
              <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
              <span>Loading memory...</span>
            </div>
          ) : activeTab === 'persona' ? (
            <div role="tabpanel" className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="persona-memory-textarea"
                    className="text-xs font-semibold text-[#DBDEE1]"
                  >
                    What {persona.name} remembers about your conversations
                  </label>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      personaWordCount > MAX_PERSONA_MEMORY_WORDS
                        ? 'text-[#F0B232]'
                        : 'text-[#80848E]'
                    }`}
                  >
                    {personaWordCount}/{MAX_PERSONA_MEMORY_WORDS} words
                  </span>
                </div>

                <textarea
                  id="persona-memory-textarea"
                  value={personaDraft}
                  onChange={(e) => setPersonaDraft(e.target.value)}
                  maxLength={MAX_PERSONA_MEMORY_CHARS}
                  rows={10}
                  placeholder={`Key facts, ongoing projects, inside jokes, and context specific to ${persona.name}...`}
                  className="w-full resize-y rounded-xl border border-[#2B2D31] bg-[#111214] px-3.5 py-3 text-sm leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleConsolidateClick()}
                    disabled={isConsolidating || !canConsolidate}
                    title={
                      canConsolidate
                        ? 'Distill recent spoken captions into updated Persona Memory, Global Memory, and a Call Summary'
                        : 'Have at least 2 spoken turns with this persona first'
                    }
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#5865F2]/45 bg-[#202338] px-3 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#282C47] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    {isConsolidating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                    )}
                    <span>{isConsolidating ? 'Consolidating...' : 'Consolidate Now'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSavePersonaClick()}
                    disabled={savingPersona || !personaDirty}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-[#2B2D31] disabled:text-[#80848E] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    {savingPersona ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : savedPersonaFlash ? (
                      <Check className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{savedPersonaFlash ? 'Saved' : 'Save'}</span>
                  </button>
                </div>
              </div>

              {/* Behavior Toggles */}
              <div className="space-y-2.5 rounded-xl border border-[#26282D] bg-[#131417] p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F2F3F5]">Auto-update after calls</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Distills new facts &amp; saves a 1–2 sentence recap automatically on End Call.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={personaMemory.autoUpdate}
                    aria-label="Auto-update memory after calls"
                    onClick={() => void handleToggleAutoUpdate()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      personaMemory.autoUpdate ? 'bg-[#23A55A]' : 'bg-[#35373E]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        personaMemory.autoUpdate ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                <div className="h-px bg-[#232428]" />

                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F2F3F5]">Include Global Memory</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-[#80848E]">
                      Share your cross-persona profile facts with {persona.name} at Start Call.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={personaMemory.useGlobalMemory}
                    aria-label="Include Global Memory for this persona"
                    onClick={() => void handleToggleUseGlobal()}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      personaMemory.useGlobalMemory ? 'bg-[#5865F2]' : 'bg-[#35373E]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        personaMemory.useGlobalMemory ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          ) : activeTab === 'global' ? (
            <div role="tabpanel" className="space-y-4">
              {!personaMemory.useGlobalMemory && (
                <div className="rounded-lg border border-[#F0B232]/40 bg-[#262014] px-3 py-2 text-xs text-[#FCE4B3]">
                  Global Memory is currently toggled <strong>off</strong> for {persona.name}. Enable{' '}
                  <em>Include Global Memory</em> on the Persona tab to inject it for this persona.
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="global-memory-textarea"
                    className="text-xs font-semibold text-[#DBDEE1]"
                  >
                    Shared across all personas
                  </label>
                  <span className="font-mono text-[11px] tabular-nums text-[#80848E]">
                    {globalDraft.length}/{MAX_GLOBAL_MEMORY_CHARS}
                  </span>
                </div>

                <textarea
                  id="global-memory-textarea"
                  value={globalDraft}
                  onChange={(e) => setGlobalDraft(e.target.value)}
                  maxLength={MAX_GLOBAL_MEMORY_CHARS}
                  rows={11}
                  placeholder="Durable facts about you shared across personas (e.g. your name, timezone, work, pets, hardware, long-term preferences)..."
                  className="w-full resize-y rounded-xl border border-[#2B2D31] bg-[#111214] px-3.5 py-3 text-sm leading-relaxed text-[#F2F3F5] placeholder-[#6D717A] focus:border-[#5865F2] focus:outline-none"
                />

                <div className="flex items-center justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveGlobalClick()}
                    disabled={savingGlobal || !globalDirty}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#5865F2] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-[#2B2D31] disabled:text-[#80848E] focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                  >
                    {savingGlobal ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : savedGlobalFlash ? (
                      <Check className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{savedGlobalFlash ? 'Saved' : 'Save Global Memory'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div role="tabpanel" className="space-y-3">
              <p className="text-xs leading-relaxed text-[#80848E]">
                The latest <strong className="text-[#DBDEE1]">{DEFAULT_MAX_INJECTED_SUMMARIES}</strong>{' '}
                call recaps for {persona.name} are injected automatically when a call starts.
              </p>

              {summaries.length === 0 ? (
                <div className="flex min-h-[180px] flex-col items-center justify-center rounded-xl border border-dashed border-[#2B2D31] bg-[#131417] px-5 py-8 text-center">
                  <Clock className="h-6 w-6 text-[#6D717A]" aria-hidden="true" />
                  <p className="mt-2.5 text-sm font-medium text-[#B5BAC1]">No call summaries yet</p>
                  <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#80848E]">
                    Finish a call with 2+ turns or click <strong>Consolidate Now</strong> on the
                    Persona tab to generate a crisp recap.
                  </p>
                </div>
              ) : (
                <ul className="space-y-2.5" data-testid="call-summaries-list">
                  {summaries.map((item, idx) => (
                    <li
                      key={item.id}
                      className="group rounded-xl border border-[#26282D] bg-[#131417] p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#80848E]">
                          <time dateTime={item.createdAt} className="font-medium text-[#B5BAC1]">
                            {formatSummaryDate(item.createdAt)}
                          </time>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                              item.mode === 'duplex'
                                ? 'bg-[#5865F2]/20 text-[#B4BDFF]'
                                : 'bg-[#232428] text-[#B5BAC1]'
                            }`}
                          >
                            {item.mode === 'duplex' ? 'Duplex 1' : 'Live 1'}
                          </span>
                          {item.durationSeconds > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">
                                {formatCallDuration(item.durationSeconds)}
                              </span>
                            </>
                          )}
                          {item.messageCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{item.messageCount} turns</span>
                            </>
                          )}
                          {idx < DEFAULT_MAX_INJECTED_SUMMARIES && (
                            <span
                              title="Included in next Start Call memory"
                              className="rounded bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#57F287]"
                            >
                              Active
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleDeleteSummaryClick(item.id)}
                          disabled={deletingSummaryId === item.id}
                          aria-label="Delete call summary"
                          title="Delete this call summary"
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] transition-colors hover:bg-[#2E1A1C] hover:text-[#F2797D] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          {deletingSummaryId === item.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-[#DBDEE1]">{item.summary}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
