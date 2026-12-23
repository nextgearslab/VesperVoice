import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Camera,
  ChevronDown,
  ChevronUp,
  Eye,
  Loader2,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  PhoneOff,
  Pin,
  RefreshCw,
  Video,
  VideoOff,
  Zap,
} from 'lucide-react';
import { memo, useId, useState } from 'react';
import type { CallPhase, CallStatus } from '../hooks/useLiveVoiceCall';
import { useAudioLevels } from '../utils/audioLevelStore';
import { formatPipCallDuration } from '../utils/documentPip';
import type { TransmittedVisionFrame, VisionWatchSource } from '../utils/imageFrame';
import type { MicHealthWarning } from '../utils/micWatchdog';
import { formatMiniCallStatus } from '../utils/persistentCall';
import type { Persona } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  classifyMicMeterZone,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
} from '../utils/telemetry';
import { hexToRgba } from '../utils/visualizerMath';
import { CallDurationLabel } from './CallDurationLabel';
import { CompactVisionDebugDrawer } from './CompactVisionDebugDrawer';
import { PersonaAvatar } from './PersonaAvatar';

export interface CallPopoutPanelProps {
  persona: Persona;
  voiceMode: VoiceEngineMode;
  status: CallStatus;
  callPhase: CallPhase;
  isMuted: boolean;
  pushToTalkEnabled: boolean;
  isPttHolding: boolean;
  watchSource: VisionWatchSource | null;
  lastSentFrame?: TransmittedVisionFrame | null;
  skippedVisionFrames?: number;
  lastResponseLatencyMs?: number | null;
  hasResumptionHandle?: boolean;
  goAwaySecondsLeft?: number | null;
  lastServerPacketAgoSec?: number | null;
  lastServerPacketTone?: 'dim' | 'normal' | 'amber';
  isSnappingScreen: boolean;
  micHealth?: MicHealthWarning | null;
  isReconnectingMic?: boolean;
  voiceFxEnabled?: boolean;
  onToggleVoiceFxBypass?: () => void;
  canPinLatest?: boolean;
  isLatestPinned?: boolean;
  isPinningLatest?: boolean;
  onPinLatest?: () => void;
  onReconnectMic?: () => void;
  onResizeForVisionDebug?: (expanded: boolean, hasVisionPreview: boolean) => void;
  onToggleMute: () => void;
  onSetPttHolding: (holding: boolean) => void;
  onSnapScreen: () => void;
  onToggleWatchScreen: () => void;
  onStopVision: () => void;
  onFocusMainWindow: () => void;
  onEndCall: () => void;
}

const PopoutSpeakingRing = memo(function PopoutSpeakingRing() {
  const { modelLevel } = useAudioLevels();
  const personaTalking = modelLevel > MODEL_AUDIBLE_THRESHOLD;
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute -inset-0.5 rounded-full border-2 border-[#23A55A] transition-opacity duration-150 ${
        personaTalking ? 'animate-pulse opacity-100' : 'opacity-0'
      }`}
      style={{
        boxShadow: personaTalking ? '0 0 12px rgba(35, 165, 90, 0.55)' : 'none',
      }}
    />
  );
});

const PopoutAvatarStatusDot = memo(function PopoutAvatarStatusDot({
  callPhase,
  isMuted,
}: {
  callPhase: CallPhase;
  isMuted: boolean;
}) {
  const { userLevel } = useAudioLevels(!isMuted);
  const userTalking = !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const statusMeta = formatMiniCallStatus({ callPhase, isMuted, userTalking });
  return (
    <span
      aria-hidden="true"
      className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#141517] ${statusMeta.dotClass}`}
    />
  );
});

const PopoutStatusLabel = memo(function PopoutStatusLabel({
  callPhase,
  isMuted,
}: {
  callPhase: CallPhase;
  isMuted: boolean;
}) {
  const { userLevel } = useAudioLevels(!isMuted);
  const userTalking = !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const statusMeta = formatMiniCallStatus({ callPhase, isMuted, userTalking });
  return (
    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight">
      {statusMeta.showSpinner ? (
        <Loader2
          className={`h-3 w-3 shrink-0 animate-spin ${statusMeta.textClass}`}
          aria-hidden="true"
        />
      ) : (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dotClass}`}
        />
      )}
      <span
        data-testid="popout-status-label"
        className={`truncate font-medium ${statusMeta.textClass}`}
      >
        {statusMeta.label}
      </span>
    </div>
  );
});

const PopoutAudioLevelStrip = memo(function PopoutAudioLevelStrip({
  isMuted,
  personaColor,
  voiceFxEnabled = false,
  onToggleVoiceFxBypass,
  canPinLatest = false,
  isLatestPinned = false,
  isPinningLatest = false,
  onPinLatest,
}: {
  isMuted: boolean;
  personaColor: string;
  voiceFxEnabled?: boolean;
  onToggleVoiceFxBypass?: () => void;
  canPinLatest?: boolean;
  isLatestPinned?: boolean;
  isPinningLatest?: boolean;
  onPinLatest?: () => void;
}) {
  const { userLevel, userClipping, modelLevel } = useAudioLevels();
  const personaTalking = modelLevel > MODEL_AUDIBLE_THRESHOLD;
  const modelPercent = Math.min(100, Math.max(0, Math.round(modelLevel * 100)));
  const userPercent = !isMuted ? Math.min(100, Math.max(0, Math.round(userLevel * 100))) : 0;
  const micZone = classifyMicMeterZone(userLevel, isMuted, userClipping);
  const micBarClass =
    micZone === 'clipping'
      ? 'bg-[#DA373C]'
      : micZone === 'loud'
        ? 'bg-[#F0B232]'
        : micZone === 'normal'
          ? 'bg-[#23A55A]'
          : 'bg-[#353840]';

  return (
    <div className="flex shrink-0 items-center gap-2 rounded-xl border border-white/[0.06] bg-[#1E1F22]/90 px-2.5 py-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="shrink-0 text-[10px] font-medium text-[#8B909A]">AI</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#2B2D31]">
          <div
            className="h-full w-full origin-left rounded-full transition-transform duration-75"
            style={{
              backgroundColor: personaTalking ? personaColor : '#43464E',
              transform: `scaleX(${Math.max(0.03, modelPercent / 100)})`,
            }}
          />
        </div>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="shrink-0 text-[10px] font-medium text-[#8B909A]">Mic</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#2B2D31]">
          <div
            className={`h-full w-full origin-left rounded-full transition-transform duration-75 ${micBarClass}`}
            style={{ transform: `scaleX(${Math.max(0.03, userPercent / 100)})` }}
          />
        </div>
      </div>

      {(onToggleVoiceFxBypass || onPinLatest) && (
        <div className="flex shrink-0 items-center gap-1 border-l border-white/[0.08] pl-1.5">
          {onToggleVoiceFxBypass && (
            <button
              type="button"
              onClick={onToggleVoiceFxBypass}
              aria-pressed={voiceFxEnabled}
              aria-label={voiceFxEnabled ? 'Bypass Voice FX' : 'Enable Voice FX'}
              title={voiceFxEnabled ? 'Voice FX On — click to bypass (F)' : 'Voice FX Bypassed — click to enable (F)'}
              data-testid="popout-voice-fx-toggle"
              className={`inline-flex h-5 shrink-0 items-center justify-center rounded-md border px-1.5 text-[10px] font-semibold leading-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                voiceFxEnabled
                  ? 'border-[#5865F2]/55 bg-[#5865F2]/20 text-[#C5CCFF] hover:bg-[#5865F2]/30'
                  : 'border-white/[0.08] bg-[#2B2D31] text-[#8B909A] hover:bg-[#353840] hover:text-[#F2F3F5]'
              }`}
            >
              FX
            </button>
          )}
          {onPinLatest && (
            <button
              type="button"
              onClick={onPinLatest}
              disabled={!canPinLatest || isPinningLatest}
              aria-pressed={isLatestPinned}
              aria-label={isLatestPinned ? 'Unpin latest reply' : 'Pin latest reply'}
              title={
                !canPinLatest
                  ? 'No finalized reply to pin yet'
                  : isLatestPinned
                    ? 'Unpin latest reply (Alt+P)'
                    : 'Pin latest reply (Alt+P)'
              }
              data-testid="popout-pin-latest-button"
              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
                isLatestPinned
                  ? 'border-[#F0B232]/50 bg-[#262014] text-[#F0B232] hover:bg-[#332917]'
                  : 'border-white/[0.08] bg-[#2B2D31] text-[#949BA4] hover:bg-[#353840] hover:text-[#FCE4B3]'
              }`}
            >
              {isPinningLatest ? (
                <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
              ) : (
                <Pin className="h-2.5 w-2.5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Lightweight Discord-grade always-on-top mini strip rendered via React `createPortal`
 * into a Chromium Document Picture-in-Picture window while all WebSockets, AudioEngine,
 * and Vision timers remain 100% owned by the opener window.
 */
export const CallPopoutPanel = memo(function CallPopoutPanel({
  persona,
  voiceMode,
  status,
  callPhase,
  isMuted,
  pushToTalkEnabled,
  isPttHolding,
  watchSource,
  lastSentFrame = null,
  skippedVisionFrames = 0,
  lastResponseLatencyMs = null,
  hasResumptionHandle = false,
  goAwaySecondsLeft = null,
  lastServerPacketAgoSec = null,
  lastServerPacketTone = 'dim',
  isSnappingScreen,
  micHealth = null,
  isReconnectingMic = false,
  voiceFxEnabled = false,
  onToggleVoiceFxBypass,
  canPinLatest = false,
  isLatestPinned = false,
  isPinningLatest = false,
  onPinLatest,
  onReconnectMic,
  onResizeForVisionDebug,
  onToggleMute,
  onSetPttHolding,
  onSnapScreen,
  onToggleWatchScreen,
  onStopVision,
  onFocusMainWindow,
  onEndCall,
}: CallPopoutPanelProps) {
  const [isVisionDebugExpanded, setIsVisionDebugExpanded] = useState(false);
  const debugDrawerId = useId();

  const isDuplex = voiceMode === 'duplex1';
  const personaTalking = callPhase === 'speaking';

  const isWatchingScreen = watchSource === 'screen';
  const isWatchingCamera = watchSource === 'camera';
  const isVisionActive = watchSource !== null;
  const hasVisionPreview = isVisionActive && lastSentFrame !== null;
  const canUseVision = status === 'connected';

  const handleToggleVisionDebug = () => {
    const nextExpanded = !isVisionDebugExpanded;
    setIsVisionDebugExpanded(nextExpanded);
    onResizeForVisionDebug?.(nextExpanded, hasVisionPreview);
  };

  const handleWatchAction = () => {
    if (isVisionActive) {
      onStopVision();
    } else {
      onToggleWatchScreen();
    }
  };

  const watchAriaLabel = isWatchingCamera
    ? 'Stop camera share'
    : isWatchingScreen
      ? 'Stop watching screen'
      : 'Watch screen';

  const watchTitle = isWatchingCamera
    ? 'Sharing camera — click to stop'
    : isWatchingScreen
      ? 'Watching screen — click to stop'
      : isDuplex
        ? 'Share screen (1 FPS)'
        : 'Watch screen (1 frame / 8s)';

  const muteLabel = pushToTalkEnabled
    ? isPttHolding
      ? 'Talking'
      : 'PTT'
    : isMuted
      ? 'Unmute'
      : 'Mute';

  const muteTitle = pushToTalkEnabled
    ? 'Push-to-Talk: press and hold to talk'
    : isMuted
      ? 'Unmute microphone'
      : 'Mute microphone';

  return (
    <div
      data-testid="call-popout-panel"
      style={{
        backgroundImage: `radial-gradient(ellipse 85% 110% at 10% 0%, ${hexToRgba(
          persona.avatarColor,
          personaTalking ? 0.24 : 0.14
        )}, transparent 70%)`,
      }}
      className="flex h-full w-full flex-col justify-between gap-2 overflow-y-auto bg-[#141517] p-3 text-[#F2F3F5] select-none"
    >
      {/* Top Row: Persona Avatar + Live Status + Vision/Debug Toggle + HH:MM:SS Duration */}
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
            <PopoutSpeakingRing />
            <PersonaAvatar
              name={persona.name}
              avatarColor={persona.avatarColor}
              avatarIcon={persona.avatarIcon}
              avatarImageUrl={persona.avatarImageUrl}
              size="sm"
            />
            <PopoutAvatarStatusDot callPhase={callPhase} isMuted={isMuted} />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold leading-tight text-[#F2F3F5]">
                {persona.name}
              </span>
              {isDuplex && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#5865F2]/45 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#C5CCFF] whitespace-nowrap">
                  <Zap className="h-2.5 w-2.5 text-[#9BA6FA]" aria-hidden="true" />
                  <span>Duplex</span>
                </span>
              )}
              {isVisionActive && (
                <span
                  data-testid="popout-vision-badge"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#23A55A]/45 bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#57F287] whitespace-nowrap"
                >
                  {isWatchingCamera ? (
                    <Video className="h-2.5 w-2.5" aria-hidden="true" />
                  ) : (
                    <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                  )}
                  <span>{isWatchingCamera ? 'Cam' : 'Watch'}</span>
                </span>
              )}
            </div>

            <PopoutStatusLabel callPhase={callPhase} isMuted={isMuted} />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleToggleVisionDebug}
            aria-expanded={isVisionDebugExpanded}
            aria-controls={debugDrawerId}
            aria-label={isVisionDebugExpanded ? 'Hide Vision and Debug' : 'Show Vision and Debug'}
            title="Vision & Debug"
            data-testid="popout-vision-debug-toggle"
            className={`inline-flex h-[26px] shrink-0 items-center gap-0.5 rounded-md border px-1.5 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#5865F2] ${
              isVisionDebugExpanded
                ? 'border-[#5865F2]/55 bg-[#1D2030] text-[#E3E7FF]'
                : 'border-white/[0.06] bg-[#1E1F22] text-[#B5BAC1] hover:bg-[#2B2D31] hover:text-white'
            }`}
          >
            {isVisionActive ? (
              <Eye className="h-3 w-3 shrink-0 text-[#57F287]" aria-hidden="true" />
            ) : (
              <Activity className="h-3 w-3 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
            )}
            {isVisionDebugExpanded ? (
              <ChevronUp className="h-3 w-3 shrink-0 text-[#949BA4]" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3 w-3 shrink-0 text-[#949BA4]" aria-hidden="true" />
            )}
          </button>

          <CallDurationLabel
            testId="popout-duration"
            format={formatPipCallDuration}
            className="shrink-0 rounded-md border border-white/[0.06] bg-[#1E1F22] px-2 py-1 font-mono text-[11px] font-medium tabular-nums text-[#B5BAC1] whitespace-nowrap"
          />
        </div>
      </div>

      {/* Subtle Live Audio Level Strip (AI Output + Mic Input + FX/Pin Quick Pills) */}
      <PopoutAudioLevelStrip
        isMuted={isMuted}
        personaColor={persona.avatarColor}
        voiceFxEnabled={voiceFxEnabled}
        onToggleVoiceFxBypass={onToggleVoiceFxBypass}
        canPinLatest={canPinLatest}
        isLatestPinned={isLatestPinned}
        isPinningLatest={isPinningLatest}
        onPinLatest={onPinLatest}
      />

      {/* Conditional Inline Amber Hardware Mic Health Recovery */}
      {micHealth !== null && onReconnectMic && (
        <div
          role="status"
          aria-live="polite"
          data-testid="popout-mic-health-banner"
          className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-[#F0B232]/40 bg-[#262014] px-2.5 py-1.5 text-[11px] text-[#FCE4B3]"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F0B232]" aria-hidden="true" />
            <span className="truncate font-medium">{micHealth.message}</span>
          </div>
          <button
            type="button"
            onClick={onReconnectMic}
            disabled={isReconnectingMic}
            data-testid="popout-reconnect-mic-button"
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[#F0B232]/50 bg-[#F0B232]/15 px-2 text-[10px] font-semibold text-[#FCE4B3] transition-colors hover:bg-[#F0B232]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
          >
            {isReconnectingMic ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
            )}
            <span>Reconnect Mic</span>
          </button>
        </div>
      )}

      {/* Collapsed-by-Default Vision & Debug Drawer */}
      {isVisionDebugExpanded && (
        <CompactVisionDebugDrawer
          id={debugDrawerId}
          testIdPrefix="popout"
          voiceMode={voiceMode}
          watchSource={watchSource}
          lastSentFrame={lastSentFrame}
          skippedVisionFrames={skippedVisionFrames}
          lastResponseLatencyMs={lastResponseLatencyMs}
          hasResumptionHandle={hasResumptionHandle}
          goAwaySecondsLeft={goAwaySecondsLeft}
          lastServerPacketAgoSec={lastServerPacketAgoSec}
          lastServerPacketTone={lastServerPacketTone}
        />
      )}

      {/* Compact 5-Action Control Row */}
      <div className="grid shrink-0 grid-cols-5 gap-1.5">
        {/* Mute / Unmute / Push-to-Talk */}
        <button
          type="button"
          onClick={pushToTalkEnabled ? undefined : onToggleMute}
          onPointerDown={pushToTalkEnabled ? () => onSetPttHolding(true) : undefined}
          onPointerUp={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
          onPointerLeave={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
          onPointerCancel={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
          aria-pressed={pushToTalkEnabled ? isPttHolding : isMuted}
          aria-label={muteTitle}
          title={muteTitle}
          data-testid="popout-mute-button"
          className={`inline-flex h-11 flex-col items-center justify-center gap-1 rounded-xl border px-1 text-[10px] font-medium leading-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
            pushToTalkEnabled
              ? isPttHolding
                ? 'border-[#23A55A]/70 bg-[#182B20] text-[#B8F5CC]'
                : 'border-[#5865F2]/50 bg-[#1D2030] text-[#DBDEE1] hover:bg-[#25293D]'
              : isMuted
                ? 'border-[#DA373C]/60 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                : 'border-white/[0.07] bg-[#1E1F22] text-[#F2F3F5] hover:bg-[#2B2D31]'
          }`}
        >
          {isMuted ? (
            <MicOff
              className={`h-3.5 w-3.5 shrink-0 ${pushToTalkEnabled ? 'text-[#9BA6FA]' : 'text-[#F2797D]'}`}
              aria-hidden="true"
            />
          ) : (
            <Mic
              className={`h-3.5 w-3.5 shrink-0 ${isPttHolding ? 'text-[#23A55A]' : 'text-[#DBDEE1]'}`}
              aria-hidden="true"
            />
          )}
          <span>{muteLabel}</span>
        </button>

        {/* Snap Screen */}
        <button
          type="button"
          onClick={onSnapScreen}
          disabled={!canUseVision || isSnappingScreen}
          aria-label="Snap screen"
          title="Snap 1 screen frame (768px JPEG)"
          data-testid="popout-snap-button"
          className="inline-flex h-11 flex-col items-center justify-center gap-1 rounded-xl border border-white/[0.07] bg-[#1E1F22] px-1 text-[10px] font-medium leading-none text-[#F2F3F5] transition-colors hover:bg-[#2B2D31] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
        >
          <Camera className="h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
          <span>Snap</span>
        </button>

        {/* Watch / Stop Watch (reflects both Screen & Camera active state cleanly) */}
        <button
          type="button"
          onClick={handleWatchAction}
          disabled={!isVisionActive && !canUseVision}
          aria-pressed={isVisionActive}
          aria-label={watchAriaLabel}
          title={watchTitle}
          data-testid="popout-watch-button"
          className={`inline-flex h-11 flex-col items-center justify-center gap-1 rounded-xl border px-1 text-[10px] font-medium leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
            isVisionActive
              ? 'border-[#23A55A]/65 bg-[#182B20] text-[#D2F7DE] hover:border-[#DA373C]/65 hover:bg-[#2E1A1C] hover:text-[#F8D0D2]'
              : 'border-white/[0.07] bg-[#1E1F22] text-[#F2F3F5] hover:bg-[#2B2D31]'
          }`}
        >
          {isWatchingCamera ? (
            <VideoOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : isWatchingScreen ? (
            <MonitorOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Monitor className="h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
          )}
          <span>{isVisionActive ? 'Stop' : 'Watch'}</span>
        </button>

        {/* Focus Main Vesper Window */}
        <button
          type="button"
          onClick={onFocusMainWindow}
          aria-label="Focus main Vesper window"
          title="Bring main Vesper Voice window to front"
          data-testid="popout-focus-button"
          className="inline-flex h-11 flex-col items-center justify-center gap-1 rounded-xl border border-white/[0.07] bg-[#1E1F22] px-1 text-[10px] font-medium leading-none text-[#DBDEE1] transition-colors hover:bg-[#2B2D31] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap"
        >
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
          <span>Focus</span>
        </button>

        {/* End Call */}
        <button
          type="button"
          onClick={onEndCall}
          aria-label={`End call with ${persona.name}`}
          title={`End call with ${persona.name}`}
          data-testid="popout-end-button"
          className="inline-flex h-11 flex-col items-center justify-center gap-1 rounded-xl bg-[#DA373C] px-1 text-[10px] font-semibold leading-none text-white transition-colors hover:bg-[#C12F34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white whitespace-nowrap"
        >
          <PhoneOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>End</span>
        </button>
      </div>
    </div>
  );
});
