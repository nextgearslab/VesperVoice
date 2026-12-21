import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_AVATAR_IMAGE_BYTES } from './personaAvatar.ts';
import {
  DEFAULT_USER_PROFILE,
  hasCustomUserProfileAppearance,
  isInvalidUserAccentColorInput,
  isOversizedOrInvalidUserAvatarImage,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  sanitizeUserAccentColor,
  sanitizeUserAvatar,
  sanitizeUserProfileAppearance,
  toPersonaAvatarProps,
  validateNewPassword,
  validatePasswordChange,
} from './userProfile.ts';

function makeValidDataUrl(mime: 'image/png' | 'image/jpeg' | 'image/webp', byteLen = 32): string {
  return `data:${mime};base64,${Buffer.alloc(byteLen, 0xab).toString('base64')}`;
}

test('sanitizeUserAccentColor normalizes valid 6-digit hex and rejects invalid values', () => {
  assert.equal(sanitizeUserAccentColor('#5865f2'), '#5865F2');
  assert.equal(sanitizeUserAccentColor('  #ec4899  '), '#EC4899');
  assert.equal(sanitizeUserAccentColor('#0D9488'), '#0D9488');

  assert.equal(sanitizeUserAccentColor(''), null);
  assert.equal(sanitizeUserAccentColor(null), null);
  assert.equal(sanitizeUserAccentColor(undefined), null);
  assert.equal(sanitizeUserAccentColor('#fff'), null);
  assert.equal(sanitizeUserAccentColor('blue'), null);
  assert.equal(sanitizeUserAccentColor('#12345'), null);
  assert.equal(sanitizeUserAccentColor('#GGGGGG'), null);
  assert.equal(sanitizeUserAccentColor(123), null);

  assert.equal(isInvalidUserAccentColorInput(undefined), false);
  assert.equal(isInvalidUserAccentColorInput(null), false);
  assert.equal(isInvalidUserAccentColorInput(''), false);
  assert.equal(isInvalidUserAccentColorInput('#5865f2'), false);
  assert.equal(isInvalidUserAccentColorInput('red'), true);
  assert.equal(isInvalidUserAccentColorInput('#abc'), true);
  assert.equal(isInvalidUserAccentColorInput(42), true);
});

test('sanitizeUserAvatar handles letter, icon, valid image, and rejects SVG/URL/oversized payloads', () => {
  assert.deepEqual(sanitizeUserAvatar({ type: 'letter', value: 'anything' }), {
    avatarType: 'letter',
    avatarValue: null,
  });

  assert.deepEqual(sanitizeUserAvatar({ type: 'icon', value: 'sparkles' }), {
    avatarType: 'icon',
    avatarValue: 'sparkles',
  });

  // Invalid icon gracefully falls back to letter
  assert.deepEqual(sanitizeUserAvatar({ type: 'icon', value: 'not-an-icon' }), {
    avatarType: 'letter',
    avatarValue: null,
  });

  // Valid PNG/JPEG/WebP under 60 KB
  for (const mime of ['image/png', 'image/jpeg', 'image/webp'] as const) {
    const url = makeValidDataUrl(mime, 64);
    assert.deepEqual(sanitizeUserAvatar({ type: 'image', value: url }), {
      avatarType: 'image',
      avatarValue: url,
    });
    assert.equal(isOversizedOrInvalidUserAvatarImage('image', url), false);
  }

  // Reject SVG, external URLs, malformed base64, and > 60 KB decoded payloads
  const svgUrl = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;
  const externalUrl = 'https://example.com/avatar.png';
  const oversizedUrl = makeValidDataUrl('image/jpeg', MAX_AVATAR_IMAGE_BYTES + 128);

  for (const bad of [svgUrl, externalUrl, oversizedUrl, '', 'data:image/png;base64,short']) {
    assert.deepEqual(sanitizeUserAvatar({ type: 'image', value: bad }), {
      avatarType: 'letter',
      avatarValue: null,
    });
    assert.equal(isOversizedOrInvalidUserAvatarImage('image', bad), true);
  }

  assert.equal(isOversizedOrInvalidUserAvatarImage('letter', badOrNull()), false);
  assert.equal(isOversizedOrInvalidUserAvatarImage('icon', 'sparkles'), false);
});

function badOrNull(): null {
  return null;
}

test('hasCustomUserProfileAppearance and toPersonaAvatarProps reflect customization accurately', () => {
  assert.equal(hasCustomUserProfileAppearance(DEFAULT_USER_PROFILE), false);
  assert.equal(hasCustomUserProfileAppearance(null), false);

  const colored = sanitizeUserProfileAppearance({
    userAvatarType: 'letter',
    userAvatarValue: null,
    userAccentColor: '#23a55a',
  });
  assert.equal(hasCustomUserProfileAppearance(colored), true);
  assert.deepEqual(toPersonaAvatarProps(colored), {
    avatarIcon: null,
    avatarImageUrl: null,
  });

  const iconProfile = sanitizeUserProfileAppearance({
    avatarType: 'icon',
    avatarValue: 'rocket',
    accentColor: null,
  });
  assert.equal(hasCustomUserProfileAppearance(iconProfile), true);
  assert.deepEqual(toPersonaAvatarProps(iconProfile), {
    avatarIcon: 'rocket',
    avatarImageUrl: null,
  });

  const imgUrl = makeValidDataUrl('image/webp', 48);
  const imgProfile = sanitizeUserProfileAppearance({
    avatarType: 'image',
    avatarValue: imgUrl,
    accentColor: '#ec4899',
  });
  assert.equal(hasCustomUserProfileAppearance(imgProfile), true);
  assert.deepEqual(toPersonaAvatarProps(imgProfile), {
    avatarIcon: null,
    avatarImageUrl: imgUrl,
  });
});

test('validateNewPassword enforces min 8 and max 128 characters', () => {
  assert.equal(validateNewPassword('').ok, false);
  assert.equal(validateNewPassword('a'.repeat(PASSWORD_MIN_LENGTH - 1)).ok, false);
  assert.equal(validateNewPassword('a'.repeat(PASSWORD_MAX_LENGTH + 1)).ok, false);

  const valid = validateNewPassword('super-secret-123');
  assert.deepEqual(valid, { ok: true, password: 'super-secret-123' });

  const exactMax = validateNewPassword('x'.repeat(PASSWORD_MAX_LENGTH));
  assert.equal(exactMax.ok, true);
});

test('validatePasswordChange checks current, length, confirmation match, and difference', () => {
  assert.equal(
    validatePasswordChange({
      currentPassword: '',
      newPassword: 'new-password-123',
      confirmPassword: 'new-password-123',
    }).ok,
    false
  );

  assert.equal(
    validatePasswordChange({
      currentPassword: 'old-password-123',
      newPassword: 'short',
      confirmPassword: 'short',
    }).ok,
    false
  );

  const mismatch = validatePasswordChange({
    currentPassword: 'old-password-123',
    newPassword: 'new-password-123',
    confirmPassword: 'different-password',
  });
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.match(mismatch.error, /match/i);
  }

  const same = validatePasswordChange({
    currentPassword: 'same-password-123',
    newPassword: 'same-password-123',
    confirmPassword: 'same-password-123',
  });
  assert.equal(same.ok, false);
  if (!same.ok) {
    assert.match(same.error, /different/i);
  }

  // Omitting confirmPassword skips confirm check (useful for API callers)
  assert.deepEqual(
    validatePasswordChange({
      currentPassword: 'old-password-123',
      newPassword: 'new-password-456',
    }),
    {
      ok: true,
      currentPassword: 'old-password-123',
      newPassword: 'new-password-456',
    }
  );

  assert.deepEqual(
    validatePasswordChange({
      currentPassword: 'old-password-123',
      newPassword: 'new-password-456',
      confirmPassword: 'new-password-456',
    }),
    {
      ok: true,
      currentPassword: 'old-password-123',
      newPassword: 'new-password-456',
    }
  );
});
