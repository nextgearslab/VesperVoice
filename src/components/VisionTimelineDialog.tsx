import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Monitor,
  Paperclip,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  clampVisionPan,
  clampVisionZoom,
  formatVisionZoomPercent,
  stepVisionZoom,
  VISION_ZOOM_MAX,
  VISION_ZOOM_MIN,
  VISION_ZOOM_PRESETS,
} from '../utils/imageFrame';
import type { VisionPanOffset } from '../utils/imageFrame';
import {
  classifyVisionFrameContextState,
  computeHorizontalWheelScrollDelta,
  copyVisionFrameAsPng,
  countVisionHistoryContextStates,
  formatVisionFrameMeta,
  formatVisionFrameTime,
  getVisionFrameContextTooltip,
  MAX_VISION_HISTORY,
  resolveSelectedVisionFrame,
  saveVisionFrameToFile,
  stepVisionFrameScrub,
} from '../utils/visionHistory';
import type { VisionFrameActionTarget, VisionHistoryFrame } from '../utils/visionHistory';

interface VisionTimelineDialogProps {
  isOpen: boolean;
  personaName: string;
  frames: readonly VisionHistoryFrame[];
  isCallActive?: boolean;
  sessionStartedAtMs?: number | null;
  lastCompressionAtMs?: number | null;
  onAttachFrame?: (frame: VisionFrameActionTarget) => void;
  onNotifyToast?: (message: string) => void;
  onClearHistory: () => void;
  onClose: () => void;
}

function getPointerDistance(
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function VisionTimelineDialog({
  isOpen,
  personaName,
  frames,
  isCallActive = false,
  sessionStartedAtMs = null,
  lastCompressionAtMs = null,
  onAttachFrame,
  onNotifyToast,
  onClearHistory,
  onClose,
}: VisionTimelineDialogProps) {
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [filterInContextOnly, setFilterInContextOnly] = useState(false);
  const [copiedFrameId, setCopiedFrameId] = useState<string | null>(null);
  const [copyingFrame, setCopyingFrame] = useState(false);
  const [zoom, setZoom] = useState<number>(VISION_ZOOM_MIN);
  const [pan, setPan] = useState<VisionPanOffset>({ x: 0, y: 0 });
  const [isInteracting, setIsInteracting] = useState(false);

  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const prevOpenRef = useRef(false);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const panRef = useRef<VisionPanOffset>(pan);
  panRef.current = pan;
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    basePan: VisionPanOffset;
  } | null>(null);
  const pinchOriginRef = useRef<{ initialDistance: number; baseZoom: number } | null>(null);
  const backdropPressedOutsideRef = useRef(false);

  const contextOptions = {
    isCallActive,
    sessionStartedAtMs,
    lastCompressionAtMs,
  };
  const contextCounts = countVisionHistoryContextStates(frames, contextOptions);
  const nonActiveCount = contextCounts.likelyTrimmed + contextCounts.priorCall;
  const hasMixedContextStates = contextCounts.inContext > 0 && nonActiveCount > 0;
  const effectiveFilterInContextOnly = filterInContextOnly && hasMixedContextStates;
  const visibleFrames = effectiveFilterInContextOnly
    ? frames.filter(
        (frame) => classifyVisionFrameContextState(frame.timestamp, contextOptions) === 'in_context'
      )
    : frames;

  const resolved = resolveSelectedVisionFrame(visibleFrames, selectedFrameId);
  const activeFrame = resolved.frame;
  const activeFrameId = activeFrame?.id ?? null;
  const activeIndex = resolved.index;
  const hasFrames = visibleFrames.length > 0;

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  // Auto-reset filter back to All if no in-context frames remain
  useEffect(() => {
    if (filterInContextOnly && contextCounts.inContext === 0) {
      setFilterInContextOnly(false);
    }
  }, [contextCounts.inContext, filterInContextOnly]);

  const getStageDimensions = useCallback(() => {
    const el = stageRef.current;
    if (!el) return { width: 800, height: 500 };
    const rect = el.getBoundingClientRect();
    return { width: rect.width || 800, height: rect.height || 500 };
  }, []);

  const resetZoomToFit = useCallback(() => {
    setZoom(VISION_ZOOM_MIN);
    setPan({ x: 0, y: 0 });
  }, []);

  const applyZoom = useCallback(
    (nextScale: number, resetCenterIfFit = true) => {
      const clampedScale = clampVisionZoom(nextScale);
      setZoom(clampedScale);
      if (clampedScale <= VISION_ZOOM_MIN && resetCenterIfFit) {
        setPan({ x: 0, y: 0 });
      } else {
        const dims = getStageDimensions();
        setPan((prev) => clampVisionPan(prev, clampedScale, dims));
      }
    },
    [getStageDimensions]
  );

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [onClose]);

  // Default to newest frame each time the timeline dialog opens
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;
    if (isOpen && !wasOpen) {
      setFilterInContextOnly(false);
      setCopiedFrameId(null);
      setSelectedFrameId(frames.length > 0 ? frames[frames.length - 1].id : null);
      resetZoomToFit();
    }
  }, [frames, isOpen, resetZoomToFit]);

  // Close cleanly if frames become empty while open
  useEffect(() => {
    if (isOpen && frames.length === 0) {
      requestClose();
    }
  }, [frames.length, isOpen, requestClose]);

  // Sync native top-layer <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && frames.length > 0) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Ignore if already open or detached
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {
        // Ignore close errors
      }
    }
  }, [frames.length, isOpen]);

  // Keep selected thumbnail scrolled into view inside the filmstrip
  useEffect(() => {
    if (!isOpen || !activeFrameId) return;
    const strip = filmstripRef.current;
    if (!strip) return;
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(activeFrameId)
        : activeFrameId;
    const tile = strip.querySelector<HTMLElement>(`[data-vision-tile-id="${escapedId}"]`);
    if (tile && typeof tile.scrollIntoView === 'function') {
      tile.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeFrameId, isOpen]);

  // Translate vertical mouse wheel into horizontal scrolling on the timeline filmstrip
  useEffect(() => {
    if (!isOpen || !hasFrames) return;
    const strip = filmstripRef.current;
    if (!strip) return;

    const handleWheel = (event: WheelEvent) => {
      const delta = computeHorizontalWheelScrollDelta({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
      });
      if (delta === null) return;
      event.preventDefault();
      strip.scrollLeft += delta;
    };

    strip.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      strip.removeEventListener('wheel', handleWheel);
    };
  }, [hasFrames, isOpen]);

  // Non-passive mouse-wheel zoom inside stage
  useEffect(() => {
    if (!isOpen) return;
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      const direction = event.deltaY < 0 ? 'in' : 'out';
      applyZoom(stepVisionZoom(zoomRef.current, direction));
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', handleWheel);
    };
  }, [applyZoom, isOpen]);

  const scrubFrame = useCallback(
    (direction: 'prev' | 'next') => {
      if (visibleFrames.length === 0) return;
      const nextId = stepVisionFrameScrub({
        frames: visibleFrames,
        selectedFrameId: activeFrame?.id ?? null,
        direction,
        allowReturnToLive: false,
      });
      if (nextId) {
        setSelectedFrameId(nextId);
        const dims = getStageDimensions();
        setPan((prev) => clampVisionPan(prev, zoomRef.current, dims));
      }
    },
    [activeFrame?.id, getStageDimensions, visibleFrames]
  );

  const handleCopyActiveFrame = useCallback(async () => {
    if (!activeFrame || copyingFrame) return;
    setCopyingFrame(true);
    const result = await copyVisionFrameAsPng(activeFrame.dataUrl);
    setCopyingFrame(false);
    if (result.ok) {
      setCopiedFrameId(activeFrame.id);
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        copyFeedbackTimerRef.current = null;
        setCopiedFrameId(null);
      }, 1600);
      onNotifyToast?.(`Copied frame #${activeFrame.frameNumber} to clipboard`);
    } else {
      onNotifyToast?.(result.error);
    }
  }, [activeFrame, copyingFrame, onNotifyToast]);

  const handleSaveActiveFrame = useCallback(() => {
    if (!activeFrame) return;
    const saved = saveVisionFrameToFile(activeFrame);
    if (saved) {
      onNotifyToast?.(`Saved vesper-frame-${activeFrame.frameNumber}.jpg`);
    } else {
      onNotifyToast?.('Could not save vision frame.');
    }
  }, [activeFrame, onNotifyToast]);

  const handleAttachActiveFrame = useCallback(() => {
    if (!activeFrame || !onAttachFrame) return;
    onAttachFrame({
      frameNumber: activeFrame.frameNumber,
      dataUrl: activeFrame.dataUrl,
      width: activeFrame.width,
      height: activeFrame.height,
    });
    requestClose();
  }, [activeFrame, onAttachFrame, requestClose]);

  const handleStagePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const stage = stageRef.current;
    if (!stage) return;

    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic event errors
    }

    activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (activePointersRef.current.size === 2) {
      const [first, second] = Array.from(activePointersRef.current.values());
      pinchOriginRef.current = {
        initialDistance: Math.max(10, getPointerDistance(first, second)),
        baseZoom: zoomRef.current,
      };
      dragOriginRef.current = null;
      setIsInteracting(true);
    } else if (activePointersRef.current.size === 1 && zoomRef.current > VISION_ZOOM_MIN) {
      dragOriginRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        basePan: panRef.current,
      };
      pinchOriginRef.current = null;
      setIsInteracting(true);
    }
  }, []);

  const handleStagePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!activePointersRef.current.has(event.pointerId)) return;
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (activePointersRef.current.size === 2 && pinchOriginRef.current) {
        const [first, second] = Array.from(activePointersRef.current.values());
        const currentDistance = getPointerDistance(first, second);
        const ratio = currentDistance / pinchOriginRef.current.initialDistance;
        applyZoom(pinchOriginRef.current.baseZoom * ratio);
        return;
      }

      const drag = dragOriginRef.current;
      if (drag && drag.pointerId === event.pointerId && zoomRef.current > VISION_ZOOM_MIN) {
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        const dims = getStageDimensions();
        setPan(
          clampVisionPan(
            { x: drag.basePan.x + dx, y: drag.basePan.y + dy },
            zoomRef.current,
            dims
          )
        );
      }
    },
    [applyZoom, getStageDimensions]
  );

  const handleStagePointerUpOrCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(event.pointerId);
    if (dragOriginRef.current?.pointerId === event.pointerId) {
      dragOriginRef.current = null;
    }
    if (activePointersRef.current.size < 2) {
      pinchOriginRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      setIsInteracting(false);
    }
  }, []);

  const handleStageDoubleClick = useCallback(() => {
    if (zoomRef.current > VISION_ZOOM_MIN) {
      resetZoomToFit();
    } else {
      applyZoom(2);
    }
  }, [applyZoom, resetZoomToFit]);

  const handleDialogKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDialogElement>) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        scrubFrame('prev');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        scrubFrame('next');
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        applyZoom(stepVisionZoom(zoomRef.current, 'in'));
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        applyZoom(stepVisionZoom(zoomRef.current, 'out'));
      } else if (event.key === '0') {
        event.preventDefault();
        resetZoomToFit();
      }
    },
    [applyZoom, resetZoomToFit, scrubFrame]
  );

  // Fallback light-dismiss for browsers without native `closedby="any"`
  const handleDialogPointerDown = useCallback((event: ReactPointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const rect = dialog.getBoundingClientRect();
    backdropPressedOutsideRef.current =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
  }, []);

  const handleDialogPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDialogElement>) => {
      const dialog = dialogRef.current;
      if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
      const rect = dialog.getBoundingClientRect();
      const isOutside =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (backdropPressedOutsideRef.current && isOutside) {
        requestClose();
      }
      backdropPressedOutsideRef.current = false;
    },
    [requestClose]
  );

  const isAtFit = zoom <= VISION_ZOOM_MIN && pan.x === 0 && pan.y === 0;
  const canStepPrev = activeIndex > 0;
  const canStepNext = activeIndex >= 0 && activeIndex < visibleFrames.length - 1;
  const contextSummaryText =
    nonActiveCount === 0
      ? null
      : contextCounts.priorCall === contextCounts.total
        ? 'All from prior call'
        : `${contextCounts.inContext} in context · ${nonActiveCount} trimmed/prior`;
  const activeFrameContextState = activeFrame
    ? classifyVisionFrameContextState(activeFrame.timestamp, contextOptions)
    : 'in_context';
  const activeFrameContextTooltip = getVisionFrameContextTooltip(activeFrameContextState);
  const isCopiedCurrent = Boolean(activeFrame && copiedFrameId === activeFrame.id);
  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="vision-timeline-dialog"
      onClose={() => {
        setFilterInContextOnly(false);
        setCopiedFrameId(null);
        setIsInteracting(false);
        activePointersRef.current.clear();
        dragOriginRef.current = null;
        pinchOriginRef.current = null;
        resetZoomToFit();
        onClose();
      }}
      onKeyDown={handleDialogKeyDown}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto h-[calc(100dvh-1.25rem)] w-[calc(100vw-1.25rem)] max-h-[95dvh] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-[#2F3340] bg-[#0D0E10] p-0 text-[#F2F3F5] shadow-2xl backdrop:bg-black/80 backdrop:backdrop-blur-sm open:flex sm:h-[90dvh] sm:w-[92vw]"
    >
      {activeFrame && (
        <>
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2 text-xs sm:text-[13px]">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#5865F2]/35 bg-[#5865F2]/15 text-[#9BA6FA]">
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <h1 id={modalTitleId} className="truncate font-semibold text-[#F2F3F5]">
                    What It Saw · {personaName}
                  </h1>
                  <span className="shrink-0 rounded-full border border-hairline bg-canvas px-2 py-0.5 font-mono text-[10px] tabular-nums text-[#B5BAC1]">
                    {activeIndex + 1} / {visibleFrames.length}
                  </span>
                  {hasMixedContextStates ? (
                    <button
                      type="button"
                      onClick={() => setFilterInContextOnly((prev) => !prev)}
                      aria-pressed={effectiveFilterInContextOnly}
                      data-testid="vision-timeline-context-filter"
                      title={
                        effectiveFilterInContextOnly
                          ? 'Showing only frames in active AI context — click to show all frames'
                          : 'Click to filter to frames still in active AI context only'
                      }
                      className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] tabular-nums transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                        effectiveFilterInContextOnly
                          ? 'border-[#23A55A]/55 bg-[#14261B] text-[#7BF2A4] hover:bg-[#1B3324]'
                          : 'border-[#F0B232]/35 bg-[#2A2213]/85 text-[#FFD88A] hover:border-[#F0B232]/60 hover:bg-[#332916]'
                      }`}
                    >
                      {effectiveFilterInContextOnly
                        ? `In context only (${contextCounts.inContext})`
                        : `All (${frames.length}) · ${nonActiveCount} trimmed`}
                    </button>
                  ) : (
                    contextSummaryText && (
                      <span
                        data-testid="vision-timeline-context-summary"
                        title={`${contextCounts.inContext} in active context · ${contextCounts.likelyTrimmed} likely trimmed by 14k→8k compression · ${contextCounts.priorCall} from prior call`}
                        className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] tabular-nums whitespace-nowrap ${
                          contextCounts.inContext === 0 && contextCounts.priorCall > 0
                            ? 'border-hairline bg-elevated text-[#B5BAC1]'
                            : 'border-[#F0B232]/35 bg-[#2A2213]/85 text-[#FFD88A]'
                        }`}
                      >
                        {contextSummaryText}
                      </span>
                    )
                  )}
                </div>
                <p className="hidden truncate text-[11px] text-[#80848E] sm:block">
                  In-memory ring buffer (last {MAX_VISION_HISTORY} sent Watch / Camera frames · never saved to DB)
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyActiveFrame()}
                disabled={copyingFrame}
                data-testid="vision-timeline-copy"
                aria-label="Copy frame image to clipboard"
                title="Copy frame as PNG"
                className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-lg border border-hairline bg-elevated text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2.5"
              >
                {isCopiedCurrent ? (
                  <Check className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">{isCopiedCurrent ? 'Copied' : 'Copy'}</span>
              </button>

              <button
                type="button"
                onClick={handleSaveActiveFrame}
                data-testid="vision-timeline-save"
                aria-label={`Save frame #${activeFrame.frameNumber} as JPEG`}
                title={`Download vesper-frame-${activeFrame.frameNumber}.jpg`}
                className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-lg border border-hairline bg-elevated text-xs font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2.5"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Save</span>
              </button>

              {onAttachFrame && (
                <button
                  type="button"
                  onClick={handleAttachActiveFrame}
                  data-testid="vision-timeline-attach"
                  aria-label="Attach frame to message composer"
                  title="Attach frame to composer (stays in memory until sent)"
                  className="inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/15 text-xs font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2.5"
                >
                  <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Attach</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onClearHistory();
                  requestClose();
                }}
                data-testid="vision-timeline-clear"
                aria-label={`Clear vision frame history for ${personaName}`}
                title="Clear captured vision frames from memory"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DA373C]/45 bg-[#2E1A1C] px-2.5 text-xs font-medium text-[#F8D0D2] transition-colors hover:bg-[#3A2023] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#DA373C] whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Clear</span>
              </button>

              <button
                type="button"
                autoFocus
                onClick={requestClose}
                data-testid="vision-timeline-close"
                aria-label="Close Vision Timeline"
                title="Close (Esc)"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Zoomable Stage with Prev / Next Scrub Buttons */}
          <div
            ref={stageRef}
            data-testid="vision-timeline-stage"
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUpOrCancel}
            onPointerCancel={handleStagePointerUpOrCancel}
            onDoubleClick={handleStageDoubleClick}
            className={`relative flex min-h-0 w-full flex-1 select-none items-center justify-center overflow-hidden bg-[#08090B] p-3 touch-none sm:p-5 ${
              zoom > VISION_ZOOM_MIN
                ? isInteracting
                  ? 'cursor-grabbing'
                  : 'cursor-grab'
                : 'cursor-zoom-in'
            }`}
          >
            <div
              className="flex h-full w-full items-center justify-center will-change-transform"
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transition: isInteracting
                  ? 'none'
                  : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              <img
                src={activeFrame.dataUrl}
                alt={`Vision frame ${formatVisionFrameMeta(activeFrame)}`}
                draggable={false}
                data-testid="vision-timeline-active-img"
                className="pointer-events-none max-h-full max-w-full rounded-lg object-contain ring-1 ring-[#2B2D31]"
              />
            </div>

            {visibleFrames.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={!canStepPrev}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    scrubFrame('prev');
                  }}
                  aria-label="Previous frame (Left Arrow)"
                  title="Previous frame (←)"
                  className="absolute top-1/2 left-3 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-canvas/85 text-[#F2F3F5] backdrop-blur-md transition-colors hover:bg-elevated-2 disabled:pointer-events-none disabled:opacity-25 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!canStepNext}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    scrubFrame('next');
                  }}
                  aria-label="Next frame (Right Arrow)"
                  title="Next frame (→)"
                  className="absolute top-1/2 right-3 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/10 bg-canvas/85 text-[#F2F3F5] backdrop-blur-md transition-colors hover:bg-elevated-2 disabled:pointer-events-none disabled:opacity-25 focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            )}
          </div>

          {/* Horizontal Thumbnail Filmstrip */}
          <div
            ref={filmstripRef}
            data-testid="vision-timeline-filmstrip"
            aria-label="Captured vision frames"
            className="flex shrink-0 select-none items-center gap-2 overflow-x-auto border-t border-hairline bg-[#111216] px-3.5 py-2.5 sm:px-5"
          >
            {visibleFrames.map((frame) => {
              const isSelected = frame.id === activeFrame.id;
              const frameCtxState = classifyVisionFrameContextState(
                frame.timestamp,
                contextOptions
              );
              const isMutedState = frameCtxState !== 'in_context';
              const ctxTooltip = getVisionFrameContextTooltip(frameCtxState);
              const tileTitle = ctxTooltip
                ? `${formatVisionFrameMeta(frame)} — ${ctxTooltip}`
                : formatVisionFrameMeta(frame);
              return (
                <button
                  key={frame.id}
                  type="button"
                  data-vision-tile-id={frame.id}
                  data-context-state={frameCtxState}
                  onClick={() => {
                    setSelectedFrameId(frame.id);
                    const dims = getStageDimensions();
                    setPan((prev) => clampVisionPan(prev, zoomRef.current, dims));
                  }}
                  aria-pressed={isSelected}
                  title={tileTitle}
                  className={`group relative flex h-14 w-[96px] shrink-0 overflow-hidden rounded-lg border bg-[#08090B] transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                    isSelected
                      ? 'border-[#5865F2] ring-2 ring-[#5865F2]/55'
                      : isMutedState
                        ? 'border-white/10 opacity-55 hover:border-white/25 hover:opacity-95'
                        : 'border-white/10 opacity-80 hover:border-white/25 hover:opacity-100'
                  }`}
                >
                  <img
                    src={frame.dataUrl}
                    alt={`Frame #${frame.frameNumber}`}
                    className={`h-full w-full object-cover ${isMutedState ? 'grayscale-[0.45]' : ''}`}
                    loading="lazy"
                  />
                  {isMutedState && (
                    <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/75 px-1 py-0.5 font-sans text-[8px] font-semibold leading-none text-[#FFD88A]">
                      {frameCtxState === 'prior_call' ? 'Prior' : 'Trimmed'}
                    </span>
                  )}
                  <span className="pointer-events-none absolute top-1 right-1 inline-flex h-4 w-4 items-center justify-center rounded bg-black/70 text-[#DBDEE1]">
                    {frame.source === 'camera' ? (
                      <Camera className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/60 to-transparent px-1.5 pt-2 pb-0.5 font-mono text-[10px] tabular-nums text-[#F2F3F5]">
                    <span>#{frame.frameNumber}</span>
                    <span className="whitespace-nowrap text-[9px] text-[#B5BAC1]">
                      {formatVisionFrameTime(frame.timestamp, { includeSeconds: false })}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Footer: Exact Frame Metadata + Zoom Controls */}
          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div
                data-testid="vision-timeline-meta"
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 font-mono text-[11px] tabular-nums text-[#DBDEE1]"
              >
                {activeFrame.source === 'camera' ? (
                  <Camera className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                ) : (
                  <Monitor className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                )}
                <span className="truncate">{formatVisionFrameMeta(activeFrame)}</span>
              </div>
              {activeFrameContextState === 'in_context' && (
                <span
                  data-testid="vision-timeline-context-badge"
                  title="Still inside active live context"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#23A55A]/40 bg-[#14261B]/90 px-1.5 py-0.5 text-[10px] font-medium text-[#7BF2A4] whitespace-nowrap"
                >
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                  <span>In AI context</span>
                </span>
              )}
              {activeFrameContextState === 'prior_call' && (
                <span
                  data-testid="vision-timeline-context-badge"
                  title={activeFrameContextTooltip ?? undefined}
                  className="inline-flex shrink-0 items-center rounded-md border border-hairline/90 bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-[#B5BAC1] whitespace-nowrap"
                >
                  Prior call · AI can&apos;t see
                </span>
              )}
              {activeFrameContextState === 'likely_trimmed' && (
                <span
                  data-testid="vision-timeline-context-badge"
                  title={activeFrameContextTooltip ?? undefined}
                  className="inline-flex shrink-0 items-center rounded-md border border-[#F0B232]/45 bg-[#2A2213]/95 px-1.5 py-0.5 text-[10px] font-medium text-[#FFD88A] whitespace-nowrap"
                >
                  Trimmed · AI can&apos;t see
                </span>
              )}
              <span className="hidden text-[11px] text-[#6D717A] lg:inline">
                ←/→ scrub · Scroll or pinch to zoom · Drag to pan · Esc to close
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={resetZoomToFit}
                aria-pressed={isAtFit}
                className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  isAtFit
                    ? 'border-[#5865F2]/60 bg-[#5865F2]/20 text-[#D8DCFF]'
                    : 'border-hairline bg-elevated text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
                }`}
              >
                Fit
              </button>

              <div
                role="group"
                aria-label="Zoom presets"
                className="inline-flex items-center rounded-lg border border-hairline bg-canvas p-0.5 font-mono text-[11px] tabular-nums"
              >
                {VISION_ZOOM_PRESETS.map((preset) => {
                  const isPresetActive = Math.abs(zoom - preset) < 0.01;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => applyZoom(preset)}
                      aria-pressed={isPresetActive}
                      className={`rounded-md px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                        isPresetActive
                          ? 'bg-elevated-2 text-[#F2F3F5]'
                          : 'text-[#80848E] hover:text-[#DBDEE1]'
                      }`}
                    >
                      {formatVisionZoomPercent(preset)}
                    </button>
                  );
                })}
              </div>

              <div
                role="group"
                aria-label="Zoom step controls"
                className="inline-flex items-center rounded-lg border border-hairline bg-elevated"
              >
                <button
                  type="button"
                  onClick={() => applyZoom(stepVisionZoom(zoom, 'out'))}
                  disabled={zoom <= VISION_ZOOM_MIN}
                  aria-label="Zoom out"
                  title="Zoom out (-)"
                  className="inline-flex h-7 w-7 items-center justify-center text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-35"
                >
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={resetZoomToFit}
                  title="Click to reset zoom to Fit (100%)"
                  className="min-w-[46px] border-x border-hairline px-1.5 text-center font-mono text-[11px] font-medium tabular-nums text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white"
                >
                  {formatVisionZoomPercent(zoom)}
                </button>
                <button
                  type="button"
                  onClick={() => applyZoom(stepVisionZoom(zoom, 'in'))}
                  disabled={zoom >= VISION_ZOOM_MAX}
                  aria-label="Zoom in"
                  title="Zoom in (+)"
                  className="inline-flex h-7 w-7 items-center justify-center text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-35"
                >
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </footer>
        </>
      )}
    </dialog>
  );
}
