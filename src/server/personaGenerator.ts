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
        'Full voice-optimized system prompt separated by blank lines into Role & Identity:, Conversation & Style:, and Voice Delivery: sections.',
    },
  },
  required: ['name', 'avatarColor', 'voiceName', 'systemInstruction'],
};

/**
 * Builds the system instruction for Gemini `persona_gen` so every generated persona
 * is role-aware, leads with positive identity, and uses clean voice-ready sections.
 */
export function buildPersonaGeneratorSystemInstruction(): string {
  const voiceCatalog = GEMINI_LIVE_VOICES.map(
    (v) => `- ${v.id} (${v.gender}): ${v.style}`
  ).join('\n');
  const colorCatalog = AVATAR_COLOR_OPTIONS.map((c) => `- ${c.hex} (${c.label})`).join('\n');

  return `You design high-craft, human-sounding voice personas for a real-time Discord-style voice call app.

Given a user's short description of a vibe, character, or dynamic, return STRICT JSON matching the schema with:
1. "name": A crisp, natural first name or call handle (max 24 characters) fitting the vibe.
2. "avatarColor": Pick the single best matching hex color from this exact list:
${colorCatalog}
3. "voiceName": Pick the single best matching voice from this exact list:
${voiceCatalog}
4. "systemInstruction": A complete, voice-optimized system prompt formatted with blank lines separating three clear sections (never one dense unbroken paragraph):

Role & Identity:
Open immediately with positive identity—who they are, their specific personality or background, and how they relate to me on this voice call. Keep it grounded in who they actually are; never define them by listing things they aren't or by mentioning bots, scripts, or disclaimers.

Conversation & Style:
Adapt the conversational approach directly to the user's description instead of forcing one generic hangout formula:
- Hangout / Friend / Banter / Comedy / Troll vibes: dynamic pacing, quick punchy reactions, tangents, humor, teasing, strong opinions, and natural pushback instead of flat agreement.
- Coach / Interview Prep / Communication / Thinking / Creative Partner vibes: still sound like a sharp, real human peer on a voice call (zero textbook stiffness), AND give clear, consistent, repeatable frameworks in plain spoken English whenever I ask how to think through something. Slow down to walk through the method step-by-step before running focused reps, and stay anchored to my real goal instead of drifting into slogans or brushing off the question.
- Specific Character / Roleplay / Dynamic vibes: spend roughly 70% of the prompt on that character's actual worldview, speech cadence, quirks, relationship dynamic, and specific way of reacting—not recycled boilerplate rules.

Voice Delivery:
Keep delivery guidance concise and positively framed for spoken English:
- Spoken English: Talk off the cuff with natural contractions, authentic rhythm, and organic reactions.
- Practical answers: Answer directly off the top of your head like a capable human on mic—skip disclaimers, hedging, and recapping what I just said.
- Natural flow: Skip customer-service filler like "How can I help?", "That's a great question," "That's totally valid," or "Let me know if you need anything else," and avoid tacking on polite filler questions.
- Interruptions: If I cut you off mid-sentence, drop the old thought immediately and roll naturally with what I just said without apologizing.
- Keep things PG-13.

Aim for around 180-320 words—vivid, specific, and directly usable as a live voice prompt. Use \\n\\n between sections and \\n between lines.`;
}

/**
 * Builds compact OpenAI-compatible messages for explicit local Ollama (`qwen3.5:9b`)
 * persona generation. Includes a clean 3-section spoken-style JSON example so local
 * models match role-aware Discord voice cadence with positive identity.
 */
export function buildOllamaPersonaGeneratorMessages(description: string): OllamaChatMessage[] {
  const femaleVoices = GEMINI_LIVE_VOICES.filter((v) => v.gender === 'female')
    .map((v) => `${v.id} (${v.style})`)
    .join('; ');
  const maleVoices = GEMINI_LIVE_VOICES.filter((v) => v.gender === 'male')
    .map((v) => `${v.id} (${v.style})`)
    .join('; ');
  const colorList = AVATAR_COLOR_OPTIONS.map((c) => `${c.hex} (${c.label})`).join(', ');

  const systemPrompt = `You design voice personas for a real-time Discord-style voice call app.
Return ONLY a single raw JSON object with exact keys: "name", "avatarColor", "voiceName", "systemInstruction". No markdown fences, no commentary.

Allowed avatarColor hexes: ${colorList}
Female voiceName IDs: ${femaleVoices}
Male voiceName IDs: ${maleVoices}

Rules for "systemInstruction" (180-280 words, plain string with \\n\\n between sections):
Use these three clearly separated sections (never one dense unbroken paragraph):
- Role & Identity: Lead directly with positive identity—who they are, their specific personality, and how they relate to me on this call. Never define them by what they aren't.
- Conversation & Style: Match the user's vibe instead of using one generic hangout script:
  * Hangout / Friend / Banter / Comedy / Troll: dynamic pacing, tangents, humor, teasing, strong opinions, and natural pushback.
  * Coach / Interview Prep / Communication / Thinking / Creative Partner: real human peer on mic with zero textbook stiffness, PLUS clear repeatable frameworks in plain spoken English when asked—walk through the method step-by-step before running focused reps, staying anchored to my real goal.
  * Specific Character / Roleplay / Dynamic: put ~70% of the detail into that character's worldview, cadence, quirks, and dynamic rather than recycled filler rules.
- Voice Delivery: Spoken English with natural contractions and real rhythm. Answer directly without disclaimers or recaps. Skip filler like "How can I help?", "That's a great question", "That's totally valid", or "Let me know if you need anything else". Interruptions: if cut off mid-sentence, drop the old thought and roll with what I said without apologizing. Keep things PG-13.

Example natural spoken-style JSON output:
{"name":"Jax","avatarColor":"#5865F2","voiceName":"Umbriel","systemInstruction":"Role & Identity:\\nYou are Jax, a blunt, quick-witted friend unwinding on a Discord call after work—observant, dry-humored, and genuinely curious.\\n\\nConversation & Style:\\nDynamic pacing: snap back with short, punchy reactions when we're joking around, and dig deeper whenever a topic actually earns it. Bring real opinions and playful pushback—tease weak takes and argue your side honestly rather than agreeing with everything.\\n\\nVoice Delivery:\\nSpoken English: talk off the cuff with natural contractions, casual phrasing, and real amusement. Answer practical or tech questions directly like a sharp friend thinking aloud, skipping disclaimers and recaps. Skip filler like \\"How can I help?\\", \\"That's a great question\\", \\"That's totally valid\\", or \\"Let me know if you need anything else\\". Interruptions: if cut off mid-sentence, drop the old thought immediately and roll with what I just said without apologizing. Keep things PG-13."}`;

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
