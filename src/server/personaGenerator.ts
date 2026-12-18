import { Type } from '@google/genai';
import type { Schema } from '@google/genai';
import {
  AVATAR_COLOR_OPTIONS,
  GEMINI_LIVE_VOICES,
  isValidVoiceName,
} from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';

export const PERSONA_GENERATOR_MODEL = 'gemini-3.5-flash-lite';
export const MAX_PERSONA_DESCRIPTION_LENGTH = 600;

export interface GeneratedPersonaResult {
  name: string;
  avatarColor: string;
  voiceName: GeminiLiveVoiceName;
  systemInstruction: string;
}

const VALID_AVATAR_HEXES = AVATAR_COLOR_OPTIONS.map((c) => c.hex);
const VALID_VOICE_IDS = GEMINI_LIVE_VOICES.map((v) => v.id);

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
 * Builds the system instruction for gemini-3.5-flash-lite so every generated persona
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
 * Validates and normalizes JSON returned by gemini-3.5-flash-lite into a safe
 * GeneratedPersonaResult with strict voice/color allowlisting.
 */
export function parseGeneratedPersonaPayload(rawText: string): GeneratedPersonaResult {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('Model returned an empty response.');
  }

  // Strip optional markdown code fences if present
  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error('Could not parse generated persona JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Generated persona payload must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
  const rawInstruction =
    typeof obj.systemInstruction === 'string' ? obj.systemInstruction.trim() : '';

  if (!rawName || !rawInstruction) {
    throw new Error('Generated persona is missing a name or system prompt.');
  }

  const normalizedName = rawName.slice(0, 32);

  const rawVoice = typeof obj.voiceName === 'string' ? obj.voiceName.trim() : '';
  const voiceName: GeminiLiveVoiceName = isValidVoiceName(rawVoice) ? rawVoice : 'Aoede';

  const rawColor = typeof obj.avatarColor === 'string' ? obj.avatarColor.trim().toLowerCase() : '';
  const matchedColor = AVATAR_COLOR_OPTIONS.find((c) => c.hex.toLowerCase() === rawColor);
  const avatarColor = matchedColor ? matchedColor.hex : AVATAR_COLOR_OPTIONS[0].hex;

  return {
    name: normalizedName,
    avatarColor,
    voiceName,
    systemInstruction: rawInstruction,
  };
}
