import { Type } from '@google/genai';
import type { Schema } from '@google/genai';
import {
  composeSystemInstructionWithMemory,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  MAX_PERSONA_MEMORY_WORDS,
  parseMemoryConsolidationPayload,
  sanitizeMemoryText,
  sanitizeTranscriptForConsolidation,
} from '../utils/memoryHelpers.ts';
import type {
  CallSummaryEntry,
  ComposeMemoryInstructionInput,
  GlobalMemoryState,
  MemoryTranscriptLine,
  ParsedMemoryConsolidation,
  PersonaMemoryBundle,
  PersonaMemoryState,
} from '../utils/memoryHelpers.ts';

export {
  composeSystemInstructionWithMemory,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  MAX_PERSONA_MEMORY_WORDS,
  parseMemoryConsolidationPayload,
  sanitizeMemoryText,
  sanitizeTranscriptForConsolidation,
};
export type {
  CallSummaryEntry,
  ComposeMemoryInstructionInput,
  GlobalMemoryState,
  MemoryTranscriptLine,
  ParsedMemoryConsolidation,
  PersonaMemoryBundle,
  PersonaMemoryState,
};

export const MEMORY_CONSOLIDATION_MODEL = 'gemini-3.5-flash-lite';

export const MEMORY_CONSOLIDATION_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    personaMemory: {
      type: Type.STRING,
      description:
        'Updated, deduplicated list of concise durable "- " bullet facts/preferences/ongoing topics only (max ~400 words). NOT a call play-by-play and MUST NOT repeat callSummary. Never output or invent any AI/persona name (or legacy names like "N2"); refer to the AI neutrally ("you") or omit self-name. Replace outdated facts instead of keeping contradictions.',
    },
    globalMemory: {
      type: Type.STRING,
      nullable: true,
      description:
        'Optional updated global memory as concise "- " bullets containing ONLY durable cross-persona facts about the user (name, job, timezone, location, hardware/tools, long-term preferences, key people/pets). Return null if nothing global changed.',
    },
    callSummary: {
      type: Type.STRING,
      description:
        'Crisp 1-sentence chronological recap of what happened, was discussed, or was decided during this specific call. Distinct from personaMemory bullets. Never output or invent any AI/persona name (or legacy names like "N2"); write neutrally or use "you".',
    },
  },
  required: ['personaMemory', 'callSummary'],
};

export function buildMemoryConsolidationSystemInstruction(personaName: string): string {
  const safeName = (personaName || 'this persona').trim().slice(0, 60);
  return `You are a sharp, high-signal living-memory distiller for a voice call app.
Given the user's existing Global Memory, existing Persona Memory, and the recent call transcript, return STRICT JSON matching the schema with strictly separated layers:

1. "personaMemory": An updated, deduplicated list of concise durable "- " bullet facts, preferences, and ongoing topics ONLY (NOT a session play-by-play):
   - Extract SPECIFIC, DURABLE facts: active projects/repos, tools/tech stack, preferences & habits, people/pets mentioned, running inside jokes, recurring interests, and ongoing goals.
   - Format every item as a short standalone "- " bullet line (one durable fact per line).
   - NEVER write a chronological narrative recap of what happened during this call, and NEVER copy or duplicate the "callSummary" sentence into "personaMemory".
   - Avoid transient mood play-by-plays (e.g. "User felt tired last night and AI told them to sleep") unless it reflects a durable ongoing habit or preference.
   - NEVER hardcode the persona's own name ("${safeName}") and NEVER invent, preserve, or output any unrelated or legacy AI names (such as "N2") anywhere in "personaMemory". Refer to the AI neutrally ("you" / "your") or omit self-name completely; if existing memory mentions a legacy AI name, replace it neutrally or drop it.
   - Actively REPLACE or UPDATE outdated facts instead of appending contradicting lines, while preserving still-valid existing bullets.
   - Keep it compact and high-signal (strictly under ${MAX_PERSONA_MEMORY_WORDS} words).
   - Never include raw timestamps, transcript formatting, or meta-commentary.

2. "globalMemory": ONLY if the transcript revealed a truly durable, cross-persona fact about the user (e.g., their name, birthday/age, gender, location/timezone, profession, key family/pets, hardware/devices, primary tools, or long-term preferences), return the complete updated Global Memory (concise "- " bullet list, merging with existing Global Memory without dropping valid existing facts). If nothing global changed, return null.

3. "callSummary": Strictly a crisp 1-sentence chronological recap of what happened, was discussed, built, or decided in this call (e.g. "Brainstormed UI layout changes and picked a color palette for the sidebar."). Keep it distinct from the durable bullet facts in "personaMemory". NEVER hardcode "${safeName}" in "callSummary" and never invent or output unrelated/legacy AI names (like "N2")—refer to the AI neutrally or omit self-name.

Stay strictly faithful to what was actually said; never invent facts or names.`;
}

export function buildMemoryConsolidationUserPrompt(params: {
  personaName: string;
  existingGlobalMemory: string;
  existingPersonaMemory: string;
  transcript: MemoryTranscriptLine[];
}): string {
  const globalBlock = params.existingGlobalMemory.trim() || '(empty)';
  const personaBlock = params.existingPersonaMemory.trim() || '(empty)';
  const transcriptText = params.transcript
    .map((line) => `${line.speaker === 'user' ? 'User' : 'AI'}: ${line.text}`)
    .join('\n');

  return `EXISTING GLOBAL MEMORY:
${globalBlock}

EXISTING PERSONA MEMORY:
${personaBlock}

RECENT CALL TRANSCRIPT (${params.transcript.length} lines):
${transcriptText}`;
}
