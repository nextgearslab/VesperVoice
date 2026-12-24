import {
  Activity,
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  FileCode2,
  Globe,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  computeAnchoredPopoverPosition,
  deriveMidCallRefreshDisplay,
  diffMemoryInjectionPreviews,
  formatCompactWipeAge,
  formatLastWipeSummary,
  formatShortClockTime,
  formatShortClockTimeWithSeconds,
} from '../utils/callContextStatus';
import type {
  ActiveCallContextSnapshot,
  LiveCompressionStats,
  PreCallContextDetails,
  SessionContextEvent,
  SessionContextEventKind,
} from '../utils/callContextStatus';
import type { LiveVisionCadenceSec, VisionWatchSource } from '../utils/imageFrame';
import type { MemoryInjectionPreviewResult } from '../utils/memoryHelpers';
import type { TodayArcMidCallRefreshStatus } from '../utils/todayArc';

interface ContextPreviewPopoverProps {
  isOpen: boolean;
  anchorEl: HTMLElement | null;
  personaId: string;
  personaName: string;
  personaColor: string;
  /** Current live store preview (used off-call, and as Next Call diff baseline in-call). */
  preview: MemoryInjectionPreviewResult;
  /** Live pre-call time/gap, seeded chat, and full effective system prompt details. */
  preCallDetails?: PreCallContextDetails | null;
  /** True when the viewed persona is currently in an active voice call. */
  isInActiveCall?: boolean;
  callEngine?: 'live' | 'duplex' | null;
  /** Exact Start Call / manual Reconnect Living Memory snapshot for the active call. */
  sessionSnapshot?: ActiveCallContextSnapshot | null;
  /** Compact newest-first in-call session context event ring buffer (max 20 entries). */
  sessionEvents?: readonly SessionContextEvent[];
  /** Live 1 compression & rollover stats for the active call (null on Duplex 1 or off-call). */
  liveCompressionStats?: LiveCompressionStats | null;
  todayArcMidCallRefreshEnabled?: boolean;
  liveArcRefreshStatus?: TodayArcMidCallRefreshStatus | null;
  watchSource?: VisionWatchSource | null;
  visionCadenceSec?: LiveVisionCadenceSec | null;
  visionHistoryCount?: number;
  onClearTodayArc?: () => Promise<void>;
  onOpenLivingMemory: () => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN_PX = 12;
const ANCHOR_GAP_PX = 10;

function stripLeadingBullet(line: string): string {
  return line.replace(/^\s*-\s+/, '').trim();
}

function parseTodayArcDisplayLine(line: string): { timeLabel: string | null; text: string } {
  const cleaned = stripLeadingBullet(line);
  const match = /^\[([^\]]+)\]\s*(.*)$/.exec(cleaned);
  if (match) {
    return { timeLabel: match[1], text: match[2] };
  }
  return { timeLabel: null, text: cleaned };
}

function getSessionEventDotClass(kind: SessionContextEventKind): string {
  switch (kind) {
    case 'start_call':
    case 'mid_call_refresh_sent':
    case 'seamless_resume':
      return 'bg-[#57F287]';
    case 'compression_wipe':
    case 'mid_call_refresh_deferred':
    case 'mid_call_refresh_skipped':
    case 'mid_call_refresh_cancelled':
    case 'call_ended':
      return 'bg-[#F0B232]';
    case 'mid_call_refresh_queued':
    case 'fallback_reseed':
    case 'manual_reconnect':
    case 'mid_call_arc_checkpoint':
      return 'bg-[#9BA6FA]';
    default:
      return 'bg-[#8B909A]';
  }
}

/**
 * Lightweight anchored pre-call & in-call Living Memory quick-peek popover.
 * No `<dialog>`, no dim backdrop/overlay — opens cleanly below the Persona Top Header
 * (or above a bottom anchor), viewport-clamped and safe down to 360px mobile.
 */
export function ContextPreviewPopover({
  isOpen,
  anchorEl,
  personaId,
  personaName,
  personaColor,
  preview,
  preCallDetails = null,
  isInActiveCall = false,
  callEngine = null,
  sessionSnapshot = null,
  sessionEvents = [],
  liveCompressionStats = null,
  todayArcMidCallRefreshEnabled = false,
  liveArcRefreshStatus = null,
  watchSource = null,
  visionCadenceSec = null,
  visionHistoryCount = 0,
  onClearTodayArc,
  onOpenLivingMemory,
  onClose,
}: ContextPreviewPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number }>({
    top: VIEWPORT_MARGIN_PX,
    left: VIEWPORT_MARGIN_PX,
    maxHeight: 480,
  });
  const [confirmClearToday, setConfirmClearToday] = useState(false);
  const [clearingToday, setClearingToday] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [showNextCallDetails, setShowNextCallDetails] = useState(false);
  const [showLastRefreshLines, setShowLastRefreshLines] = useState(false);
  const [showSeededChat, setShowSeededChat] = useState(false);
  const [showFullSystemPrompt, setShowFullSystemPrompt] = useState(false);
  const [showSessionEventLog, setShowSessionEventLog] = useState(false);
  const [copiedSystemPrompt, setCopiedSystemPrompt] = useState(false);
  const [ageNowMs, setAgeNowMs] = useState<number>(() => Date.now());

  const showingActiveSession = Boolean(isInActiveCall && sessionSnapshot);
  const primaryPreview = showingActiveSession && sessionSnapshot ? sessionSnapshot.preview : preview;
  const activeEngine: 'live' | 'duplex' = showingActiveSession
    ? callEngine === 'duplex' || sessionSnapshot?.engine === 'duplex'
      ? 'duplex'
      : 'live'
    : preCallDetails?.engine ?? 'live';
  const isLive1Call = showingActiveSession && activeEngine === 'live';

  const activeTimeAnchorLine = showingActiveSession
    ? sessionSnapshot?.timeAnchorLine ?? ''
    : preCallDetails?.timeAnchorLine ?? '';
  const activeGapAnchorLine = showingActiveSession
    ? sessionSnapshot?.gapAnchorLine ?? ''
    : preCallDetails?.gapAnchorLine ?? '';
  const activeLastMessageAtMs = showingActiveSession
    ? sessionSnapshot?.lastMessageAtMs ?? null
    : preCallDetails?.lastMessageAtMs ?? null;
  const activeSeededLines = showingActiveSession
    ? sessionSnapshot?.seededLines ?? []
    : preCallDetails?.seededLines ?? [];
  const activeSeededTokens = showingActiveSession
    ? sessionSnapshot?.seededEstimatedTokens ?? 0
    : preCallDetails?.seededEstimatedTokens ?? 0;
  const activeSeedGapKind = showingActiveSession
    ? sessionSnapshot?.seedGapKind ?? 'none'
    : preCallDetails?.seedGapKind ?? 'none';
  const activeSystemPrompt = showingActiveSession
    ? sessionSnapshot?.effectiveSystemInstruction ?? ''
    : preCallDetails?.effectiveSystemInstruction ?? '';
  const activeSystemPromptTokens = showingActiveSession
    ? sessionSnapshot?.effectiveSystemPromptTokens ?? 0
    : preCallDetails?.effectiveSystemPromptTokens ?? 0;
  const activeHasCameoContinuity = showingActiveSession
    ? Boolean(sessionSnapshot?.hasCameoContinuity)
    : Boolean(preCallDetails?.hasCameoContinuity);
  const mayFetchDbCameoContinuity = !showingActiveSession && Boolean(preCallDetails?.mayFetchDbCameoContinuity);

  const personaLines = useMemo(
    () =>
      primaryPreview.personaText
        .split('\n')
        .map(stripLeadingBullet)
        .filter((line) => line.length > 0),
    [primaryPreview.personaText]
  );

  const globalLines = useMemo(
    () =>
      primaryPreview.globalText
        .split('\n')
        .map(stripLeadingBullet)
        .filter((line) => line.length > 0),
    [primaryPreview.globalText]
  );

  const parsedArcLines = useMemo(
    () => primaryPreview.todayArcLines.slice().reverse().map(parseTodayArcDisplayLine),
    [primaryPreview.todayArcLines]
  );

  const displayRecapLines = useMemo(
    () => primaryPreview.recapLines.map(stripLeadingBullet).filter((line) => line.length > 0),
    [primaryPreview.recapLines]
  );

  const liveDiff = useMemo(
    () =>
      showingActiveSession && sessionSnapshot
        ? diffMemoryInjectionPreviews(sessionSnapshot.preview, preview)
        : null,
    [preview, sessionSnapshot, showingActiveSession]
  );

  const liveParsedArcLines = useMemo(
    () => preview.todayArcLines.slice().reverse().map(parseTodayArcDisplayLine),
    [preview.todayArcLines]
  );

  const lastRefreshDisplay = useMemo(
    () =>
      showingActiveSession
        ? deriveMidCallRefreshDisplay({
            isLive1: isLive1Call,
            memoryEnabled: preview.memoryEnabled,
            todayArcEnabled: preview.todayArcEnabled,
            midCallRefreshEnabled: todayArcMidCallRefreshEnabled,
            refreshStatus: liveArcRefreshStatus,
            lastWipeAtMs: liveCompressionStats?.lastWipe?.atMs ?? null,
          })
        : null,
    [
      isLive1Call,
      liveArcRefreshStatus,
      liveCompressionStats?.lastWipe?.atMs,
      preview.memoryEnabled,
      preview.todayArcEnabled,
      showingActiveSession,
      todayArcMidCallRefreshEnabled,
    ]
  );

  const parsedLastRefreshLines = useMemo(
    () => (liveArcRefreshStatus?.refreshedLines ?? []).slice().reverse().map(parseTodayArcDisplayLine),
    [liveArcRefreshStatus?.refreshedLines]
  );

  const lastWipeSummary = useMemo(
    () => (isLive1Call ? formatLastWipeSummary(liveCompressionStats) : null),
    [isLive1Call, liveCompressionStats]
  );

  const reposition = useCallback(() => {
    const popEl = popoverRef.current;
    if (!popEl || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = popRect.width || Math.min(376, vw - VIEWPORT_MARGIN_PX * 2);
    const height = popRect.height || 340;

    const pos = computeAnchoredPopoverPosition({
      anchorRect: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: anchorRect.right,
      },
      popoverWidth: width,
      popoverHeight: height,
      viewportWidth: vw,
      viewportHeight: vh,
      margin: VIEWPORT_MARGIN_PX,
      gap: ANCHOR_GAP_PX,
    });

    setCoords({ top: pos.top, left: pos.left, maxHeight: pos.maxHeight });
  }, [anchorEl]);

  useEffect(() => {
    if (!isOpen) {
      setConfirmClearToday(false);
      setClearError(null);
      setShowNextCallDetails(false);
      setShowLastRefreshLines(false);
      setShowSeededChat(false);
      setShowFullSystemPrompt(false);
      setShowSessionEventLog(false);
      setCopiedSystemPrompt(false);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    }
  }, [isOpen, personaId]);

  useEffect(() => {
    if (!isOpen || !showingActiveSession) return;
    setAgeNowMs(Date.now());
    const timer = window.setInterval(() => {
      setAgeNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isOpen, showingActiveSession, sessionSnapshot?.capturedAtMs]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopySystemPrompt = useCallback(async () => {
    if (!activeSystemPrompt) return;
    try {
      await navigator.clipboard.writeText(activeSystemPrompt);
      setCopiedSystemPrompt(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedSystemPrompt(false);
      }, 1800);
    } catch {
      // Ignore clipboard write errors in restricted contexts
    }
  }, [activeSystemPrompt]);

  useEffect(() => {
    if (!confirmClearToday) return;
    const timer = window.setTimeout(() => {
      setConfirmClearToday(false);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [confirmClearToday]);

  useEffect(() => {
    const popEl = popoverRef.current;
    if (!popEl) return;

    const hasPopoverApi = typeof popEl.showPopover === 'function';
    if (isOpen) {
      if (hasPopoverApi) {
        try {
          if (!popEl.matches(':popover-open')) {
            popEl.showPopover();
          }
        } catch {
          // Safe fallback when top-layer API is unavailable
        }
      }
    } else if (hasPopoverApi) {
      try {
        if (popEl.matches(':popover-open')) {
          popEl.hidePopover();
        }
      } catch {
        // Ignore hide errors
      }
    }
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    reposition();
    const rafId = window.requestAnimationFrame(reposition);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isOpen,
    anchorEl,
    reposition,
    primaryPreview.todayArcBeatCount,
    primaryPreview.recapCount,
    primaryPreview.estimatedTokens,
    liveDiff?.hasChanges,
    showNextCallDetails,
    showLastRefreshLines,
    showSeededChat,
    showFullSystemPrompt,
    showSessionEventLog,
    sessionEvents.length,
    confirmClearToday,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const popEl = popoverRef.current;
    if (!popEl || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => reposition());
    observer.observe(popEl);
    return () => observer.disconnect();
  }, [isOpen, reposition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleResize = () => reposition();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[data-context-preview-trigger="true"]')
      ) {
        return;
      }
      onClose();
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handlePointerDown, true);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [isOpen, anchorEl, onClose, reposition]);

  const handleClearTodayClick = useCallback(async () => {
    if (!onClearTodayArc || clearingToday) return;
    if (!confirmClearToday) {
      setConfirmClearToday(true);
      setClearError(null);
      return;
    }
    setConfirmClearToday(false);
    setClearingToday(true);
    setClearError(null);
    try {
      await onClearTodayArc();
    } catch (err) {
      setClearError(err instanceof Error ? err.message : "Could not clear Today's Arc.");
    } finally {
      setClearingToday(false);
    }
  }, [clearingToday, confirmClearToday, onClearTodayArc]);

  if (!isOpen) return null;

  const arcEstTokens =
    primaryPreview.todayArcLines.length > 0
      ? Math.ceil(primaryPreview.todayArcLines.join('\n').length / 4)
      : 0;
  const hasInjectedContent = primaryPreview.memoryBlock.length > 0;
  const hasLiveTodayArcBeats = preview.todayArcBeatCount > 0;

  const renderClearTodayControl = (inCallMode: boolean) => {
    if (!onClearTodayArc || !hasLiveTodayArcBeats) return null;
    const idleLabel = inCallMode ? 'Clear live (next call)' : 'Clear Today';
    const confirmLabel = inCallMode ? 'Clear live?' : 'Clear Today?';
    const buttonTitle = inCallMode
      ? "Clears saved Today's Arc for next call — does not modify the already-pinned Start Call system instruction"
      : "Clear Today's Arc beats for this persona";

    return (
      <div className="flex items-center gap-1">
        {confirmClearToday ? (
          <>
            <button
              type="button"
              data-testid="context-preview-confirm-clear-today"
              disabled={clearingToday}
              title={buttonTitle}
              onClick={() => void handleClearTodayClick()}
              className="inline-flex h-5 items-center gap-1 rounded border border-[#DA373C]/60 bg-[#2E1A1C] px-1.5 text-[10px] font-semibold text-[#F8B4B7] transition-colors hover:bg-[#3B2023] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
            >
              {clearingToday ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
              )}
              <span>{confirmLabel}</span>
            </button>
            <button
              type="button"
              aria-label="Cancel clear Today's Arc"
              onClick={() => setConfirmClearToday(false)}
              className="flex h-5 w-5 items-center justify-center rounded border border-hairline bg-elevated text-[#949BA4] hover:text-white"
            >
              <X className="h-2.5 w-2.5" aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="context-preview-clear-today"
            disabled={clearingToday}
            title={buttonTitle}
            onClick={() => void handleClearTodayClick()}
            className="inline-flex h-5 items-center gap-1 rounded border border-hairline bg-elevated/90 px-1.5 text-[10px] font-medium text-[#B5BAC1] transition-colors hover:border-[#DA373C]/45 hover:bg-[#2E1A1C] hover:text-[#F8B4B7] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
            <span>{idleLabel}</span>
          </button>
        )}
      </div>
    );
  };

  const refreshToneClasses =
    lastRefreshDisplay?.tone === 'good'
      ? 'border-[#23A55A]/35 bg-[#23A55A]/15 text-[#7BF2A4]'
      : lastRefreshDisplay?.tone === 'indigo'
        ? 'border-[#5865F2]/40 bg-[#5865F2]/20 text-[#C5CCFF]'
        : lastRefreshDisplay?.tone === 'amber'
          ? 'border-[#F0B232]/40 bg-[#F0B232]/15 text-[#FCE4B3]'
          : 'border-hairline bg-elevated text-[#949BA4]';

  const startTimeLabel =
    showingActiveSession && sessionSnapshot
      ? formatShortClockTime(sessionSnapshot.capturedAtMs)
      : '';
  const startAgeLabel =
    showingActiveSession && sessionSnapshot
      ? formatCompactWipeAge(sessionSnapshot.capturedAtMs, ageNowMs)
      : null;
  const sessionReset = isLive1Call ? liveCompressionStats?.lastSessionReset ?? null : null;
  const sessionResetTimeLabel = sessionReset ? formatShortClockTime(sessionReset.atMs) : '';

  return (
    <div
      ref={popoverRef}
      popover="manual"
      role="region"
      aria-label={
        showingActiveSession
          ? `Active call Living Memory context for ${personaName}`
          : `Pre-call Living Memory context for ${personaName}`
      }
      data-testid="context-preview-popover"
      data-in-call={showingActiveSession ? 'true' : 'false'}
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        maxHeight: `${coords.maxHeight}px`,
        margin: 0,
      }}
      className="z-50 w-[min(376px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-2xl border border-[#2F323B] bg-[#181A1F]/98 text-[#F2F3F5] shadow-[0_18px_48px_rgba(0,0,0,0.58)] backdrop-blur-md"
    >
      {/* Sticky Header: Title + Total ~tok + memory flags */}
      <div className="sticky top-0 z-10 border-b border-hairline bg-[#181A1F]/98 px-3.5 py-2.5 backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: personaColor }}
            />
            <span className="truncate text-xs font-semibold text-[#F2F3F5]">
              {showingActiveSession ? 'Active Call Context' : 'Start Call Context'}
            </span>
            <span
              data-testid="context-preview-token-total"
              className="shrink-0 rounded-full border border-hairline bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#C5CCFF]"
            >
              {hasInjectedContent ? `~${primaryPreview.estimatedTokens} tok` : '0 tok'}
            </span>
            {showingActiveSession && callEngine && (
              <span className="shrink-0 rounded-full border border-hairline bg-canvas px-1.5 py-0.5 font-mono text-[9px] font-medium text-[#949BA4]">
                {callEngine === 'duplex' ? 'Duplex 1' : 'Live 1'}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close context preview"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#8B909A] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div
          data-testid="context-preview-flags"
          className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[10px] leading-tight text-[#80848E]"
        >
          <span className={primaryPreview.memoryEnabled ? 'text-[#7BF2A4]' : 'text-[#F0B232]'}>
            Persona {primaryPreview.memoryEnabled ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              primaryPreview.memoryEnabled && primaryPreview.includeGlobal
                ? 'text-[#7BF2A4]'
                : 'text-[#949BA4]'
            }
          >
            Global {primaryPreview.memoryEnabled && primaryPreview.includeGlobal ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              primaryPreview.memoryEnabled && primaryPreview.todayArcEnabled
                ? 'text-[#7BF2A4]'
                : 'text-[#949BA4]'
            }
          >
            Arc {primaryPreview.memoryEnabled && primaryPreview.todayArcEnabled ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              primaryPreview.memoryEnabled && primaryPreview.injectRecaps
                ? 'text-[#7BF2A4]'
                : 'text-[#949BA4]'
            }
          >
            Recaps {primaryPreview.memoryEnabled && primaryPreview.injectRecaps ? 'ON' : 'OFF'}
          </span>
        </div>
      </div>

      {/* Scrollable Injected Content */}
      <div className="space-y-3 px-3.5 py-3">
        {clearError && (
          <p
            role="alert"
            className="rounded-lg border border-[#DA373C]/50 bg-[#2A1719] px-2.5 py-1.5 text-[11px] text-[#F8D0D2]"
          >
            {clearError}
          </p>
        )}

        {/* Active-Call Truthful Session Status Card */}
        {showingActiveSession && sessionSnapshot && (
          <section
            aria-label="Session Context Status"
            data-testid="context-preview-session-status"
            className="space-y-2 rounded-xl border border-[#2F3340] bg-[#13151B] p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-[10px] font-semibold tracking-wider text-[#949BA4] uppercase">
                Session Context Status
              </span>
              {startTimeLabel && (
                <span
                  data-testid="context-preview-start-time"
                  className="font-mono text-[10px] tabular-nums text-[#8B909A]"
                >
                  {sessionSnapshot.source === 'manual_reconnect'
                    ? `Reconnect ${startTimeLabel}`
                    : `Start Call ${startTimeLabel}`}
                  {startAgeLabel ? ` · ${startAgeLabel} ago` : ''}
                </span>
              )}
            </div>

            <div className="space-y-1 text-[11px] leading-snug text-[#D1D4DA]">
              <p>
                {sessionSnapshot.source === 'manual_reconnect' ? (
                  <>
                    Loaded latest memory on manual reconnect
                    {sessionSnapshot.seededTranscriptLines > 0
                      ? ` · ${sessionSnapshot.seededTranscriptLines} seeded lines`
                      : ''}
                    .
                  </>
                ) : (
                  <>
                    Start Call snapshot pinned in system instruction
                    {sessionSnapshot.seededTranscriptLines > 0
                      ? ` · ${sessionSnapshot.seededTranscriptLines} seeded lines`
                      : ''}
                    .
                  </>
                )}
              </p>

              {/* Live 1 Compression Wipe & Rollover Re-seed Readout */}
              {isLive1Call ? (
                <>
                  <div
                    data-testid="context-preview-wipe-status"
                    className={`flex items-start gap-1.5 rounded-lg border px-2 py-1.5 font-mono text-[10px] leading-snug ${
                      lastWipeSummary
                        ? 'border-[#F0B232]/30 bg-[#221C11]/80 text-[#FCE4B3]'
                        : 'border-white/[0.05] bg-canvas/70 text-[#8B909A]'
                    }`}
                  >
                    {lastWipeSummary ? (
                      <AlertTriangle
                        className="mt-0.5 h-3 w-3 shrink-0 text-[#F0B232]"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock className="mt-0.5 h-3 w-3 shrink-0 text-[#6D717A]" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium tabular-nums">
                        {lastWipeSummary ?? 'No 14k→8k compression wipes yet'}
                      </p>
                      {lastWipeSummary && (
                        <p className="mt-0.5 font-sans text-[10px] text-[#C9C1AD]">
                          Older live turns/frames were trimmed; Start Call system instruction stays
                          pinned.
                        </p>
                      )}
                    </div>
                  </div>

                  {sessionReset && (
                    <div
                      data-testid="context-preview-session-reset"
                      className="flex items-start gap-1.5 rounded-lg border border-[#5865F2]/30 bg-[#181B2C]/80 px-2 py-1.5 font-mono text-[10px] leading-snug text-[#C5CCFF]"
                    >
                      <RefreshCw className="mt-0.5 h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        {sessionReset.kind === 'fallback_reseed' ? (
                          <span>
                            Rollover fallback re-seed at {sessionResetTimeLabel} (
                            {sessionReset.seededLines} lines · kept Start Call memory)
                          </span>
                        ) : (
                          <span>
                            Manual reconnect at {sessionResetTimeLabel} (loaded latest memory
                            {sessionReset.seededLines > 0
                              ? ` · ${sessionReset.seededLines} lines`
                              : ''}
                            )
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Mid-call refresh status (Live 1) */}
                  {lastRefreshDisplay && (
                    <div
                      data-testid="context-preview-midcall-refresh"
                      className="space-y-1 rounded-lg border border-white/[0.06] bg-canvas/75 px-2 py-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[10px] font-medium text-[#949BA4]">
                          Mid-call refresh
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none tabular-nums ${refreshToneClasses}`}
                        >
                          {lastRefreshDisplay.label}
                        </span>
                      </div>
                      {lastRefreshDisplay.detail && (
                        <p className="text-[10px] leading-snug text-[#8B909A]">
                          {lastRefreshDisplay.detail}
                        </p>
                      )}
                      {parsedLastRefreshLines.length > 0 && (
                        <div className="pt-0.5">
                          <button
                            type="button"
                            onClick={() => setShowLastRefreshLines((v) => !v)}
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-[#9BA6FA] hover:text-[#D8DCFF]"
                          >
                            {showLastRefreshLines ? (
                              <ChevronUp className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>
                              {showLastRefreshLines
                                ? 'Hide last refreshed beats'
                                : `View last refreshed beats (${parsedLastRefreshLines.length})`}
                            </span>
                          </button>
                          {showLastRefreshLines && (
                            <ul className="mt-1.5 space-y-1 border-t border-hairline/70 pt-1.5">
                              {parsedLastRefreshLines.map((beat, idx) => (
                                <li
                                  key={`refreshed-${idx}`}
                                  className="text-[10.5px] leading-relaxed text-[#D1D4DA]"
                                >
                                  {beat.timeLabel && (
                                    <span className="mr-1 font-mono text-[9.5px] tabular-nums text-[#9BA6FA]">
                                      [{beat.timeLabel}]
                                    </span>
                                  )}
                                  <span className="break-words">{beat.text}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p className="font-mono text-[10px] text-[#8B909A]">
                  Duplex 1 · Start Call snapshot only (no sliding compression or mid-call refresh).
                </p>
              )}

              {(watchSource !== null || visionHistoryCount > 0) && (
                <div
                  data-testid="context-preview-vision-note"
                  className="flex items-start gap-1.5 rounded-lg border border-white/[0.06] bg-canvas/75 px-2 py-1.5 font-mono text-[10px] leading-snug text-[#B5BAC1]"
                >
                  <Eye
                    className={`mt-0.5 h-3 w-3 shrink-0 ${
                      watchSource !== null ? 'text-[#57F287]' : 'text-[#8B909A]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    {watchSource !== null ? (
                      <>
                        {watchSource === 'camera' ? 'Camera' : 'Watch Screen'} active (
                        {isLive1Call
                          ? `1 frame / ${visionCadenceSec ?? 8}s`
                          : '1 FPS'}
                        )
                        {visionHistoryCount > 0
                          ? ` · ${visionHistoryCount} ${
                              visionHistoryCount === 1 ? 'frame' : 'frames'
                            } in Vision History`
                          : ''}
                      </>
                    ) : (
                      <>
                        Vision History: {visionHistoryCount}{' '}
                        {visionHistoryCount === 1 ? 'frame' : 'frames'} this session
                      </>
                    )}
                  </span>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Time & Elapsed-Gap Anchor Context (always visible, pre-call & in-call) */}
        {(activeTimeAnchorLine || activeGapAnchorLine || activeLastMessageAtMs !== null) && (
          <section
            aria-label="Time and Gap Context"
            data-testid="context-preview-time-gap"
            className="space-y-1.5 rounded-xl border border-hairline bg-[#13151B]/95 p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <Clock className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="text-[11px] font-semibold text-[#DBDEE1]">
                  Time &amp; Gap Context
                </span>
              </div>
              <span className="font-mono text-[9.5px] text-[#80848E]">
                {showingActiveSession
                  ? sessionSnapshot?.source === 'manual_reconnect'
                    ? 'Frozen at Reconnect'
                    : 'Frozen at Start Call'
                  : 'Injected at Start Call'}
              </span>
            </div>

            <div className="space-y-1 text-[10.5px] leading-relaxed">
              {activeTimeAnchorLine && (
                <p
                  data-testid="context-preview-time-line"
                  className="font-mono text-[10px] text-[#D1D4DA]"
                >
                  {activeTimeAnchorLine}
                </p>
              )}
              {activeGapAnchorLine ? (
                <p
                  data-testid="context-preview-gap-line"
                  className="rounded-lg border border-[#F0B232]/25 bg-[#221C11]/75 px-2 py-1 text-[10.5px] leading-snug text-[#FCE4B3]"
                >
                  {activeGapAnchorLine}
                </p>
              ) : (
                <p
                  data-testid="context-preview-gap-empty"
                  className="text-[10px] text-[#80848E]"
                >
                  {showingActiveSession && sessionSnapshot?.source === 'manual_reconnect' && isLive1Call
                    ? 'Manual reconnect — elapsed-gap note omitted.'
                    : activeLastMessageAtMs !== null
                      ? 'Recent chat (<15m) — no elapsed-gap note injected.'
                      : 'Fresh chat — no prior history.'}
                </p>
              )}
              {activeEngine === 'live' &&
                (activeSeedGapKind === 'short_gap' || activeSeedGapKind === 'stale_gap') && (
                  <p className="text-[10px] text-[#8B909A]">
                    {activeSeedGapKind === 'stale_gap'
                      ? 'Multi-day gap: seeded chat wrapped in [PAST CONVERSATION] + [End of past history] notes.'
                      : 'Gap ≥15m: seeded chat wrapped with [Past conversation] & [End of past history] boundaries.'}
                  </p>
                )}
            </div>
          </section>
        )}

        {/* Next Call Preview / Diff (rendered ONLY when live store diverged from Start Call snapshot) */}
        {showingActiveSession && liveDiff?.hasChanges && (
          <section
            aria-label="Next Call Preview Diff"
            data-testid="context-preview-next-call-diff"
            className="space-y-2 rounded-xl border border-[#5865F2]/35 bg-[#16192A]/85 p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold text-[#D8DCFF]">
                  Changed since Start Call
                </span>
                <span className="font-mono text-[10px] tabular-nums text-[#9BA6FA]">
                  Next call ~{preview.estimatedTokens}t
                </span>
              </div>
              {renderClearTodayControl(true)}
            </div>

            {liveDiff.summaryTags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {liveDiff.summaryTags.map((tag, idx) => (
                  <span
                    key={`diff-tag-${idx}`}
                    className="rounded-md border border-[#5865F2]/30 bg-[#232744] px-1.5 py-0.5 font-mono text-[9.5px] text-[#D8DCFF]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowNextCallDetails((v) => !v)}
              className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#9BA6FA] hover:text-[#D8DCFF]"
            >
              {showNextCallDetails ? (
                <ChevronUp className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              )}
              <span>
                {showNextCallDetails ? 'Hide next-call Today’s Arc' : 'Peek next-call live beats'}
              </span>
            </button>

            {showNextCallDetails && (
              <div className="rounded-lg border border-hairline bg-canvas/80 p-2">
                {liveParsedArcLines.length > 0 ? (
                  <ul className="space-y-1">
                    {liveParsedArcLines.map((beat, idx) => (
                      <li
                        key={`live-arc-${idx}`}
                        className="text-[10.5px] leading-relaxed text-[#E3E5E8]"
                      >
                        {beat.timeLabel && (
                          <span className="mr-1 font-mono text-[9.5px] tabular-nums text-[#F6C860]">
                            [{beat.timeLabel}]
                          </span>
                        )}
                        <span className="break-words">{beat.text}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[10.5px] text-[#8B909A]">
                    Live Today&apos;s Arc is empty for next call.
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        {!hasInjectedContent ? (
          <div
            data-testid="context-preview-empty"
            className="rounded-xl border border-dashed border-hairline bg-canvas/70 px-3.5 py-5 text-center"
          >
            <p className="text-xs font-medium text-[#DBDEE1]">
              {showingActiveSession
                ? 'Nothing injected at Start Call — clean slate'
                : 'Nothing injected — clean slate'}
            </p>
            <p className="mt-1 text-[11px] leading-snug text-[#80848E]">
              {!primaryPreview.memoryEnabled
                ? `Memory was off for ${personaName} (persona prompt & local clock only).`
                : 'No enabled memory layers had content.'}
            </p>
          </div>
        ) : (
          <>
            {/* 1. Today's Arc */}
            {parsedArcLines.length > 0 && (
              <section
                aria-label="Today's Arc"
                data-testid="context-preview-today-arc"
                className="space-y-1.5 rounded-xl border border-[#F0B232]/25 bg-[#1D1A13]/75 p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <Clock className="h-3 w-3 shrink-0 text-[#F0B232]" aria-hidden="true" />
                    <span className="text-[11px] font-semibold text-[#FCE4B3]">
                      {showingActiveSession ? "Today's Arc (Start Call)" : "Today's Arc"}
                    </span>
                    <span className="rounded-full bg-[#F0B232]/15 px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[#FCE4B3]">
                      {parsedArcLines.length} · ~{arcEstTokens}t
                    </span>
                  </div>

                  {/* Off-call: Clear Today. In-call when not already shown in Diff card: Clear live (next call). */}
                  {(!showingActiveSession || !liveDiff?.hasChanges) &&
                    renderClearTodayControl(showingActiveSession)}
                </div>

                <ul className="space-y-1.5">
                  {parsedArcLines.map((beat, idx) => (
                    <li
                      key={`${beat.timeLabel ?? 'arc'}-${idx}`}
                      className="text-[11px] leading-relaxed text-[#E3E5E8]"
                    >
                      {beat.timeLabel && (
                        <span className="mr-1.5 font-mono text-[10px] font-medium tabular-nums text-[#F6C860]">
                          [{beat.timeLabel}]
                        </span>
                      )}
                      <span className="break-words">{beat.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 2. Call Recaps (exact injectedSummaryIds subset only) */}
            {displayRecapLines.length > 0 && (
              <section
                aria-label="Call Recaps"
                data-testid="context-preview-recaps"
                className="space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Clock className="h-3 w-3 shrink-0 text-[#57F287]" aria-hidden="true" />
                    <span className="text-[11px] font-semibold text-[#DBDEE1]">Call Recaps</span>
                  </div>
                  <span className="font-mono text-[10px] tabular-nums text-[#80848E]">
                    {displayRecapLines.length}{' '}
                    {displayRecapLines.length === 1 ? 'recap' : 'recaps'} ·{' '}
                    {primaryPreview.recapWords}w
                  </span>
                </div>
                <ul className="space-y-1 rounded-xl border border-hairline bg-canvas/75 p-2.5">
                  {displayRecapLines.map((line, idx) => (
                    <li
                      key={`recap-${primaryPreview.injectedSummaryIds[idx] ?? idx}`}
                      className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[#D1D4DA]"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#57F287]/75"
                      />
                      <span className="min-w-0 flex-1 break-words">{line}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 3. Persona Memory */}
            {personaLines.length > 0 && (
              <section
                aria-label="Persona Memory"
                data-testid="context-preview-persona-memory"
                className="space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <User className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                    <span className="text-[11px] font-semibold text-[#DBDEE1]">Persona Memory</span>
                  </div>
                  <span className="font-mono text-[10px] tabular-nums text-[#80848E]">
                    {personaLines.length} · {primaryPreview.personaWords}w
                  </span>
                </div>
                <ul className="space-y-1 rounded-xl border border-hairline bg-canvas/75 p-2.5">
                  {personaLines.map((line, idx) => (
                    <li
                      key={`persona-${idx}`}
                      className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[#D1D4DA]"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#9BA6FA]/75"
                      />
                      <span className="min-w-0 flex-1 break-words">{line}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* 4. Global Memory / About You */}
            {globalLines.length > 0 && (
              <section
                aria-label="Global Memory and About You"
                data-testid="context-preview-global-memory"
                className="space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Globe className="h-3 w-3 shrink-0 text-[#57F287]" aria-hidden="true" />
                    <span className="text-[11px] font-semibold text-[#DBDEE1]">
                      Global Memory / About You
                    </span>
                  </div>
                  <span className="font-mono text-[10px] tabular-nums text-[#80848E]">
                    {globalLines.length} · {primaryPreview.globalWords}w
                  </span>
                </div>
                <ul className="space-y-1 rounded-xl border border-hairline bg-canvas/75 p-2.5">
                  {globalLines.map((line, idx) => (
                    <li
                      key={`global-${idx}`}
                      className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[#D1D4DA]"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#57F287]/75"
                      />
                      <span className="min-w-0 flex-1 break-words">{line}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {/* 5. Seeded Chat Tail (collapsed by default — pre-call & in-call) */}
        <section
          aria-label="Seeded chat tail"
          data-testid="context-preview-seeded-chat"
          className="overflow-hidden rounded-xl border border-hairline bg-[#13151B]/90"
        >
          <button
            type="button"
            aria-expanded={showSeededChat}
            data-testid="context-preview-seeded-chat-toggle"
            onClick={() => setShowSeededChat((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <MessageSquareText
                className="h-3 w-3 shrink-0 text-[#9BA6FA]"
                aria-hidden="true"
              />
              <span className="truncate text-[11px] font-semibold text-[#DBDEE1]">
                Seeded chat ({activeSeededLines.length}{' '}
                {activeSeededLines.length === 1 ? 'line' : 'lines'}
                {activeSeededTokens > 0 ? ` · ~${activeSeededTokens}t` : ''})
              </span>
            </div>
            {showSeededChat ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
            )}
          </button>

          {showSeededChat && (
            <div className="space-y-2 border-t border-hairline/80 px-2.5 py-2">
              {activeEngine === 'duplex' ? (
                <p className="text-[10.5px] leading-snug text-[#8B909A]">
                  Duplex 1 doesn&apos;t seed prior chat turns — Start Call sends the system prompt
                  and Living Memory only.
                </p>
              ) : activeSeededLines.length === 0 ? (
                <p className="text-[10.5px] leading-snug text-[#8B909A]">
                  {showingActiveSession
                    ? '0 lines seeded into this session (fresh start).'
                    : '0 prior spoken messages — next Start Call will begin fresh.'}
                </p>
              ) : (
                <>
                  <p className="text-[10px] leading-snug text-[#80848E]">
                    {showingActiveSession && sessionReset?.kind === 'fallback_reseed'
                      ? 'Server re-seeded these rolling transcript lines via sendClientContent (reconnect framing).'
                      : showingActiveSession && sessionSnapshot?.source === 'manual_reconnect'
                        ? 'Seeded on manual reconnect via sendClientContent (reconnect framing).'
                        : 'Sent silently via sendClientContent (turnComplete: false) with the 1-line memory framing header.'}
                  </p>
                  <ul
                    data-testid="context-preview-seeded-chat-list"
                    className="max-h-56 space-y-1.5 overflow-y-auto overscroll-contain pr-1"
                  >
                    {activeSeededLines.map((line, idx) => {
                      const timeLabel = line.createdAt
                        ? formatShortClockTime(Date.parse(line.createdAt))
                        : '';
                      return (
                        <li
                          key={`seeded-${idx}`}
                          className={`rounded-lg border px-2 py-1.5 text-[10.5px] leading-relaxed ${
                            line.isFramingNote
                              ? 'border-[#F0B232]/25 bg-[#221C11]/70 text-[#FCE4B3]'
                              : 'border-white/[0.05] bg-canvas/85 text-[#D1D4DA]'
                          }`}
                        >
                          <div className="mb-0.5 flex items-center justify-between gap-2 text-[9.5px]">
                            <span
                              className={`font-semibold ${
                                line.isFramingNote
                                  ? 'text-[#F6C860]'
                                  : line.role === 'user'
                                    ? 'text-[#9BA6FA]'
                                    : 'text-[#7BF2A4]'
                              }`}
                            >
                              {line.speaker}
                            </span>
                            {timeLabel && (
                              <span className="font-mono tabular-nums text-[#7E838F]">
                                {timeLabel}
                              </span>
                            )}
                          </div>
                          <p className="whitespace-pre-wrap break-words">{line.text}</p>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          )}
        </section>

        {/* 6. Full Effective System Prompt Peek (collapsed by default, sibling Copy button) */}
        {activeSystemPrompt && (
          <section
            aria-label="Full effective system prompt"
            data-testid="context-preview-full-prompt"
            className="overflow-hidden rounded-xl border border-hairline bg-[#13151B]/90"
          >
            <div className="flex items-center justify-between gap-1.5 px-2.5 py-2">
              <button
                type="button"
                aria-expanded={showFullSystemPrompt}
                data-testid="context-preview-full-prompt-toggle"
                onClick={() => setShowFullSystemPrompt((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
              >
                <FileCode2 className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="truncate text-[11px] font-semibold text-[#DBDEE1]">
                  Full system prompt (~{activeSystemPromptTokens}t)
                </span>
                {showFullSystemPrompt ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                data-testid="context-preview-copy-prompt"
                onClick={() => void handleCopySystemPrompt()}
                title="Copy full effective system prompt"
                className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
                  copiedSystemPrompt
                    ? 'border-[#23A55A]/45 bg-[#16291D] text-[#7BF2A4]'
                    : 'border-hairline bg-elevated text-[#B5BAC1] hover:border-[#5865F2]/50 hover:text-white'
                }`}
              >
                {copiedSystemPrompt ? (
                  <Check className="h-2.5 w-2.5" aria-hidden="true" />
                ) : (
                  <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                )}
                <span>{copiedSystemPrompt ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            {showFullSystemPrompt && (
              <div className="space-y-1.5 border-t border-hairline/80 px-2.5 py-2">
                <pre
                  data-testid="context-preview-full-prompt-text"
                  className="max-h-64 overflow-y-auto overscroll-contain rounded-lg border border-white/[0.06] bg-canvas/90 p-2.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap break-words text-[#D1D4DA]"
                >
                  {activeSystemPrompt}
                </pre>
                <p className="text-[9.5px] leading-snug text-[#7E838F]">
                  {mayFetchDbCameoContinuity
                    ? 'Cross-room cameo continuity (if any within 48h) is fetched at Start Call and appended automatically.'
                    : showingActiveSession && isLive1Call
                      ? `Exact prompt sent on the wire${
                          activeHasCameoContinuity ? ' (includes cameo continuity)' : ''
                        }. Server refreshes only the local clock line on connect & rollover.`
                      : 'Exact prompt sent as systemInstruction — never includes API keys, auth tokens, or resumption handles.'}
                </p>
              </div>
            )}
          </section>
        )}

        {/* 7. Compact In-Call (or retained post-drop) Session Context Event Log (collapsed by default, newest-first) */}
        {(showingActiveSession || sessionEvents.length > 0) && (
          <section
            aria-label="Session context events"
            data-testid="context-preview-session-events"
            className="overflow-hidden rounded-xl border border-hairline bg-[#13151B]/90"
          >
            <button
              type="button"
              aria-expanded={showSessionEventLog}
              data-testid="context-preview-session-events-toggle"
              onClick={() => setShowSessionEventLog((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2]"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <Activity className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span className="truncate text-[11px] font-semibold text-[#DBDEE1]">
                  Session events ({sessionEvents.length})
                </span>
              </div>
              {showSessionEventLog ? (
                <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8B909A]" aria-hidden="true" />
              )}
            </button>

            {showSessionEventLog && (
              <div className="space-y-2 border-t border-hairline/80 px-2.5 py-2">
                {sessionEvents.length === 0 ? (
                  <p className="text-[10.5px] text-[#80848E]">
                    Waiting for session connect event...
                  </p>
                ) : (
                  <ul
                    data-testid="context-preview-session-events-list"
                    className="max-h-52 space-y-1.5 overflow-y-auto overscroll-contain pr-1"
                  >
                    {sessionEvents.map((evt) => (
                      <li
                        key={evt.id}
                        className="flex items-start gap-2 rounded-lg border border-white/[0.05] bg-canvas/85 px-2 py-1.5 text-[10.5px] leading-snug"
                      >
                        <span
                          aria-hidden="true"
                          className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${getSessionEventDotClass(
                            evt.kind
                          )}`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-1.5">
                            <span className="font-medium text-[#E3E5E8]">{evt.label}</span>
                            <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-[#7E838F]">
                              {formatShortClockTimeWithSeconds(evt.atMs)}
                            </span>
                          </div>
                          {evt.detail && (
                            <p className="mt-0.5 text-[10px] leading-snug text-[#8B909A]">
                              {evt.detail}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <p
                  data-testid="context-preview-sliding-window-caveat"
                  className="text-[9.5px] leading-snug text-[#7E838F]"
                >
                  Per-line eviction inside Google&apos;s 14k→8k sliding window isn&apos;t exposed
                  by the Live API.
                </p>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Sticky Footer: Status hint + Open Living Memory Link */}
      <div className="sticky bottom-0 z-10 flex items-center justify-between gap-2 border-t border-hairline bg-[#181A1F]/98 px-3.5 py-2 backdrop-blur-md">
        <span className="min-w-0 text-[10px] leading-tight text-[#7E838F]">
          {showingActiveSession
            ? liveDiff?.hasChanges
              ? 'Pinned at Start Call · edits apply on Reconnect or next call'
              : 'Pinned at Start Call · matches next call'
            : 'Exact Living Memory sent at Start Call'}
        </span>
        <button
          type="button"
          data-testid="context-preview-open-living-memory"
          onClick={() => {
            onClose();
            onOpenLivingMemory();
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#9BA6FA] transition-colors hover:bg-[#5865F2]/15 hover:text-[#D8DCFF] focus-visible:outline-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
        >
          <Brain className="h-3 w-3" aria-hidden="true" />
          <span>Open Living Memory</span>
        </button>
      </div>
    </div>
  );
}
