import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRmsLevel,
  formatMicTestDuration,
  MIC_TEST_MAX_DURATION_MS,
  MIC_TEST_MIME_CANDIDATES,
  pickSupportedRecorderMimeType,
} from './micTest.ts';

test('MIC_TEST_MAX_DURATION_MS is capped at 10 seconds', () => {
  assert.equal(MIC_TEST_MAX_DURATION_MS, 10_000);
  assert.ok(MIC_TEST_MIME_CANDIDATES.length >= 3);
  assert.equal(MIC_TEST_MIME_CANDIDATES[0], 'audio/webm;codecs=opus');
});

test('pickSupportedRecorderMimeType chooses best desktop Chrome, Android, and Safari fallback', () => {
  // Desktop Chrome / Android Chromium supports opus in webm
  assert.equal(
    pickSupportedRecorderMimeType((mime) => mime === 'audio/webm;codecs=opus' || mime === 'audio/webm'),
    'audio/webm;codecs=opus'
  );

  // Fallback to plain webm when codecs param rejected
  assert.equal(
    pickSupportedRecorderMimeType((mime) => mime === 'audio/webm'),
    'audio/webm'
  );

  // Safari / iOS fallback to mp4
  assert.equal(
    pickSupportedRecorderMimeType((mime) => mime === 'audio/mp4'),
    'audio/mp4'
  );

  // Nothing supported -> empty string lets MediaRecorder pick default
  assert.equal(
    pickSupportedRecorderMimeType(() => false),
    ''
  );

  // Missing or throwing checker never crashes
  assert.equal(pickSupportedRecorderMimeType(null), '');
  assert.equal(
    pickSupportedRecorderMimeType((mime) => {
      if (mime === 'audio/webm;codecs=opus') {
        throw new Error('unsupported codec string');
      }
      return mime === 'audio/ogg;codecs=opus';
    }),
    'audio/ogg;codecs=opus'
  );
});

test('formatMicTestDuration clamps and formats mm:ss cleanly', () => {
  assert.equal(formatMicTestDuration(-500), '0:00');
  assert.equal(formatMicTestDuration(0), '0:00');
  assert.equal(formatMicTestDuration(999), '0:00');
  assert.equal(formatMicTestDuration(1000), '0:01');
  assert.equal(formatMicTestDuration(4300), '0:04');
  assert.equal(formatMicTestDuration(10_000), '0:10');
  assert.equal(formatMicTestDuration(25_000), '0:10');
  assert.equal(formatMicTestDuration(Number.NaN), '0:00');
});

test('computeRmsLevel returns 0 for silence, scaled value for speech, and clamps at 1', () => {
  assert.equal(computeRmsLevel(new Float32Array(0)), 0);
  assert.equal(computeRmsLevel(new Float32Array(256)), 0);

  const speech = new Float32Array(256).fill(0.08);
  const speechLevel = computeRmsLevel(speech);
  assert.ok(speechLevel > 0.3 && speechLevel < 0.45, `Unexpected speech level: ${speechLevel}`);

  const clipping = new Float32Array(256).fill(0.9);
  assert.equal(computeRmsLevel(clipping), 1);
});
