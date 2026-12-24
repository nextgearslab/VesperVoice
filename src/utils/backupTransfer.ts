import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt.ts';
import { AVATAR_COLOR_OPTIONS, isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import { countNonDividerCaptions, formatMessageCount } from './captions.ts';
import type { CaptionEntry, CaptionInputMode } from './captions.ts';
import { sanitizeCameoSpeaker } from './cameoMentions.ts';
import { sanitizeCallEndRecord } from './callEndReason.ts';
import type { CallEndRecord } from './callEndReason.ts';
import { sanitizeCaptionLinkPreview } from './linkPreview.ts';
import {
  createDefaultPersonaMemory,
  createEmptyAboutYouProfile,
  hasAboutYouProfileContent,
  MAX_GLOBAL_MEMORY_CHARS,
  MAX_PERSONA_MEMORY_CHARS,
  normalizeCallSummaryEntry,
  resolveMemoryItems,
  sanitizeAboutYouProfile,
  sanitizeMemoryText,
  serializeMemoryItemsToContent,
} from './memoryHelpers.ts';
import type {
  CallSummaryEntry,
  GlobalMemoryState,
  MemoryItem,
  PersonaMemoryState,
} from './memoryHelpers.ts';
import type { LocalMemoryStoreState, LocalPersonaMemoryBundle } from './memoryStorage.ts';
import { sanitizeRecalledMoment } from './momentRecall.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from './personaAvatar.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import {
  normalizePersonaGroupName,
  normalizePersonaMode,
  normalizePersonaSidebarNote,
  normalizePersonaVibePrompt,
  toNullablePersonaThinkingLevel,
} from './personaStorage.ts';
import type {
  Persona,
  PersonaMode,
  PersonaStoreState,
  PersonaThinkingLevel,
} from './personaStorage.ts';
import {
  dedupeAndSortPinnedMessages,
  sanitizePinnedMessageEntry,
} from './pinnedMessages.ts';
import type { PinnedMessageEntry, PinnedMessagesByPersona } from './pinnedMessages.ts';
import {
  createEmptyTodayArcState,
  sanitizeTodayArcState,
} from './todayArc.ts';
import type { PersonaTodayArcState } from './todayArc.ts';
import { sanitizeTurnMetrics } from './turnMetrics.ts';
import { toNullableVoiceFx } from './voiceFx.ts';
import type { VoiceFxConfig } from './voiceFx.ts';

export const BACKUP_FORMAT_ID = 'vesper-voice-backup';
export const BACKUP_SCHEMA_VERSION = 2;
export const MEMORY_EXPORT_FORMAT_ID = 'vesper-memory-export';
export const MEMORY_EXPORT_SCHEMA_VERSION = 1;
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB safety limit
export const DEFAULT_EXPORT_IMAGE_BYTE_BUDGET = 8 * 1024 * 1024; // 8 MB inline image budget
export const MAX_SINGLE_EXPORT_IMAGE_CHARS = 250_000;
const MAX_STORED_SUMMARIES_PER_PERSONA = 200;

export interface ExportedPersonaMemory {
  content: string;
  items: MemoryItem[];
  memoryEnabled: boolean;
  autoUpdate: boolean;
  useGlobalMemory: boolean;
  injectRecaps: boolean;
  updatedAt: string | null;
}

export interface ExportedPersonaExtras {
  memory?: ExportedPersonaMemory;
  callSummaries?: CallSummaryEntry[];
  todayArc?: PersonaTodayArcState;
  pinnedMessages?: PinnedMessageEntry[];
}

export interface ExportedPersona {
  id: string;
  name: string;
  avatarColor: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  groupName?: string | null;
  sidebarNote?: string | null;
  vibePrompt?: string | null;
  isLocked?: boolean;
  voiceName: GeminiLiveVoiceName;
  mode?: PersonaMode;
  thinkingLevel?: PersonaThinkingLevel | null;
  voiceFx?: VoiceFxConfig | null;
  lastCallEnd?: CallEndRecord | null;
  pinned?: boolean;
  createdAt?: string | null;
  sortOrder?: number;
  systemInstruction: string;
  captions: CaptionEntry[];
  memory?: ExportedPersonaMemory;
  callSummaries?: CallSummaryEntry[];
  todayArc?: PersonaTodayArcState;
  pinnedMessages?: PinnedMessageEntry[];
}

export interface FullBackupPayload {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_SCHEMA_VERSION;
  kind: 'full';
  exportedAt: string;
  activePersonaId: string;
  personas: ExportedPersona[];
  globalMemory?: GlobalMemoryState;
  omittedImageCount?: number;
}

export interface SingleChatBackupPayload {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_SCHEMA_VERSION;
  kind: 'single';
  exportedAt: string;
  persona: ExportedPersona;
  omittedImageCount?: number;
}

export type BackupPayload = FullBackupPayload | SingleChatBackupPayload;

export interface MemoryExportPayload {
  format: typeof MEMORY_EXPORT_FORMAT_ID;
  version: typeof MEMORY_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  persona: {
    id: string;
    name: string;
    voiceName: GeminiLiveVoiceName;
    mode: PersonaMode;
  };
  personaMemory: ExportedPersonaMemory;
  todayArc: PersonaTodayArcState;
  callSummaries: CallSummaryEntry[];
  globalMemory?: GlobalMemoryState;
}

export interface BuildPersonaBackupExtras {
  memory?: PersonaMemoryState | ExportedPersonaMemory | null;
  callSummaries?: readonly CallSummaryEntry[] | null;
  todayArc?: PersonaTodayArcState | null;
  pinnedMessages?: readonly PinnedMessageEntry[] | null;
}

export interface BuildFullBackupOptions {
  memoryByPersona?: Record<
    string,
    | {
        memory?: PersonaMemoryState | ExportedPersonaMemory | null;
        summaries?: readonly CallSummaryEntry[] | null;
        callSummaries?: readonly CallSummaryEntry[] | null;
        todayArc?: PersonaTodayArcState | null;
      }
    | undefined
  >;
  globalMemory?: GlobalMemoryState | null;
  pinsByPersona?: Record<string, readonly PinnedMessageEntry[] | undefined>;
  imageByteBudget?: number;
}

export interface BuildSingleBackupOptions extends BuildPersonaBackupExtras {
  imageByteBudget?: number;
}

export interface ImportedLayersSummary {
  memoryCount: number;
  summaryCount: number;
  todayArcCount: number;
  pinCount: number;
  hasGlobalMemory: boolean;
}

export interface ParsedBackupSuccess {
  ok: true;
  kind: 'full' | 'single';
  version: number;
  personas: Persona[];
  preferredActiveId?: string;
  globalMemory?: GlobalMemoryState;
  extrasByPersona: Record<string, ExportedPersonaExtras>;
}

export interface ParsedBackupFailure {
  ok: false;
  error: string;
}

export type ParsedBackupResult = ParsedBackupSuccess | ParsedBackupFailure;

export interface MergeImportResult {
  nextState: PersonaStoreState;
  kind: 'full' | 'single';
  addedCount: number;
  updatedCount: number;
  importedPersonaIds: string[];
  importedPersonaNames: string[];
  totalSpokenMessages: number;
  globalMemory?: GlobalMemoryState;
  extrasByPersona: Record<string, ExportedPersonaExtras>;
  importedLayers: ImportedLayersSummary;
}

interface ImageBudgetTracker {
  remainingBytes: number;
  omittedCount: number;
}

function measureUtf8Bytes(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  return value.length * 2;
}

function toIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function sanitizeExportedPersonaMemory(
  raw: unknown
): ExportedPersonaMemory | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const updatedAt = toIsoOrNull(obj.updatedAt);
  const rawContent = sanitizeMemoryText(obj.content, MAX_PERSONA_MEMORY_CHARS);
  const resolvedItems = resolveMemoryItems(obj.items, rawContent, updatedAt);
  const syncedContent =
    resolvedItems.length > 0
      ? serializeMemoryItemsToContent(resolvedItems, MAX_PERSONA_MEMORY_CHARS)
      : rawContent;

  return {
    content: syncedContent,
    items: resolvedItems,
    memoryEnabled: typeof obj.memoryEnabled === 'boolean' ? obj.memoryEnabled : true,
    autoUpdate: typeof obj.autoUpdate === 'boolean' ? obj.autoUpdate : true,
    useGlobalMemory: typeof obj.useGlobalMemory === 'boolean' ? obj.useGlobalMemory : true,
    injectRecaps: typeof obj.injectRecaps === 'boolean' ? obj.injectRecaps : false,
    updatedAt,
  };
}

function hasMeaningfulPersonaMemory(mem: ExportedPersonaMemory | null | undefined): boolean {
  if (!mem) return false;
  return (
    mem.content.trim().length > 0 ||
    mem.items.length > 0 ||
    mem.memoryEnabled === false ||
    mem.autoUpdate === false ||
    mem.useGlobalMemory === false ||
    mem.injectRecaps === true
  );
}

function sanitizeExportedGlobalMemory(raw: unknown): GlobalMemoryState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const content = sanitizeMemoryText(obj.content, MAX_GLOBAL_MEMORY_CHARS);
  const profile = sanitizeAboutYouProfile(obj.profile);
  const updatedAt = toIsoOrNull(obj.updatedAt);
  return {
    content,
    profile,
    updatedAt,
  };
}

function hasMeaningfulGlobalMemory(globalMemory: GlobalMemoryState | null | undefined): boolean {
  if (!globalMemory) return false;
  return (
    globalMemory.content.trim().length > 0 ||
    hasAboutYouProfileContent(globalMemory.profile)
  );
}

function hasMeaningfulTodayArc(arc: PersonaTodayArcState | null | undefined): boolean {
  if (!arc) return false;
  return (
    arc.beats.length > 0 ||
    Boolean(arc.wakingDayStartedAt) ||
    Boolean(arc.lastActivityAt) ||
    Boolean(arc.lastSummarizedMessageId)
  );
}

function sanitizeExportedSummaries(
  raw: unknown,
  personaId: string
): CallSummaryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const cleaned: CallSummaryEntry[] = [];
  for (const item of raw) {
    const normalized = normalizeCallSummaryEntry(item, personaId);
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    cleaned.push(normalized);
    if (cleaned.length >= MAX_STORED_SUMMARIES_PER_PERSONA) break;
  }
  return cleaned;
}

function sanitizeExportedPins(raw: unknown): PinnedMessageEntry[] {
  if (!Array.isArray(raw)) return [];
  const valid: PinnedMessageEntry[] = [];
  for (const item of raw) {
    const clean = sanitizePinnedMessageEntry(item);
    if (clean) valid.push(clean);
  }
  return dedupeAndSortPinnedMessages(valid);
}

function normalizeInputMode(raw: unknown): CaptionInputMode | undefined {
  if (typeof raw !== 'string') return undefined;
  const lowered = raw.trim().toLowerCase();
  return lowered === 'voice' || lowered === 'text' ? lowered : undefined;
}

/**
 * Serializes a Persona using an explicit allowlist.
 * Security: NEVER includes customApiKey or ephemeral sessionResumption handles.
 */
export function serializePersonaForExport(
  persona: Persona,
  extras?: BuildPersonaBackupExtras | null,
  imageBudget?: ImageBudgetTracker
): ExportedPersona {
  const avatarIcon = sanitizeAvatarIcon(persona.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(persona.avatarImageUrl);
  const groupName = normalizePersonaGroupName(persona.groupName);
  const sidebarNote = normalizePersonaSidebarNote(persona.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(persona.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(persona.thinkingLevel);
  const voiceFx = toNullableVoiceFx(persona.voiceFx);
  const lastCallEnd = sanitizeCallEndRecord(persona.lastCallEnd);
  const createdAt = toIsoOrNull(persona.createdAt);

  const captions: CaptionEntry[] = persona.captions.map((entry) => {
    const linkPreview = sanitizeCaptionLinkPreview(entry.linkPreview);
    const cameoSpeaker =
      entry.speaker === 'model' ? sanitizeCameoSpeaker(entry.cameoSpeaker) : null;
    const recalledMoment =
      entry.speaker === 'user' || entry.kind === 'divider' || entry.speaker === 'system'
        ? sanitizeRecalledMoment(entry.recalledMoment)
        : null;
    const turnMetrics =
      entry.speaker === 'model' ? sanitizeTurnMetrics(entry.turnMetrics) : null;
    const inputMode = normalizeInputMode(entry.inputMode);

    const rawImage =
      typeof entry.imageThumbnail === 'string' && entry.imageThumbnail.startsWith('data:image/')
        ? entry.imageThumbnail
        : typeof entry.imageFullUrl === 'string' && entry.imageFullUrl.startsWith('data:image/')
          ? entry.imageFullUrl
          : null;
    const hasImage = Boolean(rawImage || entry.hasImage);

    let includedImage: string | undefined;
    if (rawImage) {
      const byteSize = measureUtf8Bytes(rawImage);
      const fitsSingleLimit = rawImage.length <= MAX_SINGLE_EXPORT_IMAGE_CHARS;
      const fitsBudget = !imageBudget || imageBudget.remainingBytes >= byteSize;
      if (fitsSingleLimit && fitsBudget) {
        includedImage = rawImage;
        if (imageBudget) {
          imageBudget.remainingBytes -= byteSize;
        }
      } else if (imageBudget) {
        imageBudget.omittedCount += 1;
      }
    }

    return {
      id: entry.id,
      speaker: entry.speaker,
      text: entry.text,
      timestamp: entry.timestamp,
      createdAt: entry.createdAt ?? new Date(entry.timestamp).toISOString(),
      isFinal: true,
      ...(entry.interrupted ? { interrupted: true } : {}),
      ...(entry.grounded ? { grounded: true } : {}),
      ...(hasImage ? { hasImage: true } : {}),
      ...(includedImage ? { imageThumbnail: includedImage } : {}),
      ...(inputMode ? { inputMode } : {}),
      ...(typeof entry.model === 'string' && entry.model.trim()
        ? { model: entry.model.trim().slice(0, 120) }
        : {}),
      ...(entry.fallback === 'ollama' ? { fallback: 'ollama' as const } : {}),
      ...(linkPreview ? { linkPreview } : {}),
      ...(cameoSpeaker ? { cameoSpeaker } : {}),
      ...(recalledMoment ? { recalledMoment } : {}),
      ...(turnMetrics ? { turnMetrics } : {}),
      kind: entry.kind === 'divider' || entry.speaker === 'system' ? 'divider' : 'message',
    };
  });

  const cleanMemory = extras?.memory ? sanitizeExportedPersonaMemory(extras.memory) : null;
  const cleanSummaries = extras?.callSummaries
    ? sanitizeExportedSummaries(extras.callSummaries, persona.id)
    : [];
  const cleanTodayArc = extras?.todayArc
    ? sanitizeTodayArcState(extras.todayArc, persona.id)
    : null;
  const cleanPins = extras?.pinnedMessages
    ? sanitizeExportedPins(extras.pinnedMessages)
    : [];

  return {
    id: persona.id,
    name: persona.name,
    avatarColor: persona.avatarColor,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    ...(persona.isLocked === true ? { isLocked: true } : {}),
    voiceName: persona.voiceName,
    mode: normalizePersonaMode(persona.mode),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    ...(lastCallEnd ? { lastCallEnd } : {}),
    ...(persona.pinned === true ? { pinned: true } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(typeof persona.sortOrder === 'number' && Number.isFinite(persona.sortOrder)
      ? { sortOrder: Math.floor(persona.sortOrder) }
      : {}),
    systemInstruction: persona.systemInstruction,
    captions,
    ...(cleanMemory && hasMeaningfulPersonaMemory(cleanMemory) ? { memory: cleanMemory } : {}),
    ...(cleanSummaries.length > 0 ? { callSummaries: cleanSummaries } : {}),
    ...(cleanTodayArc && hasMeaningfulTodayArc(cleanTodayArc) ? { todayArc: cleanTodayArc } : {}),
    ...(cleanPins.length > 0 ? { pinnedMessages: cleanPins } : {}),
  };
}

export function buildFullBackupPayload(
  state: PersonaStoreState,
  now: Date = new Date(),
  options?: BuildFullBackupOptions
): FullBackupPayload {
  const budgetLimit =
    typeof options?.imageByteBudget === 'number' && Number.isFinite(options.imageByteBudget)
      ? Math.max(0, Math.floor(options.imageByteBudget))
      : DEFAULT_EXPORT_IMAGE_BYTE_BUDGET;
  const imageBudget: ImageBudgetTracker = {
    remainingBytes: budgetLimit,
    omittedCount: 0,
  };

  const personas = state.personas.map((persona) => {
    const bundle = options?.memoryByPersona?.[persona.id];
    const pins = options?.pinsByPersona?.[persona.id];
    return serializePersonaForExport(
      persona,
      {
        memory: bundle?.memory ?? null,
        callSummaries: bundle?.callSummaries ?? bundle?.summaries ?? null,
        todayArc: bundle?.todayArc ?? null,
        pinnedMessages: pins ?? null,
      },
      imageBudget
    );
  });

  const cleanGlobal = options?.globalMemory
    ? sanitizeExportedGlobalMemory(options.globalMemory)
    : null;

  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_SCHEMA_VERSION,
    kind: 'full',
    exportedAt: now.toISOString(),
    activePersonaId: state.activePersonaId,
    personas,
    ...(cleanGlobal && hasMeaningfulGlobalMemory(cleanGlobal)
      ? { globalMemory: cleanGlobal }
      : {}),
    ...(imageBudget.omittedCount > 0 ? { omittedImageCount: imageBudget.omittedCount } : {}),
  };
}

export function buildSingleChatBackupPayload(
  persona: Persona,
  now: Date = new Date(),
  options?: BuildSingleBackupOptions
): SingleChatBackupPayload {
  const budgetLimit =
    typeof options?.imageByteBudget === 'number' && Number.isFinite(options.imageByteBudget)
      ? Math.max(0, Math.floor(options.imageByteBudget))
      : DEFAULT_EXPORT_IMAGE_BYTE_BUDGET;
  const imageBudget: ImageBudgetTracker = {
    remainingBytes: budgetLimit,
    omittedCount: 0,
  };

  const exportedPersona = serializePersonaForExport(persona, options, imageBudget);

  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_SCHEMA_VERSION,
    kind: 'single',
    exportedAt: now.toISOString(),
    persona: exportedPersona,
    ...(imageBudget.omittedCount > 0 ? { omittedImageCount: imageBudget.omittedCount } : {}),
  };
}

export function buildMemoryExportPayload(input: {
  persona: Pick<Persona, 'id' | 'name' | 'voiceName' | 'mode'>;
  personaMemory: PersonaMemoryState;
  todayArc?: PersonaTodayArcState | null;
  callSummaries?: readonly CallSummaryEntry[] | null;
  includeGlobalMemory?: boolean;
  globalMemory?: GlobalMemoryState | null;
  now?: Date;
}): MemoryExportPayload {
  const now = input.now ?? new Date();
  const cleanMemory =
    sanitizeExportedPersonaMemory(input.personaMemory) ??
    sanitizeExportedPersonaMemory(createDefaultPersonaMemory(input.persona.id))!;
  const cleanArc = input.todayArc
    ? sanitizeTodayArcState(input.todayArc, input.persona.id)
    : createEmptyTodayArcState(input.persona.id);
  const cleanSummaries = sanitizeExportedSummaries(input.callSummaries ?? [], input.persona.id);
  const cleanGlobal =
    input.includeGlobalMemory && input.globalMemory
      ? sanitizeExportedGlobalMemory(input.globalMemory)
      : null;

  return {
    format: MEMORY_EXPORT_FORMAT_ID,
    version: MEMORY_EXPORT_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    persona: {
      id: input.persona.id,
      name: input.persona.name,
      voiceName: isValidVoiceName(input.persona.voiceName) ? input.persona.voiceName : 'Aoede',
      mode: normalizePersonaMode(input.persona.mode),
    },
    personaMemory: cleanMemory,
    todayArc: cleanArc,
    callSummaries: cleanSummaries,
    ...(cleanGlobal && hasMeaningfulGlobalMemory(cleanGlobal)
      ? { globalMemory: cleanGlobal }
      : {}),
  };
}

export function buildMemoryExportFilename(
  personaName: string,
  now: Date = new Date()
): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const slug = (personaName || 'persona')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${slug || 'persona'}-memory-${yyyy}-${mm}-${dd}.json`;
}

export function buildBackupFilename(
  kind: 'full' | 'single',
  personaName?: string,
  now: Date = new Date()
): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const stamp = `${yyyy}-${mm}-${dd}-${hh}${min}`;

  if (kind === 'single') {
    const slug = (personaName ?? 'persona')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24);
    return `vesper-chat-${slug || 'persona'}-${stamp}.json`;
  }
  return `vesper-backup-all-${stamp}.json`;
}

function sanitizeImportedCaptions(raw: unknown): CaptionEntry[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;

  const valid: CaptionEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<CaptionEntry> & {
      has_image?: boolean;
      input_mode?: string;
    };
    if (typeof candidate.text !== 'string') continue;
    if (
      candidate.speaker !== 'user' &&
      candidate.speaker !== 'model' &&
      candidate.speaker !== 'system'
    ) {
      continue;
    }
    const parsedCreatedAtMs =
      typeof candidate.createdAt === 'string' ? Date.parse(candidate.createdAt) : NaN;
    const timestamp =
      typeof candidate.timestamp === 'number' && Number.isFinite(candidate.timestamp)
        ? candidate.timestamp
        : Number.isFinite(parsedCreatedAtMs)
          ? parsedCreatedAtMs
          : Date.now();
    const createdAt = Number.isFinite(parsedCreatedAtMs)
      ? new Date(parsedCreatedAtMs).toISOString()
      : new Date(timestamp).toISOString();
    const id =
      typeof candidate.id === 'string' && candidate.id.trim().length > 0
        ? candidate.id.trim().slice(0, 140)
        : `imported-${candidate.speaker}-${timestamp}-${i + 1}`;

    const linkPreview = sanitizeCaptionLinkPreview(candidate.linkPreview);
    const cameoSpeaker =
      candidate.speaker === 'model' ? sanitizeCameoSpeaker(candidate.cameoSpeaker) : null;
    const kind: 'message' | 'divider' =
      candidate.kind === 'divider' || candidate.speaker === 'system' ? 'divider' : 'message';
    const recalledMoment =
      candidate.speaker === 'user' || kind === 'divider'
        ? sanitizeRecalledMoment(candidate.recalledMoment)
        : null;
    const turnMetrics =
      candidate.speaker === 'model' ? sanitizeTurnMetrics(candidate.turnMetrics) : null;
    const inputMode = normalizeInputMode(candidate.inputMode ?? candidate.input_mode);
    const imageThumbnail =
      typeof candidate.imageThumbnail === 'string' &&
      candidate.imageThumbnail.startsWith('data:image/') &&
      candidate.imageThumbnail.length <= MAX_SINGLE_EXPORT_IMAGE_CHARS
        ? candidate.imageThumbnail
        : undefined;
    const hasImage = Boolean(imageThumbnail || candidate.hasImage === true || candidate.has_image === true);

    valid.push({
      id,
      speaker: candidate.speaker,
      text: candidate.text,
      timestamp,
      createdAt,
      isFinal: true,
      interrupted: Boolean(candidate.interrupted),
      ...(candidate.grounded ? { grounded: true } : {}),
      ...(hasImage ? { hasImage: true } : {}),
      ...(imageThumbnail ? { imageThumbnail } : {}),
      ...(inputMode ? { inputMode } : {}),
      ...(typeof candidate.model === 'string' && candidate.model.trim()
        ? { model: candidate.model.trim().slice(0, 120) }
        : {}),
      ...(candidate.fallback === 'ollama' ? { fallback: 'ollama' as const } : {}),
      ...(linkPreview ? { linkPreview } : {}),
      ...(cameoSpeaker ? { cameoSpeaker } : {}),
      ...(recalledMoment ? { recalledMoment } : {}),
      ...(turnMetrics ? { turnMetrics } : {}),
      kind,
    });
  }

  return valid;
}

function sanitizeImportedPersona(
  raw: unknown,
  index: number
): { persona: Persona; extras: ExportedPersonaExtras } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name) {
    return null;
  }

  const captions = sanitizeImportedCaptions(candidate.captions);
  if (captions === null) {
    return null;
  }

  const id =
    typeof candidate.id === 'string' && candidate.id.trim().length > 0
      ? candidate.id.trim().slice(0, 120)
      : `persona-import-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'custom'}-${Date.now()}-${index + 1}`;

  const avatarColor =
    typeof candidate.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(candidate.avatarColor)
      ? candidate.avatarColor
      : AVATAR_COLOR_OPTIONS[index % AVATAR_COLOR_OPTIONS.length].hex;

  const voiceName: GeminiLiveVoiceName = isValidVoiceName(candidate.voiceName)
    ? candidate.voiceName
    : 'Aoede';

  const systemInstruction =
    typeof candidate.systemInstruction === 'string' && candidate.systemInstruction.trim().length > 0
      ? candidate.systemInstruction
      : DEFAULT_SYSTEM_INSTRUCTIONS;

  const avatarIcon = sanitizeAvatarIcon(candidate.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(candidate.avatarImageUrl);
  const groupName = normalizePersonaGroupName(candidate.groupName);
  const sidebarNote = normalizePersonaSidebarNote(candidate.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(candidate.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(candidate.thinkingLevel);
  const voiceFx = toNullableVoiceFx(candidate.voiceFx);
  const lastCallEnd = sanitizeCallEndRecord(candidate.lastCallEnd);
  const createdAt = toIsoOrNull(candidate.createdAt);

  const extras: ExportedPersonaExtras = {};
  if ('memory' in candidate && candidate.memory && typeof candidate.memory === 'object') {
    const cleanMem = sanitizeExportedPersonaMemory(candidate.memory);
    if (cleanMem) {
      extras.memory = cleanMem;
    }
  }
  const rawSummaries = Array.isArray(candidate.callSummaries)
    ? candidate.callSummaries
    : Array.isArray(candidate.summaries)
      ? candidate.summaries
      : null;
  if (rawSummaries) {
    const cleanSummaries = sanitizeExportedSummaries(rawSummaries, id);
    if (cleanSummaries.length > 0) {
      extras.callSummaries = cleanSummaries;
    }
  }
  if ('todayArc' in candidate && candidate.todayArc && typeof candidate.todayArc === 'object') {
    const cleanArc = sanitizeTodayArcState(candidate.todayArc, id);
    if (hasMeaningfulTodayArc(cleanArc)) {
      extras.todayArc = cleanArc;
    }
  }
  if (Array.isArray(candidate.pinnedMessages)) {
    const cleanPins = sanitizeExportedPins(candidate.pinnedMessages);
    if (cleanPins.length > 0) {
      extras.pinnedMessages = cleanPins;
    }
  }

  const persona: Persona = {
    id,
    name: name.slice(0, 60),
    avatarColor,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    ...(candidate.isLocked === true ? { isLocked: true } : {}),
    voiceName,
    mode: normalizePersonaMode(candidate.mode),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    ...(lastCallEnd ? { lastCallEnd } : {}),
    ...(candidate.pinned === true ? { pinned: true } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(typeof candidate.sortOrder === 'number' && Number.isFinite(candidate.sortOrder)
      ? { sortOrder: Math.floor(candidate.sortOrder) }
      : {}),
    systemInstruction,
    captions,
    // Memory handoff: ALWAYS clear resumptionHandle on import so the next Start Call
    // automatically seeds the last 30 lines of imported captions via sendClientContent.
    resumptionHandle: null,
  };

  return { persona, extras };
}

/**
 * Parses and validates an imported JSON backup file, auto-detecting whether it is
 * a Full Backup (multiple personas) or a Single Chat export (v1 or v2).
 * Explicitly ignores any secret/API key fields if present.
 */
export function parseAndValidateBackupJson(rawText: string): ParsedBackupResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, error: 'Selected file is empty.' };
  }
  if (measureUtf8Bytes(rawText) > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'Backup file is too large to import (max 25 MB).' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Invalid JSON file. Choose a valid .json backup.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Unrecognized backup format. Expected a JSON backup object.' };
  }

  const obj = parsed as Record<string, unknown>;
  const version =
    typeof obj.version === 'number' && Number.isFinite(obj.version) && obj.version >= 1
      ? Math.floor(obj.version)
      : 1;

  // Reject memory-only export snapshots with a helpful message
  if (obj.format === MEMORY_EXPORT_FORMAT_ID) {
    return {
      ok: false,
      error:
        'This file is a Living Memory snapshot, not a full backup. Import a Full Account or Single Persona .json backup instead.',
    };
  }

  // Auto-detect Full Backup
  if (obj.kind === 'full' || Array.isArray(obj.personas)) {
    if (!Array.isArray(obj.personas) || obj.personas.length === 0) {
      return { ok: false, error: 'Full backup contains no personas to import.' };
    }
    const sanitized: Persona[] = [];
    const extrasByPersona: Record<string, ExportedPersonaExtras> = {};
    for (let i = 0; i < obj.personas.length; i += 1) {
      const result = sanitizeImportedPersona(obj.personas[i], i);
      if (!result) continue;
      sanitized.push(result.persona);
      if (Object.keys(result.extras).length > 0) {
        extrasByPersona[result.persona.id] = result.extras;
      }
    }
    if (sanitized.length === 0) {
      return { ok: false, error: 'No valid personas were found in this backup file.' };
    }
    const cleanGlobal =
      'globalMemory' in obj && obj.globalMemory
        ? sanitizeExportedGlobalMemory(obj.globalMemory)
        : null;
    return {
      ok: true,
      kind: 'full',
      version,
      personas: sanitized,
      preferredActiveId:
        typeof obj.activePersonaId === 'string' && obj.activePersonaId.trim().length > 0
          ? obj.activePersonaId.trim()
          : undefined,
      ...(cleanGlobal && hasMeaningfulGlobalMemory(cleanGlobal)
        ? { globalMemory: cleanGlobal }
        : {}),
      extrasByPersona,
    };
  }

  // Auto-detect Single Chat Backup (wrapped { kind: 'single', persona: {...} } or bare persona object)
  const rawSingle =
    obj.persona && typeof obj.persona === 'object' && !Array.isArray(obj.persona)
      ? obj.persona
      : typeof obj.name === 'string' && ('captions' in obj || 'systemInstruction' in obj)
        ? obj
        : null;

  if (rawSingle) {
    const result = sanitizeImportedPersona(rawSingle, 0);
    if (!result) {
      return { ok: false, error: 'Single chat backup is missing valid persona data or captions.' };
    }
    const extrasByPersona: Record<string, ExportedPersonaExtras> = {};
    if (Object.keys(result.extras).length > 0) {
      extrasByPersona[result.persona.id] = result.extras;
    }
    return {
      ok: true,
      kind: 'single',
      version,
      personas: [result.persona],
      preferredActiveId: result.persona.id,
      extrasByPersona,
    };
  }

  return {
    ok: false,
    error: 'Unrecognized backup file. Export a Full Account or Single Persona backup from Data & Backups.',
  };
}

/**
 * Merges validated imported personas into the current store state:
 * - Matching persona IDs are updated in place with `resumptionHandle: null`.
 * - New personas are appended with `resumptionHandle: null`.
 * - Single-chat imports switch activePersonaId to the imported persona immediately.
 */
export function mergeImportedPersonas(
  current: PersonaStoreState,
  parsed: ParsedBackupSuccess
): MergeImportResult {
  const nextPersonas = [...current.personas];
  let addedCount = 0;
  let updatedCount = 0;
  let totalSpokenMessages = 0;
  const importedPersonaIds: string[] = [];
  const importedPersonaNames: string[] = [];

  for (const incoming of parsed.personas) {
    const spokenCount = countNonDividerCaptions(incoming.captions);
    const cleanIncoming: Persona = {
      ...incoming,
      totalMessageCount: spokenCount,
      hasOlderMessages: false,
      resumptionHandle: null,
    };
    totalSpokenMessages += spokenCount;

    const existingIndex = nextPersonas.findIndex((p) => p.id === cleanIncoming.id);
    if (existingIndex >= 0) {
      nextPersonas[existingIndex] = cleanIncoming;
      updatedCount += 1;
    } else {
      nextPersonas.push(cleanIncoming);
      addedCount += 1;
    }
    importedPersonaIds.push(cleanIncoming.id);
    importedPersonaNames.push(cleanIncoming.name);
  }

  let nextActiveId = current.activePersonaId;
  if (parsed.kind === 'single' && importedPersonaIds.length > 0) {
    nextActiveId = importedPersonaIds[0];
  } else if (
    parsed.preferredActiveId &&
    nextPersonas.some((p) => p.id === parsed.preferredActiveId)
  ) {
    nextActiveId = parsed.preferredActiveId;
  }

  let memoryCount = 0;
  let summaryCount = 0;
  let todayArcCount = 0;
  let pinCount = 0;
  for (const personaId of importedPersonaIds) {
    const extras = parsed.extrasByPersona[personaId];
    if (!extras) continue;
    if (extras.memory) memoryCount += 1;
    if (extras.callSummaries && extras.callSummaries.length > 0) {
      summaryCount += extras.callSummaries.length;
    }
    if (extras.todayArc && extras.todayArc.beats.length > 0) {
      todayArcCount += 1;
    }
    if (extras.pinnedMessages && extras.pinnedMessages.length > 0) {
      pinCount += extras.pinnedMessages.length;
    }
  }

  return {
    nextState: {
      personas: nextPersonas,
      activePersonaId: nextActiveId,
    },
    kind: parsed.kind,
    addedCount,
    updatedCount,
    importedPersonaIds,
    importedPersonaNames,
    totalSpokenMessages,
    ...(parsed.globalMemory ? { globalMemory: parsed.globalMemory } : {}),
    extrasByPersona: parsed.extrasByPersona,
    importedLayers: {
      memoryCount,
      summaryCount,
      todayArcCount,
      pinCount,
      hasGlobalMemory: Boolean(parsed.globalMemory),
    },
  };
}

/**
 * Pure local-mode merge helper: applies imported Persona Memory, Call Recaps, Today's Arc,
 * Global Memory (on full backups), and Pinned Messages into local state without touching
 * unaffected personas or wiping data when importing a v1 backup that lacks these fields.
 */
export function mergeImportedMemoryAndPins(
  currentMemory: LocalMemoryStoreState,
  currentPinsByPersona: PinnedMessagesByPersona,
  result: Pick<MergeImportResult, 'kind' | 'importedPersonaIds' | 'globalMemory' | 'extrasByPersona'>
): {
  nextMemory: LocalMemoryStoreState;
  nextPinsByPersona: PinnedMessagesByPersona;
} {
  let nextGlobal = currentMemory.global;
  if (result.kind === 'full' && result.globalMemory) {
    nextGlobal = {
      content: sanitizeMemoryText(result.globalMemory.content, MAX_GLOBAL_MEMORY_CHARS),
      profile: sanitizeAboutYouProfile(result.globalMemory.profile ?? createEmptyAboutYouProfile()),
      updatedAt: result.globalMemory.updatedAt ?? new Date().toISOString(),
    };
  }

  const nextByPersona: Record<string, LocalPersonaMemoryBundle> = { ...currentMemory.byPersona };
  const nextPinsByPersona: PinnedMessagesByPersona = { ...currentPinsByPersona };

  for (const personaId of result.importedPersonaIds) {
    const extras = result.extrasByPersona[personaId];
    if (!extras) continue;

    if (extras.memory || extras.callSummaries || extras.todayArc) {
      const existing = nextByPersona[personaId];
      const baseMemory = existing?.memory ?? createDefaultPersonaMemory(personaId);
      const nextPersonaMemory: PersonaMemoryState = extras.memory
        ? {
            personaId,
            content: extras.memory.content,
            items: extras.memory.items.map((item) => ({ ...item })),
            memoryEnabled: extras.memory.memoryEnabled,
            autoUpdate: extras.memory.autoUpdate,
            useGlobalMemory: extras.memory.useGlobalMemory,
            injectRecaps: extras.memory.injectRecaps,
            updatedAt: extras.memory.updatedAt,
          }
        : baseMemory;

      let nextSummaries = existing?.summaries ?? [];
      if (extras.callSummaries && extras.callSummaries.length > 0) {
        const byId = new Map<string, CallSummaryEntry>();
        for (const s of nextSummaries) byId.set(s.id, s);
        for (const s of extras.callSummaries) byId.set(s.id, { ...s, personaId });
        nextSummaries = Array.from(byId.values())
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
          .slice(0, MAX_STORED_SUMMARIES_PER_PERSONA);
      }

      const nextTodayArc = extras.todayArc
        ? sanitizeTodayArcState(extras.todayArc, personaId)
        : (existing?.todayArc ?? createEmptyTodayArcState(personaId));

      nextByPersona[personaId] = {
        memory: nextPersonaMemory,
        summaries: nextSummaries,
        todayArc: nextTodayArc,
        ...(existing?.snapshots ? { snapshots: existing.snapshots } : {}),
      };
    }

    if (extras.pinnedMessages && extras.pinnedMessages.length > 0) {
      const existingPins = nextPinsByPersona[personaId] ?? [];
      nextPinsByPersona[personaId] = dedupeAndSortPinnedMessages([
        ...existingPins,
        ...extras.pinnedMessages,
      ]);
    }
  }

  return {
    nextMemory: {
      global: nextGlobal,
      byPersona: nextByPersona,
    },
    nextPinsByPersona,
  };
}

/**
 * Formats a concise human-readable toast confirmation message for a completed import.
 */
export function formatImportToastMessage(result: MergeImportResult): string {
  const layerTags: string[] = [];
  if (result.importedLayers?.memoryCount > 0) layerTags.push('memory');
  if (result.importedLayers?.todayArcCount > 0) layerTags.push("Today's Arc");
  if (result.importedLayers?.summaryCount > 0) layerTags.push('recaps');
  if (result.importedLayers?.pinCount > 0) layerTags.push('pins');
  if (result.importedLayers?.hasGlobalMemory) layerTags.push('Global Memory');

  if (result.kind === 'single') {
    const name = result.importedPersonaNames[0] ?? 'Persona';
    const msgLabel =
      result.totalSpokenMessages === 1
        ? '1 message'
        : `${formatMessageCount(result.totalSpokenMessages)} messages`;
    const details = [msgLabel, ...layerTags].join(', ');
    return `Imported ${name} (${details}) — memory ready for next call.`;
  }

  const total = result.addedCount + result.updatedCount;
  const parts: string[] = [];
  if (result.updatedCount > 0) parts.push(`${result.updatedCount} updated`);
  if (result.addedCount > 0) parts.push(`${result.addedCount} added`);
  if (result.totalSpokenMessages > 0) {
    parts.push(
      `${formatMessageCount(result.totalSpokenMessages)} ${
        result.totalSpokenMessages === 1 ? 'msg' : 'msgs'
      }`
    );
  }
  if (layerTags.length > 0) {
    parts.push(...layerTags);
  }
  const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
  return `Imported ${total} ${total === 1 ? 'persona' : 'personas'}${detail} — memory ready for next call.`;
}

/**
 * Triggers a clean browser JSON file download without opening popups.
 */
export function downloadBackupJson(
  filename: string,
  payload: BackupPayload | MemoryExportPayload
): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  downloadBlobFile(filename, blob);
}

/**
 * Triggers a clean browser file download for any Blob without opening popups.
 */
export function downloadBlobFile(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
