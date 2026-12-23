import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendActivityEvent,
  countActivityEvents,
  filterActivityEvents,
  formatActivityTime,
  formatShortHandle,
  MAX_ACTIVITY_EVENTS,
  MAX_TOTAL_ACTIVITY_EVENTS,
  MAX_VISION_ACTIVITY_EVENTS,
} from './activityLog';
import type { ActivityEvent } from './activityLog';
import { formatShortMicName } from './audioDevices';
import {
  clampVisionPan,
  clampVisionZoom,
  formatVisionZoomPercent,
  stepVisionZoom,
  VISION_ZOOM_MAX,
  VISION_ZOOM_MIN,
} from './imageFrame';
import {
  buildCompactCallDebugSummary,
  classifyMicMeterZone,
  detectTokenCompressionDrop,
  evaluateLastServerPacketState,
  evaluateTokenCompressionPeak,
  evaluateWaitingOnGoogleState,
  formatCompactVisionDedupLabel,
  formatCompactVisionFrameMeta,
  formatContextGaugeLabel,
  formatLatencyMs,
  formatPlainEnglishError,
  formatTelemetryVisionLabel,
  getContextUsagePercent,
  getTelemetryVisionTooltip,
  isContextNearCompression,
  isInactivityCloseError,
  MIN_VALID_LIVE_TTFA_MS,
  RECENT_LOCAL_SPEECH_MUTE_WINDOW_MS,
  shouldAcceptLiveTtfaSample,
  shouldArmThinkingOnMuteRelease,
  shouldReanchorTurnFromInputTranscript,
  TELEMETRY_TOOLTIPS,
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

  const permDenied1008 = formatPlainEnglishError('PERMISSION_DENIED: invalid key', { code: 1008 });
  assert.match(permDenied1008.title, /API key rejected \(code 1008\)/);
  assert.equal(permDenied1008.action, 'settings');
  assert.equal(permDenied1008.severity, 'error');

  // Code 1008 inactivity / idle disconnects must NOT show API key rejected or Open Settings
  assert.equal(isInactivityCloseError('Session closed due to client inactivity.'), true);
  assert.equal(isInactivityCloseError('Idle session closed'), true);
  assert.equal(isInactivityCloseError('Connection timed out'), false);
  assert.equal(isInactivityCloseError('Policy violation'), false);
  assert.equal(isInactivityCloseError(''), false);

  const inactivity1008 = formatPlainEnglishError('Session closed due to client inactivity.', {
    code: 1008,
  });
  assert.equal(inactivity1008.title, 'Call ended due to inactivity');
  assert.doesNotMatch(inactivity1008.title, /API key rejected/i);
  assert.match(inactivity1008.detail, /Mute Keepalive/i);
  assert.equal(inactivity1008.severity, 'warning');
  assert.equal(inactivity1008.action, undefined);

  const idle1008 = formatPlainEnglishError('Closed after idle period', { code: 1008 });
  assert.equal(idle1008.title, 'Call ended due to inactivity');
  assert.equal(idle1008.action, undefined);

  // Generic timeout text does NOT match narrowed inactivity pattern
  const genericTimeout1008 = formatPlainEnglishError('Request timed out', { code: 1008 });
  assert.notEqual(genericTimeout1008.title, 'Call ended due to inactivity');
  assert.match(genericTimeout1008.title, /API key rejected \(code 1008\)/);
  assert.equal(genericTimeout1008.action, 'settings');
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
  assert.match(formatActivityTime(events[0].timestamp), /^(1[0-2]|[1-9]):\d{2}:\d{2} (AM|PM)$/);
  assert.equal(formatActivityTime(new Date(2026, 11, 19, 0, 0, 0).getTime()), '12:00:00 AM');
  assert.equal(formatActivityTime(new Date(2026, 11, 19, 12, 0, 0).getTime()), '12:00:00 PM');
  assert.equal(formatActivityTime(new Date(2026, 11, 19, 13, 57, 9).getTime()), '1:57:09 PM');
  assert.equal(formatShortHandle('handle-1234567890abcdef'), '…90abcdef');
});

test('high-frequency VISION events never evict non-vision events and preserve chronological interleaving', () => {
  assert.equal(MAX_ACTIVITY_EVENTS, 60);
  assert.equal(MAX_VISION_ACTIVITY_EVENTS, 30);
  assert.equal(MAX_TOTAL_ACTIVITY_EVENTS, 90);

  let events: ActivityEvent[] = [];
  let ts = 1_700_000_000_000;

  // Log 10 important session events first
  for (let i = 1; i <= 10; i += 1) {
    ts += 1000;
    events = appendActivityEvent(events, {
      kind: i === 1 ? 'connection' : i === 2 ? 'memory' : 'compression',
      message: `Core ${i}`,
      timestamp: ts,
    });
  }

  // Flood with 80 VISION frame/skip events
  for (let i = 1; i <= 80; i += 1) {
    ts += 1000;
    events = appendActivityEvent(events, {
      kind: 'vision',
      message: `Vision frame ${i}`,
      timestamp: ts,
    });
  }

  // Add one more important error event after the flood
  ts += 1000;
  events = appendActivityEvent(events, {
    kind: 'error',
    message: 'Late error',
    timestamp: ts,
  });

  const counts = countActivityEvents(events);
  assert.equal(counts.nonVision, 11);
  assert.equal(counts.vision, MAX_VISION_ACTIVITY_EVENTS);
  assert.equal(counts.total, 11 + MAX_VISION_ACTIVITY_EVENTS);

  // Chronological newest-first order is strictly preserved
  for (let i = 1; i < events.length; i += 1) {
    assert.ok(events[i - 1].timestamp > events[i].timestamp);
  }
  assert.equal(events[0].message, 'Late error');
  assert.equal(events[1].message, 'Vision frame 80');
  assert.equal(events[MAX_VISION_ACTIVITY_EVENTS].message, 'Vision frame 51');
  assert.equal(events[events.length - 1].message, 'Core 1');

  // Filter helpers partition cleanly while keeping newest-first order
  const onlyEvents = filterActivityEvents(events, 'events');
  assert.equal(onlyEvents.length, 11);
  assert.equal(onlyEvents[0].message, 'Late error');
  assert.equal(onlyEvents[onlyEvents.length - 1].message, 'Core 1');

  const onlyVision = filterActivityEvents(events, 'vision');
  assert.equal(onlyVision.length, MAX_VISION_ACTIVITY_EVENTS);
  assert.equal(onlyVision[0].message, 'Vision frame 80');
  assert.equal(onlyVision[onlyVision.length - 1].message, 'Vision frame 51');

  assert.equal(filterActivityEvents(events, 'all').length, counts.total);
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

test('formatTelemetryVisionLabel produces unambiguous Live 1 and Duplex 1 cadence badges and tooltips exist', () => {
  assert.equal(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: false,
      watchSource: null,
      watchNextFrameSeconds: null,
    }),
    null
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: false,
      watchSource: 'camera',
      watchNextFrameSeconds: 2,
    }),
    { kind: 'camera', label: 'Camera · Next 2s', tooltipKey: 'camera_live' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: true,
      watchSource: 'screen',
      watchNextFrameSeconds: 8,
    }),
    { kind: 'screen', label: 'Watch · Next 8s', tooltipKey: 'watch_live' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: true,
      watchSource: 'screen',
      watchNextFrameSeconds: null,
    }),
    { kind: 'screen', label: 'Watch · 1f/8s', tooltipKey: 'watch_live' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: true,
      isWatchingScreen: true,
      watchSource: 'screen',
      watchNextFrameSeconds: null,
    }),
    { kind: 'screen', label: 'Screen · 1 FPS', tooltipKey: 'watch_duplex' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: true,
      isWatchingScreen: false,
      watchSource: 'camera',
      watchNextFrameSeconds: null,
    }),
    { kind: 'camera', label: 'Camera · 1 FPS', tooltipKey: 'camera_duplex' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: true,
      watchSource: 'screen',
      watchNextFrameSeconds: null,
      visionCadenceSec: 4,
    }),
    { kind: 'screen', label: 'Watch · 1f/4s', tooltipKey: 'watch_live' }
  );

  assert.deepEqual(
    formatTelemetryVisionLabel({
      isDuplex: false,
      isWatchingScreen: false,
      watchSource: 'camera',
      watchNextFrameSeconds: null,
      visionCadenceSec: 2,
    }),
    { kind: 'camera', label: 'Camera · 1f/2s', tooltipKey: 'camera_live' }
  );

  assert.match(getTelemetryVisionTooltip('watch_live', 4), /every 4 seconds/);
  assert.match(getTelemetryVisionTooltip('camera_live', 2), /every 2 seconds/);
  assert.equal(
    getTelemetryVisionTooltip('watch_duplex', 4),
    TELEMETRY_TOOLTIPS.watch_duplex
  );

  // Every telemetry tooltip is a non-empty plain-English sentence
  for (const [key, copy] of Object.entries(TELEMETRY_TOOLTIPS)) {
    assert.ok(copy.trim().length >= 25, `Tooltip "${key}" should be descriptive`);
    assert.ok(copy.trim().endsWith('.'), `Tooltip "${key}" should be a complete sentence`);
  }
});

test('fullscreen vision zoom and pan helpers clamp smoothly across Fit/100%..400%', () => {
  assert.equal(clampVisionZoom(Number.NaN), VISION_ZOOM_MIN);
  assert.equal(clampVisionZoom(0.4), VISION_ZOOM_MIN);
  assert.equal(clampVisionZoom(6), VISION_ZOOM_MAX);
  assert.equal(stepVisionZoom(1, 'in'), 1.25);
  assert.equal(stepVisionZoom(1.5, 'out'), 1.25);
  assert.equal(stepVisionZoom(4, 'in'), 4);
  assert.equal(formatVisionZoomPercent(1), '100%');
  assert.equal(formatVisionZoomPercent(1.5), '150%');
  assert.equal(formatVisionZoomPercent(2), '200%');

  // Fit (1x) always re-centers pan to (0, 0)
  assert.deepEqual(clampVisionPan({ x: 120, y: -90 }, 1, { width: 1000, height: 600 }), {
    x: 0,
    y: 0,
  });

  // At 2x zoom inside 1000x600 viewport, max pan is +/-500 horizontally and +/-300 vertically
  assert.deepEqual(clampVisionPan({ x: 900, y: -500 }, 2, { width: 1000, height: 600 }), {
    x: 500,
    y: -300,
  });
  assert.deepEqual(clampVisionPan({ x: -120, y: 80 }, 2, { width: 1000, height: 600 }), {
    x: -120,
    y: 80,
  });
});

test('compact call debug summary & vision frame meta format engine, latency, resume, packet, and dedup stats', () => {
  assert.equal(formatCompactVisionDedupLabel(0), 'Skipped 0 · ~0 tok saved');
  assert.equal(formatCompactVisionDedupLabel(12), 'Skipped 12 · ~3.1k tok saved');

  const sampleTime = new Date(2026, 11, 19, 14, 5, 9).getTime();
  assert.equal(
    formatCompactVisionFrameMeta(
      { seq: 14, width: 768, height: 432, sentAt: sampleTime },
      'screen'
    ),
    '#14 · Screen · 768×432 · 2:05:09 PM'
  );
  assert.equal(
    formatCompactVisionFrameMeta(
      { seq: 3, width: 432, height: 768, sentAt: sampleTime },
      'camera'
    ),
    '#3 · Cam · 432×768 · 2:05:09 PM'
  );

  assert.deepEqual(
    buildCompactCallDebugSummary({
      voiceMode: 'live1',
      lastResponseLatencyMs: 410,
      hasResumptionHandle: true,
      goAwaySecondsLeft: null,
      lastServerPacketAgoSec: 2,
      lastServerPacketTone: 'dim',
      watchSource: 'screen',
      skippedVisionFrames: 12,
    }),
    {
      engineLabel: 'Live 1',
      latencyLabel: '410ms',
      sessionStatusLabel: 'Resume Ready',
      sessionStatusTone: 'good',
      packetAgeLabel: 'Packet 2s',
      packetTone: 'dim',
      visionDedupLabel: 'Skipped 12 · ~3.1k tok saved',
    }
  );

  assert.deepEqual(
    buildCompactCallDebugSummary({
      voiceMode: 'live1',
      lastResponseLatencyMs: null,
      hasResumptionHandle: false,
      goAwaySecondsLeft: 18,
      lastServerPacketAgoSec: 11,
      lastServerPacketTone: 'amber',
      watchSource: null,
      skippedVisionFrames: 9,
    }),
    {
      engineLabel: 'Live 1',
      latencyLabel: '—',
      sessionStatusLabel: 'Rollover 18s',
      sessionStatusTone: 'amber',
      packetAgeLabel: 'Packet 11s',
      packetTone: 'amber',
      visionDedupLabel: null,
    }
  );

  assert.deepEqual(
    buildCompactCallDebugSummary({
      voiceMode: 'duplex1',
      lastResponseLatencyMs: 1250,
      hasResumptionHandle: false,
      goAwaySecondsLeft: null,
      lastServerPacketAgoSec: null,
      lastServerPacketTone: 'dim',
      watchSource: 'camera',
      skippedVisionFrames: 0,
    }),
    {
      engineLabel: 'Duplex 1',
      latencyLabel: '1.3s',
      sessionStatusLabel: '15m cap',
      sessionStatusTone: 'muted',
      packetAgeLabel: 'Packet —',
      packetTone: 'dim',
      visionDedupLabel: 'Skipped 0 · ~0 tok saved',
    }
  );
});

test('mute stall guard prevents fake Thinking and Waiting on Google while muted or silent', () => {
  // Silent auto-mute (e.g. mid-call mic test) NEVER arms Thinking even after speech
  assert.equal(
    shouldArmThinkingOnMuteRelease({
      silent: true,
      hasActiveUserTranscript: true,
      lastLocalSpeechAtPerfMs: 9_500,
      nowPerfMs: 10_000,
    }),
    false
  );

  // Normal mute with no transcript and no recent speech does NOT arm Thinking
  assert.equal(
    shouldArmThinkingOnMuteRelease({
      silent: false,
      hasActiveUserTranscript: false,
      lastLocalSpeechAtPerfMs: null,
      nowPerfMs: 10_000,
    }),
    false
  );
  assert.equal(
    shouldArmThinkingOnMuteRelease({
      silent: false,
      hasActiveUserTranscript: false,
      lastLocalSpeechAtPerfMs: 10_000 - RECENT_LOCAL_SPEECH_MUTE_WINDOW_MS - 1,
      nowPerfMs: 10_000,
    }),
    false
  );

  // Normal mute right after speech or with active transcript DOES arm Thinking
  assert.equal(
    shouldArmThinkingOnMuteRelease({
      silent: false,
      hasActiveUserTranscript: true,
      lastLocalSpeechAtPerfMs: null,
      nowPerfMs: 10_000,
    }),
    true
  );
  assert.equal(
    shouldArmThinkingOnMuteRelease({
      silent: false,
      hasActiveUserTranscript: false,
      lastLocalSpeechAtPerfMs: 8_000,
      nowPerfMs: 10_000,
    }),
    true
  );

  // Muted idle call with no explicit pending turn NEVER shows Waiting on Google
  assert.deepEqual(
    evaluateWaitingOnGoogleState({
      nowMs: 12_000,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: false,
      lastModelAudibleAtMs: null,
      modelTurnOpenedAtMs: null,
      pendingReplySinceMs: 1_000,
      isMuted: true,
      hasPendingExplicitTurn: false,
    }),
    { isWaiting: false, waitSeconds: 0, reason: null }
  );

  // Explicit typed turn while muted still surfaces Waiting on Google
  assert.deepEqual(
    evaluateWaitingOnGoogleState({
      nowMs: 5_000,
      isConnected: true,
      isModelAudible: false,
      modelTurnOpen: false,
      lastModelAudibleAtMs: null,
      modelTurnOpenedAtMs: null,
      pendingReplySinceMs: 1_000,
      isMuted: true,
      hasPendingExplicitTurn: true,
    }),
    { isWaiting: true, waitSeconds: 4, reason: 'awaiting_reply' }
  );
});

test('TTFA latency guards prevent mid-turn transcript clobbering and bogus <25ms samples', () => {
  // Non-final / interim transcript while model turn is open or audible must NOT re-anchor TTFA
  assert.equal(
    shouldReanchorTurnFromInputTranscript({
      isFinal: false,
      modelTurnOpen: true,
      isModelAudible: false,
    }),
    false
  );
  assert.equal(
    shouldReanchorTurnFromInputTranscript({
      isFinal: false,
      modelTurnOpen: false,
      isModelAudible: true,
    }),
    false
  );
  assert.equal(
    shouldReanchorTurnFromInputTranscript({
      isFinal: false,
      modelTurnOpen: false,
      isModelAudible: false,
    }),
    true
  );
  assert.equal(
    shouldReanchorTurnFromInputTranscript({
      isFinal: true,
      modelTurnOpen: true,
      isModelAudible: true,
    }),
    true
  );

  // Bogus 1ms..24ms deltas during an already-open model turn are rejected
  assert.equal(MIN_VALID_LIVE_TTFA_MS, 25);
  assert.equal(
    shouldAcceptLiveTtfaSample({ elapsedMs: 1, modelTurnAlreadyOpen: true }),
    false
  );
  assert.equal(
    shouldAcceptLiveTtfaSample({ elapsedMs: 24, modelTurnAlreadyOpen: true }),
    false
  );
  assert.equal(
    shouldAcceptLiveTtfaSample({ elapsedMs: 25, modelTurnAlreadyOpen: true }),
    true
  );
  assert.equal(
    shouldAcceptLiveTtfaSample({ elapsedMs: 410, modelTurnAlreadyOpen: false }),
    true
  );
  assert.equal(
    shouldAcceptLiveTtfaSample({ elapsedMs: -5, modelTurnAlreadyOpen: false }),
    false
  );
});

test('evaluateTokenCompressionPeak catches single-step and stepped drops and resets peak cleanly', () => {
  // Initial ramp
  const s1 = evaluateTokenCompressionPeak({ previousTokens: null, peakTokens: null }, 14_500);
  assert.equal(s1.compressed, false);
  assert.deepEqual(s1.nextState, { previousTokens: 14_500, peakTokens: 14_500 });

  // Stepped drop < 1000 does not trigger yet, but preserves peak
  const s2 = evaluateTokenCompressionPeak(s1.nextState, 13_800);
  assert.equal(s2.compressed, false);
  assert.equal(s2.droppedFromTokens, null);
  assert.deepEqual(s2.nextState, { previousTokens: 13_800, peakTokens: 14_500 });

  // Second stepped drop pushes cumulative drop from peak past 1000 -> fires & resets peak
  const s3 = evaluateTokenCompressionPeak(s2.nextState, 13_100);
  assert.equal(s3.compressed, true);
  assert.equal(s3.droppedFromTokens, 14_500);
  assert.deepEqual(s3.nextState, { previousTokens: 13_100, peakTokens: 13_100 });

  // Single-step 14k -> 8k drop triggers immediately and resets peak to 8k
  const s4 = evaluateTokenCompressionPeak({ previousTokens: 14_200, peakTokens: 14_200 }, 8_100);
  assert.equal(s4.compressed, true);
  assert.equal(s4.droppedFromTokens, 14_200);
  assert.deepEqual(s4.nextState, { previousTokens: 8_100, peakTokens: 8_100 });

  // Non-positive / invalid readings preserve baseline without firing compression
  const s5 = evaluateTokenCompressionPeak(s4.nextState, 0);
  assert.equal(s5.compressed, false);
  assert.deepEqual(s5.nextState, { previousTokens: 8_100, peakTokens: 8_100 });
});
