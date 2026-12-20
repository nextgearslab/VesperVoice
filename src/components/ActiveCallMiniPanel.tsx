import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Eye,
  GripVertical,
  Loader2,
  Mic,
  MicOff,
  Monitor,
  PhoneOff,
  RefreshCw,
  Video,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { CallPhase } from '../hooks/useLiveVoiceCall';
import { formatCallDuration } from '../utils/captions';
import type { TransmittedVisionFrame, VisionWatchSource } from '../utils/imageFrame';
import type { MicHealthWarning } from '../utils/micWatchdog';
import {
  clampMiniCallPanelPosition,
  hasExceededDragThreshold,
  loadMiniCallPanelState,
  saveMiniCallPanelState,
  shouldIgnorePanelDragTarget,
  type MiniCallPanelPosition,
  type MiniCallPanelState,
} from '../utils/miniCallPanel';
import { formatMiniCallStatus } from '../utils/persistentCall';
import { getReadablePersonaAccentColor } from '../utils/personaAvatar';
import type { Persona } from '../utils/personaStorage';
import type { VoiceEngineMode } from '../utils/settingsStorage';
import { MIC_SPEECH_THRESHOLD, MODEL_AUDIBLE_THRESHOLD } from '../utils/telemetry';
import { hexToRgba } from '../utils/visualizerMath';
import { CompactVisionDebugDrawer } from './CompactVisionDebugDrawer';
import { PersonaAvatar } from './PersonaAvatar';

interface DragSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  panelWidth: number;
  panelHeight: number;
  isDragging: boolean;
  latestPosition: MiniCallPanelPosition | null;
}

export interface ActiveCallMiniPanelProps {
  persona: Persona;
  voiceMode?: VoiceEngineMode;
  callPhase: CallPhase;
  isMuted: boolean;
  pushToTalkEnabled: boolean;
  isPttHolding: boolean;
  userLevel: number;
  modelLevel: number;
  durationSeconds: number;
  watchSource: VisionWatchSource | null;
  lastSentFrame?: TransmittedVisionFrame | null;
  skippedVisionFrames?: number;
  lastResponseLatencyMs?: number | null;
  hasResumptionHandle?: boolean;
  goAwaySecondsLeft?: number | null;
  lastServerPacketAgoSec?: number | null;
  lastServerPacketTone?: 'dim' | 'normal' | 'amber';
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
  voiceMode = 'live1',
  callPhase,
  isMuted,
  pushToTalkEnabled,
  isPttHolding,
  userLevel,
  modelLevel,
  durationSeconds,
  watchSource,
  lastSentFrame = null,
  skippedVisionFrames = 0,
  lastResponseLatencyMs = null,
  hasResumptionHandle = false,
  goAwaySecondsLeft = null,
  lastServerPacketAgoSec = null,
  lastServerPacketTone = 'dim',
  micHealth = null,
  isReconnectingMic = false,
  onReconnectMic,
  onToggleMute,
  onSetPttHolding,
  onReturnToCall,
  onEndCall,
}: ActiveCallMiniPanelProps) {
  const [panelState, setPanelState] = useState<MiniCallPanelState>(() => loadMiniCallPanelState());
  const [isDragging, setIsDragging] = useState(false);
  const [isVisionDebugExpanded, setIsVisionDebugExpanded] = useState(false);
  const desktopDebugDrawerId = useId();
  const mobileDebugDrawerId = useId();

  const panelRef = useRef<HTMLElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const panelStateRef = useRef(panelState);
  panelStateRef.current = panelState;

  const clampCurrentPositionToViewport = useCallback(() => {
    const current = panelStateRef.current;
    if (!current.position || typeof window === 'undefined') {
      return;
    }
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const clamped = clampMiniCallPanelPosition({
      x: current.position.x,
      y: current.position.y,
      panelWidth: rect.width,
      panelHeight: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });

    if (clamped.x !== current.position.x || clamped.y !== current.position.y) {
      const next: MiniCallPanelState = { ...current, position: clamped };
      panelStateRef.current = next;
      setPanelState(next);
      saveMiniCallPanelState(next);
    }
  }, []);

  // Re-clamp on mount and whenever panel dimensions change (collapse/expand, Vision & Debug drawer, or mic alert)
  useLayoutEffect(() => {
    clampCurrentPositionToViewport();
  }, [
    panelState.collapsed,
    isVisionDebugExpanded,
    watchSource !== null,
    lastSentFrame?.seq ?? 0,
    micHealth !== null,
    clampCurrentPositionToViewport,
  ]);

  // Observe card box size changes (e.g. expanded drawer / loaded AI frame thumbnail) so a dragged
  // panel near the bottom edge always stays cleanly clamped inside the viewport
  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (dragSessionRef.current?.isDragging) return;
      clampCurrentPositionToViewport();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [clampCurrentPositionToViewport]);

  // Re-clamp strictly within viewport on window resize
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      clampCurrentPositionToViewport();
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [clampCurrentPositionToViewport]);

  const handlePanelPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (shouldIgnorePanelDragTarget(event.target)) return;

    const rect = event.currentTarget.getBoundingClientRect();
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: rect.left,
      originY: rect.top,
      panelWidth: rect.width,
      panelHeight: rect.height,
      isDragging: false,
      latestPosition: null,
    };

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic environments where pointer capture is unavailable
    }
  }, []);

  const handlePanelPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    const deltaX = event.clientX - session.startClientX;
    const deltaY = event.clientY - session.startClientY;

    if (!session.isDragging) {
      if (!hasExceededDragThreshold(deltaX, deltaY)) {
        return;
      }
      session.isDragging = true;
      setIsDragging(true);
    }

    const clamped = clampMiniCallPanelPosition({
      x: session.originX + deltaX,
      y: session.originY + deltaY,
      panelWidth: session.panelWidth,
      panelHeight: session.panelHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    session.latestPosition = clamped;

    setPanelState((prev) => {
      if (prev.position && prev.position.x === clamped.x && prev.position.y === clamped.y) {
        return prev;
      }
      const next: MiniCallPanelState = { ...prev, position: clamped };
      panelStateRef.current = next;
      return next;
    });
  }, []);

  const finishPanelDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragSessionRef.current = null;

    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors
    }

    if (session.isDragging) {
      setIsDragging(false);
      if (session.latestPosition) {
        saveMiniCallPanelState({
          position: session.latestPosition,
          collapsed: panelStateRef.current.collapsed,
        });
      }
    }
  }, []);

  const handlePanelDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (shouldIgnorePanelDragTarget(event.target)) return;
    setPanelState((prev) => {
      if (prev.position === null) return prev;
      const next: MiniCallPanelState = { ...prev, position: null };
      panelStateRef.current = next;
      saveMiniCallPanelState(next);
      return next;
    });
  }, []);

  const handleToggleCollapsed = useCallback(() => {
    setPanelState((prev) => {
      const next: MiniCallPanelState = { ...prev, collapsed: !prev.collapsed };
      panelStateRef.current = next;
      saveMiniCallPanelState(next);
      return next;
    });
  }, []);

  const personaTalking = modelLevel > MODEL_AUDIBLE_THRESHOLD;
  const userTalking = !isMuted && userLevel >= MIC_SPEECH_THRESHOLD;
  const statusMeta = formatMiniCallStatus({ callPhase, isMuted, userTalking });
  const durationLabel = formatCallDuration(durationSeconds);
  const visionLabel = watchSource === 'camera' ? 'Cam' : watchSource === 'screen' ? 'Watch' : null;
  const isCollapsed = panelState.collapsed;
  const personaAccentText = getReadablePersonaAccentColor(persona.avatarColor);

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

  const floatingCardStyle: CSSProperties = {
    backgroundImage: `radial-gradient(ellipse 80% 130% at 8% 0%, ${hexToRgba(
      persona.avatarColor,
      personaTalking ? 0.24 : 0.14
    )}, transparent 72%)`,
    borderColor: personaTalking
      ? 'rgba(35, 165, 90, 0.55)'
      : hexToRgba(persona.avatarColor, 0.34),
    ...(panelState.position
      ? {
          left: `${panelState.position.x}px`,
          top: `${panelState.position.y}px`,
          right: 'auto',
          bottom: 'auto',
        }
      : undefined),
  };

  return (
    <>
      {/* Desktop Floating Draggable + Collapsible Discord-Style Active Call Card */}
      <aside
        ref={panelRef}
        aria-label={`Active voice call with ${persona.name}`}
        data-testid="active-call-mini-card"
        data-collapsed={isCollapsed ? 'true' : 'false'}
        style={floatingCardStyle}
        onPointerDown={handlePanelPointerDown}
        onPointerMove={handlePanelPointerMove}
        onPointerUp={finishPanelDrag}
        onPointerCancel={finishPanelDrag}
        onLostPointerCapture={finishPanelDrag}
        onDoubleClick={handlePanelDoubleClick}
        className={`vesper-frost-surface fixed z-30 hidden max-w-[calc(100vw-1.5rem)] overflow-hidden border bg-sidebar/95 shadow-[0_18px_48px_rgba(0,0,0,0.62)] backdrop-blur-xl select-none touch-none md:flex ${
          panelState.position === null ? 'right-5 bottom-[5.5rem]' : ''
        } ${isDragging ? 'cursor-grabbing' : 'animate-stage-reveal cursor-grab'} ${
          isCollapsed
            ? 'w-auto flex-row items-center gap-2 rounded-full px-2.5 py-1.5'
            : 'w-[340px] flex-col gap-2.5 rounded-2xl p-3'
        }`}
      >
        {isCollapsed ? (
          /* Collapsed Slim 1-Line Pill */
          <>
            <div
              data-testid="mini-card-drag-handle"
              title="Drag to move · Double-click to reset position"
              className="flex min-w-0 items-center gap-2"
            >
              <GripVertical className="h-3.5 w-3.5 shrink-0 text-[#6D717A]" aria-hidden="true" />
              <div className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-0.5 rounded-full border-2 border-[#23A55A] transition-opacity duration-100"
                  style={{
                    opacity: personaTalking ? 1 : 0,
                    boxShadow: personaTalking ? '0 0 8px rgba(35, 165, 90, 0.55)' : 'none',
                  }}
                />
                <PersonaAvatar
                  name={persona.name}
                  avatarColor={persona.avatarColor}
                  avatarIcon={persona.avatarIcon}
                  avatarImageUrl={persona.avatarImageUrl}
                  size="xs"
                  className="!h-6 !w-6 !text-[11px]"
                />
              </div>

              <span
                style={{ color: personaAccentText }}
                className="max-w-[120px] truncate text-xs font-semibold leading-tight"
              >
                {persona.name}
              </span>

              {statusMeta.showSpinner ? (
                <Loader2
                  className={`h-3 w-3 shrink-0 animate-spin ${statusMeta.textClass}`}
                  aria-hidden="true"
                />
              ) : (
                <span
                  aria-hidden="true"
                  title={statusMeta.label}
                  className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotClass}`}
                />
              )}

              {micHealth !== null && (
                <AlertTriangle
                  className="h-3 w-3 shrink-0 text-[#F0B232]"
                  aria-label={micHealth.message}
                />
              )}

              <span
                data-testid="mini-call-duration"
                className="shrink-0 font-mono text-[11px] tabular-nums text-[#8B909A]"
              >
                {durationLabel}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1" data-no-drag="true">
              <button
                type="button"
                onClick={onReturnToCall}
                data-testid="mini-call-return-button"
                aria-label={`Return to call with ${persona.name}`}
                title={`Return to call with ${persona.name}`}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#23A55A]/40 bg-[#182B20]/90 text-[#B8F5CC] transition-colors hover:border-[#23A55A]/60 hover:bg-[#1E3628] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#23A55A]"
              >
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleToggleCollapsed}
                data-testid="mini-call-collapse-toggle"
                aria-expanded={false}
                aria-label="Expand active call panel"
                title="Expand active call panel"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-elevated/85 text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          /* Expanded Floating Card */
          <>
            <div className="flex items-center justify-between gap-2">
              {/* Drag Surface + Call Identity */}
              <div
                data-testid="mini-card-drag-handle"
                title="Drag to move · Double-click to reset position"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-0.5 text-left"
              >
                <GripVertical
                  className="h-3.5 w-3.5 shrink-0 text-[#6D717A]"
                  aria-hidden="true"
                />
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
                    <span
                      style={{ color: personaAccentText }}
                      className="truncate text-sm font-semibold leading-tight"
                    >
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
              </div>

              {/* Quick Mute + End Call + Collapse Toggle */}
              <div className="flex shrink-0 items-center gap-1.5" data-no-drag="true">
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

                <button
                  type="button"
                  onClick={handleToggleCollapsed}
                  data-testid="mini-call-collapse-toggle"
                  aria-expanded={true}
                  aria-label="Collapse active call panel"
                  title="Collapse to compact pill"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-elevated/85 text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                >
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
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

            {/* Dedicated 1-Click Return to Call + Collapsed-by-Default Vision & Debug Toggle */}
            <div className="flex items-center gap-1.5" data-no-drag="true">
              <button
                type="button"
                onClick={onReturnToCall}
                data-testid="mini-call-return-button"
                className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#23A55A]/35 bg-[#182B20]/90 px-3 text-xs font-semibold text-[#B8F5CC] transition-colors hover:border-[#23A55A]/55 hover:bg-[#1E3628] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#23A55A]"
              >
                <span className="truncate">Return to Call</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => setIsVisionDebugExpanded((prev) => !prev)}
                aria-expanded={isVisionDebugExpanded}
                aria-controls={desktopDebugDrawerId}
                aria-label={
                  isVisionDebugExpanded ? 'Hide Vision and Debug' : 'Show Vision and Debug'
                }
                title="Vision & Debug"
                data-testid="mini-call-vision-debug-toggle"
                className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-xl border px-2.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2] whitespace-nowrap ${
                  isVisionDebugExpanded
                    ? 'border-[#5865F2]/55 bg-[#1D2030] text-[#E3E7FF]'
                    : 'border-hairline bg-elevated/90 text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
                }`}
              >
                {watchSource !== null ? (
                  <Eye className="h-3.5 w-3.5 shrink-0 text-[#57F287]" aria-hidden="true" />
                ) : (
                  <Activity className="h-3.5 w-3.5 shrink-0 text-[#9BA6FA]" aria-hidden="true" />
                )}
                <span>{watchSource !== null ? 'Vision' : 'Debug'}</span>
                {isVisionDebugExpanded ? (
                  <ChevronUp className="h-3 w-3 shrink-0 text-[#949BA4]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0 text-[#949BA4]" aria-hidden="true" />
                )}
              </button>
            </div>

            {isVisionDebugExpanded && (
              <CompactVisionDebugDrawer
                id={desktopDebugDrawerId}
                testIdPrefix="mini-call"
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
          </>
        )}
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
        {isVisionDebugExpanded && (
          <CompactVisionDebugDrawer
            id={mobileDebugDrawerId}
            testIdPrefix="mini-bar"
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
              <span
                style={{ color: personaAccentText }}
                className="truncate text-xs font-semibold leading-tight"
              >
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
            onClick={() => setIsVisionDebugExpanded((prev) => !prev)}
            aria-expanded={isVisionDebugExpanded}
            aria-controls={mobileDebugDrawerId}
            aria-label={isVisionDebugExpanded ? 'Hide Vision and Debug' : 'Show Vision and Debug'}
            title="Vision & Debug"
            data-testid="mini-bar-vision-debug-toggle"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${
              isVisionDebugExpanded
                ? 'border-[#5865F2]/55 bg-[#1D2030] text-[#E3E7FF]'
                : 'border-hairline bg-elevated text-[#B5BAC1] hover:bg-elevated-2 hover:text-white'
            }`}
          >
            {watchSource !== null ? (
              <Eye className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
            ) : (
              <Activity className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
            )}
          </button>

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
