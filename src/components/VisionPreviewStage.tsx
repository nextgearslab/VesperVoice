import {
  Camera,
  ChevronDown,
  ChevronUp,
  Eye,
  Monitor,
  RefreshCw,
  Square,
  SwitchCamera,
  Video,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatByteSizeKb } from '../utils/imageFrame';
import type {
  CameraFacingMode,
  TransmittedVisionFrame,
  VisionWatchSource,
} from '../utils/imageFrame';
import type { VoiceEngineMode } from '../utils/settingsStorage';

type PreviewMode = 'live' | 'ai-frame';

interface VisionPreviewStageProps {
  watchSource: VisionWatchSource;
  watchStream: MediaStream | null;
  watchTrackLabel: string;
  cameraFacingMode: CameraFacingMode;
  lastSentFrame: TransmittedVisionFrame | null;
  voiceMode: VoiceEngineMode;
  watchNextFrameSeconds: number | null;
  onSwitchScreen: () => void;
  onFlipCamera: () => void;
  onStopSharing: () => void;
}

export function VisionPreviewStage({
  watchSource,
  watchStream,
  watchTrackLabel,
  cameraFacingMode,
  lastSentFrame,
  voiceMode,
  watchNextFrameSeconds,
  onSwitchScreen,
  onFlipCamera,
  onStopSharing,
}: VisionPreviewStageProps) {
  const [viewMode, setViewMode] = useState<PreviewMode>('live');
  const [isMinimized, setIsMinimized] = useState(false);
  const [framePulseActive, setFramePulseActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSeqRef = useRef<number>(0);

  const isDuplex = voiceMode === 'duplex1';
  const isCamera = watchSource === 'camera';
  const shouldMirrorLive = isCamera && cameraFacingMode === 'user';

  // Re-attach MediaStream and call play() cleanly whenever switching back to Live Video,
  // expanding from Minimized, or when watchStream updates (Switch Screen / Flip Camera).
  useEffect(() => {
    if (isMinimized || viewMode !== 'live') return;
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
  }, [watchStream, viewMode, isMinimized]);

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

  const cadenceLabel = isDuplex
    ? '1 FPS'
    : watchNextFrameSeconds !== null
      ? `Next in ${watchNextFrameSeconds}s`
      : '1 frame / 8s';

  const sourceTitle = isCamera
    ? cameraFacingMode === 'environment'
      ? 'Rear Camera'
      : 'Front Camera'
    : 'Screen Share';

  return (
    <section
      aria-label="What Vesper sees preview"
      data-testid="vision-preview-stage"
      data-watch-source={watchSource}
      data-preview-mode={viewMode}
      className="shrink-0 overflow-hidden rounded-2xl border border-[#23A55A]/40 bg-[#16171A] shadow-lg"
    >
      {/* Compact Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232428] bg-[#18191D] px-3 py-2 sm:px-4">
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

          <div className="flex min-w-0 items-center gap-1.5 text-xs">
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
            {watchTrackLabel && (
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
        <div className="flex shrink-0 items-center gap-1.5">
          {/* Live Video / AI Frame View Segmented Toggle */}
          <div
            role="group"
            aria-label="Preview view mode"
            className="inline-flex items-center rounded-lg border border-[#2B2D31] bg-[#111214] p-0.5 text-[11px] font-medium"
          >
            <button
              type="button"
              onClick={() => {
                setViewMode('live');
                setIsMinimized(false);
              }}
              aria-pressed={viewMode === 'live'}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors whitespace-nowrap ${
                viewMode === 'live'
                  ? 'bg-[#2B2D31] text-[#F2F3F5]'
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

          {/* Switch Screen or Flip Camera */}
          {isCamera ? (
            <button
              type="button"
              onClick={onFlipCamera}
              aria-label="Flip front and rear camera"
              title="Flip between front and rear camera"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white whitespace-nowrap"
            >
              <SwitchCamera className="h-3.5 w-3.5 text-[#949BA4]" aria-hidden="true" />
              <span className="hidden sm:inline">Flip</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSwitchScreen}
              aria-label="Switch shared screen or window"
              title="Switch shared screen or window"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-2 text-[11px] font-medium text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white whitespace-nowrap"
            >
              <RefreshCw className="h-3 w-3 text-[#949BA4]" aria-hidden="true" />
              <span className="hidden sm:inline">Switch</span>
            </button>
          )}

          {/* Minimize / Expand */}
          <button
            type="button"
            onClick={() => setIsMinimized((prev) => !prev)}
            aria-expanded={!isMinimized}
            aria-label={isMinimized ? 'Expand preview' : 'Minimize preview'}
            title={isMinimized ? 'Expand preview' : 'Minimize preview'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#2B2D31] bg-[#1E1F22] text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5]"
          >
            {isMinimized ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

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

      {/* Minimized compact readout strip */}
      {isMinimized && lastSentFrame && (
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

      {/* Expanded Preview Body (height capped at <= 240px so Live Captions stays readable) */}
      {!isMinimized && (
        <div className="relative flex h-44 sm:h-56 max-h-[240px] w-full items-center justify-center bg-[#0D0E10] p-2">
          {viewMode === 'live' ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              data-testid="vision-live-video"
              className={`h-full w-full rounded-lg object-contain ${
                shouldMirrorLive ? '-scale-x-100' : ''
              }`}
            />
          ) : lastSentFrame ? (
            <img
              src={lastSentFrame.dataUrl}
              alt={`Transmitted ${lastSentFrame.width} by ${lastSentFrame.height} JPEG frame`}
              data-testid="vision-ai-frame-img"
              className={`h-full w-full rounded-lg object-contain transition-shadow duration-200 ${
                framePulseActive ? 'ring-2 ring-[#57F287]/80' : 'ring-1 ring-[#2B2D31]'
              }`}
            />
          ) : (
            <div className="text-xs text-[#80848E]">Waiting for first transmitted JPEG frame...</div>
          )}

          {/* Overlay Metadata Pill: Frame-sent pulse + exact dimensions + KB size */}
          {lastSentFrame && (
            <div
              data-testid="vision-frame-meta"
              className={`pointer-events-none absolute right-3 bottom-2.5 flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] tabular-nums backdrop-blur-md transition-colors duration-200 ${
                framePulseActive
                  ? 'border-[#57F287]/70 bg-[#12261A]/90 text-[#B8F5CC]'
                  : 'border-[#2B2D31]/90 bg-[#111214]/85 text-[#DBDEE1]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  framePulseActive ? 'bg-[#57F287]' : 'bg-[#23A55A]'
                }`}
              />
              <span>
                {viewMode === 'ai-frame' ? `Sent #${lastSentFrame.seq}` : 'AI Frame'} ·{' '}
                {lastSentFrame.width}×{lastSentFrame.height} ·{' '}
                {formatByteSizeKb(lastSentFrame.byteSize)}
              </span>
            </div>
          )}

          {/* Top-left Mode Badge inside stage */}
          <div className="pointer-events-none absolute top-2.5 left-3 rounded-md border border-[#2B2D31]/80 bg-[#111214]/80 px-2 py-0.5 text-[10px] font-medium text-[#B5BAC1] backdrop-blur-md">
            {viewMode === 'live'
              ? isCamera
                ? 'Live Camera Feed'
                : 'Live Screen Feed'
              : 'Exact 768px JPEG Sent to AI'}
          </div>
        </div>
      )}
    </section>
  );
}
