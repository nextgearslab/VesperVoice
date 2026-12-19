import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt';
import { GEMINI_LIVE_VOICES } from '../constants/personas';
import { buildCaptionSeedTurns, buildLiveConnectConfig } from '../server/liveConfig';
import {
  appendCallMemoryDivider,
  appendCaptionDelta,
  extractSpokenCaptions,
  formatCaptionTime,
  isDividerEntry,
} from './captions';
import {
  clearPersonaChatInStore,
  createPersonaInStore,
  deletePersonaInStore,
  duplicatePersonaInStore,
  getActivePersona,
  loadPersonaStore,
  savePersonaStore,
  updatePersonaInStore,
} from './personaStorage';
import { SETTINGS_STORAGE_KEY } from './settingsStorage';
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

test('starter personas include Aoede, Gacrux, and Zube and catalog includes all 14 Gemini Live voices', () => {
  const expectedVoices = [
    'Aoede',
    'Callirrhoe',
    'Gacrux',
    'Despina',
    'Sulafat',
    'Leda',
    'Zubenelgenubi',
    'Umbriel',
    'Algenib',
    'Enceladus',
    'Fenrir',
    'Puck',
    'Charon',
    'Kore',
  ];
  const availableVoiceIds: string[] = GEMINI_LIVE_VOICES.map((v) => v.id);
  for (const voice of expectedVoices) {
    assert.ok(availableVoiceIds.includes(voice), `Missing voice ${voice}`);
  }

  const storage = createMemoryStorage();
  const initial = loadPersonaStore(storage);
  assert.equal(initial.personas.length, 3);
  assert.equal(initial.personas[0].name, 'Aoede');
  assert.equal(initial.personas[0].voiceName, 'Aoede');
  assert.equal(initial.personas[0].systemInstruction, DEFAULT_SYSTEM_INSTRUCTIONS);
  assert.equal(initial.personas[1].name, 'Gacrux');
  assert.equal(initial.personas[1].voiceName, 'Gacrux');
  assert.equal(initial.personas[2].name, 'Zube');
  assert.equal(initial.personas[2].voiceName, 'Zubenelgenubi');
  assert.equal(initial.activePersonaId, initial.personas[0].id);
});

test('loadPersonaStore migrates customized legacy Aoede prompt on first run', () => {
  const storage = createMemoryStorage();
  storage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ customApiKey: 'key-123', systemInstruction: 'Custom legacy Aoede prompt' })
  );

  const loaded = loadPersonaStore(storage);
  assert.equal(loaded.personas[0].name, 'Aoede');
  assert.equal(loaded.personas[0].systemInstruction, 'Custom legacy Aoede prompt');
});

test('persona CRUD handles create, update, duplicate (fresh memory), delete, clear chat, and persistence', () => {
  const storage = createMemoryStorage();
  let store = loadPersonaStore(storage);

  // Create new persona
  store = createPersonaInStore(store, {
    name: 'Nova',
    avatarColor: '#E59F3E',
    voiceName: 'Puck',
    systemInstruction: 'Fast-talking trivia nerd on Discord.',
  });
  assert.equal(store.personas.length, 4);
  const nova = getActivePersona(store);
  assert.equal(nova.name, 'Nova');
  assert.equal(nova.voiceName, 'Puck');
  assert.equal(nova.avatarColor, '#E59F3E');

  // Add captions and resumption handle to Nova
  let captions = appendCaptionDelta([], 'user', 'Who won in 1998?', false, 1000);
  captions = appendCaptionDelta(captions, 'model', 'France took it cleanly.', true, 1001);
  store = updatePersonaInStore(store, nova.id, {
    captions,
    resumptionHandle: 'handle_nova_123',
  });

  // Persist & reload -> captions finalized & handle retained
  savePersonaStore(store, storage);
  const reloaded = loadPersonaStore(storage);
  assert.equal(reloaded.activePersonaId, nova.id);
  const reloadedNova = getActivePersona(reloaded);
  assert.equal(reloadedNova.captions.length, 2);
  assert.equal(reloadedNova.captions[0].isFinal, true);
  assert.equal(reloadedNova.resumptionHandle, 'handle_nova_123');

  // Duplicate -> copies config but starts with empty captions & null handle
  store = duplicatePersonaInStore(reloaded, nova.id);
  const copy = getActivePersona(store);
  assert.equal(copy.name, 'Nova Copy');
  assert.equal(copy.voiceName, 'Puck');
  assert.equal(copy.captions.length, 0);
  assert.equal(copy.resumptionHandle, null);

  // Clear chat on original Nova -> wipes captions & handle
  store = clearPersonaChatInStore(store, nova.id);
  const clearedNova = store.personas.find((p) => p.id === nova.id)!;
  assert.equal(clearedNova.captions.length, 0);
  assert.equal(clearedNova.resumptionHandle, null);

  // Delete personas down to 1 -> deleting the last remaining persona is blocked
  store = deletePersonaInStore(store, copy.id);
  assert.equal(store.personas.length, 4);
  assert.notEqual(store.activePersonaId, copy.id);

  for (const p of store.personas.slice(1)) {
    store = deletePersonaInStore(store, p.id);
  }
  assert.equal(store.personas.length, 1);
  const blocked = deletePersonaInStore(store, store.personas[0].id);
  assert.equal(blocked.personas.length, 1);
});

test('appendCallMemoryDivider and extractSpokenCaptions manage dividers cleanly', () => {
  // No divider inserted on empty chat
  assert.deepEqual(appendCallMemoryDivider([], 1000), []);

  let entries = appendCaptionDelta([], 'user', 'Yo what game tonight?', true, 1000);
  entries = appendCaptionDelta(entries, 'model', 'Counter-Strike or nothing.', true, 1001);

  entries = appendCallMemoryDivider(entries, 2000);
  assert.equal(entries.length, 3);
  assert.equal(isDividerEntry(entries[2]), true);
  assert.equal(entries[2].text, 'New call started (memory loaded)');

  // Calling again without new spoken lines updates timestamp instead of stacking dividers
  entries = appendCallMemoryDivider(entries, 3000);
  assert.equal(entries.length, 3);
  assert.equal(entries[2].timestamp, 3000);

  // extractSpokenCaptions excludes dividers
  const spoken = extractSpokenCaptions(entries, 30);
  assert.equal(spoken.length, 2);
  assert.deepEqual(spoken[0], { speaker: 'user', text: 'Yo what game tonight?' });
  assert.deepEqual(spoken[1], { speaker: 'model', text: 'Counter-Strike or nothing.' });
});

test('formatCaptionTime renders 12-hour AM/PM with no leading zero on hours', () => {
  assert.equal(formatCaptionTime(new Date(2026, 11, 19, 0, 0).getTime()), '12:00 AM');
  assert.equal(formatCaptionTime(new Date(2026, 11, 19, 0, 5).getTime()), '12:05 AM');
  assert.equal(formatCaptionTime(new Date(2026, 11, 19, 12, 0).getTime()), '12:00 PM');
  assert.equal(formatCaptionTime(new Date(2026, 11, 19, 13, 57).getTime()), '1:57 PM');
});

test('buildLiveConnectConfig honors persona voiceName and resume_call seeds up to 30 lines silently', () => {
  const gacruxCfg = buildLiveConnectConfig({
    voiceName: 'Gacrux',
    systemInstruction: 'Sharp banter',
  });
  assert.equal(
    gacruxCfg.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName,
    'Gacrux'
  );

  const zubeCfg = buildLiveConnectConfig({ voiceName: 'Zubenelgenubi' });
  assert.equal(
    zubeCfg.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName,
    'Zubenelgenubi'
  );

  // 35 lines ending on a 'user' turn: resume_call caps at 30 AND forces turnComplete: false
  const lines = Array.from({ length: 35 }, (_, i) => ({
    speaker: (i % 2 === 0 ? 'user' : 'model') as 'user' | 'model',
    text: `Turn ${i + 1}`,
  }));
  const seed = buildCaptionSeedTurns(lines, {
    mode: 'resume_call',
    maxLines: 30,
    promptReplyIfUserLast: true,
  });
  assert.ok(seed);
  assert.equal(seed.turnComplete, false);
  const serialized = JSON.stringify(seed.turns);
  assert.ok(!serialized.includes('Turn 5'));
  assert.ok(serialized.includes('Turn 6'));
  assert.ok(serialized.includes('Turn 35'));
  assert.ok(serialized.includes('Absorb this context silently'));
});
