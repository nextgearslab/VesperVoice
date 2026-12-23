import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_SCHEMA_VERSION,
  buildBackupFilename,
  buildFullBackupPayload,
  buildMemoryExportFilename,
  buildMemoryExportPayload,
  buildSingleChatBackupPayload,
  formatImportToastMessage,
  mergeImportedMemoryAndPins,
  mergeImportedPersonas,
  parseAndValidateBackupJson,
} from './backupTransfer';
import { createEmptyAboutYouProfile } from './memoryHelpers';
import { loadLocalMemoryStore } from './memoryStorage';
import { createEmptyTodayArcState } from './todayArc';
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

test('v2 full and single backups round-trip >300 messages, Persona Memory, Today Arc, Call Recaps, Pinned Messages, Global Memory, and message metadata', () => {
  const storage = createMemoryStorage();
  let store = loadPersonaStore(storage);
  const longCaptions = Array.from({ length: 420 }, (_, i) => ({
    id: `msg-${i + 1}`,
    speaker: (i % 2 === 0 ? 'user' : 'model') as 'user' | 'model',
    text: `Turn number ${i + 1} with context.`,
    timestamp: 1_766_000_000_000 + i * 1000,
    createdAt: new Date(1_766_000_000_000 + i * 1000).toISOString(),
    isFinal: true,
    inputMode: (i % 3 === 0 ? 'text' : 'voice') as 'text' | 'voice',
    ...(i === 1 ? { model: 'gemini-3.8-flash', fallback: 'ollama' as const } : {}),
    ...(i === 2
      ? {
          recalledMoment: {
            messageId: 'msg-1',
            whenLabel: 'earlier today',
            preview: 'Turn number 1',
          },
        }
      : {}),
    kind: 'message' as const,
  }));

  store = updatePersonaInStore(store, 'persona-aoede', {
    groupName: 'Favorites',
    sidebarNote: 'Daily driver',
    thinkingLevel: 'medium',
    voiceFx: {
      enabled: true,
      preset: 'warm',
      warmth: 2.5,
      analog: 10,
      deHarsh: 35,
      air: 1,
      presence: 40,
      room: 15,
      micCharacter: 'broadcast',
    },
    captions: longCaptions,
  });

  const aoedeMemory = {
    personaId: 'persona-aoede',
    content: '- Builds Vesper Voice on Windows 11\n- Loves late-night Discord calls',
    items: [
      {
        id: 'mem-1',
        text: 'Builds Vesper Voice on Windows 11',
        createdAt: '2026-12-10T10:00:00.000Z',
        lastReinforcedAt: '2026-12-22T20:00:00.000Z',
        mentions: 4,
        pinned: true,
      },
    ],
    memoryEnabled: true,
    autoUpdate: true,
    useGlobalMemory: true,
    injectRecaps: true,
    updatedAt: '2026-12-22T20:00:00.000Z',
  };

  const aoedeSummaries = [
    {
      id: 'sum-local-1',
      personaId: 'persona-aoede',
      mode: 'live' as const,
      summary: 'Planned backup architecture and verified Today Arc persistence.',
      durationSeconds: 1840,
      messageCount: 42,
      startMessageId: 'msg-1',
      startedAt: '2026-12-22T18:00:00.000Z',
      createdAt: '2026-12-22T18:30:40.000Z',
    },
  ];

  const aoedeTodayArc = {
    ...createEmptyTodayArcState('persona-aoede'),
    wakingDayStartedAt: '2026-12-23T14:00:00.000Z',
    lastActivityAt: '2026-12-23T15:00:00.000Z',
    lastSummarizedMessageId: 'msg-420',
    lastSummarizedCreatedAt: '2026-12-23T15:00:00.000Z',
    updatedAt: '2026-12-23T15:00:00.000Z',
    beats: [
      {
        id: 'arc-beat-1',
        timeLabel: '2:00–3:00 PM',
        startedAt: '2026-12-23T14:00:00.000Z',
        endedAt: '2026-12-23T15:00:00.000Z',
        summary: 'Audited export paths and designed full-fidelity v2 backups.',
        turnCount: 30,
        createdAt: '2026-12-23T15:00:00.000Z',
      },
    ],
  };

  const aoedePins = [
    {
      id: 'msg-1',
      messageId: 'msg-1',
      role: 'user' as const,
      text: 'Turn number 1 with context.',
      hasImage: false,
      createdAt: longCaptions[0].createdAt,
      pinnedAt: '2026-12-23T15:05:00.000Z',
    },
  ];

  const globalMemory = {
    content: '- Uses Windows 11 and S25 Ultra',
    profile: {
      ...createEmptyAboutYouProfile(),
      name: 'Noah',
      location: 'Toronto',
    },
    updatedAt: '2026-12-20T12:00:00.000Z',
  };

  const fullPayload = buildFullBackupPayload(store, new Date('2026-12-23T15:10:00.000Z'), {
    memoryByPersona: {
      'persona-aoede': {
        memory: aoedeMemory,
        summaries: aoedeSummaries,
        todayArc: aoedeTodayArc,
      },
    },
    globalMemory,
    pinsByPersona: {
      'persona-aoede': aoedePins,
    },
  });

  assert.equal(fullPayload.version, BACKUP_SCHEMA_VERSION);
  assert.equal(fullPayload.globalMemory?.profile?.name, 'Noah');
  const exportedAoede = fullPayload.personas.find((p) => p.id === 'persona-aoede')!;
  assert.equal(exportedAoede.captions.length, 420);
  assert.equal(exportedAoede.memory?.items.length, 1);
  assert.equal(exportedAoede.callSummaries?.length, 1);
  assert.equal(exportedAoede.todayArc?.beats.length, 1);
  assert.equal(exportedAoede.pinnedMessages?.length, 1);

  const parsed = parseAndValidateBackupJson(JSON.stringify(fullPayload));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.version, 2);
  assert.equal(parsed.globalMemory?.profile?.name, 'Noah');
  const importedAoede = parsed.personas.find((p) => p.id === 'persona-aoede')!;
  assert.equal(importedAoede.captions.length, 420);
  assert.equal(importedAoede.captions[0].inputMode, 'text');
  assert.equal(importedAoede.captions[1].model, 'gemini-3.8-flash');
  assert.equal(importedAoede.captions[1].fallback, 'ollama');
  assert.equal(importedAoede.captions[2].recalledMoment?.messageId, 'msg-1');
  assert.equal(importedAoede.groupName, 'Favorites');
  assert.equal(importedAoede.voiceFx?.enabled, true);
  assert.equal(importedAoede.voiceFx?.warmth, 2.5);
  assert.equal(importedAoede.voiceFx?.micCharacter, 'broadcast');

  const extras = parsed.extrasByPersona['persona-aoede'];
  assert.equal(extras?.memory?.items[0].pinned, true);
  assert.equal(extras?.callSummaries?.length, 1);
  assert.equal(extras?.todayArc?.beats.length, 1);
  assert.equal(extras?.pinnedMessages?.length, 1);

  const merged = mergeImportedPersonas(loadPersonaStore(createMemoryStorage()), parsed);
  assert.equal(merged.totalSpokenMessages, 420);
  assert.equal(merged.importedLayers.memoryCount, 1);
  assert.equal(merged.importedLayers.todayArcCount, 1);
  assert.equal(merged.importedLayers.summaryCount, 1);
  assert.equal(merged.importedLayers.pinCount, 1);
  assert.equal(merged.importedLayers.hasGlobalMemory, true);
  assert.match(formatImportToastMessage(merged), /420 msgs.*memory.*Today's Arc.*recaps.*pins.*Global Memory/);

  // Local-mode merge preserves unaffected personas and merges all layers cleanly
  const localMem = loadLocalMemoryStore(createMemoryStorage());
  const { nextMemory, nextPinsByPersona } = mergeImportedMemoryAndPins(localMem, {}, merged);
  assert.equal(nextMemory.global.profile?.name, 'Noah');
  assert.equal(nextMemory.byPersona['persona-aoede']?.memory.items?.[0]?.text, 'Builds Vesper Voice on Windows 11');
  assert.equal(nextMemory.byPersona['persona-aoede']?.todayArc?.beats.length, 1);
  assert.equal(nextMemory.byPersona['persona-aoede']?.summaries.length, 1);
  assert.equal(nextPinsByPersona['persona-aoede']?.length, 1);
});

test('export imageByteBudget caps inline image payloads while preserving hasImage: true and all message text', () => {
  const storage = createMemoryStorage();
  let store = loadPersonaStore(storage);
  const tinyImg = `data:image/jpeg;base64,${'A'.repeat(200)}`;
  store = updatePersonaInStore(store, 'persona-aoede', {
    captions: [
      {
        id: 'img-1',
        speaker: 'user',
        text: 'First photo',
        timestamp: 1000,
        isFinal: true,
        imageThumbnail: tinyImg,
        kind: 'message',
      },
      {
        id: 'img-2',
        speaker: 'user',
        text: 'Second photo',
        timestamp: 2000,
        isFinal: true,
        imageThumbnail: tinyImg,
        kind: 'message',
      },
    ],
  });

  const aoede = store.personas.find((p) => p.id === 'persona-aoede')!;
  const single = buildSingleChatBackupPayload(aoede, new Date('2026-12-23T15:00:00Z'), {
    imageByteBudget: 250,
  });
  assert.equal(single.omittedImageCount, 1);
  assert.equal(single.persona.captions[0].hasImage, true);
  assert.ok(single.persona.captions[0].imageThumbnail);
  assert.equal(single.persona.captions[1].hasImage, true);
  assert.equal(single.persona.captions[1].imageThumbnail, undefined);
  assert.equal(single.persona.captions[1].text, 'Second photo');
});

test('buildMemoryExportPayload produces clean Living Memory JSON and parseAndValidateBackupJson rejects it with a clear hint', () => {
  const payload = buildMemoryExportPayload({
    persona: { id: 'persona-maya', name: 'Maya', voiceName: 'Callirrhoe', mode: 'live' },
    personaMemory: {
      personaId: 'persona-maya',
      content: '- Prefers dark mode',
      items: [],
      memoryEnabled: true,
      autoUpdate: true,
      useGlobalMemory: true,
      injectRecaps: false,
      updatedAt: '2026-12-23T12:00:00.000Z',
    },
    todayArc: createEmptyTodayArcState('persona-maya'),
    callSummaries: [],
    now: new Date('2026-12-23T12:00:00.000Z'),
  });
  assert.equal(payload.format, 'vesper-memory-export');
  assert.equal(payload.persona.name, 'Maya');
  assert.equal(
    buildMemoryExportFilename('Maya / Night Owl', new Date(2026, 11, 23)),
    'maya-night-owl-memory-2026-12-23.json'
  );

  const rejected = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.match(rejected.error, /Living Memory snapshot/i);
  }
});
