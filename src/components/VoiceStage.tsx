import { memo } from 'react';
import {
  AlertTriangle,
  Globe,
  Loader2,
  Mic,
  MicOff,
  RefreshCw,
  User,
} from 'lucide-react';
import { AudioVisualizerCanvas } from './AudioVisualizerCanvas';
import { PersonaAvatar } from './PersonaAvatar';
import type { CallPhase, CallStatus } from '../hooks/useLiveVoiceCall';
import { useAudioLevels } from '../utils/audioLevelStore';
import type { MicHealthWarning } from '../utils/micWatchdog';
import type { Persona } from '../utils/personaStorage';
import {
  classifyMicMeterZone,
  formatLatencyMs,
  MIC_SPEECH_THRESHOLD,
  MODEL_AUDIBLE_THRESHOLD,
} from '../utils/telemetry';
import {
  hasCustomUserProfileAppearance,
  toPersonaAvatarProps,
} from '../utils/userProfile';
import type { UserProfileAppearance } from '../utils/userProfile';
import { hexToRgba } from '../utils/visualizerMath';

interface VoiceStageProps {
  persona: Persona;
  userProfile?: UserProfileAppearance;
  userDisplayName?: string;
  status: CallStatus;
  callPhase: CallPhase;
  isMuted: boolean;
  pushToTalkEnabled?: boolean;
  isModelSpeaking: boolean;
  inputAnalyser?: AnalyserNode | null;
  outputAnalyser?: AnalyserNode | null;
  activeMicName: string;
  noMicSignalWarning: boolean;
  micHealth?: MicHealthWarning | null;
  isReconnectingMic?: boolean;
  onReconnectMic?: () => void;
  loadingMemoryLines: number;
  thinkingElapsedSec: number;
  waitingOnGoogleSec: number | null;
  lastResponseLatencyMs: number | null;
}

interface PersonaAudioRingProps {
  active: boolean;
}

const PersonaAudioRing = memo(function PersonaAudioRing({ active }: PersonaAudioRingProps) {
  const { modelLevel } = useAudioLevels(active);
  const personaTalking = active && modelLevel > MODEL_AUDIBLE_THRESHOLD;
  const personaRingOpacity = personaTalking ? Math.min(1, 0.55 + modelLevel * 0.45) : 0;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute -inset-1 rounded-full border-2 border-[#23A55A] transition-opacity duration-100"
      style={{
        opacity: personaRingOpacity,
        boxShadow: personaTalking
          ? `0 0 ${10 + Math.round(modelLevel * 12)}px rgba(35, 165, 90, 0.55)`
          : 'none',
      }}
    />
  );
});

const PersonaAudioMeter = memo(function PersonaAudioMeter({
  analyser,
  active,
  isModelSpeaking,
  color,
}: {
  analyser: AnalyserNode | null;
  active: boolean;
  isModelSpeaking: boolean;
  color: string;
}) {
  const { modelLevel } = useAudioLevels(active);
  const modelVisualizerAwake =
    active && (isModelSpeaking || modelLevel > MODEL_AUDIBLE_THRESHOLD);
  return (
    <AudioVisualizerCanvas
      analyser={analyser}
      active={active}
      isAwake={modelVisualizerAwake}
      level={modelLevel}
      color={color}
      ariaLabel="AI voice output visualizer"
      testId="model-audio-meter"
      className="mt-2 h-7 w-full sm:h-8"
    />
  );
});

const UserAudioRing = memo(function UserAudioRing({
  active,
  isMuted,
}: {
  active: boolean;
  isMuted: boolean;
}) {
  const { userLevel, userClipping } = useAudioLevels(active && !isMuted);
  const userTalking = active && !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const userRingOpacity = userTalking ? Math.min(1, 0.55 + userLevel * 0.45) : 0;
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute -inset-1 rounded-full border-2 transition-opacity duration-100 ${
        userClipping ? 'border-[#DA373C]' : 'border-[#23A55A]'
      }`}
      style={{
        opacity: userRingOpacity,
        boxShadow: userTalking
          ? userClipping
            ? '0 0 14px rgba(218, 55, 60, 0.55)'
            : `0 0 ${10 + Math.round(userLevel * 12)}px rgba(35, 165, 90, 0.55)`
          : 'none',
      }}
    />
  );
});

const UserStateText = memo(function UserStateText({
  active,
  isMuted,
  pushToTalkEnabled,
}: {
  active: boolean;
  isMuted: boolean;
  pushToTalkEnabled: boolean;
}) {
  const { userLevel, userClipping } = useAudioLevels(active && !isMuted);
  const userTalking = active && !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const userStateLabel = !active
    ? pushToTalkEnabled
      ? 'Push-to-Talk'
      : isMuted
        ? 'Muted'
        : 'Ready'
    : isMuted
      ? pushToTalkEnabled
        ? 'Hold Space to talk'
        : 'Muted'
      : userClipping
        ? 'Clipping'
        : userTalking
          ? 'Speaking'
          : 'Connected';

  return (
    <p
      className={`truncate text-sm font-medium transition-colors duration-150 ${
        isMuted
          ? 'text-[#F2797D]'
          : userClipping
            ? 'text-[#F2797D]'
            : userTalking
              ? 'text-[#23A55A]'
              : 'text-[#949BA4]'
      }`}
    >
      {userStateLabel}
    </p>
  );
});

const UserAudioMeter = memo(function UserAudioMeter({
  analyser,
  active,
  isMuted,
}: {
  analyser: AnalyserNode | null;
  active: boolean;
  isMuted: boolean;
}) {
  const { userLevel, userClipping } = useAudioLevels(active && !isMuted);
  const micMeterZone = classifyMicMeterZone(
    active ? userLevel : 0,
    isMuted || !active,
    userClipping
  );
  const micVisualizerColor =
    micMeterZone === 'clipping'
      ? '#DA373C'
      : micMeterZone === 'loud'
        ? '#F0B232'
        : '#23A55A';
  const userVisualizerAwake = active && !isMuted && userLevel > 0.008;

  return (
    <AudioVisualizerCanvas
      analyser={analyser}
      active={active && !isMuted}
      isAwake={userVisualizerAwake}
      level={isMuted ? 0 : userLevel}
      color={micVisualizerColor}
      ariaLabel="Microphone input visualizer"
      testId="user-mic-meter"
      meterZone={micMeterZone}
      className="mt-2 h-7 w-full sm:h-8"
    />
  );
});

export const VoiceStage = memo(function VoiceStage({
  persona,
  userProfile,
  userDisplayName = 'You',
  status,
  callPhase,
  isMuted,
  pushToTalkEnabled = false,
  isModelSpeaking,
  inputAnalyser = null,
  outputAnalyser = null,
  activeMicName,
  noMicSignalWarning,
  micHealth = null,
  isReconnectingMic = false,
  onReconnectMic,
  loadingMemoryLines,
  thinkingElapsedSec,
  waitingOnGoogleSec,
  lastResponseLatencyMs,
}: VoiceStageProps) {
  const isCallActive = status !== 'idle';
  const personaTalking = isCallActive && (callPhase === 'speaking' || isModelSpeaking);

  let personaStateLabel = 'Connecting...';
  let personaStatusTone = 'text-[#949BA4]';
  let showSpinner = false;
  let showSearchIcon = false;

  switch (callPhase) {
    case 'idle':
      personaStateLabel = 'Standby';
      personaStatusTone = 'text-[#949BA4]';
      break;
    case 'connecting':
      personaStateLabel = 'Connecting...';
      personaStatusTone = 'text-[#B5BAC1]';
      showSpinner = true;
      break;
    case 'loading_memory':
      personaStateLabel =
        loadingMemoryLines > 0
          ? `Loading memory (${loadingMemoryLines} ${loadingMemoryLines === 1 ? 'line' : 'lines'})...`
          : 'Loading memory...';
      personaStatusTone = 'text-[#9BA6FA]';
      showSpinner = true;
      break;
    case 'listening':
      personaStateLabel = 'Listening';
      personaStatusTone = 'text-[#949BA4]';
      break;
    case 'thinking':
      personaStateLabel = `Thinking (${thinkingElapsedSec.toFixed(1)}s)...`;
      personaStatusTone = 'text-[#9BA6FA]';
      showSpinner = true;
      break;
    case 'waiting_on_google':
      personaStateLabel = `Waiting on Google... (${waitingOnGoogleSec ?? 1}s)`;
      personaStatusTone = 'text-[#F0B232]';
      showSpinner = true;
      break;
    case 'searching':
      personaStateLabel = 'Searching web...';
      personaStatusTone = 'text-[#7DD3FC]';
      showSearchIcon = true;
      break;
    case 'speaking':
      personaStateLabel = 'Speaking';
      personaStatusTone = 'text-[#23A55A]';
      break;
    case 'rolling_over':
      personaStateLabel = 'Rolling over...';
      personaStatusTone = 'text-[#F0B232]';
      showSpinner = true;
      break;
    case 'reconnecting':
      personaStateLabel = 'Reconnecting...';
      personaStatusTone = 'text-[#F0B232]';
      showSpinner = true;
      break;
  }

  const formattedLatency = formatLatencyMs(lastResponseLatencyMs);

  return (
    <section
      aria-label="Voice channel participants"
      className="@container animate-stage-reveal flex flex-col gap-2.5"
    >
      <div className="grid grid-cols-1 gap-2.5 @[480px]:grid-cols-2 @[480px]:gap-3.5">
      {/* Active AI Persona Card */}
      <div
        data-testid="participant-persona"
        data-call-phase={callPhase}
        className={`relative flex items-center gap-3.5 overflow-hidden rounded-2xl border bg-elevated/90 px-4 py-3.5 backdrop-blur-sm transition-[border-color,box-shadow] duration-200 sm:gap-4 sm:px-5 ${
          personaTalking
            ? 'border-[#23A55A]/65'
            : callPhase === 'waiting_on_google' || callPhase === 'rolling_over' || callPhase === 'reconnecting'
              ? 'border-[#F0B232]/45'
              : callPhase === 'thinking' || callPhase === 'searching' || callPhase === 'loading_memory'
                ? 'border-[#5865F2]/45'
                : 'border-hairline'
        }`}
        style={{
          backgroundImage: `radial-gradient(ellipse 75% 130% at 10% 0%, ${hexToRgba(
            persona.avatarColor,
            personaTalking ? 0.24 : 0.14
          )}, transparent 70%)`,
          boxShadow: personaTalking
            ? `0 8px 32px ${hexToRgba(persona.avatarColor, 0.18)}, 0 4px 20px rgba(0, 0, 0, 0.28)`
            : '0 6px 24px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div className="relative flex h-14 w-14 shrink-0 items-center justify-center">
          <PersonaAudioRing active={isCallActive} />
          <PersonaAvatar
            name={persona.name}
            avatarColor={persona.avatarColor}
            avatarIcon={persona.avatarIcon}
            avatarImageUrl={persona.avatarImageUrl}
            size="lg"
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="truncate text-base font-semibold text-[#F2F3F5]">
              {persona.name}
            </h2>
            <span className="shrink-0 text-xs text-[#80848E]">{persona.voiceName}</span>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {showSpinner && (
                <Loader2
                  className={`h-3.5 w-3.5 shrink-0 animate-spin ${personaStatusTone}`}
                  aria-hidden="true"
                />
              )}
              {showSearchIcon && (
                <Globe
                  className="h-3.5 w-3.5 shrink-0 animate-pulse text-[#7DD3FC]"
                  aria-hidden="true"
                />
              )}
              <p
                data-testid="persona-phase-label"
                className={`truncate text-sm font-medium tabular-nums transition-colors duration-150 ${personaStatusTone}`}
              >
                {personaStateLabel}
              </p>
            </div>

            {isCallActive && formattedLatency && (
              <span
                data-testid="persona-latency"
                title="Last response latency (Time-to-First-Audio)"
                className="shrink-0 font-mono text-[11px] tabular-nums text-[#80848E]"
              >
                {formattedLatency}
              </span>
            )}
          </div>

          {/* 60fps Canvas mirrored waveform/bar visualizer synced to output AnalyserNode */}
          <PersonaAudioMeter
            analyser={outputAnalyser}
            active={isCallActive}
            isModelSpeaking={isModelSpeaking}
            color={persona.avatarColor}
          />
        </div>
      </div>

      {/* User Participant Card */}
      {(() => {
        const hasCustomUser = hasCustomUserProfileAppearance(userProfile);
        const userAvatarProps = toPersonaAvatarProps(userProfile);
        const userAccent = userProfile?.accentColor ?? null;
        const isNeutralUserCard =
          !(micHealth !== null && isCallActive) && !noMicSignalWarning;
        return (
      <div
        data-testid="participant-user"
        style={
          userAccent
            ? {
                ...(isNeutralUserCard ? { borderColor: hexToRgba(userAccent, 0.28) } : {}),
                backgroundImage: `radial-gradient(ellipse 75% 115% at 0% 0%, ${hexToRgba(userAccent, 0.11)}, transparent 65%)`,
              }
            : undefined
        }
        className={`relative flex items-center gap-3.5 rounded-2xl border bg-elevated/90 px-4 py-3.5 shadow-[0_6px_24px_rgba(0,0,0,0.2)] backdrop-blur-sm transition-[border-color,box-shadow] duration-200 sm:gap-4 sm:px-5 ${
          micHealth !== null && isCallActive
            ? 'border-[#F0B232]/60'
            : noMicSignalWarning
              ? 'border-[#F0B232]/45'
              : 'border-hairline'
        }`}
      >
        <div className="relative flex h-14 w-14 shrink-0 items-center justify-center">
          <UserAudioRing active={isCallActive} isMuted={isMuted} />
          {hasCustomUser ? (
            <PersonaAvatar
              name={userDisplayName}
              avatarColor={userAccent ?? '#5865F2'}
              avatarIcon={userAvatarProps.avatarIcon}
              avatarImageUrl={userAvatarProps.avatarImageUrl}
              size="lg"
            />
          ) : (
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-elevated-2 text-[#DBDEE1]">
              <User className="h-6 w-6" aria-hidden="true" />
            </div>
          )}
          {isMuted && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -bottom-0.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-elevated bg-[#DA373C] text-white"
            >
              <MicOff className="h-3 w-3" />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="truncate text-base font-semibold text-[#F2F3F5]">You</h2>
            <span
              data-testid="active-mic-name"
              title={`Active microphone: ${activeMicName}`}
              className="inline-flex max-w-[160px] shrink-0 items-center gap-1 truncate text-xs text-[#80848E]"
            >
              <Mic className="h-3 w-3 shrink-0 text-[#6D717A]" aria-hidden="true" />
              <span className="truncate">{activeMicName}</span>
            </span>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <UserStateText
              active={isCallActive}
              isMuted={isMuted}
              pushToTalkEnabled={pushToTalkEnabled}
            />

            {noMicSignalWarning && isCallActive && !isMuted && (
              <span
                data-testid="no-mic-signal-hint"
                title="Microphone is unmuted but has stayed at 0.0 signal for 5+ seconds"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#F0B232]"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>No mic signal</span>
              </span>
            )}
          </div>

          {/* 60fps Canvas mirrored mic visualizer (green normal / yellow loud / red clipping / paused when idle/muted) */}
          <UserAudioMeter
            analyser={inputAnalyser}
            active={isCallActive}
            isMuted={isMuted}
          />
        </div>
      </div>
        );
      })()}
      </div>

      {micHealth !== null && isCallActive && onReconnectMic && (
        <div
          role="status"
          aria-live="polite"
          data-testid="mic-health-banner"
          data-mic-health-status={micHealth.status}
          className="flex items-center justify-between gap-2.5 rounded-xl border border-[#F0B232]/40 bg-[#262014]/95 px-3.5 py-2 text-xs text-[#FCE4B3] shadow-[0_4px_16px_rgba(0,0,0,0.22)] backdrop-blur-sm"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#F0B232]" aria-hidden="true" />
            <span className="truncate font-medium">{micHealth.message}</span>
          </div>
          <button
            type="button"
            onClick={onReconnectMic}
            disabled={isReconnectingMic}
            data-testid="reconnect-mic-button"
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-[#F0B232]/50 bg-[#F0B232]/15 px-3 text-xs font-semibold text-[#FCE4B3] transition-colors hover:bg-[#F0B232]/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F0B232] whitespace-nowrap"
          >
            {isReconnectingMic ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{isReconnectingMic ? 'Reconnecting...' : 'Reconnect Mic'}</span>
          </button>
        </div>
      )}
    </section>
  );
});
