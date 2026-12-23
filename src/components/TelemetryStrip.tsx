import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Globe,
  Info,
  KeyRound,
  Lock,
  Monitor,
  Radio,
  RefreshCw,
  Video,
  Zap,
} from 'lucide-react';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent as ReactFocusEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { LiveModelId } from '../constants/defaultPrompt';
import { DUPLEX_MODEL_ID } from '../duplex/duplexClient';
import type { VisionWatchSource } from '../utils/imageFrame';
import { formatThinkingLevelBadge } from '../utils/personaStorage';
import type { PersonaThinkingLevel } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  deriveMidCallRefreshDisplay,
  formatCompactWipeAge,
  formatLastWipeSummary,
  formatShortClockTime,
} from '../utils/callContextStatus';
import type { LiveCompressionStats } from '../utils/callContextStatus';
import type { TodayArcMidCallRefreshStatus } from '../utils/todayArc';
import {
  formatContextGaugeLabel,
  formatLatencyMs,
  formatTelemetryVisionLabel,
  getContextUsagePercent,
  getTelemetryVisionTooltip,
  isContextNearCompression,
  TELEMETRY_TOOLTIPS,
} from '../utils/telemetry';

interface TelemetryStripProps {
  voiceMode?: VoiceEngineMode;
  liveModel: LiveModelId;
  thinkingLevel?: PersonaThinkingLevel | null;
  sessionThoughtsTokens?: number;
  showHighThinkingVisionWarning?: boolean;
  tokenCount: number | null;
  recentlyCompressed: boolean;
  compressionStats?: LiveCompressionStats | null;
  todayArcMidCallRefreshEnabled?: boolean;
  liveArcRefreshStatus?: TodayArcMidCallRefreshStatus | null;
  hasResumptionHandle: boolean;
  goAwaySecondsLeft: number | null;
  lastResponseLatencyMs: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
  hasCustomApiKey: boolean;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  isWakeLockActive: boolean;
  isWatchingScreen: boolean;
  watchSource?: VisionWatchSource | null;
  watchNextFrameSeconds: number | null;
  visionCadenceSec?: number | null;
  alwaysShowTelemetry?: boolean;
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

interface TelemetryInfoTipProps {
  label: string;
  text: string;
  testId?: string;
}

/**
 * Plain-English (i) toggletip supporting hover/focus on desktop and tap on mobile PWA.
 * Uses native top-layer `popover="auto"` with safely wrapped show/hide calls and
 * viewport-clamped fixed positioning so tooltips never clip on narrow mobile screens.
 */
function TelemetryInfoTip({ label, text, testId }: TelemetryInfoTipProps) {
  const tipId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pinnedRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 12,
    left: 12,
    width: 248,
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
    const maxWidth = Math.min(264, Math.max(180, viewportW - margin * 2));
    const rect = trigger.getBoundingClientRect();

    const measuredHeight = popoverRef.current?.offsetHeight || 68;
    const measuredWidth = popoverRef.current?.offsetWidth || maxWidth;
    const tipWidth = Math.min(maxWidth, Math.max(160, measuredWidth));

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
      if (pin) {
        pinnedRef.current = true;
      }
      const pop = popoverRef.current;
      updatePosition();
      if (supportsNativePopover(pop)) {
        const shown = safeShowPopover(pop);
        if (shown) {
          setIsOpen(true);
          window.requestAnimationFrame(() => {
            updatePosition();
          });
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

  // Sync aria-expanded from native popover `toggle` event (covers light-dismiss, Esc, and sibling opens)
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
    return () => {
      pop.removeEventListener('toggle', handleToggle);
    };
  }, [clearCloseTimer, updatePosition]);

  // Reposition on viewport scroll/resize while open, and support outside-click/Esc fallback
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

  // Clean up timer and safely close popover on unmount
  useEffect(() => {
    const pop = popoverRef.current;
    return () => {
      clearCloseTimer();
      safeHidePopover(pop);
    };
  }, [clearCloseTimer]);

  const handleTriggerPointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'touch') return;
      openTip(false);
    },
    [openTip]
  );

  const handleTriggerPointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'touch') return;
      scheduleHoverClose();
    },
    [scheduleHoverClose]
  );

  const handleTriggerClick = useCallback(() => {
    const pop = popoverRef.current;
    const currentlyOpen = supportsNativePopover(pop) ? isPopoverCurrentlyOpen(pop) : isOpen;
    if (currentlyOpen && pinnedRef.current) {
      closeTip();
    } else {
      openTip(true);
    }
  }, [closeTip, isOpen, openTip]);

  const handleTriggerFocus = useCallback(
    (event: ReactFocusEvent<HTMLButtonElement>) => {
      if (event.currentTarget.matches(':focus-visible')) {
        openTip(false);
      }
    },
    [openTip]
  );

  const handleTriggerBlur = useCallback(() => {
    scheduleHoverClose();
  }, [scheduleHoverClose]);

  const popoverAttrs = { popover: 'auto' } as Record<string, string>;

  return (
    <span className="inline-flex shrink-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleTriggerClick}
        onPointerEnter={handleTriggerPointerEnter}
        onPointerLeave={handleTriggerPointerLeave}
        onFocus={handleTriggerFocus}
        onBlur={handleTriggerBlur}
        aria-label={`About ${label}`}
        aria-expanded={isOpen}
        aria-controls={tipId}
        data-testid={testId}
        className={`inline-flex h-4 w-4 items-center justify-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
          isOpen
            ? 'bg-white/[0.12] text-[#F2F3F5]'
            : 'text-[#6D717A] hover:bg-white/[0.08] hover:text-[#DBDEE1]'
        }`}
      >
        <Info className="h-3 w-3" aria-hidden="true" />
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
        className={`telemetry-tooltip-popover overflow-x-hidden rounded-xl border border-white/[0.12] bg-[#16181F]/98 px-3 py-2 text-left font-sans text-[11px] leading-relaxed font-normal tracking-normal whitespace-normal break-words not-italic text-[#DBDEE1] shadow-2xl backdrop-blur-md ${
          isOpen ? 'block' : 'hidden'
        }`}
      >
        <div className="mb-0.5 text-[10px] font-semibold tracking-wide whitespace-normal break-words text-[#F2F3F5] uppercase">
          {label}
        </div>
        <p className="whitespace-normal break-words text-[#B5BAC1]">{text}</p>
      </div>
    </span>
  );
}

export const TelemetryStrip = memo(function TelemetryStrip({
  voiceMode = 'live1',
  liveModel,
  thinkingLevel = null,
  sessionThoughtsTokens = 0,
  showHighThinkingVisionWarning = false,
  tokenCount,
  recentlyCompressed,
  compressionStats = null,
  todayArcMidCallRefreshEnabled = false,
  liveArcRefreshStatus = null,
  hasResumptionHandle,
  goAwaySecondsLeft,
  lastResponseLatencyMs,
  lastServerPacketAgoSec,
  lastServerPacketTone,
  hasCustomApiKey,
  googleSearchEnabled,
  pushToTalkEnabled,
  isWakeLockActive,
  isWatchingScreen,
  watchSource = null,
  watchNextFrameSeconds,
  visionCadenceSec = null,
  alwaysShowTelemetry = false,
}: TelemetryStripProps) {
  const [expanded, setExpanded] = useState(alwaysShowTelemetry);
  const [wipeAgeTickMs, setWipeAgeTickMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setExpanded(alwaysShowTelemetry);
  }, [alwaysShowTelemetry]);

  const lastWipeAtMs = compressionStats?.lastWipe?.atMs ?? null;
  const lastResetAtMs = compressionStats?.lastSessionReset?.atMs ?? null;

  // Lightweight 30s relative-age tick strictly when a wipe or reset exists (zero 20Hz re-renders)
  useEffect(() => {
    if (lastWipeAtMs === null && lastResetAtMs === null) return;
    setWipeAgeTickMs(Date.now());
    const timer = window.setInterval(() => {
      setWipeAgeTickMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [lastResetAtMs, lastWipeAtMs]);

  const isDuplex = voiceMode === 'duplex1';
  const lastWipeSummary = isDuplex ? null : formatLastWipeSummary(compressionStats);
  const lastWipeAge =
    !isDuplex && lastWipeAtMs !== null
      ? formatCompactWipeAge(lastWipeAtMs, wipeAgeTickMs)
      : null;
  const lastResetAge =
    !isDuplex && lastResetAtMs !== null
      ? formatCompactWipeAge(lastResetAtMs, wipeAgeTickMs)
      : null;
  const showResetOverWipe = Boolean(
    !isDuplex &&
      lastResetAtMs !== null &&
      (lastWipeAtMs === null || lastResetAtMs > lastWipeAtMs)
  );
  const showArcRefreshInContextCard = Boolean(
    !isDuplex &&
      (todayArcMidCallRefreshEnabled ||
        (liveArcRefreshStatus && liveArcRefreshStatus.status !== 'idle') ||
        Boolean(liveArcRefreshStatus?.refreshedAtMs))
  );
  const arcRefreshDisplay = showArcRefreshInContextCard
    ? deriveMidCallRefreshDisplay({
        isLive1: true,
        memoryEnabled: true,
        todayArcEnabled: true,
        midCallRefreshEnabled: todayArcMidCallRefreshEnabled,
        refreshStatus: liveArcRefreshStatus,
        lastWipeAtMs,
      })
    : null;
  const thinkingBadge = isDuplex ? null : formatThinkingLevelBadge(thinkingLevel);
  const usagePercent = getContextUsagePercent(tokenCount);
  const nearCompression = isContextNearCompression(tokenCount);
  const contextLabel = formatContextGaugeLabel(tokenCount);
  const latencyLabel = formatLatencyMs(lastResponseLatencyMs);

  const packetToneClass =
    lastServerPacketTone === 'amber'
      ? 'font-medium text-[#F0B232]'
      : lastServerPacketTone === 'normal'
        ? 'text-[#DBDEE1]'
        : 'text-[#8B909A]';

  // Signal health indicator for compact Discord-style Signal Pill
  const isAmberSignal =
    lastServerPacketTone === 'amber' ||
    goAwaySecondsLeft !== null ||
    (lastResponseLatencyMs !== null && lastResponseLatencyMs >= 2000);
  const activeBars = isAmberSignal ? 2 : 3;
  const barColor = isAmberSignal ? 'bg-[#F0B232]' : 'bg-[#23A55A]';
  const hasActiveVision = isWatchingScreen || watchSource === 'camera';

  const visionBadge = formatTelemetryVisionLabel({
    isDuplex,
    isWatchingScreen,
    watchSource,
    watchNextFrameSeconds,
    visionCadenceSec,
  });

  const visionBadgeTestId = visionBadge
    ? isDuplex
      ? visionBadge.kind === 'camera'
        ? 'duplex-camera-share-badge'
        : 'duplex-screen-share-badge'
      : visionBadge.kind === 'camera'
        ? 'camera-watch-countdown'
        : 'watch-countdown'
    : undefined;

  const sessionTooltipKey =
    goAwaySecondsLeft !== null
      ? 'rollover'
      : hasResumptionHandle
        ? 'resume_ready'
        : 'resume_pending';

  return (
    <div className="space-y-1.5" data-testid="telemetry-container" data-voice-mode={voiceMode}>
      {/* Compact Discord-Style Signal Pill (Default) — strictly single-line at 360px+ */}
      <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          data-testid="signal-pill-toggle"
          title={expanded ? 'Hide detailed call telemetry' : 'Show detailed call telemetry'}
          className="inline-flex min-w-0 max-w-full shrink items-center gap-2 rounded-full border border-hairline bg-sidebar/95 px-3 py-1 text-[11px] font-medium text-[#B5BAC1] transition-colors hover:border-[#343740] hover:bg-elevated hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
        >
          {/* 3-Bar Signal Icon */}
          <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden="true">
            <span className={`h-1.5 w-[2.5px] rounded-full ${activeBars >= 1 ? barColor : 'bg-white/[0.12]'}`} />
            <span className={`h-2.5 w-[2.5px] rounded-full ${activeBars >= 2 ? barColor : 'bg-white/[0.12]'}`} />
            <span className={`h-3 w-[2.5px] rounded-full ${activeBars >= 3 ? barColor : 'bg-white/[0.12]'}`} />
          </span>

          {/* Latency or Engine Label */}
          <span className="font-mono tabular-nums text-[#DBDEE1] whitespace-nowrap">
            {latencyLabel ?? (isDuplex ? 'Duplex 1' : 'Live 1')}
          </span>

          {/* Active Vision Indicator Dot */}
          {hasActiveVision && (
            <span
              data-testid="signal-pill-vision"
              className="inline-flex items-center gap-1 rounded-full bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#57F287] whitespace-nowrap"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#23A55A]" aria-hidden="true" />
              <span>{watchSource === 'camera' ? 'Cam' : 'Screen'}</span>
            </span>
          )}

          {/* Rollover Countdown or Resume Check */}
          {!isDuplex && goAwaySecondsLeft !== null ? (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums text-[#F0B232] whitespace-nowrap">
              <RefreshCw className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              <span>{goAwaySecondsLeft}s</span>
            </span>
          ) : !isDuplex && hasResumptionHandle ? (
            <span
              title="Session resume handle ready"
              className="inline-flex items-center gap-0.5 text-[10px] text-[#57F287] whitespace-nowrap"
            >
              <Check className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">Resume</span>
            </span>
          ) : null}

          <span className="text-[#6D717A]" aria-hidden="true">
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </span>
        </button>

        {/* Subtle status summary on right side when collapsed (single-line safe at 360px) */}
        {!expanded && (
          <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[#6D717A] whitespace-nowrap sm:gap-2">
            {!isDuplex && tokenCount !== null && (
              <span
                className={`hidden font-mono tabular-nums sm:inline ${
                  nearCompression ? 'font-medium text-[#F0B232]' : 'text-[#80848E]'
                }`}
              >
                {contextLabel}
              </span>
            )}
            {recentlyCompressed ? (
              <span
                data-testid="collapsed-compressed-badge"
                className="inline-flex items-center rounded bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#57F287] whitespace-nowrap"
              >
                Compressed ↓
              </span>
            ) : showResetOverWipe && lastResetAge ? (
              <span
                data-testid="collapsed-last-reset-badge"
                title={
                  compressionStats?.lastSessionReset?.kind === 'manual_reconnect'
                    ? `Manual reconnect at ${formatShortClockTime(lastResetAtMs)} (${compressionStats.lastSessionReset.seededLines} seeded lines)`
                    : `Rollover fallback re-seed at ${formatShortClockTime(lastResetAtMs)} (${compressionStats?.lastSessionReset?.seededLines ?? 0} lines · kept Start Call memory)`
                }
                className="inline-flex items-center gap-1 rounded-full border border-[#5865F2]/30 bg-[#181B2C]/85 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#C5CCFF] whitespace-nowrap"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#8E9BFF]" aria-hidden="true" />
                <span className="sm:hidden">re-seed {lastResetAge}</span>
                <span className="hidden sm:inline">re-seed {lastResetAge} ago</span>
              </span>
            ) : lastWipeAge ? (
              <span
                data-testid="collapsed-last-wipe-badge"
                title={lastWipeSummary ?? 'Last 14k→8k context compression wipe'}
                className="inline-flex items-center gap-1 rounded-full border border-[#F0B232]/25 bg-[#221C11]/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[#E9D19C] whitespace-nowrap"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#F0B232]" aria-hidden="true" />
                <span className="sm:hidden">wipe {lastWipeAge}</span>
                <span className="hidden sm:inline">wipe {lastWipeAge} ago</span>
              </span>
            ) : null}
            {lastServerPacketTone === 'amber' && lastServerPacketAgoSec !== null && (
              <span className="hidden font-mono tabular-nums text-[#F0B232] sm:inline">
                Packet {lastServerPacketAgoSec}s ago
              </span>
            )}
          </div>
        )}
      </div>

      {/* Expandable Full Pro Telemetry Strip — Crisp 2-Tier Responsive Layout */}
      {expanded && (
        <section
          aria-label="Live call telemetry"
          data-testid="telemetry-strip"
          data-voice-mode={voiceMode}
          className="divide-y divide-hairline rounded-xl border border-hairline bg-sidebar text-[11px] text-[#949BA4]"
        >
          {/* Tier 1: Balanced Live Metrics Grid (2x2 on mobile S25 Ultra, 4-across on desktop) */}
          <div className="grid grid-cols-2 gap-2 p-2.5 md:grid-cols-4">
            {isDuplex ? (
              <>
                {/* Duplex Engine */}
                <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                      Engine
                    </span>
                    <TelemetryInfoTip
                      label="Duplex 1 Engine"
                      text={TELEMETRY_TOOLTIPS.duplex_engine}
                      testId="tip-duplex-engine"
                    />
                  </div>
                  <span
                    data-testid="duplex-engine-badge"
                    className="inline-flex items-center gap-1.5 truncate font-medium text-[#D8DCFF]"
                  >
                    <Zap className="h-3 w-3 shrink-0 text-[#8E9BFF]" aria-hidden="true" />
                    <span className="truncate">Duplex 1 · Full</span>
                  </span>
                </div>

                {/* Duplex Limits */}
                <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                      Session Caps
                    </span>
                    <TelemetryInfoTip
                      label="Duplex Session Limits"
                      text={TELEMETRY_TOOLTIPS.duplex_limits}
                      testId="tip-duplex-limits"
                    />
                  </div>
                  <span
                    data-testid="duplex-limits-badge"
                    className="truncate font-mono tabular-nums text-[#DBDEE1]"
                  >
                    15m max · 60s idle
                  </span>
                </div>
              </>
            ) : (
              <>
                {/* Live 1 Context Compression Gauge */}
                <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                      Context
                    </span>
                    <TelemetryInfoTip
                      label="Context Compression"
                      text={TELEMETRY_TOOLTIPS.context}
                      testId="tip-context"
                    />
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <div
                      data-testid="context-progress-bar"
                      data-near-limit={nearCompression ? 'true' : 'false'}
                      className="h-1.5 w-11 shrink-0 overflow-hidden rounded-full bg-elevated-2 sm:w-12"
                    >
                      <div
                        className={`h-full w-full origin-left rounded-full transition-transform duration-300 ${
                          nearCompression ? 'bg-[#F0B232]' : 'bg-[#5865F2]'
                        }`}
                        style={{ transform: `scaleX(${usagePercent / 100})` }}
                      />
                    </div>
                    <span
                      data-testid="telemetry-context-label"
                      className={`font-mono tabular-nums whitespace-nowrap ${
                        nearCompression ? 'font-medium text-[#F0B232]' : 'text-[#DBDEE1]'
                      }`}
                    >
                      {contextLabel}
                    </span>
                    {recentlyCompressed && (
                      <span
                        data-testid="compressed-badge"
                        className="inline-flex items-center rounded bg-[#23A55A]/20 px-1 py-0.5 text-[10px] font-medium text-[#57F287] whitespace-nowrap"
                      >
                        Compressed ↓
                      </span>
                    )}
                  </div>
                  <div className="space-y-0.5 pt-0.5 font-mono text-[10px] leading-tight tabular-nums">
                    <p
                      data-testid="telemetry-last-wipe-detail"
                      className={lastWipeSummary ? 'text-[#E9D19C]' : 'text-[#6D717A]'}
                    >
                      {lastWipeSummary ?? 'No wipes yet this call'}
                    </p>
                    {compressionStats?.lastSessionReset && (
                      <p
                        data-testid="telemetry-last-reset-detail"
                        className="text-[#A6B0FA]"
                      >
                        {compressionStats.lastSessionReset.kind === 'manual_reconnect'
                          ? `Reconnect: ${formatShortClockTime(compressionStats.lastSessionReset.atMs)}`
                          : `Re-seeded: ${formatShortClockTime(compressionStats.lastSessionReset.atMs)} (${compressionStats.lastSessionReset.seededLines}L)`}
                      </p>
                    )}
                    {arcRefreshDisplay && (
                      <p
                        data-testid="telemetry-arc-refresh-detail"
                        className={
                          arcRefreshDisplay.tone === 'amber'
                            ? 'text-[#F6C860]'
                            : arcRefreshDisplay.tone === 'good'
                              ? 'text-[#7BF2A4]'
                              : arcRefreshDisplay.tone === 'indigo'
                                ? 'text-[#C5CCFF]'
                                : 'text-[#80848E]'
                        }
                      >
                        Arc refresh: {arcRefreshDisplay.label}
                      </p>
                    )}
                  </div>
                </div>

                {/* Live 1 Resumption / Rollover Status */}
                <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                      Session
                    </span>
                    <TelemetryInfoTip
                      label={
                        goAwaySecondsLeft !== null
                          ? 'Session Rollover'
                          : hasResumptionHandle
                            ? 'Resume Ready'
                            : 'Resume Pending'
                      }
                      text={TELEMETRY_TOOLTIPS[sessionTooltipKey]}
                      testId="tip-resume"
                    />
                  </div>
                  {goAwaySecondsLeft !== null ? (
                    <span
                      data-testid="rollover-countdown"
                      className="inline-flex items-center gap-1 font-mono font-medium tabular-nums text-[#F0B232] whitespace-nowrap"
                    >
                      <RefreshCw className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
                      <span>Rollover in {goAwaySecondsLeft}s</span>
                    </span>
                  ) : hasResumptionHandle ? (
                    <span
                      data-testid="resume-ready-badge"
                      className="inline-flex items-center gap-1 font-medium text-[#57F287] whitespace-nowrap"
                    >
                      <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Resume Ready</span>
                    </span>
                  ) : (
                    <span
                      data-testid="resume-pending-badge"
                      className="inline-flex items-center gap-1 text-[#80848E] whitespace-nowrap"
                    >
                      <span>Resume pending</span>
                    </span>
                  )}
                </div>
              </>
            )}

            {/* Response Latency */}
            <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                  Latency
                </span>
                <TelemetryInfoTip
                  label="Response Latency"
                  text={TELEMETRY_TOOLTIPS.latency}
                  testId="tip-latency"
                />
              </div>
              <span
                data-testid="telemetry-latency"
                className="inline-flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap"
              >
                <Clock className="h-3 w-3 shrink-0 text-[#6D717A]" aria-hidden="true" />
                <span className={latencyLabel ? 'text-[#DBDEE1]' : 'text-[#6D717A]'}>
                  {latencyLabel ?? '—'}
                </span>
              </span>
            </div>

            {/* Last Server Packet Age */}
            <div className="flex min-w-0 flex-col justify-between gap-1 rounded-lg border border-white/[0.04] bg-canvas/55 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-medium tracking-wider text-[#7C818C] uppercase">
                  Last Packet
                </span>
                <TelemetryInfoTip
                  label="Last Server Packet"
                  text={TELEMETRY_TOOLTIPS.last_packet}
                  testId="tip-last-packet"
                />
              </div>
              <span
                data-testid="telemetry-last-packet"
                data-packet-tone={lastServerPacketTone}
                className={`font-mono tabular-nums whitespace-nowrap transition-colors ${packetToneClass}`}
              >
                {lastServerPacketAgoSec !== null ? `${lastServerPacketAgoSec}s ago` : '—'}
              </span>
            </div>
          </div>

          {/* Tier 2: Uniform Active Mode & Status Badge Rail */}
          <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2">
            {/* Active Model */}
            <span
              data-testid="telemetry-live-model"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.05] bg-[#1C1F26] px-2 font-mono text-[11px] text-[#B5BAC1] whitespace-nowrap"
            >
              <span>{isDuplex ? DUPLEX_MODEL_ID : liveModel}</span>
              <TelemetryInfoTip
                label="Active Model"
                text={TELEMETRY_TOOLTIPS.model}
                testId="tip-model"
              />
            </span>

            {/* Non-minimal Live 1 Thinking Level */}
            {thinkingBadge && (
              <span
                data-testid="telemetry-thinking-level"
                className={`inline-flex h-6 items-center gap-1 rounded-md px-2 font-medium whitespace-nowrap ${
                  thinkingBadge.tone === 'amber'
                    ? 'bg-[#F0B232]/15 text-[#F6C860]'
                    : 'bg-[#5865F2]/20 text-[#C5CCFF]'
                }`}
              >
                <span>{thinkingBadge.label}</span>
                <TelemetryInfoTip
                  label="Live 1 Thinking Level"
                  text={TELEMETRY_TOOLTIPS.thinking}
                  testId="tip-thinking"
                />
              </span>
            )}

            {/* Exact Live 1 Thought Tokens (only when emitted) */}
            {!isDuplex && sessionThoughtsTokens > 0 && (
              <span
                data-testid="telemetry-thoughts-tokens"
                className="inline-flex h-6 items-center rounded-md border border-white/[0.05] bg-[#1C1F26] px-2 font-mono text-[11px] tabular-nums text-[#B5BAC1] whitespace-nowrap"
              >
                Thoughts: {sessionThoughtsTokens.toLocaleString()} tok
              </span>
            )}

            {/* API Key Source */}
            <span
              data-testid="telemetry-key-source"
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 font-medium whitespace-nowrap ${
                hasCustomApiKey
                  ? 'bg-[#23A55A]/15 text-[#57F287]'
                  : 'bg-[#F0B232]/15 text-[#F0B232]'
              }`}
            >
              <KeyRound className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>{hasCustomApiKey ? 'Custom Key' : 'Default Key'}</span>
              <TelemetryInfoTip
                label={hasCustomApiKey ? 'Custom API Key' : 'Default API Key'}
                text={hasCustomApiKey ? TELEMETRY_TOOLTIPS.key_custom : TELEMETRY_TOOLTIPS.key_default}
                testId="tip-key-source"
              />
            </span>

            {/* Google Search Grounding (Live 1) */}
            {!isDuplex && googleSearchEnabled && (
              <span
                data-testid="telemetry-search-mode"
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[#232630] px-2 font-medium text-[#A6B0FA] whitespace-nowrap"
              >
                <Globe className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>Search ON</span>
                <TelemetryInfoTip
                  label="Google Search Grounding"
                  text={TELEMETRY_TOOLTIPS.search}
                  testId="tip-search"
                />
              </span>
            )}

            {/* Push-to-Talk */}
            {pushToTalkEnabled && (
              <span
                data-testid="telemetry-ptt-mode"
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[#232630] px-2 font-medium text-[#DBDEE1] whitespace-nowrap"
              >
                <Radio className="h-2.5 w-2.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                <span>PTT</span>
                <TelemetryInfoTip
                  label="Push-to-Talk"
                  text={TELEMETRY_TOOLTIPS.ptt}
                  testId="tip-ptt"
                />
              </span>
            )}

            {/* Wake Lock */}
            {isWakeLockActive && (
              <span
                data-testid="telemetry-wakelock-mode"
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[#23A55A]/15 px-2 font-medium text-[#57F287] whitespace-nowrap"
              >
                <Lock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span>Wake Lock ✓</span>
                <TelemetryInfoTip
                  label="Screen Wake Lock"
                  text={TELEMETRY_TOOLTIPS.wakelock}
                  testId="tip-wakelock"
                />
              </span>
            )}

            {/* Clarified Vision Cadence Badge (Live 1 Next Xs or Duplex 1 1 FPS) */}
            {visionBadge && (
              <span
                data-testid={visionBadgeTestId}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-[#23A55A]/15 px-2 font-mono font-medium tabular-nums text-[#57F287] whitespace-nowrap"
              >
                {visionBadge.kind === 'camera' ? (
                  <Video className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Monitor className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                )}
                <span>{visionBadge.label}</span>
                <TelemetryInfoTip
                  label={visionBadge.kind === 'camera' ? 'Camera Frame Cadence' : 'Screen Watch Cadence'}
                  text={getTelemetryVisionTooltip(visionBadge.tooltipKey, visionCadenceSec)}
                  testId="tip-vision"
                />
              </span>
            )}
          </div>

          {showHighThinkingVisionWarning && (
            <div
              data-testid="telemetry-high-thinking-vision-warning"
              className="px-2.5 py-1.5 text-[10px] font-medium text-[#F6C860]"
            >
              High thinking + live video can hit Free Tier 65k TPM quickly — audio-only or Med is safer.
            </div>
          )}
        </section>
      )}
    </div>
  );
});
