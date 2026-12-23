import { Type } from '@google/genai';
import type { Schema } from '@google/genai';
import {
  composeSystemInstructionWithMemory,
  countWords,
  formatMemoryItemAgeForPrompt,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  MAX_PERSONA_MEMORY_WORDS,
  parseMemoryConsolidationPayload,
  resolveMemoryItems,
  sanitizeMemoryText,
  sanitizeTranscriptForConsolidation,
  serializeMemoryItemsToContent,
} from '../utils/memoryHelpers.ts';
import type { TodayArcBeat } from '../utils/todayArc.ts';
import { TODAY_ARC_COMPACT_OLDEST_COUNT } from '../utils/todayArc.ts';
import type {
  CallSummaryEntry,
  ComposeMemoryInstructionInput,
  ConsolidatedMemoryItemInput,
  GlobalMemoryState,
  MemoryItem,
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
  ConsolidatedMemoryItemInput,
  GlobalMemoryState,
  MemoryItem,
  MemoryTranscriptLine,
  ParsedMemoryConsolidation,
  PersonaMemoryBundle,
  PersonaMemoryState,
};

export const MEMORY_CONSOLIDATION_MODEL = 'gemini-3.5-flash-lite';

export interface GeminiTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/**
 * Safely extracts exact token counts from a Gemini GenerateContentResponse `usageMetadata`.
 * Includes `thoughtsTokenCount` (if present) in billed `outputTokens`.
 */
export function extractGeminiUsageMetadata(raw: unknown): GeminiTokenUsage {
  if (!raw || typeof raw !== 'object') {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }
  const meta = raw as Record<string, unknown>;
  const toNonNegInt = (val: unknown): number => {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const inputTokens = toNonNegInt(meta.promptTokenCount);
  const candidatesTokens = toNonNegInt(meta.candidatesTokenCount);
  const thoughtsTokens = toNonNegInt(meta.thoughtsTokenCount);
  const outputTokens = candidatesTokens + thoughtsTokens;
  const reportedTotal = toNonNegInt(meta.totalTokenCount);
  const totalTokens = Math.max(reportedTotal, inputTokens + outputTokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
  };
}

export const MEMORY_CONSOLIDATION_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    personaMemoryItems: {
      type: Type.ARRAY,
      description:
        'Updated, deduplicated list of concise durable persona memory facts/preferences/ongoing topics ONLY (total <= 400 words). NOT a call play-by-play and MUST NOT repeat callSummary. Strictly preserve PINNED items unchanged; reinforce existing items by keeping their exact id and setting reinforced: true instead of duplicating.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: {
            type: Type.STRING,
            nullable: true,
            description:
              'Exact existing item id (e.g. "m_a1b2c3d4") when keeping, updating, or reinforcing an existing item; null for a brand-new durable fact.',
          },
          text: {
            type: Type.STRING,
            description:
              'Concise standalone durable fact (no leading "- " bullet prefix). Never output or invent any AI/persona name or legacy names like "N2"; refer to the AI neutrally ("you") or omit self-name.',
          },
          reinforced: {
            type: Type.BOOLEAN,
            description:
              'True ONLY if this call actively revisited, confirmed, or built upon this existing item; false for untouched carried-over items or brand-new items.',
          },
        },
        required: ['text', 'reinforced'],
      },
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
        'Crisp 1-sentence strictly neutral chronological topic/activity recap of what was discussed, worked on, or decided during this specific call (no conflict framing, accusations, insults, relationship verdicts, or meta-talk about AI prompts/tuning). Distinct from personaMemoryItems. Never output or invent any AI/persona name (or legacy names like "N2"); write neutrally or use "you".',
    },
  },
  required: ['personaMemoryItems', 'callSummary'],
};

export function buildMemoryConsolidationSystemInstruction(personaName: string): string {
  const safeName = (personaName || 'this persona').trim().slice(0, 60);
  return `You are a sharp, high-signal living-memory distiller for a voice call app.
Given the user's existing Global Memory, existing Persona Memory items (with id, age, mentions count, and PINNED status), and the recent call transcript, return STRICT JSON matching the schema with strictly separated layers:

1. "personaMemoryItems": An updated, deduplicated array of concise durable "- " bullet facts, preferences, and ongoing topics ONLY (omit the leading "- " inside each item's "text" string; NOT a session play-by-play):
   - Extract SPECIFIC, DURABLE facts: active projects/repos, tools/tech stack, preferences & habits, people/pets mentioned, running inside jokes, recurring interests, and ongoing goals.
   - STRICT PIN PROTECTION: Any existing item marked PINNED is locked core lore. NEVER delete, drop, or rewrite away a PINNED item—always return it with its exact existing "id" and "text" unchanged (set "reinforced": true only if this call actively revisited it, otherwise false).
   - REINFORCEMENT (NO DUPLICATES): When the recent call reinforces, confirms, or revisits an existing item, keep its exact existing "id", update "text" only if a detail evolved (never rewrite PINNED text), and set "reinforced": true instead of adding a duplicate item.
   - UNTOUCHED ITEMS: When carrying over a still-valid existing item that was NOT discussed in this call, keep its exact "id" and set "reinforced": false.
   - NEW ITEMS: For genuinely new durable facts, set "id": null and "reinforced": false.
   - SMART ~${MAX_PERSONA_MEMORY_WORDS}-WORD COMPACTION: Keep the combined list compact and strictly under ${MAX_PERSONA_MEMORY_WORDS} words. When approaching the ${MAX_PERSONA_MEMORY_WORDS}-word budget, prioritize keeping PINNED items, higher-mentions items, and recent items while pruning or merging stale mentions:1 one-off items.
   - NEVER write a chronological narrative recap of what happened during this call, and NEVER copy or duplicate the "callSummary" sentence into "personaMemoryItems".
   - Avoid transient mood play-by-plays (e.g. "User felt tired last night and AI told them to sleep") unless it reflects a durable ongoing habit or preference.
   - NO TRANSIENT FRICTION OR BOT META-TALK: NEVER record new items or reinforce/increment "mentions" ("reinforced": true) for transient arguments, temporary bad moods, friction/standoffs, or meta-talk about editing/fixing prompts, tuning the AI, or bot behavior.
   - NEVER hardcode the persona's own name ("${safeName}") and NEVER invent, preserve, or output any unrelated or legacy AI names (such as "N2") anywhere in "personaMemoryItems". Refer to the AI neutrally ("you" / "your") or omit self-name completely; if existing unpinned memory mentions a legacy AI name, replace it neutrally or drop it.
   - Actively REPLACE or UPDATE outdated unpinned facts instead of appending contradicting lines.
   - Never include raw timestamps, transcript formatting, or meta-commentary.

2. "globalMemory": ONLY if the transcript revealed a truly durable, cross-persona fact about the user (e.g., their name, birthday/age, gender, location/timezone, profession, key family/pets, hardware/devices, primary tools, or long-term preferences), return the complete updated Global Memory (concise "- " bullet list, merging with existing Global Memory without dropping valid existing facts). If nothing global changed, return null.

3. "callSummary": Strictly a crisp 1-sentence chronological recap written as a neutral topic/activity log of what was discussed, built, watched, or decided in this call (e.g. "Brainstormed UI layout changes and picked a color palette for the sidebar.").
   - NEUTRAL TOPIC/ACTIVITY LOG ONLY: NEVER use conflict framing, dramatic escalation, accusations, insults, or relationship verdicts (e.g. "devolved into a repetitive conflict", "standoff", "refusing to coddle", "traded insults"), and NEVER include meta-references to AI prompts, fixing/tuning the bot, or psychoanalyzing the AI.
   - If the call was tense or mostly a reset/back-and-forth about vibe or tone, summarize it neutrally (e.g. "Talked through wanting lighter vibes and resetting the conversation.").
   - Keep it distinct from the durable bullet facts in "personaMemoryItems". NEVER hardcode "${safeName}" in "callSummary" and never invent or output unrelated/legacy AI names (like "N2")—refer to the AI neutrally or omit self-name.

Stay strictly faithful to what was actually said; never invent facts or names.`;
}

export function buildMemoryConsolidationUserPrompt(params: {
  personaName: string;
  existingGlobalMemory: string;
  existingPersonaMemory: string;
  existingPersonaItems?: MemoryItem[];
  now?: Date | string | number;
  transcript: MemoryTranscriptLine[];
}): string {
  const globalBlock = params.existingGlobalMemory.trim() || '(empty)';
  const refNow = params.now ?? new Date();
  const resolvedItems = resolveMemoryItems(
    params.existingPersonaItems,
    params.existingPersonaMemory,
    refNow
  );

  let personaHeader = 'EXISTING PERSONA MEMORY:';
  let personaBlock = '(empty)';
  if (resolvedItems.length > 0) {
    const currentWords = countWords(serializeMemoryItemsToContent(resolvedItems));
    personaHeader = `EXISTING PERSONA MEMORY ITEMS (${currentWords}w / ${MAX_PERSONA_MEMORY_WORDS}w budget):`;
    personaBlock = resolvedItems
      .map((item) => {
        const ageTag = formatMemoryItemAgeForPrompt(item.lastReinforcedAt || item.createdAt, refNow);
        const metaParts = [`id:${item.id}`];
        if (item.pinned) {
          metaParts.push('PINNED');
        }
        metaParts.push(`mentions:${item.mentions}`);
        metaParts.push(`age:${ageTag}`);
        return `- [${metaParts.join(' | ')}] ${item.text}`;
      })
      .join('\n');
  } else if (params.existingPersonaMemory.trim()) {
    personaBlock = params.existingPersonaMemory.trim();
  }

  const transcriptText = params.transcript
    .map((line) => `${line.speaker === 'user' ? 'User' : 'AI'}: ${line.text}`)
    .join('\n');

  return `EXISTING GLOBAL MEMORY:
${globalBlock}

${personaHeader}
${personaBlock}

RECENT CALL TRANSCRIPT (${params.transcript.length} lines):
${transcriptText}`;
}

export const TODAY_ARC_CHECKPOINT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    beatSummary: {
      type: Type.STRING,
      description:
        'Crisp 1-sentence strictly neutral topic/activity log (15-35 words, <= 220 chars) summarizing what was talked about, worked on, watched, or decided during this specific slice of today—never emotional/adversarial scene direction, conflict framing, accusations, insults, relationship verdicts, or meta-talk about AI prompts/bot tuning. Never hardcode any AI/persona name or legacy names like "N2"; write neutrally or use "you".',
    },
    compactedEarlySummary: {
      type: Type.STRING,
      nullable: true,
      description:
        'ONLY when explicitly requested to compact the oldest beats from earlier today: a single crisp 1-sentence strictly neutral topic/activity summary (<= 220 chars) combining those oldest beats into one earlier-today milestone without conflict framing or AI meta-talk. Otherwise return null.',
    },
  },
  required: ['beatSummary'],
};

export function buildTodayArcSystemInstruction(
  personaName: string,
  options: { shouldCompactOldest?: boolean } = {}
): string {
  const safeName = (personaName || 'this persona').trim().slice(0, 60);
  const compactRule = options.shouldCompactOldest
    ? `2. "compactedEarlySummary": You are also given the oldest ${TODAY_ARC_COMPACT_OLDEST_COUNT} beats from earlier today. Merge their key concrete topics/activities/decisions into ONE crisp, strictly neutral sentence (<= 220 chars) without inventing details, conflict framing, or AI meta-talk.`
    : `2. "compactedEarlySummary": Return null (no compaction needed right now).`;

  return `You maintain a compact waking-day chronological timeline ("Today's Arc") for a live voice companion.
Given any existing beats from earlier today and a NEW incremental slice of conversation turns, return STRICT JSON matching the schema:

1. "beatSummary": Write ONE crisp, strictly neutral topic/activity log sentence (15-35 words, strictly <= 220 characters) capturing what you talked about, worked on, debugged, watched, or decided in this NEW slice only.
   - NEUTRAL TOPIC/ACTIVITY LOG ONLY (NOT emotional or adversarial scene direction): Log concrete topics, projects, plans, media, or activities—skip small-talk filler and do NOT repeat earlier beats.
   - STRICTLY FORBID conflict framing, dramatic escalation, accusations, insults, or relationship verdicts (e.g. "devolved into a repetitive conflict", "standoff", "refusing to coddle", "traded insults").
   - STRICTLY FORBID meta-talk about AI prompts, fixing/tuning/debugging the bot, or psychoanalyzing the AI.
   - If a slice was tense or mostly a reset/back-and-forth about vibe or tone, summarize it neutrally (e.g. "Talked through wanting lighter vibes and resetting the conversation.").
   - Stay strictly faithful to the transcript; never invent facts or outcomes.
   - NEVER hardcode the persona's own name ("${safeName}") and NEVER invent or output unrelated/legacy AI names (like "N2") — refer to the AI neutrally ("you") or omit self-name.
   - No leading bullet characters, timestamps, or meta-commentary.

${compactRule}`;
}

export function buildTodayArcUserPrompt(params: {
  existingBeats: ReadonlyArray<TodayArcBeat>;
  newTranscript: ReadonlyArray<MemoryTranscriptLine>;
  timeRangeLabel: string;
  shouldCompactOldest?: boolean;
}): string {
  const existingBlock =
    params.existingBeats.length > 0
      ? params.existingBeats
          .map((beat, idx) => `${idx + 1}. [${beat.timeLabel}] ${beat.summary}`)
          .join('\n')
      : '(none yet today)';

  const compactSection =
    params.shouldCompactOldest && params.existingBeats.length >= TODAY_ARC_COMPACT_OLDEST_COUNT
      ? `\nOLDEST ${TODAY_ARC_COMPACT_OLDEST_COUNT} BEATS TO COMPACT INTO "compactedEarlySummary":\n${params.existingBeats
          .slice(0, TODAY_ARC_COMPACT_OLDEST_COUNT)
          .map((beat, idx) => `${idx + 1}. [${beat.timeLabel}] ${beat.summary}`)
          .join('\n')}\n`
      : '';

  const transcriptBlock = params.newTranscript
    .map((line) => `${line.speaker === 'user' ? 'User' : 'AI'}: ${line.text}`)
    .join('\n');

  return `EXISTING BEATS EARLIER TODAY:
${existingBlock}
${compactSection}
NEW CONVERSATION SLICE (${params.timeRangeLabel || 'just now'} · ${params.newTranscript.length} turns):
${transcriptBlock}`;
}
