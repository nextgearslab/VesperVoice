import {
  DEFAULT_LIVE_MODEL_ID,
  DEFAULT_SYSTEM_INSTRUCTIONS,
  normalizeLiveModelId,
} from '../constants/defaultPrompt.ts';
import type { LiveModelId } from '../constants/defaultPrompt.ts';
import {
  sanitizeUserAccentColor,
  sanitizeUserAvatar,
} from './userProfile.ts';
import type { UserAvatarType } from './userProfile.ts';

export const SETTINGS_STORAGE_KEY = 'vesper_voice_settings_v1';

export type VoiceEngineMode = 'live1' | 'duplex1';

export const DEFAULT_VOICE_MODE: VoiceEngineMode = 'live1';

export function normalizeVoiceMode(value: unknown): VoiceEngineMode {
  return value === 'duplex1' ? 'duplex1' : 'live1';
}

export interface VoiceSettings {
  customApiKey: string;
  systemInstruction: string;
  liveModel?: LiveModelId;
  voiceMode?: VoiceEngineMode;
  micDeviceId?: string;
  googleSearchEnabled?: boolean;
  pushToTalkEnabled?: boolean;
  callChimesEnabled?: boolean;
  alwaysShowTelemetry?: boolean;
  todayArcEnabled?: boolean;
  todayArcMidCallRefreshEnabled?: boolean;
  snowfallEnabled?: boolean;
  muteKeepaliveEnabled?: boolean;
  aiVolume?: number;
  userAvatarType?: UserAvatarType;
  userAvatarValue?: string | null;
  userAccentColor?: string | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const AI_VOLUME_MIN = 0;
export const AI_VOLUME_MAX = 1.5;
export const AI_VOLUME_DEFAULT = 1;

export function clampAiVolume(value: unknown, fallback = AI_VOLUME_DEFAULT): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(AI_VOLUME_MIN, Math.min(AI_VOLUME_MAX, Math.round(value * 100) / 100));
}

export function getDefaultVoiceSettings(): VoiceSettings {
  return {
    customApiKey: '',
    systemInstruction: DEFAULT_SYSTEM_INSTRUCTIONS,
    liveModel: DEFAULT_LIVE_MODEL_ID,
    voiceMode: DEFAULT_VOICE_MODE,
    micDeviceId: '',
    googleSearchEnabled: false,
    pushToTalkEnabled: false,
    callChimesEnabled: true,
    alwaysShowTelemetry: false,
    todayArcEnabled: true,
    todayArcMidCallRefreshEnabled: false,
    snowfallEnabled: true,
    muteKeepaliveEnabled: true,
    aiVolume: 1,
    userAvatarType: 'letter',
    userAvatarValue: null,
    userAccentColor: null,
  };
}

export function loadVoiceSettings(storage?: StorageLike | null): VoiceSettings {
  const fallback = getDefaultVoiceSettings();
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  if (!target) {
    return fallback;
  }

  try {
    const raw = target.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    const avatar = sanitizeUserAvatar({
      type: parsed.userAvatarType,
      value: parsed.userAvatarValue,
    });
    return {
      customApiKey: typeof parsed.customApiKey === 'string' ? parsed.customApiKey : '',
      systemInstruction:
        typeof parsed.systemInstruction === 'string' && parsed.systemInstruction.trim().length > 0
          ? parsed.systemInstruction
          : DEFAULT_SYSTEM_INSTRUCTIONS,
      liveModel: normalizeLiveModelId(parsed.liveModel),
      voiceMode: normalizeVoiceMode(parsed.voiceMode),
      micDeviceId: typeof parsed.micDeviceId === 'string' ? parsed.micDeviceId.trim() : '',
      googleSearchEnabled:
        typeof parsed.googleSearchEnabled === 'boolean' ? parsed.googleSearchEnabled : false,
      pushToTalkEnabled:
        typeof parsed.pushToTalkEnabled === 'boolean' ? parsed.pushToTalkEnabled : false,
      callChimesEnabled:
        typeof parsed.callChimesEnabled === 'boolean' ? parsed.callChimesEnabled : true,
      alwaysShowTelemetry:
        typeof parsed.alwaysShowTelemetry === 'boolean' ? parsed.alwaysShowTelemetry : false,
      todayArcEnabled:
        typeof parsed.todayArcEnabled === 'boolean' ? parsed.todayArcEnabled : true,
      todayArcMidCallRefreshEnabled:
        typeof parsed.todayArcMidCallRefreshEnabled === 'boolean'
          ? parsed.todayArcMidCallRefreshEnabled
          : false,
      snowfallEnabled:
        typeof parsed.snowfallEnabled === 'boolean' ? parsed.snowfallEnabled : true,
      muteKeepaliveEnabled:
        typeof parsed.muteKeepaliveEnabled === 'boolean' ? parsed.muteKeepaliveEnabled : true,
      aiVolume: clampAiVolume(parsed.aiVolume, AI_VOLUME_DEFAULT),
      userAvatarType: avatar.avatarType,
      userAvatarValue: avatar.avatarValue,
      userAccentColor: sanitizeUserAccentColor(parsed.userAccentColor),
    };
  } catch {
    return fallback;
  }
}

export function saveVoiceSettings(
  settings: VoiceSettings,
  storage?: StorageLike | null
): VoiceSettings {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;

  // Preserve unspecified optional fields from existing storage so partial saves don't reset prefs
  const existing = loadVoiceSettings(target);

  const normalized: VoiceSettings = {
    customApiKey: settings.customApiKey.trim(),
    systemInstruction:
      settings.systemInstruction.trim().length > 0
        ? settings.systemInstruction
        : DEFAULT_SYSTEM_INSTRUCTIONS,
    liveModel:
      settings.liveModel !== undefined
        ? normalizeLiveModelId(settings.liveModel)
        : normalizeLiveModelId(existing.liveModel),
    voiceMode:
      settings.voiceMode !== undefined
        ? normalizeVoiceMode(settings.voiceMode)
        : normalizeVoiceMode(existing.voiceMode),
    micDeviceId:
      settings.micDeviceId !== undefined
        ? settings.micDeviceId.trim()
        : (existing.micDeviceId ?? ''),
    googleSearchEnabled:
      settings.googleSearchEnabled !== undefined
        ? Boolean(settings.googleSearchEnabled)
        : (existing.googleSearchEnabled ?? false),
    pushToTalkEnabled:
      settings.pushToTalkEnabled !== undefined
        ? Boolean(settings.pushToTalkEnabled)
        : (existing.pushToTalkEnabled ?? false),
    callChimesEnabled:
      settings.callChimesEnabled !== undefined
        ? Boolean(settings.callChimesEnabled)
        : (existing.callChimesEnabled ?? true),
    alwaysShowTelemetry:
      settings.alwaysShowTelemetry !== undefined
        ? Boolean(settings.alwaysShowTelemetry)
        : (existing.alwaysShowTelemetry ?? false),
    todayArcEnabled:
      settings.todayArcEnabled !== undefined
        ? Boolean(settings.todayArcEnabled)
        : (existing.todayArcEnabled ?? true),
    todayArcMidCallRefreshEnabled:
      settings.todayArcMidCallRefreshEnabled !== undefined
        ? Boolean(settings.todayArcMidCallRefreshEnabled)
        : (existing.todayArcMidCallRefreshEnabled ?? false),
    snowfallEnabled:
      settings.snowfallEnabled !== undefined
        ? Boolean(settings.snowfallEnabled)
        : (existing.snowfallEnabled ?? true),
    muteKeepaliveEnabled:
      settings.muteKeepaliveEnabled !== undefined
        ? Boolean(settings.muteKeepaliveEnabled)
        : (existing.muteKeepaliveEnabled ?? true),
    aiVolume:
      settings.aiVolume !== undefined
        ? clampAiVolume(settings.aiVolume, AI_VOLUME_DEFAULT)
        : clampAiVolume(existing.aiVolume, AI_VOLUME_DEFAULT),
    ...(() => {
      const hasAvatarPatch =
        settings.userAvatarType !== undefined || settings.userAvatarValue !== undefined;
      const sanitizedAvatar = hasAvatarPatch
        ? sanitizeUserAvatar({
            type:
              settings.userAvatarType !== undefined
                ? settings.userAvatarType
                : existing.userAvatarType,
            value:
              settings.userAvatarValue !== undefined
                ? settings.userAvatarValue
                : existing.userAvatarValue,
          })
        : sanitizeUserAvatar({
            type: existing.userAvatarType,
            value: existing.userAvatarValue,
          });
      return {
        userAvatarType: sanitizedAvatar.avatarType,
        userAvatarValue: sanitizedAvatar.avatarValue,
        userAccentColor:
          settings.userAccentColor !== undefined
            ? sanitizeUserAccentColor(settings.userAccentColor)
            : sanitizeUserAccentColor(existing.userAccentColor),
      };
    })(),
  };

  if (target) {
    try {
      target.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }

  return normalized;
}
