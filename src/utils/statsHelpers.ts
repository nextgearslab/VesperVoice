import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import { estimatePaidApiCost, PAID_TIER_REFERENCE_RATES } from './costEstimator.ts';
import type { FlashLiteUsageStats, PaidApiCostBreakdown } from './costEstimator.ts';
import type { LocalMemoryStoreState } from './memoryStorage.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import type { Persona, PersonaMode, PersonaThinkingLevel } from './personaStorage.ts';
import {
  formatDeviceTypeLabel,
  formatModelDisplayName,
  normalizeDeviceType,
} from './usageTracking.ts';
import type { UsageDeviceType, UsageEngineType } from './usageTracking.ts';
import { formatTurnEngineLabel } from './turnMetrics.ts';
import type { TurnMetricsEngine } from './turnMetrics.ts';

export type StatsTimeframe = 'today' | '7d' | '30d' | 'all';
export type StatsRollupGranularity = 'daily' | 'weekly' | 'monthly';

export interface DailyActivityInput {
  dateKey: string; // YYYY-MM-DD
  durationSeconds?: number;
  calls?: number;
  messages?: number;
  userMessages?: number;
  aiMessages?: number;
}

export interface DailyActivityPoint {
  dateKey: string;
  label: string;
  durationSeconds: number;
  calls: number;
  messages: number;
  userMessages: number;
  aiMessages: number;
}

export interface RollupActivityInput {
  bucketKey: string; // YYYY-MM-DD (week Monday) or YYYY-MM (month)
  durationSeconds?: number;
  calls?: number;
  messages?: number;
  userMessages?: number;
  aiMessages?: number;
}

export interface RollupActivityPoint {
  bucketKey: string;
  label: string;
  durationSeconds: number;
  calls: number;
  messages: number;
  userMessages: number;
  aiMessages: number;
}

export interface HourlyActivityInput {
  hour: number; // 0..23
  durationSeconds?: number;
  calls?: number;
  messages?: number;
}

export interface HourlyActivityPoint {
  hour: number;
  label: string;
  shortLabel: string;
  durationSeconds: number;
  calls: number;
  messages: number;
}

export interface MessageStatBreakdown {
  total: number;
  userMessages: number;
  aiMessages: number;
  voiceMessages: number;
  typedMessages: number;
  imagesSent: number;
}

export interface ModelStatBreakdown {
  model: string;
  displayName: string;
  engine: UsageEngineType;
  calls: number;
  durationSeconds: number;
  sharePct: number;
}

export interface DeviceStatBreakdown {
  deviceType: UsageDeviceType;
  label: string;
  calls: number;
  durationSeconds: number;
  sharePct: number;
}

export interface VisionTelemetrySummary {
  imagesSent: number;
  screenWatchCalls: number;
  cameraCalls: number;
  totalReconnects: number;
}

export interface PersonaStatBreakdown {
  personaId: string;
  name: string;
  avatarColor: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  mode: PersonaMode;
  totalDurationSeconds: number;
  callCount: number;
  messageCount: number;
  userMessages: number;
  aiMessages: number;
  imagesSent: number;
  sharePct: number;
  isDeleted?: boolean;
}

export interface RecentCallSession {
  id: string;
  personaId: string;
  personaName: string;
  avatarColor: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  engine: UsageEngineType;
  model: string | null;
  thinkingLevel?: PersonaThinkingLevel | null;
  thoughtsTokensTotal?: number;
  deviceType: UsageDeviceType;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  isActive: boolean;
  isDeleted?: boolean;
}

export interface TurnSpeedEngineStats {
  engine: TurnMetricsEngine;
  latencySamples: number;
  avgLatencyMs: number | null;
  p50LatencyMs: number | null;
  thinkTimeSamples: number;
  avgThinkTimeMs: number | null;
  p50ThinkTimeMs: number | null;
}

export function formatTurnSpeedEngineLabel(engine: TurnMetricsEngine): string {
  return formatTurnEngineLabel(engine);
}

export interface UserStatsResponse {
  source: 'postgres' | 'local';
  timeframe: StatsTimeframe;
  timeZone: string;
  totalDurationSeconds: number;
  averageCallSeconds: number;
  totalCalls: number;
  longestCallSeconds: number;
  activeStreakDays: number;
  totalMessages: number;
  messageBreakdown: MessageStatBreakdown;
  modeBreakdown: {
    liveCalls: number;
    duplexCalls: number;
    liveDurationSeconds: number;
    duplexDurationSeconds: number;
  };
  modelBreakdown: ModelStatBreakdown[];
  deviceBreakdown: DeviceStatBreakdown[];
  visionStats: VisionTelemetrySummary;
  flashLiteUsage: FlashLiteUsageStats;
  live1ThoughtsTokens?: number;
  turnSpeed?: TurnSpeedEngineStats[];
  costEstimate: PaidApiCostBreakdown;
  dailyActivity: DailyActivityPoint[];
  weeklyActivity: RollupActivityPoint[];
  monthlyActivity: RollupActivityPoint[];
  hourlyActivity: HourlyActivityPoint[];
  personaBreakdown: PersonaStatBreakdown[];
  recentSessions: RecentCallSession[];
}

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY_PATTERN = /^\d{4}-\d{2}$/;

export function normalizeStatsTimeframe(raw: unknown): StatsTimeframe {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'today' || lower === '7d' || lower === '30d' || lower === 'all') {
      return lower;
    }
  }
  return 'all';
}

export function computePercentageShare(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

/**
 * Formats a duration in seconds into a crisp human-readable string (e.g. "0m", "45s", "18m", "4h 18m").
 */
export function formatTalkDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '0m';
  }
  const rounded = Math.round(totalSeconds);
  if (rounded < 60) {
    return `${rounded}s`;
  }
  const totalMinutes = Math.floor(rounded / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) {
    return `${totalMinutes}m`;
  }
  return `${hours}h ${minutes}m`;
}

/**
 * Formats a byte size (e.g. `pg_database_size`) into compact human-readable units.
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  if (unitIdx === 0) {
    return `${Math.round(value)} B`;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

/**
 * Formats an ISO timestamp as compact relative recency ("Just now", "4m ago", "2h ago", "Yesterday", "Dec 15").
 */
export function formatRelativeTimestamp(
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';

  const diffSec = Math.floor((nowMs - ms) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;

  const target = new Date(ms);
  const nowDate = new Date(nowMs);
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);
  if (diffDays === 1) return 'Yesterday';

  const month = MONTH_SHORT_NAMES[target.getMonth()] ?? '';
  if (target.getFullYear() === nowDate.getFullYear()) {
    return `${month} ${target.getDate()}`;
  }
  return `${month} ${target.getDate()}, ${target.getFullYear()}`;
}

/**
 * Returns true if an active session heartbeat timestamp is within `windowMs` (default 60s).
 */
export function isHeartbeatActive(
  lastSeenIso: string | null | undefined,
  nowMs: number = Date.now(),
  windowMs = 60_000
): boolean {
  if (!lastSeenIso) return false;
  const ms = Date.parse(lastSeenIso);
  if (!Number.isFinite(ms)) return false;
  return nowMs - ms <= windowMs && nowMs - ms >= -60_000;
}

/**
 * Returns the UTC calendar date key "YYYY-MM-DD" for a Date or epoch ms.
 */
export function toUtcDateKey(input: Date | number): string {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) {
    return '';
  }
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Returns a calendar date key "YYYY-MM-DD" in the requested IANA timezone (falling back safely to UTC).
 */
export function toTimeZoneDateKey(input: Date | number, timeZone?: string): string {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) {
    return '';
  }
  if (!timeZone || timeZone.toUpperCase() === 'UTC') {
    return toUtcDateKey(d);
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const yyyy = parts.find((p) => p.type === 'year')?.value;
    const mm = parts.find((p) => p.type === 'month')?.value;
    const dd = parts.find((p) => p.type === 'day')?.value;
    if (yyyy && mm && dd) {
      return `${yyyy}-${mm}-${dd}`;
    }
  } catch {
    // Fallback to UTC when timezone identifier is unavailable
  }
  return toUtcDateKey(d);
}

export function getHourInTimeZone(input: Date | number, timeZone?: string): number {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) {
    return 0;
  }
  if (!timeZone || timeZone.toUpperCase() === 'UTC') {
    return d.getUTCHours();
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(d);
    const hh = Number(parts.find((p) => p.type === 'hour')?.value);
    if (Number.isFinite(hh) && hh >= 0 && hh <= 23) {
      return hh;
    }
  } catch {
    // Fallback below
  }
  return d.getUTCHours();
}

function parseDateKeyAsUtcDate(dateKey: string): Date | null {
  if (!DATE_KEY_PATTERN.test(dateKey)) return null;
  const year = Number(dateKey.slice(0, 4));
  const month = Number(dateKey.slice(5, 7)) - 1;
  const day = Number(dateKey.slice(8, 10));
  const date = new Date(Date.UTC(year, month, day));
  return Number.isFinite(date.getTime()) ? date : null;
}

function addUtcDays(date: Date, deltaDays: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + deltaDays));
}

function startOfIsoWeekUtc(date: Date): Date {
  const day = date.getUTCDay(); // 0 = Sun, 1 = Mon, ... 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return addUtcDays(date, diffToMonday);
}

function formatDateKeyShortLabel(dateKey: string): string {
  if (!DATE_KEY_PATTERN.test(dateKey)) return dateKey;
  const monthIdx = Number(dateKey.slice(5, 7)) - 1;
  const dayNum = Number(dateKey.slice(8, 10));
  const month = MONTH_SHORT_NAMES[monthIdx] ?? '';
  return `${month} ${dayNum}`;
}

function formatMonthKeyLabel(monthKey: string, includeYear: boolean): string {
  if (!MONTH_KEY_PATTERN.test(monthKey)) return monthKey;
  const year = monthKey.slice(2, 4);
  const monthIdx = Number(monthKey.slice(5, 7)) - 1;
  const month = MONTH_SHORT_NAMES[monthIdx] ?? monthKey;
  return includeYear ? `${month} '${year}` : month;
}

export function formatHourShortLabel(hour: number): string {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h === 0) return '12a';
  if (h < 12) return `${h}a`;
  if (h === 12) return '12p';
  return `${h - 12}p`;
}

export function formatHourRangeLabel(hour: number): string {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  const next = (h + 1) % 24;
  const fmt = (val: number) => {
    if (val === 0) return '12 AM';
    if (val < 12) return `${val} AM`;
    if (val === 12) return '12 PM';
    return `${val - 12} PM`;
  };
  return `${fmt(h)} – ${fmt(next)}`;
}

/**
 * Computes consecutive active days ending today (or yesterday if no activity yet today),
 * using YYYY-MM-DD date keys (UTC by default, or anchored to `anchorDateKey` in user's local timezone).
 */
export function computeConsecutiveDayStreak(
  activityDateKeys: Iterable<string>,
  now: Date = new Date(),
  anchorDateKey?: string
): number {
  const validDays = new Set<string>();
  for (const rawKey of activityDateKeys) {
    if (typeof rawKey === 'string' && DATE_KEY_PATTERN.test(rawKey.trim())) {
      validDays.add(rawKey.trim());
    }
  }
  if (validDays.size === 0) {
    return 0;
  }

  const todayDate =
    (anchorDateKey ? parseDateKeyAsUtcDate(anchorDateKey) : null) ??
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayKey = toUtcDateKey(todayDate);
  const yesterdayDate = addUtcDays(todayDate, -1);
  const yesterdayKey = toUtcDateKey(yesterdayDate);

  let cursor: Date;
  if (validDays.has(todayKey)) {
    cursor = todayDate;
  } else if (validDays.has(yesterdayKey)) {
    cursor = yesterdayDate;
  } else {
    return 0;
  }

  let streak = 0;
  while (validDays.has(toUtcDateKey(cursor))) {
    streak += 1;
    cursor = addUtcDays(cursor, -1);
  }
  return streak;
}

/**
 * Builds an exact N-day activity series [anchor - (days-1) .. anchor], zero-filling quiet days
 * and merging multiple rows per day cleanly.
 */
export function buildDailyActivitySeries(
  rows: readonly DailyActivityInput[],
  days = 14,
  now: Date = new Date(),
  anchorDateKey?: string
): DailyActivityPoint[] {
  const clampedDays = Math.max(1, Math.min(90, Math.floor(days)));
  const totalsByDay = new Map<
    string,
    { durationSeconds: number; calls: number; messages: number; userMessages: number; aiMessages: number }
  >();

  for (const row of rows) {
    const key = typeof row.dateKey === 'string' ? row.dateKey.trim() : '';
    if (!DATE_KEY_PATTERN.test(key)) continue;
    const prev = totalsByDay.get(key) ?? {
      durationSeconds: 0,
      calls: 0,
      messages: 0,
      userMessages: 0,
      aiMessages: 0,
    };
    const userMsgs = Math.max(0, Math.round(Number(row.userMessages) || 0));
    const aiMsgs = Math.max(0, Math.round(Number(row.aiMessages) || 0));
    const explicitMsgs = Math.max(0, Math.round(Number(row.messages) || 0));
    prev.durationSeconds += Math.max(0, Math.round(Number(row.durationSeconds) || 0));
    prev.calls += Math.max(0, Math.round(Number(row.calls) || 0));
    prev.userMessages += userMsgs;
    prev.aiMessages += aiMsgs;
    prev.messages += explicitMsgs > 0 ? explicitMsgs : userMsgs + aiMsgs;
    totalsByDay.set(key, prev);
  }

  const todayAnchor =
    (anchorDateKey ? parseDateKeyAsUtcDate(anchorDateKey) : null) ??
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const series: DailyActivityPoint[] = [];

  for (let offset = -(clampedDays - 1); offset <= 0; offset += 1) {
    const dayDate = addUtcDays(todayAnchor, offset);
    const dateKey = toUtcDateKey(dayDate);
    const bucket = totalsByDay.get(dateKey);
    series.push({
      dateKey,
      label: formatDateKeyShortLabel(dateKey),
      durationSeconds: bucket?.durationSeconds ?? 0,
      calls: bucket?.calls ?? 0,
      messages: bucket?.messages ?? 0,
      userMessages: bucket?.userMessages ?? 0,
      aiMessages: bucket?.aiMessages ?? 0,
    });
  }

  return series;
}

/**
 * Builds an exact 14-day UTC activity series [now - 13d .. now], zero-filling quiet days
 * and merging multiple rows per day cleanly.
 */
export function build14DayActivitySeries(
  rows: readonly DailyActivityInput[],
  now: Date = new Date()
): DailyActivityPoint[] {
  return buildDailyActivitySeries(rows, 14, now);
}

/**
 * Builds a zero-filled ISO-week (Monday-start) rollup series for the last `weeks` weeks.
 */
export function buildWeeklyRollupSeries(
  rows: readonly RollupActivityInput[],
  weeks = 12,
  now: Date = new Date(),
  anchorDateKey?: string
): RollupActivityPoint[] {
  const clampedWeeks = Math.max(1, Math.min(52, Math.floor(weeks)));
  const totalsByWeek = new Map<
    string,
    { durationSeconds: number; calls: number; messages: number; userMessages: number; aiMessages: number }
  >();

  for (const row of rows) {
    const parsed = typeof row.bucketKey === 'string' ? parseDateKeyAsUtcDate(row.bucketKey.trim()) : null;
    if (!parsed) continue;
    const weekKey = toUtcDateKey(startOfIsoWeekUtc(parsed));
    const prev = totalsByWeek.get(weekKey) ?? {
      durationSeconds: 0,
      calls: 0,
      messages: 0,
      userMessages: 0,
      aiMessages: 0,
    };
    const userMsgs = Math.max(0, Math.round(Number(row.userMessages) || 0));
    const aiMsgs = Math.max(0, Math.round(Number(row.aiMessages) || 0));
    const explicitMsgs = Math.max(0, Math.round(Number(row.messages) || 0));
    prev.durationSeconds += Math.max(0, Math.round(Number(row.durationSeconds) || 0));
    prev.calls += Math.max(0, Math.round(Number(row.calls) || 0));
    prev.userMessages += userMsgs;
    prev.aiMessages += aiMsgs;
    prev.messages += explicitMsgs > 0 ? explicitMsgs : userMsgs + aiMsgs;
    totalsByWeek.set(weekKey, prev);
  }

  const todayAnchor =
    (anchorDateKey ? parseDateKeyAsUtcDate(anchorDateKey) : null) ??
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const currentWeekStart = startOfIsoWeekUtc(todayAnchor);
  const series: RollupActivityPoint[] = [];

  for (let offset = -(clampedWeeks - 1); offset <= 0; offset += 1) {
    const weekStart = addUtcDays(currentWeekStart, offset * 7);
    const bucketKey = toUtcDateKey(weekStart);
    const bucket = totalsByWeek.get(bucketKey);
    series.push({
      bucketKey,
      label: `Wk ${formatDateKeyShortLabel(bucketKey)}`,
      durationSeconds: bucket?.durationSeconds ?? 0,
      calls: bucket?.calls ?? 0,
      messages: bucket?.messages ?? 0,
      userMessages: bucket?.userMessages ?? 0,
      aiMessages: bucket?.aiMessages ?? 0,
    });
  }

  return series;
}

/**
 * Builds a zero-filled monthly rollup series (`YYYY-MM`) for the last `months` months.
 */
export function buildMonthlyRollupSeries(
  rows: readonly RollupActivityInput[],
  months = 12,
  now: Date = new Date(),
  anchorDateKey?: string
): RollupActivityPoint[] {
  const clampedMonths = Math.max(1, Math.min(24, Math.floor(months)));
  const totalsByMonth = new Map<
    string,
    { durationSeconds: number; calls: number; messages: number; userMessages: number; aiMessages: number }
  >();

  for (const row of rows) {
    const rawKey = typeof row.bucketKey === 'string' ? row.bucketKey.trim() : '';
    const monthKey = MONTH_KEY_PATTERN.test(rawKey)
      ? rawKey
      : DATE_KEY_PATTERN.test(rawKey)
        ? rawKey.slice(0, 7)
        : '';
    if (!monthKey) continue;
    const prev = totalsByMonth.get(monthKey) ?? {
      durationSeconds: 0,
      calls: 0,
      messages: 0,
      userMessages: 0,
      aiMessages: 0,
    };
    const userMsgs = Math.max(0, Math.round(Number(row.userMessages) || 0));
    const aiMsgs = Math.max(0, Math.round(Number(row.aiMessages) || 0));
    const explicitMsgs = Math.max(0, Math.round(Number(row.messages) || 0));
    prev.durationSeconds += Math.max(0, Math.round(Number(row.durationSeconds) || 0));
    prev.calls += Math.max(0, Math.round(Number(row.calls) || 0));
    prev.userMessages += userMsgs;
    prev.aiMessages += aiMsgs;
    prev.messages += explicitMsgs > 0 ? explicitMsgs : userMsgs + aiMsgs;
    totalsByMonth.set(monthKey, prev);
  }

  const anchor =
    (anchorDateKey ? parseDateKeyAsUtcDate(anchorDateKey) : null) ??
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const anchorYear = anchor.getUTCFullYear();
  const anchorMonth = anchor.getUTCMonth();

  const keys: string[] = [];
  for (let offset = -(clampedMonths - 1); offset <= 0; offset += 1) {
    const monthDate = new Date(Date.UTC(anchorYear, anchorMonth + offset, 1));
    const yyyy = monthDate.getUTCFullYear();
    const mm = String(monthDate.getUTCMonth() + 1).padStart(2, '0');
    keys.push(`${yyyy}-${mm}`);
  }
  const spansMultipleYears = keys.length > 1 && keys[0].slice(0, 4) !== keys[keys.length - 1].slice(0, 4);

  return keys.map((bucketKey) => {
    const bucket = totalsByMonth.get(bucketKey);
    return {
      bucketKey,
      label: formatMonthKeyLabel(bucketKey, spansMultipleYears),
      durationSeconds: bucket?.durationSeconds ?? 0,
      calls: bucket?.calls ?? 0,
      messages: bucket?.messages ?? 0,
      userMessages: bucket?.userMessages ?? 0,
      aiMessages: bucket?.aiMessages ?? 0,
    };
  });
}

/**
 * Builds an exact 24-bucket hourly activity series (`0..23`) for peak-hour visualization.
 */
export function build24HourActivitySeries(
  rows: readonly HourlyActivityInput[]
): HourlyActivityPoint[] {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: formatHourRangeLabel(hour),
    shortLabel: formatHourShortLabel(hour),
    durationSeconds: 0,
    calls: 0,
    messages: 0,
  }));

  for (const row of rows) {
    const h = Math.floor(Number(row.hour));
    if (!Number.isFinite(h) || h < 0 || h > 23) continue;
    buckets[h].durationSeconds += Math.max(0, Math.round(Number(row.durationSeconds) || 0));
    buckets[h].calls += Math.max(0, Math.round(Number(row.calls) || 0));
    buckets[h].messages += Math.max(0, Math.round(Number(row.messages) || 0));
  }

  return buckets;
}

export function findPeakActivityHour(
  hourly: readonly HourlyActivityPoint[],
  metric: 'duration' | 'messages' = 'duration'
): HourlyActivityPoint | null {
  let peak: HourlyActivityPoint | null = null;
  for (const point of hourly) {
    const val = metric === 'duration' ? point.durationSeconds : point.messages;
    if (val <= 0) continue;
    const peakVal = peak ? (metric === 'duration' ? peak.durationSeconds : peak.messages) : 0;
    if (!peak || val > peakVal) {
      peak = point;
    }
  }
  return peak;
}

/**
 * Sorts per-persona stats by most active (talk time descending, then messages, then call count).
 */
export function sortPersonaBreakdown(
  items: readonly PersonaStatBreakdown[]
): PersonaStatBreakdown[] {
  return [...items].sort((a, b) => {
    if (b.totalDurationSeconds !== a.totalDurationSeconds) {
      return b.totalDurationSeconds - a.totalDurationSeconds;
    }
    if (b.messageCount !== a.messageCount) {
      return b.messageCount - a.messageCount;
    }
    if (b.callCount !== a.callCount) {
      return b.callCount - a.callCount;
    }
    return a.name.localeCompare(b.name);
  });
}

function isDateKeyWithinTimeframe(
  dateKey: string,
  timeframe: StatsTimeframe,
  anchorDateKey: string
): boolean {
  if (timeframe === 'all') return true;
  if (!DATE_KEY_PATTERN.test(dateKey) || !DATE_KEY_PATTERN.test(anchorDateKey)) return false;
  if (timeframe === 'today') return dateKey === anchorDateKey;
  const anchorDate = parseDateKeyAsUtcDate(anchorDateKey);
  const targetDate = parseDateKeyAsUtcDate(dateKey);
  if (!anchorDate || !targetDate) return false;
  const diffDays = Math.floor((anchorDate.getTime() - targetDate.getTime()) / 86_400_000);
  if (timeframe === '7d') return diffDays >= 0 && diffDays < 7;
  if (timeframe === '30d') return diffDays >= 0 && diffDays < 30;
  return true;
}

/**
 * Client-side fallback stats aggregator when Postgres is disabled (local-only mode).
 * Computes totals, timeframes, daily/weekly/monthly rollups, 24h peak hours, streak,
 * You/AI & voice/typed splits, and per-persona breakdown from saved captions & call summaries.
 */
export function computeClientFallbackStats(
  personas: readonly Persona[],
  memoryStore: LocalMemoryStoreState,
  now: Date = new Date(),
  options: { timeframe?: StatsTimeframe; timeZone?: string } = {}
): UserStatsResponse {
  const timeframe = normalizeStatsTimeframe(options.timeframe);
  const timeZone = options.timeZone?.trim() || 'UTC';
  const anchorDateKey = toTimeZoneDateKey(now, timeZone) || toUtcDateKey(now);

  let totalDurationSeconds = 0;
  let totalCalls = 0;
  let longestCallSeconds = 0;
  let userMessages = 0;
  let aiMessages = 0;
  let voiceMessages = 0;
  let typedMessages = 0;
  let imagesSent = 0;
  let liveCalls = 0;
  let duplexCalls = 0;
  let liveDurationSeconds = 0;
  let duplexDurationSeconds = 0;

  const activeDateKeys = new Set<string>();
  const dailyRows: DailyActivityInput[] = [];
  const rollupRows: RollupActivityInput[] = [];
  const hourlyRows: HourlyActivityInput[] = [];
  const breakdown: PersonaStatBreakdown[] = [];
  const recentSessions: RecentCallSession[] = [];

  for (const persona of personas) {
    // Strictly count only real user/model messages (never system/divider rows)
    const spoken = persona.captions.filter(
      (entry) =>
        !isDividerEntry(entry) &&
        (entry.speaker === 'user' || entry.speaker === 'model') &&
        (entry.text.trim().length > 0 || Boolean(entry.imageThumbnail))
    );
    const summaries = memoryStore.byPersona[persona.id]?.summaries ?? [];

    let personaDuration = 0;
    let personaCalls = 0;
    let personaUserMessages = 0;
    let personaAiMessages = 0;
    let personaImagesSent = 0;

    for (const summary of summaries) {
      const dur = Math.max(0, Math.round(summary.durationSeconds || 0));
      const ms = Date.parse(summary.createdAt);
      const key = Number.isFinite(ms) ? toTimeZoneDateKey(ms, timeZone) : '';
      if (key) {
        activeDateKeys.add(key);
        dailyRows.push({ dateKey: key, durationSeconds: dur, calls: 1 });
        rollupRows.push({ bucketKey: key, durationSeconds: dur, calls: 1 });
      }

      if (key && !isDateKeyWithinTimeframe(key, timeframe, anchorDateKey)) {
        continue;
      }

      personaDuration += dur;
      personaCalls += 1;
      totalDurationSeconds += dur;
      totalCalls += 1;
      if (dur > longestCallSeconds) {
        longestCallSeconds = dur;
      }
      if (summary.mode === 'duplex') {
        duplexCalls += 1;
        duplexDurationSeconds += dur;
      } else {
        liveCalls += 1;
        liveDurationSeconds += dur;
      }
      if (Number.isFinite(ms)) {
        hourlyRows.push({
          hour: getHourInTimeZone(ms, timeZone),
          durationSeconds: dur,
          calls: 1,
        });
        const startedIso =
          summary.startedAt && Number.isFinite(Date.parse(summary.startedAt))
            ? new Date(Date.parse(summary.startedAt)).toISOString()
            : new Date(Math.max(0, ms - dur * 1000)).toISOString();
        const endedIso = new Date(
          Math.max(Date.parse(startedIso), Date.parse(startedIso) + dur * 1000)
        ).toISOString();
        recentSessions.push({
          id: summary.id,
          personaId: persona.id,
          personaName: persona.name,
          avatarColor: persona.avatarColor,
          avatarIcon: persona.avatarIcon ?? null,
          avatarImageUrl: persona.avatarImageUrl ?? null,
          engine: summary.mode === 'duplex' ? 'duplex1' : 'live1',
          model: summary.mode === 'duplex' ? 'gemini-live-duplex-1' : 'gemini-live-1',
          deviceType: 'desktop',
          startedAt: startedIso,
          endedAt: endedIso,
          durationSeconds: dur,
          isActive: false,
        });
      }
    }

    for (const cap of spoken) {
      const ts = resolveCaptionTimestamp(cap);
      const key = toTimeZoneDateKey(ts, timeZone);
      const isUser = cap.speaker === 'user';
      if (key) {
        activeDateKeys.add(key);
        dailyRows.push({
          dateKey: key,
          messages: 1,
          userMessages: isUser ? 1 : 0,
          aiMessages: isUser ? 0 : 1,
        });
        rollupRows.push({
          bucketKey: key,
          messages: 1,
          userMessages: isUser ? 1 : 0,
          aiMessages: isUser ? 0 : 1,
        });
      }

      if (key && !isDateKeyWithinTimeframe(key, timeframe, anchorDateKey)) {
        continue;
      }

      if (isUser) {
        userMessages += 1;
        personaUserMessages += 1;
        if (cap.inputMode === 'text') {
          typedMessages += 1;
        } else if (cap.inputMode === 'voice') {
          voiceMessages += 1;
        }
        if (cap.imageThumbnail) {
          imagesSent += 1;
          personaImagesSent += 1;
        }
      } else {
        aiMessages += 1;
        personaAiMessages += 1;
      }

      hourlyRows.push({
        hour: getHourInTimeZone(ts, timeZone),
        messages: 1,
      });
    }

    breakdown.push({
      personaId: persona.id,
      name: persona.name,
      avatarColor: persona.avatarColor,
      avatarIcon: persona.avatarIcon ?? null,
      avatarImageUrl: persona.avatarImageUrl ?? null,
      mode: persona.mode,
      totalDurationSeconds: personaDuration,
      callCount: personaCalls,
      messageCount: personaUserMessages + personaAiMessages,
      userMessages: personaUserMessages,
      aiMessages: personaAiMessages,
      imagesSent: personaImagesSent,
      sharePct: 0,
    });
  }

  const totalMessages = userMessages + aiMessages;
  const averageCallSeconds = totalCalls > 0 ? Math.round(totalDurationSeconds / totalCalls) : 0;

  const shareDenominator = totalDurationSeconds > 0 ? totalDurationSeconds : totalMessages;
  const enrichedBreakdown = sortPersonaBreakdown(
    breakdown.map((item) => ({
      ...item,
      sharePct: computePercentageShare(
        totalDurationSeconds > 0 ? item.totalDurationSeconds : item.messageCount,
        shareDenominator
      ),
    }))
  );

  const modelBreakdown: ModelStatBreakdown[] = [];
  if (liveCalls > 0 || liveDurationSeconds > 0) {
    modelBreakdown.push({
      model: 'gemini-live-1',
      displayName: formatModelDisplayName('gemini-live-1', 'live1'),
      engine: 'live1',
      calls: liveCalls,
      durationSeconds: liveDurationSeconds,
      sharePct: computePercentageShare(
        totalDurationSeconds > 0 ? liveDurationSeconds : liveCalls,
        totalDurationSeconds > 0 ? totalDurationSeconds : totalCalls
      ),
    });
  }
  if (duplexCalls > 0 || duplexDurationSeconds > 0) {
    modelBreakdown.push({
      model: 'gemini-live-duplex-1',
      displayName: formatModelDisplayName('gemini-live-duplex-1', 'duplex1'),
      engine: 'duplex1',
      calls: duplexCalls,
      durationSeconds: duplexDurationSeconds,
      sharePct: computePercentageShare(
        totalDurationSeconds > 0 ? duplexDurationSeconds : duplexCalls,
        totalDurationSeconds > 0 ? totalDurationSeconds : totalCalls
      ),
    });
  }

  const localDeviceType = normalizeDeviceType('desktop');
  const deviceBreakdown: DeviceStatBreakdown[] =
    totalCalls > 0
      ? [
          {
            deviceType: localDeviceType,
            label: formatDeviceTypeLabel(localDeviceType),
            calls: totalCalls,
            durationSeconds: totalDurationSeconds,
            sharePct: 100,
          },
        ]
      : [];

  const dailyDays = timeframe === '7d' ? 7 : timeframe === '30d' ? 30 : 14;

  const anchorDate = parseDateKeyAsUtcDate(anchorDateKey);
  let earliestMs: number | null = null;
  for (const key of activeDateKeys) {
    const parsed = parseDateKeyAsUtcDate(key);
    if (parsed && (earliestMs === null || parsed.getTime() < earliestMs)) {
      earliestMs = parsed.getTime();
    }
  }
  const observedSpanDays =
    anchorDate && earliestMs !== null
      ? Math.max(1, Math.floor((anchorDate.getTime() - earliestMs) / 86_400_000) + 1)
      : 1;

  const liveShareRatio =
    totalDurationSeconds > 0
      ? liveDurationSeconds / totalDurationSeconds
      : totalCalls > 0
        ? liveCalls / totalCalls
        : 1;
  const flashLiteUsage: FlashLiteUsageStats = {
    model: PAID_TIER_REFERENCE_RATES.flashLite.model,
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  const costEstimate = estimatePaidApiCost({
    timeframe,
    observedSpanDays,
    flashLiteInputTokens: 0,
    flashLiteOutputTokens: 0,
    live1DurationSeconds: liveDurationSeconds,
    live1VisionDurationSeconds: 0,
    live1UserTurns: Math.round(userMessages * liveShareRatio),
    live1AiTurns: Math.round(aiMessages * liveShareRatio),
    live1ImagesSent: Math.round(imagesSent * liveShareRatio),
    duplex1AudioOnlySeconds: duplexDurationSeconds,
    duplex1VisionSeconds: 0,
  });

  recentSessions.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

  return {
    source: 'local',
    timeframe,
    timeZone,
    totalDurationSeconds,
    averageCallSeconds,
    totalCalls,
    longestCallSeconds,
    activeStreakDays: computeConsecutiveDayStreak(activeDateKeys, now, anchorDateKey),
    totalMessages,
    messageBreakdown: {
      total: totalMessages,
      userMessages,
      aiMessages,
      voiceMessages,
      typedMessages,
      imagesSent,
    },
    modeBreakdown: {
      liveCalls,
      duplexCalls,
      liveDurationSeconds,
      duplexDurationSeconds,
    },
    modelBreakdown,
    deviceBreakdown,
    visionStats: {
      imagesSent,
      screenWatchCalls: 0,
      cameraCalls: 0,
      totalReconnects: 0,
    },
    flashLiteUsage,
    costEstimate,
    dailyActivity: buildDailyActivitySeries(dailyRows, dailyDays, now, anchorDateKey),
    weeklyActivity: buildWeeklyRollupSeries(rollupRows, 12, now, anchorDateKey),
    monthlyActivity: buildMonthlyRollupSeries(rollupRows, 12, now, anchorDateKey),
    hourlyActivity: build24HourActivitySeries(hourlyRows),
    personaBreakdown: enrichedBreakdown,
    recentSessions: recentSessions.slice(0, 10),
  };
}

/**
 * Formats a call session's start/end timestamps in the given IANA timezone.
 * - Same local day: `"Dec 21, 9:42 PM → 9:50 PM"`
 * - Cross-day:      `"Dec 21, 9:42 PM → Dec 22, 8:02 AM"`
 * - Still open:     `"Dec 22, 8:05 AM → Active"`
 */
export function formatCallTimeRange(
  startedAt: string,
  endedAt: string | null | undefined,
  timeZone?: string
): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return '—';

  const safeTz = (() => {
    if (!timeZone || !timeZone.trim()) return 'UTC';
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() }).format(new Date(startMs));
      return timeZone.trim();
    } catch {
      return 'UTC';
    }
  })();

  const dateTimeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const timeOnlyFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hour: 'numeric',
    minute: '2-digit',
  });

  const startLabel = dateTimeFmt.format(new Date(startMs));
  if (!endedAt) {
    return `${startLabel} → Active`;
  }

  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(endMs) || endMs < startMs) {
    return startLabel;
  }

  const sameLocalDay =
    toTimeZoneDateKey(startMs, safeTz) === toTimeZoneDateKey(endMs, safeTz);
  const endLabel = sameLocalDay
    ? timeOnlyFmt.format(new Date(endMs))
    : dateTimeFmt.format(new Date(endMs));

  return `${startLabel} → ${endLabel}`;
}

export interface ActivePersonaStatsSnapshot {
  personaId: string;
  name: string;
  voiceName: string;
  mode: PersonaMode;
  avatarColor: string;
  totalDurationSeconds: number;
  averageCallSeconds: number;
  callCount: number;
  messageCount: number;
  userMessages: number;
  aiMessages: number;
  userMessagePct: number;
  aiMessagePct: number;
  imagesSent: number;
  sharePct: number;
  rank: number | null;
  totalRankedPersonas: number;
}

/**
 * Formats the compact header Stats shortcut label next to Customize:
 * shows talk time (e.g. "10h 4m", "45s") when > 0, or "Stats" otherwise.
 */
export function formatHeaderPersonaStatsLabel(
  durationSeconds: number | null | undefined
): string {
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 'Stats';
  }
  return formatTalkDuration(durationSeconds);
}

/**
 * Extracts a focused per-persona stats snapshot (including rank & You/AI split)
 * from a `UserStatsResponse`, safely zero-filling if the persona has no activity yet
 * in the selected timeframe.
 */
export function extractActivePersonaStats(
  stats: UserStatsResponse | null,
  persona: Pick<Persona, 'id' | 'name' | 'voiceName' | 'mode' | 'avatarColor'>
): ActivePersonaStatsSnapshot {
  const breakdown = stats?.personaBreakdown ?? [];
  const activeRows = breakdown.filter(
    (item) => item.totalDurationSeconds > 0 || item.callCount > 0 || item.messageCount > 0
  );
  const match = breakdown.find((item) => item.personaId === persona.id) ?? null;

  const totalDurationSeconds = match?.totalDurationSeconds ?? 0;
  const callCount = match?.callCount ?? 0;
  const userMessages = match?.userMessages ?? 0;
  const aiMessages = match?.aiMessages ?? 0;
  const messageCount = match?.messageCount ?? userMessages + aiMessages;
  const imagesSent = match?.imagesSent ?? 0;
  const sharePct = match?.sharePct ?? 0;
  const averageCallSeconds = callCount > 0 ? Math.round(totalDurationSeconds / callCount) : 0;

  const userMessagePct =
    messageCount > 0 ? computePercentageShare(userMessages, messageCount) : 50;
  const aiMessagePct = messageCount > 0 ? 100 - userMessagePct : 50;

  const rankIndex = activeRows.findIndex((item) => item.personaId === persona.id);
  const rank = rankIndex >= 0 ? rankIndex + 1 : null;

  return {
    personaId: persona.id,
    name: persona.name,
    voiceName: persona.voiceName,
    mode: persona.mode,
    avatarColor: persona.avatarColor,
    totalDurationSeconds,
    averageCallSeconds,
    callCount,
    messageCount,
    userMessages,
    aiMessages,
    userMessagePct,
    aiMessagePct,
    imagesSent,
    sharePct,
    rank,
    totalRankedPersonas: activeRows.length,
  };
}

/**
 * Builds a persona-scoped cache key for `PersonaStatsModal` so switching personas
 * never briefly displays or overwrites another persona's cached timeframe response.
 */
export function buildPersonaStatsCacheKey(personaId: string, timeframe: StatsTimeframe): string {
  return `${personaId}:${timeframe}`;
}

/**
 * Returns true only when an async `PersonaStatsModal` fetch belongs to the latest
 * active request and has not been aborted.
 */
export function shouldCommitPersonaStatsResponse(input: {
  expectedSeq: number;
  currentSeq: number;
  aborted: boolean;
}): boolean {
  return !input.aborted && input.expectedSeq === input.currentSeq;
}
