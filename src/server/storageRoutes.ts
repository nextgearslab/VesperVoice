import crypto from 'node:crypto';
import { ThinkingLevel } from '@google/genai';
import type { GoogleGenAI } from '@google/genai';
import express from 'express';
import type { Response } from 'express';
import {
  DEFAULT_LIVE_MODEL_ID,
  DEFAULT_SYSTEM_INSTRUCTIONS,
  normalizeLiveModelId,
} from '../constants/defaultPrompt.ts';
import { AVATAR_COLOR_OPTIONS, isValidVoiceName } from '../constants/personas.ts';
import {
  checkLockedPersonaPasswordRateLimit,
  getUserDecryptedApiKey,
  resetLockedPersonaPasswordRateLimit,
  touchUserLastActive,
} from './auth.ts';
import type { RequestWithAuth } from './auth.ts';
import {
  hasProtectedLockedPersonaFieldChange,
  MAX_MESSAGE_BATCH_COUNT,
  redactSensitiveErrorText,
  validateImportPayloadBounds,
} from '../utils/serverHardening.ts';
import {
  decryptSecret,
  encryptSecret,
  maskApiKeyPreview,
  resolveSessionSecret,
  verifyPassword,
} from './cryptoUtils.ts';
import { persistPersonaCallEnd } from './callEndStore.ts';
import {
  normalizeCallEndReason,
  sanitizeCallEndDetail,
  sanitizeCallEndRecord,
} from '../utils/callEndReason.ts';
import type { CallEndReason, CallEndRecord } from '../utils/callEndReason.ts';
import { fetchSafeLinkPreview } from './linkReader.ts';
import {
  extractFirstHttpUrl,
  formatLinkPreviewForModel,
  sanitizeCaptionLinkPreview,
  toCaptionLinkPreview,
} from '../utils/linkPreview.ts';
import type { CaptionLinkPreview } from '../utils/linkPreview.ts';
import { getPool, isDbConfigured, isDbConnected } from './db.ts';
import {
  buildMemoryConsolidationSystemInstruction,
  buildMemoryConsolidationUserPrompt,
  buildTodayArcSystemInstruction,
  buildTodayArcUserPrompt,
  extractGeminiUsageMetadata,
  MAX_CONSOLIDATION_TRANSCRIPT_LINES,
  MEMORY_CONSOLIDATION_MODEL,
  MEMORY_CONSOLIDATION_RESPONSE_SCHEMA,
  parseMemoryConsolidationPayload,
  sanitizeMemoryText,
  sanitizeTranscriptForConsolidation,
  TODAY_ARC_CHECKPOINT_RESPONSE_SCHEMA,
} from './memoryEngine.ts';
import {
  applyTodayArcCheckpointBeats,
  createEmptyTodayArcState,
  formatTodayArcTimeRange,
  generateTodayArcBeatId,
  getTodayArcMinTurnsForTrigger,
  parseTodayArcCheckpointPayload,
  sanitizeTodayArcState,
  sliceLatestWakingDayMessages,
  TODAY_ARC_MAX_BEATS,
  TODAY_ARC_MAX_CHECKPOINT_FETCH_ROWS,
} from '../utils/todayArc.ts';
import type {
  PersonaTodayArcState,
  TodayArcBeat,
  TodayArcCheckpointTrigger,
  TodayArcMessageRow,
} from '../utils/todayArc.ts';
import {
  countNonDividerCaptions,
  parsePaginationCursorTimestamp,
} from '../utils/captions.ts';
import type { CaptionEntry, CaptionInputMode, CaptionSpeaker } from '../utils/captions.ts';
import { AI_VOLUME_DEFAULT, clampAiVolume } from '../utils/settingsStorage.ts';
import type { TurnMetricsEngine } from '../utils/turnMetrics.ts';
import {
  aggregateTokenEventsByModel,
  estimatePaidApiCost,
} from '../utils/costEstimator.ts';
import type { CallSummaryEntry, MemoryItem } from '../utils/memoryHelpers.ts';
import {
  buildBackupFilename,
  buildFullBackupPayload,
  buildSingleChatBackupPayload,
} from '../utils/backupTransfer.ts';
import type {
  BuildFullBackupOptions,
  ExportedPersonaMemory,
} from '../utils/backupTransfer.ts';
import {
  normalizeCallSummaryEntry,
  countWords,
  DEFAULT_MAX_INJECTED_SUMMARIES,
  getLatestSavedMessageTimestamp,
  isValidIanaTimeZone,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
  reconcileMemoryItemsWithRawText,
  resolveMemoryItems,
  rewritePersonaNameInMemoryItems,
  rewritePersonaNameInMemoryText,
  sanitizeAboutYouProfile,
  sanitizeMemoryItems,
  serializeMemoryItemsToContent,
} from '../utils/memoryHelpers.ts';
import {
  diffMemoryItems,
  MAX_MEMORY_SNAPSHOTS,
  resolveConsolidationSnapshotReason,
  sanitizeMemorySnapshot,
} from '../utils/memoryHistory.ts';
import type { MemorySnapshotReason, PersonaMemorySnapshot } from '../utils/memoryHistory.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from '../utils/personaAvatar.ts';
import {
  isInvalidUserAccentColorInput,
  isOversizedOrInvalidUserAvatarImage,
  sanitizeUserAccentColor,
  sanitizeUserAvatar,
} from '../utils/userProfile.ts';
import {
  buildUniqueCloneName,
  MAX_PERSONA_NAME_CHARS,
  normalizePersonaGroupName,
  normalizePersonaSidebarNote,
  normalizePersonaVibePrompt,
  toNullablePersonaThinkingLevel,
} from '../utils/personaStorage.ts';
import {
  areVoiceFxEqual,
  sanitizeVoiceFxCustomPresets,
  toNullableVoiceFx,
} from '../utils/voiceFx.ts';
import {
  buildMessageImageApiUrl,
  decodeRasterImageDataUrl,
} from '../utils/imageDataUrl.ts';
import {
  clampAroundWindowCount,
  escapeSqlLikePattern,
  MIN_SEARCH_QUERY_LENGTH,
  normalizeMessageSearchQuery,
  normalizeSearchRoleFilter,
  parseSearchBooleanParam,
  parseStrictCalendarDate,
  validateMessageSearchFilters,
} from '../utils/messageSearch.ts';
import type { MessageSearchResultItem } from '../utils/messageSearch.ts';
import {
  clampSemanticSearchLimit,
  DEFAULT_SEMANTIC_SEARCH_LIMIT,
} from '../utils/semanticSearch.ts';
import { createSemanticIndexer, SemanticEmbedError } from './semanticIndexer.ts';
import {
  MAX_CUSTOM_PERSONA_TEMPLATES,
  sanitizeCustomTemplateInput,
} from '../utils/personaTemplateStorage.ts';
import type { CustomPersonaTemplate } from '../utils/personaTemplateStorage.ts';
import type { PinnedMessageEntry } from '../utils/pinnedMessages.ts';
import { sanitizePinnedMessageEntry } from '../utils/pinnedMessages.ts';
import {
  buildContentDispositionAttachment,
  formatPersonaMarkdownExport,
  sanitizeMarkdownExportFilename,
} from '../utils/markdownExport.ts';
import type { PersonaMarkdownExportMessage } from '../utils/markdownExport.ts';
import {
  build24HourActivitySeries,
  buildDailyActivitySeries,
  buildMonthlyRollupSeries,
  buildWeeklyRollupSeries,
  computeConsecutiveDayStreak,
  computePercentageShare,
  normalizeStatsTimeframe,
  sortPersonaBreakdown,
  toTimeZoneDateKey,
} from '../utils/statsHelpers.ts';
import type {
  DailyActivityInput,
  DeviceStatBreakdown,
  HourlyActivityInput,
  ModelStatBreakdown,
  PersonaStatBreakdown,
  RecentCallSession,
  RollupActivityInput,
  StatsTimeframe,
  TurnSpeedEngineStats,
} from '../utils/statsHelpers.ts';
import { sanitizeCameoSpeaker } from '../utils/cameoMentions.ts';
import {
  formatInboundOwnRoomBlock,
  formatOutboundCameoBlock,
  MAX_INBOUND_OWN_ROOM_MESSAGES,
  MAX_OUTBOUND_CAMEO_APPEARANCES,
  sanitizeClientContinuityBlocks,
} from '../utils/cameoContinuity.ts';
import type { OwnRoomExcerptRow } from '../utils/cameoContinuity.ts';
import type { CaptionCameoSpeaker } from '../utils/cameoMentions.ts';
import {
  sanitizeRecallContext,
  sanitizeRecalledMoment,
} from '../utils/momentRecall.ts';
import {
  extractTurnTokenUsage,
  sanitizeTurnMetrics,
} from '../utils/turnMetrics.ts';
import type { TurnMetrics, TurnTokenUsageFields } from '../utils/turnMetrics.ts';
import {
  buildTextChatContents,
  buildTextDmSystemInstruction,
  DEFAULT_TEXT_CHAT_CONTEXT_WINDOW,
  MAX_TEXT_CHAT_MESSAGE_CHARS,
  parseImageDataUrl,
} from '../utils/textChat.ts';
import type { TextChatCameoContext, TextChatHistoryItem } from '../utils/textChat.ts';
import { AiCascadeError, runGeminiWithProfileCascade } from './aiCascade.ts';
import { formatHumanReadableAiError } from '../utils/aiCascadeProfiles.ts';
import {
  buildOllamaChatMessages,
  buildOllamaRequestBody,
  classifyCascadeError,
  extractOllamaReplyText,
  formatCascadeAttemptOutcome,
  formatTextDmAttemptLog,
  formatTextDmStartLog,
  formatTextDmSummaryLog,
  isCascadeTimeoutError,
  isThinkingConfigUnsupportedError,
  ModelCooldownTracker,
  OLLAMA_FALLBACK_TIMEOUT_MS,
  parseTextChatModelChain,
  resolveGeminiAttemptTimeoutMs,
  resolveOllamaFallbackConfig,
  resolveThinkingLevelForModel,
  TRANSIENT_ERROR_COOLDOWN_MS,
} from '../utils/textChatCascade.ts';
import type { TextChatFallbackKind } from '../utils/textChatCascade.ts';
import {
  formatDeviceTypeLabel,
  formatModelDisplayName,
  normalizeDeviceType,
  normalizeUsageEngine,
  normalizeUsageModel,
  sanitizeUsageTelemetryCounters,
} from '../utils/usageTracking.ts';
import {
  MAX_USAGE_SESSION_SECONDS,
  reconcileStaleUsageSessions,
  resolveSafePostgresTimeZone,
  SLEEP_STALE_USAGE_SESSION_SECONDS,
  USAGE_EFFECTIVE_SECONDS_SQL,
  USAGE_ELAPSED_SQL,
} from './usageSessions.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TextClientResolver = (customApiKey?: string | null) => {
  client: GoogleGenAI | null;
  source: 'custom' | 'env' | 'none';
};

export interface StorageRouterOptions {
  getTextClient?: TextClientResolver;
  onCallEndRecorded?: (info: {
    userId: string;
    personaId: string;
    reason: CallEndReason;
    detail?: string | null;
    endedAt: string;
    startedAt?: string | null;
  }) => void;
  onRegisterShutdown?: (hook: () => void) => void;
}

interface PersonaRow {
  id: string;
  name: string;
  avatar_color: string;
  avatar_icon: string | null;
  avatar_image_url: string | null;
  group_name: string | null;
  sidebar_note: string | null;
  vibe_prompt: string | null;
  is_locked: boolean;
  thinking_level: string | null;
  voice_fx: unknown | null;
  last_call_end?: unknown | null;
  voice_name: string;
  mode: string;
  system_instruction: string;
  sort_order: number;
  pinned: boolean;
  last_message_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PersonaTemplateRow {
  id: string;
  title: string;
  default_name: string;
  tagline: string;
  avatar_color: string;
  avatar_icon: string | null;
  avatar_image_url: string | null;
  voice_name: string;
  mode: string;
  system_instruction: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CallSummaryRow {
  id: string;
  persona_id: string;
  mode: string;
  summary: string;
  duration_seconds: number;
  message_count: number;
  start_message_id?: string | null;
  started_at?: Date | string | null;
  start_message_exists?: boolean | null;
  end_reason?: string | null;
  end_detail?: string | null;
  created_at: Date | string;
}

interface PinnedMessageRow {
  message_id: string;
  role: string;
  text: string;
  has_image: boolean;
  created_at: Date | string;
  pinned_at: Date | string;
}

interface PersonaMemorySnapshotRow {
  id: string;
  persona_id: string;
  reason: string;
  content: string;
  items_json: unknown;
  added_json: unknown;
  removed_json: unknown;
  modified_json: unknown;
  word_count: number;
  created_at: Date | string;
}

interface PersonaTodayArcRow {
  persona_id: string;
  beats_json: unknown;
  waking_day_started_at: Date | string | null;
  last_activity_at: Date | string | null;
  last_summarized_message_id: string | null;
  last_summarized_created_at: Date | string | null;
  updated_at: Date | string;
}

type SqlExecutor = Pick<ReturnType<typeof getPool>, 'query'>;

interface MessageRow {
  id: string;
  persona_id: string;
  role: string;
  text: string;
  image_data_url: string | null;
  input_mode?: string | null;
  has_image?: boolean | null;
  attachment_count?: number | null;
  meta_json: Record<string, unknown> | null;
  turn_metrics?: Record<string, unknown> | null;
  created_at: Date | string;
}

function getActiveSessionSecret(): string {
  return resolveSessionSecret({
    envSecret: process.env.SESSION_SECRET,
    hasDatabaseUrl: isDbConfigured(),
    isProduction: process.env.NODE_ENV === 'production',
  });
}

type ContinuityPool = ReturnType<typeof getPool>;

/**
 * Read-only Inbound cameo continuity: B's own room, last 6 non-divider messages within 24h.
 * Strictly `user_id`-scoped. Never mutates anything.
 */
async function loadInboundOwnRoomBlock(
  pool: ContinuityPool,
  userId: string,
  cameoPersonaId: string,
  cameoPersonaName: string
): Promise<string> {
  const res = await pool.query<{
    role: string;
    text: string;
    meta_json: Record<string, unknown> | null;
    created_at: Date | string;
  }>(
    `SELECT role, text, meta_json, created_at
     FROM (
       SELECT role, text, meta_json, created_at, id
       FROM messages
       WHERE user_id = $1
         AND persona_id = $2
         AND role IN ('user', 'model')
         AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
         AND created_at > now() - interval '24 hours'
       ORDER BY created_at DESC, id DESC
       LIMIT $3
     ) recent
     ORDER BY created_at ASC, id ASC`,
    [userId, cameoPersonaId, MAX_INBOUND_OWN_ROOM_MESSAGES]
  );
  const rows: OwnRoomExcerptRow[] = res.rows.map((row) => {
    const meta = row.meta_json && typeof row.meta_json === 'object' ? row.meta_json : {};
    return {
      role: row.role === 'user' ? 'user' : 'model',
      text: row.text,
      createdAt: row.created_at,
      cameoSpeaker:
        row.role === 'model' ? sanitizeCameoSpeaker((meta as Record<string, unknown>).cameoSpeaker) : null,
    };
  });
  return formatInboundOwnRoomBlock(rows, { selfName: cameoPersonaName });
}

/**
 * Read-only Outbound cameo continuity: B's last 6 cameo appearances in OTHER rooms within 48h,
 * each with the immediately preceding user message and optional immediate non-cameo host reaction.
 * Strictly `user_id`-scoped on messages + personas.
 */
async function loadOutboundCameoBlock(
  pool: ContinuityPool,
  userId: string,
  personaId: string,
  timeZone: string | undefined,
  options: {
    excludeRoomPersonaId?: string | null;
    lastPrivateDmAt?: Date | string | number | null;
  } = {}
): Promise<string> {
  const excludedRoomId = options.excludeRoomPersonaId?.trim() || null;
  const res = await pool.query<{
    room_persona_id: string;
    room_persona_name: string;
    reply_text: string;
    created_at: Date | string;
    user_text: string | null;
    host_followup_text: string | null;
  }>(
    `SELECT m.persona_id AS room_persona_id,
            p.name AS room_persona_name,
            m.text AS reply_text,
            m.created_at,
            prev.text AS user_text,
            CASE WHEN next_turn.role = 'model' THEN next_turn.text ELSE NULL END AS host_followup_text
     FROM messages m
     INNER JOIN personas p
       ON p.user_id = $1 AND p.id = m.persona_id
     LEFT JOIN LATERAL (
       SELECT u.text
       FROM messages u
       WHERE u.user_id = $1
         AND u.persona_id = m.persona_id
         AND u.role = 'user'
         AND COALESCE(u.meta_json->>'kind', 'message') <> 'divider'
         AND (u.created_at, u.id) < (m.created_at, m.id)
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT 1
     ) prev ON TRUE
     LEFT JOIN LATERAL (
       SELECT n.role, n.text
       FROM messages n
       WHERE n.user_id = $1
         AND n.persona_id = m.persona_id
         AND COALESCE(n.meta_json->>'kind', 'message') <> 'divider'
         AND (
           n.role = 'user'
           OR (
             n.role = 'model'
             AND (
               n.meta_json IS NULL
               OR jsonb_typeof(n.meta_json->'cameoSpeaker') IS NULL
               OR jsonb_typeof(n.meta_json->'cameoSpeaker') = 'null'
             )
           )
         )
         AND (n.created_at, n.id) > (m.created_at, m.id)
       ORDER BY n.created_at ASC, n.id ASC
       LIMIT 1
     ) next_turn ON TRUE
     WHERE m.user_id = $1
       AND m.persona_id <> $2
       AND ($4::text IS NULL OR m.persona_id <> $4)
       AND m.role = 'model'
       AND m.meta_json->'cameoSpeaker'->>'personaId' = $2
       AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
       AND m.created_at > now() - interval '48 hours'
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT $3`,
    [userId, personaId, MAX_OUTBOUND_CAMEO_APPEARANCES, excludedRoomId]
  );
  if (res.rows.length === 0) return '';
  return formatOutboundCameoBlock(
    res.rows.map((row) => ({
      roomPersonaId: row.room_persona_id,
      roomPersonaName: row.room_persona_name,
      at: row.created_at,
      userText: row.user_text,
      replyText: row.reply_text,
      hostFollowUpText: row.host_followup_text,
    })),
    {
      timeZone,
      excludeRoomPersonaId: excludedRoomId,
      lastPrivateDmAt: options.lastPrivateDmAt,
    }
  );
}

function requireAuthedDbUser(req: RequestWithAuth, res: Response): { userId: string } | null {
  if (!isDbConfigured() || !isDbConnected()) {
    res.status(503).json({ error: 'Database persistence is not enabled on this server.' });
    return null;
  }
  if (!req.authUser?.id) {
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }
  return { userId: req.authUser.id };
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Accepts a client-provided ISO createdAt only if valid and not in the future (+1 day skew). */
function sanitizeCreatedAtInput(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms > Date.now() + 86_400_000 || ms < Date.UTC(2020, 0, 1)) {
    return null;
  }
  return new Date(ms).toISOString();
}

function sanitizePersonaInput(raw: unknown, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 120)
      : `persona-${crypto.randomUUID().slice(0, 12)}`;
  const name =
    typeof obj.name === 'string' && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 60)
      : `Persona ${fallbackIndex + 1}`;
  const avatarColor =
    typeof obj.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.avatarColor)
      ? obj.avatarColor
      : AVATAR_COLOR_OPTIONS[fallbackIndex % AVATAR_COLOR_OPTIONS.length].hex;
  const avatarIcon = sanitizeAvatarIcon(obj.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(obj.avatarImageUrl);
  const groupName = normalizePersonaGroupName(obj.groupName ?? obj.group_name);
  const sidebarNote = normalizePersonaSidebarNote(obj.sidebarNote ?? obj.sidebar_note);
  const vibePrompt = normalizePersonaVibePrompt(obj.vibePrompt ?? obj.vibe_prompt);
  const isLocked = obj.isLocked === true || obj.is_locked === true;
  const thinkingLevel = toNullablePersonaThinkingLevel(obj.thinkingLevel ?? obj.thinking_level);
  const voiceFx = toNullableVoiceFx(obj.voiceFx ?? obj.voice_fx);
  const lastCallEnd = sanitizeCallEndRecord(obj.lastCallEnd ?? obj.last_call_end);
  const voiceName = isValidVoiceName(obj.voiceName) ? obj.voiceName : 'Aoede';
  const mode = obj.mode === 'duplex' ? 'duplex' : 'live';
  const systemInstruction =
    typeof obj.systemInstruction === 'string' && obj.systemInstruction.trim().length > 0
      ? obj.systemInstruction.slice(0, 64_000)
      : DEFAULT_SYSTEM_INSTRUCTIONS;
  const sortOrder =
    typeof obj.sortOrder === 'number' && Number.isFinite(obj.sortOrder)
      ? Math.floor(obj.sortOrder)
      : fallbackIndex;
  const pinned = obj.pinned === true;
  const createdAt = sanitizeCreatedAtInput(obj.createdAt);

  return {
    id,
    name,
    avatarColor,
    avatarIcon,
    avatarImageUrl,
    groupName,
    sidebarNote,
    vibePrompt,
    isLocked,
    thinkingLevel,
    voiceFx,
    lastCallEnd,
    voiceName,
    mode,
    systemInstruction,
    sortOrder,
    pinned,
    createdAt,
  };
}

function parseTimestampToDate(rawCreatedAt: unknown, rawTimestamp: unknown): Date {
  if (typeof rawCreatedAt === 'string' && rawCreatedAt.trim()) {
    const parsed = Date.parse(rawCreatedAt);
    if (Number.isFinite(parsed)) {
      return new Date(parsed);
    }
  }
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) && rawTimestamp > 0) {
    return new Date(rawTimestamp);
  }
  return new Date();
}

function sanitizeMessageInput(raw: unknown, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawRole = typeof obj.role === 'string' ? obj.role : typeof obj.speaker === 'string' ? obj.speaker : '';
  if (rawRole !== 'user' && rawRole !== 'model' && rawRole !== 'system') {
    return null;
  }
  const text = typeof obj.text === 'string' ? obj.text.slice(0, 32_000) : '';
  const createdAtDate = parseTimestampToDate(obj.createdAt, obj.timestamp);
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 140)
      : `${rawRole}-${createdAtDate.getTime()}-${fallbackIndex + 1}`;

  const rawImage =
    typeof obj.imageDataUrl === 'string'
      ? obj.imageDataUrl
      : typeof obj.imageThumbnail === 'string'
        ? obj.imageThumbnail
        : null;
  const imageDataUrl =
    rawImage && rawImage.startsWith('data:image/') && rawImage.length <= 1_500_000
      ? rawImage
      : null;

  if (!text.trim() && !imageDataUrl) {
    return null;
  }

  const rawInputMode =
    typeof obj.inputMode === 'string'
      ? obj.inputMode.trim().toLowerCase()
      : typeof obj.input_mode === 'string'
        ? obj.input_mode.trim().toLowerCase()
        : '';
  const inputMode: 'voice' | 'text' | null =
    rawInputMode === 'voice' || rawInputMode === 'text' ? rawInputMode : null;
  const rawAttachmentCount = Number(obj.attachmentCount ?? obj.attachment_count ?? 0);
  const hasImage = Boolean(imageDataUrl) || obj.hasImage === true || obj.has_image === true;
  const attachmentCount = Math.max(
    hasImage ? 1 : 0,
    Number.isFinite(rawAttachmentCount) ? Math.min(20, Math.max(0, Math.floor(rawAttachmentCount))) : 0
  );

  const metaJson: Record<string, unknown> = {
    kind: obj.kind === 'divider' || rawRole === 'system' ? 'divider' : 'message',
  };
  if (obj.interrupted === true) metaJson.interrupted = true;
  if (obj.grounded === true) metaJson.grounded = true;
  if (inputMode) metaJson.inputMode = inputMode;
  if (typeof obj.transcriptId === 'string' && obj.transcriptId.trim()) {
    metaJson.transcriptId = obj.transcriptId.trim().slice(0, 140);
  }
  const linkPreview = sanitizeCaptionLinkPreview(obj.linkPreview);
  if (linkPreview) {
    metaJson.linkPreview = linkPreview;
  }
  if (typeof obj.model === 'string' && obj.model.trim()) {
    metaJson.model = obj.model.trim().slice(0, 120);
  }
  if (obj.fallback === 'ollama') {
    metaJson.fallback = 'ollama';
  }
  if (rawRole === 'model') {
    const cameoSpeaker = sanitizeCameoSpeaker(obj.cameoSpeaker);
    if (cameoSpeaker) {
      metaJson.cameoSpeaker = cameoSpeaker;
    }
  }
  if (rawRole === 'user' || metaJson.kind === 'divider') {
    const recalledMoment = sanitizeRecalledMoment(obj.recalledMoment);
    if (recalledMoment) {
      metaJson.recalledMoment = recalledMoment;
    }
  }

  const turnMetrics =
    rawRole === 'model' ? sanitizeTurnMetrics(obj.turnMetrics) : null;

  return {
    id,
    role: rawRole,
    text,
    imageDataUrl,
    inputMode,
    hasImage,
    attachmentCount,
    metaJson,
    turnMetrics,
    createdAtDate,
  };
}

function mapMessageRowToCaption(row: MessageRow): CaptionEntry {
  const createdAtDate = new Date(row.created_at);
  const timestamp = Number.isFinite(createdAtDate.getTime()) ? createdAtDate.getTime() : Date.now();
  const meta = row.meta_json && typeof row.meta_json === 'object' ? row.meta_json : {};
  const speaker: CaptionSpeaker =
    row.role === 'user' || row.role === 'model' || row.role === 'system' ? row.role : 'model';
  const rawInputMode = row.input_mode ?? (typeof meta.inputMode === 'string' ? meta.inputMode : null);
  const inputMode: CaptionInputMode | undefined =
    rawInputMode === 'voice' || rawInputMode === 'text' ? rawInputMode : undefined;
  const kind: 'message' | 'divider' =
    meta.kind === 'divider' || speaker === 'system' ? 'divider' : 'message';
  const linkPreview = sanitizeCaptionLinkPreview(meta.linkPreview);
  const model =
    typeof meta.model === 'string' && meta.model.trim() ? meta.model.trim().slice(0, 120) : undefined;
  const fallback: TextChatFallbackKind | undefined =
    meta.fallback === 'ollama' ? 'ollama' : undefined;
  const cameoSpeaker =
    speaker === 'model' ? sanitizeCameoSpeaker(meta.cameoSpeaker) : null;
  const recalledMoment =
    speaker === 'user' || kind === 'divider'
      ? sanitizeRecalledMoment(meta.recalledMoment)
      : null;
  const turnMetrics =
    speaker === 'model' ? sanitizeTurnMetrics(row.turn_metrics) : null;

  return {
    id: row.id,
    ...(typeof meta.transcriptId === 'string' ? { transcriptId: meta.transcriptId } : {}),
    speaker,
    text: row.text,
    timestamp,
    createdAt: createdAtDate.toISOString(),
    isFinal: true,
    ...(meta.interrupted === true ? { interrupted: true } : {}),
    ...(meta.grounded === true ? { grounded: true } : {}),
    ...(row.has_image === true || Boolean(row.image_data_url) ? { hasImage: true } : {}),
    ...(row.image_data_url ? { imageThumbnail: row.image_data_url } : {}),
    ...(linkPreview ? { linkPreview } : {}),
    ...(inputMode ? { inputMode } : {}),
    ...(model ? { model } : {}),
    ...(fallback ? { fallback } : {}),
    ...(cameoSpeaker ? { cameoSpeaker } : {}),
    ...(recalledMoment ? { recalledMoment } : {}),
    ...(turnMetrics ? { turnMetrics } : {}),
    kind,
  };
}

function toDeterministicUuid(rawId: string, namespaceSeed: string): string {
  const trimmed = rawId.trim();
  if (UUID_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const digest = crypto.createHash('sha256').update(namespaceSeed).digest();
  // Format first 16 bytes into RFC 4122 v4/v5-shaped UUID
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function sanitizeSyncedSettingsPatch(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  if (obj.liveModel !== undefined) {
    patch.liveModel = normalizeLiveModelId(obj.liveModel);
  }
  if (typeof obj.googleSearchEnabled === 'boolean') {
    patch.googleSearchEnabled = obj.googleSearchEnabled;
  }
  if (typeof obj.pushToTalkEnabled === 'boolean') {
    patch.pushToTalkEnabled = obj.pushToTalkEnabled;
  }
  if (typeof obj.callChimesEnabled === 'boolean') {
    patch.callChimesEnabled = obj.callChimesEnabled;
  }
  if (typeof obj.alwaysShowTelemetry === 'boolean') {
    patch.alwaysShowTelemetry = obj.alwaysShowTelemetry;
  }
  if (typeof obj.todayArcEnabled === 'boolean') {
    patch.todayArcEnabled = obj.todayArcEnabled;
  }
  if (typeof obj.todayArcMidCallRefreshEnabled === 'boolean') {
    patch.todayArcMidCallRefreshEnabled = obj.todayArcMidCallRefreshEnabled;
  }
  if (typeof obj.aiVolume === 'number' && Number.isFinite(obj.aiVolume)) {
    patch.aiVolume = clampAiVolume(obj.aiVolume, AI_VOLUME_DEFAULT);
  }
  if (typeof obj.activePersonaId === 'string' && obj.activePersonaId.trim()) {
    patch.activePersonaId = obj.activePersonaId.trim().slice(0, 120);
  }
  // Explicitly omit micDeviceId (stays per-device in localStorage) and customApiKey (handled separately via AES-256-GCM)
  return patch;
}

export function createStorageRouter(options: StorageRouterOptions = {}): express.Router {
  const router = express.Router();
  const inFlightConsolidations = new Set<string>();
  const inFlightTodayArcCheckpoints = new Set<string>();
  const resetEpochByKey = new Map<string, number>();
  const todayArcMutationEpochByKey = new Map<string, number>();
  const textChatCooldowns = new ModelCooldownTracker();
  const semanticIndexer = createSemanticIndexer();
  options.onRegisterShutdown?.(() => {
    semanticIndexer.shutdown();
  });

  function bumpTodayArcMutationEpoch(lockKey: string): void {
    todayArcMutationEpochByKey.set(lockKey, (todayArcMutationEpochByKey.get(lockKey) ?? 0) + 1);
  }

  function mapTodayArcRow(
    row: PersonaTodayArcRow | undefined | null,
    personaId: string
  ): PersonaTodayArcState {
    if (!row) {
      return createEmptyTodayArcState(personaId);
    }
    return sanitizeTodayArcState(
      {
        personaId: row.persona_id || personaId,
        beats: row.beats_json,
        wakingDayStartedAt: toIsoOrNull(row.waking_day_started_at),
        lastActivityAt: toIsoOrNull(row.last_activity_at),
        lastSummarizedMessageId: row.last_summarized_message_id,
        lastSummarizedCreatedAt: toIsoOrNull(row.last_summarized_created_at),
        updatedAt: toIsoOrNull(row.updated_at),
      },
      personaId
    );
  }

  function mapPersonaTemplateRow(row: PersonaTemplateRow): CustomPersonaTemplate {
    const avatarIcon = sanitizeAvatarIcon(row.avatar_icon);
    const avatarImageUrl = sanitizeAvatarImageUrl(row.avatar_image_url);
    return {
      id: row.id,
      title: row.title,
      defaultName: row.default_name,
      tagline: row.tagline ?? '',
      avatarColor: row.avatar_color,
      ...(avatarIcon ? { avatarIcon } : {}),
      ...(avatarImageUrl ? { avatarImageUrl } : {}),
      voiceName: isValidVoiceName(row.voice_name) ? row.voice_name : 'Aoede',
      mode: row.mode === 'duplex' ? 'duplex' : 'live',
      systemInstruction: row.system_instruction,
      createdAt: toIsoOrNull(row.created_at),
      updatedAt: toIsoOrNull(row.updated_at),
      isCustom: true,
    };
  }

  function mapCallSummaryRow(row: CallSummaryRow): CallSummaryEntry {
    const createdAtDate = new Date(row.created_at);
    const startMessageId =
      typeof row.start_message_id === 'string' && row.start_message_id.trim().length > 0
        ? row.start_message_id.trim().slice(0, 140)
        : null;
    const startedAt = toIsoOrNull(row.started_at);
    const startMessageAvailable =
      startMessageId === null
        ? false
        : typeof row.start_message_exists === 'boolean'
          ? row.start_message_exists
          : true;
    const endReason =
      typeof row.end_reason === 'string' && row.end_reason.trim().length > 0
        ? normalizeCallEndReason(row.end_reason)
        : null;
    const endDetail = sanitizeCallEndDetail(row.end_detail);

    return {
      id: row.id,
      personaId: row.persona_id,
      mode: row.mode === 'duplex' ? ('duplex' as const) : ('live' as const),
      summary: row.summary,
      durationSeconds: Math.max(0, Number(row.duration_seconds) || 0),
      messageCount: Math.max(0, Number(row.message_count) || 0),
      createdAt: Number.isFinite(createdAtDate.getTime())
        ? createdAtDate.toISOString()
        : new Date().toISOString(),
      startMessageId,
      startedAt,
      startMessageAvailable,
      ...(endReason ? { endReason } : {}),
      ...(endDetail ? { endDetail } : {}),
    };
  }

  function mapPinnedMessageRow(row: PinnedMessageRow): PinnedMessageEntry {
    const createdAt = toIsoOrNull(row.created_at) ?? new Date().toISOString();
    const pinnedAt = toIsoOrNull(row.pinned_at) ?? createdAt;
    return {
      id: row.message_id,
      messageId: row.message_id,
      role: row.role === 'user' ? 'user' : 'model',
      text: row.text,
      hasImage: Boolean(row.has_image),
      createdAt,
      pinnedAt,
    };
  }

  function mapPersonaMemorySnapshotRow(row: PersonaMemorySnapshotRow): PersonaMemorySnapshot | null {
    return sanitizeMemorySnapshot(
      {
        id: row.id,
        persona_id: row.persona_id,
        reason: row.reason,
        content: row.content,
        items_json: row.items_json,
        added_json: row.added_json,
        removed_json: row.removed_json,
        modified_json: row.modified_json,
        word_count: row.word_count,
        created_at: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
      },
      row.persona_id
    );
  }

  async function fetchPersonaMemorySnapshots(
    executor: SqlExecutor,
    userId: string,
    personaId: string
  ): Promise<PersonaMemorySnapshot[]> {
    const res = await executor.query<PersonaMemorySnapshotRow>(
      `SELECT id, persona_id, reason, content, items_json, added_json, removed_json, modified_json, word_count, created_at
       FROM persona_memory_snapshots
       WHERE user_id = $1 AND persona_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [userId, personaId, MAX_MEMORY_SNAPSHOTS]
    );
    return res.rows
      .map(mapPersonaMemorySnapshotRow)
      .filter((snap): snap is PersonaMemorySnapshot => snap !== null);
  }

  async function recordPersonaMemorySnapshot(
    executor: SqlExecutor,
    params: {
      userId: string;
      personaId: string;
      reason: MemorySnapshotReason;
      prevContent: string;
      prevItems: MemoryItem[];
      nextItems: MemoryItem[];
      compactedIds?: Iterable<string>;
      source?: 'consolidation' | 'manual' | 'restore';
      forceRecord?: boolean;
    }
  ): Promise<string | null> {
    const diff = diffMemoryItems(params.prevItems, params.nextItems, {
      compactedIds: params.compactedIds,
      source: params.source,
    });
    if (!diff.hasChanges && !params.forceRecord) {
      return null;
    }

    const storedItems = sanitizeMemoryItems(params.prevItems);
    const storedContent =
      typeof params.prevContent === 'string' && params.prevContent.trim().length > 0
        ? params.prevContent
        : serializeMemoryItemsToContent(storedItems, MAX_PERSONA_MEMORY_CHARS);
    const wordCount = countWords(storedContent);
    const snapshotId = crypto.randomUUID();

    await executor.query(
      `INSERT INTO persona_memory_snapshots (
         id, user_id, persona_id, reason, content, items_json,
         added_json, removed_json, modified_json, word_count, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, NOW())`,
      [
        snapshotId,
        params.userId,
        params.personaId,
        params.reason,
        storedContent,
        JSON.stringify(storedItems),
        JSON.stringify(diff.added),
        JSON.stringify(diff.removed),
        JSON.stringify(diff.modified),
        wordCount,
      ]
    );

    // Keep strictly the latest MAX_MEMORY_SNAPSHOTS (15) snapshots per persona — zero table bloat
    await executor.query(
      `DELETE FROM persona_memory_snapshots
       WHERE user_id = $1
         AND persona_id = $2
         AND id NOT IN (
           SELECT id
           FROM persona_memory_snapshots
           WHERE user_id = $1 AND persona_id = $2
           ORDER BY created_at DESC, id DESC
           LIMIT $3
         )`,
      [params.userId, params.personaId, MAX_MEMORY_SNAPSHOTS]
    );

    return snapshotId;
  }

  // ---- SSRF-Safe Link Preview Reader ----

  router.post('/links/preview', async (req: RequestWithAuth, res: Response) => {
    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ ok: false, error: 'A valid http or https URL is required.' });
      return;
    }

    const rateLimitKey = req.authUser?.id ?? req.ip ?? 'local';
    try {
      const result = await fetchSafeLinkPreview(rawUrl, { rateLimitKey });
      if (!result.ok) {
        res.status(result.status).json({ ok: false, error: result.error });
        return;
      }
      res.json({
        ok: true,
        preview: result.preview,
      });
    } catch {
      res.status(502).json({ ok: false, error: 'Could not read link preview.' });
    }
  });

  // ---- Personas CRUD ----

  async function verifyUserPasswordForLockedAction(
    executor: SqlExecutor,
    userId: string,
    rawPassword: unknown,
    actionLabel: string
  ): Promise<
    | { ok: true }
    | {
        ok: false;
        status: 423 | 429;
        code: 'PERSONA_LOCKED' | 'INVALID_PASSWORD' | 'RATE_LIMITED';
        error: string;
        retryAfterSec?: number;
      }
  > {
    if (typeof rawPassword !== 'string' || rawPassword.length === 0) {
      return {
        ok: false,
        status: 423,
        code: 'PERSONA_LOCKED',
        error: `This persona is locked. Enter your password to ${actionLabel}.`,
      };
    }

    const rate = checkLockedPersonaPasswordRateLimit(userId);
    if (!rate.allowed) {
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        error: 'Too many password attempts. Please wait a few minutes and try again.',
        retryAfterSec: rate.retryAfterSec,
      };
    }

    const userRes = await executor.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    const passwordHash = userRes.rows[0]?.password_hash;
    const valid = passwordHash ? await verifyPassword(rawPassword, passwordHash) : false;
    if (!valid) {
      return {
        ok: false,
        status: 423,
        code: 'INVALID_PASSWORD',
        error: 'Incorrect password. Please try again.',
      };
    }
    resetLockedPersonaPasswordRateLimit(userId);
    return { ok: true };
  }

  router.get('/personas', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      // Reconcile any abandoned heartbeat sessions before reading personas so silent
      // disconnects immediately surface `heartbeat_timeout` on reopen.
      await reconcileStaleUsageSessions(pool, auth.userId).catch(() => {});
      const personasRes = await pool.query<PersonaRow>(
        `SELECT id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, last_call_end, voice_name, mode, system_instruction, sort_order, pinned, last_message_at, created_at, updated_at
         FROM personas
         WHERE user_id = $1
         ORDER BY pinned DESC, GREATEST(COALESCE(last_message_at, created_at), created_at) DESC, updated_at DESC, sort_order ASC, created_at ASC`,
        [auth.userId]
      );

      if (personasRes.rows.length === 0) {
        res.json({ personas: [], isEmptyAccount: true });
        return;
      }

      const [messagesRes, countsRes] = await Promise.all([
        pool.query<MessageRow>(
          `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
           FROM (
             SELECT
               id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at,
               ROW_NUMBER() OVER (PARTITION BY persona_id ORDER BY created_at DESC, id DESC) AS rn
             FROM messages
             WHERE user_id = $1
           ) ranked
           WHERE rn <= 300
           ORDER BY created_at ASC, id ASC`,
          [auth.userId]
        ),
        pool.query<{ persona_id: string; non_divider_count: number }>(
          `SELECT
             persona_id,
             COUNT(*) FILTER (
               WHERE role IN ('user', 'model')
                 AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
             )::int AS non_divider_count
           FROM messages
           WHERE user_id = $1
           GROUP BY persona_id`,
          [auth.userId]
        ),
      ]);

      const messagesByPersona = new Map<string, ReturnType<typeof mapMessageRowToCaption>[]>();
      for (const row of messagesRes.rows) {
        const list = messagesByPersona.get(row.persona_id) ?? [];
        list.push(mapMessageRowToCaption(row));
        messagesByPersona.set(row.persona_id, list);
      }

      const countByPersona = new Map<string, number>();
      for (const row of countsRes.rows) {
        countByPersona.set(row.persona_id, Math.max(0, Number(row.non_divider_count) || 0));
      }

      const personas = personasRes.rows.map((p) => {
        const lastMsgDate = p.last_message_at ? new Date(p.last_message_at) : null;
        const updatedDate = new Date(p.updated_at);
        const avatarIcon = sanitizeAvatarIcon(p.avatar_icon);
        const avatarImageUrl = sanitizeAvatarImageUrl(p.avatar_image_url);
        const groupName = normalizePersonaGroupName(p.group_name);
        const sidebarNote = normalizePersonaSidebarNote(p.sidebar_note);
        const vibePrompt = normalizePersonaVibePrompt(p.vibe_prompt);
        const isLocked = Boolean(p.is_locked);
        const thinkingLevel = toNullablePersonaThinkingLevel(p.thinking_level);
        const voiceFx = toNullableVoiceFx(p.voice_fx);
        const lastCallEnd = sanitizeCallEndRecord(p.last_call_end);
        const captions = messagesByPersona.get(p.id) ?? [];
        const loadedCount = countNonDividerCaptions(captions);
        const totalMessageCount = Math.max(loadedCount, countByPersona.get(p.id) ?? 0);
        const hasOlderMessages = totalMessageCount > loadedCount;
        return {
          id: p.id,
          name: p.name,
          avatarColor: p.avatar_color,
          ...(avatarIcon ? { avatarIcon } : {}),
          ...(avatarImageUrl ? { avatarImageUrl } : {}),
          ...(groupName ? { groupName } : {}),
          ...(sidebarNote ? { sidebarNote } : {}),
          ...(vibePrompt ? { vibePrompt } : {}),
          isLocked,
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(voiceFx ? { voiceFx } : {}),
          ...(lastCallEnd ? { lastCallEnd } : {}),
          voiceName: isValidVoiceName(p.voice_name) ? p.voice_name : 'Aoede',
          mode: p.mode === 'duplex' ? 'duplex' : 'live',
          systemInstruction: p.system_instruction,
          captions,
          totalMessageCount,
          hasOlderMessages,
          resumptionHandle: null,
          pinned: Boolean(p.pinned),
          lastMessageAt:
            lastMsgDate && Number.isFinite(lastMsgDate.getTime())
              ? lastMsgDate.toISOString()
              : null,
          updatedAt: Number.isFinite(updatedDate.getTime()) ? updatedDate.toISOString() : null,
          createdAt: toIsoOrNull(p.created_at),
          sortOrder: p.sort_order,
        };
      });

      res.json({ personas, isEmptyAccount: false });
    } catch {
      res.status(500).json({ error: 'Failed to load personas from database.' });
    }
  });

  router.post('/personas', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const clean = sanitizePersonaInput(req.body, 0);
    if (!clean) {
      res.status(400).json({ error: 'Invalid persona payload.' });
      return;
    }

    try {
      const pool = getPool();
      const existingLockRes = await pool.query<{ is_locked: boolean }>(
        'SELECT is_locked FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, clean.id]
      );
      if (existingLockRes.rows[0]?.is_locked) {
        res.status(423).json({
          error: 'This persona is locked. Enter your password or unlock it before overwriting.',
          code: 'PERSONA_LOCKED',
        });
        return;
      }

      const insertRes = await pool.query<{ created_at: Date | string; is_locked: boolean }>(
        `INSERT INTO personas (id, user_id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, voice_name, mode, system_instruction, sort_order, pinned, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, COALESCE($18::timestamptz, NOW()))
         ON CONFLICT (user_id, id) DO UPDATE SET
           name = EXCLUDED.name,
           avatar_color = EXCLUDED.avatar_color,
           avatar_icon = EXCLUDED.avatar_icon,
           avatar_image_url = EXCLUDED.avatar_image_url,
           group_name = EXCLUDED.group_name,
           sidebar_note = EXCLUDED.sidebar_note,
           vibe_prompt = EXCLUDED.vibe_prompt,
           thinking_level = EXCLUDED.thinking_level,
           voice_fx = EXCLUDED.voice_fx,
           voice_name = EXCLUDED.voice_name,
           mode = EXCLUDED.mode,
           system_instruction = EXCLUDED.system_instruction,
           sort_order = EXCLUDED.sort_order,
           pinned = EXCLUDED.pinned,
           updated_at = NOW()
         RETURNING created_at, is_locked`,
        [
          clean.id,
          auth.userId,
          clean.name,
          clean.avatarColor,
          clean.avatarIcon,
          clean.avatarImageUrl,
          clean.groupName,
          clean.sidebarNote,
          clean.vibePrompt,
          clean.isLocked,
          clean.thinkingLevel,
          clean.voiceFx ? JSON.stringify(clean.voiceFx) : null,
          clean.voiceName,
          clean.mode,
          clean.systemInstruction,
          clean.sortOrder,
          clean.pinned,
          clean.createdAt,
        ]
      );

      res.status(201).json({
        persona: {
          ...clean,
          isLocked: Boolean(insertRes.rows[0]?.is_locked ?? clean.isLocked),
          captions: [],
          totalMessageCount: 0,
          hasOlderMessages: false,
          resumptionHandle: null,
          lastMessageAt: null,
          updatedAt: new Date().toISOString(),
          createdAt: toIsoOrNull(insertRes.rows[0]?.created_at) ?? clean.createdAt,
        },
      });
    } catch {
      res.status(500).json({ error: 'Failed to save persona.' });
    }
  });

  async function handleUpdatePersona(req: RequestWithAuth, res: Response): Promise<void> {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    try {
      const pool = getPool();
      const existingRes = await pool.query<PersonaRow>(
        `SELECT id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, voice_name, mode, system_instruction, sort_order, pinned, created_at
         FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1`,
        [auth.userId, personaId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        const created = sanitizePersonaInput({ ...body, id: personaId }, 0);
        if (!created) {
          res.status(404).json({ error: 'Persona not found.' });
          return;
        }
        const insertRes = await pool.query<{ created_at: Date | string }>(
          `INSERT INTO personas (id, user_id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, voice_name, mode, system_instruction, sort_order, pinned, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, COALESCE($18::timestamptz, NOW()))
           RETURNING created_at`,
          [
            created.id,
            auth.userId,
            created.name,
            created.avatarColor,
            created.avatarIcon,
            created.avatarImageUrl,
            created.groupName,
            created.sidebarNote,
            created.vibePrompt,
            created.isLocked,
            created.thinkingLevel,
            created.voiceFx ? JSON.stringify(created.voiceFx) : null,
            created.voiceName,
            created.mode,
            created.systemInstruction,
            created.sortOrder,
            created.pinned,
            created.createdAt,
          ]
        );
        res.json({
          ok: true,
          id: created.id,
          pinned: created.pinned,
          groupName: created.groupName,
          sidebarNote: created.sidebarNote,
          vibePrompt: created.vibePrompt,
          isLocked: created.isLocked,
          thinkingLevel: created.thinkingLevel,
          voiceFx: created.voiceFx,
          createdAt: toIsoOrNull(insertRes.rows[0]?.created_at) ?? created.createdAt,
        });
        return;
      }

      const existingLocked = Boolean(existing.is_locked);
      const isLockedProvided = typeof body.isLocked === 'boolean';
      const nextIsLocked = isLockedProvided ? (body.isLocked as boolean) : existingLocked;

      const nextName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 60)
          : existing.name;
      const nextColor =
        typeof body.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.avatarColor)
          ? body.avatarColor
          : existing.avatar_color;
      const nextAvatarIcon =
        'avatarIcon' in body ? sanitizeAvatarIcon(body.avatarIcon) : sanitizeAvatarIcon(existing.avatar_icon);
      const nextAvatarImageUrl =
        'avatarImageUrl' in body
          ? sanitizeAvatarImageUrl(body.avatarImageUrl)
          : sanitizeAvatarImageUrl(existing.avatar_image_url);
      const nextGroupName =
        'groupName' in body
          ? normalizePersonaGroupName(body.groupName)
          : 'group_name' in body
            ? normalizePersonaGroupName(body.group_name)
            : normalizePersonaGroupName(existing.group_name);
      const nextSidebarNote =
        'sidebarNote' in body
          ? normalizePersonaSidebarNote(body.sidebarNote)
          : 'sidebar_note' in body
            ? normalizePersonaSidebarNote(body.sidebar_note)
            : normalizePersonaSidebarNote(existing.sidebar_note);
      const nextVibePrompt =
        'vibePrompt' in body
          ? body.vibePrompt === undefined
            ? normalizePersonaVibePrompt(existing.vibe_prompt)
            : normalizePersonaVibePrompt(body.vibePrompt)
          : 'vibe_prompt' in body
            ? body.vibe_prompt === undefined
              ? normalizePersonaVibePrompt(existing.vibe_prompt)
              : normalizePersonaVibePrompt(body.vibe_prompt)
            : normalizePersonaVibePrompt(existing.vibe_prompt);
      const nextThinkingLevel =
        'thinkingLevel' in body
          ? body.thinkingLevel === undefined
            ? toNullablePersonaThinkingLevel(existing.thinking_level)
            : toNullablePersonaThinkingLevel(body.thinkingLevel)
          : 'thinking_level' in body
            ? body.thinking_level === undefined
              ? toNullablePersonaThinkingLevel(existing.thinking_level)
              : toNullablePersonaThinkingLevel(body.thinking_level)
            : toNullablePersonaThinkingLevel(existing.thinking_level);
      const existingVoiceFx = toNullableVoiceFx(existing.voice_fx);
      const nextVoiceFx =
        'voiceFx' in body
          ? body.voiceFx === undefined
            ? existingVoiceFx
            : toNullableVoiceFx(body.voiceFx)
          : 'voice_fx' in body
            ? body.voice_fx === undefined
              ? existingVoiceFx
              : toNullableVoiceFx(body.voice_fx)
            : existingVoiceFx;
      const nextVoice =
        body.voiceName !== undefined && isValidVoiceName(body.voiceName)
          ? body.voiceName
          : existing.voice_name;
      const nextMode =
        body.mode !== undefined ? (body.mode === 'duplex' ? 'duplex' : 'live') : existing.mode;
      const nextInstruction =
        typeof body.systemInstruction === 'string' && body.systemInstruction.trim()
          ? body.systemInstruction.slice(0, 64_000)
          : existing.system_instruction;
      const nextSortOrder =
        typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
          ? Math.floor(body.sortOrder)
          : existing.sort_order;
      const nextPinned = typeof body.pinned === 'boolean' ? body.pinned : Boolean(existing.pinned);

      // Require password when unlocking (true -> false) OR modifying protected identity/prompt fields
      // on an is_locked = true persona. Lock-safe fields (pinned, groupName, sidebarNote, sortOrder,
      // voiceFx, thinkingLevel, isLocked: true) remain zero-prompt.
      if (existingLocked) {
        const isUnlocking = isLockedProvided && nextIsLocked === false;
        const isProtectedEdit = hasProtectedLockedPersonaFieldChange(
          {
            name: existing.name,
            systemInstruction: existing.system_instruction,
            voiceName: existing.voice_name,
            mode: existing.mode,
            avatarColor: existing.avatar_color,
            avatarIcon: sanitizeAvatarIcon(existing.avatar_icon),
            avatarImageUrl: sanitizeAvatarImageUrl(existing.avatar_image_url),
            vibePrompt: normalizePersonaVibePrompt(existing.vibe_prompt),
          },
          {
            name: nextName,
            systemInstruction: nextInstruction,
            voiceName: nextVoice,
            mode: nextMode,
            avatarColor: nextColor,
            avatarIcon: nextAvatarIcon,
            avatarImageUrl: nextAvatarImageUrl,
            vibePrompt: nextVibePrompt,
          }
        );
        if (isUnlocking || isProtectedEdit) {
          const verify = await verifyUserPasswordForLockedAction(
            pool,
            auth.userId,
            body.password,
            isUnlocking ? 'unlock this persona' : 'save prompt or identity changes'
          );
          if (!verify.ok) {
            if (verify.status === 429 && verify.retryAfterSec) {
              res.setHeader('Retry-After', String(verify.retryAfterSec));
            }
            res.status(verify.status).json({ error: verify.error, code: verify.code });
            return;
          }
        }
      }

      // Keep last_message_at strictly message-driven; only bump updated_at when non-pin fields change
      const hasContentChange =
        nextName !== existing.name ||
        nextColor !== existing.avatar_color ||
        nextAvatarIcon !== sanitizeAvatarIcon(existing.avatar_icon) ||
        nextAvatarImageUrl !== sanitizeAvatarImageUrl(existing.avatar_image_url) ||
        nextGroupName !== normalizePersonaGroupName(existing.group_name) ||
        nextSidebarNote !== normalizePersonaSidebarNote(existing.sidebar_note) ||
        nextVibePrompt !== normalizePersonaVibePrompt(existing.vibe_prompt) ||
        nextIsLocked !== existingLocked ||
        nextThinkingLevel !== toNullablePersonaThinkingLevel(existing.thinking_level) ||
        !areVoiceFxEqual(nextVoiceFx, existingVoiceFx) ||
        nextVoice !== existing.voice_name ||
        nextMode !== existing.mode ||
        nextInstruction !== existing.system_instruction ||
        nextSortOrder !== existing.sort_order;

      await pool.query(
        hasContentChange
          ? `UPDATE personas
             SET name = $3, avatar_color = $4, avatar_icon = $5, avatar_image_url = $6,
                 group_name = $7, sidebar_note = $8, vibe_prompt = $9, is_locked = $10,
                 thinking_level = $11, voice_fx = $12::jsonb, voice_name = $13, mode = $14,
                 system_instruction = $15, sort_order = $16, pinned = $17, updated_at = NOW()
             WHERE user_id = $1 AND id = $2`
          : `UPDATE personas
             SET pinned = $3
             WHERE user_id = $1 AND id = $2`,
        hasContentChange
          ? [
              auth.userId,
              personaId,
              nextName,
              nextColor,
              nextAvatarIcon,
              nextAvatarImageUrl,
              nextGroupName,
              nextSidebarNote,
              nextVibePrompt,
              nextIsLocked,
              nextThinkingLevel,
              nextVoiceFx ? JSON.stringify(nextVoiceFx) : null,
              nextVoice,
              nextMode,
              nextInstruction,
              nextSortOrder,
              nextPinned,
            ]
          : [auth.userId, personaId, nextPinned]
      );

      let memoryUpdated = false;
      let updatedMemoryPayload:
        | {
            personaId: string;
            content: string;
            items: MemoryItem[];
            memoryEnabled: boolean;
            autoUpdate: boolean;
            useGlobalMemory: boolean;
            injectRecaps: boolean;
            updatedAt: string | null;
          }
        | undefined;
      let updatedSummariesPayload: CallSummaryEntry[] | undefined;

      // When a persona is renamed, safely rewrite standalone references to the old name
      // inside that persona's living memory and call recaps so history stays consistent.
      if (nextName !== existing.name) {
        const [memRes, sumRes] = await Promise.all([
          pool.query<{
            content: string;
            items_json: unknown;
            memory_enabled: boolean;
            auto_update: boolean;
            use_global_memory: boolean;
            inject_recaps: boolean;
            updated_at: Date | string;
          }>(
            `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
             FROM persona_memory
             WHERE user_id = $1 AND persona_id = $2
             LIMIT 1`,
            [auth.userId, personaId]
          ),
          pool.query<CallSummaryRow>(
            `SELECT
               cs.id,
               cs.persona_id,
               cs.mode,
               cs.summary,
               cs.duration_seconds,
               cs.message_count,
               cs.start_message_id,
               cs.started_at,
               cs.end_reason,
               cs.end_detail,
               (m.id IS NOT NULL) AS start_message_exists,
               cs.created_at
             FROM call_summaries cs
             LEFT JOIN messages m
               ON m.user_id = cs.user_id
              AND m.persona_id = cs.persona_id
              AND m.id = cs.start_message_id
              AND m.role IN ('user', 'model')
              AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
             WHERE cs.user_id = $1 AND cs.persona_id = $2
             ORDER BY cs.created_at DESC
             LIMIT 50`,
            [auth.userId, personaId]
          ),
        ]);

        const memRow = memRes.rows[0];
        if (memRow && (memRow.content || Array.isArray(memRow.items_json))) {
          const resolvedItems = resolveMemoryItems(
            memRow.items_json,
            memRow.content,
            toIsoOrNull(memRow.updated_at)
          );
          const rewrittenItemsRes = rewritePersonaNameInMemoryItems(
            resolvedItems,
            existing.name,
            nextName
          );
          const rewrittenMem =
            resolvedItems.length > 0
              ? rewrittenItemsRes.content
              : rewritePersonaNameInMemoryText(memRow.content, existing.name, nextName);
          if (rewrittenItemsRes.changed || rewrittenMem !== memRow.content) {
            await recordPersonaMemorySnapshot(pool, {
              userId: auth.userId,
              personaId,
              reason: 'edit',
              prevContent: memRow.content,
              prevItems: resolvedItems,
              nextItems: rewrittenItemsRes.items,
              source: 'manual',
            });
            const savedMemRes = await pool.query<{ updated_at: Date | string }>(
              `UPDATE persona_memory
               SET content = $3, items_json = $4::jsonb, updated_at = NOW()
               WHERE user_id = $1 AND persona_id = $2
               RETURNING updated_at`,
              [auth.userId, personaId, rewrittenMem, JSON.stringify(rewrittenItemsRes.items)]
            );
            memoryUpdated = true;
            updatedMemoryPayload = {
              personaId,
              content: rewrittenMem,
              items: rewrittenItemsRes.items,
              memoryEnabled: memRow.memory_enabled !== false,
              autoUpdate: Boolean(memRow.auto_update),
              useGlobalMemory: Boolean(memRow.use_global_memory),
              injectRecaps: Boolean(memRow.inject_recaps),
              updatedAt:
                toIsoOrNull(savedMemRes.rows[0]?.updated_at) ??
                toIsoOrNull(memRow.updated_at),
            };
          }
        }

        if (sumRes.rows.length > 0) {
          let anySummaryChanged = false;
          const mappedSummaries: CallSummaryEntry[] = [];
          for (const row of sumRes.rows) {
            const rewrittenSum = rewritePersonaNameInMemoryText(
              row.summary,
              existing.name,
              nextName
            );
            if (rewrittenSum !== row.summary) {
              await pool.query(
                `UPDATE call_summaries
                 SET summary = $3
                 WHERE id = $1 AND user_id = $2 AND persona_id = $4`,
                [row.id, auth.userId, rewrittenSum, personaId]
              );
              anySummaryChanged = true;
              mappedSummaries.push(mapCallSummaryRow({ ...row, summary: rewrittenSum }));
            } else {
              mappedSummaries.push(mapCallSummaryRow(row));
            }
          }
          if (anySummaryChanged) {
            memoryUpdated = true;
            updatedSummariesPayload = mappedSummaries;
          }
        }
      }

      res.json({
        ok: true,
        id: personaId,
        pinned: nextPinned,
        groupName: nextGroupName,
        sidebarNote: nextSidebarNote,
        vibePrompt: nextVibePrompt,
        isLocked: nextIsLocked,
        thinkingLevel: nextThinkingLevel,
        voiceFx: nextVoiceFx,
        createdAt: toIsoOrNull(existing.created_at),
        ...(memoryUpdated ? { memoryUpdated: true } : {}),
        ...(updatedMemoryPayload ? { memory: updatedMemoryPayload } : {}),
        ...(updatedSummariesPayload ? { summaries: updatedSummariesPayload } : {}),
      });
    } catch {
      res.status(500).json({ error: 'Failed to update persona.' });
    }
  }

  router.put('/personas/:id', handleUpdatePersona);
  router.patch('/personas/:id', handleUpdatePersona);

  // Lock-safe, cookie-authed endpoint for persisting why a call ended (supports fetch + navigator.sendBeacon)
  router.post('/personas/:id/call-end', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const record = sanitizeCallEndRecord(body);
    if (!record) {
      res.status(400).json({ error: 'Invalid call-end payload.' });
      return;
    }

    const rawCode = body.code;
    const code =
      typeof rawCode === 'number' && Number.isFinite(rawCode) ? Math.floor(rawCode) : null;
    const source = body.source === 'beacon' ? 'pagehide_beacon' : 'client_api';

    // Immediately notify in-memory active Live 1 WS tracking so a lingering socket cannot
    // overwrite `tab_closed` / `user_ended` 60s later with `heartbeat_timeout`.
    options.onCallEndRecorded?.({
      userId: auth.userId,
      personaId,
      reason: record.reason,
      detail: record.detail ?? null,
      endedAt: record.endedAt,
      startedAt: record.startedAt ?? null,
    });

    try {
      const pool = getPool();
      const result = await persistPersonaCallEnd(pool, {
        userId: auth.userId,
        personaId,
        record,
        code,
        source,
      });
      res.json({ ok: true, persisted: result.persisted, lastCallEnd: result.record });
    } catch {
      res.status(500).json({ error: 'Failed to record call end reason.' });
    }
  });

  router.post('/personas/:id/clone', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const sourceId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!sourceId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const requestedName =
      typeof body.name === 'string'
        ? body.name.trim().replace(/\s+/g, ' ').slice(0, MAX_PERSONA_NAME_CHARS)
        : '';
    const copyMemory = body.copyMemory === true;

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const sourceRes = await client.query<PersonaRow>(
        `SELECT id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, voice_name, mode, system_instruction, sort_order, pinned, last_message_at, created_at, updated_at
         FROM personas
         WHERE user_id = $1 AND id = $2
         LIMIT 1`,
        [auth.userId, sourceId]
      );
      const source = sourceRes.rows[0];
      if (!source) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      let cloneName = requestedName;
      if (!cloneName) {
        const namesRes = await client.query<{ name: string }>(
          'SELECT name FROM personas WHERE user_id = $1',
          [auth.userId]
        );
        cloneName = buildUniqueCloneName(
          source.name,
          namesRes.rows.map((row) => row.name),
          MAX_PERSONA_NAME_CHARS
        );
      }

      const sortRes = await client.query<{ next_sort: number }>(
        'SELECT (COALESCE(MAX(sort_order), -1) + 1)::int AS next_sort FROM personas WHERE user_id = $1',
        [auth.userId]
      );
      const nextSortOrder = Math.max(0, Number(sortRes.rows[0]?.next_sort) || 0);

      const slug = cloneName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 20);
      const cloneId = `persona-${slug || 'clone'}-${crypto.randomUUID().slice(0, 12)}`;

      const avatarColor = /^#[0-9a-fA-F]{6}$/.test(source.avatar_color)
        ? source.avatar_color
        : AVATAR_COLOR_OPTIONS[0].hex;
      const avatarIcon = sanitizeAvatarIcon(source.avatar_icon);
      const avatarImageUrl = sanitizeAvatarImageUrl(source.avatar_image_url);
      const groupName = normalizePersonaGroupName(source.group_name);
      const sidebarNote = normalizePersonaSidebarNote(source.sidebar_note);
      const vibePrompt = normalizePersonaVibePrompt(source.vibe_prompt);
      const thinkingLevel = toNullablePersonaThinkingLevel(source.thinking_level);
      const voiceFx = toNullableVoiceFx(source.voice_fx);
      const voiceName = isValidVoiceName(source.voice_name) ? source.voice_name : 'Aoede';
      const mode = source.mode === 'duplex' ? 'duplex' : 'live';
      const systemInstruction =
        typeof source.system_instruction === 'string' && source.system_instruction.trim().length > 0
          ? source.system_instruction.slice(0, 64_000)
          : DEFAULT_SYSTEM_INSTRUCTIONS;

      const insertRes = await client.query<PersonaRow>(
        `INSERT INTO personas (
           id, user_id, name, avatar_color, avatar_icon, avatar_image_url,
           group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx,
           voice_name, mode, system_instruction, sort_order, pinned, last_message_at,
           created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, $10, $11::jsonb, $12, $13, $14, $15, false, NULL, NOW(), NOW())
         RETURNING id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, voice_name, mode, system_instruction, sort_order, pinned, last_message_at, created_at, updated_at`,
        [
          cloneId,
          auth.userId,
          cloneName,
          avatarColor,
          avatarIcon,
          avatarImageUrl,
          groupName,
          sidebarNote,
          vibePrompt,
          thinkingLevel,
          voiceFx ? JSON.stringify(voiceFx) : null,
          voiceName,
          mode,
          systemInstruction,
          nextSortOrder,
        ]
      );
      const created = insertRes.rows[0];

      let memoryCopied = false;
      if (copyMemory) {
        const memRes = await client.query<{
          content: string;
          items_json: unknown;
          memory_enabled: boolean;
          auto_update: boolean;
          use_global_memory: boolean;
          inject_recaps: boolean;
          updated_at: Date | string;
        }>(
          `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
           FROM persona_memory
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, sourceId]
        );
        const srcMem = memRes.rows[0];
        if (srcMem) {
          const resolvedItems = resolveMemoryItems(
            srcMem.items_json,
            srcMem.content,
            toIsoOrNull(srcMem.updated_at)
          );
          const copiedContent =
            resolvedItems.length > 0
              ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
              : sanitizeMemoryText(srcMem.content, MAX_PERSONA_MEMORY_CHARS);

          await client.query(
            `INSERT INTO persona_memory (
               user_id, persona_id, content, items_json,
               memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
             )
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())`,
            [
              auth.userId,
              cloneId,
              copiedContent,
              JSON.stringify(resolvedItems),
              srcMem.memory_enabled !== false,
              Boolean(srcMem.auto_update),
              Boolean(srcMem.use_global_memory),
              Boolean(srcMem.inject_recaps),
            ]
          );
          memoryCopied = true;
        }
      }

      await client.query('COMMIT');

      res.status(201).json({
        persona: {
          id: created.id,
          name: created.name,
          avatarColor: created.avatar_color,
          ...(avatarIcon ? { avatarIcon } : {}),
          ...(avatarImageUrl ? { avatarImageUrl } : {}),
          ...(groupName ? { groupName } : {}),
          ...(sidebarNote ? { sidebarNote } : {}),
          ...(vibePrompt ? { vibePrompt } : {}),
          isLocked: false,
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(voiceFx ? { voiceFx } : {}),
          voiceName,
          mode,
          systemInstruction: created.system_instruction,
          captions: [],
          totalMessageCount: 0,
          hasOlderMessages: false,
          resumptionHandle: null,
          pinned: false,
          lastMessageAt: null,
          updatedAt: toIsoOrNull(created.updated_at),
          createdAt: toIsoOrNull(created.created_at),
          sortOrder: created.sort_order,
        },
        memoryCopied,
      });
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: 'Failed to clone persona.' });
    } finally {
      client.release();
    }
  });

  router.delete('/personas/:id', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

    try {
      const pool = getPool();
      const targetRes = await pool.query<{ id: string; is_locked: boolean }>(
        'SELECT id, is_locked FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      const target = targetRes.rows[0];
      if (!target) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }
      if (target.is_locked) {
        const verify = await verifyUserPasswordForLockedAction(
          pool,
          auth.userId,
          body.password,
          'delete this persona'
        );
        if (!verify.ok) {
          if (verify.status === 429 && verify.retryAfterSec) {
            res.setHeader('Retry-After', String(verify.retryAfterSec));
          }
          res.status(verify.status).json({ error: verify.error, code: verify.code });
          return;
        }
      }

      await pool.query('DELETE FROM personas WHERE user_id = $1 AND id = $2', [
        auth.userId,
        personaId,
      ]);
      semanticIndexer.invalidateUserCache(auth.userId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete persona.' });
    }
  });

  // ---- Custom Persona Templates CRUD ----

  router.get('/templates', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<PersonaTemplateRow>(
        `SELECT id, title, default_name, tagline, avatar_color, avatar_icon, avatar_image_url,
                voice_name, mode, system_instruction, created_at, updated_at
         FROM persona_templates
         WHERE user_id = $1
         ORDER BY updated_at DESC, created_at DESC
         LIMIT $2`,
        [auth.userId, MAX_CUSTOM_PERSONA_TEMPLATES]
      );
      res.json({ templates: result.rows.map(mapPersonaTemplateRow) });
    } catch {
      res.status(500).json({ error: 'Failed to load custom persona templates.' });
    }
  });

  router.post('/templates', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const clean = sanitizeCustomTemplateInput(req.body);
    if (!clean) {
      res.status(400).json({ error: 'Template title is required.' });
      return;
    }

    try {
      const pool = getPool();
      const result = await pool.query<PersonaTemplateRow>(
        `INSERT INTO persona_templates (
           id, user_id, title, default_name, tagline, avatar_color, avatar_icon,
           avatar_image_url, voice_name, mode, system_instruction, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
         ON CONFLICT (user_id, id) DO UPDATE SET
           title = EXCLUDED.title,
           default_name = EXCLUDED.default_name,
           tagline = EXCLUDED.tagline,
           avatar_color = EXCLUDED.avatar_color,
           avatar_icon = EXCLUDED.avatar_icon,
           avatar_image_url = EXCLUDED.avatar_image_url,
           voice_name = EXCLUDED.voice_name,
           mode = EXCLUDED.mode,
           system_instruction = EXCLUDED.system_instruction,
           updated_at = NOW()
         RETURNING id, title, default_name, tagline, avatar_color, avatar_icon,
                   avatar_image_url, voice_name, mode, system_instruction, created_at, updated_at`,
        [
          clean.id,
          auth.userId,
          clean.title,
          clean.defaultName,
          clean.tagline,
          clean.avatarColor,
          clean.avatarIcon ?? null,
          clean.avatarImageUrl ?? null,
          clean.voiceName,
          clean.mode,
          clean.systemInstruction,
        ]
      );
      res.status(201).json({ template: mapPersonaTemplateRow(result.rows[0]) });
    } catch {
      res.status(500).json({ error: 'Failed to save custom persona template.' });
    }
  });

  router.put('/templates/:id', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const templateId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!templateId) {
      res.status(400).json({ error: 'Invalid template ID.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

    try {
      const pool = getPool();
      const existingRes = await pool.query<PersonaTemplateRow>(
        `SELECT id, title, default_name, tagline, avatar_color, avatar_icon, avatar_image_url,
                voice_name, mode, system_instruction, created_at, updated_at
         FROM persona_templates
         WHERE user_id = $1 AND id = $2
         LIMIT 1`,
        [auth.userId, templateId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        res.status(404).json({ error: 'Template not found.' });
        return;
      }

      const merged = sanitizeCustomTemplateInput(
        {
          id: templateId,
          title: 'title' in body ? body.title : existing.title,
          defaultName: 'defaultName' in body ? body.defaultName : existing.default_name,
          tagline: 'tagline' in body ? body.tagline : existing.tagline,
          avatarColor: 'avatarColor' in body ? body.avatarColor : existing.avatar_color,
          avatarIcon: 'avatarIcon' in body ? body.avatarIcon : existing.avatar_icon,
          avatarImageUrl: 'avatarImageUrl' in body ? body.avatarImageUrl : existing.avatar_image_url,
          voiceName: 'voiceName' in body ? body.voiceName : existing.voice_name,
          mode: 'mode' in body ? body.mode : existing.mode,
          systemInstruction:
            'systemInstruction' in body ? body.systemInstruction : existing.system_instruction,
        },
        templateId
      );

      if (!merged) {
        res.status(400).json({ error: 'Template title is required.' });
        return;
      }

      const updatedRes = await pool.query<PersonaTemplateRow>(
        `UPDATE persona_templates
         SET title = $3, default_name = $4, tagline = $5, avatar_color = $6,
             avatar_icon = $7, avatar_image_url = $8, voice_name = $9, mode = $10,
             system_instruction = $11, updated_at = NOW()
         WHERE user_id = $1 AND id = $2
         RETURNING id, title, default_name, tagline, avatar_color, avatar_icon,
                   avatar_image_url, voice_name, mode, system_instruction, created_at, updated_at`,
        [
          auth.userId,
          templateId,
          merged.title,
          merged.defaultName,
          merged.tagline,
          merged.avatarColor,
          merged.avatarIcon ?? null,
          merged.avatarImageUrl ?? null,
          merged.voiceName,
          merged.mode,
          merged.systemInstruction,
        ]
      );
      res.json({ template: mapPersonaTemplateRow(updatedRes.rows[0]) });
    } catch {
      res.status(500).json({ error: 'Failed to update custom persona template.' });
    }
  });

  router.delete('/templates/:id', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const templateId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!templateId) {
      res.status(400).json({ error: 'Invalid template ID.' });
      return;
    }

    try {
      const pool = getPool();
      await pool.query('DELETE FROM persona_templates WHERE user_id = $1 AND id = $2', [
        auth.userId,
        templateId,
      ]);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete custom persona template.' });
    }
  });

  // ---- Messages CRUD ----

  router.get('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const rawLimit = Number(req.query.limit ?? 200);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(300, Math.floor(rawLimit))) : 200;
    const rawBeforeCreatedAt =
      typeof req.query.beforeCreatedAt === 'string' && req.query.beforeCreatedAt.trim()
        ? req.query.beforeCreatedAt.trim()
        : typeof req.query.before === 'string'
          ? req.query.before.trim()
          : '';
    const beforeDate = parsePaginationCursorTimestamp(rawBeforeCreatedAt);
    const beforeId =
      typeof req.query.beforeId === 'string' && req.query.beforeId.trim()
        ? req.query.beforeId.trim().slice(0, 140)
        : '';

    try {
      const pool = getPool();
      const [rowsRes, countRes] = await Promise.all([
        beforeDate && beforeId
          ? pool.query<MessageRow>(
              `WITH cursor_ts AS (
                 SELECT COALESCE(
                   (SELECT created_at FROM messages WHERE user_id = $1 AND persona_id = $2 AND id = $4 LIMIT 1),
                   $3::timestamptz
                 ) AS ts
               )
               SELECT m.id, m.persona_id, m.role, m.text, m.image_data_url, m.input_mode, m.meta_json, m.turn_metrics, m.created_at
               FROM messages m, cursor_ts c
               WHERE m.user_id = $1
                 AND m.persona_id = $2
                 AND (m.created_at, m.id) < (c.ts, $4::text)
               ORDER BY m.created_at DESC, m.id DESC
               LIMIT $5`,
              [auth.userId, personaId, beforeDate, beforeId, limit + 1]
            )
          : beforeDate
            ? pool.query<MessageRow>(
                `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
                 FROM messages
                 WHERE user_id = $1 AND persona_id = $2 AND created_at < $3::timestamptz
                 ORDER BY created_at DESC, id DESC
                 LIMIT $4`,
                [auth.userId, personaId, beforeDate, limit + 1]
              )
            : pool.query<MessageRow>(
                `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
                 FROM messages
                 WHERE user_id = $1 AND persona_id = $2
                 ORDER BY created_at DESC, id DESC
                 LIMIT $3`,
                [auth.userId, personaId, limit + 1]
              ),
        pool.query<{ non_divider_count: number }>(
          `SELECT COUNT(*) FILTER (
             WHERE role IN ('user', 'model')
               AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
           )::int AS non_divider_count
           FROM messages
           WHERE user_id = $1 AND persona_id = $2`,
          [auth.userId, personaId]
        ),
      ]);

      const hasMore = rowsRes.rows.length > limit;
      const pageRows = rowsRes.rows.slice(0, limit).reverse();
      const totalCount = Math.max(0, Number(countRes.rows[0]?.non_divider_count) || 0);
      res.json({
        messages: pageRows.map(mapMessageRowToCaption),
        hasMore,
        totalCount,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load messages.' });
    }
  });

  // ---- Full-History Indexed Search & Context-Window Jump ----

  router.get('/messages/:id/image', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const messageId =
      typeof req.params.id === 'string' ? req.params.id.trim().slice(0, 200) : '';
    if (!messageId) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const rawPersonaId =
      typeof req.query.personaId === 'string' ? req.query.personaId.trim().slice(0, 120) : '';
    const personaId = rawPersonaId.length > 0 && rawPersonaId !== 'all' ? rawPersonaId : null;

    try {
      const pool = getPool();
      const queryRes = await pool.query<{ image_data_url: string | null }>(
        personaId
          ? `SELECT m.image_data_url
             FROM messages m
             INNER JOIN personas p
               ON p.user_id = m.user_id AND p.id = m.persona_id
             WHERE m.user_id = $1 AND m.id = $2 AND m.persona_id = $3
             LIMIT 1`
          : `SELECT m.image_data_url
             FROM messages m
             INNER JOIN personas p
               ON p.user_id = m.user_id AND p.id = m.persona_id
             WHERE m.user_id = $1 AND m.id = $2
             ORDER BY m.created_at DESC
             LIMIT 1`,
        personaId ? [auth.userId, messageId, personaId] : [auth.userId, messageId]
      );

      const rawDataUrl = queryRes.rows[0]?.image_data_url;
      const parsed = decodeRasterImageDataUrl(rawDataUrl);
      if (!parsed) {
        res.status(404).json({ error: 'Image not found.' });
        return;
      }

      res.setHeader('Content-Type', parsed.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('Content-Length', String(parsed.bytes.byteLength));
      res.status(200).send(Buffer.from(parsed.bytes.buffer, parsed.bytes.byteOffset, parsed.bytes.byteLength));
    } catch {
      res.status(500).json({ error: 'Failed to load message image.' });
    }
  });

  router.get('/search/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const validated = validateMessageSearchFilters({
      q: req.query.q,
      personaId: req.query.personaId,
      role: req.query.role,
      hasImage: req.query.hasImage,
      limit: req.query.limit,
      offset: req.query.offset,
    });

    if (!validated.valid) {
      res.status(400).json({ error: validated.error ?? 'Invalid search parameters.' });
      return;
    }

    const whereClauses: string[] = [
      'm.user_id = $1',
      `m.role IN ('user', 'model')`,
      `COALESCE(m.meta_json->>'kind', 'message') <> 'divider'`,
    ];
    const queryParams: unknown[] = [auth.userId];

    if (validated.personaId) {
      queryParams.push(validated.personaId);
      whereClauses.push(`m.persona_id = $${queryParams.length}`);
    }
    if (validated.role === 'user' || validated.role === 'model') {
      queryParams.push(validated.role);
      whereClauses.push(`m.role = $${queryParams.length}`);
    }
    if (validated.hasImage) {
      whereClauses.push(`(m.has_image = true OR m.image_data_url IS NOT NULL)`);
    }
    if (validated.q.length >= MIN_SEARCH_QUERY_LENGTH) {
      queryParams.push(`%${escapeSqlLikePattern(validated.q)}%`);
      whereClauses.push(`m.text ILIKE $${queryParams.length} ESCAPE '\\'`);
    }

    const whereSql = whereClauses.join(' AND ');
    const limitParamIdx = queryParams.length + 1;
    const offsetParamIdx = queryParams.length + 2;

    try {
      const pool = getPool();
      const [rowsRes, countRes] = await Promise.all([
        pool.query<{
          id: string;
          persona_id: string;
          persona_name: string;
          avatar_color: string;
          avatar_icon: string | null;
          avatar_image_url: string | null;
          role: string;
          text: string;
          has_image: boolean;
          has_image_data: boolean;
          created_at: Date | string;
        }>(
          `SELECT
             m.id,
             m.persona_id,
             p.name AS persona_name,
             p.avatar_color,
             p.avatar_icon,
             p.avatar_image_url,
             m.role,
             m.text,
             (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
             (m.image_data_url IS NOT NULL AND m.image_data_url <> '') AS has_image_data,
             m.created_at
           FROM messages m
           INNER JOIN personas p
             ON p.user_id = m.user_id AND p.id = m.persona_id
           WHERE ${whereSql}
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}`,
          [...queryParams, validated.limit, validated.offset]
        ),
        pool.query<{ total_matches: number }>(
          `SELECT COUNT(*)::int AS total_matches
           FROM messages m
           INNER JOIN personas p
             ON p.user_id = m.user_id AND p.id = m.persona_id
           WHERE ${whereSql}`,
          queryParams
        ),
      ]);

      const results: MessageSearchResultItem[] = rowsRes.rows.map((row) => {
        const avatarIcon = sanitizeAvatarIcon(row.avatar_icon);
        const avatarImageUrl = sanitizeAvatarImageUrl(row.avatar_image_url);
        const createdAtDate = new Date(row.created_at);
        const hasImageData = Boolean(row.has_image_data);
        return {
          id: row.id,
          personaId: row.persona_id,
          personaName: row.persona_name,
          personaAvatar: {
            color: row.avatar_color,
            ...(avatarIcon ? { icon: avatarIcon } : {}),
            ...(avatarImageUrl ? { imageUrl: avatarImageUrl } : {}),
          },
          role: row.role === 'user' ? 'user' : 'model',
          text: row.text,
          hasImage: Boolean(row.has_image),
          ...(hasImageData
            ? { imageUrl: buildMessageImageApiUrl(row.id, row.persona_id) }
            : {}),
          createdAt: Number.isFinite(createdAtDate.getTime())
            ? createdAtDate.toISOString()
            : new Date().toISOString(),
        };
      });

      const totalMatches = Math.max(
        results.length,
        Number(countRes.rows[0]?.total_matches) || 0
      );
      const hasMore = validated.offset + results.length < totalMatches;

      res.json({
        results,
        totalMatches,
        hasMore,
      });
    } catch {
      res.status(500).json({ error: 'Failed to search messages.' });
    }
  });

  // ---- Opt-In Semantic "Find That Moment" Search (Ollama nomic-embed-text + BYTEA) ----

  router.get('/search/semantic/status', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const rawPersonaId =
      typeof req.query.personaId === 'string' ? req.query.personaId.trim().slice(0, 120) : '';
    const personaId = rawPersonaId && rawPersonaId !== 'all' ? rawPersonaId : null;

    try {
      const status = await semanticIndexer.getStatus(getPool(), auth.userId, personaId);
      res.json(status);
    } catch {
      res.status(500).json({ error: 'Failed to load semantic search status.' });
    }
  });

  router.post('/search/semantic/index', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawPersonaId =
      typeof body.personaId === 'string' ? body.personaId.trim().slice(0, 120) : '';
    const personaId = rawPersonaId && rawPersonaId !== 'all' ? rawPersonaId : null;

    try {
      const result = await semanticIndexer.startIndexing(getPool(), auth.userId, personaId);
      res.status(202).json(result);
    } catch (err) {
      if (err instanceof SemanticEmbedError) {
        res.status(err.statusCode).json({
          error: err.message,
          enabled: semanticIndexer.isEnabled(),
          code: err.code,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to start semantic indexing.' });
    }
  });

  router.get('/search/semantic', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    if (!semanticIndexer.isEnabled()) {
      res.status(503).json({
        error: 'Semantic search is not enabled on this server (OLLAMA_EMBED_URL is unset).',
        enabled: false,
      });
      return;
    }

    const q = normalizeMessageSearchQuery(req.query.q);
    if (q.length < MIN_SEARCH_QUERY_LENGTH) {
      res.status(400).json({
        error: `Enter at least ${MIN_SEARCH_QUERY_LENGTH} characters for semantic search.`,
      });
      return;
    }

    const rawPersonaId =
      typeof req.query.personaId === 'string' ? req.query.personaId.trim().slice(0, 120) : '';
    const personaId = rawPersonaId && rawPersonaId !== 'all' ? rawPersonaId : null;
    const role = normalizeSearchRoleFilter(req.query.role);
    const hasImage = parseSearchBooleanParam(req.query.hasImage);
    const limit = clampSemanticSearchLimit(req.query.limit, DEFAULT_SEMANTIC_SEARCH_LIMIT);

    const controller = new AbortController();
    const handleResponseClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', handleResponseClose);

    try {
      const response = await semanticIndexer.searchUserMessages(
        getPool(),
        auth.userId,
        { q, personaId, role, hasImage, limit },
        controller.signal
      );
      if (!res.writableEnded) {
        res.json(response);
      }
    } catch (err) {
      if (controller.signal.aborted || res.writableEnded) {
        return;
      }
      if (err instanceof SemanticEmbedError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
        });
        return;
      }
      res.status(500).json({ error: 'Semantic search failed.' });
    } finally {
      res.off('close', handleResponseClose);
    }
  });

  router.get(
    '/personas/:id/messages/around/:messageId',
    async (req: RequestWithAuth, res: Response) => {
      const auth = requireAuthedDbUser(req, res);
      if (!auth) return;

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      const messageId = String(req.params.messageId ?? '').trim().slice(0, 140);
      if (!personaId || !messageId) {
        res.status(400).json({ error: 'Invalid persona ID or message ID.' });
        return;
      }

      const beforeCount = clampAroundWindowCount(req.query.before, 25);
      const afterCount = clampAroundWindowCount(req.query.after, 25);

      try {
        const pool = getPool();
        const anchorRes = await pool.query<MessageRow>(
          `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
           FROM messages
           WHERE user_id = $1
             AND persona_id = $2
             AND id = $3
             AND role IN ('user', 'model')
             AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
           LIMIT 1`,
          [auth.userId, personaId, messageId]
        );
        const anchorRow = anchorRes.rows[0];
        if (!anchorRow) {
          res.status(404).json({ error: 'Message not found.' });
          return;
        }

        const [olderRes, newerRes, countRes] = await Promise.all([
          pool.query<MessageRow>(
            `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
             FROM messages
             WHERE user_id = $1
               AND persona_id = $2
               AND role IN ('user', 'model')
               AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
               AND (created_at, id) < ($3::timestamptz, $4::text)
             ORDER BY created_at DESC, id DESC
             LIMIT $5`,
            [auth.userId, personaId, anchorRow.created_at, anchorRow.id, beforeCount + 1]
          ),
          pool.query<MessageRow>(
            `SELECT id, persona_id, role, text, image_data_url, input_mode, meta_json, turn_metrics, created_at
             FROM messages
             WHERE user_id = $1
               AND persona_id = $2
               AND role IN ('user', 'model')
               AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
               AND (created_at, id) > ($3::timestamptz, $4::text)
             ORDER BY created_at ASC, id ASC
             LIMIT $5`,
            [auth.userId, personaId, anchorRow.created_at, anchorRow.id, afterCount + 1]
          ),
          pool.query<{ non_divider_count: number }>(
            `SELECT COUNT(*) FILTER (
               WHERE role IN ('user', 'model')
                 AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
             )::int AS non_divider_count
             FROM messages
             WHERE user_id = $1 AND persona_id = $2`,
            [auth.userId, personaId]
          ),
        ]);

        const hasOlder = olderRes.rows.length > beforeCount;
        const hasNewer = newerRes.rows.length > afterCount;
        const olderRows = olderRes.rows.slice(0, beforeCount).reverse();
        const newerRows = newerRes.rows.slice(0, afterCount);
        const combinedRows = [...olderRows, anchorRow, ...newerRows];
        const totalCount = Math.max(
          combinedRows.length,
          Number(countRes.rows[0]?.non_divider_count) || 0
        );

        res.json({
          anchorMessageId: anchorRow.id,
          messages: combinedRows.map(mapMessageRowToCaption),
          hasOlder,
          hasNewer,
          totalCount,
        });
      } catch {
        res.status(500).json({ error: 'Failed to load surrounding messages.' });
      }
    }
  );

  // Read-only anchor lookup for Jump to Date / First Message (works on is_locked personas).
  // Both seeks leverage backward scans of idx_messages_user_persona_created_id (created_at TIMESTAMPTZ).
  router.get(
    '/personas/:id/messages/date-anchor',
    async (req: RequestWithAuth, res: Response) => {
      const auth = requireAuthedDbUser(req, res);
      if (!auth) return;

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      if (!personaId) {
        res.status(400).json({ error: 'Invalid persona ID.' });
        return;
      }

      const rawEdge =
        typeof req.query.edge === 'string' ? req.query.edge.trim().toLowerCase() : '';
      const rawDate =
        typeof req.query.date === 'string' ? req.query.date.trim() : '';

      if (rawEdge && rawDate) {
        res.status(400).json({
          error: 'Specify either edge=oldest or date=YYYY-MM-DD, not both.',
        });
        return;
      }
      if (!rawEdge && !rawDate) {
        res.status(400).json({
          error: 'Specify edge=oldest or date=YYYY-MM-DD.',
        });
        return;
      }

      try {
        const pool = getPool();

        if (rawEdge) {
          if (rawEdge !== 'oldest') {
            res.status(400).json({
              error: 'Unsupported edge parameter. Use edge=oldest.',
            });
            return;
          }

          const oldestRes = await pool.query<{ id: string }>(
            `SELECT m.id
             FROM messages m
             INNER JOIN personas p
               ON p.user_id = m.user_id AND p.id = m.persona_id
             WHERE m.user_id = $1
               AND m.persona_id = $2
               AND m.role IN ('user', 'model')
               AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
             ORDER BY m.created_at ASC, m.id ASC
             LIMIT 1`,
            [auth.userId, personaId]
          );

          res.json({ messageId: oldestRes.rows[0]?.id ?? null });
          return;
        }

        const validDate = parseStrictCalendarDate(rawDate);
        if (!validDate) {
          res.status(400).json({
            error: 'Invalid date. Use a valid YYYY-MM-DD calendar date.',
          });
          return;
        }

        const safeTz = await resolveSafePostgresTimeZone(pool, req.query.tz);
        const anchorRes = await pool.query<{ id: string }>(
          `SELECT m.id
           FROM messages m
           INNER JOIN personas p
             ON p.user_id = m.user_id AND p.id = m.persona_id
           WHERE m.user_id = $1
             AND m.persona_id = $2
             AND m.role IN ('user', 'model')
             AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
             AND m.created_at >= ($3::date::timestamp AT TIME ZONE $4)
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT 1`,
          [auth.userId, personaId, validDate, safeTz]
        );

        res.json({ messageId: anchorRes.rows[0]?.id ?? null });
      } catch {
        res.status(500).json({ error: 'Failed to resolve date anchor.' });
      }
    }
  );

  router.post('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawItems = Array.isArray(body.messages) ? body.messages : [body];

    if (rawItems.length > MAX_MESSAGE_BATCH_COUNT) {
      res.status(400).json({
        error: `Too many messages in a single request (max ${MAX_MESSAGE_BATCH_COUNT}).`,
      });
      return;
    }

    const sanitized = rawItems
      .map((item, idx) => sanitizeMessageInput(item, idx))
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (sanitized.length === 0) {
      res.status(400).json({ error: 'No valid message payload provided.' });
      return;
    }

    try {
      const pool = getPool();
      const ownerCheck = await pool.query<{ id: string }>(
        'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      if (ownerCheck.rows.length === 0) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      let latestSpokenAt: Date | null = null;
      let shouldScheduleSemantic = false;
      for (const msg of sanitized) {
        const isNonDivider =
          (msg.role === 'user' || msg.role === 'model') &&
          msg.metaJson.kind !== 'divider';
        // Single atomic CTE upsert: skips deleting message_embeddings on brand-new inserts
        // or unchanged text, only invalidating stale vectors when an existing row's text changes.
        const upsertRes = await pool.query<{ inserted: boolean; deleted_embedding_count: number }>(
          `WITH prev AS (
             SELECT id, text
             FROM messages
             WHERE user_id = $3 AND persona_id = $2 AND id = $1
           ),
           upserted AS (
             INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, turn_metrics, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)
             ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
               text = EXCLUDED.text,
               image_data_url = COALESCE(EXCLUDED.image_data_url, messages.image_data_url),
               input_mode = COALESCE(EXCLUDED.input_mode, messages.input_mode),
               has_image = messages.has_image OR EXCLUDED.has_image,
               attachment_count = GREATEST(messages.attachment_count, EXCLUDED.attachment_count),
               meta_json = COALESCE(messages.meta_json, '{}'::jsonb) || EXCLUDED.meta_json,
               turn_metrics = CASE
                 WHEN EXCLUDED.turn_metrics IS NULL THEN messages.turn_metrics
                 WHEN messages.turn_metrics IS NULL THEN EXCLUDED.turn_metrics
                 ELSE messages.turn_metrics || EXCLUDED.turn_metrics
               END
             RETURNING (xmax = 0) AS inserted
           ),
           deleted_embedding AS (
             DELETE FROM message_embeddings e
             USING prev
             WHERE e.user_id = $3 AND e.persona_id = $2 AND e.message_id = prev.id
               AND prev.text IS DISTINCT FROM $5
             RETURNING 1
           )
           SELECT
             COALESCE((SELECT inserted FROM upserted LIMIT 1), false) AS inserted,
             (SELECT COUNT(*)::int FROM deleted_embedding) AS deleted_embedding_count`,
          [
            msg.id,
            personaId,
            auth.userId,
            msg.role,
            msg.text,
            msg.imageDataUrl,
            msg.inputMode,
            msg.hasImage,
            msg.attachmentCount,
            JSON.stringify(msg.metaJson),
            msg.turnMetrics ? JSON.stringify(msg.turnMetrics) : null,
            msg.createdAtDate,
          ]
        );
        if (
          isNonDivider &&
          (upsertRes.rows[0]?.inserted || (Number(upsertRes.rows[0]?.deleted_embedding_count) || 0) > 0)
        ) {
          shouldScheduleSemantic = true;
        }
        if (
          (msg.role === 'user' || msg.role === 'model') &&
          (!latestSpokenAt || msg.createdAtDate.getTime() > latestSpokenAt.getTime())
        ) {
          latestSpokenAt = msg.createdAtDate;
        }
      }

      if (latestSpokenAt) {
        await pool.query(
          `UPDATE personas
           SET last_message_at = GREATEST(COALESCE(last_message_at, to_timestamp(0)), $3::timestamptz)
           WHERE user_id = $1 AND id = $2`,
          [auth.userId, personaId, latestSpokenAt]
        );
      }

      if (shouldScheduleSemantic) {
        semanticIndexer.invalidateUserCache(auth.userId);
        semanticIndexer.scheduleUserSemanticAutoIndex(auth.userId);
      }

      res.status(201).json({
        ok: true,
        savedCount: sanitized.length,
        ...(latestSpokenAt ? { lastMessageAt: latestSpokenAt.toISOString() } : {}),
      });
    } catch {
      res.status(500).json({ error: 'Failed to persist message.' });
    }
  });

  router.delete('/personas/:id/messages/:messageId', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const messageId = String(req.params.messageId ?? '').trim().slice(0, 140);

    try {
      const pool = getPool();
      await pool.query(
        'DELETE FROM messages WHERE user_id = $1 AND persona_id = $2 AND id = $3',
        [auth.userId, personaId, messageId]
      );
      await pool.query(
        `UPDATE personas
         SET last_message_at = (
           SELECT MAX(created_at)
           FROM messages
           WHERE user_id = $1 AND persona_id = $2 AND role IN ('user', 'model')
         )
         WHERE user_id = $1 AND id = $2`,
        [auth.userId, personaId]
      );
      semanticIndexer.invalidateUserCache(auth.userId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete message.' });
    }
  });

  router.delete('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

    try {
      const pool = getPool();
      const targetRes = await pool.query<{ id: string; is_locked: boolean }>(
        'SELECT id, is_locked FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      const target = targetRes.rows[0];
      if (!target) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }
      if (target.is_locked) {
        const verify = await verifyUserPasswordForLockedAction(
          pool,
          auth.userId,
          body.password,
          'clear chat history'
        );
        if (!verify.ok) {
          if (verify.status === 429 && verify.retryAfterSec) {
            res.setHeader('Retry-After', String(verify.retryAfterSec));
          }
          res.status(verify.status).json({ error: verify.error, code: verify.code });
          return;
        }
      }

      await pool.query('DELETE FROM messages WHERE user_id = $1 AND persona_id = $2', [
        auth.userId,
        personaId,
      ]);
      await pool.query(
        'UPDATE personas SET last_message_at = NULL WHERE user_id = $1 AND id = $2',
        [auth.userId, personaId]
      );
      semanticIndexer.invalidateUserCache(auth.userId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to clear chat history.' });
    }
  });

  // ---- Discord-Style Pinned Messages (per persona) ----

  // Read-only Live 1 fresh-start cameo continuity (Outbound). Never mutates anything.
  router.get('/personas/:id/cameo-continuity', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    try {
      const pool = getPool();
      const ownRes = await pool.query<{ id: string; last_message_at: Date | string | null }>(
        'SELECT id, last_message_at FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      const ownPersona = ownRes.rows[0];
      if (!ownPersona) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }
      const safeTz = await resolveSafePostgresTimeZone(pool, req.query.tz);
      const block = await loadOutboundCameoBlock(pool, auth.userId, personaId, safeTz, {
        lastPrivateDmAt: ownPersona.last_message_at,
      });
      res.json({ block });
    } catch (err) {
      console.error('Cameo continuity error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Failed to load cameo continuity.' });
    }
  });

  router.get('/personas/:id/pins', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    try {
      const pool = getPool();
      const pinsRes = await pool.query<PinnedMessageRow>(
        `SELECT
           pm.message_id,
           pm.pinned_at,
           m.role,
           m.text,
           (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
           m.created_at
         FROM pinned_messages pm
         INNER JOIN messages m
           ON m.user_id = pm.user_id
          AND m.persona_id = pm.persona_id
          AND m.id = pm.message_id
         WHERE pm.user_id = $1
           AND pm.persona_id = $2
           AND m.role IN ('user', 'model')
           AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
         ORDER BY pm.pinned_at DESC, pm.message_id DESC`,
        [auth.userId, personaId]
      );

      const pins = pinsRes.rows.map(mapPinnedMessageRow);
      res.json({
        pins,
        totalCount: pins.length,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load pinned messages.' });
    }
  });

  router.post('/personas/:id/pins/:messageId', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const messageId = String(req.params.messageId ?? '').trim().slice(0, 140);
    if (!personaId || !messageId) {
      res.status(400).json({ error: 'Invalid persona ID or message ID.' });
      return;
    }

    try {
      const pool = getPool();
      const msgRes = await pool.query<{
        id: string;
        role: string;
        text: string;
        has_image: boolean;
        meta_json: Record<string, unknown> | null;
        created_at: Date | string;
      }>(
        `SELECT
           id,
           role,
           text,
           (has_image OR image_data_url IS NOT NULL) AS has_image,
           meta_json,
           created_at
         FROM messages
         WHERE user_id = $1 AND persona_id = $2 AND id = $3
         LIMIT 1`,
        [auth.userId, personaId, messageId]
      );
      const msg = msgRes.rows[0];
      if (!msg) {
        res.status(404).json({ error: 'Message not found.' });
        return;
      }
      const isDivider =
        msg.role === 'system' ||
        (msg.meta_json && typeof msg.meta_json === 'object' && msg.meta_json.kind === 'divider');
      if (isDivider || (msg.role !== 'user' && msg.role !== 'model')) {
        res.status(400).json({ error: 'Divider or system messages cannot be pinned.' });
        return;
      }

      const upsertRes = await pool.query<{ pinned_at: Date | string }>(
        `INSERT INTO pinned_messages (user_id, persona_id, message_id, pinned_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (user_id, persona_id, message_id) DO UPDATE SET
           pinned_at = pinned_messages.pinned_at
         RETURNING pinned_at`,
        [auth.userId, personaId, messageId]
      );

      const pin = mapPinnedMessageRow({
        message_id: msg.id,
        role: msg.role,
        text: msg.text,
        has_image: msg.has_image,
        created_at: msg.created_at,
        pinned_at: upsertRes.rows[0]?.pinned_at ?? new Date(),
      });

      res.status(201).json({ pin });
    } catch {
      res.status(500).json({ error: 'Failed to pin message.' });
    }
  });

  router.delete('/personas/:id/pins/:messageId', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const messageId = String(req.params.messageId ?? '').trim().slice(0, 140);
    if (!personaId || !messageId) {
      res.status(400).json({ error: 'Invalid persona ID or message ID.' });
      return;
    }

    try {
      const pool = getPool();
      await pool.query(
        'DELETE FROM pinned_messages WHERE user_id = $1 AND persona_id = $2 AND message_id = $3',
        [auth.userId, personaId, messageId]
      );
      res.json({ ok: true, messageId });
    } catch {
      res.status(500).json({ error: 'Failed to unpin message.' });
    }
  });

  // ---- Per-Persona Full-History Markdown Export ----

  router.get('/personas/:id/export/markdown', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const rawTz = typeof req.query.tz === 'string' ? req.query.tz.trim() : '';
    const timeZone = rawTz && isValidIanaTimeZone(rawTz) ? rawTz : 'UTC';
    const rawIncludeGlobal = String(req.query.includeGlobal ?? '').trim().toLowerCase();
    const includeGlobalMemory = rawIncludeGlobal === 'true' || rawIncludeGlobal === '1';

    try {
      const pool = getPool();
      const personaRes = await pool.query<{
        id: string;
        name: string;
        voice_name: string;
        mode: string;
        system_instruction: string;
        group_name: string | null;
        sidebar_note: string | null;
        thinking_level: string | null;
        voice_fx: unknown | null;
      }>(
        `SELECT id, name, voice_name, mode, system_instruction, group_name, sidebar_note, thinking_level, voice_fx
         FROM personas
         WHERE user_id = $1 AND id = $2
         LIMIT 1`,
        [auth.userId, personaId]
      );
      const personaRow = personaRes.rows[0];
      if (!personaRow) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      const [memRes, globalRes, arcRes, pinsRes, summariesRes, messagesRes] = await Promise.all([
        pool.query<{
          content: string;
          items_json: unknown;
          updated_at: Date | string | null;
        }>(
          `SELECT content, items_json, updated_at
           FROM persona_memory
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        ),
        includeGlobalMemory
          ? pool.query<{
              content: string;
              profile_json: Record<string, unknown> | null;
            }>(
              `SELECT content, profile_json
               FROM user_global_memory
               WHERE user_id = $1
               LIMIT 1`,
              [auth.userId]
            )
          : Promise.resolve({ rows: [] as Array<{ content: string; profile_json: Record<string, unknown> | null }> }),
        pool.query<PersonaTodayArcRow>(
          `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                  last_summarized_message_id, last_summarized_created_at, updated_at
           FROM persona_today_arc
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        ),
        pool.query<PinnedMessageRow>(
          `SELECT
             pm.message_id,
             pm.pinned_at,
             m.role,
             m.text,
             (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
             m.created_at
           FROM pinned_messages pm
           INNER JOIN messages m
             ON m.user_id = pm.user_id
            AND m.persona_id = pm.persona_id
            AND m.id = pm.message_id
           WHERE pm.user_id = $1
             AND pm.persona_id = $2
             AND m.role IN ('user', 'model')
             AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
           ORDER BY pm.pinned_at DESC, pm.message_id DESC`,
          [auth.userId, personaId]
        ),
        pool.query<CallSummaryRow>(
          `SELECT
             id,
             persona_id,
             mode,
             summary,
             duration_seconds,
             message_count,
             start_message_id,
             started_at,
             created_at
           FROM call_summaries
           WHERE user_id = $1 AND persona_id = $2
           ORDER BY created_at DESC`,
          [auth.userId, personaId]
        ),
        // Pull complete chronological history (never capped at 300) without loading base64 image blobs into RAM
        pool.query<{
          id: string;
          role: string;
          text: string;
          has_image: boolean;
          input_mode: string | null;
          meta_json: Record<string, unknown> | null;
          created_at: Date | string;
        }>(
          `SELECT
             id,
             role,
             text,
             (has_image OR image_data_url IS NOT NULL) AS has_image,
             input_mode,
             meta_json,
             created_at
           FROM messages
           WHERE user_id = $1
             AND persona_id = $2
             AND role IN ('user', 'model')
             AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
           ORDER BY created_at ASC, id ASC`,
          [auth.userId, personaId]
        ),
      ]);

      const memRow = memRes.rows[0];
      const memUpdatedIso = toIsoOrNull(memRow?.updated_at);
      const resolvedItems = resolveMemoryItems(
        memRow?.items_json,
        memRow?.content,
        memUpdatedIso
      );

      const globalRow = globalRes.rows[0];
      const exportMessages: PersonaMarkdownExportMessage[] = messagesRes.rows.map((row) => {
        const meta = row.meta_json && typeof row.meta_json === 'object' ? row.meta_json : {};
        const linkPreview = sanitizeCaptionLinkPreview(meta.linkPreview);
        const cameoSpeaker =
          row.role === 'model' ? sanitizeCameoSpeaker(meta.cameoSpeaker) : null;
        const rawInputMode =
          row.input_mode ?? (typeof meta.inputMode === 'string' ? meta.inputMode : null);
        return {
          id: row.id,
          speaker: row.role === 'user' ? 'user' : 'model',
          text: row.text,
          createdAt: toIsoOrNull(row.created_at),
          hasImage: Boolean(row.has_image),
          inputMode: rawInputMode === 'voice' || rawInputMode === 'text' ? rawInputMode : null,
          ...(linkPreview ? { linkPreview } : {}),
          ...(cameoSpeaker ? { cameoSpeaker } : {}),
          kind: 'message',
        };
      });

      const exportedAt = new Date();
      const markdown = formatPersonaMarkdownExport({
        persona: {
          id: personaRow.id,
          name: personaRow.name,
          voiceName: isValidVoiceName(personaRow.voice_name) ? personaRow.voice_name : 'Aoede',
          mode: personaRow.mode === 'duplex' ? 'duplex' : 'live',
          systemInstruction: personaRow.system_instruction,
          groupName: normalizePersonaGroupName(personaRow.group_name),
          sidebarNote: normalizePersonaSidebarNote(personaRow.sidebar_note),
          thinkingLevel: toNullablePersonaThinkingLevel(personaRow.thinking_level),
          voiceFx: toNullableVoiceFx(personaRow.voice_fx),
        },
        exportedAt,
        timeZone,
        totalMessageCount: exportMessages.length,
        includeGlobalMemory,
        aboutYouProfile: includeGlobalMemory ? sanitizeAboutYouProfile(globalRow?.profile_json) : null,
        globalMemoryContent: includeGlobalMemory ? (globalRow?.content ?? '') : null,
        personaMemory: {
          content: memRow?.content ?? '',
          items: resolvedItems,
          updatedAt: memUpdatedIso,
        },
        todayArc: mapTodayArcRow(arcRes.rows[0], personaId),
        pinnedMessages: pinsRes.rows.map(mapPinnedMessageRow),
        callSummaries: summariesRes.rows.map(mapCallSummaryRow),
        messages: exportMessages,
      });

      const filename = sanitizeMarkdownExportFilename(personaRow.name, exportedAt, timeZone);
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', buildContentDispositionAttachment(filename));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(markdown);
    } catch {
      res.status(500).json({ error: 'Failed to export persona markdown.' });
    }
  });

  // ---- Off-Call Text DM Chat (gemini-3.5-flash-lite, ThinkingLevel.MINIMAL) ----

  router.post('/personas/:id/chat', async (req: RequestWithAuth, res: Response) => {
    const dbEnabled = isDbConfigured();
    if (dbEnabled && !isDbConnected()) {
      res.status(503).json({ error: 'Database persistence is currently unavailable.' });
      return;
    }
    if (dbEnabled && !req.authUser?.id) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const cleanedText =
      typeof body.text === 'string'
        ? body.text.trim().slice(0, MAX_TEXT_CHAT_MESSAGE_CHARS)
        : '';
    const hasRawImageField =
      typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim().length > 0;
    const parsedImage = hasRawImageField ? parseImageDataUrl(body.imageDataUrl) : null;

    if (hasRawImageField && !parsedImage) {
      res.status(400).json({
        error: 'Attached image must be a valid base64 JPEG/PNG/WebP/GIF under 1.5 MB.',
      });
      return;
    }

    if (!cleanedText && !parsedImage) {
      res.status(400).json({ error: 'Message text or an image attachment is required.' });
      return;
    }

    const rawCameoPersonaId =
      typeof body.cameoPersonaId === 'string' ? body.cameoPersonaId.trim().slice(0, 120) : '';
    const reuseExistingUserMessage = body.reuseExistingUserMessage === true;
    const rawClientUserMsgId =
      typeof body.userMessageId === 'string' && body.userMessageId.trim().length > 0
        ? body.userMessageId.trim().slice(0, 140)
        : '';
    const recallContext = sanitizeRecallContext(body.recallContext);
    const recalledMoment = sanitizeRecalledMoment(body.recalledMoment);

    if (reuseExistingUserMessage && dbEnabled && !rawClientUserMsgId) {
      res.status(400).json({ error: 'userMessageId is required when reusing an existing user message.' });
      return;
    }

    const clientCustomApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';
    const reqStartMs = Date.now();
    const reqId = crypto.randomUUID().slice(0, 6);
    const modelChain = parseTextChatModelChain({
      envChain: process.env.TEXT_CHAT_MODEL_CHAIN,
      requestedModel: body.model,
      legacyEnvModel: process.env.TEXT_CHAT_MODEL,
    });
    const geminiAttemptTimeoutMs = resolveGeminiAttemptTimeoutMs(
      process.env.TEXT_CHAT_ATTEMPT_TIMEOUT_MS
    );
    const ollamaConfig = resolveOllamaFallbackConfig(
      process.env.OLLAMA_FALLBACK_URL,
      process.env.OLLAMA_FALLBACK_MODEL
    );
    const userId = req.authUser?.id ?? null;
    const cooldownScope = userId ?? 'local';
    const lockKey = `${userId ?? 'local'}::${personaId}`;
    const startResetEpoch = resetEpochByKey.get(lockKey) ?? 0;

    // Kick off SSRF-safe server-side link preview in parallel with DB lookups on Turn 1 only
    // (Turn 2+ with reuseExistingUserMessage reuses the saved user row's linkPreview without re-fetching).
    const detectedUrl = !reuseExistingUserMessage ? extractFirstHttpUrl(cleanedText) : null;
    const linkPreviewPromise = detectedUrl
      ? (async () => {
          const linkStartMs = Date.now();
          const result = await fetchSafeLinkPreview(detectedUrl, {
            rateLimitKey: userId ?? req.ip ?? 'local',
          }).catch(() => null);
          return { result, elapsedMs: Date.now() - linkStartMs };
        })()
      : Promise.resolve(null);

    let prepMs = 0;
    let linkMs: number | null = null;
    let attemptCount = 0;
    let skippedCount = 0;

    console.log(
      formatTextDmStartLog({
        reqId,
        personaId,
        chain: modelChain,
        hasImage: Boolean(parsedImage),
        hasUrl: Boolean(detectedUrl),
        ollamaModel: ollamaConfig?.model ?? null,
        attemptTimeoutMs: geminiAttemptTimeoutMs,
      })
    );

    const logSummary = (status: number, winner: string) => {
      console.log(
        formatTextDmSummaryLog({
          reqId,
          personaId,
          status,
          winner,
          attempts: attemptCount,
          skipped: skippedCount,
          prepMs,
          linkMs,
          totalMs: Date.now() - reqStartMs,
          memCheckpoint: false,
        })
      );
    };

    try {
      const rawCustomApiKey =
        clientCustomApiKey || (userId ? await getUserDecryptedApiKey(userId) : null) || '';
      const resolver = options.getTextClient;
      if (!resolver && !ollamaConfig) {
        prepMs = Date.now() - reqStartMs;
        logSummary(500, 'none');
        res.status(500).json({ error: 'Text chat client is not configured.' });
        return;
      }
      const { client } = resolver ? resolver(rawCustomApiKey) : { client: null };
      if (!client && !ollamaConfig) {
        prepMs = Date.now() - reqStartMs;
        logSummary(400, 'none');
        res.status(400).json({
          error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
        });
        return;
      }

      const isCameoRequest = Boolean(rawCameoPersonaId && rawCameoPersonaId !== personaId);
      let roomPersonaName =
        typeof body.roomPersonaName === 'string' && body.roomPersonaName.trim()
          ? body.roomPersonaName.trim().slice(0, 60)
          : typeof body.personaName === 'string' && body.personaName.trim()
            ? body.personaName.trim().slice(0, 60)
            : 'Persona';
      let responderPersonaId = personaId;
      let personaName = roomPersonaName;
      let baseInstruction =
        typeof body.systemInstruction === 'string' && body.systemInstruction.trim()
          ? body.systemInstruction.slice(0, 64_000)
          : DEFAULT_SYSTEM_INSTRUCTIONS;
      let cameoSpeaker: CaptionCameoSpeaker | null = null;
      let memoryEnabled = true;
      let useGlobalMemory = true;
      let injectRecaps = false;
      let todayArcEnabled = true;
      let todayArcState: PersonaTodayArcState | null = null;
      let globalMemoryContent = '';
      let aboutYouProfile = sanitizeAboutYouProfile(null);
      let personaMemoryContent = '';
      let recentSummaries: Array<{
        summary: string;
        startedAt?: string | null;
        createdAt?: string | null;
      }> = [];
      let historyItems: TextChatHistoryItem[] = [];
      let lastMessageAt: Date | number | string | null = null;
      let continuityBlocks: string[] = [];
      let latestHistoryCreatedAtMs = 0;
      let existingUserRow: MessageRow | null = null;
      let reusedLinkPreview: CaptionLinkPreview | null = null;
      let resolvedTimeZone: string | undefined =
        typeof body.timeZone === 'string' && body.timeZone.trim()
          ? body.timeZone.trim().slice(0, 80)
          : undefined;

      if (dbEnabled && userId) {
        const pool = getPool();
        const personaRes = await pool.query<{
          id: string;
          name: string;
          avatar_color: string;
          system_instruction: string;
        }>(
          'SELECT id, name, avatar_color, system_instruction FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
          [userId, personaId]
        );
        const personaRow = personaRes.rows[0];
        if (!personaRow) {
          prepMs = Date.now() - reqStartMs;
          logSummary(404, 'none');
          res.status(404).json({ error: 'Persona not found.' });
          return;
        }
        roomPersonaName = personaRow.name;
        personaName = personaRow.name;
        baseInstruction = personaRow.system_instruction;

        // Strictly enforce user_id isolation when a cameo persona is requested
        if (isCameoRequest) {
          const cameoRes = await pool.query<{
            id: string;
            name: string;
            avatar_color: string;
            system_instruction: string;
          }>(
            'SELECT id, name, avatar_color, system_instruction FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
            [userId, rawCameoPersonaId]
          );
          const cameoRow = cameoRes.rows[0];
          if (!cameoRow) {
            prepMs = Date.now() - reqStartMs;
            logSummary(404, 'none');
            res.status(404).json({ error: 'Mentioned persona not found.' });
            return;
          }
          responderPersonaId = cameoRow.id;
          personaName = cameoRow.name;
          baseInstruction = cameoRow.system_instruction;
          cameoSpeaker = sanitizeCameoSpeaker({
            personaId: cameoRow.id,
            name: cameoRow.name,
            color: cameoRow.avatar_color,
          });
        }

        const [globalRes, memRes, sumRes, histRes, safeTz, todayArcRes, userSettingsRes] = await Promise.all([
          pool.query<{ content: string; profile_json: Record<string, unknown> | null }>(
            'SELECT content, profile_json FROM user_global_memory WHERE user_id = $1 LIMIT 1',
            [userId]
          ),
          // Read-only memory strictly for the responding persona (never mutated by cameo replies)
          pool.query<{
            content: string;
            memory_enabled: boolean;
            use_global_memory: boolean;
            inject_recaps: boolean;
          }>(
            `SELECT content, memory_enabled, use_global_memory, inject_recaps
             FROM persona_memory
             WHERE user_id = $1 AND persona_id = $2
             LIMIT 1`,
            [userId, responderPersonaId]
          ),
          pool.query<{ summary: string; started_at: Date | string | null; created_at: Date | string }>(
            `SELECT summary, started_at, created_at
             FROM call_summaries
             WHERE user_id = $1 AND persona_id = $2
             ORDER BY created_at DESC
             LIMIT $3`,
            [userId, responderPersonaId, DEFAULT_MAX_INJECTED_SUMMARIES]
          ),
          // Rolling 28-message thread strictly from room A (`personaId`)
          pool.query<MessageRow>(
            `SELECT id, persona_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, created_at
             FROM (
               SELECT id, persona_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, created_at
               FROM messages
               WHERE user_id = $1 AND persona_id = $2 AND role IN ('user', 'model')
               ORDER BY created_at DESC, id DESC
               LIMIT $3
             ) recent
             ORDER BY created_at ASC, id ASC`,
            [userId, personaId, DEFAULT_TEXT_CHAT_CONTEXT_WINDOW]
          ),
          resolveSafePostgresTimeZone(pool, body.timeZone),
          !isCameoRequest
            ? pool.query<PersonaTodayArcRow>(
                `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                        last_summarized_message_id, last_summarized_created_at, updated_at
                 FROM persona_today_arc
                 WHERE user_id = $1 AND persona_id = $2
                 LIMIT 1`,
                [userId, responderPersonaId]
              )
            : Promise.resolve({ rows: [] as PersonaTodayArcRow[] }),
          !isCameoRequest
            ? pool.query<{ settings_json: Record<string, unknown> | null }>(
                'SELECT settings_json FROM user_settings WHERE user_id = $1 LIMIT 1',
                [userId]
              )
            : Promise.resolve({ rows: [] as Array<{ settings_json: Record<string, unknown> | null }> }),
        ]);

        if (reuseExistingUserMessage) {
          existingUserRow =
            histRes.rows.find((row) => row.id === rawClientUserMsgId && row.role === 'user') ?? null;
          if (!existingUserRow) {
            const lookupRes = await pool.query<MessageRow>(
              `SELECT id, persona_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, created_at
               FROM messages
               WHERE user_id = $1 AND persona_id = $2 AND id = $3 AND role = 'user'
               LIMIT 1`,
              [userId, personaId, rawClientUserMsgId]
            );
            existingUserRow = lookupRes.rows[0] ?? null;
          }
          if (!existingUserRow) {
            prepMs = Date.now() - reqStartMs;
            logSummary(404, 'none');
            res.status(404).json({ error: 'Referenced user message was not found in this chat.' });
            return;
          }
          const savedMeta =
            existingUserRow.meta_json && typeof existingUserRow.meta_json === 'object'
              ? existingUserRow.meta_json
              : {};
          reusedLinkPreview = sanitizeCaptionLinkPreview(savedMeta.linkPreview);
        }

        globalMemoryContent = globalRes.rows[0]?.content ?? '';
        aboutYouProfile = sanitizeAboutYouProfile(globalRes.rows[0]?.profile_json);
        if (memRes.rows[0]) {
          personaMemoryContent = memRes.rows[0].content ?? '';
          memoryEnabled = memRes.rows[0].memory_enabled !== false;
          useGlobalMemory = Boolean(memRes.rows[0].use_global_memory);
          injectRecaps = Boolean(memRes.rows[0].inject_recaps);
        }
        recentSummaries = sumRes.rows.map((row) => ({
          summary: row.summary,
          startedAt: toIsoOrNull(row.started_at),
          createdAt: toIsoOrNull(row.created_at),
        }));
        if (!isCameoRequest) {
          const rawUserSettings = userSettingsRes.rows[0]?.settings_json;
          todayArcEnabled =
            rawUserSettings && typeof rawUserSettings.todayArcEnabled === 'boolean'
              ? rawUserSettings.todayArcEnabled
              : true;
          todayArcState = todayArcRes.rows[0]
            ? mapTodayArcRow(todayArcRes.rows[0], responderPersonaId)
            : null;
        } else {
          todayArcEnabled = false;
          todayArcState = null;
        }
        historyItems = histRes.rows.map((row) => {
          const rowTs = new Date(row.created_at).getTime();
          if (Number.isFinite(rowTs) && rowTs > latestHistoryCreatedAtMs) {
            latestHistoryCreatedAtMs = rowTs;
          }
          const rowMeta =
            row.meta_json && typeof row.meta_json === 'object' ? row.meta_json : {};
          return {
            id: row.id,
            role: row.role,
            text: row.text,
            hasImage: Boolean(row.has_image || row.image_data_url),
            createdAt: toIsoOrNull(row.created_at),
            cameoSpeaker:
              row.role === 'model' ? sanitizeCameoSpeaker(rowMeta.cameoSpeaker) : null,
            kind: rowMeta.kind === 'divider' ? 'divider' : 'message',
          };
        });
        lastMessageAt = getLatestSavedMessageTimestamp(histRes.rows);
        resolvedTimeZone = safeTz;

        // Read-only cross-room cameo continuity (DB mode ignores any client-supplied blocks).
        // On cameo turns, load BOTH B's own-room excerpt and B's prior cameos in other rooms
        // (excluding the current room whose rolling thread is already in `contents`).
        try {
          if (isCameoRequest) {
            const [inboundBlock, outboundBlock] = await Promise.all([
              loadInboundOwnRoomBlock(pool, userId, responderPersonaId, personaName),
              loadOutboundCameoBlock(pool, userId, responderPersonaId, safeTz, {
                excludeRoomPersonaId: personaId,
              }),
            ]);
            continuityBlocks = [inboundBlock, outboundBlock].filter(Boolean);
          } else {
            const outboundBlock = await loadOutboundCameoBlock(pool, userId, personaId, safeTz, {
              lastPrivateDmAt: lastMessageAt,
            });
            if (outboundBlock) continuityBlocks = [outboundBlock];
          }
        } catch (err) {
          console.warn(
            'Cameo continuity skipped:',
            err instanceof Error ? err.message : String(err)
          );
        }
      } else {
        const rawCameoObj =
          isCameoRequest && body.cameoPersona && typeof body.cameoPersona === 'object'
            ? (body.cameoPersona as Record<string, unknown>)
            : null;
        if (rawCameoObj) {
          const parsedCameo = sanitizeCameoSpeaker({
            personaId: rawCameoObj.id ?? rawCameoPersonaId,
            name: rawCameoObj.name,
            color: rawCameoObj.color,
          });
          if (parsedCameo) {
            responderPersonaId = parsedCameo.personaId;
            personaName = parsedCameo.name;
            cameoSpeaker = parsedCameo;
            if (
              typeof rawCameoObj.systemInstruction === 'string' &&
              rawCameoObj.systemInstruction.trim()
            ) {
              baseInstruction = rawCameoObj.systemInstruction.slice(0, 64_000);
            }
          }
        }
        const memCtxSource =
          rawCameoObj && rawCameoObj.memoryContext && typeof rawCameoObj.memoryContext === 'object'
            ? rawCameoObj.memoryContext
            : body.memoryContext;
        const memCtx =
          memCtxSource && typeof memCtxSource === 'object'
            ? (memCtxSource as Record<string, unknown>)
            : {};
        if (typeof memCtx.memoryEnabled === 'boolean') memoryEnabled = memCtx.memoryEnabled;
        if (typeof memCtx.useGlobalMemory === 'boolean') useGlobalMemory = memCtx.useGlobalMemory;
        if (typeof memCtx.injectRecaps === 'boolean') injectRecaps = memCtx.injectRecaps;
        if (!isCameoRequest) {
          if (typeof memCtx.todayArcEnabled === 'boolean') todayArcEnabled = memCtx.todayArcEnabled;
          if (memCtx.todayArc && typeof memCtx.todayArc === 'object') {
            todayArcState = sanitizeTodayArcState(memCtx.todayArc, responderPersonaId);
          }
        } else {
          todayArcEnabled = false;
          todayArcState = null;
        }
        if (typeof memCtx.globalMemory === 'string') globalMemoryContent = memCtx.globalMemory;
        if (memCtx.aboutYouProfile !== undefined) {
          aboutYouProfile = sanitizeAboutYouProfile(memCtx.aboutYouProfile);
        }
        if (typeof memCtx.personaMemory === 'string') personaMemoryContent = memCtx.personaMemory;
        if (Array.isArray(memCtx.recentSummaries)) {
          recentSummaries = memCtx.recentSummaries
            .filter(
              (s): s is Record<string, unknown> =>
                Boolean(s && typeof s === 'object' && typeof (s as Record<string, unknown>).summary === 'string')
            )
            .slice(0, DEFAULT_MAX_INJECTED_SUMMARIES)
            .map((s) => ({
              summary: String(s.summary),
              ...(typeof s.startedAt === 'string' && s.startedAt.trim()
                ? { startedAt: s.startedAt.trim() }
                : {}),
              ...(typeof s.createdAt === 'string' && s.createdAt.trim()
                ? { createdAt: s.createdAt.trim() }
                : {}),
            }));
        }
        if (Array.isArray(body.history)) {
          historyItems = body.history as TextChatHistoryItem[];
        }
        if (typeof body.lastMessageAt === 'number' || typeof body.lastMessageAt === 'string') {
          lastMessageAt = body.lastMessageAt;
        }
        if (reuseExistingUserMessage) {
          reusedLinkPreview = sanitizeCaptionLinkPreview(body.existingLinkPreview);
        }
        continuityBlocks = sanitizeClientContinuityBlocks(body.continuityBlocks);
      }

      const cameoContext: TextChatCameoContext | null = cameoSpeaker
        ? {
            roomPersonaName,
            cameoPersonaId: cameoSpeaker.personaId,
            cameoPersonaName: cameoSpeaker.name,
          }
        : null;

      const now = new Date();
      const systemInstruction = buildTextDmSystemInstruction({
        baseInstruction,
        personaName,
        now,
        timeZone: resolvedTimeZone,
        lastMessageAt,
        memoryEnabled,
        globalMemory: globalMemoryContent,
        aboutYouProfile,
        personaMemory: personaMemoryContent,
        useGlobalMemory,
        injectRecaps,
        todayArcEnabled,
        todayArc: todayArcState,
        recentSummaries,
        cameoContext,
        continuityBlocks,
      });

      prepMs = Date.now() - reqStartMs;

      const resolvedLinkBundle = await linkPreviewPromise;
      const resolvedLinkResult = resolvedLinkBundle?.result ?? null;
      if (resolvedLinkBundle) {
        linkMs = resolvedLinkBundle.elapsedMs;
      }
      let linkContext: string | null = null;
      let storedLinkPreview: CaptionLinkPreview | null = null;
      if (reuseExistingUserMessage) {
        if (reusedLinkPreview) {
          storedLinkPreview = reusedLinkPreview;
          linkContext = formatLinkPreviewForModel({ ...reusedLinkPreview, excerpt: '' });
        }
      } else if (resolvedLinkResult && resolvedLinkResult.ok) {
        linkContext = formatLinkPreviewForModel(resolvedLinkResult.preview);
        storedLinkPreview = toCaptionLinkPreview(resolvedLinkResult.preview);
      }

      const contents = buildTextChatContents(
        historyItems,
        {
          text: cleanedText,
          imageDataUrl: parsedImage?.dataUrl ?? null,
          linkContext,
          recallContext,
        },
        {
          maxMessages: DEFAULT_TEXT_CHAT_CONTEXT_WINDOW,
          cameoContext,
          reuseExistingUserMessage,
          existingUserMessageId: rawClientUserMsgId || null,
          now,
          timeZone: resolvedTimeZone,
        }
      );

      let replyText = '';
      let usedModel = modelChain[0];
      let usedFallback: TextChatFallbackKind = null;
      let usedThinkingLevel: 'minimal' | 'low' | null = null;
      let usedLatencyMs: number | null = null;
      let usedTurnTokens: TurnTokenUsageFields = {};
      let imageOmittedByFallback = false;
      let tokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      let sawRateLimit = false;
      let lastCascadeErrorMsg = '';

      if (client) {
        const { skippedCoolingDown } = textChatCooldowns.selectCandidates(
          modelChain,
          cooldownScope
        );
        const skippedMap = new Map(skippedCoolingDown.map((entry) => [entry.model, entry]));
        if (skippedCoolingDown.length > 0) {
          sawRateLimit = skippedCoolingDown.some((entry) => entry.reason.includes('429'));
        }

        const runGeminiModel = async (candidateModel: string, includeThinking: boolean) => {
          const level = includeThinking ? resolveThinkingLevelForModel(candidateModel) : null;
          const thinkingLevel =
            level === 'LOW'
              ? ThinkingLevel.LOW
              : level === 'MINIMAL'
                ? ThinkingLevel.MINIMAL
                : undefined;
          return client.models.generateContent({
            model: candidateModel,
            contents,
            config: {
              systemInstruction,
              httpOptions: {
                timeout: geminiAttemptTimeoutMs,
              },
              ...(thinkingLevel
                ? {
                    thinkingConfig: {
                      thinkingLevel,
                    },
                  }
                : {}),
            },
          });
        };

        const resolveNextTarget = (idx: number): string => {
          if (idx + 1 < modelChain.length) return modelChain[idx + 1];
          return ollamaConfig ? `ollama:${ollamaConfig.model}` : 'none';
        };

        for (let idx = 0; idx < modelChain.length; idx += 1) {
          const candidateModel = modelChain[idx];
          const nextTarget = resolveNextTarget(idx);
          const skipped = skippedMap.get(candidateModel);
          if (skipped) {
            skippedCount += 1;
            console.log(
              formatTextDmAttemptLog({
                reqId,
                model: candidateModel,
                outcome: 'skipped_cooldown',
                elapsedMs: 0,
                retryInSec: skipped.retryInSec,
                reason: skipped.reason,
                next: nextTarget,
              })
            );
            continue;
          }

          attemptCount += 1;
          let activeAttemptStartMs = Date.now();
          let attemptUsedThinkingLevel: 'minimal' | 'low' | null = (() => {
            const lvl = resolveThinkingLevelForModel(candidateModel);
            return lvl === 'LOW' ? 'low' : lvl === 'MINIMAL' ? 'minimal' : null;
          })();
          try {
            let response;
            try {
              response = await runGeminiModel(candidateModel, true);
            } catch (firstErr) {
              if (
                resolveThinkingLevelForModel(candidateModel) !== null &&
                isThinkingConfigUnsupportedError(firstErr)
              ) {
                console.warn(
                  formatTextDmAttemptLog({
                    reqId,
                    model: candidateModel,
                    outcome: 'HTTP_400',
                    elapsedMs: Date.now() - activeAttemptStartMs,
                    reason: 'thinkingConfig not supported by model',
                    next: 'retry_no_thinking',
                  })
                );
                attemptCount += 1;
                activeAttemptStartMs = Date.now();
                attemptUsedThinkingLevel = null;
                response = await runGeminiModel(candidateModel, false);
              } else {
                throw firstErr;
              }
            }

            const elapsedMs = Date.now() - activeAttemptStartMs;
            const candidateText = (response.text ?? '').trim().slice(0, 32_000);
            if (!candidateText) {
              textChatCooldowns.markCooldown(
                cooldownScope,
                candidateModel,
                TRANSIENT_ERROR_COOLDOWN_MS,
                'Empty reply (502)',
                'transient'
              );
              lastCascadeErrorMsg = `${candidateModel} returned an empty reply.`;
              console.warn(
                formatTextDmAttemptLog({
                  reqId,
                  model: candidateModel,
                  outcome: 'HTTP_502',
                  elapsedMs,
                  cooldownSec: Math.round(TRANSIENT_ERROR_COOLDOWN_MS / 1000),
                  reason: 'Empty reply (502)',
                  next: nextTarget,
                })
              );
              continue;
            }

            textChatCooldowns.clearCooldown(cooldownScope, candidateModel);
            replyText = candidateText;
            usedModel = candidateModel;
            usedFallback = null;
            usedThinkingLevel = attemptUsedThinkingLevel;
            usedLatencyMs = elapsedMs;
            usedTurnTokens = extractTurnTokenUsage(response.usageMetadata, 'generate_content');
            tokenUsage = extractGeminiUsageMetadata(response.usageMetadata);
            console.log(
              formatTextDmAttemptLog({
                reqId,
                model: candidateModel,
                outcome: 'ok',
                elapsedMs,
                tokens: tokenUsage,
              })
            );
            break;
          } catch (modelErr) {
            const elapsedMs = Date.now() - activeAttemptStartMs;
            const classified = classifyCascadeError(modelErr);
            const outcome = formatCascadeAttemptOutcome(classified, modelErr);
            if (classified.category === 'auth') {
              console.warn(
                formatTextDmAttemptLog({
                  reqId,
                  model: candidateModel,
                  outcome,
                  elapsedMs,
                  reason: classified.reason,
                  next: 'abort',
                })
              );
              logSummary(401, 'none');
              res.status(401).json({
                error: 'API key rejected — check your Custom API Key in Settings.',
              });
              return;
            }
            if (classified.category === 'bad_request') {
              console.warn(
                formatTextDmAttemptLog({
                  reqId,
                  model: candidateModel,
                  outcome,
                  elapsedMs,
                  reason: classified.reason,
                  next: 'abort',
                })
              );
              logSummary(400, 'none');
              res.status(400).json({
                error:
                  redactSensitiveErrorText(classified.rawMessage, 180) ||
                  'Invalid request payload.',
              });
              return;
            }
            if (
              classified.category === 'rate_limit_daily' ||
              classified.category === 'rate_limit_burst'
            ) {
              sawRateLimit = true;
            }
            lastCascadeErrorMsg = classified.rawMessage;
            textChatCooldowns.markCooldown(
              cooldownScope,
              candidateModel,
              classified.cooldownMs,
              classified.reason,
              classified.category
            );
            console.warn(
              formatTextDmAttemptLog({
                reqId,
                model: candidateModel,
                outcome,
                elapsedMs,
                cooldownSec: Math.round(classified.cooldownMs / 1000),
                reason: classified.reason,
                next: nextTarget,
              })
            );
          }
        }
      }

      // Strictly opt-in local Ollama last-resort fallback when ALL Gemini models failed/cooled down
      if (!replyText && ollamaConfig) {
        attemptCount += 1;
        const ollamaStartMs = Date.now();
        const ollamaModelTag = `ollama:${ollamaConfig.model}`;
        let ollamaHttpStatus: number | null = null;
        try {
          const ollamaBuilt = buildOllamaChatMessages({
            systemInstruction,
            history: historyItems,
            currentText: cleanedText,
            linkContext,
            recallContext,
            hasImage: Boolean(parsedImage),
            cameoContext,
            reuseExistingUserMessage,
            existingUserMessageId: rawClientUserMsgId || null,
          });
          const runOllamaRequest = async (disableThinking: boolean) =>
            fetch(ollamaConfig.url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(
                buildOllamaRequestBody({
                  model: ollamaConfig.model,
                  messages: ollamaBuilt.messages,
                  disableThinking,
                })
              ),
              signal: AbortSignal.timeout(OLLAMA_FALLBACK_TIMEOUT_MS),
            });

          let ollamaRes = await runOllamaRequest(true);
          if (ollamaRes.status === 400) {
            ollamaRes = await runOllamaRequest(false);
          }
          if (!ollamaRes.ok) {
            ollamaHttpStatus = ollamaRes.status;
            throw new Error(`Ollama fallback returned HTTP ${ollamaRes.status}`);
          }
          const ollamaJson = (await ollamaRes.json().catch(() => null)) as unknown;
          const ollamaText = extractOllamaReplyText(ollamaJson);
          if (!ollamaText) {
            ollamaHttpStatus = 502;
            throw new Error('Ollama fallback returned an empty reply.');
          }
          replyText = ollamaText;
          usedModel = ollamaConfig.model;
          usedFallback = 'ollama';
          usedThinkingLevel = null;
          usedLatencyMs = Date.now() - ollamaStartMs;
          usedTurnTokens = {};
          imageOmittedByFallback = ollamaBuilt.imageOmitted;
          tokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
          console.log(
            formatTextDmAttemptLog({
              reqId,
              model: ollamaModelTag,
              outcome: 'ok',
              elapsedMs: usedLatencyMs,
            })
          );
        } catch (ollamaErr) {
          const msg = ollamaErr instanceof Error ? ollamaErr.message : String(ollamaErr);
          const timedOut = isCascadeTimeoutError(ollamaErr);
          const ollamaOutcome = timedOut
            ? 'timeout'
            : ollamaHttpStatus
              ? `HTTP_${ollamaHttpStatus}`
              : 'error';
          const ollamaReason = timedOut
            ? `Ollama timed out (${Math.round(OLLAMA_FALLBACK_TIMEOUT_MS / 1000)}s)`
            : ollamaHttpStatus === 502
              ? 'Ollama empty reply'
              : ollamaHttpStatus
                ? `Ollama returned HTTP ${ollamaHttpStatus}`
                : 'Ollama request failed';
          console.warn(
            formatTextDmAttemptLog({
              reqId,
              model: ollamaModelTag,
              outcome: ollamaOutcome,
              elapsedMs: Date.now() - ollamaStartMs,
              reason: ollamaReason,
              next: 'none',
            })
          );
          lastCascadeErrorMsg = lastCascadeErrorMsg || msg;
        }
      }

      // Log exact Gemini token usage only when a Gemini model answered (never inflate Paid-API Value with local Ollama)
      if (
        usedFallback === null &&
        dbEnabled &&
        userId &&
        (tokenUsage.inputTokens > 0 ||
          tokenUsage.outputTokens > 0 ||
          tokenUsage.totalTokens > 0)
      ) {
        try {
          const pool = getPool();
          await pool.query(
            `INSERT INTO ai_token_events (
               id, user_id, persona_id, model, operation,
               input_tokens, output_tokens, total_tokens, created_at
             )
             VALUES ($1, $2, $3, $4, 'text_chat', $5, $6, $7, NOW())`,
            [
              crypto.randomUUID(),
              userId,
              responderPersonaId,
              usedModel,
              tokenUsage.inputTokens,
              tokenUsage.outputTokens,
              tokenUsage.totalTokens,
            ]
          );
        } catch (tokenLogErr) {
          const msg = tokenLogErr instanceof Error ? tokenLogErr.message : String(tokenLogErr);
          console.warn('[Vesper TokenLog] Failed to persist text_chat ai_token_events row:', msg);
        }
      }

      if (!replyText) {
        if (sawRateLimit) {
          const retrySec = textChatCooldowns.getSoonestRetrySeconds(modelChain, cooldownScope);
          const retryHint =
            retrySec && retrySec > 0 ? ` Try again in ~${retrySec}s` : ' Wait briefly';
          logSummary(429, 'none');
          res.status(429).json({
            error: `All Gemini text models are currently rate-limited (429).${retryHint} or check your Custom API Key in Settings.`,
          });
          return;
        }
        logSummary(502, 'none');
        res.status(502).json({
          error: lastCascadeErrorMsg
            ? formatHumanReadableAiError(lastCascadeErrorMsg)
            : 'No reply was returned. Please try again.',
        });
        return;
      }

      if ((resetEpochByKey.get(lockKey) ?? 0) !== startResetEpoch) {
        logSummary(409, 'none');
        res.status(409).json({
          error: 'Persona was reset while generating reply.',
          code: 'reset_in_progress',
        });
        return;
      }

      const userCreatedAt = existingUserRow
        ? new Date(existingUserRow.created_at)
        : new Date();
      const modelCreatedAtMs = reuseExistingUserMessage
        ? Math.max(Date.now(), latestHistoryCreatedAtMs + 1, userCreatedAt.getTime() + 1)
        : Math.max(userCreatedAt.getTime() + 1, latestHistoryCreatedAtMs + 1);
      const modelCreatedAt = new Date(modelCreatedAtMs);
      const userMessageId =
        existingUserRow?.id ||
        rawClientUserMsgId ||
        `user-${userCreatedAt.getTime()}-${crypto.randomUUID().slice(0, 6)}`;
      const modelMessageId = `model-${modelCreatedAt.getTime()}-${crypto.randomUUID().slice(0, 6)}`;
      const storedUserText = existingUserRow?.text ?? (cleanedText || 'Shared an image');
      const storedImageDataUrl = existingUserRow
        ? existingUserRow.image_data_url
        : (parsedImage?.dataUrl ?? null);
      const hasImage = existingUserRow
        ? Boolean(existingUserRow.has_image || existingUserRow.image_data_url)
        : Boolean(storedImageDataUrl);
      const attachmentCount = existingUserRow
        ? Math.max(hasImage ? 1 : 0, Number(existingUserRow.attachment_count ?? 0))
        : (hasImage ? 1 : 0);

      const userMetaJson: Record<string, unknown> = existingUserRow?.meta_json
        ? { ...existingUserRow.meta_json }
        : {
            kind: 'message',
            inputMode: 'text',
            channel: 'text_dm',
            ...(storedLinkPreview ? { linkPreview: storedLinkPreview } : {}),
            ...(recalledMoment ? { recalledMoment } : {}),
          };
      const modelMetaJson: Record<string, unknown> = {
        kind: 'message',
        inputMode: 'text',
        channel: 'text_dm',
        model: usedModel,
        ...(usedFallback ? { fallback: usedFallback } : {}),
        ...(cameoSpeaker ? { cameoSpeaker } : {}),
      };
      const modelTurnMetrics: TurnMetrics | null = sanitizeTurnMetrics({
        engine: cameoSpeaker ? 'cameo' : 'text_dm',
        model: usedModel,
        ...(usedFallback ? { fallback: usedFallback } : {}),
        ...(usedThinkingLevel ? { thinkingLevel: usedThinkingLevel } : {}),
        ...(usedLatencyMs !== null ? { latencyMs: usedLatencyMs } : {}),
        ...usedTurnTokens,
      });

      if (dbEnabled && userId) {
        const pool = getPool();
        if (!reuseExistingUserMessage) {
          await pool.query(
            `INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, created_at)
             VALUES ($1, $2, $3, 'user', $4, $5, 'text', $6, $7, $8::jsonb, $9)
             ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
               text = EXCLUDED.text,
               image_data_url = COALESCE(EXCLUDED.image_data_url, messages.image_data_url),
               input_mode = 'text',
               has_image = messages.has_image OR EXCLUDED.has_image,
               attachment_count = GREATEST(messages.attachment_count, EXCLUDED.attachment_count),
               meta_json = COALESCE(messages.meta_json, '{}'::jsonb) || EXCLUDED.meta_json`,
            [
              userMessageId,
              personaId,
              userId,
              storedUserText,
              storedImageDataUrl,
              hasImage,
              attachmentCount,
              JSON.stringify(userMetaJson),
              userCreatedAt,
            ]
          );
        }

        await pool.query(
          `INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, turn_metrics, created_at)
           VALUES ($1, $2, $3, 'model', $4, NULL, 'text', false, 0, $5::jsonb, $6::jsonb, $7)
           ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
             text = EXCLUDED.text,
             input_mode = 'text',
             meta_json = EXCLUDED.meta_json,
             turn_metrics = COALESCE(EXCLUDED.turn_metrics, messages.turn_metrics)`,
          [
            modelMessageId,
            personaId,
            userId,
            replyText,
            JSON.stringify(modelMetaJson),
            modelTurnMetrics ? JSON.stringify(modelTurnMetrics) : null,
            modelCreatedAt,
          ]
        );

        await pool.query(
          `UPDATE personas
           SET last_message_at = GREATEST(COALESCE(last_message_at, to_timestamp(0)), $3::timestamptz)
           WHERE user_id = $1 AND id = $2`,
          [userId, personaId, modelCreatedAt]
        );
        semanticIndexer.invalidateUserCache(userId);
        semanticIndexer.scheduleUserSemanticAutoIndex(userId);
        touchUserLastActive(userId);
      }

      const userMessage = mapMessageRowToCaption({
        id: userMessageId,
        persona_id: personaId,
        role: 'user',
        text: storedUserText,
        image_data_url: storedImageDataUrl,
        input_mode: 'text',
        has_image: hasImage,
        attachment_count: attachmentCount,
        meta_json: userMetaJson,
        created_at: userCreatedAt,
      });

      const modelMessage = mapMessageRowToCaption({
        id: modelMessageId,
        persona_id: personaId,
        role: 'model',
        text: replyText,
        image_data_url: null,
        input_mode: 'text',
        has_image: false,
        attachment_count: 0,
        meta_json: modelMetaJson,
        turn_metrics: modelTurnMetrics as Record<string, unknown> | null,
        created_at: modelCreatedAt,
      });

      logSummary(201, usedFallback === 'ollama' ? `ollama(${usedModel})` : usedModel);
      res.status(201).json({
        userMessage,
        modelMessage,
        model: usedModel,
        fallback: usedFallback,
        ...(imageOmittedByFallback ? { imageOmittedByFallback: true } : {}),
        tokenUsage,
        lastMessageAt: modelCreatedAt.toISOString(),
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : 'Text chat failed.';
      const lower = rawMessage.toLowerCase();
      if (
        lower.includes('429') ||
        lower.includes('quota') ||
        lower.includes('resource_exhausted')
      ) {
        logSummary(429, 'none');
        res.status(429).json({
          error: 'Rate limit hit (429) — wait briefly or check your Custom API Key in Settings.',
        });
        return;
      }
      if (
        lower.includes('api_key_invalid') ||
        lower.includes('api key not valid') ||
        lower.includes('permission_denied') ||
        lower.includes('403') ||
        lower.includes('401')
      ) {
        logSummary(401, 'none');
        res.status(401).json({
          error: 'API key rejected — check your Custom API Key in Settings.',
        });
        return;
      }
      logSummary(500, 'none');
      res.status(500).json({
        error:
          redactSensitiveErrorText(rawMessage, 180) ||
          'Could not send message. Please try again.',
      });
    }
  });

  // Honest persona reset:
  // - scope === 'chat': wipes visible messages & last_message_at only (keeps persona_memory & call_summaries)
  // - scope === 'full': atomically wipes messages, last_message_at, persona_memory notes, and call_summaries
  //                     while leaving user_global_memory and persona prompt intact.
  router.post('/personas/:id/reset', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawScope = typeof body.scope === 'string' ? body.scope.trim().toLowerCase() : 'full';
    if (rawScope !== 'chat' && rawScope !== 'full') {
      res.status(400).json({ error: 'Reset scope must be "chat" or "full".' });
      return;
    }
    const scope: 'chat' | 'full' = rawScope;

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const ownerCheck = await client.query<{ id: string; is_locked: boolean }>(
        'SELECT id, is_locked FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      const ownerRow = ownerCheck.rows[0];
      if (!ownerRow) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }
      if (ownerRow.is_locked) {
        const verify = await verifyUserPasswordForLockedAction(
          client,
          auth.userId,
          body.password,
          scope === 'full' ? 'full reset this persona' : 'clear chat history'
        );
        if (!verify.ok) {
          await client.query('ROLLBACK');
          if (verify.status === 429 && verify.retryAfterSec) {
            res.setHeader('Retry-After', String(verify.retryAfterSec));
          }
          res.status(verify.status).json({ error: verify.error, code: verify.code });
          return;
        }
      }

      await client.query('DELETE FROM messages WHERE user_id = $1 AND persona_id = $2', [
        auth.userId,
        personaId,
      ]);
      await client.query(
        scope === 'full'
          ? 'UPDATE personas SET last_message_at = NULL, last_call_end = NULL WHERE user_id = $1 AND id = $2'
          : 'UPDATE personas SET last_message_at = NULL WHERE user_id = $1 AND id = $2',
        [auth.userId, personaId]
      );

      if (scope === 'full') {
        const lockKey = `${auth.userId}::${personaId}`;
        resetEpochByKey.set(lockKey, (resetEpochByKey.get(lockKey) ?? 0) + 1);
        bumpTodayArcMutationEpoch(lockKey);
        const memRes = await client.query<{
          memory_enabled: boolean;
          auto_update: boolean;
          use_global_memory: boolean;
          inject_recaps: boolean;
        }>(
          `UPDATE persona_memory
           SET content = '', items_json = '[]'::jsonb, updated_at = NOW()
           WHERE user_id = $1 AND persona_id = $2
           RETURNING memory_enabled, auto_update, use_global_memory, inject_recaps`,
          [auth.userId, personaId]
        );
        await client.query(
          'DELETE FROM call_summaries WHERE user_id = $1 AND persona_id = $2',
          [auth.userId, personaId]
        );
        await client.query(
          'DELETE FROM persona_memory_snapshots WHERE user_id = $1 AND persona_id = $2',
          [auth.userId, personaId]
        );
        await client.query(
          'DELETE FROM persona_today_arc WHERE user_id = $1 AND persona_id = $2',
          [auth.userId, personaId]
        );
        await client.query('COMMIT');
        semanticIndexer.invalidateUserCache(auth.userId);

        const existingPrefs = memRes.rows[0];
        res.json({
          ok: true,
          scope,
          memory: {
            personaId,
            content: '',
            items: [],
            memoryEnabled: existingPrefs ? existingPrefs.memory_enabled !== false : true,
            autoUpdate: existingPrefs ? Boolean(existingPrefs.auto_update) : true,
            useGlobalMemory: existingPrefs ? Boolean(existingPrefs.use_global_memory) : true,
            injectRecaps: existingPrefs ? Boolean(existingPrefs.inject_recaps) : false,
            updatedAt: null,
          },
          summaries: [],
          todayArc: createEmptyTodayArcState(personaId),
        });
        return;
      }

      await client.query('COMMIT');
      semanticIndexer.invalidateUserCache(auth.userId);
      res.json({ ok: true, scope });
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: 'Failed to reset persona.' });
    } finally {
      client.release();
    }
  });

  // ---- User Settings (Synced prefs + AES-256-GCM encrypted API key) ----

  router.get('/settings', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<{
        encrypted_api_key: string | null;
        settings_json: Record<string, unknown> | null;
        user_avatar_type: string | null;
        user_avatar_value: string | null;
        user_accent_color: string | null;
        voice_fx_presets: unknown | null;
      }>(
        `SELECT encrypted_api_key, settings_json, user_avatar_type, user_avatar_value, user_accent_color, voice_fx_presets
         FROM user_settings
         WHERE user_id = $1
         LIMIT 1`,
        [auth.userId]
      );

      const row = result.rows[0];
      const rawSettings = row?.settings_json && typeof row.settings_json === 'object' ? row.settings_json : {};
      const decryptedKey = row?.encrypted_api_key
        ? decryptSecret(row.encrypted_api_key, getActiveSessionSecret())
        : null;
      const avatar = sanitizeUserAvatar({
        type: row?.user_avatar_type,
        value: row?.user_avatar_value,
      });
      const userAccentColor = sanitizeUserAccentColor(row?.user_accent_color);
      const voiceFxPresets = sanitizeVoiceFxCustomPresets(row?.voice_fx_presets);

      res.json({
        settings: {
          liveModel: normalizeLiveModelId(rawSettings.liveModel ?? DEFAULT_LIVE_MODEL_ID),
          googleSearchEnabled:
            typeof rawSettings.googleSearchEnabled === 'boolean'
              ? rawSettings.googleSearchEnabled
              : false,
          pushToTalkEnabled:
            typeof rawSettings.pushToTalkEnabled === 'boolean'
              ? rawSettings.pushToTalkEnabled
              : false,
          callChimesEnabled:
            typeof rawSettings.callChimesEnabled === 'boolean'
              ? rawSettings.callChimesEnabled
              : true,
          alwaysShowTelemetry:
            typeof rawSettings.alwaysShowTelemetry === 'boolean'
              ? rawSettings.alwaysShowTelemetry
              : false,
          todayArcEnabled:
            typeof rawSettings.todayArcEnabled === 'boolean'
              ? rawSettings.todayArcEnabled
              : true,
          todayArcMidCallRefreshEnabled:
            typeof rawSettings.todayArcMidCallRefreshEnabled === 'boolean'
              ? rawSettings.todayArcMidCallRefreshEnabled
              : false,
          aiVolume: clampAiVolume(rawSettings.aiVolume, AI_VOLUME_DEFAULT),
          activePersonaId:
            typeof rawSettings.activePersonaId === 'string' ? rawSettings.activePersonaId : null,
          userAvatarType: avatar.avatarType,
          userAvatarValue: avatar.avatarValue,
          userAccentColor,
          voiceFxPresets,
        },
        hasSavedCustomApiKey: Boolean(decryptedKey),
        apiKeyPreview: maskApiKeyPreview(decryptedKey),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load synced settings.' });
    }
  });

  router.put('/settings', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawSettingsObj =
      body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
        ? (body.settings as Record<string, unknown>)
        : body;
    const settingsPatch = sanitizeSyncedSettingsPatch(rawSettingsObj);

    const hasAvatarType = 'userAvatarType' in rawSettingsObj;
    const hasAvatarValue = 'userAvatarValue' in rawSettingsObj;
    const hasAccentColor = 'userAccentColor' in rawSettingsObj;
    const hasVoiceFxPresets = 'voiceFxPresets' in rawSettingsObj;

    if (
      (hasAvatarType || hasAvatarValue) &&
      isOversizedOrInvalidUserAvatarImage(rawSettingsObj.userAvatarType, rawSettingsObj.userAvatarValue)
    ) {
      res.status(400).json({
        error: 'Avatar image must be a valid PNG, JPEG, or WebP under 60 KB.',
      });
      return;
    }

    if (hasAccentColor && isInvalidUserAccentColorInput(rawSettingsObj.userAccentColor)) {
      res.status(400).json({
        error: 'Invalid accent color hex value.',
      });
      return;
    }

    const clearCustomApiKey = body.clearCustomApiKey === true;
    const incomingApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';

    try {
      const pool = getPool();
      const existingRes = await pool.query<{
        encrypted_api_key: string | null;
        settings_json: Record<string, unknown> | null;
        user_avatar_type: string | null;
        user_avatar_value: string | null;
        user_accent_color: string | null;
        voice_fx_presets: unknown | null;
      }>(
        `SELECT encrypted_api_key, settings_json, user_avatar_type, user_avatar_value, user_accent_color, voice_fx_presets
         FROM user_settings
         WHERE user_id = $1
         LIMIT 1`,
        [auth.userId]
      );

      const existing = existingRes.rows[0];
      const mergedSettings = {
        ...(existing?.settings_json && typeof existing.settings_json === 'object'
          ? existing.settings_json
          : {}),
        ...settingsPatch,
      };

      const nextAvatar =
        hasAvatarType || hasAvatarValue
          ? sanitizeUserAvatar({
              type: hasAvatarType ? rawSettingsObj.userAvatarType : existing?.user_avatar_type,
              value: hasAvatarValue ? rawSettingsObj.userAvatarValue : existing?.user_avatar_value,
            })
          : sanitizeUserAvatar({
              type: existing?.user_avatar_type,
              value: existing?.user_avatar_value,
            });

      const nextAccentColor = hasAccentColor
        ? sanitizeUserAccentColor(rawSettingsObj.userAccentColor)
        : sanitizeUserAccentColor(existing?.user_accent_color);

      const nextVoiceFxPresets = hasVoiceFxPresets
        ? sanitizeVoiceFxCustomPresets(rawSettingsObj.voiceFxPresets)
        : sanitizeVoiceFxCustomPresets(existing?.voice_fx_presets);

      const secret = getActiveSessionSecret();
      let nextEncryptedKey = existing?.encrypted_api_key ?? null;
      if (clearCustomApiKey) {
        nextEncryptedKey = null;
      } else if (incomingApiKey.length > 0) {
        nextEncryptedKey = encryptSecret(incomingApiKey, secret);
      }

      await pool.query(
        `INSERT INTO user_settings (
           user_id, encrypted_api_key, settings_json,
           user_avatar_type, user_avatar_value, user_accent_color, voice_fx_presets, updated_at
         )
         VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7::jsonb, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           encrypted_api_key = EXCLUDED.encrypted_api_key,
           settings_json = EXCLUDED.settings_json,
           user_avatar_type = EXCLUDED.user_avatar_type,
           user_avatar_value = EXCLUDED.user_avatar_value,
           user_accent_color = EXCLUDED.user_accent_color,
           voice_fx_presets = EXCLUDED.voice_fx_presets,
           updated_at = NOW()`,
        [
          auth.userId,
          nextEncryptedKey,
          JSON.stringify(mergedSettings),
          nextAvatar.avatarType,
          nextAvatar.avatarValue,
          nextAccentColor,
          nextVoiceFxPresets.length > 0 ? JSON.stringify(nextVoiceFxPresets) : null,
        ]
      );

      const decryptedKey = nextEncryptedKey ? decryptSecret(nextEncryptedKey, secret) : null;
      res.json({
        settings: {
          ...mergedSettings,
          liveModel: normalizeLiveModelId(mergedSettings.liveModel ?? DEFAULT_LIVE_MODEL_ID),
          googleSearchEnabled:
            typeof mergedSettings.googleSearchEnabled === 'boolean'
              ? mergedSettings.googleSearchEnabled
              : false,
          pushToTalkEnabled:
            typeof mergedSettings.pushToTalkEnabled === 'boolean'
              ? mergedSettings.pushToTalkEnabled
              : false,
          callChimesEnabled:
            typeof mergedSettings.callChimesEnabled === 'boolean'
              ? mergedSettings.callChimesEnabled
              : true,
          alwaysShowTelemetry:
            typeof mergedSettings.alwaysShowTelemetry === 'boolean'
              ? mergedSettings.alwaysShowTelemetry
              : false,
          todayArcEnabled:
            typeof mergedSettings.todayArcEnabled === 'boolean'
              ? mergedSettings.todayArcEnabled
              : true,
          todayArcMidCallRefreshEnabled:
            typeof mergedSettings.todayArcMidCallRefreshEnabled === 'boolean'
              ? mergedSettings.todayArcMidCallRefreshEnabled
              : false,
          aiVolume: clampAiVolume(mergedSettings.aiVolume, AI_VOLUME_DEFAULT),
          activePersonaId:
            typeof mergedSettings.activePersonaId === 'string'
              ? mergedSettings.activePersonaId
              : null,
          userAvatarType: nextAvatar.avatarType,
          userAvatarValue: nextAvatar.avatarValue,
          userAccentColor: nextAccentColor,
          voiceFxPresets: nextVoiceFxPresets,
        },
        hasSavedCustomApiKey: Boolean(decryptedKey),
        apiKeyPreview: maskApiKeyPreview(decryptedKey),
      });
    } catch {
      res.status(500).json({ error: 'Failed to save synced settings.' });
    }
  });

  // ---- Full-Fidelity JSON Backup Export (Uncapped Postgres history + memory + recaps + Today's Arc + pins; NEVER exports API keys) ----

  router.get('/backup/export', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const rawScope = String(req.query.scope ?? 'all').trim().toLowerCase();
    const scope: 'all' | 'single' = rawScope === 'single' ? 'single' : 'all';
    const requestedPersonaId =
      typeof req.query.personaId === 'string' ? req.query.personaId.trim().slice(0, 120) : '';

    if (scope === 'single' && !requestedPersonaId) {
      res.status(400).json({ error: 'personaId is required for a single-persona backup.' });
      return;
    }

    try {
      const pool = getPool();
      const personasRes =
        scope === 'single'
          ? await pool.query<PersonaRow>(
              `SELECT id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, last_call_end, voice_name, mode, system_instruction, sort_order, pinned, last_message_at, created_at, updated_at
               FROM personas
               WHERE user_id = $1 AND id = $2
               LIMIT 1`,
              [auth.userId, requestedPersonaId]
            )
          : await pool.query<PersonaRow>(
              `SELECT id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, last_call_end, voice_name, mode, system_instruction, sort_order, pinned, last_message_at, created_at, updated_at
               FROM personas
               WHERE user_id = $1
               ORDER BY pinned DESC, GREATEST(COALESCE(last_message_at, created_at), created_at) DESC, updated_at DESC, sort_order ASC, created_at ASC`,
              [auth.userId]
            );

      if (personasRes.rows.length === 0) {
        res.status(404).json({
          error: scope === 'single' ? 'Persona not found.' : 'No personas found to export.',
        });
        return;
      }

      const personaFilterParams =
        scope === 'single' ? [auth.userId, requestedPersonaId] : [auth.userId];
      const personaFilterSql = scope === 'single' ? 'AND persona_id = $2' : '';
      const pmFilterSql = scope === 'single' ? 'AND pm.persona_id = $2' : '';

      const [messagesRes, memRes, summariesRes, arcRes, pinsRes, globalRes, settingsRes] =
        await Promise.all([
          pool.query<MessageRow>(
            `SELECT
               id,
               persona_id,
               role,
               text,
               CASE
                 WHEN image_data_url IS NOT NULL AND LENGTH(image_data_url) <= 250000 THEN image_data_url
                 ELSE NULL
               END AS image_data_url,
               input_mode,
               (has_image OR image_data_url IS NOT NULL) AS has_image,
               meta_json,
               turn_metrics,
               created_at
             FROM messages
             WHERE user_id = $1 ${personaFilterSql}
             ORDER BY created_at ASC, id ASC`,
            personaFilterParams
          ),
          pool.query<{
            persona_id: string;
            content: string;
            items_json: unknown;
            memory_enabled: boolean;
            auto_update: boolean;
            use_global_memory: boolean;
            inject_recaps: boolean;
            updated_at: Date | string | null;
          }>(
            `SELECT persona_id, content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
             FROM persona_memory
             WHERE user_id = $1 ${personaFilterSql}`,
            personaFilterParams
          ),
          pool.query<CallSummaryRow>(
            `SELECT id, persona_id, mode, summary, duration_seconds, message_count, start_message_id, started_at, end_reason, end_detail, created_at
             FROM call_summaries
             WHERE user_id = $1 ${personaFilterSql}
             ORDER BY created_at DESC`,
            personaFilterParams
          ),
          pool.query<PersonaTodayArcRow>(
            `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                    last_summarized_message_id, last_summarized_created_at, updated_at
             FROM persona_today_arc
             WHERE user_id = $1 ${personaFilterSql}`,
            personaFilterParams
          ),
          pool.query<PinnedMessageRow & { persona_id: string }>(
            `SELECT
               pm.persona_id,
               pm.message_id,
               pm.pinned_at,
               m.role,
               m.text,
               (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
               m.created_at
             FROM pinned_messages pm
             INNER JOIN messages m
               ON m.user_id = pm.user_id
              AND m.persona_id = pm.persona_id
              AND m.id = pm.message_id
             WHERE pm.user_id = $1
               ${pmFilterSql}
               AND m.role IN ('user', 'model')
               AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
             ORDER BY pm.pinned_at DESC, pm.message_id DESC`,
            personaFilterParams
          ),
          scope === 'all'
            ? pool.query<{
                content: string;
                profile_json: Record<string, unknown> | null;
                updated_at: Date | string | null;
              }>(
                `SELECT content, profile_json, updated_at
                 FROM user_global_memory
                 WHERE user_id = $1
                 LIMIT 1`,
                [auth.userId]
              )
            : Promise.resolve({
                rows: [] as Array<{
                  content: string;
                  profile_json: Record<string, unknown> | null;
                  updated_at: Date | string | null;
                }>,
              }),
          scope === 'all'
            ? pool.query<{ active_persona_id: string | null }>(
                `SELECT settings_json->>'activePersonaId' AS active_persona_id
                 FROM user_settings
                 WHERE user_id = $1
                 LIMIT 1`,
                [auth.userId]
              )
            : Promise.resolve({ rows: [] as Array<{ active_persona_id: string | null }> }),
        ]);

      const captionsByPersona = new Map<string, CaptionEntry[]>();
      for (const row of messagesRes.rows) {
        const list = captionsByPersona.get(row.persona_id) ?? [];
        list.push(mapMessageRowToCaption(row));
        captionsByPersona.set(row.persona_id, list);
      }

      const memoryByPersona: NonNullable<BuildFullBackupOptions['memoryByPersona']> = {};
      for (const row of memRes.rows) {
        const updatedAtIso = toIsoOrNull(row.updated_at);
        const resolvedItems = resolveMemoryItems(row.items_json, row.content, updatedAtIso);
        const syncedContent =
          resolvedItems.length > 0
            ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
            : row.content ?? '';
        const mem: ExportedPersonaMemory = {
          content: syncedContent,
          items: resolvedItems,
          memoryEnabled: row.memory_enabled !== false,
          autoUpdate: Boolean(row.auto_update),
          useGlobalMemory: Boolean(row.use_global_memory),
          injectRecaps: Boolean(row.inject_recaps),
          updatedAt: updatedAtIso,
        };
        memoryByPersona[row.persona_id] = {
          ...(memoryByPersona[row.persona_id] ?? {}),
          memory: mem,
        };
      }

      for (const row of summariesRes.rows) {
        const entry = mapCallSummaryRow(row);
        const current = memoryByPersona[row.persona_id] ?? {};
        const list = current.callSummaries ? [...current.callSummaries] : [];
        list.push(entry);
        memoryByPersona[row.persona_id] = {
          ...current,
          callSummaries: list,
        };
      }

      for (const row of arcRes.rows) {
        const current = memoryByPersona[row.persona_id] ?? {};
        memoryByPersona[row.persona_id] = {
          ...current,
          todayArc: mapTodayArcRow(row, row.persona_id),
        };
      }

      const pinsByPersona: Record<string, PinnedMessageEntry[]> = {};
      for (const row of pinsRes.rows) {
        const list = pinsByPersona[row.persona_id] ?? [];
        list.push(mapPinnedMessageRow(row));
        pinsByPersona[row.persona_id] = list;
      }

      const mapPersonaRow = (p: PersonaRow) => {
        const avatarIcon = sanitizeAvatarIcon(p.avatar_icon);
        const avatarImageUrl = sanitizeAvatarImageUrl(p.avatar_image_url);
        const groupName = normalizePersonaGroupName(p.group_name);
        const sidebarNote = normalizePersonaSidebarNote(p.sidebar_note);
        const vibePrompt = normalizePersonaVibePrompt(p.vibe_prompt);
        const thinkingLevel = toNullablePersonaThinkingLevel(p.thinking_level);
        const voiceFx = toNullableVoiceFx(p.voice_fx);
        const lastCallEnd = sanitizeCallEndRecord(p.last_call_end);
        const captions = captionsByPersona.get(p.id) ?? [];
        return {
          id: p.id,
          name: p.name,
          avatarColor: p.avatar_color,
          ...(avatarIcon ? { avatarIcon } : {}),
          ...(avatarImageUrl ? { avatarImageUrl } : {}),
          ...(groupName ? { groupName } : {}),
          ...(sidebarNote ? { sidebarNote } : {}),
          ...(vibePrompt ? { vibePrompt } : {}),
          isLocked: Boolean(p.is_locked),
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(voiceFx ? { voiceFx } : {}),
          ...(lastCallEnd ? { lastCallEnd } : {}),
          voiceName: isValidVoiceName(p.voice_name) ? p.voice_name : ('Aoede' as const),
          mode: p.mode === 'duplex' ? ('duplex' as const) : ('live' as const),
          systemInstruction: p.system_instruction,
          captions,
          resumptionHandle: null,
          pinned: Boolean(p.pinned),
          createdAt: toIsoOrNull(p.created_at),
          updatedAt: toIsoOrNull(p.updated_at),
          sortOrder: p.sort_order,
        };
      };

      const exportedAt = new Date();
      let payloadJson: string;
      let filename: string;

      if (scope === 'single') {
        const persona = mapPersonaRow(personasRes.rows[0]);
        const bundle = memoryByPersona[persona.id];
        const payload = buildSingleChatBackupPayload(persona, exportedAt, {
          memory: bundle?.memory ?? null,
          callSummaries: bundle?.callSummaries ?? null,
          todayArc: bundle?.todayArc ?? null,
          pinnedMessages: pinsByPersona[persona.id] ?? null,
        });
        payloadJson = JSON.stringify(payload, null, 2);
        filename = buildBackupFilename('single', persona.name, exportedAt);
      } else {
        const personas = personasRes.rows.map(mapPersonaRow);
        const savedActiveId = settingsRes.rows[0]?.active_persona_id;
        const activePersonaId =
          savedActiveId && personas.some((p) => p.id === savedActiveId)
            ? savedActiveId
            : personas[0].id;
        const globalRow = globalRes.rows[0];
        const globalMemory = globalRow
          ? {
              content: sanitizeMemoryText(globalRow.content, MAX_GLOBAL_MEMORY_CHARS),
              profile: sanitizeAboutYouProfile(globalRow.profile_json),
              updatedAt: toIsoOrNull(globalRow.updated_at),
            }
          : null;
        const payload = buildFullBackupPayload(
          { personas, activePersonaId },
          exportedAt,
          {
            memoryByPersona,
            globalMemory,
            pinsByPersona,
          }
        );
        payloadJson = JSON.stringify(payload, null, 2);
        filename = buildBackupFilename('full', undefined, exportedAt);
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', buildContentDispositionAttachment(filename, '.json'));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(payloadJson);
    } catch {
      res.status(500).json({ error: 'Failed to export backup.' });
    }
  });

  // ---- 1-Click Bulk Import (Merges/Upserts personas, full messages, memory, recaps, Today's Arc, pins & global memory; NEVER imports raw API keys) ----

  router.post('/import', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawPersonas = Array.isArray(body.personas) ? body.personas : [];
    const boundsCheck = validateImportPayloadBounds(rawPersonas);
    if (!boundsCheck.ok) {
      res.status(400).json({ error: boundsCheck.error });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existingLockedRes = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM personas WHERE user_id = $1 AND is_locked = true',
        [auth.userId]
      );
      const lockedPersonasById = new Map(existingLockedRes.rows.map((row) => [row.id, row.name]));
      const skippedLockedPersonas: string[] = [];

      let importedPersonas = 0;
      let importedMessages = 0;
      let importedMemories = 0;
      let importedSummaries = 0;
      let importedTodayArcs = 0;
      let importedPins = 0;
      let importedGlobalMemory = false;
      const createdAtById: Record<string, string> = {};

      const MESSAGE_BATCH_SIZE = 200;

      for (let i = 0; i < rawPersonas.length; i += 1) {
        const rawPersona = rawPersonas[i];
        const cleanPersona = sanitizePersonaInput(rawPersona, i);
        if (!cleanPersona) continue;
        if (lockedPersonasById.has(cleanPersona.id)) {
          skippedLockedPersonas.push(lockedPersonasById.get(cleanPersona.id) || cleanPersona.name);
          continue;
        }
        const rawPersonaObj =
          rawPersona && typeof rawPersona === 'object'
            ? (rawPersona as Record<string, unknown>)
            : {};

        // created_at and existing is_locked are preserved on conflict (never overwritten by re-imports)
        const upsertRes = await client.query<{ created_at: Date | string }>(
          `INSERT INTO personas (id, user_id, name, avatar_color, avatar_icon, avatar_image_url, group_name, sidebar_note, vibe_prompt, is_locked, thinking_level, voice_fx, last_call_end, voice_name, mode, system_instruction, sort_order, pinned, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18, COALESCE($19::timestamptz, NOW()))
           ON CONFLICT (user_id, id) DO UPDATE SET
             name = EXCLUDED.name,
             avatar_color = EXCLUDED.avatar_color,
             avatar_icon = COALESCE(EXCLUDED.avatar_icon, personas.avatar_icon),
             avatar_image_url = COALESCE(EXCLUDED.avatar_image_url, personas.avatar_image_url),
             group_name = COALESCE(EXCLUDED.group_name, personas.group_name),
             sidebar_note = COALESCE(EXCLUDED.sidebar_note, personas.sidebar_note),
             vibe_prompt = COALESCE(EXCLUDED.vibe_prompt, personas.vibe_prompt),
             thinking_level = COALESCE(EXCLUDED.thinking_level, personas.thinking_level),
             voice_fx = COALESCE(EXCLUDED.voice_fx, personas.voice_fx),
             last_call_end = COALESCE(EXCLUDED.last_call_end, personas.last_call_end),
             voice_name = EXCLUDED.voice_name,
             mode = EXCLUDED.mode,
             system_instruction = EXCLUDED.system_instruction,
             sort_order = EXCLUDED.sort_order,
             pinned = COALESCE(personas.pinned, false) OR EXCLUDED.pinned,
             updated_at = NOW()
           RETURNING created_at`,
          [
            cleanPersona.id,
            auth.userId,
            cleanPersona.name,
            cleanPersona.avatarColor,
            cleanPersona.avatarIcon,
            cleanPersona.avatarImageUrl,
            cleanPersona.groupName,
            cleanPersona.sidebarNote,
            cleanPersona.vibePrompt,
            cleanPersona.isLocked,
            cleanPersona.thinkingLevel,
            cleanPersona.voiceFx ? JSON.stringify(cleanPersona.voiceFx) : null,
            cleanPersona.lastCallEnd ? JSON.stringify(cleanPersona.lastCallEnd) : null,
            cleanPersona.voiceName,
            cleanPersona.mode,
            cleanPersona.systemInstruction,
            cleanPersona.sortOrder,
            cleanPersona.pinned,
            cleanPersona.createdAt,
          ]
        );
        const importedCreatedAt = toIsoOrNull(upsertRes.rows[0]?.created_at);
        if (importedCreatedAt) {
          createdAtById[cleanPersona.id] = importedCreatedAt;
        }
        importedPersonas += 1;

        const rawCaptions = Array.isArray(rawPersonaObj.captions) ? rawPersonaObj.captions : [];
        // Deduplicate by message id (last-wins) so multi-row INSERT ON CONFLICT never collides within one batch
        const dedupedMessages = new Map<
          string,
          NonNullable<ReturnType<typeof sanitizeMessageInput>>
        >();
        for (let j = 0; j < rawCaptions.length; j += 1) {
          const cleanMsg = sanitizeMessageInput(rawCaptions[j], j);
          if (!cleanMsg) continue;
          dedupedMessages.set(cleanMsg.id, cleanMsg);
        }
        const messageBatchList = Array.from(dedupedMessages.values());

        for (let start = 0; start < messageBatchList.length; start += MESSAGE_BATCH_SIZE) {
          const chunk = messageBatchList.slice(start, start + MESSAGE_BATCH_SIZE);
          const placeholders: string[] = [];
          const params: unknown[] = [];
          for (let k = 0; k < chunk.length; k += 1) {
            const msg = chunk[k];
            const base = k * 12;
            placeholders.push(
              `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}::jsonb, $${base + 11}::jsonb, $${base + 12})`
            );
            params.push(
              msg.id,
              cleanPersona.id,
              auth.userId,
              msg.role,
              msg.text,
              msg.imageDataUrl,
              msg.inputMode,
              msg.hasImage,
              msg.attachmentCount,
              JSON.stringify(msg.metaJson),
              msg.turnMetrics ? JSON.stringify(msg.turnMetrics) : null,
              msg.createdAtDate
            );
          }

          await client.query(
            `INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, input_mode, has_image, attachment_count, meta_json, turn_metrics, created_at)
             VALUES ${placeholders.join(', ')}
             ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
               text = EXCLUDED.text,
               image_data_url = COALESCE(EXCLUDED.image_data_url, messages.image_data_url),
               input_mode = COALESCE(EXCLUDED.input_mode, messages.input_mode),
               has_image = messages.has_image OR EXCLUDED.has_image,
               attachment_count = GREATEST(messages.attachment_count, EXCLUDED.attachment_count),
               meta_json = EXCLUDED.meta_json,
               turn_metrics = COALESCE(EXCLUDED.turn_metrics, messages.turn_metrics)`,
            params
          );
          importedMessages += chunk.length;
        }

        await client.query(
          `UPDATE personas
           SET last_message_at = (
             SELECT MAX(created_at)
             FROM messages
             WHERE user_id = $1 AND persona_id = $2 AND role IN ('user', 'model')
           )
           WHERE user_id = $1 AND id = $2`,
          [auth.userId, cleanPersona.id]
        );

        // Optional v2 Persona Memory
        if (
          rawPersonaObj.memory &&
          typeof rawPersonaObj.memory === 'object' &&
          !Array.isArray(rawPersonaObj.memory)
        ) {
          const memObj = rawPersonaObj.memory as Record<string, unknown>;
          const updatedIso = toIsoOrNull(
            typeof memObj.updatedAt === 'string' ? memObj.updatedAt : null
          );
          const rawContent = sanitizeMemoryText(memObj.content, MAX_PERSONA_MEMORY_CHARS);
          const resolvedItems = resolveMemoryItems(memObj.items, rawContent, updatedIso);
          const syncedContent =
            resolvedItems.length > 0
              ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
              : rawContent;
          await client.query(
            `INSERT INTO persona_memory (
               user_id, persona_id, content, items_json,
               memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
             )
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, COALESCE($9::timestamptz, NOW()))
             ON CONFLICT (user_id, persona_id) DO UPDATE SET
               content = EXCLUDED.content,
               items_json = EXCLUDED.items_json,
               memory_enabled = EXCLUDED.memory_enabled,
               auto_update = EXCLUDED.auto_update,
               use_global_memory = EXCLUDED.use_global_memory,
               inject_recaps = EXCLUDED.inject_recaps,
               updated_at = EXCLUDED.updated_at`,
            [
              auth.userId,
              cleanPersona.id,
              syncedContent,
              JSON.stringify(resolvedItems),
              typeof memObj.memoryEnabled === 'boolean' ? memObj.memoryEnabled : true,
              typeof memObj.autoUpdate === 'boolean' ? memObj.autoUpdate : true,
              typeof memObj.useGlobalMemory === 'boolean' ? memObj.useGlobalMemory : true,
              typeof memObj.injectRecaps === 'boolean' ? memObj.injectRecaps : false,
              updatedIso,
            ]
          );
          importedMemories += 1;
        }

        // Optional v2 Call Recaps / Summaries (deterministic UUID normalization + idempotent ON CONFLICT DO NOTHING)
        const rawSummaries = Array.isArray(rawPersonaObj.callSummaries)
          ? rawPersonaObj.callSummaries
          : Array.isArray(rawPersonaObj.summaries)
            ? rawPersonaObj.summaries
            : [];
        if (rawSummaries.length > 0) {
          for (const rawSum of rawSummaries) {
            const cleanSum = normalizeCallSummaryEntry(rawSum, cleanPersona.id);
            if (!cleanSum) continue;
            const summaryUuid = toDeterministicUuid(
              cleanSum.id,
              `vesper-summary|${auth.userId}|${cleanPersona.id}|${cleanSum.createdAt}|${cleanSum.summary}`
            );
            const sumRes = await client.query(
              `INSERT INTO call_summaries (
                 id, user_id, persona_id, mode, summary,
                 duration_seconds, message_count, start_message_id, started_at, end_reason, end_detail, created_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12::timestamptz)
               ON CONFLICT (id) DO NOTHING`,
              [
                summaryUuid,
                auth.userId,
                cleanPersona.id,
                cleanSum.mode,
                cleanSum.summary,
                cleanSum.durationSeconds,
                cleanSum.messageCount,
                cleanSum.startMessageId ?? null,
                cleanSum.startedAt ?? null,
                cleanSum.endReason ?? null,
                cleanSum.endDetail ?? null,
                cleanSum.createdAt,
              ]
            );
            if ((sumRes.rowCount ?? 0) > 0) {
              importedSummaries += 1;
            }
          }
        }

        // Optional v2 Today's Arc
        if (
          rawPersonaObj.todayArc &&
          typeof rawPersonaObj.todayArc === 'object' &&
          !Array.isArray(rawPersonaObj.todayArc)
        ) {
          const cleanArc = sanitizeTodayArcState(rawPersonaObj.todayArc, cleanPersona.id);
          await client.query(
            `INSERT INTO persona_today_arc (
               user_id, persona_id, beats_json, waking_day_started_at,
               last_activity_at, last_summarized_message_id, last_summarized_created_at, updated_at
             )
             VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5::timestamptz, $6, $7::timestamptz, COALESCE($8::timestamptz, NOW()))
             ON CONFLICT (user_id, persona_id) DO UPDATE SET
               beats_json = EXCLUDED.beats_json,
               waking_day_started_at = EXCLUDED.waking_day_started_at,
               last_activity_at = EXCLUDED.last_activity_at,
               last_summarized_message_id = EXCLUDED.last_summarized_message_id,
               last_summarized_created_at = EXCLUDED.last_summarized_created_at,
               updated_at = EXCLUDED.updated_at`,
            [
              auth.userId,
              cleanPersona.id,
              JSON.stringify(cleanArc.beats),
              cleanArc.wakingDayStartedAt,
              cleanArc.lastActivityAt,
              cleanArc.lastSummarizedMessageId,
              cleanArc.lastSummarizedCreatedAt,
              cleanArc.updatedAt,
            ]
          );
          importedTodayArcs += 1;
        }

        // Optional v2 Pinned Messages (FK-safe SELECT FROM messages so orphaned pins never abort the tx)
        if (Array.isArray(rawPersonaObj.pinnedMessages) && rawPersonaObj.pinnedMessages.length > 0) {
          for (const rawPin of rawPersonaObj.pinnedMessages) {
            const cleanPin = sanitizePinnedMessageEntry(rawPin);
            if (!cleanPin) continue;
            const pinRes = await client.query(
              `INSERT INTO pinned_messages (user_id, persona_id, message_id, pinned_at)
               SELECT $1, $2, m.id, $4::timestamptz
               FROM messages m
               WHERE m.user_id = $1 AND m.persona_id = $2 AND m.id = $3
               ON CONFLICT (user_id, persona_id, message_id) DO NOTHING`,
              [auth.userId, cleanPersona.id, cleanPin.messageId, cleanPin.pinnedAt]
            );
            if ((pinRes.rowCount ?? 0) > 0) {
              importedPins += 1;
            }
          }
        }
      }

      // Optional v2 Global Memory & About You profile (full backup)
      if (
        body.globalMemory &&
        typeof body.globalMemory === 'object' &&
        !Array.isArray(body.globalMemory)
      ) {
        const globalObj = body.globalMemory as Record<string, unknown>;
        const cleanContent = sanitizeMemoryText(globalObj.content, MAX_GLOBAL_MEMORY_CHARS);
        const cleanProfile = sanitizeAboutYouProfile(globalObj.profile);
        const updatedIso = toIsoOrNull(
          typeof globalObj.updatedAt === 'string' ? globalObj.updatedAt : null
        );
        await client.query(
          `INSERT INTO user_global_memory (user_id, content, profile_json, updated_at)
           VALUES ($1, $2, $3::jsonb, COALESCE($4::timestamptz, NOW()))
           ON CONFLICT (user_id) DO UPDATE SET
             content = EXCLUDED.content,
             profile_json = EXCLUDED.profile_json,
             updated_at = EXCLUDED.updated_at`,
          [auth.userId, cleanContent, JSON.stringify(cleanProfile), updatedIso]
        );
        importedGlobalMemory = true;
      }

      // Optionally merge safe non-secret preferences if provided
      const safeSettingsPatch = sanitizeSyncedSettingsPatch(body.settings);
      if (typeof body.activePersonaId === 'string' && body.activePersonaId.trim()) {
        safeSettingsPatch.activePersonaId = body.activePersonaId.trim().slice(0, 120);
      }
      if (Object.keys(safeSettingsPatch).length > 0) {
        await client.query(
          `INSERT INTO user_settings (user_id, settings_json, updated_at)
           VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (user_id) DO UPDATE SET
             settings_json = user_settings.settings_json || EXCLUDED.settings_json,
             updated_at = NOW()`,
          [auth.userId, JSON.stringify(safeSettingsPatch)]
        );
      }

      await client.query('COMMIT');
      semanticIndexer.invalidateUserCache(auth.userId);
      res.json({
        ok: true,
        importedPersonas,
        importedMessages,
        importedMemories,
        importedSummaries,
        importedTodayArcs,
        importedPins,
        importedGlobalMemory,
        skippedLockedPersonas,
        createdAtById,
      });
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: 'Failed to import personas and chats.' });
    } finally {
      client.release();
    }
  });

  // ---- Living 3-Layer Memory Engine (Global Memory, Persona Memory, Call Summaries, Consolidation) ----

  router.get('/memory/global', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<{
        content: string;
        profile_json: Record<string, unknown> | null;
        updated_at: Date | string;
      }>(
        `SELECT content, profile_json, updated_at FROM user_global_memory WHERE user_id = $1 LIMIT 1`,
        [auth.userId]
      );
      const row = result.rows[0];
      res.json({
        content: row?.content ?? '',
        profile: sanitizeAboutYouProfile(row?.profile_json),
        updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load global memory.' });
    }
  });

  router.put('/memory/global', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const hasContent = typeof body.content === 'string';
    const hasProfile = body.profile !== undefined;

    try {
      const pool = getPool();
      let nextContent = hasContent ? sanitizeMemoryText(body.content, MAX_GLOBAL_MEMORY_CHARS) : '';
      let nextProfile = hasProfile ? sanitizeAboutYouProfile(body.profile) : sanitizeAboutYouProfile(null);

      if (!hasContent || !hasProfile) {
        const existingRes = await pool.query<{
          content: string;
          profile_json: Record<string, unknown> | null;
        }>(
          `SELECT content, profile_json FROM user_global_memory WHERE user_id = $1 LIMIT 1`,
          [auth.userId]
        );
        const existing = existingRes.rows[0];
        if (!hasContent) {
          nextContent = existing?.content ?? '';
        }
        if (!hasProfile) {
          nextProfile = sanitizeAboutYouProfile(existing?.profile_json);
        }
      }

      const result = await pool.query<{
        content: string;
        profile_json: Record<string, unknown> | null;
        updated_at: Date | string;
      }>(
        `INSERT INTO user_global_memory (user_id, content, profile_json, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           content = EXCLUDED.content,
           profile_json = EXCLUDED.profile_json,
           updated_at = NOW()
         RETURNING content, profile_json, updated_at`,
        [auth.userId, nextContent, JSON.stringify(nextProfile)]
      );
      const row = result.rows[0];
      res.json({
        content: row?.content ?? nextContent,
        profile: sanitizeAboutYouProfile(row?.profile_json ?? nextProfile),
        updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
      });
    } catch {
      res.status(500).json({ error: 'Failed to save global memory.' });
    }
  });

  router.get('/personas/:id/memory', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    try {
      const pool = getPool();
      const [memRes, sumRes, arcRes] = await Promise.all([
        pool.query<{
          content: string;
          items_json: unknown;
          memory_enabled: boolean;
          auto_update: boolean;
          use_global_memory: boolean;
          inject_recaps: boolean;
          updated_at: Date | string;
        }>(
          `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
           FROM persona_memory
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        ),
        pool.query<CallSummaryRow>(
          `SELECT
             cs.id,
             cs.persona_id,
             cs.mode,
             cs.summary,
             cs.duration_seconds,
             cs.message_count,
             cs.start_message_id,
             cs.started_at,
             cs.end_reason,
             cs.end_detail,
             (m.id IS NOT NULL) AS start_message_exists,
             cs.created_at
           FROM call_summaries cs
           LEFT JOIN messages m
             ON m.user_id = cs.user_id
            AND m.persona_id = cs.persona_id
            AND m.id = cs.start_message_id
            AND m.role IN ('user', 'model')
            AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'
           WHERE cs.user_id = $1 AND cs.persona_id = $2
           ORDER BY cs.created_at DESC
           LIMIT 50`,
          [auth.userId, personaId]
        ),
        pool.query<PersonaTodayArcRow>(
          `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                  last_summarized_message_id, last_summarized_created_at, updated_at
           FROM persona_today_arc
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        ),
      ]);

      const memRow = memRes.rows[0];
      const updatedAtIso = memRow?.updated_at ? new Date(memRow.updated_at).toISOString() : null;
      const resolvedItems = resolveMemoryItems(
        memRow?.items_json,
        memRow?.content,
        updatedAtIso
      );
      const syncedContent =
        resolvedItems.length > 0
          ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
          : memRow?.content ?? '';
      res.json({
        memory: {
          personaId,
          content: syncedContent,
          items: resolvedItems,
          memoryEnabled: memRow ? memRow.memory_enabled !== false : true,
          autoUpdate: memRow ? Boolean(memRow.auto_update) : true,
          useGlobalMemory: memRow ? Boolean(memRow.use_global_memory) : true,
          injectRecaps: memRow ? Boolean(memRow.inject_recaps) : false,
          updatedAt: updatedAtIso,
        },
        summaries: sumRes.rows.map(mapCallSummaryRow),
        todayArc: mapTodayArcRow(arcRes.rows[0], personaId),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load persona memory.' });
    }
  });

  router.put('/personas/:id/memory', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};

    try {
      const pool = getPool();
      const ownerCheck = await pool.query<{ id: string }>(
        'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      if (ownerCheck.rows.length === 0) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      const existingRes = await pool.query<{
        content: string;
        items_json: unknown;
        memory_enabled: boolean;
        auto_update: boolean;
        use_global_memory: boolean;
        inject_recaps: boolean;
        updated_at: Date | string;
      }>(
        `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
         FROM persona_memory
         WHERE user_id = $1 AND persona_id = $2
         LIMIT 1`,
        [auth.userId, personaId]
      );
      const existing = existingRes.rows[0];
      const nowIso = new Date().toISOString();
      const existingUpdatedIso = toIsoOrNull(existing?.updated_at);
      const existingItems = resolveMemoryItems(
        existing?.items_json,
        existing?.content,
        existingUpdatedIso
      );

      let nextItems: MemoryItem[];
      let nextContent: string;
      if (Array.isArray(body.items)) {
        nextItems = sanitizeMemoryItems(body.items, nowIso);
        nextContent = serializeMemoryItemsToContent(nextItems, MAX_PERSONA_MEMORY_CHARS);
      } else if (typeof body.content === 'string') {
        nextItems = reconcileMemoryItemsWithRawText(existingItems, body.content, nowIso);
        nextContent = serializeMemoryItemsToContent(nextItems, MAX_PERSONA_MEMORY_CHARS);
      } else {
        nextItems = existingItems;
        nextContent =
          existingItems.length > 0
            ? serializeMemoryItemsToContent(existingItems, MAX_PERSONA_MEMORY_CHARS)
            : existing?.content ?? '';
      }
      const nextMemoryEnabled =
        typeof body.memoryEnabled === 'boolean'
          ? body.memoryEnabled
          : existing
            ? existing.memory_enabled !== false
            : true;
      const nextAutoUpdate =
        typeof body.autoUpdate === 'boolean'
          ? body.autoUpdate
          : existing
            ? Boolean(existing.auto_update)
            : true;
      const nextUseGlobal =
        typeof body.useGlobalMemory === 'boolean'
          ? body.useGlobalMemory
          : existing
            ? Boolean(existing.use_global_memory)
            : true;
      const nextInjectRecaps =
        typeof body.injectRecaps === 'boolean'
          ? body.injectRecaps
          : existing
            ? Boolean(existing.inject_recaps)
            : false;

      const hasContentMutation = Array.isArray(body.items) || typeof body.content === 'string';
      if (hasContentMutation) {
        const existingContent =
          existing?.content && existing.content.trim().length > 0
            ? existing.content
            : serializeMemoryItemsToContent(existingItems, MAX_PERSONA_MEMORY_CHARS);
        await recordPersonaMemorySnapshot(pool, {
          userId: auth.userId,
          personaId,
          reason: 'edit',
          prevContent: existingContent,
          prevItems: existingItems,
          nextItems,
          source: 'manual',
        });
      }

      const savedRes = await pool.query<{
        content: string;
        items_json: unknown;
        memory_enabled: boolean;
        auto_update: boolean;
        use_global_memory: boolean;
        inject_recaps: boolean;
        updated_at: Date | string;
      }>(
        `INSERT INTO persona_memory (user_id, persona_id, content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())
         ON CONFLICT (user_id, persona_id) DO UPDATE SET
           content = EXCLUDED.content,
           items_json = EXCLUDED.items_json,
           memory_enabled = EXCLUDED.memory_enabled,
           auto_update = EXCLUDED.auto_update,
           use_global_memory = EXCLUDED.use_global_memory,
           inject_recaps = EXCLUDED.inject_recaps,
           updated_at = NOW()
         RETURNING content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at`,
        [
          auth.userId,
          personaId,
          nextContent,
          JSON.stringify(nextItems),
          nextMemoryEnabled,
          nextAutoUpdate,
          nextUseGlobal,
          nextInjectRecaps,
        ]
      );

      const saved = savedRes.rows[0];
      const savedUpdatedAt = saved?.updated_at
        ? new Date(saved.updated_at).toISOString()
        : nowIso;
      const savedItems = resolveMemoryItems(
        saved?.items_json ?? nextItems,
        saved?.content ?? nextContent,
        savedUpdatedAt
      );
      res.json({
        memory: {
          personaId,
          content: saved?.content ?? nextContent,
          items: savedItems,
          memoryEnabled: saved ? saved.memory_enabled !== false : nextMemoryEnabled,
          autoUpdate: saved ? Boolean(saved.auto_update) : nextAutoUpdate,
          useGlobalMemory: saved ? Boolean(saved.use_global_memory) : nextUseGlobal,
          injectRecaps: saved ? Boolean(saved.inject_recaps) : nextInjectRecaps,
          updatedAt: savedUpdatedAt,
        },
      });
    } catch {
      res.status(500).json({ error: 'Failed to save persona memory.' });
    }
  });

  router.get('/personas/:id/memory/history', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    try {
      const pool = getPool();
      const ownerCheck = await pool.query<{ id: string }>(
        'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      if (ownerCheck.rows.length === 0) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      const snapshots = await fetchPersonaMemorySnapshots(pool, auth.userId, personaId);
      res.json({ snapshots });
    } catch {
      res.status(500).json({ error: 'Failed to load persona memory history.' });
    }
  });

  router.post(
    '/personas/:id/memory/history/:snapshotId/restore',
    async (req: RequestWithAuth, res: Response) => {
      const auth = requireAuthedDbUser(req, res);
      if (!auth) return;

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      const snapshotId = String(req.params.snapshotId ?? '').trim();
      if (!personaId || !UUID_PATTERN.test(snapshotId)) {
        res.status(400).json({ error: 'Invalid persona or snapshot ID.' });
        return;
      }

      const lockKey = `${auth.userId}::${personaId}`;
      if (inFlightConsolidations.has(lockKey)) {
        res.status(409).json({
          error: 'Memory consolidation is currently running — wait a moment before restoring.',
          code: 'already_consolidating',
        });
        return;
      }

      const pool = getPool();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const ownerCheck = await client.query<{ id: string }>(
          'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
          [auth.userId, personaId]
        );
        if (ownerCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Persona not found.' });
          return;
        }

        const snapRes = await client.query<PersonaMemorySnapshotRow>(
          `SELECT id, persona_id, reason, content, items_json, added_json, removed_json, modified_json, word_count, created_at
           FROM persona_memory_snapshots
           WHERE id = $1 AND user_id = $2 AND persona_id = $3
           LIMIT 1`,
          [snapshotId, auth.userId, personaId]
        );
        const snapRow = snapRes.rows[0];
        if (!snapRow) {
          await client.query('ROLLBACK');
          res.status(404).json({ error: 'Memory snapshot not found.' });
          return;
        }

        const currentMemRes = await client.query<{
          content: string;
          items_json: unknown;
          memory_enabled: boolean;
          auto_update: boolean;
          use_global_memory: boolean;
          inject_recaps: boolean;
          updated_at: Date | string;
        }>(
          `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
           FROM persona_memory
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        );
        const currentMem = currentMemRes.rows[0];
        const currentUpdatedIso = toIsoOrNull(currentMem?.updated_at);
        const currentItems = resolveMemoryItems(
          currentMem?.items_json,
          currentMem?.content,
          currentUpdatedIso
        );
        const currentContent = currentMem?.content ?? '';

        const snapCreatedIso = toIsoOrNull(snapRow.created_at) ?? new Date().toISOString();
        const targetContent = typeof snapRow.content === 'string' ? snapRow.content : '';
        const targetItems =
          Array.isArray(snapRow.items_json) && snapRow.items_json.length > 0
            ? sanitizeMemoryItems(snapRow.items_json, snapCreatedIso)
            : targetContent.trim().length > 0
              ? resolveMemoryItems([], targetContent, snapCreatedIso)
              : [];

        const restoreDiff = diffMemoryItems(currentItems, targetItems, { source: 'restore' });
        let backupSnapshotId: string | null = null;
        if (restoreDiff.hasChanges || currentContent.trim() !== targetContent.trim()) {
          backupSnapshotId = await recordPersonaMemorySnapshot(client, {
            userId: auth.userId,
            personaId,
            reason: 'restore',
            prevContent: currentContent,
            prevItems: currentItems,
            nextItems: targetItems,
            source: 'restore',
            forceRecord: true,
          });
        }

        const nextMemoryEnabled = currentMem ? currentMem.memory_enabled !== false : true;
        const nextAutoUpdate = currentMem ? Boolean(currentMem.auto_update) : true;
        const nextUseGlobal = currentMem ? Boolean(currentMem.use_global_memory) : true;
        const nextInjectRecaps = currentMem ? Boolean(currentMem.inject_recaps) : false;

        const savedRes = await client.query<{
          content: string;
          items_json: unknown;
          memory_enabled: boolean;
          auto_update: boolean;
          use_global_memory: boolean;
          inject_recaps: boolean;
          updated_at: Date | string;
        }>(
          `INSERT INTO persona_memory (user_id, persona_id, content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())
           ON CONFLICT (user_id, persona_id) DO UPDATE SET
             content = EXCLUDED.content,
             items_json = EXCLUDED.items_json,
             updated_at = NOW()
           RETURNING content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at`,
          [
            auth.userId,
            personaId,
            targetContent,
            JSON.stringify(targetItems),
            nextMemoryEnabled,
            nextAutoUpdate,
            nextUseGlobal,
            nextInjectRecaps,
          ]
        );

        const refreshedSnapshots = await fetchPersonaMemorySnapshots(
          client,
          auth.userId,
          personaId
        );
        await client.query('COMMIT');

        const saved = savedRes.rows[0];
        const savedUpdatedAt = toIsoOrNull(saved?.updated_at) ?? new Date().toISOString();
        res.json({
          ok: true,
          restoredFromSnapshotId: snapshotId,
          backupSnapshotId,
          memory: {
            personaId,
            content: saved?.content ?? targetContent,
            items: targetItems,
            memoryEnabled: saved ? saved.memory_enabled !== false : nextMemoryEnabled,
            autoUpdate: saved ? Boolean(saved.auto_update) : nextAutoUpdate,
            useGlobalMemory: saved ? Boolean(saved.use_global_memory) : nextUseGlobal,
            injectRecaps: saved ? Boolean(saved.inject_recaps) : nextInjectRecaps,
            updatedAt: savedUpdatedAt,
          },
          snapshots: refreshedSnapshots,
        });
      } catch {
        await client.query('ROLLBACK').catch(() => {});
        res.status(500).json({ error: 'Failed to restore persona memory snapshot.' });
      } finally {
        client.release();
      }
    }
  );

  router.delete(
    '/personas/:id/summaries/:summaryId',
    async (req: RequestWithAuth, res: Response) => {
      const auth = requireAuthedDbUser(req, res);
      if (!auth) return;

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      const summaryId = String(req.params.summaryId ?? '').trim().slice(0, 120);
      if (!personaId || !summaryId) {
        res.status(400).json({ error: 'Invalid persona or summary ID.' });
        return;
      }

      try {
        const pool = getPool();
        await pool.query(
          `DELETE FROM call_summaries
           WHERE user_id = $1 AND persona_id = $2 AND id = $3`,
          [auth.userId, personaId, summaryId]
        );
        res.json({ ok: true });
      } catch {
        res.status(500).json({ error: 'Failed to delete call summary.' });
      }
    }
  );

  // ---- Today's Arc (Waking-Day Rolling Timeline; works on is_locked personas like Maya) ----

  router.delete(
    '/personas/:id/today-arc/beats/:beatId',
    async (req: RequestWithAuth, res: Response) => {
      const auth = requireAuthedDbUser(req, res);
      if (!auth) return;

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      const beatId = String(req.params.beatId ?? '').trim().slice(0, 64);
      if (!personaId || !beatId) {
        res.status(400).json({ error: 'Invalid persona or beat ID.' });
        return;
      }

      const lockKey = `${auth.userId}::${personaId}`;
      bumpTodayArcMutationEpoch(lockKey);

      try {
        const pool = getPool();
        const existingRes = await pool.query<PersonaTodayArcRow>(
          `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                  last_summarized_message_id, last_summarized_created_at, updated_at
           FROM persona_today_arc
           WHERE user_id = $1 AND persona_id = $2
           LIMIT 1`,
          [auth.userId, personaId]
        );
        const current = mapTodayArcRow(existingRes.rows[0], personaId);
        const nextBeats = current.beats.filter((beat) => beat.id !== beatId);
        const nextWakingStart = nextBeats.length > 0 ? nextBeats[0].startedAt : null;

        // Preserve high-water mark so deleting a beat never causes those turns to re-generate.
        const savedRes = await pool.query<PersonaTodayArcRow>(
          `INSERT INTO persona_today_arc (
             user_id, persona_id, beats_json, waking_day_started_at, last_activity_at,
             last_summarized_message_id, last_summarized_created_at, updated_at
           )
           VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5::timestamptz, $6, $7::timestamptz, NOW())
           ON CONFLICT (user_id, persona_id) DO UPDATE SET
             beats_json = EXCLUDED.beats_json,
             waking_day_started_at = EXCLUDED.waking_day_started_at,
             updated_at = NOW()
           RETURNING persona_id, beats_json, waking_day_started_at, last_activity_at,
                     last_summarized_message_id, last_summarized_created_at, updated_at`,
          [
            auth.userId,
            personaId,
            JSON.stringify(nextBeats),
            nextWakingStart,
            current.lastActivityAt,
            current.lastSummarizedMessageId,
            current.lastSummarizedCreatedAt,
          ]
        );

        res.json({
          ok: true,
          todayArc: mapTodayArcRow(savedRes.rows[0], personaId),
        });
      } catch {
        res.status(500).json({ error: "Failed to delete Today's Arc beat." });
      }
    }
  );

  router.delete('/personas/:id/today-arc', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const lockKey = `${auth.userId}::${personaId}`;
    bumpTodayArcMutationEpoch(lockKey);

    try {
      const pool = getPool();
      const ownerCheck = await pool.query<{ id: string }>(
        'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      if (ownerCheck.rows.length === 0) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      // Advance high-water mark to NOW() so Clear Today starts clean from this moment
      // and never immediately re-summarizes earlier turns from this morning.
      const savedRes = await pool.query<PersonaTodayArcRow>(
        `INSERT INTO persona_today_arc (
           user_id, persona_id, beats_json, waking_day_started_at, last_activity_at,
           last_summarized_message_id, last_summarized_created_at, updated_at
         )
         VALUES ($1, $2, '[]'::jsonb, NULL, NULL, NULL, NOW(), NOW())
         ON CONFLICT (user_id, persona_id) DO UPDATE SET
           beats_json = '[]'::jsonb,
           waking_day_started_at = NULL,
           last_activity_at = NULL,
           last_summarized_message_id = NULL,
           last_summarized_created_at = NOW(),
           updated_at = NOW()
         RETURNING persona_id, beats_json, waking_day_started_at, last_activity_at,
                   last_summarized_message_id, last_summarized_created_at, updated_at`,
        [auth.userId, personaId]
      );

      res.json({
        ok: true,
        todayArc: mapTodayArcRow(savedRes.rows[0], personaId),
      });
    } catch {
      res.status(500).json({ error: "Failed to clear Today's Arc." });
    }
  });

  router.post(
    '/personas/:id/today-arc/checkpoint',
    async (req: RequestWithAuth, res: Response) => {
      const dbEnabled = isDbConfigured();
      if (dbEnabled && !isDbConnected()) {
        res.status(503).json({ error: 'Database persistence is currently unavailable.' });
        return;
      }
      if (dbEnabled && !req.authUser?.id) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      if (!personaId) {
        res.status(400).json({ error: 'Invalid persona ID.' });
        return;
      }

      const userId = req.authUser?.id ?? null;
      const lockKey = `${userId ?? 'local'}::${personaId}`;
      if (inFlightTodayArcCheckpoints.has(lockKey)) {
        res.status(409).json({
          error: "Today's Arc checkpoint is already running for this persona.",
          code: 'already_checkpointing',
        });
        return;
      }

      const body =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const trigger: TodayArcCheckpointTrigger =
        body.trigger === 'mid_call'
          ? 'mid_call'
          : body.trigger === 'compression'
            ? 'compression'
            : 'call_end';
      const isMidCall =
        body.isMidCall === true || trigger === 'mid_call' || trigger === 'compression';
      const callStartedAtIso = sanitizeCreatedAtInput(body.callStartedAt);
      const clientCustomApiKey =
        typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';
      const rawTimeZone = typeof body.timeZone === 'string' ? body.timeZone.trim().slice(0, 80) : '';

      inFlightTodayArcCheckpoints.add(lockKey);
      const startResetEpoch = resetEpochByKey.get(lockKey) ?? 0;
      const startMutationEpoch = todayArcMutationEpochByKey.get(lockKey) ?? 0;
      const checkpointStartMs = Date.now();

      try {
        let personaName =
          typeof body.personaName === 'string' && body.personaName.trim()
            ? body.personaName.trim().slice(0, 60)
            : 'Persona';
        let memoryEnabled =
          typeof body.memoryEnabled === 'boolean' ? body.memoryEnabled : true;
        let todayArcEnabled =
          typeof body.todayArcEnabled === 'boolean' ? body.todayArcEnabled : true;
        let currentArc: PersonaTodayArcState = sanitizeTodayArcState(
          body.existingTodayArc,
          personaId
        );
        let safeTimeZone = isValidIanaTimeZone(rawTimeZone) ? rawTimeZone : undefined;
        let candidateRows: TodayArcMessageRow[] = [];

        if (dbEnabled && userId) {
          const pool = getPool();
          const [personaRes, memRes, arcRes, settingsRes, resolvedTz] = await Promise.all([
            pool.query<{ id: string; name: string }>(
              'SELECT id, name FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
              [userId, personaId]
            ),
            pool.query<{ memory_enabled: boolean }>(
              'SELECT memory_enabled FROM persona_memory WHERE user_id = $1 AND persona_id = $2 LIMIT 1',
              [userId, personaId]
            ),
            pool.query<PersonaTodayArcRow>(
              `SELECT persona_id, beats_json, waking_day_started_at, last_activity_at,
                      last_summarized_message_id, last_summarized_created_at, updated_at
               FROM persona_today_arc
               WHERE user_id = $1 AND persona_id = $2
               LIMIT 1`,
              [userId, personaId]
            ),
            pool.query<{ settings_json: Record<string, unknown> | null }>(
              'SELECT settings_json FROM user_settings WHERE user_id = $1 LIMIT 1',
              [userId]
            ),
            resolveSafePostgresTimeZone(pool, rawTimeZone),
          ]);

          const personaRow = personaRes.rows[0];
          if (!personaRow) {
            res.status(404).json({ error: 'Persona not found.' });
            return;
          }
          personaName = personaRow.name;
          memoryEnabled = memRes.rows[0] ? memRes.rows[0].memory_enabled !== false : true;
          const rawUserSettings = settingsRes.rows[0]?.settings_json;
          todayArcEnabled =
            rawUserSettings && typeof rawUserSettings.todayArcEnabled === 'boolean'
              ? rawUserSettings.todayArcEnabled
              : true;
          currentArc = mapTodayArcRow(arcRes.rows[0], personaId);
          safeTimeZone = resolvedTz;

          if (!memoryEnabled) {
            res.json({ skipped: true, reason: 'memory_disabled', todayArc: currentArc });
            return;
          }
          if (!todayArcEnabled) {
            res.json({ skipped: true, reason: 'today_arc_disabled', todayArc: currentArc });
            return;
          }

          // When no high-water mark exists yet (first-ever checkpoint on an existing persona),
          // bound the scan strictly to this session/window (<= 12h) so past days are never backfilled.
          const nowMs = Date.now();
          const twelveHoursAgoIso = new Date(nowMs - 12 * 60 * 60 * 1000).toISOString();
          const fiveHoursAgoIso = new Date(nowMs - 5 * 60 * 60 * 1000).toISOString();
          const fallbackWindowStartIso =
            callStartedAtIso && Date.parse(callStartedAtIso) >= Date.parse(twelveHoursAgoIso)
              ? callStartedAtIso
              : fiveHoursAgoIso;

          const msgRes = currentArc.lastSummarizedCreatedAt && currentArc.lastSummarizedMessageId
            ? await pool.query<{ id: string; role: string; text: string; created_at: Date | string }>(
                `SELECT id, role, text, created_at
                 FROM messages
                 WHERE user_id = $1
                   AND persona_id = $2
                   AND role IN ('user', 'model')
                   AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
                   AND meta_json->'cameoSpeaker' IS NULL
                   AND (created_at, id) > ($3::timestamptz, $4::text)
                 ORDER BY created_at ASC, id ASC
                 LIMIT $5`,
                [
                  userId,
                  personaId,
                  currentArc.lastSummarizedCreatedAt,
                  currentArc.lastSummarizedMessageId,
                  TODAY_ARC_MAX_CHECKPOINT_FETCH_ROWS,
                ]
              )
            : await pool.query<{ id: string; role: string; text: string; created_at: Date | string }>(
                `SELECT id, role, text, created_at
                 FROM messages
                 WHERE user_id = $1
                   AND persona_id = $2
                   AND role IN ('user', 'model')
                   AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
                   AND meta_json->'cameoSpeaker' IS NULL
                   AND created_at > $3::timestamptz
                 ORDER BY created_at ASC, id ASC
                 LIMIT $4`,
                [
                  userId,
                  personaId,
                  currentArc.lastSummarizedCreatedAt ?? fallbackWindowStartIso,
                  TODAY_ARC_MAX_CHECKPOINT_FETCH_ROWS,
                ]
              );

          candidateRows = msgRes.rows
            .map((row) => ({
              id: row.id,
              speaker: (row.role === 'user' ? 'user' : 'model') as 'user' | 'model',
              text: typeof row.text === 'string' ? row.text.replace(/\s+/g, ' ').trim().slice(0, 600) : '',
              createdAt: toIsoOrNull(row.created_at) ?? new Date().toISOString(),
            }))
            .filter((row) => row.text.length > 0);
        } else {
          if (!memoryEnabled) {
            res.json({ skipped: true, reason: 'memory_disabled', todayArc: currentArc });
            return;
          }
          if (!todayArcEnabled) {
            res.json({ skipped: true, reason: 'today_arc_disabled', todayArc: currentArc });
            return;
          }
          const rawTranscript = Array.isArray(body.transcript) ? body.transcript : [];
          candidateRows = rawTranscript
            .map((item, idx) => {
              if (!item || typeof item !== 'object') return null;
              const rec = item as Record<string, unknown>;
              if (rec.cameoSpeaker) return null;
              const speaker =
                rec.speaker === 'user' || rec.role === 'user'
                  ? 'user'
                  : rec.speaker === 'model' || rec.role === 'model'
                    ? 'model'
                    : null;
              if (!speaker) return null;
              const text =
                typeof rec.text === 'string' ? rec.text.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
              if (!text) return null;
              const createdAt =
                toIsoOrNull(rec.createdAt as string | undefined) ?? new Date().toISOString();
              const id =
                typeof rec.id === 'string' && rec.id.trim()
                  ? rec.id.trim().slice(0, 140)
                  : `local-${idx}-${Date.parse(createdAt)}`;
              return { id, speaker, text, createdAt } satisfies TodayArcMessageRow;
            })
            .filter((row): row is TodayArcMessageRow => row !== null)
            .slice(-TODAY_ARC_MAX_CHECKPOINT_FETCH_ROWS);
        }

        // Intra-batch + boundary 5h sleep-gap detection (NEVER wipes mid-call)
        const effectiveLastActivityAt =
          currentArc.lastActivityAt ??
          currentArc.beats[currentArc.beats.length - 1]?.endedAt ??
          null;
        const sliced = sliceLatestWakingDayMessages(candidateRows, {
          lastActivityAt: effectiveLastActivityAt,
          isInActiveCall: isMidCall,
          callStartedAt: callStartedAtIso,
        });

        const minTurns = getTodayArcMinTurnsForTrigger(trigger);
        if (sliced.messages.length < minTurns || !sliced.lastMessage) {
          res.json({
            skipped: true,
            reason: 'below_threshold',
            unsummarizedCount: sliced.messages.length,
            todayArc: currentArc,
          });
          return;
        }

        const rawCustomApiKey =
          clientCustomApiKey || (userId ? await getUserDecryptedApiKey(userId) : null) || '';
        const resolver = options.getTextClient;
        if (!resolver) {
          res.status(500).json({ error: 'Memory distiller client is not configured.' });
          return;
        }
        const { client } = resolver(rawCustomApiKey);
        if (!client) {
          res.status(400).json({
            error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
          });
          return;
        }

        const existingBeatsForWakingDay = sliced.shouldResetWakingDay ? [] : currentArc.beats;
        const shouldCompactOldest = existingBeatsForWakingDay.length >= TODAY_ARC_MAX_BEATS;
        const beatStartedAt = sliced.firstMessageAt ?? sliced.messages[0].createdAt;
        const beatEndedAt = sliced.lastMessage.createdAt;
        const timeRangeLabel = formatTodayArcTimeRange(beatStartedAt, beatEndedAt, safeTimeZone);

        // Strictly Gemini Flash-Lite cascade (`memory_bg`), NEVER Ollama.
        const cascadeResult = await runGeminiWithProfileCascade({
          client,
          profile: 'memory_bg',
          contents: buildTodayArcUserPrompt({
            existingBeats: existingBeatsForWakingDay,
            newTranscript: sliced.messages.map((m) => ({ speaker: m.speaker, text: m.text })),
            timeRangeLabel,
            shouldCompactOldest,
          }),
          config: {
            systemInstruction: buildTodayArcSystemInstruction(personaName, {
              shouldCompactOldest,
            }),
            responseMimeType: 'application/json',
            responseSchema: TODAY_ARC_CHECKPOINT_RESPONSE_SCHEMA,
          },
          parseResult: (response) => parseTodayArcCheckpointPayload(response.text ?? ''),
        });

        const tokenUsage = cascadeResult.usage;
        const usedModel = cascadeResult.modelUsed;
        if (
          dbEnabled &&
          userId &&
          (tokenUsage.inputTokens > 0 ||
            tokenUsage.outputTokens > 0 ||
            tokenUsage.totalTokens > 0)
        ) {
          try {
            const pool = getPool();
            await pool.query(
              `INSERT INTO ai_token_events (
                 id, user_id, persona_id, model, operation,
                 input_tokens, output_tokens, total_tokens, created_at
               )
               VALUES ($1, $2, $3, $4, 'today_arc', $5, $6, $7, NOW())`,
              [
                crypto.randomUUID(),
                userId,
                personaId,
                usedModel,
                tokenUsage.inputTokens,
                tokenUsage.outputTokens,
                tokenUsage.totalTokens,
              ]
            );
          } catch (tokenLogErr) {
            const msg = tokenLogErr instanceof Error ? tokenLogErr.message : String(tokenLogErr);
            console.warn('[Vesper TokenLog] Failed to persist today_arc ai_token_events row:', msg);
          }
        }

        // Guard against concurrent Clear Today / Delete Beat / Full Reset while awaiting Gemini
        if (
          (resetEpochByKey.get(lockKey) ?? 0) !== startResetEpoch ||
          (todayArcMutationEpochByKey.get(lockKey) ?? 0) !== startMutationEpoch
        ) {
          res.json({
            skipped: true,
            reason: 'stale_mutation',
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const usedBeatIds = new Set(existingBeatsForWakingDay.map((b) => b.id));
        const newBeat: TodayArcBeat = {
          id: generateTodayArcBeatId(usedBeatIds, cascadeResult.value.beatSummary),
          timeLabel: timeRangeLabel,
          startedAt: beatStartedAt,
          endedAt: beatEndedAt,
          summary: cascadeResult.value.beatSummary,
          turnCount: sliced.messages.length,
          createdAt: nowIso,
        };

        const nextBeats = applyTodayArcCheckpointBeats(existingBeatsForWakingDay, newBeat, {
          compactedEarlySummary: cascadeResult.value.compactedEarlySummary,
          timeZone: safeTimeZone,
        });
        const nextWakingDayStartedAt =
          sliced.shouldResetWakingDay || !currentArc.wakingDayStartedAt
            ? (nextBeats[0]?.startedAt ?? beatStartedAt)
            : currentArc.wakingDayStartedAt;

        let savedArc: PersonaTodayArcState = {
          personaId,
          beats: nextBeats,
          wakingDayStartedAt: nextWakingDayStartedAt,
          lastActivityAt: beatEndedAt,
          lastSummarizedMessageId: sliced.lastMessage.id,
          lastSummarizedCreatedAt: beatEndedAt,
          updatedAt: nowIso,
        };

        if (dbEnabled && userId) {
          const pool = getPool();
          const saveRes = await pool.query<PersonaTodayArcRow>(
            `INSERT INTO persona_today_arc (
               user_id, persona_id, beats_json, waking_day_started_at, last_activity_at,
               last_summarized_message_id, last_summarized_created_at, updated_at
             )
             VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5::timestamptz, $6, $7::timestamptz, NOW())
             ON CONFLICT (user_id, persona_id) DO UPDATE SET
               beats_json = EXCLUDED.beats_json,
               waking_day_started_at = EXCLUDED.waking_day_started_at,
               last_activity_at = EXCLUDED.last_activity_at,
               last_summarized_message_id = EXCLUDED.last_summarized_message_id,
               last_summarized_created_at = EXCLUDED.last_summarized_created_at,
               updated_at = NOW()
             RETURNING persona_id, beats_json, waking_day_started_at, last_activity_at,
                       last_summarized_message_id, last_summarized_created_at, updated_at`,
            [
              userId,
              personaId,
              JSON.stringify(nextBeats),
              nextWakingDayStartedAt,
              beatEndedAt,
              sliced.lastMessage.id,
              beatEndedAt,
            ]
          );
          if (saveRes.rows[0]) {
            savedArc = mapTodayArcRow(saveRes.rows[0], personaId);
          }
        }

        res.json({
          skipped: false,
          todayArc: savedArc,
          newBeat,
          resetWakingDay: sliced.shouldResetWakingDay,
          model: usedModel,
          tokenUsage,
        });
      } catch (err) {
        const elapsedMs = Date.now() - checkpointStartMs;
        if (err instanceof AiCascadeError) {
          console.warn(
            `[TodayArc] error persona=${personaId} trigger=${trigger} status=${err.httpStatus} attempts="${err.attemptsSummary}" elapsed=${elapsedMs}ms`
          );
          res.status(err.httpStatus).json({
            error:
              err.httpStatus === 429
                ? "Rate limit hit (429) — Today's Arc checkpoint skipped for now."
                : err.userMessage,
          });
          return;
        }
        console.warn(
          `[TodayArc] error persona=${personaId} trigger=${trigger} status=500 elapsed=${elapsedMs}ms`
        );
        res.status(500).json({
          error: formatHumanReadableAiError(err),
        });
      } finally {
        inFlightTodayArcCheckpoints.delete(lockKey);
      }
    }
  );

  router.post(
    '/personas/:id/memory/consolidate',
    async (req: RequestWithAuth, res: Response) => {
      const dbEnabled = isDbConfigured();
      if (dbEnabled && !isDbConnected()) {
        res.status(503).json({ error: 'Database persistence is currently unavailable.' });
        return;
      }
      if (dbEnabled && !req.authUser?.id) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const personaId = String(req.params.id ?? '').trim().slice(0, 120);
      if (!personaId) {
        res.status(400).json({ error: 'Invalid persona ID.' });
        return;
      }

      const lockKey = `${req.authUser?.id ?? 'local'}::${personaId}`;
      if (inFlightConsolidations.has(lockKey)) {
        res.status(409).json({
          error: 'Memory consolidation is already running for this persona.',
          code: 'already_consolidating',
        });
        return;
      }

      const body =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const durationSeconds =
        typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)
          ? Math.max(0, Math.floor(body.durationSeconds))
          : 0;
      const requestedTotalTurnCount =
        typeof body.totalTurnCount === 'number' && Number.isFinite(body.totalTurnCount)
          ? Math.min(100_000, Math.max(0, Math.floor(body.totalTurnCount)))
          : 0;
      const startMessageId =
        typeof body.startMessageId === 'string' && body.startMessageId.trim().length > 0
          ? body.startMessageId.trim().slice(0, 140)
          : null;
      const startedAtIso = sanitizeCreatedAtInput(body.startedAt);
      const endReason: CallEndReason | null =
        typeof body.endReason === 'string' && body.endReason.trim().length > 0
          ? normalizeCallEndReason(body.endReason)
          : null;
      const endDetail = sanitizeCallEndDetail(body.endDetail);
      const mode: 'live' | 'duplex' = body.mode === 'duplex' ? 'duplex' : 'live';
      const clientCustomApiKey =
        typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';

      inFlightConsolidations.add(lockKey);
      const consolidateStartMs = Date.now();
      const rawTriggerForLog =
        typeof body.trigger === 'string' ? body.trigger.trim().toLowerCase() : '';
      const consolidateOpForLog =
        rawTriggerForLog === 'checkpoint' || body.skipCallSummary === true
          ? 'memory_checkpoint'
          : rawTriggerForLog === 'manual'
            ? 'memory_manual'
            : rawTriggerForLog === 'auto'
              ? 'memory_auto'
              : 'memory_consolidate';
      const startResetEpoch = resetEpochByKey.get(lockKey) ?? 0;
      try {
        let personaName =
          typeof body.personaName === 'string' && body.personaName.trim()
            ? body.personaName.trim().slice(0, 60)
            : 'Persona';
        let existingGlobalMemory =
          typeof body.existingGlobalMemory === 'string'
            ? sanitizeMemoryText(body.existingGlobalMemory, MAX_GLOBAL_MEMORY_CHARS)
            : '';
        let existingPersonaMemory =
          typeof body.existingPersonaMemory === 'string'
            ? sanitizeMemoryText(body.existingPersonaMemory, MAX_PERSONA_MEMORY_CHARS)
            : '';
        let existingPersonaItems: MemoryItem[] = resolveMemoryItems(
          body.existingPersonaItems,
          existingPersonaMemory
        );
        let memoryEnabled =
          typeof body.memoryEnabled === 'boolean' ? body.memoryEnabled : true;
        let autoUpdate = typeof body.autoUpdate === 'boolean' ? body.autoUpdate : true;
        let useGlobalMemory =
          typeof body.useGlobalMemory === 'boolean' ? body.useGlobalMemory : true;
        let injectRecaps = typeof body.injectRecaps === 'boolean' ? body.injectRecaps : false;
        let existingGlobalProfile = sanitizeAboutYouProfile(null);

        // Strictly text-only transcript lines (strips any imageDataUrl / imageThumbnail)
        let transcript = sanitizeTranscriptForConsolidation(
          body.transcript,
          MAX_CONSOLIDATION_TRANSCRIPT_LINES
        );

        const userId = req.authUser?.id ?? null;

        if (dbEnabled && userId) {
          const pool = getPool();
          const personaRes = await pool.query<{ id: string; name: string }>(
            'SELECT id, name FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
            [userId, personaId]
          );
          const personaRow = personaRes.rows[0];
          if (!personaRow) {
            res.status(404).json({ error: 'Persona not found.' });
            return;
          }
          personaName = personaRow.name;

          const [globalRes, memRes] = await Promise.all([
            pool.query<{ content: string; profile_json: Record<string, unknown> | null }>(
              'SELECT content, profile_json FROM user_global_memory WHERE user_id = $1 LIMIT 1',
              [userId]
            ),
            pool.query<{
              content: string;
              items_json: unknown;
              memory_enabled: boolean;
              auto_update: boolean;
              use_global_memory: boolean;
              inject_recaps: boolean;
              updated_at: Date | string;
            }>(
              `SELECT content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at
               FROM persona_memory
               WHERE user_id = $1 AND persona_id = $2
               LIMIT 1`,
              [userId, personaId]
            ),
          ]);

          existingGlobalMemory = globalRes.rows[0]?.content ?? '';
          existingGlobalProfile = sanitizeAboutYouProfile(globalRes.rows[0]?.profile_json);
          if (memRes.rows[0]) {
            existingPersonaMemory = memRes.rows[0].content ?? '';
            existingPersonaItems = resolveMemoryItems(
              memRes.rows[0].items_json,
              existingPersonaMemory,
              toIsoOrNull(memRes.rows[0].updated_at)
            );
            memoryEnabled = memRes.rows[0].memory_enabled !== false;
            autoUpdate = Boolean(memRes.rows[0].auto_update);
            useGlobalMemory = Boolean(memRes.rows[0].use_global_memory);
            injectRecaps = Boolean(memRes.rows[0].inject_recaps);
          } else {
            existingPersonaItems = [];
          }

          // Fallback to latest ~60 text-only DB messages if caller didn't pass transcript lines
          // Strictly exclude cameo messages so guest lines never pollute room A's living memory.
          if (transcript.length < 2) {
            const msgRes = await pool.query<{ role: string; text: string }>(
              `SELECT role, text
               FROM (
                 SELECT role, text, created_at, id
                 FROM messages
                 WHERE user_id = $1
                   AND persona_id = $2
                   AND role IN ('user', 'model')
                   AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
                   AND meta_json->'cameoSpeaker' IS NULL
                 ORDER BY created_at DESC, id DESC
                 LIMIT $3
               ) recent
               ORDER BY created_at ASC, id ASC`,
              [userId, personaId, MAX_CONSOLIDATION_TRANSCRIPT_LINES]
            );
            transcript = sanitizeTranscriptForConsolidation(
              msgRes.rows,
              MAX_CONSOLIDATION_TRANSCRIPT_LINES
            );
          }
        }

        if (!memoryEnabled) {
          res.status(409).json({
            error: 'Memory is turned off for this persona.',
            code: 'memory_disabled',
          });
          return;
        }

        if (transcript.length < 2) {
          res.status(400).json({
            error: 'Need at least 2 conversation turns to consolidate memory.',
          });
          return;
        }

        const rawCustomApiKey =
          clientCustomApiKey || (userId ? await getUserDecryptedApiKey(userId) : null) || '';
        const resolver = options.getTextClient;
        if (!resolver) {
          res.status(500).json({ error: 'Memory distiller client is not configured.' });
          return;
        }
        const { client } = resolver(rawCustomApiKey);
        if (!client) {
          res.status(400).json({
            error: 'No Gemini API key configured. Open Settings to paste your Custom API Key.',
          });
          return;
        }

        const consolidationNow = new Date();
        const rawTrigger =
          typeof body.trigger === 'string' ? body.trigger.trim().toLowerCase() : '';
        const tokenOperation =
          rawTrigger === 'checkpoint' || body.skipCallSummary === true
            ? 'memory_checkpoint'
            : rawTrigger === 'manual'
              ? 'memory_manual'
              : rawTrigger === 'auto'
                ? 'memory_auto'
                : 'memory_consolidate';

        const cascadeResult = await runGeminiWithProfileCascade({
          client,
          profile: 'memory_bg',
          contents: buildMemoryConsolidationUserPrompt({
            personaName,
            existingGlobalMemory,
            existingPersonaMemory,
            existingPersonaItems,
            now: consolidationNow,
            transcript,
          }),
          config: {
            systemInstruction: buildMemoryConsolidationSystemInstruction(personaName),
            responseMimeType: 'application/json',
            responseSchema: MEMORY_CONSOLIDATION_RESPONSE_SCHEMA,
          },
          parseResult: (response) =>
            parseMemoryConsolidationPayload(response.text ?? '', existingGlobalMemory, {
              existingPersonaItems,
              now: consolidationNow,
            }),
        });

        const tokenUsage = cascadeResult.usage;
        const usedMemoryModel = cascadeResult.modelUsed;
        if (
          dbEnabled &&
          userId &&
          (tokenUsage.inputTokens > 0 ||
            tokenUsage.outputTokens > 0 ||
            tokenUsage.totalTokens > 0)
        ) {
          try {
            const pool = getPool();
            await pool.query(
              `INSERT INTO ai_token_events (
                 id, user_id, persona_id, model, operation,
                 input_tokens, output_tokens, total_tokens, created_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())`,
              [
                crypto.randomUUID(),
                userId,
                personaId,
                usedMemoryModel,
                tokenOperation,
                tokenUsage.inputTokens,
                tokenUsage.outputTokens,
                tokenUsage.totalTokens,
              ]
            );
          } catch (tokenLogErr) {
            const msg = tokenLogErr instanceof Error ? tokenLogErr.message : String(tokenLogErr);
            console.warn('[Vesper TokenLog] Failed to persist ai_token_events row:', msg);
          }
        }

        const parsed = cascadeResult.value;

        if ((resetEpochByKey.get(lockKey) ?? 0) !== startResetEpoch) {
          res.status(409).json({
            error: 'Persona was reset while consolidating memory.',
            code: 'reset_in_progress',
          });
          return;
        }

        const skipCallSummary = body.skipCallSummary === true;
        const nowIso = consolidationNow.toISOString();
        const summaryTurnCount = Math.max(transcript.length, requestedTotalTurnCount);
        let savedSummary: CallSummaryEntry | null =
          !skipCallSummary && parsed.callSummary
            ? {
                id: crypto.randomUUID(),
                personaId,
                mode,
                summary: parsed.callSummary,
                durationSeconds,
                messageCount: summaryTurnCount,
                createdAt: nowIso,
                startMessageId,
                startedAt: startedAtIso,
                startMessageAvailable: Boolean(startMessageId),
                ...(endReason ? { endReason } : {}),
                ...(endDetail ? { endDetail } : {}),
              }
            : null;

        let savedPersonaUpdatedAt = nowIso;
        let savedGlobalUpdatedAt: string | null = parsed.globalMemoryUpdated ? nowIso : null;

        if (dbEnabled && userId) {
          const pool = getPool();
          const consolidationDiff = diffMemoryItems(existingPersonaItems, parsed.personaItems, {
            compactedIds: parsed.compactedItemIds,
            source: 'consolidation',
          });
          if (consolidationDiff.hasChanges) {
            const snapshotReason = resolveConsolidationSnapshotReason(
              rawTrigger || (skipCallSummary ? 'checkpoint' : 'auto'),
              consolidationDiff
            );
            await recordPersonaMemorySnapshot(pool, {
              userId,
              personaId,
              reason: snapshotReason,
              prevContent: existingPersonaMemory,
              prevItems: existingPersonaItems,
              nextItems: parsed.personaItems,
              compactedIds: parsed.compactedItemIds,
              source: 'consolidation',
            });
          }

          const memSaveRes = await pool.query<{ updated_at: Date | string }>(
            `INSERT INTO persona_memory (user_id, persona_id, content, items_json, memory_enabled, auto_update, use_global_memory, inject_recaps, updated_at)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())
             ON CONFLICT (user_id, persona_id) DO UPDATE SET
               content = EXCLUDED.content,
               items_json = EXCLUDED.items_json,
               updated_at = NOW()
             RETURNING updated_at`,
            [
              userId,
              personaId,
              parsed.personaMemory,
              JSON.stringify(parsed.personaItems),
              memoryEnabled,
              autoUpdate,
              useGlobalMemory,
              injectRecaps,
            ]
          );
          if (memSaveRes.rows[0]?.updated_at) {
            savedPersonaUpdatedAt = new Date(memSaveRes.rows[0].updated_at).toISOString();
          }

          if (parsed.globalMemoryUpdated) {
            const globalSaveRes = await pool.query<{ updated_at: Date | string }>(
              `INSERT INTO user_global_memory (user_id, content, updated_at)
               VALUES ($1, $2, NOW())
               ON CONFLICT (user_id) DO UPDATE SET
                 content = EXCLUDED.content,
                 updated_at = NOW()
               RETURNING updated_at`,
              [userId, parsed.globalMemory]
            );
            if (globalSaveRes.rows[0]?.updated_at) {
              savedGlobalUpdatedAt = new Date(globalSaveRes.rows[0].updated_at).toISOString();
            }
          }

          if (savedSummary) {
            const sumSaveRes = await pool.query<CallSummaryRow>(
              `INSERT INTO call_summaries (
                 id, user_id, persona_id, mode, summary, duration_seconds,
                 message_count, start_message_id, started_at, end_reason, end_detail, created_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, NOW())
               RETURNING id, persona_id, mode, summary, duration_seconds, message_count,
                         start_message_id, started_at, end_reason, end_detail, created_at`,
              [
                savedSummary.id,
                userId,
                personaId,
                mode,
                savedSummary.summary,
                durationSeconds,
                summaryTurnCount,
                startMessageId,
                startedAtIso,
                endReason,
                endDetail,
              ]
            );
            if (sumSaveRes.rows[0]) {
              savedSummary = mapCallSummaryRow({
                ...sumSaveRes.rows[0],
                start_message_exists: Boolean(startMessageId),
              });
            }
          }
        }

        res.json({
          memory: {
            personaId,
            content: parsed.personaMemory,
            items: parsed.personaItems,
            memoryEnabled,
            autoUpdate,
            useGlobalMemory,
            injectRecaps,
            updatedAt: savedPersonaUpdatedAt,
          },
          globalMemory: {
            content: parsed.globalMemory,
            profile: existingGlobalProfile,
            updatedAt: savedGlobalUpdatedAt,
          },
          globalMemoryUpdated: parsed.globalMemoryUpdated,
          ...(parsed.compactedItemIds && parsed.compactedItemIds.length > 0
            ? { compactedItemIds: parsed.compactedItemIds }
            : {}),
          callSummary: savedSummary,
          model: usedMemoryModel,
          tokenUsage,
        });
      } catch (err) {
        const elapsedMs = Date.now() - consolidateStartMs;
        if (err instanceof AiCascadeError) {
          console.warn(
            `[Memory] error persona=${personaId} op=${consolidateOpForLog} status=${err.httpStatus} attempts="${err.attemptsSummary}" elapsed=${elapsedMs}ms`
          );
          res.status(err.httpStatus).json({
            error:
              err.httpStatus === 429
                ? 'Rate limit hit (429) — memory update skipped for now. Try again shortly.'
                : err.userMessage,
          });
          return;
        }
        console.warn(
          `[Memory] error persona=${personaId} op=${consolidateOpForLog} model=${MEMORY_CONSOLIDATION_MODEL} status=500 elapsed=${elapsedMs}ms`
        );
        res.status(500).json({
          error: formatHumanReadableAiError(err),
        });
      } finally {
        inFlightConsolidations.delete(lockKey);
      }
    }
  );

  // ---- Usage Session Tracking ----

  router.post('/usage/start', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const personaId =
      typeof body.personaId === 'string' && body.personaId.trim()
        ? body.personaId.trim().slice(0, 120)
        : 'unknown';
    const mode = body.mode === 'duplex' ? 'duplex' : 'live';
    const engine = normalizeUsageEngine(body.engine, mode);
    const model = normalizeUsageModel(body.model, engine);
    const thinkingLevel =
      engine === 'live1' && model === 'gemini-live-1'
        ? toNullablePersonaThinkingLevel(body.thinkingLevel)
        : null;
    const deviceType = normalizeDeviceType(body.deviceType);
    let personaNameSnapshot =
      typeof body.personaNameSnapshot === 'string' && body.personaNameSnapshot.trim()
        ? body.personaNameSnapshot.trim().slice(0, 80)
        : null;
    const sessionId = crypto.randomUUID();

    try {
      const pool = getPool();
      // Close any abandoned sessions (previous tab crashed / refreshed) before opening a new one.
      await reconcileStaleUsageSessions(pool, auth.userId).catch(() => {});
      if (!personaNameSnapshot && personaId !== 'unknown') {
        const personaLookup = await pool.query<{ name: string }>(
          'SELECT name FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
          [auth.userId, personaId]
        );
        personaNameSnapshot = personaLookup.rows[0]?.name?.trim().slice(0, 80) || null;
      }
      await pool.query(
        `INSERT INTO usage_sessions (
           id, user_id, persona_id, persona_name_snapshot, mode, engine, model, device_type,
           thinking_level, started_at, last_seen_at, duration_seconds
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW(), 0)`,
        [
          sessionId,
          auth.userId,
          personaId,
          personaNameSnapshot,
          mode,
          engine,
          model,
          deviceType,
          thinkingLevel,
        ]
      );
      touchUserLastActive(auth.userId);
      res.status(201).json({ id: sessionId });
    } catch {
      res.status(500).json({ error: 'Failed to log usage session start.' });
    }
  });

  router.post('/usage/:id/heartbeat', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const sessionId = String(req.params.id ?? '').trim();
    if (!UUID_PATTERN.test(sessionId)) {
      res.status(400).json({ error: 'Invalid usage session id.' });
      return;
    }

    const counters = sanitizeUsageTelemetryCounters(req.body);

    try {
      const pool = getPool();
      // If the session already went stale (e.g. PC woke from sleep/hibernate before the client timer),
      // close it at `last_seen_at` instead of overwriting `last_seen_at = NOW()` and inflating duration.
      const staleClosed = await pool.query(
        `UPDATE usage_sessions
         SET ended_at = last_seen_at,
             duration_seconds = GREATEST(
               duration_seconds,
               LEAST(
                 ${MAX_USAGE_SESSION_SECONDS},
                 GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (last_seen_at - started_at))))::int
               )
             )
         WHERE id = $1
           AND user_id = $2
           AND ended_at IS NULL
           AND last_seen_at IS NOT NULL
           AND last_seen_at < NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds'`,
        [sessionId, auth.userId]
      );
      if ((staleClosed.rowCount ?? 0) > 0) {
        res.json({ ok: true, staleClosed: true });
        return;
      }

      // Server-authoritative elapsed time from started_at + monotonic telemetry counters.
      await pool.query(
        `UPDATE usage_sessions
         SET last_seen_at = NOW(),
             duration_seconds = GREATEST(duration_seconds, ${USAGE_ELAPSED_SQL}),
             user_turns = GREATEST(user_turns, $3),
             ai_turns = GREATEST(ai_turns, $4),
             images_sent = GREATEST(images_sent, $5),
             screen_watch_used = screen_watch_used OR $6,
             camera_used = camera_used OR $7,
             reconnect_count = GREATEST(reconnect_count, $8),
             model = COALESCE($9, model),
             thoughts_tokens_total = GREATEST(thoughts_tokens_total, $10)
         WHERE id = $1
           AND user_id = $2
           AND ended_at IS NULL
           AND (last_seen_at IS NULL OR last_seen_at >= NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds')`,
        [
          sessionId,
          auth.userId,
          counters.userTurns,
          counters.aiTurns,
          counters.imagesSent,
          counters.screenWatchUsed,
          counters.cameraUsed,
          counters.reconnectCount,
          counters.model ?? null,
          counters.thoughtsTokensTotal ?? 0,
        ]
      );
      touchUserLastActive(auth.userId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to update usage heartbeat.' });
    }
  });

  router.post('/usage/:id/end', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const sessionId = String(req.params.id ?? '').trim();
    if (!UUID_PATTERN.test(sessionId)) {
      res.status(400).json({ error: 'Invalid usage session id.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawEndedAtMs = Number(body.endedAtMs);
    const clientEndedAtIso =
      Number.isFinite(rawEndedAtMs) && rawEndedAtMs > 0
        ? new Date(Math.min(Date.now(), Math.round(rawEndedAtMs))).toISOString()
        : null;
    const counters = sanitizeUsageTelemetryCounters(body);

    try {
      const pool = getPool();
      // Idempotent close (`AND ended_at IS NULL`):
      // - Stale sessions (sleep/hibernate gap > SLEEP_STALE_USAGE_SESSION_SECONDS) close at `last_seen_at`.
      // - Fresh sessions honor an optional client `endedAtMs` bounded to [GREATEST(started_at, last_seen_at), NOW()].
      // - `duration_seconds` is computed strictly from `chosen_ended_at - started_at` (never `NOW() - started_at`
      //   when `ended_at` was clamped!).
      await pool.query(
        `WITH target AS (
           SELECT
             id,
             started_at,
             CASE
               WHEN last_seen_at IS NOT NULL
                 AND last_seen_at < NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds'
                 THEN last_seen_at
               WHEN $10::timestamptz IS NOT NULL
                 AND $10::timestamptz >= started_at
                 AND $10::timestamptz <= NOW()
                 THEN GREATEST(COALESCE(last_seen_at, started_at), $10::timestamptz)
               ELSE NOW()
             END AS chosen_ended_at
           FROM usage_sessions
           WHERE id = $1 AND user_id = $2 AND ended_at IS NULL
         )
         UPDATE usage_sessions us
         SET ended_at = t.chosen_ended_at,
             last_seen_at = t.chosen_ended_at,
             duration_seconds = GREATEST(
               us.duration_seconds,
               LEAST(
                 GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (t.chosen_ended_at - t.started_at))))::int,
                 ${MAX_USAGE_SESSION_SECONDS}
               ),
               CASE WHEN t.chosen_ended_at > t.started_at THEN 1 ELSE 0 END
             ),
             user_turns = GREATEST(us.user_turns, $3),
             ai_turns = GREATEST(us.ai_turns, $4),
             images_sent = GREATEST(us.images_sent, $5),
             screen_watch_used = us.screen_watch_used OR $6,
             camera_used = us.camera_used OR $7,
             reconnect_count = GREATEST(us.reconnect_count, $8),
             model = COALESCE($9, us.model),
             thoughts_tokens_total = GREATEST(us.thoughts_tokens_total, $11)
         FROM target t
         WHERE us.id = t.id AND us.user_id = $2 AND us.ended_at IS NULL`,
        [
          sessionId,
          auth.userId,
          counters.userTurns,
          counters.aiTurns,
          counters.imagesSent,
          counters.screenWatchUsed,
          counters.cameraUsed,
          counters.reconnectCount,
          counters.model ?? null,
          clientEndedAtIso,
          counters.thoughtsTokensTotal ?? 0,
        ]
      );
      touchUserLastActive(auth.userId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to update usage session.' });
    }
  });

  router.get('/usage', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<{
        id: string;
        persona_id: string;
        persona_name_snapshot: string | null;
        mode: string;
        engine: string;
        model: string | null;
        device_type: string;
        started_at: Date | string;
        ended_at: Date | string | null;
        duration_seconds: number;
        user_turns: number;
        ai_turns: number;
        images_sent: number;
        screen_watch_used: boolean;
        camera_used: boolean;
        reconnect_count: number;
      }>(
        `SELECT id, persona_id, persona_name_snapshot, mode, engine, model, device_type,
                started_at, ended_at, duration_seconds,
                user_turns, ai_turns, images_sent, screen_watch_used, camera_used, reconnect_count
         FROM usage_sessions
         WHERE user_id = $1
         ORDER BY started_at DESC
         LIMIT 50`,
        [auth.userId]
      );
      res.json({ sessions: result.rows });
    } catch {
      res.status(500).json({ error: 'Failed to load usage sessions.' });
    }
  });

  // ---- Stats & Insights Aggregation ----

  function buildTimeframePredicateSql(columnSql: string, timeframe: StatsTimeframe, tzParam = '$2'): string {
    if (timeframe === 'today') {
      return `AND ${columnSql} >= (DATE_TRUNC('day', NOW() AT TIME ZONE ${tzParam}) AT TIME ZONE ${tzParam})`;
    }
    if (timeframe === '7d') {
      return `AND ${columnSql} >= ((DATE_TRUNC('day', NOW() AT TIME ZONE ${tzParam}) - INTERVAL '6 days') AT TIME ZONE ${tzParam})`;
    }
    if (timeframe === '30d') {
      return `AND ${columnSql} >= ((DATE_TRUNC('day', NOW() AT TIME ZONE ${tzParam}) - INTERVAL '29 days') AT TIME ZONE ${tzParam})`;
    }
    return '';
  }

  router.get('/stats', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const timeframe = normalizeStatsTimeframe(req.query.range);
    const dailyWindowDays = timeframe === '7d' ? 7 : timeframe === '30d' ? 30 : 14;
    const recentPersonaId =
      typeof req.query.personaId === 'string' && req.query.personaId.trim()
        ? req.query.personaId.trim().slice(0, 120)
        : null;

    try {
      const pool = getPool();
      const [timeZone] = await Promise.all([
        resolveSafePostgresTimeZone(pool, req.query.tz),
        reconcileStaleUsageSessions(pool, auth.userId).catch(() => {}),
      ]);

      const sessionRangeSql = buildTimeframePredicateSql('started_at', timeframe, '$2');
      const messageRangeSql = buildTimeframePredicateSql('created_at', timeframe, '$2');
      const tokenRangeSql = buildTimeframePredicateSql('created_at', timeframe, '$2');
      const sessionInRangeExpr = sessionRangeSql
        ? `(${sessionRangeSql.replace(/^AND\s+/, '')})`
        : 'TRUE';
      const messageInRangeExpr = messageRangeSql
        ? `(${messageRangeSql.replace(/^AND\s+/, '')})`
        : 'TRUE';
      const metaParams: unknown[] = [auth.userId];
      let metaTzParam = '';
      if (timeframe !== 'all') {
        metaParams.push(timeZone);
        metaTzParam = `$${metaParams.length}`;
      }
      const summaryRangeSql = metaTzParam
        ? buildTimeframePredicateSql('COALESCE(started_at, created_at)', timeframe, metaTzParam)
        : '';
      const recentSessionRangeSql = metaTzParam
        ? buildTimeframePredicateSql('us.started_at', timeframe, metaTzParam)
        : '';
      let recentPersonaSql = '';
      if (recentPersonaId) {
        metaParams.push(recentPersonaId);
        recentPersonaSql = `AND us.persona_id = $${metaParams.length}`;
      }

      type UsageTotalsRow = {
        total_duration: string | number;
        total_calls: string | number;
        longest_call: string | number;
        live_calls: string | number;
        duplex_calls: string | number;
        live_duration: string | number;
        duplex_duration: string | number;
        live_vision_duration: string | number;
        duplex_audio_duration: string | number;
        duplex_vision_duration: string | number;
        live_user_turns: string | number;
        live_ai_turns: string | number;
        live_images_sent: string | number;
        session_images_sent: string | number;
        screen_watch_calls: string | number;
        camera_calls: string | number;
        total_reconnects: string | number;
        live_thoughts_tokens: string | number;
      };
      type MsgBreakdownRow = {
        user_messages: string | number;
        ai_messages: string | number;
        voice_messages: string | number;
        typed_messages: string | number;
        msg_images_sent: string | number;
        call_user_messages: string | number;
        call_ai_messages: string | number;
        call_images_sent: string | number;
      };
      type TokenUsageRow = {
        runs: string | number;
        input_tokens: string | number;
        output_tokens: string | number;
        total_tokens: string | number;
        memory_runs: string | number;
        text_chat_runs: string | number;
        arc_runs: string | number;
        memory_tokens: string | number;
        text_chat_tokens: string | number;
        arc_tokens: string | number;
        text_chat_input_tokens: string | number;
        text_chat_output_tokens: string | number;
      };

      // Consolidated into 3 concurrent CTE queries (well below pg.Pool max=10)
      const [usageRollupRes, messageAndAuxRes, metaRes] = await Promise.all([
        pool.query<{
          totals: UsageTotalsRow;
          model_breakdown: Array<{
            engine: string;
            model: string | null;
            calls: string | number;
            duration_seconds: string | number;
          }>;
          device_breakdown: Array<{
            device_type: string | null;
            calls: string | number;
            duration_seconds: string | number;
          }>;
          daily_usage: Array<{
            date_key: string;
            duration_seconds: string | number;
            calls: string | number;
          }>;
          weekly_usage: Array<{
            bucket_key: string;
            duration_seconds: string | number;
            calls: string | number;
          }>;
          monthly_usage: Array<{
            bucket_key: string;
            duration_seconds: string | number;
            calls: string | number;
          }>;
          hourly_usage: Array<{
            hour: string | number;
            duration_seconds: string | number;
            calls: string | number;
          }>;
          persona_usage: Array<{
            persona_id: string;
            latest_name_snapshot: string | null;
            latest_mode: string | null;
            total_duration: string | number;
            call_count: string | number;
            user_turns: string | number;
            ai_turns: string | number;
            images_sent: string | number;
          }>;
          active_days: string[];
        }>(
          `WITH base_sessions AS (
             SELECT
               persona_id,
               persona_name_snapshot,
               mode,
               engine,
               model,
               device_type,
               started_at,
               user_turns,
               ai_turns,
               images_sent,
               screen_watch_used,
               camera_used,
               reconnect_count,
               thoughts_tokens_total,
               ${USAGE_EFFECTIVE_SECONDS_SQL} AS eff_sec,
               started_at AT TIME ZONE $2 AS local_ts,
               ${sessionInRangeExpr} AS in_range
             FROM usage_sessions
             WHERE user_id = $1
           ),
           totals AS (
             SELECT
               COALESCE(SUM(eff_sec), 0)::int AS total_duration,
               COUNT(*)::int AS total_calls,
               COALESCE(MAX(eff_sec), 0)::int AS longest_call,
               COUNT(*) FILTER (WHERE engine = 'live1' OR (engine IS NULL AND mode = 'live'))::int AS live_calls,
               COUNT(*) FILTER (WHERE engine = 'duplex1' OR mode = 'duplex')::int AS duplex_calls,
               COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN eff_sec ELSE 0 END), 0)::int AS live_duration,
               COALESCE(SUM(CASE WHEN engine = 'duplex1' OR mode = 'duplex' THEN eff_sec ELSE 0 END), 0)::int AS duplex_duration,
               COALESCE(SUM(CASE WHEN (engine = 'live1' OR (engine IS NULL AND mode = 'live')) AND (screen_watch_used = true OR camera_used = true) THEN eff_sec ELSE 0 END), 0)::int AS live_vision_duration,
               COALESCE(SUM(CASE WHEN (engine = 'duplex1' OR mode = 'duplex') AND NOT (screen_watch_used = true OR camera_used = true) THEN eff_sec ELSE 0 END), 0)::int AS duplex_audio_duration,
               COALESCE(SUM(CASE WHEN (engine = 'duplex1' OR mode = 'duplex') AND (screen_watch_used = true OR camera_used = true) THEN eff_sec ELSE 0 END), 0)::int AS duplex_vision_duration,
               COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN GREATEST(user_turns, 0) ELSE 0 END), 0)::int AS live_user_turns,
               COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN GREATEST(ai_turns, 0) ELSE 0 END), 0)::int AS live_ai_turns,
               COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN GREATEST(images_sent, 0) ELSE 0 END), 0)::int AS live_images_sent,
               COALESCE(SUM(GREATEST(images_sent, 0)), 0)::int AS session_images_sent,
               COUNT(*) FILTER (WHERE screen_watch_used = true)::int AS screen_watch_calls,
               COUNT(*) FILTER (WHERE camera_used = true)::int AS camera_calls,
               COALESCE(SUM(GREATEST(reconnect_count, 0)), 0)::int AS total_reconnects,
               COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN GREATEST(thoughts_tokens_total, 0) ELSE 0 END), 0)::bigint AS live_thoughts_tokens
             FROM base_sessions
             WHERE in_range
           ),
           model_breakdown AS (
             SELECT
               COALESCE(NULLIF(engine, ''), CASE WHEN mode = 'duplex' THEN 'duplex1' ELSE 'live1' END) AS engine,
               NULLIF(TRIM(COALESCE(model, '')), '') AS model,
               COUNT(*)::int AS calls,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds
             FROM base_sessions
             WHERE in_range
             GROUP BY 1, 2
             ORDER BY duration_seconds DESC, calls DESC
           ),
           device_breakdown AS (
             SELECT
               COALESCE(NULLIF(TRIM(device_type), ''), 'desktop') AS device_type,
               COUNT(*)::int AS calls,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds
             FROM base_sessions
             WHERE in_range
             GROUP BY 1
             ORDER BY duration_seconds DESC, calls DESC
           ),
           daily_usage AS (
             SELECT
               TO_CHAR(local_ts, 'YYYY-MM-DD') AS date_key,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds,
               COUNT(*)::int AS calls
             FROM base_sessions
             WHERE started_at >= ((DATE_TRUNC('day', NOW() AT TIME ZONE $2) - make_interval(days => $3)) AT TIME ZONE $2)
             GROUP BY 1
           ),
           weekly_usage AS (
             SELECT
               TO_CHAR(DATE_TRUNC('week', local_ts), 'YYYY-MM-DD') AS bucket_key,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds,
               COUNT(*)::int AS calls
             FROM base_sessions
             WHERE started_at >= ((DATE_TRUNC('week', NOW() AT TIME ZONE $2) - INTERVAL '12 weeks') AT TIME ZONE $2)
             GROUP BY 1
           ),
           monthly_usage AS (
             SELECT
               TO_CHAR(DATE_TRUNC('month', local_ts), 'YYYY-MM') AS bucket_key,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds,
               COUNT(*)::int AS calls
             FROM base_sessions
             WHERE started_at >= ((DATE_TRUNC('month', NOW() AT TIME ZONE $2) - INTERVAL '12 months') AT TIME ZONE $2)
             GROUP BY 1
           ),
           hourly_usage AS (
             SELECT
               EXTRACT(HOUR FROM local_ts)::int AS hour,
               COALESCE(SUM(eff_sec), 0)::int AS duration_seconds,
               COUNT(*)::int AS calls
             FROM base_sessions
             WHERE in_range
             GROUP BY 1
           ),
           persona_usage AS (
             SELECT
               persona_id,
               (ARRAY_AGG(persona_name_snapshot ORDER BY started_at DESC) FILTER (WHERE persona_name_snapshot IS NOT NULL))[1] AS latest_name_snapshot,
               (ARRAY_AGG(mode ORDER BY started_at DESC))[1] AS latest_mode,
               COALESCE(SUM(eff_sec), 0)::int AS total_duration,
               COUNT(*)::int AS call_count,
               COALESCE(SUM(GREATEST(user_turns, 0)), 0)::int AS user_turns,
               COALESCE(SUM(GREATEST(ai_turns, 0)), 0)::int AS ai_turns,
               COALESCE(SUM(GREATEST(images_sent, 0)), 0)::int AS images_sent
             FROM base_sessions
             WHERE in_range
             GROUP BY persona_id
           ),
           active_days AS (
             SELECT DISTINCT TO_CHAR(local_ts, 'YYYY-MM-DD') AS date_key
             FROM base_sessions
           )
           SELECT
             (SELECT row_to_json(t) FROM totals t) AS totals,
             COALESCE((SELECT json_agg(m) FROM model_breakdown m), '[]'::json) AS model_breakdown,
             COALESCE((SELECT json_agg(d) FROM device_breakdown d), '[]'::json) AS device_breakdown,
             COALESCE((SELECT json_agg(du) FROM daily_usage du), '[]'::json) AS daily_usage,
             COALESCE((SELECT json_agg(wu) FROM weekly_usage wu), '[]'::json) AS weekly_usage,
             COALESCE((SELECT json_agg(mu) FROM monthly_usage mu), '[]'::json) AS monthly_usage,
             COALESCE((SELECT json_agg(hu) FROM hourly_usage hu), '[]'::json) AS hourly_usage,
             COALESCE((SELECT json_agg(pu) FROM persona_usage pu), '[]'::json) AS persona_usage,
             COALESCE((SELECT json_agg(ad.date_key) FROM active_days ad), '[]'::json) AS active_days`,
          [auth.userId, timeZone, dailyWindowDays]
        ),
        pool.query<{
          msg_totals: MsgBreakdownRow;
          token_totals: TokenUsageRow;
          token_by_model: Array<{
            model: string;
            operation: string;
            runs: string | number;
            input_tokens: string | number;
            output_tokens: string | number;
            total_tokens: string | number;
          }>;
          turn_speed: Array<{
            engine: string;
            latency_samples: string | number;
            avg_latency_ms: string | number | null;
            p50_latency_ms: string | number | null;
            think_time_samples: string | number;
            avg_think_time_ms: string | number | null;
            p50_think_time_ms: string | number | null;
          }>;
          daily_msgs: Array<{
            date_key: string;
            user_messages: string | number;
            ai_messages: string | number;
          }>;
          weekly_msgs: Array<{
            bucket_key: string;
            user_messages: string | number;
            ai_messages: string | number;
          }>;
          monthly_msgs: Array<{
            bucket_key: string;
            user_messages: string | number;
            ai_messages: string | number;
          }>;
          hourly_msgs: Array<{
            hour: string | number;
            messages: string | number;
          }>;
          persona_msgs: Array<{
            persona_id: string;
            user_messages: string | number;
            ai_messages: string | number;
            images_sent: string | number;
          }>;
          active_days: string[];
        }>(
          `WITH base_msgs AS (
             SELECT
               persona_id,
               role,
               input_mode,
               has_image,
               attachment_count,
               COALESCE(meta_json->>'channel', '') AS channel,
               (meta_json ? 'cameoSpeaker') AS is_cameo,
               turn_metrics,
               created_at,
               created_at AT TIME ZONE $2 AS local_ts,
               ${messageInRangeExpr} AS in_range
             FROM messages
             WHERE user_id = $1 AND role IN ('user', 'model')
           ),
           msg_totals AS (
             SELECT
               COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
               COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages,
               COUNT(*) FILTER (WHERE role = 'user' AND input_mode = 'voice')::int AS voice_messages,
               COUNT(*) FILTER (WHERE role = 'user' AND input_mode = 'text')::int AS typed_messages,
               COALESCE(SUM(CASE WHEN role = 'user' AND has_image = true THEN GREATEST(attachment_count, 1) ELSE 0 END), 0)::int AS msg_images_sent,
               COUNT(*) FILTER (WHERE role = 'user' AND channel <> 'text_dm')::int AS call_user_messages,
               COUNT(*) FILTER (WHERE role = 'model' AND channel <> 'text_dm')::int AS call_ai_messages,
               COALESCE(SUM(CASE WHEN role = 'user' AND has_image = true AND channel <> 'text_dm' THEN GREATEST(attachment_count, 1) ELSE 0 END), 0)::int AS call_images_sent
             FROM base_msgs
             WHERE in_range
           ),
           daily_msgs AS (
             SELECT
               TO_CHAR(local_ts, 'YYYY-MM-DD') AS date_key,
               COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
               COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages
             FROM base_msgs
             WHERE created_at >= ((DATE_TRUNC('day', NOW() AT TIME ZONE $2) - make_interval(days => $3)) AT TIME ZONE $2)
             GROUP BY 1
           ),
           weekly_msgs AS (
             SELECT
               TO_CHAR(DATE_TRUNC('week', local_ts), 'YYYY-MM-DD') AS bucket_key,
               COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
               COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages
             FROM base_msgs
             WHERE created_at >= ((DATE_TRUNC('week', NOW() AT TIME ZONE $2) - INTERVAL '12 weeks') AT TIME ZONE $2)
             GROUP BY 1
           ),
           monthly_msgs AS (
             SELECT
               TO_CHAR(DATE_TRUNC('month', local_ts), 'YYYY-MM') AS bucket_key,
               COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
               COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages
             FROM base_msgs
             WHERE created_at >= ((DATE_TRUNC('month', NOW() AT TIME ZONE $2) - INTERVAL '12 months') AT TIME ZONE $2)
             GROUP BY 1
           ),
           hourly_msgs AS (
             SELECT
               EXTRACT(HOUR FROM local_ts)::int AS hour,
               COUNT(*)::int AS messages
             FROM base_msgs
             WHERE in_range
             GROUP BY 1
           ),
           persona_msgs AS (
             SELECT
               persona_id,
               COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
               COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages,
               COALESCE(SUM(CASE WHEN role = 'user' AND has_image = true THEN GREATEST(attachment_count, 1) ELSE 0 END), 0)::int AS images_sent
             FROM base_msgs
             WHERE in_range
             GROUP BY persona_id
           ),
           turn_speed_raw AS (
             SELECT
               COALESCE(
                 NULLIF(LOWER(TRIM(turn_metrics->>'engine')), ''),
                 CASE
                   WHEN channel = 'text_dm' AND is_cameo THEN 'cameo'
                   WHEN channel = 'text_dm' THEN 'text_dm'
                   ELSE NULL
                 END
               ) AS engine,
               CASE
                 WHEN jsonb_typeof(turn_metrics->'latencyMs') = 'number'
                   AND (turn_metrics->>'latencyMs') ~ '^[0-9]+(\.[0-9]+)?$'
                 THEN LEAST((turn_metrics->>'latencyMs')::double precision, 600000)
                 ELSE NULL
               END AS latency_ms,
               CASE
                 WHEN jsonb_typeof(turn_metrics->'thinkTimeMs') = 'number'
                   AND (turn_metrics->>'thinkTimeMs') ~ '^[0-9]+(\.[0-9]+)?$'
                 THEN LEAST((turn_metrics->>'thinkTimeMs')::double precision, 600000)
                 ELSE NULL
               END AS think_time_ms
             FROM base_msgs
             WHERE in_range
               AND role = 'model'
               AND turn_metrics IS NOT NULL
               AND jsonb_typeof(turn_metrics) = 'object'
           ),
           turn_speed AS (
             SELECT
               engine,
               COUNT(latency_ms)::int AS latency_samples,
               ROUND((AVG(latency_ms) FILTER (WHERE latency_ms IS NOT NULL))::numeric)::int AS avg_latency_ms,
               ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE latency_ms IS NOT NULL))::numeric)::int AS p50_latency_ms,
               COUNT(think_time_ms)::int AS think_time_samples,
               ROUND((AVG(think_time_ms) FILTER (WHERE think_time_ms IS NOT NULL))::numeric)::int AS avg_think_time_ms,
               ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY think_time_ms) FILTER (WHERE think_time_ms IS NOT NULL))::numeric)::int AS p50_think_time_ms
             FROM turn_speed_raw
             WHERE engine IN ('live1', 'duplex1', 'text_dm', 'cameo')
               AND (latency_ms IS NOT NULL OR think_time_ms IS NOT NULL)
             GROUP BY engine
             ORDER BY
               CASE engine
                 WHEN 'live1' THEN 1
                 WHEN 'duplex1' THEN 2
                 WHEN 'text_dm' THEN 3
                 WHEN 'cameo' THEN 4
                 ELSE 5
               END
           ),
           token_totals AS (
             SELECT
               COUNT(*)::int AS runs,
               COALESCE(SUM(GREATEST(input_tokens, 0)), 0)::bigint AS input_tokens,
               COALESCE(SUM(GREATEST(output_tokens, 0)), 0)::bigint AS output_tokens,
               COALESCE(SUM(GREATEST(total_tokens, 0)), 0)::bigint AS total_tokens,
               COUNT(*) FILTER (WHERE operation NOT IN ('text_chat', 'audio_transcribe', 'today_arc'))::int AS memory_runs,
               COUNT(*) FILTER (WHERE operation = 'text_chat')::int AS text_chat_runs,
               COUNT(*) FILTER (WHERE operation = 'today_arc')::int AS arc_runs,
               COALESCE(SUM(GREATEST(total_tokens, 0)) FILTER (WHERE operation NOT IN ('text_chat', 'audio_transcribe', 'today_arc')), 0)::bigint AS memory_tokens,
               COALESCE(SUM(GREATEST(total_tokens, 0)) FILTER (WHERE operation = 'text_chat'), 0)::bigint AS text_chat_tokens,
               COALESCE(SUM(GREATEST(total_tokens, 0)) FILTER (WHERE operation = 'today_arc'), 0)::bigint AS arc_tokens,
               COALESCE(SUM(GREATEST(input_tokens, 0)) FILTER (WHERE operation = 'text_chat'), 0)::bigint AS text_chat_input_tokens,
               COALESCE(SUM(GREATEST(output_tokens, 0)) FILTER (WHERE operation = 'text_chat'), 0)::bigint AS text_chat_output_tokens
             FROM ai_token_events
             WHERE user_id = $1 ${tokenRangeSql}
           ),
           token_by_model AS (
             SELECT
               COALESCE(NULLIF(LOWER(TRIM(model)), ''), 'gemini-3.5-flash-lite') AS model,
               COALESCE(NULLIF(LOWER(TRIM(operation)), ''), 'memory') AS operation,
               COUNT(*)::int AS runs,
               COALESCE(SUM(GREATEST(input_tokens, 0)), 0)::bigint AS input_tokens,
               COALESCE(SUM(GREATEST(output_tokens, 0)), 0)::bigint AS output_tokens,
               COALESCE(SUM(GREATEST(total_tokens, 0)), 0)::bigint AS total_tokens
             FROM ai_token_events
             WHERE user_id = $1 ${tokenRangeSql}
             GROUP BY 1, 2
             ORDER BY total_tokens DESC, runs DESC
           ),
           active_days AS (
             SELECT DISTINCT date_key FROM (
               SELECT TO_CHAR(local_ts, 'YYYY-MM-DD') AS date_key FROM base_msgs
               UNION
               SELECT TO_CHAR(created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS date_key
               FROM call_summaries
               WHERE user_id = $1
               UNION
               SELECT TO_CHAR(created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS date_key
               FROM ai_token_events
               WHERE user_id = $1
             ) d
           )
           SELECT
             (SELECT row_to_json(mt) FROM msg_totals mt) AS msg_totals,
             (SELECT row_to_json(tt) FROM token_totals tt) AS token_totals,
             COALESCE((SELECT json_agg(tbm) FROM token_by_model tbm), '[]'::json) AS token_by_model,
             COALESCE((SELECT json_agg(ts) FROM turn_speed ts), '[]'::json) AS turn_speed,
             COALESCE((SELECT json_agg(dm) FROM daily_msgs dm), '[]'::json) AS daily_msgs,
             COALESCE((SELECT json_agg(wm) FROM weekly_msgs wm), '[]'::json) AS weekly_msgs,
             COALESCE((SELECT json_agg(mm) FROM monthly_msgs mm), '[]'::json) AS monthly_msgs,
             COALESCE((SELECT json_agg(hm) FROM hourly_msgs hm), '[]'::json) AS hourly_msgs,
             COALESCE((SELECT json_agg(pm) FROM persona_msgs pm), '[]'::json) AS persona_msgs,
             COALESCE((SELECT json_agg(ad.date_key) FROM active_days ad), '[]'::json) AS active_days`,
          [auth.userId, timeZone, dailyWindowDays]
        ),
        pool.query<{
          personas: Array<{
            id: string;
            name: string;
            avatar_color: string;
            avatar_icon: string | null;
            avatar_image_url: string | null;
            mode: string;
          }>;
          summaries_fallback: Array<{
            persona_id: string;
            total_duration: string | number;
            call_count: string | number;
          }>;
          recent_sessions: Array<{
            id: string;
            persona_id: string;
            persona_name_snapshot: string | null;
            persona_name: string | null;
            avatar_color: string | null;
            avatar_icon: string | null;
            avatar_image_url: string | null;
            mode: string | null;
            engine: string | null;
            model: string | null;
            device_type: string | null;
            thinking_level: string | null;
            thoughts_tokens_total: string | number | null;
            started_at: Date | string;
            ended_at: Date | string | null;
            duration_seconds: string | number;
          }>;
        }>(
          `WITH p_rows AS (
             SELECT id, name, avatar_color, avatar_icon, avatar_image_url, mode
             FROM personas
             WHERE user_id = $1
           ),
           s_rows AS (
             SELECT
               persona_id,
               COALESCE(SUM(GREATEST(duration_seconds, 0)), 0)::int AS total_duration,
               COUNT(*)::int AS call_count
             FROM call_summaries
             WHERE user_id = $1 ${summaryRangeSql}
             GROUP BY persona_id
           ),
           r_rows AS (
             SELECT
               us.id,
               us.persona_id,
               us.persona_name_snapshot,
               p.name AS persona_name,
               p.avatar_color,
               p.avatar_icon,
               p.avatar_image_url,
               COALESCE(p.mode, us.mode) AS mode,
               COALESCE(NULLIF(us.engine, ''), CASE WHEN us.mode = 'duplex' THEN 'duplex1' ELSE 'live1' END) AS engine,
               NULLIF(TRIM(COALESCE(us.model, '')), '') AS model,
               COALESCE(NULLIF(TRIM(us.device_type), ''), 'desktop') AS device_type,
               us.thinking_level,
               COALESCE(us.thoughts_tokens_total, 0)::int AS thoughts_tokens_total,
               us.started_at,
               us.ended_at,
               ${USAGE_EFFECTIVE_SECONDS_SQL.replace(/started_at/g, 'us.started_at').replace(/ended_at/g, 'us.ended_at').replace(/duration_seconds/g, 'us.duration_seconds')} AS duration_seconds
             FROM usage_sessions us
             LEFT JOIN personas p
               ON p.user_id = us.user_id AND p.id = us.persona_id
             WHERE us.user_id = $1 ${recentSessionRangeSql} ${recentPersonaSql}
             ORDER BY us.started_at DESC
             LIMIT 10
           )
           SELECT
             COALESCE((SELECT json_agg(p_rows) FROM p_rows), '[]'::json) AS personas,
             COALESCE((SELECT json_agg(s_rows) FROM s_rows), '[]'::json) AS summaries_fallback,
             COALESCE((SELECT json_agg(r_rows) FROM r_rows), '[]'::json) AS recent_sessions`,
          metaParams
        ),
      ]);

      const usageRollup = usageRollupRes.rows[0];
      const msgAux = messageAndAuxRes.rows[0];
      const meta = metaRes.rows[0];

      const usageTotals = usageRollup?.totals;
      const msgRow = msgAux?.msg_totals;
      const tokenRow = msgAux?.token_totals;
      const tokenByModelRows = Array.isArray(msgAux?.token_by_model)
        ? msgAux.token_by_model
        : [];
      const turnSpeedRows = Array.isArray(msgAux?.turn_speed) ? msgAux.turn_speed : [];
      const modelBreakdownRows = Array.isArray(usageRollup?.model_breakdown)
        ? usageRollup.model_breakdown
        : [];
      const deviceBreakdownRows = Array.isArray(usageRollup?.device_breakdown)
        ? usageRollup.device_breakdown
        : [];
      const dailyUsageRows = Array.isArray(usageRollup?.daily_usage)
        ? usageRollup.daily_usage
        : [];
      const weeklyUsageRows = Array.isArray(usageRollup?.weekly_usage)
        ? usageRollup.weekly_usage
        : [];
      const monthlyUsageRows = Array.isArray(usageRollup?.monthly_usage)
        ? usageRollup.monthly_usage
        : [];
      const hourlyUsageRows = Array.isArray(usageRollup?.hourly_usage)
        ? usageRollup.hourly_usage
        : [];
      const personaUsageRows = Array.isArray(usageRollup?.persona_usage)
        ? usageRollup.persona_usage
        : [];
      const dailyMsgRows = Array.isArray(msgAux?.daily_msgs) ? msgAux.daily_msgs : [];
      const weeklyMsgRows = Array.isArray(msgAux?.weekly_msgs) ? msgAux.weekly_msgs : [];
      const monthlyMsgRows = Array.isArray(msgAux?.monthly_msgs) ? msgAux.monthly_msgs : [];
      const hourlyMsgRows = Array.isArray(msgAux?.hourly_msgs) ? msgAux.hourly_msgs : [];
      const personaMsgRows = Array.isArray(msgAux?.persona_msgs) ? msgAux.persona_msgs : [];
      const personaRows = Array.isArray(meta?.personas) ? meta.personas : [];
      const summaryFallbackRows = Array.isArray(meta?.summaries_fallback)
        ? meta.summaries_fallback
        : [];
      const recentSessionRows = Array.isArray(meta?.recent_sessions) ? meta.recent_sessions : [];
      const rawActiveDays = [
        ...(Array.isArray(usageRollup?.active_days) ? usageRollup.active_days : []),
        ...(Array.isArray(msgAux?.active_days) ? msgAux.active_days : []),
      ];

      const totalCalls = Math.max(0, Number(usageTotals?.total_calls) || 0);
      const totalDurationSeconds = Math.max(0, Number(usageTotals?.total_duration) || 0);
      const averageCallSeconds = totalCalls > 0 ? Math.round(totalDurationSeconds / totalCalls) : 0;
      const longestCallSeconds = Math.max(0, Number(usageTotals?.longest_call) || 0);
      const liveCalls = Math.max(0, Number(usageTotals?.live_calls) || 0);
      const duplexCalls = Math.max(0, Number(usageTotals?.duplex_calls) || 0);
      const liveDurationSeconds = Math.max(0, Number(usageTotals?.live_duration) || 0);
      const duplexDurationSeconds = Math.max(0, Number(usageTotals?.duplex_duration) || 0);
      const sessionImagesSent = Math.max(0, Number(usageTotals?.session_images_sent) || 0);
      const screenWatchCalls = Math.max(0, Number(usageTotals?.screen_watch_calls) || 0);
      const cameraCalls = Math.max(0, Number(usageTotals?.camera_calls) || 0);
      const totalReconnects = Math.max(0, Number(usageTotals?.total_reconnects) || 0);
      const live1ThoughtsTokens = Math.max(0, Number(usageTotals?.live_thoughts_tokens) || 0);

      const userMessages = Math.max(0, Number(msgRow?.user_messages) || 0);
      const aiMessages = Math.max(0, Number(msgRow?.ai_messages) || 0);
      const totalMessages = userMessages + aiMessages;
      const voiceMessages = Math.max(0, Number(msgRow?.voice_messages) || 0);
      const typedMessages = Math.max(0, Number(msgRow?.typed_messages) || 0);
      const msgImagesSent = Math.max(0, Number(msgRow?.msg_images_sent) || 0);
      const imagesSent = Math.max(sessionImagesSent, msgImagesSent);

      const modelShareDenom = totalDurationSeconds > 0 ? totalDurationSeconds : totalCalls;
      const modelBreakdown: ModelStatBreakdown[] = modelBreakdownRows.map((r) => {
        const engine = normalizeUsageEngine(r.engine);
        const rawModel = r.model ?? '';
        const calls = Math.max(0, Number(r.calls) || 0);
        const durationSeconds = Math.max(0, Number(r.duration_seconds) || 0);
        return {
          model: rawModel || (engine === 'duplex1' ? 'gemini-live-duplex-1' : 'legacy-live1'),
          displayName: formatModelDisplayName(rawModel, engine),
          engine,
          calls,
          durationSeconds,
          sharePct: computePercentageShare(
            totalDurationSeconds > 0 ? durationSeconds : calls,
            modelShareDenom
          ),
        };
      });

      const deviceBreakdown: DeviceStatBreakdown[] = deviceBreakdownRows.map((r) => {
        const deviceType = normalizeDeviceType(r.device_type);
        const calls = Math.max(0, Number(r.calls) || 0);
        const durationSeconds = Math.max(0, Number(r.duration_seconds) || 0);
        return {
          deviceType,
          label: formatDeviceTypeLabel(deviceType),
          calls,
          durationSeconds,
          sharePct: computePercentageShare(
            totalDurationSeconds > 0 ? durationSeconds : calls,
            modelShareDenom
          ),
        };
      });

      const dailyInputs: DailyActivityInput[] = [
        ...dailyUsageRows.map((r) => ({
          dateKey: r.date_key,
          durationSeconds: Math.max(0, Number(r.duration_seconds) || 0),
          calls: Math.max(0, Number(r.calls) || 0),
        })),
        ...dailyMsgRows.map((r) => ({
          dateKey: r.date_key,
          userMessages: Math.max(0, Number(r.user_messages) || 0),
          aiMessages: Math.max(0, Number(r.ai_messages) || 0),
        })),
      ];

      const weeklyInputs: RollupActivityInput[] = [
        ...weeklyUsageRows.map((r) => ({
          bucketKey: r.bucket_key,
          durationSeconds: Math.max(0, Number(r.duration_seconds) || 0),
          calls: Math.max(0, Number(r.calls) || 0),
        })),
        ...weeklyMsgRows.map((r) => ({
          bucketKey: r.bucket_key,
          userMessages: Math.max(0, Number(r.user_messages) || 0),
          aiMessages: Math.max(0, Number(r.ai_messages) || 0),
        })),
      ];

      const monthlyInputs: RollupActivityInput[] = [
        ...monthlyUsageRows.map((r) => ({
          bucketKey: r.bucket_key,
          durationSeconds: Math.max(0, Number(r.duration_seconds) || 0),
          calls: Math.max(0, Number(r.calls) || 0),
        })),
        ...monthlyMsgRows.map((r) => ({
          bucketKey: r.bucket_key,
          userMessages: Math.max(0, Number(r.user_messages) || 0),
          aiMessages: Math.max(0, Number(r.ai_messages) || 0),
        })),
      ];

      const hourlyInputs: HourlyActivityInput[] = [
        ...hourlyUsageRows.map((r) => ({
          hour: Number(r.hour),
          durationSeconds: Math.max(0, Number(r.duration_seconds) || 0),
          calls: Math.max(0, Number(r.calls) || 0),
        })),
        ...hourlyMsgRows.map((r) => ({
          hour: Number(r.hour),
          messages: Math.max(0, Number(r.messages) || 0),
        })),
      ];

      const usageMap = new Map<
        string,
        {
          latestNameSnapshot: string | null;
          latestMode: 'live' | 'duplex';
          duration: number;
          calls: number;
          userTurns: number;
          aiTurns: number;
          imagesSent: number;
        }
      >();
      for (const row of personaUsageRows) {
        usageMap.set(row.persona_id, {
          latestNameSnapshot: row.latest_name_snapshot?.trim() || null,
          latestMode: row.latest_mode === 'duplex' ? 'duplex' : 'live',
          duration: Math.max(0, Number(row.total_duration) || 0),
          calls: Math.max(0, Number(row.call_count) || 0),
          userTurns: Math.max(0, Number(row.user_turns) || 0),
          aiTurns: Math.max(0, Number(row.ai_turns) || 0),
          imagesSent: Math.max(0, Number(row.images_sent) || 0),
        });
      }
      const summaryMap = new Map<string, { duration: number; calls: number }>();
      for (const row of summaryFallbackRows) {
        summaryMap.set(row.persona_id, {
          duration: Math.max(0, Number(row.total_duration) || 0),
          calls: Math.max(0, Number(row.call_count) || 0),
        });
      }
      const msgMap = new Map<
        string,
        { userMessages: number; aiMessages: number; imagesSent: number }
      >();
      for (const row of personaMsgRows) {
        msgMap.set(row.persona_id, {
          userMessages: Math.max(0, Number(row.user_messages) || 0),
          aiMessages: Math.max(0, Number(row.ai_messages) || 0),
          imagesSent: Math.max(0, Number(row.images_sent) || 0),
        });
      }

      const activePersonaIds = new Set(personaRows.map((p) => p.id));
      // Single source of truth: `usage_sessions` (keyed by `started_at`) drives BOTH
      // top-level totals (`usageTotals`) and `personaBreakdown` across every timeframe.
      // Only fall back to legacy `call_summaries` in `all`-time mode for personas with zero
      // recorded `usage_sessions` rows so `Today` / `7D` / `30D` never contradict `Stats & Insights`.
      const rawPersonaBreakdown: PersonaStatBreakdown[] = personaRows.map((p) => {
        const u = usageMap.get(p.id);
        const s = timeframe === 'all' && !u ? summaryMap.get(p.id) : undefined;
        const m = msgMap.get(p.id);
        const duration = u ? u.duration : (s?.duration ?? 0);
        const calls = u ? u.calls : (s?.calls ?? 0);
        const pUserMsgs = m?.userMessages ?? 0;
        const pAiMsgs = m?.aiMessages ?? 0;
        return {
          personaId: p.id,
          name: p.name,
          avatarColor: p.avatar_color,
          avatarIcon: sanitizeAvatarIcon(p.avatar_icon),
          avatarImageUrl: sanitizeAvatarImageUrl(p.avatar_image_url),
          mode: p.mode === 'duplex' ? 'duplex' : 'live',
          totalDurationSeconds: duration,
          callCount: calls,
          messageCount: pUserMsgs + pAiMsgs,
          userMessages: pUserMsgs,
          aiMessages: pAiMsgs,
          imagesSent: Math.max(u?.imagesSent ?? 0, m?.imagesSent ?? 0),
          sharePct: 0,
        };
      });

      // Preserve stats for deleted personas via usage_sessions.persona_name_snapshot
      for (const [personaId, u] of usageMap.entries()) {
        if (activePersonaIds.has(personaId)) continue;
        if (u.duration <= 0 && u.calls <= 0) continue;
        rawPersonaBreakdown.push({
          personaId,
          name: u.latestNameSnapshot || 'Deleted Persona',
          avatarColor: '#6D717A',
          avatarIcon: null,
          avatarImageUrl: null,
          mode: u.latestMode,
          totalDurationSeconds: u.duration,
          callCount: u.calls,
          messageCount: u.userTurns + u.aiTurns,
          userMessages: u.userTurns,
          aiMessages: u.aiTurns,
          imagesSent: u.imagesSent,
          sharePct: 0,
          isDeleted: true,
        });
      }

      const personaTotalDuration = rawPersonaBreakdown.reduce(
        (sum, p) => sum + p.totalDurationSeconds,
        0
      );
      const personaTotalMessages = rawPersonaBreakdown.reduce((sum, p) => sum + p.messageCount, 0);
      const personaShareDenom =
        personaTotalDuration > 0 ? personaTotalDuration : personaTotalMessages;
      const personaBreakdown = sortPersonaBreakdown(
        rawPersonaBreakdown.map((item) => ({
          ...item,
          sharePct: computePercentageShare(
            personaTotalDuration > 0 ? item.totalDurationSeconds : item.messageCount,
            personaShareDenom
          ),
        }))
      );

      const now = new Date();
      const anchorDateKey = toTimeZoneDateKey(now, timeZone);

      const flashLiteRuns = Math.max(0, Number(tokenRow?.runs) || 0);
      const flashLiteInputTokens = Math.max(0, Number(tokenRow?.input_tokens) || 0);
      const flashLiteOutputTokens = Math.max(0, Number(tokenRow?.output_tokens) || 0);
      const flashLiteTotalTokens = Math.max(
        flashLiteInputTokens + flashLiteOutputTokens,
        Number(tokenRow?.total_tokens) || 0
      );
      const flashLiteMemoryRuns = Math.max(0, Number(tokenRow?.memory_runs) || 0);
      const flashLiteTextChatRuns = Math.max(0, Number(tokenRow?.text_chat_runs) || 0);
      const flashLiteArcRuns = Math.max(0, Number(tokenRow?.arc_runs) || 0);
      const flashLiteMemoryTokens = Math.max(0, Number(tokenRow?.memory_tokens) || 0);
      const flashLiteTextChatTokens = Math.max(0, Number(tokenRow?.text_chat_tokens) || 0);
      const flashLiteArcTokens = Math.max(0, Number(tokenRow?.arc_tokens) || 0);
      const flashLiteTextChatInputTokens = Math.max(
        0,
        Number(tokenRow?.text_chat_input_tokens) || 0
      );
      const flashLiteTextChatOutputTokens = Math.max(
        0,
        Number(tokenRow?.text_chat_output_tokens) || 0
      );

      const activeDateKeys = Array.from(
        new Set(rawActiveDays.filter((k): k is string => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k)))
      );
      let observedSpanDays = 1;
      if (activeDateKeys.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(anchorDateKey)) {
        const earliestKey = [...activeDateKeys].sort()[0];
        const earliestMs = Date.parse(`${earliestKey}T00:00:00.000Z`);
        const anchorMs = Date.parse(`${anchorDateKey}T00:00:00.000Z`);
        if (Number.isFinite(earliestMs) && Number.isFinite(anchorMs)) {
          observedSpanDays = Math.max(1, Math.floor((anchorMs - earliestMs) / 86_400_000) + 1);
        }
      }

      const hasLiveCallActivity = liveDurationSeconds > 0 || liveCalls > 0;
      const callUserMessages = Math.max(0, Number(msgRow?.call_user_messages) || 0);
      const callAiMessages = Math.max(0, Number(msgRow?.call_ai_messages) || 0);
      const callImagesSent = Math.max(0, Number(msgRow?.call_images_sent) || 0);
      const liveDurationShare =
        totalDurationSeconds > 0
          ? liveDurationSeconds / totalDurationSeconds
          : totalCalls > 0
            ? liveCalls / totalCalls
            : 0;
      const liveUserTurns = hasLiveCallActivity
        ? Math.max(
            Math.max(0, Number(usageTotals?.live_user_turns) || 0),
            Math.round(callUserMessages * liveDurationShare)
          )
        : 0;
      const liveAiTurns = hasLiveCallActivity
        ? Math.max(
            Math.max(0, Number(usageTotals?.live_ai_turns) || 0),
            Math.round(callAiMessages * liveDurationShare)
          )
        : 0;
      const liveImagesSent = hasLiveCallActivity
        ? Math.max(
            Math.max(0, Number(usageTotals?.live_images_sent) || 0),
            Math.round(callImagesSent * liveDurationShare)
          )
        : 0;
      const liveVisionDuration = Math.max(0, Number(usageTotals?.live_vision_duration) || 0);
      const duplexAudioDuration = Math.max(0, Number(usageTotals?.duplex_audio_duration) || 0);
      const duplexVisionDuration = Math.max(0, Number(usageTotals?.duplex_vision_duration) || 0);

      const aggregatedTokenModels = aggregateTokenEventsByModel(
        tokenByModelRows.map((row) => ({
          model: row.model,
          operation: row.operation,
          runs: row.runs,
          inputTokens: row.input_tokens,
          outputTokens: row.output_tokens,
          totalTokens: row.total_tokens,
        }))
      );

      const validSpeedEngines = new Set<TurnMetricsEngine>([
        'live1',
        'duplex1',
        'text_dm',
        'cameo',
      ]);
      const turnSpeed: TurnSpeedEngineStats[] = turnSpeedRows
        .filter((row): row is typeof row & { engine: TurnMetricsEngine } =>
          validSpeedEngines.has(row.engine as TurnMetricsEngine)
        )
        .map((row) => ({
          engine: row.engine,
          latencySamples: Math.max(0, Number(row.latency_samples) || 0),
          avgLatencyMs:
            row.avg_latency_ms !== null && Number.isFinite(Number(row.avg_latency_ms))
              ? Math.max(0, Math.round(Number(row.avg_latency_ms)))
              : null,
          p50LatencyMs:
            row.p50_latency_ms !== null && Number.isFinite(Number(row.p50_latency_ms))
              ? Math.max(0, Math.round(Number(row.p50_latency_ms)))
              : null,
          thinkTimeSamples: Math.max(0, Number(row.think_time_samples) || 0),
          avgThinkTimeMs:
            row.avg_think_time_ms !== null && Number.isFinite(Number(row.avg_think_time_ms))
              ? Math.max(0, Math.round(Number(row.avg_think_time_ms)))
              : null,
          p50ThinkTimeMs:
            row.p50_think_time_ms !== null && Number.isFinite(Number(row.p50_think_time_ms))
              ? Math.max(0, Math.round(Number(row.p50_think_time_ms)))
              : null,
        }));

      const costEstimate = estimatePaidApiCost({
        timeframe,
        observedSpanDays,
        flashLiteInputTokens,
        flashLiteOutputTokens,
        textModelCostOverride:
          tokenByModelRows.length > 0 ? aggregatedTokenModels.totalCostUsd : undefined,
        live1DurationSeconds: liveDurationSeconds,
        live1VisionDurationSeconds: liveVisionDuration,
        live1UserTurns: liveUserTurns,
        live1AiTurns: liveAiTurns,
        live1ImagesSent: liveImagesSent,
        duplex1AudioOnlySeconds: duplexAudioDuration,
        duplex1VisionSeconds: duplexVisionDuration,
      });

      const recentSessions: RecentCallSession[] = recentSessionRows.map((r) => {
        const engine = normalizeUsageEngine(r.engine, r.mode);
        const isDeleted = !r.persona_name;
        return {
          id: r.id,
          personaId: r.persona_id,
          personaName: r.persona_name?.trim() || r.persona_name_snapshot?.trim() || 'Deleted Persona',
          avatarColor: r.avatar_color || '#6D717A',
          avatarIcon: sanitizeAvatarIcon(r.avatar_icon),
          avatarImageUrl: sanitizeAvatarImageUrl(r.avatar_image_url),
          engine,
          model: r.model,
          thinkingLevel:
            engine === 'live1' ? toNullablePersonaThinkingLevel(r.thinking_level) : null,
          thoughtsTokensTotal: Math.max(0, Number(r.thoughts_tokens_total) || 0),
          deviceType: normalizeDeviceType(r.device_type),
          startedAt: new Date(r.started_at).toISOString(),
          endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
          durationSeconds: Math.max(0, Number(r.duration_seconds) || 0),
          isActive: r.ended_at === null,
          isDeleted,
        };
      });

      res.json({
        source: 'postgres',
        timeframe,
        timeZone,
        totalDurationSeconds,
        averageCallSeconds,
        totalCalls,
        longestCallSeconds,
        activeStreakDays: computeConsecutiveDayStreak(activeDateKeys, now, anchorDateKey),
        totalMessages,
        messageBreakdown: {
          total: totalMessages,
          userMessages,
          aiMessages,
          voiceMessages,
          typedMessages,
          imagesSent,
        },
        modeBreakdown: {
          liveCalls,
          duplexCalls,
          liveDurationSeconds,
          duplexDurationSeconds,
        },
        modelBreakdown,
        deviceBreakdown,
        visionStats: {
          imagesSent,
          screenWatchCalls,
          cameraCalls,
          totalReconnects,
        },
        flashLiteUsage: {
          model: MEMORY_CONSOLIDATION_MODEL,
          runs: flashLiteRuns,
          inputTokens: flashLiteInputTokens,
          outputTokens: flashLiteOutputTokens,
          totalTokens: flashLiteTotalTokens,
          memoryRuns: flashLiteMemoryRuns,
          textChatRuns: flashLiteTextChatRuns,
          arcRuns: flashLiteArcRuns,
          memoryTokens: flashLiteMemoryTokens,
          textChatTokens: flashLiteTextChatTokens,
          arcTokens: flashLiteArcTokens,
          textChatInputTokens: flashLiteTextChatInputTokens,
          textChatOutputTokens: flashLiteTextChatOutputTokens,
          byModel: aggregatedTokenModels.byModel,
        },
        live1ThoughtsTokens,
        turnSpeed,
        costEstimate,
        dailyActivity: buildDailyActivitySeries(dailyInputs, dailyWindowDays, now, anchorDateKey),
        weeklyActivity: buildWeeklyRollupSeries(weeklyInputs, 12, now, anchorDateKey),
        monthlyActivity: buildMonthlyRollupSeries(monthlyInputs, 12, now, anchorDateKey),
        hourlyActivity: build24HourActivitySeries(hourlyInputs),
        personaBreakdown,
        recentSessions,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load usage stats.' });
    }
  });

  return router;
}
