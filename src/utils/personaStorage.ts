import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt.ts';
import {
  AVATAR_COLOR_OPTIONS,
  isValidVoiceName,
  STARTER_PERSONA_TEMPLATES,
} from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import type { CaptionEntry } from './captions.ts';
import {
  isDividerEntry,
  reconcileTotalMessageCountOnCaptionsChange,
  resolveCaptionTimestamp,
} from './captions.ts';
import { sanitizeCameoSpeaker } from './cameoMentions.ts';
import { sanitizeCallEndRecord } from './callEndReason.ts';
import type { CallEndRecord } from './callEndReason.ts';
import { sanitizeCaptionLinkPreview } from './linkPreview.ts';
import { sanitizeRecalledMoment } from './momentRecall.ts';
import { sanitizeTurnMetrics } from './turnMetrics.ts';
import { toNullableVoiceFx } from './voiceFx.ts';
import type { VoiceFxConfig } from './voiceFx.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from './personaAvatar.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import { SETTINGS_STORAGE_KEY } from './settingsStorage.ts';
import type { StorageLike } from './settingsStorage.ts';

export const PERSONAS_STORAGE_KEY = 'vesper_personas_state_v1';
export const MAX_PERSONA_NAME_CHARS = 60;
export const MAX_PERSONA_GROUP_CHARS = 32;
export const MAX_PERSONA_NOTE_CHARS = 60;
export const MAX_PERSONA_VIBE_PROMPT_CHARS = 600;
export const STARTER_PERSONA_GROUPS = ['Serious', 'General', 'Troll', 'Tests'] as const;

export type PersonaMode = 'live' | 'duplex';

export type PersonaThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';
export const PERSONA_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
export const DEFAULT_PERSONA_THINKING_LEVEL: PersonaThinkingLevel = 'minimal';

export function normalizePersonaMode(value: unknown): PersonaMode {
  return value === 'duplex' ? 'duplex' : 'live';
}

export function normalizePersonaThinkingLevel(value: unknown): PersonaThinkingLevel {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (
      normalized === 'minimal' ||
      normalized === 'low' ||
      normalized === 'medium' ||
      normalized === 'high'
    ) {
      return normalized;
    }
  }
  return DEFAULT_PERSONA_THINKING_LEVEL;
}

/**
 * Normalizes a thinking level for nullable persistence (`NULL` = `'minimal'` default).
 */
export function toNullablePersonaThinkingLevel(
  value: unknown
): 'low' | 'medium' | 'high' | null {
  const normalized = normalizePersonaThinkingLevel(value);
  return normalized === 'minimal' ? null : normalized;
}

export function isNonMinimalThinkingLevel(
  level: PersonaThinkingLevel | null | undefined
): level is 'low' | 'medium' | 'high' {
  return level === 'low' || level === 'medium' || level === 'high';
}

export function formatThinkingLevelBadge(
  level: PersonaThinkingLevel | null | undefined
): { short: string; label: string; tone: 'indigo' | 'amber' } | null {
  const normalized = normalizePersonaThinkingLevel(level);
  if (normalized === 'low') {
    return { short: 'Low', label: 'Think: Low', tone: 'indigo' };
  }
  if (normalized === 'medium') {
    return { short: 'Med', label: 'Think: Med', tone: 'indigo' };
  }
  if (normalized === 'high') {
    return { short: 'High', label: 'Think: High', tone: 'amber' };
  }
  return null;
}

/**
 * Builds an omission-safe persona update patch where resetting thinking level
 * back to `'minimal'` explicitly serializes `thinkingLevel: null` (never `undefined`).
 */
export function serializePersonaThinkingLevelPatch(
  thinkingLevel: PersonaThinkingLevel | null | undefined
): { thinkingLevel: 'low' | 'medium' | 'high' | null } {
  return { thinkingLevel: toNullablePersonaThinkingLevel(thinkingLevel) };
}

export function normalizePersonaGroupName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_PERSONA_GROUP_CHARS);
}

export function normalizePersonaSidebarNote(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_PERSONA_NOTE_CHARS);
}

export function normalizePersonaVibePrompt(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_PERSONA_VIBE_PROMPT_CHARS);
}

export interface Persona {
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
  mode: PersonaMode;
  thinkingLevel?: PersonaThinkingLevel | null;
  voiceFx?: VoiceFxConfig | null;
  lastCallEnd?: CallEndRecord | null;
  systemInstruction: string;
  captions: CaptionEntry[];
  /** True Postgres count of non-divider messages for this persona (falls back to loaded count in local mode). */
  totalMessageCount?: number;
  /** True when Postgres holds older messages beyond the currently loaded `captions` array. */
  hasOlderMessages?: boolean;
  resumptionHandle: string | null;
  pinned?: boolean;
  lastMessageAt?: string | null;
  updatedAt?: string | null;
  /** ISO timestamp of persona creation (persisted locally + from Postgres `created_at`). */
  createdAt?: string | null;
  sortOrder?: number;
}

export interface PersonaStoreState {
  personas: Persona[];
  activePersonaId: string;
}

export interface PersonaDraftInput {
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
  systemInstruction: string;
}

function getTargetStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

export function createStarterPersonas(migratedAoedePrompt?: string | null): Persona[] {
  return STARTER_PERSONA_TEMPLATES.map((template) => ({
    id: template.id,
    name: template.name,
    avatarColor: template.avatarColor,
    voiceName: template.voiceName,
    mode: 'live',
    systemInstruction:
      template.id === 'persona-aoede' &&
      typeof migratedAoedePrompt === 'string' &&
      migratedAoedePrompt.trim().length > 0
        ? migratedAoedePrompt
        : template.systemInstruction,
    captions: [],
    resumptionHandle: null,
  }));
}

function sanitizeCaptions(raw: unknown): CaptionEntry[] {
  if (!Array.isArray(raw)) return [];
  const valid: CaptionEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<CaptionEntry>;
    if (
      typeof candidate.id !== 'string' ||
      typeof candidate.text !== 'string' ||
      typeof candidate.timestamp !== 'number'
    ) {
      continue;
    }
    if (
      candidate.speaker !== 'user' &&
      candidate.speaker !== 'model' &&
      candidate.speaker !== 'system'
    ) {
      continue;
    }
    const createdAt =
      typeof candidate.createdAt === 'string' && Number.isFinite(Date.parse(candidate.createdAt))
        ? candidate.createdAt
        : new Date(candidate.timestamp).toISOString();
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
    valid.push({
      id: candidate.id,
      ...(typeof candidate.transcriptId === 'string' ? { transcriptId: candidate.transcriptId } : {}),
      speaker: candidate.speaker,
      text: candidate.text,
      timestamp: candidate.timestamp,
      createdAt,
      // Persisted messages from prior sessions are always finalized
      isFinal: true,
      interrupted: Boolean(candidate.interrupted),
      ...(candidate.grounded ? { grounded: true } : {}),
      ...(typeof candidate.imageThumbnail === 'string' &&
      candidate.imageThumbnail.startsWith('data:image/') &&
      candidate.imageThumbnail.length < 60_000
        ? { imageThumbnail: candidate.imageThumbnail }
        : {}),
      ...(linkPreview ? { linkPreview } : {}),
      ...(typeof candidate.model === 'string' && candidate.model.trim()
        ? { model: candidate.model.trim().slice(0, 120) }
        : {}),
      ...(candidate.fallback === 'ollama' ? { fallback: 'ollama' } : {}),
      ...(cameoSpeaker ? { cameoSpeaker } : {}),
      ...(recalledMoment ? { recalledMoment } : {}),
      ...(turnMetrics ? { turnMetrics } : {}),
      kind,
    });
  }
  return valid.slice(-300);
}

function deriveLatestSpokenIso(captions: CaptionEntry[]): string | null {
  for (let i = captions.length - 1; i >= 0; i -= 1) {
    const entry = captions[i];
    if (isDividerEntry(entry)) continue;
    if (entry.speaker !== 'user' && entry.speaker !== 'model') continue;
    if (!entry.text.trim() && !entry.imageThumbnail) continue;
    const ts = resolveCaptionTimestamp(entry);
    if (Number.isFinite(ts)) {
      return new Date(ts).toISOString();
    }
  }
  return null;
}

function sanitizePersona(raw: unknown, index: number): Persona | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<Persona>;
  const id =
    typeof candidate.id === 'string' && candidate.id.trim().length > 0
      ? candidate.id.trim()
      : `persona-${index + 1}`;
  const name =
    typeof candidate.name === 'string' && candidate.name.trim().length > 0
      ? candidate.name.trim()
      : `Persona ${index + 1}`;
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
  const captions = sanitizeCaptions(candidate.captions);
  const lastMessageAt =
    typeof candidate.lastMessageAt === 'string' && Number.isFinite(Date.parse(candidate.lastMessageAt))
      ? candidate.lastMessageAt
      : deriveLatestSpokenIso(captions);
  const updatedAt =
    typeof candidate.updatedAt === 'string' && Number.isFinite(Date.parse(candidate.updatedAt))
      ? candidate.updatedAt
      : null;
  const createdAt =
    typeof candidate.createdAt === 'string' && Number.isFinite(Date.parse(candidate.createdAt))
      ? candidate.createdAt
      : null;

  const avatarIcon = sanitizeAvatarIcon(candidate.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(candidate.avatarImageUrl);
  const groupName = normalizePersonaGroupName(candidate.groupName);
  const sidebarNote = normalizePersonaSidebarNote(candidate.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(candidate.vibePrompt);
  const isLocked = candidate.isLocked === true;
  const thinkingLevel = toNullablePersonaThinkingLevel(candidate.thinkingLevel);
  const voiceFx = toNullableVoiceFx(candidate.voiceFx);
  const lastCallEnd = sanitizeCallEndRecord(candidate.lastCallEnd);

  return {
    id,
    name,
    avatarColor,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    ...(isLocked ? { isLocked: true } : {}),
    voiceName,
    mode: normalizePersonaMode(candidate.mode),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    ...(lastCallEnd ? { lastCallEnd } : {}),
    systemInstruction,
    captions,
    resumptionHandle:
      typeof candidate.resumptionHandle === 'string' && candidate.resumptionHandle.trim().length > 0
        ? candidate.resumptionHandle.trim()
        : null,
    ...(candidate.pinned === true ? { pinned: true } : {}),
    ...(lastMessageAt ? { lastMessageAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(typeof candidate.sortOrder === 'number' && Number.isFinite(candidate.sortOrder)
      ? { sortOrder: Math.floor(candidate.sortOrder) }
      : {}),
  };
}

export function loadPersonaStore(storage?: StorageLike | null): PersonaStoreState {
  const target = getTargetStorage(storage);

  // Check if user had customized Aoede's prompt in legacy settings storage
  let legacyPrompt: string | null = null;
  if (target) {
    try {
      const rawLegacy = target.getItem(SETTINGS_STORAGE_KEY);
      if (rawLegacy) {
        const parsedLegacy = JSON.parse(rawLegacy) as { systemInstruction?: string };
        if (
          typeof parsedLegacy.systemInstruction === 'string' &&
          parsedLegacy.systemInstruction.trim().length > 0
        ) {
          legacyPrompt = parsedLegacy.systemInstruction;
        }
      }
    } catch {
      // Ignore corrupt legacy storage
    }
  }

  const starterState = (): PersonaStoreState => {
    const personas = createStarterPersonas(legacyPrompt);
    return {
      personas,
      activePersonaId: personas[0].id,
    };
  };

  if (!target) {
    return starterState();
  }

  try {
    const raw = target.getItem(PERSONAS_STORAGE_KEY);
    if (!raw) {
      return starterState();
    }
    const parsed = JSON.parse(raw) as Partial<PersonaStoreState>;
    const sanitized = Array.isArray(parsed.personas)
      ? parsed.personas
          .map((item, idx) => sanitizePersona(item, idx))
          .filter((item): item is Persona => item !== null)
      : [];

    if (sanitized.length === 0) {
      return starterState();
    }

    const activeValid = sanitized.some((p) => p.id === parsed.activePersonaId);
    return {
      personas: sanitized,
      activePersonaId: activeValid ? parsed.activePersonaId! : sanitized[0].id,
    };
  } catch {
    return starterState();
  }
}

export function savePersonaStore(
  state: PersonaStoreState,
  storage?: StorageLike | null
): PersonaStoreState {
  const target = getTargetStorage(storage);
  if (target) {
    try {
      target.setItem(PERSONAS_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return state;
}

let personaIdSeq = 0;

function generatePersonaId(name: string): string {
  personaIdSeq += 1;
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 20);
  return `persona-${slug || 'custom'}-${Date.now()}-${personaIdSeq}`;
}

export function createPersonaInStore(
  state: PersonaStoreState,
  input: PersonaDraftInput
): PersonaStoreState {
  const trimmedName = input.name.trim() || 'New Persona';
  const avatarIcon = sanitizeAvatarIcon(input.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(input.avatarImageUrl);
  const groupName = normalizePersonaGroupName(input.groupName);
  const sidebarNote = normalizePersonaSidebarNote(input.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(input.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(input.thinkingLevel);
  const voiceFx = toNullableVoiceFx(input.voiceFx);
  const nextPersona: Persona = {
    id: generatePersonaId(trimmedName),
    name: trimmedName,
    avatarColor: /^#[0-9a-fA-F]{6}$/.test(input.avatarColor)
      ? input.avatarColor
      : AVATAR_COLOR_OPTIONS[0].hex,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    ...(input.isLocked === true ? { isLocked: true } : {}),
    voiceName: isValidVoiceName(input.voiceName) ? input.voiceName : 'Aoede',
    mode: normalizePersonaMode(input.mode),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    systemInstruction:
      input.systemInstruction.trim().length > 0
        ? input.systemInstruction
        : DEFAULT_SYSTEM_INSTRUCTIONS,
    captions: [],
    resumptionHandle: null,
    createdAt: new Date().toISOString(),
  };

  return {
    personas: [...state.personas, nextPersona],
    activePersonaId: nextPersona.id,
  };
}

export function updatePersonaInStore(
  state: PersonaStoreState,
  id: string,
  patch: Partial<Omit<Persona, 'id'>>
): PersonaStoreState {
  return {
    ...state,
    personas: state.personas.map((persona) => {
      if (persona.id !== id) return persona;
      const nextCaptions = patch.captions !== undefined ? patch.captions : persona.captions;
      const nextLastMessageAt =
        patch.lastMessageAt !== undefined
          ? patch.lastMessageAt
          : patch.captions !== undefined
            ? deriveLatestSpokenIso(nextCaptions)
            : persona.lastMessageAt;
      const nextPinned =
        patch.pinned !== undefined ? Boolean(patch.pinned) : persona.pinned;
      const nextUpdatedAt =
        patch.updatedAt !== undefined ? patch.updatedAt : persona.updatedAt;
      const nextCreatedAt =
        patch.createdAt !== undefined ? patch.createdAt : persona.createdAt;
      const nextSortOrder =
        patch.sortOrder !== undefined ? patch.sortOrder : persona.sortOrder;
      const nextAvatarIcon =
        patch.avatarIcon !== undefined
          ? sanitizeAvatarIcon(patch.avatarIcon)
          : (persona.avatarIcon ?? null);
      const nextAvatarImageUrl =
        patch.avatarImageUrl !== undefined
          ? sanitizeAvatarImageUrl(patch.avatarImageUrl)
          : (persona.avatarImageUrl ?? null);
      const nextGroupName =
        'groupName' in patch
          ? normalizePersonaGroupName(patch.groupName)
          : normalizePersonaGroupName(persona.groupName);
      const nextSidebarNote =
        'sidebarNote' in patch
          ? normalizePersonaSidebarNote(patch.sidebarNote)
          : normalizePersonaSidebarNote(persona.sidebarNote);
      const nextVibePrompt =
        'vibePrompt' in patch
          ? normalizePersonaVibePrompt(patch.vibePrompt)
          : normalizePersonaVibePrompt(persona.vibePrompt);
      const nextThinkingLevel =
        'thinkingLevel' in patch
          ? patch.thinkingLevel === undefined
            ? toNullablePersonaThinkingLevel(persona.thinkingLevel)
            : toNullablePersonaThinkingLevel(patch.thinkingLevel)
          : toNullablePersonaThinkingLevel(persona.thinkingLevel);
      const nextVoiceFx =
        'voiceFx' in patch
          ? patch.voiceFx === undefined
            ? toNullableVoiceFx(persona.voiceFx)
            : toNullableVoiceFx(patch.voiceFx)
          : toNullableVoiceFx(persona.voiceFx);
      const nextLastCallEnd =
        'lastCallEnd' in patch
          ? patch.lastCallEnd === undefined
            ? sanitizeCallEndRecord(persona.lastCallEnd)
            : sanitizeCallEndRecord(patch.lastCallEnd)
          : sanitizeCallEndRecord(persona.lastCallEnd);
      const nextIsLocked =
        typeof patch.isLocked === 'boolean' ? patch.isLocked : Boolean(persona.isLocked);

      let nextTotalMessageCount = persona.totalMessageCount;
      let nextHasOlderMessages = persona.hasOlderMessages;
      if (patch.totalMessageCount !== undefined) {
        nextTotalMessageCount = Number.isFinite(patch.totalMessageCount)
          ? Math.max(0, Math.floor(patch.totalMessageCount))
          : 0;
        if (patch.hasOlderMessages !== undefined) {
          nextHasOlderMessages = Boolean(patch.hasOlderMessages);
        }
      } else if (patch.hasOlderMessages !== undefined) {
        nextHasOlderMessages = Boolean(patch.hasOlderMessages);
      } else if (
        patch.captions !== undefined &&
        (persona.totalMessageCount !== undefined || persona.hasOlderMessages !== undefined)
      ) {
        const reconciled = reconcileTotalMessageCountOnCaptionsChange({
          prevCaptions: persona.captions,
          nextCaptions,
          prevTotalMessageCount: persona.totalMessageCount,
          prevHasOlderMessages: persona.hasOlderMessages,
        });
        nextTotalMessageCount = reconciled.totalMessageCount;
        nextHasOlderMessages = reconciled.hasOlderMessages;
      }

      const updated: Persona = {
        ...persona,
        name:
          typeof patch.name === 'string' && patch.name.trim().length > 0
            ? patch.name.trim()
            : persona.name,
        avatarColor:
          typeof patch.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.avatarColor)
            ? patch.avatarColor
            : persona.avatarColor,
        voiceName:
          patch.voiceName !== undefined && isValidVoiceName(patch.voiceName)
            ? patch.voiceName
            : persona.voiceName,
        mode:
          patch.mode !== undefined
            ? normalizePersonaMode(patch.mode)
            : persona.mode,
        systemInstruction:
          typeof patch.systemInstruction === 'string' && patch.systemInstruction.trim().length > 0
            ? patch.systemInstruction
            : persona.systemInstruction,
        captions: nextCaptions,
        ...(nextTotalMessageCount !== undefined
          ? { totalMessageCount: nextTotalMessageCount }
          : {}),
        ...(nextHasOlderMessages !== undefined
          ? { hasOlderMessages: nextHasOlderMessages }
          : {}),
        resumptionHandle:
          patch.resumptionHandle !== undefined
            ? patch.resumptionHandle
            : persona.resumptionHandle,
        ...(nextPinned !== undefined ? { pinned: nextPinned } : {}),
        ...(nextLastMessageAt !== undefined ? { lastMessageAt: nextLastMessageAt } : {}),
        ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
        ...(nextCreatedAt !== undefined ? { createdAt: nextCreatedAt } : {}),
        ...(nextSortOrder !== undefined ? { sortOrder: nextSortOrder } : {}),
      };
      if (nextAvatarIcon) {
        updated.avatarIcon = nextAvatarIcon;
      } else {
        delete updated.avatarIcon;
      }
      if (nextAvatarImageUrl) {
        updated.avatarImageUrl = nextAvatarImageUrl;
      } else {
        delete updated.avatarImageUrl;
      }
      if (nextGroupName) {
        updated.groupName = nextGroupName;
      } else {
        delete updated.groupName;
      }
      if (nextSidebarNote) {
        updated.sidebarNote = nextSidebarNote;
      } else {
        delete updated.sidebarNote;
      }
      if (nextVibePrompt) {
        updated.vibePrompt = nextVibePrompt;
      } else {
        delete updated.vibePrompt;
      }
      if (nextIsLocked) {
        updated.isLocked = true;
      } else {
        delete updated.isLocked;
      }
      if (nextThinkingLevel) {
        updated.thinkingLevel = nextThinkingLevel;
      } else {
        delete updated.thinkingLevel;
      }
      if (nextVoiceFx) {
        updated.voiceFx = nextVoiceFx;
      } else {
        delete updated.voiceFx;
      }
      if (nextLastCallEnd) {
        updated.lastCallEnd = nextLastCallEnd;
      } else {
        delete updated.lastCallEnd;
      }
      return updated;
    }),
  };
}

export interface BuildClonedPersonaOptions {
  /** Explicit clone name override; if omitted or blank, generated via `buildUniqueCloneName`. */
  name?: string;
  /** Existing persona names used for case-insensitive collision checks when generating a clone name. */
  existingNames?: Iterable<string>;
  /** Optional explicit id override (defaults to a newly generated persona id). */
  id?: string;
  /** Optional explicit sortOrder for the clone. */
  sortOrder?: number;
  /** Optional ISO timestamp override for `createdAt` / `updatedAt`. */
  createdAt?: string;
}

/**
 * Generates a unique clone name such as `<Name> (Copy)`, `<Name> (Copy 2)`, `<Name> (Copy 3)`, etc.
 * Uses trimmed, case-insensitive collision checks against `existingNames` and respects `maxLength`.
 */
export function buildUniqueCloneName(
  baseName: string,
  existingNames: Iterable<string> = [],
  maxLength: number = MAX_PERSONA_NAME_CHARS
): string {
  const safeMax = Number.isFinite(maxLength)
    ? Math.max(12, Math.floor(maxLength))
    : MAX_PERSONA_NAME_CHARS;
  const trimmedBase =
    typeof baseName === 'string' ? baseName.trim().replace(/\s+/g, ' ') : '';
  const strippedStem = trimmedBase.replace(/\s*\(copy(?:\s+\d+)?\)\s*$/i, '').trim();
  const rootName = strippedStem || trimmedBase || 'Persona';

  const normalizedExisting = new Set<string>();
  for (const name of existingNames) {
    if (typeof name !== 'string') continue;
    const normalized = name.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normalized) {
      normalizedExisting.add(normalized);
    }
  }

  const formatCandidate = (copyIndex: number): string => {
    const suffix = copyIndex === 1 ? ' (Copy)' : ` (Copy ${copyIndex})`;
    const maxStemLen = Math.max(1, safeMax - suffix.length);
    const stem =
      rootName.length > maxStemLen
        ? rootName.slice(0, maxStemLen).trimEnd() || rootName.slice(0, maxStemLen)
        : rootName;
    return `${stem}${suffix}`;
  };

  let copyIndex = 1;
  while (copyIndex < 10_000) {
    const candidate = formatCandidate(copyIndex);
    if (!normalizedExisting.has(candidate.toLowerCase())) {
      return candidate;
    }
    copyIndex += 1;
  }

  return formatCandidate(copyIndex);
}

/**
 * Builds a clean cloned Persona copying config fields (`systemInstruction`, `voiceName`, `mode`,
 * `avatarColor`, `avatarIcon`, `avatarImageUrl`) while starting with an empty transcript and zero counts.
 * Never mutates `source`.
 */
export function buildClonedPersona(
  source: Persona,
  options: BuildClonedPersonaOptions = {}
): Persona {
  const requestedName =
    typeof options.name === 'string' ? options.name.trim().replace(/\s+/g, ' ') : '';
  const name = requestedName
    ? requestedName.slice(0, MAX_PERSONA_NAME_CHARS)
    : buildUniqueCloneName(source.name, options.existingNames ?? []);

  const avatarColor = /^#[0-9a-fA-F]{6}$/.test(source.avatarColor)
    ? source.avatarColor
    : AVATAR_COLOR_OPTIONS[0].hex;
  const avatarIcon = sanitizeAvatarIcon(source.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(source.avatarImageUrl);
  const groupName = normalizePersonaGroupName(source.groupName);
  const sidebarNote = normalizePersonaSidebarNote(source.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(source.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(source.thinkingLevel);
  const voiceFx = toNullableVoiceFx(source.voiceFx);
  const voiceName: GeminiLiveVoiceName = isValidVoiceName(source.voiceName)
    ? source.voiceName
    : 'Aoede';
  const mode = normalizePersonaMode(source.mode);
  const systemInstruction =
    typeof source.systemInstruction === 'string' && source.systemInstruction.trim().length > 0
      ? source.systemInstruction
      : DEFAULT_SYSTEM_INSTRUCTIONS;
  const nowIso =
    typeof options.createdAt === 'string' && Number.isFinite(Date.parse(options.createdAt))
      ? options.createdAt
      : new Date().toISOString();
  const id =
    typeof options.id === 'string' && options.id.trim().length > 0
      ? options.id.trim()
      : generatePersonaId(name);

  return {
    id,
    name,
    avatarColor,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    isLocked: false,
    voiceName,
    mode,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    systemInstruction,
    captions: [],
    totalMessageCount: 0,
    hasOlderMessages: false,
    resumptionHandle: null,
    pinned: false,
    lastMessageAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...(typeof options.sortOrder === 'number' && Number.isFinite(options.sortOrder)
      ? { sortOrder: Math.floor(options.sortOrder) }
      : {}),
  };
}

/**
 * Inserts a newly cloned persona into the store (right after `afterSourceId` when present,
 * otherwise at the end) and switches `activePersonaId` to the clone.
 */
export function insertClonedPersonaInStore(
  state: PersonaStoreState,
  clonedPersona: Persona,
  afterSourceId?: string | null
): PersonaStoreState {
  const withoutExisting = state.personas.filter((p) => p.id !== clonedPersona.id);
  const sourceIdx = afterSourceId
    ? withoutExisting.findIndex((p) => p.id === afterSourceId)
    : -1;
  const nextList =
    sourceIdx >= 0
      ? [
          ...withoutExisting.slice(0, sourceIdx + 1),
          clonedPersona,
          ...withoutExisting.slice(sourceIdx + 1),
        ]
      : [...withoutExisting, clonedPersona];

  return {
    personas: nextList,
    activePersonaId: clonedPersona.id,
  };
}

export function duplicatePersonaInStore(
  state: PersonaStoreState,
  id: string
): PersonaStoreState {
  const source = state.personas.find((p) => p.id === id);
  if (!source) return state;

  const copyName = `${source.name} Copy`;
  const groupName = normalizePersonaGroupName(source.groupName);
  const sidebarNote = normalizePersonaSidebarNote(source.sidebarNote);
  const vibePrompt = normalizePersonaVibePrompt(source.vibePrompt);
  const thinkingLevel = toNullablePersonaThinkingLevel(source.thinkingLevel);
  const voiceFx = toNullableVoiceFx(source.voiceFx);
  const cloned: Persona = {
    id: generatePersonaId(copyName),
    name: copyName,
    avatarColor: source.avatarColor,
    ...(source.avatarIcon ? { avatarIcon: source.avatarIcon } : {}),
    ...(source.avatarImageUrl ? { avatarImageUrl: source.avatarImageUrl } : {}),
    ...(groupName ? { groupName } : {}),
    ...(sidebarNote ? { sidebarNote } : {}),
    ...(vibePrompt ? { vibePrompt } : {}),
    isLocked: false,
    voiceName: source.voiceName,
    mode: source.mode,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(voiceFx ? { voiceFx } : {}),
    systemInstruction: source.systemInstruction,
    captions: [],
    resumptionHandle: null,
    createdAt: new Date().toISOString(),
  };

  const sourceIdx = state.personas.findIndex((p) => p.id === id);
  const nextList = [
    ...state.personas.slice(0, sourceIdx + 1),
    cloned,
    ...state.personas.slice(sourceIdx + 1),
  ];

  return {
    personas: nextList,
    activePersonaId: cloned.id,
  };
}

export function deletePersonaInStore(
  state: PersonaStoreState,
  id: string
): PersonaStoreState {
  // Always keep at least one persona available
  if (state.personas.length <= 1) {
    return state;
  }
  const filtered = state.personas.filter((p) => p.id !== id);
  if (filtered.length === state.personas.length) {
    return state;
  }
  const nextActive =
    state.activePersonaId === id ? filtered[0].id : state.activePersonaId;

  return {
    personas: filtered,
    activePersonaId: nextActive,
  };
}

export function clearPersonaChatInStore(
  state: PersonaStoreState,
  id: string
): PersonaStoreState {
  return updatePersonaInStore(state, id, {
    captions: [],
    totalMessageCount: 0,
    hasOlderMessages: false,
    resumptionHandle: null,
    lastMessageAt: null,
  });
}

export function getActivePersona(state: PersonaStoreState): Persona {
  return state.personas.find((p) => p.id === state.activePersonaId) ?? state.personas[0];
}
