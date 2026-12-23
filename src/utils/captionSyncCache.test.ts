import assert from 'node:assert/strict';
import test from 'node:test';
import { selectDirtyPersonasForCaptionSync } from './captionSyncCache.ts';

test('selectDirtyPersonasForCaptionSync skips unchanged references and prunes deleted personas', () => {
  const capA = [{ id: 'a1' }];
  const capB = [{ id: 'b1' }];
  const capC = [{ id: 'c1' }];

  const first = selectDirtyPersonasForCaptionSync(
    [
      { id: 'a', captions: capA },
      { id: 'b', captions: capB },
    ],
    new Map()
  );
  assert.deepEqual(
    first.dirtyPersonas.map((p) => p.id),
    ['a', 'b']
  );

  // Second pass with identical refs: nothing dirty
  const second = selectDirtyPersonasForCaptionSync(
    [
      { id: 'a', captions: capA },
      { id: 'b', captions: capB },
    ],
    first.nextCaptionRefs
  );
  assert.equal(second.dirtyPersonas.length, 0);

  // Third pass: 'a' unchanged, 'b' mutated, 'c' added, 'a' stays cached
  const capBNext = [...capB, { id: 'b2' }];
  const third = selectDirtyPersonasForCaptionSync(
    [
      { id: 'a', captions: capA },
      { id: 'b', captions: capBNext },
      { id: 'c', captions: capC },
    ],
    second.nextCaptionRefs
  );
  assert.deepEqual(
    third.dirtyPersonas.map((p) => p.id),
    ['b', 'c']
  );

  // Fourth pass: 'b' deleted -> removed from nextCaptionRefs
  const fourth = selectDirtyPersonasForCaptionSync(
    [
      { id: 'a', captions: capA },
      { id: 'c', captions: capC },
    ],
    third.nextCaptionRefs
  );
  assert.equal(fourth.dirtyPersonas.length, 0);
  assert.equal(fourth.nextCaptionRefs.has('b'), false);
  assert.equal(fourth.nextCaptionRefs.has('a'), true);
  assert.equal(fourth.nextCaptionRefs.has('c'), true);
});
