import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCameraTrackConstraints,
  estimateBase64ByteSize,
  formatByteSizeKb,
} from './imageFrame';
import {
  computeMirroredBarLevels,
  hasActiveVisualizerEnergy,
  hexToRgba,
} from './visualizerMath';
import { isDocumentPipSupported } from '../hooks/useDocumentPip';

test('estimateBase64ByteSize and formatByteSizeKb accurately calculate JPEG frame sizes', () => {
  assert.equal(estimateBase64ByteSize(''), 0);
  // "Hello" -> "SGVsbG8=" (5 bytes)
  assert.equal(estimateBase64ByteSize('SGVsbG8='), 5);
  // "Hi" -> "SGk=" (2 bytes); "A" -> "QQ==" (1 byte)
  assert.equal(estimateBase64ByteSize('QQ=='), 1);
  // Strips data URL prefix cleanly
  assert.equal(estimateBase64ByteSize('data:image/jpeg;base64,SGVsbG8='), 5);

  assert.equal(formatByteSizeKb(0), '0.0 KB');
  assert.equal(formatByteSizeKb(43_520), '42.5 KB');
  assert.equal(formatByteSizeKb(120 * 1024), '120 KB');
});

test('buildCameraTrackConstraints configures ideal facingMode for front and rear cameras', () => {
  const front = buildCameraTrackConstraints('user');
  assert.deepEqual(front.facingMode, { ideal: 'user' });
  assert.deepEqual(front.width, { ideal: 1280 });
  assert.deepEqual(front.height, { ideal: 720 });

  const rear = buildCameraTrackConstraints('environment');
  assert.deepEqual(rear.facingMode, { ideal: 'environment' });
});

test('computeMirroredBarLevels produces symmetric mirrored bars and decays cleanly to zero', () => {
  const bins = new Uint8Array(128);
  for (let i = 1; i < 64; i += 1) {
    bins[i] = 180;
  }

  const levels = computeMirroredBarLevels(bins, 29);
  assert.equal(levels.length, 29);

  // Mirrored symmetry: bar[i] === bar[len - 1 - i]
  for (let i = 0; i < 14; i += 1) {
    assert.ok(
      Math.abs(levels[i] - levels[28 - i]) < 1e-9,
      `Expected symmetric bar levels at ${i} and ${28 - i}`
    );
  }
  assert.equal(hasActiveVisualizerEnergy(levels), true);

  // Repeated decay with null/silent input converges cleanly to inactive energy
  let decayed = levels;
  for (let step = 0; step < 30; step += 1) {
    decayed = computeMirroredBarLevels(null, 29, decayed, { decay: 0.28, fallbackLevel: 0 });
  }
  assert.equal(hasActiveVisualizerEnergy(decayed), false);
});

test('hexToRgba safely parses 3-digit, 6-digit, and fallback hex colors', () => {
  assert.equal(hexToRgba('#23A55A', 0.5), 'rgba(35, 165, 90, 0.5)');
  assert.equal(hexToRgba('#fff', 1), 'rgba(255, 255, 255, 1)');
  assert.equal(hexToRgba('invalid', 0.8), 'rgba(88, 101, 242, 0.8)');
});

test('isDocumentPipSupported accurately feature-detects Document Picture-in-Picture', () => {
  assert.equal(isDocumentPipSupported(null), false);
  assert.equal(isDocumentPipSupported({}), false);
  assert.equal(
    isDocumentPipSupported({
      documentPictureInPicture: {} as unknown as { requestWindow: () => Promise<Window> },
    }),
    false
  );
  assert.equal(
    isDocumentPipSupported({
      documentPictureInPicture: {
        requestWindow: async () => ({}) as Window,
      },
    }),
    true
  );
});
