import { Brain, Clock, Globe, Loader2, Trash2, User, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MemoryInjectionPreviewResult } from '../utils/memoryHelpers';
import { computePopoverTopPosition } from '../utils/voiceFx';

interface ContextPreviewPopoverProps {
  isOpen: boolean;
  anchorEl: HTMLElement | null;
  personaId: string;
  personaName: string;
  personaColor: string;
  preview: MemoryInjectionPreviewResult;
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

/**
 * Lightweight anchored pre-call Living Memory quick-peek popover.
 * No `<dialog>`, no dim backdrop/overlay — opens upward above the pre-call dock,
 * viewport-clamped and safe down to 360px mobile.
 */
export function ContextPreviewPopover({
  isOpen,
  anchorEl,
  personaId,
  personaName,
  personaColor,
  preview,
  onClearTodayArc,
  onOpenLivingMemory,
  onClose,
}: ContextPreviewPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: VIEWPORT_MARGIN_PX,
    left: VIEWPORT_MARGIN_PX,
  });
  const [confirmClearToday, setConfirmClearToday] = useState(false);
  const [clearingToday, setClearingToday] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const personaLines = useMemo(
    () =>
      preview.personaText
        .split('\n')
        .map(stripLeadingBullet)
        .filter((line) => line.length > 0),
    [preview.personaText]
  );

  const globalLines = useMemo(
    () =>
      preview.globalText
        .split('\n')
        .map(stripLeadingBullet)
        .filter((line) => line.length > 0),
    [preview.globalText]
  );

  const parsedArcLines = useMemo(
    () => preview.todayArcLines.map(parseTodayArcDisplayLine),
    [preview.todayArcLines]
  );

  const displayRecapLines = useMemo(
    () => preview.recapLines.map(stripLeadingBullet).filter((line) => line.length > 0),
    [preview.recapLines]
  );

  const reposition = useCallback(() => {
    const popEl = popoverRef.current;
    if (!popEl || !anchorEl) return;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = popRect.width || Math.min(368, vw - VIEWPORT_MARGIN_PX * 2);
    const height = popRect.height || 320;

    let left = anchorRect.right - width;
    left = Math.max(VIEWPORT_MARGIN_PX, Math.min(left, vw - width - VIEWPORT_MARGIN_PX));

    const top = computePopoverTopPosition({
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
      popoverHeight: height,
      viewportHeight: vh,
      margin: VIEWPORT_MARGIN_PX,
      gap: ANCHOR_GAP_PX,
    });

    setCoords({ top, left: Math.round(left) });
  }, [anchorEl]);

  useEffect(() => {
    if (!isOpen) {
      setConfirmClearToday(false);
      setClearError(null);
    }
  }, [isOpen, personaId]);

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
    preview.todayArcBeatCount,
    preview.recapCount,
    preview.estimatedTokens,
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
    preview.todayArcLines.length > 0
      ? Math.ceil(preview.todayArcLines.join('\n').length / 4)
      : 0;
  const hasInjectedContent = preview.memoryBlock.length > 0;

  return (
    <div
      ref={popoverRef}
      popover="manual"
      role="region"
      aria-label={`Pre-call Living Memory context for ${personaName}`}
      data-testid="context-preview-popover"
      style={{
        position: 'fixed',
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        margin: 0,
      }}
      className="z-50 w-[min(368px,calc(100vw-24px))] max-h-[min(60vh,460px)] overflow-y-auto overscroll-contain rounded-2xl border border-[#2F323B] bg-[#181A1F]/98 text-[#F2F3F5] shadow-[0_18px_48px_rgba(0,0,0,0.58)] backdrop-blur-md"
    >
      {/* Sticky Header: Total ~tok + memory flags */}
      <div className="sticky top-0 z-10 border-b border-hairline bg-[#181A1F]/98 px-3.5 py-2.5 backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: personaColor }}
            />
            <span className="truncate text-xs font-semibold text-[#F2F3F5]">
              Start Call Context
            </span>
            <span
              data-testid="context-preview-token-total"
              className="shrink-0 rounded-full border border-hairline bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#C5CCFF]"
            >
              {hasInjectedContent ? `~${preview.estimatedTokens} tok` : '0 tok'}
            </span>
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
          <span className={preview.memoryEnabled ? 'text-[#7BF2A4]' : 'text-[#F0B232]'}>
            Persona {preview.memoryEnabled ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              preview.memoryEnabled && preview.includeGlobal ? 'text-[#7BF2A4]' : 'text-[#949BA4]'
            }
          >
            Global {preview.memoryEnabled && preview.includeGlobal ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              preview.memoryEnabled && preview.todayArcEnabled
                ? 'text-[#7BF2A4]'
                : 'text-[#949BA4]'
            }
          >
            Arc {preview.memoryEnabled && preview.todayArcEnabled ? 'ON' : 'OFF'}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span
            className={
              preview.memoryEnabled && preview.injectRecaps ? 'text-[#7BF2A4]' : 'text-[#949BA4]'
            }
          >
            Recaps {preview.memoryEnabled && preview.injectRecaps ? 'ON' : 'OFF'}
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

        {!hasInjectedContent ? (
          <div
            data-testid="context-preview-empty"
            className="rounded-xl border border-dashed border-hairline bg-canvas/70 px-3.5 py-5 text-center"
          >
            <p className="text-xs font-medium text-[#DBDEE1]">Nothing injected — clean slate</p>
            <p className="mt-1 text-[11px] leading-snug text-[#80848E]">
              {!preview.memoryEnabled
                ? `Memory is off for ${personaName} (persona prompt & local clock only).`
                : 'No enabled memory layers have content yet.'}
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
                      Today&apos;s Arc
                    </span>
                    <span className="rounded-full bg-[#F0B232]/15 px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-[#FCE4B3]">
                      {parsedArcLines.length} · ~{arcEstTokens}t
                    </span>
                  </div>

                  {onClearTodayArc && (
                    <div className="flex items-center gap-1">
                      {confirmClearToday ? (
                        <>
                          <button
                            type="button"
                            data-testid="context-preview-confirm-clear-today"
                            disabled={clearingToday}
                            onClick={() => void handleClearTodayClick()}
                            className="inline-flex h-5 items-center gap-1 rounded border border-[#DA373C]/60 bg-[#2E1A1C] px-1.5 text-[10px] font-semibold text-[#F8B4B7] transition-colors hover:bg-[#3B2023] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                          >
                            {clearingToday ? (
                              <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                            )}
                            <span>Clear Today?</span>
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
                          onClick={() => void handleClearTodayClick()}
                          className="inline-flex h-5 items-center gap-1 rounded border border-hairline bg-elevated/90 px-1.5 text-[10px] font-medium text-[#B5BAC1] transition-colors hover:border-[#DA373C]/45 hover:bg-[#2E1A1C] hover:text-[#F8B4B7] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Clear Today</span>
                        </button>
                      )}
                    </div>
                  )}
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
                    {displayRecapLines.length === 1 ? 'recap' : 'recaps'} · {preview.recapWords}w
                  </span>
                </div>
                <ul className="space-y-1 rounded-xl border border-hairline bg-canvas/75 p-2.5">
                  {displayRecapLines.map((line, idx) => (
                    <li
                      key={`recap-${preview.injectedSummaryIds[idx] ?? idx}`}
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
                    {personaLines.length} · {preview.personaWords}w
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
                    {globalLines.length} · {preview.globalWords}w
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
      </div>

      {/* Sticky Footer: Tiny Open Living Memory Link */}
      <div className="sticky bottom-0 z-10 flex items-center justify-between gap-2 border-t border-hairline bg-[#181A1F]/98 px-3.5 py-2 backdrop-blur-md">
        <span className="truncate text-[10px] text-[#7E838F]">
          Exact Living Memory sent at Start Call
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
