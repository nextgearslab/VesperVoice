export const MAX_CAMEO_MENTIONS = 3;

const DEFAULT_CAMEO_COLOR = '#5865F2';
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const EMAIL_OR_WORD_BEFORE_AT_PATTERN = /[a-z0-9_.+-]/i;
const WORD_CHAR_AFTER_MATCH_PATTERN = /[a-z0-9_-]/i;
const MAX_ACTIVE_MENTION_QUERY_CHARS = 48;

export interface CaptionCameoSpeaker {
  personaId: string;
  name: string;
  color: string;
}

export interface CameoPersonaCandidate {
  id: string;
  name: string;
  avatarColor?: string | null;
}

export interface CameoReplyTarget<T extends CameoPersonaCandidate = CameoPersonaCandidate> {
  personaId: string;
  name: string;
  color: string;
  isCameo: boolean;
  persona: T | null;
}

export interface CameoReplyPlan<T extends CameoPersonaCandidate = CameoPersonaCandidate> {
  mode: 'normal' | 'cameo_mentions';
  hasAnyCameo: boolean;
  targets: CameoReplyTarget<T>[];
}

export interface ActiveMentionTrigger {
  start: number;
  end: number;
  query: string;
}

export interface SpeakerAttributedHistoryItem {
  id?: string | null;
  role: 'user' | 'model';
  text: string;
  cameoSpeaker?: CaptionCameoSpeaker | null;
}

export interface FormattedTextTurn {
  role: 'user' | 'model';
  text: string;
  containsTargetUserMessage?: boolean;
}

function normalizeColor(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (HEX_COLOR_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_CAMEO_COLOR;
}

/**
 * Strictly validates and sanitizes a `cameoSpeaker` metadata payload.
 * Never persists avatar blobs or unknown keys into `messages.meta_json`.
 */
export function sanitizeCameoSpeaker(raw: unknown): CaptionCameoSpeaker | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const personaId = typeof obj.personaId === 'string' ? obj.personaId.trim().slice(0, 120) : '';
  const name =
    typeof obj.name === 'string'
      ? obj.name.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
      : '';
  if (!personaId || !name) {
    return null;
  }
  return {
    personaId,
    name,
    color: normalizeColor(obj.color),
  };
}

function isValidLeadingAtBoundary(text: string, atIndex: number): boolean {
  if (atIndex <= 0) return true;
  const prevChar = text[atIndex - 1];
  return !EMAIL_OR_WORD_BEFORE_AT_PATTERN.test(prevChar);
}

function isValidTrailingMatchBoundary(text: string, afterIndex: number): boolean {
  if (afterIndex >= text.length) return true;
  const afterChar = text[afterIndex];
  if (WORD_CHAR_AFTER_MATCH_PATTERN.test(afterChar)) {
    return false;
  }
  // Reject domain-like suffixes such as `@kai.com` while still allowing sentence punctuation like `Ask @Kai.`
  if (afterChar === '.' && afterIndex + 1 < text.length && /[a-z0-9]/i.test(text[afterIndex + 1])) {
    return false;
  }
  return true;
}

function scanAllCameoMentions<T extends CameoPersonaCandidate>(
  text: string,
  personas: readonly T[],
  limit?: number
): T[] {
  if (typeof text !== 'string' || !text.includes('@') || !Array.isArray(personas) || personas.length === 0) {
    return [];
  }

  const candidates = personas
    .map((persona) => {
      const normalizedName =
        typeof persona?.name === 'string' ? persona.name.trim() : '';
      return {
        persona,
        lowerName: normalizedName.toLowerCase(),
        length: normalizedName.length,
      };
    })
    .filter((entry) => entry.length > 0)
    .sort((a, b) => b.length - a.length);

  if (candidates.length === 0) return [];

  const lowerText = text.toLowerCase();
  const matched: T[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '@') continue;
    if (!isValidLeadingAtBoundary(text, i)) continue;

    for (const candidate of candidates) {
      const startIdx = i + 1;
      const endIdx = startIdx + candidate.length;
      if (endIdx > text.length) continue;
      if (lowerText.slice(startIdx, endIdx) !== candidate.lowerName) continue;
      if (!isValidTrailingMatchBoundary(text, endIdx)) continue;

      if (!seenIds.has(candidate.persona.id)) {
        seenIds.add(candidate.persona.id);
        matched.push(candidate.persona);
        if (limit !== undefined && matched.length >= limit) {
          return matched;
        }
      }
      // Advance scanner past the matched persona name
      i = endIdx - 1;
      break;
    }
  }

  return matched;
}

/**
 * Parses unique `@Persona` mentions strictly against the user's real personas.
 * - Case-insensitive and boundary-aware (ignores emails like `a@b.com`, `@kai.com`, `@Kaira`, or unmatched `@words`).
 * - Supports single-word, hyphenated (`Jean-Luc`), dotted (`Dr. Nova`), and multi-word (`Code Buddy`) persona names,
 *   testing longest names first so `@Kai Prime` matches before `@Kai`.
 * - Deduplicates by persona ID, preserves first-mention order, and caps strictly at `maxMentions` (default 3).
 */
export function parseCameoMentions<T extends CameoPersonaCandidate>(
  text: string,
  personas: readonly T[],
  maxMentions = MAX_CAMEO_MENTIONS
): T[] {
  const safeMax = Number.isFinite(maxMentions)
    ? Math.max(1, Math.min(MAX_CAMEO_MENTIONS, Math.floor(maxMentions)))
    : MAX_CAMEO_MENTIONS;
  return scanAllCameoMentions(text, personas, safeMax);
}

/**
 * Resolves non-host `@Persona` cameo targets for an active Live 1 voice call's own composer:
 * - Scans against ALL personas first (preserving longest-match precedence so a host named `Kai Prime`
 *   never falsely matches a shorter `Kai` persona), then excludes `hostPersonaId` and caps at `MAX_CAMEO_MENTIONS` (3).
 * - Returns `[]` for normal text, emails, unmatched `@words`, or host-only mentions so existing Live 1 behavior is untouched.
 * - For mixed mentions (e.g. `@Kai @Host`), returns only non-host targets so the live voice host reacts naturally without a redundant Flash-Lite host reply.
 */
export function resolveLiveCallCameoTargets<T extends CameoPersonaCandidate>(input: {
  text: string;
  personas: readonly T[];
  hostPersonaId: string;
  maxMentions?: number;
}): CameoReplyTarget<T>[] {
  const safeMax = Number.isFinite(input.maxMentions ?? MAX_CAMEO_MENTIONS)
    ? Math.max(1, Math.min(MAX_CAMEO_MENTIONS, Math.floor(input.maxMentions ?? MAX_CAMEO_MENTIONS)))
    : MAX_CAMEO_MENTIONS;

  const allMatches = scanAllCameoMentions(input.text, input.personas);
  const nonHostMatches = allMatches
    .filter((persona) => persona.id !== input.hostPersonaId)
    .slice(0, safeMax);

  return nonHostMatches.map((persona) => ({
    personaId: persona.id,
    name: persona.name.trim(),
    color: normalizeColor(persona.avatarColor),
    isCameo: true,
    persona,
  }));
}

/**
 * Resolves the sequential reply plan for an off-call Text DM send:
 * - No valid `@Persona` mentions: normal single reply from the room persona (`isCameo: false`).
 * - 1+ valid mentions: strictly 1 reply per unique mentioned persona in mention order (max 3).
 *   Mentioning the room host itself (`id === roomPersonaId`) runs as a normal room reply (`isCameo: false`)
 *   so the room owner never displays a `Cameo` badge in its own DM.
 */
export function resolveCameoReplyPlan<T extends CameoPersonaCandidate>(input: {
  text: string;
  personas: readonly T[];
  roomPersonaId: string;
  maxMentions?: number;
}): CameoReplyPlan<T> {
  const mentions = parseCameoMentions(
    input.text,
    input.personas,
    input.maxMentions ?? MAX_CAMEO_MENTIONS
  );

  if (mentions.length === 0) {
    const roomPersona = input.personas.find((p) => p.id === input.roomPersonaId) ?? null;
    return {
      mode: 'normal',
      hasAnyCameo: false,
      targets: [
        {
          personaId: input.roomPersonaId,
          name: roomPersona?.name?.trim() || 'Persona',
          color: normalizeColor(roomPersona?.avatarColor),
          isCameo: false,
          persona: roomPersona,
        },
      ],
    };
  }

  const targets: CameoReplyTarget<T>[] = mentions.map((persona) => ({
    personaId: persona.id,
    name: persona.name.trim(),
    color: normalizeColor(persona.avatarColor),
    isCameo: persona.id !== input.roomPersonaId,
    persona,
  }));

  return {
    mode: 'cameo_mentions',
    hasAnyCameo: targets.some((target) => target.isCameo),
    targets,
  };
}

/**
 * Filters and ranks personas for the Text DM `@` autocomplete popup.
 * Non-room personas are prioritized ahead of the room host, with prefix matches ahead of substring matches.
 */
export function filterMentionSuggestions<T extends CameoPersonaCandidate>(
  query: string,
  personas: readonly T[],
  roomPersonaId?: string | null
): T[] {
  if (!Array.isArray(personas) || personas.length === 0) return [];
  const normalizedQuery = query.trim().toLowerCase();

  const valid = personas.filter(
    (persona) => typeof persona?.name === 'string' && persona.name.trim().length > 0
  );

  const scored: Array<{ persona: T; tier: number; isRoom: boolean; index: number }> = [];
  for (let idx = 0; idx < valid.length; idx += 1) {
    const persona = valid[idx];
    const lowerName = persona.name.trim().toLowerCase();
    const isRoom = Boolean(roomPersonaId && persona.id === roomPersonaId);

    if (!normalizedQuery) {
      scored.push({ persona, tier: 0, isRoom, index: idx });
      continue;
    }

    if (lowerName.startsWith(normalizedQuery)) {
      scored.push({ persona, tier: 0, isRoom, index: idx });
    } else if (lowerName.includes(normalizedQuery)) {
      scored.push({ persona, tier: 1, isRoom, index: idx });
    }
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.isRoom !== b.isRoom) return a.isRoom ? 1 : -1;
    return a.index - b.index;
  });

  return scored.map((item) => item.persona);
}

/**
 * Detects an active `@query` mention trigger immediately preceding `caretIndex` in the Text DM composer.
 * Ignores emails (e.g. `a@b`), newlines, and completed phrases that no longer match any persona name.
 */
export function getActiveMentionTrigger(
  draftText: string,
  caretIndex: number,
  personas: readonly CameoPersonaCandidate[]
): ActiveMentionTrigger | null {
  if (typeof draftText !== 'string' || !draftText.includes('@') || !Array.isArray(personas) || personas.length === 0) {
    return null;
  }

  const clampedCaret = Math.max(0, Math.min(draftText.length, Math.floor(caretIndex)));
  const minScanIdx = Math.max(0, clampedCaret - MAX_ACTIVE_MENTION_QUERY_CHARS - 1);

  for (let i = clampedCaret - 1; i >= minScanIdx; i -= 1) {
    const ch = draftText[i];
    if (ch === '\n' || ch === '\r') {
      return null;
    }
    if (ch === '@') {
      if (!isValidLeadingAtBoundary(draftText, i)) {
        return null;
      }
      const query = draftText.slice(i + 1, clampedCaret);
      // Once the user types a space (e.g. `@Kai what`), keep open ONLY if at least one persona matches the full query
      // (supporting multi-word names like `@Code Buddy` while auto-closing for normal text).
      if (/\s/.test(query)) {
        const lowerQuery = query.toLowerCase();
        const hasMatch = personas.some((p) =>
          (typeof p?.name === 'string' ? p.name.trim().toLowerCase() : '').includes(lowerQuery)
        );
        if (!hasMatch) {
          return null;
        }
      }
      return {
        start: i,
        end: clampedCaret,
        query,
      };
    }
  }

  return null;
}

/**
 * Inserts `@<PersonaName> ` in place of the active mention trigger and returns the next text and caret position.
 */
export function applyMentionSuggestion(
  draftText: string,
  trigger: Pick<ActiveMentionTrigger, 'start' | 'end'>,
  personaName: string
): { nextText: string; nextCaret: number } {
  const safeName = personaName.trim();
  const before = draftText.slice(0, trigger.start);
  const after = draftText.slice(trigger.end);
  const mentionToken = `@${safeName}`;
  const hasLeadingSpaceAfter = after.length > 0 && /^\s/.test(after);
  const inserted = hasLeadingSpaceAfter ? mentionToken : `${mentionToken} `;
  const nextText = `${before}${inserted}${after}`;
  const nextCaret = before.length + mentionToken.length + 1;
  return { nextText, nextCaret };
}

/**
 * Brief 1-line framing note injected into a cameo persona's system prompt when joining another persona's room thread.
 */
export function buildCameoFramingNote(roomPersonaName: string, cameoPersonaName: string): string {
  const safeRoom = roomPersonaName.trim() || 'this persona';
  const safeCameo = cameoPersonaName.trim() || 'Guest';
  return `You are joining ${safeRoom}'s chat thread as a cameo guest (${safeCameo}). Respond naturally in character to the latest message(s).`;
}

export function formatPriorCameoLineForRoom(cameoName: string, text: string): string {
  const safeName = cameoName.trim() || 'Guest';
  return `[${safeName}]: ${text}`;
}

export function formatCameoThreadLine(speakerLabel: string, text: string): string {
  const safeLabel = speakerLabel.trim() || 'Speaker';
  return `${safeLabel}: ${text}`;
}

function mergeConsecutiveTurns(
  turns: readonly FormattedTextTurn[],
  separator: string
): FormattedTextTurn[] {
  const merged: FormattedTextTurn[] = [];
  for (const turn of turns) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === turn.role) {
      prev.text = `${prev.text}${separator}${turn.text}`;
      if (turn.containsTargetUserMessage) {
        prev.containsTargetUserMessage = true;
      }
    } else {
      merged.push({ ...turn });
    }
  }
  return merged;
}

/**
 * Adapts a room's trimmed history when the ROOM persona (A) is replying normally:
 * - Room persona A's own prior replies remain `role: 'model'` untouched.
 * - Prior cameo guest messages (`cameoSpeaker` present) are labeled `[<CameoName>]: <text>` under `role: 'user'`
 *   so A never confuses a cameo's words with its own.
 * - Merges consecutive `role: 'user'` entries cleanly (using `\n\n` when cameos are present, or `\n` for plain history).
 */
export function formatRoomHistoryWithCameos(
  history: readonly SpeakerAttributedHistoryItem[],
  options: { targetUserMessageId?: string | null } = {}
): { turns: FormattedTextTurn[]; hasCameoTurns: boolean } {
  const targetId = options.targetUserMessageId?.trim() || null;
  let hasCameoTurns = false;

  const mapped: FormattedTextTurn[] = history.map((item) => {
    const isTargetUser = Boolean(targetId && item.id === targetId && item.role === 'user');
    if (item.role === 'model' && item.cameoSpeaker) {
      hasCameoTurns = true;
      return {
        role: 'user',
        text: formatPriorCameoLineForRoom(item.cameoSpeaker.name, item.text),
      };
    }
    return {
      role: item.role,
      text: item.text,
      ...(isTargetUser ? { containsTargetUserMessage: true } : {}),
    };
  });

  const merged = mergeConsecutiveTurns(mapped, hasCameoTurns ? '\n\n' : '\n');
  return { turns: merged, hasCameoTurns };
}

/**
 * Adapts a room's trimmed history when a CAMEO guest persona (B) is replying inside room A's thread:
 * - Labels every non-B line explicitly by speaker (`You:`, `<RoomName>:`, `<OtherCameo>:`) under `role: 'user'`.
 * - Keeps B's own prior cameo replies in this thread (`cameoSpeaker.personaId === cameoPersonaId`) under `role: 'model'`.
 * - Merges consecutive `role: 'user'` entries cleanly separated by `\n\n` so Gemini and Ollama never see
 *   awkward back-to-back `user` role chunks.
 */
export function formatCameoHistory(
  history: readonly SpeakerAttributedHistoryItem[],
  options: {
    roomPersonaName: string;
    cameoPersonaId: string;
    targetUserMessageId?: string | null;
  }
): FormattedTextTurn[] {
  const safeRoomName = options.roomPersonaName.trim() || 'Host';
  const targetId = options.targetUserMessageId?.trim() || null;

  const mapped: FormattedTextTurn[] = history.map((item) => {
    const isTargetUser = Boolean(targetId && item.id === targetId && item.role === 'user');
    if (item.role === 'user') {
      return {
        role: 'user',
        text: formatCameoThreadLine('You', item.text),
        ...(isTargetUser ? { containsTargetUserMessage: true } : {}),
      };
    }
    if (item.cameoSpeaker) {
      if (item.cameoSpeaker.personaId === options.cameoPersonaId) {
        return {
          role: 'model',
          text: item.text,
        };
      }
      return {
        role: 'user',
        text: formatCameoThreadLine(item.cameoSpeaker.name, item.text),
      };
    }
    return {
      role: 'user',
      text: formatCameoThreadLine(safeRoomName, item.text),
    };
  });

  return mergeConsecutiveTurns(mapped, '\n\n');
}

export const MAX_LIVE_CAMEO_USER_CHARS = 240;
export const MAX_LIVE_CAMEO_SINGLE_REPLY_CHARS = 320;
export const MAX_LIVE_CAMEO_MULTI_REPLY_CHARS = 220;
export const MAX_LIVE_CAMEO_SEED_CHARS = 1_000;
export const MAX_LIVE_CAMEO_TOTAL_CHARS = 1_200;

const LIVE_CAMEO_REACTION_CUE =
  'React naturally out loud in character to what just happened in chat without reading any bracketed labels literally.';

export interface LiveCameoExchangeReply {
  cameoName: string;
  replyText: string;
}

export interface LiveCameoInjectionResult {
  /** Compact combined context note + natural spoken-reaction cue sent to Live 1 via sendRealtimeInput({ text }). */
  liveText: string;
  /** Compact summary stored in the server's 30-line fallback rollingTranscript (`seedText`, strictly <= 1,200 chars). */
  seedText: string;
}

function cleanLiveCameoSnippet(raw: string, maxChars: number): string {
  const collapsed = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/"/g, "'")
    .trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds one compact, length-capped context note for injecting a completed active-call cameo exchange
 * into an open Live 1 session so the host persona reacts out loud in character once.
 * Returns `null` if there are no valid non-empty cameo replies.
 */
export function buildLiveCameoInjectionText(input: {
  userText?: string | null;
  replies: readonly LiveCameoExchangeReply[];
  hasImage?: boolean;
  recalledSummary?: string | null;
}): LiveCameoInjectionResult | null {
  if (!Array.isArray(input.replies) || input.replies.length === 0) {
    return null;
  }

  const perReplyCap =
    input.replies.length === 1
      ? MAX_LIVE_CAMEO_SINGLE_REPLY_CHARS
      : MAX_LIVE_CAMEO_MULTI_REPLY_CHARS;

  const cleanedReplies: Array<{ name: string; reply: string }> = [];
  for (const item of input.replies) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanLiveCameoSnippet(item.cameoName || '', 48);
    const reply = cleanLiveCameoSnippet(item.replyText || '', perReplyCap);
    if (!name || !reply) continue;
    cleanedReplies.push({ name, reply });
  }

  if (cleanedReplies.length === 0) {
    return null;
  }

  const cleanRecall = cleanLiveCameoSnippet(input.recalledSummary ?? '', 200);
  const cleanUser = cleanLiveCameoSnippet(input.userText ?? '', MAX_LIVE_CAMEO_USER_CHARS);
  const segments: string[] = [];
  if (cleanRecall) {
    segments.push(cleanRecall);
  }
  if (cleanUser) {
    segments.push(
      input.hasImage
        ? `User wrote: "${cleanUser}" (with an image)`
        : `User wrote: "${cleanUser}"`
    );
  } else if (input.hasImage) {
    segments.push('User shared an image');
  }

  for (const entry of cleanedReplies) {
    segments.push(`${entry.name} replied: "${entry.reply}"`);
  }

  let seedText = `[Cameo in chat — ${segments.join(' | ')}]`;
  if (seedText.length > MAX_LIVE_CAMEO_SEED_CHARS) {
    seedText = `${seedText.slice(0, MAX_LIVE_CAMEO_SEED_CHARS - 2).trimEnd()}…]`;
  }

  const liveText = `${seedText} ${LIVE_CAMEO_REACTION_CUE}`.slice(0, MAX_LIVE_CAMEO_TOTAL_CHARS);
  return {
    liveText,
    seedText,
  };
}
