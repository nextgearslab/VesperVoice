import test from 'node:test';
import assert from 'node:assert/strict';
import { GEMINI_LIVE_VOICES } from '../constants/personas.ts';
import {
  buildVoicePreviewRequest,
  extractVoicePreviewAudio,
  VOICE_PREVIEW_MODEL,
  VOICE_PREVIEW_SAMPLE_TEXT,
} from '../server/voicePreview.ts';
import {
  buildVoicePreviewCacheKey,
  clearVoicePreviewCache,
  fnv1a64Hex,
  getCachedVoicePreview,
  hashVoicePreviewPrompt,
  hasWavRiffHeader,
  isClientVoicePreviewFresh,
  parseForceRefreshFlag,
  setCachedVoicePreview,
  validateVoicePreviewAudioBytes,
  validateVoicePreviewName,
  VOICE_PREVIEW_CACHE_VERSION,
  VOICE_PREVIEW_MAX_BYTES,
  VOICE_PREVIEW_MIN_BYTES,
  VoicePreviewRefreshLimiter,
  wrapPcm16AsWav,
} from './voicePreviewCache.ts';

test('buildVoicePreviewRequest targets gemini-3.8-flash-lite-tts with AUDIO modality and strict voice allowlist', () => {
  const req = buildVoicePreviewRequest('Zubenelgenubi');
  assert.ok(req);
  assert.equal(req.model, VOICE_PREVIEW_MODEL);
  assert.equal(req.model, 'gemini-3.8-flash-lite-tts');
  assert.deepEqual(req.config.responseModalities, ['AUDIO']);
  assert.equal(
    req.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Zubenelgenubi'
  );
  assert.equal(req.contents[0].parts[0].text, VOICE_PREVIEW_SAMPLE_TEXT);

  // Rejects unknown / malicious voice names
  assert.equal(buildVoicePreviewRequest('UnknownVoice'), null);
  assert.equal(buildVoicePreviewRequest('../Aoede'), null);
  assert.equal(buildVoicePreviewRequest(''), null);
  assert.equal(buildVoicePreviewRequest(null), null);
});

test('validateVoicePreviewName enforces the exact 30-voice allowlist and trims whitespace', () => {
  assert.equal(GEMINI_LIVE_VOICES.length, 30);
  for (const voice of GEMINI_LIVE_VOICES) {
    assert.equal(validateVoicePreviewName(voice.id), voice.id);
    assert.equal(validateVoicePreviewName(`  ${voice.id}  `), voice.id);
  }
  assert.equal(validateVoicePreviewName('aoede'), null); // case-sensitive official names
  assert.equal(validateVoicePreviewName('FakeVoice'), null);
  assert.equal(validateVoicePreviewName(''), null);
  assert.equal(validateVoicePreviewName(123), null);
  assert.equal(validateVoicePreviewName(undefined), null);
});

test('fnv1a64Hex and buildVoicePreviewCacheKey produce stable keys that auto-invalidate on model/prompt changes', () => {
  // Known FNV-1a 64-bit test vectors
  assert.equal(fnv1a64Hex(''), 'cbf29ce484222325');
  assert.equal(fnv1a64Hex('a'), 'af63dc4c8601ec8c');
  assert.equal(fnv1a64Hex('foobar'), '85944171f73967e8');

  const promptHash = hashVoicePreviewPrompt(VOICE_PREVIEW_SAMPLE_TEXT);
  assert.equal(promptHash.length, 16);
  assert.match(promptHash, /^[0-9a-f]{16}$/);
  assert.equal(promptHash, hashVoicePreviewPrompt(`  ${VOICE_PREVIEW_SAMPLE_TEXT}  `));

  const keyA = buildVoicePreviewCacheKey('Aoede');
  const keyAExplicit = buildVoicePreviewCacheKey(
    ' Aoede ',
    VOICE_PREVIEW_MODEL,
    VOICE_PREVIEW_SAMPLE_TEXT
  );
  assert.equal(keyA, keyAExplicit);
  assert.equal(keyA, `${VOICE_PREVIEW_CACHE_VERSION}:Aoede:${VOICE_PREVIEW_MODEL}:${promptHash}`);

  // Different voice, model, or sample text produces a distinct cache key
  assert.notEqual(keyA, buildVoicePreviewCacheKey('Gacrux'));
  assert.notEqual(
    keyA,
    buildVoicePreviewCacheKey('Aoede', 'gemini-4-tts', VOICE_PREVIEW_SAMPLE_TEXT)
  );
  assert.notEqual(
    keyA,
    buildVoicePreviewCacheKey('Aoede', VOICE_PREVIEW_MODEL, 'A brand new sample phrase.')
  );

  // Rejects unallowlisted voices or blank model/prompt
  assert.equal(buildVoicePreviewCacheKey('NotAVoice'), null);
  assert.equal(buildVoicePreviewCacheKey('Aoede', '', VOICE_PREVIEW_SAMPLE_TEXT), null);
  assert.equal(buildVoicePreviewCacheKey('Aoede', VOICE_PREVIEW_MODEL, '   '), null);
});

test('validateVoicePreviewAudioBytes accepts valid audio buffers and rejects empty/corrupt/non-audio payloads', () => {
  const validWav = wrapPcm16AsWav(new Uint8Array(256), 24000);
  const okRes = validateVoicePreviewAudioBytes(validWav, 'AUDIO/WAV');
  assert.deepEqual(okRes, {
    ok: true,
    mimeType: 'audio/wav',
    byteSize: validWav.byteLength,
  });

  // Defaults blank mimeType to audio/wav
  const okDefaultMime = validateVoicePreviewAudioBytes(new Uint8Array(VOICE_PREVIEW_MIN_BYTES), '');
  assert.equal(okDefaultMime.ok, true);
  if (okDefaultMime.ok) {
    assert.equal(okDefaultMime.mimeType, 'audio/wav');
  }

  // Rejects empty, too-small, oversized, and non-audio MIME types
  assert.equal(validateVoicePreviewAudioBytes(null, 'audio/wav').ok, false);
  assert.equal(validateVoicePreviewAudioBytes(new Uint8Array(0), 'audio/wav').ok, false);
  assert.equal(
    validateVoicePreviewAudioBytes(new Uint8Array(VOICE_PREVIEW_MIN_BYTES - 1), 'audio/wav').ok,
    false
  );
  assert.equal(
    validateVoicePreviewAudioBytes(new Uint8Array(VOICE_PREVIEW_MAX_BYTES + 1), 'audio/wav').ok,
    false
  );
  assert.equal(
    validateVoicePreviewAudioBytes(validWav, 'application/json').ok,
    false
  );
  assert.equal(validateVoicePreviewAudioBytes(validWav, 'text/plain').ok, false);
});

test('parseForceRefreshFlag handles query strings and JSON body flags cleanly', () => {
  assert.equal(parseForceRefreshFlag('1', undefined), true);
  assert.equal(parseForceRefreshFlag('true', undefined), true);
  assert.equal(parseForceRefreshFlag('YES', false), true);
  assert.equal(parseForceRefreshFlag(['1'], undefined), true);
  assert.equal(parseForceRefreshFlag(undefined, true), true);
  assert.equal(parseForceRefreshFlag(undefined, '1'), true);
  assert.equal(parseForceRefreshFlag(undefined, 1), true);

  assert.equal(parseForceRefreshFlag(undefined, undefined), false);
  assert.equal(parseForceRefreshFlag('0', false), false);
  assert.equal(parseForceRefreshFlag('false', undefined), false);
  assert.equal(parseForceRefreshFlag('', null), false);
});

test('isClientVoicePreviewFresh enforces cacheKey and cross-device server updatedAt match', () => {
  const expectedKey = buildVoicePreviewCacheKey('Aoede')!;

  // Fresh when cacheKey matches and server has no updatedAt (e.g. local-only mode)
  assert.equal(
    isClientVoicePreviewFresh(
      { cacheKey: expectedKey, updatedAt: '2026-12-18T10:00:00.000Z' },
      expectedKey,
      null
    ),
    true
  );

  // Fresh when server updatedAt matches entry updatedAt exactly
  assert.equal(
    isClientVoicePreviewFresh(
      { cacheKey: expectedKey, updatedAt: '2026-12-18T10:00:00.000Z' },
      expectedKey,
      '2026-12-18T10:00:00.000Z'
    ),
    true
  );

  // Stale when another device force-refreshed and server updatedAt changed
  assert.equal(
    isClientVoicePreviewFresh(
      { cacheKey: expectedKey, updatedAt: '2026-12-18T10:00:00.000Z' },
      expectedKey,
      '2026-12-18T10:05:00.000Z'
    ),
    false
  );

  // Stale when L1 entry has no updatedAt but server reports one
  assert.equal(
    isClientVoicePreviewFresh(
      { cacheKey: expectedKey, updatedAt: null },
      expectedKey,
      '2026-12-18T10:05:00.000Z'
    ),
    false
  );

  // Stale when cacheKey differs (phrase/model upgrade)
  assert.equal(
    isClientVoicePreviewFresh(
      { cacheKey: 'v1:Aoede:old-model:0000000000000000', updatedAt: '2026-12-18T10:05:00.000Z' },
      expectedKey,
      '2026-12-18T10:05:00.000Z'
    ),
    false
  );

  assert.equal(isClientVoicePreviewFresh(null, expectedKey, null), false);
});

test('VoicePreviewRefreshLimiter blocks rapid per-voice double-clicks and per-minute refresh bursts', () => {
  const limiter = new VoicePreviewRefreshLimiter({
    cooldownMs: 5_000,
    windowMs: 60_000,
    maxPerWindow: 3,
  });

  // First refresh allowed
  assert.deepEqual(limiter.checkAndRecord('user-1', 'Aoede', 1_000), { allowed: true });

  // Immediate double-click on same voice blocked by cooldown
  const blockedSame = limiter.checkAndRecord('user-1', 'Aoede', 2_500);
  assert.equal(blockedSame.allowed, false);
  if (!blockedSame.allowed) {
    assert.equal(blockedSame.reason, 'voice_cooldown');
    assert.equal(blockedSame.retryAfterSeconds, 4);
  }

  // Different voice for same user is allowed within window
  assert.deepEqual(limiter.checkAndRecord('user-1', 'Gacrux', 2_500), { allowed: true });
  assert.deepEqual(limiter.checkAndRecord('user-1', 'Fenrir', 3_000), { allowed: true });

  // 4th refresh within 60s window hits window limit
  const blockedWindow = limiter.checkAndRecord('user-1', 'Puck', 4_000);
  assert.equal(blockedWindow.allowed, false);
  if (!blockedWindow.allowed) {
    assert.equal(blockedWindow.reason, 'window_limit');
    assert.ok(blockedWindow.retryAfterSeconds >= 1);
  }

  // Different user is unaffected
  assert.deepEqual(limiter.checkAndRecord('user-2', 'Aoede', 4_000), { allowed: true });

  // After window expires, user-1 can refresh Aoede again
  assert.deepEqual(limiter.checkAndRecord('user-1', 'Aoede', 62_000), { allowed: true });
});

test('extractVoicePreviewAudio pulls base64 audio and defaults mimeType to audio/wav', () => {
  const extracted = extractVoicePreviewAudio({
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: {
                data: 'UklGRiQAAABXQVZF',
                mimeType: 'audio/wav',
              },
            },
          ],
        },
      },
    ],
  });
  assert.deepEqual(extracted, {
    audioBase64: 'UklGRiQAAABXQVZF',
    mimeType: 'audio/wav',
  });
  assert.equal(extractVoicePreviewAudio({ candidates: [] }), null);
});

test('voice preview cache stores per-voice audio in memory, respects server updatedAt, and WAV wrapper creates valid RIFF headers', () => {
  clearVoicePreviewCache();
  assert.equal(getCachedVoicePreview('Aoede'), null);

  setCachedVoicePreview({
    voiceName: 'Aoede',
    audioBase64: 'UklGRiQAAABXQVZF',
    mimeType: 'audio/wav',
    updatedAt: '2026-12-18T12:00:00.000Z',
  });
  assert.equal(getCachedVoicePreview('Aoede')?.audioBase64, 'UklGRiQAAABXQVZF');
  assert.equal(
    getCachedVoicePreview('Aoede', '2026-12-18T12:00:00.000Z')?.audioBase64,
    'UklGRiQAAABXQVZF'
  );
  // Cross-device invalidation: newer server timestamp bypasses stale RAM entry
  assert.equal(getCachedVoicePreview('Aoede', '2026-12-18T12:05:00.000Z'), null);
  assert.equal(getCachedVoicePreview('Gacrux'), null);

  const rawPcm = new Uint8Array([0, 0, 127, 0, 0, 0, 128, 255]);
  assert.equal(hasWavRiffHeader(rawPcm), false);
  const wrapped = wrapPcm16AsWav(rawPcm, 24000);
  assert.equal(hasWavRiffHeader(wrapped), true);
  assert.equal(wrapped.byteLength, 44 + rawPcm.byteLength);
});
