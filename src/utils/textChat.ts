import type { CallStatus } from '../hooks/useLiveVoiceCall';
import { composeSystemInstructionWithMemory } from './memoryHelpers.ts';
import type { ComposeMemoryInstructionInput } from './memoryHelpers.ts';

export const DEFAULT_TEXT_CHAT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_TEXT_CHAT_CONTEXT_WINDOW = 28;
export const MAX_TEXT_CHAT_CONTEXT_WINDOW = 30;
export const MAX_TEXT_CHAT_MESSAGE_CHARS = 16_000;
export const MAX_TEXT_CHAT_HISTORY_ITEM_CHARS = 4_000;
export const MAX_TEXT_CHAT_IMAGE_DATA_URL_CHARS = 1_500_000;
/** Silent background checkpoint consolidation threshold for off-call text DMs (12 turns = 6 exchanges). */
export const TEXT_DM_AUTO_CONSOLIDATE_TURNS = 12;

export const TEXT_DM_SYSTEM_HINT = `[TEXT DM MODE]
You are replying in a casual Discord text DM right now (not live voice audio). Stay completely in character with your normal voice, humor, and personality. Keep replies natural, punchy, and conversational like real text messages—no markdown essays, headings, bulleted reports, or robotic assistant sign-offs. Light inline emphasis (*italics*, **bold**, \`code\`) is fine when natural, and match the user's length and energy.`;

const SAFE_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,79}$/i;
const IMAGE_DATA_URL_PATTERN = /^data:image\/(jpeg|jpg|png|webp|gif);base64,([a-z0-9+/=\s]+)$/i;

export interface ParsedInlineImageData {
  mimeType: string;
  data: string;
  dataUrl: string;
}

export interface TextChatHistoryItem {
  role?: string | null;
  speaker?: string | null;
  text?: string | null;
  kind?: string | null;
  hasImage?: boolean | null;
  imageDataUrl?: string | null;
  imageThumbnail?: string | null;
}

export interface TrimmedTextChatHistoryItem {
  role: 'user' | 'model';
  text: string;
}

export type GeminiTextChatPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface GeminiTextChatContent {
  role: 'user' | 'model';
  parts: GeminiTextChatPart[];
}

export type ComposerChannelMode =
  | 'live_call'
  | 'duplex_locked'
  | 'call_transitioning'
  | 'text_dm';

/**
 * Resolves the Gemini text model for off-call text DMs, safely validating optional
 * request or environment overrides and defaulting to `gemini-3.5-flash-lite`.
 */
export function resolveTextChatModel(requestedModel?: unknown, envModel?: unknown): string {
  for (const candidate of [requestedModel, envModel]) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (trimmed && SAFE_MODEL_ID_PATTERN.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_TEXT_CHAT_MODEL;
}

/**
 * Validates and parses a base64 image data URL (e.g. compressed JPEG from `imageBlobToVisionFrame`)
 * into Gemini `inlineData` parts while enforcing size and MIME safety bounds.
 */
export function parseImageDataUrl(
  raw: unknown,
  maxChars = MAX_TEXT_CHAT_IMAGE_DATA_URL_CHARS
): ParsedInlineImageData | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxChars) return null;

  const match = IMAGE_DATA_URL_PATTERN.exec(trimmed);
  if (!match) return null;

  const rawSubtype = match[1].toLowerCase();
  const mimeType = rawSubtype === 'jpg' ? 'image/jpeg' : `image/${rawSubtype}`;
  const data = match[2].replace(/\s+/g, '');
  if (!data) return null;

  return {
    mimeType,
    data,
    dataUrl: `data:${mimeType};base64,${data}`,
  };
}

/**
 * Builds the full `systemInstruction` for off-call Discord Text DM Chat:
 * reuses `composeSystemInstructionWithMemory` (persona name, fresh local date/time,
 * About You / Global / Persona Memory / optional Recaps when `memoryEnabled` is on)
 * and appends the concise Discord Text DM style hint.
 */
export function buildTextDmSystemInstruction(input: ComposeMemoryInstructionInput): string {
  const baseWithMemory = composeSystemInstructionWithMemory(input).trim();
  return baseWithMemory ? `${baseWithMemory}\n\n${TEXT_DM_SYSTEM_HINT}` : TEXT_DM_SYSTEM_HINT;
}

/**
 * Filters out system/divider entries and trims a persona's history to the latest
 * `maxMessages` (default 28, capped at 30) non-system user/model turns.
 * Historical image-only turns are represented as `[Shared an image]` text placeholders
 * instead of re-sending old base64 payloads so Free Tier TPM stays low.
 */
export function trimTextChatHistory(
  rawHistory: readonly TextChatHistoryItem[] | null | undefined,
  maxMessages = DEFAULT_TEXT_CHAT_CONTEXT_WINDOW
): TrimmedTextChatHistoryItem[] {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];
  const safeMax = Number.isFinite(maxMessages)
    ? Math.max(1, Math.min(MAX_TEXT_CHAT_CONTEXT_WINDOW, Math.floor(maxMessages)))
    : DEFAULT_TEXT_CHAT_CONTEXT_WINDOW;

  const cleaned: TrimmedTextChatHistoryItem[] = [];
  for (const item of rawHistory) {
    if (!item || typeof item !== 'object') continue;
    if (item.kind === 'divider') continue;
    const rawRole = typeof item.role === 'string' ? item.role : item.speaker;
    if (rawRole !== 'user' && rawRole !== 'model') continue;

    const rawText = typeof item.text === 'string' ? item.text.trim() : '';
    const hadImage = Boolean(
      item.hasImage ||
        (typeof item.imageDataUrl === 'string' && item.imageDataUrl.trim()) ||
        (typeof item.imageThumbnail === 'string' && item.imageThumbnail.trim())
    );
    const effectiveText = rawText
      ? rawText.slice(0, MAX_TEXT_CHAT_HISTORY_ITEM_CHARS)
      : hadImage
        ? '[Shared an image]'
        : '';
    if (!effectiveText) continue;

    cleaned.push({
      role: rawRole,
      text: effectiveText,
    });
  }

  return cleaned.slice(-safeMax);
}

/**
 * Builds valid alternating Gemini `contents` turns from the rolling history window
 * plus the new user turn (supporting optional pasted/uploaded image attachment).
 * Drops orphaned leading `model` turns and coalesces consecutive same-role turns cleanly.
 */
export function buildTextChatContents(
  rawHistory: readonly TextChatHistoryItem[] | null | undefined,
  currentTurn: {
    text?: string | null;
    imageDataUrl?: string | null;
    linkContext?: string | null;
  },
  options: { maxMessages?: number } = {}
): GeminiTextChatContent[] {
  const trimmedHistory = trimTextChatHistory(
    rawHistory,
    options.maxMessages ?? DEFAULT_TEXT_CHAT_CONTEXT_WINDOW
  );

  // Drop orphaned leading model turns so multi-turn contents always start with a user turn
  let firstUserIdx = 0;
  while (firstUserIdx < trimmedHistory.length && trimmedHistory[firstUserIdx].role !== 'user') {
    firstUserIdx += 1;
  }
  const alignedHistory = trimmedHistory.slice(firstUserIdx);

  const contents: GeminiTextChatContent[] = [];
  for (const turn of alignedHistory) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      const lastPart = prev.parts[prev.parts.length - 1];
      if (lastPart && 'text' in lastPart) {
        lastPart.text = `${lastPart.text}\n${turn.text}`;
      } else {
        prev.parts.push({ text: turn.text });
      }
    } else {
      contents.push({
        role: turn.role,
        parts: [{ text: turn.text }],
      });
    }
  }

  const cleanedText =
    typeof currentTurn.text === 'string'
      ? currentTurn.text.trim().slice(0, MAX_TEXT_CHAT_MESSAGE_CHARS)
      : '';
  const cleanedLinkContext =
    typeof currentTurn.linkContext === 'string' ? currentTurn.linkContext.trim() : '';
  const parsedImage = parseImageDataUrl(currentTurn.imageDataUrl);
  if (!cleanedText && !parsedImage) {
    return contents;
  }

  const currentParts: GeminiTextChatPart[] = [];
  if (cleanedText) {
    currentParts.push({
      text: cleanedLinkContext ? `${cleanedText}\n\n${cleanedLinkContext}` : cleanedText,
    });
  } else if (parsedImage) {
    currentParts.push({ text: 'Take a look at this image.' });
  }
  if (parsedImage) {
    currentParts.push({
      inlineData: {
        mimeType: parsedImage.mimeType,
        data: parsedImage.data,
      },
    });
  }

  const last = contents[contents.length - 1];
  if (last && last.role === 'user') {
    const lastPart = last.parts[last.parts.length - 1];
    const firstNewPart = currentParts[0];
    if (lastPart && 'text' in lastPart && firstNewPart && 'text' in firstNewPart) {
      lastPart.text = `${lastPart.text}\n${firstNewPart.text}`;
      last.parts.push(...currentParts.slice(1));
    } else {
      last.parts.push(...currentParts);
    }
  } else {
    contents.push({
      role: 'user',
      parts: currentParts,
    });
  }

  return contents;
}

/**
 * Determines which messaging transport owns the bottom composer for the currently viewed persona:
 * - `'live_call'`: viewing `callPersonaId` during a connected Live 1 call (routes to Live 1 WS).
 * - `'duplex_locked'`: viewing `callPersonaId` during an active Duplex 1 call (voice + 1 FPS video only).
 * - `'call_transitioning'`: viewing `callPersonaId` while connecting/reconnecting.
 * - `'text_dm'`: viewed persona is NOT in a call (idle OR browsing another persona mid-call) -> unlocked Flash-Lite Text DM!
 */
export function resolveComposerChannel(input: {
  isCallActive: boolean;
  callStatus: CallStatus;
  callPersonaId: string | null;
  viewedPersonaId: string;
  isCallDuplex: boolean;
}): ComposerChannelMode {
  const isViewingActiveCall = Boolean(
    input.isCallActive &&
      input.callPersonaId &&
      input.callPersonaId === input.viewedPersonaId
  );
  if (!isViewingActiveCall) {
    return 'text_dm';
  }
  if (input.isCallDuplex) {
    return 'duplex_locked';
  }
  if (input.callStatus === 'connected') {
    return 'live_call';
  }
  return 'call_transitioning';
}
