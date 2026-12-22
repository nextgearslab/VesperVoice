import assert from 'node:assert/strict';
import test from 'node:test';
import { ThinkingLevel } from '@google/genai';
import { buildLiveConnectConfig } from '../server/liveConfig.ts';
import {
  buildFullBackupPayload,
  parseAndValidateBackupJson,
  serializePersonaForExport,
} from './backupTransfer.ts';
import { shouldEndCallOnPersonaMutation } from './persistentCall.ts';
import {
  buildClonedPersona,
  createStarterPersonas,
  duplicatePersonaInStore,
  formatThinkingLevelBadge,
  isNonMinimalThinkingLevel,
  normalizePersonaThinkingLevel,
  serializePersonaThinkingLevelPatch,
  toNullablePersonaThinkingLevel,
  updatePersonaInStore,
} from './personaStorage.ts';
import type { Persona, PersonaStoreState } from './personaStorage.ts';
import { sanitizeUsageTelemetryCounters } from './usageTracking.ts';

function makePersona(overrides: Partial<Persona> = {}): Persona {
  const base = createStarterPersonas()[0];
  return {
    ...base,
    id: 'p-test-1',
    name: 'Coach',
    captions: [],
    resumptionHandle: null,
    ...overrides,
  };
}

test('normalizePersonaThinkingLevel and toNullablePersonaThinkingLevel handle defaults, casing, and invalid values', () => {
  assert.equal(normalizePersonaThinkingLevel(undefined), 'minimal');
  assert.equal(normalizePersonaThinkingLevel(null), 'minimal');
  assert.equal(normalizePersonaThinkingLevel(''), 'minimal');
  assert.equal(normalizePersonaThinkingLevel('minimal'), 'minimal');
  assert.equal(normalizePersonaThinkingLevel('  LOW '), 'low');
  assert.equal(normalizePersonaThinkingLevel('Medium'), 'medium');
  assert.equal(normalizePersonaThinkingLevel('HIGH'), 'high');
  assert.equal(normalizePersonaThinkingLevel('ultra-max'), 'minimal');

  assert.equal(toNullablePersonaThinkingLevel(undefined), null);
  assert.equal(toNullablePersonaThinkingLevel(null), null);
  assert.equal(toNullablePersonaThinkingLevel('minimal'), null);
  assert.equal(toNullablePersonaThinkingLevel('low'), 'low');
  assert.equal(toNullablePersonaThinkingLevel('medium'), 'medium');
  assert.equal(toNullablePersonaThinkingLevel('high'), 'high');
  assert.equal(toNullablePersonaThinkingLevel('invalid'), null);
});

test('formatThinkingLevelBadge returns null on default minimal and crisp badges on non-minimal', () => {
  assert.equal(formatThinkingLevelBadge(undefined), null);
  assert.equal(formatThinkingLevelBadge(null), null);
  assert.equal(formatThinkingLevelBadge('minimal'), null);
  assert.equal(isNonMinimalThinkingLevel('minimal'), false);
  assert.equal(isNonMinimalThinkingLevel(null), false);

  assert.deepEqual(formatThinkingLevelBadge('low'), {
    short: 'Low',
    label: 'Think: Low',
    tone: 'indigo',
  });
  assert.deepEqual(formatThinkingLevelBadge('medium'), {
    short: 'Med',
    label: 'Think: Med',
    tone: 'indigo',
  });
  assert.deepEqual(formatThinkingLevelBadge('high'), {
    short: 'High',
    label: 'Think: High',
    tone: 'amber',
  });
  assert.equal(isNonMinimalThinkingLevel('high'), true);
});

test('Guardrail #1: explicit null reset vs omission-safe persona patch serialization', () => {
  // Explicit reset back to minimal MUST keep the key in JSON as `null` (never omitted/undefined)
  const resetPatch = serializePersonaThinkingLevelPatch('minimal');
  assert.equal('thinkingLevel' in resetPatch, true);
  assert.equal(resetPatch.thinkingLevel, null);
  assert.equal(JSON.stringify(resetPatch), '{"thinkingLevel":null}');

  const highPatch = serializePersonaThinkingLevelPatch('high');
  assert.equal(JSON.stringify(highPatch), '{"thinkingLevel":"high"}');

  // Store omission-safety: unrelated update preserves existing 'high'
  const initial: PersonaStoreState = {
    personas: [makePersona({ thinkingLevel: 'high' })],
    activePersonaId: 'p-test-1',
  };
  const pinned = updatePersonaInStore(initial, 'p-test-1', { pinned: true });
  assert.equal(pinned.personas[0].thinkingLevel, 'high');

  // Explicit undefined also preserves existing value
  const withUndefined = updatePersonaInStore(initial, 'p-test-1', {
    thinkingLevel: undefined,
  });
  assert.equal(withUndefined.personas[0].thinkingLevel, 'high');

  // Explicit null (reset to minimal) clears thinkingLevel back to default
  const reset = updatePersonaInStore(initial, 'p-test-1', resetPatch);
  assert.equal(reset.personas[0].thinkingLevel, undefined);
  assert.equal('thinkingLevel' in reset.personas[0], false);
});

test('buildClonedPersona and duplicatePersonaInStore copy thinkingLevel cleanly', () => {
  const source = makePersona({ id: 'p-coach', name: 'Coach', thinkingLevel: 'medium' });
  const cloned = buildClonedPersona(source, { existingNames: ['Coach'] });
  assert.equal(cloned.thinkingLevel, 'medium');

  const store: PersonaStoreState = { personas: [source], activePersonaId: 'p-coach' };
  const duplicated = duplicatePersonaInStore(store, 'p-coach');
  const dup = duplicated.personas.find((p) => p.id !== 'p-coach');
  assert.equal(dup?.thinkingLevel, 'medium');

  const minimalSource = makePersona({ id: 'p-maya', name: 'Maya' });
  const minimalClone = buildClonedPersona(minimalSource, { existingNames: ['Maya'] });
  assert.equal('thinkingLevel' in minimalClone, false);
});

test('backupTransfer round-trips non-minimal thinkingLevel, omits default, and handles legacy backups', () => {
  const coach = makePersona({ id: 'p-coach', name: 'Coach', thinkingLevel: 'high' });
  const maya = makePersona({ id: 'p-maya', name: 'Maya' });

  const exportedCoach = serializePersonaForExport(coach);
  const exportedMaya = serializePersonaForExport(maya);
  assert.equal(exportedCoach.thinkingLevel, 'high');
  assert.equal('thinkingLevel' in exportedMaya, false);

  const payload = buildFullBackupPayload({
    personas: [coach, maya],
    activePersonaId: 'p-coach',
  });
  const parsed = parseAndValidateBackupJson(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.personas[0].thinkingLevel, 'high');
    assert.equal('thinkingLevel' in parsed.personas[1], false);
  }

  // Legacy backup missing thinkingLevel field imports safely as default
  const legacyJson = JSON.stringify({
    format: 'vesper-voice-backup',
    version: 1,
    kind: 'single',
    exportedAt: new Date().toISOString(),
    persona: {
      id: 'p-legacy',
      name: 'Legacy Bot',
      avatarColor: '#5865F2',
      voiceName: 'Aoede',
      systemInstruction: 'Stay friendly.',
      captions: [],
    },
  });
  const legacyParsed = parseAndValidateBackupJson(legacyJson);
  assert.equal(legacyParsed.ok, true);
  if (legacyParsed.ok) {
    assert.equal('thinkingLevel' in legacyParsed.personas[0], false);
  }
});

test('Option A: buildLiveConnectConfig keeps ThinkingLevel.MINIMAL default and emits uppercase LOW/MEDIUM/HIGH only on gemini-live-1', () => {
  const def = buildLiveConnectConfig({});
  assert.equal(def.model, 'gemini-live-1');
  assert.equal(def.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);

  const minExplicit = buildLiveConnectConfig({ thinkingLevel: 'minimal' });
  assert.equal(minExplicit.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);

  const nullExplicit = buildLiveConnectConfig({ thinkingLevel: null });
  assert.equal(nullExplicit.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);

  assert.equal(
    buildLiveConnectConfig({ model: 'gemini-live-1', thinkingLevel: 'low' }).config.thinkingConfig
      ?.thinkingLevel,
    ThinkingLevel.LOW
  );
  assert.equal(
    buildLiveConnectConfig({ model: 'gemini-live-1', thinkingLevel: 'medium' }).config
      .thinkingConfig?.thinkingLevel,
    ThinkingLevel.MEDIUM
  );
  assert.equal(
    buildLiveConnectConfig({ model: 'gemini-live-1', thinkingLevel: 'high' }).config.thinkingConfig
      ?.thinkingLevel,
    ThinkingLevel.HIGH
  );

  // Never emit non-minimal thinkingConfig on legacy gemini-4-live
  const legacyHigh = buildLiveConnectConfig({ model: 'gemini-4-live', thinkingLevel: 'high' });
  assert.equal(legacyHigh.model, 'gemini-4-live');
  assert.equal(legacyHigh.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);
});

test('Guardrail #3: editing thinkingLevel alone never force-ends an active Live 1 call', () => {
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-live', {
      type: 'edit_persona_mode',
      targetPersonaId: 'p-live',
      modeChanged: false,
    }),
    false
  );
  assert.equal(
    shouldEndCallOnPersonaMutation(true, 'p-live', {
      type: 'edit_persona_mode',
      targetPersonaId: 'p-live',
      modeChanged: true,
    }),
    true
  );
});

test('sanitizeUsageTelemetryCounters clamps thoughtsTokensTotal cleanly', () => {
  assert.equal(sanitizeUsageTelemetryCounters({}).thoughtsTokensTotal, undefined);
  assert.equal(sanitizeUsageTelemetryCounters({ thoughtsTokensTotal: -50 }).thoughtsTokensTotal, 0);
  assert.equal(
    sanitizeUsageTelemetryCounters({ thoughtsTokensTotal: 1425.9 }).thoughtsTokensTotal,
    1425
  );
  assert.equal(
    sanitizeUsageTelemetryCounters({ thoughtsTokensTotal: 999_999_999 }).thoughtsTokensTotal,
    10_000_000
  );
});
