import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasProtectedLockedPersonaFieldChange,
  isAllowedWsOrigin,
  MAX_IMPORT_MESSAGES_PER_PERSONA,
  MAX_IMPORT_PERSONAS,
  MAX_IMPORT_PINS_PER_PERSONA,
  MAX_IMPORT_SUMMARIES_PER_PERSONA,
  MAX_IMPORT_TOTAL_MESSAGES,
  redactSensitiveErrorText,
  SlidingWindowRateLimiter,
  validateImportPayloadBounds,
} from './serverHardening.ts';
import { formatHumanReadableAiError } from './aiCascadeProfiles.ts';

test('redactSensitiveErrorText strips query keys, headers, bearer tokens, and AIza keys', () => {
  const raw =
    'GET https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456&alt=json failed\nx-goog-api-key: secret-header-token\tBearer eyJhbGciOiJIUzI1NiJ9.payload.sig';
  const redacted = redactSensitiveErrorText(raw, 500);
  assert.doesNotMatch(redacted, /AIzaSy/);
  assert.doesNotMatch(redacted, /secret-header-token/);
  assert.doesNotMatch(redacted, /eyJhbGci/);
  assert.match(redacted, /\?key=\[REDACTED\]/);
  assert.match(redacted, /x-goog-api-key:\s*\[REDACTED\]/i);
  assert.match(redacted, /Bearer \[REDACTED\]/);
  assert.doesNotMatch(redacted, /[\r\n\t]/);

  const standaloneKey = redactSensitiveErrorText('Invalid key AIzaSy99887766554433221100aabbccdd');
  assert.equal(standaloneKey, 'Invalid key [REDACTED]');

  const truncated = redactSensitiveErrorText('x'.repeat(100), 24);
  assert.equal(truncated.length, 24);
  assert.ok(truncated.endsWith('…'));
});

test('formatHumanReadableAiError redacts embedded API keys in fallback messages', () => {
  const err = new Error(
    'Request failed for https://generativelanguage.googleapis.com/v1beta/x?key=AIzaSyTestSecretKey1234567890abcd'
  );
  const msg = formatHumanReadableAiError(err);
  assert.doesNotMatch(msg, /AIzaSyTestSecretKey/);
});

test('SlidingWindowRateLimiter enforces window limits, resets cleanly, and stays bounded', () => {
  const limiter = new SlidingWindowRateLimiter({
    windowMs: 60_000,
    maxAttempts: 3,
    maxKeys: 20,
  });

  const t0 = 1_000_000;
  assert.deepEqual(limiter.checkAndRecord('user-a', t0), { allowed: true });
  assert.deepEqual(limiter.checkAndRecord('user-a', t0 + 1_000), { allowed: true });
  assert.deepEqual(limiter.checkAndRecord('user-a', t0 + 2_000), { allowed: true });

  const blocked = limiter.checkAndRecord('user-a', t0 + 3_000);
  assert.equal(blocked.allowed, false);
  if (!blocked.allowed) {
    assert.equal(blocked.retryAfterSec, 57);
  }

  // Allowed again after window expires
  assert.deepEqual(limiter.checkAndRecord('user-a', t0 + 60_001), { allowed: true });

  // Reset clears bucket immediately
  limiter.reset('user-a');
  assert.deepEqual(limiter.checkAndRecord('user-a', t0 + 60_002), { allowed: true });

  // High key cardinality stays bounded at maxKeys
  for (let i = 0; i < 40; i += 1) {
    limiter.checkAndRecord(`ip-${i}`, t0 + 70_000);
  }
  assert.ok(limiter.size() <= 20);
});

test('isAllowedWsOrigin validates same-origin, Cloudflare x-forwarded-host, and dev-only localhost cross-port', () => {
  // Missing Origin (non-browser client) allowed
  assert.equal(
    isAllowedWsOrigin({
      originHeader: undefined,
      hostHeader: 'vesper.nextgearslab.com',
      isProduction: true,
    }),
    true
  );

  // Exact match on Host (including default port normalization)
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'https://vesper.nextgearslab.com',
      hostHeader: 'vesper.nextgearslab.com:443',
      isProduction: true,
    }),
    true
  );

  // Cloudflare Tunnel: first comma-separated x-forwarded-host entry (trimmed & lowercased)
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'https://vesper.nextgearslab.com',
      hostHeader: 'vesper-voice:3000',
      forwardedHostHeader: ' Vesper.NextGearsLab.com , internal-proxy.local ',
      isProduction: true,
    }),
    true
  );

  // Second comma-separated x-forwarded-host entry must NOT be trusted
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'https://evil.example.com',
      hostHeader: 'vesper-voice:3000',
      forwardedHostHeader: 'vesper.nextgearslab.com, evil.example.com',
      isProduction: true,
    }),
    false
  );

  // Cross-site Origin rejected in production and dev
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'https://attacker.example',
      hostHeader: 'vesper.nextgearslab.com',
      isProduction: true,
    }),
    false
  );
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'https://attacker.example',
      hostHeader: 'localhost:3000',
      isProduction: false,
    }),
    false
  );

  // Dev-only cross-port localhost / 127.0.0.1 allowed ONLY when isProduction === false
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'http://localhost:5173',
      hostHeader: 'localhost:3000',
      isProduction: false,
    }),
    true
  );
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'http://127.0.0.1:5173',
      hostHeader: 'localhost:3000',
      isProduction: false,
    }),
    true
  );

  // Strict in production: cross-port localhost is REJECTED when isProduction === true
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'http://localhost:5173',
      hostHeader: 'localhost:3000',
      isProduction: true,
    }),
    false
  );
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'http://127.0.0.1:5173',
      hostHeader: '127.0.0.1:3000',
      isProduction: true,
    }),
    false
  );

  // Malformed Origin rejected
  assert.equal(
    isAllowedWsOrigin({
      originHeader: 'not-a-url',
      hostHeader: 'vesper.nextgearslab.com',
      isProduction: true,
    }),
    false
  );
});

test('hasProtectedLockedPersonaFieldChange allows lock-safe fields and blocks protected identity/prompt edits', () => {
  const base = {
    name: 'Maya',
    systemInstruction: 'You are Maya.',
    voiceName: 'Aoede',
    mode: 'live',
    avatarColor: '#5865F2',
    avatarIcon: null,
    avatarImageUrl: null,
    vibePrompt: 'late night friend',
  };

  // Identical protected fields (e.g. changing pinned, groupName, sidebarNote, voiceFx, thinkingLevel)
  assert.equal(hasProtectedLockedPersonaFieldChange(base, { ...base }), false);
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, {
      ...base,
      avatarColor: '#5865f2', // case-insensitive hex equality
    }),
    false
  );

  // Each protected field triggers true
  assert.equal(hasProtectedLockedPersonaFieldChange(base, { ...base, name: 'Maya 2' }), true);
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, { ...base, systemInstruction: 'Changed prompt' }),
    true
  );
  assert.equal(hasProtectedLockedPersonaFieldChange(base, { ...base, voiceName: 'Puck' }), true);
  assert.equal(hasProtectedLockedPersonaFieldChange(base, { ...base, mode: 'duplex' }), true);
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, { ...base, avatarColor: '#ED4245' }),
    true
  );
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, { ...base, avatarIcon: 'sparkles' }),
    true
  );
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, {
      ...base,
      avatarImageUrl: 'data:image/png;base64,abc',
    }),
    true
  );
  assert.equal(
    hasProtectedLockedPersonaFieldChange(base, { ...base, vibePrompt: 'different vibe' }),
    true
  );
});

test('validateImportPayloadBounds accepts personal backups and rejects row-explosion payloads', () => {
  assert.equal(validateImportPayloadBounds([]).ok, false);
  assert.equal(validateImportPayloadBounds(null).ok, false);

  const okRes = validateImportPayloadBounds([
    {
      id: 'p1',
      name: 'Maya',
      captions: [{ id: 'm1', speaker: 'user', text: 'hi' }],
      callSummaries: [{ id: 's1', summary: 'chatted' }],
      pinnedMessages: [{ messageId: 'm1' }],
    },
  ]);
  assert.deepEqual(okRes, { ok: true, personaCount: 1, totalMessages: 1 });

  // Too many personas
  const tooManyPersonas = Array.from({ length: MAX_IMPORT_PERSONAS + 1 }, (_, i) => ({
    id: `p-${i}`,
    name: `P${i}`,
  }));
  assert.equal(validateImportPayloadBounds(tooManyPersonas).ok, false);

  // Too many messages in one persona
  const hugeSinglePersona = [
    {
      id: 'p1',
      name: 'Huge',
      captions: new Array(MAX_IMPORT_MESSAGES_PER_PERSONA + 1),
    },
  ];
  assert.equal(validateImportPayloadBounds(hugeSinglePersona).ok, false);

  // Too many total messages across personas
  const perPersona = Math.floor(MAX_IMPORT_TOTAL_MESSAGES / 2) + 1;
  const tooManyTotal = [
    { id: 'p1', name: 'A', captions: new Array(perPersona) },
    { id: 'p2', name: 'B', captions: new Array(perPersona) },
  ];
  assert.equal(validateImportPayloadBounds(tooManyTotal).ok, false);

  // Too many call summaries
  const tooManySummaries = [
    { id: 'p1', name: 'A', callSummaries: new Array(MAX_IMPORT_SUMMARIES_PER_PERSONA + 1) },
  ];
  assert.equal(validateImportPayloadBounds(tooManySummaries).ok, false);

  // Too many pins
  const tooManyPins = [
    { id: 'p1', name: 'A', pinnedMessages: new Array(MAX_IMPORT_PINS_PER_PERSONA + 1) },
  ];
  assert.equal(validateImportPayloadBounds(tooManyPins).ok, false);
});
