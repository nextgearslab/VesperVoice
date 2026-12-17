import test from 'node:test';
import assert from 'node:assert/strict';
import { EndSensitivity, Modality, StartSensitivity, ThinkingLevel } from '@google/genai';
import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt';
import {
  buildCaptionSeedTurns,
  buildLiveConnectConfig,
  isFatalLiveError,
  parseGoAwayTimeLeftMs,
  resolveApiKey,
  shouldFallbackToFreshSession,
} from '../server/liveConfig';
import {
  appendCaptionDelta,
  finalizeModelCaption,
  formatCallDuration,
  setInterimUserCaption,
} from './captions';
import {
  buildMicTrackConstraints,
  normalizeAudioInputDevices,
} from './audioDevices';
import { loadVoiceSettings, saveVoiceSettings } from './settingsStorage';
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

test('resolveApiKey ALWAYS prioritizes custom API key over default env key', () => {
  const customWins = resolveApiKey('  AIza-custom-free-tier  ', 'AIza-env-default');
  assert.deepEqual(customWins, { apiKey: 'AIza-custom-free-tier', source: 'custom' });

  const envFallback = resolveApiKey('   ', 'AIza-env-default');
  assert.deepEqual(envFallback, { apiKey: 'AIza-env-default', source: 'env' });

  const none = resolveApiKey('', '');
  assert.deepEqual(none, { apiKey: null, source: 'none' });
});

test('buildLiveConnectConfig defaults to gemini-live-1, supports gemini-4-live fallback, and keeps Aoede, ThinkingLevel.MINIMAL, VAD, compression, and resumption intact', () => {
  const initial = buildLiveConnectConfig({});
  assert.equal(initial.model, 'gemini-live-1');
  assert.deepEqual(initial.config.responseModalities, [Modality.AUDIO]);
  assert.equal(
    initial.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName,
    'Aoede'
  );
  assert.equal(initial.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);
  assert.equal(initial.config.systemInstruction, DEFAULT_SYSTEM_INSTRUCTIONS);
  assert.deepEqual(initial.config.contextWindowCompression, {
    triggerTokens: '14000',
    slidingWindow: { targetTokens: '8000' },
  });
  assert.deepEqual(initial.config.sessionResumption, {});
  assert.deepEqual(initial.config.inputAudioTranscription, {});
  assert.deepEqual(initial.config.outputAudioTranscription, {});
  assert.deepEqual(initial.config.realtimeInputConfig, {
    automaticActivityDetection: {
      startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
      endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
      prefixPaddingMs: 200,
      silenceDurationMs: 500,
    },
  });

  const legacy = buildLiveConnectConfig({ model: 'gemini-4-live' });
  assert.equal(legacy.model, 'gemini-4-live');
  assert.deepEqual(legacy.config.realtimeInputConfig, initial.config.realtimeInputConfig);
  assert.equal(legacy.config.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);

  const sanitized = buildLiveConnectConfig({ model: 'unknown-model-xyz' });
  assert.equal(sanitized.model, 'gemini-live-1');

  const resumed = buildLiveConnectConfig({
    systemInstruction: 'Custom friend prompt',
    resumeHandle: 'handle_xyz_789',
  });
  assert.equal(resumed.model, 'gemini-live-1');
  assert.equal(resumed.config.systemInstruction, 'Custom friend prompt');
  assert.deepEqual(resumed.config.sessionResumption, { handle: 'handle_xyz_789' });
});

test('parseGoAwayTimeLeftMs, isFatalLiveError, and shouldFallbackToFreshSession classify errors cleanly', () => {
  assert.equal(parseGoAwayTimeLeftMs('60s'), 60000);
  assert.equal(parseGoAwayTimeLeftMs('12.5s'), 12500);
  assert.equal(parseGoAwayTimeLeftMs('850ms'), 850);
  assert.equal(parseGoAwayTimeLeftMs(undefined), 30000);

  assert.equal(isFatalLiveError(1008, 'API key not valid'), true);
  assert.equal(isFatalLiveError(1007, 'INVALID_ARGUMENT'), true);
  assert.equal(isFatalLiveError(1006, ''), false);
  assert.equal(isFatalLiveError(1001, 'Going away'), false);
  assert.equal(isFatalLiveError(1011, 'Deadline exceeded'), false);

  // Resumption rejections (1011 / 1008 / expired handle) trigger fresh-session fallback
  assert.equal(shouldFallbackToFreshSession(true, 1011, 'Internal error'), true);
  assert.equal(shouldFallbackToFreshSession(true, 1008, 'Session not found'), true);
  // Genuine API key errors still surface instead of looping into fresh sessions
  assert.equal(shouldFallbackToFreshSession(true, 1008, 'API key not valid'), false);
  // Fresh (non-resumed) sessions don't trigger resumption fallback
  assert.equal(shouldFallbackToFreshSession(false, 1008, 'Policy violation'), false);
});

test('buildCaptionSeedTurns keeps last 20 lines, merges adjacent speakers, and sets turnComplete properly', () => {
  const manyLines = Array.from({ length: 25 }, (_, i) => ({
    speaker: (i % 2 === 0 ? 'user' : 'model') as 'user' | 'model',
    text: `Line ${i + 1}`,
  }));

  // Last item is index 24 (user)
  const payloadReply = buildCaptionSeedTurns(manyLines, {
    maxLines: 20,
    promptReplyIfUserLast: true,
  });
  assert.ok(payloadReply);
  assert.equal(payloadReply.turnComplete, true);
  // First 5 lines trimmed; Line 6 (model) is earliest kept, prefixed with framing user turn
  assert.equal(payloadReply.turns[0].role, 'user');
  assert.ok(!JSON.stringify(payloadReply.turns).includes('Line 5'));
  assert.ok(JSON.stringify(payloadReply.turns).includes('Line 6'));
  assert.ok(JSON.stringify(payloadReply.turns).includes('Line 25'));

  // When model spoke last, turnComplete stays false so Aoede doesn't speak unprompted
  const modelLastPayload = buildCaptionSeedTurns(
    [
      { speaker: 'user', text: 'Hey' },
      { speaker: 'model', text: 'Yo what is up' },
    ],
    { maxLines: 20, promptReplyIfUserLast: true }
  );
  assert.ok(modelLastPayload);
  assert.equal(modelLastPayload.turnComplete, false);
  assert.equal(modelLastPayload.turns.length, 2);
});

test('settingsStorage persists custom API key, micDeviceId, and system instructions', () => {
  const storage = createMemoryStorage();
  const initial = loadVoiceSettings(storage);
  assert.equal(initial.customApiKey, '');
  assert.equal(initial.micDeviceId, '');
  assert.equal(initial.systemInstruction, DEFAULT_SYSTEM_INSTRUCTIONS);

  saveVoiceSettings(
    {
      customApiKey: '  my-free-key  ',
      systemInstruction: 'Custom instructions',
      micDeviceId: '  usb-mic-42  ',
    },
    storage
  );
  const reloaded = loadVoiceSettings(storage);
  assert.equal(reloaded.customApiKey, 'my-free-key');
  assert.equal(reloaded.systemInstruction, 'Custom instructions');
  assert.equal(reloaded.micDeviceId, 'usb-mic-42');
});

test('audioDevices builds clean mic constraints and normalizes audioinput device lists', () => {
  const defaultConstraints = buildMicTrackConstraints('');
  assert.deepEqual(defaultConstraints, {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  });

  const specificConstraints = buildMicTrackConstraints('usb-mic-42');
  assert.deepEqual(specificConstraints, {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    deviceId: { ideal: 'usb-mic-42' },
  });

  const normalized = normalizeAudioInputDevices([
    { deviceId: 'default', kind: 'audioinput', label: 'Default' },
    { deviceId: 'spk-1', kind: 'audiooutput', label: 'Headphones' },
    { deviceId: 'mic-1', kind: 'audioinput', label: 'Blue Yeti Stereo' },
    { deviceId: 'mic-1', kind: 'audioinput', label: 'Blue Yeti Stereo' },
    { deviceId: 'mic-2', kind: 'audioinput', label: '' },
    { deviceId: '', kind: 'audioinput', label: '' },
  ]);
  assert.deepEqual(normalized, [
    { deviceId: 'mic-1', label: 'Blue Yeti Stereo' },
    { deviceId: 'mic-2', label: 'Microphone 1' },
  ]);
});

test('caption reducer merges speaker chunks, splits turns, and marks interruptions', () => {
  let list = appendCaptionDelta([], 'user', 'Hey ', false, 1000);
  list = appendCaptionDelta(list, 'user', 'what is up?', true, 1001);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, 'Hey what is up?');
  assert.equal(list[0].isFinal, true);

  list = appendCaptionDelta(list, 'model', 'Not much, ', false, 2000);
  list = appendCaptionDelta(list, 'model', 'just chilling—', false, 2001);
  list = finalizeModelCaption(list, true);
  assert.equal(list.length, 2);
  assert.equal(list[1].text, 'Not much, just chilling—');
  assert.equal(list[1].interrupted, true);
  assert.equal(list[1].isFinal, true);

  list = setInterimUserCaption(list, 'Wait hold on', 3000);
  list = setInterimUserCaption(list, 'Wait hold on a second', 3001);
  assert.equal(list.length, 3);
  assert.equal(list[2].text, 'Wait hold on a second');
});

test('formatCallDuration formats minutes and hours with tabular zero-padding', () => {
  assert.equal(formatCallDuration(0), '00:00');
  assert.equal(formatCallDuration(65), '01:05');
  assert.equal(formatCallDuration(3725), '1:02:05');
});
