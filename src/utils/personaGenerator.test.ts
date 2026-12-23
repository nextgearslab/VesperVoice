import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt';
import {
  AVATAR_COLOR_OPTIONS,
  GACRUX_SYSTEM_INSTRUCTIONS,
  GEMINI_LIVE_VOICES,
  isValidVoiceName,
  STARTER_PERSONA_TEMPLATES,
  ZUBE_SYSTEM_INSTRUCTIONS,
} from '../constants/personas';
import { PERSONA_LIBRARY_TEMPLATES } from '../constants/personaTemplates';
import {
  buildOllamaPersonaGeneratorMessages,
  buildPersonaGeneratorSystemInstruction,
  parseGeneratedPersonaPayload,
  PERSONA_GENERATOR_MODEL,
} from '../server/personaGenerator';

const NEGATIVE_PRIMING_RE =
  /\bnot an ai\b|\bnever an ai\b|\btherapist\b|\btutor\b|\bassistant drift\b|\bhelp-desk\b|\bclinical\b|\bai assistant\b/i;
const STANDALONE_AI_RE = /\bAI\b/;

function assertCleanThreeSectionPrompt(prompt: string, label: string): void {
  assert.ok(prompt.startsWith('Role & Identity:\n'), `${label} must start with Role & Identity:`);
  assert.ok(
    prompt.includes('\n\nConversation & Style:\n'),
    `${label} must include blank-line-separated Conversation & Style:`
  );
  assert.ok(
    prompt.includes('\n\nVoice Delivery:\n'),
    `${label} must include blank-line-separated Voice Delivery:`
  );
  assert.doesNotMatch(prompt, NEGATIVE_PRIMING_RE, `${label} contains negative-priming phrasing`);
  assert.doesNotMatch(prompt, STANDALONE_AI_RE, `${label} contains standalone AI token`);
}

test('default, starter, and library persona prompts use positive identity, clean 3-section formatting, and zero negative priming', () => {
  assertCleanThreeSectionPrompt(DEFAULT_SYSTEM_INSTRUCTIONS, 'DEFAULT_SYSTEM_INSTRUCTIONS');
  assertCleanThreeSectionPrompt(GACRUX_SYSTEM_INSTRUCTIONS, 'GACRUX_SYSTEM_INSTRUCTIONS');
  assertCleanThreeSectionPrompt(ZUBE_SYSTEM_INSTRUCTIONS, 'ZUBE_SYSTEM_INSTRUCTIONS');

  for (const prompt of [
    DEFAULT_SYSTEM_INSTRUCTIONS,
    GACRUX_SYSTEM_INSTRUCTIONS,
    ZUBE_SYSTEM_INSTRUCTIONS,
  ]) {
    assert.match(prompt, /Direct answers:/i);
    assert.match(prompt, /Spoken English:/i);
    assert.match(prompt, /Interruptions:/i);
    assert.match(prompt, /How can I help/i);
    assert.doesNotMatch(prompt, /PG-13/i);
  }

  for (const starter of STARTER_PERSONA_TEMPLATES) {
    assertCleanThreeSectionPrompt(starter.systemInstruction, `starter:${starter.id}`);
  }
});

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
    assertCleanThreeSectionPrompt(tpl.systemInstruction, `template:${tpl.id}`);
    assert.match(tpl.systemInstruction, /Spoken English:/i);
    assert.match(tpl.systemInstruction, /Direct answers:/i);
    assert.match(tpl.systemInstruction, /Interruptions:/i);
    assert.match(tpl.systemInstruction, /How can I help/i);
    assert.doesNotMatch(tpl.tagline, /PG-13/i);
    assert.doesNotMatch(tpl.systemInstruction, /PG-13/i);
  }

  // Tech & PC Co-Pilot demonstrates role-aware step-by-step guidance
  const techTemplate = PERSONA_LIBRARY_TEMPLATES.find((t) => t.id === 'tpl-tech-pc-copilot');
  assert.ok(techTemplate);
  assert.match(techTemplate.systemInstruction, /step-by-step/i);
});

test('persona generator defaults to gemini-3.8-flash with role-aware, positive-identity voice guidance and full voice list', () => {
  assert.equal(PERSONA_GENERATOR_MODEL, 'gemini-3.8-flash');
  const prompt = buildPersonaGeneratorSystemInstruction();
  assert.doesNotMatch(prompt, NEGATIVE_PRIMING_RE);
  assert.doesNotMatch(prompt, STANDALONE_AI_RE);
  assert.match(prompt, /Role & Identity:/);
  assert.match(prompt, /Conversation & Style:/);
  assert.match(prompt, /Voice Delivery:/);
  assert.match(prompt, /positive identity/i);
  assert.match(prompt, /Hangout \/ Friend \/ Banter \/ Comedy \/ Troll/i);
  assert.match(prompt, /Coach \/ Interview Prep \/ Communication \/ Thinking \/ Creative Partner/i);
  assert.match(prompt, /repeatable frameworks/i);
  assert.match(prompt, /step-by-step/i);
  assert.match(prompt, /focused reps/i);
  assert.match(prompt, /70%/);
  assert.match(prompt, /Spoken English/i);
  assert.match(prompt, /dynamic pacing/i);
  assert.match(prompt, /natural pushback/i);
  assert.match(prompt, /Interruptions:/i);
  assert.match(prompt, /How can I help/i);
  assert.doesNotMatch(prompt, /PG-13/i);

  for (const voice of GEMINI_LIVE_VOICES) {
    assert.equal(prompt.includes(voice.id), true, `Missing voice ${voice.id}`);
  }
  for (const color of AVATAR_COLOR_OPTIONS) {
    assert.equal(prompt.includes(color.hex), true, `Missing color ${color.hex}`);
  }
});

test('buildOllamaPersonaGeneratorMessages includes role-aware rules, clean JSON example, zero negative priming, and all voices/colors', () => {
  const messages = buildOllamaPersonaGeneratorMessages('sarcastic late-night arcade buddy');
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /sarcastic late-night arcade buddy/);

  const sys = messages[0].content;
  assert.doesNotMatch(sys, NEGATIVE_PRIMING_RE);
  assert.doesNotMatch(sys, STANDALONE_AI_RE);
  assert.match(sys, /positive identity/i);
  assert.match(sys, /Role & Identity:/);
  assert.match(sys, /Conversation & Style:/);
  assert.match(sys, /Voice Delivery:/);
  assert.match(sys, /Coach \/ Interview Prep \/ Communication \/ Thinking \/ Creative Partner/i);
  assert.match(sys, /70%/);
  assert.match(sys, /Example natural spoken-style JSON output/i);
  assert.match(sys, /How can I help/i);
  assert.doesNotMatch(sys, /PG-13/i);

  // Embedded example JSON must parse cleanly with real section line breaks and zero negative priming
  const exampleMarker = 'Example natural spoken-style JSON output:\n';
  const exampleIdx = sys.indexOf(exampleMarker);
  assert.ok(exampleIdx !== -1, 'Missing Ollama JSON example');
  const parsedExample = parseGeneratedPersonaPayload(sys.slice(exampleIdx + exampleMarker.length));
  assert.equal(parsedExample.name, 'Jax');
  assert.equal(parsedExample.voiceName, 'Umbriel');
  assertCleanThreeSectionPrompt(parsedExample.systemInstruction, 'ollama-example');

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
