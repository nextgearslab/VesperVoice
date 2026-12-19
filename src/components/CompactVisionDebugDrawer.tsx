import type { TransmittedVisionFrame, VisionWatchSource } from '../utils/imageFrame';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  buildCompactCallDebugSummary,
  formatCompactVisionFrameMeta,
} from '../utils/telemetry';

export interface CompactVisionDebugDrawerProps {
  id?: string;
  testIdPrefix: string;
  voiceMode: VoiceEngineMode;
  watchSource: VisionWatchSource | null;
  lastSentFrame: TransmittedVisionFrame | null;
  skippedVisionFrames: number;
  lastResponseLatencyMs: number | null;
  hasResumptionHandle: boolean;
  goAwaySecondsLeft: number | null;
  lastServerPacketAgoSec: number | null;
  lastServerPacketTone: 'dim' | 'normal' | 'amber';
}

/**
 * Shared compact Vision & Debug dropdown content rendered inside ActiveCallMiniPanel
 * and CallPopoutPanel. Purely presentational — reuses existing live call state with
 * zero timers, video streams, or extra listeners.
 */
export function CompactVisionDebugDrawer({
  id,
  testIdPrefix,
  voiceMode,
  watchSource,
  lastSentFrame,
  skippedVisionFrames,
  lastResponseLatencyMs,
  hasResumptionHandle,
  goAwaySecondsLeft,
  lastServerPacketAgoSec,
  lastServerPacketTone,
}: CompactVisionDebugDrawerProps) {
  const isVisionActive = watchSource !== null;
  const hasFramePreview = isVisionActive && lastSentFrame !== null;
  const summary = buildCompactCallDebugSummary({
    voiceMode,
    lastResponseLatencyMs,
    hasResumptionHandle,
    goAwaySecondsLeft,
    lastServerPacketAgoSec,
    lastServerPacketTone,
    watchSource,
    skippedVisionFrames,
  });

  const frameMeta =
    hasFramePreview && lastSentFrame
      ? formatCompactVisionFrameMeta(lastSentFrame, watchSource)
      : null;

  const sessionToneClass =
    summary.sessionStatusTone === 'good'
      ? 'text-[#57F287]'
      : summary.sessionStatusTone === 'amber'
        ? 'text-[#F0B232]'
        : 'text-[#8B909A]';

  const packetToneClass =
    summary.packetTone === 'amber'
      ? 'font-medium text-[#F0B232]'
      : summary.packetTone === 'normal'
        ? 'text-[#DBDEE1]'
        : 'text-[#8B909A]';

  return (
    <div
      id={id}
      data-testid={`${testIdPrefix}-vision-debug-drawer`}
      data-no-drag="true"
      className="flex shrink-0 flex-col gap-1.5 rounded-xl border border-white/[0.08] bg-[#16181D]/95 p-2 text-[11px] text-[#B5BAC1]"
    >
      {hasFramePreview && lastSentFrame ? (
        <div className="flex flex-col gap-1">
          <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-black/75">
            <img
              src={lastSentFrame.dataUrl}
              alt={`Latest AI ${watchSource === 'camera' ? 'camera' : 'screen'} frame ${frameMeta ?? ''}`}
              data-testid={`${testIdPrefix}-vision-frame-img`}
              className="block max-h-[132px] w-full object-contain"
            />
          </div>
          {frameMeta && (
            <div
              data-testid={`${testIdPrefix}-vision-frame-meta`}
              className="truncate font-mono text-[10px] leading-tight tabular-nums text-[#949BA4]"
              title={frameMeta}
            >
              {frameMeta}
            </div>
          )}
        </div>
      ) : isVisionActive ? (
        <div
          data-testid={`${testIdPrefix}-vision-frame-waiting`}
          className="rounded-lg border border-white/[0.05] bg-black/35 px-2 py-1.5 text-[10px] text-[#8B909A]"
        >
          Waiting for first {watchSource === 'camera' ? 'camera' : 'screen'} AI frame…
        </div>
      ) : null}

      <div
        data-testid={`${testIdPrefix}-debug-telemetry`}
        className="flex flex-col gap-1 text-[10px] leading-snug"
      >
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 font-semibold leading-none ${
              voiceMode === 'duplex1'
                ? 'bg-[#5865F2]/20 text-[#C5CCFF]'
                : 'bg-white/[0.08] text-[#DBDEE1]'
            }`}
          >
            {summary.engineLabel}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span className="font-mono tabular-nums text-[#DBDEE1]" title="Response latency">
            {summary.latencyLabel}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span className={`font-medium ${sessionToneClass}`}>
            {summary.sessionStatusLabel}
          </span>
          <span aria-hidden="true" className="text-white/20">
            ·
          </span>
          <span className={`font-mono tabular-nums ${packetToneClass}`}>
            {summary.packetAgeLabel}
          </span>
        </div>

        {summary.visionDedupLabel && (
          <div
            data-testid={`${testIdPrefix}-vision-dedup`}
            className={`truncate font-mono text-[10px] leading-tight tabular-nums ${
              skippedVisionFrames > 0 ? 'text-[#57F287]/90' : 'text-[#8B909A]'
            }`}
          >
            {summary.visionDedupLabel}
          </div>
        )}
      </div>
    </div>
  );
}
