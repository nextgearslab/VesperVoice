import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendActivityEvent,
  formatActivityTime,
  formatShortHandle,
  MAX_ACTIVITY_EVENTS,
} from './activityLog';
import type { ActivityEvent } from './activityLog';
import { formatShortMicName } from './audioDevices';
import {
  classifyMicMeterZone,
  detectTokenCompressionDrop,
  evaluateLastServerPacketState,
  evaluateWaitingOnGoogleState,
  formatContextGaugeLabel,
  formatLatencyMs,
  formatPlainEnglishError,
  getContextUsagePercent,
  isContextNearCompression,
} from './telemetry';

test('context gauge formats labels, percentage, amber threshold (>12k), and compression drop', () => {
  assert.equal(formatContextGaugeLabel(null), '0 / 14k');
  assert.equal(formatContextGaugeLabel(9100), '9.1k / 14k');
  assert.equal(getContextUsagePercent(7000), 50);
  assert.equal(getContextUsagePercent(16000), 100);

  assert.equal(isContextNearCompression(12000), false);
  assert.equal(isContextNearCompression(12001), true);
  assert.equal(isContextNearCompression(13400), true);

  assert.equal(detectTokenCompressionDrop(13800, 8100), true);
  assert.equal(detectTokenCompressionDrop(9000, 8500), false);
});

test('latency formatting renders ms under 1s and decimal seconds at or above 1s', () => {
  assert.equal(formatLatencyMs(null), null);
  assert.equal(formatLatencyMs(380), '380ms');
  assert.equal(formatLatencyMs(410.4), '410ms');
  assert.equal(formatLatencyMs(1420), '1.4s');
});

test('mic loudness zone classification handles muted, normal green, loud yellow, and clipping red', () => {
  assert.equal(classifyMicMeterZone(0.5, true, false), 'idle');
  assert.equal(classifyMicMeterZone(0.0, false, false), 'idle');
  assert.equal(classifyMicMeterZone(0.32, false, false), 'normal');
  assert.equal(classifyMicMeterZone(0.78, false, false), 'loud');
  assert.equal(classifyMicMeterZone(0.96, false, false), 'clipping');
  assert.equal(classifyMicMeterZone(0.4, false, true), 'clipping');
});

test('formatShortMicName cleans hardware prefixes and USB IDs with Default Mic fallback', () => {
  assert.equal(formatShortMicName(''), 'Default Mic');
  assert.equal(formatShortMicName(null), 'Default Mic');
  assert.equal(
    formatShortMicName('Default - NVIDIA Broadcast (046d:0825)'),
    'NVIDIA Broadcast'
  );
  assert.equal(
    formatShortMicName('Communications - Microphone (Blue Yeti Stereo Microphone)'),
    'Blue Yeti Stereo Micropho…'
  );
});

test('formatPlainEnglishError maps 429, mic permission, 1008 auth, and 1011 drop clearly', () => {
  const rateLimit = formatPlainEnglishError('RESOURCE_EXHAUSTED: 429 quota exceeded');
  assert.match(rateLimit.title, /Rate limit hit \(429\)/);
  assert.equal(rateLimit.severity, 'error');
  assert.equal(rateLimit.action, 'settings');

  const micDenied = formatPlainEnglishError('Microphone permission was denied.');
  assert.equal(micDenied.title, 'Mic permission denied');
  assert.equal(micDenied.severity, 'error');

  const drop1011 = formatPlainEnglishError('Internal error', { code: 1011, willReconnect: true });
  assert.equal(drop1011.title, 'Connection dropped (code 1011) — auto-reconnecting with memory');
  assert.equal(drop1011.severity, 'warning');

  const auth1008 = formatPlainEnglishError('Policy violation', { code: 1008 });
  assert.match(auth1008.title, /code 1008/);
  assert.equal(auth1008.action, 'settings');
});

test('activity log ring buffer prepends newest events and caps strictly at 60', () => {
  let events: ActivityEvent[] = [];
  for (let i = 1; i <= 75; i += 1) {
    events = appendActivityEvent(events, {
      kind: 'info',
      message: `Event ${i}`,
      timestamp: 1_700_000_000_000 + i * 1000,
    });
  }
  assert.equal(events.length, MAX_ACTIVITY_EVENTS);
  assert.equal(events[0].message, 'Event 75');
  assert.equal(events[59].message, 'Event 16');
  assert.match(formatActivityTime(events[0].timestamp), /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatShortHandle('handle-1234567890abcdef'), '…90abcdef');
});

test('evaluateWaitingOnGoogleState triggers after >600ms mid-turn silence or >1.5s post-speech wait', () => {
  // Active audible model audio never shows Waiting on Google
  assert.deepEqual(
    evaluateWaitingOnGoogleState({
      nowMs: 5000,
      isConnected: true,
      isModelAudible: true,
      modelTurnOpen: true,
      lastModelAudibleAtMs: 1000,
      modelTurnOpenedAtMs: 1000,
      pendingReplySinceMs: null,
    }),
    { isWaiting: false, waitSeconds: 0, reason: null }
  );

  // Brief <=600ms silence gap mid-turn does not flicker
  assert.equal(
    evaluateWaitingOnGoogleState({
      nowMs: 1600,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: true,
      lastModelAudibleAtMs: 1000,
      modelTurnOpenedAtMs: 1000,
      pendingReplySinceMs: null,
    }).isWaiting,
    false
  );

  // >600ms silence while turnComplete hasn't arrived switches to Waiting on Google
  assert.deepEqual(
    evaluateWaitingOnGoogleState({
      nowMs: 3200,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: true,
      lastModelAudibleAtMs: 1000,
      modelTurnOpenedAtMs: 900,
      pendingReplySinceMs: null,
    }),
    { isWaiting: true, waitSeconds: 2, reason: 'mid_turn_silence' }
  );

  // Post-user-speech <=1.5s does not prematurely trigger Waiting on Google
  assert.equal(
    evaluateWaitingOnGoogleState({
      nowMs: 2500,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: false,
      lastModelAudibleAtMs: null,
      modelTurnOpenedAtMs: null,
      pendingReplySinceMs: 1000,
    }).isWaiting,
    false
  );

  // Post-user-speech >1.5s without model audio triggers Waiting on Google with live seconds
  assert.deepEqual(
    evaluateWaitingOnGoogleState({
      nowMs: 4100,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: false,
      lastModelAudibleAtMs: null,
      modelTurnOpenedAtMs: null,
      pendingReplySinceMs: 1000,
    }),
    { isWaiting: true, waitSeconds: 3, reason: 'awaiting_reply' }
  );
});

test('evaluateLastServerPacketState stays dim under 3s and turns amber over 8s during open turn', () => {
  assert.deepEqual(evaluateLastServerPacketState(null, 10_000, false), {
    secondsAgo: null,
    tone: 'dim',
  });
  assert.deepEqual(evaluateLastServerPacketState(8_000, 10_000, true), {
    secondsAgo: 2,
    tone: 'dim',
  });
  assert.deepEqual(evaluateLastServerPacketState(5_000, 10_000, true), {
    secondsAgo: 5,
    tone: 'normal',
  });
  assert.deepEqual(evaluateLastServerPacketState(1_000, 10_000, true), {
    secondsAgo: 9,
    tone: 'amber',
  });
  // >8s when idle (no open turn) stays neutral, not amber alarm
  assert.deepEqual(evaluateLastServerPacketState(1_000, 10_000, false), {
    secondsAgo: 9,
    tone: 'normal',
  });
});
