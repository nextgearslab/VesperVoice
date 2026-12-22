import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALL_HEARTBEAT_INTERVAL_MS,
  createCallHeartbeatTracker,
  SLEEP_GAP_HIDDEN_THRESHOLD_MS,
  SLEEP_GAP_VISIBLE_THRESHOLD_MS,
} from './callHeartbeat.ts';

test('accumulates normal 20s ticks monotonically while visible', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);

  const r1 = tracker.tick(start + 20_000, false);
  assert.equal(r1.sleepDetected, false);
  assert.equal(r1.activeDurationSeconds, 20);
  assert.equal(r1.endedAtMs, start + 20_000);

  const r2 = tracker.tick(start + 40_000, false);
  assert.equal(r2.sleepDetected, false);
  assert.equal(r2.activeDurationSeconds, 40);

  const fin = tracker.finalize(start + 52_000, false);
  assert.equal(fin.sleepDetected, false);
  assert.equal(fin.activeDurationSeconds, 52);
  assert.equal(fin.endedAtMs, start + 52_000);
});

test('detects visible sleep jump (> 90s) and drops the entire 10h 20m gap', () => {
  const start = Date.parse('2026-12-22T02:42:00.000Z'); // Dec 21, 9:42 PM EST
  const tracker = createCallHeartbeatTracker(start);

  // Active call runs for 7 minutes before sleep (9:42 PM -> 9:49 PM)
  for (let i = 1; i <= 21; i += 1) {
    const r = tracker.tick(start + i * CALL_HEARTBEAT_INTERVAL_MS, false);
    assert.equal(r.sleepDetected, false);
  }
  const preSleepAliveAt = start + 7 * 60_000;
  assert.equal(tracker.getActiveSeconds(), 420);

  // PC hibernates and wakes at 8:02 AM (10h 13m later)
  const wakeTime = Date.parse('2026-12-22T13:02:00.000Z');
  const res = tracker.tick(wakeTime, false);

  assert.equal(res.sleepDetected, true);
  assert.equal(res.thresholdUsedMs, SLEEP_GAP_VISIBLE_THRESHOLD_MS);
  assert.equal(res.endedAtMs, preSleepAliveAt);
  assert.equal(res.activeDurationSeconds, 420);

  // Subsequent finalize still returns frozen pre-sleep values
  const fin = tracker.finalize(wakeTime + 5_000, false);
  assert.equal(fin.sleepDetected, true);
  assert.equal(fin.endedAtMs, preSleepAliveAt);
  assert.equal(fin.activeDurationSeconds, 420);
});

test('race guard: finalize() right after wake (before next tick) clamps to lastAliveAtMs', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);

  tracker.tick(start + 20_000, false);
  tracker.tick(start + 40_000, false);
  tracker.tick(start + 60_000, false);
  const lastAlive = start + 60_000;

  // ws.onclose or manual End Call fires immediately after 10h hibernate before interval tick
  const tenHoursLater = lastAlive + 10 * 3600_000;
  const fin = tracker.finalize(tenHoursLater, false);

  assert.equal(fin.sleepDetected, true);
  assert.equal(fin.endedAtMs, lastAlive);
  assert.equal(fin.activeDurationSeconds, 60);
});

test('hidden -> 120s passes -> visible transition does NOT kill awake muted call', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);

  tracker.tick(start + 20_000, false);
  // User switches to another tab / app (visibilitychange -> hidden)
  tracker.markHidden();

  // Chrome throttles background timer; 120s elapses, then user clicks back to Vesper (isHidden = false)
  const backVisibleAt = start + 20_000 + 120_000;
  const res = tracker.tick(backVisibleAt, false);

  assert.equal(res.sleepDetected, false);
  assert.equal(res.thresholdUsedMs, SLEEP_GAP_HIDDEN_THRESHOLD_MS);
  assert.equal(res.activeDurationSeconds, 140);
  assert.equal(tracker.getSnapshot().wasHiddenSinceLastTick, false);

  // Next visible gap of 120s (> 90s visible threshold) SHOULD now detect sleep
  const secondGap = tracker.tick(backVisibleAt + 120_000, false);
  assert.equal(secondGap.sleepDetected, true);
  assert.equal(secondGap.thresholdUsedMs, SLEEP_GAP_VISIBLE_THRESHOLD_MS);
  assert.equal(secondGap.endedAtMs, backVisibleAt);
  assert.equal(secondGap.activeDurationSeconds, 140);
});

test('hidden -> 240s passes -> visible transition MUST detect sleep', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);

  tracker.tick(start + 20_000, false);
  tracker.tick(start + 40_000, true); // tab already hidden
  const lastAlive = start + 40_000;

  // PC sleeps for 240s while tab is hidden, then wakes & becomes visible
  const wakeVisibleAt = lastAlive + 240_000;
  const res = tracker.tick(wakeVisibleAt, false);

  assert.equal(res.sleepDetected, true);
  assert.equal(res.thresholdUsedMs, SLEEP_GAP_HIDDEN_THRESHOLD_MS);
  assert.equal(res.endedAtMs, lastAlive);
  assert.equal(res.activeDurationSeconds, 40);
});

test('awake muted call ticking every 20s for 45 minutes while hidden stays alive', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);
  tracker.markHidden();

  const totalTicks = (45 * 60_000) / CALL_HEARTBEAT_INTERVAL_MS;
  for (let i = 1; i <= totalTicks; i += 1) {
    const res = tracker.tick(start + i * CALL_HEARTBEAT_INTERVAL_MS, true);
    assert.equal(res.sleepDetected, false);
  }

  assert.equal(tracker.getActiveSeconds(), 45 * 60);
});

test('backward clock adjustment never produces negative duration', () => {
  const start = 1_700_000_000_000;
  const tracker = createCallHeartbeatTracker(start);

  tracker.tick(start + 30_000, false);
  const res = tracker.tick(start + 10_000, false);

  assert.equal(res.sleepDetected, false);
  assert.equal(res.activeDurationSeconds, 30);
});
