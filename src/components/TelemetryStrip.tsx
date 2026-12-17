import {
  Check,
  Clock,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  Radio,
  RefreshCw,
  Video,
  Zap,
} from 'lucide-react';
import type { LiveModelId } from '../constants/defaultPrompt';
import { DUPLEX_MODEL_ID } from '../duplex/duplexClient';
import type { VisionWatchSource } from '../utils/imageFrame';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  formatContextGaugeLabel,
  formatLatencyMs,
  getContextUsagePercent,
  isContextNearCompression,
} from '../utils/telemetry';

interface TelemetryStripProps {
  voiceMode?: VoiceEngineMode;
  liveModel: LiveModelId;
  tokenCount: number | null;
  recentlyCompressed: boolean;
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
}

export function TelemetryStrip({
  voiceMode = 'live1',
  liveModel,
  tokenCount,
  recentlyCompressed,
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
}: TelemetryStripProps) {
  const isDuplex = voiceMode === 'duplex1';
  const usagePercent = getContextUsagePercent(tokenCount);
  const nearCompression = isContextNearCompression(tokenCount);
  const contextLabel = formatContextGaugeLabel(tokenCount);
  const latencyLabel = formatLatencyMs(lastResponseLatencyMs);

  const packetToneClass =
    lastServerPacketTone === 'amber'
      ? 'font-medium text-[#F0B232]'
      : lastServerPacketTone === 'normal'
        ? 'text-[#949BA4]'
        : 'text-[#6D717A]';

  return (
    <section
      aria-label="Live call telemetry"
      data-testid="telemetry-strip"
      data-voice-mode={voiceMode}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-xl border border-[#232428] bg-[#16171A] px-3.5 py-2 text-[11px] text-[#949BA4]"
    >
      {/* Left group: Mode-specific engine status, Latency, Last Server Packet */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {isDuplex ? (
          <>
            <span
              data-testid="duplex-engine-badge"
              className="inline-flex items-center gap-1.5 font-medium text-[#D8DCFF] whitespace-nowrap"
            >
              <Zap className="h-3 w-3 text-[#8E9BFF]" aria-hidden="true" />
              <span>Duplex 1 (Full-Duplex)</span>
            </span>

            <span aria-hidden="true" className="hidden text-[#35373E] sm:inline">
              |
            </span>

            <span
              data-testid="duplex-limits-badge"
              title="Duplex 1 enforces a 15-minute max session cap and 60-second idle timeout"
              className="font-mono tabular-nums text-[#B5BAC1] whitespace-nowrap"
            >
              15m max · 60s idle
            </span>
          </>
        ) : (
          <>
            {/* Context & Compression Gauge (Live 1) */}
            <div
              className="flex items-center gap-2"
              title="Context window usage before 14k sliding-window compression (compacts to 8k)"
            >
              <div
                data-testid="context-progress-bar"
                data-near-limit={nearCompression ? 'true' : 'false'}
                className="h-1.5 w-14 overflow-hidden rounded-full bg-[#26282D]"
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
                  nearCompression ? 'font-medium text-[#F0B232]' : 'text-[#B5BAC1]'
                }`}
              >
                {contextLabel}
              </span>
              {recentlyCompressed && (
                <span
                  data-testid="compressed-badge"
                  className="inline-flex items-center rounded bg-[#23A55A]/20 px-1.5 py-0.5 font-medium text-[#57F287] whitespace-nowrap"
                >
                  Compressed ↓
                </span>
              )}
            </div>

            <span aria-hidden="true" className="hidden text-[#35373E] sm:inline">
              |
            </span>

            {/* Resumption & Rollover Indicator (Live 1) */}
            {goAwaySecondsLeft !== null ? (
              <span
                data-testid="rollover-countdown"
                className="inline-flex items-center gap-1 font-mono font-medium tabular-nums text-[#F0B232] whitespace-nowrap"
              >
                <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                <span>Rollover in {goAwaySecondsLeft}s</span>
              </span>
            ) : hasResumptionHandle ? (
              <span
                data-testid="resume-ready-badge"
                title="Session resumption handle saved for seamless ~10-minute rollover"
                className="inline-flex items-center gap-1 font-medium text-[#57F287] whitespace-nowrap"
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>Resume Ready</span>
              </span>
            ) : (
              <span
                data-testid="resume-pending-badge"
                className="inline-flex items-center gap-1 text-[#6D717A] whitespace-nowrap"
              >
                <span>Resume pending</span>
              </span>
            )}
          </>
        )}

        <span aria-hidden="true" className="hidden text-[#35373E] sm:inline">
          |
        </span>

        {/* Response Latency */}
        <span
          data-testid="telemetry-latency"
          title="Last turn Time-to-First-Audio latency"
          className="inline-flex items-center gap-1 font-mono tabular-nums whitespace-nowrap"
        >
          <Clock className="h-3 w-3 text-[#6D717A]" aria-hidden="true" />
          <span className={latencyLabel ? 'text-[#DBDEE1]' : 'text-[#6D717A]'}>
            {latencyLabel ?? '—'}
          </span>
        </span>

        <span aria-hidden="true" className="hidden text-[#35373E] sm:inline">
          |
        </span>

        {/* Live Last Server Packet Age */}
        <span
          data-testid="telemetry-last-packet"
          data-packet-tone={lastServerPacketTone}
          title="Time since the last packet arrived from Gemini (turns amber after 8s during an open turn)"
          className={`font-mono tabular-nums whitespace-nowrap transition-colors ${packetToneClass}`}
        >
          Last server packet:{' '}
          {lastServerPacketAgoSec !== null ? `${lastServerPacketAgoSec}s ago` : '—'}
        </span>
      </div>

      {/* Right group: Subtle Active Mode Badges */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          data-testid="telemetry-live-model"
          title={`Active model: ${isDuplex ? DUPLEX_MODEL_ID : liveModel}`}
          className="inline-flex items-center rounded bg-[#202227] px-1.5 py-0.5 font-mono text-[11px] text-[#949BA4] whitespace-nowrap"
        >
          {isDuplex ? DUPLEX_MODEL_ID : liveModel}
        </span>

        <span
          data-testid="telemetry-key-source"
          title={
            hasCustomApiKey
              ? 'Using your Custom API Key from Settings'
              : 'Using Default server API key — set a Custom API Key in Settings for higher quota'
          }
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium whitespace-nowrap ${
            hasCustomApiKey
              ? 'bg-[#23A55A]/15 text-[#57F287]'
              : 'bg-[#F0B232]/15 text-[#F0B232]'
          }`}
        >
          <KeyRound className="h-2.5 w-2.5" aria-hidden="true" />
          <span>{hasCustomApiKey ? 'Custom Key' : 'Default Key'}</span>
        </span>

        {!isDuplex && googleSearchEnabled && (
          <span
            data-testid="telemetry-search-mode"
            className="inline-flex items-center gap-1 rounded bg-[#232630] px-1.5 py-0.5 font-medium text-[#A6B0FA] whitespace-nowrap"
          >
            <Globe className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Search ON</span>
          </span>
        )}

        {pushToTalkEnabled && (
          <span
            data-testid="telemetry-ptt-mode"
            className="inline-flex items-center gap-1 rounded bg-[#232630] px-1.5 py-0.5 font-medium text-[#DBDEE1] whitespace-nowrap"
          >
            <Radio className="h-2.5 w-2.5 text-[#9BA6FA]" aria-hidden="true" />
            <span>PTT</span>
          </span>
        )}

        {isWakeLockActive && (
          <span
            data-testid="telemetry-wakelock-mode"
            className="inline-flex items-center gap-1 rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-medium text-[#57F287] whitespace-nowrap"
          >
            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Wake Lock ✓</span>
          </span>
        )}

        {isDuplex && isWatchingScreen && (
          <span
            data-testid="duplex-screen-share-badge"
            className="inline-flex items-center gap-1 rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-medium text-[#57F287] whitespace-nowrap"
          >
            <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Sharing Screen (1 FPS)</span>
          </span>
        )}

        {isDuplex && watchSource === 'camera' && (
          <span
            data-testid="duplex-camera-share-badge"
            className="inline-flex items-center gap-1 rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-medium text-[#57F287] whitespace-nowrap"
          >
            <Video className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Sharing Camera (1 FPS)</span>
          </span>
        )}

        {!isDuplex && isWatchingScreen && watchNextFrameSeconds !== null && (
          <span
            data-testid="watch-countdown"
            className="inline-flex items-center gap-1 rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-mono font-medium tabular-nums text-[#57F287] whitespace-nowrap"
          >
            <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Next frame in {watchNextFrameSeconds}s</span>
          </span>
        )}

        {!isDuplex && watchSource === 'camera' && watchNextFrameSeconds !== null && (
          <span
            data-testid="camera-watch-countdown"
            className="inline-flex items-center gap-1 rounded bg-[#23A55A]/15 px-1.5 py-0.5 font-mono font-medium tabular-nums text-[#57F287] whitespace-nowrap"
          >
            <Video className="h-2.5 w-2.5" aria-hidden="true" />
            <span>Camera · {watchNextFrameSeconds}s</span>
          </span>
        )}
      </div>
    </section>
  );
}
