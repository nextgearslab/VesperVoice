import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptSecret,
  encryptSecret,
  evaluateRegistrationPolicy,
  hashPassword,
  hashSessionToken,
  maskApiKeyPreview,
  parseCookieHeader,
  resolveSessionSecret,
  validateCredentials,
  verifyPassword,
} from '../server/cryptoUtils';
import {
  appendTrackedCaption,
  appendUserTextCaption,
  formatDayDividerLabel,
  groupCaptionsWithDayDividers,
} from './captions';
import type { CaptionEntry } from './captions';
import { createStarterPersonas, PERSONAS_STORAGE_KEY } from './personaStorage';
import type { StorageLike } from './settingsStorage';
import {
  detectLegacyLocalData,
  hasAcknowledgedLocalImport,
  markLocalImportAcknowledged,
} from './syncClient';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('scrypt password hashing produces salted hashes and verifies accurately', async () => {
  const h1 = await hashPassword('vesper-secret-pass-42');
  const h2 = await hashPassword('vesper-secret-pass-42');

  assert.ok(h1.startsWith('scrypt$'));
  assert.notEqual(h1, h2, 'Each password hash must use a unique random salt');

  assert.equal(await verifyPassword('vesper-secret-pass-42', h1), true);
  assert.equal(await verifyPassword('vesper-secret-pass-42', h2), true);
  assert.equal(await verifyPassword('wrong-password-99', h1), false);
  assert.equal(await verifyPassword('vesper-secret-pass-42', 'not-a-valid-hash'), false);
});

test('AES-256-GCM secret encryption round-trips cleanly and rejects tampering or wrong keys', () => {
  const secret = 'test-session-secret-0123456789abcdef';
  const apiKey = 'AIzaSyFakeKeyForUnitTesting123456789';

  const enc1 = encryptSecret(apiKey, secret);
  const enc2 = encryptSecret(apiKey, secret);

  assert.ok(enc1.startsWith('aes256gcm$'));
  assert.notEqual(enc1, enc2, 'Each encryption must use a fresh random IV');
  assert.ok(!enc1.includes(apiKey), 'Ciphertext must never contain plaintext key');

  assert.equal(decryptSecret(enc1, secret), apiKey);
  assert.equal(decryptSecret(enc2, secret), apiKey);

  // Wrong secret key returns null
  assert.equal(decryptSecret(enc1, 'different-secret-key'), null);

  // Tampered ciphertext fails GCM authentication tag verification
  const parts = enc1.split('$');
  const tampered = `${parts[0]}$${parts[1]}$${parts[2]}$${parts[3].slice(0, -2)}AA`;
  assert.equal(decryptSecret(tampered, secret), null);

  assert.equal(maskApiKeyPreview(apiKey), 'AIza••••6789');
  assert.equal(maskApiKeyPreview(''), null);
});

test('resolveSessionSecret throws in production with DATABASE_URL if SESSION_SECRET is missing', () => {
  assert.throws(
    () =>
      resolveSessionSecret({
        envSecret: '',
        hasDatabaseUrl: true,
        isProduction: true,
      }),
    /SESSION_SECRET must be set/
  );

  assert.equal(
    resolveSessionSecret({
      envSecret: 'my-prod-secret',
      hasDatabaseUrl: true,
      isProduction: true,
    }),
    'my-prod-secret'
  );

  // Deterministic dev fallback in non-production
  const dev1 = resolveSessionSecret({
    envSecret: '',
    hasDatabaseUrl: true,
    isProduction: false,
  });
  const dev2 = resolveSessionSecret({
    envSecret: '',
    hasDatabaseUrl: true,
    isProduction: false,
  });
  assert.equal(dev1, dev2);
  assert.ok(dev1.length >= 16);
});

test('registration policy assigns admin to first user and enforces ALLOW_REGISTRATION afterwards', () => {
  // First user ALWAYS gets admin even if ALLOW_REGISTRATION=false
  assert.deepEqual(
    evaluateRegistrationPolicy({ existingUserCount: 0, allowRegistrationEnv: 'false' }),
    { allowed: true, role: 'admin' }
  );

  // Subsequent users blocked when ALLOW_REGISTRATION=false
  const blocked = evaluateRegistrationPolicy({
    existingUserCount: 1,
    allowRegistrationEnv: 'false',
  });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.reason);

  // Subsequent users allowed as 'user' by default or when ALLOW_REGISTRATION=true
  assert.deepEqual(
    evaluateRegistrationPolicy({ existingUserCount: 3, allowRegistrationEnv: 'true' }),
    { allowed: true, role: 'user' }
  );
  assert.deepEqual(
    evaluateRegistrationPolicy({ existingUserCount: 2, allowRegistrationEnv: undefined }),
    { allowed: true, role: 'user' }
  );

  // Credential validation & cookie/token helpers
  assert.equal(validateCredentials('ab', 'password123').ok, false);
  assert.equal(validateCredentials('alex_1', 'short').ok, false);
  assert.equal(validateCredentials('bad user!', 'password123').ok, false);
  const valid = validateCredentials('Alex_01', 'strongpass123');
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.normalizedUsername, 'alex_01');
  }

  const cookies = parseCookieHeader('foo=bar; vesper_session=tok_123%2Babc; theme=dark');
  assert.equal(cookies.vesper_session, 'tok_123+abc');
  assert.equal(hashSessionToken('abc').length, 64);
});

test('Discord day dividers label Today, Yesterday, and older dates while preserving Duplex transcriptIds', () => {
  const now = new Date(2026, 11, 17, 14, 30, 0).getTime(); // Dec 17, 2026 14:30 local
  const todayMorning = new Date(2026, 11, 17, 9, 15, 0).getTime();
  const yesterdayEve = new Date(2026, 11, 16, 21, 5, 0).getTime();
  const olderDay = new Date(2026, 10, 4, 18, 0, 0).getTime(); // Nov 4, 2026

  assert.equal(formatDayDividerLabel(todayMorning, now), 'Today');
  assert.equal(formatDayDividerLabel(yesterdayEve, now), 'Yesterday');
  assert.equal(formatDayDividerLabel(olderDay, now), 'November 4, 2026');

  // Build entries across 3 calendar days (including a legacy entry without createdAt & Duplex tracked entry)
  const legacyOlder: CaptionEntry = {
    id: 'legacy-1',
    speaker: 'user',
    text: 'Old message without ISO createdAt',
    timestamp: olderDay,
    isFinal: true,
    kind: 'message',
  };
  let entries: CaptionEntry[] = [legacyOlder];
  entries = appendUserTextCaption(entries, 'Yesterday follow-up', yesterdayEve);
  entries = appendTrackedCaption(entries, 'tr_user_1', 'user', 'Hello today', true, todayMorning, 'tr_user_1');
  entries = appendTrackedCaption(
    entries,
    'tr_model_1',
    'model',
    'Hey back!',
    true,
    todayMorning + 60_000,
    'tr_model_1'
  );

  // New entries carry real ISO createdAt timestamps
  assert.ok(typeof entries[1].createdAt === 'string' && entries[1].createdAt.includes('T'));
  assert.equal(entries[2].transcriptId, 'tr_user_1');
  assert.equal(entries[3].transcriptId, 'tr_model_1');

  const timeline = groupCaptionsWithDayDividers(entries, now);
  const dividers = timeline.filter((item) => item.kind === 'day_divider');
  assert.equal(dividers.length, 3);
  assert.equal(dividers[0].label, 'November 4, 2026');
  assert.equal(dividers[1].label, 'Yesterday');
  assert.equal(dividers[2].label, 'Today');

  // Same-day messages share a single Today divider and keep Duplex transcriptIds intact
  const todayEntries = timeline
    .slice(timeline.indexOf(dividers[2]) + 1)
    .filter((item) => item.kind === 'entry');
  assert.equal(todayEntries.length, 2);
  assert.equal(todayEntries[0].entry.transcriptId, 'tr_user_1');
  assert.equal(todayEntries[1].entry.transcriptId, 'tr_model_1');
});

test('detectLegacyLocalData detects saved local chats and respects per-user acknowledgement', () => {
  const storage = createMemoryStorage();
  assert.equal(detectLegacyLocalData(storage).hasData, false);

  const starters = createStarterPersonas();
  starters[0].captions = appendUserTextCaption([], 'Remember my local chat', Date.now());
  storage.setItem(
    PERSONAS_STORAGE_KEY,
    JSON.stringify({ personas: starters, activePersonaId: starters[0].id })
  );

  const summary = detectLegacyLocalData(storage);
  assert.equal(summary.hasData, true);
  assert.equal(summary.personaCount, starters.length);
  assert.equal(summary.messageCount, 1);

  assert.equal(hasAcknowledgedLocalImport('user-1', storage), false);
  markLocalImportAcknowledged('user-1', storage);
  assert.equal(hasAcknowledgedLocalImport('user-1', storage), true);
  assert.equal(hasAcknowledgedLocalImport('user-2', storage), false);
});
