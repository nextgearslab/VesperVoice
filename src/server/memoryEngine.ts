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
        'Updated, deduplicated, specific bullet-point memory notes (max ~400 words) capturing concrete durable facts: projects, tools/tech, preferences, people, running inside jokes, and current goals. Never hardcode the persona name; refer to the persona as "you" or omit the name. Replace outdated facts instead of keeping contradictions.',
    },
    globalMemory: {
      type: Type.STRING,
      nullable: true,
      description:
        'Optional updated global memory containing ONLY durable cross-persona facts about the user (name, job, timezone, hardware/tools, long-term preferences, key people/pets). Return null if nothing global changed.',
    },
    callSummary: {
      type: Type.STRING,
      description:
        'Crisp 1-2 sentence concrete recap of specific topics discussed, decisions made, or next steps during this call. Never hardcode the persona name; refer to the persona as "you" or write neutrally.',
    },
  },
  required: ['personaMemory', 'callSummary'],
};

export function buildMemoryConsolidationSystemInstruction(personaName: string): string {
  const safeName = (personaName || 'this persona').trim().slice(0, 60);
  return `You are a sharp, high-signal living-memory distiller for a voice call app.
Given the user's existing Global Memory, existing Persona Memory (currently labeled "${safeName}"), and the recent call transcript, return STRICT JSON matching the schema with:
1. "personaMemory": An updated, deduplicated plain-text bullet list of SPECIFIC, DURABLE facts and shared context from conversations with the user:
   - Prioritize concrete details: active projects/repos, tools/tech stack, preferences & habits, people/pets mentioned, running inside jokes, current goals, decisions, and open next steps.
   - Avoid vague, generic single-line mood summaries (e.g. "User seemed stressed") whenever concrete topics, projects, preferences, or events were mentioned.
   - NEVER hardcode the persona's own name ("${safeName}") anywhere in "personaMemory". Refer to the persona in second person ("you" / "your") or omit the persona name completely so renaming the persona later stays consistent.
   - Actively REPLACE or UPDATE outdated facts instead of appending contradicting lines, while preserving still-valid existing bullets.
   - Keep it compact and high-signal (strictly under ${MAX_PERSONA_MEMORY_WORDS} words).
   - Never include raw timestamps, transcript formatting, or meta-commentary.
2. "globalMemory": ONLY if the transcript revealed a truly durable, cross-persona fact about the user (e.g., their name, city/timezone, profession, key family/pets, hardware/devices, primary tools, or long-term preferences), return the complete updated Global Memory (concise bullet list, merging with existing Global Memory without dropping valid existing facts). If nothing global changed, return null.
3. "callSummary": A crisp, concrete 1-2 sentence recap of what was actually discussed, built, decided, or planned in this call. NEVER hardcode "${safeName}" in "callSummary"—use "you" or write neutrally.

Stay strictly faithful to what was actually said; never invent facts.`;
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
    .map((line) => `${line.speaker === 'user' ? 'User' : params.personaName}: ${line.text}`)
    .join('\n');

  return `EXISTING GLOBAL MEMORY:
${globalBlock}

EXISTING PERSONA MEMORY (${params.personaName}):
${personaBlock}

RECENT CALL TRANSCRIPT (${params.transcript.length} lines):
${transcriptText}`;
}
