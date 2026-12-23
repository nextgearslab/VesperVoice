import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClonedPersona,
  buildUniqueCloneName,
  insertClonedPersonaInStore,
  MAX_PERSONA_NAME_CHARS,
} from './personaStorage.ts';
import type { Persona, PersonaStoreState } from './personaStorage.ts';

test('buildUniqueCloneName generates first copy and increments on collisions', () => {
  assert.equal(buildUniqueCloneName('Aoede', []), 'Aoede (Copy)');
  assert.equal(buildUniqueCloneName('Aoede', ['Aoede']), 'Aoede (Copy)');
  assert.equal(
    buildUniqueCloneName('Aoede', ['Aoede', 'Aoede (Copy)']),
    'Aoede (Copy 2)'
  );
  assert.equal(
    buildUniqueCloneName('Aoede', ['Aoede', 'Aoede (Copy)', 'Aoede (Copy 2)']),
    'Aoede (Copy 3)'
  );
});

test('buildUniqueCloneName checks collisions case-insensitively and trims whitespace safely', () => {
  assert.equal(
    buildUniqueCloneName('  Nova  ', ['nova', '  NOVA (COPY)  ', 'nova (copy 2)']),
    'Nova (Copy 3)'
  );
  assert.equal(
    buildUniqueCloneName('  Late   Night  ', ['late night (copy)']),
    'Late Night (Copy 2)'
  );
  assert.equal(buildUniqueCloneName('   ', []), 'Persona (Copy)');
});

test('buildUniqueCloneName cleanly increments when cloning an existing copy and respects maxLength', () => {
  assert.equal(
    buildUniqueCloneName('Aoede (Copy)', ['Aoede', 'Aoede (Copy)']),
    'Aoede (Copy 2)'
  );
  assert.equal(
    buildUniqueCloneName('Aoede (Copy 2)', ['Aoede', 'Aoede (Copy)', 'Aoede (Copy 2)']),
    'Aoede (Copy 3)'
  );

  const longName = 'A'.repeat(75);
  const first = buildUniqueCloneName(longName, []);
  const second = buildUniqueCloneName(longName, [first]);
  assert.ok(first.length <= MAX_PERSONA_NAME_CHARS);
  assert.ok(second.length <= MAX_PERSONA_NAME_CHARS);
  assert.ok(first.endsWith(' (Copy)'));
  assert.ok(second.endsWith(' (Copy 2)'));
  assert.notEqual(first, second);
});

test('buildClonedPersona copies config fields, empties chat & counts, and never mutates source', () => {
  const sampleImage = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const source: Persona = {
    id: 'persona-main-1',
    name: 'Gacrux',
    avatarColor: '#E59F3E',
    avatarIcon: 'flame',
    avatarImageUrl: sampleImage,
    voiceName: 'Gacrux',
    mode: 'duplex',
    systemInstruction: 'Dry banter and fast tactical callouts.',
    captions: [
      {
        id: 'msg-1',
        speaker: 'user',
        text: 'Check this flank.',
        timestamp: 1_700_000_000_000,
        createdAt: '2026-12-18T10:00:00.000Z',
        isFinal: true,
        kind: 'message',
      },
      {
        id: 'msg-2',
        speaker: 'model',
        text: 'Already watching mid.',
        timestamp: 1_700_000_005_000,
        createdAt: '2026-12-18T10:00:05.000Z',
        isFinal: true,
        kind: 'message',
      },
    ],
    totalMessageCount: 412,
    hasOlderMessages: true,
    resumptionHandle: 'resume_handle_abc',
    pinned: true,
    lastMessageAt: '2026-12-18T10:00:05.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-18T10:00:05.000Z',
    sortOrder: 2,
  };

  const sourceSnapshot = JSON.stringify(source);

  const clone = buildClonedPersona(source, {
    existingNames: ['Gacrux', 'Gacrux (Copy)'],
    createdAt: '2026-12-18T17:00:00.000Z',
  });

  assert.notEqual(clone.id, source.id);
  assert.equal(clone.name, 'Gacrux (Copy 2)');
  assert.equal(clone.systemInstruction, source.systemInstruction);
  assert.equal(clone.voiceName, 'Gacrux');
  assert.equal(clone.mode, 'duplex');
  assert.equal(clone.avatarColor, '#E59F3E');
  assert.equal(clone.avatarIcon, 'flame');
  assert.equal(clone.avatarImageUrl, sampleImage);

  // Clean empty chat & fresh metadata
  assert.equal(clone.captions.length, 0);
  assert.equal(clone.totalMessageCount, 0);
  assert.equal(clone.hasOlderMessages, false);
  assert.equal(clone.resumptionHandle, null);
  assert.equal(clone.pinned, false);
  assert.equal(clone.lastMessageAt, null);
  assert.equal(clone.createdAt, '2026-12-18T17:00:00.000Z');
  assert.equal(clone.updatedAt, '2026-12-18T17:00:00.000Z');

  // Mutating clone must not affect source
  clone.captions.push({
    id: 'clone-msg-1',
    speaker: 'user',
    text: 'Testing clone prompt',
    timestamp: 1_700_000_099_000,
    isFinal: true,
    kind: 'message',
  });
  clone.name = 'Renamed Clone';

  assert.equal(JSON.stringify(source), sourceSnapshot);
});

test('buildClonedPersona omits absent optional avatar fields and honors explicit options', () => {
  const minimalSource: Persona = {
    id: 'persona-aoede',
    name: 'Aoede',
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Chill late-night friend.',
    captions: [],
    resumptionHandle: null,
  };

  const clone = buildClonedPersona(minimalSource, {
    id: 'persona-aoede-exp',
    name: '  Aoede Experiment  ',
    sortOrder: 9,
  });

  assert.equal(clone.id, 'persona-aoede-exp');
  assert.equal(clone.name, 'Aoede Experiment');
  assert.equal(clone.sortOrder, 9);
  assert.equal('avatarIcon' in clone, false);
  assert.equal('avatarImageUrl' in clone, false);
  assert.equal(clone.totalMessageCount, 0);
  assert.equal(clone.hasOlderMessages, false);
});

test('insertClonedPersonaInStore inserts clone right after source and selects it immutably', () => {
  const p1: Persona = {
    id: 'p1',
    name: 'Aoede',
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Prompt 1',
    captions: [],
    resumptionHandle: null,
  };
  const p2: Persona = {
    id: 'p2',
    name: 'Gacrux',
    avatarColor: '#23A55A',
    voiceName: 'Gacrux',
    mode: 'live',
    systemInstruction: 'Prompt 2',
    captions: [],
    resumptionHandle: null,
  };
  const initialState: PersonaStoreState = {
    personas: [p1, p2],
    activePersonaId: 'p1',
  };
  const clone = buildClonedPersona(p1, {
    id: 'p1-clone',
    existingNames: ['Aoede', 'Gacrux'],
  });

  const nextState = insertClonedPersonaInStore(initialState, clone, 'p1');
  assert.deepEqual(
    nextState.personas.map((p) => p.id),
    ['p1', 'p1-clone', 'p2']
  );
  assert.equal(nextState.activePersonaId, 'p1-clone');
  // Original state untouched
  assert.deepEqual(
    initialState.personas.map((p) => p.id),
    ['p1', 'p2']
  );
  assert.equal(initialState.activePersonaId, 'p1');
});

test('buildClonedPersona unlocks locked sources, honors custom name override, and preserves Voice FX, thinking level, group, avatar, and prompt', () => {
  const lockedMaya: Persona = {
    id: 'persona-maya',
    name: 'Maya',
    avatarColor: '#EC4899',
    avatarIcon: 'sparkles',
    avatarImageUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
    groupName: 'Favorites',
    sidebarNote: 'Main hangout buddy',
    vibePrompt: 'Sharp, quick-witted Discord friend.',
    isLocked: true,
    voiceName: 'Callirrhoe',
    mode: 'live',
    thinkingLevel: 'medium',
    voiceFx: {
      enabled: true,
      preset: 'custom',
      warmth: 2.5,
      analog: 15,
      deHarsh: 30,
      air: 1,
      presence: 45,
      room: 12,
      micCharacter: 'broadcast',
    },
    systemInstruction: 'Role & Identity:\nYou are Maya.',
    captions: [
      {
        id: 'm1',
        speaker: 'user',
        text: 'Yo Maya',
        timestamp: 1_766_000_000_000,
        isFinal: true,
        kind: 'message',
      },
    ],
    totalMessageCount: 13_412,
    hasOlderMessages: true,
    resumptionHandle: 'live-handle',
    pinned: true,
    lastMessageAt: '2026-12-23T12:00:00.000Z',
  };

  const clone = buildClonedPersona(lockedMaya, {
    name: '  Maya   Lab  ',
    existingNames: ['Maya'],
  });

  // Source stays strictly locked & untouched
  assert.equal(lockedMaya.isLocked, true);
  assert.equal(lockedMaya.totalMessageCount, 13_412);

  // Clone starts unlocked with custom name, empty chat, and all config fields preserved
  assert.equal(clone.name, 'Maya Lab');
  assert.equal(clone.isLocked, false);
  assert.equal(clone.captions.length, 0);
  assert.equal(clone.totalMessageCount, 0);
  assert.equal(clone.hasOlderMessages, false);
  assert.equal(clone.resumptionHandle, null);
  assert.equal(clone.pinned, false);
  assert.equal(clone.systemInstruction, lockedMaya.systemInstruction);
  assert.equal(clone.voiceName, 'Callirrhoe');
  assert.equal(clone.thinkingLevel, 'medium');
  assert.equal(clone.groupName, 'Favorites');
  assert.equal(clone.sidebarNote, 'Main hangout buddy');
  assert.equal(clone.vibePrompt, 'Sharp, quick-witted Discord friend.');
  assert.equal(clone.avatarColor, '#EC4899');
  assert.equal(clone.avatarIcon, 'sparkles');
  assert.equal(clone.avatarImageUrl, lockedMaya.avatarImageUrl);
  assert.equal(clone.voiceFx?.enabled, true);
  assert.equal(clone.voiceFx?.warmth, 2.5);
  assert.equal(clone.voiceFx?.micCharacter, 'broadcast');
});
