import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVoicePreviewRequest,
  extractVoicePreviewAudio,
  VOICE_PREVIEW_MODEL,
  VOICE_PREVIEW_SAMPLE_TEXT,
} from '../server/voicePreview';
import {
  clearVoicePreviewCache,
  getCachedVoicePreview,
  hasWavRiffHeader,
  setCachedVoicePreview,
  wrapPcm16AsWav,
} from './voicePreviewCache';

test('buildVoicePreviewRequest targets gemini-3.8-flash-lite-tts with AUDIO modality and strict voice allowlist', () => {
  const req = buildVoicePreviewRequest('Zubenelgenubi');
  assert.ok(req);
  assert.equal(req.model, VOICE_PREVIEW_MODEL);
  assert.equal(req.model, 'gemini-3.8-flash-lite-tts');
  assert.deepEqual(req.config.responseModalities, ['AUDIO']);
  assert.equal(
    req.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Zubenelgenubi'
  );
  assert.equal(req.contents[0].parts[0].text, VOICE_PREVIEW_SAMPLE_TEXT);

  // Rejects unknown / malicious voice names
  assert.equal(buildVoicePreviewRequest('UnknownVoice'), null);
  assert.equal(buildVoicePreviewRequest(''), null);
  assert.equal(buildVoicePreviewRequest(null), null);
});

test('extractVoicePreviewAudio pulls base64 audio and defaults mimeType to audio/wav', () => {
  const extracted = extractVoicePreviewAudio({
    candidates: [
      {
        content: {
          parts: [
            {
              inlineData: {
                data: 'UklGRiQAAABXQVZF',
                mimeType: 'audio/wav',
              },
            },
          ],
        },
      },
    ],
  });
  assert.deepEqual(extracted, {
    audioBase64: 'UklGRiQAAABXQVZF',
    mimeType: 'audio/wav',
  });
  assert.equal(extractVoicePreviewAudio({ candidates: [] }), null);
});

test('voice preview cache stores per-voice audio in memory and WAV wrapper creates valid RIFF headers', () => {
  clearVoicePreviewCache();
  assert.equal(getCachedVoicePreview('Aoede'), null);

  setCachedVoicePreview({
    voiceName: 'Aoede',
    audioBase64: 'UklGRiQAAABXQVZF',
    mimeType: 'audio/wav',
  });
  assert.equal(getCachedVoicePreview('Aoede')?.audioBase64, 'UklGRiQAAABXQVZF');
  assert.equal(getCachedVoicePreview('Gacrux'), null);

  const rawPcm = new Uint8Array([0, 0, 127, 0, 0, 0, 128, 255]);
  assert.equal(hasWavRiffHeader(rawPcm), false);
  const wrapped = wrapPcm16AsWav(rawPcm, 24000);
  assert.equal(hasWavRiffHeader(wrapped), true);
  assert.equal(wrapped.byteLength, 44 + rawPcm.byteLength);
});
