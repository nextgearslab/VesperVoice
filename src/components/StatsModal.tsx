import {
  AlertCircle,
  BarChart3,
  Clock,
  Flame,
  Loader2,
  MessageSquare,
  Phone,
  RefreshCw,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LocalMemoryStoreState } from '../utils/memoryStorage';
import type { Persona } from '../utils/personaStorage';
import {
  computeClientFallbackStats,
  formatTalkDuration,
} from '../utils/statsHelpers';
import type { UserStatsResponse } from '../utils/statsHelpers';
import { fetchDbStats } from '../utils/syncClient';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface StatsModalProps {
  isOpen: boolean;
  isSyncedMode: boolean;
  personas: Persona[];
  memoryStore: LocalMemoryStoreState;
  onClose: () => void;
}

type ChartMetric = 'duration' | 'messages';

export function StatsModal({
  isOpen,
  isSyncedMode,
  personas,
  memoryStore,
  onClose,
}: StatsModalProps) {
  const [stats, setStats] = useState<UserStatsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<ChartMetric>('duration');
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(13);
  const backdropMouseDownRef = useRef(false);

  const localFallbackStats = useMemo(
    () => computeClientFallbackStats(personas, memoryStore),
    [personas, memoryStore]
  );

  const loadStats = useCallback(async () => {
    if (!isSyncedMode) {
      setStats(localFallbackStats);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await fetchDbStats();
      setStats(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load stats.');
      setStats(localFallbackStats);
    } finally {
      setLoading(false);
    }
  }, [isSyncedMode, localFallbackStats]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedDayIdx(13);
    void loadStats();
  }, [isOpen, loadStats]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const activeStats = stats ?? localFallbackStats;
  const daily = activeStats.dailyActivity;
  const maxBarValue = Math.max(
    1,
    ...daily.map((d) => (metric === 'duration' ? d.durationSeconds : d.messages))
  );
  const clampedDayIdx = Math.min(Math.max(0, selectedDayIdx), Math.max(0, daily.length - 1));
  const focusedDay = daily[clampedDayIdx] ?? null;

  const totalModeCalls =
    activeStats.modeBreakdown.liveCalls + activeStats.modeBreakdown.duplexCalls;
  const liveSharePct =
    totalModeCalls > 0
      ? Math.round((activeStats.modeBreakdown.liveCalls / totalModeCalls) * 100)
      : 100;
  const duplexSharePct = totalModeCalls > 0 ? 100 - liveSharePct : 0;

  const maxPersonaActivity = Math.max(
    1,
    ...activeStats.personaBreakdown.map((p) =>
      p.totalDurationSeconds > 0 ? p.totalDurationSeconds : p.messageCount
    )
  );

  return (
    <div
      data-testid="stats-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[3px] sm:p-4"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        const shouldClose = backdropMouseDownRef.current && e.target === e.currentTarget;
        backdropMouseDownRef.current = false;
        if (shouldClose) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="stats-modal-title"
        data-testid="stats-modal"
        className="flex max-h-[90vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-[#1A1B1E] text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#26282D] bg-[#16171A] px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#5865F2]/40 bg-[#5865F2]/15 text-[#9BA6FA]">
              <BarChart3 className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="stats-modal-title"
                  className="truncate text-base font-semibold tracking-tight text-[#F2F3F5]"
                >
                  Stats &amp; Insights
                </h2>
                <span className="inline-flex shrink-0 items-center rounded-full border border-[#2B2D31] bg-[#1E1F22] px-2 py-0.5 text-[10px] font-medium text-[#949BA4]">
                  {activeStats.source === 'postgres' ? 'Synced' : 'Local'}
                </span>
              </div>
              <p className="truncate text-xs text-[#80848E]">
                Voice call activity, streaks, and per-persona engagement
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isSyncedMode && (
              <button
                type="button"
                onClick={() => void loadStats()}
                disabled={loading}
                aria-label="Refresh stats"
                title="Refresh stats"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2B2D31] bg-[#1E1F22] text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-white disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#9BA6FA]' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close stats"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-[#2B2D31] hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[#F0B232]/40 bg-[#272013] px-3.5 py-2.5 text-xs text-[#FCE4B3]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F0B232]" aria-hidden="true" />
              <span>{error} — showing local summary instead.</span>
            </div>
          )}

          {loading && !stats ? (
            <div className="flex h-48 items-center justify-center gap-2 text-sm text-[#949BA4]">
              <Loader2 className="h-4 w-4 animate-spin text-[#5865F2]" aria-hidden="true" />
              <span>Loading insights...</span>
            </div>
          ) : (
            <>
              {/* KPI Grid */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[#26282D] bg-[#141518] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <Clock className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                    <span>Talk Time</span>
                  </div>
                  <p
                    data-testid="stat-total-duration"
                    className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {formatTalkDuration(activeStats.totalDurationSeconds)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">
                    Longest: {formatTalkDuration(activeStats.longestCallSeconds)}
                  </p>
                </div>

                <div className="rounded-xl border border-[#26282D] bg-[#141518] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <Phone className="h-3.5 w-3.5 text-[#23A55A]" aria-hidden="true" />
                    <span>Total Calls</span>
                  </div>
                  <p
                    data-testid="stat-total-calls"
                    className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {activeStats.totalCalls}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">
                    {activeStats.modeBreakdown.liveCalls} Live · {activeStats.modeBreakdown.duplexCalls}{' '}
                    Duplex
                  </p>
                </div>

                <div className="rounded-xl border border-[#26282D] bg-[#141518] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <Flame className="h-3.5 w-3.5 text-[#F97316]" aria-hidden="true" />
                    <span>Day Streak</span>
                  </div>
                  <p
                    data-testid="stat-streak"
                    className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {activeStats.activeStreakDays}
                    <span className="ml-1 text-xs font-normal text-[#80848E]">
                      {activeStats.activeStreakDays === 1 ? 'day' : 'days'}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">Consecutive active</p>
                </div>

                <div className="rounded-xl border border-[#26282D] bg-[#141518] p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <MessageSquare className="h-3.5 w-3.5 text-[#06B6D4]" aria-hidden="true" />
                    <span>Messages</span>
                  </div>
                  <p
                    data-testid="stat-total-messages"
                    className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {activeStats.totalMessages.toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">Spoken &amp; typed turns</p>
                </div>
              </div>

              {/* Engine Mode Split Bar */}
              <div className="rounded-xl border border-[#26282D] bg-[#141518] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[#DBDEE1]">Engine Breakdown</span>
                  <div className="flex items-center gap-3 text-[11px] text-[#949BA4]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#23A55A]" aria-hidden="true" />
                      Live 1: {formatTalkDuration(activeStats.modeBreakdown.liveDurationSeconds)} (
                      {activeStats.modeBreakdown.liveCalls})
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#5865F2]" aria-hidden="true" />
                      Duplex 1: {formatTalkDuration(activeStats.modeBreakdown.duplexDurationSeconds)} (
                      {activeStats.modeBreakdown.duplexCalls})
                    </span>
                  </div>
                </div>
                <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[#232428]">
                  {totalModeCalls > 0 ? (
                    <>
                      <div
                        className="h-full bg-[#23A55A] transition-all duration-300"
                        style={{ width: `${liveSharePct}%` }}
                      />
                      <div
                        className="h-full bg-[#5865F2] transition-all duration-300"
                        style={{ width: `${duplexSharePct}%` }}
                      />
                    </>
                  ) : (
                    <div className="h-full w-full bg-[#2B2D31]" />
                  )}
                </div>
              </div>

              {/* 14-Day Daily Activity Pure SVG/CSS Bar Chart */}
              <div className="rounded-xl border border-[#26282D] bg-[#141518] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#F2F3F5]">Last 14 Days</h3>
                    {focusedDay && (
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#949BA4]">
                        {focusedDay.label} · {formatTalkDuration(focusedDay.durationSeconds)} ·{' '}
                        {focusedDay.calls} {focusedDay.calls === 1 ? 'call' : 'calls'} ·{' '}
                        {focusedDay.messages} {focusedDay.messages === 1 ? 'msg' : 'msgs'}
                      </p>
                    )}
                  </div>

                  <div
                    role="group"
                    aria-label="Chart metric"
                    className="inline-flex rounded-lg border border-[#2B2D31] bg-[#111214] p-0.5 text-[11px] font-medium"
                  >
                    <button
                      type="button"
                      onClick={() => setMetric('duration')}
                      aria-pressed={metric === 'duration'}
                      className={`rounded-md px-2.5 py-1 transition-colors ${
                        metric === 'duration'
                          ? 'bg-[#2B2D31] text-[#F2F3F5]'
                          : 'text-[#80848E] hover:text-[#DBDEE1]'
                      }`}
                    >
                      Talk Time
                    </button>
                    <button
                      type="button"
                      onClick={() => setMetric('messages')}
                      aria-pressed={metric === 'messages'}
                      className={`rounded-md px-2.5 py-1 transition-colors ${
                        metric === 'messages'
                          ? 'bg-[#2B2D31] text-[#F2F3F5]'
                          : 'text-[#80848E] hover:text-[#DBDEE1]'
                      }`}
                    >
                      Messages
                    </button>
                  </div>
                </div>

                {/* Pure SVG + Interactive Bar Columns */}
                <div className="mt-4" data-testid="stats-14day-chart">
                  <div className="grid h-28 grid-cols-14 items-end gap-1.5 sm:gap-2">
                    {daily.map((point, idx) => {
                      const rawValue =
                        metric === 'duration' ? point.durationSeconds : point.messages;
                      const heightPct =
                        rawValue > 0 ? Math.max(10, Math.round((rawValue / maxBarValue) * 100)) : 4;
                      const isSelected = idx === clampedDayIdx;
                      return (
                        <button
                          key={point.dateKey}
                          type="button"
                          onClick={() => setSelectedDayIdx(idx)}
                          onMouseEnter={() => setSelectedDayIdx(idx)}
                          aria-label={`${point.label}: ${formatTalkDuration(point.durationSeconds)}, ${point.messages} messages`}
                          className="group flex h-full flex-col items-center justify-end focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <div className="relative flex h-full w-full items-end justify-center">
                            <span
                              className={`w-full max-w-[22px] rounded-t-md transition-all duration-200 ${
                                rawValue > 0
                                  ? isSelected
                                    ? 'bg-[#7984F8] shadow-[0_0_12px_rgba(88,101,242,0.45)]'
                                    : 'bg-[#5865F2]/75 group-hover:bg-[#7984F8]'
                                  : isSelected
                                    ? 'bg-[#353740]'
                                    : 'bg-[#232428] group-hover:bg-[#2F3138]'
                              }`}
                              style={{ height: `${heightPct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-[#6D717A]">
                    <span>{daily[0]?.label ?? ''}</span>
                    <span>{daily[Math.floor(daily.length / 2)]?.label ?? ''}</span>
                    <span>{daily[daily.length - 1]?.label ?? 'Today'}</span>
                  </div>
                </div>
              </div>

              {/* Per-Persona Breakdown */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium text-[#F2F3F5]">By Persona</h3>
                  <span className="text-[11px] text-[#6D717A]">Sorted by most active</span>
                </div>

                {activeStats.personaBreakdown.length === 0 ? (
                  <p className="rounded-xl border border-[#26282D] bg-[#141518] px-4 py-6 text-center text-xs text-[#80848E]">
                    Start a voice call to see per-persona insights here.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {activeStats.personaBreakdown.map((item) => {
                      const metricVal =
                        item.totalDurationSeconds > 0
                          ? item.totalDurationSeconds
                          : item.messageCount;
                      const widthPct =
                        metricVal > 0
                          ? Math.max(6, Math.round((metricVal / maxPersonaActivity) * 100))
                          : 0;
                      return (
                        <div
                          key={item.personaId}
                          className="rounded-xl border border-[#26282D] bg-[#141518] px-3.5 py-3"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <PersonaAvatar
                                name={item.name}
                                avatarColor={item.avatarColor}
                                avatarIcon={item.avatarIcon}
                                avatarImageUrl={item.avatarImageUrl}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-[#F2F3F5]">
                                    {item.name}
                                  </span>
                                  {item.mode === 'duplex' && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#5865F2]/40 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#B4BDFF]">
                                      <Zap className="h-2.5 w-2.5" aria-hidden="true" />
                                      Duplex
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-[#80848E]">
                                  {item.callCount} {item.callCount === 1 ? 'call' : 'calls'} ·{' '}
                                  {item.messageCount}{' '}
                                  {item.messageCount === 1 ? 'message' : 'messages'}
                                </p>
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#DBDEE1]">
                              {formatTalkDuration(item.totalDurationSeconds)}
                            </span>
                          </div>
                          {widthPct > 0 && (
                            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#232428]">
                              <div
                                className="h-full rounded-full transition-all duration-300"
                                style={{
                                  width: `${widthPct}%`,
                                  backgroundColor: item.avatarColor,
                                  boxShadow: `0 0 8px ${hexToRgba(item.avatarColor, 0.4)}`,
                                }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
