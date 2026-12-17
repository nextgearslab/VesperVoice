import {
  ArrowUpLeft,
  Camera,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Phone,
  PhoneOff,
  Zap,
} from 'lucide-react';
import type { CallPhase, CallStatus } from '../hooks/useLiveVoiceCall';
import { formatCallDuration } from '../utils/captions';
import type { Persona } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import {
  classifyMicMeterZone,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
} from '../utils/telemetry';

interface MiniCallOverlayProps {
  persona: Persona;
  voiceMode: VoiceEngineMode;
  status: CallStatus;
  callPhase: CallPhase;
  isCallActive: boolean;
  isMuted: boolean;
  pushToTalkEnabled: boolean;
  isPttHolding: boolean;
  isWatchingScreen: boolean;
  isSnappingScreen: boolean;
  userLevel: number;
  userClipping: boolean;
  modelLevel: number;
  durationSeconds: number;
  onToggleMute: () => void;
  onSetPttHolding: (holding: boolean) => void;
  onToggleWatchScreen: () => void;
  onSnapScreen: () => void;
  onToggleCall: () => void;
  onReturnToTab: () => void;
}

function getMiniStatusMeta(
  callPhase: CallPhase,
  isMuted: boolean,
  userTalking: boolean
): { label: string; dotClass: string; textClass: string } {
  switch (callPhase) {
    case 'speaking':
      return { label: 'AI Speaking', dotClass: 'bg-[#23A55A]', textClass: 'text-[#57F287]' };
    case 'thinking':
      return { label: 'Thinking...', dotClass: 'bg-[#9BA6FA]', textClass: 'text-[#9BA6FA]' };
    case 'searching':
      return { label: 'Searching web...', dotClass: 'bg-[#7DD3FC]', textClass: 'text-[#7DD3FC]' };
    case 'waiting_on_google':
      return { label: 'Waiting on Google', dotClass: 'bg-[#F0B232]', textClass: 'text-[#F0B232]' };
    case 'connecting':
      return { label: 'Connecting...', dotClass: 'bg-[#949BA4]', textClass: 'text-[#B5BAC1]' };
    case 'loading_memory':
      return { label: 'Loading memory...', dotClass: 'bg-[#9BA6FA]', textClass: 'text-[#9BA6FA]' };
    case 'reconnecting':
      return { label: 'Reconnecting...', dotClass: 'bg-[#F0B232]', textClass: 'text-[#F0B232]' };
    case 'rolling_over':
      return { label: 'Rolling over...', dotClass: 'bg-[#F0B232]', textClass: 'text-[#F0B232]' };
    case 'listening':
      if (isMuted) {
        return { label: 'Listening · Muted', dotClass: 'bg-[#DA373C]', textClass: 'text-[#F2797D]' };
      }
      if (userTalking) {
        return { label: 'You are speaking', dotClass: 'bg-[#23A55A]', textClass: 'text-[#57F287]' };
      }
      return { label: 'Listening', dotClass: 'bg-[#23A55A]', textClass: 'text-[#B5BAC1]' };
    case 'idle':
    default:
      return { label: 'Standby', dotClass: 'bg-[#4E5058]', textClass: 'text-[#80848E]' };
  }
}

export function MiniCallOverlay({
  persona,
  voiceMode,
  status,
  callPhase,
  isCallActive,
  isMuted,
  pushToTalkEnabled,
  isPttHolding,
  isWatchingScreen,
  isSnappingScreen,
  userLevel,
  userClipping,
  modelLevel,
  durationSeconds,
  onToggleMute,
  onSetPttHolding,
  onToggleWatchScreen,
  onSnapScreen,
  onToggleCall,
  onReturnToTab,
}: MiniCallOverlayProps) {
  const isDuplex = voiceMode === 'duplex1';
  const personaInitial = (persona.name.trim()[0] || '?').toUpperCase();
  const personaTalking = isCallActive && modelLevel > MODEL_AUDIBLE_THRESHOLD;
  const userTalking = isCallActive && !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;

  const modelPercent = isCallActive
    ? Math.min(100, Math.max(0, Math.round(modelLevel * 100)))
    : 0;
  const userPercent =
    isCallActive && !isMuted ? Math.min(100, Math.max(0, Math.round(userLevel * 100))) : 0;

  const micZone = classifyMicMeterZone(
    isCallActive ? userLevel : 0,
    isMuted || !isCallActive,
    userClipping
  );
  const micBarClass =
    micZone === 'clipping'
      ? 'bg-[#DA373C]'
      : micZone === 'loud'
        ? 'bg-[#F0B232]'
        : micZone === 'normal'
          ? 'bg-[#23A55A]'
          : 'bg-[#353840]';

  const statusMeta = getMiniStatusMeta(callPhase, isMuted, userTalking);
  const canUseVision = status === 'connected';

  return (
    <div
      data-testid="mini-call-overlay"
      className="flex h-full w-full flex-col justify-between bg-[#111214] p-3 text-[#F2F3F5] select-none"
    >
      {/* Top Row: Persona Identity + Timer + Return to Tab */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-0.5 rounded-full border-2 border-[#23A55A] transition-opacity duration-100"
              style={{ opacity: personaTalking ? 1 : 0 }}
            />
            <div
              className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold text-white"
              style={{ backgroundColor: persona.avatarColor }}
            >
              {personaInitial}
            </div>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold leading-tight text-[#F2F3F5]">
                {persona.name}
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                  isDuplex
                    ? 'border-[#5865F2]/45 bg-[#5865F2]/15 text-[#C5CCFF]'
                    : 'border-[#2B2D31] bg-[#1E1F22] text-[#949BA4]'
                }`}
              >
                {isDuplex && <Zap className="h-2.5 w-2.5 text-[#9BA6FA]" aria-hidden="true" />}
                <span>{isDuplex ? 'Duplex' : 'Live'}</span>
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dotClass}`}
              />
              <span className={`truncate font-medium ${statusMeta.textClass}`}>
                {statusMeta.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isCallActive && (
            <span className="font-mono text-[11px] tabular-nums text-[#949BA4] whitespace-nowrap">
              {formatCallDuration(durationSeconds)}
            </span>
          )}
          <button
            type="button"
            onClick={onReturnToTab}
            aria-label="Return to main window"
            title="Return to main window"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#2B2D31] bg-[#1E1F22] text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5]"
          >
            <ArrowUpLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Middle Row: Compact Dual Live Audio Meter (AI Output + Mic Input) */}
      <div className="space-y-1.5 rounded-xl border border-[#232428] bg-[#16171A] px-2.5 py-2">
        <div className="flex items-center gap-2">
          <span className="w-7 shrink-0 text-[10px] font-medium text-[#80848E] whitespace-nowrap">
            AI
          </span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#26282D]">
            <div
              className="h-full w-full origin-left rounded-full transition-transform duration-75"
              style={{
                backgroundColor: personaTalking ? persona.avatarColor : '#353840',
                transform: `scaleX(${Math.max(0.02, modelPercent / 100)})`,
              }}
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-7 shrink-0 text-[10px] font-medium text-[#80848E] whitespace-nowrap">
            Mic
          </span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#26282D]">
            <div
              className={`h-full w-full origin-left rounded-full transition-transform duration-75 ${micBarClass}`}
              style={{ transform: `scaleX(${Math.max(0.02, userPercent / 100)})` }}
            />
          </div>
        </div>
      </div>

      {/* Bottom Row: Crisp Non-Wrapping Call Controls */}
      <div className="grid grid-cols-4 gap-1.5">
        {/* Mute / Push-to-Talk */}
        <button
          type="button"
          onClick={pushToTalkEnabled ? undefined : onToggleMute}
          onPointerDown={pushToTalkEnabled ? () => onSetPttHolding(true) : undefined}
          onPointerUp={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
          onPointerLeave={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
          aria-pressed={pushToTalkEnabled ? isPttHolding : isMuted}
          title={pushToTalkEnabled ? 'Hold to talk' : isMuted ? 'Unmute mic' : 'Mute mic'}
          className={`inline-flex h-9 items-center justify-center gap-1 rounded-lg border px-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
            pushToTalkEnabled
              ? isPttHolding
                ? 'border-[#23A55A]/70 bg-[#1B3324] text-[#B8F5CC]'
                : 'border-[#5865F2]/50 bg-[#1E1F2A] text-[#DBDEE1] hover:bg-[#262836]'
              : isMuted
                ? 'border-[#DA373C]/60 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
                : 'border-[#2B2D31] bg-[#1E1F22] text-[#F2F3F5] hover:bg-[#2B2D31]'
          }`}
        >
          {isMuted ? (
            <MicOff className="h-3.5 w-3.5 shrink-0 text-[#F2797D]" aria-hidden="true" />
          ) : (
            <Mic className="h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
          )}
          <span>{pushToTalkEnabled ? 'PTT' : isMuted ? 'Muted' : 'Mute'}</span>
        </button>

        {/* Watch Screen Toggle */}
        <button
          type="button"
          onClick={onToggleWatchScreen}
          disabled={!isWatchingScreen && !canUseVision}
          aria-pressed={isWatchingScreen}
          title={isWatchingScreen ? 'Stop watching screen' : 'Watch screen'}
          className={`inline-flex h-9 items-center justify-center gap-1 rounded-lg border px-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap ${
            isWatchingScreen
              ? 'border-[#23A55A]/70 bg-[#182B20] text-[#D2F7DE] hover:bg-[#2E1A1C] hover:border-[#DA373C]/70 hover:text-[#F8D0D2]'
              : 'border-[#2B2D31] bg-[#1E1F22] text-[#F2F3F5] hover:bg-[#2B2D31]'
          }`}
        >
          {isWatchingScreen ? (
            <MonitorOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Monitor className="h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
          )}
          <span>{isWatchingScreen ? 'Stop' : 'Watch'}</span>
        </button>

        {/* Snap Screen */}
        <button
          type="button"
          onClick={onSnapScreen}
          disabled={!canUseVision || isSnappingScreen}
          title="Snap 1 screen frame (768px JPEG)"
          className="inline-flex h-9 items-center justify-center gap-1 rounded-lg border border-[#2B2D31] bg-[#1E1F22] px-1.5 text-[11px] font-medium text-[#F2F3F5] transition-colors hover:bg-[#2B2D31] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
        >
          <Camera className="h-3.5 w-3.5 shrink-0 text-[#B5BAC1]" aria-hidden="true" />
          <span>Snap</span>
        </button>

        {/* End / Start Call */}
        <button
          type="button"
          onClick={onToggleCall}
          title={isCallActive ? 'End Call' : 'Start Call'}
          className={`inline-flex h-9 items-center justify-center gap-1 rounded-lg px-1.5 text-[11px] font-semibold text-white transition-colors whitespace-nowrap ${
            isCallActive
              ? 'bg-[#DA373C] hover:bg-[#C12F34]'
              : 'bg-[#23A55A] hover:bg-[#1E8E4C]'
          }`}
        >
          {isCallActive ? (
            <>
              <PhoneOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>End</span>
            </>
          ) : (
            <>
              <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Call</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}
