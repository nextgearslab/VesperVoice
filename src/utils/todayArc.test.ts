import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionEntry } from './captions.ts';
import {
  buildMemoryInjectionPreview,
  composeSystemInstructionWithMemory,
  formatMemoryInjectionLog,
} from './memoryHelpers.ts';
import {
  applyTodayArcCheckpointBeats,
  buildSilentMidCallArcRefreshText,
  computeTodayArcVersionKey,
  countUnsummarizedTodayArcTurns,
  formatTodayArcPromptLines,
  formatTodayArcTimeRange,
  isLiveCallIdleForSilentContext,
  parseTodayArcCheckpointPayload,
  resolveActiveTodayArc,
  shouldResetTodayArcForSleepGap,
  shouldTriggerMidCallArcRefresh,
  shouldTriggerTodayArcCheckpoint,
  sliceLatestWakingDayMessages,
  TODAY_ARC_CALL_END_MIN_TURNS,
  TODAY_ARC_COMPRESSION_MIN_TURNS,
  TODAY_ARC_MAX_BEATS,
  TODAY_ARC_MAX_BLOCK_CHARS,
  TODAY_ARC_MID_CALL_COOLDOWN_MS,
  TODAY_ARC_MID_CALL_TURN_THRESHOLD,
  TODAY_ARC_SILENT_IDLE_SETTLE_MS,
  TODAY_ARC_SILENT_MAX_CHARS,
  TODAY_ARC_SLEEP_GAP_MS,
} from './todayArc.ts';
import type { PersonaTodayArcState, TodayArcBeat, TodayArcMessageRow } from './todayArc.ts';

function makeBeat(idx: number, startIso: string, endIso: string, summary?: string): TodayArcBeat {
  return {
    id: `arc_beat_${idx}`,
    timeLabel: formatTodayArcTimeRange(startIso, endIso, 'America/New_York'),
    startedAt: startIso,
    endedAt: endIso,
    summary: summary ?? `Beat ${idx}: worked on project milestone ${idx} and reviewed next steps.`,
    turnCount: 55,
    createdAt: endIso,
  };
}

test('sleep-gap reset enforces >= 5h inactivity, survives midnight, and NEVER wipes mid-call', () => {
  const lastAt = '2026-12-23T04:45:00.000Z'; // 11:45 PM EST

  // 35 min across midnight (11:45 PM -> 12:20 AM EST) => must NOT wipe
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: lastAt,
      now: '2026-12-23T05:20:00.000Z',
      isInActiveCall: false,
    }),
    false
  );

  // 4h 59m 59s idle => must NOT wipe
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: lastAt,
      now: new Date(Date.parse(lastAt) + TODAY_ARC_SLEEP_GAP_MS - 1000).toISOString(),
      isInActiveCall: false,
    }),
    false
  );

  // Exactly 5h 00m idle when NOT in an active call => resets waking day
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: lastAt,
      now: new Date(Date.parse(lastAt) + TODAY_ARC_SLEEP_GAP_MS).toISOString(),
      isInActiveCall: false,
    }),
    true
  );

  // 6 hours elapsed while IN an active call => NEVER wipes mid-call
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: lastAt,
      now: new Date(Date.parse(lastAt) + 6 * 60 * 60 * 1000).toISOString(),
      isInActiveCall: true,
    }),
    false
  );
});

test('Patch 1: sliceLatestWakingDayMessages detects intra-batch >= 5h gap after skipped <8-turn tail', () => {
  // Scenario: Previous night call ended with 5 unsummarized leftover turns (skipped because < 8).
  // User slept 7 hours, then started a morning call and hit 10 new turns.
  const preSleepStartMs = Date.parse('2026-12-23T03:50:00.000Z'); // 10:50 PM EST
  const postSleepStartMs = Date.parse('2026-12-23T11:00:00.000Z'); // 6:00 AM EST (7h+ later)

  const preSleepRows: TodayArcMessageRow[] = Array.from({ length: 5 }, (_, i) => ({
    id: `old-${i}`,
    speaker: i % 2 === 0 ? 'user' : 'model',
    text: `Late night leftover turn ${i}`,
    createdAt: new Date(preSleepStartMs + i * 30_000).toISOString(),
  }));

  const postSleepRows: TodayArcMessageRow[] = Array.from({ length: 10 }, (_, i) => ({
    id: `morning-${i}`,
    speaker: i % 2 === 0 ? 'user' : 'model',
    text: `Morning turn ${i}`,
    createdAt: new Date(postSleepStartMs + i * 30_000).toISOString(),
  }));

  const sliced = sliceLatestWakingDayMessages([...preSleepRows, ...postSleepRows], {
    lastActivityAt: '2026-12-23T03:45:00.000Z',
    isInActiveCall: true,
    callStartedAt: '2026-12-23T10:59:30.000Z',
  });

  assert.equal(sliced.shouldResetWakingDay, true);
  assert.equal(sliced.messages.length, 10);
  assert.equal(sliced.messages[0].id, 'morning-0');
  assert.equal(sliced.firstMessageAt, postSleepRows[0].createdAt);
  assert.equal(sliced.lastMessage?.id, 'morning-9');

  // Counter-case: 5h 15m quiet stretch strictly INSIDE the same unbroken active call => NEVER splits!
  const sameCallStart = '2026-12-23T10:00:00.000Z';
  const sameCallRows: TodayArcMessageRow[] = [
    { id: 'c1', speaker: 'user', text: 'Starting marathon', createdAt: '2026-12-23T10:05:00.000Z' },
    { id: 'c2', speaker: 'model', text: 'Ready!', createdAt: '2026-12-23T10:06:00.000Z' },
    { id: 'c3', speaker: 'user', text: 'Back after mute', createdAt: '2026-12-23T15:30:00.000Z' },
    { id: 'c4', speaker: 'model', text: 'Welcome back!', createdAt: '2026-12-23T15:31:00.000Z' },
  ];
  const unbroken = sliceLatestWakingDayMessages(sameCallRows, {
    lastActivityAt: '2026-12-23T10:04:00.000Z',
    isInActiveCall: true,
    callStartedAt: sameCallStart,
  });
  assert.equal(unbroken.shouldResetWakingDay, false);
  assert.equal(unbroken.messages.length, 4);
});

test('Patch 2: buildMemoryInjectionPreview deduplicates morning call recap even when startedAt is 35s before wakingDayStartedAt', () => {
  const wakingStart = '2026-12-23T14:00:35.000Z'; // First spoken turn at 9:00:35 AM EST
  const todayArc: PersonaTodayArcState = {
    personaId: 'maya',
    beats: [
      makeBeat(
        1,
        wakingStart,
        '2026-12-23T14:45:00.000Z',
        'Planned the morning workout and sketched out the Today Arc database schema.'
      ),
    ],
    wakingDayStartedAt: wakingStart,
    lastActivityAt: '2026-12-23T14:45:00.000Z',
    lastSummarizedMessageId: 'msg-55',
    lastSummarizedCreatedAt: '2026-12-23T14:45:00.000Z',
    updatedAt: '2026-12-23T14:45:00.000Z',
  };

  const summaries = [
    // Same-morning call whose `startedAt` was 35s BEFORE first spoken turn, createdAt after call end
    {
      summary: 'Morning call recap that should be deduplicated by Today Arc.',
      startedAt: '2026-12-23T14:00:00.000Z',
      createdAt: '2026-12-23T14:46:00.000Z',
    },
    // Three prior-day recaps — should be capped to 2 when Today's Arc is active
    {
      summary: 'Yesterday evening: compared mechanical keyboards.',
      startedAt: '2026-12-22T22:00:00.000Z',
      createdAt: '2026-12-22T22:30:00.000Z',
    },
    {
      summary: 'Two days ago: debugged Postgres connection pool.',
      startedAt: '2026-12-21T18:00:00.000Z',
      createdAt: '2026-12-21T18:45:00.000Z',
    },
    {
      summary: 'Three days ago: oldest recap should be trimmed by 2-recap cap.',
      startedAt: '2026-12-20T15:00:00.000Z',
      createdAt: '2026-12-20T15:30:00.000Z',
    },
  ];

  const input = {
    now: '2026-12-23T15:10:00.000Z',
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    personaMemory: '- Prefers concise answers.',
    injectRecaps: true,
    todayArcEnabled: true,
    todayArc,
    recentSummaries: summaries,
  };

  const preview = buildMemoryInjectionPreview(input);
  assert.equal(preview.todayArcBeatCount, 1);
  assert.equal(preview.recapCount, 2);
  assert.ok(preview.memoryBlock.includes("Today's arc"));
  assert.ok(preview.memoryBlock.includes('sketched out the Today Arc database schema'));
  assert.ok(!preview.memoryBlock.includes('Morning call recap that should be deduplicated'));
  assert.ok(preview.memoryBlock.includes('compared mechanical keyboards'));
  assert.ok(preview.memoryBlock.includes('debugged Postgres connection pool'));
  assert.ok(!preview.memoryBlock.includes('Three days ago'));

  // Exact byte-for-byte parity between preview and Start Call composition
  const fullInstruction = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    ...input,
  });
  assert.ok(fullInstruction.endsWith(preview.memoryBlock));

  // Expired (> 5h idle, not in call) Today's Arc is silently omitted from injection
  const expiredPreview = buildMemoryInjectionPreview({
    ...input,
    now: '2026-12-23T20:30:00.000Z', // 5h 45m after lastActivityAt
    isInActiveCall: false,
  });
  assert.equal(expiredPreview.todayArcBeatCount, 0);
  assert.ok(!expiredPreview.memoryBlock.includes("Today's arc"));
  assert.equal(expiredPreview.recapCount, 3); // falls back to standard 3-recap slot

  // Memory Off disables Today's Arc completely
  const disabledPreview = buildMemoryInjectionPreview({
    ...input,
    memoryEnabled: false,
  });
  assert.equal(disabledPreview.memoryBlock, '');
  assert.equal(disabledPreview.todayArcBeatCount, 0);

  // Activity log includes Arc beat count
  const logLine = formatMemoryInjectionLog({
    memoryEnabled: true,
    personaMemory: '- Prefers concise answers.',
    injectRecaps: true,
    recapCount: 2,
    todayArcEnabled: true,
    todayArcBeatCount: 1,
  });
  assert.equal(logLine, 'Living Memory injected (Persona: 4w · Global: 0w · Arc: 1 beat · 2 recaps)');
});

test('applyTodayArcCheckpointBeats folds oldest 3 beats into 1 compacted beat at cap and stays bounded', () => {
  const baseMs = Date.parse('2026-12-23T13:00:00.000Z');
  const existing: TodayArcBeat[] = Array.from({ length: TODAY_ARC_MAX_BEATS }, (_, idx) => {
    const start = new Date(baseMs + idx * 30 * 60_000).toISOString();
    const end = new Date(baseMs + (idx + 1) * 30 * 60_000).toISOString();
    return makeBeat(idx + 1, start, end);
  });

  const beat9 = makeBeat(
    9,
    new Date(baseMs + 8 * 30 * 60_000).toISOString(),
    new Date(baseMs + 9 * 30 * 60_000).toISOString(),
    'Wrapped up deployment checks and verified Postgres logs.'
  );

  const compacted = applyTodayArcCheckpointBeats(existing, beat9, {
    compactedEarlySummary: 'Morning sprint covered milestones 1 through 3 and locked down architecture.',
    timeZone: 'America/New_York',
  });

  assert.equal(compacted.length, 7); // 1 compacted + 5 remaining + 1 new = 7 <= 8
  assert.equal(compacted[0].compacted, true);
  assert.equal(compacted[0].startedAt, existing[0].startedAt);
  assert.equal(compacted[0].endedAt, existing[2].endedAt);
  assert.equal(compacted[0].turnCount, 165);
  assert.equal(compacted[compacted.length - 1].id, beat9.id);

  // Deterministic fallback without LLM compacted summary still respects max beats & char budget
  const deterministic = applyTodayArcCheckpointBeats(existing, beat9, {
    compactedEarlySummary: null,
    timeZone: 'America/New_York',
  });
  assert.ok(deterministic.length <= TODAY_ARC_MAX_BEATS);
  const renderedChars = formatTodayArcPromptLines(deterministic).join('\n').length;
  assert.ok(renderedChars <= TODAY_ARC_MAX_BLOCK_CHARS);
});

test('countUnsummarizedTodayArcTurns tracks high-water mark and excludes dividers, streaming, and cameos', () => {
  const baseMs = Date.parse('2026-12-23T15:00:00.000Z');
  const captions: CaptionEntry[] = [
    { id: 'm1', speaker: 'user', text: 'First', timestamp: baseMs, isFinal: true },
    { id: 'm2', speaker: 'model', text: 'Second', timestamp: baseMs + 1000, isFinal: true },
    { id: 'div1', speaker: 'system', kind: 'divider', text: 'Call started', timestamp: baseMs + 2000, isFinal: true },
    { id: 'm3', speaker: 'user', text: 'Third', timestamp: baseMs + 3000, isFinal: true },
    {
      id: 'm4',
      speaker: 'model',
      text: 'Cameo line',
      timestamp: baseMs + 4000,
      isFinal: true,
      cameoSpeaker: { personaId: 'guest', name: 'Guest', color: '#fff' },
    },
    { id: 'm5', speaker: 'model', text: 'Fourth', timestamp: baseMs + 5000, isFinal: true },
    { id: 'm6', speaker: 'user', text: 'Still speaking...', timestamp: baseMs + 6000, isFinal: false },
  ];

  // Exact high-water mark id match -> only m3 and m5 count
  const afterM2 = countUnsummarizedTodayArcTurns(captions, {
    lastSummarizedMessageId: 'm2',
    lastSummarizedCreatedAt: new Date(baseMs + 1000).toISOString(),
  });
  assert.deepEqual(
    afterM2.turns.map((t) => t.id),
    ['m3', 'm5']
  );

  // Fallback to createdAt when high-water mark id scrolled out of loaded captions
  const afterMissingId = countUnsummarizedTodayArcTurns(captions, {
    lastSummarizedMessageId: 'older-unloaded-id',
    lastSummarizedCreatedAt: new Date(baseMs + 1500).toISOString(),
  });
  assert.deepEqual(
    afterMissingId.turns.map((t) => t.id),
    ['m3', 'm5']
  );

  // First-ever call with no high-water mark -> bounded by callStartedAtMs
  const fromCallStart = countUnsummarizedTodayArcTurns(captions, {
    callStartedAtMs: baseMs + 2500,
  });
  assert.deepEqual(
    fromCallStart.turns.map((t) => t.id),
    ['m3', 'm5']
  );
});

test('shouldTriggerTodayArcCheckpoint & parseTodayArcCheckpointPayload enforce thresholds and clean JSON', () => {
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'mid_call',
      unsummarizedTurnCount: TODAY_ARC_MID_CALL_TURN_THRESHOLD - 1,
      memoryEnabled: true,
      todayArcEnabled: true,
      isInFlight: false,
    }),
    false
  );
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'mid_call',
      unsummarizedTurnCount: TODAY_ARC_MID_CALL_TURN_THRESHOLD,
      memoryEnabled: true,
      todayArcEnabled: true,
      isInFlight: false,
    }),
    true
  );
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'call_end',
      unsummarizedTurnCount: TODAY_ARC_CALL_END_MIN_TURNS,
      memoryEnabled: true,
      todayArcEnabled: false,
      isInFlight: false,
    }),
    false
  );
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'call_end',
      unsummarizedTurnCount: TODAY_ARC_CALL_END_MIN_TURNS,
      memoryEnabled: false,
      todayArcEnabled: true,
      isInFlight: false,
    }),
    false
  );

  const parsed = parseTodayArcCheckpointPayload(
    '```json\n{"beatSummary": "- Debugged Docker logs and mapped out Today Arc.", "compactedEarlySummary": null}\n```'
  );
  assert.equal(parsed.beatSummary, 'Debugged Docker logs and mapped out Today Arc.');
  assert.equal(parsed.compactedEarlySummary, null);

  // resolveActiveTodayArc keeps active beats during active call even past 5h
  const state: PersonaTodayArcState = {
    personaId: 'maya',
    beats: [makeBeat(1, '2026-12-23T10:00:00.000Z', '2026-12-23T10:30:00.000Z')],
    wakingDayStartedAt: '2026-12-23T10:00:00.000Z',
    lastActivityAt: '2026-12-23T10:30:00.000Z',
    lastSummarizedMessageId: 'm10',
    lastSummarizedCreatedAt: '2026-12-23T10:30:00.000Z',
    updatedAt: '2026-12-23T10:30:00.000Z',
  };
  const midCallResolved = resolveActiveTodayArc(state, {
    now: '2026-12-23T16:30:00.000Z',
    isInActiveCall: true,
  });
  assert.equal(midCallResolved.beats.length, 1);
  assert.equal(midCallResolved.expiredBySleepGap, false);

  // Compression trigger threshold (>= 15 unsummarized turns)
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'compression',
      unsummarizedTurnCount: TODAY_ARC_COMPRESSION_MIN_TURNS - 1,
      memoryEnabled: true,
      todayArcEnabled: true,
      isInFlight: false,
    }),
    false
  );
  assert.equal(
    shouldTriggerTodayArcCheckpoint({
      trigger: 'compression',
      unsummarizedTurnCount: TODAY_ARC_COMPRESSION_MIN_TURNS,
      memoryEnabled: true,
      todayArcEnabled: true,
      isInFlight: false,
    }),
    true
  );
});

test('Commit 2: buildSilentMidCallArcRefreshText formats silent frame and clamps length', () => {
  assert.equal(buildSilentMidCallArcRefreshText([]), '');

  const beat1 = makeBeat(
    1,
    '2026-12-23T14:00:00.000Z',
    '2026-12-23T14:45:00.000Z',
    'Built Today Arc database migration and verified sleep-gap reset tests.'
  );
  const text = buildSilentMidCallArcRefreshText([beat1]);
  assert.ok(text.includes("[TODAY'S ARC — SILENT CONTEXT REFRESH]"));
  assert.ok(text.includes('Do NOT reply'));
  assert.ok(text.includes('Built Today Arc database migration'));
  assert.ok(text.length <= TODAY_ARC_SILENT_MAX_CHARS);
});

test('Commit 2: shouldTriggerMidCallArcRefresh enforces Live 1 only, Start-Call version dedup, compression dedup, and 90s cooldown', () => {
  const beat1 = makeBeat(1, '2026-12-23T14:00:00.000Z', '2026-12-23T14:45:00.000Z');
  const beat2 = makeBeat(2, '2026-12-23T15:00:00.000Z', '2026-12-23T15:45:00.000Z');
  const startVersionKey = computeTodayArcVersionKey([beat1]);
  const nowMs = Date.parse('2026-12-23T16:00:00.000Z');

  const baseInput = {
    isLive1: true,
    isConnected: true,
    memoryEnabled: true,
    todayArcEnabled: true,
    midCallRefreshEnabled: true,
    beats: [beat1, beat2],
    compressionEventId: 1,
    lastRefreshedCompressionId: 0,
    lastRefreshedVersionKey: startVersionKey,
    lastRefreshedAtMs: null as number | null,
    nowMs,
  };

  // Duplex 1 is strictly rejected
  assert.equal(
    shouldTriggerMidCallArcRefresh({ ...baseInput, isLive1: false }).reason,
    'not_live1'
  );

  // Disabled opt-in toggle is rejected
  assert.equal(
    shouldTriggerMidCallArcRefresh({ ...baseInput, midCallRefreshEnabled: false }).reason,
    'disabled'
  );

  // Empty beats rejected
  assert.equal(
    shouldTriggerMidCallArcRefresh({ ...baseInput, beats: [] }).reason,
    'empty_beats'
  );

  // Start-Call seeded version key blocks wasteful re-injection when no new mid-call beat exists
  assert.equal(
    shouldTriggerMidCallArcRefresh({ ...baseInput, beats: [beat1] }).reason,
    'no_new_beats'
  );

  // Once beat2 exists beyond Start Call, refresh is approved
  const approved = shouldTriggerMidCallArcRefresh(baseInput);
  assert.equal(approved.shouldRefresh, true);
  assert.equal(approved.reason, 'ok');
  assert.equal(approved.versionKey, computeTodayArcVersionKey([beat1, beat2]));
  assert.ok(approved.estimatedTokens > 0);

  // Same compression event cannot trigger twice
  assert.equal(
    shouldTriggerMidCallArcRefresh({
      ...baseInput,
      lastRefreshedCompressionId: 1,
    }).reason,
    'duplicate_compression'
  );

  // 90s cooldown blocks rapid subsequent compression drops even with a third beat
  const beat3 = makeBeat(3, '2026-12-23T15:50:00.000Z', '2026-12-23T15:59:00.000Z');
  assert.equal(
    shouldTriggerMidCallArcRefresh({
      ...baseInput,
      beats: [beat1, beat2, beat3],
      compressionEventId: 2,
      lastRefreshedCompressionId: 1,
      lastRefreshedVersionKey: approved.versionKey,
      lastRefreshedAtMs: nowMs - (TODAY_ARC_MID_CALL_COOLDOWN_MS - 1000),
    }).reason,
    'cooldown'
  );

  // After 90s cooldown passes with new beat3 -> allowed
  assert.equal(
    shouldTriggerMidCallArcRefresh({
      ...baseInput,
      beats: [beat1, beat2, beat3],
      compressionEventId: 2,
      lastRefreshedCompressionId: 1,
      lastRefreshedVersionKey: approved.versionKey,
      lastRefreshedAtMs: nowMs - TODAY_ARC_MID_CALL_COOLDOWN_MS,
    }).shouldRefresh,
    true
  );
});

test('Commit 2: isLiveCallIdleForSilentContext enforces strict idle state and 1.5s settle window', () => {
  const nowMs = 100_000;
  const idleBase = {
    isConnected: true,
    wsOpen: true,
    modelTurnOpen: false,
    isModelSpeaking: false,
    isModelAudible: false,
    isModelReasoning: false,
    hasActiveUserTranscript: false,
    userWasSpeakingLocally: false,
    hasPendingReply: false,
    hasExplicitPendingTurn: false,
    isSearchingWeb: false,
    lastActivityEdgeAtMs: nowMs - TODAY_ARC_SILENT_IDLE_SETTLE_MS,
    nowMs,
  };

  assert.equal(isLiveCallIdleForSilentContext(idleBase), true);

  // 1ms before 1.5s settle window expires -> still busy
  assert.equal(
    isLiveCallIdleForSilentContext({
      ...idleBase,
      lastActivityEdgeAtMs: nowMs - (TODAY_ARC_SILENT_IDLE_SETTLE_MS - 1),
    }),
    false
  );

  // Any active turn / audio / socket condition blocks flush
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, isConnected: false }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, wsOpen: false }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, modelTurnOpen: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, isModelSpeaking: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, isModelAudible: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, isModelReasoning: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, hasActiveUserTranscript: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, userWasSpeakingLocally: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, hasPendingReply: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, hasExplicitPendingTurn: true }), false);
  assert.equal(isLiveCallIdleForSilentContext({ ...idleBase, isSearchingWeb: true }), false);
});

test('injectedSummaryIds matches exact recaps in composed prompt when Today Arc is active vs empty', () => {
  // Reproduces Dec 23 scenario: Today's Arc covers 1:44–2:38 PM (3 beats),
  // while the 1:44 PM call recap (ended 2:54 PM) must be excluded and only
  // the 2 most recent prior recaps (10:00 AM & 8:39 AM) stay injected.
  const todayArc: PersonaTodayArcState = {
    personaId: 'maya',
    beats: [
      makeBeat(
        1,
        '2026-12-23T18:44:00.000Z',
        '2026-12-23T18:59:00.000Z',
        'Reviewed sidebar spacing and checked Postgres logs.'
      ),
      makeBeat(
        2,
        '2026-12-23T18:59:00.000Z',
        '2026-12-23T19:21:00.000Z',
        'Walked through screen-share preview layout tweaks.'
      ),
      makeBeat(
        3,
        '2026-12-23T19:21:00.000Z',
        '2026-12-23T19:38:00.000Z',
        'Planned the context quick-peek popover and wrapped up testing.'
      ),
    ],
    wakingDayStartedAt: '2026-12-23T18:44:00.000Z',
    lastActivityAt: '2026-12-23T19:38:00.000Z',
    lastSummarizedMessageId: 'msg-128',
    lastSummarizedCreatedAt: '2026-12-23T19:38:00.000Z',
    updatedAt: '2026-12-23T19:38:00.000Z',
  };

  const summaries = [
    {
      id: 'sum_144pm',
      summary: 'Afternoon call: reviewed sidebar spacing and context popover ideas.',
      startedAt: '2026-12-23T18:44:00.000Z',
      createdAt: '2026-12-23T19:54:00.000Z',
    },
    {
      id: 'sum_1000am',
      summary: 'Mid-morning call: compared coffee grinders and weekend recipes.',
      startedAt: '2026-12-23T15:00:00.000Z',
      createdAt: '2026-12-23T15:25:00.000Z',
    },
    {
      id: 'sum_839am',
      summary: 'Early morning call: mapped out priorities for the week.',
      startedAt: '2026-12-23T13:39:00.000Z',
      createdAt: '2026-12-23T14:05:00.000Z',
    },
    {
      id: 'sum_yesterday',
      summary: 'Yesterday call: talked about sci-fi movies and soundtrack picks.',
      startedAt: '2026-12-22T21:00:00.000Z',
      createdAt: '2026-12-22T21:40:00.000Z',
    },
  ];

  const baseInput = {
    now: '2026-12-23T20:10:00.000Z',
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    personaMemory: '- Enjoys sci-fi soundtracks.',
    injectRecaps: true,
    todayArcEnabled: true,
    recentSummaries: summaries,
  };

  // 1) Today's Arc active -> sum_144pm deduplicated, prior recaps capped to 2 (oldest -> newest)
  const withArc = buildMemoryInjectionPreview({
    ...baseInput,
    todayArc,
  });
  assert.deepEqual(withArc.injectedSummaryIds, ['sum_839am', 'sum_1000am']);
  assert.deepEqual(withArc.excludedByTodayArcSummaryIds, ['sum_144pm']);
  assert.equal(withArc.todayArcWakingDayStartedAt, todayArc.wakingDayStartedAt);
  assert.equal(
    withArc.injectedSummaryIds.some((id) => withArc.excludedByTodayArcSummaryIds.includes(id)),
    false
  );
  assert.equal(withArc.recapCount, 2);
  assert.equal(withArc.recapLines.length, withArc.injectedSummaryIds.length);
  assert.ok(!withArc.memoryBlock.includes('Afternoon call: reviewed sidebar spacing'));
  assert.ok(withArc.memoryBlock.includes('Mid-morning call: compared coffee grinders'));
  assert.ok(withArc.memoryBlock.includes('Early morning call: mapped out priorities'));
  assert.ok(!withArc.memoryBlock.includes('Yesterday call: talked about sci-fi movies'));

  const composedWithArc = composeSystemInstructionWithMemory({
    baseInstruction: 'You are Maya.',
    personaName: 'Maya',
    ...baseInput,
    todayArc,
  });
  assert.ok(composedWithArc.endsWith(withArc.memoryBlock));

  // 2) Today's Arc empty -> top 3 recaps (including sum_144pm) are injected, 4th excluded
  const withoutArc = buildMemoryInjectionPreview({
    ...baseInput,
    todayArc: {
      personaId: 'maya',
      beats: [],
      wakingDayStartedAt: null,
      lastActivityAt: null,
      lastSummarizedMessageId: null,
      lastSummarizedCreatedAt: null,
      updatedAt: null,
    },
  });
  assert.deepEqual(withoutArc.injectedSummaryIds, ['sum_839am', 'sum_1000am', 'sum_144pm']);
  assert.deepEqual(withoutArc.excludedByTodayArcSummaryIds, []);
  assert.equal(withoutArc.todayArcWakingDayStartedAt, null);
  assert.equal(withoutArc.recapCount, 3);
  assert.equal(withoutArc.recapLines.length, withoutArc.injectedSummaryIds.length);
  assert.ok(withoutArc.memoryBlock.includes('Afternoon call: reviewed sidebar spacing'));
  assert.ok(withoutArc.memoryBlock.includes('Mid-morning call: compared coffee grinders'));
  assert.ok(withoutArc.memoryBlock.includes('Early morning call: mapped out priorities'));
  assert.ok(!withoutArc.memoryBlock.includes('Yesterday call: talked about sci-fi movies'));

  // 3) Recaps off, Today's Arc off, or Memory off -> truthful empty IDs
  const recapsOff = buildMemoryInjectionPreview({
    ...baseInput,
    todayArc,
    injectRecaps: false,
  });
  assert.deepEqual(recapsOff.injectedSummaryIds, []);
  assert.deepEqual(recapsOff.excludedByTodayArcSummaryIds, []);

  const arcDisabled = buildMemoryInjectionPreview({
    ...baseInput,
    todayArc,
    todayArcEnabled: false,
  });
  assert.deepEqual(arcDisabled.injectedSummaryIds, ['sum_839am', 'sum_1000am', 'sum_144pm']);
  assert.deepEqual(arcDisabled.excludedByTodayArcSummaryIds, []);
  assert.equal(arcDisabled.todayArcWakingDayStartedAt, null);

  const memoryOff = buildMemoryInjectionPreview({
    ...baseInput,
    todayArc,
    memoryEnabled: false,
  });
  assert.deepEqual(memoryOff.injectedSummaryIds, []);
  assert.deepEqual(memoryOff.excludedByTodayArcSummaryIds, []);
  assert.equal(memoryOff.todayArcWakingDayStartedAt, null);
});

test('stale Today Arc never resurrects when starting an active call after >= 5h overnight sleep gap', () => {
  // Dec 23 9:36 PM EST = 2026-12-24T02:36:00.000Z
  const yesterdayLastActivityIso = '2026-12-24T02:36:00.000Z';
  // Dec 24 7:14 AM EST = 2026-12-24T12:14:00.000Z (9h 38m later)
  const morningCallStartedAtMs = Date.parse('2026-12-24T12:14:00.000Z');
  // Dec 24 7:29 AM EST = 2026-12-24T12:29:00.000Z
  const morningNowIso = '2026-12-24T12:29:00.000Z';

  const staleYesterdayArc: PersonaTodayArcState = {
    personaId: 'maya',
    beats: Array.from({ length: 8 }, (_, idx) =>
      makeBeat(
        idx + 1,
        new Date(Date.parse('2026-12-23T19:00:00.000Z') + idx * 45 * 60_000).toISOString(),
        new Date(Date.parse('2026-12-23T19:36:00.000Z') + idx * 45 * 60_000).toISOString()
      )
    ),
    wakingDayStartedAt: '2026-12-23T19:00:00.000Z',
    lastActivityAt: yesterdayLastActivityIso,
    lastSummarizedMessageId: 'msg-yesterday-last',
    lastSummarizedCreatedAt: yesterdayLastActivityIso,
    updatedAt: yesterdayLastActivityIso,
  };

  // 1) Overnight gap: Arc was already expired BEFORE call start -> stays expired (`true` / 0 beats)
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: yesterdayLastActivityIso,
      now: morningNowIso,
      isInActiveCall: true,
      callStartedAtMs: morningCallStartedAtMs,
    }),
    true
  );
  const resolvedOvernightInCall = resolveActiveTodayArc(staleYesterdayArc, {
    now: morningNowIso,
    isInActiveCall: true,
    callStartedAtMs: morningCallStartedAtMs,
  });
  assert.equal(resolvedOvernightInCall.expiredBySleepGap, true);
  assert.equal(resolvedOvernightInCall.beats.length, 0);
  assert.equal(resolvedOvernightInCall.wakingDayStartedAt, null);

  // Preview during the morning call must match pre-call (0 beats, no false 0 -> 8 resurrection!)
  const morningPreview = buildMemoryInjectionPreview({
    now: morningNowIso,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: false,
    personaMemory: '- Prefers concise answers.',
    injectRecaps: false,
    todayArcEnabled: true,
    todayArc: staleYesterdayArc,
    isInActiveCall: true,
    callStartedAtMs: morningCallStartedAtMs,
  });
  assert.equal(morningPreview.todayArcBeatCount, 0);
  assert.deepEqual(morningPreview.todayArcLines, []);

  // 2) Same morning call after first fresh beat is saved at 7:45 AM -> active (`false`)
  const freshBeatStartIso = '2026-12-24T12:14:00.000Z'; // 7:14 AM EST
  const freshBeatEndIso = '2026-12-24T12:45:00.000Z'; // 7:45 AM EST
  const morningAfterBeatNowIso = '2026-12-24T13:00:00.000Z'; // 8:00 AM EST
  const freshMorningArc: PersonaTodayArcState = {
    personaId: 'maya',
    beats: [makeBeat(1, freshBeatStartIso, freshBeatEndIso, 'Morning coffee chat and planning.')],
    wakingDayStartedAt: freshBeatStartIso,
    lastActivityAt: freshBeatEndIso,
    lastSummarizedMessageId: 'msg-morning-1',
    lastSummarizedCreatedAt: freshBeatEndIso,
    updatedAt: freshBeatEndIso,
  };
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: freshBeatEndIso,
      now: morningAfterBeatNowIso,
      isInActiveCall: true,
      callStartedAtMs: morningCallStartedAtMs,
    }),
    false
  );
  const resolvedFreshMorning = resolveActiveTodayArc(freshMorningArc, {
    now: morningAfterBeatNowIso,
    isInActiveCall: true,
    callStartedAtMs: morningCallStartedAtMs,
  });
  assert.equal(resolvedFreshMorning.expiredBySleepGap, false);
  assert.equal(resolvedFreshMorning.beats.length, 1);

  // 3) Afternoon call started with valid Arc (3:00 PM lastActivity, 3:10 PM callStart, 9:15 PM now)
  //    -> NEVER wipes mid-call even > 6 hours later (`false`)
  const afternoonLastActivityIso = '2026-12-24T20:00:00.000Z'; // 3:00 PM EST
  const afternoonCallStartedAtMs = Date.parse('2026-12-24T20:10:00.000Z'); // 3:10 PM EST
  const nightNowIso = '2026-12-25T02:15:00.000Z'; // 9:15 PM EST (6h 15m after lastActivity)
  const afternoonArc: PersonaTodayArcState = {
    personaId: 'maya',
    beats: [
      makeBeat(
        1,
        '2026-12-24T19:00:00.000Z',
        afternoonLastActivityIso,
        'Reviewed synth presets and afternoon errands.'
      ),
    ],
    wakingDayStartedAt: '2026-12-24T19:00:00.000Z',
    lastActivityAt: afternoonLastActivityIso,
    lastSummarizedMessageId: 'msg-afternoon-1',
    lastSummarizedCreatedAt: afternoonLastActivityIso,
    updatedAt: afternoonLastActivityIso,
  };
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: afternoonLastActivityIso,
      now: nightNowIso,
      isInActiveCall: true,
      callStartedAtMs: afternoonCallStartedAtMs,
    }),
    false
  );
  const resolvedAfternoonMidCall = resolveActiveTodayArc(afternoonArc, {
    now: nightNowIso,
    isInActiveCall: true,
    callStartedAtMs: afternoonCallStartedAtMs,
  });
  assert.equal(resolvedAfternoonMidCall.expiredBySleepGap, false);
  assert.equal(resolvedAfternoonMidCall.beats.length, 1);

  // 4) Off-call (`isInActiveCall: false`, `now - lastActivityAt >= 5h`) -> expired (`true`)
  assert.equal(
    shouldResetTodayArcForSleepGap({
      lastActivityAt: yesterdayLastActivityIso,
      now: morningNowIso,
      isInActiveCall: false,
      callStartedAtMs: morningCallStartedAtMs,
    }),
    true
  );
  const resolvedOffCall = resolveActiveTodayArc(staleYesterdayArc, {
    now: morningNowIso,
    isInActiveCall: false,
  });
  assert.equal(resolvedOffCall.expiredBySleepGap, true);
  assert.equal(resolvedOffCall.beats.length, 0);
});
