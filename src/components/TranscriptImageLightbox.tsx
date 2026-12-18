import { Image as ImageIcon, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  clampVisionPan,
  clampVisionZoom,
  estimateBase64ByteSize,
  formatByteSizeKb,
  formatVisionZoomPercent,
  stepVisionZoom,
  VISION_ZOOM_MAX,
  VISION_ZOOM_MIN,
  VISION_ZOOM_PRESETS,
} from '../utils/imageFrame';
import type { VisionPanOffset } from '../utils/imageFrame';

export interface TranscriptLightboxImage {
  src: string;
  captionLabel: string;
  speakerLabel: string;
  timestampMs: number;
}

interface TranscriptImageLightboxProps {
  image: TranscriptLightboxImage | null;
  onClose: () => void;
}

function getPointerDistance(
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function formatLightboxTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function TranscriptImageLightbox({
  image,
  onClose,
}: TranscriptImageLightboxProps) {
  const [zoom, setZoom] = useState<number>(VISION_ZOOM_MIN);
  const [pan, setPan] = useState<VisionPanOffset>({ x: 0, y: 0 });
  const [isInteracting, setIsInteracting] = useState(false);
  const [naturalDims, setNaturalDims] = useState<{ width: number; height: number } | null>(null);

  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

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

  const isOpen = image !== null;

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

  useEffect(() => {
    setZoom(VISION_ZOOM_MIN);
    setPan({ x: 0, y: 0 });
    setNaturalDims(null);
    setIsInteracting(false);
    activePointersRef.current.clear();
    dragOriginRef.current = null;
    pinchOriginRef.current = null;
  }, [image?.src]);

  // Sync native top-layer <dialog> with open state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Ignore if already open or detached during teardown
        }
      }
    } else if (dialog.open) {
      try {
        dialog.close();
      } catch {
        // Ignore close errors
      }
    }
  }, [isOpen]);

  // Non-passive mouse-wheel zoom inside fullscreen stage so preventDefault() never warns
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

  const handleStagePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const stage = stageRef.current;
    if (!stage) return;

    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture errors on synthetic events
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
      if (event.key === '+' || event.key === '=') {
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
    [applyZoom, resetZoomToFit]
  );

  // Fallback light-dismiss when clicking ::backdrop in browsers lacking native `closedby="any"`
  const handleDialogPointerDown = useCallback((event: ReactPointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const rect = dialog.getBoundingClientRect();
    const isOutside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    backdropPressedOutsideRef.current = isOutside;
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

  const estimatedBytes = useMemo(
    () => (image?.src.startsWith('data:image/') ? estimateBase64ByteSize(image.src) : 0),
    [image?.src]
  );

  const formattedTime = useMemo(
    () => (image ? formatLightboxTimestamp(image.timestampMs) : ''),
    [image]
  );

  const isAtFit = zoom <= VISION_ZOOM_MIN && pan.x === 0 && pan.y === 0;
  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="transcript-image-lightbox"
      onClose={() => {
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
      className="m-auto h-[calc(100dvh-1.25rem)] w-[calc(100vw-1.25rem)] max-h-[94dvh] max-w-[1320px] flex-col overflow-hidden rounded-2xl border border-[#2F3340] bg-[#0D0E10] p-0 text-[#F2F3F5] shadow-2xl backdrop:bg-black/80 backdrop:backdrop-blur-sm open:flex sm:h-[88dvh] sm:w-[92vw]"
    >
      {image && (
        <>
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2 text-xs sm:text-[13px]">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#5865F2]/35 bg-[#5865F2]/15 text-[#9BA6FA]">
                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h1
                  id={modalTitleId}
                  data-testid="transcript-lightbox-caption"
                  className="truncate font-semibold text-[#F2F3F5]"
                >
                  {image.captionLabel || 'Shared image'}
                </h1>
                <p className="flex items-center gap-1.5 truncate text-[11px] text-[#8B909A]">
                  <span>{image.speakerLabel}</span>
                  {formattedTime && (
                    <>
                      <span aria-hidden="true" className="text-white/20">
                        ·
                      </span>
                      <time
                        dateTime={new Date(image.timestampMs).toISOString()}
                        className="font-mono tabular-nums"
                      >
                        {formattedTime}
                      </time>
                    </>
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              autoFocus
              onClick={requestClose}
              data-testid="transcript-lightbox-close"
              aria-label="Close image viewer"
              title="Close (Esc)"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </header>

          <div
            ref={stageRef}
            data-testid="transcript-lightbox-stage"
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
                src={image.src}
                alt={image.captionLabel || 'Shared transcript image'}
                draggable={false}
                data-testid="transcript-lightbox-img"
                onLoad={(e) => {
                  const el = e.currentTarget;
                  if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                    setNaturalDims({ width: el.naturalWidth, height: el.naturalHeight });
                  }
                }}
                className="pointer-events-none max-h-full max-w-full rounded-lg object-contain ring-1 ring-[#2B2D31]"
              />
            </div>
          </div>

          <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2">
              {(naturalDims || estimatedBytes > 0) && (
                <div
                  data-testid="transcript-lightbox-meta"
                  className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-2.5 py-1 font-mono text-[11px] tabular-nums text-[#DBDEE1]"
                >
                  {naturalDims && (
                    <span>
                      {naturalDims.width}×{naturalDims.height}
                    </span>
                  )}
                  {naturalDims && estimatedBytes > 0 && (
                    <span aria-hidden="true" className="text-white/25">
                      ·
                    </span>
                  )}
                  {estimatedBytes > 0 && <span>{formatByteSizeKb(estimatedBytes)}</span>}
                </div>
              )}
              <span className="hidden text-[11px] text-[#6D717A] lg:inline">
                Scroll or pinch to zoom · Drag to pan · Double-click to toggle 200% · Esc to close
              </span>
            </div>

            <div
              data-testid="transcript-lightbox-zoom-controls"
              className="flex flex-wrap items-center gap-1.5"
            >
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
                  data-testid="transcript-lightbox-zoom-readout"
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
