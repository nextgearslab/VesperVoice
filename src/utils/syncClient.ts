import type { LiveModelId } from '../constants/defaultPrompt';
import type { CallEndReason, CallEndRecord } from './callEndReason';
import { MAX_OUTBOUND_CAMEO_CHARS } from './cameoContinuity';
import type { CaptionCameoSpeaker, CaptionEntry, CaptionRecalledMoment } from './captions';
import { extractSpokenCaptions } from './captions';
import type {
  AboutYouProfile,
  CallSummaryEntry,
  GlobalMemoryState,
  MemoryItem,
  MemoryTranscriptLine,
  PersonaMemoryBundle,
  PersonaMemoryState,
} from './memoryHelpers';
import type { PersonaMemorySnapshot } from './memoryHistory';
import type {
  PersonaTodayArcState,
  TodayArcBeat,
  TodayArcCheckpointTrigger,
  TodayArcMessageRow,
} from './todayArc';
import type { PersonaAvatarIconId } from './personaAvatar';
import {
  createStarterPersonas,
  loadPersonaStore,
  PERSONAS_STORAGE_KEY,
  toNullablePersonaThinkingLevel,
} from './personaStorage';
import type { Persona, PersonaMode, PersonaThinkingLevel } from './personaStorage';
import { toNullableVoiceFx } from './voiceFx';
import type { VoiceFxConfig, VoiceFxCustomPreset } from './voiceFx';
import type {
  CustomPersonaTemplate,
  CustomPersonaTemplateInput,
} from './personaTemplateStorage';
import type { StorageLike } from './settingsStorage';
import type { UserAvatarType } from './userProfile';
import type { FlashLiteUsageStats, PaidApiCostBreakdown } from './costEstimator';
import type { CaptionLinkPreview, LinkPreviewData } from './linkPreview';
import type {
  MessageDateAnchorResponse,
  MessageSearchResponse,
  MessageSearchRoleFilter,
  MessagesAroundResponse,
} from './messageSearch';
import type {
  SemanticIndexStartResponse,
  SemanticSearchResponse,
  SemanticSearchStatusResponse,
} from './semanticSearch';
import type { PinnedMessageEntry, PinnedMessagesResponse } from './pinnedMessages';
import {
  buildBackupFilename,
} from './backupTransfer';
import type { ExportedPersonaExtras } from './backupTransfer';
import {
  parseFilenameFromContentDisposition,
  sanitizeMarkdownExportFilename,
} from './markdownExport';
import type { StatsTimeframe, UserStatsResponse } from './statsHelpers';
import type {
  UsageEngineType,
  UsageSessionStartPayload,
  UsageSessionTelemetryCounters,
} from './usageTracking';

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
}

export interface AuthMeResponse {
  authEnabled: boolean;
  user: AuthUser | null;
  allowRegistration: boolean;
  allowPublicRegistration?: boolean;
  hasUsers: boolean;
}

export interface HealthResponse {
  ok: boolean;
  hasDefaultApiKey: boolean;
  dbConnected: boolean;
  authEnabled: boolean;
  buildSha: string;
  buildTime: string;
}

export interface LocalLlmCapabilities {
  ollamaAvailable: boolean;
  ollamaModel: string | null;
}

export interface SyncedUserSettings {
  liveModel: LiveModelId;
  googleSearchEnabled: boolean;
  pushToTalkEnabled: boolean;
  callChimesEnabled: boolean;
  alwaysShowTelemetry?: boolean;
  todayArcEnabled?: boolean;
  todayArcMidCallRefreshEnabled?: boolean;
  aiVolume: number;
  activePersonaId: string | null;
  userAvatarType?: UserAvatarType;
  userAvatarValue?: string | null;
  userAccentColor?: string | null;
  voiceFxPresets?: VoiceFxCustomPreset[];
}

export interface AdminInviteCode {
  code: string;
  label: string;
  maxUses: number;
  usesCount: number;
  expiresAt: string | null;
  revoked: boolean;
  createdAt: string;
  createdByUsername: string | null;
}

export interface AdminUserSummary {
  id: string;
  username: string;
  role: 'admin' | 'user';
  createdAt: string;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  inCall: boolean;
  activeEngine: UsageEngineType | null;
  totalCalls: number;
  liveSeconds: number;
  duplexSeconds: number;
  userMessages: number;
  aiMessages: number;
  messageCount: number;
}

export interface AdminInstanceHealth {
  timeZone: string;
  databaseSizeBytes: number;
  activeCallsNow: number;
  rowCounts: {
    users: number;
    personas: number;
    messages: number;
    usageSessions: number;
    personaMemory: number;
    callSummaries: number;
    tokenEvents?: number;
  };
  talkTimeSeconds: {
    today: number;
    last7Days: number;
    last30Days: number;
    allTime: number;
  };
  apiUsage?: {
    flashLite: FlashLiteUsageStats;
    costEstimate: PaidApiCostBreakdown;
  };
}

export interface AdminOverviewResponse {
  allowPublicRegistration: boolean;
  inviteCodes: AdminInviteCode[];
  instanceHealth?: AdminInstanceHealth;
  users: AdminUserSummary[];
}

export interface SyncedSettingsResponse {
  settings: SyncedUserSettings;
  hasSavedCustomApiKey: boolean;
  apiKeyPreview: string | null;
}

export interface LegacyLocalDataSummary {
  hasData: boolean;
  personaCount: number;
  messageCount: number;
  personas: Persona[];
  activePersonaId: string;
}

export class ApiHttpError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Request failed (${res.status})`;
    const code = typeof data.code === 'string' && data.code.trim() ? data.code.trim() : undefined;
    throw new ApiHttpError(errMsg, res.status, code);
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return apiJson<HealthResponse>('/api/health', { method: 'GET' });
}

export async function fetchAiCapabilities(): Promise<LocalLlmCapabilities> {
  return apiJson<LocalLlmCapabilities>('/api/ai/capabilities', { method: 'GET' });
}

export async function fetchAuthMe(): Promise<AuthMeResponse> {
  return apiJson<AuthMeResponse>('/api/auth/me', { method: 'GET' });
}

export async function loginAccount(username: string, password: string): Promise<{ user: AuthUser }> {
  return apiJson<{ user: AuthUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export async function registerAccount(
  username: string,
  password: string,
  inviteCode?: string
): Promise<{ user: AuthUser; allowRegistration: boolean }> {
  return apiJson<{ user: AuthUser; allowRegistration: boolean }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      username,
      password,
      ...(inviteCode && inviteCode.trim().length > 0 ? { inviteCode: inviteCode.trim() } : {}),
    }),
  });
}

export async function logoutAccount(): Promise<void> {
  await apiJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export async function changeAccountPassword(payload: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ ok: boolean; revokedOtherSessions?: number }> {
  return apiJson<{ ok: boolean; revokedOtherSessions?: number }>('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchDbPersonas(): Promise<{
  personas: Persona[];
  isEmptyAccount: boolean;
}> {
  return apiJson<{ personas: Persona[]; isEmptyAccount: boolean }>('/api/personas', {
    method: 'GET',
  });
}

export async function createDbPersona(persona: Persona, sortOrder = 0): Promise<void> {
  await apiJson('/api/personas', {
    method: 'POST',
    body: JSON.stringify({
      id: persona.id,
      name: persona.name,
      avatarColor: persona.avatarColor,
      avatarIcon: persona.avatarIcon ?? null,
      avatarImageUrl: persona.avatarImageUrl ?? null,
      groupName: persona.groupName ?? null,
      sidebarNote: persona.sidebarNote ?? null,
      vibePrompt: persona.vibePrompt ?? null,
      isLocked: persona.isLocked === true,
      thinkingLevel: toNullablePersonaThinkingLevel(persona.thinkingLevel),
      voiceFx: toNullableVoiceFx(persona.voiceFx),
      voiceName: persona.voiceName,
      mode: persona.mode,
      systemInstruction: persona.systemInstruction,
      sortOrder,
      pinned: Boolean(persona.pinned),
      ...(persona.createdAt ? { createdAt: persona.createdAt } : {}),
    }),
  });
}

export async function updateDbPersona(
  id: string,
  patch: Partial<{
    name: string;
    avatarColor: string;
    avatarIcon: PersonaAvatarIconId | null;
    avatarImageUrl: string | null;
    groupName: string | null;
    sidebarNote: string | null;
    vibePrompt: string | null;
    isLocked: boolean;
    thinkingLevel: PersonaThinkingLevel | null;
    voiceFx: VoiceFxConfig | null;
    password: string;
    voiceName: string;
    mode: PersonaMode;
    systemInstruction: string;
    sortOrder: number;
    pinned: boolean;
  }>
): Promise<{
  ok: boolean;
  id: string;
  pinned: boolean;
  groupName?: string | null;
  sidebarNote?: string | null;
  vibePrompt?: string | null;
  isLocked?: boolean;
  thinkingLevel?: PersonaThinkingLevel | null;
  voiceFx?: VoiceFxConfig | null;
  createdAt?: string | null;
  memoryUpdated?: boolean;
  memory?: PersonaMemoryState;
  summaries?: CallSummaryEntry[];
}> {
  return apiJson<{
    ok: boolean;
    id: string;
    pinned: boolean;
    groupName?: string | null;
    sidebarNote?: string | null;
    vibePrompt?: string | null;
    isLocked?: boolean;
    thinkingLevel?: PersonaThinkingLevel | null;
    voiceFx?: VoiceFxConfig | null;
    createdAt?: string | null;
    memoryUpdated?: boolean;
    memory?: PersonaMemoryState;
    summaries?: CallSummaryEntry[];
  }>(
    `/api/personas/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    }
  );
}

export interface ClonePersonaOptions {
  name?: string;
  copyMemory?: boolean;
}

export interface ClonePersonaResponse {
  persona: Persona;
  memoryCopied: boolean;
}

export async function cloneDbPersona(
  personaId: string,
  options: ClonePersonaOptions = {}
): Promise<ClonePersonaResponse> {
  return apiJson<ClonePersonaResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/clone`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(typeof options.name === 'string' && options.name.trim().length > 0
          ? { name: options.name.trim() }
          : {}),
        copyMemory: Boolean(options.copyMemory),
      }),
    }
  );
}

export async function deleteDbPersona(
  id: string,
  options?: { password?: string }
): Promise<void> {
  const hasPassword = typeof options?.password === 'string' && options.password.length > 0;
  await apiJson(`/api/personas/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    ...(hasPassword ? { body: JSON.stringify({ password: options!.password }) } : {}),
  });
}

export async function recordDbPersonaCallEnd(
  personaId: string,
  record: CallEndRecord,
  options: { keepalive?: boolean; code?: number | null; source?: 'client_api' | 'beacon' } = {}
): Promise<{ ok: boolean; persisted?: boolean; lastCallEnd?: CallEndRecord | null }> {
  return apiJson<{ ok: boolean; persisted?: boolean; lastCallEnd?: CallEndRecord | null }>(
    `/api/personas/${encodeURIComponent(personaId)}/call-end`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...record,
        ...(typeof options.code === 'number' && Number.isFinite(options.code)
          ? { code: Math.floor(options.code) }
          : {}),
        ...(options.source ? { source: options.source } : {}),
      }),
      ...(options.keepalive ? { keepalive: true } : {}),
    }
  );
}

/**
 * Lightweight same-origin cookie-authenticated beacon used on `pagehide` while a call is active
 * to tag the persona's call end as `tab_closed` before the browser terminates the tab.
 * Falls back to `fetch(..., { keepalive: true })` if `sendBeacon` is unavailable or returns false.
 */
export function sendPersonaCallEndBeacon(personaId: string, record: CallEndRecord): boolean {
  const url = `/api/personas/${encodeURIComponent(personaId)}/call-end`;
  const payload = JSON.stringify({
    ...record,
    source: 'beacon',
  });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (navigator.sendBeacon(url, blob)) {
        return true;
      }
    }
  } catch {
    // Fall through to keepalive fetch fallback
  }
  try {
    void fetch(url, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

// ---- Custom Persona Templates API ----

export async function fetchDbCustomTemplates(): Promise<{ templates: CustomPersonaTemplate[] }> {
  return apiJson<{ templates: CustomPersonaTemplate[] }>('/api/templates', {
    method: 'GET',
  });
}

export async function createDbCustomTemplate(
  template: CustomPersonaTemplateInput
): Promise<{ template: CustomPersonaTemplate }> {
  return apiJson<{ template: CustomPersonaTemplate }>('/api/templates', {
    method: 'POST',
    body: JSON.stringify(template),
  });
}

export async function updateDbCustomTemplate(
  id: string,
  patch: Partial<CustomPersonaTemplateInput>
): Promise<{ template: CustomPersonaTemplate }> {
  return apiJson<{ template: CustomPersonaTemplate }>(
    `/api/templates/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    }
  );
}

export async function deleteDbCustomTemplate(id: string): Promise<void> {
  await apiJson(`/api/templates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export interface OlderMessagesResponse {
  messages: CaptionEntry[];
  hasMore: boolean;
  totalCount: number;
}

export async function fetchOlderDbMessages(
  personaId: string,
  options: {
    beforeCreatedAt?: string | number | null;
    beforeId?: string | null;
    limit?: number;
  } = {}
): Promise<OlderMessagesResponse> {
  const params = new URLSearchParams();
  if (
    options.beforeCreatedAt !== undefined &&
    options.beforeCreatedAt !== null &&
    String(options.beforeCreatedAt).trim().length > 0
  ) {
    params.set('beforeCreatedAt', String(options.beforeCreatedAt).trim());
  }
  if (typeof options.beforeId === 'string' && options.beforeId.trim().length > 0) {
    params.set('beforeId', options.beforeId.trim());
  }
  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.set('limit', String(Math.max(1, Math.min(300, Math.floor(options.limit)))));
  }
  const qs = params.toString();
  const baseUrl = `/api/personas/${encodeURIComponent(personaId)}/messages`;
  return apiJson<OlderMessagesResponse>(qs ? `${baseUrl}?${qs}` : baseUrl, {
    method: 'GET',
  });
}

export interface SearchDbMessagesParams {
  q?: string;
  personaId?: string | null;
  role?: MessageSearchRoleFilter;
  hasImage?: boolean;
  limit?: number;
  offset?: number;
}

export async function searchDbMessages(
  options: SearchDbMessagesParams,
  requestOptions: { signal?: AbortSignal } = {}
): Promise<MessageSearchResponse> {
  const params = new URLSearchParams();
  if (typeof options.q === 'string' && options.q.trim().length > 0) {
    params.set('q', options.q.trim());
  }
  if (typeof options.personaId === 'string' && options.personaId.trim().length > 0) {
    params.set('personaId', options.personaId.trim());
  }
  if (options.role && options.role !== 'all') {
    params.set('role', options.role);
  }
  if (options.hasImage === true) {
    params.set('hasImage', 'true');
  }
  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.set('limit', String(Math.max(1, Math.min(100, Math.floor(options.limit)))));
  }
  if (typeof options.offset === 'number' && Number.isFinite(options.offset) && options.offset > 0) {
    params.set('offset', String(Math.floor(options.offset)));
  }
  const qs = params.toString();
  return apiJson<MessageSearchResponse>(qs ? `/api/search/messages?${qs}` : '/api/search/messages', {
    method: 'GET',
    ...(requestOptions.signal ? { signal: requestOptions.signal } : {}),
  });
}

export interface SearchDbSemanticParams {
  q: string;
  personaId?: string | null;
  role?: MessageSearchRoleFilter;
  hasImage?: boolean;
  limit?: number;
}

export async function fetchSemanticSearchStatus(
  options: { personaId?: string | null; signal?: AbortSignal } = {}
): Promise<SemanticSearchStatusResponse> {
  const params = new URLSearchParams();
  if (typeof options.personaId === 'string' && options.personaId.trim().length > 0) {
    params.set('personaId', options.personaId.trim());
  }
  const qs = params.toString();
  return apiJson<SemanticSearchStatusResponse>(
    qs ? `/api/search/semantic/status?${qs}` : '/api/search/semantic/status',
    {
      method: 'GET',
      ...(options.signal ? { signal: options.signal } : {}),
    }
  );
}

export async function startSemanticIndexing(
  options: { personaId?: string | null } = {}
): Promise<SemanticIndexStartResponse> {
  return apiJson<SemanticIndexStartResponse>('/api/search/semantic/index', {
    method: 'POST',
    body: JSON.stringify(
      typeof options.personaId === 'string' && options.personaId.trim().length > 0
        ? { personaId: options.personaId.trim() }
        : {}
    ),
  });
}

export async function searchDbMessagesSemantic(
  options: SearchDbSemanticParams,
  requestOptions: { signal?: AbortSignal } = {}
): Promise<SemanticSearchResponse> {
  const params = new URLSearchParams();
  params.set('q', options.q.trim());
  if (typeof options.personaId === 'string' && options.personaId.trim().length > 0) {
    params.set('personaId', options.personaId.trim());
  }
  if (options.role && options.role !== 'all') {
    params.set('role', options.role);
  }
  if (options.hasImage === true) {
    params.set('hasImage', 'true');
  }
  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.set('limit', String(Math.max(1, Math.min(50, Math.floor(options.limit)))));
  }
  return apiJson<SemanticSearchResponse>(`/api/search/semantic?${params.toString()}`, {
    method: 'GET',
    ...(requestOptions.signal ? { signal: requestOptions.signal } : {}),
  });
}

export async function fetchDbMessagesAround(
  personaId: string,
  messageId: string,
  options: {
    before?: number;
    after?: number;
    signal?: AbortSignal;
  } = {}
): Promise<MessagesAroundResponse> {
  const params = new URLSearchParams();
  if (typeof options.before === 'number' && Number.isFinite(options.before)) {
    params.set('before', String(Math.max(0, Math.min(100, Math.floor(options.before)))));
  }
  if (typeof options.after === 'number' && Number.isFinite(options.after)) {
    params.set('after', String(Math.max(0, Math.min(100, Math.floor(options.after)))));
  }
  const qs = params.toString();
  const baseUrl = `/api/personas/${encodeURIComponent(personaId)}/messages/around/${encodeURIComponent(messageId)}`;
  return apiJson<MessagesAroundResponse>(qs ? `${baseUrl}?${qs}` : baseUrl, {
    method: 'GET',
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export async function fetchDbMessageDateAnchor(
  personaId: string,
  options: (
    | { edge: 'oldest'; date?: never; timeZone?: never }
    | { date: string; timeZone?: string; edge?: never }
  ) & { signal?: AbortSignal }
): Promise<MessageDateAnchorResponse> {
  const params = new URLSearchParams();
  if ('edge' in options && options.edge === 'oldest') {
    params.set('edge', 'oldest');
  } else if ('date' in options && options.date) {
    params.set('date', options.date.trim());
    if (options.timeZone?.trim()) {
      params.set('tz', options.timeZone.trim());
    }
  }
  return apiJson<MessageDateAnchorResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/messages/date-anchor?${params.toString()}`,
    {
      method: 'GET',
      ...(options.signal ? { signal: options.signal } : {}),
    }
  );
}

// ---- Discord-Style Pinned Messages API ----

export async function fetchDbPinnedMessages(
  personaId: string,
  options: { signal?: AbortSignal } = {}
): Promise<PinnedMessagesResponse> {
  return apiJson<PinnedMessagesResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/pins`,
    {
      method: 'GET',
      ...(options.signal ? { signal: options.signal } : {}),
    }
  );
}

export async function pinDbMessage(
  personaId: string,
  messageId: string
): Promise<{ pin: PinnedMessageEntry }> {
  return apiJson<{ pin: PinnedMessageEntry }>(
    `/api/personas/${encodeURIComponent(personaId)}/pins/${encodeURIComponent(messageId)}`,
    { method: 'POST' }
  );
}

export async function unpinDbMessage(
  personaId: string,
  messageId: string
): Promise<{ ok: boolean; messageId: string }> {
  return apiJson<{ ok: boolean; messageId: string }>(
    `/api/personas/${encodeURIComponent(personaId)}/pins/${encodeURIComponent(messageId)}`,
    { method: 'DELETE' }
  );
}

// ---- Per-Persona Full-History Markdown Export ----

export async function exportDbPersonaMarkdown(
  personaId: string,
  options: {
    personaName?: string;
    timeZone?: string;
    includeGlobal?: boolean;
  } = {}
): Promise<{ markdown: string; filename: string }> {
  const params = new URLSearchParams();
  if (options.timeZone?.trim()) {
    params.set('tz', options.timeZone.trim());
  }
  if (options.includeGlobal === true) {
    params.set('includeGlobal', 'true');
  }
  const qs = params.toString();
  const baseUrl = `/api/personas/${encodeURIComponent(personaId)}/export/markdown`;
  const res = await fetch(qs ? `${baseUrl}?${qs}` : baseUrl, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const errMsg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Markdown export failed (${res.status})`;
    throw new Error(errMsg);
  }
  const markdown = await res.text();
  const filename =
    parseFilenameFromContentDisposition(res.headers.get('content-disposition')) ??
    sanitizeMarkdownExportFilename(
      options.personaName ?? 'persona',
      new Date(),
      options.timeZone
    );
  return { markdown, filename };
}

export async function saveDbMessage(personaId: string, entry: CaptionEntry): Promise<void> {
  const imageDataUrl = entry.imageFullUrl ?? entry.imageThumbnail ?? null;
  const hasImage = Boolean(imageDataUrl);
  await apiJson(`/api/personas/${encodeURIComponent(personaId)}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      id: entry.id,
      role: entry.speaker,
      text: entry.text,
      imageDataUrl,
      inputMode: entry.inputMode ?? null,
      hasImage,
      attachmentCount: hasImage ? 1 : 0,
      createdAt: entry.createdAt ?? new Date(entry.timestamp).toISOString(),
      timestamp: entry.timestamp,
      kind: entry.kind ?? (entry.speaker === 'system' ? 'divider' : 'message'),
      interrupted: Boolean(entry.interrupted),
      grounded: Boolean(entry.grounded),
      transcriptId: entry.transcriptId,
      ...(entry.linkPreview ? { linkPreview: entry.linkPreview } : {}),
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.fallback ? { fallback: entry.fallback } : {}),
      ...(entry.cameoSpeaker ? { cameoSpeaker: entry.cameoSpeaker } : {}),
      ...(entry.recalledMoment ? { recalledMoment: entry.recalledMoment } : {}),
      ...(entry.speaker === 'model' && entry.turnMetrics
        ? { turnMetrics: entry.turnMetrics }
        : {}),
    }),
  });
}

export type LinkPreviewApiResponse =
  | { ok: true; preview: LinkPreviewData }
  | { ok: false; error: string };

export async function fetchLinkPreview(
  url: string,
  options: { signal?: AbortSignal } = {}
): Promise<LinkPreviewApiResponse> {
  try {
    const res = await fetch('/api/links/preview', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      preview?: LinkPreviewData;
      error?: string;
    };
    if (res.ok && data.ok === true && data.preview) {
      return { ok: true, preview: data.preview };
    }
    return {
      ok: false,
      error:
        typeof data.error === 'string' && data.error.trim()
          ? data.error
          : `Link preview unavailable (${res.status})`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Link preview request failed.',
    };
  }
}

export interface TextChatRequest {
  text?: string;
  /** Compressed JPEG data URL from `imageBlobToVisionFrame` (max 768px edge). */
  imageDataUrl?: string | null;
  userMessageId?: string;
  /** Optional existing user-owned persona ID joining this room's DM as a cameo guest. */
  cameoPersonaId?: string;
  /** True on Turn 2+ of a multi-mention send so the server reuses Turn 1's saved user row & linkPreview. */
  reuseExistingUserMessage?: boolean;
  /** Optional read-only recalled past moment block prepended strictly to this turn's LLM input. */
  recallContext?: string | null;
  /** Optional lean badge metadata (`<= 120` char preview) persisted in `meta_json.recalledMoment`. */
  recalledMoment?: CaptionRecalledMoment | null;
  timeZone?: string;
  model?: string;
  customApiKey?: string;
  /** Local-only fallback metadata when Postgres persistence is disabled. */
  personaName?: string;
  roomPersonaName?: string;
  systemInstruction?: string;
  existingLinkPreview?: CaptionLinkPreview | null;
  cameoPersona?: {
    id: string;
    name: string;
    color: string;
    systemInstruction: string;
    memoryContext?: {
      memoryEnabled: boolean;
      useGlobalMemory: boolean;
      injectRecaps: boolean;
      globalMemory: string;
      aboutYouProfile?: AboutYouProfile;
      personaMemory: string;
      recentSummaries?: Array<{ summary: string; createdAt?: string | null }>;
    };
  };
  history?: Array<{
    id?: string;
    role: 'user' | 'model';
    text: string;
    hasImage?: boolean;
    cameoSpeaker?: CaptionCameoSpeaker | null;
  }>;
  lastMessageAt?: number | string | null;
  /** Local-only mode: read-only cross-room continuity blocks (ignored by the server in DB mode). */
  continuityBlocks?: string[];
  memoryContext?: {
    memoryEnabled: boolean;
    useGlobalMemory: boolean;
    injectRecaps: boolean;
    todayArcEnabled?: boolean;
    todayArc?: PersonaTodayArcState | null;
    globalMemory: string;
    aboutYouProfile?: AboutYouProfile;
    personaMemory: string;
    recentSummaries?: Array<{ summary: string; createdAt?: string | null; startedAt?: string | null }>;
  };
}

export interface TextChatResponse {
  userMessage: CaptionEntry;
  modelMessage: CaptionEntry;
  model: string;
  fallback?: 'ollama' | null;
  imageOmittedByFallback?: boolean;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  lastMessageAt: string;
}

export async function sendPersonaTextChat(
  personaId: string,
  payload: TextChatRequest
): Promise<TextChatResponse> {
  return apiJson<TextChatResponse>(`/api/personas/${encodeURIComponent(personaId)}/chat`, {
    method: 'POST',
    body: JSON.stringify({
      ...(payload.text !== undefined ? { text: payload.text } : {}),
      ...(payload.imageDataUrl ? { imageDataUrl: payload.imageDataUrl } : {}),
      ...(payload.userMessageId ? { userMessageId: payload.userMessageId } : {}),
      ...(payload.cameoPersonaId ? { cameoPersonaId: payload.cameoPersonaId } : {}),
      ...(payload.reuseExistingUserMessage ? { reuseExistingUserMessage: true } : {}),
      ...(payload.recallContext ? { recallContext: payload.recallContext } : {}),
      ...(payload.recalledMoment ? { recalledMoment: payload.recalledMoment } : {}),
      ...(payload.timeZone ? { timeZone: payload.timeZone } : {}),
      ...(payload.model ? { model: payload.model } : {}),
      ...(payload.customApiKey?.trim() ? { customApiKey: payload.customApiKey.trim() } : {}),
      ...(payload.personaName !== undefined ? { personaName: payload.personaName } : {}),
      ...(payload.roomPersonaName !== undefined ? { roomPersonaName: payload.roomPersonaName } : {}),
      ...(payload.systemInstruction !== undefined
        ? { systemInstruction: payload.systemInstruction }
        : {}),
      ...(payload.existingLinkPreview !== undefined
        ? { existingLinkPreview: payload.existingLinkPreview }
        : {}),
      ...(payload.cameoPersona !== undefined ? { cameoPersona: payload.cameoPersona } : {}),
      ...(payload.history !== undefined ? { history: payload.history } : {}),
      ...(payload.lastMessageAt !== undefined ? { lastMessageAt: payload.lastMessageAt } : {}),
      ...(payload.memoryContext !== undefined ? { memoryContext: payload.memoryContext } : {}),
      ...(payload.continuityBlocks?.length ? { continuityBlocks: payload.continuityBlocks } : {}),
    }),
  });
}

export async function fetchCameoContinuity(
  personaId: string,
  options: { timeZone?: string; timeoutMs?: number } = {}
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 1500);
  try {
    const tz = options.timeZone ? `?tz=${encodeURIComponent(options.timeZone)}` : '';
    const data = await apiJson<{ block?: unknown }>(
      `/api/personas/${encodeURIComponent(personaId)}/cameo-continuity${tz}`,
      { method: 'GET', signal: controller.signal }
    );
    return typeof data.block === 'string' ? data.block.trim().slice(0, MAX_OUTBOUND_CAMEO_CHARS) : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function deleteDbMessage(personaId: string, messageId: string): Promise<void> {
  await apiJson(
    `/api/personas/${encodeURIComponent(personaId)}/messages/${encodeURIComponent(messageId)}`,
    { method: 'DELETE' }
  );
}

export async function clearDbMessages(
  personaId: string,
  options?: { password?: string }
): Promise<void> {
  const hasPassword = typeof options?.password === 'string' && options.password.length > 0;
  await apiJson(`/api/personas/${encodeURIComponent(personaId)}/messages`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    ...(hasPassword ? { body: JSON.stringify({ password: options!.password }) } : {}),
  });
}

export type PersonaResetScope = 'chat' | 'full';

export interface ResetPersonaResponse {
  ok: boolean;
  scope: PersonaResetScope;
  memory?: PersonaMemoryState;
  summaries?: CallSummaryEntry[];
  todayArc?: PersonaTodayArcState;
}

export async function resetDbPersona(
  personaId: string,
  scope: PersonaResetScope,
  options?: { password?: string }
): Promise<ResetPersonaResponse> {
  const hasPassword = typeof options?.password === 'string' && options.password.length > 0;
  return apiJson<ResetPersonaResponse>(`/api/personas/${encodeURIComponent(personaId)}/reset`, {
    method: 'POST',
    body: JSON.stringify({
      scope,
      ...(hasPassword ? { password: options!.password } : {}),
    }),
  });
}

export async function fetchDbSettings(): Promise<SyncedSettingsResponse> {
  return apiJson<SyncedSettingsResponse>('/api/settings', { method: 'GET' });
}

export async function saveDbSettings(payload: {
  settings?: Partial<SyncedUserSettings>;
  customApiKey?: string;
  clearCustomApiKey?: boolean;
}): Promise<SyncedSettingsResponse> {
  return apiJson<SyncedSettingsResponse>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function exportDbBackupJson(options: {
  scope: 'all' | 'single';
  personaId?: string;
  personaName?: string;
}): Promise<{ blob: Blob; filename: string }> {
  const params = new URLSearchParams();
  params.set('scope', options.scope === 'single' ? 'single' : 'all');
  if (options.scope === 'single' && options.personaId?.trim()) {
    params.set('personaId', options.personaId.trim());
  }
  const res = await fetch(`/api/backup/export?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const errMsg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Backup export failed (${res.status})`;
    throw new Error(errMsg);
  }
  const blob = await res.blob();
  const filename =
    parseFilenameFromContentDisposition(res.headers.get('content-disposition')) ??
    buildBackupFilename(options.scope === 'single' ? 'single' : 'full', options.personaName);
  return { blob, filename };
}

export type BulkImportPersonaPayload = Persona & Partial<ExportedPersonaExtras>;

export async function bulkImportToDb(payload: {
  personas: BulkImportPersonaPayload[];
  activePersonaId?: string;
  settings?: Partial<SyncedUserSettings>;
  globalMemory?: GlobalMemoryState;
}): Promise<{
  ok: boolean;
  importedPersonas: number;
  importedMessages: number;
  importedMemories?: number;
  importedSummaries?: number;
  importedTodayArcs?: number;
  importedPins?: number;
  importedGlobalMemory?: boolean;
  skippedLockedPersonas?: string[];
  createdAtById?: Record<string, string>;
}> {
  return apiJson<{
    ok: boolean;
    importedPersonas: number;
    importedMessages: number;
    importedMemories?: number;
    importedSummaries?: number;
    importedTodayArcs?: number;
    importedPins?: number;
    importedGlobalMemory?: boolean;
    skippedLockedPersonas?: string[];
    createdAtById?: Record<string, string>;
  }>(
    '/api/import',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function startDbUsageSession(
  payload: UsageSessionStartPayload
): Promise<{ id: string }> {
  return apiJson<{ id: string }>('/api/usage/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function endDbUsageSession(
  sessionId: string,
  durationSeconds: number,
  counters?: UsageSessionTelemetryCounters,
  options: { keepalive?: boolean; endedAtMs?: number } = {}
): Promise<void> {
  await apiJson(`/api/usage/${encodeURIComponent(sessionId)}/end`, {
    method: 'POST',
    body: JSON.stringify({
      durationSeconds,
      ...(typeof options.endedAtMs === 'number' && Number.isFinite(options.endedAtMs)
        ? { endedAtMs: Math.round(options.endedAtMs) }
        : {}),
      ...(counters ?? {}),
    }),
    ...(options.keepalive ? { keepalive: true } : {}),
  });
}

/**
 * Lightweight periodic heartbeat (~20s) for an active call. The server computes elapsed
 * seconds from `started_at`, and updates monotonic telemetry counters so Talk Time & turn
 * counts stay accurate even if the tab dies mid-call.
 */
export async function heartbeatDbUsageSession(
  sessionId: string,
  counters?: UsageSessionTelemetryCounters,
  options: { keepalive?: boolean } = {}
): Promise<void> {
  await apiJson(`/api/usage/${encodeURIComponent(sessionId)}/heartbeat`, {
    method: 'POST',
    body: JSON.stringify(counters ?? {}),
    ...(options.keepalive ? { keepalive: true } : {}),
  });
}

// ---- Stats & Admin API ----

export async function fetchDbStats(
  options: {
    range?: StatsTimeframe;
    timeZone?: string;
    personaId?: string;
    signal?: AbortSignal;
  } = {}
): Promise<UserStatsResponse> {
  const params = new URLSearchParams();
  if (options.range) {
    params.set('range', options.range);
  }
  if (options.timeZone?.trim()) {
    params.set('tz', options.timeZone.trim());
  }
  if (options.personaId?.trim()) {
    params.set('personaId', options.personaId.trim());
  }
  const qs = params.toString();
  return apiJson<UserStatsResponse>(qs ? `/api/stats?${qs}` : '/api/stats', {
    method: 'GET',
    signal: options.signal,
  });
}

export async function fetchAdminOverview(
  options: { timeZone?: string } = {}
): Promise<AdminOverviewResponse> {
  const params = new URLSearchParams();
  if (options.timeZone?.trim()) {
    params.set('tz', options.timeZone.trim());
  }
  const qs = params.toString();
  return apiJson<AdminOverviewResponse>(
    qs ? `/api/admin/overview?${qs}` : '/api/admin/overview',
    { method: 'GET' }
  );
}

export async function updateAdminConfig(
  allowPublicRegistration: boolean
): Promise<{ ok: boolean; allowPublicRegistration: boolean }> {
  return apiJson<{ ok: boolean; allowPublicRegistration: boolean }>('/api/admin/config', {
    method: 'PUT',
    body: JSON.stringify({ allowPublicRegistration }),
  });
}

export async function createAdminInvite(payload: {
  label?: string;
  maxUses?: number;
  expiresInDays?: number | null;
}): Promise<{ invite: AdminInviteCode }> {
  return apiJson<{ invite: AdminInviteCode }>('/api/admin/invites', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function revokeAdminInvite(
  code: string
): Promise<{ ok: boolean; code: string; revoked: boolean }> {
  return apiJson<{ ok: boolean; code: string; revoked: boolean }>(
    `/api/admin/invites/${encodeURIComponent(code)}`,
    { method: 'DELETE' }
  );
}

// ---- Living 3-Layer Memory API ----

export async function fetchDbGlobalMemory(): Promise<GlobalMemoryState> {
  return apiJson<GlobalMemoryState>('/api/memory/global', { method: 'GET' });
}

export async function saveDbGlobalMemory(
  payload: string | { content?: string; profile?: AboutYouProfile }
): Promise<GlobalMemoryState> {
  const body = typeof payload === 'string' ? { content: payload } : payload;
  return apiJson<GlobalMemoryState>('/api/memory/global', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function fetchDbPersonaMemory(personaId: string): Promise<PersonaMemoryBundle> {
  return apiJson<PersonaMemoryBundle>(`/api/personas/${encodeURIComponent(personaId)}/memory`, {
    method: 'GET',
  });
}

export async function saveDbPersonaMemory(
  personaId: string,
  patch: Partial<{
    content: string;
    items: MemoryItem[];
    memoryEnabled: boolean;
    autoUpdate: boolean;
    useGlobalMemory: boolean;
    injectRecaps: boolean;
  }>
): Promise<{ memory: PersonaMemoryState }> {
  return apiJson<{ memory: PersonaMemoryState }>(
    `/api/personas/${encodeURIComponent(personaId)}/memory`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    }
  );
}

export async function deleteDbCallSummary(personaId: string, summaryId: string): Promise<void> {
  await apiJson(
    `/api/personas/${encodeURIComponent(personaId)}/summaries/${encodeURIComponent(summaryId)}`,
    { method: 'DELETE' }
  );
}

export interface TodayArcCheckpointRequest {
  personaName: string;
  trigger: TodayArcCheckpointTrigger;
  isMidCall?: boolean;
  callStartedAt?: string | null;
  timeZone?: string;
  customApiKey?: string;
  /** Local-only fallback fields (ignored by server in DB mode). */
  memoryEnabled?: boolean;
  todayArcEnabled?: boolean;
  existingTodayArc?: PersonaTodayArcState;
  transcript?: TodayArcMessageRow[];
}

export interface TodayArcCheckpointResponse {
  skipped: boolean;
  reason?: string;
  unsummarizedCount?: number;
  todayArc?: PersonaTodayArcState;
  newBeat?: TodayArcBeat;
  resetWakingDay?: boolean;
  model?: string;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export async function checkpointPersonaTodayArc(
  personaId: string,
  payload: TodayArcCheckpointRequest
): Promise<TodayArcCheckpointResponse> {
  return apiJson<TodayArcCheckpointResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/today-arc/checkpoint`,
    {
      method: 'POST',
      body: JSON.stringify({
        personaName: payload.personaName,
        trigger: payload.trigger,
        ...(payload.isMidCall !== undefined ? { isMidCall: payload.isMidCall } : {}),
        ...(payload.callStartedAt ? { callStartedAt: payload.callStartedAt } : {}),
        ...(payload.timeZone ? { timeZone: payload.timeZone } : {}),
        ...(payload.customApiKey?.trim() ? { customApiKey: payload.customApiKey.trim() } : {}),
        ...(payload.memoryEnabled !== undefined ? { memoryEnabled: payload.memoryEnabled } : {}),
        ...(payload.todayArcEnabled !== undefined
          ? { todayArcEnabled: payload.todayArcEnabled }
          : {}),
        ...(payload.existingTodayArc !== undefined
          ? { existingTodayArc: payload.existingTodayArc }
          : {}),
        ...(payload.transcript !== undefined ? { transcript: payload.transcript } : {}),
      }),
    }
  );
}

export async function deleteDbTodayArcBeat(
  personaId: string,
  beatId: string
): Promise<{ ok: boolean; todayArc: PersonaTodayArcState }> {
  return apiJson<{ ok: boolean; todayArc: PersonaTodayArcState }>(
    `/api/personas/${encodeURIComponent(personaId)}/today-arc/beats/${encodeURIComponent(beatId)}`,
    { method: 'DELETE' }
  );
}

export async function clearDbTodayArc(
  personaId: string
): Promise<{ ok: boolean; todayArc: PersonaTodayArcState }> {
  return apiJson<{ ok: boolean; todayArc: PersonaTodayArcState }>(
    `/api/personas/${encodeURIComponent(personaId)}/today-arc`,
    { method: 'DELETE' }
  );
}

export interface PersonaMemoryHistoryResponse {
  snapshots: PersonaMemorySnapshot[];
}

export interface RestorePersonaMemoryResponse {
  ok: boolean;
  restoredFromSnapshotId: string;
  backupSnapshotId: string | null;
  memory: PersonaMemoryState;
  snapshots: PersonaMemorySnapshot[];
}

export async function fetchDbPersonaMemoryHistory(
  personaId: string
): Promise<PersonaMemoryHistoryResponse> {
  return apiJson<PersonaMemoryHistoryResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/memory/history`,
    { method: 'GET' }
  );
}

export async function restoreDbPersonaMemorySnapshot(
  personaId: string,
  snapshotId: string
): Promise<RestorePersonaMemoryResponse> {
  return apiJson<RestorePersonaMemoryResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/memory/history/${encodeURIComponent(snapshotId)}/restore`,
    { method: 'POST' }
  );
}

export interface ConsolidateMemoryRequest {
  personaName: string;
  transcript: MemoryTranscriptLine[];
  mode: PersonaMode;
  durationSeconds?: number;
  totalTurnCount?: number;
  startMessageId?: string | null;
  startedAt?: string | null;
  endReason?: CallEndReason | null;
  endDetail?: string | null;
  customApiKey?: string;
  existingGlobalMemory?: string;
  existingPersonaMemory?: string;
  existingPersonaItems?: MemoryItem[];
  memoryEnabled?: boolean;
  autoUpdate?: boolean;
  useGlobalMemory?: boolean;
  injectRecaps?: boolean;
  /** When true (mid-call checkpoint), updates persona/global memory without adding a duplicate call recap. */
  skipCallSummary?: boolean;
  /** Optional trigger classification for exact token logging (`memory_auto` / `memory_checkpoint` / `memory_manual`). */
  trigger?: 'auto' | 'checkpoint' | 'manual';
}

export interface ConsolidateMemoryResponse {
  memory: PersonaMemoryState;
  globalMemory: GlobalMemoryState;
  globalMemoryUpdated: boolean;
  compactedItemIds?: string[];
  callSummary: CallSummaryEntry | null;
  model: string;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export async function consolidatePersonaMemory(
  personaId: string,
  payload: ConsolidateMemoryRequest
): Promise<ConsolidateMemoryResponse> {
  // Strictly send text-only speaker/text pairs so no imageDataUrl ever bloats TPM
  const textOnlyTranscript = payload.transcript
    .filter((line) => line.text.trim().length > 0)
    .slice(-60)
    .map((line) => ({
      speaker: line.speaker,
      text: line.text.trim(),
    }));

  return apiJson<ConsolidateMemoryResponse>(
    `/api/personas/${encodeURIComponent(personaId)}/memory/consolidate`,
    {
      method: 'POST',
      body: JSON.stringify({
        personaName: payload.personaName,
        transcript: textOnlyTranscript,
        mode: payload.mode,
        durationSeconds: payload.durationSeconds ?? 0,
        ...(typeof payload.totalTurnCount === 'number' && payload.totalTurnCount > 0
          ? { totalTurnCount: Math.floor(payload.totalTurnCount) }
          : {}),
        ...(payload.startMessageId?.trim() ? { startMessageId: payload.startMessageId.trim() } : {}),
        ...(payload.startedAt?.trim() ? { startedAt: payload.startedAt.trim() } : {}),
        ...(payload.endReason ? { endReason: payload.endReason } : {}),
        ...(payload.endDetail?.trim() ? { endDetail: payload.endDetail.trim() } : {}),
        ...(payload.customApiKey?.trim() ? { customApiKey: payload.customApiKey.trim() } : {}),
        ...(payload.existingGlobalMemory !== undefined
          ? { existingGlobalMemory: payload.existingGlobalMemory }
          : {}),
        ...(payload.existingPersonaMemory !== undefined
          ? { existingPersonaMemory: payload.existingPersonaMemory }
          : {}),
        ...(payload.existingPersonaItems !== undefined
          ? { existingPersonaItems: payload.existingPersonaItems }
          : {}),
        ...(payload.memoryEnabled !== undefined ? { memoryEnabled: payload.memoryEnabled } : {}),
        ...(payload.autoUpdate !== undefined ? { autoUpdate: payload.autoUpdate } : {}),
        ...(payload.useGlobalMemory !== undefined
          ? { useGlobalMemory: payload.useGlobalMemory }
          : {}),
        ...(payload.injectRecaps !== undefined ? { injectRecaps: payload.injectRecaps } : {}),
        ...(payload.skipCallSummary === true ? { skipCallSummary: true } : {}),
        ...(payload.trigger ? { trigger: payload.trigger } : {}),
      }),
    }
  );
}

export function getLocalImportAckKey(userId: string): string {
  return `vesper_local_import_ack_v1_${userId}`;
}

export function hasAcknowledgedLocalImport(
  userId: string,
  storage?: StorageLike | null
): boolean {
  const target =
    storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null;
  if (!target) return false;
  try {
    return target.getItem(getLocalImportAckKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function markLocalImportAcknowledged(
  userId: string,
  storage?: StorageLike | null
): void {
  const target =
    storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null;
  if (!target) return;
  try {
    target.setItem(getLocalImportAckKey(userId), '1');
  } catch {
    // Ignore storage errors
  }
}

/**
 * Detects whether legacy localStorage contains meaningful saved personas or chat messages
 * worth offering in the 1-click "Import existing local personas & chats" banner.
 */
export function detectLegacyLocalData(storage?: StorageLike | null): LegacyLocalDataSummary {
  const target =
    storage !== undefined ? storage : typeof window !== 'undefined' ? window.localStorage : null;
  if (!target) {
    return { hasData: false, personaCount: 0, messageCount: 0, personas: [], activePersonaId: '' };
  }

  try {
    const raw = target.getItem(PERSONAS_STORAGE_KEY);
    if (!raw) {
      return { hasData: false, personaCount: 0, messageCount: 0, personas: [], activePersonaId: '' };
    }
  } catch {
    return { hasData: false, personaCount: 0, messageCount: 0, personas: [], activePersonaId: '' };
  }

  const localState = loadPersonaStore(target);
  const starters = createStarterPersonas();
  const starterMap = new Map(starters.map((p) => [p.id, p]));

  let messageCount = 0;
  let hasCustomPersonaOrEdit = localState.personas.length !== starters.length;

  for (const persona of localState.personas) {
    messageCount += extractSpokenCaptions(persona.captions, 300).length;
    const starter = starterMap.get(persona.id);
    if (
      !starter ||
      starter.name !== persona.name ||
      starter.voiceName !== persona.voiceName ||
      starter.mode !== persona.mode ||
      starter.avatarColor !== persona.avatarColor ||
      Boolean(persona.avatarIcon) ||
      Boolean(persona.avatarImageUrl) ||
      starter.systemInstruction !== persona.systemInstruction
    ) {
      hasCustomPersonaOrEdit = true;
    }
  }

  const hasData = messageCount > 0 || hasCustomPersonaOrEdit;
  return {
    hasData,
    personaCount: localState.personas.length,
    messageCount,
    personas: localState.personas,
    activePersonaId: localState.activePersonaId,
  };
}
