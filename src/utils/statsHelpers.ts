import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import type { LocalMemoryStoreState } from './memoryStorage.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import type { Persona, PersonaMode } from './personaStorage.ts';

export interface DailyActivityInput {
  dateKey: string; // YYYY-MM-DD (UTC)
  durationSeconds?: number;
  calls?: number;
  messages?: number;
}

export interface DailyActivityPoint {
  dateKey: string;
  label: string;
  durationSeconds: number;
  calls: number;
  messages: number;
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
}

export interface UserStatsResponse {
  source: 'postgres' | 'local';
  totalDurationSeconds: number;
  totalCalls: number;
  longestCallSeconds: number;
  activeStreakDays: number;
  totalMessages: number;
  modeBreakdown: {
    liveCalls: number;
    duplexCalls: number;
    liveDurationSeconds: number;
    duplexDurationSeconds: number;
  };
  dailyActivity: DailyActivityPoint[];
  personaBreakdown: PersonaStatBreakdown[];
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

function addUtcDays(date: Date, deltaDays: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + deltaDays));
}

function formatDateKeyShortLabel(dateKey: string): string {
  if (!DATE_KEY_PATTERN.test(dateKey)) return dateKey;
  const monthIdx = Number(dateKey.slice(5, 7)) - 1;
  const dayNum = Number(dateKey.slice(8, 10));
  const month = MONTH_SHORT_NAMES[monthIdx] ?? '';
  return `${month} ${dayNum}`;
}

/**
 * Computes consecutive active days ending today (or yesterday if no activity yet today),
 * using UTC YYYY-MM-DD date keys so client & server calculations match deterministically.
 */
export function computeConsecutiveDayStreak(
  activityDateKeys: Iterable<string>,
  now: Date = new Date()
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

  const todayDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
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
 * Builds an exact 14-day UTC activity series [now - 13d .. now], zero-filling quiet days
 * and merging multiple rows per day cleanly.
 */
export function build14DayActivitySeries(
  rows: readonly DailyActivityInput[],
  now: Date = new Date()
): DailyActivityPoint[] {
  const totalsByDay = new Map<string, { durationSeconds: number; calls: number; messages: number }>();

  for (const row of rows) {
    const key = typeof row.dateKey === 'string' ? row.dateKey.trim() : '';
    if (!DATE_KEY_PATTERN.test(key)) continue;
    const prev = totalsByDay.get(key) ?? { durationSeconds: 0, calls: 0, messages: 0 };
    prev.durationSeconds += Math.max(0, Math.round(Number(row.durationSeconds) || 0));
    prev.calls += Math.max(0, Math.round(Number(row.calls) || 0));
    prev.messages += Math.max(0, Math.round(Number(row.messages) || 0));
    totalsByDay.set(key, prev);
  }

  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const series: DailyActivityPoint[] = [];

  for (let offset = -13; offset <= 0; offset += 1) {
    const dayDate = addUtcDays(todayUtc, offset);
    const dateKey = toUtcDateKey(dayDate);
    const bucket = totalsByDay.get(dateKey);
    series.push({
      dateKey,
      label: formatDateKeyShortLabel(dateKey),
      durationSeconds: bucket?.durationSeconds ?? 0,
      calls: bucket?.calls ?? 0,
      messages: bucket?.messages ?? 0,
    });
  }

  return series;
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

/**
 * Client-side fallback stats aggregator when Postgres is disabled (local-only mode).
 * Computes totals, 14-day chart, streak, and per-persona breakdown from saved captions & call summaries.
 */
export function computeClientFallbackStats(
  personas: readonly Persona[],
  memoryStore: LocalMemoryStoreState,
  now: Date = new Date()
): UserStatsResponse {
  let totalDurationSeconds = 0;
  let totalCalls = 0;
  let longestCallSeconds = 0;
  let totalMessages = 0;
  let liveCalls = 0;
  let duplexCalls = 0;
  let liveDurationSeconds = 0;
  let duplexDurationSeconds = 0;

  const activeDateKeys = new Set<string>();
  const dailyRows: DailyActivityInput[] = [];
  const breakdown: PersonaStatBreakdown[] = [];

  for (const persona of personas) {
    const spoken = persona.captions.filter(
      (entry) =>
        !isDividerEntry(entry) &&
        (entry.speaker === 'user' || entry.speaker === 'model') &&
        (entry.text.trim().length > 0 || Boolean(entry.imageThumbnail))
    );
    const summaries = memoryStore.byPersona[persona.id]?.summaries ?? [];

    let personaDuration = 0;
    let personaCalls = 0;

    for (const summary of summaries) {
      const dur = Math.max(0, Math.round(summary.durationSeconds || 0));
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

      const ms = Date.parse(summary.createdAt);
      if (Number.isFinite(ms)) {
        const key = toUtcDateKey(ms);
        if (key) {
          activeDateKeys.add(key);
          dailyRows.push({ dateKey: key, durationSeconds: dur, calls: 1 });
        }
      }
    }

    for (const cap of spoken) {
      totalMessages += 1;
      const ts = resolveCaptionTimestamp(cap);
      const key = toUtcDateKey(ts);
      if (key) {
        activeDateKeys.add(key);
        dailyRows.push({ dateKey: key, messages: 1 });
      }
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
      messageCount: spoken.length,
    });
  }

  return {
    source: 'local',
    totalDurationSeconds,
    totalCalls,
    longestCallSeconds,
    activeStreakDays: computeConsecutiveDayStreak(activeDateKeys, now),
    totalMessages,
    modeBreakdown: {
      liveCalls,
      duplexCalls,
      liveDurationSeconds,
      duplexDurationSeconds,
    },
    dailyActivity: build14DayActivitySeries(dailyRows, now),
    personaBreakdown: sortPersonaBreakdown(breakdown),
  };
}
