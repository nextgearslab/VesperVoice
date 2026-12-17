import {
  ArrowDown,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  Globe,
  ImagePlus,
  Mic,
  Phone,
  RotateCcw,
  Search,
  SendHorizontal,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CallStatus } from '../hooks/useLiveVoiceCall';
import {
  extractSpokenCaptions,
  formatCaptionTime,
  groupCaptionsWithDayDividers,
  isDividerEntry,
  resolveCaptionTimestamp,
  splitTextByHighlightQuery,
} from '../utils/captions';
import type { CaptionEntry } from '../utils/captions';
import type { Persona } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface LiveCaptionsProps {
  persona: Persona;
  captions: CaptionEntry[];
  status: CallStatus;
  voiceMode?: VoiceEngineMode;
  onStartCall?: () => void;
  onCustomize?: () => void;
  modeSwitcher?: ReactNode;
  composerAccessory?: ReactNode;
  hideComposer?: boolean;
  hasPersonaMemory?: boolean;
  onClearChat: () => void;
  onFullReset: () => void;
  onDeleteCaption: (captionId: string) => void;
  onSendText: (text: string) => boolean;
  onUploadImage: (file: File) => void;
}

export function LiveCaptions({
  persona,
  captions,
  status,
  voiceMode = 'live1',
  onStartCall,
  onCustomize,
  modeSwitcher,
  composerAccessory,
  hideComposer = false,
  hasPersonaMemory = false,
  onClearChat,
  onFullReset,
  onDeleteCaption,
  onSendText,
  onUploadImage,
}: LiveCaptionsProps) {
  const personaName = persona.name;
  const isDuplex = voiceMode === 'duplex1';
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resetMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [autoScrollPinned, setAutoScrollPinned] = useState(true);
  const [resetMenuOpen, setResetMenuOpen] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState<'clear_chat' | 'full_reset' | null>(null);
  const [draftText, setDraftText] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedCaptionId, setCopiedCaptionId] = useState<string | null>(null);

  const spokenCount = extractSpokenCaptions(captions, 300).length;
  const hasTranscript = captions.length > 0;
  const canResetAny = hasTranscript || hasPersonaMemory;
  const isCallActive = status !== 'idle';
  const canSendLive = status === 'connected';
  const trimmedSearch = searchQuery.trim();
  const isFiltering = trimmedSearch.length > 0;

  const filteredCaptions = useMemo(() => {
    if (!isFiltering) return captions;
    const needle = trimmedSearch.toLowerCase();
    return captions.filter(
      (entry) => !isDividerEntry(entry) && entry.text.toLowerCase().includes(needle)
    );
  }, [captions, isFiltering, trimmedSearch]);

  const timelineItems = useMemo(
    () => groupCaptionsWithDayDividers(filteredCaptions),
    [filteredCaptions]
  );

  useEffect(() => {
    setResetMenuOpen(false);
    setConfirmingReset(null);
  }, [persona.id]);

  useEffect(() => {
    if (!resetMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (resetMenuContainerRef.current && target && !resetMenuContainerRef.current.contains(target)) {
        setResetMenuOpen(false);
        setConfirmingReset(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setResetMenuOpen(false);
        setConfirmingReset(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [resetMenuOpen]);

  useEffect(() => {
    setSearchOpen(false);
    setSearchQuery('');
  }, [personaName]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyCaption = async (entry: CaptionEntry) => {
    const text = entry.text.trim();
    if (!text) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedCaptionId(entry.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedCaptionId((prev) => (prev === entry.id ? null : prev));
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard permission errors cleanly
    }
  };

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScrollPinned(distanceFromBottom < 48);
  };

  useEffect(() => {
    if (autoScrollPinned && !isFiltering && bottomAnchorRef.current) {
      bottomAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [captions, autoScrollPinned, isFiltering]);

  const jumpToLatest = () => {
    setAutoScrollPinned(true);
    bottomAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  const closeResetMenu = () => {
    setResetMenuOpen(false);
    setConfirmingReset(null);
  };

  const handleConfirmClearChat = () => {
    closeResetMenu();
    onClearChat();
  };

  const handleConfirmFullReset = () => {
    closeResetMenu();
    onFullReset();
  };

  const handleSubmitText = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSendLive || !draftText.trim()) return;
    if (onSendText(draftText)) {
      setDraftText('');
    }
  };

  const handleImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canSendLive) return;
    onUploadImage(file);
  };

  return (
    <section
      aria-label="Live captions"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {(hasTranscript || hasPersonaMemory) && (
        <div className="flex min-h-[40px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-1 pb-2 sm:px-2">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-[#8B909A]">
            <span className="whitespace-nowrap">Transcript</span>
            {spokenCount > 0 ? (
              <>
                <span aria-hidden="true" className="text-white/15">
                  ·
                </span>
                <span className="font-mono tabular-nums text-[#6E737E] whitespace-nowrap">
                  {spokenCount} {spokenCount === 1 ? 'line' : 'lines'}
                </span>
              </>
            ) : hasPersonaMemory ? (
              <>
                <span aria-hidden="true" className="text-white/15">
                  ·
                </span>
                <span className="text-[#6E737E] whitespace-nowrap">Memory saved</span>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            {searchOpen ? (
              <div className="flex items-center gap-1 rounded-full border border-hairline bg-elevated px-2.5 py-0.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-[#6E737E]" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setSearchQuery('');
                      setSearchOpen(false);
                    }
                  }}
                  placeholder="Search transcript..."
                  aria-label="Search captions"
                  className="w-28 bg-transparent py-0.5 text-xs text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none sm:w-44"
                />
                {isFiltering && (
                  <span
                    data-testid="caption-search-count"
                    className="shrink-0 font-mono text-[11px] tabular-nums text-[#9BA6FA]"
                  >
                    {filteredCaptions.length}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchOpen(false);
                  }}
                  aria-label="Close caption search"
                  className="flex h-5 w-5 items-center justify-center rounded-full text-[#8B909A] hover:bg-white/[0.08] hover:text-white"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                disabled={spokenCount === 0}
                aria-label="Search captions"
                title="Search transcript"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.06] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            <div ref={resetMenuContainerRef} className="relative">
              <button
                type="button"
                data-testid="reset-menu-trigger"
                onClick={() => {
                  setResetMenuOpen((prev) => {
                    const next = !prev;
                    if (!next) setConfirmingReset(null);
                    return next;
                  });
                }}
                disabled={!canResetAny}
                aria-haspopup="menu"
                aria-expanded={resetMenuOpen}
                aria-label={`Reset transcript or memory for ${personaName}`}
                title="Clear Chat or Full Reset"
                className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 ${
                  resetMenuOpen
                    ? 'bg-white/[0.08] text-[#F2F3F5]'
                    : 'text-[#8B909A] hover:bg-white/[0.06] hover:text-[#F2F3F5]'
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset</span>
                <ChevronDown
                  className={`h-3 w-3 transition-transform ${resetMenuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {resetMenuOpen && (
                <div
                  role="menu"
                  aria-label={`Reset options for ${personaName}`}
                  data-testid="reset-menu"
                  className="absolute right-0 top-full z-30 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-hairline bg-sidebar p-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
                >
                  {confirmingReset === null ? (
                    <div className="space-y-1">
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="reset-option-clear-chat"
                        disabled={!hasTranscript}
                        onClick={() => setConfirmingReset('clear_chat')}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Eraser className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#F2F3F5]">Clear Chat</div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#8B909A]">
                            Clears visible transcript only. Keeps prompt &amp; saved memory.
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        data-testid="reset-option-full-reset"
                        disabled={!canResetAny}
                        onClick={() => setConfirmingReset('full_reset')}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[#2E1A1C] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#DA373C]"
                      >
                        <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#F8D0D2]">Full Reset</div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#949BA4]">
                            Clears transcript, persona memory &amp; call recaps. Global Memory stays intact.
                          </p>
                        </div>
                      </button>
                    </div>
                  ) : confirmingReset === 'clear_chat' ? (
                    <div className="space-y-2.5 p-2">
                      <div>
                        <p className="text-xs font-semibold text-[#F2F3F5]">
                          Clear chat for {personaName}?
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#949BA4]">
                          Wipes visible transcript only. Persona prompt, stored memory, and call
                          recaps stay intact.
                          {isCallActive ? ' Your active call will end cleanly.' : ''}
                        </p>
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={closeResetMenu}
                          className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-white/[0.06] hover:text-[#F2F3F5]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          data-testid="confirm-clear-chat"
                          onClick={handleConfirmClearChat}
                          className="rounded-lg bg-[#5865F2] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        >
                          Clear Chat
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5 p-2">
                      <div>
                        <p className="text-xs font-semibold text-[#F8D0D2]">
                          Full reset for {personaName}?
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#949BA4]">
                          Wipes visible transcript, this persona&rsquo;s memory notes, and all call
                          recaps. Global Memory and prompt stay intact.
                          {isCallActive ? ' Your active call will end cleanly.' : ''}
                        </p>
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={closeResetMenu}
                          className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-white/[0.06] hover:text-[#F2F3F5]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          data-testid="confirm-full-reset"
                          onClick={handleConfirmFullReset}
                          className="rounded-lg bg-[#DA373C] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C12F34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        >
                          Confirm Full Reset
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-1 py-4 sm:px-2"
      >
        {captions.length === 0 ? (
          <div className="flex min-h-full items-center justify-center py-4">
            <div
              data-testid="persona-welcome-card"
              className="relative flex w-full max-w-md flex-col items-center overflow-hidden rounded-3xl border border-hairline bg-elevated/80 px-6 py-7 text-center shadow-[0_20px_60px_rgba(0,0,0,0.45)] backdrop-blur-md sm:px-8 sm:py-9"
              style={{
                backgroundImage: `radial-gradient(ellipse 85% 68% at 50% -6%, ${hexToRgba(persona.avatarColor, 0.22)}, transparent 72%)`,
              }}
            >
              <div className="relative">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-4 rounded-full blur-2xl"
                  style={{ backgroundColor: hexToRgba(persona.avatarColor, 0.28) }}
                />
                <PersonaAvatar
                  name={persona.name}
                  avatarColor={persona.avatarColor}
                  avatarIcon={persona.avatarIcon}
                  avatarImageUrl={persona.avatarImageUrl}
                  size="xl"
                />
              </div>

              <h2 className="mt-5 text-xl font-semibold tracking-tight text-[#F2F3F5]">
                {personaName}
              </h2>

              <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-xs text-[#949BA4]">
                <span>{persona.voiceName} voice</span>
                {!modeSwitcher && (
                  <>
                    <span aria-hidden="true" className="text-white/20">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1">
                      {isDuplex && <Zap className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />}
                      <span>{isDuplex ? 'Duplex 1' : 'Live 1'}</span>
                    </span>
                  </>
                )}
              </div>

              {status === 'idle' && modeSwitcher && (
                <div className="mt-4">{modeSwitcher}</div>
              )}

              <p className="mt-3.5 max-w-xs text-xs leading-relaxed text-[#8B909A] sm:text-sm">
                {status === 'idle'
                  ? `Hop on a call to hang out with ${personaName}. Live captions and memory build here automatically.`
                  : status === 'connecting'
                    ? 'Connecting to voice channel...'
                    : isDuplex
                      ? 'Channel is live. Start speaking or share your screen at 1 FPS.'
                      : 'Channel is live. Start speaking, type below, or paste an image.'}
              </p>

              {status === 'idle' && (onStartCall || onCustomize) && (
                <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                  {onStartCall && (
                    <button
                      type="button"
                      onClick={onStartCall}
                      data-testid="welcome-start-call-button"
                      className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#23A55A] px-5 text-sm font-semibold text-white shadow-[0_6px_20px_rgba(35,165,90,0.3)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                    >
                      <Phone className="h-4 w-4" aria-hidden="true" />
                      <span>Start Voice Call</span>
                    </button>
                  )}
                  {onCustomize && (
                    <button
                      type="button"
                      onClick={onCustomize}
                      data-testid="welcome-customize-button"
                      className="inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-hairline bg-white/[0.04] px-4 text-sm font-medium text-[#DBDEE1] transition-colors hover:bg-white/[0.09] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                      <span>Customize</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : timelineItems.length === 0 ? (
          <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-2 text-center">
            <p className="text-sm text-[#80848E]">
              No captions match &ldquo;{trimmedSearch}&rdquo;
            </p>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="rounded-md px-2.5 py-1 text-xs font-medium text-[#9BA6FA] transition-colors hover:bg-[#232428] hover:text-white"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {timelineItems.map((item) => {
              if (item.kind === 'day_divider') {
                return (
                  <div
                    key={item.key}
                    role="separator"
                    data-testid={`day-divider-${item.dayKey}`}
                    aria-label={item.label}
                    className="flex items-center gap-3 pt-1 pb-0.5 text-[11px] font-semibold tracking-wide text-[#80848E]"
                  >
                    <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                    <time
                      dateTime={item.dateIso}
                      className="shrink-0 rounded-full border border-hairline bg-elevated px-2.5 py-0.5 whitespace-nowrap"
                    >
                      {item.label}
                    </time>
                    <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                  </div>
                );
              }

              const entry = item.entry;
              const entryTs = resolveCaptionTimestamp(entry);

              if (isDividerEntry(entry)) {
                return (
                  <div
                    key={entry.id}
                    role="separator"
                    className="flex items-center gap-3 py-1 text-xs text-[#6D717A]"
                  >
                    <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                    <span className="shrink-0 whitespace-nowrap">
                      {entry.text}
                      <span aria-hidden="true" className="mx-1.5">
                        ·
                      </span>
                      <time
                        dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                        className="font-mono tabular-nums"
                      >
                        {formatCaptionTime(entryTs)}
                      </time>
                    </span>
                    <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                  </div>
                );
              }

              const isModel = entry.speaker === 'model';
              const speakerLabel = isModel ? personaName : 'You';
              return (
                <article
                  key={entry.id}
                  data-testid={`caption-entry-${entry.id}`}
                  className="group relative min-w-0 rounded-xl px-2.5 py-1.5 transition-colors hover:bg-white/[0.03]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isModel && (
                          <PersonaAvatar
                            name={persona.name}
                            avatarColor={persona.avatarColor}
                            avatarIcon={persona.avatarIcon}
                            avatarImageUrl={persona.avatarImageUrl}
                            size="xs"
                            showRing={false}
                          />
                        )}
                        <span
                          className={`text-sm font-semibold ${
                            isModel ? 'text-[#9BA6FA]' : 'text-[#F2F3F5]'
                          }`}
                        >
                          {speakerLabel}
                        </span>
                        <time
                          dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                          title={new Date(entryTs).toLocaleString()}
                          className="font-mono text-xs tabular-nums text-[#6D717A]"
                        >
                          {formatCaptionTime(entryTs)}
                        </time>
                        {isModel && entry.grounded && (
                          <span
                            data-testid="grounded-pill"
                            className="inline-flex items-center gap-1 rounded-full border border-[#343844] bg-[#20222A] px-2 py-0.5 text-[10px] font-medium text-[#A6B0FA]"
                          >
                            <Globe className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>Searched web</span>
                          </span>
                        )}
                        {entry.interrupted && (
                          <span className="text-xs text-[#6D717A]">— cut off</span>
                        )}
                      </div>
                      <p className="mt-1 break-words [overflow-wrap:anywhere] text-[15px] leading-relaxed text-[#DBDEE1]">
                        {isFiltering
                          ? splitTextByHighlightQuery(entry.text, trimmedSearch).map((seg, segIdx) =>
                              seg.matched ? (
                                <mark
                                  key={segIdx}
                                  className="rounded bg-[#5865F2]/40 px-0.5 text-white"
                                >
                                  {seg.text}
                                </mark>
                              ) : (
                                <span key={segIdx}>{seg.text}</span>
                              )
                            )
                          : entry.text}
                        {!entry.isFinal && (
                          <span
                            aria-hidden="true"
                            className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                          />
                        )}
                      </p>
                      {entry.imageThumbnail && (
                        <div className="mt-2">
                          <img
                            src={entry.imageThumbnail}
                            alt={entry.text || 'Shared image thumbnail'}
                            className="h-14 w-auto max-w-[120px] rounded-lg border border-[#2B2D31] object-cover"
                          />
                        </div>
                      )}
                    </div>

                    <div className="mt-0.5 flex shrink-0 items-center gap-0.5">
                      {entry.text.trim().length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleCopyCaption(entry)}
                          data-testid={`copy-caption-${entry.id}`}
                          aria-label={
                            copiedCaptionId === entry.id
                              ? 'Copied caption'
                              : `Copy caption from ${speakerLabel}`
                          }
                          title={copiedCaptionId === entry.id ? 'Copied' : 'Copy caption'}
                          className={`flex h-6 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] transition-all focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                            copiedCaptionId === entry.id
                              ? 'bg-[#182B20] text-[#57F287] opacity-100'
                              : 'text-[#6D717A] opacity-0 hover:bg-[#232428] hover:text-[#F2F3F5] group-hover:opacity-100'
                          }`}
                        >
                          {copiedCaptionId === entry.id ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onDeleteCaption(entry.id)}
                        data-testid={`delete-caption-${entry.id}`}
                        aria-label={`Delete caption from ${speakerLabel}: ${entry.text.slice(0, 40)}`}
                        title="Delete this caption line from saved memory"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#6D717A] opacity-0 transition-all hover:bg-[#2E1A1C] hover:text-[#F2797D] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
            <div ref={bottomAnchorRef} />
          </div>
        )}
      </div>

      {!autoScrollPinned && captions.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-20 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-hairline bg-elevated-2 px-3.5 py-1.5 text-xs font-medium text-[#F2F3F5] shadow-lg transition-colors hover:bg-[#2A2F3A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            Latest captions
          </button>
        </div>
      )}

      {/* Sleek Bottom Composer + Optional Idle Start Call Accessory */}
      {!hideComposer && (
        <div className="shrink-0 pt-2">
          <div className="flex flex-col gap-2 rounded-2xl border border-hairline bg-elevated/90 p-2 shadow-[0_8px_28px_rgba(0,0,0,0.28)] backdrop-blur-md sm:flex-row sm:items-center sm:gap-2.5 sm:px-3 sm:py-2">
            {isDuplex ? (
              <div
                data-testid="duplex-voice-only-hint"
                className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 px-2 text-xs text-[#8B909A]"
              >
                <Mic className="h-3.5 w-3.5 shrink-0 text-[#6E737E]" aria-hidden="true" />
                <span className="truncate">Duplex 1 is voice + live screen share only</span>
              </div>
            ) : (
              <form
                onSubmit={handleSubmitText}
                className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2"
              >
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageFileChange}
                  aria-label="Upload image to call"
                  className="sr-only"
                />
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={!canSendLive}
                  aria-label="Send an image"
                  title="Upload image (max 768px JPEG) or press Ctrl+V anywhere"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                </button>

                <input
                  type="text"
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  disabled={!canSendLive}
                  placeholder={
                    canSendLive
                      ? 'Message, paste a link, or Ctrl+V an image...'
                      : `Start a call to message ${personaName}...`
                  }
                  aria-label="Send text message to voice call"
                  className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />

                {canSendLive && (
                  <button
                    type="submit"
                    disabled={draftText.trim().length === 0}
                    aria-label="Send message"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#5865F2] text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-[#6E737E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                  >
                    <SendHorizontal className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </form>
            )}

            {composerAccessory && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline pt-2 sm:justify-end sm:border-t-0 sm:border-l sm:pt-0 sm:pl-2.5">
                {composerAccessory}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
