import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRmsLevel,
  float32ToInt16Pcm,
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
  resampleFloat32,
} from './audioCodec';

test('float32ToInt16Pcm clamps out-of-range samples and converts accurately', () => {
  const input = new Float32Array([-1.5, -1, 0, 0.5, 1, 2.0]);
  const pcm = float32ToInt16Pcm(input);
  assert.equal(pcm[0], -32768);
  assert.equal(pcm[1], -32768);
  assert.equal(pcm[2], 0);
  assert.ok(Math.abs(pcm[3] - 16384) <= 1);
  assert.equal(pcm[4], 32767);
  assert.equal(pcm[5], 32767);
});

test('PCM16 base64 round-trip preserves sine wave samples within quantization error', () => {
  const sampleCount = 160;
  const original = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    original[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.6;
  }

  const encoded = float32ToPcm16Base64(original, 16000, 16000);
  const decoded = pcm16Base64ToFloat32(encoded);

  assert.equal(decoded.length, sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    assert.ok(
      Math.abs(decoded[i] - original[i]) < 0.001,
      `Sample ${i} drifted: ${decoded[i]} vs ${original[i]}`
    );
  }
});

test('resampleFloat32 downsamples 48kHz to 16kHz cleanly', () => {
  const input = new Float32Array(480).fill(0.25);
  const downsampled = resampleFloat32(input, 48000, 16000);
  assert.equal(downsampled.length, 160);
  assert.ok(Math.abs(downsampled[0] - 0.25) < 0.0001);
  assert.ok(Math.abs(downsampled[159] - 0.25) < 0.0001);
});

test('computeRmsLevel returns 0 for silence and bounded positive value for speech', () => {
  assert.equal(computeRmsLevel(new Float32Array(128)), 0);
  const loud = new Float32Array(128).fill(0.5);
  assert.equal(computeRmsLevel(loud), 1);
  const soft = new Float32Array(128).fill(0.1);
  const level = computeRmsLevel(soft);
  assert.ok(level > 0.4 && level < 0.5);
});
