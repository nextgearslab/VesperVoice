import assert from 'node:assert/strict';
import test from 'node:test';
import { createCallDurationStore } from './callDurationStore.ts';

test('callDurationStore clamps to non-negative integers and deduplicates no-op writes', () => {
  const store = createCallDurationStore();
  assert.equal(store.getSnapshot(), 0);

  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.setSeconds(-10);
  store.setSeconds(0.9);
  assert.equal(store.getSnapshot(), 0);
  assert.equal(notifications, 0);

  store.setSeconds(12.8);
  assert.equal(store.getSnapshot(), 12);
  assert.equal(notifications, 1);

  store.setSeconds(12.2);
  assert.equal(store.getSnapshot(), 12);
  assert.equal(notifications, 1);

  store.increment();
  assert.equal(store.getSnapshot(), 13);
  assert.equal(notifications, 2);

  store.reset();
  assert.equal(store.getSnapshot(), 0);
  assert.equal(notifications, 3);

  store.reset();
  assert.equal(notifications, 3);

  unsub();
  store.increment();
  assert.equal(notifications, 3);
});
