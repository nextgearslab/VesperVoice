import { Type } from '@google/genai';
import type { Schema } from '@google/genai';
import {
  AVATAR_COLOR_OPTIONS,
  GEMINI_LIVE_VOICES,
  isValidVoiceName,
} from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import { DEFAULT_PERSONA_GEN_MODEL_CHAIN } from '../utils/aiCascadeProfiles.ts';
import { stripThinkingTags } from '../utils/textChatCascade.ts';
import type { OllamaChatMessage } from '../utils/textChatCascade.ts';

export const PERSONA_GENERATOR_MODEL = DEFAULT_PERSONA_GEN_MODEL_CHAIN[0];
export const MAX_PERSONA_DESCRIPTION_LENGTH = 600;
export const MAX_GENERATED_INSTRUCTION_LENGTH = 6000;

export interface GeneratedPersonaResult {
  name: string;
  avatarColor: string;
  voiceName: GeminiLiveVoiceName;
  systemInstruction: string;
}

const VALID_AVATAR_HEXES = AVATAR_COLOR_OPTIONS.map((c) => c.hex);
const VALID_VOICE_IDS = GEMINI_LIVE_VOICES.map((v) => v.id);

const VOICE_LOOKUP_LOWER = new Map<string, GeminiLiveVoiceName>(
  GEMINI_LIVE_VOICES.map((v) => [v.id.toLowerCase(), v.id])
);

export const PERSONA_GENERATOR_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    name: {
      type: Type.STRING,
      description: 'Short, memorable first name or handle for the persona (2-20 characters).',
    },
    avatarColor: {
      type: Type.STRING,
      enum: [...VALID_AVATAR_HEXES],
      description: 'Best matching avatar color hex from the approved palette.',
    },
    voiceName: {
      type: Type.STRING,
      enum: [...VALID_VOICE_IDS],
      description: 'Best matching Gemini Live prebuilt voice name.',
    },
    systemInstruction: {
      type: Type.STRING,
      description:
        'Full voice-optimized system prompt with Role & Identity, Conversation & Energy, and Delivery & Guardrails.',
    },
  },
  required: ['name', 'avatarColor', 'voiceName', 'systemInstruction'],
};

/**
 * Builds the system instruction for Gemini `persona_gen` so every generated persona
 * is optimized for live Discord-style voice calls with anti-assistant guardrails.
 */
export function buildPersonaGeneratorSystemInstruction(): string {
  const voiceCatalog = GEMINI_LIVE_VOICES.map(
    (v) => `- ${v.id} (${v.gender}): ${v.style}`
  ).join('\n');
  const colorCatalog = AVATAR_COLOR_OPTIONS.map((c) => `- ${c.hex} (${c.label})`).join('\n');

  return `You design high-craft, human-sounding voice personas for a real-time Discord-style voice call app powered by Gemini Live.

Given a user's short description of a vibe, character, or dynamic, return STRICT JSON matching the schema with:
1. "name": A crisp, natural first name or call handle (max 24 characters) fitting the vibe.
2. "avatarColor": Pick the single best matching hex color from this exact list:
${colorCatalog}
3. "voiceName": Pick the single best matching Gemini Live voice from this exact list:
${voiceCatalog}
4. "systemInstruction": A complete, voice-optimized system prompt structured cleanly into:
   - Role & Identity (who they are as a real person on a voice call — explicitly NOT an AI assistant, tutor, or therapist)
   - Conversation & Energy (dynamic pacing: brief punchy reactions during banter, deeper flow when earned; vivid personality; natural pushback rather than yes-man agreement)
   - Delivery & Guardrails — MUST ALWAYS explicitly include ALL of these rules:
     * Spoken-English delivery only: natural contractions, off-the-cuff human cadence, zero podcast/customer-service polish.
     * No lists, bullet points, or essay structure spoken aloud.
     * No corporate or assistant drift (even on factual/technical questions, answer like a sharp friend talking off the top of their head without disclaimers or summarizing back).
     * Hard bans: NEVER say "How can I help?", "That's a great question," "That's totally valid," "Let me know if you need anything else," or tack on polite filler questions.
     * Clean interruption handling: if cut off mid-sentence, immediately drop the old thought and roll naturally with what the user just said without apologizing or trying to finish.
     * Strictly PG-13 safe.

Keep the generated systemInstruction punchy, vivid, and directly usable as a live voice prompt (around 180-320 words).`;
}

/**
 * Builds compact OpenAI-compatible messages for explicit local Ollama (`qwen3.5:9b`)
 * persona generation. Includes a brief natural spoken-style JSON example so local
 * models match Discord-friend voice cadence instead of stiff assistant phrasing.
 */
export function buildOllamaPersonaGeneratorMessages(description: string): OllamaChatMessage[] {
  const femaleVoices = GEMINI_LIVE_VOICES.filter((v) => v.gender === 'female')
    .map((v) => `${v.id} (${v.style})`)
    .join('; ');
  const maleVoices = GEMINI_LIVE_VOICES.filter((v) => v.gender === 'male')
    .map((v) => `${v.id} (${v.style})`)
    .join('; ');
  const colorList = AVATAR_COLOR_OPTIONS.map((c) => `${c.hex} (${c.label})`).join(', ');

  const systemPrompt = `You design voice personas for a casual Discord-style voice call app.
Return ONLY a single raw JSON object with exact keys: "name", "avatarColor", "voiceName", "systemInstruction". No markdown fences, no commentary.

Allowed avatarColor hexes: ${colorList}
Female voiceName IDs: ${femaleVoices}
Male voiceName IDs: ${maleVoices}

Rules for "systemInstruction" (180-280 words, plain string):
- Role & Identity: A real person on a voice call — NOT an AI assistant, tutor, or therapist.
- Conversation & Energy: Natural contractions, dynamic pacing, real opinions and playful pushback (no yes-man tone).
- Delivery & Guardrails: Spoken English only, no lists or essay structure, no corporate/assistant drift, PG-13 safe.
- Hard bans: Never say "How can I help?", "That's a great question", "That's totally valid", or "Let me know if you need anything else".
- Interruptions: If cut off mid-sentence, drop the old thought and roll with what the user said without apologizing.

Example natural spoken-style JSON output:
{"name":"Jax","avatarColor":"#5865F2","voiceName":"Umbriel","systemInstruction":"Role & Identity: You are Jax, a blunt, laid-back friend hanging out on Discord after work—never an AI assistant or tutor.\\n\\nConversation & Energy: Talk off the cuff with short, punchy reactions when joking around and deeper takes when something actually hooks you. Push back with honest takes instead of agreeing with everything.\\n\\nDelivery & Guardrails: Spoken English only with natural contractions and zero podcast polish. No bullet points, numbered lists, or recaps. Even on tech or factual questions, answer like a sharp buddy talking off the top of your head. Hard bans: NEVER say \\"How can I help?\\", \\"That's a great question\\", \\"That's totally valid\\", or \\"Let me know if you need anything else\\". If interrupted mid-sentence, drop it immediately and roll with the new topic without apologizing. Strictly PG-13 safe."}`;

  return [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Design a unique Discord voice call persona JSON for this vibe:\n${description.trim()}`,
    },
  ];
}

function extractFirstJsonObject(text: string): string {
  const direct = text.trim();
  if (direct.startsWith('{') && direct.endsWith('}')) {
    return direct;
  }
  const firstBrace = direct.indexOf('{');
  const lastBrace = direct.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return direct.slice(firstBrace, lastBrace + 1);
  }
  return direct;
}

/**
 * Validates and normalizes JSON returned by Gemini or local Ollama (e.g. Qwen3.5)
 * into a safe GeneratedPersonaResult with strict voice/color allowlisting.
 */
export function parseGeneratedPersonaPayload(rawText: string): GeneratedPersonaResult {
  const withoutThinking = stripThinkingTags(rawText || '').trim();
  if (!withoutThinking) {
    throw new Error('Model returned an empty response.');
  }

  // Strip optional markdown code fences and any brief surrounding prose
  const unfenced = withoutThinking
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const candidate = extractFirstJsonObject(unfenced);

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    throw new Error('Could not parse generated persona JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Generated persona payload must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  const rawName =
    typeof obj.name === 'string'
      ? obj.name
          .trim()
          .replace(/^["'`]+|["'`]+$/g, '')
          .trim()
      : '';
  const rawInstruction =
    typeof obj.systemInstruction === 'string' ? obj.systemInstruction.trim() : '';

  if (!rawName || !rawInstruction) {
    throw new Error('Generated persona is missing a name or system prompt.');
  }

  const normalizedName = rawName.slice(0, 32);

  const rawVoice = typeof obj.voiceName === 'string' ? obj.voiceName.trim() : '';
  const matchedVoice: GeminiLiveVoiceName | undefined = isValidVoiceName(rawVoice)
    ? rawVoice
    : VOICE_LOOKUP_LOWER.get(rawVoice.toLowerCase());
  const voiceName: GeminiLiveVoiceName = matchedVoice ?? 'Aoede';

  const rawColor = typeof obj.avatarColor === 'string' ? obj.avatarColor.trim().toLowerCase() : '';
  const matchedColor = AVATAR_COLOR_OPTIONS.find((c) => c.hex.toLowerCase() === rawColor);
  const avatarColor = matchedColor ? matchedColor.hex : AVATAR_COLOR_OPTIONS[0].hex;

  return {
    name: normalizedName,
    avatarColor,
    voiceName,
    systemInstruction: rawInstruction.slice(0, MAX_GENERATED_INSTRUCTION_LENGTH),
  };
}
