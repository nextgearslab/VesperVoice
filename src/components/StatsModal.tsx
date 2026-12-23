import {
  AlertCircle,
  AppWindow,
  BarChart3,
  ChevronRight,
  Clock,
  Coins,
  Cpu,
  Flame,
  Gauge,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  MessageSquare,
  Mic,
  Monitor,
  Phone,
  RefreshCw,
  Smartphone,
  Sparkles,
  Video,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ESTIMATED_PAID_VALUE_BADGE,
  formatCompactTokens,
  formatUsd,
} from '../utils/costEstimator';
import type { LocalMemoryStoreState } from '../utils/memoryStorage';
import { formatThinkingLevelBadge } from '../utils/personaStorage';
import type { Persona } from '../utils/personaStorage';
import {
  computeClientFallbackStats,
  computePercentageShare,
  findPeakActivityHour,
  formatCallTimeRange,
  formatTalkDuration,
  formatTurnSpeedEngineLabel,
} from '../utils/statsHelpers';
import type {
  StatsRollupGranularity,
  StatsTimeframe,
  UserStatsResponse,
} from '../utils/statsHelpers';
import { fetchDbStats } from '../utils/syncClient';
import { formatTurnDurationMs } from '../utils/turnMetrics';
import { formatDeviceTypeLabel } from '../utils/usageTracking';
import type { UsageDeviceType } from '../utils/usageTracking';
import { hexToRgba } from '../utils/visualizerMath';
import { PersonaAvatar } from './PersonaAvatar';

interface StatsModalProps {
  isOpen: boolean;
  isSyncedMode: boolean;
  personas: Persona[];
  memoryStore: LocalMemoryStoreState;
  onStatsLoaded?: (stats: UserStatsResponse) => void;
  onSelectPersona?: (personaId: string) => void;
  onClose: () => void;
}

type ChartMetric = 'duration' | 'messages';

const TIMEFRAME_OPTIONS: readonly { id: StatsTimeframe; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: 'all', label: 'All Time' },
];

const ROLLUP_OPTIONS: readonly { id: StatsRollupGranularity; label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
];

function resolveBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function DeviceIcon({ deviceType }: { deviceType: UsageDeviceType }) {
  if (deviceType === 'pwa') {
    return <AppWindow className="h-3.5 w-3.5 text-[#C5CCFF]" aria-hidden="true" />;
  }
  if (deviceType === 'mobile') {
    return <Smartphone className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />;
  }
  return <Monitor className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />;
}

export function StatsModal({
  isOpen,
  isSyncedMode,
  personas,
  memoryStore,
  onStatsLoaded,
  onSelectPersona,
  onClose,
}: StatsModalProps) {
  const [timeframe, setTimeframe] = useState<StatsTimeframe>('all');
  const [granularity, setGranularity] = useState<StatsRollupGranularity>('daily');
  const [stats, setStats] = useState<UserStatsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<ChartMetric>('duration');
  const [selectedBucketIdx, setSelectedBucketIdx] = useState<number>(13);
  const [selectedHourIdx, setSelectedHourIdx] = useState<number | null>(null);
  const backdropMouseDownRef = useRef(false);
  const browserTimeZone = useMemo(() => resolveBrowserTimeZone(), []);

  const localFallbackStats = useMemo(
    () =>
      computeClientFallbackStats(personas, memoryStore, new Date(), {
        timeframe,
        timeZone: browserTimeZone,
      }),
    [browserTimeZone, memoryStore, personas, timeframe]
  );

  const loadStats = useCallback(
    async (targetRange: StatsTimeframe = timeframe) => {
      if (!isSyncedMode) {
        setStats(
          computeClientFallbackStats(personas, memoryStore, new Date(), {
            timeframe: targetRange,
            timeZone: browserTimeZone,
          })
        );
        setError(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const data = await fetchDbStats({
          range: targetRange,
          timeZone: browserTimeZone,
        });
        setStats(data);
        onStatsLoaded?.(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load stats.');
        setStats(
          computeClientFallbackStats(personas, memoryStore, new Date(), {
            timeframe: targetRange,
            timeZone: browserTimeZone,
          })
        );
      } finally {
        setLoading(false);
      }
    },
    [browserTimeZone, isSyncedMode, memoryStore, onStatsLoaded, personas, timeframe]
  );

  useEffect(() => {
    if (!isOpen) return;
    void loadStats(timeframe);
  }, [isOpen, loadStats, timeframe]);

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

  const activeStats = stats ?? localFallbackStats;

  const trendSeries = useMemo(() => {
    if (granularity === 'weekly') {
      return activeStats.weeklyActivity.map((item) => ({
        key: item.bucketKey,
        label: item.label,
        durationSeconds: item.durationSeconds,
        calls: item.calls,
        messages: item.messages,
        userMessages: item.userMessages,
        aiMessages: item.aiMessages,
      }));
    }
    if (granularity === 'monthly') {
      return activeStats.monthlyActivity.map((item) => ({
        key: item.bucketKey,
        label: item.label,
        durationSeconds: item.durationSeconds,
        calls: item.calls,
        messages: item.messages,
        userMessages: item.userMessages,
        aiMessages: item.aiMessages,
      }));
    }
    return activeStats.dailyActivity.map((item) => ({
      key: item.dateKey,
      label: item.label,
      durationSeconds: item.durationSeconds,
      calls: item.calls,
      messages: item.messages,
      userMessages: item.userMessages,
      aiMessages: item.aiMessages,
    }));
  }, [activeStats.dailyActivity, activeStats.monthlyActivity, activeStats.weeklyActivity, granularity]);

  useEffect(() => {
    setSelectedBucketIdx(Math.max(0, trendSeries.length - 1));
  }, [granularity, timeframe, trendSeries.length]);

  const peakHour = useMemo(
    () =>
      findPeakActivityHour(activeStats.hourlyActivity, metric) ??
      findPeakActivityHour(activeStats.hourlyActivity, metric === 'duration' ? 'messages' : 'duration'),
    [activeStats.hourlyActivity, metric]
  );

  useEffect(() => {
    setSelectedHourIdx(peakHour ? peakHour.hour : null);
  }, [peakHour, timeframe]);

  if (!isOpen) return null;

  const maxBarValue = Math.max(
    1,
    ...trendSeries.map((d) => (metric === 'duration' ? d.durationSeconds : d.messages))
  );
  const clampedBucketIdx = Math.min(
    Math.max(0, selectedBucketIdx),
    Math.max(0, trendSeries.length - 1)
  );
  const focusedBucket = trendSeries[clampedBucketIdx] ?? null;

  const hourly = activeStats.hourlyActivity;
  const maxHourValue = Math.max(
    1,
    ...hourly.map((h) => (metric === 'duration' ? h.durationSeconds : h.messages))
  );
  const focusedHour =
    selectedHourIdx !== null && hourly[selectedHourIdx]
      ? hourly[selectedHourIdx]
      : peakHour;

  const totalModeDuration =
    activeStats.modeBreakdown.liveDurationSeconds + activeStats.modeBreakdown.duplexDurationSeconds;
  const totalModeCalls =
    activeStats.modeBreakdown.liveCalls + activeStats.modeBreakdown.duplexCalls;
  const liveSharePct =
    totalModeDuration > 0
      ? computePercentageShare(activeStats.modeBreakdown.liveDurationSeconds, totalModeDuration)
      : totalModeCalls > 0
        ? computePercentageShare(activeStats.modeBreakdown.liveCalls, totalModeCalls)
        : 100;
  const duplexSharePct = totalModeCalls > 0 || totalModeDuration > 0 ? 100 - liveSharePct : 0;

  const msgBreakdown = activeStats.messageBreakdown;
  const userMsgPct =
    msgBreakdown.total > 0
      ? computePercentageShare(msgBreakdown.userMessages, msgBreakdown.total)
      : 50;
  const aiMsgPct = msgBreakdown.total > 0 ? 100 - userMsgPct : 50;
  const trackedInputTotal = msgBreakdown.voiceMessages + msgBreakdown.typedMessages;

  const flashLiteUsage = activeStats.flashLiteUsage ?? {
    model: 'gemini-3.5-flash-lite',
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  const tokenModelRows = flashLiteUsage.byModel ?? [];
  const hasPerModelBreakdown =
    tokenModelRows.length > 1 ||
    (tokenModelRows.length === 1 && tokenModelRows[0].model !== 'gemini-3.5-flash-lite');
  const turnSpeedRows =
    activeStats.source === 'postgres' && Array.isArray(activeStats.turnSpeed)
      ? activeStats.turnSpeed
      : [];
  const costEstimate = activeStats.costEstimate ?? {
    live1Cost: 0,
    duplex1Cost: 0,
    flashLiteCost: 0,
    totalEstimatedCost: 0,
    dailyAverageCost: 0,
    projectedMonthlyCost: 0,
    windowDays: 1,
  };
  const live1CostPct = computePercentageShare(
    costEstimate.live1Cost,
    costEstimate.totalEstimatedCost
  );
  const duplex1CostPct = computePercentageShare(
    costEstimate.duplex1Cost,
    costEstimate.totalEstimatedCost
  );
  const flashLiteCostPct =
    costEstimate.totalEstimatedCost > 0
      ? Math.max(0, 100 - live1CostPct - duplex1CostPct)
      : 0;

  const maxPersonaActivity = Math.max(
    1,
    ...activeStats.personaBreakdown.map((p) =>
      p.totalDurationSeconds > 0 ? p.totalDurationSeconds : p.messageCount
    )
  );

  const trendHeading =
    granularity === 'weekly'
      ? 'Weekly Rollup (12 Weeks)'
      : granularity === 'monthly'
        ? 'Monthly Rollup (12 Months)'
        : `Daily Activity (${trendSeries.length} Days)`;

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
        className="flex max-h-[90vh] w-full max-w-[840px] flex-col overflow-hidden rounded-2xl border border-[#2A2C33] bg-elevated text-[#F2F3F5] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-hairline bg-sidebar px-5 py-4 sm:px-6">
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
                <span className="inline-flex shrink-0 items-center rounded-full border border-hairline bg-elevated px-2 py-0.5 text-[10px] font-medium text-[#949BA4]">
                  {activeStats.source === 'postgres' ? 'Synced' : 'Local'}
                </span>
              </div>
              <p className="truncate text-xs text-[#80848E]">
                Long-term voice telemetry, models, devices, peak hours, and per-persona share
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isSyncedMode && (
              <button
                type="button"
                onClick={() => void loadStats(timeframe)}
                disabled={loading}
                aria-label="Refresh stats"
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
              onClick={onClose}
              aria-label="Close stats"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#949BA4] transition-colors hover:bg-elevated-2 hover:text-[#F2F3F5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Timeframe Switcher Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-sidebar/75 px-5 py-2.5 sm:px-6">
          <div
            role="group"
            aria-label="Stats timeframe"
            data-testid="stats-timeframe-switcher"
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
            {loading && stats && (
              <Loader2 className="h-3 w-3 animate-spin text-[#9BA6FA]" aria-hidden="true" />
            )}
            <span className="truncate font-mono">TZ: {activeStats.timeZone || browserTimeZone}</span>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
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
                <div className="rounded-xl border border-hairline bg-sidebar p-3.5">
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
                    Avg {formatTalkDuration(activeStats.averageCallSeconds)} · Best{' '}
                    {formatTalkDuration(activeStats.longestCallSeconds)}
                  </p>
                </div>

                <div className="rounded-xl border border-hairline bg-sidebar p-3.5">
                  <div className="flex items-center gap-1.5 text-xs text-[#80848E]">
                    <Phone className="h-3.5 w-3.5 text-[#23A55A]" aria-hidden="true" />
                    <span>Calls</span>
                  </div>
                  <p
                    data-testid="stat-total-calls"
                    className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#F2F3F5]"
                  >
                    {activeStats.totalCalls.toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#6D717A]">
                    {activeStats.modeBreakdown.liveCalls} Live · {activeStats.modeBreakdown.duplexCalls}{' '}
                    Duplex
                  </p>
                </div>

                <div className="rounded-xl border border-hairline bg-sidebar p-3.5">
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

                <div className="rounded-xl border border-hairline bg-sidebar p-3.5">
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
                  <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#8B909A]">
                    <span className="text-[#57F287]">You {msgBreakdown.userMessages.toLocaleString()}</span>
                    {' · '}
                    <span className="text-[#B4BDFF]">AI {msgBreakdown.aiMessages.toLocaleString()}</span>
                  </p>
                </div>
              </div>

              {/* Messages Split (You vs AI, Voice vs Typed) + Vision & Media Signals */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div
                  data-testid="stats-message-breakdown"
                  className="rounded-xl border border-hairline bg-sidebar p-4"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#DBDEE1]">You vs AI Messages</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#949BA4]">
                      {userMsgPct}% / {aiMsgPct}%
                    </span>
                  </div>
                  <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-elevated-2">
                    {msgBreakdown.total > 0 ? (
                      <>
                        <div
                          className="h-full bg-[#23A55A] transition-all duration-300"
                          style={{ width: `${userMsgPct}%` }}
                        />
                        <div
                          className="h-full bg-[#5865F2] transition-all duration-300"
                          style={{ width: `${aiMsgPct}%` }}
                        />
                      </>
                    ) : (
                      <div className="h-full w-full bg-elevated-2" />
                    )}
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#949BA4]">
                    <div className="flex items-center gap-3 font-mono tabular-nums">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#23A55A]" aria-hidden="true" />
                        You: {msgBreakdown.userMessages.toLocaleString()}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2 w-2 rounded-full bg-[#5865F2]" aria-hidden="true" />
                        AI: {msgBreakdown.aiMessages.toLocaleString()}
                      </span>
                    </div>
                    {trackedInputTotal > 0 ? (
                      <div className="flex items-center gap-2.5 font-mono text-[10px] text-[#80848E]">
                        <span className="inline-flex items-center gap-1" title="Voice-transcribed user turns">
                          <Mic className="h-3 w-3 text-[#57F287]" aria-hidden="true" />
                          {msgBreakdown.voiceMessages.toLocaleString()} voice
                        </span>
                        <span className="inline-flex items-center gap-1" title="Typed messages (mid-call &amp; off-call DM)">
                          <Keyboard className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                          {msgBreakdown.typedMessages.toLocaleString()} typed
                        </span>
                      </div>
                    ) : (
                      <span className="text-[10px] text-[#6D717A]">Voice / typed tracked on new turns</span>
                    )}
                  </div>
                </div>

                <div
                  data-testid="stats-vision-telemetry"
                  className="rounded-xl border border-hairline bg-sidebar p-4"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#DBDEE1]">Vision &amp; Session Activity</span>
                    <span className="text-[11px] text-[#6D717A]">Metadata counters only</span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                    <div className="rounded-lg border border-hairline bg-canvas/70 px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[10px] text-[#80848E]">
                        <ImageIcon className="h-3 w-3 text-[#06B6D4]" aria-hidden="true" />
                        <span>Images</span>
                      </div>
                      <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F2F3F5]">
                        {msgBreakdown.imagesSent.toLocaleString()}
                      </p>
                    </div>
                    <div className="rounded-lg border border-hairline bg-canvas/70 px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[10px] text-[#80848E]">
                        <Monitor className="h-3 w-3 text-[#23A55A]" aria-hidden="true" />
                        <span>Screen</span>
                      </div>
                      <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F2F3F5]">
                        {activeStats.visionStats.screenWatchCalls}
                      </p>
                    </div>
                    <div className="rounded-lg border border-hairline bg-canvas/70 px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[10px] text-[#80848E]">
                        <Video className="h-3 w-3 text-[#9BA6FA]" aria-hidden="true" />
                        <span>Camera</span>
                      </div>
                      <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F2F3F5]">
                        {activeStats.visionStats.cameraCalls}
                      </p>
                    </div>
                    <div className="rounded-lg border border-hairline bg-canvas/70 px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[10px] text-[#80848E]">
                        <RefreshCw className="h-3 w-3 text-[#F0B232]" aria-hidden="true" />
                        <span>Reconnects</span>
                      </div>
                      <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-[#F2F3F5]">
                        {activeStats.visionStats.totalReconnects}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Engines, Models & Devices */}
              <div className="rounded-xl border border-hairline bg-sidebar p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[#DBDEE1]">Engines, Models &amp; Devices</span>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#949BA4]">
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
                <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-elevated-2">
                  {totalModeCalls > 0 || totalModeDuration > 0 ? (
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
                    <div className="h-full w-full bg-elevated-2" />
                  )}
                </div>

                {/* Model + Device Sub-Grids */}
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {/* Exact Models */}
                  <div data-testid="stats-model-breakdown" className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#949BA4]">
                      <Cpu className="h-3.5 w-3.5 text-[#9BA6FA]" aria-hidden="true" />
                      <span>By Model</span>
                    </div>
                    {activeStats.modelBreakdown.length === 0 ? (
                      <p className="rounded-lg border border-hairline bg-canvas/50 px-3 py-2.5 text-[11px] text-[#6D717A]">
                        No calls recorded in this timeframe.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {activeStats.modelBreakdown.map((item) => (
                          <div
                            key={`${item.engine}:${item.model}`}
                            className="rounded-lg border border-hairline bg-canvas/60 px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate font-mono text-[11px] font-medium text-[#F2F3F5]">
                                  {item.displayName}
                                </span>
                                <span
                                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                                    item.engine === 'duplex1'
                                      ? 'bg-[#5865F2]/20 text-[#C5CCFF]'
                                      : 'bg-[#23A55A]/15 text-[#57F287]'
                                  }`}
                                >
                                  {item.engine === 'duplex1' ? 'Duplex 1' : 'Live 1'}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#DBDEE1]">
                                {formatTalkDuration(item.durationSeconds)} · {item.calls}
                              </span>
                            </div>
                            <div className="mt-1.5 flex items-center gap-2">
                              <div className="h-1 flex-1 overflow-hidden rounded-full bg-elevated-2">
                                <div
                                  className={`h-full rounded-full ${
                                    item.engine === 'duplex1' ? 'bg-[#5865F2]' : 'bg-[#23A55A]'
                                  }`}
                                  style={{ width: `${Math.max(4, item.sharePct)}%` }}
                                />
                              </div>
                              <span className="w-8 text-right font-mono text-[10px] tabular-nums text-[#80848E]">
                                {item.sharePct}%
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Devices (Desktop / Mobile / PWA) */}
                  <div data-testid="stats-device-breakdown" className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#949BA4]">
                      <Smartphone className="h-3.5 w-3.5 text-[#57F287]" aria-hidden="true" />
                      <span>By Device</span>
                    </div>
                    {activeStats.deviceBreakdown.length === 0 ? (
                      <p className="rounded-lg border border-hairline bg-canvas/50 px-3 py-2.5 text-[11px] text-[#6D717A]">
                        No device sessions in this timeframe.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {activeStats.deviceBreakdown.map((dev) => (
                          <div
                            key={dev.deviceType}
                            className="rounded-lg border border-hairline bg-canvas/60 px-3 py-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5">
                                <DeviceIcon deviceType={dev.deviceType} />
                                <span className="text-[11px] font-medium text-[#F2F3F5]">
                                  {dev.label}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#DBDEE1]">
                                {formatTalkDuration(dev.durationSeconds)} · {dev.calls}{' '}
                                {dev.calls === 1 ? 'call' : 'calls'}
                              </span>
                            </div>
                            <div className="mt-1.5 flex items-center gap-2">
                              <div className="h-1 flex-1 overflow-hidden rounded-full bg-elevated-2">
                                <div
                                  className={`h-full rounded-full ${
                                    dev.deviceType === 'pwa'
                                      ? 'bg-[#9BA6FA]'
                                      : dev.deviceType === 'mobile'
                                        ? 'bg-[#23A55A]'
                                        : 'bg-[#06B6D4]'
                                  }`}
                                  style={{ width: `${Math.max(4, dev.sharePct)}%` }}
                                />
                              </div>
                              <span className="w-8 text-right font-mono text-[10px] tabular-nums text-[#80848E]">
                                {dev.sharePct}%
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* API Usage & Estimated Paid-Tier Value */}
              <div
                data-testid="stats-api-cost-card"
                className="rounded-xl border border-hairline bg-sidebar p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Coins className="h-4 w-4 text-[#57F287]" aria-hidden="true" />
                    <h3 className="text-sm font-medium text-[#F2F3F5]">
                      API Usage &amp; Estimated Value
                    </h3>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#23A55A]/40 bg-[#182B20] px-2.5 py-0.5 text-[10px] font-medium text-[#57F287]">
                    {ESTIMATED_PAID_VALUE_BADGE}
                  </span>
                </div>

                {/* Top Summary Tiles */}
                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div className="rounded-lg border border-hairline bg-canvas/70 px-3 py-2.5">
                    <div className="text-[11px] text-[#80848E]">Total Saved on Free Tier</div>
                    <p
                      data-testid="stat-total-saved"
                      className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#57F287]"
                    >
                      {formatUsd(costEstimate.totalEstimatedCost)}
                    </p>
                    <p className="mt-0.5 text-[10px] text-[#6D717A]">Actual Free Tier spend: $0.00</p>
                  </div>

                  <div className="rounded-lg border border-hairline bg-canvas/70 px-3 py-2.5">
                    <div className="text-[11px] text-[#80848E]">Projected 30-Day Pace</div>
                    <p
                      data-testid="stat-projected-monthly"
                      className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#F2F3F5]"
                    >
                      {formatUsd(costEstimate.projectedMonthlyCost)}
                      <span className="ml-1 text-[11px] font-normal text-[#80848E]">/mo</span>
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] tabular-nums text-[#6D717A]">
                      Avg {formatUsd(costEstimate.dailyAverageCost)}/day ({costEstimate.windowDays}d
                      basis)
                    </p>
                  </div>

                  <div className="rounded-lg border border-hairline bg-canvas/70 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-1 text-[11px] text-[#80848E]">
                      <span>{hasPerModelBreakdown ? 'Text & Mem (Exact)' : 'Flash-Lite (Exact)'}</span>
                      <span className="rounded bg-[#06B6D4]/15 px-1.5 py-0.5 font-mono text-[9px] text-[#67E8F9]">
                        logged
                      </span>
                    </div>
                    <p
                      data-testid="stat-flash-lite-cost"
                      className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#67E8F9]"
                    >
                      {formatUsd(costEstimate.flashLiteCost)}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] tabular-nums text-[#6D717A]">
                      {flashLiteUsage.runs.toLocaleString()}{' '}
                      {flashLiteUsage.runs === 1 ? 'run' : 'runs'} ·{' '}
                      {formatCompactTokens(flashLiteUsage.totalTokens)} tok
                    </p>
                  </div>
                </div>

                {/* Detailed Split: Exact Token Logs + Paid-Tier Value Breakdown */}
                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {/* Left: Exact logged text/memory token stats */}
                  <div className="rounded-lg border border-hairline bg-canvas/60 p-3">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-[#DBDEE1]">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#06B6D4]" aria-hidden="true" />
                        <span className="truncate font-mono">
                          {hasPerModelBreakdown ? 'By Model & Operation' : flashLiteUsage.model}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[#6D717A]">
                        {hasPerModelBreakdown
                          ? 'Per-model ref rates'
                          : '$0.30 in / $2.50 out per 1M'}
                      </span>
                    </div>

                    <div className="mt-2.5 grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                      <div className="rounded-md border border-hairline/70 bg-sidebar/60 px-2.5 py-1.5">
                        <div className="text-[10px] text-[#80848E]">API Runs</div>
                        <div className="mt-0.5 font-semibold text-[#F2F3F5]">
                          {flashLiteUsage.runs.toLocaleString()}
                        </div>
                        {((flashLiteUsage.textChatRuns ?? 0) > 0 || (flashLiteUsage.arcRuns ?? 0) > 0) && (
                          <div className="mt-0.5 text-[9px] text-[#80848E]">
                            {(flashLiteUsage.memoryRuns ?? 0).toLocaleString()} mem
                            {(flashLiteUsage.arcRuns ?? 0) > 0
                              ? ` · ${(flashLiteUsage.arcRuns ?? 0).toLocaleString()} arc`
                              : ''}
                            {(flashLiteUsage.textChatRuns ?? 0) > 0
                              ? ` · ${(flashLiteUsage.textChatRuns ?? 0).toLocaleString()} DM`
                              : ''}
                          </div>
                        )}
                      </div>
                      <div className="rounded-md border border-hairline/70 bg-sidebar/60 px-2.5 py-1.5">
                        <div className="text-[10px] text-[#80848E]">Exact Value</div>
                        <div className="mt-0.5 font-semibold text-[#67E8F9]">
                          {formatUsd(costEstimate.flashLiteCost)}
                        </div>
                      </div>
                      <div className="rounded-md border border-hairline/70 bg-sidebar/60 px-2.5 py-1.5">
                        <div className="text-[10px] text-[#80848E]">Input Tokens</div>
                        <div className="mt-0.5 font-semibold text-[#DBDEE1]">
                          {flashLiteUsage.inputTokens.toLocaleString()}
                        </div>
                      </div>
                      <div className="rounded-md border border-hairline/70 bg-sidebar/60 px-2.5 py-1.5">
                        <div className="text-[10px] text-[#80848E]">Output Tokens</div>
                        <div className="mt-0.5 font-semibold text-[#DBDEE1]">
                          {flashLiteUsage.outputTokens.toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {hasPerModelBreakdown && (
                      <div
                        data-testid="stats-token-by-model"
                        className="mt-2.5 space-y-1 border-t border-hairline/70 pt-2"
                      >
                        {tokenModelRows.map((row) => {
                          const opLabel =
                            row.operation === 'text_chat'
                              ? 'DM'
                              : row.operation === 'audio_transcribe'
                                ? 'mic'
                                : row.operation === 'today_arc'
                                  ? 'arc'
                                  : 'mem';
                          return (
                            <div
                              key={`${row.model}:${row.operation}`}
                              className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10px] tabular-nums text-[#949BA4]"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-[#DBDEE1]">{row.model}</span>
                                <span className="shrink-0 rounded bg-elevated-2 px-1 py-0.5 text-[9px] text-[#9BA6FA]">
                                  {opLabel}
                                </span>
                              </span>
                              <span className="shrink-0 text-[#80848E]">
                                {row.runs}× · {formatCompactTokens(row.totalTokens)} tok ·{' '}
                                <span className="text-[#67E8F9]">{formatUsd(row.costUsd)}</span>
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {flashLiteUsage.runs === 0 && (
                      <p className="mt-2 text-[10px] text-[#6D717A]">
                        Exact token counts log automatically on memory updates and off-call text DMs.
                      </p>
                    )}
                  </div>

                  {/* Right: Estimated Paid-Tier Value Split */}
                  <div className="rounded-lg border border-hairline bg-canvas/60 p-3">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-[#DBDEE1]">Paid-Tier Value Split</span>
                      <span className="font-mono text-[10px] tabular-nums text-[#80848E]">
                        Total {formatUsd(costEstimate.totalEstimatedCost)}
                      </span>
                    </div>

                    <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-elevated-2">
                      {costEstimate.totalEstimatedCost > 0 ? (
                        <>
                          {costEstimate.live1Cost > 0 && (
                            <div
                              className="h-full bg-[#23A55A] transition-all duration-300"
                              style={{ width: `${Math.max(2, live1CostPct)}%` }}
                            />
                          )}
                          {costEstimate.duplex1Cost > 0 && (
                            <div
                              className="h-full bg-[#5865F2] transition-all duration-300"
                              style={{ width: `${Math.max(2, duplex1CostPct)}%` }}
                            />
                          )}
                          {costEstimate.flashLiteCost > 0 && (
                            <div
                              className="h-full bg-[#06B6D4] transition-all duration-300"
                              style={{ width: `${Math.max(2, flashLiteCostPct)}%` }}
                            />
                          )}
                        </>
                      ) : (
                        <div className="h-full w-full bg-elevated-2" />
                      )}
                    </div>

                    <div className="mt-2.5 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#23A55A]" aria-hidden="true" />
                          <span className="truncate font-medium text-[#F2F3F5]">Live 1</span>
                          <span className="truncate text-[10px] text-[#6D717A]">
                            audio + context + vision est.
                          </span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-[#DBDEE1]">
                          {formatUsd(costEstimate.live1Cost)}
                          {costEstimate.totalEstimatedCost > 0 && (
                            <span className="ml-1.5 text-[10px] text-[#80848E]">{live1CostPct}%</span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#5865F2]" aria-hidden="true" />
                          <span className="truncate font-medium text-[#F2F3F5]">Duplex 1</span>
                          <span className="truncate text-[10px] text-[#6D717A]">
                            $0.09/m audio · $0.105/m video
                          </span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-[#DBDEE1]">
                          {formatUsd(costEstimate.duplex1Cost)}
                          {costEstimate.totalEstimatedCost > 0 && (
                            <span className="ml-1.5 text-[10px] text-[#80848E]">
                              {duplex1CostPct}%
                            </span>
                          )}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#06B6D4]" aria-hidden="true" />
                          <span className="truncate font-medium text-[#F2F3F5]">
                            {hasPerModelBreakdown ? 'Text & Mem' : 'Flash-Lite'}
                          </span>
                          <span className="truncate text-[10px] text-[#6D717A]">
                            exact logged tokens
                          </span>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-[#67E8F9]">
                          {formatUsd(costEstimate.flashLiteCost)}
                          {costEstimate.totalEstimatedCost > 0 && (
                            <span className="ml-1.5 text-[10px] text-[#80848E]">
                              {flashLiteCostPct}%
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="mt-2.5 text-[10px] leading-relaxed text-[#6D717A]">
                  Reference Paid-Tier API value only — Vesper runs on your Free Tier key ($0).
                  Text &amp; memory runs use exact per-model logged tokens; Live 1 &amp; Duplex 1
                  estimate from tracked duration, turns, compression/caching baseline &amp; vision
                  flags.
                  {(activeStats.live1ThoughtsTokens ?? 0) > 0 && (
                    <span className="ml-1 font-mono text-[#949BA4]" data-testid="stat-live1-thoughts-tokens">
                      Live 1 thought tokens logged separately:{' '}
                      {(activeStats.live1ThoughtsTokens ?? 0).toLocaleString()} tok (not priced in ref
                      rate).
                    </span>
                  )}
                </p>
              </div>

              {/* Response Speed Telemetry (hidden in Local mode or when no turn_metrics exist) */}
              {turnSpeedRows.length > 0 && (
                <div
                  data-testid="stats-response-speed"
                  className="rounded-xl border border-hairline bg-sidebar p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Gauge className="h-4 w-4 text-[#9BA6FA]" aria-hidden="true" />
                      <h3 className="text-sm font-medium text-[#F2F3F5]">Response Speed</h3>
                    </div>
                    <span className="text-[11px] text-[#6D717A]">
                      Real turn telemetry · avg / p50
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {turnSpeedRows.map((row) => (
                      <div
                        key={row.engine}
                        className="rounded-lg border border-hairline bg-canvas/65 px-3 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[#F2F3F5]">
                            {formatTurnSpeedEngineLabel(row.engine)}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-[#6D717A]">
                            n={Math.max(row.latencySamples, row.thinkTimeSamples)}
                          </span>
                        </div>
                        <div className="mt-2 space-y-1 font-mono text-[11px] tabular-nums">
                          {row.latencySamples > 0 &&
                            row.avgLatencyMs !== null &&
                            row.p50LatencyMs !== null && (
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[#80848E]">Latency</span>
                                <span className="text-[#DBDEE1]">
                                  {formatTurnDurationMs(row.avgLatencyMs)}
                                  <span className="mx-1 text-[#4E5058]">/</span>
                                  <span className="text-[#9BA6FA]">
                                    p50 {formatTurnDurationMs(row.p50LatencyMs)}
                                  </span>
                                </span>
                              </div>
                            )}
                          {row.thinkTimeSamples > 0 &&
                            row.avgThinkTimeMs !== null &&
                            row.p50ThinkTimeMs !== null && (
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[#80848E]">Think</span>
                                <span className="text-[#DBDEE1]">
                                  {formatTurnDurationMs(row.avgThinkTimeMs)}
                                  <span className="mx-1 text-[#4E5058]">/</span>
                                  <span className="text-[#C5CCFF]">
                                    p50 {formatTurnDurationMs(row.p50ThinkTimeMs)}
                                  </span>
                                </span>
                              </div>
                            )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Activity Trend Chart with Daily / Weekly / Monthly Rollup */}
              <div className="rounded-xl border border-hairline bg-sidebar p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#F2F3F5]">{trendHeading}</h3>
                    {focusedBucket && (
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#949BA4]">
                        {focusedBucket.label} · {formatTalkDuration(focusedBucket.durationSeconds)} ·{' '}
                        {focusedBucket.calls} {focusedBucket.calls === 1 ? 'call' : 'calls'} ·{' '}
                        {focusedBucket.messages} {focusedBucket.messages === 1 ? 'msg' : 'msgs'}
                        {focusedBucket.userMessages + focusedBucket.aiMessages > 0 && (
                          <span className="text-[#6D717A]">
                            {' '}
                            ({focusedBucket.userMessages} You / {focusedBucket.aiMessages} AI)
                          </span>
                        )}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      role="group"
                      aria-label="Activity rollup granularity"
                      data-testid="stats-rollup-switcher"
                      className="inline-flex rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-medium"
                    >
                      {ROLLUP_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setGranularity(opt.id)}
                          aria-pressed={granularity === opt.id}
                          className={`rounded-md px-2 py-1 transition-colors ${
                            granularity === opt.id
                              ? 'bg-elevated-2 text-[#F2F3F5]'
                              : 'text-[#80848E] hover:text-[#DBDEE1]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <div
                      role="group"
                      aria-label="Chart metric"
                      className="inline-flex rounded-lg border border-hairline bg-canvas p-0.5 text-[11px] font-medium"
                    >
                      <button
                        type="button"
                        onClick={() => setMetric('duration')}
                        aria-pressed={metric === 'duration'}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          metric === 'duration'
                            ? 'bg-elevated-2 text-[#F2F3F5]'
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
                            ? 'bg-elevated-2 text-[#F2F3F5]'
                            : 'text-[#80848E] hover:text-[#DBDEE1]'
                        }`}
                      >
                        Messages
                      </button>
                    </div>
                  </div>
                </div>

                {/* Interactive Bar Columns */}
                <div className="mt-4" data-testid="stats-14day-chart">
                  <div className="flex h-28 items-end gap-1 sm:gap-1.5">
                    {trendSeries.map((point, idx) => {
                      const rawValue =
                        metric === 'duration' ? point.durationSeconds : point.messages;
                      const heightPct =
                        rawValue > 0 ? Math.max(10, Math.round((rawValue / maxBarValue) * 100)) : 4;
                      const isSelected = idx === clampedBucketIdx;
                      return (
                        <button
                          key={point.key}
                          type="button"
                          onClick={() => setSelectedBucketIdx(idx)}
                          onMouseEnter={() => setSelectedBucketIdx(idx)}
                          aria-label={`${point.label}: ${formatTalkDuration(point.durationSeconds)}, ${point.messages} messages`}
                          className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <div className="relative flex h-full w-full items-end justify-center">
                            <span
                              className={`w-full max-w-[24px] rounded-t-md transition-all duration-200 ${
                                rawValue > 0
                                  ? isSelected
                                    ? 'bg-[#7984F8] shadow-[0_0_12px_rgba(88,101,242,0.45)]'
                                    : 'bg-[#5865F2]/75 group-hover:bg-[#7984F8]'
                                  : isSelected
                                    ? 'bg-[#353740]'
                                    : 'bg-elevated-2 group-hover:bg-[#2F3138]'
                              }`}
                              style={{ height: `${heightPct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-[#6D717A]">
                    <span>{trendSeries[0]?.label ?? ''}</span>
                    <span>{trendSeries[Math.floor(trendSeries.length / 2)]?.label ?? ''}</span>
                    <span>{trendSeries[trendSeries.length - 1]?.label ?? 'Today'}</span>
                  </div>
                </div>
              </div>

              {/* Peak Hours (24h Local Activity) */}
              <div
                data-testid="stats-peak-hours-chart"
                className="rounded-xl border border-hairline bg-sidebar p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-[#F2F3F5]">Peak Hours (24h Local)</h3>
                    {focusedHour ? (
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#949BA4]">
                        {focusedHour.label} · {formatTalkDuration(focusedHour.durationSeconds)} ·{' '}
                        {focusedHour.calls} {focusedHour.calls === 1 ? 'call' : 'calls'} ·{' '}
                        {focusedHour.messages} {focusedHour.messages === 1 ? 'msg' : 'msgs'}
                      </p>
                    ) : (
                      <p className="mt-0.5 text-[11px] text-[#6D717A]">
                        Talk time &amp; message distribution across the day
                      </p>
                    )}
                  </div>
                  {peakHour && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#23A55A]/40 bg-[#182B20] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[#57F287]">
                      Peak: {peakHour.label}
                    </span>
                  )}
                </div>

                <div className="mt-3.5">
                  <div className="flex h-20 items-end gap-[3px] sm:gap-1">
                    {hourly.map((point) => {
                      const rawValue =
                        metric === 'duration' ? point.durationSeconds : point.messages;
                      const heightPct =
                        rawValue > 0 ? Math.max(12, Math.round((rawValue / maxHourValue) * 100)) : 5;
                      const isPeak = peakHour?.hour === point.hour && rawValue > 0;
                      const isSelected = focusedHour?.hour === point.hour;
                      return (
                        <button
                          key={point.hour}
                          type="button"
                          onClick={() => setSelectedHourIdx(point.hour)}
                          onMouseEnter={() => setSelectedHourIdx(point.hour)}
                          aria-label={`${point.label}: ${formatTalkDuration(point.durationSeconds)}, ${point.calls} calls, ${point.messages} messages`}
                          className="group flex h-full min-w-0 flex-1 items-end justify-center focus-visible:outline-2 focus-visible:outline-[#5865F2]"
                        >
                          <span
                            className={`w-full rounded-t-sm transition-all duration-200 ${
                              rawValue > 0
                                ? isPeak
                                  ? 'bg-[#23A55A] shadow-[0_0_10px_rgba(35,165,90,0.45)]'
                                  : isSelected
                                    ? 'bg-[#7984F8]'
                                    : 'bg-[#5865F2]/65 group-hover:bg-[#7984F8]'
                                : isSelected
                                  ? 'bg-[#353740]'
                                  : 'bg-elevated-2 group-hover:bg-[#2F3138]'
                            }`}
                            style={{ height: `${heightPct}%` }}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-[#6D717A]">
                    <span>12a</span>
                    <span>6a</span>
                    <span>12p</span>
                    <span>6p</span>
                    <span>11p</span>
                  </div>
                </div>
              </div>

              {/* Recent Calls */}
              <div className="space-y-2.5" data-testid="stats-recent-calls">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium text-[#F2F3F5]">Recent Calls</h3>
                  <span className="text-[11px] text-[#6D717A]">
                    Last {Math.min(10, (activeStats.recentSessions ?? []).length)} in timeframe
                  </span>
                </div>

                {(activeStats.recentSessions ?? []).length === 0 ? (
                  <p className="rounded-xl border border-hairline bg-sidebar px-4 py-5 text-center text-xs text-[#80848E]">
                    No calls recorded in this timeframe.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {(activeStats.recentSessions ?? []).slice(0, 10).map((session) => {
                      const isDuplex = session.engine === 'duplex1';
                      const thinkingBadge = isDuplex
                        ? null
                        : formatThinkingLevelBadge(session.thinkingLevel);
                      return (
                        <div
                          key={session.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-sidebar px-3.5 py-2.5"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <PersonaAvatar
                              name={session.personaName}
                              avatarColor={session.avatarColor}
                              avatarIcon={session.avatarIcon}
                              avatarImageUrl={session.avatarImageUrl}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-[#F2F3F5]">
                                  {session.personaName}
                                </span>
                                <span
                                  className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                    isDuplex
                                      ? 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#B4BDFF]'
                                      : 'border-[#23A55A]/35 bg-[#23A55A]/12 text-[#57F287]'
                                  }`}
                                >
                                  {isDuplex && <Zap className="h-2.5 w-2.5" aria-hidden="true" />}
                                  {isDuplex ? 'Duplex 1' : 'Live 1'}
                                </span>
                                {thinkingBadge && (
                                  <span
                                    data-testid="recent-call-thinking-badge"
                                    className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                                      thinkingBadge.tone === 'amber'
                                        ? 'border-[#F0B232]/40 bg-[#F0B232]/15 text-[#F6C860]'
                                        : 'border-[#5865F2]/40 bg-[#5865F2]/15 text-[#C5CCFF]'
                                    }`}
                                  >
                                    {thinkingBadge.short}
                                  </span>
                                )}
                                {!isDuplex && (session.thoughtsTokensTotal ?? 0) > 0 && (
                                  <span
                                    data-testid="recent-call-thoughts-badge"
                                    title={`${(session.thoughtsTokensTotal ?? 0).toLocaleString()} Live 1 thought tokens`}
                                    className="inline-flex shrink-0 items-center rounded-full border border-[#5865F2]/30 bg-[#1B1D2C] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[#C5CCFF]"
                                  >
                                    {formatCompactTokens(session.thoughtsTokensTotal ?? 0)} thought
                                  </span>
                                )}
                                <span
                                  title={formatDeviceTypeLabel(session.deviceType)}
                                  aria-label={formatDeviceTypeLabel(session.deviceType)}
                                  className="inline-flex shrink-0 items-center rounded-md border border-hairline bg-canvas/80 p-0.5"
                                >
                                  <DeviceIcon deviceType={session.deviceType} />
                                </span>
                                {session.isDeleted && (
                                  <span className="inline-flex shrink-0 items-center rounded-full border border-hairline bg-elevated-2 px-1.5 py-0.5 text-[10px] font-medium text-[#80848E]">
                                    Deleted
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[#80848E]">
                                {formatCallTimeRange(
                                  session.startedAt,
                                  session.endedAt,
                                  activeStats.timeZone
                                )}
                              </p>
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

              {/* Per-Persona Breakdown */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium text-[#F2F3F5]">By Persona</h3>
                  <span className="text-[11px] text-[#6D717A]">Sorted by most active</span>
                </div>

                {activeStats.personaBreakdown.length === 0 ? (
                  <p className="rounded-xl border border-hairline bg-sidebar px-4 py-6 text-center text-xs text-[#80848E]">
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
                      const canClickPersona = !item.isDeleted && Boolean(onSelectPersona);
                      const rowContent = (
                        <>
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
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-[#F2F3F5]">
                                    {item.name}
                                  </span>
                                  {item.mode === 'duplex' && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[#5865F2]/40 bg-[#5865F2]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#B4BDFF]">
                                      <Zap className="h-2.5 w-2.5" aria-hidden="true" />
                                      Duplex
                                    </span>
                                  )}
                                  {item.isDeleted && (
                                    <span className="inline-flex shrink-0 items-center rounded-full border border-hairline bg-elevated-2 px-1.5 py-0.5 text-[10px] font-medium text-[#80848E]">
                                      Deleted
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-[#80848E]">
                                  {item.callCount} {item.callCount === 1 ? 'call' : 'calls'} ·{' '}
                                  <span className="font-mono tabular-nums text-[#A8DFBE]">
                                    {item.userMessages.toLocaleString()} You
                                  </span>{' '}
                                  /{' '}
                                  <span className="font-mono tabular-nums text-[#C5CCFF]">
                                    {item.aiMessages.toLocaleString()} AI
                                  </span>
                                  {item.imagesSent > 0 && (
                                    <span>
                                      {' '}
                                      · {item.imagesSent} {item.imagesSent === 1 ? 'img' : 'imgs'}
                                    </span>
                                  )}
                                </p>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              {item.sharePct > 0 && (
                                <span className="rounded-full border border-hairline bg-canvas px-2 py-0.5 font-mono text-[10px] tabular-nums text-[#949BA4]">
                                  {item.sharePct}%
                                </span>
                              )}
                              <span className="font-mono text-xs font-semibold tabular-nums text-[#DBDEE1]">
                                {formatTalkDuration(item.totalDurationSeconds)}
                              </span>
                              {canClickPersona && (
                                <ChevronRight
                                  className="h-3.5 w-3.5 text-[#6D717A] transition-colors group-hover:text-[#DBDEE1]"
                                  aria-hidden="true"
                                />
                              )}
                            </div>
                          </div>
                          {widthPct > 0 && (
                            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-elevated-2">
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
                        </>
                      );

                      if (canClickPersona) {
                        return (
                          <button
                            key={item.personaId}
                            type="button"
                            onClick={() => onSelectPersona?.(item.personaId)}
                            data-testid={`stats-persona-row-${item.personaId}`}
                            aria-label={`Open stats for ${item.name}`}
                            className="group block w-full rounded-xl border border-hairline bg-sidebar px-3.5 py-3 text-left transition-colors hover:border-[#3A3D45] hover:bg-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5865F2]"
                          >
                            {rowContent}
                          </button>
                        );
                      }

                      return (
                        <div
                          key={item.personaId}
                          data-testid={`stats-persona-row-${item.personaId}`}
                          className="rounded-xl border border-hairline bg-sidebar px-3.5 py-3"
                        >
                          {rowContent}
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
