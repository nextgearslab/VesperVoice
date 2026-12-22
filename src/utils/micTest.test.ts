import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRmsLevel,
  createInitialMicTestMuteState,
  formatMicTestDuration,
  formatMidCallMicTestError,
  MIC_TEST_MAX_DURATION_MS,
  MIC_TEST_MIME_CANDIDATES,
  pickSupportedRecorderMimeType,
  transitionMicTestMuteState,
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

test('transitionMicTestMuteState is a strict no-op on stop when idle', () => {
  const initial = createInitialMicTestMuteState();
  const stopIdle = transitionMicTestMuteState(initial, { type: 'stop', isCallActive: true });
  assert.deepEqual(stopIdle.nextState, initial);
  assert.equal(stopIdle.callMuteAction, null);

  const stopIdleNoCall = transitionMicTestMuteState(initial, { type: 'stop', isCallActive: false });
  assert.deepEqual(stopIdleNoCall.nextState, initial);
  assert.equal(stopIdleNoCall.callMuteAction, null);
});

test('transitionMicTestMuteState auto-mutes and restores when unmuted during active call', () => {
  for (const phase of ['live', 'recording', 'playback'] as const) {
    const start = transitionMicTestMuteState(createInitialMicTestMuteState(), {
      type: 'start',
      phase,
      isCallActive: true,
      isCallMuted: false,
    });
    assert.equal(start.nextState.phase, phase);
    assert.equal(start.nextState.didAutoMute, true);
    assert.equal(start.nextState.wasAlreadyMuted, false);
    assert.equal(start.callMuteAction, true);

    const stop = transitionMicTestMuteState(start.nextState, {
      type: 'stop',
      isCallActive: true,
    });
    assert.equal(stop.nextState.phase, 'idle');
    assert.equal(stop.nextState.didAutoMute, false);
    assert.equal(stop.callMuteAction, false);
  }
});

test('transitionMicTestMuteState never unmutes if user was already muted beforehand', () => {
  const start = transitionMicTestMuteState(createInitialMicTestMuteState(), {
    type: 'start',
    phase: 'live',
    isCallActive: true,
    isCallMuted: true,
  });
  assert.equal(start.nextState.didAutoMute, false);
  assert.equal(start.nextState.wasAlreadyMuted, true);
  assert.equal(start.callMuteAction, null);

  const stop = transitionMicTestMuteState(start.nextState, {
    type: 'stop',
    isCallActive: true,
  });
  assert.equal(stop.nextState.phase, 'idle');
  assert.equal(stop.callMuteAction, null);
});

test('transitionMicTestMuteState does nothing when no call is active', () => {
  const start = transitionMicTestMuteState(createInitialMicTestMuteState(), {
    type: 'start',
    phase: 'recording',
    isCallActive: false,
    isCallMuted: false,
  });
  assert.equal(start.nextState.phase, 'recording');
  assert.equal(start.nextState.didAutoMute, false);
  assert.equal(start.callMuteAction, null);

  const stop = transitionMicTestMuteState(start.nextState, {
    type: 'stop',
    isCallActive: false,
  });
  assert.equal(stop.nextState.phase, 'idle');
  assert.equal(stop.callMuteAction, null);
});

test('transitionMicTestMuteState preserves pre-test mute state across phase switches', () => {
  // Start live test while unmuted -> auto-mute
  const liveStart = transitionMicTestMuteState(createInitialMicTestMuteState(), {
    type: 'start',
    phase: 'live',
    isCallActive: true,
    isCallMuted: false,
  });
  assert.equal(liveStart.callMuteAction, true);

  // Switch to recording while call now reads as muted -> must NOT overwrite didAutoMute
  const recSwitch = transitionMicTestMuteState(liveStart.nextState, {
    type: 'start',
    phase: 'recording',
    isCallActive: true,
    isCallMuted: true,
  });
  assert.equal(recSwitch.nextState.phase, 'recording');
  assert.equal(recSwitch.nextState.didAutoMute, true);
  assert.equal(recSwitch.nextState.wasAlreadyMuted, false);
  assert.equal(recSwitch.callMuteAction, null);

  // Recording finishes directly into playback -> no unmute blip
  const playSwitch = transitionMicTestMuteState(recSwitch.nextState, {
    type: 'start',
    phase: 'playback',
    isCallActive: true,
    isCallMuted: true,
  });
  assert.equal(playSwitch.nextState.phase, 'playback');
  assert.equal(playSwitch.nextState.didAutoMute, true);
  assert.equal(playSwitch.callMuteAction, null);

  // Playback ends -> restores unmuted
  const stopAfterPlayback = transitionMicTestMuteState(playSwitch.nextState, {
    type: 'stop',
    isCallActive: true,
  });
  assert.equal(stopAfterPlayback.nextState.phase, 'idle');
  assert.equal(stopAfterPlayback.callMuteAction, false);

  // User clicks Play again while unmuted -> re-mutes cleanly
  const replayStart = transitionMicTestMuteState(stopAfterPlayback.nextState, {
    type: 'start',
    phase: 'playback',
    isCallActive: true,
    isCallMuted: false,
  });
  assert.equal(replayStart.nextState.didAutoMute, true);
  assert.equal(replayStart.callMuteAction, true);
});

test('transitionMicTestMuteState clears auto-mute on remote call end without touching dead call', () => {
  const start = transitionMicTestMuteState(createInitialMicTestMuteState(), {
    type: 'start',
    phase: 'live',
    isCallActive: true,
    isCallMuted: false,
  });
  assert.equal(start.callMuteAction, true);

  const callEnded = transitionMicTestMuteState(start.nextState, { type: 'call_ended' });
  assert.equal(callEnded.nextState.phase, 'live');
  assert.equal(callEnded.nextState.didAutoMute, false);
  assert.equal(callEnded.nextState.wasAlreadyMuted, false);
  assert.equal(callEnded.callMuteAction, null);

  const laterStop = transitionMicTestMuteState(callEnded.nextState, {
    type: 'stop',
    isCallActive: false,
  });
  assert.equal(laterStop.nextState.phase, 'idle');
  assert.equal(laterStop.callMuteAction, null);
});

test('formatMidCallMicTestError clarifies single-stream hardware errors during active calls', () => {
  const busyErr = new Error('Your microphone is currently in use by another app. Close it and try again.', {
    cause: { name: 'NotReadableError' },
  });
  assert.equal(
    formatMidCallMicTestError(busyErr.message, true, busyErr),
    'Your device/headset only allows one mic stream at a time during an active call. Your call is unaffected.'
  );
  assert.equal(formatMidCallMicTestError(busyErr.message, false, busyErr), busyErr.message);

  const trackErr = { name: 'TrackStartError' };
  assert.equal(
    formatMidCallMicTestError('fallback', true, trackErr),
    'Your device/headset only allows one mic stream at a time during an active call. Your call is unaffected.'
  );

  const deniedErr = { name: 'NotAllowedError' };
  assert.equal(formatMidCallMicTestError('Permission denied', true, deniedErr), 'Permission denied');
});
