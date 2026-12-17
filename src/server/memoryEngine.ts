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
        'Updated, deduplicated, concise memory notes specific to this persona and user (max ~400 words). Replace outdated facts instead of keeping contradictions.',
    },
    globalMemory: {
      type: Type.STRING,
      nullable: true,
      description:
        'Optional updated global memory containing ONLY durable cross-persona facts about the user (name, job, timezone, long-term preferences). Return null if nothing global changed.',
    },
    callSummary: {
      type: Type.STRING,
      description:
        'Crisp 1-2 sentence summary of what was discussed or decided during this call.',
    },
  },
  required: ['personaMemory', 'callSummary'],
};

export function buildMemoryConsolidationSystemInstruction(personaName: string): string {
  const safeName = (personaName || 'this persona').trim().slice(0, 60);
  return `You are a concise, accurate living-memory distiller for a voice call app.
Given the user's existing Global Memory, existing Persona Memory for "${safeName}", and the recent call transcript, return STRICT JSON matching the schema with:
1. "personaMemory": An updated, deduplicated, concise plain-text bullet list of durable memories specific to "${safeName}" and the user (shared jokes, ongoing projects, preferences, context, recent updates).
   - Actively REPLACE or UPDATE outdated facts instead of appending contradicting lines.
   - Keep it compact and high-signal (strictly under ${MAX_PERSONA_MEMORY_WORDS} words).
   - Never include raw timestamps, transcript formatting, or meta-commentary.
2. "globalMemory": ONLY if the transcript revealed a truly durable, cross-persona fact about the user (e.g., their name, city/timezone, profession, key family/pets, hardware, or long-term preferences), return the complete updated Global Memory (concise bullet list, merging with existing Global Memory without dropping valid existing facts). If nothing global changed, return null.
3. "callSummary": A crisp, natural 1-2 sentence recap of what happened in this call.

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
