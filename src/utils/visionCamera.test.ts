import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countVideoInputDevices,
  detectHasMultipleVideoInputs,
  detectIsMobileOrTouchDevice,
  formatVisionSourceLabel,
  getVisionCropFingerprint,
  hasMultipleVideoInputDevices,
  hasVisionCropChanged,
  mapDisplayCropToCanvasPixels,
  mapDisplayCropToSourceCrop,
  mapSourceCropToDisplayCrop,
  resizeCropRect,
  shouldMirrorCameraPreview,
  shouldShowCameraFlipButton,
} from './visionCamera.ts';

function assertNear(actual: number, expected: number, eps = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('countVideoInputDevices and hasMultipleVideoInputDevices hide Flip on single-camera desktop and show on 2+ cameras', () => {
  // Single desktop USB webcam + audio devices -> 1 camera -> false
  const singleDesktop = [
    { kind: 'audioinput', deviceId: 'mic-1', label: 'Headset Mic' },
    { kind: 'audiooutput', deviceId: 'spk-1', label: 'Headphones' },
    { kind: 'videoinput', deviceId: 'cam-1', label: 'HD Webcam eMeet C960 (328f:006d)' },
  ];
  assert.equal(countVideoInputDevices(singleDesktop), 1);
  assert.equal(hasMultipleVideoInputDevices(singleDesktop), false);

  // Duplicate deviceId for the same webcam still counts as 1
  const duplicateIdDesktop = [
    { kind: 'videoinput', deviceId: 'cam-1', label: 'HD Webcam eMeet C960' },
    { kind: 'videoinput', deviceId: 'cam-1', label: 'HD Webcam eMeet C960' },
  ];
  assert.equal(countVideoInputDevices(duplicateIdDesktop), 1);
  assert.equal(hasMultipleVideoInputDevices(duplicateIdDesktop), false);

  // Mobile front + rear cameras -> 2 cameras -> true
  const mobileDual = [
    { kind: 'videoinput', deviceId: 'front-id', label: 'camera2 1, facing front' },
    { kind: 'videoinput', deviceId: 'back-id', label: 'camera2 0, facing back' },
  ];
  assert.equal(countVideoInputDevices(mobileDual), 2);
  assert.equal(hasMultipleVideoInputDevices(mobileDual), true);

  // Multi-webcam desktop -> 2 cameras -> true
  const multiDesktop = [
    { kind: 'videoinput', deviceId: 'usb-1', label: 'HD Webcam eMeet C960' },
    { kind: 'videoinput', deviceId: 'usb-2', label: 'Logitech Brio 4K' },
  ];
  assert.equal(countVideoInputDevices(multiDesktop), 2);
  assert.equal(hasMultipleVideoInputDevices(multiDesktop), true);

  // Pre-permission empty deviceId placeholders: 1 placeholder -> false, 2 placeholders -> true
  assert.equal(
    hasMultipleVideoInputDevices([{ kind: 'videoinput', deviceId: '', label: '' }]),
    false
  );
  assert.equal(
    hasMultipleVideoInputDevices([
      { kind: 'videoinput', deviceId: '', label: '' },
      { kind: 'videoinput', deviceId: '', label: '' },
    ]),
    true
  );

  // Empty / malformed entries stay safe
  assert.equal(countVideoInputDevices([null, undefined, { kind: 'audioinput' }]), 0);
  assert.equal(hasMultipleVideoInputDevices([]), false);
});

test('detectHasMultipleVideoInputs safely handles async enumerateDevices and missing APIs', async () => {
  assert.equal(await detectHasMultipleVideoInputs(null), false);

  const singleRes = await detectHasMultipleVideoInputs({
    enumerateDevices: async () => [
      { kind: 'videoinput', deviceId: 'cam-1', label: 'eMeet C960', groupId: 'g1', toJSON: () => ({}) },
    ],
  });
  assert.equal(singleRes, false);

  const dualRes = await detectHasMultipleVideoInputs({
    enumerateDevices: async () => [
      { kind: 'videoinput', deviceId: 'cam-1', label: 'Front', groupId: 'g1', toJSON: () => ({}) },
      { kind: 'videoinput', deviceId: 'cam-2', label: 'Rear', groupId: 'g2', toJSON: () => ({}) },
    ],
  });
  assert.equal(dualRes, true);

  const failedRes = await detectHasMultipleVideoInputs({
    enumerateDevices: async () => {
      throw new Error('Permission blocked');
    },
  });
  assert.equal(failedRes, false);
});

test('shouldShowCameraFlipButton and formatVisionSourceLabel stay honest per source & camera count', () => {
  assert.equal(
    shouldShowCameraFlipButton({ watchSource: 'camera', hasMultipleCameras: false }),
    false
  );
  assert.equal(
    shouldShowCameraFlipButton({ watchSource: 'camera', hasMultipleCameras: true }),
    true
  );
  assert.equal(
    shouldShowCameraFlipButton({ watchSource: 'screen', hasMultipleCameras: true }),
    false
  );
  assert.equal(
    shouldShowCameraFlipButton({ watchSource: null, hasMultipleCameras: true }),
    false
  );

  assert.equal(
    formatVisionSourceLabel({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: false,
    }),
    'Camera'
  );
  assert.equal(
    formatVisionSourceLabel({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
    }),
    'Front Camera'
  );
  assert.equal(
    formatVisionSourceLabel({
      watchSource: 'camera',
      cameraFacingMode: 'environment',
      hasMultipleCameras: true,
    }),
    'Rear Camera'
  );
  assert.equal(
    formatVisionSourceLabel({
      watchSource: 'screen',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
    }),
    'Screen Share'
  );
});

test('shouldMirrorCameraPreview never mirrors desktop/single-camera or Crop Edit mode', () => {
  // Desktop single webcam -> NEVER mirrored
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: false,
      isMobileOrTouchDevice: false,
      isEditingCrop: false,
    }),
    false
  );

  // Desktop multi-webcam -> NEVER mirrored
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
      isMobileOrTouchDevice: false,
      isEditingCrop: false,
    }),
    false
  );

  // Mobile with only 1 camera -> NEVER mirrored
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: false,
      isMobileOrTouchDevice: true,
      isEditingCrop: false,
    }),
    false
  );

  // Mobile dual-camera rear lens -> NEVER mirrored
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'environment',
      hasMultipleCameras: true,
      isMobileOrTouchDevice: true,
      isEditingCrop: false,
    }),
    false
  );

  // Mobile dual-camera front lens during Crop Edit Mode -> unmirrored so drag matches canvas 1:1
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
      isMobileOrTouchDevice: true,
      isEditingCrop: true,
    }),
    false
  );

  // Mobile dual-camera front lens outside Crop Edit Mode -> mirrored live preview
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'camera',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
      isMobileOrTouchDevice: true,
      isEditingCrop: false,
    }),
    true
  );

  // Screen share -> NEVER mirrored
  assert.equal(
    shouldMirrorCameraPreview({
      watchSource: 'screen',
      cameraFacingMode: 'user',
      hasMultipleCameras: true,
      isMobileOrTouchDevice: true,
      isEditingCrop: false,
    }),
    false
  );
});

test('crop-to-canvas coordinate mapping matches unmirrored canvas and handles mirrored mobile preview without inversion', () => {
  // Asymmetric left-side crop (x=0.1, w=0.3 -> spans [10%, 40%] horizontally)
  const displayCrop = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 };

  // Unmirrored desktop / crop-edit: 1:1 identity to canvas pixels
  const unmirroredSource = mapDisplayCropToSourceCrop(displayCrop, false);
  assert.deepEqual(unmirroredSource, displayCrop);
  const unmirroredPixels = mapDisplayCropToCanvasPixels(displayCrop, 1000, 500, false);
  assert.deepEqual(unmirroredPixels, { sx: 100, sy: 100, sw: 300, sh: 250 });

  // Mirrored mobile preview: left [10%, 40%] on mirrored screen corresponds to right [60%, 90%] on unmirrored canvas
  const mirroredSource = mapDisplayCropToSourceCrop(displayCrop, true);
  assertNear(mirroredSource.x, 0.6);
  assertNear(mirroredSource.y, 0.2);
  assertNear(mirroredSource.w, 0.3);
  assertNear(mirroredSource.h, 0.5);
  const mirroredPixels = mapDisplayCropToCanvasPixels(displayCrop, 1000, 500, true);
  assert.deepEqual(mirroredPixels, { sx: 600, sy: 100, sw: 300, sh: 250 });

  // Round-trip: mapping source -> display -> source is exact in both mirrored & unmirrored modes
  const roundTripMirrored = mapSourceCropToDisplayCrop(mirroredSource, true);
  assertNear(roundTripMirrored.x, displayCrop.x);
  assertNear(roundTripMirrored.y, displayCrop.y);
  assertNear(roundTripMirrored.w, displayCrop.w);
  assertNear(roundTripMirrored.h, displayCrop.h);

  const roundTripUnmirrored = mapSourceCropToDisplayCrop(unmirroredSource, false);
  assert.deepEqual(roundTripUnmirrored, displayCrop);

  // Null crop returns full uncropped canvas bounds
  assert.deepEqual(mapDisplayCropToCanvasPixels(null, 1280, 720, true), {
    sx: 0,
    sy: 0,
    sw: 1280,
    sh: 720,
  });
});

test('resizeCropRect resizes all 4 corners cleanly, respects minSize, and clamps to [0, 1]', () => {
  const base = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

  // Expand NW outward
  const nw = resizeCropRect(base, 'nw', -0.1, -0.05);
  assertNear(nw.x, 0.15);
  assertNear(nw.y, 0.2);
  assertNear(nw.w, 0.6);
  assertNear(nw.h, 0.55);

  // Shrink SE inward but never below minSize (0.1)
  const seClamped = resizeCropRect(base, 'se', -0.9, -0.9, 0.1);
  assertNear(seClamped.x, 0.25);
  assertNear(seClamped.y, 0.25);
  assertNear(seClamped.w, 0.1);
  assertNear(seClamped.h, 0.1);

  // Expand NE beyond bounds clamps cleanly to right=1, top=0
  const neBounds = resizeCropRect(base, 'ne', 0.8, -0.8);
  assertNear(neBounds.x, 0.25);
  assertNear(neBounds.y, 0);
  assertNear(neBounds.w, 0.75);
  assertNear(neBounds.h, 0.75);

  // Expand SW beyond bounds clamps cleanly to left=0, bottom=1
  const swBounds = resizeCropRect(base, 'sw', -0.8, 0.8);
  assertNear(swBounds.x, 0);
  assertNear(swBounds.y, 0.25);
  assertNear(swBounds.w, 0.75);
  assertNear(swBounds.h, 0.75);
});

test('hasVisionCropChanged detects apply, adjust, and reset for dedup invalidation', () => {
  const cropA = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
  const cropB = { x: 0.25, y: 0.2, w: 0.4, h: 0.4 };

  assert.equal(getVisionCropFingerprint(null), 'full');
  assert.equal(hasVisionCropChanged(null, null), false);
  assert.equal(hasVisionCropChanged(null, cropA), true);
  assert.equal(hasVisionCropChanged(cropA, cropA), false);
  assert.equal(hasVisionCropChanged(cropA, cropB), true);
  assert.equal(hasVisionCropChanged(cropA, null), true);
});

test('detectIsMobileOrTouchDevice distinguishes desktop from mobile touch devices', () => {
  assert.equal(
    detectIsMobileOrTouchDevice({ coarsePointer: false, maxTouchPoints: 0, viewportWidth: 1920 }),
    false
  );
  // Desktop with touchscreen still uses fine pointer & wide viewport -> desktop
  assert.equal(
    detectIsMobileOrTouchDevice({ coarsePointer: false, maxTouchPoints: 10, viewportWidth: 1440 }),
    false
  );
  // Galaxy S25 Ultra / phone -> mobile
  assert.equal(
    detectIsMobileOrTouchDevice({ coarsePointer: true, maxTouchPoints: 5, viewportWidth: 384 }),
    true
  );
});
