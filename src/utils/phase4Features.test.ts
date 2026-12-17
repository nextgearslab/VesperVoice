import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateRegistrationPolicy,
  generateReadableInviteCode,
  normalizeInviteCode,
  validateInviteCodeRecord,
} from '../server/cryptoUtils';
import {
  buildFullBackupPayload,
  parseAndValidateBackupJson,
} from './backupTransfer';
import type { LocalMemoryStoreState } from './memoryStorage';
import {
  MAX_AVATAR_IMAGE_BYTES,
  PERSONA_AVATAR_ICONS,
  sanitizeAvatarIcon,
  sanitizeAvatarImageUrl,
} from './personaAvatar';
import {
  createPersonaInStore,
  createStarterPersonas,
  duplicatePersonaInStore,
  updatePersonaInStore,
} from './personaStorage';
import { loadVoiceSettings, saveVoiceSettings } from './settingsStorage';
import type { StorageLike } from './settingsStorage';
import {
  build14DayActivitySeries,
  computeClientFallbackStats,
  computeConsecutiveDayStreak,
  formatTalkDuration,
} from './statsHelpers';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('formatTalkDuration formats zero, seconds, minutes, and hours cleanly', () => {
  assert.equal(formatTalkDuration(0), '0m');
  assert.equal(formatTalkDuration(-12), '0m');
  assert.equal(formatTalkDuration(45), '45s');
  assert.equal(formatTalkDuration(60), '1m');
  assert.equal(formatTalkDuration(18 * 60 + 20), '18m');
  assert.equal(formatTalkDuration(4 * 3600 + 18 * 60), '4h 18m');
  assert.equal(formatTalkDuration(3600), '1h 0m');
});

test('computeConsecutiveDayStreak counts today and yesterday streaks and resets on gaps', () => {
  const now = new Date('2026-12-17T16:00:00.000Z');

  // Empty or invalid
  assert.equal(computeConsecutiveDayStreak([], now), 0);
  assert.equal(computeConsecutiveDayStreak(['not-a-date'], now), 0);

  // Active today + previous 3 days = 4-day streak (ignores older gap)
  assert.equal(
    computeConsecutiveDayStreak(
      ['2026-12-17', '2026-12-16', '2026-12-15', '2026-12-14', '2026-12-10'],
      now
    ),
    4
  );

  // Active up through yesterday (not yet today) keeps streak alive
  assert.equal(
    computeConsecutiveDayStreak(['2026-12-16', '2026-12-15', '2026-12-14'], now),
    3
  );

  // Last active 2 days ago breaks the streak
  assert.equal(
    computeConsecutiveDayStreak(['2026-12-15', '2026-12-14'], now),
    0
  );
});

test('build14DayActivitySeries generates exact 14 zero-filled UTC days and merges same-day events', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  const series = build14DayActivitySeries(
    [
      { dateKey: '2026-12-17', durationSeconds: 300, calls: 1 },
      { dateKey: '2026-12-17', durationSeconds: 120, calls: 1, messages: 12 },
      { dateKey: '2026-12-04', durationSeconds: 600, calls: 2, messages: 8 },
      { dateKey: '2026-11-20', durationSeconds: 999, calls: 5 }, // outside 14-day window
    ],
    now
  );

  assert.equal(series.length, 14);
  assert.equal(series[0].dateKey, '2026-12-04');
  assert.equal(series[0].durationSeconds, 600);
  assert.equal(series[0].calls, 2);
  assert.equal(series[0].messages, 8);

  assert.equal(series[13].dateKey, '2026-12-17');
  assert.equal(series[13].durationSeconds, 420);
  assert.equal(series[13].calls, 2);
  assert.equal(series[13].messages, 12);

  // Quiet middle days are zero-filled
  assert.equal(series[6].durationSeconds, 0);
  assert.equal(series[6].calls, 0);
  assert.equal(series[6].messages, 0);
});

test('computeClientFallbackStats aggregates local personas, call summaries, streak, and mode split', () => {
  const now = new Date('2026-12-17T15:00:00.000Z');
  const personas = createStarterPersonas();
  personas[0].captions = [
    {
      id: 'm1',
      speaker: 'user',
      text: 'Hey Aoede!',
      timestamp: Date.parse('2026-12-17T14:00:00.000Z'),
      createdAt: '2026-12-17T14:00:00.000Z',
      isFinal: true,
      kind: 'message',
    },
    {
      id: 'm2',
      speaker: 'model',
      text: 'Hey! What is up?',
      timestamp: Date.parse('2026-12-17T14:01:00.000Z'),
      createdAt: '2026-12-17T14:01:00.000Z',
      isFinal: true,
      kind: 'message',
    },
  ];
  personas[1].mode = 'duplex';

  const memoryStore: LocalMemoryStoreState = {
    global: { content: '', updatedAt: null },
    byPersona: {
      [personas[0].id]: {
        memory: {
          personaId: personas[0].id,
          content: '',
          memoryEnabled: true,
          autoUpdate: true,
          useGlobalMemory: true,
          injectRecaps: false,
          updatedAt: null,
        },
        summaries: [
          {
            id: 's1',
            personaId: personas[0].id,
            mode: 'live',
            summary: 'Quick chat',
            durationSeconds: 420,
            messageCount: 10,
            createdAt: '2026-12-16T18:00:00.000Z',
          },
        ],
      },
      [personas[1].id]: {
        memory: {
          personaId: personas[1].id,
          content: '',
          memoryEnabled: true,
          autoUpdate: true,
          useGlobalMemory: true,
          injectRecaps: false,
          updatedAt: null,
        },
        summaries: [
          {
            id: 's2',
            personaId: personas[1].id,
            mode: 'duplex',
            summary: 'Long screen share',
            durationSeconds: 900,
            messageCount: 22,
            createdAt: '2026-12-17T10:00:00.000Z',
          },
        ],
      },
    },
  };

  const stats = computeClientFallbackStats(personas, memoryStore, now);
  assert.equal(stats.source, 'local');
  assert.equal(stats.totalDurationSeconds, 1320);
  assert.equal(stats.totalCalls, 2);
  assert.equal(stats.longestCallSeconds, 900);
  assert.equal(stats.totalMessages, 2);
  assert.equal(stats.activeStreakDays, 2);
  assert.equal(stats.modeBreakdown.liveCalls, 1);
  assert.equal(stats.modeBreakdown.duplexCalls, 1);
  assert.equal(stats.dailyActivity.length, 14);
  // Most active persona (900s) is sorted first
  assert.equal(stats.personaBreakdown[0].personaId, personas[1].id);
  assert.equal(stats.personaBreakdown[1].personaId, personas[0].id);
});

test('invite code generator, validator, and invite-only registration policy enforce all beta rules', () => {
  const code = generateReadableInviteCode();
  assert.match(code, /^VSP-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normalizeInviteCode('  vsp-abcd-2345  '), 'VSP-ABCD-2345');

  const nowMs = Date.parse('2026-12-17T12:00:00.000Z');

  // Valid invite
  assert.deepEqual(
    validateInviteCodeRecord(
      {
        code: 'VSP-TEST-2026',
        maxUses: 2,
        usesCount: 1,
        expiresAt: '2026-12-20T00:00:00.000Z',
        revoked: false,
      },
      nowMs
    ),
    { ok: true }
  );

  // Missing, revoked, expired, exhausted invites rejected
  assert.equal(validateInviteCodeRecord(null, nowMs).ok, false);
  assert.equal(
    validateInviteCodeRecord(
      { code: 'VSP-REV1-0000', maxUses: 5, usesCount: 0, revoked: true },
      nowMs
    ).ok,
    false
  );
  assert.equal(
    validateInviteCodeRecord(
      {
        code: 'VSP-EXP1-0000',
        maxUses: 5,
        usesCount: 0,
        expiresAt: '2026-12-16T23:59:59.000Z',
        revoked: false,
      },
      nowMs
    ).ok,
    false
  );
  assert.equal(
    validateInviteCodeRecord(
      { code: 'VSP-MAX1-0000', maxUses: 1, usesCount: 1, revoked: false },
      nowMs
    ).ok,
    false
  );

  // Registration policy: closed public signup + valid invite -> allowed as 'user' (never admin)
  assert.deepEqual(
    evaluateRegistrationPolicy({
      existingUserCount: 2,
      allowRegistrationEnv: 'true',
      allowPublicRegistrationOverride: false,
      inviteCodeValid: true,
    }),
    { allowed: true, role: 'user' }
  );

  // Closed public signup + invalid/missing invite -> rejected
  const rejected = evaluateRegistrationPolicy({
    existingUserCount: 2,
    allowRegistrationEnv: 'true',
    allowPublicRegistrationOverride: false,
    inviteCodeValid: false,
    inviteCodeError: 'This invite code has been revoked.',
  });
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.reason, 'This invite code has been revoked.');

  // DB override = true unlocks public registration even if ALLOW_REGISTRATION=false
  assert.deepEqual(
    evaluateRegistrationPolicy({
      existingUserCount: 2,
      allowRegistrationEnv: 'false',
      allowPublicRegistrationOverride: true,
    }),
    { allowed: true, role: 'user' }
  );
});

test('avatar icon allowlist, <=60KB data URL sanitizer, persona store, backup round-trip, and telemetry pref', () => {
  assert.equal(PERSONA_AVATAR_ICONS.length, 18);
  assert.equal(sanitizeAvatarIcon('Sparkles'), 'sparkles');
  assert.equal(sanitizeAvatarIcon('gamepad-2'), 'gamepad-2');
  assert.equal(sanitizeAvatarIcon('not-an-icon'), null);

  // Valid small JPEG & WebP data URLs pass
  const smallPayload = 'A'.repeat(120);
  const validJpeg = `data:image/jpeg;base64,${smallPayload}`;
  const validWebp = `data:image/webp;base64,${smallPayload}`;
  assert.equal(sanitizeAvatarImageUrl(validJpeg), validJpeg);
  assert.equal(sanitizeAvatarImageUrl(validWebp), validWebp);

  // Reject SVG XSS, external URLs, and > 60KB payloads
  assert.equal(
    sanitizeAvatarImageUrl('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4='),
    null
  );
  assert.equal(sanitizeAvatarImageUrl('https://example.com/avatar.jpg'), null);
  const oversizedB64 = 'A'.repeat(Math.ceil(((MAX_AVATAR_IMAGE_BYTES + 1024) * 4) / 3));
  assert.equal(sanitizeAvatarImageUrl(`data:image/jpeg;base64,${oversizedB64}`), null);

  // Persona store & backup transfer preserve avatarIcon and avatarImageUrl cleanly
  const initialStore = {
    personas: createStarterPersonas(),
    activePersonaId: 'persona-aoede',
  };
  const created = createPersonaInStore(initialStore, {
    name: 'Cyber',
    avatarColor: '#06B6D4',
    avatarIcon: 'terminal',
    avatarImageUrl: validJpeg,
    voiceName: 'Fenrir',
    mode: 'duplex',
    systemInstruction: 'Sharp hacker friend.',
  });
  const cyber = created.personas.find((p) => p.name === 'Cyber');
  assert.ok(cyber);
  assert.equal(cyber.avatarIcon, 'terminal');
  assert.equal(cyber.avatarImageUrl, validJpeg);

  const dup = duplicatePersonaInStore(created, cyber.id);
  const dupPersona = dup.personas.find((p) => p.name === 'Cyber Copy');
  assert.ok(dupPersona);
  assert.equal(dupPersona.avatarIcon, 'terminal');
  assert.equal(dupPersona.avatarImageUrl, validJpeg);

  // Clearing avatarImageUrl removes it cleanly
  const cleared = updatePersonaInStore(created, cyber.id, { avatarImageUrl: null });
  assert.equal(cleared.personas.find((p) => p.id === cyber.id)?.avatarImageUrl, undefined);

  // Backup export -> parse round-trip preserves avatar fields
  const backup = buildFullBackupPayload(created);
  const parsed = parseAndValidateBackupJson(JSON.stringify(backup));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    const restoredCyber = parsed.personas.find((p) => p.name === 'Cyber');
    assert.ok(restoredCyber);
    assert.equal(restoredCyber.avatarIcon, 'terminal');
    assert.equal(restoredCyber.avatarImageUrl, validJpeg);
  }

  // Settings storage persists alwaysShowTelemetry (defaults to false)
  const storage = createMemoryStorage();
  assert.equal(loadVoiceSettings(storage).alwaysShowTelemetry, false);
  saveVoiceSettings(
    { ...loadVoiceSettings(storage), alwaysShowTelemetry: true },
    storage
  );
  assert.equal(loadVoiceSettings(storage).alwaysShowTelemetry, true);
});
