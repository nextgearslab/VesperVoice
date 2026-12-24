import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAnchoredPopoverPosition,
  createEmptyLiveCompressionStats,
  deriveMidCallRefreshDisplay,
  diffMemoryInjectionPreviews,
  formatCompactWipeAge,
  formatLastWipeSummary,
} from './callContextStatus.ts';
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
