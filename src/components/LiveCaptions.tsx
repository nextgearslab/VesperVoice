import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  CornerUpLeft,
  Eraser,
  ExternalLink,
  Eye,
  Globe,
  History,
  Image as ImageIcon,
  ImagePlus,
  Info,
  Loader2,
  Lock,
  Maximize2,
  Mic,
  Pause,
  Phone,
  PhoneForwarded,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  Search,
  SendHorizontal,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  FocusEvent as ReactFocusEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import type { CallStatus } from '../hooks/useLiveVoiceCall';
import { formatCallEndFooter, matchTrailingCallEndedDivider } from '../utils/callEndReason';
import {
  cancelCaptionDeleteConfirm,
  computeDistanceFromBottom,
  computeHonestMessageCounts,
  confirmCaptionDelete,
  DELETE_CONFIRM_AUTO_RESET_MS,
  dismissCaptionActions,
  formatCaptionMessageTimestamp,
  formatCaptionTime,
  formatMessageCount,
  groupCaptionsWithDayDividers,
  INITIAL_CAPTION_ACTION_STATE,
  isCaptionActionsRevealed,
  isDividerEntry,
  resolveCaptionDeleteClick,
  resolveCaptionTimestamp,
  shouldPauseAutoScrollOnScroll,
  shouldResumeAutoScrollOnScroll,
  shouldToggleCaptionActionsOnBubbleTap,
  splitCaptionBlocks,
  splitTextByHighlightQuery,
  stripInlineFormatting,
  toggleCaptionActionReveal,
  tokenizeInlineFormattingWithHighlight,
} from '../utils/captions';
import {
  applyMentionSuggestion,
  filterMentionSuggestions,
  getActiveMentionTrigger,
} from '../utils/cameoMentions';
import type { CaptionCameoSpeaker } from '../utils/cameoMentions';
import type { CaptionActionState, CaptionEntry, HighlightedInlineToken } from '../utils/captions';
import type { ContextWindowBoundaryResult } from '../utils/contextWindow';
import {
  hasCustomUserProfileAppearance,
  toPersonaAvatarProps,
} from '../utils/userProfile';
import type { UserProfileAppearance } from '../utils/userProfile';
import { sanitizeCaptionLinkPreview } from '../utils/linkPreview';
import {
  buildSearchSnippet,
  DEFAULT_SEARCH_LIMIT,
  formatJumpBannerDate,
  formatLocalDateInputValue,
  formatSearchResultTimestamp,
  getPresetAnchorDateValue,
  isCurrentDateAnchorRequest,
  MIN_SEARCH_QUERY_LENGTH,
  parseStrictCalendarDate,
} from '../utils/messageSearch';
import type {
  DateAnchorPreset,
  HistoricalJumpViewState,
  MessageSearchResultItem,
} from '../utils/messageSearch';
import { resolveClientTimeZone } from '../utils/memoryHelpers';
import type { StagedMomentRecall } from '../utils/momentRecall';
import { resolveCallSwitchPrompt } from '../utils/persistentCall';
import {
  getReadablePersonaAccentColor,
  getReadableUserAccentColor,
} from '../utils/personaAvatar';
import type { Persona } from '../utils/personaStorage';
import { isPinnableCaption } from '../utils/pinnedMessages';
import type { PinnedMessageEntry } from '../utils/pinnedMessages';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import { searchDbMessages } from '../utils/syncClient';
import { canSubmitComposerMessage } from '../utils/textChat';
import type { ComposerChannelMode } from '../utils/textChat';
import { formatTextChatModelLabel } from '../utils/textChatCascade';
import { getComposerSlashCommandHints } from '../utils/composerCommands';
import {
  deleteComposerDraft,
  loadComposerDrafts,
  saveComposerDrafts,
  setComposerDraft,
} from '../utils/composerDrafts';
import type { ComposerDraftMap } from '../utils/composerDrafts';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';
import { TranscriptImageLightbox } from './TranscriptImageLightbox';
import type { TranscriptLightboxImage } from './TranscriptImageLightbox';
import { TurnInfoPopover } from './TurnInfoPopover';
import { hasDisplayableTurnMetrics } from '../utils/turnMetrics';

function renderHighlightedSegments(token: HighlightedInlineToken, tokenIdx: number): ReactNode {
  const children = token.segments.map((seg, segIdx) =>
    seg.matched ? (
      <mark
        key={`${tokenIdx}-${segIdx}`}
        className="rounded bg-[#5865F2]/40 px-0.5 text-white"
      >
        {seg.text}
      </mark>
    ) : (
      <span key={`${tokenIdx}-${segIdx}`}>{seg.text}</span>
    )
  );

  if (token.type === 'bold') {
    return (
      <strong key={tokenIdx} className="font-semibold text-[#F8F9FA]">
        {children}
      </strong>
    );
  }
  if (token.type === 'italic') {
    return (
      <em key={tokenIdx} className="italic text-[#ECEEF1]">
        {children}
      </em>
    );
  }
  if (token.type === 'code') {
    return (
      <code
        key={tokenIdx}
        className="rounded border border-white/[0.07] bg-white/[0.07] px-1.5 py-0.5 font-mono text-[0.86em] text-[#C5CCFF]"
      >
        {children}
      </code>
    );
  }
  return <span key={tokenIdx}>{children}</span>;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isInteractiveCaptionTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (!el) return false;
  return Boolean(
    el.closest(
      'a, button, input, textarea, select, pre, [role="button"], [data-caption-action-controls="true"]'
    )
  );
}

function resizeComposerTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  const isDesktop =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 640px)').matches
      : true;
  const maxPx = isDesktop ? 160 : 120;
  const nextHeight = Math.min(el.scrollHeight, maxPx);
  el.style.height = `${Math.max(24, nextHeight)}px`;
  el.style.overflowY = el.scrollHeight > maxPx ? 'auto' : 'hidden';
}

function hasActiveWindowTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') {
    return false;
  }
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0);
}

function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}

function supportsNativePopover(el: HTMLDivElement | null): boolean {
  return Boolean(el && typeof el.showPopover === 'function' && typeof el.hidePopover === 'function');
}

function isPopoverCurrentlyOpen(el: HTMLDivElement | null): boolean {
  if (!el || !el.isConnected) return false;
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}

function safeShowPopover(el: HTMLDivElement | null): boolean {
  if (!el || !el.isConnected || !supportsNativePopover(el)) return false;
  try {
    if (!isPopoverCurrentlyOpen(el)) {
      el.showPopover();
    }
    return true;
  } catch {
    return false;
  }
}

function safeHidePopover(el: HTMLDivElement | null): void {
  if (!el || !el.isConnected || !supportsNativePopover(el)) return;
  try {
    if (isPopoverCurrentlyOpen(el)) {
      el.hidePopover();
    }
  } catch {
    // Ignore InvalidStateError during unmount or rapid hover transitions
  }
}

/**
 * Subtle, non-intrusive context window hairline divider with a native top-layer
 * hover/focus/tap tooltip so it never clips inside the transcript scroller or shifts auto-scroll.
 */
function ContextWindowBoundaryDivider({
  boundary,
}: {
  boundary: ContextWindowBoundaryResult;
}) {
  const tipId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pinnedRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 12,
    left: 12,
    width: 276,
  });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || !trigger.isConnected) return;
    const margin = 12;
    const gap = 8;
    const viewportW = window.innerWidth || 390;
    const viewportH = window.innerHeight || 800;
    const maxWidth = Math.min(288, Math.max(196, viewportW - margin * 2));
    const rect = trigger.getBoundingClientRect();

    const measuredHeight = popoverRef.current?.offsetHeight || 84;
    const measuredWidth = popoverRef.current?.offsetWidth || maxWidth;
    const tipWidth = Math.min(maxWidth, Math.max(180, measuredWidth));

    const idealLeft = rect.left + rect.width / 2 - tipWidth / 2;
    const left = Math.max(margin, Math.min(viewportW - tipWidth - margin, idealLeft));

    let top = rect.top - measuredHeight - gap;
    if (top < margin) {
      top = Math.min(viewportH - measuredHeight - margin, rect.bottom + gap);
    }
    top = Math.max(margin, top);

    setCoords({ top, left, width: maxWidth });
  }, []);

  const openTip = useCallback(
    (pin = false) => {
      clearCloseTimer();
      if (pin) pinnedRef.current = true;
      const pop = popoverRef.current;
      updatePosition();
      if (supportsNativePopover(pop)) {
        if (safeShowPopover(pop)) {
          setIsOpen(true);
          window.requestAnimationFrame(() => updatePosition());
        }
      } else {
        setIsOpen(true);
      }
    },
    [clearCloseTimer, updatePosition]
  );

  const closeTip = useCallback(() => {
    clearCloseTimer();
    pinnedRef.current = false;
    const pop = popoverRef.current;
    if (supportsNativePopover(pop)) {
      safeHidePopover(pop);
    }
    setIsOpen(false);
  }, [clearCloseTimer]);

  const scheduleHoverClose = useCallback(() => {
    if (pinnedRef.current) return;
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!pinnedRef.current) {
        closeTip();
      }
    }, 140);
  }, [clearCloseTimer, closeTip]);

  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop || !supportsNativePopover(pop)) return;

    const handleToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      const open = toggleEvent.newState === 'open' || isPopoverCurrentlyOpen(pop);
      if (!open) {
        pinnedRef.current = false;
        clearCloseTimer();
      } else {
        updatePosition();
      }
      setIsOpen(open);
    };

    pop.addEventListener('toggle', handleToggle);
    return () => pop.removeEventListener('toggle', handleToggle);
  }, [clearCloseTimer, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const onViewportChange = () => updatePosition();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);

    const native = supportsNativePopover(popoverRef.current);
    const onFallbackKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTip();
    };
    const onFallbackPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        closeTip();
      }
    };

    if (!native) {
      document.addEventListener('keydown', onFallbackKeyDown);
      document.addEventListener('pointerdown', onFallbackPointerDown);
    }
    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
      if (!native) {
        document.removeEventListener('keydown', onFallbackKeyDown);
        document.removeEventListener('pointerdown', onFallbackPointerDown);
      }
    };
  }, [closeTip, isOpen, updatePosition]);

  useEffect(() => {
    const pop = popoverRef.current;
    return () => {
      clearCloseTimer();
      safeHidePopover(pop);
    };
  }, [clearCloseTimer]);

  const handlePointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'touch') return;
      openTip(false);
    },
    [openTip]
  );

  const handlePointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'touch') return;
      scheduleHoverClose();
    },
    [scheduleHoverClose]
  );

  const handleClick = useCallback(() => {
    const pop = popoverRef.current;
    const currentlyOpen = supportsNativePopover(pop) ? isPopoverCurrentlyOpen(pop) : isOpen;
    if (currentlyOpen && pinnedRef.current) {
      closeTip();
    } else {
      openTip(true);
    }
  }, [closeTip, isOpen, openTip]);

  const handleFocus = useCallback(
    (event: ReactFocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) {
        openTip(false);
      }
    },
    [openTip]
  );

  const isEstimate = boundary.isEstimate;
  const popoverAttrs = { popover: 'auto' } as Record<string, string>;

  return (
    <div
      role="separator"
      data-testid="context-window-boundary"
      data-boundary-mode={boundary.mode}
      aria-label={boundary.label}
      className="flex items-center gap-2.5 py-1 text-[11px]"
    >
      <span
        aria-hidden="true"
        className={`h-px flex-1 border-t border-dashed ${
          isEstimate ? 'border-[#F0B232]/30' : 'border-[#5865F2]/30'
        }`}
      />

      <button
        ref={triggerRef}
        type="button"
        onClick={handleClick}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onFocus={handleFocus}
        onBlur={scheduleHoverClose}
        aria-expanded={isOpen}
        aria-controls={tipId}
        data-testid="context-window-boundary-trigger"
        className={`inline-flex max-w-[90%] shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
          isEstimate
            ? 'border-[#F0B232]/25 bg-[#1B1812]/90 text-[#DEC48C] hover:border-[#F0B232]/45 hover:text-[#FCE4B3]'
            : 'border-[#5865F2]/25 bg-[#141722]/90 text-[#9BA6FA]/90 hover:border-[#5865F2]/45 hover:text-[#C5CCFF]'
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            isEstimate ? 'bg-[#F0B232]/80' : 'bg-[#5865F2]/80'
          }`}
        />
        <span className="truncate">{boundary.label}</span>
        <Info className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
      </button>

      <div
        ref={popoverRef}
        id={tipId}
        role="tooltip"
        {...popoverAttrs}
        onPointerEnter={clearCloseTimer}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'touch') {
            scheduleHoverClose();
          }
        }}
        style={{
          position: 'fixed',
          top: `${coords.top}px`,
          left: `${coords.left}px`,
          maxWidth: `${coords.width}px`,
        }}
        className={`telemetry-tooltip-popover rounded-xl border border-white/[0.12] bg-[#16181F]/98 px-3 py-2 text-left text-[11px] leading-relaxed font-normal text-[#DBDEE1] shadow-2xl backdrop-blur-md ${
          isOpen ? 'block' : 'hidden'
        }`}
      >
        <div className="mb-0.5 text-[10px] font-semibold tracking-wide text-[#F2F3F5] uppercase">
          {boundary.tooltipTitle}
        </div>
        <p className="text-[#B5BAC1]">{boundary.tooltipText}</p>
      </div>

      <span
        aria-hidden="true"
        className={`h-px flex-1 border-t border-dashed ${
          isEstimate ? 'border-[#F0B232]/30' : 'border-[#5865F2]/30'
        }`}
      />
    </div>
  );
}

export interface StagedTextChatImage {
  thumbnailDataUrl: string;
  fullDataUrl: string;
  width: number;
  height: number;
}

export interface JumpHighlightTarget {
  personaId: string;
  messageId: string;
  seq: number;
}

interface LiveCaptionsProps {
  persona: Persona;
  personas?: Persona[];
  userProfile?: UserProfileAppearance;
  userDisplayName?: string;
  captions: CaptionEntry[];
  totalMessageCount?: number;
  hasOlderMessages?: boolean;
  isLoadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => Promise<boolean> | void;
  isSyncedMode?: boolean;
  historicalJumpView?: HistoricalJumpViewState | null;
  isLoadingJumpView?: boolean;
  jumpHighlight?: JumpHighlightTarget | null;
  onJumpToMessage?: (personaId: string, messageId: string) => Promise<void> | void;
  onJumpToDateAnchor?: (
    personaId: string,
    anchor: { edge: 'oldest' } | { date: string }
  ) => Promise<{ found: boolean; message?: string }> | void;
  onRecallSearchMessage?: (item: MessageSearchResultItem) => Promise<void> | void;
  onExitHistoricalJumpView?: () => void;
  status: CallStatus;
  voiceMode?: VoiceEngineMode;
  composerMode?: ComposerChannelMode;
  isTextChatSending?: boolean;
  typingTarget?: CaptionCameoSpeaker | null;
  stagedImage?: StagedTextChatImage | null;
  onClearStagedImage?: () => void;
  stagedRecall?: StagedMomentRecall | null;
  onRecallMoment?: (messageId: string, sourceCaptions: readonly CaptionEntry[]) => void;
  onRemindStagedRecall?: () => void;
  onClearStagedRecall?: () => void;
  showComposerSwitchCall?: boolean;
  failedDraftRestore?: { personaId: string; text: string; seq: number } | null;
  draftClearSignal?: { personaId: string; seq: number } | null;
  otherCallPersonaName?: string | null;
  onStartCall?: () => void;
  onConfirmSwitchCall?: () => void;
  onCustomize?: () => void;
  modeSwitcher?: ReactNode;
  composerAccessory?: ReactNode;
  hideComposer?: boolean;
  hasPersonaMemory?: boolean;
  visionFrameCount?: number;
  onOpenVisionTimeline?: () => void;
  pinnedMessages?: PinnedMessageEntry[];
  pinningMessageIds?: ReadonlySet<string>;
  onTogglePinMessage?: (entry: CaptionEntry) => void;
  onOpenPinsDialog?: () => void;
  contextBoundary?: ContextWindowBoundaryResult | null;
  layoutPinKey?: string;
  onClearChat: () => void;
  onFullReset: () => void;
  isPersonaLocked?: boolean;
  onRequestLockedClearChat?: () => void;
  onRequestLockedFullReset?: () => void;
  onDeleteCaption: (captionId: string) => void;
  onSendText: (text: string) => boolean;
  onUploadImage: (file: File) => void;
}

function formatRecallLineCount(count: number): string {
  return count === 1 ? '1 line' : `${count} lines`;
}

function RecalledExcerptCard({
  excerptLines,
  targetLineIndex,
  headerLabel,
  personaName,
  personaAccentColor,
  onJumpToOriginal,
  className = '',
  testId,
}: {
  excerptLines: string[];
  targetLineIndex?: number;
  headerLabel: string;
  personaName?: string;
  personaAccentColor?: string;
  onJumpToOriginal?: () => void;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      onClick={(event) => event.stopPropagation()}
      className={`min-w-0 overflow-hidden rounded-xl border border-[#5865F2]/25 bg-[#121318]/95 text-left shadow-lg shadow-black/25 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.025] px-3 py-1.5">
        <span className="text-[10.5px] font-medium text-[#A3A9B6]">
          {headerLabel}
        </span>
        {onJumpToOriginal && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onJumpToOriginal();
            }}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[#B8C0FF] transition-colors hover:bg-[#5865F2]/18 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap"
          >
            <span>Jump to original</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="max-h-52 space-y-1 overflow-y-auto px-2.5 py-2 text-[11.5px] leading-relaxed">
        {excerptLines.map((line, index) => {
          const isAnchor =
            typeof targetLineIndex === 'number' && index === targetLineIndex;
          const colonIdx = line.indexOf(': ');
          const speakerPrefix = colonIdx > 0 && colonIdx <= 40 ? line.slice(0, colonIdx) : null;
          const lineBody = speakerPrefix ? line.slice(colonIdx + 2) : line;

          return (
            <div
              key={`${index}-${line.slice(0, 16)}`}
              className={`rounded-md px-2 py-1 break-words transition-colors ${
                isAnchor
                  ? 'border-l-2 border-[#5865F2] bg-[#5865F2]/12 text-[#F2F3F5]'
                  : 'border-l-2 border-transparent text-[#A9B0BC]'
              }`}
            >
              {speakerPrefix ? (
                <>
                  <span
                    style={
                      personaAccentColor &&
                      personaName &&
                      speakerPrefix.toLowerCase() === personaName.toLowerCase()
                        ? { color: personaAccentColor }
                        : undefined
                    }
                    className={`font-semibold ${
                      personaAccentColor &&
                      personaName &&
                      speakerPrefix.toLowerCase() === personaName.toLowerCase()
                        ? ''
                        : isAnchor
                          ? 'text-[#C8CFFF]'
                          : 'text-[#C9CDD4]'
                    }`}
                  >
                    {speakerPrefix}:
                  </span>{' '}
                  <span>{lineBody}</span>
                </>
              ) : (
                <span>{line}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const LiveCaptions = memo(function LiveCaptions({
  persona,
  personas = [],
  userProfile,
  userDisplayName = 'You',
  captions,
  totalMessageCount,
  hasOlderMessages,
  isLoadingOlderMessages = false,
  onLoadOlderMessages,
  isSyncedMode = false,
  historicalJumpView = null,
  isLoadingJumpView = false,
  jumpHighlight = null,
  onJumpToMessage,
  onJumpToDateAnchor,
  onRecallSearchMessage,
  onExitHistoricalJumpView,
  status,
  voiceMode = 'live1',
  composerMode,
  isTextChatSending = false,
  typingTarget = null,
  stagedImage = null,
  onClearStagedImage,
  stagedRecall = null,
  onRecallMoment,
  onRemindStagedRecall,
  onClearStagedRecall,
  showComposerSwitchCall = true,
  failedDraftRestore = null,
  draftClearSignal = null,
  otherCallPersonaName = null,
  onStartCall,
  onConfirmSwitchCall,
  onCustomize,
  modeSwitcher,
  composerAccessory,
  hideComposer = false,
  hasPersonaMemory = false,
  visionFrameCount = 0,
  onOpenVisionTimeline,
  pinnedMessages = [],
  pinningMessageIds,
  onTogglePinMessage,
  onOpenPinsDialog,
  contextBoundary = null,
  layoutPinKey,
  onClearChat,
  onFullReset,
  isPersonaLocked = false,
  onRequestLockedClearChat,
  onRequestLockedFullReset,
  onDeleteCaption,
  onSendText,
  onUploadImage,
}: LiveCaptionsProps) {
  const personaName = persona.name;
  const isDuplex = voiceMode === 'duplex1';
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentWrapperRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resetMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const codeCopyTimerRef = useRef<number | null>(null);
  const dateJumpRequestIdRef = useRef(0);
  const currentPersonaIdRef = useRef(persona.id);
  currentPersonaIdRef.current = persona.id;
  const scrollRafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  const programmaticScrollUntilRef = useRef<number>(0);
  const lastAutoScrollAtRef = useRef<number>(0);
  const touchStartYRef = useRef<number | null>(null);
  const pendingPrependAnchorRef = useRef<{
    personaId: string;
    oldScrollHeight: number;
    oldScrollTop: number;
    prevFirstCaptionId: string | null;
    prevLength: number;
  } | null>(null);

  // Follow mode (default ON): separates explicit user pause vs. scroll-up history inspection
  const [followEnabled, setFollowEnabled] = useState(true);
  const [pauseReason, setPauseReason] = useState<'none' | 'user_scroll' | 'manual_off'>('none');
  const followEnabledRef = useRef(followEnabled);
  followEnabledRef.current = followEnabled;
  const pauseReasonRef = useRef(pauseReason);
  pauseReasonRef.current = pauseReason;

  const [lightboxImage, setLightboxImage] = useState<TranscriptLightboxImage | null>(null);
  const [resetMenuOpen, setResetMenuOpen] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState<'clear_chat' | 'full_reset' | null>(null);
  const [confirmingSwitchCall, setConfirmingSwitchCall] = useState(false);
  const [draftByPersona, setDraftByPersona] = useState<ComposerDraftMap>(() => loadComposerDrafts());
  const draftByPersonaRef = useRef<ComposerDraftMap>(draftByPersona);
  draftByPersonaRef.current = draftByPersona;
  const didMountDraftSyncRef = useRef(false);
  const draftText = draftByPersona[persona.id] ?? '';
  const updateDraftForPersona = useCallback(
    (targetPersonaId: string, updater: string | ((curr: string) => string)) => {
      setDraftByPersona((prev) => {
        const curr = prev[targetPersonaId] ?? '';
        const nextVal = typeof updater === 'function' ? updater(curr) : updater;
        return setComposerDraft(prev, targetPersonaId, nextVal);
      });
    },
    []
  );
  const clearDraftForPersona = useCallback((targetPersonaId: string) => {
    setDraftByPersona((prev) => deleteComposerDraft(prev, targetPersonaId));
  }, []);
  const setDraftText = useCallback(
    (updater: string | ((curr: string) => string)) => {
      updateDraftForPersona(persona.id, updater);
    },
    [persona.id, updateDraftForPersona]
  );
  const [draftCaretIndex, setDraftCaretIndex] = useState(() => (draftByPersona[persona.id] ?? '').length);
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<string | null>(null);
  const [copiedCodeKey, setCopiedCodeKey] = useState<string | null>(null);
  const [expandedRecallIds, setExpandedRecallIds] = useState<Set<string>>(() => new Set());
  const [isStagedRecallExpanded, setIsStagedRecallExpanded] = useState(false);
  const toggleExpandedRecall = useCallback((entryId: string) => {
    setExpandedRecallIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) {
        next.delete(entryId);
      } else {
        next.add(entryId);
      }
      return next;
    });
  }, []);
  const mentionListboxId = useId();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedCaptionId, setCopiedCaptionId] = useState<string | null>(null);
  const [openTurnInfoCaptionId, setOpenTurnInfoCaptionId] = useState<string | null>(null);
  const [captionActionState, setCaptionActionState] = useState<CaptionActionState>(
    INITIAL_CAPTION_ACTION_STATE
  );
  const captionActionStateRef = useRef(captionActionState);
  captionActionStateRef.current = captionActionState;
  const bubblePointerDownRef = useRef<{
    captionId: string;
    pointerType: string;
    x: number;
    y: number;
  } | null>(null);
  const [remoteSearchActive, setRemoteSearchActive] = useState(false);
  const [remoteSearchQuery, setRemoteSearchQuery] = useState('');
  const [remoteSearchResults, setRemoteSearchResults] = useState<MessageSearchResultItem[]>([]);
  const [remoteSearchTotal, setRemoteSearchTotal] = useState(0);
  const [remoteSearchHasMore, setRemoteSearchHasMore] = useState(false);
  const [remoteSearchLoading, setRemoteSearchLoading] = useState(false);
  const [remoteSearchLoadingMore, setRemoteSearchLoadingMore] = useState(false);
  const [remoteSearchError, setRemoteSearchError] = useState<string | null>(null);
  const remoteSearchAbortRef = useRef<AbortController | null>(null);
  const [recallingSearchId, setRecallingSearchId] = useState<string | null>(null);
  const [failedSearchImageIds, setFailedSearchImageIds] = useState<Record<string, true>>({});
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [customJumpDate, setCustomJumpDate] = useState('');
  const [dateJumpBusy, setDateJumpBusy] = useState(false);
  const [dateJumpStatus, setDateJumpStatus] = useState<string | null>(null);
  const datePopoverContainerRef = useRef<HTMLDivElement | null>(null);
  const dateTriggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const [pulsingCaptionId, setPulsingCaptionId] = useState<string | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const handledJumpSeqRef = useRef<number>(0);

  const isViewingHistoricalJump = Boolean(
    historicalJumpView && historicalJumpView.personaId === persona.id
  );
  const isViewingHistoricalJumpRef = useRef(isViewingHistoricalJump);
  isViewingHistoricalJumpRef.current = isViewingHistoricalJump;
  const activeJumpTargetForPersona =
    jumpHighlight && jumpHighlight.personaId === persona.id ? jumpHighlight : null;
  const hasPendingJumpForPersonaRef = useRef(Boolean(activeJumpTargetForPersona));
  hasPendingJumpForPersonaRef.current = Boolean(
    activeJumpTargetForPersona && activeJumpTargetForPersona.seq !== handledJumpSeqRef.current
  );
  const displayedCaptions = isViewingHistoricalJump ? historicalJumpView!.messages : captions;

  const {
    loadedCount: spokenCount,
    totalCount: totalSpokenCount,
    remainingCount: olderRemainingCount,
    hasOlder: hasOlderToLoad,
  } = useMemo(
    () =>
      computeHonestMessageCounts({
        captions,
        totalMessageCount,
        hasOlderMessages,
      }),
    [captions, hasOlderMessages, totalMessageCount]
  );
  const hasTranscript = displayedCaptions.length > 0 || captions.length > 0;
  const canResetAny = captions.length > 0 || hasPersonaMemory;
  const isCallActive = status !== 'idle';
  const isBrowsingOtherDuringCall = Boolean(otherCallPersonaName && onConfirmSwitchCall);
  const effectiveComposerMode: ComposerChannelMode =
    composerMode ??
    (isCallActive
      ? isDuplex
        ? 'duplex_locked'
        : status === 'connected'
          ? 'live_call'
          : 'call_transitioning'
      : 'text_dm');
  const isTextDmMode = effectiveComposerMode === 'text_dm';
  const isLiveCallMode = effectiveComposerMode === 'live_call';
  const isDuplexLocked = effectiveComposerMode === 'duplex_locked';
  const canCompose = isLiveCallMode || isTextDmMode;
  const allowMentionAutocomplete = canCompose && (isTextDmMode || isLiveCallMode);
  const personasById = useMemo(() => {
    const map = new Map<string, Persona>();
    map.set(persona.id, persona);
    for (const p of personas) {
      map.set(p.id, p);
    }
    return map;
  }, [persona, personas]);

  const mentionablePersonas = useMemo(
    () => (personas.length > 0 ? personas : [persona]),
    [persona, personas]
  );

  const activeMentionTrigger = useMemo(
    () =>
      allowMentionAutocomplete
        ? getActiveMentionTrigger(draftText, draftCaretIndex, mentionablePersonas)
        : null,
    [allowMentionAutocomplete, draftCaretIndex, draftText, mentionablePersonas]
  );

  const activeMentionTriggerKey = activeMentionTrigger
    ? `${activeMentionTrigger.start}:${activeMentionTrigger.query}`
    : null;

  const mentionSuggestions = useMemo(
    () =>
      activeMentionTrigger && activeMentionTriggerKey !== dismissedMentionKey
        ? filterMentionSuggestions(activeMentionTrigger.query, mentionablePersonas, persona.id)
        : [],
    [activeMentionTrigger, activeMentionTriggerKey, dismissedMentionKey, mentionablePersonas, persona.id]
  );

  const isMentionPopupOpen = allowMentionAutocomplete && mentionSuggestions.length > 0;
  const clampedMentionIndex = isMentionPopupOpen
    ? Math.max(0, Math.min(mentionSelectedIndex, mentionSuggestions.length - 1))
    : 0;
  const activeMentionOptionId = isMentionPopupOpen
    ? `${mentionListboxId}-opt-${mentionSuggestions[clampedMentionIndex].id}`
    : undefined;

  const slashHints = useMemo(
    () => (canCompose ? getComposerSlashCommandHints(draftText, personaName) : []),
    [canCompose, draftText, personaName]
  );
  const canSubmit = canSubmitComposerMessage({
    canCompose,
    isTextChatSending,
    hasSlashCommandHint: slashHints.length > 0,
    draftText,
    hasStagedImage: Boolean(stagedImage),
  });
  const switchPrompt = resolveCallSwitchPrompt({
    isCallActive: isBrowsingOtherDuringCall,
    callPersonaId: isBrowsingOtherDuringCall ? '__other__' : null,
    callPersonaName: otherCallPersonaName,
    viewedPersonaId: persona.id,
    viewedPersonaName: personaName,
  });
  const trimmedSearch = searchQuery.trim();
  const isFiltering = trimmedSearch.length > 0;
  const isFilteringRef = useRef(isFiltering);
  isFilteringRef.current = isFiltering;
  const canRunFullHistorySearch =
    isSyncedMode && hasOlderToLoad && trimmedSearch.length >= MIN_SEARCH_QUERY_LENGTH;
  const showRemoteSearchResults = remoteSearchActive && remoteSearchQuery === trimmedSearch;

  const filteredCaptions = useMemo(() => {
    if (!isFiltering) return displayedCaptions;
    const needle = trimmedSearch.toLowerCase();
    return displayedCaptions.filter(
      (entry) =>
        !isDividerEntry(entry) &&
        (entry.text.toLowerCase().includes(needle) ||
          stripInlineFormatting(entry.text).toLowerCase().includes(needle) ||
          Boolean(entry.cameoSpeaker?.name.toLowerCase().includes(needle)) ||
          Boolean(entry.linkPreview?.title.toLowerCase().includes(needle)) ||
          Boolean(entry.linkPreview?.description.toLowerCase().includes(needle)) ||
          Boolean(entry.linkPreview?.domain.toLowerCase().includes(needle)))
    );
  }, [displayedCaptions, isFiltering, trimmedSearch]);

  const clearRemoteSearch = useCallback(() => {
    remoteSearchAbortRef.current?.abort();
    remoteSearchAbortRef.current = null;
    setRemoteSearchActive(false);
    setRemoteSearchQuery('');
    setRemoteSearchResults([]);
    setRemoteSearchTotal(0);
    setRemoteSearchHasMore(false);
    setRemoteSearchLoading(false);
    setRemoteSearchLoadingMore(false);
    setRemoteSearchError(null);
    setRecallingSearchId(null);
    setFailedSearchImageIds({});
  }, []);

  const runRemotePersonaSearch = useCallback(
    async (offset: number, append: boolean) => {
      const q = searchQuery.trim();
      if (!isSyncedMode || q.length < MIN_SEARCH_QUERY_LENGTH) return;

      remoteSearchAbortRef.current?.abort();
      const controller = new AbortController();
      remoteSearchAbortRef.current = controller;

      setRemoteSearchActive(true);
      setRemoteSearchQuery(q);
      setRemoteSearchError(null);
      if (append) {
        setRemoteSearchLoadingMore(true);
      } else {
        setRemoteSearchLoading(true);
      }

      try {
        const res = await searchDbMessages(
          {
            q,
            personaId: persona.id,
            limit: DEFAULT_SEARCH_LIMIT,
            offset,
          },
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        setRemoteSearchResults((prev) => {
          if (!append) return res.results;
          const seen = new Set(prev.map((r) => r.id));
          const next = [...prev];
          for (const item of res.results) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              next.push(item);
            }
          }
          return next;
        });
        setRemoteSearchTotal(res.totalMatches);
        setRemoteSearchHasMore(res.hasMore);
      } catch (err) {
        if (controller.signal.aborted) return;
        setRemoteSearchError(
          err instanceof Error ? err.message : 'Full-history search failed. Please try again.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setRemoteSearchLoading(false);
          setRemoteSearchLoadingMore(false);
        }
      }
    },
    [isSyncedMode, persona.id, searchQuery]
  );

  const closeSearch = useCallback(() => {
    setSearchQuery('');
    setSearchOpen(false);
    setDatePopoverOpen(false);
    setDateJumpStatus(null);
    clearRemoteSearch();
  }, [clearRemoteSearch]);

  const handleDateAnchorSelect = useCallback(
    async (
      anchor: { edge: 'oldest' } | { date: string },
      options?: { closeSearchOnFound?: boolean }
    ) => {
      if (!onJumpToDateAnchor || dateJumpBusy) return;
      if ('date' in anchor && !parseStrictCalendarDate(anchor.date)) {
        setDateJumpStatus('Enter a valid date (YYYY-MM-DD).');
        return;
      }
      const targetPersonaId = persona.id;
      const requestId = dateJumpRequestIdRef.current + 1;
      dateJumpRequestIdRef.current = requestId;
      const isCurrent = () =>
        isCurrentDateAnchorRequest({
          expectedSeq: requestId,
          currentSeq: dateJumpRequestIdRef.current,
          expectedPersonaId: targetPersonaId,
          currentPersonaId: currentPersonaIdRef.current,
        });

      setDateJumpBusy(true);
      setDateJumpStatus(null);
      try {
        const result = await onJumpToDateAnchor(targetPersonaId, anchor);
        if (!isCurrent()) return;
        if (result && result.found === false) {
          setDateJumpStatus(
            result.message ??
              ('edge' in anchor
                ? 'No messages in this room yet.'
                : `No messages on or after ${anchor.date}.`)
          );
          return;
        }
        setDatePopoverOpen(false);
        setDateJumpStatus(null);
        if (options?.closeSearchOnFound) {
          closeSearch();
        }
      } catch (err) {
        if (!isCurrent()) return;
        setDateJumpStatus(
          err instanceof Error ? err.message : 'Could not jump to that date.'
        );
      } finally {
        if (isCurrent()) {
          setDateJumpBusy(false);
        }
      }
    },
    [closeSearch, dateJumpBusy, onJumpToDateAnchor, persona.id]
  );

  const handlePresetDateJump = useCallback(
    (preset: DateAnchorPreset) => {
      const targetDate = getPresetAnchorDateValue(
        preset,
        new Date(),
        resolveClientTimeZone()
      );
      setCustomJumpDate(targetDate);
      void handleDateAnchorSelect({ date: targetDate }, { closeSearchOnFound: true });
    },
    [handleDateAnchorSelect]
  );

  const handleRecallFromInChatSearch = useCallback(
    async (item: MessageSearchResultItem) => {
      if (!onRecallSearchMessage || recallingSearchId) return;
      setRecallingSearchId(item.id);
      try {
        await onRecallSearchMessage(item);
        closeSearch();
      } finally {
        setRecallingSearchId((curr) => (curr === item.id ? null : curr));
      }
    },
    [closeSearch, onRecallSearchMessage, recallingSearchId]
  );

  const pinnedMessageIdSet = useMemo(
    () => new Set(pinnedMessages.map((item) => item.messageId)),
    [pinnedMessages]
  );
  const pinnedCount = pinnedMessages.length;

  const lastCallEndFooter = useMemo(() => {
    if (status !== 'idle' || !persona.lastCallEnd) return null;
    return formatCallEndFooter(persona.lastCallEnd, { timeZone: resolveClientTimeZone() });
  }, [persona.lastCallEnd, status]);

  const matchedTrailingDivider = useMemo(() => {
    if (
      status !== 'idle' ||
      isFiltering ||
      showRemoteSearchResults ||
      isViewingHistoricalJump ||
      !persona.lastCallEnd
    ) {
      return null;
    }
    return matchTrailingCallEndedDivider(displayedCaptions, persona.lastCallEnd);
  }, [
    displayedCaptions,
    isFiltering,
    isViewingHistoricalJump,
    persona.lastCallEnd,
    showRemoteSearchResults,
    status,
  ]);

  const timelineItems = useMemo(
    () => groupCaptionsWithDayDividers(filteredCaptions),
    [filteredCaptions]
  );

  const scrollToBottomNow = useCallback((behavior: 'smooth' | 'auto') => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const effectiveBehavior: ScrollBehavior =
      behavior === 'smooth' && !prefersReducedMotion() ? 'smooth' : 'auto';
    const now = performance.now();
    programmaticScrollUntilRef.current = now + (effectiveBehavior === 'smooth' ? 520 : 140);
    lastAutoScrollAtRef.current = now;

    if (effectiveBehavior === 'smooth' && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
    }
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const scheduleScrollToBottom = useCallback(
    (behavior: 'smooth' | 'auto' = 'auto') => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (!followEnabledRef.current || isFilteringRef.current || isViewingHistoricalJumpRef.current) return;
        scrollToBottomNow(behavior);
      });
    },
    [scrollToBottomNow]
  );

  useEffect(() => {
    setResetMenuOpen(false);
    setConfirmingReset(null);
    setConfirmingSwitchCall(false);
    setLightboxImage(null);
    setOpenTurnInfoCaptionId(null);
    setCaptionActionState(dismissCaptionActions());
    setDraftCaretIndex((draftByPersonaRef.current[persona.id] ?? '').length);
    setMentionSelectedIndex(0);
    setDismissedMentionKey(null);
    bubblePointerDownRef.current = null;
    pendingPrependAnchorRef.current = null;
    // When switching personas (without an active jump target), snap cleanly to latest captions
    if (
      !isViewingHistoricalJumpRef.current &&
      !hasPendingJumpForPersonaRef.current &&
      pauseReasonRef.current !== 'manual_off'
    ) {
      setFollowEnabled(true);
      setPauseReason('none');
      followEnabledRef.current = true;
      pauseReasonRef.current = 'none';
      scheduleScrollToBottom('auto');
    }
  }, [persona.id, scheduleScrollToBottom]);

  useEffect(() => {
    if (!isBrowsingOtherDuringCall) {
      setConfirmingSwitchCall(false);
    }
  }, [isBrowsingOtherDuringCall]);

  useEffect(() => {
    if (!confirmingSwitchCall) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirmingSwitchCall(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmingSwitchCall]);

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
    dateJumpRequestIdRef.current += 1;
    setDateJumpBusy(false);
    setSearchOpen(false);
    setSearchQuery('');
    setDatePopoverOpen(false);
    setDateJumpStatus(null);
    setCustomJumpDate('');
    clearRemoteSearch();
  }, [clearRemoteSearch, persona.id, personaName]);

  // Intercept Escape in capture phase while the Jump-to-Date popover is open so
  // pressing Escape (including while focused on <input type="date">) closes ONLY the popover.
  useEffect(() => {
    if (!datePopoverOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        datePopoverContainerRef.current &&
        target &&
        !datePopoverContainerRef.current.contains(target)
      ) {
        setDatePopoverOpen(false);
        setDateJumpStatus(null);
      }
    };
    const handleEscapeCapture = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDatePopoverOpen(false);
        setDateJumpStatus(null);
        dateTriggerButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    window.addEventListener('keydown', handleEscapeCapture, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      window.removeEventListener('keydown', handleEscapeCapture, true);
    };
  }, [datePopoverOpen]);

  useEffect(() => {
    if (remoteSearchActive && trimmedSearch !== remoteSearchQuery) {
      clearRemoteSearch();
    }
  }, [clearRemoteSearch, remoteSearchActive, remoteSearchQuery, trimmedSearch]);

  useEffect(() => {
    if (showRemoteSearchResults || isViewingHistoricalJump) {
      setOpenTurnInfoCaptionId(null);
      setCaptionActionState(dismissCaptionActions());
    }
  }, [isViewingHistoricalJump, showRemoteSearchResults]);

  const hasOpenCaptionActions =
    captionActionState.activeActionCaptionId !== null ||
    captionActionState.confirmingDeleteCaptionId !== null;

  // Dismiss touch-revealed actions or inline delete confirmation on outside tap or Escape
  useEffect(() => {
    if (!hasOpenCaptionActions) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const current = captionActionStateRef.current;
      const activeId = current.confirmingDeleteCaptionId ?? current.activeActionCaptionId;
      if (!activeId) return;
      const targetEl =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      const articleEl = targetEl?.closest<HTMLElement>('[data-caption-id]');
      if (articleEl?.dataset.captionId === activeId) {
        return;
      }
      setCaptionActionState(dismissCaptionActions());
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCaptionActionState(dismissCaptionActions());
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [hasOpenCaptionActions]);

  // Auto-reset 2-step inline delete confirmation after ~4s if not confirmed
  useEffect(() => {
    const confirmingId = captionActionState.confirmingDeleteCaptionId;
    if (!confirmingId) return;
    const timerId = window.setTimeout(() => {
      setCaptionActionState((prev) => cancelCaptionDeleteConfirm(prev, confirmingId));
    }, DELETE_CONFIRM_AUTO_RESET_MS);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [captionActionState.confirmingDeleteCaptionId]);

  // Pause auto-scroll cleanly while inspecting a read-only historical jump slice
  useEffect(() => {
    if (isViewingHistoricalJump && followEnabledRef.current) {
      followEnabledRef.current = false;
      pauseReasonRef.current = 'user_scroll';
      setFollowEnabled(false);
      setPauseReason('user_scroll');
    }
  }, [isViewingHistoricalJump]);

  // Scroll to jumped message & briefly pulse-highlight (~2.2s)
  useEffect(() => {
    if (!activeJumpTargetForPersona) return;
    if (activeJumpTargetForPersona.seq === handledJumpSeqRef.current) return;
    const targetId = activeJumpTargetForPersona.messageId;
    const existsInDisplayed = displayedCaptions.some((entry) => entry.id === targetId);
    if (!existsInDisplayed) return;

    handledJumpSeqRef.current = activeJumpTargetForPersona.seq;

    // Ensure any active in-chat search filter is cleared so the target caption is in the DOM
    setSearchOpen(false);
    setSearchQuery('');
    setDatePopoverOpen(false);
    setDateJumpStatus(null);
    clearRemoteSearch();

    // Pause Follow so live auto-scroll doesn't immediately yank the viewport back to the bottom
    followEnabledRef.current = false;
    pauseReasonRef.current = 'user_scroll';
    setFollowEnabled(false);
    setPauseReason('user_scroll');

    let rafId2: number | null = null;
    const rafId1 = window.requestAnimationFrame(() => {
      rafId2 = window.requestAnimationFrame(() => {
        const container = scrollContainerRef.current;
        if (!container) return;
        const rows = container.querySelectorAll<HTMLElement>('[data-caption-id]');
        let targetEl: HTMLElement | null = null;
        for (const el of Array.from(rows)) {
          if (el.dataset.captionId === targetId) {
            targetEl = el;
            break;
          }
        }
        if (!targetEl) return;

        programmaticScrollUntilRef.current = performance.now() + 700;
        targetEl.scrollIntoView({
          block: 'center',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        });
        lastScrollTopRef.current = container.scrollTop;

        setPulsingCaptionId(null);
        window.requestAnimationFrame(() => {
          setPulsingCaptionId(targetId);
          if (pulseTimerRef.current !== null) {
            window.clearTimeout(pulseTimerRef.current);
          }
          pulseTimerRef.current = window.setTimeout(() => {
            setPulsingCaptionId((curr) => (curr === targetId ? null : curr));
            pulseTimerRef.current = null;
          }, 2300);
        });
      });
    });

    return () => {
      window.cancelAnimationFrame(rafId1);
      if (rafId2 !== null) {
        window.cancelAnimationFrame(rafId2);
      }
    };
  }, [activeJumpTargetForPersona, clearRemoteSearch, displayedCaptions]);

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
      if (codeCopyTimerRef.current !== null) {
        window.clearTimeout(codeCopyTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      dateJumpRequestIdRef.current += 1;
      remoteSearchAbortRef.current?.abort();
    };
  }, []);

  const handleCopyCodeBlock = useCallback(async (blockKey: string, codeText: string) => {
    if (!codeText) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(codeText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = codeText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedCodeKey(blockKey);
      if (codeCopyTimerRef.current !== null) {
        window.clearTimeout(codeCopyTimerRef.current);
      }
      codeCopyTimerRef.current = window.setTimeout(() => {
        setCopiedCodeKey((prev) => (prev === blockKey ? null : prev));
        codeCopyTimerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard permission errors cleanly
    }
  }, []);

  const handleCopyCaption = async (entry: CaptionEntry) => {
    setCaptionActionState((prev) => cancelCaptionDeleteConfirm(prev, entry.id));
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

  const handleCaptionBubblePointerDown = useCallback(
    (captionId: string, event: ReactPointerEvent<HTMLElement>) => {
      bubblePointerDownRef.current = {
        captionId,
        pointerType: event.pointerType,
        x: event.clientX,
        y: event.clientY,
      };
    },
    []
  );

  const handleCaptionBubbleClick = useCallback(
    (captionId: string, hasAnyActions: boolean, event: ReactMouseEvent<HTMLElement>) => {
      const pointerInfo =
        bubblePointerDownRef.current?.captionId === captionId
          ? bubblePointerDownRef.current
          : null;
      bubblePointerDownRef.current = null;

      if (!hasAnyActions) return;

      const movedTooFar = pointerInfo
        ? Math.hypot(event.clientX - pointerInfo.x, event.clientY - pointerInfo.y) > 10
        : false;

      if (
        !shouldToggleCaptionActionsOnBubbleTap({
          pointerType: pointerInfo?.pointerType,
          isCoarsePointer: isCoarsePointerDevice(),
          isInteractiveTarget: isInteractiveCaptionTarget(event.target),
          hasTextSelection: hasActiveWindowTextSelection(),
          movedTooFar,
        })
      ) {
        return;
      }

      setCaptionActionState((prev) => toggleCaptionActionReveal(prev, captionId));
    },
    []
  );

  const handleCaptionPointerLeave = useCallback(
    (captionId: string, event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse') {
        setCaptionActionState((prev) => cancelCaptionDeleteConfirm(prev, captionId));
      }
    },
    []
  );

  const handleRequestDeleteCaption = useCallback(
    (
      captionId: string,
      options: { shiftKey?: boolean; canInstantDelete?: boolean } = {}
    ) => {
      const result = resolveCaptionDeleteClick(
        captionActionStateRef.current,
        captionId,
        options
      );
      setCaptionActionState(result.nextState);
      if (result.shouldDelete) {
        onDeleteCaption(captionId);
      }
    },
    [onDeleteCaption]
  );

  const handleConfirmDeleteCaption = useCallback(
    (captionId: string) => {
      const result = confirmCaptionDelete(captionActionStateRef.current, captionId);
      setCaptionActionState(result.nextState);
      if (result.shouldDelete) {
        onDeleteCaption(captionId);
      }
    },
    [onDeleteCaption]
  );

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const nextScrollTop = el.scrollTop;
    const prevScrollTop = lastScrollTopRef.current;
    lastScrollTopRef.current = nextScrollTop;

    const isProgrammatic = performance.now() < programmaticScrollUntilRef.current;

    if (followEnabledRef.current) {
      if (
        shouldPauseAutoScrollOnScroll({
          prevScrollTop,
          nextScrollTop,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          isProgrammaticScroll: isProgrammatic,
        })
      ) {
        followEnabledRef.current = false;
        pauseReasonRef.current = 'user_scroll';
        setFollowEnabled(false);
        setPauseReason('user_scroll');
      }
    } else if (
      pauseReasonRef.current === 'user_scroll' &&
      shouldResumeAutoScrollOnScroll({
        scrollHeight: el.scrollHeight,
        scrollTop: nextScrollTop,
        clientHeight: el.clientHeight,
      })
    ) {
      followEnabledRef.current = true;
      pauseReasonRef.current = 'none';
      setFollowEnabled(true);
      setPauseReason('none');
    }
  }, []);

  // Break out of programmatic smooth scroll immediately if user actively wheels or drags upward
  const handleWheelOnScroll = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY < 0) {
      programmaticScrollUntilRef.current = 0;
    }
  }, []);

  const handleTouchStartOnScroll = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = event.touches[0]?.clientY ?? null;
  }, []);

  const handleTouchMoveOnScroll = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const startY = touchStartYRef.current;
    const currentY = event.touches[0]?.clientY;
    if (startY !== null && currentY !== undefined && currentY - startY > 8) {
      // Finger dragging down scrolls content up toward history
      programmaticScrollUntilRef.current = 0;
    }
  }, []);

  // Auto-focus composer input when an image is staged so Enter sends immediately
  const prevStagedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const nextUrl = stagedImage?.thumbnailDataUrl ?? null;
    if (nextUrl && nextUrl !== prevStagedUrlRef.current && canCompose) {
      composerInputRef.current?.focus();
    }
    prevStagedUrlRef.current = nextUrl;
  }, [canCompose, stagedImage?.thumbnailDataUrl]);

  // Auto-focus composer input when a past moment is staged for recall
  const prevStagedRecallAtRef = useRef<number | null>(null);
  useEffect(() => {
    setIsStagedRecallExpanded(false);
    const nextStagedAt = stagedRecall?.stagedAt ?? null;
    if (nextStagedAt !== null && nextStagedAt !== prevStagedRecallAtRef.current && canCompose) {
      composerInputRef.current?.focus();
    }
    prevStagedRecallAtRef.current = nextStagedAt;
  }, [canCompose, stagedRecall?.stagedAt]);

  // Persist sanitized drafts to localStorage (omitting whitespace-only entries without mutating React state)
  useEffect(() => {
    if (!didMountDraftSyncRef.current) {
      didMountDraftSyncRef.current = true;
      return;
    }
    saveComposerDrafts(draftByPersona);
  }, [draftByPersona]);

  // Clear in-memory draft when App resets/clears/deletes a persona (including non-active or locked personas)
  useEffect(() => {
    if (!draftClearSignal) return;
    clearDraftForPersona(draftClearSignal.personaId);
    if (draftClearSignal.personaId === persona.id) {
      setDraftCaretIndex(0);
      setMentionSelectedIndex(0);
      setDismissedMentionKey(null);
    }
  }, [clearDraftForPersona, draftClearSignal, persona.id]);

  // Auto-resize multi-line composer textarea cleanly up to mobile/desktop caps
  useLayoutEffect(() => {
    if (!canCompose || isDuplexLocked) return;
    resizeComposerTextarea(composerInputRef.current);
  }, [canCompose, draftText, isDuplexLocked, persona.id]);

  useEffect(() => {
    if (!canCompose || isDuplexLocked) return;
    const onResize = () => resizeComposerTextarea(composerInputRef.current);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [canCompose, isDuplexLocked]);

  // Restore failed off-call DM text draft if the user hasn't typed a replacement yet
  useEffect(() => {
    if (!failedDraftRestore || failedDraftRestore.personaId !== persona.id) return;
    updateDraftForPersona(failedDraftRestore.personaId, (curr) =>
      curr.trim().length > 0 ? curr : failedDraftRestore.text
    );
  }, [failedDraftRestore, persona.id, updateDraftForPersona]);

  // Restore exact viewport scroll position synchronously before paint when older messages prepend
  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current;
    if (!anchor) return;
    if (anchor.personaId !== persona.id) {
      pendingPrependAnchorRef.current = null;
      return;
    }
    const firstId = captions[0]?.id ?? null;
    const didPrepend =
      captions.length > anchor.prevLength ||
      (firstId !== null && firstId !== anchor.prevFirstCaptionId);
    if (!didPrepend) return;

    const el = scrollContainerRef.current;
    pendingPrependAnchorRef.current = null;
    if (!el) return;

    const heightDelta = el.scrollHeight - anchor.oldScrollHeight;
    if (heightDelta > 0) {
      programmaticScrollUntilRef.current = performance.now() + 200;
      el.scrollTop = anchor.oldScrollTop + heightDelta;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [captions, persona.id]);

  const handleLoadOlderClick = useCallback(async () => {
    if (!onLoadOlderMessages || isLoadingOlderMessages) return;
    const el = scrollContainerRef.current;
    if (el) {
      pendingPrependAnchorRef.current = {
        personaId: persona.id,
        oldScrollHeight: el.scrollHeight,
        oldScrollTop: el.scrollTop,
        prevFirstCaptionId: captions[0]?.id ?? null,
        prevLength: captions.length,
      };
    }
    if (followEnabledRef.current) {
      followEnabledRef.current = false;
      pauseReasonRef.current = 'user_scroll';
      setFollowEnabled(false);
      setPauseReason('user_scroll');
    }
    try {
      const added = await onLoadOlderMessages();
      if (added === false) {
        pendingPrependAnchorRef.current = null;
      }
    } catch {
      pendingPrependAnchorRef.current = null;
    }
  }, [captions, isLoadingOlderMessages, onLoadOlderMessages, persona.id]);

  // Reset mention selection when trigger changes or persona switches
  useEffect(() => {
    setMentionSelectedIndex(0);
    if (!activeMentionTriggerKey) {
      setDismissedMentionKey(null);
    }
  }, [activeMentionTriggerKey, persona.id]);

  // Continuously follow new turns, streaming deltas, typing indicator, and call dividers when Follow is ON
  useEffect(() => {
    if (!followEnabled || isFiltering || isViewingHistoricalJump || isLoadingJumpView) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const now = performance.now();
    const distance = computeDistanceFromBottom({
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
    });
    // Use smooth glide for distinct new messages when reasonably close; instant snap for rapid
    // streaming updates (< 180ms apart) or large jumps so smooth animations never fight or lag
    const rapidStream = now - lastAutoScrollAtRef.current < 180;
    const useSmooth = !rapidStream && distance > 0 && distance < 420;
    scheduleScrollToBottom(useSmooth ? 'smooth' : 'auto');
  }, [
    captions,
    isTextChatSending,
    typingTarget,
    followEnabled,
    isFiltering,
    isLoadingJumpView,
    isViewingHistoricalJump,
    scheduleScrollToBottom,
  ]);

  // Keep Follow pinned synchronously before paint across split layout toggles and divider drags
  useLayoutEffect(() => {
    if (
      layoutPinKey === undefined ||
      !followEnabledRef.current ||
      isFilteringRef.current ||
      isViewingHistoricalJumpRef.current ||
      isLoadingJumpView
    ) {
      return;
    }
    scrollToBottomNow('auto');
  }, [isLoadingJumpView, layoutPinKey, scrollToBottomNow]);

  // ResizeObserver on scroll container + transcript content wrapper so VoiceStage / Vision /
  // Telemetry / image thumbnail layout shifts never break bottom lock
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const scrollEl = scrollContainerRef.current;
    const contentEl = contentWrapperRef.current;
    if (!scrollEl && !contentEl) return;

    const observer = new ResizeObserver(() => {
      if (followEnabledRef.current && !isFilteringRef.current && !isViewingHistoricalJumpRef.current) {
        scheduleScrollToBottom('auto');
      }
    });
    if (scrollEl) observer.observe(scrollEl);
    if (contentEl) observer.observe(contentEl);

    return () => {
      observer.disconnect();
    };
  }, [hasTranscript, isFiltering, isViewingHistoricalJump, scheduleScrollToBottom]);

  const handleThumbnailLoad = useCallback(() => {
    if (followEnabledRef.current && !isFilteringRef.current && !isViewingHistoricalJumpRef.current) {
      scheduleScrollToBottom('auto');
    }
  }, [scheduleScrollToBottom]);

  const jumpToLatest = useCallback(() => {
    if (isViewingHistoricalJumpRef.current && onExitHistoricalJumpView) {
      onExitHistoricalJumpView();
    }
    followEnabledRef.current = true;
    pauseReasonRef.current = 'none';
    setFollowEnabled(true);
    setPauseReason('none');
    window.requestAnimationFrame(() => {
      scrollToBottomNow('smooth');
    });
  }, [onExitHistoricalJumpView, scrollToBottomNow]);

  const handleToggleFollow = useCallback(() => {
    if (followEnabledRef.current) {
      followEnabledRef.current = false;
      pauseReasonRef.current = 'manual_off';
      setFollowEnabled(false);
      setPauseReason('manual_off');
    } else {
      jumpToLatest();
    }
  }, [jumpToLatest]);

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

  const handleSelectMention = useCallback(
    (selectedPersona: Persona) => {
      if (!activeMentionTrigger) return;
      const { nextText, nextCaret } = applyMentionSuggestion(
        draftText,
        activeMentionTrigger,
        selectedPersona.name
      );
      setDraftText(nextText);
      setDraftCaretIndex(nextCaret);
      setMentionSelectedIndex(0);
      setDismissedMentionKey(null);
      window.requestAnimationFrame(() => {
        const input = composerInputRef.current;
        if (!input) return;
        input.focus();
        try {
          input.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // Ignore selection range errors on unsupported inputs
        }
      });
    },
    [activeMentionTrigger, draftText]
  );

  const handleSubmitText = (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!canSubmit) return;
    if (onSendText(draftText)) {
      clearDraftForPersona(persona.id);
      setDraftCaretIndex(0);
      setDismissedMentionKey(null);
      window.requestAnimationFrame(() => {
        resizeComposerTextarea(composerInputRef.current);
      });
    }
  };

  const handleImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canCompose || isTextChatSending) return;
    onUploadImage(file);
    composerInputRef.current?.focus();
  };

  return (
    <section
      aria-label="Live captions"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {(hasTranscript || hasPersonaMemory || visionFrameCount > 0 || pinnedCount > 0) && (
        <div
          data-testid="transcript-toolbar"
          className={`flex min-h-[40px] shrink-0 items-center justify-between gap-x-2 gap-y-1.5 border-b border-hairline px-1 pb-2 sm:px-2 ${
            searchOpen ? 'flex-wrap' : 'flex-nowrap'
          }`}
        >
          <div className="flex min-w-0 shrink-0 items-center gap-x-2 gap-y-0.5 text-xs font-medium text-[#8B909A]">
            <span className="whitespace-nowrap">Transcript</span>
            {spokenCount > 0 ? (
              <>
                <span aria-hidden="true" className="hidden text-white/15 sm:inline">
                  ·
                </span>
                <span
                  data-testid="transcript-line-count"
                  className="hidden font-mono tabular-nums text-[#6E737E] whitespace-nowrap sm:inline"
                >
                  {hasOlderToLoad && totalSpokenCount > spokenCount
                    ? `${formatMessageCount(spokenCount)} of ${formatMessageCount(totalSpokenCount)} lines`
                    : `${formatMessageCount(spokenCount)} ${spokenCount === 1 ? 'line' : 'lines'}`}
                </span>
              </>
            ) : hasPersonaMemory ? (
              <>
                <span aria-hidden="true" className="hidden text-white/15 sm:inline">
                  ·
                </span>
                <span className="hidden text-[#6E737E] whitespace-nowrap sm:inline">
                  Memory saved
                </span>
              </>
            ) : null}
          </div>

          <div
            data-testid="transcript-toolbar-actions"
            className={`ml-auto flex min-w-0 items-center justify-end gap-1 ${
              searchOpen ? 'max-w-full flex-wrap' : 'flex-nowrap'
            }`}
          >
            {/* Persistent Auto-scroll / Follow Toggle */}
            {hasTranscript && (
              <button
                type="button"
                onClick={handleToggleFollow}
                aria-pressed={followEnabled}
                data-testid="transcript-follow-toggle"
                aria-label={
                  followEnabled
                    ? 'Auto-scroll Follow is on — click to pause'
                    : 'Auto-scroll Follow is paused — click to follow latest captions'
                }
                title={
                  followEnabled
                    ? 'Auto-scroll: Following latest captions (click to pause)'
                    : 'Auto-scroll: Paused (click to follow latest captions)'
                }
                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:px-2 ${
                  followEnabled
                    ? 'border-[#5865F2]/35 bg-[#5865F2]/15 text-[#C5CCFF] hover:bg-[#5865F2]/25'
                    : 'border-hairline bg-white/[0.03] text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
                }`}
              >
                {followEnabled ? (
                  <ArrowDownToLine className="h-3 w-3 shrink-0" aria-hidden="true" />
                ) : (
                  <Pause className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">{followEnabled ? 'Follow' : 'Paused'}</span>
              </button>
            )}

            {visionFrameCount > 0 && onOpenVisionTimeline && (
              <button
                type="button"
                onClick={onOpenVisionTimeline}
                data-testid="transcript-vision-timeline-button"
                aria-label={`Open What It Saw timeline (${visionFrameCount} captured ${visionFrameCount === 1 ? 'frame' : 'frames'})`}
                title={`View ${visionFrameCount} captured Watch/Camera ${visionFrameCount === 1 ? 'frame' : 'frames'} (RAM only)`}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-white/[0.03] px-1.5 text-xs font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/40 hover:bg-[#5865F2]/15 hover:text-[#D8DCFF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:px-2"
              >
                <Eye className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="hidden sm:inline">Vision</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8B909A]">
                  ({visionFrameCount})
                </span>
              </button>
            )}

            {onOpenPinsDialog && (hasTranscript || pinnedCount > 0) && (
              <button
                type="button"
                onClick={onOpenPinsDialog}
                data-testid="transcript-pins-button"
                aria-label={`Pinned messages (${pinnedCount})`}
                title={
                  pinnedCount > 0
                    ? `View ${pinnedCount} pinned ${pinnedCount === 1 ? 'message' : 'messages'} with ${personaName}`
                    : `View pinned messages for ${personaName}`
                }
                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:px-2 ${
                  pinnedCount > 0
                    ? 'border-[#F0B232]/35 bg-[#F0B232]/10 text-[#FCE4B3] hover:border-[#F0B232]/55 hover:bg-[#F0B232]/18'
                    : 'border-hairline bg-white/[0.03] text-[#8B909A] hover:bg-white/[0.07] hover:text-[#F2F3F5]'
                }`}
              >
                <Pin
                  className={`h-3.5 w-3.5 shrink-0 ${
                    pinnedCount > 0 ? 'text-[#F0B232]' : 'text-[#8B909A]'
                  }`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">Pins</span>
                {pinnedCount > 0 && (
                  <span
                    data-testid="transcript-pins-count"
                    className="font-mono text-[11px] tabular-nums"
                  >
                    ({formatMessageCount(pinnedCount)})
                  </span>
                )}
              </button>
            )}

            {searchOpen ? (
              <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
                <div className="flex min-w-0 max-w-full items-center gap-1 rounded-full border border-hairline bg-elevated px-2.5 py-0.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[#6E737E]" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        if (datePopoverOpen) return;
                        closeSearch();
                      } else if (e.key === 'Enter' && canRunFullHistorySearch) {
                        e.preventDefault();
                        void runRemotePersonaSearch(0, false);
                      }
                    }}
                    placeholder="Search transcript..."
                    aria-label="Search captions"
                    autoComplete="off"
                    spellCheck={false}
                    className="min-w-0 w-28 bg-transparent py-0.5 text-xs text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none sm:w-44"
                  />
                  {isFiltering && (
                    <span
                      data-testid="caption-search-count"
                      className="shrink-0 font-mono text-[11px] tabular-nums text-[#9BA6FA]"
                    >
                      {showRemoteSearchResults ? remoteSearchTotal : filteredCaptions.length}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={closeSearch}
                    aria-label="Close caption search"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#8B909A] hover:bg-white/[0.08] hover:text-white"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>

                {onJumpToDateAnchor && (
                  <div ref={datePopoverContainerRef} className="relative shrink-0">
                    <button
                      ref={dateTriggerButtonRef}
                      type="button"
                      onClick={() => {
                        setDatePopoverOpen((prev) => {
                          const next = !prev;
                          if (next) setDateJumpStatus(null);
                          return next;
                        });
                      }}
                      aria-expanded={datePopoverOpen}
                      aria-haspopup="dialog"
                      data-testid="jump-to-date-trigger"
                      title="Jump to first message or specific date"
                      className={`inline-flex h-7 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                        datePopoverOpen
                          ? 'border-[#5865F2]/55 bg-[#5865F2]/25 text-[#E5E8FF]'
                          : 'border-hairline bg-elevated text-[#B5BAC1] hover:border-[#5865F2]/40 hover:bg-[#5865F2]/15 hover:text-white'
                      }`}
                    >
                      {dateJumpBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Calendar className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                      )}
                      <span>Jump</span>
                    </button>

                    {datePopoverOpen && (
                      <div
                        role="dialog"
                        aria-label="Jump to date"
                        data-testid="jump-to-date-popover"
                        className="absolute right-0 top-full z-40 mt-1.5 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-hairline bg-sidebar p-2 shadow-[0_16px_40px_rgba(0,0,0,0.65)]"
                      >
                        <div className="grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            disabled={dateJumpBusy}
                            onClick={() =>
                              void handleDateAnchorSelect(
                                { edge: 'oldest' },
                                { closeSearchOnFound: true }
                              )
                            }
                            data-testid="jump-preset-oldest"
                            className="col-span-2 flex h-7 items-center justify-center gap-1.5 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/20 hover:text-white disabled:opacity-50 whitespace-nowrap"
                          >
                            <History className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                            <span>First message</span>
                          </button>
                          <button
                            type="button"
                            disabled={dateJumpBusy}
                            onClick={() => handlePresetDateJump('yesterday')}
                            data-testid="jump-preset-yesterday"
                            className="h-7 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/40 hover:bg-elevated-2 hover:text-white disabled:opacity-50 whitespace-nowrap"
                          >
                            Yesterday
                          </button>
                          <button
                            type="button"
                            disabled={dateJumpBusy}
                            onClick={() => handlePresetDateJump('7d')}
                            data-testid="jump-preset-7d"
                            className="h-7 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/40 hover:bg-elevated-2 hover:text-white disabled:opacity-50 whitespace-nowrap"
                          >
                            7d ago
                          </button>
                          <button
                            type="button"
                            disabled={dateJumpBusy}
                            onClick={() => handlePresetDateJump('30d')}
                            data-testid="jump-preset-30d"
                            className="col-span-2 h-7 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/40 hover:bg-elevated-2 hover:text-white disabled:opacity-50 whitespace-nowrap"
                          >
                            30d ago
                          </button>
                        </div>

                        <div className="my-2 h-px bg-hairline" aria-hidden="true" />

                        <label className="block text-[10px] font-medium uppercase tracking-wide text-[#80848E]">
                          Go to date
                        </label>
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="date"
                            value={customJumpDate}
                            max={formatLocalDateInputValue(new Date(), resolveClientTimeZone())}
                            onChange={(e) => {
                              setCustomJumpDate(e.target.value);
                              if (dateJumpStatus) setDateJumpStatus(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && parseStrictCalendarDate(customJumpDate)) {
                                e.preventDefault();
                                void handleDateAnchorSelect(
                                  { date: customJumpDate },
                                  { closeSearchOnFound: true }
                                );
                              }
                            }}
                            data-testid="jump-to-date-input"
                            aria-label="Select date to jump to"
                            className="h-7 min-w-0 flex-1 rounded-lg border border-hairline bg-canvas px-2 text-[11px] text-[#F2F3F5] [color-scheme:dark] focus:border-[#5865F2]/60 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={dateJumpBusy || !parseStrictCalendarDate(customJumpDate)}
                            onClick={() =>
                              void handleDateAnchorSelect(
                                { date: customJumpDate },
                                { closeSearchOnFound: true }
                              )
                            }
                            data-testid="jump-to-date-go"
                            className="inline-flex h-7 shrink-0 items-center justify-center rounded-lg bg-[#5865F2] px-2.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            Go
                          </button>
                        </div>

                        {dateJumpStatus && (
                          <p
                            role="status"
                            data-testid="jump-to-date-status"
                            className="mt-1.5 text-[11px] leading-snug text-[#F2A679]"
                          >
                            {dateJumpStatus}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {canRunFullHistorySearch && (
                  <button
                    type="button"
                    onClick={() => void runRemotePersonaSearch(0, false)}
                    disabled={remoteSearchLoading}
                    data-testid="search-all-history-button"
                    title={`Search all ${formatMessageCount(totalSpokenCount)} messages in ${personaName}'s full Postgres history`}
                    className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                      showRemoteSearchResults
                        ? 'border-[#5865F2]/55 bg-[#5865F2]/25 text-[#E5E8FF]'
                        : 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#C5CCFF] hover:bg-[#5865F2]/25 hover:text-white'
                    }`}
                  >
                    {remoteSearchLoading ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <History className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>Search all {formatMessageCount(totalSpokenCount)}</span>
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                disabled={spokenCount === 0}
                aria-label="Search captions"
                title="Search transcript"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#8B909A] transition-colors hover:bg-white/[0.06] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            <div ref={resetMenuContainerRef} className="relative shrink-0">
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
                className={`inline-flex h-7 items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 sm:px-2 ${
                  resetMenuOpen
                    ? 'bg-white/[0.08] text-[#F2F3F5]'
                    : 'text-[#8B909A] hover:bg-white/[0.06] hover:text-[#F2F3F5]'
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Reset</span>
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
                        onClick={() => {
                          if (isPersonaLocked && onRequestLockedClearChat) {
                            closeResetMenu();
                            onRequestLockedClearChat();
                            return;
                          }
                          setConfirmingReset('clear_chat');
                        }}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                      >
                        <Eraser className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[#F2F3F5]">
                            <span>Clear Chat</span>
                            {isPersonaLocked && (
                              <Lock
                                className="h-3 w-3 shrink-0 text-[#9BA6FA]"
                                aria-label="Password required"
                              />
                            )}
                          </div>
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
                        onClick={() => {
                          if (isPersonaLocked && onRequestLockedFullReset) {
                            closeResetMenu();
                            onRequestLockedFullReset();
                            return;
                          }
                          setConfirmingReset('full_reset');
                        }}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[#2E1A1C] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#DA373C]"
                      >
                        <RotateCcw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-[#F8D0D2]">
                            <span>Full Reset</span>
                            {isPersonaLocked && (
                              <Lock
                                className="h-3 w-3 shrink-0 text-[#F2797D]"
                                aria-label="Password required"
                              />
                            )}
                          </div>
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

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          onWheel={handleWheelOnScroll}
          onTouchStart={handleTouchStartOnScroll}
          onTouchMove={handleTouchMoveOnScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-1 py-4 [overflow-anchor:none] sm:px-2"
        >
        {isLoadingJumpView && (
          <div
            data-testid="jump-view-loading-banner"
            className="mb-3 flex items-center justify-center gap-2 rounded-xl border border-[#5865F2]/35 bg-[#161926]/90 px-3 py-2 text-xs text-[#C5CCFF]"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
            <span>Loading message context from history...</span>
          </div>
        )}

        {showRemoteSearchResults ? (
          <div data-testid="full-history-search-results" className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#5865F2]/30 bg-[#141724]/90 px-3 py-2 text-xs">
              <div className="flex min-w-0 items-center gap-2 text-[#C5CCFF]">
                <History className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="truncate">
                  {remoteSearchLoading
                    ? `Searching all ${formatMessageCount(totalSpokenCount)} messages for "${trimmedSearch}"...`
                    : `Full history: ${formatMessageCount(remoteSearchTotal)} ${remoteSearchTotal === 1 ? 'match' : 'matches'} for "${trimmedSearch}"`}
                </span>
              </div>
              <button
                type="button"
                onClick={clearRemoteSearch}
                className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#949BA4] transition-colors hover:bg-white/[0.07] hover:text-white"
              >
                Back to loaded filter
              </button>
            </div>

            {remoteSearchError && (
              <div
                role="alert"
                className="rounded-xl border border-[#DA373C]/45 bg-[#2A1719] px-3 py-2 text-xs text-[#F8D0D2]"
              >
                {remoteSearchError}
              </div>
            )}

            {!remoteSearchLoading && !remoteSearchError && remoteSearchResults.length === 0 ? (
              <div className="flex min-h-[140px] flex-col items-center justify-center gap-2 text-center">
                <p className="text-sm text-[#80848E]">
                  No messages in {personaName}&rsquo;s full history match &ldquo;{trimmedSearch}&rdquo;
                </p>
                <button
                  type="button"
                  onClick={closeSearch}
                  className="rounded-md px-2.5 py-1 text-xs font-medium text-[#9BA6FA] transition-colors hover:bg-[#232428] hover:text-white"
                >
                  Clear search
                </button>
              </div>
            ) : (
              <div className="space-y-1.5">
                {remoteSearchResults.map((item) => {
                  const snippet = buildSearchSnippet(item.text, trimmedSearch, {
                    maxLength: 185,
                    contextBefore: 60,
                  });
                  const isModel = item.role === 'model';
                  const speakerLabel = isModel ? personaName : 'You';
                  const timeLabel = formatSearchResultTimestamp(item.createdAt);
                  const showThumbnail = Boolean(
                    item.imageUrl && !failedSearchImageIds[item.id]
                  );
                  const isRecalling = recallingSearchId === item.id;
                  const parsedCreatedAtMs = Date.parse(item.createdAt);
                  const timestampMs = Number.isFinite(parsedCreatedAtMs)
                    ? parsedCreatedAtMs
                    : Date.now();

                  return (
                    <div
                      key={item.id}
                      role="group"
                      data-testid={`inchat-history-result-${item.id}`}
                      className="group flex w-full items-start justify-between gap-2.5 rounded-xl border border-hairline bg-elevated/70 px-3 py-2.5 text-left transition-colors hover:border-[#5865F2]/40 hover:bg-elevated sm:gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => {
                            closeSearch();
                            void onJumpToMessage?.(persona.id, item.id);
                          }}
                          className="block w-full min-w-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                        >
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span
                              style={
                                isModel
                                  ? { color: getReadablePersonaAccentColor(persona.avatarColor) }
                                  : undefined
                              }
                              className={`font-semibold ${isModel ? '' : 'text-[#F2F3F5]'}`}
                            >
                              {speakerLabel}
                            </span>
                            {item.hasImage && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-[#5865F2]/30 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#C5CCFF]">
                                <ImageIcon className="h-2.5 w-2.5" aria-hidden="true" />
                                <span>Image</span>
                              </span>
                            )}
                            {timeLabel && (
                              <time
                                dateTime={item.createdAt}
                                title={new Date(item.createdAt).toLocaleString()}
                                className="font-mono text-[11px] tabular-nums text-[#6D717A]"
                              >
                                {timeLabel}
                              </time>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 break-words text-[13px] leading-relaxed text-[#DBDEE1]">
                            {snippet.segments.length > 0 ? (
                              snippet.segments.map((seg, idx) =>
                                seg.matched ? (
                                  <mark
                                    key={idx}
                                    className="rounded bg-[#5865F2]/40 px-0.5 text-white"
                                  >
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={idx}>{seg.text}</span>
                                )
                              )
                            ) : (
                              <span className="italic text-[#80848E]">Shared an image</span>
                            )}
                          </p>
                        </button>

                        {showThumbnail && item.imageUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: item.imageUrl!,
                                captionLabel: snippet.snippet || 'Shared image',
                                speakerLabel: `${personaName} · ${speakerLabel}`,
                                timestampMs,
                              })
                            }
                            aria-label={`View image from ${speakerLabel}`}
                            title="Click to enlarge image"
                            data-testid={`inchat-history-thumb-${item.id}`}
                            className="mt-2 block h-12 w-20 shrink-0 overflow-hidden rounded-lg border border-hairline bg-canvas transition-all hover:border-[#5865F2]/70 hover:ring-2 hover:ring-[#5865F2]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] sm:h-14 sm:w-24"
                          >
                            <img
                              src={item.imageUrl}
                              alt={snippet.snippet || 'Shared message image'}
                              loading="lazy"
                              decoding="async"
                              onError={() => {
                                setFailedSearchImageIds((prev) =>
                                  prev[item.id] ? prev : { ...prev, [item.id]: true }
                                );
                              }}
                              className="h-full w-full object-cover"
                            />
                          </button>
                        )}
                      </div>

                      <div className="mt-0.5 flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center">
                        {!isDuplexLocked && onRecallSearchMessage && (
                          <button
                            type="button"
                            onClick={() => void handleRecallFromInChatSearch(item)}
                            disabled={Boolean(recallingSearchId)}
                            aria-label={`Recall message from ${speakerLabel}`}
                            title="Stage this moment as recall context"
                            data-testid={`inchat-history-recall-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-sidebar px-2 py-1 text-[11px] font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/55 hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] disabled:cursor-wait disabled:opacity-60 whitespace-nowrap"
                          >
                            {isRecalling ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <CornerUpLeft className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>Recall</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            closeSearch();
                            void onJumpToMessage?.(persona.id, item.id);
                          }}
                          aria-label={`Jump to message in ${personaName}`}
                          data-testid={`inchat-history-jump-${item.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-sidebar px-2 py-1 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/50 hover:bg-[#5865F2]/20 hover:text-white group-hover:border-[#5865F2]/40 group-hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                        >
                          <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                          <span>Jump</span>
                        </button>
                      </div>
                    </div>
                  );
                })}

                {remoteSearchHasMore && (
                  <div className="flex justify-center pt-1.5 pb-1">
                    <button
                      type="button"
                      onClick={() => void runRemotePersonaSearch(remoteSearchResults.length, true)}
                      disabled={remoteSearchLoadingMore}
                      data-testid="inchat-history-load-more"
                      className="inline-flex h-8 items-center gap-2 rounded-full border border-hairline bg-elevated px-3.5 text-xs font-medium text-[#C5CCFF] transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/15 hover:text-white disabled:cursor-wait disabled:opacity-65 whitespace-nowrap"
                    >
                      {remoteSearchLoadingMore ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                          <span>Loading more...</span>
                        </>
                      ) : (
                        <span>
                          Load more results ({formatMessageCount(Math.max(0, remoteSearchTotal - remoteSearchResults.length))} remaining)
                        </span>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : displayedCaptions.length === 0 ? (
          <div className="flex min-h-full items-center justify-center py-4">
            <div
              data-testid="persona-welcome-card"
              className="vesper-frost-surface relative flex w-full max-w-md flex-col items-center overflow-hidden rounded-3xl border border-hairline bg-elevated/80 px-6 py-7 text-center shadow-[0_20px_60px_rgba(0,0,0,0.45)] backdrop-blur-md sm:px-8 sm:py-9"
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
                {isBrowsingOtherDuringCall
                  ? `You're in a call with ${otherCallPersonaName}. Text ${personaName} below anytime, or switch calls whenever you want.`
                  : status === 'idle'
                    ? `Start a voice call or message ${personaName} below. Captions, text DMs, and living memory stay synced here.`
                    : status === 'connecting'
                      ? 'Connecting to voice channel...'
                      : isDuplex
                        ? 'Channel is live. Start speaking or share your screen at 1 FPS.'
                        : 'Channel is live. Start speaking, type below, or paste an image.'}
              </p>

              {status === 'idle' && (isBrowsingOtherDuringCall || onStartCall || onCustomize) && (
                <div className="mt-6 flex w-full flex-col items-center gap-2.5">
                  {isBrowsingOtherDuringCall && confirmingSwitchCall ? (
                    <div
                      data-testid="welcome-switch-confirm"
                      className="w-full rounded-2xl border border-[#23A55A]/40 bg-[#15221B]/95 px-4 py-3 text-center"
                    >
                      <p className="text-xs font-medium text-[#E3E5E8]">
                        {switchPrompt.confirmMessage}
                      </p>
                      <div className="mt-2.5 flex items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmingSwitchCall(false)}
                          className="inline-flex h-8 items-center justify-center rounded-full border border-hairline bg-white/[0.04] px-3.5 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-white/[0.09] hover:text-white"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          data-testid="confirm-switch-call-button"
                          onClick={() => {
                            setConfirmingSwitchCall(false);
                            onConfirmSwitchCall?.();
                          }}
                          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-[#23A55A] px-4 text-xs font-semibold text-white shadow-[0_4px_14px_rgba(35,165,90,0.3)] transition-colors hover:bg-[#1E8E4C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                        >
                          <PhoneForwarded className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Switch Call</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      {isBrowsingOtherDuringCall ? (
                        <button
                          type="button"
                          onClick={() => setConfirmingSwitchCall(true)}
                          data-testid="welcome-switch-call-button"
                          className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#23A55A] px-5 text-sm font-semibold text-white shadow-[0_6px_20px_rgba(35,165,90,0.3)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                        >
                          <PhoneForwarded className="h-4 w-4" aria-hidden="true" />
                          <span>{switchPrompt.buttonLabel}</span>
                        </button>
                      ) : onStartCall ? (
                        <button
                          type="button"
                          onClick={onStartCall}
                          data-testid="welcome-start-call-button"
                          className="inline-flex h-10 items-center justify-center gap-2 rounded-full bg-[#23A55A] px-5 text-sm font-semibold text-white shadow-[0_6px_20px_rgba(35,165,90,0.3)] transition-all hover:bg-[#1E8E4C] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                        >
                          <Phone className="h-4 w-4" aria-hidden="true" />
                          <span>Start Voice Call</span>
                        </button>
                      ) : null}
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
              )}
              {status === 'idle' && lastCallEndFooter && (
                <p
                  data-testid="last-call-end-footer"
                  title={lastCallEndFooter.tooltip}
                  className="mt-4 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 border-t border-white/[0.06] pt-3 text-center text-[11px] leading-snug text-[#7E838F]"
                >
                  <span>
                    {lastCallEndFooter.timeLabel
                      ? `Last call ended ${lastCallEndFooter.timeLabel}`
                      : 'Last call ended'}
                  </span>
                  <span aria-hidden="true" className="text-white/20">
                    ·
                  </span>
                  <span
                    className={
                      lastCallEndFooter.isAbnormal ? 'text-[#DFC48E]/90' : 'text-[#949BA4]'
                    }
                  >
                    {lastCallEndFooter.detailLabel
                      ? `${lastCallEndFooter.reasonLabel} (${lastCallEndFooter.detailLabel})`
                      : lastCallEndFooter.reasonLabel}
                  </span>
                  {lastCallEndFooter.durationLabel && (
                    <>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#8B909A]">
                        {lastCallEndFooter.durationLabel}
                      </span>
                    </>
                  )}
                </p>
              )}
            </div>
          </div>
        ) : timelineItems.length === 0 ? (
          <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-2.5 text-center">
            <p className="text-sm text-[#80848E]">
              No loaded captions match &ldquo;{trimmedSearch}&rdquo;
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {canRunFullHistorySearch && (
                <button
                  type="button"
                  onClick={() => void runRemotePersonaSearch(0, false)}
                  disabled={remoteSearchLoading}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#5865F2]/45 bg-[#5865F2]/20 px-3 py-1 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/30 hover:text-white"
                >
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Search all {formatMessageCount(totalSpokenCount)} messages</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-[#9BA6FA] transition-colors hover:bg-[#232428] hover:text-white"
              >
                Clear search
              </button>
            </div>
          </div>
        ) : (
          <div ref={contentWrapperRef} className="space-y-4">
            {isViewingHistoricalJump && (
              <div
                data-testid="historical-jump-context-header"
                className="flex items-center justify-center gap-2 py-0.5 text-[11px] text-[#949BA4]"
              >
                <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#5865F2]/30 bg-[#141724]/90 px-3 py-0.5 text-[#C5CCFF] whitespace-nowrap">
                  <History className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                  <span>
                    Read-only history slice ({displayedCaptions.length} messages around{' '}
                    {formatJumpBannerDate(historicalJumpView!.anchorCreatedAt)})
                  </span>
                </span>
                <span className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
              </div>
            )}
            {!isViewingHistoricalJump && hasOlderToLoad && onLoadOlderMessages && !isFiltering && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5 pb-1">
                <button
                  type="button"
                  onClick={() => void handleLoadOlderClick()}
                  disabled={isLoadingOlderMessages}
                  data-testid="load-older-messages-button"
                  className="inline-flex h-8 items-center gap-2 rounded-full border border-hairline bg-elevated/90 px-3.5 text-xs font-medium text-[#C5CCFF] shadow-xs transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/15 hover:text-white disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                >
                  {isLoadingOlderMessages ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9BA6FA]" aria-hidden="true" />
                      <span>Loading older messages...</span>
                    </>
                  ) : (
                    <>
                      <History className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                      <span>
                        Load older messages ({formatMessageCount(olderRemainingCount)} earlier)
                      </span>
                    </>
                  )}
                </button>
                {onJumpToDateAnchor && (
                  <button
                    type="button"
                    onClick={() => void handleDateAnchorSelect({ edge: 'oldest' })}
                    disabled={dateJumpBusy || isLoadingOlderMessages}
                    data-testid="first-message-link-button"
                    className="inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-[#8B909A] transition-colors hover:bg-white/[0.06] hover:text-[#D8DCFF] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
                  >
                    First message
                  </button>
                )}
              </div>
            )}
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
                const recalledMoment = entry.recalledMoment;
                if (recalledMoment) {
                  const excerptLines =
                    Array.isArray(recalledMoment.excerptLines) &&
                    recalledMoment.excerptLines.length > 0
                      ? recalledMoment.excerptLines
                      : null;
                  const isExpanded = Boolean(excerptLines && expandedRecallIds.has(entry.id));
                  const previewSnippet = recalledMoment.preview
                    ? ` · "${recalledMoment.preview}"`
                    : '';
                  const lineCountLabel = excerptLines
                    ? ` · ${formatRecallLineCount(excerptLines.length)}`
                    : '';
                  const labelText = `Recalled ${recalledMoment.whenLabel}${previewSnippet}`;
                  const titleText = excerptLines
                    ? isExpanded
                      ? 'Hide injected recalled moment'
                      : 'Show exact lines injected into context'
                    : recalledMoment.preview
                      ? `Jump to recalled moment: "${recalledMoment.preview}"`
                      : `Jump to recalled moment from ${recalledMoment.whenLabel}`;

                  return (
                    <div
                      key={entry.id}
                      role="separator"
                      className="flex min-w-0 flex-col gap-2 py-1 text-xs text-[#6D717A]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="h-px min-w-3 flex-1 bg-white/[0.06]" aria-hidden="true" />
                        {excerptLines ? (
                          <button
                            type="button"
                            onClick={() => toggleExpandedRecall(entry.id)}
                            aria-expanded={isExpanded}
                            data-testid={`recall-divider-pill-${entry.id}`}
                            title={titleText}
                            className={`inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400/50 ${
                              isExpanded
                                ? 'border-indigo-400/45 bg-indigo-500/15 text-[#E8EAED]'
                                : 'border-white/[0.07] bg-white/[0.03] text-[#9EA4B0] hover:border-indigo-400/35 hover:bg-indigo-500/10 hover:text-[#E8EAED]'
                            }`}
                          >
                            <CornerUpLeft size={11} className="shrink-0 opacity-75" />
                            <span className="min-w-0 truncate">{labelText}</span>
                            <span className="shrink-0 text-[#8B909A]">{lineCountLabel}</span>
                            <ChevronDown
                              size={12}
                              className={`shrink-0 opacity-75 transition-transform duration-150 ${
                                isExpanded ? 'rotate-180' : ''
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                        ) : onJumpToMessage ? (
                          <button
                            type="button"
                            onClick={() => {
                              void onJumpToMessage(persona.id, recalledMoment.messageId);
                            }}
                            data-testid={`recall-divider-pill-${entry.id}`}
                            title={titleText}
                            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-[#9EA4B0] transition hover:border-indigo-400/35 hover:bg-indigo-500/10 hover:text-[#E8EAED] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-400/50"
                          >
                            <CornerUpLeft size={11} className="shrink-0 opacity-75" />
                            <span className="min-w-0 truncate">{labelText}</span>
                          </button>
                        ) : (
                          <span
                            title={recalledMoment.preview || undefined}
                            className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-[#9EA4B0]"
                          >
                            <CornerUpLeft size={11} className="shrink-0 opacity-75" />
                            <span className="min-w-0 truncate">{labelText}</span>
                          </span>
                        )}
                        <span className="h-px min-w-3 flex-1 bg-white/[0.06]" aria-hidden="true" />
                      </div>
                      {isExpanded && excerptLines && (
                        <RecalledExcerptCard
                          excerptLines={excerptLines}
                          targetLineIndex={recalledMoment.targetLineIndex}
                          headerLabel={`Injected into context · ${formatRecallLineCount(excerptLines.length)}`}
                          personaName={personaName}
                          personaAccentColor={getReadablePersonaAccentColor(persona.avatarColor)}
                          onJumpToOriginal={
                            onJumpToMessage
                              ? () => {
                                  void onJumpToMessage(persona.id, recalledMoment.messageId);
                                }
                              : undefined
                          }
                          className="mx-auto w-full max-w-xl"
                          testId={`recall-divider-card-${entry.id}`}
                        />
                      )}
                    </div>
                  );
                }

                const dividerTimeLabel = formatCaptionTime(entryTs);
                const dividerHasClockSuffix = entry.text.endsWith(dividerTimeLabel);
                const mergedCallEnd =
                  matchedTrailingDivider && matchedTrailingDivider.dividerId === entry.id
                    ? matchedTrailingDivider
                    : null;

                return (
                  <div
                    key={entry.id}
                    role="separator"
                    data-testid={mergedCallEnd ? 'call-ended-divider-merged' : undefined}
                    title={mergedCallEnd?.tooltip}
                    className="flex min-w-0 items-center gap-3 py-1 text-xs text-[#6D717A]"
                  >
                    <span className="h-px min-w-4 flex-1 bg-white/[0.06]" aria-hidden="true" />
                    <span
                      className={
                        mergedCallEnd
                          ? 'flex max-w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center leading-snug'
                          : 'shrink-0 whitespace-nowrap'
                      }
                    >
                      <span>
                        {entry.text}
                        {!dividerHasClockSuffix && (
                          <>
                            <span aria-hidden="true" className="mx-1.5">
                              ·
                            </span>
                            <time
                              dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                              className="font-mono tabular-nums"
                            >
                              {dividerTimeLabel}
                            </time>
                          </>
                        )}
                      </span>
                      {mergedCallEnd && (
                        <>
                          <span aria-hidden="true" className="text-white/20">
                            ·
                          </span>
                          <span
                            className={
                              mergedCallEnd.isAbnormal
                                ? 'text-[#DFC48E]/90'
                                : 'text-[#8B909A]'
                            }
                          >
                            {mergedCallEnd.detailLabel
                              ? `${mergedCallEnd.reasonLabel} (${mergedCallEnd.detailLabel})`
                              : mergedCallEnd.reasonLabel}
                          </span>
                        </>
                      )}
                    </span>
                    <span className="h-px min-w-4 flex-1 bg-white/[0.06]" aria-hidden="true" />
                  </div>
                );
              }

              const isModel = entry.speaker === 'model';
              const cameoSpeaker = isModel ? (entry.cameoSpeaker ?? null) : null;
              const liveCameoPersona = cameoSpeaker
                ? (personasById.get(cameoSpeaker.personaId) ?? null)
                : null;
              const speakerLabel = isModel
                ? cameoSpeaker
                  ? cameoSpeaker.name
                  : personaName
                : 'You';
              const displayAvatarName = cameoSpeaker ? cameoSpeaker.name : persona.name;
              const displayAvatarColor = cameoSpeaker
                ? (liveCameoPersona?.avatarColor ?? cameoSpeaker.color)
                : persona.avatarColor;
              const displayAvatarIcon = cameoSpeaker
                ? (liveCameoPersona?.avatarIcon ?? null)
                : persona.avatarIcon;
              const displayAvatarImageUrl = cameoSpeaker
                ? (liveCameoPersona?.avatarImageUrl ?? null)
                : persona.avatarImageUrl;
              const showContextBoundaryBefore =
                !isFiltering &&
                !isViewingHistoricalJump &&
                contextBoundary !== null &&
                contextBoundary.beforeCaptionId === entry.id;
              const isPulsing = pulsingCaptionId === entry.id;
              const isPinned = pinnedMessageIdSet.has(entry.id);
              const isPinning = Boolean(pinningMessageIds?.has(entry.id));
              const hasTurnInfoAction =
                isModel && hasDisplayableTurnMetrics(entry.turnMetrics);
              const isTurnInfoOpen =
                hasTurnInfoAction && openTurnInfoCaptionId === entry.id;
              const hasRecallAction =
                !isDuplexLocked &&
                Boolean(onRecallMoment) &&
                (entry.speaker === 'user' || entry.speaker === 'model');
              const hasCopyAction = entry.text.trim().length > 0;
              const hasPinAction = Boolean(onTogglePinMessage) && isPinnableCaption(entry);
              const hasDeleteAction = !isViewingHistoricalJump;
              const hasAnyActions =
                hasTurnInfoAction ||
                hasRecallAction ||
                hasCopyAction ||
                hasPinAction ||
                hasDeleteAction;
              const isActionsRevealed =
                isCaptionActionsRevealed(captionActionState, entry.id) || isTurnInfoOpen;
              const isConfirmingDelete = captionActionState.confirmingDeleteCaptionId === entry.id;
              const isCopied = copiedCaptionId === entry.id;
              const safeLinkPreview = entry.linkPreview
                ? sanitizeCaptionLinkPreview(entry.linkPreview)
                : null;
              const modelBadgeLabel =
                isModel && entry.model
                  ? formatTextChatModelLabel(entry.model, entry.fallback ?? null)
                  : '';
              return (
                <Fragment key={entry.id}>
                  {showContextBoundaryBefore && (
                    <ContextWindowBoundaryDivider boundary={contextBoundary} />
                  )}
                  <article
                    data-caption-id={entry.id}
                    data-testid={`caption-entry-${entry.id}`}
                    data-actions-revealed={isActionsRevealed ? 'true' : undefined}
                    data-pinned={isPinned ? 'true' : undefined}
                    onPointerDown={(event) => handleCaptionBubblePointerDown(entry.id, event)}
                    onClick={(event) => handleCaptionBubbleClick(entry.id, hasAnyActions, event)}
                    onPointerLeave={(event) => handleCaptionPointerLeave(entry.id, event)}
                    className={`group relative min-w-0 rounded-xl px-2.5 py-1.5 transition-colors hover:bg-white/[0.03] ${
                      isPinned
                        ? 'border-l-2 border-[#F0B232]/45 bg-[#F0B232]/[0.03]'
                        : ''
                    } ${isActionsRevealed ? 'bg-white/[0.04]' : ''} ${
                      isPulsing ? 'animate-jump-highlight' : ''
                    }`}
                  >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {!isModel && entry.recalledMoment && (() => {
                        const badgeRecall = entry.recalledMoment;
                        const badgeLines =
                          Array.isArray(badgeRecall.excerptLines) &&
                          badgeRecall.excerptLines.length > 0
                            ? badgeRecall.excerptLines
                            : null;
                        const isBadgeExpanded = Boolean(
                          badgeLines && expandedRecallIds.has(entry.id)
                        );
                        return (
                          <div className="mb-1.5 flex flex-col items-start gap-1.5">
                            {badgeLines ? (
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggleExpandedRecall(entry.id);
                                }}
                                aria-expanded={isBadgeExpanded}
                                data-testid={`caption-recalled-badge-${entry.id}`}
                                title={
                                  isBadgeExpanded
                                    ? 'Hide injected recalled moment'
                                    : 'Show exact lines injected into context'
                                }
                                className={`inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                                  isBadgeExpanded
                                    ? 'border-[#5865F2]/50 bg-[#5865F2]/20 text-white'
                                    : 'border-[#5865F2]/25 bg-[#5865F2]/10 text-[#B8C0FF] hover:border-[#5865F2]/45 hover:bg-[#5865F2]/18 hover:text-white'
                                }`}
                              >
                                <CornerUpLeft className="h-2.5 w-2.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                <span className="truncate">
                                  Recalled {badgeRecall.whenLabel}
                                </span>
                                <span className="shrink-0 text-[#9EA6C8]">
                                  · {formatRecallLineCount(badgeLines.length)}
                                </span>
                                <ChevronDown
                                  className={`h-2.5 w-2.5 shrink-0 opacity-80 transition-transform duration-150 ${
                                    isBadgeExpanded ? 'rotate-180' : ''
                                  }`}
                                  aria-hidden="true"
                                />
                              </button>
                            ) : onJumpToMessage ? (
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void onJumpToMessage(persona.id, badgeRecall.messageId);
                                }}
                                data-testid={`caption-recalled-badge-${entry.id}`}
                                title={
                                  badgeRecall.preview
                                    ? `Jump to recalled moment: "${badgeRecall.preview}"`
                                    : `Jump to recalled moment from ${badgeRecall.whenLabel}`
                                }
                                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full border border-[#5865F2]/25 bg-[#5865F2]/10 px-2 py-0.5 text-[10px] font-medium text-[#B8C0FF] transition-colors hover:border-[#5865F2]/45 hover:bg-[#5865F2]/18 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2]"
                              >
                                <CornerUpLeft className="h-2.5 w-2.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                <span className="truncate">
                                  Recalled {badgeRecall.whenLabel}
                                </span>
                              </button>
                            ) : (
                              <span
                                data-testid={`caption-recalled-badge-${entry.id}`}
                                title={badgeRecall.preview || undefined}
                                className="inline-flex max-w-full items-center gap-1 rounded-full border border-[#5865F2]/25 bg-[#5865F2]/10 px-2 py-0.5 text-[10px] font-medium text-[#B8C0FF]"
                              >
                                <CornerUpLeft className="h-2.5 w-2.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                                <span className="truncate">
                                  Recalled {badgeRecall.whenLabel}
                                </span>
                              </span>
                            )}
                            {isBadgeExpanded && badgeLines && (
                              <RecalledExcerptCard
                                excerptLines={badgeLines}
                                targetLineIndex={badgeRecall.targetLineIndex}
                                headerLabel={`Injected into context · ${formatRecallLineCount(badgeLines.length)}`}
                                personaName={personaName}
                                personaAccentColor={getReadablePersonaAccentColor(persona.avatarColor)}
                                onJumpToOriginal={
                                  onJumpToMessage
                                    ? () => {
                                        void onJumpToMessage(persona.id, badgeRecall.messageId);
                                      }
                                    : undefined
                                }
                                className="w-full max-w-xl"
                                testId={`caption-recalled-card-${entry.id}`}
                              />
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isModel ? (
                          <PersonaAvatar
                            name={displayAvatarName}
                            avatarColor={displayAvatarColor}
                            avatarIcon={displayAvatarIcon}
                            avatarImageUrl={displayAvatarImageUrl}
                            size="xs"
                            showRing={false}
                          />
                        ) : (
                          hasCustomUserProfileAppearance(userProfile) && (
                            <PersonaAvatar
                              name={userDisplayName}
                              avatarColor={userProfile?.accentColor ?? '#5865F2'}
                              avatarIcon={toPersonaAvatarProps(userProfile).avatarIcon}
                              avatarImageUrl={toPersonaAvatarProps(userProfile).avatarImageUrl}
                              size="xs"
                              showRing={false}
                            />
                          )
                        )}
                        <span
                          style={
                            isModel
                              ? { color: getReadablePersonaAccentColor(displayAvatarColor) }
                              : userProfile?.accentColor
                                ? { color: getReadableUserAccentColor(userProfile.accentColor) }
                                : undefined
                          }
                          className={`text-sm font-semibold ${
                            isModel || userProfile?.accentColor ? '' : 'text-[#F2F3F5]'
                          }`}
                        >
                          {speakerLabel}
                        </span>
                        <time
                          dateTime={entry.createdAt ?? new Date(entryTs).toISOString()}
                          title={new Date(entryTs).toLocaleString()}
                          className="whitespace-nowrap font-mono text-xs tabular-nums text-[#6D717A]"
                        >
                          {formatCaptionMessageTimestamp(entryTs)}
                        </time>
                        {cameoSpeaker && (
                          <span
                            data-testid={`caption-cameo-badge-${entry.id}`}
                            title={`Cameo reply by ${cameoSpeaker.name}`}
                            style={{
                              borderColor: hexToRgba(displayAvatarColor, 0.35),
                              backgroundColor: hexToRgba(displayAvatarColor, 0.12),
                              color: getReadablePersonaAccentColor(displayAvatarColor),
                            }}
                            className="inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none"
                          >
                            Cameo
                          </span>
                        )}
                        {isModel && entry.grounded && (
                          <span
                            data-testid="grounded-pill"
                            className="inline-flex items-center gap-1 rounded-full border border-[#343844] bg-[#20222A] px-2 py-0.5 text-[10px] font-medium text-[#A6B0FA]"
                          >
                            <Globe className="h-2.5 w-2.5" aria-hidden="true" />
                            <span>Searched web</span>
                          </span>
                        )}
                        {modelBadgeLabel && (
                          <span
                            data-testid={`caption-model-tag-${entry.id}`}
                            title={
                              entry.fallback === 'ollama'
                                ? `Local Ollama fallback (${entry.model})`
                                : `Text DM model: ${entry.model}`
                            }
                            className={`inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none transition-opacity ${
                              entry.fallback === 'ollama'
                                ? 'border-[#F0B232]/30 bg-[#262014]/80 text-[#E5C787]'
                                : 'border-white/[0.06] bg-white/[0.03] text-[#7D828C] opacity-70 group-hover:opacity-100'
                            }`}
                          >
                            {entry.fallback === 'ollama'
                              ? `${modelBadgeLabel} · local`
                              : modelBadgeLabel}
                          </span>
                        )}
                        {isPinned && (
                          <span
                            data-testid={`pinned-indicator-${entry.id}`}
                            title="Pinned message"
                            className="inline-flex items-center gap-1 rounded-full border border-[#F0B232]/30 bg-[#262014]/85 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#FCE4B3]"
                          >
                            <Pin className="h-2.5 w-2.5 text-[#F0B232]" aria-hidden="true" />
                            <span>Pinned</span>
                          </span>
                        )}
                        {entry.interrupted && (
                          <span className="text-xs text-[#6D717A]">— cut off</span>
                        )}
                      </div>
                      <div className="mt-1 space-y-1.5 text-[15px] leading-relaxed text-[#DBDEE1]">
                        {(() => {
                          const blocks = splitCaptionBlocks(entry.text);
                          const highlightQuery = isFiltering ? trimmedSearch : '';
                          if (blocks.length === 0) {
                            return !entry.isFinal ? (
                              <span
                                aria-hidden="true"
                                className="inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                              />
                            ) : null;
                          }
                          return blocks.map((block, blockIdx) => {
                            const isLastBlock = blockIdx === blocks.length - 1;
                            if (block.type === 'code') {
                              const blockKey = `${entry.id}:${blockIdx}`;
                              const isBlockCopied = copiedCodeKey === blockKey;
                              return (
                                <div
                                  key={blockKey}
                                  data-testid={`caption-code-block-${entry.id}-${blockIdx}`}
                                  className="my-2 max-w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#0B0C0F]"
                                >
                                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.03] px-3 py-1.5 text-[11px]">
                                    <div className="flex min-w-0 items-center gap-2">
                                      <span className="truncate font-mono font-medium text-[#9EA6C8]">
                                        {block.language || 'code'}
                                      </span>
                                      {!block.isClosed && (
                                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] text-[#8B909A]">
                                          <span
                                            aria-hidden="true"
                                            className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#5865F2]"
                                          />
                                          <span>streaming</span>
                                        </span>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void handleCopyCodeBlock(blockKey, block.code);
                                      }}
                                      data-testid={`copy-code-block-${entry.id}-${blockIdx}`}
                                      aria-label={
                                        isBlockCopied ? 'Copied code block' : 'Copy code block'
                                      }
                                      className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 font-sans text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                                        isBlockCopied
                                          ? 'bg-[#182B20] text-[#57F287]'
                                          : 'text-[#8B909A] hover:bg-white/[0.08] hover:text-[#F2F3F5]'
                                      }`}
                                    >
                                      {isBlockCopied ? (
                                        <>
                                          <Check className="h-3 w-3" aria-hidden="true" />
                                          <span>Copied</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" aria-hidden="true" />
                                          <span>Copy</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                  <pre className="max-w-full overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-[#E3E7F0]">
                                    <code>
                                      {highlightQuery
                                        ? splitTextByHighlightQuery(block.code, highlightQuery).map(
                                            (seg, segIdx) =>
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
                                        : block.code}
                                      {isLastBlock && !entry.isFinal && (
                                        <span
                                          aria-hidden="true"
                                          className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                                        />
                                      )}
                                    </code>
                                  </pre>
                                </div>
                              );
                            }

                            return (
                              <div
                                key={`${entry.id}-text-${blockIdx}`}
                                className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                              >
                                {tokenizeInlineFormattingWithHighlight(
                                  block.text,
                                  highlightQuery
                                ).map((token, tokenIdx) => renderHighlightedSegments(token, tokenIdx))}
                                {isLastBlock && !entry.isFinal && (
                                  <span
                                    aria-hidden="true"
                                    className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                                  />
                                )}
                              </div>
                            );
                          });
                        })()}
                      </div>
                      {safeLinkPreview && (
                        <a
                          href={safeLinkPreview.finalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`caption-link-preview-${entry.id}`}
                          className={`group/link mt-2 block max-w-md overflow-hidden rounded-lg border border-white/[0.08] border-l-2 bg-[#16171C]/90 px-3 py-2 text-left transition-colors hover:border-white/[0.16] hover:bg-[#1C1E25] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${
                            safeLinkPreview.kind === 'youtube'
                              ? 'border-l-[#FF4E45]/80'
                              : 'border-l-[#5865F2]/80'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-[#949BA4]">
                            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                              {safeLinkPreview.kind === 'youtube' ? (
                                <span
                                  aria-hidden="true"
                                  className="inline-flex h-4 w-5 shrink-0 items-center justify-center rounded-[4px] bg-[#FF4E45]/90 text-white"
                                >
                                  <Play className="h-2.5 w-2.5 fill-current" />
                                </span>
                              ) : (
                                <Globe
                                  className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="truncate">
                                {safeLinkPreview.siteName || safeLinkPreview.domain}
                              </span>
                            </span>
                            <ExternalLink
                              className="h-3 w-3 shrink-0 text-[#6D717A] transition-colors group-hover/link:text-[#DBDEE1]"
                              aria-hidden="true"
                            />
                          </div>
                          <div className="mt-1 line-clamp-2 break-words text-[13px] font-semibold leading-snug text-[#F2F3F5] group-hover/link:text-white">
                            {splitTextByHighlightQuery(
                              safeLinkPreview.title,
                              isFiltering ? trimmedSearch : ''
                            ).map((seg, idx) =>
                              seg.matched ? (
                                <mark
                                  key={idx}
                                  className="rounded bg-[#5865F2]/40 px-0.5 text-white"
                                >
                                  {seg.text}
                                </mark>
                              ) : (
                                <span key={idx}>{seg.text}</span>
                              )
                            )}
                          </div>
                          {safeLinkPreview.description && (
                            <p className="mt-0.5 line-clamp-2 break-words text-xs leading-relaxed text-[#949BA4]">
                              {splitTextByHighlightQuery(
                                safeLinkPreview.description,
                                isFiltering ? trimmedSearch : ''
                              ).map((seg, idx) =>
                                seg.matched ? (
                                  <mark
                                    key={idx}
                                    className="rounded bg-[#5865F2]/40 px-0.5 text-white"
                                  >
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={idx}>{seg.text}</span>
                                )
                              )}
                            </p>
                          )}
                        </a>
                      )}
                      {(entry.imageThumbnail || entry.imageFullUrl) && (
                        <div className="mt-2">
                          <button
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: entry.imageFullUrl || entry.imageThumbnail!,
                                captionLabel: entry.text || 'Shared image',
                                speakerLabel,
                                timestampMs: entryTs,
                              })
                            }
                            data-testid={`caption-image-trigger-${entry.id}`}
                            aria-label={`Open full image: ${entry.text || 'Shared image'}`}
                            title="Click to zoom & inspect image"
                            className="group/thumb relative inline-flex cursor-zoom-in overflow-hidden rounded-lg border border-[#2B2D31] bg-[#0D0E10] transition-all hover:border-[#5865F2]/70 hover:shadow-[0_4px_16px_rgba(0,0,0,0.45)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                          >
                            <img
                              src={entry.imageThumbnail || entry.imageFullUrl}
                              alt={entry.text || 'Shared image thumbnail'}
                              onLoad={handleThumbnailLoad}
                              className="block h-16 w-auto max-w-[144px] object-cover transition-transform duration-150 group-hover/thumb:scale-[1.03]"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-1 bottom-1 inline-flex h-5 w-5 items-center justify-center rounded-md border border-white/15 bg-black/70 text-[#F2F3F5] opacity-0 backdrop-blur-xs transition-opacity duration-150 group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100"
                            >
                              <Maximize2 className="h-3 w-3" />
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div
                      data-caption-action-controls="true"
                      className={`mt-0.5 flex shrink-0 items-center gap-0.5 transition-opacity ${
                        isTurnInfoOpen ? 'pointer-events-auto opacity-100' : ''
                      }`}
                    >
                      {hasTurnInfoAction && entry.turnMetrics && !isConfirmingDelete && (
                        <TurnInfoPopover
                          captionId={entry.id}
                          metrics={entry.turnMetrics}
                          interrupted={Boolean(entry.interrupted)}
                          isOpen={isTurnInfoOpen}
                          isRevealed={isActionsRevealed}
                          onToggle={() =>
                            setOpenTurnInfoCaptionId((prev) =>
                              prev === entry.id ? null : entry.id
                            )
                          }
                          onClose={() =>
                            setOpenTurnInfoCaptionId((prev) =>
                              prev === entry.id ? null : prev
                            )
                          }
                        />
                      )}

                      {hasRecallAction && !isConfirmingDelete && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setCaptionActionState(dismissCaptionActions());
                            onRecallMoment?.(entry.id, displayedCaptions);
                          }}
                          data-testid={`recall-caption-${entry.id}`}
                          aria-label={`Recall this moment from ${speakerLabel}`}
                          title="Recall this moment in chat"
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                            isActionsRevealed
                              ? 'pointer-events-auto text-[#8B909A] opacity-100 hover:bg-[#232428] hover:text-[#C5CCFF]'
                              : 'pointer-events-none text-[#6D717A] opacity-0 hover:bg-[#232428] hover:text-[#C5CCFF] group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                          }`}
                        >
                          <CornerUpLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {hasPinAction && !isConfirmingDelete && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setCaptionActionState((prev) =>
                              cancelCaptionDeleteConfirm(prev, entry.id)
                            );
                            onTogglePinMessage?.(entry);
                          }}
                          disabled={isPinning}
                          data-testid={`pin-caption-${entry.id}`}
                          aria-pressed={isPinned}
                          aria-label={
                            isPinned
                              ? `Unpin message from ${speakerLabel}`
                              : `Pin message from ${speakerLabel}`
                          }
                          title={isPinned ? 'Unpin message' : 'Pin message'}
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] disabled:cursor-wait disabled:opacity-50 ${
                            isPinned
                              ? isActionsRevealed
                                ? 'pointer-events-auto bg-[#262014] text-[#F0B232] opacity-100 hover:bg-[#332917]'
                                : 'pointer-events-none text-[#F0B232] opacity-0 hover:bg-[#262014] group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                              : isActionsRevealed
                                ? 'pointer-events-auto text-[#8B909A] opacity-100 hover:bg-[#232428] hover:text-[#FCE4B3]'
                                : 'pointer-events-none text-[#6D717A] opacity-0 hover:bg-[#232428] hover:text-[#FCE4B3] group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                          }`}
                        >
                          {isPinning ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : isPinned ? (
                            <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}

                      {hasCopyAction && !isConfirmingDelete && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleCopyCaption(entry);
                          }}
                          data-testid={`copy-caption-${entry.id}`}
                          aria-label={
                            isCopied ? 'Copied caption' : `Copy caption from ${speakerLabel}`
                          }
                          title={isCopied ? 'Copied' : 'Copy caption'}
                          className={`flex h-6 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] transition-all focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                            isCopied
                              ? 'pointer-events-auto bg-[#182B20] text-[#57F287] opacity-100'
                              : isActionsRevealed
                                ? 'pointer-events-auto text-[#8B909A] opacity-100 hover:bg-[#232428] hover:text-[#F2F3F5]'
                                : 'pointer-events-none text-[#6D717A] opacity-0 hover:bg-[#232428] hover:text-[#F2F3F5] group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                          }`}
                        >
                          {isCopied ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}

                      {hasDeleteAction &&
                        (isConfirmingDelete ? (
                          <div
                            data-testid={`delete-confirm-group-${entry.id}`}
                            className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full border border-[#DA373C]/50 bg-[#2E1618]/95 p-0.5 opacity-100 shadow-xs"
                          >
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                handleConfirmDeleteCaption(entry.id);
                              }}
                              data-testid={`confirm-delete-caption-${entry.id}`}
                              aria-label={`Confirm delete caption from ${speakerLabel}`}
                              title="Click again to delete this caption line"
                              className="inline-flex h-5 items-center gap-1 rounded-full bg-[#DA373C] px-2 text-[11px] font-semibold text-white transition-colors hover:bg-[#C12F34] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white whitespace-nowrap"
                            >
                              <Trash2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span>Delete?</span>
                            </button>
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                setCaptionActionState((prev) =>
                                  cancelCaptionDeleteConfirm(prev, entry.id)
                                );
                              }}
                              data-testid={`cancel-delete-caption-${entry.id}`}
                              aria-label="Cancel delete"
                              title="Cancel delete"
                              className="flex h-5 w-5 items-center justify-center rounded-full text-[#C9A3A5] transition-colors hover:bg-white/[0.1] hover:text-white focus-visible:outline-2 focus-visible:outline-white"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRequestDeleteCaption(entry.id, {
                                shiftKey: event.shiftKey,
                                canInstantDelete: hasDeleteAction && entry.isFinal !== false,
                              });
                            }}
                            data-testid={`delete-caption-${entry.id}`}
                            aria-label={`Delete caption from ${speakerLabel}: ${entry.text.slice(0, 40)}`}
                            title="Delete message (hold Shift to skip confirm)"
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all hover:bg-[#2E1A1C] hover:text-[#F2797D] focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                              isActionsRevealed
                                ? 'pointer-events-auto text-[#8B909A] opacity-100'
                                : 'pointer-events-none text-[#6D717A] opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
                            }`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ))}
                    </div>
                  </div>
                </article>
                </Fragment>
              );
            })}
            {isTextChatSending && !isFiltering && !isViewingHistoricalJump && (() => {
              const liveTypingPersona = typingTarget
                ? (personasById.get(typingTarget.personaId) ?? null)
                : persona;
              const typingDisplayName = typingTarget?.name || personaName;
              const typingAvatarColor = typingTarget
                ? (liveTypingPersona?.avatarColor ?? typingTarget.color)
                : persona.avatarColor;
              const typingAvatarIcon = typingTarget
                ? (liveTypingPersona?.avatarIcon ?? null)
                : persona.avatarIcon;
              const typingAvatarImageUrl = typingTarget
                ? (liveTypingPersona?.avatarImageUrl ?? null)
                : persona.avatarImageUrl;
              const typingIsCameo = Boolean(typingTarget && typingTarget.personaId !== persona.id);
              const typingAccentColor = getReadablePersonaAccentColor(typingAvatarColor);
              return (
                <div
                  data-testid="text-dm-typing-indicator"
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-[#949BA4]"
                >
                  <PersonaAvatar
                    name={typingDisplayName}
                    avatarColor={typingAvatarColor}
                    avatarIcon={typingAvatarIcon}
                    avatarImageUrl={typingAvatarImageUrl}
                    size="xs"
                    showRing={false}
                  />
                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                    <span
                      style={{ backgroundColor: typingAccentColor }}
                      className="h-1.5 w-1.5 animate-bounce rounded-full [animation-delay:0ms]"
                    />
                    <span
                      style={{ backgroundColor: typingAccentColor }}
                      className="h-1.5 w-1.5 animate-bounce rounded-full [animation-delay:150ms]"
                    />
                    <span
                      style={{ backgroundColor: typingAccentColor }}
                      className="h-1.5 w-1.5 animate-bounce rounded-full [animation-delay:300ms]"
                    />
                  </span>
                  <span
                    style={{ color: typingAccentColor }}
                    className="font-medium"
                  >
                    {typingDisplayName}
                  </span>
                  {typingIsCameo && (
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] leading-none text-[#949BA4]">
                      Cameo
                    </span>
                  )}
                  <span>is typing...</span>
                </div>
              );
            })()}
            {status === 'idle' &&
              !isFiltering &&
              !showRemoteSearchResults &&
              !isViewingHistoricalJump &&
              !matchedTrailingDivider &&
              lastCallEndFooter && (
                <div
                  data-testid="last-call-end-footer"
                  title={lastCallEndFooter.tooltip}
                  className="mt-2 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 border-t border-white/[0.04] px-2 pt-2.5 pb-1 text-center text-[11px] leading-snug text-[#7E838F]"
                >
                  <span>
                    {lastCallEndFooter.timeLabel
                      ? `Last call ended ${lastCallEndFooter.timeLabel}`
                      : 'Last call ended'}
                  </span>
                  <span aria-hidden="true" className="text-white/20">
                    ·
                  </span>
                  <span
                    className={
                      lastCallEndFooter.isAbnormal ? 'text-[#DFC48E]/90' : 'text-[#949BA4]'
                    }
                  >
                    {lastCallEndFooter.detailLabel
                      ? `${lastCallEndFooter.reasonLabel} (${lastCallEndFooter.detailLabel})`
                      : lastCallEndFooter.reasonLabel}
                  </span>
                  {lastCallEndFooter.durationLabel && (
                    <>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <span className="font-mono tabular-nums text-[#8B909A]">
                        {lastCallEndFooter.durationLabel}
                      </span>
                    </>
                  )}
                </div>
              )}
          </div>
        )}
        </div>

        {isViewingHistoricalJump ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3">
            <div
              data-testid="historical-jump-banner"
              className="animate-stage-reveal pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2 rounded-full border border-[#5865F2]/50 bg-[#161926]/95 px-3.5 py-1.5 text-xs text-[#E5E8FF] shadow-[0_10px_28px_rgba(0,0,0,0.6)] backdrop-blur-md"
            >
              <span className="inline-flex items-center gap-1.5 text-[#C5CCFF]">
                <History className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span>
                  Viewing history from{' '}
                  <strong className="font-semibold text-white">
                    {formatJumpBannerDate(historicalJumpView!.anchorCreatedAt)}
                  </strong>
                </span>
              </span>
              <span aria-hidden="true" className="hidden text-white/20 sm:inline">
                ·
              </span>
              {!isDuplexLocked && onRecallMoment && (
                <button
                  type="button"
                  onClick={() =>
                    onRecallMoment(
                      historicalJumpView!.anchorMessageId,
                      historicalJumpView!.messages
                    )
                  }
                  data-testid="historical-jump-recall-button"
                  title="Recall this moment in chat"
                  className="inline-flex items-center gap-1 rounded-full border border-[#5865F2]/45 bg-[#5865F2]/18 px-2.5 py-1 text-[11px] font-semibold text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/30 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                >
                  <CornerUpLeft className="h-3 w-3" aria-hidden="true" />
                  <span>Recall</span>
                </button>
              )}
              <button
                type="button"
                onClick={jumpToLatest}
                data-testid="jump-back-to-present-button"
                className="inline-flex items-center gap-1 rounded-full bg-[#5865F2] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#4752C4] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
              >
                <ArrowDown className="h-3 w-3" aria-hidden="true" />
                <span>Jump back to present</span>
              </button>
            </div>
          </div>
        ) : (
          !followEnabled &&
          displayedCaptions.length > 0 &&
          !isFiltering &&
          !showRemoteSearchResults && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
              <button
                type="button"
                onClick={jumpToLatest}
                data-testid="latest-captions-button"
                className="animate-stage-reveal pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[#5865F2]/45 bg-elevated-2/95 px-3.5 py-1.5 text-xs font-medium text-[#F2F3F5] shadow-[0_8px_24px_rgba(0,0,0,0.5)] backdrop-blur-md transition-colors hover:bg-[#2A2F3A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
              >
                <ArrowDown className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                <span>Latest captions</span>
              </button>
            </div>
          )
        )}
      </div>

      <TranscriptImageLightbox
        image={lightboxImage}
        onClose={() => setLightboxImage(null)}
      />

      {/* Sleek Bottom Composer + Optional Idle Start / Switch Call Accessory */}
      {!hideComposer && (
        <div className="shrink-0 pt-2">
          {isBrowsingOtherDuringCall && confirmingSwitchCall ? (
            <div
              data-testid="composer-switch-confirm"
              className="vesper-frost-surface animate-stage-reveal flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[#23A55A]/45 bg-[#15221B]/95 px-3.5 py-2.5 shadow-[0_8px_28px_rgba(0,0,0,0.32)] backdrop-blur-md"
            >
              <div className="flex min-w-0 items-center gap-2 text-xs sm:text-sm">
                <PhoneForwarded className="h-4 w-4 shrink-0 text-[#57F287]" aria-hidden="true" />
                <span className="font-medium text-[#F2F3F5]">{switchPrompt.confirmMessage}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmingSwitchCall(false)}
                  className="inline-flex h-8 items-center justify-center rounded-full border border-hairline bg-white/[0.04] px-3 text-xs font-medium text-[#B5BAC1] transition-colors hover:bg-white/[0.09] hover:text-white whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="confirm-switch-call-button"
                  onClick={() => {
                    setConfirmingSwitchCall(false);
                    onConfirmSwitchCall?.();
                  }}
                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-[#23A55A] px-3.5 text-xs font-semibold text-white shadow-[0_4px_14px_rgba(35,165,90,0.3)] transition-colors hover:bg-[#1E8E4C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
                >
                  <PhoneForwarded className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Switch Call</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="relative">
              {isMentionPopupOpen && (
                <div
                  id={mentionListboxId}
                  role="listbox"
                  aria-label="Mention a persona"
                  data-testid="composer-mention-popup"
                  className="vesper-frost-surface animate-stage-reveal absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-2xl border border-hairline bg-elevated/95 shadow-[0_14px_36px_rgba(0,0,0,0.55)] backdrop-blur-md"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-1.5 text-[11px] text-[#8B909A]">
                    <span className="truncate font-medium text-[#B5BAC1]">
                      Mention a persona · up to 3 cameos
                    </span>
                    <span className="hidden shrink-0 font-mono text-[10px] text-[#6E737E] sm:inline">
                      ↑↓ · Tab/Enter · Esc
                    </span>
                  </div>
                  <div className="max-h-52 overflow-y-auto overscroll-contain p-1">
                    {mentionSuggestions.map((candidate, idx) => {
                      const isActive = idx === clampedMentionIndex;
                      const isRoomHost = candidate.id === persona.id;
                      return (
                        <button
                          key={candidate.id}
                          id={`${mentionListboxId}-opt-${candidate.id}`}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          data-testid={`composer-mention-option-${candidate.id}`}
                          onMouseDown={(event) => {
                            event.preventDefault();
                          }}
                          onMouseEnter={() => setMentionSelectedIndex(idx)}
                          onClick={() => handleSelectMention(candidate)}
                          className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors sm:py-1.5 ${
                            isActive
                              ? 'bg-[#5865F2]/22 text-white'
                              : 'text-[#DBDEE1] hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <PersonaAvatar
                              name={candidate.name}
                              avatarColor={candidate.avatarColor}
                              avatarIcon={candidate.avatarIcon}
                              avatarImageUrl={candidate.avatarImageUrl}
                              size="xs"
                              showRing={false}
                            />
                            <span className="truncate font-medium">{candidate.name}</span>
                          </span>
                          <span
                            className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-none ${
                              isRoomHost
                                ? 'border-white/10 bg-white/[0.04] text-[#8B909A]'
                                : 'border-[#5865F2]/30 bg-[#5865F2]/12 text-[#C5CCFF]'
                            }`}
                          >
                            {isRoomHost ? (isLiveCallMode ? 'In Call' : 'This DM') : 'Cameo'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="vesper-frost-surface flex flex-col rounded-2xl border border-hairline bg-elevated/90 p-2 shadow-[0_8px_28px_rgba(0,0,0,0.28)] backdrop-blur-md sm:px-3 sm:py-2">
              {slashHints.length > 0 && (
                <div
                  data-testid="composer-slash-hints"
                  className="mb-1.5 flex flex-wrap items-center gap-1.5 border-b border-hairline pb-1.5"
                >
                  {slashHints.map((hint) => (
                    <button
                      key={hint.command}
                      type="button"
                      onClick={() => {
                        if (hint.command === '/help') {
                          if (onSendText('/help')) {
                            setDraftText('');
                          }
                        } else {
                          setDraftText((curr) =>
                            curr.trimStart().toLowerCase().startsWith(`${hint.command} `)
                              ? curr
                              : hint.insertText
                          );
                        }
                        composerInputRef.current?.focus();
                      }}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#5865F2]/30 bg-[#5865F2]/10 px-2.5 py-0.5 text-[11px] text-[#B5BAC1] transition-colors hover:border-[#5865F2]/55 hover:bg-[#5865F2]/20 hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      <code className="shrink-0 font-mono text-[11px] font-semibold text-[#C5CCFF]">
                        {hint.usage}
                      </code>
                      <span className="truncate text-[#8B909A]">{hint.description}</span>
                    </button>
                  ))}
                </div>
              )}

              {canCompose && stagedRecall && (
                <div
                  data-testid="staged-recall-chip"
                  className="mb-2 flex flex-col gap-2 border-b border-hairline pb-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs">
                      <CornerUpLeft
                        className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]"
                        aria-hidden="true"
                      />
                      <span
                        className="min-w-0 truncate text-[#DBDEE1]"
                        title={
                          stagedRecall.preview
                            ? `Recalling ${stagedRecall.whenLabel} · "${stagedRecall.preview}"`
                            : `Recalling ${stagedRecall.whenLabel}`
                        }
                      >
                        Recalling{' '}
                        <strong className="font-medium text-white">
                          {stagedRecall.whenLabel}
                        </strong>
                        {stagedRecall.preview ? ` · "${stagedRecall.preview}"` : ''}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {stagedRecall.excerptLines.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setIsStagedRecallExpanded((prev) => !prev)}
                          aria-expanded={isStagedRecallExpanded}
                          data-testid="staged-recall-toggle-button"
                          title={
                            isStagedRecallExpanded
                              ? 'Hide exact lines to be injected'
                              : 'Preview exact lines that will be injected into context'
                          }
                          className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                            isStagedRecallExpanded
                              ? 'border-[#5865F2]/45 bg-[#5865F2]/18 text-[#E5E8FF]'
                              : 'border-white/[0.1] bg-white/[0.04] text-[#B5BAC1] hover:border-white/[0.2] hover:text-white'
                          }`}
                        >
                          <span>{formatRecallLineCount(stagedRecall.excerptLines.length)}</span>
                          <ChevronDown
                            className={`h-3 w-3 shrink-0 transition-transform duration-150 ${
                              isStagedRecallExpanded ? 'rotate-180' : ''
                            }`}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                      {onRemindStagedRecall && (
                        <button
                          type="button"
                          onClick={onRemindStagedRecall}
                          disabled={!canCompose || isTextChatSending}
                          data-testid="staged-recall-remind-button"
                          title={
                            isLiveCallMode
                              ? `Bring this moment straight to ${personaName} in the live call`
                              : `Send a quick "Remember this?" with this recalled moment to ${personaName}`
                          }
                          className="inline-flex h-6 max-w-[152px] items-center gap-1 rounded-full border border-[#5865F2]/45 bg-[#5865F2]/20 px-2.5 text-[11px] font-semibold text-[#E5E8FF] transition-colors hover:bg-[#5865F2]/35 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap"
                        >
                          <span className="truncate">Remind {personaName}</span>
                        </button>
                      )}
                      {onClearStagedRecall && (
                        <button
                          type="button"
                          onClick={onClearStagedRecall}
                          disabled={isTextChatSending}
                          data-testid="staged-recall-dismiss-button"
                          aria-label="Cancel recalled moment"
                          title="Cancel recalled moment"
                          className="flex h-6 w-6 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                  {isStagedRecallExpanded && stagedRecall.excerptLines.length > 0 && (
                    <RecalledExcerptCard
                      excerptLines={stagedRecall.excerptLines}
                      targetLineIndex={stagedRecall.targetLineIndex}
                      headerLabel={`Will inject into context · ${formatRecallLineCount(stagedRecall.excerptLines.length)}`}
                      personaName={personaName}
                      personaAccentColor={getReadablePersonaAccentColor(persona.avatarColor)}
                      onJumpToOriginal={
                        onJumpToMessage
                          ? () => {
                              void onJumpToMessage(persona.id, stagedRecall.messageId);
                            }
                          : undefined
                      }
                      className="w-full"
                      testId="staged-recall-preview-card"
                    />
                  )}
                </div>
              )}

              {(isTextDmMode || isLiveCallMode) && stagedImage && (
                <div
                  data-testid="staged-dm-image-chip"
                  className="mb-2 flex items-center gap-2 border-b border-hairline pb-2"
                >
                  <div className="inline-flex items-center gap-2 rounded-xl border border-[#5865F2]/35 bg-canvas/80 p-1.5 pr-2">
                    <img
                      src={stagedImage.thumbnailDataUrl}
                      alt="Staged image attachment"
                      className="h-10 w-10 rounded-lg border border-white/10 object-cover"
                    />
                    <div className="min-w-0 text-left">
                      <div className="text-xs font-medium text-[#F2F3F5]">Image attached</div>
                      <div className="font-mono text-[10px] text-[#8B909A]">
                        {stagedImage.width}×{stagedImage.height} JPEG · Press Enter to send
                      </div>
                    </div>
                    {onClearStagedImage && (
                      <button
                        type="button"
                        onClick={onClearStagedImage}
                        disabled={isTextChatSending}
                        aria-label="Remove attached image"
                        title="Remove attached image"
                        className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-40"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
                {isDuplexLocked ? (
                  <div
                    data-testid="duplex-voice-only-hint"
                    className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 px-2 text-xs text-[#8B909A]"
                  >
                    <Mic className="h-3.5 w-3.5 shrink-0 text-[#6E737E]" aria-hidden="true" />
                    <span className="truncate">
                      Duplex 1 is voice + live screen share only
                    </span>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSubmitText}
                    className="flex min-w-0 flex-1 items-end gap-1.5 sm:gap-2"
                  >
                    <input
                      ref={imageInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleImageFileChange}
                      aria-label={
                        isTextDmMode ? `Attach image for ${personaName}` : 'Upload image to call'
                      }
                      className="sr-only"
                    />
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      disabled={!canCompose || isTextChatSending}
                      aria-label="Send an image"
                      title={
                        isTextDmMode
                          ? 'Attach image (768px JPEG) or press Ctrl+V anywhere'
                          : 'Upload image (max 768px JPEG) or press Ctrl+V anywhere'
                      }
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#8B909A] transition-colors hover:bg-white/[0.07] hover:text-[#F2F3F5] disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                    >
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    </button>

                    <textarea
                      ref={composerInputRef}
                      rows={1}
                      value={draftText}
                      autoComplete="off"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-bwignore="true"
                      data-form-type="other"
                      role={allowMentionAutocomplete ? 'combobox' : undefined}
                      aria-autocomplete={allowMentionAutocomplete ? 'list' : undefined}
                      aria-expanded={allowMentionAutocomplete ? isMentionPopupOpen : undefined}
                      aria-controls={
                        allowMentionAutocomplete && isMentionPopupOpen
                          ? mentionListboxId
                          : undefined
                      }
                      aria-activedescendant={activeMentionOptionId}
                      onChange={(e) => {
                        setDraftText(e.target.value);
                        setDraftCaretIndex(e.target.selectionStart ?? e.target.value.length);
                      }}
                      onClick={(e) => {
                        const target = e.currentTarget;
                        setDraftCaretIndex(target.selectionStart ?? target.value.length);
                      }}
                      onSelect={(e) => {
                        const target = e.currentTarget;
                        setDraftCaretIndex(target.selectionStart ?? target.value.length);
                      }}
                      onKeyUp={(e) => {
                        if (
                          e.key === 'ArrowLeft' ||
                          e.key === 'ArrowRight' ||
                          e.key === 'ArrowUp' ||
                          e.key === 'ArrowDown' ||
                          e.key === 'Home' ||
                          e.key === 'End'
                        ) {
                          const target = e.currentTarget;
                          setDraftCaretIndex(target.selectionStart ?? target.value.length);
                        }
                      }}
                      onKeyDown={(e) => {
                        const isImeComposing =
                          e.nativeEvent.isComposing || e.keyCode === 229;

                        if (isMentionPopupOpen && !isImeComposing) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setMentionSelectedIndex(
                              (curr) => (curr + 1) % mentionSuggestions.length
                            );
                            return;
                          }
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setMentionSelectedIndex(
                              (curr) =>
                                (curr - 1 + mentionSuggestions.length) %
                                mentionSuggestions.length
                            );
                            return;
                          }
                          if (e.key === 'Tab' || e.key === 'Enter') {
                            e.preventDefault();
                            const chosen = mentionSuggestions[clampedMentionIndex];
                            if (chosen) {
                              handleSelectMention(chosen);
                            }
                            return;
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setDismissedMentionKey(activeMentionTriggerKey);
                            return;
                          }
                        }

                        if (
                          !isImeComposing &&
                          e.key === 'Tab' &&
                          slashHints.length > 0 &&
                          !draftText.trimStart().includes(' ')
                        ) {
                          e.preventDefault();
                          const next = slashHints[0].insertText;
                          setDraftText(next);
                          setDraftCaretIndex(next.length);
                          return;
                        }

                        if (
                          e.key === 'Enter' &&
                          !e.shiftKey &&
                          !isImeComposing
                        ) {
                          e.preventDefault();
                          handleSubmitText();
                        }
                      }}
                      disabled={!canCompose}
                      placeholder={
                        stagedRecall
                          ? `Reply about ${stagedRecall.whenLabel}, or click Remind ${personaName}...`
                          : effectiveComposerMode === 'live_call'
                            ? stagedImage
                              ? `Add a note for ${personaName} or press Enter to send...`
                              : 'Message, @mention a persona, paste a link, or Ctrl+V an image...'
                            : isTextDmMode
                              ? stagedImage
                                ? `Add a note for ${personaName} or press Enter to send...`
                                : `Message ${personaName}, @mention a persona, or Ctrl+V an image...`
                              : 'Connecting to voice channel...'
                      }
                      aria-label={
                        isTextDmMode
                          ? `Send text message to ${personaName}`
                          : 'Send text message to voice call'
                      }
                      data-testid="composer-textarea"
                      className="min-h-[32px] max-h-[120px] min-w-0 flex-1 resize-none overflow-y-hidden bg-transparent py-1.5 text-sm leading-5 text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:max-h-[160px]"
                    />

                    {canCompose && (
                      <button
                        type="submit"
                        disabled={!canSubmit}
                        data-testid="composer-send-button"
                        aria-label={isTextChatSending ? 'Sending message...' : 'Send message'}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#5865F2] text-white transition-colors hover:bg-[#4752C4] disabled:cursor-not-allowed disabled:bg-white/[0.06] disabled:text-[#6E737E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                      >
                        {isTextChatSending ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <SendHorizontal className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </form>
                )}

                {(composerAccessory || (isBrowsingOtherDuringCall && showComposerSwitchCall)) && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-t border-hairline pt-2 sm:flex-nowrap sm:justify-end sm:gap-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-2.5">
                    {composerAccessory}
                    {isBrowsingOtherDuringCall && showComposerSwitchCall && (
                      <button
                        type="button"
                        onClick={() => setConfirmingSwitchCall(true)}
                        data-testid="composer-switch-call-button"
                        className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-[#23A55A]/45 bg-[#182B20] px-3.5 text-xs font-semibold text-[#B8F5CC] transition-all hover:border-[#23A55A]/70 hover:bg-[#23A55A] hover:text-white active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap sm:text-sm"
                      >
                        <PhoneForwarded className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="max-w-[180px] truncate">{switchPrompt.buttonLabel}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
