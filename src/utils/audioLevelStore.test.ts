import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAudioLevelStore,
  ZERO_AUDIO_LEVELS,
} from './audioLevelStore.ts';

test('audioLevelStore starts at shared ZERO_AUDIO_LEVELS and stays referentially stable', () => {
  const store = createAudioLevelStore();
  assert.equal(store.getSnapshot(), ZERO_AUDIO_LEVELS);

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  // Setting zero/false again is a no-op
  store.setUserLevel(0, false);
  store.setModelLevel(0);
  store.reset();
  assert.equal(notifications, 0);
  assert.equal(store.getSnapshot(), ZERO_AUDIO_LEVELS);

  unsub();
});

test('audioLevelStore clamps values, deduplicates unchanged updates, and returns to ZERO_AUDIO_LEVELS', () => {
  const store = createAudioLevelStore();
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.setUserLevel(0.42, false);
  const snap1 = store.getSnapshot();
  assert.deepEqual(snap1, { userLevel: 0.42, userClipping: false, modelLevel: 0 });
  assert.equal(notifications, 1);

  // Exact same values do not emit or replace snapshot reference
  store.setUserLevel(0.42, false);
  assert.equal(store.getSnapshot(), snap1);
  assert.equal(notifications, 1);

  // Out-of-range values clamp cleanly
  store.setUserLevel(1.8, true);
  assert.deepEqual(store.getSnapshot(), { userLevel: 1, userClipping: true, modelLevel: 0 });
  assert.equal(notifications, 2);

  store.setModelLevel(-0.5);
  assert.equal(notifications, 2);

  store.setModelLevel(0.75);
  assert.deepEqual(store.getSnapshot(), { userLevel: 1, userClipping: true, modelLevel: 0.75 });
  assert.equal(notifications, 3);

  // Returning all fields to zero collapses back to shared ZERO_AUDIO_LEVELS
  store.setUserLevel(0, false);
  store.setModelLevel(0);
  assert.equal(store.getSnapshot(), ZERO_AUDIO_LEVELS);
  assert.equal(notifications, 5);

  unsub();
  store.setModelLevel(0.5);
  assert.equal(notifications, 5);
});

test('audioLevelStore reset notifies subscribers only when non-zero', () => {
  const store = createAudioLevelStore();
  let notifications = 0;
  store.subscribe(() => {
    notifications += 1;
  });

  store.setModelLevel(0.3);
  assert.equal(notifications, 1);

  store.reset();
  assert.equal(store.getSnapshot(), ZERO_AUDIO_LEVELS);
  assert.equal(notifications, 2);

  store.reset();
  assert.equal(notifications, 2);
});
