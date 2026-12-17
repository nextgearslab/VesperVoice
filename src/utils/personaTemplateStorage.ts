import { DEFAULT_SYSTEM_INSTRUCTIONS } from '../constants/defaultPrompt.ts';
import { AVATAR_COLOR_OPTIONS, isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import type { PersonaLibraryTemplate } from '../constants/personaTemplates.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from './personaAvatar.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';
import { normalizePersonaMode } from './personaStorage.ts';
import type { PersonaDraftInput, PersonaMode } from './personaStorage.ts';
import type { StorageLike } from './settingsStorage.ts';

export const CUSTOM_PERSONA_TEMPLATES_STORAGE_KEY = 'vesper_custom_persona_templates_v1';
export const MAX_CUSTOM_PERSONA_TEMPLATES = 100;
export const MAX_TEMPLATE_TITLE_CHARS = 80;
export const MAX_TEMPLATE_NAME_CHARS = 60;
export const MAX_TEMPLATE_TAGLINE_CHARS = 180;
export const MAX_TEMPLATE_INSTRUCTION_CHARS = 64_000;

export interface CustomPersonaTemplate {
  id: string;
  title: string;
  defaultName: string;
  tagline: string;
  avatarColor: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  voiceName: GeminiLiveVoiceName;
  mode: PersonaMode;
  systemInstruction: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  isCustom: true;
}

export interface CustomPersonaTemplateInput {
  id?: string;
  title: string;
  defaultName?: string;
  tagline?: string;
  avatarColor?: string;
  avatarIcon?: PersonaAvatarIconId | null;
  avatarImageUrl?: string | null;
  voiceName?: GeminiLiveVoiceName;
  mode?: PersonaMode;
  systemInstruction?: string;
}

export type AnyPersonaTemplate = PersonaLibraryTemplate | CustomPersonaTemplate;

export function isCustomPersonaTemplate(
  template: AnyPersonaTemplate
): template is CustomPersonaTemplate {
  return 'isCustom' in template && template.isCustom === true;
}

export function generateCustomTemplateId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `ctpl-${Date.now().toString(36)}-${rand}`;
}

function cleanSingleLine(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

function sanitizeIso(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Sanitizes a raw custom template payload for both client localStorage and server REST validation.
 */
export function sanitizeCustomTemplateInput(
  raw: unknown,
  fallbackId?: string
): CustomPersonaTemplate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawTitle = cleanSingleLine(obj.title, MAX_TEMPLATE_TITLE_CHARS);
  const rawDefaultName = cleanSingleLine(obj.defaultName, MAX_TEMPLATE_NAME_CHARS);
  const title = rawTitle || rawDefaultName;
  if (!title) return null;

  const defaultName = (rawDefaultName || title).slice(0, MAX_TEMPLATE_NAME_CHARS);
  const tagline = cleanSingleLine(obj.tagline, MAX_TEMPLATE_TAGLINE_CHARS);
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 120)
      : fallbackId?.trim() || generateCustomTemplateId();
  const avatarColor =
    typeof obj.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.avatarColor)
      ? obj.avatarColor
      : AVATAR_COLOR_OPTIONS[0].hex;
  const avatarIcon = sanitizeAvatarIcon(obj.avatarIcon);
  const avatarImageUrl = sanitizeAvatarImageUrl(obj.avatarImageUrl);
  const voiceName: GeminiLiveVoiceName = isValidVoiceName(obj.voiceName) ? obj.voiceName : 'Aoede';
  const mode = normalizePersonaMode(obj.mode);
  const systemInstruction =
    typeof obj.systemInstruction === 'string' && obj.systemInstruction.trim().length > 0
      ? obj.systemInstruction.slice(0, MAX_TEMPLATE_INSTRUCTION_CHARS)
      : DEFAULT_SYSTEM_INSTRUCTIONS;
  const createdAt = sanitizeIso(obj.createdAt);
  const updatedAt = sanitizeIso(obj.updatedAt);

  return {
    id,
    title,
    defaultName,
    tagline,
    avatarColor,
    ...(avatarIcon ? { avatarIcon } : {}),
    ...(avatarImageUrl ? { avatarImageUrl } : {}),
    voiceName,
    mode,
    systemInstruction,
    createdAt,
    updatedAt,
    isCustom: true,
  };
}

/**
 * Builds a reusable template draft from any existing persona or PersonaModal form state.
 */
export function createTemplateInputFromPersona(
  persona: {
    name: string;
    avatarColor: string;
    avatarIcon?: PersonaAvatarIconId | null;
    avatarImageUrl?: string | null;
    voiceName: GeminiLiveVoiceName;
    mode?: PersonaMode;
    systemInstruction: string;
  },
  overrides?: {
    title?: string;
    tagline?: string;
  }
): CustomPersonaTemplateInput {
  const defaultName = cleanSingleLine(persona.name, MAX_TEMPLATE_NAME_CHARS) || 'Custom Persona';
  const title = cleanSingleLine(overrides?.title, MAX_TEMPLATE_TITLE_CHARS) || defaultName;
  const tagline = cleanSingleLine(overrides?.tagline, MAX_TEMPLATE_TAGLINE_CHARS);

  return {
    title,
    defaultName,
    tagline,
    avatarColor: /^#[0-9a-fA-F]{6}$/.test(persona.avatarColor)
      ? persona.avatarColor
      : AVATAR_COLOR_OPTIONS[0].hex,
    avatarIcon: sanitizeAvatarIcon(persona.avatarIcon),
    avatarImageUrl: sanitizeAvatarImageUrl(persona.avatarImageUrl),
    voiceName: isValidVoiceName(persona.voiceName) ? persona.voiceName : 'Aoede',
    mode: normalizePersonaMode(persona.mode),
    systemInstruction:
      persona.systemInstruction.trim().length > 0
        ? persona.systemInstruction.slice(0, MAX_TEMPLATE_INSTRUCTION_CHARS)
        : DEFAULT_SYSTEM_INSTRUCTIONS,
  };
}

/**
 * Converts either a built-in starter template or a user's custom template into a PersonaDraftInput
 * suitable for loading into the Persona editor or 1-click Quick Add.
 */
export function buildPersonaDraftFromTemplate(
  template: AnyPersonaTemplate,
  fallbackMode: PersonaMode = 'live'
): PersonaDraftInput {
  if (isCustomPersonaTemplate(template)) {
    return {
      name: template.defaultName || template.title,
      avatarColor: template.avatarColor,
      avatarIcon: template.avatarIcon ?? null,
      avatarImageUrl: template.avatarImageUrl ?? null,
      voiceName: template.voiceName,
      mode: template.mode ?? fallbackMode,
      systemInstruction: template.systemInstruction,
    };
  }
  return {
    name: template.defaultName,
    avatarColor: template.avatarColor,
    avatarIcon: null,
    avatarImageUrl: null,
    voiceName: template.voiceName,
    mode: fallbackMode,
    systemInstruction: template.systemInstruction,
  };
}

function getTargetStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

export function loadLocalCustomTemplates(storage?: StorageLike | null): CustomPersonaTemplate[] {
  const target = getTargetStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(CUSTOM_PERSONA_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const results: CustomPersonaTemplate[] = [];
    for (const item of parsed) {
      const clean = sanitizeCustomTemplateInput(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      results.push(clean);
      if (results.length >= MAX_CUSTOM_PERSONA_TEMPLATES) break;
    }
    return results;
  } catch {
    return [];
  }
}

export function saveLocalCustomTemplates(
  templates: CustomPersonaTemplate[],
  storage?: StorageLike | null
): CustomPersonaTemplate[] {
  const target = getTargetStorage(storage);
  if (target) {
    try {
      target.setItem(
        CUSTOM_PERSONA_TEMPLATES_STORAGE_KEY,
        JSON.stringify(templates.slice(0, MAX_CUSTOM_PERSONA_TEMPLATES))
      );
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return templates;
}

export function upsertCustomTemplateInList(
  list: CustomPersonaTemplate[],
  input: CustomPersonaTemplateInput,
  editingId?: string | null
): { templates: CustomPersonaTemplate[]; saved: CustomPersonaTemplate } {
  const nowIso = new Date().toISOString();
  const targetId = editingId?.trim() || input.id?.trim() || generateCustomTemplateId();
  const existing = list.find((t) => t.id === targetId);
  const sanitized = sanitizeCustomTemplateInput(
    {
      ...input,
      id: targetId,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    },
    targetId
  );

  if (!sanitized) {
    throw new Error('Template title is required.');
  }

  const withoutTarget = list.filter((t) => t.id !== sanitized.id);
  const nextList = [sanitized, ...withoutTarget].slice(0, MAX_CUSTOM_PERSONA_TEMPLATES);
  return { templates: nextList, saved: sanitized };
}

export function deleteCustomTemplateFromList(
  list: CustomPersonaTemplate[],
  templateId: string
): CustomPersonaTemplate[] {
  return list.filter((t) => t.id !== templateId);
}
