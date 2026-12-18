import {
  ArrowDown,
  ArrowDownToLine,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  Eye,
  Globe,
  History,
  ImagePlus,
  Info,
  Loader2,
  Maximize2,
  Mic,
  Pause,
  Phone,
  PhoneForwarded,
  RotateCcw,
  Search,
  SendHorizontal,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  FocusEvent as ReactFocusEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import type { CallStatus } from '../hooks/useLiveVoiceCall';
import {
  computeDistanceFromBottom,
  computeHonestMessageCounts,
  formatCaptionTime,
  formatMessageCount,
  groupCaptionsWithDayDividers,
  isDividerEntry,
  resolveCaptionTimestamp,
  shouldPauseAutoScrollOnScroll,
  shouldResumeAutoScrollOnScroll,
  stripInlineFormatting,
  tokenizeInlineFormattingWithHighlight,
} from '../utils/captions';
import type { CaptionEntry, HighlightedInlineToken } from '../utils/captions';
import type { ContextWindowBoundaryResult } from '../utils/contextWindow';
import { resolveCallSwitchPrompt } from '../utils/persistentCall';
import type { Persona } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import type { ComposerChannelMode } from '../utils/textChat';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';
import { TranscriptImageLightbox } from './TranscriptImageLightbox';
import type { TranscriptLightboxImage } from './TranscriptImageLightbox';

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

interface LiveCaptionsProps {
  persona: Persona;
  captions: CaptionEntry[];
  totalMessageCount?: number;
  hasOlderMessages?: boolean;
  isLoadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => Promise<boolean> | void;
  status: CallStatus;
  voiceMode?: VoiceEngineMode;
  composerMode?: ComposerChannelMode;
  isTextChatSending?: boolean;
  stagedImage?: StagedTextChatImage | null;
  onClearStagedImage?: () => void;
  showComposerSwitchCall?: boolean;
  failedDraftRestore?: { personaId: string; text: string; seq: number } | null;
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
  contextBoundary?: ContextWindowBoundaryResult | null;
  onClearChat: () => void;
  onFullReset: () => void;
  onDeleteCaption: (captionId: string) => void;
  onSendText: (text: string) => boolean;
  onUploadImage: (file: File) => void;
}

export function LiveCaptions({
  persona,
  captions,
  totalMessageCount,
  hasOlderMessages,
  isLoadingOlderMessages = false,
  onLoadOlderMessages,
  status,
  voiceMode = 'live1',
  composerMode,
  isTextChatSending = false,
  stagedImage = null,
  onClearStagedImage,
  showComposerSwitchCall = true,
  failedDraftRestore = null,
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
  contextBoundary = null,
  onClearChat,
  onFullReset,
  onDeleteCaption,
  onSendText,
  onUploadImage,
}: LiveCaptionsProps) {
  const personaName = persona.name;
  const isDuplex = voiceMode === 'duplex1';
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const contentWrapperRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const resetMenuContainerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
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
  const [draftText, setDraftText] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedCaptionId, setCopiedCaptionId] = useState<string | null>(null);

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
  const hasTranscript = captions.length > 0;
  const canResetAny = hasTranscript || hasPersonaMemory;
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
  const isDuplexLocked = effectiveComposerMode === 'duplex_locked';
  const canCompose =
    effectiveComposerMode === 'live_call' || effectiveComposerMode === 'text_dm';
  const canSubmit =
    canCompose &&
    !isTextChatSending &&
    (draftText.trim().length > 0 || (isTextDmMode && Boolean(stagedImage)));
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

  const filteredCaptions = useMemo(() => {
    if (!isFiltering) return captions;
    const needle = trimmedSearch.toLowerCase();
    return captions.filter(
      (entry) =>
        !isDividerEntry(entry) &&
        (entry.text.toLowerCase().includes(needle) ||
          stripInlineFormatting(entry.text).toLowerCase().includes(needle))
    );
  }, [captions, isFiltering, trimmedSearch]);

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
        if (!followEnabledRef.current || isFilteringRef.current) return;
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
    pendingPrependAnchorRef.current = null;
    // When switching personas, snap cleanly to the latest captions if Follow wasn't manually disabled
    if (pauseReasonRef.current !== 'manual_off') {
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
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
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

  // Auto-focus composer input when an image is staged for off-call DM so Enter sends immediately
  const prevStagedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const nextUrl = stagedImage?.thumbnailDataUrl ?? null;
    if (nextUrl && nextUrl !== prevStagedUrlRef.current && isTextDmMode) {
      composerInputRef.current?.focus();
    }
    prevStagedUrlRef.current = nextUrl;
  }, [isTextDmMode, stagedImage?.thumbnailDataUrl]);

  // Restore failed off-call DM text draft if the user hasn't typed a replacement yet
  useEffect(() => {
    if (!failedDraftRestore || failedDraftRestore.personaId !== persona.id) return;
    setDraftText((curr) => (curr.trim().length > 0 ? curr : failedDraftRestore.text));
  }, [failedDraftRestore, persona.id]);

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

  // Continuously follow new turns, streaming deltas, typing indicator, and call dividers when Follow is ON
  useEffect(() => {
    if (!followEnabled || isFiltering) return;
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
  }, [captions, isTextChatSending, followEnabled, isFiltering, scheduleScrollToBottom]);

  // ResizeObserver on scroll container + transcript content wrapper so VoiceStage / Vision /
  // Telemetry / image thumbnail layout shifts never break bottom lock
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const scrollEl = scrollContainerRef.current;
    const contentEl = contentWrapperRef.current;
    if (!scrollEl && !contentEl) return;

    const observer = new ResizeObserver(() => {
      if (followEnabledRef.current && !isFilteringRef.current) {
        scheduleScrollToBottom('auto');
      }
    });
    if (scrollEl) observer.observe(scrollEl);
    if (contentEl) observer.observe(contentEl);

    return () => {
      observer.disconnect();
    };
  }, [hasTranscript, isFiltering, scheduleScrollToBottom]);

  const handleThumbnailLoad = useCallback(() => {
    if (followEnabledRef.current && !isFilteringRef.current) {
      scheduleScrollToBottom('auto');
    }
  }, [scheduleScrollToBottom]);

  const jumpToLatest = useCallback(() => {
    followEnabledRef.current = true;
    pauseReasonRef.current = 'none';
    setFollowEnabled(true);
    setPauseReason('none');
    scrollToBottomNow('smooth');
  }, [scrollToBottomNow]);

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

  const handleSubmitText = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (onSendText(draftText)) {
      setDraftText('');
    }
  };

  const handleImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canCompose || isTextChatSending) return;
    onUploadImage(file);
  };

  return (
    <section
      aria-label="Live captions"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {(hasTranscript || hasPersonaMemory || visionFrameCount > 0) && (
        <div className="flex min-h-[40px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-1 pb-2 sm:px-2">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-[#8B909A]">
            <span className="whitespace-nowrap">Transcript</span>
            {spokenCount > 0 ? (
              <>
                <span aria-hidden="true" className="text-white/15">
                  ·
                </span>
                <span
                  data-testid="transcript-line-count"
                  className="font-mono tabular-nums text-[#6E737E] whitespace-nowrap"
                >
                  {hasOlderToLoad && totalSpokenCount > spokenCount
                    ? `${formatMessageCount(spokenCount)} of ${formatMessageCount(totalSpokenCount)} lines`
                    : `${formatMessageCount(spokenCount)} ${spokenCount === 1 ? 'line' : 'lines'}`}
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
                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0 ${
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
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-white/[0.03] px-2 text-xs font-medium text-[#B5BAC1] transition-colors hover:border-[#5865F2]/40 hover:bg-[#5865F2]/15 hover:text-[#D8DCFF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap shrink-0"
              >
                <Eye className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span>Vision</span>
                <span className="font-mono text-[11px] tabular-nums text-[#8B909A]">
                  ({visionFrameCount})
                </span>
              </button>
            )}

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
        {captions.length === 0 ? (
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
          <div ref={contentWrapperRef} className="space-y-4">
            {hasOlderToLoad && onLoadOlderMessages && !isFiltering && (
              <div className="flex justify-center pt-0.5 pb-1">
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
              const showContextBoundaryBefore =
                !isFiltering &&
                contextBoundary !== null &&
                contextBoundary.beforeCaptionId === entry.id;
              return (
                <Fragment key={entry.id}>
                  {showContextBoundaryBefore && (
                    <ContextWindowBoundaryDivider boundary={contextBoundary} />
                  )}
                  <article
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
                        {tokenizeInlineFormattingWithHighlight(
                          entry.text,
                          isFiltering ? trimmedSearch : ''
                        ).map((token, tokenIdx) => renderHighlightedSegments(token, tokenIdx))}
                        {!entry.isFinal && (
                          <span
                            aria-hidden="true"
                            className="ml-1 inline-block h-3.5 w-1.5 align-middle bg-[#5865F2]/80"
                          />
                        )}
                      </p>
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
                </Fragment>
              );
            })}
            {isTextChatSending && !isFiltering && (
              <div
                data-testid="text-dm-typing-indicator"
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-[#949BA4]"
              >
                <PersonaAvatar
                  name={persona.name}
                  avatarColor={persona.avatarColor}
                  avatarIcon={persona.avatarIcon}
                  avatarImageUrl={persona.avatarImageUrl}
                  size="xs"
                  showRing={false}
                />
                <span className="inline-flex items-center gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9BA6FA] [animation-delay:0ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9BA6FA] [animation-delay:150ms]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#9BA6FA] [animation-delay:300ms]" />
                </span>
                <span className="font-medium text-[#B5BAC1]">{personaName}</span>
                <span>is typing...</span>
              </div>
            )}
          </div>
        )}
        </div>

        {!followEnabled && captions.length > 0 && !isFiltering && (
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
            <div className="vesper-frost-surface flex flex-col rounded-2xl border border-hairline bg-elevated/90 p-2 shadow-[0_8px_28px_rgba(0,0,0,0.28)] backdrop-blur-md sm:px-3 sm:py-2">
              {isTextDmMode && stagedImage && (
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
                    className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2"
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

                    <input
                      ref={composerInputRef}
                      type="text"
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      disabled={!canCompose}
                      placeholder={
                        effectiveComposerMode === 'live_call'
                          ? 'Message, paste a link, or Ctrl+V an image...'
                          : isTextDmMode
                            ? stagedImage
                              ? `Add a note for ${personaName} or press Enter to send...`
                              : `Message ${personaName} or Ctrl+V an image...`
                            : 'Connecting to voice channel...'
                      }
                      aria-label={
                        isTextDmMode
                          ? `Send text message to ${personaName}`
                          : 'Send text message to voice call'
                      }
                      className="min-w-0 flex-1 bg-transparent text-sm text-[#F2F3F5] placeholder-[#6E737E] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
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
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline pt-2 sm:justify-end sm:border-t-0 sm:border-l sm:pt-0 sm:pl-2.5">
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
          )}
        </div>
      )}
    </section>
  );
}
