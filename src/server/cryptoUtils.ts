import crypto from 'node:crypto';

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

const DEV_FALLBACK_SESSION_SECRET = 'vesper-dev-insecure-session-secret-do-not-use-in-prod';

export interface RegistrationPolicyInput {
  existingUserCount: number;
  allowRegistrationEnv?: string | null;
  allowPublicRegistrationOverride?: boolean | null;
  inviteCodeValid?: boolean;
  inviteCodeError?: string | null;
}

export interface RegistrationPolicyResult {
  allowed: boolean;
  role: 'admin' | 'user';
  reason?: string;
}

export interface InviteCodeCheckRecord {
  code: string;
  maxUses: number;
  usesCount: number;
  expiresAt?: Date | string | null;
  revoked: boolean;
}

export type InviteCodeValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export type CredentialValidationResult =
  | { ok: true; username: string; normalizedUsername: string }
  | { ok: false; error: string };

/**
 * Resolves the secret used to derive the AES-256-GCM encryption key.
 * In production with DATABASE_URL configured, SESSION_SECRET is strictly required
 * so saved encrypted API keys never become unreadable across server restarts.
 */
export function resolveSessionSecret(options?: {
  envSecret?: string | null;
  hasDatabaseUrl?: boolean;
  isProduction?: boolean;
}): string {
  const envSecret =
    options?.envSecret !== undefined ? options.envSecret : process.env.SESSION_SECRET;
  const trimmed = typeof envSecret === 'string' ? envSecret.trim() : '';
  if (trimmed.length > 0) {
    return trimmed;
  }

  const hasDatabaseUrl =
    options?.hasDatabaseUrl !== undefined
      ? options.hasDatabaseUrl
      : Boolean(process.env.DATABASE_URL?.trim());
  const isProduction =
    options?.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === 'production';

  if (hasDatabaseUrl && isProduction) {
    throw new Error(
      'SESSION_SECRET must be set when DATABASE_URL is configured in production (required to encrypt and decrypt saved API keys consistently across restarts).'
    );
  }

  return DEV_FALLBACK_SESSION_SECRET;
}

export function isUsingDevFallbackSecret(envSecret?: string | null): boolean {
  const raw = envSecret !== undefined ? envSecret : process.env.SESSION_SECRET;
  return !(typeof raw === 'string' && raw.trim().length > 0);
}

/**
 * Hashes a plaintext password using Node's built-in scrypt with a 16-byte random salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      }
    );
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!password || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length !== SCRYPT_KEY_LENGTH * 2) {
    return false;
  }

  let expectedBuf: Buffer;
  try {
    expectedBuf = Buffer.from(keyHex, 'hex');
  } catch {
    return false;
  }
  if (expectedBuf.length !== SCRYPT_KEY_LENGTH) {
    return false;
  }

  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      }
    );
  });

  if (derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function deriveAes256Key(secretMaterial: string): Buffer {
  return crypto.createHash('sha256').update(secretMaterial, 'utf8').digest();
}

/**
 * Encrypts sensitive user secrets (e.g. customApiKey) at rest using AES-256-GCM
 * with a unique 12-byte random IV per encryption.
 */
export function encryptSecret(plaintext: string, secretMaterial: string): string {
  const key = deriveAes256Key(secretMaterial);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `aes256gcm$${iv.toString('base64')}$${authTag.toString('base64')}$${encrypted.toString('base64')}`;
}

/**
 * Decrypts an AES-256-GCM payload produced by encryptSecret.
 * Returns null if the payload is malformed, tampered with, or encrypted under a different key.
 */
export function decryptSecret(payload: string | null | undefined, secretMaterial: string): string | null {
  if (!payload || typeof payload !== 'string') {
    return null;
  }
  const parts = payload.split('$');
  if (parts.length !== 4 || parts[0] !== 'aes256gcm') {
    return null;
  }
  const [, ivB64, tagB64, cipherB64] = parts;
  if (!ivB64 || !tagB64 || !cipherB64) {
    return null;
  }
  try {
    const key = deriveAes256Key(secretMaterial);
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(cipherB64, 'base64');
    if (iv.length !== 12 || authTag.length !== 16) {
      return null;
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Returns a non-sensitive masked preview of an API key (e.g. "AIza••••9xYz").
 */
export function maskApiKeyPreview(apiKey: string | null | undefined): string | null {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length <= 8) {
    return '••••';
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Parses a standard HTTP Cookie header into key-value pairs without extra dependencies.
 */
export function parseCookieHeader(cookieHeader?: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return result;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    const rawVal = pair.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

/**
 * Parses ALLOW_REGISTRATION env var (defaults to true unless explicitly false/0/no/off).
 */
export function isRegistrationEnvAllowed(rawEnv?: string | null): boolean {
  if (rawEnv === undefined || rawEnv === null) return true;
  const normalized = rawEnv.trim().toLowerCase();
  if (!normalized) return true;
  return !['false', '0', 'no', 'off'].includes(normalized);
}

const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Generates a crisp, unambiguous, cryptographically random invite code (e.g. "VSP-7K9M-2QX4").
 */
export function generateReadableInviteCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
  }
  return `VSP-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

/**
 * Normalizes a user-supplied invite code (trimmed & uppercased).
 */
export function normalizeInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().slice(0, 40);
}

/**
 * Validates an invite code database record (existence, revocation, expiry, remaining uses).
 */
export function validateInviteCodeRecord(
  record: InviteCodeCheckRecord | null | undefined,
  nowMs: number = Date.now()
): InviteCodeValidationResult {
  if (!record) {
    return { ok: false, error: 'Invalid invite code. Check the code and try again.' };
  }
  if (record.revoked) {
    return { ok: false, error: 'This invite code has been revoked.' };
  }
  if (record.expiresAt !== undefined && record.expiresAt !== null) {
    const expMs =
      record.expiresAt instanceof Date
        ? record.expiresAt.getTime()
        : Date.parse(String(record.expiresAt));
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      return { ok: false, error: 'This invite code has expired.' };
    }
  }
  const maxUses = Math.max(0, Math.floor(Number(record.maxUses) || 0));
  const usesCount = Math.max(0, Math.floor(Number(record.usesCount) || 0));
  if (maxUses <= 0 || usesCount >= maxUses) {
    return { ok: false, error: 'This invite code has reached its usage limit.' };
  }
  return { ok: true };
}

/**
 * Evaluates registration gating and role assignment:
 * - First-ever user always succeeds and receives role = 'admin' (even if registration is closed).
 * - Public registration status checks DB app_config override first, falling back to ALLOW_REGISTRATION env.
 * - When public registration is closed, a valid invite code allows signup with role = 'user'.
 */
export function evaluateRegistrationPolicy(
  input: RegistrationPolicyInput
): RegistrationPolicyResult {
  const count = Math.max(0, Math.floor(input.existingUserCount));
  if (count === 0) {
    return { allowed: true, role: 'admin' };
  }
  const publicOpen =
    typeof input.allowPublicRegistrationOverride === 'boolean'
      ? input.allowPublicRegistrationOverride
      : isRegistrationEnvAllowed(input.allowRegistrationEnv);

  if (publicOpen) {
    return { allowed: true, role: 'user' };
  }
  if (input.inviteCodeValid === true) {
    return { allowed: true, role: 'user' };
  }
  return {
    allowed: false,
    role: 'user',
    reason:
      typeof input.inviteCodeError === 'string' && input.inviteCodeError.trim().length > 0
        ? input.inviteCodeError.trim()
        : 'New account registration is invite-only on this server.',
  };
}

/**
 * Validates username & password inputs for registration and login.
 */
export function validateCredentials(
  rawUsername: unknown,
  rawPassword: unknown
): CredentialValidationResult {
  const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  const password = typeof rawPassword === 'string' ? rawPassword : '';

  if (username.length < 3 || username.length > 32) {
    return { ok: false, error: 'Username must be between 3 and 32 characters.' };
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
    return {
      ok: false,
      error: 'Username may only contain letters, numbers, underscores, dots, or hyphens.',
    };
  }
  if (password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { ok: false, error: 'Password is too long (max 128 characters).' };
  }

  return {
    ok: true,
    username,
    normalizedUsername: username.toLowerCase(),
  };
}
