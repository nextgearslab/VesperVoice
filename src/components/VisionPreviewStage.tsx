import {
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crop,
  Download,
  Eye,
  History,
  Maximize2,
  Monitor,
  PanelRight,
  Paperclip,
  RefreshCw,
  Rows2,
  Square,
  SwitchCamera,
  Video,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  clampVisionPan,
  clampVisionZoom,
  DEFAULT_LIVE_VISION_CADENCE_SEC,
  formatByteSizeKb,
  formatVisionSkippedSummary,
  formatVisionZoomPercent,
  getRenderedMediaContentRect,
  LIVE_VISION_CADENCE_OPTIONS,
  normalizePointerCropRect,
  stepVisionZoom,
  translateCropRect,
  VISION_ZOOM_MAX,
  VISION_ZOOM_MIN,
  VISION_ZOOM_PRESETS,
} from '../utils/imageFrame';
import type {
  CameraFacingMode,
  LiveVisionCadenceSec,
  NormalizedCropRect,
  PointerPoint,
  RenderedMediaContentRect,
  TransmittedVisionFrame,
  VisionPanOffset,
  VisionWatchSource,
} from '../utils/imageFrame';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  classifyVisionFrameContextState,
  computeHorizontalWheelScrollDelta,
  copyVisionFrameAsPng,
  EMPTY_VISION_HISTORY,
  formatVisionFrameMeta,
  formatVisionFrameTime,
  getVisionFrameContextTooltip,
  isFilmstripNearEnd,
  resolveSelectedVisionFrame,
  saveVisionFrameToFile,
  shouldAutoScrollFilmstripOnNewFrame,
  stepVisionFrameScrub,
} from '../utils/visionHistory';
import type {
  VisionFrameActionTarget,
  VisionFrameContextState,
  VisionHistoryFrame,
} from '../utils/visionHistory';
import {
  detectIsMobileOrTouchDevice,
  formatVisionSourceLabel,
  mapDisplayCropToSourceCrop,
  mapSourceCropToDisplayCrop,
  resizeCropRect,
  shouldMirrorCameraPreview,
  shouldShowCameraFlipButton,
} from '../utils/visionCamera';
import type { CropResizeHandle } from '../utils/visionCamera';

type PreviewMode = 'live' | 'ai-frame';

interface VisionPreviewStageProps {
  watchSource: VisionWatchSource;
  watchStream: MediaStream | null;
  watchTrackLabel: string;
  cameraFacingMode: CameraFacingMode;
  hasMultipleCameras?: boolean;
  lastSentFrame: TransmittedVisionFrame | null;
  skippedFrameCount?: number;
  visionFrames?: readonly VisionHistoryFrame[];
  voiceMode: VoiceEngineMode;
  watchNextFrameSeconds: number | null;
  visionCadenceSec?: LiveVisionCadenceSec;
  visionCropRect?: NormalizedCropRect | null;
  onChangeVisionCropRect?: (next: NormalizedCropRect | null) => void;
  isCallActive?: boolean;
  sessionStartedAtMs?: number | null;
  lastCompressionAtMs?: number | null;
  onChangeVisionCadence?: (nextSec: LiveVisionCadenceSec) => void;
  onSwitchScreen: () => void;
  onFlipCamera: () => void;
  onStopSharing: () => void;
  onClearVisionHistory?: () => void;
  onOpenVisionTimeline?: () => void;
  onAttachFrame?: (frame: VisionFrameActionTarget) => void;
  onNotifyToast?: (message: string) => void;
  isDockedRight?: boolean;
  onToggleDockRight?: () => void;
  highThinkingWarning?: boolean;
}

function getPointerDistance(
  a: { x: number; y: number },
  b: { x: number; y: number }
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export const VisionPreviewStage = memo(function VisionPreviewStage({
  watchSource,
  watchStream,
  watchTrackLabel,
  cameraFacingMode,
  hasMultipleCameras = false,
  lastSentFrame,
  skippedFrameCount = 0,
  visionFrames = EMPTY_VISION_HISTORY,
  voiceMode,
  watchNextFrameSeconds,
  visionCadenceSec = DEFAULT_LIVE_VISION_CADENCE_SEC,
  visionCropRect = null,
  onChangeVisionCropRect,
  isCallActive = true,
  sessionStartedAtMs = null,
  lastCompressionAtMs = null,
  onChangeVisionCadence,
  onSwitchScreen,
  onFlipCamera,
  onStopSharing,
  onClearVisionHistory,
  onOpenVisionTimeline,
  onAttachFrame,
  onNotifyToast,
  isDockedRight = false,
  onToggleDockRight,
  highThinkingWarning = false,
}: VisionPreviewStageProps) {
  const [viewMode, setViewMode] = useState<PreviewMode>('live');
  const [isMinimized, setIsMinimized] = useState(false);
  const effectiveMinimized = !isDockedRight && isMinimized;
  const [isExpanded, setIsExpanded] = useState(false);
  const [filmstripExpanded, setFilmstripExpanded] = useState(true);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [copiedFrameKey, setCopiedFrameKey] = useState<string | null>(null);
  const [copyingFrame, setCopyingFrame] = useState(false);
  const [framePulseActive, setFramePulseActive] = useState(false);
  const [zoom, setZoom] = useState<number>(VISION_ZOOM_MIN);
  const [pan, setPan] = useState<VisionPanOffset>({ x: 0, y: 0 });
  const [isInteracting, setIsInteracting] = useState(false);
  const [isEditingCrop, setIsEditingCrop] = useState(false);
  const [isDraggingCropBox, setIsDraggingCropBox] = useState(false);
  const [isMobileOrTouch, setIsMobileOrTouch] = useState<boolean>(() =>
    detectIsMobileOrTouchDevice()
  );
  const [cropDraft, setCropDraft] = useState<{
    rect: NormalizedCropRect;
    isValidSize: boolean;
    isMove?: boolean;
    isResize?: boolean;
  } | null>(null);
  const [liveContentRect, setLiveContentRect] = useState<RenderedMediaContentRect>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [modalContentRect, setModalContentRect] = useState<RenderedMediaContentRect>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  const modalTitleId = useId();
  const inlineBodyRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const modalVideoWrapperRef = useRef<HTMLDivElement | null>(null);
  const suppressNextPreviewClickUntilRef = useRef<number>(0);
  const cropDragRef = useRef<{
    mode: 'draw' | 'move' | 'resize';
    resizeHandle?: CropResizeHandle;
    pointerId: number;
    startPt: PointerPoint;
    contentRect: RenderedMediaContentRect;
    baseDisplayCrop: NormalizedCropRect | null;
    hasMoved: boolean;
  } | null>(null);
  const modalVideoRef = useRef<HTMLVideoElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inlineFilmstripRef = useRef<HTMLDivElement | null>(null);
  const modalFilmstripRef = useRef<HTMLDivElement | null>(null);
  const inlineNearEndRef = useRef<boolean>(true);
  const modalNearEndRef = useRef<boolean>(true);
  const lastSeqRef = useRef<number>(0);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  // Live refs for smooth pointer drag & pinch-to-zoom without re-binding listeners
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const panRef = useRef<VisionPanOffset>(pan);
  panRef.current = pan;
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragOriginRef = useRef<{ pointerId: number; startX: number; startY: number; basePan: VisionPanOffset } | null>(null);
  const pinchOriginRef = useRef<{ initialDistance: number; baseZoom: number } | null>(null);
  const backdropPressedOutsideRef = useRef(false);

  const isDuplex = voiceMode === 'duplex1';
  const canCropLive = !isDuplex && Boolean(onChangeVisionCropRect);
  const isCamera = watchSource === 'camera';
  const hasCrop = Boolean(visionCropRect);
  const showFlipCamera = shouldShowCameraFlipButton({ watchSource, hasMultipleCameras });
  const shouldMirrorLive = shouldMirrorCameraPreview({
    watchSource,
    cameraFacingMode,
    hasMultipleCameras,
    isMobileOrTouchDevice: isMobileOrTouch,
    isEditingCrop,
  });
  const shouldMirrorModalLive = shouldMirrorCameraPreview({
    watchSource,
    cameraFacingMode,
    hasMultipleCameras,
    isMobileOrTouchDevice: isMobileOrTouch,
    isEditingCrop: false,
  });

  // Track mobile/touch pointer transitions cleanly so desktop never mirrors
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setIsMobileOrTouch(detectIsMobileOrTouchDevice());
    update();
    window.addEventListener('resize', update);
    const mq =
      typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
    if (mq && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => {
        window.removeEventListener('resize', update);
        mq.removeEventListener('change', update);
      };
    }
    return () => {
      window.removeEventListener('resize', update);
    };
  }, []);

  const measureLiveContentRect = useCallback((): RenderedMediaContentRect => {
    const container = inlineBodyRef.current;
    const video = videoRef.current;
    if (!container || !video) {
      const empty = { left: 0, top: 0, width: 0, height: 0 };
      setLiveContentRect(empty);
      return empty;
    }
    const containerBox = container.getBoundingClientRect();
    const videoBox = video.getBoundingClientRect();
    const mediaW = video.videoWidth;
    const mediaH = video.videoHeight;
    const inner = getRenderedMediaContentRect(videoBox.width, videoBox.height, mediaW, mediaH);
    const measured: RenderedMediaContentRect =
      inner.width > 0 && inner.height > 0
        ? {
            left: videoBox.left - containerBox.left + inner.left,
            top: videoBox.top - containerBox.top + inner.top,
            width: inner.width,
            height: inner.height,
          }
        : { left: 0, top: 0, width: 0, height: 0 };
    setLiveContentRect((prev) =>
      Math.abs(prev.left - measured.left) < 0.5 &&
      Math.abs(prev.top - measured.top) < 0.5 &&
      Math.abs(prev.width - measured.width) < 0.5 &&
      Math.abs(prev.height - measured.height) < 0.5
        ? prev
        : measured
    );
    return measured;
  }, []);

  // Measure untransformed modal video content rect inside modalVideoWrapperRef so the
  // active crop outline scales and pans in exact lockstep with zoom/pan transforms
  const measureModalContentRect = useCallback((): RenderedMediaContentRect => {
    const wrapper = modalVideoWrapperRef.current;
    const video = modalVideoRef.current;
    if (!wrapper || !video) {
      const empty = { left: 0, top: 0, width: 0, height: 0 };
      setModalContentRect(empty);
      return empty;
    }
    const measured = getRenderedMediaContentRect(
      wrapper.clientWidth,
      wrapper.clientHeight,
      video.videoWidth,
      video.videoHeight
    );
    setModalContentRect((prev) =>
      Math.abs(prev.left - measured.left) < 0.5 &&
      Math.abs(prev.top - measured.top) < 0.5 &&
      Math.abs(prev.width - measured.width) < 0.5 &&
      Math.abs(prev.height - measured.height) < 0.5
        ? prev
        : measured
    );
    return measured;
  }, []);

  // Re-measure exact object-contain video rectangle on resize (e.g. Dock Right divider drag)
  useEffect(() => {
    if (effectiveMinimized || isExpanded || viewMode !== 'live') return;
    if (!visionCropRect && !isEditingCrop) return;
    measureLiveContentRect();
    const container = inlineBodyRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measureLiveContentRect();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [
    effectiveMinimized,
    isEditingCrop,
    isDockedRight,
    isExpanded,
    measureLiveContentRect,
    viewMode,
    visionCropRect,
    watchStream,
  ]);

  // Re-measure modal object-contain video rect whenever Expand modal is open on Live Video with an active crop
  useEffect(() => {
    if (!isExpanded || viewMode !== 'live' || !visionCropRect) return;
    measureModalContentRect();
    const rafId = window.requestAnimationFrame(() => {
      measureModalContentRect();
    });
    const wrapper = modalVideoWrapperRef.current;
    if (!wrapper || typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(rafId);
    }
    const observer = new ResizeObserver(() => {
      measureModalContentRect();
    });
    observer.observe(wrapper);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isExpanded, measureModalContentRect, viewMode, visionCropRect, watchStream]);

  const finishCropEditing = useCallback(() => {
    cropDragRef.current = null;
    setCropDraft(null);
    setIsDraggingCropBox(false);
    setIsEditingCrop(false);
    if (visionCropRect) {
      setViewMode('ai-frame');
      setSelectedFrameId(null);
    }
  }, [visionCropRect]);

  // Esc cancels crop edit mode cleanly; Enter confirms and switches to AI Frame when a crop is set
  useEffect(() => {
    if (!isEditingCrop) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cropDragRef.current = null;
        setCropDraft(null);
        setIsDraggingCropBox(false);
        setIsEditingCrop(false);
      } else if (event.key === 'Enter' && visionCropRect && !cropDragRef.current) {
        event.preventDefault();
        finishCropEditing();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [finishCropEditing, isEditingCrop, visionCropRect]);

  // Exit crop edit mode cleanly when switching to AI Frame, Duplex 1, or fullscreen viewer
  useEffect(() => {
    if (!canCropLive || viewMode !== 'live' || isExpanded) {
      cropDragRef.current = null;
      setCropDraft(null);
      setIsDraggingCropBox(false);
      setIsEditingCrop(false);
    }
  }, [canCropLive, isExpanded, viewMode]);

  const toContainerPoint = useCallback((clientX: number, clientY: number): PointerPoint => {
    const container = inlineBodyRef.current;
    if (!container) return { x: 0, y: 0 };
    const box = container.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  }, []);

  const lockedDisplayCrop: NormalizedCropRect | null = visionCropRect
    ? mapSourceCropToDisplayCrop(visionCropRect, shouldMirrorLive)
    : null;

  const modalDisplayCrop: NormalizedCropRect | null = visionCropRect
    ? mapSourceCropToDisplayCrop(visionCropRect, shouldMirrorModalLive)
    : null;

  const suppressNextPreviewClick = useCallback(() => {
    suppressNextPreviewClickUntilRef.current = Date.now() + 300;
  }, []);

  const isPreviewClickSuppressed = useCallback(() => {
    return Date.now() < suppressNextPreviewClickUntilRef.current;
  }, []);

  const isPointInsideDisplayCrop = useCallback(
    (
      pt: PointerPoint,
      contentRect: RenderedMediaContentRect,
      crop: NormalizedCropRect | null
    ): boolean => {
      if (!crop || contentRect.width <= 0 || contentRect.height <= 0) return false;
      const left = contentRect.left + crop.x * contentRect.width;
      const top = contentRect.top + crop.y * contentRect.height;
      const right = left + crop.w * contentRect.width;
      const bottom = top + crop.h * contentRect.height;
      return pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom;
    },
    []
  );

  const handleCropResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, handle: CropResizeHandle) => {
      if (!isEditingCrop || viewMode !== 'live' || !onChangeVisionCropRect || !canCropLive) return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      if (!lockedDisplayCrop) return;

      const contentRect = measureLiveContentRect();
      if (contentRect.width <= 0 || contentRect.height <= 0) return;

      event.preventDefault();
      event.stopPropagation();
      suppressNextPreviewClick();

      const startPt = toContainerPoint(event.clientX, event.clientY);
      cropDragRef.current = {
        mode: 'resize',
        resizeHandle: handle,
        pointerId: event.pointerId,
        startPt,
        contentRect,
        baseDisplayCrop: lockedDisplayCrop,
        hasMoved: false,
      };
      setCropDraft(null);
      setIsDraggingCropBox(true);
      try {
        inlineBodyRef.current?.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors on synthetic events
      }
    },
    [
      canCropLive,
      isEditingCrop,
      lockedDisplayCrop,
      measureLiveContentRect,
      onChangeVisionCropRect,
      suppressNextPreviewClick,
      toContainerPoint,
      viewMode,
    ]
  );

  const handleCropPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isEditingCrop || viewMode !== 'live' || !onChangeVisionCropRect || !canCropLive) return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;

      const contentRect = measureLiveContentRect();
      if (contentRect.width <= 0 || contentRect.height <= 0) return;
      const startPt = toContainerPoint(event.clientX, event.clientY);
      const insideLockedBox = isPointInsideDisplayCrop(startPt, contentRect, lockedDisplayCrop);

      event.preventDefault();
      event.stopPropagation();
      suppressNextPreviewClick();

      const mode: 'draw' | 'move' = insideLockedBox && lockedDisplayCrop ? 'move' : 'draw';
      cropDragRef.current = {
        mode,
        pointerId: event.pointerId,
        startPt,
        contentRect,
        baseDisplayCrop: mode === 'move' ? lockedDisplayCrop : null,
        hasMoved: false,
      };
      setCropDraft(null);
      if (mode === 'move') {
        setIsDraggingCropBox(true);
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Ignore capture errors on synthetic events
      }
    },
    [
      canCropLive,
      isEditingCrop,
      isPointInsideDisplayCrop,
      lockedDisplayCrop,
      measureLiveContentRect,
      onChangeVisionCropRect,
      suppressNextPreviewClick,
      toContainerPoint,
      viewMode,
    ]
  );

  const handleCropPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = cropDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const endPt = toContainerPoint(event.clientX, event.clientY);
      const dxPx = endPt.x - drag.startPt.x;
      const dyPx = endPt.y - drag.startPt.y;
      const movedDistance = Math.hypot(dxPx, dyPx);

      if (!drag.hasMoved && movedDistance > 3) {
        drag.hasMoved = true;
        suppressNextPreviewClick();
        if (drag.mode === 'move' || drag.mode === 'resize') {
          setIsDraggingCropBox(true);
        }
      }

      if (drag.mode === 'resize' && drag.baseDisplayCrop && drag.resizeHandle) {
        event.preventDefault();
        event.stopPropagation();
        const resized = resizeCropRect(
          drag.baseDisplayCrop,
          drag.resizeHandle,
          dxPx / drag.contentRect.width,
          dyPx / drag.contentRect.height
        );
        setCropDraft({
          rect: resized,
          isValidSize: true,
          isResize: true,
        });
        return;
      }

      if (drag.mode === 'move' && drag.baseDisplayCrop) {
        if (!drag.hasMoved) return;
        event.preventDefault();
        event.stopPropagation();
        const moved = translateCropRect(
          drag.baseDisplayCrop,
          dxPx / drag.contentRect.width,
          dyPx / drag.contentRect.height
        );
        setCropDraft({
          rect: moved,
          isValidSize: true,
          isMove: true,
        });
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      const previewRect = normalizePointerCropRect(drag.startPt, endPt, drag.contentRect, 0.001);
      if (!previewRect) {
        setCropDraft(null);
        return;
      }
      const validRect = normalizePointerCropRect(drag.startPt, endPt, drag.contentRect);
      setCropDraft({
        rect: previewRect,
        isValidSize: validRect !== null,
        isMove: false,
      });
    },
    [suppressNextPreviewClick, toContainerPoint]
  );

  const handleCropPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = cropDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      cropDragRef.current = null;
      setCropDraft(null);
      setIsDraggingCropBox(false);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors on synthetic events
      }

      event.preventDefault();
      event.stopPropagation();
      suppressNextPreviewClick();

      if (event.type === 'pointercancel') {
        return;
      }

      const endPt = toContainerPoint(event.clientX, event.clientY);
      const dxPx = endPt.x - drag.startPt.x;
      const dyPx = endPt.y - drag.startPt.y;

      if (drag.mode === 'resize' && drag.baseDisplayCrop && drag.resizeHandle) {
        if (drag.hasMoved && onChangeVisionCropRect) {
          const resizedDisplay = resizeCropRect(
            drag.baseDisplayCrop,
            drag.resizeHandle,
            dxPx / drag.contentRect.width,
            dyPx / drag.contentRect.height
          );
          onChangeVisionCropRect(mapDisplayCropToSourceCrop(resizedDisplay, shouldMirrorLive));
        }
        return;
      }

      if (drag.mode === 'move' && drag.baseDisplayCrop) {
        if (drag.hasMoved && onChangeVisionCropRect) {
          const movedDisplay = translateCropRect(
            drag.baseDisplayCrop,
            dxPx / drag.contentRect.width,
            dyPx / drag.contentRect.height
          );
          onChangeVisionCropRect(mapDisplayCropToSourceCrop(movedDisplay, shouldMirrorLive));
        }
        return;
      }

      // Draw mode: update crop and stay in Crop Edit Mode so user can fine-tune or click Done
      const rawCrop = normalizePointerCropRect(drag.startPt, endPt, drag.contentRect);
      if (rawCrop && onChangeVisionCropRect) {
        onChangeVisionCropRect(mapDisplayCropToSourceCrop(rawCrop, shouldMirrorLive));
      }
    },
    [onChangeVisionCropRect, shouldMirrorLive, suppressNextPreviewClick, toContainerPoint]
  );

  const handleToggleCropMode = useCallback(() => {
    if (!canCropLive) return;
    setIsMinimized(false);
    if (isEditingCrop) {
      finishCropEditing();
      return;
    }
    setViewMode('live');
    setSelectedFrameId(null);
    setIsEditingCrop(true);
  }, [canCropLive, finishCropEditing, isEditingCrop]);

  const handleResetCrop = useCallback(() => {
    cropDragRef.current = null;
    setCropDraft(null);
    setIsDraggingCropBox(false);
    setIsEditingCrop(false);
    suppressNextPreviewClick();
    onChangeVisionCropRect?.(null);
  }, [onChangeVisionCropRect, suppressNextPreviewClick]);
  const resolvedSelection = resolveSelectedVisionFrame(visionFrames, selectedFrameId);
  const activeHistoryFrame = resolvedSelection.frame;
  const isInspectingHistory =
    viewMode === 'ai-frame' && selectedFrameId !== null && activeHistoryFrame !== null;
  const hasVisionFrames = visionFrames.length > 0;
  const latestHistoryFrame = hasVisionFrames ? visionFrames[visionFrames.length - 1] : null;
  const latestHistoryFrameId = latestHistoryFrame?.id ?? null;
  const activeHistoryFrameIdRef = useRef<string | null>(activeHistoryFrame?.id ?? null);
  activeHistoryFrameIdRef.current = activeHistoryFrame?.id ?? null;
  const liveFollowStateRef = useRef({
    selectedFrameId,
    viewMode,
    effectiveMinimized,
    filmstripExpanded,
    isExpanded,
  });
  liveFollowStateRef.current = {
    selectedFrameId,
    viewMode,
    effectiveMinimized,
    filmstripExpanded,
    isExpanded,
  };
  const displayedFrameDataUrl = activeHistoryFrame?.dataUrl ?? lastSentFrame?.dataUrl ?? null;
  const displayedFrameAlt = activeHistoryFrame
    ? `Transmitted ${activeHistoryFrame.width} by ${activeHistoryFrame.height} JPEG frame #${activeHistoryFrame.frameNumber}`
    : lastSentFrame
      ? `Transmitted ${lastSentFrame.width} by ${lastSentFrame.height} JPEG frame`
      : 'Transmitted JPEG frame';
  const displayedFrameMeta = activeHistoryFrame
    ? formatVisionFrameMeta(activeHistoryFrame)
    : lastSentFrame
      ? `#${lastSentFrame.seq} · ${isCamera ? 'Camera' : 'Screen'} · ${formatVisionFrameTime(lastSentFrame.sentAt)} · ${lastSentFrame.width}×${lastSentFrame.height} · ${formatByteSizeKb(lastSentFrame.byteSize)}`
      : null;
  const contextOptions = {
    isCallActive,
    sessionStartedAtMs,
    lastCompressionAtMs,
  };
  const activeFrameTimestamp = activeHistoryFrame?.timestamp ?? lastSentFrame?.sentAt ?? null;
  const activeFrameContextState: VisionFrameContextState =
    activeFrameTimestamp !== null
      ? classifyVisionFrameContextState(activeFrameTimestamp, contextOptions)
      : 'in_context';
  const activeFrameContextTooltip = getVisionFrameContextTooltip(activeFrameContextState);
  const renderContextBadge = (state: VisionFrameContextState, testId?: string) => {
    if (state === 'in_context') return null;
    const tooltip = getVisionFrameContextTooltip(state) ?? undefined;
    if (state === 'prior_call') {
      return (
        <span
          data-testid={testId}
          title={tooltip}
          className="inline-flex shrink-0 items-center rounded-md border border-hairline/90 bg-elevated/95 px-1.5 py-0.5 font-sans text-[10px] font-medium text-[#B5BAC1] backdrop-blur-md whitespace-nowrap"
        >
          Prior call
        </span>
      );
    }
    return (
      <span
        data-testid={testId}
        title={tooltip}
        className="inline-flex shrink-0 items-center rounded-md border border-[#F0B232]/45 bg-[#2A2213]/95 px-1.5 py-0.5 font-sans text-[10px] font-medium text-[#FFD88A] backdrop-blur-md whitespace-nowrap"
      >
        ~ Likely trimmed
      </span>
    );
  };

  // Auto-unminimize when docking to the right pane so the dedicated split column never collapses empty
  useEffect(() => {
    if (isDockedRight) {
      setIsMinimized(false);
    }
  }, [isDockedRight]);

  // Clear stale selection if vision history is emptied externally
  useEffect(() => {
    if (!hasVisionFrames && selectedFrameId !== null) {
      setSelectedFrameId(null);
    }
  }, [hasVisionFrames, selectedFrameId]);

  const scrollStripToSelection = useCallback(
    (strip: HTMLDivElement | null, nearEndRef: { current: boolean }) => {
      if (!strip) return;
      if (selectedFrameId === null) {
        strip.scrollLeft = strip.scrollWidth;
        nearEndRef.current = true;
        return;
      }
      const targetId = activeHistoryFrameIdRef.current;
      if (!targetId) return;
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(targetId)
          : targetId;
      const tile = strip.querySelector<HTMLElement>(`[data-vision-tile-id="${escapedId}"]`);
      if (tile && typeof tile.scrollIntoView === 'function') {
        tile.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      nearEndRef.current = isFilmstripNearEnd(strip.scrollLeft, strip.clientWidth, strip.scrollWidth);
    },
    [selectedFrameId]
  );

  // Scroll inline filmstrip only on explicit navigation/open/mode changes (never on background frame arrivals)
  useEffect(() => {
    if (!effectiveMinimized && viewMode === 'ai-frame' && filmstripExpanded && hasVisionFrames) {
      scrollStripToSelection(inlineFilmstripRef.current, inlineNearEndRef);
    }
  }, [
    effectiveMinimized,
    filmstripExpanded,
    hasVisionFrames,
    scrollStripToSelection,
    viewMode,
  ]);

  // Scroll fullscreen modal filmstrip only on explicit navigation/open/mode changes
  useEffect(() => {
    if (isExpanded && viewMode === 'ai-frame' && hasVisionFrames) {
      scrollStripToSelection(modalFilmstripRef.current, modalNearEndRef);
    }
  }, [hasVisionFrames, isExpanded, scrollStripToSelection, viewMode]);

  // On new live frame arrival, only follow the rightmost live end if NOT inspecting history AND already near live end
  useEffect(() => {
    if (!latestHistoryFrameId) return;
    const state = liveFollowStateRef.current;
    if (state.viewMode !== 'ai-frame') return;

    if (!state.effectiveMinimized && state.filmstripExpanded) {
      const strip = inlineFilmstripRef.current;
      if (
        strip &&
        shouldAutoScrollFilmstripOnNewFrame({
          selectedFrameId: state.selectedFrameId,
          wasNearLiveEnd: inlineNearEndRef.current,
        })
      ) {
        strip.scrollLeft = strip.scrollWidth;
      }
    }

    if (state.isExpanded) {
      const strip = modalFilmstripRef.current;
      if (
        strip &&
        shouldAutoScrollFilmstripOnNewFrame({
          selectedFrameId: state.selectedFrameId,
          wasNearLiveEnd: modalNearEndRef.current,
        })
      ) {
        strip.scrollLeft = strip.scrollWidth;
      }
    }
  }, [latestHistoryFrameId]);

  // Translate vertical mouse wheel into horizontal scrolling on the inline filmstrip
  useEffect(() => {
    if (effectiveMinimized || viewMode !== 'ai-frame' || !filmstripExpanded || !hasVisionFrames) {
      return;
    }
    const strip = inlineFilmstripRef.current;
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
      inlineNearEndRef.current = isFilmstripNearEnd(
        strip.scrollLeft,
        strip.clientWidth,
        strip.scrollWidth
      );
    };

    strip.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      strip.removeEventListener('wheel', handleWheel);
    };
  }, [effectiveMinimized, filmstripExpanded, hasVisionFrames, viewMode]);

  // Translate vertical mouse wheel into horizontal scrolling on the fullscreen modal filmstrip
  useEffect(() => {
    if (!isExpanded || viewMode !== 'ai-frame' || !hasVisionFrames) return;
    const strip = modalFilmstripRef.current;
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
      modalNearEndRef.current = isFilmstripNearEnd(
        strip.scrollLeft,
        strip.clientWidth,
        strip.scrollWidth
      );
    };

    strip.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      strip.removeEventListener('wheel', handleWheel);
    };
  }, [hasVisionFrames, isExpanded, viewMode]);

  const getStageDimensions = useCallback(() => {
    const el = stageRef.current;
    if (!el) return { width: 800, height: 500 };
    const rect = el.getBoundingClientRect();
    return { width: rect.width || 800, height: rect.height || 500 };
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

  const resetZoomToFit = useCallback(() => {
    setZoom(VISION_ZOOM_MIN);
    setPan({ x: 0, y: 0 });
  }, []);

  const openFullscreen = useCallback(() => {
    setIsMinimized(false);
    setZoom(VISION_ZOOM_MIN);
    setPan({ x: 0, y: 0 });
    setIsExpanded(true);
  }, []);

  const closeFullscreen = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      setIsExpanded(false);
    }
  }, []);

  // Sync native top-layer <dialog> with React isExpanded state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isExpanded) {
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
  }, [isExpanded]);

  // Attach MediaStream to inline <video> only when inline live view is visible and modal is closed
  useEffect(() => {
    if (effectiveMinimized || isExpanded || viewMode !== 'live') return;
    const video = videoRef.current;
    if (!video) return;

    if (watchStream) {
      if (video.srcObject !== watchStream) {
        video.srcObject = watchStream;
      }
      void video.play().catch(() => {});
    } else {
      video.srcObject = null;
    }

    return () => {
      video.srcObject = null;
    };
  }, [watchStream, viewMode, effectiveMinimized, isExpanded]);

  // Attach MediaStream to fullscreen modal <video> when expanded in live view
  useEffect(() => {
    if (!isExpanded || viewMode !== 'live') return;
    const video = modalVideoRef.current;
    if (!video) return;

    if (watchStream) {
      if (video.srcObject !== watchStream) {
        video.srcObject = watchStream;
      }
      void video.play().catch(() => {});
    } else {
      video.srcObject = null;
    }

    return () => {
      video.srcObject = null;
    };
  }, [watchStream, viewMode, isExpanded]);

  // Non-passive mouse-wheel zoom inside fullscreen stage so preventDefault() never warns
  useEffect(() => {
    if (!isExpanded) return;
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
  }, [applyZoom, isExpanded]);

  // Trigger a brief visual pulse every time a 768px JPEG frame is transmitted
  useEffect(() => {
    if (!lastSentFrame || lastSentFrame.seq === lastSeqRef.current) return;
    lastSeqRef.current = lastSentFrame.seq;
    setFramePulseActive(true);
    const timer = window.setTimeout(() => {
      setFramePulseActive(false);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [lastSentFrame]);

  // Re-clamp pan cleanly when switching between Live Video and AI Frame while zoomed
  useEffect(() => {
    if (!isExpanded) return;
    const dims = getStageDimensions();
    setPan((prev) => clampVisionPan(prev, zoomRef.current, dims));
  }, [getStageDimensions, isExpanded, viewMode]);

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

  const scrubVisionHistory = useCallback(
    (direction: 'prev' | 'next') => {
      if (visionFrames.length === 0) return;
      const fromLiveVideo = viewMode === 'live';
      const nextId = stepVisionFrameScrub({
        frames: visionFrames,
        selectedFrameId: fromLiveVideo ? null : selectedFrameId,
        direction,
        allowReturnToLive: true,
        fromLiveVideo,
      });
      if (fromLiveVideo && direction === 'prev') {
        setViewMode('ai-frame');
      }
      setSelectedFrameId(nextId);
      const dims = getStageDimensions();
      setPan((prev) => clampVisionPan(prev, zoomRef.current, dims));
    },
    [getStageDimensions, selectedFrameId, viewMode, visionFrames]
  );

  const handleDialogKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDialogElement>) => {
      if (event.key === 'ArrowLeft' && visionFrames.length > 0) {
        event.preventDefault();
        scrubVisionHistory('prev');
      } else if (event.key === 'ArrowRight' && visionFrames.length > 0) {
        event.preventDefault();
        scrubVisionHistory('next');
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
    [applyZoom, resetZoomToFit, scrubVisionHistory, visionFrames.length]
  );

  // Fallback light-dismiss when clicking the ::backdrop in browsers lacking native `closedby="any"`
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
        closeFullscreen();
      }
      backdropPressedOutsideRef.current = false;
    },
    [closeFullscreen]
  );

  const cadenceLabel = isDuplex
    ? '1 FPS'
    : watchNextFrameSeconds !== null
      ? `Next in ${watchNextFrameSeconds}s`
      : `1 frame / ${visionCadenceSec}s`;

  const actionableFrame: VisionFrameActionTarget | null = activeHistoryFrame
    ? {
        frameNumber: activeHistoryFrame.frameNumber,
        dataUrl: activeHistoryFrame.dataUrl,
        width: activeHistoryFrame.width,
        height: activeHistoryFrame.height,
      }
    : lastSentFrame
      ? {
          frameNumber: lastSentFrame.seq,
          dataUrl: lastSentFrame.dataUrl,
          width: lastSentFrame.width,
          height: lastSentFrame.height,
        }
      : null;
  const actionableFrameKey = actionableFrame
    ? `${actionableFrame.frameNumber}:${actionableFrame.width}x${actionableFrame.height}`
    : null;
  const isCopiedActionable = Boolean(actionableFrameKey && copiedFrameKey === actionableFrameKey);

  const handleCopyModalFrame = useCallback(async () => {
    if (!actionableFrame || !actionableFrameKey || copyingFrame) return;
    setCopyingFrame(true);
    const result = await copyVisionFrameAsPng(actionableFrame.dataUrl);
    setCopyingFrame(false);
    if (result.ok) {
      setCopiedFrameKey(actionableFrameKey);
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        copyFeedbackTimerRef.current = null;
        setCopiedFrameKey(null);
      }, 1600);
      onNotifyToast?.(`Copied frame #${actionableFrame.frameNumber} to clipboard`);
    } else {
      onNotifyToast?.(result.error);
    }
  }, [actionableFrame, actionableFrameKey, copyingFrame, onNotifyToast]);

  const handleSaveModalFrame = useCallback(() => {
    if (!actionableFrame) return;
    const saved = saveVisionFrameToFile(actionableFrame);
    if (saved) {
      onNotifyToast?.(`Saved vesper-frame-${actionableFrame.frameNumber}.jpg`);
    } else {
      onNotifyToast?.('Could not save vision frame.');
    }
  }, [actionableFrame, onNotifyToast]);

  const handleAttachModalFrame = useCallback(() => {
    if (!actionableFrame || !onAttachFrame) return;
    closeFullscreen();
    onAttachFrame(actionableFrame);
  }, [actionableFrame, closeFullscreen, onAttachFrame]);

  const cadenceTooltips: Record<LiveVisionCadenceSec, string> = {
    8: '8s · Chill default (~1.9k tok/min max)',
    4: '4s · Gaming (~3.9k tok/min max)',
    2: '2s · Fast action (~7.7k tok/min max · faster 14k→8k context churn)',
  };

  const renderCadenceSwitcher = (testIdPrefix: 'vision' | 'vision-modal') => {
    if (isDuplex || !onChangeVisionCadence) return null;
    return (
      <div
        role="group"
        aria-label="Live 1 vision capture cadence"
        data-testid={`${testIdPrefix}-cadence-switcher`}
        className="inline-flex shrink-0 items-center rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-mono font-medium tabular-nums"
      >
        {LIVE_VISION_CADENCE_OPTIONS.map((sec) => {
          const isActive = visionCadenceSec === sec;
          const activeClass =
            sec === 2
              ? 'bg-[#F0B232]/20 text-[#FFD88A]'
              : sec === 4
                ? 'bg-[#5865F2]/25 text-[#D8DCFF]'
                : 'bg-elevated-2 text-[#F2F3F5]';
          return (
            <button
              key={sec}
              type="button"
              onClick={() => onChangeVisionCadence(sec)}
              aria-pressed={isActive}
              aria-label={`Capture 1 frame every ${sec} seconds`}
              title={cadenceTooltips[sec]}
              data-testid={`${testIdPrefix}-cadence-${sec}s`}
              className={`rounded-md px-1.5 py-1 transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                isActive ? activeClass : 'text-[#80848E] hover:text-[#DBDEE1]'
              }`}
            >
              {sec}s
            </button>
          );
        })}
      </div>
    );
  };

  const sourceTitle = formatVisionSourceLabel({
    watchSource,
    cameraFacingMode,
    hasMultipleCameras,
  });

  const isAtFit = zoom <= VISION_ZOOM_MIN && pan.x === 0 && pan.y === 0;
  const skippedSummary = formatVisionSkippedSummary(skippedFrameCount);
  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <>
      <section
        aria-label="What Vesper sees preview"
        data-testid="vision-preview-stage"
        data-watch-source={watchSource}
        data-preview-mode={viewMode}
        data-docked-right={isDockedRight ? 'true' : 'false'}
        className={
          isDockedRight
            ? 'flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border border-[#23A55A]/40 bg-sidebar shadow-lg'
            : 'shrink-0 overflow-hidden rounded-2xl border border-[#23A55A]/40 bg-sidebar shadow-lg'
        }
      >
        {/* Compact Header Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              {framePulseActive && (
                <span
                  aria-hidden="true"
                  className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#57F287] opacity-80"
                />
              )}
              <span
                aria-hidden="true"
                className={`relative inline-flex h-2.5 w-2.5 rounded-full transition-colors duration-150 ${
                  framePulseActive ? 'bg-[#57F287]' : 'bg-[#23A55A]'
                }`}
              />
            </span>

            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
              <span className="font-semibold text-[#F2F3F5] whitespace-nowrap">What It Sees</span>
              <span aria-hidden="true" className="text-[#4E5058]">
                ·
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-[#57F287] whitespace-nowrap">
                {isCamera ? (
                  <Camera className="h-3 w-3 shrink-0" aria-hidden="true" />
                ) : (
                  <Monitor className="h-3 w-3 shrink-0" aria-hidden="true" />
                )}
                <span>{sourceTitle}</span>
              </span>
              <span className="hidden font-mono text-[11px] tabular-nums text-[#80848E] sm:inline whitespace-nowrap">
                ({cadenceLabel})
              </span>
              {skippedSummary && (
                <span
                  data-testid="vision-skipped-badge"
                  title="Unchanged ticks skipped by 32×18 perceptual diff (258 tokens/frame saved)"
                  className="inline-flex max-w-full items-center truncate rounded-full border border-[#23A55A]/30 bg-[#14261B]/75 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#8FE8AE] whitespace-nowrap"
                >
                  {skippedSummary}
                </span>
              )}
              {!isDockedRight && watchTrackLabel && (
                <span
                  title={watchTrackLabel}
                  className="hidden max-w-[180px] truncate text-[11px] text-[#6D717A] md:inline"
                >
                  — {watchTrackLabel}
                </span>
              )}
            </div>
          </div>

          {/* Mode Toggle + Controls */}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {/* Live 1 Vision Cadence Switcher (8s | 4s | 2s) — hidden in Duplex 1 */}
            {renderCadenceSwitcher('vision')}

            {/* Live Video / AI Frame View Segmented Toggle */}
            <div
              role="group"
              aria-label="Preview view mode"
              className="inline-flex items-center rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-medium"
            >
              <button
                type="button"
                onClick={() => {
                  setViewMode('live');
                  setSelectedFrameId(null);
                  setIsMinimized(false);
                }}
                aria-pressed={viewMode === 'live'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors whitespace-nowrap ${
                  viewMode === 'live'
                    ? 'bg-elevated-2 text-[#F2F3F5]'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                <Video className="h-3 w-3" aria-hidden="true" />
                <span>Live Video</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('ai-frame');
                  setIsMinimized(false);
                }}
                aria-pressed={viewMode === 'ai-frame'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors whitespace-nowrap ${
                  viewMode === 'ai-frame'
                    ? 'bg-[#5865F2]/25 text-[#D8DCFF]'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                <Eye className="h-3 w-3" aria-hidden="true" />
                <span>AI Frame</span>
              </button>
            </div>

            {/* Switch Screen or Flip Camera (Flip shown ONLY when 2+ videoinput cameras exist) */}
            {isCamera ? (
              showFlipCamera ? (
                <button
                  type="button"
                  onClick={onFlipCamera}
                  data-testid="vision-flip-camera-button"
                  aria-label="Flip front and rear camera"
                  title="Flip between front and rear camera"
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap"
                >
                  <SwitchCamera className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
                  <span className="hidden sm:inline">Flip</span>
                </button>
              ) : null
            ) : (
              <button
                type="button"
                onClick={onSwitchScreen}
                aria-label="Switch shared screen or window"
                title="Switch shared screen or window"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap"
              >
                <RefreshCw className="h-3 w-3 text-[#949BA4]" aria-hidden="true" />
                <span className="hidden sm:inline">Switch</span>
              </button>
            )}

            {/* Live 1 OBS-style Crop / Focus Region Toggle (hidden in Duplex 1) */}
            {canCropLive && (
              <button
                type="button"
                onClick={handleToggleCropMode}
                aria-pressed={isEditingCrop}
                data-testid="vision-crop-toggle"
                aria-label={
                  isEditingCrop
                    ? hasCrop
                      ? 'Finish editing crop and preview AI Frame'
                      : 'Exit crop edit mode'
                    : 'Crop focus region'
                }
                title={
                  isEditingCrop
                    ? hasCrop
                      ? 'Finish crop editing and switch to AI Frame'
                      : 'Exit crop edit mode (Esc)'
                    : 'Crop / zoom the outgoing 768px AI frame onto a region (0 extra tokens)'
                }
                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                  isEditingCrop
                    ? 'border-[#57F287]/65 bg-[#14261B] text-[#8FE8AE] hover:bg-[#1B3324]'
                    : visionCropRect
                      ? 'border-[#23A55A]/45 bg-[#14261B]/65 text-[#B8F5CC] hover:bg-[#1B3324]'
                      : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                }`}
              >
                <Crop className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{isEditingCrop ? 'Editing' : 'Crop'}</span>
              </button>
            )}

            {/* Expand Fullscreen Lightbox */}
            <button
              type="button"
              onClick={openFullscreen}
              data-testid="vision-expand-button"
              aria-label="Expand fullscreen viewer"
              title="Expand fullscreen viewer (zoom & inspect)"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap"
            >
              <Maximize2 className="h-3 w-3 text-[#949BA4]" aria-hidden="true" />
              <span className="hidden md:inline">Expand</span>
            </button>

            {/* Desktop-Only Dock Right / Stack Layout Toggle (>= 1280px / xl:) */}
            {onToggleDockRight && (
              <button
                type="button"
                onClick={onToggleDockRight}
                data-testid="vision-dock-toggle"
                aria-pressed={isDockedRight}
                aria-label={
                  isDockedRight
                    ? 'Return preview to vertical stack'
                    : 'Dock preview to the right'
                }
                title={
                  isDockedRight
                    ? 'Return What It Sees to vertical stack above transcript'
                    : 'Dock What It Sees to the right side of the transcript'
                }
                className={`hidden h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] xl:inline-flex ${
                  isDockedRight
                    ? 'border-[#5865F2]/45 bg-[#5865F2]/15 text-[#D8DCFF] hover:bg-[#5865F2]/25 hover:text-white'
                    : 'border-hairline bg-elevated text-[#DBDEE1] hover:bg-elevated-2 hover:text-white'
                }`}
              >
                {isDockedRight ? (
                  <>
                    <Rows2 className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                    <span>Stack</span>
                  </>
                ) : (
                  <>
                    <PanelRight className="h-3 w-3 text-[#949BA4]" aria-hidden="true" />
                    <span>Dock Right</span>
                  </>
                )}
              </button>
            )}

            {/* Collapse / Show inline preview (stacked mode only) */}
            {!isDockedRight && (
              <button
                type="button"
                onClick={() => setIsMinimized((prev) => !prev)}
                aria-expanded={!isMinimized}
                aria-label={isMinimized ? 'Show inline preview' : 'Collapse inline preview'}
                title={isMinimized ? 'Show inline preview' : 'Collapse inline preview'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5]"
              >
                {isMinimized ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            )}

            {/* Stop Sharing */}
            <button
              type="button"
              onClick={onStopSharing}
              aria-label="Stop sharing"
              title="Stop sharing"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#DA373C]/50 bg-[#2E1A1C] px-2 text-[11px] font-medium text-[#F8D0D2] transition-colors hover:bg-[#3A2023] whitespace-nowrap"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span className="hidden sm:inline">Stop</span>
            </button>
          </div>
        </div>

        {highThinkingWarning && voiceMode === 'live1' && (
          <div
            data-testid="vision-high-thinking-warning"
            className="border-b border-[#F0B232]/25 bg-[#261E0F] px-3.5 py-1.5 text-[11px] font-medium text-[#F6C860]"
          >
            High thinking + continuous vision may hit Free Tier 65k TPM quickly.
          </div>
        )}

        {/* Minimized compact readout strip */}
        {effectiveMinimized && lastSentFrame && (
          <div className="flex items-center justify-between gap-2 bg-[#121316] px-3.5 py-1.5 text-[11px] text-[#949BA4]">
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full transition-colors ${
                  framePulseActive ? 'bg-[#57F287]' : 'bg-[#4E5058]'
                }`}
              />
              <span>
                Last AI frame #{lastSentFrame.seq}: {lastSentFrame.width}×{lastSentFrame.height} JPEG ·{' '}
                {formatByteSizeKb(lastSentFrame.byteSize)}
              </span>
            </span>
            <span className="font-mono tabular-nums text-[#80848E]">{cadenceLabel}</span>
          </div>
        )}

        {/* Inline Preview Body (stacked caps height <= 240px; docked right fills full vertical pane) */}
        {!effectiveMinimized && (
          <>
            <div
              ref={inlineBodyRef}
              role={isEditingCrop && viewMode === 'live' ? 'region' : 'button'}
              tabIndex={0}
              onClick={(e) => {
                if ((isEditingCrop && viewMode === 'live') || isPreviewClickSuppressed()) {
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                openFullscreen();
              }}
              onKeyDown={(e) => {
                if (isEditingCrop && viewMode === 'live') return;
                const target = e.target as HTMLElement | null;
                if (
                  target &&
                  (target.tagName === 'INPUT' ||
                    target.tagName === 'TEXTAREA' ||
                    target.tagName === 'SELECT' ||
                    target.isContentEditable)
                ) {
                  return;
                }
                if (!isExpanded && viewMode === 'ai-frame' && visionFrames.length > 0) {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    e.stopPropagation();
                    scrubVisionHistory('prev');
                    return;
                  }
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    e.stopPropagation();
                    scrubVisionHistory('next');
                    return;
                  }
                }
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openFullscreen();
                }
              }}
              onPointerDown={handleCropPointerDown}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              aria-label={
                isEditingCrop && viewMode === 'live'
                  ? 'Drag a rectangle on the video to set or adjust crop region'
                  : 'Click to expand fullscreen viewer'
              }
              data-testid="vision-preview-body"
              data-crop-mode={isEditingCrop && viewMode === 'live' ? 'true' : 'false'}
              className={
                isDockedRight
                  ? `group relative flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden bg-[#0D0E10] p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] ${
                      isDraggingCropBox
                        ? 'cursor-grabbing touch-none select-none'
                        : isEditingCrop && viewMode === 'live'
                          ? 'cursor-crosshair touch-none select-none'
                          : 'cursor-zoom-in'
                    }`
                  : `group relative flex h-44 sm:h-56 max-h-[240px] w-full items-center justify-center bg-[#0D0E10] p-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#5865F2] ${
                      isDraggingCropBox
                        ? 'cursor-grabbing touch-none select-none'
                        : isEditingCrop && viewMode === 'live'
                          ? 'cursor-crosshair touch-none select-none'
                          : 'cursor-zoom-in'
                    }`
              }
            >
              {viewMode === 'live' ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={measureLiveContentRect}
                  onResize={measureLiveContentRect}
                  data-testid="vision-live-video"
                  className={`pointer-events-none block h-full w-full rounded-lg object-contain ${
                    shouldMirrorLive ? '-scale-x-100' : ''
                  }`}
                />
              ) : displayedFrameDataUrl ? (
                <img
                  src={displayedFrameDataUrl}
                  alt={displayedFrameAlt}
                  data-testid="vision-ai-frame-img"
                  className={`block h-full w-full rounded-lg object-contain transition-shadow duration-200 ${
                    isInspectingHistory
                      ? 'ring-2 ring-[#5865F2]/80'
                      : framePulseActive
                        ? 'ring-2 ring-[#57F287]/80'
                        : 'ring-1 ring-[#2B2D31]'
                  }`}
                />
              ) : (
                <div className="text-xs text-[#80848E]">Waiting for first transmitted JPEG frame...</div>
              )}

              {/* Crop / Focus Region Overlay strictly aligned to rendered object-contain video rect */}
              {viewMode === 'live' &&
                liveContentRect.width > 0 &&
                liveContentRect.height > 0 &&
                (isEditingCrop || lockedDisplayCrop) && (
                  <div
                    aria-hidden={!isEditingCrop}
                    data-testid="vision-crop-overlay-container"
                    className="pointer-events-none absolute overflow-hidden rounded-lg"
                    style={{
                      left: `${liveContentRect.left}px`,
                      top: `${liveContentRect.top}px`,
                      width: `${liveContentRect.width}px`,
                      height: `${liveContentRect.height}px`,
                    }}
                  >
                    {isEditingCrop ? (
                      cropDraft ? (
                        <div
                          data-testid="vision-crop-selection-box"
                          className={`absolute rounded-[3px] ${
                            cropDraft.isMove || cropDraft.isResize
                              ? 'border-2 border-[#57F287] shadow-[0_0_0_9999px_rgba(0,0,0,0.52)]'
                              : cropDraft.isValidSize
                                ? 'border-2 border-[#57F287] shadow-[0_0_0_9999px_rgba(0,0,0,0.58)]'
                                : 'border-2 border-dashed border-[#F0B232] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]'
                          }`}
                          style={{
                            left: `${cropDraft.rect.x * 100}%`,
                            top: `${cropDraft.rect.y * 100}%`,
                            width: `${cropDraft.rect.w * 100}%`,
                            height: `${cropDraft.rect.h * 100}%`,
                          }}
                        />
                      ) : lockedDisplayCrop ? (
                        <div
                          data-testid="vision-crop-edit-box"
                          title="Drag inside to move · Drag corners to resize"
                          className={`pointer-events-auto absolute rounded-[3px] border-2 border-[#57F287] shadow-[0_0_0_9999px_rgba(0,0,0,0.52)] ring-1 ring-black/40 touch-none ${
                            isDraggingCropBox ? 'cursor-grabbing' : 'cursor-grab'
                          }`}
                          style={{
                            left: `${lockedDisplayCrop.x * 100}%`,
                            top: `${lockedDisplayCrop.y * 100}%`,
                            width: `${lockedDisplayCrop.w * 100}%`,
                            height: `${lockedDisplayCrop.h * 100}%`,
                          }}
                        >
                          {(
                            [
                              {
                                handle: 'nw' as const,
                                posClass: '-top-3 -left-3 cursor-nwse-resize',
                                label: 'Resize crop top-left corner',
                              },
                              {
                                handle: 'ne' as const,
                                posClass: '-top-3 -right-3 cursor-nesw-resize',
                                label: 'Resize crop top-right corner',
                              },
                              {
                                handle: 'sw' as const,
                                posClass: '-bottom-3 -left-3 cursor-nesw-resize',
                                label: 'Resize crop bottom-left corner',
                              },
                              {
                                handle: 'se' as const,
                                posClass: '-bottom-3 -right-3 cursor-nwse-resize',
                                label: 'Resize crop bottom-right corner',
                              },
                            ] as const
                          ).map(({ handle, posClass, label }) => (
                            <button
                              key={handle}
                              type="button"
                              aria-label={label}
                              data-testid={`vision-crop-handle-${handle}`}
                              onPointerDown={(e) => handleCropResizePointerDown(e, handle)}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                              }}
                              className={`pointer-events-auto absolute z-10 flex h-6 w-6 items-center justify-center touch-none focus-visible:outline-2 focus-visible:outline-[#57F287] ${posClass}`}
                            >
                              <span
                                aria-hidden="true"
                                className="h-2.5 w-2.5 rounded-[2px] border border-[#0D0E10] bg-[#57F287] shadow-sm"
                              />
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div
                          data-testid="vision-crop-edit-scrim"
                          className="h-full w-full rounded-lg border border-dashed border-[#57F287]/55 bg-black/25"
                        />
                      )
                    ) : lockedDisplayCrop ? (
                      /* Active Crop Applied (NOT editing): subtle thin dashed green outline only, no heavy dark mask */
                      <div
                        data-testid="vision-crop-active-outline"
                        className="pointer-events-none absolute rounded-[3px] border border-dashed border-[#57F287]/80 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
                        style={{
                          left: `${lockedDisplayCrop.x * 100}%`,
                          top: `${lockedDisplayCrop.y * 100}%`,
                          width: `${lockedDisplayCrop.w * 100}%`,
                          height: `${lockedDisplayCrop.h * 100}%`,
                        }}
                      />
                    ) : null}
                  </div>
                )}

              {/* Crop Edit Mode instruction hint */}
              {isEditingCrop && viewMode === 'live' && (
                <div
                  data-testid="vision-crop-hint"
                  className="pointer-events-none absolute bottom-2.5 left-3 max-w-[calc(100%-1.5rem)] truncate rounded-full border border-[#57F287]/45 bg-[#14261B]/92 px-2.5 py-1 text-[10px] font-medium text-[#B8F5CC] backdrop-blur-md"
                >
                  {lockedDisplayCrop
                    ? 'Drag box or corners · Outside to redraw · Done previews AI Frame'
                    : 'Drag on video to select crop region · Esc cancels'}
                </div>
              )}

              {/* Overlay Metadata Pill: Frame-sent pulse + exact dimensions + KB size + direct History bridge */}
              {!(isEditingCrop && viewMode === 'live') &&
                (displayedFrameMeta || (visionFrames.length > 0 && onOpenVisionTimeline)) && (
                  <div className="absolute right-3 bottom-2.5 flex max-w-[calc(100%-1.5rem)] items-center gap-1.5">
                    {displayedFrameMeta && (
                      <div
                        data-testid="vision-frame-meta"
                        className={`pointer-events-none flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] tabular-nums backdrop-blur-md transition-colors duration-200 ${
                          isInspectingHistory
                            ? 'border-[#5865F2]/65 bg-[#181B2C]/92 text-[#D8DCFF]'
                            : framePulseActive
                              ? 'border-[#57F287]/70 bg-[#12261A]/90 text-[#B8F5CC]'
                              : 'border-hairline/90 bg-canvas/85 text-[#DBDEE1]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            isInspectingHistory
                              ? 'bg-[#9BA6FA]'
                              : framePulseActive
                                ? 'bg-[#57F287]'
                                : 'bg-[#23A55A]'
                          }`}
                        />
                        <span className="truncate">
                          {viewMode === 'ai-frame'
                            ? displayedFrameMeta
                            : `AI Frame · ${latestHistoryFrame ? formatVisionFrameMeta(latestHistoryFrame) : displayedFrameMeta}`}
                        </span>
                      </div>
                    )}
                    {visionFrames.length > 0 && onOpenVisionTimeline && (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenVisionTimeline();
                        }}
                        data-testid="vision-open-timeline-bridge"
                        aria-label={`Open vision timeline (${visionFrames.length} frames)`}
                        title="Open full What It Saw timeline"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#5865F2]/45 bg-[#181B2C]/92 px-2 py-1 font-mono text-[10px] font-medium tabular-nums text-[#D8DCFF] backdrop-blur-md transition-colors hover:border-[#5865F2]/75 hover:bg-[#232740] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap"
                      >
                        <History className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>History ({visionFrames.length})</span>
                      </button>
                    )}
                  </div>
                )}

              {/* Top-left Mode Badge & Crop Controls inside stage */}
              <div
                onPointerDown={(e) => {
                  if (isEditingCrop) e.stopPropagation();
                }}
                className="absolute top-2.5 left-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1.5"
              >
                <span className="pointer-events-none rounded-md border border-hairline/80 bg-canvas/80 px-2 py-0.5 text-[10px] font-medium text-[#B5BAC1] backdrop-blur-md">
                  {isEditingCrop && viewMode === 'live'
                    ? 'Crop Edit'
                    : viewMode === 'live'
                      ? isCamera
                        ? 'Live Camera Feed'
                        : 'Live Screen Feed'
                      : isInspectingHistory
                        ? 'Inspecting Past AI Frame'
                        : 'Exact 768px JPEG Sent to AI'}
                </span>

                {isEditingCrop && viewMode === 'live' && canCropLive ? (
                  <>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        finishCropEditing();
                      }}
                      data-testid="vision-crop-done"
                      className="inline-flex items-center gap-1 rounded-md border border-[#57F287]/65 bg-[#1B3A26]/95 px-2 py-0.5 text-[10px] font-semibold text-[#C8FBD8] backdrop-blur-md transition-colors hover:bg-[#234B31] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#57F287]"
                    >
                      <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Done</span>
                    </button>
                    {visionCropRect && (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleResetCrop();
                        }}
                        data-testid="vision-crop-reset"
                        className="inline-flex items-center rounded-md border border-hairline/90 bg-canvas/90 px-2 py-0.5 text-[10px] font-medium text-[#DBDEE1] backdrop-blur-md transition-colors hover:bg-elevated-2 hover:text-white"
                      >
                        Reset
                      </button>
                    )}
                  </>
                ) : (
                  visionCropRect &&
                  canCropLive && (
                    <span
                      data-testid="vision-cropped-pill"
                      className="inline-flex items-center gap-1 rounded-md border border-[#23A55A]/50 bg-[#14261B]/90 px-2 py-0.5 text-[10px] font-medium text-[#8FE8AE] backdrop-blur-md"
                    >
                      <Crop className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                      <span>Cropped</span>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleResetCrop();
                        }}
                        className="ml-0.5 rounded px-1 text-[#DBDEE1] underline decoration-white/30 underline-offset-2 transition-colors hover:text-white"
                      >
                        Reset
                      </button>
                    </span>
                  )
                )}

                {viewMode === 'ai-frame' &&
                  renderContextBadge(activeFrameContextState, 'vision-inline-context-badge')}
                {isInspectingHistory && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedFrameId(null);
                    }}
                    title="Return to latest live AI frame"
                    data-testid="vision-jump-live-inline"
                    className="inline-flex items-center gap-1 rounded-md border border-[#23A55A]/60 bg-[#14261B]/95 px-2 py-0.5 text-[10px] font-semibold text-[#57F287] backdrop-blur-md transition-colors hover:bg-[#1B3324]"
                  >
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                    <span>Jump to Live</span>
                  </button>
                )}
              </div>

              {/* Subtle hover affordance pill on desktop */}
              {!(isEditingCrop && viewMode === 'live') && (
                <div className="pointer-events-none absolute top-2.5 right-3 hidden items-center gap-1 rounded-md border border-hairline/80 bg-canvas/80 px-2 py-0.5 text-[10px] font-medium text-[#DBDEE1] opacity-0 backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 sm:inline-flex">
                  <Maximize2 className="h-2.5 w-2.5 text-[#949BA4]" aria-hidden="true" />
                  <span>Click to expand</span>
                </div>
              )}
            </div>

            {/* Sleek Collapsible Horizontal Filmstrip Below AI Frame */}
            {viewMode === 'ai-frame' && visionFrames.length > 0 && (
              <div
                data-testid="vision-inline-filmstrip"
                className="shrink-0 border-t border-hairline bg-[#111216]"
              >
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setFilmstripExpanded((prev) => !prev)}
                    aria-expanded={filmstripExpanded}
                    className="inline-flex items-center gap-1.5 font-medium text-[#949BA4] transition-colors hover:text-[#F2F3F5]"
                  >
                    {filmstripExpanded ? (
                      <ChevronUp className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>What It Saw</span>
                    <span className="font-mono text-[10px] tabular-nums text-[#6D717A]">
                      ({visionFrames.length})
                    </span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    {isInspectingHistory ? (
                      <button
                        type="button"
                        onClick={() => setSelectedFrameId(null)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#23A55A]/50 bg-[#14261B] px-2 py-0.5 text-[10px] font-semibold text-[#57F287] transition-colors hover:bg-[#1B3324]"
                      >
                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                        <span>Jump to Live</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#57F287]">
                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#23A55A]" />
                        <span>Live</span>
                      </span>
                    )}
                    {onClearVisionHistory && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFrameId(null);
                          onClearVisionHistory();
                        }}
                        title="Clear captured vision history"
                        className="rounded px-1.5 py-0.5 text-[10px] text-[#6D717A] transition-colors hover:bg-white/[0.06] hover:text-[#F2797D]"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {filmstripExpanded && (
                  <div
                    ref={inlineFilmstripRef}
                    onScroll={(e) => {
                      const el = e.currentTarget;
                      inlineNearEndRef.current = isFilmstripNearEnd(
                        el.scrollLeft,
                        el.clientWidth,
                        el.scrollWidth
                      );
                    }}
                    className="flex select-none items-center gap-1.5 overflow-x-auto px-3 pb-2"
                  >
                    {visionFrames.map((frame, idx) => {
                      const isNewest = idx === visionFrames.length - 1;
                      const isSelected =
                        activeHistoryFrame !== null && activeHistoryFrame.id === frame.id;
                      const isLiveSelected = isSelected && selectedFrameId === null && isNewest;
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
                          onClick={() => setSelectedFrameId(isNewest ? null : frame.id)}
                          aria-pressed={isSelected}
                          title={tileTitle}
                          className={`relative flex h-11 w-[72px] shrink-0 overflow-hidden rounded-md border bg-[#08090B] transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                            isSelected
                              ? isLiveSelected
                                ? 'border-[#23A55A] ring-1 ring-[#23A55A]/70'
                                : 'border-[#5865F2] ring-1 ring-[#5865F2]/80'
                              : isMutedState
                                ? 'border-white/10 opacity-55 hover:border-white/25 hover:opacity-100'
                                : 'border-white/10 opacity-70 hover:border-white/25 hover:opacity-100'
                          }`}
                        >
                          <img
                            src={frame.dataUrl}
                            alt={`Frame #${frame.frameNumber}`}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                          <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/55 to-transparent px-1 pt-1.5 pb-0.5 font-mono text-[9px] tabular-nums text-[#F2F3F5]">
                            <span>#{frame.frameNumber}</span>
                            {isNewest && (
                              <span className="rounded bg-[#23A55A]/90 px-1 text-[8px] font-sans font-semibold text-white">
                                Live
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Native Top-Layer Fullscreen / Zoomable Viewer (<dialog>) */}
      <dialog
        ref={dialogRef}
        {...dialogExtraProps}
        aria-labelledby={modalTitleId}
        data-testid="vision-fullscreen-modal"
        onClose={() => {
          setIsExpanded(false);
          setIsInteracting(false);
          activePointersRef.current.clear();
          dragOriginRef.current = null;
          pinchOriginRef.current = null;
          resetZoomToFit();
        }}
        onKeyDown={handleDialogKeyDown}
        onPointerDown={handleDialogPointerDown}
        onPointerUp={handleDialogPointerUp}
        className="m-auto h-[calc(100dvh-1.25rem)] w-[calc(100vw-1.25rem)] max-h-[96dvh] max-w-[1480px] flex-col overflow-hidden rounded-2xl border border-[#23A55A]/45 bg-[#0D0E10] p-0 text-[#F2F3F5] shadow-2xl backdrop:bg-black/80 backdrop:backdrop-blur-sm open:flex sm:h-[92dvh] sm:w-[94vw]"
      >
        {/* Lightbox Header Toolbar */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              {framePulseActive && (
                <span
                  aria-hidden="true"
                  className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#57F287] opacity-80"
                />
              )}
              <span
                aria-hidden="true"
                className={`relative inline-flex h-2.5 w-2.5 rounded-full transition-colors duration-150 ${
                  framePulseActive ? 'bg-[#57F287]' : 'bg-[#23A55A]'
                }`}
              />
            </span>

            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs sm:text-[13px]">
              <h1 id={modalTitleId} className="font-semibold text-[#F2F3F5] whitespace-nowrap">
                What It Sees
              </h1>
              <span aria-hidden="true" className="text-[#4E5058]">
                ·
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-[#57F287] whitespace-nowrap">
                {isCamera ? (
                  <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Monitor className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{sourceTitle}</span>
              </span>
              <span className="hidden font-mono text-[11px] tabular-nums text-[#80848E] sm:inline whitespace-nowrap">
                ({cadenceLabel})
              </span>
              {skippedSummary && (
                <span
                  data-testid="vision-modal-skipped-badge"
                  title="Unchanged ticks skipped by 32×18 perceptual diff (258 tokens/frame saved)"
                  className="inline-flex max-w-full items-center truncate rounded-full border border-[#23A55A]/30 bg-[#14261B]/75 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#8FE8AE] whitespace-nowrap"
                >
                  {skippedSummary}
                </span>
              )}
              {watchTrackLabel && (
                <span
                  title={watchTrackLabel}
                  className="hidden max-w-[260px] truncate text-[11px] text-[#6D717A] lg:inline"
                >
                  — {watchTrackLabel}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {/* Live 1 Vision Cadence Switcher (8s | 4s | 2s) — hidden in Duplex 1 */}
            {renderCadenceSwitcher('vision-modal')}

            {/* Live Video | AI Frame Segmented Toggle */}
            <div
              role="group"
              aria-label="Fullscreen preview mode"
              className="inline-flex items-center rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-medium"
            >
              <button
                type="button"
                onClick={() => {
                  setViewMode('live');
                  setSelectedFrameId(null);
                }}
                aria-pressed={viewMode === 'live'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors whitespace-nowrap sm:px-2.5 ${
                  viewMode === 'live'
                    ? 'bg-elevated-2 text-[#F2F3F5]'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                <Video className="h-3 w-3" aria-hidden="true" />
                <span>Live Video</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('ai-frame')}
                aria-pressed={viewMode === 'ai-frame'}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors whitespace-nowrap sm:px-2.5 ${
                  viewMode === 'ai-frame'
                    ? 'bg-[#5865F2]/25 text-[#D8DCFF]'
                    : 'text-[#80848E] hover:text-[#DBDEE1]'
                }`}
              >
                <Eye className="h-3 w-3" aria-hidden="true" />
                <span>AI Frame</span>
              </button>
            </div>

            {/* Copy / Save / Attach Actions (AI Frame mode only) */}
            {viewMode === 'ai-frame' && actionableFrame && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopyModalFrame()}
                  disabled={copyingFrame}
                  data-testid="vision-modal-copy"
                  aria-label="Copy frame image to clipboard"
                  title="Copy frame as PNG"
                  className="inline-flex h-7 w-7 items-center justify-center gap-1 rounded-lg border border-hairline bg-elevated text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2"
                >
                  {isCopiedActionable ? (
                    <Check className="h-3 w-3 text-[#57F287]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">
                    {isCopiedActionable ? 'Copied' : 'Copy'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleSaveModalFrame}
                  data-testid="vision-modal-save"
                  aria-label={`Save frame #${actionableFrame.frameNumber} as JPEG`}
                  title={`Download vesper-frame-${actionableFrame.frameNumber}.jpg`}
                  className="inline-flex h-7 w-7 items-center justify-center gap-1 rounded-lg border border-hairline bg-elevated text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2"
                >
                  <Download className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Save</span>
                </button>
                {onAttachFrame && (
                  <button
                    type="button"
                    onClick={handleAttachModalFrame}
                    data-testid="vision-modal-attach"
                    aria-label="Attach frame to message composer"
                    title="Attach frame to composer (stays in memory until sent)"
                    className="inline-flex h-7 w-7 items-center justify-center gap-1 rounded-lg border border-[#5865F2]/45 bg-[#5865F2]/15 text-[11px] font-medium text-[#D8DCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] whitespace-nowrap sm:w-auto sm:px-2"
                  >
                    <Paperclip className="h-3 w-3" aria-hidden="true" />
                    <span className="hidden sm:inline">Attach</span>
                  </button>
                )}
              </div>
            )}

            {/* Switch Screen only (Flip stays deduplicated to the inline What It Sees toolbar) */}
            {!isCamera && (
              <button
                type="button"
                onClick={onSwitchScreen}
                aria-label="Switch shared screen or window"
                title="Switch shared screen or window"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-elevated px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-elevated-2 hover:text-white whitespace-nowrap sm:px-2.5"
              >
                <RefreshCw className="h-3 w-3 text-[#949BA4]" aria-hidden="true" />
                <span className="hidden sm:inline">Switch</span>
              </button>
            )}

            {/* Stop Sharing */}
            <button
              type="button"
              onClick={() => {
                closeFullscreen();
                onStopSharing();
              }}
              aria-label="Stop sharing"
              title="Stop sharing"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#DA373C]/50 bg-[#2E1A1C] px-2 text-[11px] font-medium text-[#F8D0D2] transition-colors hover:bg-[#3A2023] whitespace-nowrap sm:px-2.5"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              <span className="hidden sm:inline">Stop</span>
            </button>

            {/* Close Modal */}
            <button
              type="button"
              autoFocus
              onClick={closeFullscreen}
              data-testid="vision-modal-close"
              aria-label="Close fullscreen viewer"
              title="Close (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#B5BAC1] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {highThinkingWarning && voiceMode === 'live1' && (
          <div
            data-testid="vision-modal-high-thinking-warning"
            className="shrink-0 border-b border-[#F0B232]/25 bg-[#261E0F] px-3.5 py-1.5 text-[11px] font-medium text-[#F6C860] sm:px-5"
          >
            High thinking + continuous vision may hit Free Tier 65k TPM quickly.
          </div>
        )}

        {/* Zoomable & Pannable Viewport Stage */}
        <div
          ref={stageRef}
          data-testid="vision-modal-stage"
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUpOrCancel}
          onPointerCancel={handleStagePointerUpOrCancel}
          onDoubleClick={handleStageDoubleClick}
          className={`relative flex flex-1 min-h-0 w-full select-none items-center justify-center overflow-hidden bg-[#08090B] p-3 touch-none sm:p-5 ${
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
              transition: isInteracting ? 'none' : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            {viewMode === 'live' ? (
              <div
                ref={modalVideoWrapperRef}
                className="relative flex h-full w-full items-center justify-center"
              >
                <video
                  ref={modalVideoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={measureModalContentRect}
                  onResize={measureModalContentRect}
                  data-testid="vision-modal-live-video"
                  className={`pointer-events-none h-full w-full rounded-lg object-contain ${
                    shouldMirrorModalLive ? '-scale-x-100' : ''
                  }`}
                />
                {modalDisplayCrop &&
                  canCropLive &&
                  modalContentRect.width > 0 &&
                  modalContentRect.height > 0 && (
                    <div
                      aria-hidden="true"
                      data-testid="vision-modal-crop-overlay"
                      className="pointer-events-none absolute overflow-hidden rounded-lg"
                      style={{
                        left: `${modalContentRect.left}px`,
                        top: `${modalContentRect.top}px`,
                        width: `${modalContentRect.width}px`,
                        height: `${modalContentRect.height}px`,
                      }}
                    >
                      <div
                        data-testid="vision-modal-crop-outline"
                        className="absolute rounded-[3px] border border-dashed border-[#57F287]/80 shadow-[0_0_0_1px_rgba(0,0,0,0.45)]"
                        style={{
                          left: `${modalDisplayCrop.x * 100}%`,
                          top: `${modalDisplayCrop.y * 100}%`,
                          width: `${modalDisplayCrop.w * 100}%`,
                          height: `${modalDisplayCrop.h * 100}%`,
                        }}
                      />
                    </div>
                  )}
              </div>
            ) : displayedFrameDataUrl ? (
              <img
                src={displayedFrameDataUrl}
                alt={displayedFrameAlt}
                draggable={false}
                data-testid="vision-modal-ai-frame-img"
                className={`pointer-events-none h-full w-full rounded-lg object-contain transition-shadow duration-200 ${
                  isInspectingHistory
                    ? 'ring-2 ring-[#5865F2]/80'
                    : framePulseActive
                      ? 'ring-2 ring-[#57F287]/80'
                      : 'ring-1 ring-[#2B2D31]'
                }`}
              />
            ) : (
              <div className="text-sm text-[#80848E]">Waiting for first transmitted JPEG frame...</div>
            )}
          </div>

          {/* Non-blocking Mode & Active Crop Pills */}
          <div className="absolute top-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1.5">
            <span className="pointer-events-none rounded-md border border-hairline/90 bg-canvas/85 px-2.5 py-1 text-[11px] font-medium text-[#B5BAC1] backdrop-blur-md">
              {viewMode === 'live'
                ? isCamera
                  ? 'Live Camera Feed'
                  : 'Live Screen Feed'
                : isInspectingHistory
                  ? 'Inspecting Past AI Frame'
                  : 'Exact 768px JPEG Sent to AI'}
            </span>
            {visionCropRect && canCropLive && (
              <span
                data-testid="vision-modal-cropped-pill"
                className="inline-flex items-center gap-1 rounded-md border border-[#23A55A]/50 bg-[#14261B]/92 px-2 py-1 text-[11px] font-medium text-[#8FE8AE] backdrop-blur-md"
              >
                <Crop className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Cropped</span>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleResetCrop();
                  }}
                  data-testid="vision-modal-crop-reset"
                  className="ml-0.5 rounded px-1 text-[#DBDEE1] underline decoration-white/30 underline-offset-2 transition-colors hover:text-white"
                >
                  Reset
                </button>
              </span>
            )}
            {viewMode === 'ai-frame' &&
              renderContextBadge(activeFrameContextState, 'vision-modal-context-badge')}
            {isInspectingHistory && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFrameId(null);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#23A55A]/60 bg-[#14261B]/95 px-2 py-1 text-[11px] font-semibold text-[#57F287] backdrop-blur-md transition-colors hover:bg-[#1B3324]"
              >
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#57F287]" />
                <span>Jump to Live</span>
              </button>
            )}
          </div>
        </div>

        {/* Fullscreen Filmstrip Scrubber (AI Frame mode) */}
        {viewMode === 'ai-frame' && visionFrames.length > 0 && (
          <div
            data-testid="vision-modal-filmstrip"
            className="flex shrink-0 items-center gap-2 border-t border-hairline bg-[#111216] px-3.5 py-2 sm:px-5"
          >
            <button
              type="button"
              onClick={() => scrubVisionHistory('prev')}
              disabled={resolvedSelection.index <= 0}
              aria-label="Previous frame (Left Arrow)"
              title="Previous frame (←)"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#DBDEE1] transition-colors hover:bg-elevated-2 disabled:opacity-30"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>

            <div
              ref={modalFilmstripRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                modalNearEndRef.current = isFilmstripNearEnd(
                  el.scrollLeft,
                  el.clientWidth,
                  el.scrollWidth
                );
              }}
              className="flex min-w-0 flex-1 select-none items-center gap-1.5 overflow-x-auto py-0.5"
            >
              {visionFrames.map((frame, idx) => {
                const isNewest = idx === visionFrames.length - 1;
                const isSelected =
                  activeHistoryFrame !== null && activeHistoryFrame.id === frame.id;
                const isLiveSelected = isSelected && selectedFrameId === null && isNewest;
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
                      setSelectedFrameId(isNewest ? null : frame.id);
                      const dims = getStageDimensions();
                      setPan((prev) => clampVisionPan(prev, zoomRef.current, dims));
                    }}
                    aria-pressed={isSelected}
                    title={tileTitle}
                    className={`relative flex h-12 w-[76px] shrink-0 overflow-hidden rounded-md border bg-[#08090B] transition-all focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                      isSelected
                        ? isLiveSelected
                          ? 'border-[#23A55A] ring-2 ring-[#23A55A]/60'
                          : 'border-[#5865F2] ring-2 ring-[#5865F2]/65'
                        : isMutedState
                          ? 'border-white/10 opacity-55 hover:border-white/25 hover:opacity-100'
                          : 'border-white/10 opacity-70 hover:border-white/25 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={frame.dataUrl}
                      alt={`Frame #${frame.frameNumber}`}
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 via-black/55 to-transparent px-1 pt-1.5 pb-0.5 font-mono text-[9px] tabular-nums text-[#F2F3F5]">
                      <span>#{frame.frameNumber}</span>
                      {isNewest && (
                        <span className="rounded bg-[#23A55A]/90 px-1 text-[8px] font-sans font-semibold text-white">
                          Live
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => scrubVisionHistory('next')}
              disabled={selectedFrameId === null}
              aria-label="Next frame (Right Arrow)"
              title="Next frame (→)"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#DBDEE1] transition-colors hover:bg-elevated-2 disabled:opacity-30"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Footer Bar: Exact Transmitted Frame Specs + Zoom Controls */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-hairline bg-sidebar px-3.5 py-2.5 sm:px-5">
          {/* Exact AI Frame Resolution & KB Size */}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {displayedFrameMeta ? (
              <div
                data-testid="vision-modal-frame-meta"
                className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors duration-200 ${
                  isInspectingHistory
                    ? 'border-[#5865F2]/60 bg-[#181B2C] text-[#D8DCFF]'
                    : framePulseActive
                      ? 'border-[#57F287]/70 bg-[#12261A]/90 text-[#B8F5CC]'
                      : 'border-hairline bg-canvas text-[#DBDEE1]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    isInspectingHistory
                      ? 'bg-[#9BA6FA]'
                      : framePulseActive
                        ? 'bg-[#57F287]'
                        : 'bg-[#23A55A]'
                  }`}
                />
                <span className="truncate">{displayedFrameMeta}</span>
              </div>
            ) : (
              <span className="font-mono text-[11px] text-[#80848E]">
                Waiting for first AI frame...
              </span>
            )}
            {viewMode === 'ai-frame' && activeFrameContextTooltip && (
              <span
                title={activeFrameContextTooltip}
                className="hidden text-[11px] text-[#80848E] xl:inline"
              >
                {activeFrameContextState === 'prior_call'
                  ? 'Not in active context'
                  : 'Before latest 14k→8k drop'}
              </span>
            )}
            <span className="hidden text-[11px] text-[#6D717A] lg:inline">
              ←/→ scrub frames · Scroll or pinch to zoom · Drag to pan · Esc to close
            </span>
          </div>

          {/* Zoom Preset & Stepper Controls */}
          <div
            data-testid="vision-zoom-controls"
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
              className="inline-flex items-center rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-mono tabular-nums"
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
                data-testid="vision-zoom-readout"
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
      </dialog>
    </>
  );
});
