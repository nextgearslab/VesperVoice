export const DEFAULT_MAX_INJECTED_SUMMARIES = 5;
export const MAX_PERSONA_MEMORY_WORDS = 400;
export const MAX_GLOBAL_MEMORY_CHARS = 2500;
export const MAX_PERSONA_MEMORY_CHARS = 3200;
export const MAX_CALL_SUMMARY_CHARS = 360;
export const MAX_CONSOLIDATION_TRANSCRIPT_LINES = 60;

export const MAX_ABOUT_YOU_FIELD_CHARS = 120;

export interface AboutYouProfile {
  name: string;
  birthdayOrAge: string;
  gender: string;
  location: string;
  syncToGlobalMemory?: boolean;
}

export interface GlobalMemoryState {
  content: string;
  profile?: AboutYouProfile;
  updatedAt: string | null;
}

export interface PersonaMemoryState {
  personaId: string;
  content: string;
  memoryEnabled: boolean;
  autoUpdate: boolean;
  useGlobalMemory: boolean;
  injectRecaps: boolean;
  updatedAt: string | null;
}

export interface CallSummaryEntry {
  id: string;
  personaId: string;
  mode: 'live' | 'duplex';
  summary: string;
  durationSeconds: number;
  messageCount: number;
  createdAt: string;
}

export interface PersonaMemoryBundle {
  memory: PersonaMemoryState;
  summaries: CallSummaryEntry[];
}

export interface MemoryTranscriptLine {
  speaker: 'user' | 'model';
  text: string;
}

export interface ComposeMemoryInstructionInput {
  baseInstruction: string;
  personaName?: string | null;
  memoryEnabled?: boolean;
  globalMemory?: string | null;
  aboutYouProfile?: AboutYouProfile | null;
  personaMemory?: string | null;
  useGlobalMemory?: boolean;
  injectRecaps?: boolean;
  recentSummaries?: Array<{
    summary: string;
    createdAt?: string | null;
  }>;
  maxSummaries?: number;
}

export interface ParsedMemoryConsolidation {
  personaMemory: string;
  globalMemory: string;
  globalMemoryUpdated: boolean;
  callSummary: string;
}

export function createEmptyAboutYouProfile(): AboutYouProfile {
  return {
    name: '',
    birthdayOrAge: '',
    gender: '',
    location: '',
    syncToGlobalMemory: false,
  };
}

function sanitizeProfileField(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ABOUT_YOU_FIELD_CHARS);
}

export function sanitizeAboutYouProfile(raw: unknown): AboutYouProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyAboutYouProfile();
  }
  const obj = raw as Record<string, unknown>;
  return {
    name: sanitizeProfileField(obj.name),
    birthdayOrAge: sanitizeProfileField(obj.birthdayOrAge),
    gender: sanitizeProfileField(obj.gender),
    location: sanitizeProfileField(obj.location),
    syncToGlobalMemory: obj.syncToGlobalMemory === true,
  };
}

export function hasAboutYouProfileContent(profile?: AboutYouProfile | null): boolean {
  if (!profile) return false;
  return Boolean(
    sanitizeProfileField(profile.name) ||
      sanitizeProfileField(profile.birthdayOrAge) ||
      sanitizeProfileField(profile.gender) ||
      sanitizeProfileField(profile.location)
  );
}

export function createDefaultPersonaMemory(personaId: string): PersonaMemoryState {
  return {
    personaId,
    content: '',
    memoryEnabled: true,
    autoUpdate: true,
    useGlobalMemory: true,
    injectRecaps: false,
    updatedAt: null,
  };
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

/**
 * Normalizes line endings, trims excessive blank lines, and enforces a character cap.
 */
export function sanitizeMemoryText(raw: unknown, maxChars = MAX_PERSONA_MEMORY_CHARS): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trimEnd();
}

/**
 * Trims memory text to at most `maxWords` words while preserving line breaks cleanly.
 */
export function trimMemoryToWordLimit(text: string, maxWords = MAX_PERSONA_MEMORY_WORDS): string {
  const normalized = sanitizeMemoryText(text, MAX_PERSONA_MEMORY_CHARS * 2);
  if (!normalized) return '';
  if (countWords(normalized) <= maxWords) {
    return normalized.slice(0, MAX_PERSONA_MEMORY_CHARS).trimEnd();
  }

  const lines = normalized.split('\n');
  const keptLines: string[] = [];
  let remaining = maxWords;

  for (const line of lines) {
    if (remaining <= 0) break;
    const trimmed = line.trim();
    if (!trimmed) {
      if (keptLines.length > 0 && keptLines[keptLines.length - 1] !== '') {
        keptLines.push('');
      }
      continue;
    }
    const words = trimmed.split(/\s+/);
    if (words.length <= remaining) {
      keptLines.push(trimmed);
      remaining -= words.length;
    } else {
      keptLines.push(`${words.slice(0, remaining).join(' ')}...`);
      remaining = 0;
    }
  }

  return sanitizeMemoryText(keptLines.join('\n'), MAX_PERSONA_MEMORY_CHARS);
}

/**
 * Strips any non-text fields and caps transcript lines to keep consolidation payloads tiny
 * and Free Tier TPM low.
 */
export function sanitizeTranscriptForConsolidation(
  rawLines: unknown,
  maxLines = MAX_CONSOLIDATION_TRANSCRIPT_LINES
): MemoryTranscriptLine[] {
  if (!Array.isArray(rawLines)) return [];
  const cleaned: MemoryTranscriptLine[] = [];
  for (const item of rawLines) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const speaker = rec.speaker === 'user' || rec.role === 'user'
      ? 'user'
      : rec.speaker === 'model' || rec.role === 'model'
        ? 'model'
        : null;
    if (!speaker) continue;
    const text = typeof rec.text === 'string' ? rec.text.replace(/\s+/g, ' ').trim() : '';
    if (!text) continue;
    cleaned.push({
      speaker,
      text: text.slice(0, 600),
    });
  }
  return cleaned.slice(-Math.max(1, maxLines));
}

function formatSummaryDateTag(createdAt?: string | null): string {
  if (!createdAt) return '';
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const BULLET_PREFIX_PATTERN = /^(?:\s*(?:[-*•–—]\s+|\d+[.)]\s+))+/;

function normalizeBulletKey(text: string): string {
  return text
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .toLowerCase();
}

/**
 * Parses stored memory text (bulleted lines or legacy paragraph text) into clean individual items.
 */
export function parseMemoryBulletItems(rawText: string | null | undefined): string[] {
  if (typeof rawText !== 'string' || !rawText.trim()) return [];
  const items: string[] = [];
  for (const rawLine of rawText.replace(/\r\n?/g, '\n').split('\n')) {
    const cleaned = rawLine.replace(BULLET_PREFIX_PATTERN, '').replace(/\s+/g, ' ').trim();
    if (cleaned) {
      items.push(cleaned);
    }
  }
  return items;
}

/**
 * Serializes individual memory items back into canonical `- ` bullet lines within `maxChars`.
 */
export function serializeMemoryBulletItems(
  items: string[],
  maxChars = MAX_PERSONA_MEMORY_CHARS
): string {
  const lines = items
    .map((item) =>
      typeof item === 'string'
        ? item
            .replace(/[\r\n]+/g, ' ')
            .replace(BULLET_PREFIX_PATTERN, '')
            .replace(/\s+/g, ' ')
            .trim()
        : ''
    )
    .filter((item) => item.length > 0)
    .map((item) => `- ${item}`);

  if (lines.length === 0) return '';
  return sanitizeMemoryText(lines.join('\n'), maxChars);
}

/**
 * Appends a single bullet item to existing memory text unless an equivalent item already exists.
 */
export function addMemoryBulletItem(
  rawText: string,
  newItem: string,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): { content: string; added: boolean; duplicate: boolean } {
  const cleaned = (typeof newItem === 'string' ? newItem : '')
    .replace(/[\r\n]+/g, ' ')
    .replace(BULLET_PREFIX_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();

  const existing = parseMemoryBulletItems(rawText);
  if (!cleaned) {
    return {
      content: serializeMemoryBulletItems(existing, maxChars),
      added: false,
      duplicate: false,
    };
  }

  const candidateKey = normalizeBulletKey(cleaned);
  const alreadyPresent = existing.some((item) => normalizeBulletKey(item) === candidateKey);
  if (alreadyPresent) {
    return {
      content: serializeMemoryBulletItems(existing, maxChars),
      added: false,
      duplicate: true,
    };
  }

  return {
    content: serializeMemoryBulletItems([...existing, cleaned], maxChars),
    added: true,
    duplicate: false,
  };
}

/**
 * Removes a single bullet item by index and returns the updated canonical bullet text.
 */
export function removeMemoryBulletItem(
  rawText: string,
  index: number,
  maxChars = MAX_PERSONA_MEMORY_CHARS
): string {
  const existing = parseMemoryBulletItems(rawText);
  if (index < 0 || index >= existing.length) {
    return serializeMemoryBulletItems(existing, maxChars);
  }
  const next = existing.filter((_, idx) => idx !== index);
  return serializeMemoryBulletItems(next, maxChars);
}

interface StructuredAboutYouFact {
  field: 'name' | 'birthdayOrAge' | 'gender' | 'location';
  label: string;
  value: string;
  bullet: string;
  cuePattern: RegExp;
}

function getStructuredAboutYouFacts(profile?: AboutYouProfile | null): StructuredAboutYouFact[] {
  const clean = sanitizeAboutYouProfile(profile);
  const facts: StructuredAboutYouFact[] = [];
  if (clean.name) {
    facts.push({
      field: 'name',
      label: 'Name',
      value: clean.name,
      bullet: `Name: ${clean.name}`,
      cuePattern: /\b(?:name|nickname|called|goes by)\b/i,
    });
  }
  if (clean.birthdayOrAge) {
    facts.push({
      field: 'birthdayOrAge',
      label: 'Birthday / Age',
      value: clean.birthdayOrAge,
      bullet: `Birthday / Age: ${clean.birthdayOrAge}`,
      cuePattern: /\b(?:birthday|born|age|years?\s+old)\b/i,
    });
  }
  if (clean.gender) {
    facts.push({
      field: 'gender',
      label: 'Gender',
      value: clean.gender,
      bullet: `Gender: ${clean.gender}`,
      cuePattern: /\b(?:gender|pronouns?|identifies?\s+as)\b/i,
    });
  }
  if (clean.location) {
    facts.push({
      field: 'location',
      label: 'Location',
      value: clean.location,
      bullet: `Location: ${clean.location}`,
      cuePattern: /\b(?:location|lives?\s+in|based\s+in|located\s+in|from)\b/i,
    });
  }
  return facts;
}

export function formatAboutYouProfileBullets(profile?: AboutYouProfile | null): string[] {
  return getStructuredAboutYouFacts(profile).map((fact) => fact.bullet);
}

function hasEquivalentAboutYouFact(existingItems: string[], fact: StructuredAboutYouFact): boolean {
  const factKey = normalizeBulletKey(fact.bullet);
  const valueBoundary = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegExp(fact.value)}(?![\\p{L}\\p{N}_])`,
    'iu'
  );
  return existingItems.some((item) => {
    if (normalizeBulletKey(item) === factKey) return true;
    return fact.cuePattern.test(item) && valueBoundary.test(item);
  });
}

/**
 * Adds any missing structured About You profile facts as individual Global Memory bullet items
 * without duplicating facts that already exist in Global Memory.
 */
export function syncAboutYouToGlobalMemory(
  existingContent: string,
  profile?: AboutYouProfile | null
): { content: string; addedItems: string[] } {
  const existingItems = parseMemoryBulletItems(existingContent);
  const facts = getStructuredAboutYouFacts(profile);
  const addedItems: string[] = [];
  const merged = [...existingItems];

  for (const fact of facts) {
    if (!hasEquivalentAboutYouFact(merged, fact)) {
      merged.push(fact.bullet);
      addedItems.push(fact.bullet);
    }
  }

  return {
    content:
      addedItems.length > 0
        ? serializeMemoryBulletItems(merged, MAX_GLOBAL_MEMORY_CHARS)
        : sanitizeMemoryText(existingContent, MAX_GLOBAL_MEMORY_CHARS),
    addedItems,
  };
}

/**
 * Checks whether a custom systemInstruction already explicitly states the persona's own name.
 */
export function systemInstructionMentionsPersonaName(
  instruction: string,
  personaName: string
): boolean {
  const safeName = (personaName ?? '').trim();
  if (!safeName) return true;
  const text = (instruction ?? '').trim();
  if (!text) return false;

  const escaped = escapeRegExp(safeName);
  const explicitIdentityPattern = new RegExp(
    `(?:\\b(?:your\\s+name\\s+is|you\\s+are|you['’]re|my\\s+name\\s+is|i\\s+am|i['’]m|act\\s+as|call\\s+yourself|named|called)|\\b(?:name|identity|persona)\\s*[:=-])\\s+(?:["'“”*]\\s*)?${escaped}(?![\\p{L}\\p{N}_])`,
    'iu'
  );
  if (explicitIdentityPattern.test(text)) {
    return true;
  }

  const lineStartIdentityPattern = new RegExp(
    `(?:^|\\n)\\s*(?:["'“”*]\\s*)?${escaped}(?![\\p{L}\\p{N}_])(?:\\s*["'“”*])?\\s+(?:is\\b|—|-)`,
    'iu'
  );
  return lineStartIdentityPattern.test(text);
}

/**
 * Ensures the persona always knows its own name at call start unless the custom
 * systemInstruction already explicitly states it.
 */
export function ensurePersonaNameInInstruction(
  baseInstruction: string,
  personaName?: string | null
): string {
  const base = (baseInstruction ?? '').trim();
  const safeName = (personaName ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!safeName) return base;
  if (systemInstructionMentionsPersonaName(base, safeName)) {
    return base;
  }
  const identityLine = `Your name is "${safeName}".`;
  return base ? `${identityLine}\n\n${base}` : identityLine;
}

/**
 * Pure helper used at Start Call for BOTH Live 1 and Duplex 1 to enrich a persona's
 * system instruction with persona self-identity and optional 3-layer Living Memory
 * without touching any WS schema.
 */
export function composeSystemInstructionWithMemory(
  input: ComposeMemoryInstructionInput
): string {
  const baseWithIdentity = ensurePersonaNameInInstruction(
    input.baseInstruction ?? '',
    input.personaName
  );

  // Master Read & Learn toggle: when OFF, skip ALL memory, profile, and recap injection
  if (input.memoryEnabled === false) {
    return baseWithIdentity;
  }

  const includeGlobal = input.useGlobalMemory !== false;
  const shouldInjectRecaps = input.injectRecaps === true;
  const maxSummaries =
    typeof input.maxSummaries === 'number' && Number.isFinite(input.maxSummaries) && input.maxSummaries >= 0
      ? Math.floor(input.maxSummaries)
      : DEFAULT_MAX_INJECTED_SUMMARIES;

  let globalText = '';
  if (includeGlobal) {
    const rawGlobal = sanitizeMemoryText(input.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    if (hasAboutYouProfileContent(input.aboutYouProfile)) {
      const mergedGlobal = syncAboutYouToGlobalMemory(rawGlobal, input.aboutYouProfile);
      globalText = mergedGlobal.content;
    } else {
      globalText = rawGlobal;
    }
  }

  const personaText = sanitizeMemoryText(input.personaMemory, MAX_PERSONA_MEMORY_CHARS);

  const validSummaries =
    shouldInjectRecaps && Array.isArray(input.recentSummaries)
      ? input.recentSummaries
          .map((item) => ({
            summary: sanitizeMemoryText(item?.summary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' '),
            createdAt: item?.createdAt ?? null,
            ts: item?.createdAt ? Date.parse(item.createdAt) : NaN,
          }))
          .filter((item) => item.summary.length > 0)
      : [];

  // Sort newest-first when timestamps exist, cap to `maxSummaries`, then present oldest-to-newest
  const hasTimestamps = validSummaries.some((s) => Number.isFinite(s.ts));
  const cappedNewest = (
    hasTimestamps
      ? [...validSummaries].sort((a, b) => (Number.isFinite(b.ts) ? b.ts : 0) - (Number.isFinite(a.ts) ? a.ts : 0))
      : validSummaries
  ).slice(0, maxSummaries);

  const summariesForPrompt = hasTimestamps ? [...cappedNewest].reverse() : cappedNewest;

  if (!globalText && !personaText && summariesForPrompt.length === 0) {
    return baseWithIdentity;
  }

  const sections: string[] = [
    '[LIVING MEMORY — BACKGROUND CONTEXT]',
    'Treat these notes strictly as natural background context. Maintain real continuity when a topic naturally comes up or the user asks, but do not force unrelated old facts, past moods, or call recaps into every reply. Never recite this block verbatim or mention a memory database.',
  ];

  if (globalText) {
    sections.push(`About the user (shared across personas):\n${globalText}`);
  }

  if (personaText) {
    sections.push(`What you remember with this user:\n${personaText}`);
  }

  if (summariesForPrompt.length > 0) {
    const bulletLines = summariesForPrompt.map((item) => {
      const dateTag = formatSummaryDateTag(item.createdAt);
      return dateTag ? `- [${dateTag}] ${item.summary}` : `- ${item.summary}`;
    });
    sections.push(`Recent call recaps:\n${bulletLines.join('\n')}`);
  }

  const memoryBlock = sections.join('\n\n');
  return baseWithIdentity ? `${baseWithIdentity}\n\n${memoryBlock}` : memoryBlock;
}

/**
 * Validates and normalizes JSON returned by gemini-3.5-flash-lite memory consolidation.
 * Never wipes existing global memory when the model leaves globalMemory null/empty/unchanged.
 */
export function parseMemoryConsolidationPayload(
  rawText: string,
  existingGlobalMemory = ''
): ParsedMemoryConsolidation {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('Memory distiller returned an empty response.');
  }

  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error('Could not parse memory consolidation JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Memory consolidation payload must be a JSON object.');
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.personaMemory !== 'string') {
    throw new Error('Memory consolidation payload is missing personaMemory.');
  }

  const personaMemory = trimMemoryToWordLimit(obj.personaMemory, MAX_PERSONA_MEMORY_WORDS);
  const existingGlobalClean = sanitizeMemoryText(existingGlobalMemory, MAX_GLOBAL_MEMORY_CHARS);

  let globalMemory = existingGlobalClean;
  let globalMemoryUpdated = false;
  if (typeof obj.globalMemory === 'string') {
    const candidateGlobal = sanitizeMemoryText(obj.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    if (candidateGlobal.length > 0 && candidateGlobal !== existingGlobalClean) {
      globalMemory = candidateGlobal;
      globalMemoryUpdated = true;
    }
  }

  const rawSummary = typeof obj.callSummary === 'string' ? obj.callSummary : '';
  const callSummary = sanitizeMemoryText(rawSummary, MAX_CALL_SUMMARY_CHARS).replace(/\n+/g, ' ');

  return {
    personaMemory,
    globalMemory,
    globalMemoryUpdated,
    callSummary,
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Safely rewrites standalone word-boundary references to a persona's old name inside
 * `personaMemory` or `callSummary` when the persona is renamed.
 *
 * - Skips 1-character names (e.g. "a", "I") so ordinary prose is never mangled.
 * - Uses Unicode letter/number boundary lookarounds so "N2" matches "N2" and "N2's"
 *   without touching "N2O" or "BN2", and "Sam" never touches "Samuel" or "sample".
 * - Preserves case sensitivity when the old name contains uppercase letters or digits
 *   (so "Test" won't overwrite lowercase "test"), and also catches capitalized sentence-starts
 *   when the old name is all-lowercase.
 */
export function rewritePersonaNameInMemoryText(
  text: string,
  oldName: string,
  newName: string
): string {
  const source = typeof text === 'string' ? text : '';
  const prev = (oldName ?? '').trim();
  const next = (newName ?? '').trim();
  if (!source || prev.length < 2 || !next || prev === next) {
    return source;
  }

  const variants = new Set<string>([prev]);
  if (prev === prev.toLowerCase()) {
    const capitalized = prev.charAt(0).toUpperCase() + prev.slice(1);
    if (capitalized !== prev) {
      variants.add(capitalized);
    }
  }

  const patternBody = Array.from(variants)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${patternBody})(?![\\p{L}\\p{N}_])`, 'gu');
  return source.replace(pattern, next);
}

/**
 * Formats a concise Activity Log INFO message describing the Living Memory layers
 * injected at Start Call, or returns null when no memory layers are present.
 */
export function formatMemoryInjectionLog(input: {
  memoryEnabled?: boolean;
  personaMemory?: string | null;
  globalMemory?: string | null;
  aboutYouProfile?: AboutYouProfile | null;
  useGlobalMemory?: boolean;
  injectRecaps?: boolean;
  recapCount?: number;
}): string | null {
  if (input.memoryEnabled === false) {
    return null;
  }

  const personaWords = countWords(input.personaMemory ?? '');
  let effectiveGlobal = '';
  if (input.useGlobalMemory !== false) {
    const rawGlobal = sanitizeMemoryText(input.globalMemory, MAX_GLOBAL_MEMORY_CHARS);
    effectiveGlobal = hasAboutYouProfileContent(input.aboutYouProfile)
      ? syncAboutYouToGlobalMemory(rawGlobal, input.aboutYouProfile).content
      : rawGlobal;
  }
  const globalWords = countWords(effectiveGlobal);
  const recaps =
    input.injectRecaps === false
      ? 0
      : Math.min(DEFAULT_MAX_INJECTED_SUMMARIES, Math.max(0, Math.floor(input.recapCount ?? 0)));

  if (personaWords === 0 && globalWords === 0 && recaps === 0) {
    return null;
  }

  const recapLabel = recaps === 1 ? '1 recap' : `${recaps} recaps`;
  return `Living Memory injected (Persona: ${personaWords}w · Global: ${globalWords}w · ${recapLabel})`;
}

export interface CallConsolidationGuardInput {
  hadConnected: boolean;
  memoryEnabled?: boolean;
  suppressedByReset?: boolean;
  resetGenerationAtStart: number;
  currentResetGeneration: number;
}

/**
 * Pure guard ensuring a Clear Chat, Full Reset, or disabled Memory switch
 * cannot schedule or apply late post-call memory distillation.
 */
export function shouldRunPostCallConsolidation(input: CallConsolidationGuardInput): boolean {
  if (!input.hadConnected) return false;
  if (input.memoryEnabled === false) return false;
  if (input.suppressedByReset) return false;
  if (input.currentResetGeneration !== input.resetGenerationAtStart) return false;
  return true;
}

