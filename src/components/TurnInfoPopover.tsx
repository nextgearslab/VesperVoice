import { Info, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildTurnMetricsRows,
  formatTurnMetricsHeader,
} from '../utils/turnMetrics';
import type { TurnMetrics } from '../utils/turnMetrics';

function supportsNativePopover(el: HTMLDivElement | null): boolean {
  return Boolean(
    el && typeof el.showPopover === 'function' && typeof el.hidePopover === 'function'
  );
}

function isPopoverOpen(el: HTMLDivElement | null): boolean {
  if (!el || !el.isConnected) return false;
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}

function findNearestScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

interface TurnInfoPopoverProps {
  captionId: string;
  metrics: TurnMetrics;
  interrupted?: boolean;
  isOpen: boolean;
  isRevealed: boolean;
  onToggle: () => void;
  onClose: () => void;
}

/**
 * Compact dark-mode `(i)` trigger and native top-layer popover card for inspecting
 * real per-turn metrics (engine/model, thinking level, TTFA latency, genuine
 * `IN_PROGRESS` think time, and token counts). Zero inline clutter beneath messages.
 */
export function TurnInfoPopover({
  captionId,
  metrics,
  interrupted = false,
  isOpen,
  isRevealed,
  onToggle,
  onClose,
}: TurnInfoPopoverProps) {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const isOpenRef = useRef(isOpen);
  const onCloseRef = useRef(onClose);
  isOpenRef.current = isOpen;
  onCloseRef.current = onClose;
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 12,
    left: 12,
    width: 264,
  });

  const rows = useMemo(() => buildTurnMetricsRows(metrics), [metrics]);
  const timingRows = useMemo(
    () => rows.filter((row) => row.section === 'timing'),
    [rows]
  );
  const tokenRows = useMemo(
    () => rows.filter((row) => row.section === 'tokens'),
    [rows]
  );
  const headerText = useMemo(() => formatTurnMetricsHeader(metrics), [metrics]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || !trigger.isConnected) {
      if (isOpenRef.current) {
        onCloseRef.current();
      }
      return;
    }

    const margin = 12;
    const gap = 8;
    const visibilityPad = 4;
    const viewportW = window.innerWidth || 360;
    const viewportH = window.innerHeight || 740;
    const rect = trigger.getBoundingClientRect();

    let scrollContainer = scrollContainerRef.current;
    if (!scrollContainer || !scrollContainer.isConnected) {
      scrollContainer = findNearestScrollableAncestor(trigger);
      scrollContainerRef.current = scrollContainer;
    }
    const containerRect =
      scrollContainer && scrollContainer.isConnected
        ? scrollContainer.getBoundingClientRect()
        : null;

    const isOutsideViewport =
      rect.bottom <= visibilityPad ||
      rect.top >= viewportH - visibilityPad ||
      rect.right <= 0 ||
      rect.left >= viewportW;

    const isOutsideContainer =
      containerRect !== null &&
      (rect.bottom <= containerRect.top + visibilityPad ||
        rect.top >= containerRect.bottom - visibilityPad);

    if (isOutsideViewport || isOutsideContainer) {
      if (isOpenRef.current) {
        onCloseRef.current();
      }
      return;
    }

    const maxWidth = Math.min(264, Math.max(200, viewportW - margin * 2));
    const measuredWidth = popoverRef.current?.offsetWidth || maxWidth;
    const measuredHeight = popoverRef.current?.offsetHeight || 168;
    const popWidth = Math.min(maxWidth, Math.max(200, measuredWidth));

    // Prefer right-aligning with the `(i)` toolbar button so it opens cleanly inward
    const idealLeft = rect.right - popWidth;
    const left = Math.max(margin, Math.min(viewportW - popWidth - margin, idealLeft));

    const topBound = containerRect
      ? Math.max(margin, containerRect.top + margin)
      : margin;
    const bottomBound = containerRect
      ? Math.min(viewportH - margin, containerRect.bottom - margin)
      : viewportH - margin;

    const aboveTop = rect.top - measuredHeight - gap;
    const belowTop = rect.bottom + gap;
    const fitsAbove = aboveTop >= topBound;
    const fitsBelow = belowTop + measuredHeight <= bottomBound;
    const fitsBelowViewport = belowTop + measuredHeight <= viewportH - margin;

    let top: number;
    if (fitsAbove) {
      top = aboveTop;
    } else if (fitsBelow || fitsBelowViewport) {
      top = belowTop;
    } else {
      top = Math.max(margin, Math.min(viewportH - measuredHeight - margin, aboveTop));
    }

    setCoords({ top, left, width: maxWidth });
  }, []);

  // Sync native top-layer popover state with controlled `isOpen`
  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;

    if (isOpen) {
      updatePosition();
      if (supportsNativePopover(pop)) {
        try {
          if (!isPopoverOpen(pop)) {
            pop.showPopover();
          }
        } catch {
          // Ignore InvalidStateError if detached mid-render
        }
      }
      const rafId = window.requestAnimationFrame(() => updatePosition());
      return () => window.cancelAnimationFrame(rafId);
    }

    if (supportsNativePopover(pop)) {
      try {
        if (isPopoverOpen(pop)) {
          pop.hidePopover();
        }
      } catch {
        // Ignore InvalidStateError during teardown
      }
    }
    return undefined;
  }, [isOpen, updatePosition]);

  // Listen to native popover light-dismiss / Escape toggle events
  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop || !supportsNativePopover(pop)) return;

    const handleToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      if (toggleEvent.newState === 'closed' && isOpen) {
        onClose();
      } else if (toggleEvent.newState === 'open') {
        updatePosition();
      }
    };

    pop.addEventListener('toggle', handleToggle);
    return () => pop.removeEventListener('toggle', handleToggle);
  }, [isOpen, onClose, updatePosition]);

  // Keep clamped on viewport resize/scroll; handle Escape & outside click cleanly
  // (popover="manual" avoids native light-dismiss double-firing before trigger onClick toggles)
  useEffect(() => {
    if (!isOpen) {
      scrollContainerRef.current = null;
      return;
    }

    const scrollContainer = findNearestScrollableAncestor(triggerRef.current);
    scrollContainerRef.current = scrollContainer;

    const onViewportChange = () => updatePosition();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    scrollContainer?.addEventListener('scroll', onViewportChange, { passive: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);

    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
      scrollContainer?.removeEventListener('scroll', onViewportChange);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      scrollContainerRef.current = null;
    };
  }, [isOpen, onClose, updatePosition]);

  useEffect(() => {
    const pop = popoverRef.current;
    return () => {
      if (supportsNativePopover(pop)) {
        try {
          if (isPopoverOpen(pop)) {
            pop?.hidePopover();
          }
        } catch {
          // Ignore close errors on unmount
        }
      }
    };
  }, []);

  const popoverAttrs = { popover: 'manual' } as Record<string, string>;

  const toneClass = (tone?: 'default' | 'indigo' | 'amber') => {
    if (tone === 'amber') return 'text-[#F5C563]';
    if (tone === 'indigo') return 'text-[#B8C0FF]';
    return 'text-[#F2F3F5]';
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
        data-testid={`turn-info-trigger-${captionId}`}
        aria-expanded={isOpen}
        aria-controls={popoverId}
        aria-haspopup="dialog"
        aria-label="Show turn info"
        title="Turn info"
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#5865F2] ${
          isOpen
            ? 'pointer-events-auto bg-[#232428] text-[#C5CCFF] opacity-100'
            : isRevealed
              ? 'pointer-events-auto text-[#8B909A] opacity-100 hover:bg-[#232428] hover:text-[#C5CCFF]'
              : 'pointer-events-none text-[#6D717A] opacity-0 hover:bg-[#232428] hover:text-[#C5CCFF] group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100'
        }`}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        role="dialog"
        aria-label="Turn metrics"
        data-testid={`turn-info-popover-${captionId}`}
        data-caption-action-controls="true"
        {...popoverAttrs}
        onClick={(event) => event.stopPropagation()}
        style={{
          position: 'fixed',
          top: `${coords.top}px`,
          left: `${coords.left}px`,
          width: `${coords.width}px`,
          maxWidth: 'calc(100vw - 24px)',
          margin: 0,
        }}
        className={`telemetry-tooltip-popover rounded-xl border border-white/[0.12] bg-[#16181F]/98 px-3 py-2.5 text-left text-xs text-[#DBDEE1] shadow-2xl backdrop-blur-md ${
          isOpen ? 'block' : 'hidden'
        }`}
      >
        <div className="flex items-start justify-between gap-2 pb-1.5">
          <div className="min-w-0">
            <div className="truncate font-mono text-[11px] font-semibold text-[#F2F3F5]">
              {headerText}
            </div>
            {interrupted && (
              <span className="mt-0.5 inline-block text-[10px] font-medium text-[#E5C787]">
                Cut off / interrupted
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
            aria-label="Close turn info"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[#80848E] transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-[#5865F2]"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>

        {timingRows.length > 0 && (
          <dl className="space-y-1 border-t border-white/[0.06] pt-2">
            {timingRows.map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-3">
                <dt className="text-[11px] text-[#949BA4]">{row.label}</dt>
                <dd
                  className={`font-mono text-[11px] font-medium tabular-nums ${toneClass(row.tone)}`}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {tokenRows.length > 0 && (
          <div className={timingRows.length > 0 ? 'mt-2 border-t border-white/[0.06] pt-2' : 'border-t border-white/[0.06] pt-2'}>
            <div className="mb-1 text-[10px] font-semibold tracking-wide text-[#7D828C] uppercase">
              Tokens
            </div>
            <dl className="space-y-1">
              {tokenRows.map((row) => (
                <div key={row.key} className="flex items-center justify-between gap-3">
                  <dt className="text-[11px] text-[#949BA4]">{row.label}</dt>
                  <dd
                    className={`font-mono text-[11px] font-medium tabular-nums ${toneClass(row.tone)}`}
                  >
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </>
  );
}
