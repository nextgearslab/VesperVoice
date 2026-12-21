import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSilentPcm16Base64,
  getDefaultMuteKeepalivePcmBase64,
  MUTE_KEEPALIVE_INTERVAL_MS,
  MUTE_KEEPALIVE_MAX_DURATION_MS,
  MUTE_KEEPALIVE_PULSE_MS,
  MUTE_KEEPALIVE_SAMPLE_RATE,
  shouldSendMuteKeepalivePulse,
} from './liveMuteKeepalive';
import {
  getDefaultVoiceSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  SETTINGS_STORAGE_KEY,
} from './settingsStorage';
import type { StorageLike } from './settingsStorage';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('default mute keepalive pulse encodes 200ms of pure-zero 16kHz PCM16', () => {
  assert.equal(MUTE_KEEPALIVE_INTERVAL_MS, 20_000);
  assert.equal(MUTE_KEEPALIVE_PULSE_MS, 200);
  assert.equal(MUTE_KEEPALIVE_SAMPLE_RATE, 16_000);
  assert.equal(MUTE_KEEPALIVE_MAX_DURATION_MS, 60 * 60 * 1000);

  const b64 = getDefaultMuteKeepalivePcmBase64();
  assert.equal(b64, getDefaultMuteKeepalivePcmBase64());

  const buf = Buffer.from(b64, 'base64');
  // 200ms at 16kHz = 3,200 Int16 samples = 6,400 bytes
  assert.equal(buf.length, 6_400);
  assert.equal(buf.every((byte) => byte === 0), true);

  const customBuf = Buffer.from(createSilentPcm16Base64(100, 16_000), 'base64');
  assert.equal(customBuf.length, 3_200);
  assert.equal(customBuf.every((byte) => byte === 0), true);
});

test('shouldSendMuteKeepalivePulse enforces enabled/connected/muted guards and 60m safety cap', () => {
  const t0 = 1_700_000_000_000;

  assert.deepEqual(
    shouldSendMuteKeepalivePulse({
      enabled: false,
      isConnected: true,
      isMuted: true,
      mutedSinceMs: t0,
      nowMs: t0 + 20_000,
    }),
    { shouldSend: false, capReached: false, elapsedMutedMs: 0 }
  );

  assert.deepEqual(
    shouldSendMuteKeepalivePulse({
      enabled: true,
      isConnected: false,
      isMuted: true,
      mutedSinceMs: t0,
      nowMs: t0 + 20_000,
    }),
    { shouldSend: false, capReached: false, elapsedMutedMs: 0 }
  );

  assert.deepEqual(
    shouldSendMuteKeepalivePulse({
      enabled: true,
      isConnected: true,
      isMuted: false,
      mutedSinceMs: t0,
      nowMs: t0 + 20_000,
    }),
    { shouldSend: false, capReached: false, elapsedMutedMs: 0 }
  );

  assert.deepEqual(
    shouldSendMuteKeepalivePulse({
      enabled: true,
      isConnected: true,
      isMuted: true,
      mutedSinceMs: t0,
      nowMs: t0 + 59 * 60 * 1000,
    }),
    { shouldSend: true, capReached: false, elapsedMutedMs: 59 * 60 * 1000 }
  );

  assert.deepEqual(
    shouldSendMuteKeepalivePulse({
      enabled: true,
      isConnected: true,
      isMuted: true,
      mutedSinceMs: t0,
      nowMs: t0 + MUTE_KEEPALIVE_MAX_DURATION_MS,
    }),
    {
      shouldSend: false,
      capReached: true,
      elapsedMutedMs: MUTE_KEEPALIVE_MAX_DURATION_MS,
    }
  );
});

test('muteKeepaliveEnabled defaults to true and survives legacy/partial localStorage saves', () => {
  assert.equal(getDefaultVoiceSettings().muteKeepaliveEnabled, true);

  const storage = createMemoryStorage();
  storage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({ customApiKey: '', systemInstruction: 'Custom' })
  );
  assert.equal(loadVoiceSettings(storage).muteKeepaliveEnabled, true);

  saveVoiceSettings(
    { ...loadVoiceSettings(storage), muteKeepaliveEnabled: false },
    storage
  );
  assert.equal(loadVoiceSettings(storage).muteKeepaliveEnabled, false);

  // Partial save without muteKeepaliveEnabled preserves false
  saveVoiceSettings(
    {
      customApiKey: '',
      systemInstruction: 'Updated',
    },
    storage
  );
  assert.equal(loadVoiceSettings(storage).muteKeepaliveEnabled, false);
});
