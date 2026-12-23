import {
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  Brain,
  Clock,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Phone,
  RefreshCw,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { resolveMemoryItems } from '../utils/memoryHelpers';
import { getPersonaMemoryBundle } from '../utils/memoryStorage';
import type { LocalMemoryStoreState } from '../utils/memoryStorage';
import { formatThinkingLevelBadge } from '../utils/personaStorage';
import type { Persona } from '../utils/personaStorage';
import {
  buildPersonaStatsCacheKey,
  computeClientFallbackStats,
  extractActivePersonaStats,
  formatCallTimeRange,
  formatTalkDuration,
  shouldCommitPersonaStatsResponse,
} from '../utils/statsHelpers';
import type { StatsTimeframe, UserStatsResponse } from '../utils/statsHelpers';
import { fetchDbStats } from '../utils/syncClient';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface PersonaStatsModalProps {
  isOpen: boolean;
  isSyncedMode: boolean;
  persona: Persona;
  personas: Persona[];
  memoryStore: LocalMemoryStoreState;
  cachedAllTimeStats?: UserStatsResponse | null;
  onStatsLoaded?: (stats: UserStatsResponse) => void;
  onOpenFullStats: () => void;
  onClose: () => void;
}

const TIMEFRAME_OPTIONS: readonly { id: StatsTimeframe; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: 'all', label: 'All Time' },
];

function resolveBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function PersonaStatsModal({
  isOpen,
  isSyncedMode,
  persona,
  personas,
  memoryStore,
  cachedAllTimeStats = null,
  onStatsLoaded,
  onOpenFullStats,
  onClose,
}: PersonaStatsModalProps) {
  const [timeframe, setTimeframe] = useState<StatsTimeframe>('all');
  const [statsByKey, setStatsByKey] = useState<Record<string, UserStatsResponse>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backdropPressedOutsideRef = useRef(false);
  const statsRequestSeqRef = useRef(0);
  const statsAbortRef = useRef<AbortController | null>(null);
  const browserTimeZone = useMemo(() => resolveBrowserTimeZone(), []);

  useEffect(() => {
    return () => {
      statsRequestSeqRef.current += 1;
      statsAbortRef.current?.abort();
      statsAbortRef.current = null;
    };
  }, []);

  // Sync native top-layer <dialog>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          // Ignore if already open
        }
      }
    } else {
      statsRequestSeqRef.current += 1;
      statsAbortRef.current?.abort();
      statsAbortRef.current = null;
      setLoading(false);
      setError(null);
      if (dialog.open) {
        try {
          dialog.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }, [isOpen]);

  const loadRangeStats = useCallback(
    async (targetRange: StatsTimeframe) => {
      const targetPersonaId = persona.id;
      const cacheKey = buildPersonaStatsCacheKey(targetPersonaId, targetRange);
      statsAbortRef.current?.abort();
      statsAbortRef.current = null;
      const requestSeq = statsRequestSeqRef.current + 1;
      statsRequestSeqRef.current = requestSeq;

      if (!isSyncedMode) {
        const local = computeClientFallbackStats(personas, memoryStore, new Date(), {
          timeframe: targetRange,
          timeZone: browserTimeZone,
        });
        setStatsByKey((prev) => ({ ...prev, [cacheKey]: local }));
        setError(null);
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      statsAbortRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const data = await fetchDbStats({
          range: targetRange,
          timeZone: browserTimeZone,
          personaId: targetPersonaId,
          signal: controller.signal,
        });
        if (
          !shouldCommitPersonaStatsResponse({
            expectedSeq: requestSeq,
            currentSeq: statsRequestSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        setStatsByKey((prev) => ({ ...prev, [cacheKey]: data }));
        onStatsLoaded?.(data);
      } catch (err) {
        if (
          !shouldCommitPersonaStatsResponse({
            expectedSeq: requestSeq,
            currentSeq: statsRequestSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not load persona stats.');
        const fallback = computeClientFallbackStats(personas, memoryStore, new Date(), {
          timeframe: targetRange,
          timeZone: browserTimeZone,
        });
        setStatsByKey((prev) => ({ ...prev, [cacheKey]: fallback }));
      } finally {
        if (statsAbortRef.current === controller) {
          statsAbortRef.current = null;
        }
        if (
          shouldCommitPersonaStatsResponse({
            expectedSeq: requestSeq,
            currentSeq: statsRequestSeqRef.current,
            aborted: controller.signal.aborted,
          })
        ) {
          setLoading(false);
        }
      }
    },
    [browserTimeZone, isSyncedMode, memoryStore, onStatsLoaded, persona.id, personas]
  );

  useEffect(() => {
    if (!isOpen) return;
    void loadRangeStats(timeframe);
  }, [isOpen, loadRangeStats, persona.id, timeframe]);

  const requestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onClose();
    }
  }, [onClose]);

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

  const localFallback = useMemo(
    () =>
      computeClientFallbackStats(personas, memoryStore, new Date(), {
        timeframe,
        timeZone: browserTimeZone,
      }),
    [browserTimeZone, memoryStore, personas, timeframe]
  );

  const activeCacheKey = buildPersonaStatsCacheKey(persona.id, timeframe);
  const activeStats =
    statsByKey[activeCacheKey] ??
    (timeframe === 'all' && cachedAllTimeStats ? cachedAllTimeStats : localFallback);
  const snapshot = useMemo(
    () => extractActivePersonaStats(activeStats, persona),
    [activeStats, persona]
  );

  const memoryBundle = getPersonaMemoryBundle(memoryStore, persona.id);
  const memoryItemCount = useMemo(
    () =>
      resolveMemoryItems(
        memoryBundle.memory.items,
        memoryBundle.memory.content,
        memoryBundle.memory.updatedAt
      ).length,
    [memoryBundle.memory.content, memoryBundle.memory.items, memoryBundle.memory.updatedAt]
  );
  const recapCount = memoryBundle.summaries.length;

  const isDuplex = persona.mode === 'duplex';
  const dialogExtraProps = { closedby: 'any' } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      {...dialogExtraProps}
      aria-labelledby={modalTitleId}
      data-testid="persona-stats-modal"
      onClose={onClose}
      onPointerDown={handleDialogPointerDown}
      onPointerUp={handleDialogPointerUp}
      className="m-auto max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-[540px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated p-0 text-[#F2F3F5] shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-[3px] open:flex"
    >
      {isOpen && (
        <>
          {/* Header */}
          <header
            className="flex items-center justify-between gap-3 border-b border-hairline bg-sidebar px-5 py-4"
            style={{
              backgroundImage: `radial-gradient(ellipse 90% 80% at 15% -20%, ${hexToRgba(persona.avatarColor, 0.2)}, transparent 72%)`,
            }}
          >
            <div className="flex min-w-0 items-center gap-3">
              <PersonaAvatar
                name={persona.name}
                avatarColor={persona.avatarColor}
                avatarIcon={persona.avatarIcon}
                avatarImageUrl={persona.avatarImageUrl}
                size="md"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2
                    id={modalTitleId}
                    className="truncate text-base font-semibold tracking-tight text-[#F2F3F5]"
                  >
                    {persona.name} Stats
                  </h2>
                  <span className="inline-flex shrink-0 items-center rounded-full border border-hairline bg-elevated px-2 py-0.5 text-[10px] font-medium text-[#949BA4]">
                    {activeStats.source === 'postgres' ? 'Synced' : 'Local'}
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#8B909A]">
                  <span className="inline-flex items-center gap-1">
                    <Volume2 className="h-3 w-3 text-[#80848E]" aria-hidden="true" />
                    <span>{persona.voiceName}</span>
                  </span>
                  <span aria-hidden="true" className="text-white/20">
                    ·
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      isDuplex ? 'text-[#B4BDFF]' : 'text-[#57F287]'
                    }`}
                  >
                    {isDuplex && <Zap className="h-3 w-3" aria-hidden="true" />}
                    <span>{isDuplex ? 'Duplex 1' : 'Live 1'}</span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isSyncedMode && (
                <button
                  type="button"
                  onClick={() => void loadRangeStats(timeframe)}
                  disabled={loading}
                  aria-label="Refresh persona stats"
                  title="Refresh stats"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-hairline bg-elevated text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#9BA6FA]' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              )}
              <button
                type="button"
                autoFocus
                onClick={requestClose}
                aria-label="Close persona stats"
                title="Close (Esc)"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Timeframe Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar/75 px-5 py-2.5">
            <div
              role="group"
              aria-label="Persona stats timeframe"
              data-testid="persona-stats-timeframe-switcher"
              className="inline-flex items-center gap-0.5 rounded-lg border border-hairline bg-canvas p-0.5 text-xs font-medium"
            >
              {TIMEFRAME_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTimeframe(opt.id)}
                  aria-pressed={timeframe === opt.id}
                  className={`rounded-md px-2.5 py-1 transition-colors whitespace-nowrap ${
                    timeframe === opt.id
                      ? 'bg-elevated-2 text-[#F2F3F5] shadow-xs'
                      : 'text-[#80848E] hover:text-[#DBDEE1]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[#80848E]">
              {loading && <Loader2 className="h-3 w-3 animate-spin text-[#9BA6FA]" aria-hidden="true" />}
              <span className="font-mono text-[#6D717A]">TZ: {activeStats.timeZone}</span>
              {snapshot.rank !== null && (
                <span className="font-mono tabular-nums text-[#949BA4]">
                  #{snapshot.rank} of {snapshot.totalRankedPersonas} active
                </span>
              )}
            </div>
          </div>

          {/* Body */}
          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[#F0B232]/40 bg-[#272013] px-3 py-2 text-xs text-[#FCE4B3]"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#F0B232]" aria-hidden="true" />
                <span>{error} — showing local summary instead.</span>
              </div>
            )}

            {/* Primary Talk Time & Share Hero Card */}
            <div className="rounded-xl border border-hairline bg-sidebar p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <Clock className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                    <span>Talk Time</span>
                  </div>
                  <p
                    data-testid="persona-stat-duration"
                    className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {formatTalkDuration(snapshot.totalDurationSeconds)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">
                    {snapshot.callCount > 0
                      ? `Avg ${formatTalkDuration(snapshot.averageCallSeconds)} per call`
                      : 'No completed calls in this timeframe'}
                  </p>
                </div>

                <div className="text-right">
                  <span
                    data-testid="persona-stat-share"
                    className="inline-flex items-center rounded-full border border-hairline bg-canvas px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {snapshot.sharePct}% of total
                  </span>
                </div>
              </div>

              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-elevated-2">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${snapshot.sharePct > 0 ? Math.max(4, snapshot.sharePct) : 0}%`,
                    backgroundColor: persona.avatarColor,
                    boxShadow: `0 0 10px ${hexToRgba(persona.avatarColor, 0.45)}`,
                  }}
                />
              </div>
            </div>

            {/* Compact Metric Grid */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-hairline bg-sidebar p-3">
                <div className="flex items-center gap-1.5 text-[11px] text-[#80848E]">
                  <Phone className="h-3.5 w-3.5 text-[#23A55A]" aria-hidden="true" />
                  <span>Calls</span>
                </div>
                <p
                  data-testid="persona-stat-calls"
                  className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F2F3F5]"
                >
                  {snapshot.callCount.toLocaleString()}
                </p>
              </div>

              <div className="rounded-xl border border-hairline bg-sidebar p-3">
                <div className="flex items-center gap-1.5 text-[11px] text-[#80848E]">
                  <MessageSquare className="h-3.5 w-3.5 text-[#06B6D4]" aria-hidden="true" />
                  <span>Messages</span>
                </div>
                <p
                  data-testid="persona-stat-messages"
                  className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F2F3F5]"
                >
                  {snapshot.messageCount.toLocaleString()}
                </p>
              </div>

              <div className="rounded-xl border border-hairline bg-sidebar p-3">
                <div className="flex items-center gap-1.5 text-[11px] text-[#80848E]">
                  <ImageIcon className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                  <span>Images</span>
                </div>
                <p
                  data-testid="persona-stat-images"
                  className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F2F3F5]"
                >
                  {snapshot.imagesSent.toLocaleString()}
                </p>
              </div>
            </div>

            {/* You vs AI Message Split */}
            <div className="rounded-xl border border-hairline bg-sidebar p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#DBDEE1]">You vs {persona.name}</span>
                <span className="font-mono text-[11px] tabular-nums text-[#949BA4]">
                  {snapshot.messageCount > 0
                    ? `${snapshot.userMessagePct}% / ${snapshot.aiMessagePct}%`
                    : '0 / 0'}
                </span>
              </div>
              <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-elevated-2">
                {snapshot.messageCount > 0 ? (
                  <>
                    <div
                      className="h-full bg-[#23A55A] transition-all duration-300"
                      style={{ width: `${snapshot.userMessagePct}%` }}
                    />
                    <div
                      className="h-full bg-[#5865F2] transition-all duration-300"
                      style={{ width: `${snapshot.aiMessagePct}%` }}
                    />
                  </>
                ) : (
                  <div className="h-full w-full bg-elevated-2" />
                )}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-[#949BA4]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#23A55A]" aria-hidden="true" />
                  You: {snapshot.userMessages.toLocaleString()}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#5865F2]" aria-hidden="true" />
                  AI: {snapshot.aiMessages.toLocaleString()}
                </span>
              </div>
            </div>

            {/* Recent Calls (filtered to this persona) */}
            {(() => {
              const personaRecent = (activeStats.recentSessions ?? [])
                .filter((s) => s.personaId === persona.id)
                .slice(0, 5);
              return (
                <div className="space-y-2" data-testid="persona-stats-recent-calls">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#DBDEE1]">Recent Calls</span>
                    <span className="text-[11px] text-[#6D717A]">
                      {personaRecent.length > 0 ? `Last ${personaRecent.length}` : 'None in timeframe'}
                    </span>
                  </div>
                  {personaRecent.length > 0 && (
                    <div className="space-y-1.5">
                      {personaRecent.map((session) => {
                        const isSessionDuplex = session.engine === 'duplex1';
                        const thinkingBadge = isSessionDuplex
                          ? null
                          : formatThinkingLevelBadge(session.thinkingLevel);
                        return (
                          <div
                            key={session.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-sidebar px-3 py-2"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[11px] tabular-nums text-[#DBDEE1]">
                                  {formatCallTimeRange(
                                    session.startedAt,
                                    session.endedAt,
                                    activeStats.timeZone
                                  )}
                                </span>
                                <span
                                  className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                    isSessionDuplex
                                      ? 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#B4BDFF]'
                                      : 'border-[#23A55A]/35 bg-[#23A55A]/12 text-[#57F287]'
                                  }`}
                                >
                                  {isSessionDuplex ? 'Duplex 1' : 'Live 1'}
                                </span>
                                {thinkingBadge && (
                                  <span
                                    data-testid="persona-recent-call-thinking-badge"
                                    className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                      thinkingBadge.tone === 'amber'
                                        ? 'border-[#F0B232]/40 bg-[#F0B232]/15 text-[#F6C860]'
                                        : 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#C5CCFF]'
                                    }`}
                                  >
                                    {thinkingBadge.short}
                                  </span>
                                )}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 font-mono text-xs font-semibold tabular-nums ${
                                session.isActive ? 'text-[#57F287]' : 'text-[#DBDEE1]'
                              }`}
                            >
                              {session.isActive
                                ? 'Active'
                                : formatTalkDuration(session.durationSeconds)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Compact Memory & Profile Footnote */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-canvas/70 px-3.5 py-2.5 text-xs text-[#949BA4]">
              <span className="inline-flex items-center gap-1.5">
                <Brain className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                <span>
                  {memoryBundle.memory.memoryEnabled === false
                    ? 'Memory Off'
                    : `${memoryItemCount} ${memoryItemCount === 1 ? 'note' : 'notes'} · ${recapCount} ${recapCount === 1 ? 'recap' : 'recaps'}`}
                </span>
              </span>
              <span className="font-mono text-[11px] text-[#6D717A]">
                {persona.voiceName} · {isDuplex ? 'Duplex 1' : 'Live 1'}
              </span>
            </div>
          </div>

          {/* Footer with Link to Full Stats & Insights */}
          <footer className="flex items-center justify-between gap-2 border-t border-hairline bg-sidebar px-5 py-3">
            <button
              type="button"
              onClick={() => {
                requestClose();
                onOpenFullStats();
              }}
              data-testid="persona-stats-open-full"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#5865F2]/40 bg-[#5865F2]/15 px-3 py-1.5 text-xs font-semibold text-[#C5CCFF] transition-colors hover:bg-[#5865F2]/25 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Full Stats &amp; Insights</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={requestClose}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#949BA4] transition-colors hover:bg-white/[0.06] hover:text-[#F2F3F5]"
            >
              Done
            </button>
          </footer>
        </>
      )}
    </dialog>
  );
}
