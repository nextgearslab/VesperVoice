import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_COLOR_OPTIONS,
  GEMINI_LIVE_VOICES,
  isValidVoiceName,
  STARTER_PERSONA_TEMPLATES,
} from '../constants/personas';
import { PERSONA_LIBRARY_TEMPLATES } from '../constants/personaTemplates';
import {
  buildOllamaPersonaGeneratorMessages,
  buildPersonaGeneratorSystemInstruction,
  parseGeneratedPersonaPayload,
  PERSONA_GENERATOR_MODEL,
} from '../server/personaGenerator';

test('PERSONA_LIBRARY_TEMPLATES provides all 6 distinct voice-optimized templates without bloating sidebar defaults', () => {
  // Sidebar starter list remains untouched at 3 personas
  assert.equal(STARTER_PERSONA_TEMPLATES.length, 3);
  assert.equal(PERSONA_LIBRARY_TEMPLATES.length, 6);

  const expectedPairs: Array<[string, string]> = [
    ['Late-Night Gamer Buddy', 'Zubenelgenubi'],
    ['Velvet Authority / Caretaker', 'Gacrux'],
    ['Chaotic Best Friend', 'Aoede'],
    ['Tech & PC Co-Pilot', 'Umbriel'],
    ['2AM Conspiracy & Rabbit-Hole Bro', 'Fenrir'],
    ['Chill Midnight Radio Host', 'Enceladus'],
  ];

  const validHexes = new Set<string>(AVATAR_COLOR_OPTIONS.map((c) => c.hex.toLowerCase()));

  for (let i = 0; i < expectedPairs.length; i += 1) {
    const [expectedTitle, expectedVoice] = expectedPairs[i];
    const tpl = PERSONA_LIBRARY_TEMPLATES[i];
    assert.equal(tpl.title, expectedTitle);
    assert.equal(tpl.voiceName, expectedVoice);
    assert.equal(isValidVoiceName(tpl.voiceName), true);
    assert.equal(validHexes.has(tpl.avatarColor.toLowerCase()), true);
    assert.match(tpl.systemInstruction, /Spoken English Only/i);
    assert.match(tpl.systemInstruction, /Interruptions/i);
    assert.match(tpl.systemInstruction, /How can I help/i);
    assert.match(tpl.systemInstruction, /PG-13/i);
  }
});

test('persona generator defaults to gemini-3.8-flash and bakes in all voice guardrails and full voice list', () => {
  assert.equal(PERSONA_GENERATOR_MODEL, 'gemini-3.8-flash');
  const prompt = buildPersonaGeneratorSystemInstruction();
  assert.match(prompt, /Spoken-English delivery/i);
  assert.match(prompt, /dynamic pacing/i);
  assert.match(prompt, /natural pushback/i);
  assert.match(prompt, /Clean interruption handling/i);
  assert.match(prompt, /How can I help/i);
  assert.match(prompt, /PG-13/i);

  for (const voice of GEMINI_LIVE_VOICES) {
    assert.equal(prompt.includes(voice.id), true, `Missing voice ${voice.id}`);
  }
});

test('buildOllamaPersonaGeneratorMessages includes spoken-style example, anti-assistant bans, and all voices/colors', () => {
  const messages = buildOllamaPersonaGeneratorMessages('sarcastic late-night arcade buddy');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /sarcastic late-night arcade buddy/);

  const sys = messages[0].content;
  assert.match(sys, /Example natural spoken-style JSON output/i);
  assert.match(sys, /How can I help/i);
  assert.match(sys, /PG-13/i);
  for (const voice of GEMINI_LIVE_VOICES) {
    assert.equal(sys.includes(voice.id), true, `Missing voice ${voice.id} in Ollama prompt`);
  }
  for (const color of AVATAR_COLOR_OPTIONS) {
    assert.equal(sys.includes(color.hex), true, `Missing color ${color.hex} in Ollama prompt`);
  }
});

test('parseGeneratedPersonaPayload validates, normalizes, and handles Qwen think tags, prose wrapping, and case-insensitive voices', () => {
  const valid = parseGeneratedPersonaPayload(
    '```json\n{"name":"Nova","avatarColor":"#8b5cf6","voiceName":"Umbriel","systemInstruction":"Role & Identity: Real friend."}\n```'
  );
  assert.equal(valid.name, 'Nova');
  assert.equal(valid.avatarColor, '#8B5CF6');
  assert.equal(valid.voiceName, 'Umbriel');
  assert.equal(valid.systemInstruction, 'Role & Identity: Real friend.');

  const qwenOutput = parseGeneratedPersonaPayload(
    '<think>Picking a chill voice for this vibe.</think>\nSure! Here is your persona:\n{"name":"\\"Milo\\"","avatarColor":"#5865f2","voiceName":"fenrir","systemInstruction":"Role & Identity: Chill arcade friend."}\nHope that fits!'
  );
  assert.equal(qwenOutput.name, 'Milo');
  assert.equal(qwenOutput.avatarColor, '#5865F2');
  assert.equal(qwenOutput.voiceName, 'Fenrir');
  assert.equal(qwenOutput.systemInstruction, 'Role & Identity: Chill arcade friend.');

  const normalized = parseGeneratedPersonaPayload(
    JSON.stringify({
      name: 'VeryLongNameThatExceedsThirtyTwoCharactersLimit',
      avatarColor: '#123456',
      voiceName: 'NotARealVoice',
      systemInstruction: 'Voice prompt text',
    })
  );
  assert.equal(normalized.name.length, 32);
  assert.equal(normalized.voiceName, 'Aoede');
  assert.equal(normalized.avatarColor, AVATAR_COLOR_OPTIONS[0].hex);

  assert.throws(() => parseGeneratedPersonaPayload(''), /empty/i);
  assert.throws(() => parseGeneratedPersonaPayload('<think>only thinking</think>'), /empty/i);
  assert.throws(() => parseGeneratedPersonaPayload('{not json'), /parse/i);
  assert.throws(() => parseGeneratedPersonaPayload('{"name":"OnlyName"}'), /missing/i);
});
