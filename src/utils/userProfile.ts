/**
 * Pure, Node- and DOM-free helpers for User Profile appearance (avatar & accent color)
 * and password validation (reused by both the Account tab UI and backend auth routes).
 */
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from './personaAvatar.ts';
import type { PersonaAvatarIconId } from './personaAvatar.ts';

export type UserAvatarType = 'letter' | 'icon' | 'image';

export interface UserProfileAppearance {
  avatarType: UserAvatarType;
  avatarValue: string | null;
  accentColor: string | null;
}

export const DEFAULT_USER_PROFILE: UserProfileAppearance = {
  avatarType: 'letter',
  avatarValue: null,
  accentColor: null,
};

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export type NewPasswordValidationResult =
  | { ok: true; password: string }
  | { ok: false; error: string };

export type PasswordChangeValidationResult =
  | { ok: true; currentPassword: string; newPassword: string }
  | { ok: false; error: string };

const STRICT_HEX_6_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Normalizes a user accent color strictly to uppercase `#RRGGBB`, or `null` when unset/invalid.
 */
export function sanitizeUserAccentColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !STRICT_HEX_6_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

/**
 * Returns true if the user passed a non-empty accent color string that isn't a valid `#RRGGBB` hex.
 */
export function isInvalidUserAccentColorInput(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !STRICT_HEX_6_RE.test(trimmed);
}

export function normalizeUserAvatarType(value: unknown): UserAvatarType {
  if (value === 'icon' || value === 'image' || value === 'letter') {
    return value;
  }
  return 'letter';
}

/**
 * Validates and sanitizes a user avatar pair (`type` + `value`).
 * - `letter` -> `{ avatarType: 'letter', avatarValue: null }`
 * - `icon`   -> validated via `sanitizeAvatarIcon`
 * - `image`  -> validated via `sanitizeAvatarImageUrl` (JPEG/WebP/PNG base64 <= 60 KB decoded)
 */
export function sanitizeUserAvatar(input: {
  type?: unknown;
  value?: unknown;
}): { avatarType: UserAvatarType; avatarValue: string | null } {
  const rawType = typeof input.type === 'string' ? input.type.trim().toLowerCase() : '';
  const type = normalizeUserAvatarType(rawType);

  if (type === 'icon') {
    const icon = sanitizeAvatarIcon(input.value);
    if (icon) {
      return { avatarType: 'icon', avatarValue: icon };
    }
    return { avatarType: 'letter', avatarValue: null };
  }

  if (type === 'image') {
    const imageUrl = sanitizeAvatarImageUrl(input.value);
    if (imageUrl) {
      return { avatarType: 'image', avatarValue: imageUrl };
    }
    return { avatarType: 'letter', avatarValue: null };
  }

  return { avatarType: 'letter', avatarValue: null };
}

/**
 * Detects an explicitly submitted `image` avatar whose payload is invalid, wrong MIME type,
 * or exceeds the 60 KB decoded budget so `PUT /api/settings` can return HTTP 400 cleanly.
 */
export function isOversizedOrInvalidUserAvatarImage(type: unknown, value: unknown): boolean {
  if (typeof type !== 'string' || type.trim().toLowerCase() !== 'image') {
    return false;
  }
  if (typeof value !== 'string' || !value.trim()) {
    return true;
  }
  return sanitizeAvatarImageUrl(value) === null;
}

export function sanitizeUserProfileAppearance(raw?: {
  userAvatarType?: unknown;
  userAvatarValue?: unknown;
  userAccentColor?: unknown;
  avatarType?: unknown;
  avatarValue?: unknown;
  accentColor?: unknown;
} | null): UserProfileAppearance {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_PROFILE };
  }
  const avatar = sanitizeUserAvatar({
    type: raw.avatarType !== undefined ? raw.avatarType : raw.userAvatarType,
    value: raw.avatarValue !== undefined ? raw.avatarValue : raw.userAvatarValue,
  });
  const accentColor = sanitizeUserAccentColor(
    raw.accentColor !== undefined ? raw.accentColor : raw.userAccentColor
  );
  return {
    avatarType: avatar.avatarType,
    avatarValue: avatar.avatarValue,
    accentColor,
  };
}

/**
 * Returns true if the user has customized either their avatar (icon/image) or accent color.
 */
export function hasCustomUserProfileAppearance(
  profile: UserProfileAppearance | null | undefined
): boolean {
  if (!profile) return false;
  if (profile.accentColor !== null) return true;
  if (profile.avatarType === 'icon' && profile.avatarValue) return true;
  if (profile.avatarType === 'image' && profile.avatarValue) return true;
  return false;
}

/**
 * Extracts typed icon/image props compatible with `<PersonaAvatar />`.
 */
export function toPersonaAvatarProps(profile: UserProfileAppearance | null | undefined): {
  avatarIcon: PersonaAvatarIconId | null;
  avatarImageUrl: string | null;
} {
  if (!profile) {
    return { avatarIcon: null, avatarImageUrl: null };
  }
  if (profile.avatarType === 'icon') {
    return {
      avatarIcon: sanitizeAvatarIcon(profile.avatarValue),
      avatarImageUrl: null,
    };
  }
  if (profile.avatarType === 'image') {
    return {
      avatarIcon: null,
      avatarImageUrl: sanitizeAvatarImageUrl(profile.avatarValue),
    };
  }
  return { avatarIcon: null, avatarImageUrl: null };
}

/**
 * Validates a new password using the same length rules as account registration.
 */
export function validateNewPassword(rawPassword: unknown): NewPasswordValidationResult {
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  if (password.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
    };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return {
      ok: false,
      error: `Password is too long (max ${PASSWORD_MAX_LENGTH} characters).`,
    };
  }
  return { ok: true, password };
}

/**
 * Validates a Change Password submission. Reused identically on client & server.
 * When `confirmPassword` is omitted (undefined), confirmation equality is skipped.
 */
export function validatePasswordChange(input: {
  currentPassword: unknown;
  newPassword: unknown;
  confirmPassword?: unknown;
}): PasswordChangeValidationResult {
  const currentPassword =
    typeof input.currentPassword === 'string' ? input.currentPassword : '';
  if (!currentPassword) {
    return { ok: false, error: 'Enter your current password.' };
  }

  const newCheck = validateNewPassword(input.newPassword);
  if (!newCheck.ok) {
    return newCheck;
  }

  if (input.confirmPassword !== undefined) {
    const confirmPassword =
      typeof input.confirmPassword === 'string' ? input.confirmPassword : '';
    if (confirmPassword !== newCheck.password) {
      return { ok: false, error: 'New passwords do not match.' };
    }
  }

  if (newCheck.password === currentPassword) {
    return {
      ok: false,
      error: 'New password must be different from your current password.',
    };
  }

  return {
    ok: true,
    currentPassword,
    newPassword: newCheck.password,
  };
}
