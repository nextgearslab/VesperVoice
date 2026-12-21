import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFullBackupPayload,
  parseAndValidateBackupJson,
} from './backupTransfer.ts';
import {
  buildSidebarSections,
  COLLAPSED_GROUPS_STORAGE_KEY,
  collectUniqueGroupNames,
  getGroupQuickPickSuggestions,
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
  normalizePersonaGroupName,
  normalizePersonaSidebarNote,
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
  assert.equal(result.activeCallPersona, null);
  assert.equal(result.flatPersonas.length, 2);
});

test('buildSidebarSections separates active call, Pinned, case-insensitive groups, and Ungrouped', () => {
  const personas = [
    makePersona({ id: 'call', name: 'Devin Live', groupName: 'Serious', lastMessageAt: '2026-12-20T10:00:00Z' }),
    makePersona({ id: 'pin1', name: 'Maya', pinned: true, groupName: 'Serious' }),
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
  assert.equal(result.activeCallPersona?.id, 'call');
  assert.deepEqual(
    result.sections.map((s) => ({
      key: s.key,
      kind: s.kind,
      ids: s.personas.map((p) => p.id),
    })),
    [
      { key: PINNED_SECTION_KEY, kind: 'pinned', ids: ['pin1'] },
      { key: 'serious', kind: 'group', ids: ['s1', 's2'] },
      { key: 'tests', kind: 'group', ids: ['t1'] },
      { key: UNGROUPED_SECTION_KEY, kind: 'ungrouped', ids: ['u1'] },
    ]
  );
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
