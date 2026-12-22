import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendCallMemoryDivider,
  appendCaptionDelta,
  appendUserImageCaption,
  appendUserTextCaption,
} from './captions.ts';
import type { LocalMemoryStoreState } from './memoryStorage.ts';
import { createStarterPersonas } from './personaStorage.ts';
import {
  build24HourActivitySeries,
  buildDailyActivitySeries,
  buildMonthlyRollupSeries,
  buildWeeklyRollupSeries,
  computeClientFallbackStats,
  computePercentageShare,
  findPeakActivityHour,
  formatByteSize,
  formatCallTimeRange,
  formatRelativeTimestamp,
  isHeartbeatActive,
  normalizeStatsTimeframe,
  toTimeZoneDateKey,
} from './statsHelpers.ts';
import {
  detectClientDeviceType,
  formatDeviceTypeLabel,
  formatModelDisplayName,
  latchVisionUsageFlags,
  MAX_TELEMETRY_COUNTER,
  nextUsageAction,
  normalizeDeviceType,
  normalizeUsageEngine,
  normalizeUsageModel,
  sanitizeUsageTelemetryCounters,
} from './usageTracking.ts';

test('usage telemetry payload sanitization clamps counters, preserves booleans, and validates model IDs', () => {
  const clean = sanitizeUsageTelemetryCounters({
    userTurns: 14.9,
    aiTurns: -5,
    imagesSent: MAX_TELEMETRY_COUNTER + 500,
    screenWatchUsed: true,
    cameraUsed: 'yes',
    reconnectCount: Number.NaN,
    model: '  gemini-live-1  ',
  });

  assert.deepEqual(clean, {
    userTurns: 14,
    aiTurns: 0,
    imagesSent: MAX_TELEMETRY_COUNTER,
    screenWatchUsed: true,
    cameraUsed: false,
    reconnectCount: 0,
    model: 'gemini-live-1',
  });

  // Malformed model ID is rejected gracefully
  const badModel = sanitizeUsageTelemetryCounters({ model: 'bad model; DROP TABLE;' }, 'live1');
  assert.equal(badModel.model, null);

  // Engine & model normalization
  assert.equal(normalizeUsageEngine('duplex1', 'live'), 'duplex1');
  assert.equal(normalizeUsageEngine(undefined, 'duplex'), 'duplex1');
  assert.equal(normalizeUsageEngine(undefined, 'live'), 'live1');
  assert.equal(normalizeUsageModel('', 'duplex1'), 'gemini-live-duplex-1');
  assert.equal(normalizeUsageModel('', 'live1'), null);
  assert.equal(normalizeUsageModel('gemini-4-live', 'live1'), 'gemini-4-live');

  // Display formatting
  assert.equal(formatModelDisplayName('gemini-live-1', 'live1'), 'gemini-live-1');
  assert.equal(formatModelDisplayName(null, 'live1'), 'Live 1 (Legacy)');
  assert.equal(formatModelDisplayName(null, 'duplex1'), 'gemini-live-duplex-1');
});

test('device type detection & formatting distinguishes PWA, Mobile, and Desktop accurately', () => {
  assert.equal(
    detectClientDeviceType({
      displayModeStandalone: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-S938U)',
      viewportWidth: 412,
    }),
    'pwa'
  );
  assert.equal(
    detectClientDeviceType({
      navigatorStandalone: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)',
      viewportWidth: 390,
    }),
    'pwa'
  );
  assert.equal(
    detectClientDeviceType({
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Mobile)',
      viewportWidth: 412,
      coarsePointer: true,
    }),
    'mobile'
  );
  assert.equal(
    detectClientDeviceType({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      viewportWidth: 1440,
      coarsePointer: false,
      maxTouchPoints: 0,
    }),
    'desktop'
  );

  assert.equal(normalizeDeviceType('PWA'), 'pwa');
  assert.equal(normalizeDeviceType('Mobile'), 'mobile');
  assert.equal(normalizeDeviceType('unknown'), 'desktop');
  assert.equal(formatDeviceTypeLabel('pwa'), 'PWA');
  assert.equal(formatDeviceTypeLabel('mobile'), 'Mobile');
  assert.equal(formatDeviceTypeLabel('desktop'), 'Desktop');
});

test('buildDailyActivitySeries, buildWeeklyRollupSeries, and buildMonthlyRollupSeries zero-fill and split You/AI counts', () => {
  const now = new Date('2026-12-17T18:00:00.000Z');
  assert.equal(normalizeStatsTimeframe('7D'), '7d');
  assert.equal(normalizeStatsTimeframe('today'), 'today');
  assert.equal(normalizeStatsTimeframe('30d'), '30d');
  assert.equal(normalizeStatsTimeframe('invalid'), 'all');

  const daily7 = buildDailyActivitySeries(
    [
      { dateKey: '2026-12-17', durationSeconds: 300, calls: 2 },
      { dateKey: '2026-12-17', userMessages: 11, aiMessages: 13 },
    ],
    7,
    now,
    '2026-12-17'
  );
  assert.equal(daily7.length, 7);
  assert.equal(daily7[0].dateKey, '2026-12-11');
  assert.equal(daily7[6].dateKey, '2026-12-17');
  assert.equal(daily7[6].messages, 24);
  assert.equal(daily7[6].userMessages, 11);
  assert.equal(daily7[6].aiMessages, 13);

  // Weekly rollup groups Wednesday 2026-12-16 and Thursday 2026-12-17 into Monday 2026-12-14 week
  const weekly = buildWeeklyRollupSeries(
    [
      { bucketKey: '2026-12-16', durationSeconds: 180, calls: 1 },
      { bucketKey: '2026-12-17', durationSeconds: 240, calls: 1, userMessages: 5, aiMessages: 6 },
    ],
    4,
    now,
    '2026-12-17'
  );
  assert.equal(weekly.length, 4);
  assert.equal(weekly[3].bucketKey, '2026-12-14');
  assert.equal(weekly[3].durationSeconds, 420);
  assert.equal(weekly[3].calls, 2);
  assert.equal(weekly[3].messages, 11);
  assert.equal(weekly[2].durationSeconds, 0);

  // Monthly rollup produces 12 zero-filled months spanning across year boundary with year suffix
  const monthly = buildMonthlyRollupSeries(
    [
      { bucketKey: '2026-12', durationSeconds: 600, calls: 3, userMessages: 20, aiMessages: 25 },
      { bucketKey: '2026-01', durationSeconds: 120, calls: 1 },
    ],
    12,
    now,
    '2026-12-17'
  );
  assert.equal(monthly.length, 12);
  assert.equal(monthly[0].bucketKey, '2026-01');
  assert.equal(monthly[0].durationSeconds, 120);
  assert.equal(monthly[11].bucketKey, '2026-12');
  assert.equal(monthly[11].messages, 45);
});

test('build24HourActivitySeries and findPeakActivityHour produce 24 local hour buckets and detect peak', () => {
  const hourly = build24HourActivitySeries([
    { hour: 9, durationSeconds: 300, calls: 1 },
    { hour: 22, durationSeconds: 1800, calls: 2 },
    { hour: 22, messages: 64 },
    { hour: 25, durationSeconds: 9999 }, // invalid hour ignored
    { hour: -1, durationSeconds: 9999 }, // invalid hour ignored
  ]);

  assert.equal(hourly.length, 24);
  assert.equal(hourly[0].shortLabel, '12a');
  assert.equal(hourly[12].shortLabel, '12p');
  assert.equal(hourly[22].shortLabel, '10p');
  assert.equal(hourly[22].label, '10 PM – 11 PM');
  assert.equal(hourly[22].durationSeconds, 1800);
  assert.equal(hourly[22].calls, 2);
  assert.equal(hourly[22].messages, 64);

  const peakDuration = findPeakActivityHour(hourly, 'duration');
  assert.equal(peakDuration?.hour, 22);

  const emptyHourly = build24HourActivitySeries([]);
  assert.equal(findPeakActivityHour(emptyHourly, 'duration'), null);
});

test('computeClientFallbackStats separates You vs AI, Voice vs Typed, Images, excludes system dividers, and honors timeframes', () => {
  const now = new Date('2026-12-17T20:00:00.000Z');
  const personas = createStarterPersonas();
  const todayTs = Date.parse('2026-12-17T18:30:00.000Z');
  const oldTs = Date.parse('2026-11-20T14:00:00.000Z');

  // Build captions using the real caption helpers so inputMode & system dividers are exercised
  let caps = appendCaptionDelta([], 'user', 'Hey there from voice', true, todayTs);
  caps = appendCaptionDelta(caps, 'model', 'Yo what is going on?', true, todayTs + 5_000);
  caps = appendUserTextCaption(caps, 'Typed follow-up note', todayTs + 10_000);
  caps = appendUserImageCaption(caps, 'data:image/jpeg;base64,ABC', 'Snapped screen', todayTs + 15_000);
  caps = appendCallMemoryDivider(caps, todayTs + 20_000); // system divider must NEVER count in You/AI
  caps = appendCaptionDelta(caps, 'user', 'Old November line', true, oldTs);
  personas[0].captions = caps;

  const memoryStore: LocalMemoryStoreState = {
    global: { content: '', updatedAt: null },
    byPersona: {
      [personas[0].id]: {
        memory: {
          personaId: personas[0].id,
          content: '',
          memoryEnabled: true,
          autoUpdate: true,
          useGlobalMemory: true,
          injectRecaps: false,
          updatedAt: null,
        },
        summaries: [
          {
            id: 'sum-today',
            personaId: personas[0].id,
            mode: 'live',
            summary: 'Today chat',
            durationSeconds: 600,
            messageCount: 4,
            createdAt: '2026-12-17T18:45:00.000Z',
          },
          {
            id: 'sum-old',
            personaId: personas[0].id,
            mode: 'live',
            summary: 'Old November chat',
            durationSeconds: 1200,
            messageCount: 6,
            createdAt: '2026-11-20T14:30:00.000Z',
          },
        ],
      },
    },
  };

  // All-time view counts all 5 spoken/typed/image turns (excluding the 1 system divider!)
  const allStats = computeClientFallbackStats(personas, memoryStore, now, {
    timeframe: 'all',
    timeZone: 'UTC',
  });
  assert.equal(allStats.totalCalls, 2);
  assert.equal(allStats.totalDurationSeconds, 1800);
  assert.equal(allStats.averageCallSeconds, 900);
  assert.equal(allStats.totalMessages, 5);
  assert.equal(allStats.messageBreakdown.userMessages, 4);
  assert.equal(allStats.messageBreakdown.aiMessages, 1);
  assert.equal(allStats.messageBreakdown.voiceMessages, 2);
  assert.equal(allStats.messageBreakdown.typedMessages, 1);
  assert.equal(allStats.messageBreakdown.imagesSent, 1);
  assert.equal(allStats.deviceBreakdown.length, 1);
  assert.equal(allStats.deviceBreakdown[0].deviceType, 'desktop');
  assert.equal(allStats.personaBreakdown[0].sharePct, 100);
  assert.equal(allStats.personaBreakdown[0].userMessages, 4);
  assert.equal(allStats.personaBreakdown[0].aiMessages, 1);

  // Today timeframe filters out the November summary & message cleanly
  const todayStats = computeClientFallbackStats(personas, memoryStore, now, {
    timeframe: 'today',
    timeZone: 'UTC',
  });
  assert.equal(todayStats.timeframe, 'today');
  assert.equal(todayStats.totalCalls, 1);
  assert.equal(todayStats.totalDurationSeconds, 600);
  assert.equal(todayStats.totalMessages, 4);
  assert.equal(todayStats.messageBreakdown.userMessages, 3);
  assert.equal(todayStats.messageBreakdown.aiMessages, 1);
  assert.equal(todayStats.hourlyActivity[18].durationSeconds, 600);
  assert.equal(todayStats.hourlyActivity[18].messages, 4);
});

test('admin telemetry formatting helpers handle byte sizes, relative recency, shares, timezone keys, and <60s heartbeats', () => {
  assert.equal(formatByteSize(0), '0 B');
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(1536), '1.50 KB');
  assert.equal(formatByteSize(18.4 * 1024 * 1024), '18.4 MB');
  assert.equal(formatByteSize(2.5 * 1024 * 1024 * 1024), '2.50 GB');

  assert.equal(computePercentageShare(3, 4), 75);
  assert.equal(computePercentageShare(0, 10), 0);
  assert.equal(computePercentageShare(5, 0), 0);

  const nowMs = Date.parse('2026-12-17T18:00:00.000Z');
  assert.equal(formatRelativeTimestamp(null, nowMs), '—');
  assert.equal(formatRelativeTimestamp('2026-12-17T17:59:30.000Z', nowMs), 'Just now');
  assert.equal(formatRelativeTimestamp('2026-12-17T17:48:00.000Z', nowMs), '12m ago');
  assert.equal(formatRelativeTimestamp('2026-12-17T15:00:00.000Z', nowMs), '3h ago');

  // < 60s heartbeat is active; >= 61s is inactive
  assert.equal(isHeartbeatActive('2026-12-17T17:59:20.000Z', nowMs, 60_000), true);
  assert.equal(isHeartbeatActive('2026-12-17T17:58:50.000Z', nowMs, 60_000), false);
  assert.equal(isHeartbeatActive(null, nowMs, 60_000), false);

  // Local timezone date key handles UTC offset rollover cleanly
  assert.equal(toTimeZoneDateKey(Date.parse('2026-12-18T02:00:00.000Z'), 'America/New_York'), '2026-12-17');
  assert.equal(toTimeZoneDateKey(Date.parse('2026-12-18T02:00:00.000Z'), 'UTC'), '2026-12-18');
});

test('latchVisionUsageFlags latches mid-call Watch/Camera usage monotonically and preserves across stop/rollover', () => {
  // Call starts with no vision active
  let state = { screenWatchUsed: false, cameraUsed: false };
  const idleCheck = latchVisionUsageFlags(state, {
    isWatchingScreen: false,
    isWatchingCamera: false,
  });
  assert.deepEqual(idleCheck, {
    screenWatchUsed: false,
    cameraUsed: false,
    newlyLatched: false,
  });

  // User enables Watch Screen mid-call -> latches & signals immediate flush
  const watchOn = latchVisionUsageFlags(state, {
    isWatchingScreen: true,
    isWatchingCamera: false,
  });
  assert.deepEqual(watchOn, {
    screenWatchUsed: true,
    cameraUsed: false,
    newlyLatched: true,
  });
  state = { screenWatchUsed: watchOn.screenWatchUsed, cameraUsed: watchOn.cameraUsed };

  // Subsequent renders while still watching do not re-trigger immediate flush
  const stillWatching = latchVisionUsageFlags(state, {
    isWatchingScreen: true,
    isWatchingCamera: false,
  });
  assert.equal(stillWatching.newlyLatched, false);
  assert.equal(stillWatching.screenWatchUsed, true);

  // User stops Watch Screen -> screenWatchUsed remains latched true for next 20s heartbeat & /end
  const watchOff = latchVisionUsageFlags(state, {
    isWatchingScreen: false,
    isWatchingCamera: false,
  });
  assert.deepEqual(watchOff, {
    screenWatchUsed: true,
    cameraUsed: false,
    newlyLatched: false,
  });

  // User later enables Camera in the same call -> latches cameraUsed too & signals immediate flush
  const camOn = latchVisionUsageFlags(state, {
    isWatchingScreen: false,
    isWatchingCamera: true,
  });
  assert.deepEqual(camOn, {
    screenWatchUsed: true,
    cameraUsed: true,
    newlyLatched: true,
  });
  state = { screenWatchUsed: camOn.screenWatchUsed, cameraUsed: camOn.cameraUsed };

  // Rollover / reconnect keeps session active without ending or resetting vision latches
  assert.equal(
    nextUsageAction({
      hasActiveSession: true,
      canTrack: true,
      isCallActive: true,
      status: 'rolling_over',
    }),
    'none'
  );
  const afterCamOff = latchVisionUsageFlags(state, {
    isWatchingScreen: false,
    isWatchingCamera: false,
  });
  assert.deepEqual(afterCamOff, {
    screenWatchUsed: true,
    cameraUsed: true,
    newlyLatched: false,
  });
});

test('formatCallTimeRange formats same-day, cross-day, and active call sessions in local timezone', () => {
  // Same local day in America/New_York (Dec 21, 9:42 PM -> 9:50 PM EST)
  assert.equal(
    formatCallTimeRange(
      '2026-12-22T02:42:00.000Z',
      '2026-12-22T02:50:00.000Z',
      'America/New_York'
    ),
    'Dec 21, 9:42 PM → 9:50 PM'
  );

  // Cross-day in America/New_York (Dec 21, 9:42 PM -> Dec 22, 8:02 AM EST)
  assert.equal(
    formatCallTimeRange(
      '2026-12-22T02:42:00.000Z',
      '2026-12-22T13:02:00.000Z',
      'America/New_York'
    ),
    'Dec 21, 9:42 PM → Dec 22, 8:02 AM'
  );

  // Active (open) call session
  assert.equal(
    formatCallTimeRange('2026-12-22T13:05:00.000Z', null, 'America/New_York'),
    'Dec 22, 8:05 AM → Active'
  );
});
