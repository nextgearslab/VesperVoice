import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDisplayMediaOptions,
  buildFallbackDisplayMediaOptions,
  clampScreenAudioVolume,
  DEFAULT_SCREEN_AUDIO_VOLUME,
  deriveScreenAudioStatus,
  isAnyOutgoingAudioActive,
  isDesktopScreenAudioSupported,
  isScreenAudioContributing,
  resolveEffectiveScreenAudioGain,
  shouldFlushAudioStreamEnd,
} from './screenAudio';
import type { AudioCaptureTransmissionState } from './screenAudio';
import {
  getDefaultVoiceSettings,
  loadVoiceSettings,
  saveVoiceSettings,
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

test('buildDisplayMediaOptions keeps video-only unchanged when OFF and requests clean system/tab audio when ON', () => {
  assert.deepEqual(buildDisplayMediaOptions(false), {
    video: { frameRate: { ideal: 1, max: 5 } },
    audio: false,
  });

  assert.deepEqual(buildDisplayMediaOptions(true), {
    video: { frameRate: { ideal: 1, max: 5 } },
    audio: {
      restrictOwnAudio: true,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    systemAudio: 'include',
  });

  assert.deepEqual(buildFallbackDisplayMediaOptions(), {
    video: { frameRate: { ideal: 1, max: 5 } },
    audio: true,
  });
});

test('isDesktopScreenAudioSupported allows desktop browsers/PWAs and hides on mobile or unsupported environments', () => {
  assert.equal(
    isDesktopScreenAudioSupported({
      hasGetDisplayMedia: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0 Safari/537.36',
      maxTouchPoints: 0,
      viewportWidth: 1440,
      coarsePointer: false,
    }),
    true
  );

  // Desktop touch laptop (wide viewport, fine pointer) remains supported
  assert.equal(
    isDesktopScreenAudioSupported({
      hasGetDisplayMedia: true,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0',
      maxTouchPoints: 10,
      viewportWidth: 1280,
      coarsePointer: false,
    }),
    true
  );

  // Mobile Android / Galaxy S25 Ultra hidden
  assert.equal(
    isDesktopScreenAudioSupported({
      hasGetDisplayMedia: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 15; SM-S938U) AppleWebKit/537.36 Mobile Chrome/135.0',
      maxTouchPoints: 5,
      viewportWidth: 412,
      coarsePointer: true,
    }),
    false
  );

  // Narrow coarse-pointer mobile viewport hidden even with spoofed UA
  assert.equal(
    isDesktopScreenAudioSupported({
      hasGetDisplayMedia: true,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      maxTouchPoints: 5,
      viewportWidth: 390,
      coarsePointer: true,
    }),
    false
  );

  // Missing getDisplayMedia API hidden
  assert.equal(
    isDesktopScreenAudioSupported({
      hasGetDisplayMedia: false,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0',
      viewportWidth: 1920,
    }),
    false
  );
});

test('clampScreenAudioVolume and resolveEffectiveScreenAudioGain enforce [0, 1] and 0.45 balanced default', () => {
  assert.equal(DEFAULT_SCREEN_AUDIO_VOLUME, 0.45);
  assert.equal(clampScreenAudioVolume(undefined), 0.45);
  assert.equal(clampScreenAudioVolume(Number.NaN), 0.45);
  assert.equal(clampScreenAudioVolume(-0.5), 0);
  assert.equal(clampScreenAudioVolume(1.8), 1);
  assert.equal(clampScreenAudioVolume(0.456), 0.46);
  assert.equal(clampScreenAudioVolume(0), 0);

  assert.equal(
    resolveEffectiveScreenAudioGain({ hasAudioTrack: false, isMuted: false, volume: 0.45 }),
    0
  );
  assert.equal(
    resolveEffectiveScreenAudioGain({ hasAudioTrack: true, isMuted: true, volume: 0.45 }),
    0
  );
  assert.equal(
    resolveEffectiveScreenAudioGain({ hasAudioTrack: true, isMuted: false, volume: 0.45 }),
    0.45
  );
  assert.equal(
    resolveEffectiveScreenAudioGain({ hasAudioTrack: true, isMuted: false, volume: 0 }),
    0
  );
});

test('deriveScreenAudioStatus accurately reflects off, active, muted (flag or 0%), and no_audio_shared', () => {
  assert.equal(
    deriveScreenAudioStatus({
      requestedAudio: false,
      hasAudioTrack: false,
      isMuted: false,
      volume: 0.45,
    }),
    'off'
  );

  assert.equal(
    deriveScreenAudioStatus({
      requestedAudio: true,
      hasAudioTrack: false,
      isMuted: false,
      volume: 0.45,
    }),
    'no_audio_shared'
  );

  assert.equal(
    deriveScreenAudioStatus({
      requestedAudio: true,
      hasAudioTrack: true,
      isMuted: false,
      volume: 0.45,
    }),
    'active'
  );

  assert.equal(
    deriveScreenAudioStatus({
      requestedAudio: true,
      hasAudioTrack: true,
      isMuted: true,
      volume: 0.45,
    }),
    'muted'
  );

  assert.equal(
    deriveScreenAudioStatus({
      requestedAudio: true,
      hasAudioTrack: true,
      isMuted: false,
      volume: 0,
    }),
    'muted'
  );
});

test('Flush-on-Mute safety: shouldFlushAudioStreamEnd only fires when BOTH mic and screen audio become silent', () => {
  // 1. Normal call with screen audio OFF: muting mic MUST flush
  const normalLive: AudioCaptureTransmissionState = {
    isMicMuted: false,
    hasScreenAudioTrack: false,
    isScreenAudioMuted: false,
    screenAudioVolume: 0.45,
  };
  const normalMuted: AudioCaptureTransmissionState = {
    ...normalLive,
    isMicMuted: true,
  };
  assert.equal(isAnyOutgoingAudioActive(normalLive), true);
  assert.equal(isAnyOutgoingAudioActive(normalMuted), false);
  assert.equal(shouldFlushAudioStreamEnd(normalLive, normalMuted), true);
  assert.equal(shouldFlushAudioStreamEnd(normalMuted, normalLive), false);

  // 2. Active screen audio: muting mic alone MUST NOT flush (screen audio keeps streaming)
  const bothActive: AudioCaptureTransmissionState = {
    isMicMuted: false,
    hasScreenAudioTrack: true,
    isScreenAudioMuted: false,
    screenAudioVolume: 0.45,
  };
  const micMutedScreenLive: AudioCaptureTransmissionState = {
    ...bothActive,
    isMicMuted: true,
  };
  assert.equal(isScreenAudioContributing(micMutedScreenLive), true);
  assert.equal(isAnyOutgoingAudioActive(micMutedScreenLive), true);
  assert.equal(shouldFlushAudioStreamEnd(bothActive, micMutedScreenLive), false);

  // 3. Mic already muted + screen audio muted -> MUST flush now
  const bothMuted: AudioCaptureTransmissionState = {
    ...micMutedScreenLive,
    isScreenAudioMuted: true,
  };
  assert.equal(isAnyOutgoingAudioActive(bothMuted), false);
  assert.equal(shouldFlushAudioStreamEnd(micMutedScreenLive, bothMuted), true);

  // 4. Mic already muted + screen audio volume dragged to 0 -> MUST flush now
  const screenZeroed: AudioCaptureTransmissionState = {
    ...micMutedScreenLive,
    screenAudioVolume: 0,
  };
  assert.equal(shouldFlushAudioStreamEnd(micMutedScreenLive, screenZeroed), true);

  // 5. Mic already muted + Watch Screen stopped / track ended -> MUST flush now
  const screenStoppedWhileMicMuted: AudioCaptureTransmissionState = {
    ...micMutedScreenLive,
    hasScreenAudioTrack: false,
  };
  assert.equal(shouldFlushAudioStreamEnd(micMutedScreenLive, screenStoppedWhileMicMuted), true);

  // 6. Mic unmuted + screen audio muted or stopped -> MUST NOT flush (mic still active)
  const micLiveScreenMuted: AudioCaptureTransmissionState = {
    ...bothActive,
    isScreenAudioMuted: true,
  };
  assert.equal(shouldFlushAudioStreamEnd(bothActive, micLiveScreenMuted), false);
  assert.equal(
    shouldFlushAudioStreamEnd(bothActive, { ...bothActive, hasScreenAudioTrack: false }),
    false
  );

  // 7. Already both muted + stopping screen share -> MUST NOT double-flush
  assert.equal(
    shouldFlushAudioStreamEnd(bothMuted, { ...bothMuted, hasScreenAudioTrack: false }),
    false
  );
});

test('settingsStorage defaults includeScreenAudio=false and screenAudioVolume=0.45 and persists locally', () => {
  const defaults = getDefaultVoiceSettings();
  assert.equal(defaults.includeScreenAudio, false);
  assert.equal(defaults.screenAudioVolume, 0.45);

  const storage = createMemoryStorage();
  const initial = loadVoiceSettings(storage);
  assert.equal(initial.includeScreenAudio, false);
  assert.equal(initial.screenAudioVolume, 0.45);

  saveVoiceSettings(
    {
      ...initial,
      includeScreenAudio: true,
      screenAudioVolume: 0.65,
    },
    storage
  );
  const reloaded = loadVoiceSettings(storage);
  assert.equal(reloaded.includeScreenAudio, true);
  assert.equal(reloaded.screenAudioVolume, 0.65);

  // Partial save without screen audio fields preserves saved local prefs
  saveVoiceSettings(
    {
      customApiKey: '',
      systemInstruction: reloaded.systemInstruction,
      aiVolume: 0.8,
    },
    storage
  );
  const afterPartial = loadVoiceSettings(storage);
  assert.equal(afterPartial.includeScreenAudio, true);
  assert.equal(afterPartial.screenAudioVolume, 0.65);
  assert.equal(afterPartial.aiVolume, 0.8);
});
