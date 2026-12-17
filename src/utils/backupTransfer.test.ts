import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBackupFilename,
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
  formatImportToastMessage,
  mergeImportedPersonas,
  parseAndValidateBackupJson,
} from './backupTransfer';
import { appendCaptionDelta } from './captions';
import {
  createPersonaInStore,
  loadPersonaStore,
  updatePersonaInStore,
} from './personaStorage';
import type { StorageLike } from './settingsStorage';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('Export All and Export Current Chat NEVER include customApiKey or resumptionHandle', () => {
  const storage = createMemoryStorage();
  let store = loadPersonaStore(storage);
  let captions = appendCaptionDelta([], 'user', 'Remember this secret movie take.', true, 1000);
  captions = appendCaptionDelta(captions, 'model', 'Locked in, I will not forget.', true, 1001);

  store = updatePersonaInStore(store, 'persona-aoede', {
    captions,
    resumptionHandle: 'ephemeral-handle-should-not-export',
  });

  const fullPayload = buildFullBackupPayload(store, new Date('2026-12-06T12:20:00Z'));
  const fullJson = JSON.stringify(fullPayload);
  assert.equal(fullPayload.kind, 'full');
  assert.equal(fullPayload.personas.length, 3);
  assert.ok(!fullJson.includes('customApiKey'));
  assert.ok(!fullJson.includes('resumptionHandle'));
  assert.ok(!fullJson.includes('ephemeral-handle-should-not-export'));
  assert.ok(fullJson.includes('Remember this secret movie take.'));

  const aoede = store.personas.find((p) => p.id === 'persona-aoede')!;
  const singlePayload = buildSingleChatBackupPayload(aoede, new Date('2026-12-06T12:20:00Z'));
  const singleJson = JSON.stringify(singlePayload);
  assert.equal(singlePayload.kind, 'single');
  assert.equal(singlePayload.persona.name, 'Aoede');
  assert.equal(singlePayload.persona.captions.length, 2);
  assert.ok(!singleJson.includes('customApiKey'));
  assert.ok(!singleJson.includes('resumptionHandle'));

  const fixedDate = new Date(2026, 11, 6, 12, 20);
  assert.equal(buildBackupFilename('full', undefined, fixedDate), 'vesper-backup-all-2026-12-06-1220.json');
  assert.equal(buildBackupFilename('single', 'Aoede', fixedDate), 'vesper-chat-aoede-2026-12-06-1220.json');
});

test('parseAndValidateBackupJson auto-detects Full Backup and Single Chat and rejects invalid JSON', () => {
  const badJson = parseAndValidateBackupJson('{not valid json');
  assert.equal(badJson.ok, false);

  const emptyObj = parseAndValidateBackupJson('{}');
  assert.equal(emptyObj.ok, false);

  const storage = createMemoryStorage();
  let store = loadPersonaStore(storage);
  store = createPersonaInStore(store, {
    name: 'Nova',
    avatarColor: '#E59F3E',
    voiceName: 'Puck',
    systemInstruction: 'Fast-talking trivia buddy.',
  });
  const nova = store.personas.find((p) => p.name === 'Nova')!;
  store = updatePersonaInStore(store, nova.id, {
    captions: appendCaptionDelta([], 'user', 'Trivia round one!', true, 2000),
    resumptionHandle: 'stale-handle',
  });

  // Full backup round-trip (even if someone injected a customApiKey field in the file, it is ignored)
  const fullPayload = {
    ...buildFullBackupPayload(store),
    customApiKey: 'AIza-injected-should-be-ignored',
  };
  const parsedFull = parseAndValidateBackupJson(JSON.stringify(fullPayload));
  assert.equal(parsedFull.ok, true);
  if (parsedFull.ok) {
    assert.equal(parsedFull.kind, 'full');
    assert.equal(parsedFull.personas.length, 4);
    for (const p of parsedFull.personas) {
      assert.equal(p.resumptionHandle, null);
    }
  }

  // Single chat round-trip
  const singlePayload = buildSingleChatBackupPayload(
    store.personas.find((p) => p.id === nova.id)!
  );
  const parsedSingle = parseAndValidateBackupJson(JSON.stringify(singlePayload));
  assert.equal(parsedSingle.ok, true);
  if (parsedSingle.ok) {
    assert.equal(parsedSingle.kind, 'single');
    assert.equal(parsedSingle.personas.length, 1);
    assert.equal(parsedSingle.personas[0].name, 'Nova');
    assert.equal(parsedSingle.personas[0].resumptionHandle, null);
  }
});

test('mergeImportedPersonas clears old resumptionHandle for memory handoff and switches active on single import', () => {
  const storage = createMemoryStorage();
  let current = loadPersonaStore(storage);
  // Simulate Aoede having an existing live resumption handle from an earlier call
  current = updatePersonaInStore(current, 'persona-aoede', {
    resumptionHandle: 'old-aoede-handle-must-be-cleared',
  });

  // Import a single-chat export for Aoede with new captions
  const importedAoede = {
    ...current.personas[0],
    captions: [
      { id: 'u1', speaker: 'user' as const, text: 'Did we finish ranking movies?', timestamp: 1000, isFinal: true, kind: 'message' as const },
      { id: 'm1', speaker: 'model' as const, text: 'Not yet, you still owe me your top three.', timestamp: 1001, isFinal: true, kind: 'message' as const },
    ],
    resumptionHandle: 'should-never-stick',
  };

  const singleParsed = parseAndValidateBackupJson(
    JSON.stringify(buildSingleChatBackupPayload(importedAoede))
  );
  assert.equal(singleParsed.ok, true);
  if (!singleParsed.ok) return;

  const mergedSingle = mergeImportedPersonas(
    { ...current, activePersonaId: 'persona-gacrux' },
    singleParsed
  );
  assert.equal(mergedSingle.updatedCount, 1);
  assert.equal(mergedSingle.addedCount, 0);
  assert.equal(mergedSingle.nextState.activePersonaId, 'persona-aoede');

  const updatedAoede = mergedSingle.nextState.personas.find((p) => p.id === 'persona-aoede')!;
  assert.equal(updatedAoede.resumptionHandle, null);
  assert.equal(updatedAoede.captions.length, 2);
  assert.ok(formatImportToastMessage(mergedSingle).includes('Imported Aoede (2 messages)'));

  // Import a brand-new persona via single chat -> appended cleanly with resumptionHandle: null
  const customParsed = parseAndValidateBackupJson(
    JSON.stringify({
      kind: 'single',
      persona: {
        id: 'persona-custom-imported',
        name: 'Vex',
        avatarColor: '#8B5CF6',
        voiceName: 'Fenrir',
        systemInstruction: 'Dry sci-fi banter.',
        captions: [
          { id: 'c1', speaker: 'user', text: 'Dune or Blade Runner?', timestamp: 3000, isFinal: true },
        ],
      },
    })
  );
  assert.equal(customParsed.ok, true);
  if (!customParsed.ok) return;

  const mergedNew = mergeImportedPersonas(mergedSingle.nextState, customParsed);
  assert.equal(mergedNew.addedCount, 1);
  assert.equal(mergedNew.nextState.personas.length, 4);
  assert.equal(mergedNew.nextState.activePersonaId, 'persona-custom-imported');
  const vex = mergedNew.nextState.personas.find((p) => p.id === 'persona-custom-imported')!;
  assert.equal(vex.resumptionHandle, null);
  assert.equal(vex.voiceName, 'Fenrir');
});
