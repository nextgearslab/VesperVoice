import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFullBackupPayload,
  parseAndValidateBackupJson,
} from './backupTransfer.ts';
import {
  applyGroupUpdatesToStore,
  buildSidebarSections,
  clampContextMenuPosition,
  COLLAPSED_GROUPS_STORAGE_KEY,
  collectUniqueGroupNames,
  computeBatchGroupAssignmentUpdates,
  computeGroupRenameUpdates,
  computeUngroupAllUpdates,
  getGroupQuickPickSuggestions,
  getOrganizerQuickPickGroups,
  loadCollapsedGroups,
  PINNED_SECTION_KEY,
  saveCollapsedGroups,
  UNGROUPED_SECTION_KEY,
} from './personaGroups.ts';
import { filterPersonasByQuery } from './personaSorting.ts';
import {
  buildClonedPersona,
  duplicatePersonaInStore,
  MAX_PERSONA_GROUP_CHARS,
  MAX_PERSONA_NOTE_CHARS,
  MAX_PERSONA_VIBE_PROMPT_CHARS,
  normalizePersonaGroupName,
  normalizePersonaSidebarNote,
  normalizePersonaVibePrompt,
  STARTER_PERSONA_GROUPS,
  updatePersonaInStore,
} from './personaStorage.ts';
import type { Persona } from './personaStorage.ts';
import type { StorageLike } from './settingsStorage.ts';

function makePersona(overrides: Partial<Persona> & { id: string; name: string }): Persona {
  return {
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Test prompt',
    captions: [],
    resumptionHandle: null,
    ...overrides,
  };
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('normalizePersonaGroupName and normalizePersonaSidebarNote trim, collapse whitespace, and cap length', () => {
  assert.equal(normalizePersonaGroupName('   '), null);
  assert.equal(normalizePersonaGroupName(null), null);
  assert.equal(normalizePersonaGroupName('  Serious   Work  '), 'Serious Work');
  assert.equal(
    normalizePersonaGroupName('A'.repeat(MAX_PERSONA_GROUP_CHARS + 10))?.length,
    MAX_PERSONA_GROUP_CHARS
  );

  assert.equal(normalizePersonaSidebarNote('  '), null);
  assert.equal(normalizePersonaSidebarNote('  Comm   coach '), 'Comm coach');
  assert.equal(
    normalizePersonaSidebarNote('N'.repeat(MAX_PERSONA_NOTE_CHARS + 12))?.length,
    MAX_PERSONA_NOTE_CHARS
  );
});

test('collectUniqueGroupNames deduplicates case-insensitively and sorts alphabetically', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'Tests' }),
    makePersona({ id: '2', name: 'B', groupName: 'serious' }),
    makePersona({ id: '3', name: 'C', groupName: 'Serious' }),
    makePersona({ id: '4', name: 'D', groupName: 'General' }),
    makePersona({ id: '5', name: 'E', groupName: null }),
  ];
  assert.deepEqual(collectUniqueGroupNames(personas), ['General', 'serious', 'Tests']);
});

test('getGroupQuickPickSuggestions falls back to starter groups when none exist', () => {
  const emptyList = [makePersona({ id: '1', name: 'Maya' })];
  assert.deepEqual(getGroupQuickPickSuggestions(emptyList), [...STARTER_PERSONA_GROUPS]);

  const groupedList = [
    makePersona({ id: '1', name: 'Maya', groupName: 'Work' }),
    makePersona({ id: '2', name: 'Kai', groupName: 'Banter' }),
  ];
  assert.deepEqual(getGroupQuickPickSuggestions(groupedList), ['Banter', 'Work']);
});

test('buildSidebarSections keeps flat list when no persona has a groupName', () => {
  const personas = [
    makePersona({ id: '1', name: 'Maya', pinned: true }),
    makePersona({ id: '2', name: 'Devin' }),
  ];
  const result = buildSidebarSections(personas, {
    allPersonas: personas,
    callPersonaId: '2',
    isCallActive: true,
  });
  assert.equal(result.hasAnyGroups, false);
  assert.equal(result.sections.length, 0);
  assert.equal(result.activeCallSectionKey, null);
  assert.equal(result.flatPersonas.length, 2);
});

test('buildSidebarSections keeps active-call persona inside its home folder without shrinking folder counts', () => {
  const personas = [
    makePersona({ id: 'call', name: 'Devin Live', groupName: 'Serious', lastMessageAt: '2026-12-20T10:00:00Z' }),
    makePersona({ id: 'pin1', name: 'Maya', pinned: true, groupName: 'Serious', isLocked: true }),
    makePersona({ id: 's1', name: 'Coach', groupName: 'Serious' }),
    makePersona({ id: 's2', name: 'Analyst', groupName: 'serious' }),
    makePersona({ id: 't1', name: 'Tester', groupName: 'Tests' }),
    makePersona({ id: 'u1', name: 'Loose' }),
  ];

  const result = buildSidebarSections(personas, {
    allPersonas: personas,
    callPersonaId: 'call',
    isCallActive: true,
  });

  assert.equal(result.hasAnyGroups, true);
  assert.equal(result.activeCallSectionKey, 'serious');
  assert.deepEqual(
    result.sections.map((s) => ({
      key: s.key,
      kind: s.kind,
      hasActiveCall: s.hasActiveCall,
      ids: s.personas.map((p) => p.id),
    })),
    [
      { key: PINNED_SECTION_KEY, kind: 'pinned', hasActiveCall: false, ids: ['pin1'] },
      { key: 'serious', kind: 'group', hasActiveCall: true, ids: ['call', 's1', 's2'] },
      { key: 'tests', kind: 'group', hasActiveCall: false, ids: ['t1'] },
      { key: UNGROUPED_SECTION_KEY, kind: 'ungrouped', hasActiveCall: false, ids: ['u1'] },
    ]
  );

  // Also verify locked pinned persona stays inside Pinned with hasActiveCall: true
  const pinnedCallResult = buildSidebarSections(personas, {
    allPersonas: personas,
    callPersonaId: 'pin1',
    isCallActive: true,
  });
  assert.equal(pinnedCallResult.activeCallSectionKey, PINNED_SECTION_KEY);
  assert.equal(pinnedCallResult.sections[0].hasActiveCall, true);
  assert.deepEqual(pinnedCallResult.sections[0].personas.map((p) => p.id), ['pin1']);
});

test('filterPersonasByQuery matches name, groupName, sidebarNote, and voiceName', () => {
  const personas = [
    makePersona({ id: '1', name: 'Devin', voiceName: 'Orus', groupName: 'Serious', sidebarNote: 'Comm coach' }),
    makePersona({ id: '2', name: 'Kai', voiceName: 'Puck', groupName: 'Troll', sidebarNote: 'Roast buddy' }),
  ];
  assert.deepEqual(filterPersonasByQuery(personas, 'serious').map((p) => p.id), ['1']);
  assert.deepEqual(filterPersonasByQuery(personas, 'roast').map((p) => p.id), ['2']);
  assert.deepEqual(filterPersonasByQuery(personas, 'orus').map((p) => p.id), ['1']);
  assert.deepEqual(filterPersonasByQuery(personas, 'kai').map((p) => p.id), ['2']);
});

test('loadCollapsedGroups and saveCollapsedGroups persist lowercased keys safely', () => {
  const storage = createMemoryStorage();
  saveCollapsedGroups(['Serious', '  TESTS ', 'serious'], storage);
  const loaded = loadCollapsedGroups(storage);
  assert.deepEqual(Array.from(loaded).sort(), ['serious', 'tests']);
  assert.equal(storage.getItem(COLLAPSED_GROUPS_STORAGE_KEY), '["serious","tests"]');
});

test('buildClonedPersona and duplicatePersonaInStore copy groupName/sidebarNote and force isLocked = false', () => {
  const source = makePersona({
    id: 'src',
    name: 'Devin',
    groupName: 'Serious',
    sidebarNote: 'Comm coach',
    isLocked: true,
  });

  const cloned = buildClonedPersona(source, { existingNames: ['Devin'] });
  assert.equal(cloned.groupName, 'Serious');
  assert.equal(cloned.sidebarNote, 'Comm coach');
  assert.equal(cloned.isLocked, false);

  const dupState = duplicatePersonaInStore({ personas: [source], activePersonaId: 'src' }, 'src');
  const duplicated = dupState.personas.find((p) => p.id === dupState.activePersonaId);
  assert.equal(duplicated?.groupName, 'Serious');
  assert.equal(duplicated?.sidebarNote, 'Comm coach');
  assert.equal(duplicated?.isLocked, false);
});

test('updatePersonaInStore preserves isLocked when omitted and clears group/note when null', () => {
  const source = makePersona({
    id: 'src',
    name: 'Devin',
    groupName: 'Serious',
    sidebarNote: 'Comm coach',
    isLocked: true,
  });
  const edited = updatePersonaInStore({ personas: [source], activePersonaId: 'src' }, 'src', {
    name: 'Devin v2',
    groupName: null,
    sidebarNote: '',
  }).personas[0];
  assert.equal(edited.name, 'Devin v2');
  assert.equal(edited.isLocked, true);
  assert.equal(edited.groupName, undefined);
  assert.equal(edited.sidebarNote, undefined);
});

test('backupTransfer round-trips groupName, sidebarNote, and isLocked', () => {
  const source = makePersona({
    id: 'src',
    name: 'Devin',
    groupName: 'Serious',
    sidebarNote: 'Comm coach',
    isLocked: true,
  });
  const payload = buildFullBackupPayload({ personas: [source], activePersonaId: 'src' });
  const parsed = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.personas[0].groupName, 'Serious');
    assert.equal(parsed.personas[0].sidebarNote, 'Comm coach');
    assert.equal(parsed.personas[0].isLocked, true);
  }
});

test('getOrganizerQuickPickGroups combines starters and existing groups without duplicates', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'serious' }),
    makePersona({ id: '2', name: 'B', groupName: 'Work' }),
    makePersona({ id: '3', name: 'C', groupName: 'Tests' }),
  ];
  assert.deepEqual(getOrganizerQuickPickGroups(personas), [
    'Serious',
    'General',
    'Troll',
    'Tests',
    'Work',
  ]);
});

test('computeBatchGroupAssignmentUpdates assign mode updates only selected personas', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'Serious', isLocked: true }),
    makePersona({ id: '2', name: 'B', groupName: 'Tests' }),
    makePersona({ id: '3', name: 'C', groupName: null }),
  ];
  const updates = computeBatchGroupAssignmentUpdates(personas, '  Tests  ', ['1', '2', '3']);
  assert.deepEqual(updates, [
    { id: '1', groupName: 'Tests' },
    { id: '3', groupName: 'Tests' },
  ]);
  for (const update of updates) {
    assert.equal('isLocked' in update, false);
  }
});

test('computeBatchGroupAssignmentUpdates sync_members mode ungroups unchecked former members and supports rename', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'Tests', isLocked: true }),
    makePersona({ id: '2', name: 'B', groupName: 'tests' }),
    makePersona({ id: '3', name: 'C', groupName: 'Serious' }),
    makePersona({ id: '4', name: 'D', groupName: null }),
  ];
  const updates = computeBatchGroupAssignmentUpdates(personas, 'QA Bots', ['1', '4'], {
    mode: 'sync_members',
    originalGroupName: 'Tests',
  });
  assert.deepEqual(updates, [
    { id: '1', groupName: 'QA Bots' },
    { id: '2', groupName: null },
    { id: '4', groupName: 'QA Bots' },
  ]);
});

test('computeGroupRenameUpdates renames case-insensitive matches and supports casing-only updates', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'tests' }),
    makePersona({ id: '2', name: 'B', groupName: 'Tests' }),
    makePersona({ id: '3', name: 'C', groupName: 'Serious' }),
  ];
  assert.deepEqual(computeGroupRenameUpdates(personas, 'tests', 'Tests'), [
    { id: '1', groupName: 'Tests' },
  ]);
  assert.deepEqual(computeGroupRenameUpdates(personas, 'Tests', 'QA'), [
    { id: '1', groupName: 'QA' },
    { id: '2', groupName: 'QA' },
  ]);
  assert.deepEqual(computeGroupRenameUpdates(personas, 'Tests', '   '), []);
});

test('computeUngroupAllUpdates clears matching groupName without touching others', () => {
  const personas = [
    makePersona({ id: '1', name: 'A', groupName: 'Tests', isLocked: true }),
    makePersona({ id: '2', name: 'B', groupName: 'tests' }),
    makePersona({ id: '3', name: 'C', groupName: 'Serious' }),
  ];
  assert.deepEqual(computeUngroupAllUpdates(personas, 'TESTS'), [
    { id: '1', groupName: null },
    { id: '2', groupName: null },
  ]);
});

test('applyGroupUpdatesToStore updates groups in batch and never unsets isLocked', () => {
  const initialState = {
    personas: [
      makePersona({ id: '1', name: 'Maya', groupName: 'Serious', isLocked: true }),
      makePersona({ id: '2', name: 'Tester', groupName: null, isLocked: false }),
      makePersona({ id: '3', name: 'Kai', groupName: 'Troll', isLocked: true }),
    ],
    activePersonaId: '1',
  };
  const next = applyGroupUpdatesToStore(initialState, [
    { id: '1', groupName: null },
    { id: '2', groupName: 'Tests' },
    { id: '3', groupName: 'Serious' },
  ]);
  assert.equal(next.personas[0].groupName, undefined);
  assert.equal(next.personas[0].isLocked, true);
  assert.equal(next.personas[1].groupName, 'Tests');
  assert.equal(Boolean(next.personas[1].isLocked), false);
  assert.equal(next.personas[2].groupName, 'Serious');
  assert.equal(next.personas[2].isLocked, true);
});

test('clampContextMenuPosition clamps bottom/right overflow and respects margins', () => {
  assert.deepEqual(
    clampContextMenuPosition({
      x: 1200,
      y: 780,
      menuWidth: 230,
      menuHeight: 360,
      viewportWidth: 1280,
      viewportHeight: 800,
      margin: 8,
    }),
    { left: 1042, top: 432 }
  );
  assert.deepEqual(
    clampContextMenuPosition({
      x: -20,
      y: -10,
      menuWidth: 230,
      menuHeight: 360,
      viewportWidth: 360,
      viewportHeight: 740,
      margin: 8,
    }),
    { left: 8, top: 8 }
  );
});

test('normalizePersonaVibePrompt trims, converts empty/non-string to null, and caps at 600 chars', () => {
  assert.equal(normalizePersonaVibePrompt(undefined), null);
  assert.equal(normalizePersonaVibePrompt(null), null);
  assert.equal(normalizePersonaVibePrompt(42), null);
  assert.equal(normalizePersonaVibePrompt('   \n\t  '), null);
  assert.equal(
    normalizePersonaVibePrompt('  Dry late-night film nerd who roasts bad pacing  '),
    'Dry late-night film nerd who roasts bad pacing'
  );
  const long = 'V'.repeat(MAX_PERSONA_VIBE_PROMPT_CHARS + 50);
  assert.equal(normalizePersonaVibePrompt(long)?.length, MAX_PERSONA_VIBE_PROMPT_CHARS);
});

test('vibePrompt is preserved on omitted updates, cleared on explicit null, cloned, and round-trips through backups', () => {
  const originalVibe = 'Sharp interview coach who asks one hard follow-up at a time.';
  const source = makePersona({
    id: 'p-vibe',
    name: 'Coach',
    groupName: 'Serious',
    sidebarNote: 'Prep',
    vibePrompt: originalVibe,
    isLocked: true,
  });

  // Omitted vibePrompt preserves existing value
  const movedGroup = updatePersonaInStore(
    { personas: [source], activePersonaId: source.id },
    source.id,
    { groupName: 'General' }
  );
  assert.equal(movedGroup.personas[0].vibePrompt, originalVibe);
  assert.equal(movedGroup.personas[0].isLocked, true);

  // Explicit null or whitespace clears vibePrompt
  const cleared = updatePersonaInStore(movedGroup, source.id, { vibePrompt: '   ' });
  assert.equal(cleared.personas[0].vibePrompt, undefined);

  // buildClonedPersona and duplicatePersonaInStore copy vibePrompt
  const cloned = buildClonedPersona(source, { existingNames: [source.name] });
  assert.equal(cloned.vibePrompt, originalVibe);
  assert.equal(cloned.isLocked, false);

  const dupedStore = duplicatePersonaInStore(
    { personas: [source], activePersonaId: source.id },
    source.id
  );
  assert.equal(dupedStore.personas[1].vibePrompt, originalVibe);
  assert.equal(dupedStore.personas[1].isLocked, false);

  // Backup export/import round-trips vibePrompt cleanly
  const payload = buildFullBackupPayload({
    personas: [source],
    activePersonaId: source.id,
  });
  assert.equal(payload.personas[0].vibePrompt, originalVibe);
  const parsed = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.personas[0].vibePrompt, originalVibe);
  }
});
