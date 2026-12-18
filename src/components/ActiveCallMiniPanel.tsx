import {
  AlertTriangle,
  ArrowUpRight,
  Loader2,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  RefreshCw,
  Video,
} from 'lucide-react';
import type { CallPhase } from '../hooks/useLiveVoiceCall';
import { formatCallDuration } from '../utils/captions';
import type { VisionWatchSource } from '../utils/imageFrame';
import type { MicHealthWarning } from '../utils/micWatchdog';
import { formatMiniCallStatus } from '../utils/persistentCall';
import type { Persona } from '../utils/personaStorage';
import { MIC_SPEECH_THRESHOLD, MODEL_AUDIBLE_THRESHOLD } from '../utils/telemetry';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

export interface ActiveCallMiniPanelProps {
  persona: Persona;
  callPhase: CallPhase;
  isMuted: boolean;
  pushToTalkEnabled: boolean;
  isPttHolding: boolean;
  userLevel: number;
  modelLevel: number;
  durationSeconds: number;
  watchSource: VisionWatchSource | null;
  micHealth?: MicHealthWarning | null;
  isReconnectingMic?: boolean;
  onReconnectMic?: () => void;
  onToggleMute: () => void;
  onSetPttHolding: (holding: boolean) => void;
  onReturnToCall: () => void;
  onEndCall: () => void;
}

/**
 * Discord-style persistent Mini Active Call Panel rendered when browsing a
 * different persona during an active voice call:
 * - Desktop (`md+`): sleek floating bottom-right card above the composer.
 * - Mobile (`< md`, e.g., Galaxy S25 Ultra): compact pinned bar at the bottom
 *   of the workspace so the viewed transcript & Switch Call bar stay unobstructed.
 */
export function ActiveCallMiniPanel({
  persona,
  callPhase,
  isMuted,
  pushToTalkEnabled,
  isPttHolding,
  userLevel,
  modelLevel,
  durationSeconds,
  watchSource,
  micHealth = null,
  isReconnectingMic = false,
  onReconnectMic,
  onToggleMute,
  onSetPttHolding,
  onReturnToCall,
  onEndCall,
}: ActiveCallMiniPanelProps) {
  const personaTalking = modelLevel > MODEL_AUDIBLE_THRESHOLD;
  const userTalking = !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const statusMeta = formatMiniCallStatus({ callPhase, isMuted, userTalking });
  const durationLabel = formatCallDuration(durationSeconds);
  const visionLabel = watchSource === 'camera' ? 'Cam' : watchSource === 'screen' ? 'Watch' : null;

  const muteAriaLabel = pushToTalkEnabled
    ? isPttHolding
      ? 'Push-to-Talk active'
      : 'Hold to talk'
    : isMuted
      ? `Unmute microphone on call with ${persona.name}`
      : `Mute microphone on call with ${persona.name}`;

  const muteTitle = pushToTalkEnabled
    ? 'Push-to-Talk: Hold Space or press & hold'
    : isMuted
      ? 'Unmute mic (M)'
      : 'Mute mic (M)';

  const muteButtonClass = pushToTalkEnabled
    ? isPttHolding
      ? 'border-[#23A55A]/65 bg-[#182B20] text-[#B8F5CC]'
      : 'border-[#5865F2]/45 bg-[#1D2030] text-[#DBDEE1] hover:bg-[#25293D]'
    : isMuted
      ? 'border-[#DA373C]/55 bg-[#2E1A1C] text-[#F8D0D2] hover:bg-[#3A2023]'
      : 'border-hairline bg-elevated text-[#F2F3F5] hover:bg-elevated-2';

  const accentGlowStyle = {
    backgroundImage: `radial-gradient(ellipse 80% 130% at 8% 0%, ${hexToRgba(
      persona.avatarColor,
      personaTalking ? 0.24 : 0.14
    )}, transparent 72%)`,
    borderColor: personaTalking
      ? 'rgba(35, 165, 90, 0.55)'
      : hexToRgba(persona.avatarColor, 0.34),
  };

  return (
    <>
      {/* Desktop Floating Bottom-Right Discord-Style Active Call Card */}
      <aside
        aria-label={`Active voice call with ${persona.name}`}
        data-testid="active-call-mini-card"
        style={accentGlowStyle}
        className="vesper-frost-surface animate-stage-reveal fixed right-5 bottom-[5.5rem] z-30 hidden w-[340px] max-w-[calc(100vw-2.5rem)] flex-col gap-2.5 overflow-hidden rounded-2xl border bg-sidebar/95 p-3 shadow-[0_18px_48px_rgba(0,0,0,0.62)] backdrop-blur-xl md:flex"
      >
        <div className="flex items-center justify-between gap-2.5">
          {/* Clickable Call Identity -> 1-Click Return to Call */}
          <button
            type="button"
            onClick={onReturnToCall}
            data-testid="mini-card-identity-return"
            title={`Return to call with ${persona.name}`}
            className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-0.5 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
          >
            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-0.5 rounded-full border-2 border-[#23A55A] transition-opacity duration-100"
                style={{
                  opacity: personaTalking ? 1 : 0,
                  boxShadow: personaTalking ? '0 0 10px rgba(35, 165, 90, 0.55)' : 'none',
                }}
              />
              <PersonaAvatar
                name={persona.name}
                avatarColor={persona.avatarColor}
                avatarIcon={persona.avatarIcon}
                avatarImageUrl={persona.avatarImageUrl}
                size="sm"
              />
              <span
                aria-hidden="true"
                className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar bg-[#23A55A]"
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold leading-tight text-[#F2F3F5] group-hover:text-white">
                  {persona.name}
                </span>
                {visionLabel && (
                  <span
                    data-testid="mini-call-vision-pill"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#23A55A]/40 bg-[#23A55A]/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-[#57F287] whitespace-nowrap"
                  >
                    {watchSource === 'camera' ? (
                      <Video className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                    <span>{visionLabel}</span>
                  </span>
                )}
              </div>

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
                <span className={`truncate font-medium ${statusMeta.textClass}`}>
                  {statusMeta.label}
                </span>
                <span aria-hidden="true" className="text-white/20">
                  ·
                </span>
                <span
                  data-testid="mini-call-duration"
                  className="shrink-0 font-mono tabular-nums text-[#8B909A]"
                >
                  {durationLabel}
                </span>
              </div>
            </div>
          </button>

          {/* Quick Mute + End Call */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={pushToTalkEnabled ? undefined : onToggleMute}
              onPointerDown={pushToTalkEnabled ? () => onSetPttHolding(true) : undefined}
              onPointerUp={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
              onPointerLeave={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
              aria-pressed={pushToTalkEnabled ? isPttHolding : isMuted}
              aria-label={muteAriaLabel}
              title={muteTitle}
              data-testid="mini-call-mute-button"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] ${muteButtonClass}`}
            >
              {isMuted ? (
                <MicOff
                  className={`h-3.5 w-3.5 ${pushToTalkEnabled ? 'text-[#9BA6FA]' : 'text-[#F2797D]'}`}
                  aria-hidden="true"
                />
              ) : (
                <Mic
                  className={`h-3.5 w-3.5 ${isPttHolding ? 'text-[#23A55A]' : 'text-[#DBDEE1]'}`}
                  aria-hidden="true"
                />
              )}
            </button>

            <button
              type="button"
              onClick={onEndCall}
              aria-label={`End call with ${persona.name}`}
              title={`End call with ${persona.name}`}
              data-testid="mini-call-end-button"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#DA373C] text-white shadow-[0_2px_10px_rgba(218,55,60,0.3)] transition-colors hover:bg-[#C12F34] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <PhoneOff className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Optional compact mic health alert when hardware mic drops while browsing */}
        {micHealth !== null && onReconnectMic && (
          <div
            role="status"
            aria-live="polite"
            data-testid="mini-call-mic-health-banner"
            className="flex items-center justify-between gap-2 rounded-xl border border-[#F0B232]/40 bg-[#262014]/95 px-2.5 py-1.5 text-[11px] text-[#FCE4B3]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3 w-3 shrink-0 text-[#F0B232]" aria-hidden="true" />
              <span className="truncate font-medium">{micHealth.message}</span>
            </div>
            <button
              type="button"
              onClick={onReconnectMic}
              disabled={isReconnectingMic}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[#F0B232]/50 bg-[#F0B232]/15 px-2 text-[11px] font-semibold text-[#FCE4B3] transition-colors hover:bg-[#F0B232]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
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

        {/* Dedicated 1-Click Return to Call Action */}
        <button
          type="button"
          onClick={onReturnToCall}
          data-testid="mini-call-return-button"
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl border border-[#23A55A]/35 bg-[#182B20]/90 px-3 text-xs font-semibold text-[#B8F5CC] transition-colors hover:border-[#23A55A]/55 hover:bg-[#1E3628] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#23A55A]"
        >
          <span>Return to Call</span>
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </button>
      </aside>

      {/* Mobile Compact Pinned Bar (S25 Ultra / < md) — sits cleanly at bottom of workspace */}
      <div
        role="region"
        aria-label={`Active voice call with ${persona.name}`}
        data-testid="active-call-mini-bar"
        style={{
          backgroundImage: `linear-gradient(90deg, ${hexToRgba(
            persona.avatarColor,
            personaTalking ? 0.22 : 0.14
          )}, transparent 65%)`,
          borderTopColor: personaTalking
            ? 'rgba(35, 165, 90, 0.5)'
            : hexToRgba(persona.avatarColor, 0.32),
        }}
        className="vesper-frost-dock animate-stage-reveal safe-area-bottom relative z-20 flex shrink-0 flex-col gap-2 border-t bg-sidebar/95 px-3 pt-2 backdrop-blur-xl md:hidden"
      >
        {micHealth !== null && onReconnectMic && (
          <div
            role="status"
            aria-live="polite"
            data-testid="mini-bar-mic-health-banner"
            className="flex items-center justify-between gap-2 rounded-xl border border-[#F0B232]/40 bg-[#262014]/95 px-2.5 py-1.5 text-[11px] text-[#FCE4B3]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertTriangle className="h-3 w-3 shrink-0 text-[#F0B232]" aria-hidden="true" />
              <span className="truncate font-medium">{micHealth.message}</span>
            </div>
            <button
              type="button"
              onClick={onReconnectMic}
              disabled={isReconnectingMic}
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[#F0B232]/50 bg-[#F0B232]/15 px-2 text-[11px] font-semibold text-[#FCE4B3] transition-colors hover:bg-[#F0B232]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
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
        <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onReturnToCall}
          data-testid="mini-bar-return-button"
          aria-label={`Return to active call with ${persona.name}`}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
        >
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-0.5 rounded-full border-2 border-[#23A55A] transition-opacity duration-100"
              style={{ opacity: personaTalking ? 1 : 0 }}
            />
            <PersonaAvatar
              name={persona.name}
              avatarColor={persona.avatarColor}
              avatarIcon={persona.avatarIcon}
              avatarImageUrl={persona.avatarImageUrl}
              size="sm"
            />
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar bg-[#23A55A]"
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold leading-tight text-[#F2F3F5]">
                {persona.name}
              </span>
              {visionLabel && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[#23A55A]/20 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-[#57F287]">
                  {watchSource === 'camera' ? (
                    <Video className="h-2.5 w-2.5" aria-hidden="true" />
                  ) : (
                    <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                  )}
                  <span>{visionLabel}</span>
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1 text-[11px] leading-tight">
              {statusMeta.showSpinner ? (
                <Loader2
                  className={`h-2.5 w-2.5 shrink-0 animate-spin ${statusMeta.textClass}`}
                  aria-hidden="true"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dotClass}`}
                />
              )}
              <span className={`truncate font-medium ${statusMeta.textClass}`}>
                {statusMeta.label}
              </span>
              <span aria-hidden="true" className="text-white/20">
                ·
              </span>
              <span className="shrink-0 font-mono tabular-nums text-[#8B909A]">
                {durationLabel}
              </span>
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onReturnToCall}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-[#23A55A]/40 bg-[#182B20] px-2.5 text-[11px] font-semibold text-[#B8F5CC] transition-colors hover:bg-[#1E3628] whitespace-nowrap"
          >
            <span>Return</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={pushToTalkEnabled ? undefined : onToggleMute}
            onPointerDown={pushToTalkEnabled ? () => onSetPttHolding(true) : undefined}
            onPointerUp={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
            onPointerLeave={pushToTalkEnabled ? () => onSetPttHolding(false) : undefined}
            aria-pressed={pushToTalkEnabled ? isPttHolding : isMuted}
            aria-label={muteAriaLabel}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${muteButtonClass}`}
          >
            {isMuted ? (
              <MicOff
                className={`h-3.5 w-3.5 ${pushToTalkEnabled ? 'text-[#9BA6FA]' : 'text-[#F2797D]'}`}
                aria-hidden="true"
              />
            ) : (
              <Mic
                className={`h-3.5 w-3.5 ${isPttHolding ? 'text-[#23A55A]' : 'text-[#DBDEE1]'}`}
                aria-hidden="true"
              />
            )}
          </button>

          <button
            type="button"
            onClick={onEndCall}
            aria-label={`End call with ${persona.name}`}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#DA373C] text-white transition-colors hover:bg-[#C12F34]"
          >
            <PhoneOff className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        </div>
      </div>
    </>
  );
}
