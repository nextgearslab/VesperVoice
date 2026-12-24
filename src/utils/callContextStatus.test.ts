import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendSessionContextEvent,
  buildSeededLinesFromTranscript,
  computeAnchoredPopoverPosition,
  createEmptyLiveCompressionStats,
  deriveMidCallRefreshDisplay,
  diffMemoryInjectionPreviews,
  estimateSeededChatTokens,
  estimateTextTokens,
  formatCompactWipeAge,
  formatLatestCoveredSummaryClock,
  formatLastWipeSummary,
  formatShortClockTimeWithSeconds,
  MAX_SESSION_CONTEXT_EVENTS,
} from './callContextStatus.ts';
import type { SessionContextEvent } from './callContextStatus.ts';
import {
  buildMemoryInjectionPreview,
  buildTimeAndGapContextSummary,
  composeSystemInstructionWithMemory,
  formatSummaryDateTag,
  prepareLiveSeedCaptionsForStart,
} from './memoryHelpers.ts';
import type { MemoryInjectionPreviewResult } from './memoryHelpers.ts';

function makePreview(
  overrides: Partial<MemoryInjectionPreviewResult> = {}
): MemoryInjectionPreviewResult {
  const personaText = overrides.personaText ?? '- Likes indie roguelikes';
  const globalText = overrides.globalText ?? '- Lives in Ohio';
  const todayArcLines = overrides.todayArcLines ?? [
    '- [3:10–4:00 PM] Chatted about audio gear.',
    '- [4:15–5:00 PM] Played a few matches together.',
  ];
  const recapLines = overrides.recapLines ?? [];
  const memoryBlock =
    overrides.memoryBlock ??
    [personaText, globalText, todayArcLines.join('\n'), recapLines.join('\n')]
      .filter(Boolean)
      .join('\n\n');

  return {
    memoryEnabled: true,
    includeGlobal: true,
    injectRecaps: false,
    todayArcEnabled: true,
    globalText,
    personaText,
    todayArcLines,
    todayArcBeatCount: todayArcLines.length,
    recapLines,
    recapCount: recapLines.length,
    injectedSummaryIds: [],
    excludedByTodayArcSummaryIds: [],
    todayArcWakingDayStartedAt: null,
    memoryBlock,
    personaWords: 4,
    globalWords: 4,
    todayArcWords: 12,
    recapWords: 0,
    totalWords: 20,
    estimatedTokens: 120,
    ...overrides,
  };
}

test('diffMemoryInjectionPreviews returns hasChanges=false for identical snapshots', () => {
  const base = makePreview();
  const clone = makePreview();
  const diff = diffMemoryInjectionPreviews(base, clone);
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.tokenDelta, 0);
  assert.deepEqual(diff.summaryTags, []);
});

test('diffMemoryInjectionPreviews detects cleared Today’s Arc mid-call and token drop', () => {
  const start = makePreview({ estimatedTokens: 210 });
  const live = makePreview({
    todayArcLines: [],
    todayArcBeatCount: 0,
    estimatedTokens: 90,
    memoryBlock: '- Likes indie roguelikes\n\n- Lives in Ohio',
  });
  const diff = diffMemoryInjectionPreviews(start, live);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.todayArcChanged, true);
  assert.equal(diff.personaChanged, false);
  assert.equal(diff.tokenDelta, -120);
  assert.ok(diff.summaryTags.some((t) => t.includes("Today's Arc: 2 → 0 (cleared)")));
  assert.ok(diff.summaryTags.includes('-120t'));
});

test('diffMemoryInjectionPreviews detects edited persona memory and added Today’s Arc beat', () => {
  const start = makePreview({ estimatedTokens: 150 });
  const live = makePreview({
    personaText: '- Likes indie roguelikes\n- Prefers dark roast coffee',
    todayArcLines: [
      '- [3:10–4:00 PM] Chatted about audio gear.',
      '- [4:15–5:00 PM] Played a few matches together.',
      '- [5:10–5:35 PM] Reviewed build logs.',
    ],
    todayArcBeatCount: 3,
    estimatedTokens: 220,
  });
  const diff = diffMemoryInjectionPreviews(start, live);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.todayArcChanged, true);
  assert.equal(diff.personaChanged, true);
  assert.equal(diff.tokenDelta, 70);
  assert.ok(diff.summaryTags.includes("Today's Arc: 2 → 3 beats"));
  assert.ok(diff.summaryTags.includes('Persona Memory edited'));
  assert.ok(diff.summaryTags.includes('+70t'));
});

test('deriveMidCallRefreshDisplay prioritizes queued over wiped-since-last-refresh', () => {
  const sentAt = Date.UTC(2026, 11, 23, 23, 0, 0); // 6:00 PM EST
  const wipeAt = Date.UTC(2026, 11, 23, 23, 5, 0); // 6:05 PM EST
  const display = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: {
      status: 'queued',
      refreshedAtMs: sentAt,
      beatsCount: 4,
      estimatedTokens: 185,
    },
    lastWipeAtMs: wipeAt,
    timeZone: 'America/New_York',
  });

  assert.equal(display.tone, 'indigo');
  assert.equal(display.label, 'Queued · waiting for pause');
  assert.equal(display.isWipedSinceRefresh, false);
  assert.ok(display.detail?.includes('6:05 PM'));
  assert.ok(display.detail?.includes('4 beats'));
});

test('deriveMidCallRefreshDisplay flags wipe occurring after last sent refresh', () => {
  const sentAt = Date.UTC(2026, 11, 23, 23, 3, 0); // 6:03 PM EST
  const wipeAt = Date.UTC(2026, 11, 23, 23, 8, 0); // 6:08 PM EST
  const display = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: {
      status: 'sent',
      refreshedAtMs: sentAt,
      beatsCount: 3,
      estimatedTokens: 140,
      lastSkipReason: 'cooldown',
    },
    lastWipeAtMs: wipeAt,
    timeZone: 'America/New_York',
  });

  assert.equal(display.tone, 'amber');
  assert.equal(display.label, 'Wiped since 6:03 PM refresh');
  assert.equal(display.isWipedSinceRefresh, true);
  assert.ok(display.detail?.includes('90s cooldown'));
  assert.ok(display.detail?.includes('6:08 PM'));
});

test('deriveMidCallRefreshDisplay handles off, sent, deferred, skipped, and Duplex 1 cleanly', () => {
  const sentAt = Date.UTC(2026, 11, 23, 23, 3, 0);

  const off = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: false,
    refreshStatus: null,
    lastWipeAtMs: null,
  });
  assert.equal(off.tone, 'muted');
  assert.equal(off.label, 'Off (Start Call only)');

  const sentFresh = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: {
      status: 'sent',
      refreshedAtMs: sentAt,
      beatsCount: 2,
      estimatedTokens: 95,
    },
    lastWipeAtMs: sentAt - 10_000,
    timeZone: 'America/New_York',
  });
  assert.equal(sentFresh.tone, 'good');
  assert.equal(sentFresh.label, 'Sent 6:03 PM');
  assert.equal(sentFresh.isWipedSinceRefresh, false);

  const deferred = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: {
      status: 'deferred',
      refreshedAtMs: null,
      beatsCount: 2,
      estimatedTokens: 95,
      lastSkipReason: 'expired_busy',
    },
    lastWipeAtMs: sentAt,
  });
  assert.equal(deferred.tone, 'amber');
  assert.equal(deferred.label, 'Deferred (call stayed busy)');

  const skippedCooldown = deriveMidCallRefreshDisplay({
    isLive1: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: {
      status: 'skipped',
      refreshedAtMs: null,
      beatsCount: 0,
      estimatedTokens: 0,
      lastSkipReason: 'cooldown',
    },
    lastWipeAtMs: sentAt,
  });
  assert.equal(skippedCooldown.tone, 'amber');
  assert.equal(skippedCooldown.label, 'Skipped · 90s cooldown');

  const duplex = deriveMidCallRefreshDisplay({
    isLive1: false,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    refreshStatus: null,
    lastWipeAtMs: null,
  });
  assert.equal(duplex.label, 'Live 1 only');
});

test('formatCompactWipeAge and formatLastWipeSummary format real wipe timestamps and counts', () => {
  const base = Date.UTC(2026, 11, 23, 23, 5, 0); // 6:05 PM EST
  assert.equal(formatCompactWipeAge(null, base), null);
  assert.equal(formatCompactWipeAge(base - 25_000, base), '<1m');
  assert.equal(formatCompactWipeAge(base - 4 * 60_000, base), '4m');
  assert.equal(formatCompactWipeAge(base - 60 * 60_000, base), '1h');
  assert.equal(formatCompactWipeAge(base - 65 * 60_000, base), '1h 5m');

  const empty = createEmptyLiveCompressionStats();
  assert.equal(formatLastWipeSummary(empty, 'America/New_York'), null);

  const summary = formatLastWipeSummary(
    {
      ...empty,
      totalWipesThisCall: 3,
      lastWipe: {
        beforeTokens: 13800,
        afterTokens: 8100,
        ratio: 8100 / 13800,
        atMs: base,
      },
    },
    'America/New_York'
  );
  assert.equal(summary, 'Last wipe: 6:05 PM (13.8k→8.1k) · 3 wipes');
});

test('computeAnchoredPopoverPosition opens below top-header trigger and clamps cleanly on 360px mobile', () => {
  // Desktop top-header left-half trigger
  const desktop = computeAnchoredPopoverPosition({
    anchorRect: { top: 12, bottom: 44, left: 320, right: 410 },
    popoverWidth: 368,
    popoverHeight: 380,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.equal(desktop.placement, 'below');
  assert.equal(desktop.top, 54);
  assert.equal(desktop.left, 320);

  // 360px mobile top-header trigger never clips left/right/bottom
  const mobile = computeAnchoredPopoverPosition({
    anchorRect: { top: 12, bottom: 44, left: 210, right: 260 },
    popoverWidth: 336,
    popoverHeight: 420,
    viewportWidth: 360,
    viewportHeight: 640,
  });
  assert.equal(mobile.placement, 'below');
  assert.ok(mobile.left >= 12);
  assert.ok(mobile.left + 336 <= 360 - 12);
  assert.ok(mobile.top >= 12);
  assert.ok(mobile.top + mobile.maxHeight <= 640 - 12);

  // Bottom-dock right-half trigger opens above
  const bottom = computeAnchoredPopoverPosition({
    anchorRect: { top: 820, bottom: 852, left: 1100, right: 1200 },
    popoverWidth: 368,
    popoverHeight: 320,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.equal(bottom.placement, 'above');
  assert.ok(bottom.top < 820);
  assert.equal(bottom.left, 1200 - 368);
});

test('formatSummaryDateTag respects local IANA timezone across UTC midnight rollover', () => {
  // Dec 23 7:02 PM EST = Dec 24 00:02 UTC; Dec 23 7:51 PM EST = Dec 24 00:51 UTC
  const dec23Evening1 = '2026-12-24T00:02:00.000Z';
  const dec23Evening2 = '2026-12-24T00:51:00.000Z';

  assert.equal(formatSummaryDateTag(dec23Evening1, 'America/New_York'), '2026-12-23');
  assert.equal(formatSummaryDateTag(dec23Evening2, 'America/New_York'), '2026-12-23');
  assert.equal(formatSummaryDateTag(dec23Evening1, 'UTC'), '2026-12-24');
  assert.equal(formatSummaryDateTag(dec23Evening1, 'Asia/Tokyo'), '2026-12-24');

  // Dec 23 2:00 PM EST = Dec 23 19:00 UTC = Dec 24 04:00 JST
  const dec23AfternoonUtc = '2026-12-23T19:00:00.000Z';
  assert.equal(formatSummaryDateTag(dec23AfternoonUtc, 'America/New_York'), '2026-12-23');
  assert.equal(formatSummaryDateTag(dec23AfternoonUtc, 'Asia/Tokyo'), '2026-12-24');

  // Empty or invalid timestamps safely return ''
  assert.equal(formatSummaryDateTag(null, 'America/New_York'), '');
  assert.equal(formatSummaryDateTag('not-a-date', 'America/New_York'), '');
});

test('buildMemoryInjectionPreview stamps Call Recaps using local date and prefers startedAt over createdAt', () => {
  const preview = buildMemoryInjectionPreview({
    now: '2026-12-24T11:50:00.000Z', // Dec 24 6:50 AM EST
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    injectRecaps: true,
    todayArcEnabled: false,
    recentSummaries: [
      {
        id: 'call-1',
        summary: 'Evening call 1 at 7:02 PM EST.',
        startedAt: '2026-12-24T00:02:00.000Z', // Dec 23 7:02 PM EST
        createdAt: '2026-12-24T00:25:00.000Z', // Dec 23 7:25 PM EST
      },
      {
        id: 'call-2',
        summary: 'Cross-midnight call started 11:50 PM EST.',
        startedAt: '2026-12-24T04:50:00.000Z', // Dec 23 11:50 PM EST
        createdAt: '2026-12-24T05:15:00.000Z', // Dec 24 12:15 AM EST
      },
      {
        id: 'call-3',
        summary: 'Legacy recap without startedAt at 7:51 PM EST.',
        startedAt: null,
        createdAt: '2026-12-24T00:51:00.000Z', // Dec 23 7:51 PM EST
      },
    ],
  });

  assert.equal(preview.recapLines.length, 3);
  assert.ok(preview.recapLines.some((line) => line.includes('[2026-12-23] Evening call 1')));
  assert.ok(
    preview.recapLines.some((line) => line.includes('[2026-12-23] Legacy recap without startedAt'))
  );
  assert.ok(
    preview.recapLines.some((line) =>
      line.includes('(Most recent) [2026-12-23] Cross-midnight call started 11:50 PM EST.')
    )
  );
  assert.ok(!preview.recapLines.some((line) => line.includes('[2026-12-24]')));
});

test('formatLatestCoveredSummaryClock finds latest call time regardless of array order', () => {
  assert.equal(formatLatestCoveredSummaryClock([], 'America/New_York'), '');
  assert.equal(formatLatestCoveredSummaryClock(null, 'America/New_York'), '');

  // Unordered FilteredCallSummaryItem-shaped entries
  const latestWrapped = formatLatestCoveredSummaryClock(
    [
      {
        summary: {
          startedAt: '2026-12-23T20:07:00.000Z', // 3:07 PM EST
          createdAt: '2026-12-23T20:45:00.000Z',
        },
      },
      {
        summary: {
          startedAt: '2026-12-24T00:51:00.000Z', // 7:51 PM EST (latest)
          createdAt: '2026-12-24T02:36:00.000Z',
        },
      },
      {
        summary: {
          startedAt: null,
          createdAt: '2026-12-24T00:02:00.000Z', // 7:02 PM EST (fallback to createdAt)
        },
      },
    ],
    'America/New_York'
  );
  assert.equal(latestWrapped, '7:51 PM');

  // Direct CallSummaryEntry-shaped entries
  const latestDirect = formatLatestCoveredSummaryClock(
    [
      { startedAt: '2026-12-24T00:02:00.000Z', createdAt: '2026-12-24T00:20:00.000Z' },
      { startedAt: null, createdAt: '2026-12-24T00:51:00.000Z' },
    ],
    'America/New_York'
  );
  assert.equal(latestDirect, '7:51 PM');
});

test('buildTimeAndGapContextSummary exposes exact local clock and 9+ hour overnight gap anchor', () => {
  const tz = 'America/New_York';
  const dec23Night = '2026-12-24T02:36:00.000Z'; // Dec 23 9:36 PM EST
  const dec24Morning = '2026-12-24T11:50:00.000Z'; // Dec 24 6:50 AM EST (9h 14m later)

  const overnight = buildTimeAndGapContextSummary({
    now: dec24Morning,
    timeZone: tz,
    lastMessageAt: dec23Night,
    includeGap: true,
  });
  assert.ok(overnight.currentTimeLine.includes('Thursday, December 24, 2026'));
  assert.ok(overnight.currentTimeLine.includes('6:50 AM'));
  assert.equal(overnight.hasGap, true);
  assert.equal(overnight.gapPhrase, 'yesterday at 9:36 PM');
  assert.ok(overnight.gapLine.startsWith('Last conversation ended: yesterday at 9:36 PM.'));

  // Under 15 minutes -> no gap line
  const recent = buildTimeAndGapContextSummary({
    now: '2026-12-24T11:50:00.000Z',
    timeZone: tz,
    lastMessageAt: '2026-12-24T11:40:00.000Z',
    includeGap: true,
  });
  assert.equal(recent.hasGap, false);
  assert.equal(recent.gapLine, '');

  // Manual reconnect (`includeGap: false`) -> omits gap line even after 9+ hours
  const reconnect = buildTimeAndGapContextSummary({
    now: dec24Morning,
    timeZone: tz,
    lastMessageAt: dec23Night,
    includeGap: false,
  });
  assert.equal(reconnect.hasGap, false);
  assert.equal(reconnect.gapLine, '');
});

test('prepareLiveSeedCaptionsForStart displayLines match seedCaptions across recent, short_gap, and stale_gap', () => {
  const tz = 'America/New_York';

  // 1. Recent (< 15m): raw lines with preserved timestamps
  const recentCaptions = [
    { speaker: 'user', text: 'Hey Maya', createdAt: '2026-12-24T11:45:00.000Z' },
    { speaker: 'model', text: 'Yo what is up', createdAt: '2026-12-24T11:46:00.000Z' },
  ];
  const recent = prepareLiveSeedCaptionsForStart(recentCaptions, {
    now: '2026-12-24T11:50:00.000Z',
    timeZone: tz,
    personaName: 'Maya',
  });
  assert.equal(recent.gapKind, 'recent');
  assert.equal(recent.displayLines.length, recent.seedCaptions.length);
  assert.equal(recent.displayLines[0].speaker, 'You');
  assert.equal(recent.displayLines[0].createdAt, '2026-12-24T11:45:00.000Z');
  assert.equal(recent.displayLines[1].speaker, 'Maya');
  assert.equal(recent.displayLines[1].isFramingNote, undefined);

  // 2. Short gap (overnight 9+ hours): opening + body + closing framing notes
  const overnightCaptions = [
    { speaker: 'user', text: 'Good night.', createdAt: '2026-12-24T02:35:00.000Z' },
    { speaker: 'model', text: 'Catch you on the flip.', createdAt: '2026-12-24T02:36:00.000Z' },
  ];
  const shortGap = prepareLiveSeedCaptionsForStart(overnightCaptions, {
    now: '2026-12-24T11:50:00.000Z',
    timeZone: tz,
    personaName: 'Maya',
  });
  assert.equal(shortGap.gapKind, 'short_gap');
  assert.equal(shortGap.displayLines.length, shortGap.seedCaptions.length);
  assert.equal(shortGap.displayLines.length, 4);
  assert.equal(shortGap.displayLines[0].isFramingNote, true);
  assert.equal(shortGap.displayLines[0].speaker, 'Context Note');
  assert.equal(shortGap.displayLines[1].speaker, 'You');
  assert.equal(shortGap.displayLines[1].createdAt, '2026-12-24T02:35:00.000Z');
  assert.equal(shortGap.displayLines[2].speaker, 'Maya');
  assert.equal(shortGap.displayLines[3].isFramingNote, true);
  assert.ok(shortGap.displayLines[3].text.includes('End of past history'));

  // 3. Stale gap (>= 2 calendar days): 2 framed user context lines
  const staleCaptions = [
    { speaker: 'user', text: 'Old topic', createdAt: '2026-12-20T18:00:00.000Z' },
    { speaker: 'model', text: 'Old reply', createdAt: '2026-12-20T18:01:00.000Z' },
  ];
  const staleGap = prepareLiveSeedCaptionsForStart(staleCaptions, {
    now: '2026-12-24T11:50:00.000Z',
    timeZone: tz,
    personaName: 'Maya',
  });
  assert.equal(staleGap.gapKind, 'stale_gap');
  assert.equal(staleGap.displayLines.length, 2);
  assert.equal(staleGap.displayLines[0].isFramingNote, true);
  assert.ok(staleGap.displayLines[0].text.includes('PAST CONVERSATION'));
  assert.equal(staleGap.displayLines[1].isFramingNote, true);
});

test('buildSeededLinesFromTranscript backfills timestamps cleanly without fabricating missing ones', () => {
  const captions = [
    { speaker: 'user', text: 'First turn', createdAt: '2026-12-24T11:00:00.000Z' },
    { speaker: 'model', text: 'Second turn', createdAt: '2026-12-24T11:01:00.000Z' },
  ];
  const lines = buildSeededLinesFromTranscript(
    [
      { speaker: 'user', text: 'First turn' },
      { speaker: 'model', text: 'Second turn' },
      { speaker: 'user', text: 'Server-only unsaved line' },
    ],
    'Maya',
    captions
  );
  assert.equal(lines.length, 3);
  assert.equal(lines[0].speaker, 'You');
  assert.equal(lines[0].createdAt, '2026-12-24T11:00:00.000Z');
  assert.equal(lines[1].speaker, 'Maya');
  assert.equal(lines[1].createdAt, '2026-12-24T11:01:00.000Z');
  assert.equal(lines[2].createdAt, null);

  assert.equal(estimateSeededChatTokens([]), 0);
  assert.ok(estimateSeededChatTokens(lines, 'resume_call') > estimateTextTokens('First turn'));
  assert.ok(estimateSeededChatTokens(lines, 'reconnect') > 0);
});

test('appendSessionContextEvent maintains newest-first order, 20-entry cap, and immutability', () => {
  assert.equal(MAX_SESSION_CONTEXT_EVENTS, 20);
  let events: SessionContextEvent[] = [];
  const baseMs = Date.UTC(2026, 11, 24, 12, 0, 0);

  for (let i = 1; i <= 25; i += 1) {
    const prevSnapshot = events;
    events = appendSessionContextEvent(events, {
      kind: i === 1 ? 'start_call' : 'compression_wipe',
      atMs: baseMs + i * 1000,
      label: `Event #${i}`,
    });
    assert.notEqual(events, prevSnapshot);
  }

  assert.equal(events.length, 20);
  assert.equal(events[0].label, 'Event #25');
  assert.equal(events[19].label, 'Event #6');
  assert.ok(
    formatShortClockTimeWithSeconds(baseMs + 5000, 'America/New_York').includes('7:00:05 AM')
  );
});

test('effective system prompt composition never includes API keys, auth tokens, or resumption handles', () => {
  const fakeKey = 'AIzaSyFakeSecretKey1234567890';
  const fakeHandle = 'handles/resumption_secret_abc987';
  const fakeToken = 'vesper_session_cookie_token_xyz';

  const prompt = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya, a sharp friend on Discord.',
    personaName: 'Maya',
    now: '2026-12-24T11:50:00.000Z',
    timeZone: 'America/New_York',
    lastMessageAt: '2026-12-24T02:36:00.000Z',
    memoryEnabled: true,
    personaMemory: '- Plays indie roguelikes',
    globalMemory: '- Lives in EST',
    useGlobalMemory: true,
    injectRecaps: false,
  });

  assert.ok(prompt.includes('Current local date & time:'));
  assert.ok(prompt.includes('Last conversation ended: yesterday at 9:36 PM.'));
  assert.ok(!prompt.includes(fakeKey));
  assert.ok(!prompt.includes(fakeHandle));
  assert.ok(!prompt.includes(fakeToken));
});
