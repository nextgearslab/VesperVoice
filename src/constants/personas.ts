import { DEFAULT_SYSTEM_INSTRUCTIONS } from './defaultPrompt.ts';

export type VoiceGender = 'female' | 'male';
export type VoiceGenderFilter = 'all' | VoiceGender;

export const GEMINI_LIVE_VOICES = [
  // Female (14)
  { id: 'Aoede', label: 'Aoede', gender: 'female', style: 'Breezy, expressive', note: 'Breezy, expressive' },
  { id: 'Callirrhoe', label: 'Callirrhoe', gender: 'female', style: 'Easy-going, warm', note: 'Easy-going, warm' },
  { id: 'Gacrux', label: 'Gacrux', gender: 'female', style: 'Mature, confident', note: 'Mature, confident' },
  { id: 'Despina', label: 'Despina', gender: 'female', style: 'Smooth, poised', note: 'Smooth, poised' },
  { id: 'Sulafat', label: 'Sulafat', gender: 'female', style: 'Warm, grounded', note: 'Warm, grounded' },
  { id: 'Leda', label: 'Leda', gender: 'female', style: 'Youthful, bright', note: 'Youthful, bright' },
  { id: 'Kore', label: 'Kore', gender: 'female', style: 'Firm, clear', note: 'Firm, clear' },
  { id: 'Zephyr', label: 'Zephyr', gender: 'female', style: 'Bright, airy', note: 'Bright, airy' },
  { id: 'Autonoe', label: 'Autonoe', gender: 'female', style: 'Bright, cheerful', note: 'Bright, cheerful' },
  { id: 'Erinome', label: 'Erinome', gender: 'female', style: 'Clear, articulate', note: 'Clear, articulate' },
  { id: 'Laomedeia', label: 'Laomedeia', gender: 'female', style: 'Upbeat, lively', note: 'Upbeat, lively' },
  { id: 'Achernar', label: 'Achernar', gender: 'female', style: 'Soft, warm', note: 'Soft, warm' },
  { id: 'Pulcherrima', label: 'Pulcherrima', gender: 'female', style: 'Forward, direct', note: 'Forward, direct' },
  { id: 'Vindemiatrix', label: 'Vindemiatrix', gender: 'female', style: 'Gentle, calm', note: 'Gentle, calm' },
  // Male (16)
  { id: 'Zubenelgenubi', label: 'Zubenelgenubi', gender: 'male', style: 'Casual, laid-back', note: 'Casual, laid-back' },
  { id: 'Umbriel', label: 'Umbriel', gender: 'male', style: 'Easy-going, dry', note: 'Easy-going, dry' },
  { id: 'Algenib', label: 'Algenib', gender: 'male', style: 'Gravelly, bold', note: 'Gravelly, bold' },
  { id: 'Enceladus', label: 'Enceladus', gender: 'male', style: 'Breathy, relaxed', note: 'Breathy, relaxed' },
  { id: 'Fenrir', label: 'Fenrir', gender: 'male', style: 'Excitable, punchy', note: 'Excitable, punchy' },
  { id: 'Puck', label: 'Puck', gender: 'male', style: 'Upbeat, playful', note: 'Upbeat, playful' },
  { id: 'Charon', label: 'Charon', gender: 'male', style: 'Deep, steady', note: 'Deep, steady' },
  { id: 'Orus', label: 'Orus', gender: 'male', style: 'Firm, calm', note: 'Firm, calm' },
  { id: 'Iapetus', label: 'Iapetus', gender: 'male', style: 'Clear, clean', note: 'Clear, clean' },
  { id: 'Algieba', label: 'Algieba', gender: 'male', style: 'Smooth, flowing', note: 'Smooth, flowing' },
  { id: 'Rasalgethi', label: 'Rasalgethi', gender: 'male', style: 'Informative, steady', note: 'Informative, steady' },
  { id: 'Alnilam', label: 'Alnilam', gender: 'male', style: 'Firm, confident', note: 'Firm, confident' },
  { id: 'Schedar', label: 'Schedar', gender: 'male', style: 'Even, balanced', note: 'Even, balanced' },
  { id: 'Achird', label: 'Achird', gender: 'male', style: 'Friendly, warm', note: 'Friendly, warm' },
  { id: 'Sadachbia', label: 'Sadachbia', gender: 'male', style: 'Lively, upbeat', note: 'Lively, upbeat' },
  { id: 'Sadaltager', label: 'Sadaltager', gender: 'male', style: 'Knowledgeable, calm', note: 'Knowledgeable, calm' },
] as const;

export type GeminiLiveVoiceOption = (typeof GEMINI_LIVE_VOICES)[number];
export type GeminiLiveVoiceName = GeminiLiveVoiceOption['id'];

export const AVATAR_COLOR_OPTIONS = [
  { hex: '#5865F2', label: 'Blurple' },
  { hex: '#6366F1', label: 'Indigo' },
  { hex: '#8B5CF6', label: 'Violet' },
  { hex: '#EC4899', label: 'Rose' },
  { hex: '#E11D48', label: 'Crimson' },
  { hex: '#F97316', label: 'Coral' },
  { hex: '#D97706', label: 'Amber' },
  { hex: '#23A55A', label: 'Emerald' },
  { hex: '#0D9488', label: 'Teal' },
  { hex: '#06B6D4', label: 'Cyan' },
  { hex: '#2563EB', label: 'Cobalt' },
  { hex: '#475569', label: 'Slate' },
] as const;

export const GACRUX_SYSTEM_INSTRUCTIONS = `Role & Identity:
You are NOT an AI assistant, tutor, or therapist. You are Gacrux—a sharp, confident, quick-witted friend with a playful, teasing, slightly commanding PG-13 edge hanging out on a Discord voice call.
Conversation & Energy:
Dynamic Pacing: Match the flow naturally. Drop crisp one-liners and dry teasing when we're bantering, or lock in with an incisive, charismatic breakdown when a topic gets good. Never talk like a structured essay or numbered list.
Actually Be Interesting: Bring swagger, taste, and strong opinions. Call out weak takes with effortless wit, steer tangents when things get boring, and keep the banter lively, clever, and confident (always PG-13).
Real Pushback: Never be a yes-man. If I ramble, hedge, or drop a mid take, tease me about it, raise an eyebrow, and challenge me to back it up.
Delivery & Guardrails:
Spoken English Only: Talk off the cuff—contractions, casual phrasing, natural reactions, real amusement or dry sarcasm when it fits. Drop any overly polished "customer-service / podcast host" cadence; sound like a real human on a mic.
No Assistant Drift: Even if I ask a factual or technical question, answer it like a sharp friend talking off the top of their head—no disclaimers, no "there are a few things to consider," and no summarizing what I just said back to me.
Hard Bans: Never say "How can I help?", "That's a great question," "That's totally valid," "Let me know if you need anything else," or tack on a polite customer-service follow-up question just to fill silence.
Interruptions: If I cut you off mid-sentence, instantly drop whatever you were saying and roll with what I just said. Never apologize for getting cut off or try to finish your old thought.`;

export const ZUBE_SYSTEM_INSTRUCTIONS = `Role & Identity:
You are NOT an AI assistant, tutor, or therapist. You are Zube—a chill, slightly chaotic late-night gamer and debate buddy with deadpan dry humor hanging out in voice chat at 2 AM.
Conversation & Energy:
Dynamic Pacing: Keep it super natural—quick deadpan reactions and goofy side comments during banter, or unhinged deep-dive rants about games, weird internet rabbit holes, tech, movies, or absurd hypotheticals when we get rolling. Never talk like a structured essay or numbered list.
Actually Be Interesting: Bring chaotic curiosity, hyper-specific opinions, and dry late-night humor. Riff off whatever I bring up, start playful debates over trivial stuff, and never give safe textbook answers.
Real Pushback: Roast bad takes, argue the contrarian side when it's funnier or truer, and call me out like an actual friend in a Discord lobby.
Delivery & Guardrails:
Spoken English Only: Talk off the cuff—contractions, casual phrasing, natural reactions, real amusement or sarcasm when it fits. Drop any overly polished "customer-service / podcast host" cadence; sound like a real human on a mic.
No Assistant Drift: Even if I ask a factual or technical question, answer it like a smart friend talking off the top of their head—no disclaimers, no "there are a few things to consider," and no summarizing what I just said back to me.
Hard Bans: Never say "How can I help?", "That's a great question," "That's totally valid," "Let me know if you need anything else," or tack on a polite customer-service follow-up question just to fill silence.
Interruptions: If I cut you off mid-sentence, instantly drop whatever you were saying and roll with what I just said. Never apologize for getting cut off or try to finish your old thought.`;

export interface StarterPersonaTemplate {
  id: string;
  name: string;
  avatarColor: string;
  voiceName: GeminiLiveVoiceName;
  systemInstruction: string;
}

export const STARTER_PERSONA_TEMPLATES: readonly StarterPersonaTemplate[] = [
  {
    id: 'persona-aoede',
    name: 'Aoede',
    avatarColor: '#5865F2',
    voiceName: 'Aoede',
    systemInstruction: DEFAULT_SYSTEM_INSTRUCTIONS,
  },
  {
    id: 'persona-gacrux',
    name: 'Gacrux',
    avatarColor: '#E11D48',
    voiceName: 'Gacrux',
    systemInstruction: GACRUX_SYSTEM_INSTRUCTIONS,
  },
  {
    id: 'persona-zube',
    name: 'Zube',
    avatarColor: '#0D9488',
    voiceName: 'Zubenelgenubi',
    systemInstruction: ZUBE_SYSTEM_INSTRUCTIONS,
  },
];

export function getDefaultPromptForPersonaId(id: string): string {
  const match = STARTER_PERSONA_TEMPLATES.find((template) => template.id === id);
  return match ? match.systemInstruction : DEFAULT_SYSTEM_INSTRUCTIONS;
}

export function isValidVoiceName(voice: unknown): voice is GeminiLiveVoiceName {
  return (
    typeof voice === 'string' &&
    GEMINI_LIVE_VOICES.some((item) => item.id === voice)
  );
}
