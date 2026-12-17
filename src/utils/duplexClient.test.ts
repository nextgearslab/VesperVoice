import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDuplexAudioAppendPayload,
  buildDuplexAudioStopPayload,
  buildDuplexDisconnectPayload,
  buildDuplexInteractionCreatePayload,
  buildDuplexVideoAppendPayload,
  classifyDuplexError,
  DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE,
  DUPLEX_MODEL_ID,
  DUPLEX_SCREEN_SHARE_INTERVAL_MS,
  DUPLEX_SCREEN_SHARE_JPEG_QUALITY,
  DUPLEX_WS_UPSTREAM_BASE,
  DuplexSessionStreamState,
  formatDuplexPacketDiagnostic,
  isDisplayCaptureBlockedByPolicy,
  parseAudioSampleRateFromMimeType,
  parseDuplexServerEvents,
  resolveDuplexTranscriptRole,
  sanitizeDuplexErrorText,
  SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE,
  shouldMarkDuplexSessionReady,
  summarizeDuplexPayloadSafe,
} from '../duplex/duplexClient';
import {
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
  TARGET_INPUT_SAMPLE_RATE,
} from './audioCodec';
import {
  appendTrackedCaption,
  finalizeTrackedCaption,
  startTrackedCaption,
} from './captions';
import type { CaptionEntry } from './captions';
import {
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
  parseAndValidateBackupJson,
} from './backupTransfer';
import {
  createPersonaInStore,
  duplicatePersonaInStore,
  loadPersonaStore,
  normalizePersonaMode,
  PERSONAS_STORAGE_KEY,
  savePersonaStore,
  updatePersonaInStore,
} from './personaStorage';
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

test('DUPLEX_WS_UPSTREAM_BASE uses exact Live Interactions API WebSocket URL without /ws/', () => {
  assert.equal(
    DUPLEX_WS_UPSTREAM_BASE,
    'wss://generativelanguage.googleapis.com/v1beta/interactions/live'
  );
  assert.ok(!DUPLEX_WS_UPSTREAM_BASE.includes('/ws/'));
  assert.ok(!DUPLEX_WS_UPSTREAM_BASE.includes('?key='));
});

test('buildDuplexInteractionCreatePayload matches exact official v1beta/interactions/live interaction.create schema', () => {
  const payload = buildDuplexInteractionCreatePayload({
    systemInstruction: 'You are a witty friend.',
    voiceName: 'Aoede',
  });
  assert.deepEqual(payload, {
    event_type: 'interaction.create',
    model: DUPLEX_MODEL_ID,
    store: false,
    system_instruction: 'You are a witty friend.',
    response_modalities: ['audio'],
    generation_config: {
      speech_config: [{ voice: 'Aoede' }],
    },
  });
});

test('client-to-server audio/video/stop/disconnect builders match exact official event_type schema', () => {
  assert.deepEqual(buildDuplexAudioAppendPayload('AAAA'), {
    event_type: 'input.audio.append',
    data: 'AAAA',
  });

  assert.deepEqual(buildDuplexVideoAppendPayload('/9j/4AAQ'), {
    event_type: 'input.video.append',
    data: '/9j/4AAQ',
  });

  assert.deepEqual(buildDuplexAudioStopPayload(), {
    event_type: 'input.audio.stop',
  });

  assert.deepEqual(buildDuplexDisconnectPayload(), {
    event_type: 'interaction.disconnect',
  });

  assert.equal(DUPLEX_SCREEN_SHARE_INTERVAL_MS, 1000);
  assert.equal(DUPLEX_SCREEN_SHARE_JPEG_QUALITY, 0.7);
});

test('parseDuplexServerEvents inspects event_type for interaction.start, content.delta, interruptions, interaction.complete, error, and unknown events', () => {
  const started = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'interaction.start',
      interaction: { id: 'int_live_999' },
      keySource: 'custom',
    })
  );
  assert.equal(started.length, 1);
  assert.equal(started[0].kind, 'interaction.start');
  if (started[0].kind === 'interaction.start') {
    assert.equal(started[0].interactionId, 'int_live_999');
    assert.equal(started[0].keySource, 'custom');
  }

  const audioDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      delta: { type: 'audio', data: 'PCM24KBASE64', mime_type: 'audio/pcm;rate=24000' },
    })
  );
  assert.deepEqual(audioDelta, [
    {
      kind: 'audio.delta',
      data: 'PCM24KBASE64',
      mimeType: 'audio/pcm;rate=24000',
      sampleRate: 24000,
    },
  ]);

  const textDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      delta: { type: 'text', text: 'I see your screen!', finished: false },
    })
  );
  assert.deepEqual(textDelta, [
    { kind: 'output.transcript', text: 'I see your screen!', finished: false },
  ]);

  const transcriptDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      delta: { type: 'audio_transcript', transcript: 'Hello there!', finished: true },
    })
  );
  assert.deepEqual(transcriptDelta, [
    { kind: 'output.transcript', text: 'Hello there!', finished: true },
  ]);

  const inputTranscriptDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      delta: { type: 'input_transcript', text: 'Can you see this?', finished: true },
    })
  );
  assert.deepEqual(inputTranscriptDelta, [
    { kind: 'input.transcript', text: 'Can you see this?', finished: true },
  ]);

  const turnInterrupted = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'turn.interrupted' })
  );
  assert.equal(turnInterrupted.length, 1);
  assert.equal(turnInterrupted[0].kind, 'interrupted');

  const contentCanceled = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'content.cancelled' })
  );
  assert.equal(contentCanceled.length, 1);
  assert.equal(contentCanceled[0].kind, 'interrupted');

  const completed = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'interaction.complete',
      reason: 'Idle timeout after 60s of inactivity',
    })
  );
  assert.equal(completed.length, 1);
  assert.equal(completed[0].kind, 'interaction.complete');
  if (completed[0].kind === 'interaction.complete') {
    assert.match(completed[0].reason, /60s/i);
  }

  const errEvents = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'error',
      error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Bad field' },
    })
  );
  assert.equal(errEvents.length, 1);
  assert.equal(errEvents[0].kind, 'error');
  if (errEvents[0].kind === 'error') {
    assert.equal(errEvents[0].code, 400);
    assert.equal(errEvents[0].message, 'Bad field');
  }

  // Unrecognized event_type redacts large base64 data safely
  const hugeBase64 = 'A'.repeat(200);
  const unknown = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      delta: { type: 'thought_signature', data: hugeBase64 },
    })
  );
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].kind, 'unknown');
  if (unknown[0].kind === 'unknown') {
    assert.equal(unknown[0].eventType, 'content.delta');
    assert.equal(unknown[0].deltaType, 'thought_signature');
    assert.ok(!unknown[0].summary.includes(hugeBase64));
    assert.ok(unknown[0].summary.includes('[base64:200 chars]'));
  }
});

test('classifyDuplexError identifies 60s idle timeout, 15m cap, 5 RPD quota, auth, and HTTP 404 errors', () => {
  const idle = classifyDuplexError('Session closed due to 60s idle timeout');
  assert.equal(idle.category, 'idle_timeout');
  assert.equal(idle.severity, 'warning');
  assert.match(idle.title, /60s idle timeout/i);

  const cap = classifyDuplexError('Maximum session duration of 15 minutes reached');
  assert.equal(cap.category, 'session_cap');
  assert.equal(cap.severity, 'warning');
  assert.match(cap.title, /15-minute/i);

  const quota = classifyDuplexError('RESOURCE_EXHAUSTED: Free tier quota exceeded (429)');
  assert.equal(quota.category, 'quota_rpd');
  assert.equal(quota.severity, 'error');
  assert.equal(quota.action, 'settings');
  assert.match(quota.title, /5 RPD/i);

  const auth = classifyDuplexError('API key not valid', { code: 401 });
  assert.equal(auth.category, 'auth');
  assert.equal(auth.action, 'settings');

  const notFound = classifyDuplexError('Upstream HTTP 404 Not Found', { code: 404 });
  assert.equal(notFound.category, 'invalid_argument');
  assert.match(notFound.title, /404/);
});

test('sanitizeDuplexErrorText and summarizeDuplexPayloadSafe redact keys and raw base64', () => {
  const cleanedUrl = sanitizeDuplexErrorText(
    'Failed connecting to wss://generativelanguage.googleapis.com/v1beta/interactions/live?key=AIzaSecret12345&foo=bar'
  );
  assert.ok(!cleanedUrl.includes('AIzaSecret12345'));
  assert.ok(cleanedUrl.includes('key=[REDACTED]'));

  const cleanedHeader = sanitizeDuplexErrorText('Rejected header x-goog-api-key: AIzaHeaderSecret999');
  assert.ok(!cleanedHeader.includes('AIzaHeaderSecret999'));
  assert.ok(cleanedHeader.includes('[REDACTED]'));

  const safeSummary = summarizeDuplexPayloadSafe({
    event_type: 'custom.frame',
    delta: { type: 'audio', data: 'B'.repeat(150) },
  });
  assert.ok(!safeSummary.includes('B'.repeat(150)));
  assert.ok(safeSummary.includes('[base64:150 chars]'));
});

test('shouldMarkDuplexSessionReady transitions immediately on any non-error server event and rejects errors/closes', () => {
  const readySamples: Record<string, unknown>[] = [
    { event_type: 'interaction.start', interaction: { id: 'int_1' } },
    { event_type: 'interaction.created', interaction_id: 'int_2' },
    { event_type: 'interaction.connected', interaction: { id: 'int_3' } },
    { event_type: 'interaction.status_update', status: 'in_progress', interaction_id: 'int_4' },
    { event_type: 'session.started', session_id: 'sess_5' },
    { event_type: 'content.start', interaction_id: 'int_6' },
    {
      event_type: 'content.delta',
      delta: { type: 'audio', data: 'AAA=', mime_type: 'audio/pcm;rate=24000' },
    },
    { event_type: 'server.custom_ack', interaction: { id: 'int_7' } },
    { event_type: 'server.ready_ping', ok: true },
  ];

  for (const sample of readySamples) {
    const events = parseDuplexServerEvents(JSON.stringify(sample));
    const check = shouldMarkDuplexSessionReady(sample, events);
    assert.equal(check.ready, true, `expected ready=true for ${String(sample.event_type)}`);
  }

  // Extracts interaction IDs across nested/top-level variants
  const statusSample = {
    event_type: 'interaction.status_update',
    status: 'active',
    interaction: { id: 'int_status_99' },
  };
  const statusCheck = shouldMarkDuplexSessionReady(
    statusSample,
    parseDuplexServerEvents(JSON.stringify(statusSample))
  );
  assert.equal(statusCheck.ready, true);
  assert.equal(statusCheck.interactionId, 'int_status_99');

  // Must NOT transition to ready on error, failed status, interaction.complete, or proxy.close
  const nonReadySamples: Record<string, unknown>[] = [
    { event_type: 'error', error: { code: 400, message: 'Bad request' } },
    { event_type: 'interaction.status_update', status: 'FAILED', message: 'Rejected' },
    { event_type: 'interaction.complete', reason: 'Idle timeout' },
    { event_type: 'proxy.close', code: 1008, reason: 'Policy violation' },
  ];

  for (const sample of nonReadySamples) {
    const events = parseDuplexServerEvents(JSON.stringify(sample));
    const check = shouldMarkDuplexSessionReady(sample, events);
    assert.equal(check.ready, false, `expected ready=false for ${String(sample.event_type)}`);
  }
});

test('parseAudioSampleRateFromMimeType and resilient v1beta audio/transcript/interruption parsing', () => {
  assert.equal(parseAudioSampleRateFromMimeType('audio/pcm;rate=24000'), 24000);
  assert.equal(parseAudioSampleRateFromMimeType('audio/pcm; rate=16000'), 16000);
  assert.equal(parseAudioSampleRateFromMimeType('audio/L16;rate=48000'), 48000);
  assert.equal(parseAudioSampleRateFromMimeType('audio/pcm'), DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE);
  assert.equal(parseAudioSampleRateFromMimeType(undefined), DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE);
  assert.equal(parseAudioSampleRateFromMimeType('audio/pcm;rate=999999'), DEFAULT_DUPLEX_OUTPUT_SAMPLE_RATE);

  // output.audio.delta with top-level data and 16kHz rate
  const outputAudioDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.audio.delta',
      data: 'PCM16KCHUNK',
      mime_type: 'audio/pcm;rate=16000',
    })
  );
  assert.deepEqual(outputAudioDelta, [
    {
      kind: 'audio.delta',
      data: 'PCM16KCHUNK',
      mimeType: 'audio/pcm;rate=16000',
      sampleRate: 16000,
    },
  ]);

  // content.delta with mime_type audio/* and top-level data fallback
  const topLevelAudioDelta = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      mime_type: 'audio/pcm;rate=24000',
      data: 'TOPLEVELPCM',
    })
  );
  assert.deepEqual(topLevelAudioDelta, [
    {
      kind: 'audio.delta',
      data: 'TOPLEVELPCM',
      mimeType: 'audio/pcm;rate=24000',
      sampleRate: 24000,
    },
  ]);

  // Top-level msg.text and msg.transcript for user input and AI output
  const userTopTranscript = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'input.audio.transcription',
      transcript: 'Hey can you hear me?',
      finished: true,
    })
  );
  assert.deepEqual(userTopTranscript, [
    { kind: 'input.transcript', text: 'Hey can you hear me?', finished: true },
  ]);

  const modelTopText = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.text.delta',
      text: 'Loud and clear!',
      finished: false,
    })
  );
  assert.deepEqual(modelTopText, [
    { kind: 'output.transcript', text: 'Loud and clear!', finished: false },
  ]);

  // content.stop with interrupted: true triggers immediate audio flush; plain content.stop is turn.complete
  const interruptedStop = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'content.stop', interrupted: true })
  );
  assert.equal(interruptedStop.length, 1);
  assert.equal(interruptedStop[0].kind, 'interrupted');

  const interactionInterrupted = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'interaction.interrupted' })
  );
  assert.equal(interactionInterrupted.length, 1);
  assert.equal(interactionInterrupted[0].kind, 'interrupted');

  const contentInterrupted = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'content.interrupted' })
  );
  assert.equal(contentInterrupted.length, 1);
  assert.equal(contentInterrupted[0].kind, 'interrupted');

  const normalStop = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'content.stop' })
  );
  assert.equal(normalStop.length, 1);
  assert.equal(normalStop[0].kind, 'turn.complete');
});

test('formatDuplexPacketDiagnostic logs event_type, keys, delta.type, status, mime_type and always redacts data', () => {
  const diag = formatDuplexPacketDiagnostic(
    {
      event_type: 'content.delta',
      status: 'streaming',
      delta: {
        type: 'audio',
        mime_type: 'audio/pcm;rate=24000',
        data: 'SHORTSECRETBASE64',
      },
    },
    3
  );

  assert.equal(diag.label, 'Duplex rx #3: content.delta');
  assert.match(diag.detail, /keys=\[event_type, status, delta\]/);
  assert.match(diag.detail, /delta\.type=audio/);
  assert.match(diag.detail, /status=streaming/);
  assert.match(diag.detail, /mime_type=audio\/pcm;rate=24000/);
  assert.ok(!diag.detail.includes('SHORTSECRETBASE64'));
  assert.ok(diag.detail.includes('[base64:17 chars]'));
});

test('handles Google actual output.audio.start/append/stop and interruption/cancel events with per-stream sample rate tracking', () => {
  const streamState = new DuplexSessionStreamState();

  // 1. output.audio.start with stream_id and mime_type
  const startEvents = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.audio.start',
      stream_id: 'out_0',
      mime_type: 'audio/pcm;rate=24000',
    })
  );
  assert.equal(startEvents.length, 1);
  assert.equal(startEvents[0].kind, 'audio.start');
  if (startEvents[0].kind === 'audio.start') {
    assert.equal(startEvents[0].streamId, 'out_0');
    assert.equal(startEvents[0].sampleRate, 24000);
    streamState.startAudioStream(startEvents[0].streamId, startEvents[0].sampleRate);
  }

  // Also test a 16kHz stream_id to verify per-stream rate resolution
  const start16k = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.audio.start',
      stream_id: 'out_1',
      mime_type: 'audio/pcm;rate=16000',
    })
  );
  if (start16k[0].kind === 'audio.start') {
    streamState.startAudioStream(start16k[0].streamId, start16k[0].sampleRate);
  }

  // 2. output.audio.append carries ONLY data and stream_id (no mime_type)
  const appendEvents = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.audio.append',
      data: 'PCMCHUNKBASE64',
      stream_id: 'out_1',
    })
  );
  assert.equal(appendEvents.length, 1);
  assert.equal(appendEvents[0].kind, 'audio.delta');
  if (appendEvents[0].kind === 'audio.delta') {
    assert.equal(appendEvents[0].data, 'PCMCHUNKBASE64');
    assert.equal(appendEvents[0].streamId, 'out_1');
    assert.equal(
      streamState.resolveAudioSampleRate(
        appendEvents[0].streamId,
        appendEvents[0].mimeType,
        appendEvents[0].sampleRate
      ),
      16000
    );
  }

  // 3. Normal output.audio.stop emits audio.stop (NOT interrupted, so queued audio finishes smoothly)
  const normalStop = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'output.audio.stop', stream_id: 'out_0' })
  );
  assert.equal(normalStop.length, 1);
  assert.equal(normalStop[0].kind, 'audio.stop');
  if (normalStop[0].kind === 'audio.stop') {
    assert.equal(normalStop[0].streamId, 'out_0');
    streamState.stopAudioStream(normalStop[0].streamId);
  }

  // 4. Interruption / cancel events immediately emit 'interrupted'
  const cancelPayloads = [
    { event_type: 'output.audio.cancel', stream_id: 'out_1' },
    { event_type: 'output.audio.clear' },
    { event_type: 'output.audio.interrupt', stream_id: 'out_1' },
    { event_type: 'output.audio.stop', stream_id: 'out_1', interrupted: true },
    { event_type: 'output.audio.stop', stream_id: 'out_1', reason: 'interrupted' },
  ];
  for (const payload of cancelPayloads) {
    const parsed = parseDuplexServerEvents(JSON.stringify(payload));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].kind, 'interrupted', `expected interrupted for ${JSON.stringify(payload)}`);
  }
});

test('tracks output.transcript.start/append/stop by transcript_id and source so concurrent user & model captions never merge', () => {
  const streamState = new DuplexSessionStreamState();
  let captions: CaptionEntry[] = [];

  // Model starts talking (tr_0)
  const modelStart = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.start',
      transcript_id: 'tr_0',
      stream_id: 'out_0',
      source: 'model',
    })
  );
  assert.equal(modelStart[0].kind, 'transcript.start');
  if (modelStart[0].kind === 'transcript.start') {
    assert.equal(modelStart[0].role, 'model');
    const ref = streamState.startTranscript(modelStart[0].transcriptId, modelStart[0].role, 1000);
    captions = startTrackedCaption(captions, ref.captionId, ref.role, 1000);
  }

  // Model appends first chunk (no source field on append!)
  const modelChunk1 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.append',
      transcript_id: 'tr_0',
      text: 'So, the weekend is here.',
    })
  );
  assert.equal(modelChunk1[0].kind, 'transcript.append');
  if (modelChunk1[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(modelChunk1[0].transcriptId!, 'model');
    captions = appendTrackedCaption(captions, ref.captionId, ref.role, modelChunk1[0].text, false);
  }

  // User speaks concurrently (tr_1, source: "user") while tr_0 is still open!
  const userStart = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.start',
      transcript_id: 'tr_1',
      source: 'user',
    })
  );
  assert.equal(userStart[0].kind, 'transcript.start');
  if (userStart[0].kind === 'transcript.start') {
    assert.equal(userStart[0].role, 'user');
    const ref = streamState.startTranscript(userStart[0].transcriptId, userStart[0].role, 1001);
    captions = startTrackedCaption(captions, ref.captionId, ref.role, 1001);
  }

  // User append arrives with delta field and NO source field -> must route strictly to tr_1 ("user")
  const userChunk = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.append',
      transcript_id: 'tr_1',
      delta: 'Can you hear me?',
    })
  );
  assert.equal(userChunk[0].kind, 'transcript.append');
  if (userChunk[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(userChunk[0].transcriptId!, 'model');
    assert.equal(ref.role, 'user');
    captions = appendTrackedCaption(captions, ref.captionId, ref.role, userChunk[0].text, false);
  }

  // Model appends second chunk to tr_0 -> must route strictly to tr_0 ("model")
  const modelChunk2 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.append',
      transcript_id: 'tr_0',
      transcript: ' Loud and clear!',
    })
  );
  if (modelChunk2[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(modelChunk2[0].transcriptId!, 'model');
    assert.equal(ref.role, 'model');
    captions = appendTrackedCaption(captions, ref.captionId, ref.role, modelChunk2[0].text, false);
  }

  // Stop both transcripts -> finalizes lines and cleans up Map entries
  for (const id of ['tr_0', 'tr_1']) {
    const stopEv = parseDuplexServerEvents(
      JSON.stringify({ event_type: 'output.transcript.stop', transcript_id: id })
    );
    assert.equal(stopEv[0].kind, 'transcript.stop');
    const ref = streamState.stopTranscript(id);
    assert.ok(ref);
    captions = finalizeTrackedCaption(captions, ref.captionId, false);
  }

  assert.equal(streamState.getActiveTranscriptCount(), 0);
  assert.equal(captions.length, 2);
  assert.equal(captions[0].speaker, 'model');
  assert.equal(captions[0].text, 'So, the weekend is here. Loud and clear!');
  assert.equal(captions[0].isFinal, true);
  assert.equal(captions[1].speaker, 'user');
  assert.equal(captions[1].text, 'Can you hear me?');
  assert.equal(captions[1].isFinal, true);

  // Also test input.transcript.start -> user role automatically even without source
  const inputStart = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'input.transcript.start', transcript_id: 'tr_in_1' })
  );
  assert.equal(inputStart[0].kind, 'transcript.start');
  if (inputStart[0].kind === 'transcript.start') {
    assert.equal(inputStart[0].role, 'user');
  }
});

test('60ms 48kHz capture resamples to exact 960 Int16LE samples at 16kHz and unrecognized events expose keys with redacted data', () => {
  // 60ms at 48kHz = 2880 samples -> exact 3:1 downsample -> 960 Int16LE samples at 16kHz
  const chunk48k = new Float32Array(2880);
  for (let i = 0; i < chunk48k.length; i += 1) {
    chunk48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
  }
  const base64 = float32ToPcm16Base64(chunk48k, 48000, TARGET_INPUT_SAMPLE_RATE);
  const decoded = pcm16Base64ToFloat32(base64);
  assert.equal(decoded.length, 960);

  // Unrecognized event surfaces event_type, keys, and redacted data
  const unknown = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'experimental.barge_in_hint',
      confidence: 0.92,
      data: 'SENSITIVEBLOB1234',
    })
  );
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].kind, 'unknown');
  if (unknown[0].kind === 'unknown') {
    assert.equal(unknown[0].eventType, 'experimental.barge_in_hint');
    assert.deepEqual(unknown[0].keys, ['event_type', 'confidence', 'data']);
    assert.ok(!unknown[0].summary.includes('SENSITIVEBLOB1234'));
    assert.ok(unknown[0].summary.includes('[base64:17 chars]'));
  }
});

test('resolveDuplexTranscriptRole flips to model-only check so non-model sources map to user and never creates blank You lines', () => {
  assert.equal(resolveDuplexTranscriptRole({ source: 'model', stream_id: 'out_0' }, 'output.transcript.start'), 'model');
  assert.equal(resolveDuplexTranscriptRole({ source: 'assistant' }, 'output.transcript.start'), 'model');
  assert.equal(resolveDuplexTranscriptRole({ stream_id: 'out_0' }, 'output.transcript.start'), 'model');

  // Non-model sources (e.g. client, input, human, user, or missing source without out_* stream) -> user
  assert.equal(resolveDuplexTranscriptRole({ source: 'user' }, 'output.transcript.start'), 'user');
  assert.equal(resolveDuplexTranscriptRole({ source: 'client' }, 'output.transcript.start'), 'user');
  assert.equal(resolveDuplexTranscriptRole({ source: 'input', stream_id: 'in_0' }, 'output.transcript.start'), 'user');
  assert.equal(resolveDuplexTranscriptRole({ source: 'microphone' }, 'output.transcript.start'), 'user');
  assert.equal(resolveDuplexTranscriptRole({}, 'output.transcript.start'), 'user');

  // Parse output.transcript.start with source: "client" -> role: "user", source preserved
  const clientStart = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.start',
      transcript_id: 'tr_client_1',
      source: 'client',
    })
  );
  assert.equal(clientStart[0].kind, 'transcript.start');
  if (clientStart[0].kind === 'transcript.start') {
    assert.equal(clientStart[0].role, 'user');
    assert.equal(clientStart[0].source, 'client');
  }

  // Without calling startTrackedCaption on transcript.start, whitespace-only or empty text never creates a blank You bubble
  let captions: CaptionEntry[] = [];
  captions = appendTrackedCaption(captions, 'duplex-user-1', 'user', '   ', false);
  assert.equal(captions.length, 0);
  captions = appendTrackedCaption(captions, 'duplex-user-1', 'user', 'Can you hear me now?', false);
  assert.equal(captions.length, 1);
  assert.equal(captions[0].speaker, 'user');
  assert.equal(captions[0].text, 'Can you hear me now?');
  captions = finalizeTrackedCaption(captions, 'duplex-user-1', false);
  assert.equal(captions[0].isFinal, true);
});

test('isDisplayCaptureBlockedByPolicy identifies AI Studio Preview iframe display-capture blocks vs normal user cancel', () => {
  const policyErr = new DOMException(
    'Access to the feature "display-capture" is disallowed by permissions policy.',
    'NotAllowedError'
  );
  assert.equal(isDisplayCaptureBlockedByPolicy(policyErr, true), true);
  assert.equal(isDisplayCaptureBlockedByPolicy(policyErr, false), true);

  const genericIframeNotAllowed = new DOMException('Permission denied', 'NotAllowedError');
  assert.equal(isDisplayCaptureBlockedByPolicy(genericIframeNotAllowed, true), true);

  // Outside an iframe, normal user picker cancel should NOT trigger the iframe blocked toast
  const normalCancel = new DOMException('Permission denied by user', 'NotAllowedError');
  assert.equal(isDisplayCaptureBlockedByPolicy(normalCancel, false), false);
  assert.match(SCREEN_SHARE_IFRAME_BLOCKED_MESSAGE, /AI Studio's Preview iframe/i);
});

test('per-persona mode defaults existing/legacy personas to live, persists duplex personas, and preserves mode on duplicate & backup round-trip', () => {
  const storage = createMemoryStorage();

  const initial = loadPersonaStore(storage);
  assert.ok(initial.personas.every((p) => p.mode === 'live'));
  assert.equal(normalizePersonaMode('duplex'), 'duplex');
  assert.equal(normalizePersonaMode('live'), 'live');
  assert.equal(normalizePersonaMode(undefined), 'live');

  storage.setItem(
    PERSONAS_STORAGE_KEY,
    JSON.stringify({
      activePersonaId: 'persona-legacy',
      personas: [
        {
          id: 'persona-legacy',
          name: 'Legacy Chat',
          avatarColor: '#5865F2',
          voiceName: 'Aoede',
          systemInstruction: 'Stay chill.',
          captions: [],
          resumptionHandle: null,
        },
      ],
    })
  );
  const migrated = loadPersonaStore(storage);
  assert.equal(migrated.personas[0].mode, 'live');

  let store = createPersonaInStore(migrated, {
    name: 'Echo Duplex',
    avatarColor: '#3BA55C',
    voiceName: 'Puck',
    mode: 'duplex',
    systemInstruction: 'Fast full-duplex voice co-pilot.',
  });
  savePersonaStore(store, storage);

  const reloaded = loadPersonaStore(storage);
  const echo = reloaded.personas.find((p) => p.name === 'Echo Duplex');
  assert.ok(echo);
  assert.equal(echo.mode, 'duplex');

  store = duplicatePersonaInStore(reloaded, echo.id);
  const echoCopy = store.personas.find((p) => p.name === 'Echo Duplex Copy');
  assert.ok(echoCopy);
  assert.equal(echoCopy.mode, 'duplex');

  store = updatePersonaInStore(store, echoCopy.id, { mode: 'live' });
  assert.equal(store.personas.find((p) => p.id === echoCopy.id)?.mode, 'live');

  const fullPayload = buildFullBackupPayload(store);
  const parsedFull = parseAndValidateBackupJson(JSON.stringify(fullPayload));
  assert.equal(parsedFull.ok, true);
  if (parsedFull.ok) {
    assert.equal(parsedFull.personas.find((p) => p.name === 'Echo Duplex')?.mode, 'duplex');
    assert.equal(parsedFull.personas.find((p) => p.name === 'Legacy Chat')?.mode, 'live');
  }

  const singlePayload = buildSingleChatBackupPayload(echo);
  assert.equal(singlePayload.persona.mode, 'duplex');
  const parsedSingle = parseAndValidateBackupJson(JSON.stringify(singlePayload));
  assert.equal(parsedSingle.ok, true);
  if (parsedSingle.ok) {
    assert.equal(parsedSingle.personas[0].mode, 'duplex');
  }
});

test('Duplex transcript.start/delta/end/complete preserves saved user role from transcript_id Map, saves transcriptId on bubbles, never creates blank bubbles, and finalizes only the matching bubble', () => {
  const streamState = new DuplexSessionStreamState();
  let captions: CaptionEntry[] = [];

  // 1. User transcript.start (source omitted / client -> saved as "user"). No blank bubble created!
  const userStart = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'transcript.start',
      transcript_id: 'tr_0',
      source: 'user',
    })
  );
  assert.equal(userStart.length, 1);
  assert.equal(userStart[0].kind, 'transcript.start');
  if (userStart[0].kind === 'transcript.start') {
    assert.equal(userStart[0].role, 'user');
    streamState.startTranscript(userStart[0].transcriptId, userStart[0].role, 2000);
  }
  assert.equal(captions.length, 0);

  // 2. Model transcript.start (stream_id: "out_0" -> saved as "model"). No blank bubble created!
  const modelStart = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.start',
      transcript_id: 'tr_1',
      stream_id: 'out_0',
      source: 'model',
    })
  );
  assert.equal(modelStart.length, 1);
  assert.equal(modelStart[0].kind, 'transcript.start');
  if (modelStart[0].kind === 'transcript.start') {
    assert.equal(modelStart[0].role, 'model');
    streamState.startTranscript(modelStart[0].transcriptId, modelStart[0].role, 2001);
  }
  assert.equal(captions.length, 0);

  // 3. transcript.delta arrives for tr_0 WITHOUT source -> MUST keep saved "user" role from Map
  const userDelta1 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'transcript.delta',
      transcript_id: 'tr_0',
      delta: 'Do you really want ',
    })
  );
  assert.equal(userDelta1.length, 1);
  assert.equal(userDelta1[0].kind, 'transcript.append');
  if (userDelta1[0].kind === 'transcript.append') {
    assert.equal(userDelta1[0].transcriptId, 'tr_0');
    assert.equal(userDelta1[0].roleHint, undefined);
    const { ref } = streamState.getOrCreateTranscript(
      userDelta1[0].transcriptId!,
      userDelta1[0].roleHint ?? 'model'
    );
    assert.equal(ref.role, 'user');
    captions = appendTrackedCaption(
      captions,
      ref.captionId,
      ref.role,
      userDelta1[0].text,
      userDelta1[0].finished,
      2010,
      ref.transcriptId
    );
  }

  // 4. output.transcript.delta arrives for tr_1 WITHOUT source -> routes strictly to tr_1 ("model")
  const modelDelta1 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_1',
      text: 'Oh, we are jumping ',
    })
  );
  assert.equal(modelDelta1.length, 1);
  assert.equal(modelDelta1[0].kind, 'transcript.append');
  if (modelDelta1[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(
      modelDelta1[0].transcriptId!,
      modelDelta1[0].roleHint ?? 'model'
    );
    assert.equal(ref.role, 'model');
    captions = appendTrackedCaption(
      captions,
      ref.captionId,
      ref.role,
      modelDelta1[0].text,
      modelDelta1[0].finished,
      2020,
      ref.transcriptId
    );
  }

  // 5. Second user delta arrives AFTER model bubble opened -> MUST append ONLY to tr_0 ("user")
  const userDelta2 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'output.transcript.delta',
      transcript_id: 'tr_0',
      text: 'to fight me?',
    })
  );
  assert.equal(userDelta2.length, 1);
  assert.equal(userDelta2[0].kind, 'transcript.append');
  if (userDelta2[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(
      userDelta2[0].transcriptId!,
      userDelta2[0].roleHint ?? 'model'
    );
    assert.equal(ref.role, 'user');
    captions = appendTrackedCaption(
      captions,
      ref.captionId,
      ref.role,
      userDelta2[0].text,
      userDelta2[0].finished,
      2030,
      ref.transcriptId
    );
  }

  // 6. content.delta carrying transcript_id ALSO routes through transcript.append + Map lookup
  const modelDelta2 = parseDuplexServerEvents(
    JSON.stringify({
      event_type: 'content.delta',
      transcript_id: 'tr_1',
      delta: { type: 'text', text: 'straight in!' },
    })
  );
  assert.equal(modelDelta2.length, 1);
  assert.equal(modelDelta2[0].kind, 'transcript.append');
  if (modelDelta2[0].kind === 'transcript.append') {
    const { ref } = streamState.getOrCreateTranscript(
      modelDelta2[0].transcriptId!,
      modelDelta2[0].roleHint ?? 'model'
    );
    assert.equal(ref.role, 'model');
    captions = appendTrackedCaption(
      captions,
      ref.captionId,
      ref.role,
      modelDelta2[0].text,
      modelDelta2[0].finished,
      2040,
      ref.transcriptId
    );
  }

  // Verify bubbles are isolated with transcriptId saved on each
  assert.equal(captions.length, 2);
  assert.equal(captions[0].speaker, 'user');
  assert.equal(captions[0].transcriptId, 'tr_0');
  assert.equal(captions[0].text, 'Do you really want to fight me?');
  assert.equal(captions[0].isFinal, false);
  assert.equal(captions[1].speaker, 'model');
  assert.equal(captions[1].transcriptId, 'tr_1');
  assert.equal(captions[1].text, 'Oh, we are jumping straight in!');
  assert.equal(captions[1].isFinal, false);

  // 7. transcript.end for tr_0 finalizes ONLY tr_0 (tr_1 stays open!) and removes tr_0 from Map
  const userEnd = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'transcript.end', transcript_id: 'tr_0' })
  );
  assert.equal(userEnd.length, 1);
  assert.equal(userEnd[0].kind, 'transcript.stop');
  const stoppedUser = streamState.stopTranscript('tr_0');
  assert.ok(stoppedUser);
  captions = finalizeTrackedCaption(captions, stoppedUser.transcriptId, false);

  assert.equal(captions[0].isFinal, true);
  assert.equal(captions[1].isFinal, false);
  assert.equal(streamState.getActiveTranscriptCount(), 1);

  // 8. output.transcript.complete for tr_1 finalizes tr_1 and removes it from Map
  const modelComplete = parseDuplexServerEvents(
    JSON.stringify({ event_type: 'output.transcript.complete', transcript_id: 'tr_1' })
  );
  assert.equal(modelComplete.length, 1);
  assert.equal(modelComplete[0].kind, 'transcript.stop');
  const stoppedModel = streamState.stopTranscript('tr_1');
  assert.ok(stoppedModel);
  captions = finalizeTrackedCaption(captions, stoppedModel.transcriptId, false);

  assert.equal(captions[1].isFinal, true);
  assert.equal(streamState.getActiveTranscriptCount(), 0);

  // 9. Next call reuses transcript_id "tr_0" -> must create a brand-new bubble instead of mutating finalized tr_0
  const newCallRef = streamState.startTranscript('tr_0', 'model', 3000);
  captions = appendTrackedCaption(
    captions,
    newCallRef.captionId,
    newCallRef.role,
    'Welcome back!',
    false,
    3010,
    newCallRef.transcriptId
  );
  assert.equal(captions.length, 3);
  assert.equal(captions[0].text, 'Do you really want to fight me?');
  assert.equal(captions[0].speaker, 'user');
  assert.equal(captions[2].speaker, 'model');
  assert.equal(captions[2].transcriptId, 'tr_0');
  assert.equal(captions[2].text, 'Welcome back!');
  assert.equal(captions[2].isFinal, false);
});

