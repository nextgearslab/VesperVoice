import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCaptionSeedTurns,
  shouldFallbackToFreshSession,
} from '../server/liveConfig.ts';
import { SingleIntervalGuard } from './imageFrame.ts';
import {
  decideResumptionFailureAction,
  isAlreadyConnectedResumptionError,
  LIVE_FALLBACK_SEED_MAX_LINES,
  LiveRollingTranscript,
  MAX_ALREADY_CONNECTED_RETRIES,
} from './liveRollover.ts';
import {
  composeSystemInstructionWithMemory,
  isValidIanaTimeZone,
  refreshSystemInstructionLocalTime,
} from './memoryHelpers.ts';

test('isAlreadyConnectedResumptionError and decideResumptionFailureAction retry code 1008 once before fresh fallback', () => {
  const alreadyConnectedReason =
    'BidiGenerateContent session is already connected to an existing client';

  assert.equal(isAlreadyConnectedResumptionError(1008, alreadyConnectedReason), true);
  assert.equal(isAlreadyConnectedResumptionError(undefined, alreadyConnectedReason), true);
  assert.equal(isAlreadyConnectedResumptionError(1011, alreadyConnectedReason), false);
  assert.equal(isAlreadyConnectedResumptionError(1008, 'API key not valid'), false);
  assert.equal(isAlreadyConnectedResumptionError(1008, ''), false);

  // First 1008 already-connected during resumption -> retry ONCE with saved handle preserved
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: true,
      settledSetup: false,
      code: 1008,
      reason: alreadyConnectedReason,
      alreadyConnectedRetryCount: 0,
      shouldFallbackToFresh: shouldFallbackToFreshSession(true, 1008, alreadyConnectedReason),
    }),
    'retry_same_handle'
  );

  // Second 1008 already-connected (retry budget exhausted) -> fall back to fresh session + 30-line re-seed
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: true,
      settledSetup: false,
      code: 1008,
      reason: alreadyConnectedReason,
      alreadyConnectedRetryCount: MAX_ALREADY_CONNECTED_RETRIES,
      shouldFallbackToFresh: shouldFallbackToFreshSession(true, 1008, alreadyConnectedReason),
    }),
    'fallback_fresh'
  );

  // Expired/unknown handle (1011 or 1008 "Session not found") -> immediate fresh fallback
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: true,
      settledSetup: false,
      code: 1008,
      reason: 'Session not found',
      alreadyConnectedRetryCount: 0,
      shouldFallbackToFresh: shouldFallbackToFreshSession(true, 1008, 'Session not found'),
    }),
    'fallback_fresh'
  );

  // Genuine API key error -> never retry or loop into fresh fallback
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: true,
      settledSetup: false,
      code: 1008,
      reason: 'API key not valid',
      alreadyConnectedRetryCount: 0,
      shouldFallbackToFresh: shouldFallbackToFreshSession(true, 1008, 'API key not valid'),
    }),
    'none'
  );

  // Settled session or fresh session -> 'none'
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: true,
      settledSetup: true,
      code: 1008,
      reason: alreadyConnectedReason,
      alreadyConnectedRetryCount: 0,
      shouldFallbackToFresh: true,
    }),
    'none'
  );
  assert.equal(
    decideResumptionFailureAction({
      attemptingResumeWithHandle: false,
      settledSetup: false,
      code: 1008,
      reason: alreadyConnectedReason,
      alreadyConnectedRetryCount: 0,
      shouldFallbackToFresh: false,
    }),
    'none'
  );
});

test('LiveRollingTranscript tracks streaming turns, caps at 30 lines, and feeds buildCaptionSeedTurns across rollovers', () => {
  const tracker = new LiveRollingTranscript(LIVE_FALLBACK_SEED_MAX_LINES);
  tracker.seedFromInitial([
    { speaker: 'user', text: 'Pre-call message 1' },
    { speaker: 'model', text: 'Pre-call reply 1' },
  ]);

  // Simulate streaming Live 1 turns + typed messages exceeding 30 total lines
  for (let i = 1; i <= 16; i += 1) {
    tracker.appendInputTranscript(`User part ${i}`, false);
    tracker.appendInputTranscript(`finished.`, true);
    tracker.appendOutputTranscript(`Maya reply ${i}`, false);
    tracker.appendOutputTranscript(`here!`, false);
    tracker.finalizeModelTurn();
  }
  tracker.appendUserText('Typed mid-call note');
  tracker.appendOutputTranscript('Got your typed note!', true);

  // Strictly capped at 30 most recent lines
  const lines = tracker.getFallbackSeedLines(30);
  assert.equal(lines.length, 30);
  assert.equal(lines[0].text, 'User part 3 finished.');
  assert.equal(lines[lines.length - 2].text, 'Typed mid-call note');
  assert.equal(lines[lines.length - 1].text, 'Got your typed note!');

  // Non-destructive read: a second rollover later still gets all 30 lines
  assert.equal(tracker.getFallbackSeedLines(30).length, 30);

  // Feeds cleanly into buildCaptionSeedTurns with turnComplete: false so persona absorbs silently
  const payload = buildCaptionSeedTurns(lines, {
    maxLines: 30,
    mode: 'reconnect',
    promptReplyIfUserLast: false,
  });
  assert.ok(payload);
  assert.equal(payload.seededCount, 30);
  assert.equal(payload.turnComplete, false);
  const serialized = JSON.stringify(payload.turns);
  assert.ok(serialized.includes('Typed mid-call note'));
  assert.ok(serialized.includes('Got your typed note!'));
  assert.ok(!serialized.includes('Pre-call message 1'));
});

test('refreshSystemInstructionLocalTime uses real IANA timezone, updates stale timestamps on rollover, and never overwrites with container UTC', () => {
  assert.equal(isValidIanaTimeZone('America/New_York'), true);
  assert.equal(isValidIanaTimeZone('Asia/Tokyo'), true);
  assert.equal(isValidIanaTimeZone('Not/A_Real_Zone'), false);
  assert.equal(isValidIanaTimeZone(''), false);
  assert.equal(isValidIanaTimeZone(null), false);

  // Call starts at 9:08 AM EST (14:08 UTC on Dec 18, 2026)
  const callStartUtc = new Date('2026-12-18T14:08:00.000Z');
  const initialInstruction = composeSystemInstructionWithMemory({
    baseInstruction: 'You are a sharp late-night buddy.',
    personaName: 'Maya',
    now: callStartUtc,
    timeZone: 'America/New_York',
    memoryEnabled: false,
  });
  assert.ok(
    initialInstruction.includes(
      'Current local date & time: Friday, December 18, 2026, 9:08 AM EST.'
    )
  );

  // 58 minutes later: 10:06 AM EST === 15:06 UTC (must say 10:06 AM EST, NEVER 3:06 PM UTC!)
  const rolloverUtc = new Date('2026-12-18T15:06:00.000Z');
  const refreshed = refreshSystemInstructionLocalTime(
    initialInstruction,
    'America/New_York',
    rolloverUtc
  );
  assert.ok(refreshed);
  assert.equal((refreshed.match(/Current local date & time:/g) ?? []).length, 1);
  assert.ok(
    refreshed.includes('Current local date & time: Friday, December 18, 2026, 10:06 AM EST.')
  );
  assert.ok(!refreshed.includes('3:06 PM'));
  assert.ok(!refreshed.includes('9:08 AM'));

  // Missing or invalid timezone on server must NOT overwrite the client's local timestamp with container UTC
  const preservedWhenMissingTz = refreshSystemInstructionLocalTime(
    initialInstruction,
    null,
    rolloverUtc
  );
  assert.equal(preservedWhenMissingTz, initialInstruction);

  const preservedWhenInvalidTz = refreshSystemInstructionLocalTime(
    initialInstruction,
    'Mars/Olympus_Mons',
    rolloverUtc
  );
  assert.equal(preservedWhenInvalidTz, initialInstruction);

  // Injects directly below persona identity if timestamp line was absent
  const injectedFresh = refreshSystemInstructionLocalTime(
    'Your name is "Maya".\n\nStay natural.',
    'America/Los_Angeles',
    rolloverUtc
  );
  assert.equal(
    injectedFresh,
    'Your name is "Maya".\nCurrent local date & time: Friday, December 18, 2026, 7:06 AM PST.\n\nStay natural.'
  );
});

test('SingleIntervalGuard guarantees at most one active capture timer across rapid restarts and clears', () => {
  let nextId = 1;
  const activeTimers = new Map<number, { cb: () => void; ms: number }>();
  const clearedIds: number[] = [];

  const guard = new SingleIntervalGuard<number>({
    setInterval: (cb, ms) => {
      const id = nextId++;
      activeTimers.set(id, { cb, ms });
      return id;
    },
    clearInterval: (id) => {
      clearedIds.push(id);
      activeTimers.delete(id);
    },
  });

  let fireCountA = 0;
  let fireCountB = 0;
  let fireCountC = 0;

  assert.equal(guard.isActive(), false);

  const id1 = guard.start(() => {
    fireCountA += 1;
  }, 8000);
  assert.equal(guard.isActive(), true);
  assert.equal(activeTimers.size, 1);

  // Overlapping start (e.g. double-tap camera or flip) MUST clear timer 1 before creating timer 2
  const id2 = guard.start(() => {
    fireCountB += 1;
  }, 8000);
  assert.notEqual(id1, id2);
  assert.equal(activeTimers.size, 1);
  assert.deepEqual(clearedIds, [id1]);

  // Rapid third start (e.g. screen switch) MUST clear timer 2
  const id3 = guard.start(() => {
    fireCountC += 1;
  }, 8000);
  assert.equal(activeTimers.size, 1);
  assert.deepEqual(clearedIds, [id1, id2]);

  // Tick all active timers -> ONLY timer 3 fires
  for (const timer of activeTimers.values()) {
    timer.cb();
  }
  assert.equal(fireCountA, 0);
  assert.equal(fireCountB, 0);
  assert.equal(fireCountC, 1);

  // Clear stops timer 3 cleanly and is idempotent
  guard.clear();
  guard.clear();
  assert.equal(guard.isActive(), false);
  assert.equal(activeTimers.size, 0);
  assert.deepEqual(clearedIds, [id1, id2, id3]);
});
