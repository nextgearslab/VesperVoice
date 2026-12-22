import type { CallStatus } from '../hooks/useLiveVoiceCall';
import {
  buildCameoFramingNote,
  formatCameoHistory,
  formatCameoThreadLine,
  formatRoomHistoryWithCameos,
  sanitizeCameoSpeaker,
} from './cameoMentions.ts';
import type { CaptionCameoSpeaker } from './cameoMentions.ts';
import {
  buildTemporalBoundaryNote,
  composeSystemInstructionWithMemory,
  getLatestSavedMessageTimestamp,
} from './memoryHelpers.ts';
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

export interface TextChatCameoContext {
  roomPersonaName: string;
  cameoPersonaId: string;
  cameoPersonaName: string;
}

export interface TextChatHistoryItem {
  id?: string | null;
  role?: string | null;
  speaker?: string | null;
  text?: string | null;
  kind?: string | null;
  hasImage?: boolean | null;
  imageDataUrl?: string | null;
  imageThumbnail?: string | null;
  createdAt?: string | null;
  cameoSpeaker?: CaptionCameoSpeaker | null;
}

export interface TrimmedTextChatHistoryItem {
  id?: string;
  role: 'user' | 'model';
  text: string;
  createdAt?: string;
  cameoSpeaker?: CaptionCameoSpeaker;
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
export function buildTextDmSystemInstruction(
  input: ComposeMemoryInstructionInput & {
    cameoContext?: Pick<TextChatCameoContext, 'roomPersonaName' | 'cameoPersonaName'> | null;
    /** Read-only cross-room continuity blocks; placed BEFORE the DM hint so Ollama trimming drops them first. */
    continuityBlocks?: readonly string[] | null;
  }
): string {
  const composedBase = composeSystemInstructionWithMemory(input).trim();
  const blocks = (input.continuityBlocks ?? []).map((b) => b.trim()).filter(Boolean);
  const baseWithMemory = blocks.length
    ? [composedBase, ...blocks].filter(Boolean).join('\n\n')
    : composedBase;
  const baseWithHint = baseWithMemory
    ? `${baseWithMemory}\n\n${TEXT_DM_SYSTEM_HINT}`
    : TEXT_DM_SYSTEM_HINT;
  if (!input.cameoContext) {
    return baseWithHint;
  }
  const framingNote = buildCameoFramingNote(
    input.cameoContext.roomPersonaName,
    input.cameoContext.cameoPersonaName
  );
  return `${baseWithHint}\n\n${framingNote}`;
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

    const cleanedId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : undefined;
    const cameoSpeaker =
      rawRole === 'model' ? sanitizeCameoSpeaker(item.cameoSpeaker) ?? undefined : undefined;

    cleaned.push({
      ...(cleanedId ? { id: cleanedId } : {}),
      role: rawRole,
      text: effectiveText,
      ...(typeof item.createdAt === 'string' && item.createdAt.trim()
        ? { createdAt: item.createdAt.trim() }
        : {}),
      ...(cameoSpeaker ? { cameoSpeaker } : {}),
    });
  }

  return cleaned.slice(-safeMax);
}

/**
 * Builds valid alternating Gemini `contents` turns from the rolling history window
 * plus the new user turn (supporting optional pasted/uploaded image attachment,
 * cameo speaker attribution, and multi-mention `reuseExistingUserMessage`).
 * Drops orphaned leading `model` turns, merges consecutive `role: 'user'` turns cleanly,
 * and keeps any attached `inlineData` image strictly on the current turn's `user` part.
 */
export function buildTextChatContents(
  rawHistory: readonly TextChatHistoryItem[] | null | undefined,
  currentTurn: {
    text?: string | null;
    imageDataUrl?: string | null;
    linkContext?: string | null;
    recallContext?: string | null;
  },
  options: {
    maxMessages?: number;
    cameoContext?: TextChatCameoContext | null;
    reuseExistingUserMessage?: boolean;
    existingUserMessageId?: string | null;
    now?: Date | number | string | null;
    timeZone?: string;
  } = {}
): GeminiTextChatContent[] {
  const trimmedHistory = trimTextChatHistory(
    rawHistory,
    options.maxMessages ?? DEFAULT_TEXT_CHAT_CONTEXT_WINDOW
  );

  const targetUserId = options.existingUserMessageId?.trim() || null;
  const lastHistoryTs =
    options.now !== undefined && options.now !== null
      ? getLatestSavedMessageTimestamp(
          targetUserId
            ? trimmedHistory.filter((item) => item.id !== targetUserId)
            : trimmedHistory
        )
      : null;
  const temporalBoundaryNote =
    lastHistoryTs !== null && options.now !== undefined && options.now !== null
      ? buildTemporalBoundaryNote({
          lastMessageAt: lastHistoryTs,
          now: options.now,
          timeZone: options.timeZone,
          channel: 'text_dm',
        })
      : '';

  const cleanedLinkContext =
    typeof currentTurn.linkContext === 'string' ? currentTurn.linkContext.trim() : '';
  const cleanedRecallContext =
    typeof currentTurn.recallContext === 'string' ? currentTurn.recallContext.trim() : '';
  const shouldReuseExistingUser = Boolean(options.reuseExistingUserMessage);

  // If reusing an already-persisted user turn (Turn 2+ of a multi-mention send), attach temporal/recall/link
  // context onto that existing turn before formatting so we never duplicate the user prompt.
  const enrichedHistory =
    shouldReuseExistingUser && targetUserId && (temporalBoundaryNote || cleanedRecallContext || cleanedLinkContext)
      ? trimmedHistory.map((turn) => {
          if (turn.role !== 'user' || turn.id !== targetUserId) return turn;
          let nextText = turn.text;
          if (cleanedRecallContext) {
            nextText = `${cleanedRecallContext}\n\n${nextText}`;
          }
          if (temporalBoundaryNote) {
            nextText = `${temporalBoundaryNote}\n\n${nextText}`;
          }
          if (cleanedLinkContext) {
            nextText = `${nextText}\n\n${cleanedLinkContext}`;
          }
          return { ...turn, text: nextText };
        })
      : trimmedHistory;

  const isCameoResponder = Boolean(options.cameoContext);
  let formattedTurns = isCameoResponder
    ? formatCameoHistory(enrichedHistory, {
        roomPersonaName: options.cameoContext!.roomPersonaName,
        cameoPersonaId: options.cameoContext!.cameoPersonaId,
        targetUserMessageId: targetUserId,
      })
    : formatRoomHistoryWithCameos(enrichedHistory, {
        targetUserMessageId: targetUserId,
      }).turns;

  const hasSpeakerLabels =
    isCameoResponder ||
    enrichedHistory.some((item) => item.role === 'model' && Boolean(item.cameoSpeaker));
  const mergeSeparator = hasSpeakerLabels ? '\n\n' : '\n';

  // Drop orphaned leading model turns so multi-turn contents always start with a user turn
  let firstUserIdx = 0;
  while (firstUserIdx < formattedTurns.length && formattedTurns[firstUserIdx].role !== 'user') {
    firstUserIdx += 1;
  }
  formattedTurns = formattedTurns.slice(firstUserIdx);

  const contents: GeminiTextChatContent[] = formattedTurns.map((turn) => ({
    role: turn.role,
    parts: [{ text: turn.text }],
  }));

  const parsedImage = parseImageDataUrl(currentTurn.imageDataUrl);
  const foundReusedUserTurnIndex = shouldReuseExistingUser
    ? formattedTurns.findIndex((turn) => turn.containsTargetUserMessage)
    : -1;

  if (shouldReuseExistingUser && foundReusedUserTurnIndex >= 0) {
    if (parsedImage) {
      // Attach inlineData strictly on the user part representing the current turn
      const targetContent = contents[foundReusedUserTurnIndex];
      if (targetContent && targetContent.role === 'user') {
        targetContent.parts.push({
          inlineData: {
            mimeType: parsedImage.mimeType,
            data: parsedImage.data,
          },
        });
      }
    }
    return contents;
  }

  const cleanedText =
    typeof currentTurn.text === 'string'
      ? currentTurn.text.trim().slice(0, MAX_TEXT_CHAT_MESSAGE_CHARS)
      : '';
  if (!cleanedText && !parsedImage) {
    return contents;
  }

  const formattedCurrentText = cleanedText
    ? isCameoResponder
      ? formatCameoThreadLine('You', cleanedText)
      : cleanedText
    : '';

  const currentParts: GeminiTextChatPart[] = [];
  if (formattedCurrentText) {
    const pieces: string[] = [];
    if (temporalBoundaryNote) pieces.push(temporalBoundaryNote);
    if (cleanedRecallContext) pieces.push(cleanedRecallContext);
    pieces.push(formattedCurrentText);
    if (cleanedLinkContext) pieces.push(cleanedLinkContext);
    currentParts.push({
      text: pieces.join('\n\n'),
    });
  } else if (parsedImage) {
    const fallbackPrompt = isCameoResponder
      ? formatCameoThreadLine('You', 'Take a look at this image.')
      : 'Take a look at this image.';
    const pieces: string[] = [];
    if (temporalBoundaryNote) pieces.push(temporalBoundaryNote);
    if (cleanedRecallContext) pieces.push(cleanedRecallContext);
    pieces.push(fallbackPrompt);
    currentParts.push({
      text: pieces.join('\n\n'),
    });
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
      lastPart.text = `${lastPart.text}${mergeSeparator}${firstNewPart.text}`;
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

/**
 * Determines whether the composer can submit a message (via Send button or Enter key).
 * Allows sending whenever the user can compose and has either non-whitespace text or a
 * staged image attachment (applies identically to file-picker and Ctrl+V attachments across
 * both Text DM and Live 1 call modes).
 */
export function canSubmitComposerMessage(input: {
  canCompose: boolean;
  isTextChatSending: boolean;
  hasSlashCommandHint: boolean;
  draftText: string;
  hasStagedImage: boolean;
}): boolean {
  if (!input.canCompose) {
    return false;
  }
  if (input.isTextChatSending && !input.hasSlashCommandHint) {
    return false;
  }
  return input.draftText.trim().length > 0 || input.hasStagedImage;
}
