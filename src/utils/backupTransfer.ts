import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt.ts';
import { AVATAR_COLOR_OPTIONS, isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import { extractSpokenCaptions } from './captions.ts';
import type { CaptionEntry } from './captions.ts';
import { sanitizeCameoSpeaker } from './cameoMentions.ts';
import { sanitizeCaptionLinkPreview } from './linkPreview.ts';
import { sanitizeTurnMetrics } from './turnMetrics.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from './personaAvatar.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import {
  normalizePersonaGroupName,
  normalizePersonaMode,
  normalizePersonaSidebarNote,
  normalizePersonaVibePrompt,
  toNullablePersonaThinkingLevel,
} from './personaStorage.ts';
import type { Persona, PersonaMode, PersonaStoreState, PersonaThinkingLevel } from './personaStorage.ts';
import { toNullableVoiceFx } from './voiceFx.ts';
import type { VoiceFxConfig } from './voiceFx.ts';

export const BACKUP_FORMAT_ID = 'vesper-voice-backup';
export const BACKUP_SCHEMA_VERSION = 1;
const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MB safety limit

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
  pinned?: boolean;
  systemInstruction: string;
  captions: CaptionEntry[];
}

export interface FullBackupPayload {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_SCHEMA_VERSION;
  kind: 'full';
  exportedAt: string;
  activePersonaId: string;
  personas: ExportedPersona[];
}

export interface SingleChatBackupPayload {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_SCHEMA_VERSION;
  kind: 'single';
  exportedAt: string;
  persona: ExportedPersona;
}

export type BackupPayload = FullBackupPayload | SingleChatBackupPayload;

export interface ParsedBackupSuccess {
  ok: true;
  kind: 'full' | 'single';
  personas: Persona[];
  preferredActiveId?: string;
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
}

/**
 * Serializes a Persona using an explicit allowlist.
 * Security: NEVER includes customApiKey or ephemeral sessionResumption handles.
 */
export function serializePersonaForExport(persona: Persona): ExportedPersona {
  const avatarIcon = sanitizeAvatarIcon(persona.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(persona.avatarImageUrl);
  const groupName = normalizePersonaGroupName(persona.groupName);
  const sidebarNote = normalizePersonaSidebarNote(persona.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(persona.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(persona.thinkingLevel);
  const voiceFx = toNullableVoiceFx(persona.voiceFx);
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
    ...(persona.pinned === true ? { pinned: true } : {}),
    systemInstruction: persona.systemInstruction,
    captions: persona.captions.map((entry) => {
      const linkPreview = sanitizeCaptionLinkPreview(entry.linkPreview);
      const cameoSpeaker =
        entry.speaker === 'model' ? sanitizeCameoSpeaker(entry.cameoSpeaker) : null;
      const turnMetrics =
        entry.speaker === 'model' ? sanitizeTurnMetrics(entry.turnMetrics) : null;
      return {
        id: entry.id,
        speaker: entry.speaker,
        text: entry.text,
        timestamp: entry.timestamp,
        createdAt: entry.createdAt ?? new Date(entry.timestamp).toISOString(),
        isFinal: true,
        ...(entry.interrupted ? { interrupted: true } : {}),
        ...(entry.grounded ? { grounded: true } : {}),
        ...(typeof entry.imageThumbnail === 'string' &&
        entry.imageThumbnail.startsWith('data:image/') &&
        entry.imageThumbnail.length < 60_000
          ? { imageThumbnail: entry.imageThumbnail }
          : {}),
        ...(linkPreview ? { linkPreview } : {}),
        ...(cameoSpeaker ? { cameoSpeaker } : {}),
        ...(turnMetrics ? { turnMetrics } : {}),
        kind: entry.kind === 'divider' || entry.speaker === 'system' ? 'divider' : 'message',
      };
    }),
  };
}

export function buildFullBackupPayload(
  state: PersonaStoreState,
  now: Date = new Date()
): FullBackupPayload {
  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_SCHEMA_VERSION,
    kind: 'full',
    exportedAt: now.toISOString(),
    activePersonaId: state.activePersonaId,
    personas: state.personas.map(serializePersonaForExport),
  };
}

export function buildSingleChatBackupPayload(
  persona: Persona,
  now: Date = new Date()
): SingleChatBackupPayload {
  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_SCHEMA_VERSION,
    kind: 'single',
    exportedAt: now.toISOString(),
    persona: serializePersonaForExport(persona),
  };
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
    const candidate = item as Partial<CaptionEntry>;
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
        ? candidate.id.trim()
        : `imported-${candidate.speaker}-${timestamp}-${i + 1}`;

    const linkPreview = sanitizeCaptionLinkPreview(candidate.linkPreview);
    const cameoSpeaker =
      candidate.speaker === 'model' ? sanitizeCameoSpeaker(candidate.cameoSpeaker) : null;
    const turnMetrics =
      candidate.speaker === 'model' ? sanitizeTurnMetrics(candidate.turnMetrics) : null;
    valid.push({
      id,
      speaker: candidate.speaker,
      text: candidate.text,
      timestamp,
      createdAt,
      isFinal: true,
      interrupted: Boolean(candidate.interrupted),
      ...(candidate.grounded ? { grounded: true } : {}),
      ...(typeof candidate.imageThumbnail === 'string' &&
      candidate.imageThumbnail.startsWith('data:image/') &&
      candidate.imageThumbnail.length < 60_000
        ? { imageThumbnail: candidate.imageThumbnail }
        : {}),
      ...(linkPreview ? { linkPreview } : {}),
      ...(cameoSpeaker ? { cameoSpeaker } : {}),
      ...(turnMetrics ? { turnMetrics } : {}),
      kind: candidate.kind === 'divider' || candidate.speaker === 'system' ? 'divider' : 'message',
    });
  }

  return valid.slice(-300);
}

function sanitizeImportedPersona(raw: unknown, index: number): Persona | null {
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
      ? candidate.id.trim()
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

  return {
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
    ...(candidate.pinned === true ? { pinned: true } : {}),
    systemInstruction,
    captions,
    // Memory handoff: ALWAYS clear resumptionHandle on import so the next Start Call
    // automatically seeds the last 30 lines of imported captions via sendClientContent.
    resumptionHandle: null,
  };
}

/**
 * Parses and validates an imported JSON backup file, auto-detecting whether it is
 * a Full Backup (multiple personas) or a Single Chat export.
 * Explicitly ignores any secret/API key fields if present.
 */
export function parseAndValidateBackupJson(rawText: string): ParsedBackupResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, error: 'Selected file is empty.' };
  }
  if (rawText.length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'Backup file is too large to import (max 10 MB).' };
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

  // Auto-detect Full Backup
  if (obj.kind === 'full' || Array.isArray(obj.personas)) {
    if (!Array.isArray(obj.personas) || obj.personas.length === 0) {
      return { ok: false, error: 'Full backup contains no personas to import.' };
    }
    const sanitized: Persona[] = [];
    for (let i = 0; i < obj.personas.length; i += 1) {
      const p = sanitizeImportedPersona(obj.personas[i], i);
      if (p) sanitized.push(p);
    }
    if (sanitized.length === 0) {
      return { ok: false, error: 'No valid personas were found in this backup file.' };
    }
    return {
      ok: true,
      kind: 'full',
      personas: sanitized,
      preferredActiveId:
        typeof obj.activePersonaId === 'string' && obj.activePersonaId.trim().length > 0
          ? obj.activePersonaId.trim()
          : undefined,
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
    const persona = sanitizeImportedPersona(rawSingle, 0);
    if (!persona) {
      return { ok: false, error: 'Single chat backup is missing valid persona data or captions.' };
    }
    return {
      ok: true,
      kind: 'single',
      personas: [persona],
      preferredActiveId: persona.id,
    };
  }

  return {
    ok: false,
    error: 'Unrecognized backup file. Export a Full Backup or Single Chat from Settings.',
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
    const cleanIncoming: Persona = {
      ...incoming,
      resumptionHandle: null,
    };
    totalSpokenMessages += extractSpokenCaptions(cleanIncoming.captions, 300).length;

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
  };
}

/**
 * Formats a concise human-readable toast confirmation message for a completed import.
 */
export function formatImportToastMessage(result: MergeImportResult): string {
  if (result.kind === 'single') {
    const name = result.importedPersonaNames[0] ?? 'Persona';
    const msgLabel =
      result.totalSpokenMessages === 1 ? '1 message' : `${result.totalSpokenMessages} messages`;
    return `Imported ${name} (${msgLabel}) — memory ready for next call.`;
  }

  const total = result.addedCount + result.updatedCount;
  const parts: string[] = [];
  if (result.updatedCount > 0) parts.push(`${result.updatedCount} updated`);
  if (result.addedCount > 0) parts.push(`${result.addedCount} added`);
  const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
  return `Imported ${total} ${total === 1 ? 'persona' : 'personas'}${detail} — memory ready for next call.`;
}

/**
 * Triggers a clean browser JSON file download without opening popups.
 */
export function downloadBackupJson(filename: string, payload: BackupPayload): void {
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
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
