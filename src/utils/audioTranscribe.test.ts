import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIO_TRANSCRIBE_MAX_BASE64_CHARS,
  AUDIO_TRANSCRIBE_MODEL_CHAIN,
  cleanTranscribedText,
  extractBase64FromDataUrl,
  formatDictationElapsed,
  isOverconstrainedMicError,
  normalizeTranscribeAudioMimeType,
  shouldDiscardShortDictation,
  validateTranscribeAudioPayload,
} from './audioTranscribe.ts';
import { TEXT_MODEL_REFERENCE_RATES } from './costEstimator.ts';

test('normalizeTranscribeAudioMimeType accepts allowlisted audio types and strips codecs', () => {
  assert.equal(normalizeTranscribeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeTranscribeAudioMimeType('AUDIO/OGG; codecs=opus'), 'audio/ogg');
  assert.equal(normalizeTranscribeAudioMimeType('audio/mp4'), 'audio/mp4');
  assert.equal(normalizeTranscribeAudioMimeType(' audio/mpeg '), 'audio/mpeg');
  assert.equal(normalizeTranscribeAudioMimeType('audio/wav;rate=16000'), 'audio/wav');

  assert.equal(normalizeTranscribeAudioMimeType('audio/flac'), null);
  assert.equal(normalizeTranscribeAudioMimeType('video/webm'), null);
  assert.equal(normalizeTranscribeAudioMimeType('text/plain'), null);
  assert.equal(normalizeTranscribeAudioMimeType(''), null);
  assert.equal(normalizeTranscribeAudioMimeType(null), null);
});

test('validateTranscribeAudioPayload accepts valid audio and rejects invalid or oversized payloads', () => {
  const valid = validateTranscribeAudioPayload({
    audioBase64: 'UklGRg==',
    mimeType: 'audio/webm;codecs=opus',
  });
  assert.deepEqual(valid, {
    ok: true,
    audioBase64: 'UklGRg==',
    mimeType: 'audio/webm',
  });

  // Strips embedded whitespace safely
  const spaced = validateTranscribeAudioPayload({
    audioBase64: 'UklG\nRg== ',
    mimeType: 'audio/mp4',
  });
  assert.equal(spaced.ok, true);
  if (spaced.ok) {
    assert.equal(spaced.audioBase64, 'UklGRg==');
  }

  // Rejects bad MIME
  assert.equal(
    validateTranscribeAudioPayload({ audioBase64: 'UklGRg==', mimeType: 'audio/aac' }).ok,
    false
  );

  // Rejects empty / non-base64 / data URL prefix
  assert.equal(
    validateTranscribeAudioPayload({ audioBase64: '   ', mimeType: 'audio/webm' }).ok,
    false
  );
  assert.equal(
    validateTranscribeAudioPayload({ audioBase64: 'not!valid@base64', mimeType: 'audio/webm' }).ok,
    false
  );
  assert.equal(
    validateTranscribeAudioPayload({
      audioBase64: 'data:audio/webm;base64,UklGRg==',
      mimeType: 'audio/webm',
    }).ok,
    false
  );

  // Rejects oversized base64 string
  assert.equal(
    validateTranscribeAudioPayload({
      audioBase64: 'A'.repeat(AUDIO_TRANSCRIBE_MAX_BASE64_CHARS + 4),
      mimeType: 'audio/webm',
    }).ok,
    false
  );

  // Rejects non-object body
  assert.equal(validateTranscribeAudioPayload(null).ok, false);
});

test('shouldDiscardShortDictation guards accidental taps and empty blobs', () => {
  assert.equal(shouldDiscardShortDictation(0, 1024), true);
  assert.equal(shouldDiscardShortDictation(399, 1024), true);
  assert.equal(shouldDiscardShortDictation(Number.NaN, 1024), true);
  assert.equal(shouldDiscardShortDictation(1500, 0), true);
  assert.equal(shouldDiscardShortDictation(400, 1), false);
  assert.equal(shouldDiscardShortDictation(4500, 24_000), false);
});

test('formatDictationElapsed formats mm:ss and clamps cleanly to [0, 90s]', () => {
  assert.equal(formatDictationElapsed(0), '0:00');
  assert.equal(formatDictationElapsed(-500), '0:00');
  assert.equal(formatDictationElapsed(4_200), '0:04');
  assert.equal(formatDictationElapsed(65_000), '1:05');
  assert.equal(formatDictationElapsed(90_000), '1:30');
  assert.equal(formatDictationElapsed(120_000), '1:30');
});

test('cleanTranscribedText preserves speech and strips quotes, fences, and silence sentinels', () => {
  assert.equal(
    cleanTranscribedText('A sarcastic late-night coding buddy who loves synthwave.'),
    'A sarcastic late-night coding buddy who loves synthwave.'
  );
  assert.equal(cleanTranscribedText('"Hello there, friend."'), 'Hello there, friend.');
  assert.equal(cleanTranscribedText('“Quiet helper.”'), 'Quiet helper.');
  assert.equal(cleanTranscribedText('```\nLine one\nline two.\n```'), 'Line one line two.');
  assert.equal(cleanTranscribedText('   '), '');
  assert.equal(cleanTranscribedText('[silence]'), '');
  assert.equal(cleanTranscribedText('(No speech)'), '');
  assert.equal(cleanTranscribedText('[Inaudible]'), '');
  assert.equal(cleanTranscribedText('""'), '');
  assert.equal(cleanTranscribedText(null), '');
});

test('extractBase64FromDataUrl handles codec parameters in data URL prefix', () => {
  assert.equal(
    extractBase64FromDataUrl('data:audio/webm;codecs=opus;base64,UklGRg=='),
    'UklGRg=='
  );
  assert.equal(extractBase64FromDataUrl('UklGRg=='), 'UklGRg==');
  assert.equal(extractBase64FromDataUrl(''), '');
});

test('isOverconstrainedMicError detects DOMException, plain objects, and wrapped causes', () => {
  assert.equal(
    isOverconstrainedMicError(new DOMException('bad constraint', 'OverconstrainedError')),
    true
  );
  assert.equal(isOverconstrainedMicError({ name: 'OverconstrainedError' }), true);
  assert.equal(
    isOverconstrainedMicError(new Error('wrapped', { cause: { name: 'OverconstrainedError' } })),
    true
  );
  assert.equal(isOverconstrainedMicError(new Error('permission denied')), false);
  assert.equal(isOverconstrainedMicError(null), false);
});

test('every AUDIO_TRANSCRIBE_MODEL_CHAIN model has reference pricing in costEstimator', () => {
  assert.ok(AUDIO_TRANSCRIBE_MODEL_CHAIN.length > 0);
  for (const model of AUDIO_TRANSCRIBE_MODEL_CHAIN) {
    assert.ok(
      Object.hasOwn(TEXT_MODEL_REFERENCE_RATES, model),
      `Missing reference pricing rate for transcription model "${model}"`
    );
  }
});
