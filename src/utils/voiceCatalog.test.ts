import test from 'node:test';
import assert from 'node:assert/strict';
import { GEMINI_LIVE_VOICES, isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import { buildDuplexInteractionCreatePayload } from '../duplex/duplexClient.ts';
import { buildLiveConnectConfig } from '../server/liveConfig.ts';
import { buildVoicePreviewRequest } from '../server/voicePreview.ts';
import {
  filterVoicesByGender,
  formatVoiceGenderLabel,
  formatVoiceGenderSymbol,
  formatVoiceOptionLabel,
  getVoiceById,
  getVoiceCatalogCounts,
  getVoicePositionInFilter,
  stepVoiceInFilter,
} from './voiceCatalog.ts';

const EXPECTED_FEMALE_VOICES: ReadonlyArray<[string, string]> = [
  ['Aoede', 'Breezy, expressive'],
  ['Callirrhoe', 'Easy-going, warm'],
  ['Gacrux', 'Mature, confident'],
  ['Despina', 'Smooth, poised'],
  ['Sulafat', 'Warm, grounded'],
  ['Leda', 'Youthful, bright'],
  ['Kore', 'Firm, clear'],
  ['Zephyr', 'Bright, airy'],
  ['Autonoe', 'Bright, cheerful'],
  ['Erinome', 'Clear, articulate'],
  ['Laomedeia', 'Upbeat, lively'],
  ['Achernar', 'Soft, warm'],
  ['Pulcherrima', 'Forward, direct'],
  ['Vindemiatrix', 'Gentle, calm'],
];

const EXPECTED_MALE_VOICES: ReadonlyArray<[string, string]> = [
  ['Zubenelgenubi', 'Casual, laid-back'],
  ['Umbriel', 'Easy-going, dry'],
  ['Algenib', 'Gravelly, bold'],
  ['Enceladus', 'Breathy, relaxed'],
  ['Fenrir', 'Excitable, punchy'],
  ['Puck', 'Upbeat, playful'],
  ['Charon', 'Deep, steady'],
  ['Orus', 'Firm, calm'],
  ['Iapetus', 'Clear, clean'],
  ['Algieba', 'Smooth, flowing'],
  ['Rasalgethi', 'Informative, steady'],
  ['Alnilam', 'Firm, confident'],
  ['Schedar', 'Even, balanced'],
  ['Achird', 'Friendly, warm'],
  ['Sadachbia', 'Lively, upbeat'],
  ['Sadaltager', 'Knowledgeable, calm'],
];

test('GEMINI_LIVE_VOICES contains all 30 unique official voices with exact female (14) and male (16) metadata', () => {
  assert.equal(GEMINI_LIVE_VOICES.length, 30);

  const uniqueIds = new Set(GEMINI_LIVE_VOICES.map((voice) => voice.id));
  assert.equal(uniqueIds.size, 30);

  const counts = getVoiceCatalogCounts();
  assert.deepEqual(counts, { all: 30, female: 14, male: 16 });

  const femaleVoices = filterVoicesByGender('female');
  const maleVoices = filterVoicesByGender('male');
  assert.equal(femaleVoices.length, 14);
  assert.equal(maleVoices.length, 16);

  assert.deepEqual(
    femaleVoices.map((voice) => [voice.id, voice.style]),
    EXPECTED_FEMALE_VOICES
  );
  assert.deepEqual(
    maleVoices.map((voice) => [voice.id, voice.style]),
    EXPECTED_MALE_VOICES
  );

  for (const voice of GEMINI_LIVE_VOICES) {
    assert.equal(voice.label, voice.id);
    assert.equal(voice.note, voice.style);
    assert.equal(voice.gender === 'female' || voice.gender === 'male', true);
    assert.equal(isValidVoiceName(voice.id), true);
  }
});

test('all 30 voices wire cleanly through Voice Preview, Live 1, and Duplex 1 payload builders', () => {
  for (const voice of GEMINI_LIVE_VOICES) {
    const previewReq = buildVoicePreviewRequest(voice.id);
    assert.ok(previewReq, `Preview request failed for ${voice.id}`);
    assert.equal(previewReq.voiceName, voice.id);
    assert.equal(
      previewReq.config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
      voice.id
    );

    const liveCfg = buildLiveConnectConfig({ voiceName: voice.id });
    assert.equal(
      liveCfg.config.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName,
      voice.id
    );

    const duplexPayload = buildDuplexInteractionCreatePayload({
      systemInstruction: 'Hang out naturally.',
      voiceName: voice.id,
    });
    assert.equal(duplexPayload.generation_config.speech_config[0].voice, voice.id);
  }
});

test('voice catalog formatting and filter helpers produce clear gender labels and positions', () => {
  const callirrhoe = getVoiceById('Callirrhoe');
  assert.ok(callirrhoe);
  assert.equal(callirrhoe.gender, 'female');
  assert.equal(formatVoiceGenderLabel(callirrhoe.gender), 'Female');
  assert.equal(formatVoiceGenderSymbol(callirrhoe.gender), '♀');
  assert.equal(formatVoiceOptionLabel(callirrhoe), 'Callirrhoe — Easy-going, warm (Female)');
  assert.equal(formatVoiceOptionLabel(callirrhoe, false), 'Callirrhoe — Easy-going, warm');

  const orus = getVoiceById('Orus');
  assert.ok(orus);
  assert.equal(orus.gender, 'male');
  assert.equal(formatVoiceGenderLabel(orus.gender), 'Male');
  assert.equal(formatVoiceGenderSymbol(orus.gender), '♂');
  assert.equal(formatVoiceOptionLabel(orus), 'Orus — Firm, calm (Male)');

  assert.equal(getVoiceById('NotARealVoice'), undefined);

  assert.deepEqual(getVoicePositionInFilter('Callirrhoe', 'all'), {
    index: 1,
    total: 30,
    inFilter: true,
  });
  assert.deepEqual(getVoicePositionInFilter('Callirrhoe', 'female'), {
    index: 1,
    total: 14,
    inFilter: true,
  });
  assert.deepEqual(getVoicePositionInFilter('Callirrhoe', 'male'), {
    index: -1,
    total: 16,
    inFilter: false,
  });
});

test('stepVoiceInFilter wraps cleanly across all, female, and male lists and handles out-of-filter transitions', () => {
  // Forward & backward wrap in 'all' (30)
  const prevFromFirstAll = stepVoiceInFilter('Aoede', -1, 'all');
  assert.equal(prevFromFirstAll?.voice.id, 'Sadaltager');
  assert.equal(prevFromFirstAll?.index, 29);
  assert.equal(prevFromFirstAll?.total, 30);

  const nextFromLastAll = stepVoiceInFilter('Sadaltager', 1, 'all');
  assert.equal(nextFromLastAll?.voice.id, 'Aoede');
  assert.equal(nextFromLastAll?.index, 0);

  // Female (14) wrap-around & full cycle
  const prevFemale = stepVoiceInFilter('Aoede', -1, 'female');
  assert.equal(prevFemale?.voice.id, 'Vindemiatrix');
  assert.equal(prevFemale?.index, 13);
  assert.equal(prevFemale?.total, 14);

  let currentFemale: GeminiLiveVoiceName = GEMINI_LIVE_VOICES[0].id;
  const visitedFemales = new Set<string>();
  for (let i = 0; i < 14; i += 1) {
    visitedFemales.add(currentFemale);
    const next = stepVoiceInFilter(currentFemale, 1, 'female');
    assert.ok(next);
    assert.equal(next.voice.gender, 'female');
    currentFemale = next.voice.id;
  }
  assert.equal(visitedFemales.size, 14);
  assert.equal(currentFemale, 'Aoede');

  // Male (16) wrap-around & full cycle
  let currentMale: GeminiLiveVoiceName = filterVoicesByGender('male')[0].id;
  const visitedMales = new Set<string>();
  for (let i = 0; i < 16; i += 1) {
    visitedMales.add(currentMale);
    const next = stepVoiceInFilter(currentMale, 1, 'male');
    assert.ok(next);
    assert.equal(next.voice.gender, 'male');
    currentMale = next.voice.id;
  }
  assert.equal(visitedMales.size, 16);
  assert.equal(currentMale, 'Zubenelgenubi');

  // Out-of-filter jump: currently Female ('Callirrhoe'), filter switched to 'male'
  const jumpFirstMale = stepVoiceInFilter('Callirrhoe', 1, 'male');
  assert.equal(jumpFirstMale?.voice.id, 'Zubenelgenubi');
  assert.equal(jumpFirstMale?.index, 0);
  assert.equal(jumpFirstMale?.total, 16);

  const jumpLastMale = stepVoiceInFilter('Callirrhoe', -1, 'male');
  assert.equal(jumpLastMale?.voice.id, 'Sadaltager');
  assert.equal(jumpLastMale?.index, 15);
  assert.equal(jumpLastMale?.total, 16);
});
