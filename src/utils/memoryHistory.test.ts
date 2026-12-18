import assert from 'node:assert/strict';
import test from 'node:test';
import {
  enforcePersonaMemoryBudgetWithDropped,
  parseMemoryConsolidationPayload,
  serializeMemoryItemsToContent,
} from './memoryHelpers.ts';
import type { MemoryItem } from './memoryHelpers.ts';
import {
  buildRestoreSnapshotPlan,
  createPersonaMemorySnapshot,
  diffMemoryItems,
  formatSnapshotTimestamp,
  getLatestSnapshotDropSummary,
  getSnapshotReasonMeta,
  MAX_MEMORY_SNAPSHOTS,
  pruneMemorySnapshots,
  resolveConsolidationSnapshotReason,
  sanitizeMemorySnapshot,
} from './memoryHistory.ts';
import type { PersonaMemorySnapshot } from './memoryHistory.ts';
import {
  loadLocalMemoryStore,
  resetPersonaMemoryInStore,
  saveLocalMemoryStore,
} from './memoryStorage.ts';

function makeItem(overrides: Partial<MemoryItem> & { id: string; text: string }): MemoryItem {
  return {
    createdAt: '2026-12-10T12:00:00.000Z',
    lastReinforcedAt: '2026-12-10T12:00:00.000Z',
    mentions: 1,
    pinned: false,
    ...overrides,
  };
}

function createMemoryStorageMock() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('diffMemoryItems classifies added, removed, and modified by id first then normalized text fallback', () => {
  const prev: MemoryItem[] = [
    makeItem({ id: 'm_1', text: 'Uses React 19 and Vite 8', mentions: 2 }),
    makeItem({ id: 'm_2', text: 'Lives in Seattle', mentions: 1 }),
    makeItem({ id: 'm_3', text: 'Prefers dark mode UI.' }),
    makeItem({ id: 'm_4', text: 'Builds mechanical keyboards' }),
  ];

  const next: MemoryItem[] = [
    makeItem({ id: 'm_1', text: 'Uses React 19, Vite 8, and Tailwind v4', mentions: 3 }), // modified by id
    // m_2 removed
    makeItem({ id: 'm_recreated', text: 'prefers dark mode ui' }), // matched via normalized text fallback -> text differs only in casing/punct -> modified
    makeItem({ id: 'm_4', text: 'Builds mechanical keyboards', mentions: 4 }), // unchanged text/pin -> ignored!
    makeItem({ id: 'm_5', text: 'Plays Elden Ring on weekends' }), // added
  ];

  const diff = diffMemoryItems(prev, next, { source: 'consolidation' });

  assert.equal(diff.hasChanges, true);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.added[0].text, 'Plays Elden Ring on weekends');

  assert.equal(diff.removedCount, 1);
  assert.equal(diff.removed[0].id, 'm_2');
  assert.equal(diff.removed[0].text, 'Lives in Seattle');
  assert.equal(diff.removed[0].cause, 'distiller');

  assert.equal(diff.modifiedCount, 2);
  assert.equal(diff.modified[0].id, 'm_1');
  assert.equal(diff.modified[0].before, 'Uses React 19 and Vite 8');
  assert.equal(diff.modified[0].after, 'Uses React 19, Vite 8, and Tailwind v4');
  assert.equal(diff.modified[1].before, 'Prefers dark mode UI.');
  assert.equal(diff.modified[1].after, 'prefers dark mode ui');
});

test('diffMemoryItems ignores pure metadata-only bumps (mentions/lastReinforcedAt) and skips empty snapshots', () => {
  const prev: MemoryItem[] = [
    makeItem({
      id: 'm_1',
      text: 'Main DAW is FL Studio',
      mentions: 1,
      lastReinforcedAt: '2026-12-10T12:00:00.000Z',
      pinned: true,
    }),
    makeItem({
      id: 'm_2',
      text: 'Has a dog named Pixel',
      mentions: 2,
      lastReinforcedAt: '2026-12-11T12:00:00.000Z',
      pinned: false,
    }),
  ];

  const next: MemoryItem[] = [
    makeItem({
      id: 'm_1',
      text: 'Main DAW is FL Studio',
      mentions: 2,
      lastReinforcedAt: '2026-12-18T15:00:00.000Z',
      pinned: true,
    }),
    makeItem({
      id: 'm_new_id_same_text',
      text: 'Has a dog named Pixel',
      mentions: 3,
      lastReinforcedAt: '2026-12-18T15:00:00.000Z',
      pinned: false,
    }),
  ];

  const diff = diffMemoryItems(prev, next, { source: 'consolidation' });
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.addedCount, 0);
  assert.equal(diff.removedCount, 0);
  assert.equal(diff.modifiedCount, 0);

  const snapshot = createPersonaMemorySnapshot({
    id: 'snap-empty',
    personaId: 'p-1',
    reason: 'auto',
    prevContent: serializeMemoryItemsToContent(prev),
    prevItems: prev,
    nextItems: next,
    source: 'consolidation',
  });
  assert.equal(snapshot, null);
});

test('diffMemoryItems records pin/unpin changes cleanly without treating them as removals', () => {
  const prev = [makeItem({ id: 'm_1', text: 'Prefers concise voice replies', pinned: false })];
  const next = [makeItem({ id: 'm_1', text: 'Prefers concise voice replies', pinned: true })];

  const diff = diffMemoryItems(prev, next, { source: 'manual' });
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.addedCount, 0);
  assert.equal(diff.removedCount, 0);
  assert.equal(diff.modifiedCount, 1);
  assert.deepEqual(diff.modified[0], {
    id: 'm_1',
    before: 'Prefers concise voice replies',
    after: 'Prefers concise voice replies',
    pinChange: 'pinned',
  });
});

test('compaction drop detection distinguishes pushed-out compaction items from distiller drops', () => {
  const longFact = (label: string) =>
    `${label}: ${Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ')}`;

  const existing: MemoryItem[] = [
    makeItem({
      id: 'm_pinned',
      text: longFact('Pinned core fact'),
      pinned: true,
      mentions: 1,
      lastReinforcedAt: '2026-12-01T10:00:00.000Z',
    }),
    makeItem({
      id: 'm_old_oneoff',
      text: longFact('Old one-off fact'),
      pinned: false,
      mentions: 1,
      lastReinforcedAt: '2026-12-02T10:00:00.000Z',
    }),
    ...Array.from({ length: 8 }, (_, idx) =>
      makeItem({
        id: `m_freq_${idx}`,
        text: longFact(`Frequent topic ${idx}`),
        pinned: false,
        mentions: 5,
        lastReinforcedAt: '2026-12-17T10:00:00.000Z',
      })
    ),
  ];

  // Verify budget helper reports dropped items accurately
  const budget = enforcePersonaMemoryBudgetWithDropped(existing, 400, 3200);
  assert.ok(budget.dropped.some((item) => item.id === 'm_old_oneoff'));
  assert.ok(budget.kept.some((item) => item.id === 'm_pinned'));

  // Verify parseMemoryConsolidationPayload surfaces compactedItemIds and promotes reason to 'compaction'
  const payload = JSON.stringify({
    personaMemoryItems: existing.map((item) => ({
      id: item.id,
      text: item.text,
      reinforced: false,
    })),
    globalMemory: null,
    callSummary: 'Reviewed ongoing projects.',
  });

  const parsed = parseMemoryConsolidationPayload(payload, '', {
    existingPersonaItems: existing,
    now: '2026-12-18T15:00:00.000Z',
  });

  assert.ok((parsed.compactedItemIds ?? []).includes('m_old_oneoff'));

  const diff = diffMemoryItems(existing, parsed.personaItems, {
    compactedIds: parsed.compactedItemIds,
    source: 'consolidation',
  });
  assert.ok(diff.compactionRemovedCount >= 1);
  assert.equal(
    diff.removed.find((r) => r.id === 'm_old_oneoff')?.cause,
    'compaction'
  );
  assert.equal(resolveConsolidationSnapshotReason('auto', diff), 'compaction');
});

test('pruneMemorySnapshots caps retention to latest 15 newest-first', () => {
  const snapshots: PersonaMemorySnapshot[] = Array.from({ length: 22 }, (_, i) => {
    const minute = String(i).padStart(2, '0');
    return {
      id: `snap-${i}`,
      personaId: 'p-1',
      reason: 'auto',
      content: `- Fact ${i}`,
      items: [makeItem({ id: `m_${i}`, text: `Fact ${i}` })],
      added: [{ id: `m_${i}`, text: `Fact ${i}` }],
      removed: [],
      modified: [],
      addedCount: 1,
      removedCount: 0,
      modifiedCount: 0,
      wordCount: 2,
      createdAt: `2026-12-18T12:${minute}:00.000Z`,
    };
  });

  const pruned = pruneMemorySnapshots(snapshots);
  assert.equal(pruned.length, MAX_MEMORY_SNAPSHOTS);
  assert.equal(MAX_MEMORY_SNAPSHOTS, 15);
  assert.equal(pruned[0].id, 'snap-21');
  assert.equal(pruned[14].id, 'snap-7');
});

test('buildRestoreSnapshotPlan saves a restore backup of current state first and supports double-restore undo', () => {
  const stateA = [
    makeItem({ id: 'm_1', text: 'Uses Windows PC and S25 Ultra', pinned: true, mentions: 3 }),
    makeItem({ id: 'm_2', text: 'Likes sci-fi movies', pinned: false, mentions: 2 }),
  ];
  const contentA = serializeMemoryItemsToContent(stateA);

  const stateB = [
    makeItem({ id: 'm_1', text: 'Uses Windows PC and S25 Ultra', pinned: true, mentions: 3 }),
    makeItem({ id: 'm_3', text: 'Hallucinated wrong fact', pinned: false, mentions: 1 }),
  ];
  const contentB = serializeMemoryItemsToContent(stateB);

  // Bad Auto update happened: State A -> State B, saving pre-mutation backup of State A
  const badAutoSnap = createPersonaMemorySnapshot({
    id: 'snap-auto-1',
    personaId: 'p-1',
    reason: 'auto',
    prevContent: contentA,
    prevItems: stateA,
    nextItems: stateB,
    createdAt: '2026-12-18T14:00:00.000Z',
    source: 'consolidation',
  });
  assert.ok(badAutoSnap);
  assert.equal(badAutoSnap.content, contentA);
  assert.equal(badAutoSnap.removedCount, 1);
  assert.equal(badAutoSnap.addedCount, 1);

  // Restore 1: Revert State B -> State A
  const plan1 = buildRestoreSnapshotPlan({
    personaId: 'p-1',
    currentContent: contentB,
    currentItems: stateB,
    targetSnapshot: badAutoSnap,
    existingSnapshots: [badAutoSnap],
    backupSnapshotId: 'snap-restore-backup-1',
    now: '2026-12-18T14:05:00.000Z',
  });

  assert.equal(plan1.changed, true);
  assert.equal(plan1.restoredContent, contentA);
  assert.deepEqual(
    plan1.restoredItems.map((i) => i.text),
    ['Uses Windows PC and S25 Ultra', 'Likes sci-fi movies']
  );
  assert.ok(plan1.backupSnapshot);
  assert.equal(plan1.backupSnapshot.reason, 'restore');
  assert.equal(plan1.backupSnapshot.content, contentB);
  assert.equal(plan1.nextSnapshots[0].id, 'snap-restore-backup-1');
  assert.equal(plan1.nextSnapshots.length, 2);

  // Restore 2 (Undo the Restore!): Restore the `'restore'` backup to bring State B back verbatim
  const plan2 = buildRestoreSnapshotPlan({
    personaId: 'p-1',
    currentContent: plan1.restoredContent,
    currentItems: plan1.restoredItems,
    targetSnapshot: plan1.backupSnapshot,
    existingSnapshots: plan1.nextSnapshots,
    backupSnapshotId: 'snap-restore-backup-2',
    now: '2026-12-18T14:06:00.000Z',
  });

  assert.equal(plan2.changed, true);
  assert.equal(plan2.restoredContent, contentB);
  assert.deepEqual(
    plan2.restoredItems.map((i) => i.text),
    ['Uses Windows PC and S25 Ultra', 'Hallucinated wrong fact']
  );
  assert.equal(plan2.backupSnapshot?.content, contentA);
  assert.equal(plan2.nextSnapshots[0].id, 'snap-restore-backup-2');
});

test('local memory storage persists bounded snapshots and Full Reset clears persona snapshots cleanly', () => {
  const storage = createMemoryStorageMock();
  const snap = createPersonaMemorySnapshot({
    id: 'snap-local-1',
    personaId: 'p-1',
    reason: 'edit',
    prevContent: '- Old fact',
    prevItems: [makeItem({ id: 'm_1', text: 'Old fact' })],
    nextItems: [makeItem({ id: 'm_1', text: 'Updated fact' })],
    createdAt: '2026-12-18T14:00:00.000Z',
    source: 'manual',
  });
  assert.ok(snap);

  const saved = saveLocalMemoryStore(
    {
      global: { content: '- Global fact', updatedAt: '2026-12-18T14:00:00.000Z' },
      byPersona: {
        'p-1': {
          memory: {
            personaId: 'p-1',
            content: '- Updated fact',
            items: [makeItem({ id: 'm_1', text: 'Updated fact' })],
            memoryEnabled: true,
            autoUpdate: true,
            useGlobalMemory: true,
            injectRecaps: false,
            updatedAt: '2026-12-18T14:00:00.000Z',
          },
          summaries: [],
          snapshots: [snap],
        },
      },
    },
    storage
  );

  const loaded = loadLocalMemoryStore(storage);
  assert.equal(loaded.byPersona['p-1']?.snapshots?.length, 1);
  assert.equal(loaded.byPersona['p-1']?.snapshots?.[0].id, 'snap-local-1');

  const afterReset = resetPersonaMemoryInStore(saved, 'p-1');
  assert.equal(afterReset.byPersona['p-1']?.memory.content, '');
  assert.deepEqual(afterReset.byPersona['p-1']?.snapshots, []);
  assert.equal(afterReset.global.content, '- Global fact');
});

test('snapshot drop indicator, reason metadata, sanitizer, and timestamp formatter behave cleanly', () => {
  const autoDropSnap = sanitizeMemorySnapshot({
    id: 's-1',
    persona_id: 'p-1',
    reason: 'compaction',
    content: '- Dropped fact',
    items_json: [makeItem({ id: 'm_1', text: 'Dropped fact' })],
    added_json: [],
    removed_json: [{ id: 'm_1', text: 'Dropped fact', cause: 'compaction' }],
    modified_json: [],
    word_count: 2,
    created_at: '2026-12-18T19:30:00.000Z',
  });
  assert.ok(autoDropSnap);
  assert.equal(autoDropSnap.removedCount, 1);

  const dropSummary = getLatestSnapshotDropSummary([autoDropSnap]);
  assert.equal(dropSummary.hasRecentDrops, true);
  assert.equal(dropSummary.removedCount, 1);
  assert.equal(dropSummary.compactionRemovedCount, 1);

  // Restores should clear the warning dot even if restore itself removed bad items
  const restoreSnap: PersonaMemorySnapshot = {
    ...autoDropSnap,
    id: 's-2',
    reason: 'restore',
  };
  assert.equal(getLatestSnapshotDropSummary([restoreSnap]).hasRecentDrops, false);

  assert.equal(getSnapshotReasonMeta('compaction').label, 'Compaction');
  assert.equal(getSnapshotReasonMeta('checkpoint').label, 'Checkpoint');
  assert.equal(getSnapshotReasonMeta('restore').label, 'Restore');

  const formatted = formatSnapshotTimestamp(
    '2026-12-18T19:30:00.000Z',
    '2026-12-18T19:35:00.000Z',
    'America/New_York'
  );
  assert.equal(formatted.relative, '5m ago');
  assert.match(formatted.localLabel, /2:30 PM/);
  assert.match(formatted.compactLabel, /5m ago · 2:30 PM/);
});
