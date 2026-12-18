import test from 'node:test';
import assert from 'node:assert/strict';
import type { MediaDeviceLike } from './audioDevices';
import {
  classifyMicHealthEvent,
  MIC_HEALTH_MESSAGES,
  OS_MUTE_DEBOUNCE_MS,
  resolvePreferredReconnectDeviceId,
  toMicHealthWarning,
} from './micWatchdog';

test('classifyMicHealthEvent classifies track_ended as disconnected', () => {
  const result = classifyMicHealthEvent({ type: 'track_ended' });
  assert.deepEqual(result, {
    status: 'disconnected',
    message: MIC_HEALTH_MESSAGES.disconnected,
  });
  assert.deepEqual(toMicHealthWarning(result), {
    status: 'disconnected',
    message: 'Microphone disconnected',
  });
});

test('classifyMicHealthEvent enforces 4s debounce and appMuted guard for os_muted', () => {
  // Below 4s threshold -> healthy (no false alarm on transient BT handshake)
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_muted',
      appMuted: false,
      mutedDurationMs: OS_MUTE_DEBOUNCE_MS - 1,
    }),
    { status: 'ok', message: null }
  );

  // At 4s threshold while app unmuted -> os_muted
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_muted',
      appMuted: false,
      mutedDurationMs: OS_MUTE_DEBOUNCE_MS,
    }),
    {
      status: 'os_muted',
      message: 'Mic muted by OS or Bluetooth',
    }
  );

  // Past 4s while app itself is muted (manual Mute or PTT released) -> ok
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_muted',
      appMuted: true,
      mutedDurationMs: 12_000,
    }),
    { status: 'ok', message: null }
  );
});

test('classifyMicHealthEvent recovers on track_unmuted unless track already disconnected', () => {
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_unmuted',
      currentStatus: 'os_muted',
    }),
    { status: 'ok', message: null }
  );

  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_unmuted',
    }),
    { status: 'ok', message: null }
  );

  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'track_unmuted',
      currentStatus: 'disconnected',
    }),
    {
      status: 'disconnected',
      message: 'Microphone disconnected',
    }
  );
});

test('classifyMicHealthEvent handles device_change for concrete deviceId present vs removed', () => {
  const devicesWithActive: MediaDeviceLike[] = [
    { deviceId: 'default', kind: 'audioinput', label: 'Default - DJI Mic Mini' },
    { deviceId: 'mic-dji-1', kind: 'audioinput', label: 'DJI Mic Mini' },
    { deviceId: 'mic-builtin', kind: 'audioinput', label: 'Built-in Microphone' },
    { deviceId: 'spk-1', kind: 'audiooutput', label: 'Speakers' },
  ];

  // Still present (even if other devices were added/removed) -> ok
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'mic-dji-1', label: 'DJI Mic Mini' },
      availableInputs: devicesWithActive,
    }),
    { status: 'ok', message: null }
  );

  // Removed from audioinput list -> device_changed
  const devicesWithoutActive: MediaDeviceLike[] = [
    { deviceId: 'default', kind: 'audioinput', label: 'Default - Built-in Microphone' },
    { deviceId: 'mic-builtin', kind: 'audioinput', label: 'Built-in Microphone' },
  ];
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'mic-dji-1', label: 'DJI Mic Mini' },
      availableInputs: devicesWithoutActive,
    }),
    {
      status: 'device_changed',
      message: 'Audio input device changed',
    }
  );
});

test('classifyMicHealthEvent falls back to label matching on default deviceId and avoids false alarms on redacted labels', () => {
  // Label still present -> ok
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'default', label: 'Default - Galaxy Buds3 Pro' },
      availableInputs: [
        { deviceId: 'default', kind: 'audioinput', label: 'Default - Galaxy Buds3 Pro' },
        { deviceId: 'bt-1', kind: 'audioinput', label: 'Galaxy Buds3 Pro' },
      ],
    }),
    { status: 'ok', message: null }
  );

  // Label disappeared after Bluetooth disconnected -> device_changed
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'default', label: 'Default - Galaxy Buds3 Pro' },
      availableInputs: [
        { deviceId: 'default', kind: 'audioinput', label: 'Default - Phone Mic' },
        { deviceId: 'phone-1', kind: 'audioinput', label: 'Phone Mic' },
      ],
    }),
    {
      status: 'device_changed',
      message: 'Audio input device changed',
    }
  );

  // Guardrail: non-empty audio inputs with redacted/empty labels -> ok (no false alarm)
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'default', label: 'Galaxy Buds3 Pro' },
      availableInputs: [
        { deviceId: 'default', kind: 'audioinput', label: '' },
        { deviceId: 'opaque-1', kind: 'audioinput', label: '   ' },
      ],
    }),
    { status: 'ok', message: null }
  );

  // All audio inputs gone (only audiooutput remains) -> device_changed
  assert.deepEqual(
    classifyMicHealthEvent({
      type: 'device_change',
      activeTrack: { deviceId: 'default', label: 'Galaxy Buds3 Pro' },
      availableInputs: [{ deviceId: 'spk-1', kind: 'audiooutput', label: 'Speakers' }],
    }),
    {
      status: 'device_changed',
      message: 'Audio input device changed',
    }
  );
});

test('classifyMicHealthEvent returns ok for healthy state', () => {
  const result = classifyMicHealthEvent({ type: 'healthy' });
  assert.deepEqual(result, { status: 'ok', message: null });
  assert.equal(toMicHealthWarning(result), null);
});

test('resolvePreferredReconnectDeviceId returns exact match or falls back to undefined default', () => {
  const inputs: MediaDeviceLike[] = [
    { deviceId: 'default', kind: 'audioinput', label: 'Default - Phone Mic' },
    { deviceId: 'mic-usb-42', kind: 'audioinput', label: 'Shure MV7' },
    { deviceId: 'spk-only-99', kind: 'audiooutput', label: 'Headphones' },
  ];

  // Exact match among audioinput -> preserved
  assert.equal(resolvePreferredReconnectDeviceId('mic-usb-42', inputs), 'mic-usb-42');
  assert.equal(resolvePreferredReconnectDeviceId('  mic-usb-42  ', inputs), 'mic-usb-42');

  // Missing saved device -> undefined (browser default)
  assert.equal(resolvePreferredReconnectDeviceId('mic-dji-gone', inputs), undefined);

  // Generic / empty saved deviceId -> undefined
  assert.equal(resolvePreferredReconnectDeviceId('', inputs), undefined);
  assert.equal(resolvePreferredReconnectDeviceId('default', inputs), undefined);
  assert.equal(resolvePreferredReconnectDeviceId(null, inputs), undefined);
  assert.equal(resolvePreferredReconnectDeviceId(undefined, inputs), undefined);

  // Matching deviceId on audiooutput (not audioinput) -> undefined
  assert.equal(resolvePreferredReconnectDeviceId('spk-only-99', inputs), undefined);
});
