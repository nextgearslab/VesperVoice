import crypto from 'node:crypto';
import type http from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  decryptSecret,
  evaluateRegistrationPolicy,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isRegistrationEnvAllowed,
  normalizeInviteCode,
  parseCookieHeader,
  resolveSessionSecret,
  validateCredentials,
  validateInviteCodeRecord,
  verifyPassword,
} from './cryptoUtils.ts';
import { validatePasswordChange } from '../utils/userProfile.ts';
import { SlidingWindowRateLimiter } from '../utils/serverHardening.ts';
import { getPool, isDbConfigured, isDbConnected } from './db.ts';

export const SESSION_COOKIE_NAME = 'vesper_session';
export const ALLOW_PUBLIC_REGISTRATION_CONFIG_KEY = 'allow_public_registration';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const SESSION_ROLLING_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000; // Roll cookie when < 15 days left
const REGISTER_LOCK_KEY = 74202601;
const LAST_ACTIVE_THROTTLE_MS = 60_000;
const lastActiveWriteCache = new Map<string, number>();

const PASSWORD_CHANGE_WINDOW_MS = 15 * 60_000;
const PASSWORD_CHANGE_MAX_ATTEMPTS = 8;
const passwordChangeAttempts = new Map<string, { count: number; resetAt: number }>();

const AUTH_RATE_WINDOW_MS = 15 * 60_000;
const loginIpLimiter = new SlidingWindowRateLimiter({
  windowMs: AUTH_RATE_WINDOW_MS,
  maxAttempts: 15,
});
const loginUsernameLimiter = new SlidingWindowRateLimiter({
  windowMs: AUTH_RATE_WINDOW_MS,
  maxAttempts: 8,
});
const registerIpLimiter = new SlidingWindowRateLimiter({
  windowMs: AUTH_RATE_WINDOW_MS,
  maxAttempts: 10,
});
const lockedPersonaPasswordLimiter = new SlidingWindowRateLimiter({
  windowMs: AUTH_RATE_WINDOW_MS,
  maxAttempts: 10,
});

function resolveClientIpKey(req: Request): string {
  const ip = typeof req.ip === 'string' && req.ip.trim().length > 0 ? req.ip.trim() : '';
  if (ip) return ip;
  const remote = req.socket?.remoteAddress?.trim() ?? '';
  return remote || 'unknown';
}

export function checkLockedPersonaPasswordRateLimit(userId: string): {
  allowed: boolean;
  retryAfterSec?: number;
} {
  return lockedPersonaPasswordLimiter.checkAndRecord(userId);
}

export function resetLockedPersonaPasswordRateLimit(userId: string): void {
  lockedPersonaPasswordLimiter.reset(userId);
}

function checkPasswordChangeRateLimit(userId: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  if (passwordChangeAttempts.size > 500) {
    for (const [key, entry] of passwordChangeAttempts) {
      if (now >= entry.resetAt) {
        passwordChangeAttempts.delete(key);
      }
    }
  }
  const existing = passwordChangeAttempts.get(userId);
  if (!existing || now >= existing.resetAt) {
    passwordChangeAttempts.set(userId, { count: 1, resetAt: now + PASSWORD_CHANGE_WINDOW_MS });
    return { allowed: true };
  }
  if (existing.count >= PASSWORD_CHANGE_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true };
}

/**
 * Throttled fire-and-forget update for `users.last_active_at` (at most once per 60s per user)
 * so auth checks, WS upgrades, and call heartbeats keep presence accurate without write spam.
 */
export function touchUserLastActive(userId: string | null | undefined): void {
  if (!userId || !isDbConnected()) return;
  const now = Date.now();
  const prev = lastActiveWriteCache.get(userId) ?? 0;
  if (now - prev < LAST_ACTIVE_THROTTLE_MS) {
    return;
  }
  if (lastActiveWriteCache.size > 500) {
    for (const [key, ts] of lastActiveWriteCache) {
      if (now - ts >= LAST_ACTIVE_THROTTLE_MS) {
        lastActiveWriteCache.delete(key);
      }
    }
  }
  lastActiveWriteCache.set(userId, now);

  try {
    const pool = getPool();
    void pool
      .query(
        `UPDATE users
         SET last_active_at = NOW()
         WHERE id = $1
           AND (last_active_at IS NULL OR last_active_at < NOW() - INTERVAL '60 seconds')`,
        [userId]
      )
      .catch(() => {});
  } catch {
    // Ignore transient DB errors for passive telemetry touch
  }
}

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
}

export interface RequestWithAuth extends Request {
  authUser?: AuthenticatedUser | null;
}

export interface WsUpgradeAuthResult {
  ok: boolean;
  user: AuthenticatedUser | null;
  fallbackCustomApiKey: string | null;
  statusCode?: number;
  message?: string;
}

function getActiveSessionSecret(): string {
  return resolveSessionSecret({
    envSecret: process.env.SESSION_SECRET,
    hasDatabaseUrl: isDbConfigured(),
    isProduction: process.env.NODE_ENV === 'production',
  });
}

function shouldUseSecureCookie(req: Request): boolean {
  const override = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (override === 'false' || override === '0') return false;
  if (override === 'true' || override === '1') return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return process.env.NODE_ENV === 'production' || req.secure || forwardedProto === 'https';
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (shouldUseSecureCookie(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (shouldUseSecureCookie(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function createSessionForUser(userId: string): Promise<string> {
  const pool = getPool();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, $3)`,
    [tokenHash, userId, expiresAt]
  );

  return rawToken;
}

async function resolveSessionFromCookieHeader(
  cookieHeader?: string | null
): Promise<{ user: AuthenticatedUser; rawToken: string; rolled: boolean } | null> {
  if (!isDbConnected()) return null;
  const cookies = parseCookieHeader(cookieHeader);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const pool = getPool();
  const result = await pool.query<{
    user_id: string;
    username: string;
    role: string;
    expires_at: Date | string;
  }>(
    `SELECT u.id AS user_id, u.username, u.role, s.expires_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash]
  );

  const row = result.rows[0];
  if (!row) return null;

  const expiresAtMs = new Date(row.expires_at).getTime();
  let rolled = false;
  if (Number.isFinite(expiresAtMs) && expiresAtMs - Date.now() < SESSION_ROLLING_THRESHOLD_MS) {
    const nextExpiry = new Date(Date.now() + SESSION_TTL_MS);
    await pool.query(`UPDATE sessions SET expires_at = $1 WHERE token_hash = $2`, [
      nextExpiry,
      tokenHash,
    ]);
    rolled = true;
  }

  return {
    user: {
      id: row.user_id,
      username: row.username,
      role: row.role === 'admin' ? 'admin' : 'user',
    },
    rawToken,
    rolled,
  };
}

/**
 * Fetches and decrypts the authenticated user's saved Gemini API key from Postgres.
 * Returns null if none is stored or DB is not configured.
 */
export async function getUserDecryptedApiKey(userId: string | null | undefined): Promise<string | null> {
  if (!userId || !isDbConnected()) {
    return null;
  }
  try {
    const pool = getPool();
    const res = await pool.query<{ encrypted_api_key: string | null }>(
      `SELECT encrypted_api_key FROM user_settings WHERE user_id = $1 LIMIT 1`,
      [userId]
    );
    const encrypted = res.rows[0]?.encrypted_api_key;
    if (!encrypted) return null;
    const decrypted = decryptSecret(encrypted, getActiveSessionSecret());
    return decrypted && decrypted.trim().length > 0 ? decrypted.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Express middleware that enforces session-cookie authentication when DATABASE_URL is configured.
 * Passes through cleanly in local-only fallback mode when DATABASE_URL is unset.
 */
export async function requireAuth(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!isDbConfigured()) {
    req.authUser = null;
    next();
    return;
  }
  if (!isDbConnected()) {
    res.status(503).json({ error: 'Database is currently unavailable.' });
    return;
  }

  try {
    const resolved = await resolveSessionFromCookieHeader(req.headers.cookie);
    if (!resolved) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    req.authUser = resolved.user;
    touchUserLastActive(resolved.user.id);
    if (resolved.rolled) {
      setSessionCookie(req, res, resolved.rawToken);
    }
    next();
  } catch {
    res.status(500).json({ error: 'Failed to verify session.' });
  }
}

/**
 * Reads live public registration policy from Postgres `app_config`, falling back to ALLOW_REGISTRATION env.
 */
export async function getPublicRegistrationSetting(queryable?: {
  query: <T = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<{ rows: T[] }>;
}): Promise<boolean> {
  if (!isDbConnected()) {
    return isRegistrationEnvAllowed(process.env.ALLOW_REGISTRATION);
  }
  try {
    const db = queryable ?? getPool();
    const result = await db.query<{ value: string }>(
      'SELECT value FROM app_config WHERE key = $1 LIMIT 1',
      [ALLOW_PUBLIC_REGISTRATION_CONFIG_KEY]
    );
    const row = result.rows[0];
    if (row && typeof row.value === 'string') {
      return isRegistrationEnvAllowed(row.value);
    }
  } catch {
    // Fallback to env if app_config lookup fails
  }
  return isRegistrationEnvAllowed(process.env.ALLOW_REGISTRATION);
}

/**
 * Express middleware that requires an authenticated admin user (returns 403 for non-admins).
 */
export function requireAdmin(req: RequestWithAuth, res: Response, next: NextFunction): void {
  if (!isDbConfigured() || !isDbConnected()) {
    res.status(503).json({ error: 'Admin tools require a connected PostgreSQL database.' });
    return;
  }
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  next();
}

/**
 * Verifies WebSocket upgrade requests (/ws/live, /ws/duplex) via the HTTP-only session cookie
 * and pre-fetches the user's decrypted DB customApiKey as an optional fallback.
 */
export async function authenticateWsUpgrade(
  request: http.IncomingMessage
): Promise<WsUpgradeAuthResult> {
  if (!isDbConfigured()) {
    return { ok: true, user: null, fallbackCustomApiKey: null };
  }
  if (!isDbConnected()) {
    return {
      ok: false,
      user: null,
      fallbackCustomApiKey: null,
      statusCode: 503,
      message: 'Database unavailable',
    };
  }

  try {
    const resolved = await resolveSessionFromCookieHeader(request.headers.cookie);
    if (!resolved) {
      return {
        ok: false,
        user: null,
        fallbackCustomApiKey: null,
        statusCode: 401,
        message: 'Unauthorized',
      };
    }
    const fallbackCustomApiKey = await getUserDecryptedApiKey(resolved.user.id);
    touchUserLastActive(resolved.user.id);
    return {
      ok: true,
      user: resolved.user,
      fallbackCustomApiKey,
    };
  } catch {
    return {
      ok: false,
      user: null,
      fallbackCustomApiKey: null,
      statusCode: 500,
      message: 'Session check failed',
    };
  }
}

/**
 * Mounts public auth routes:
 *   GET  /api/auth/me
 *   POST /api/auth/register
 *   POST /api/auth/login
 *   POST /api/auth/logout
 */
export function createAuthRouter(): express.Router {
  const router = express.Router();

  router.get('/me', async (req: Request, res: Response) => {
    if (!isDbConfigured()) {
      res.json({
        authEnabled: false,
        user: null,
        allowRegistration: false,
        hasUsers: false,
      });
      return;
    }
    if (!isDbConnected()) {
      res.status(503).json({
        authEnabled: true,
        user: null,
        error: 'Database is currently unavailable.',
      });
      return;
    }

    try {
      const pool = getPool();
      const [resolved, countRes, allowPublicRegistration] = await Promise.all([
        resolveSessionFromCookieHeader(req.headers.cookie),
        pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users'),
        getPublicRegistrationSetting(pool),
      ]);
      const existingCount = Number(countRes.rows[0]?.count ?? 0);
      const policy = evaluateRegistrationPolicy({
        existingUserCount: existingCount,
        allowRegistrationEnv: process.env.ALLOW_REGISTRATION,
        allowPublicRegistrationOverride: allowPublicRegistration,
      });

      if (resolved?.user) {
        touchUserLastActive(resolved.user.id);
      }
      if (resolved?.rolled) {
        setSessionCookie(req, res, resolved.rawToken);
      }

      res.json({
        authEnabled: true,
        user: resolved?.user ?? null,
        allowRegistration: policy.allowed,
        allowPublicRegistration,
        hasUsers: existingCount > 0,
      });
    } catch {
      res.status(500).json({ error: 'Failed to check authentication state.' });
    }
  });

  router.post('/register', async (req: Request, res: Response) => {
    if (!isDbConfigured()) {
      res.status(400).json({ error: 'Accounts are unavailable when DATABASE_URL is not configured.' });
      return;
    }
    if (!isDbConnected()) {
      res.status(503).json({ error: 'Database is currently unavailable.' });
      return;
    }

    const ipRate = registerIpLimiter.checkAndRecord(resolveClientIpKey(req));
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSec));
      res.status(429).json({
        error: 'Too many registration attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const validation = validateCredentials(body.username, body.password);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize concurrent registration checks so first-ever user atomically gets admin
      await client.query('SELECT pg_advisory_xact_lock($1)', [REGISTER_LOCK_KEY]);

      const countRes = await client.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
      const existingUserCount = Number(countRes.rows[0]?.count ?? 0);
      const allowPublicRegistration = await getPublicRegistrationSetting(client);

      let inviteCodeValid = false;
      let inviteCodeError: string | null = null;
      let inviteCodeToConsume: string | null = null;

      if (existingUserCount > 0 && !allowPublicRegistration) {
        const normalizedCode = normalizeInviteCode(body.inviteCode);
        if (!normalizedCode) {
          inviteCodeError = 'Registration is invite-only. Enter a valid invite code.';
        } else {
          const inviteRes = await client.query<{
            code: string;
            max_uses: number;
            uses_count: number;
            expires_at: Date | string | null;
            revoked: boolean;
          }>(
            `SELECT code, max_uses, uses_count, expires_at, revoked
             FROM invite_codes
             WHERE UPPER(code) = $1
             LIMIT 1
             FOR UPDATE`,
            [normalizedCode]
          );
          const inviteRow = inviteRes.rows[0];
          const inviteCheck = validateInviteCodeRecord(
            inviteRow
              ? {
                  code: inviteRow.code,
                  maxUses: inviteRow.max_uses,
                  usesCount: inviteRow.uses_count,
                  expiresAt: inviteRow.expires_at,
                  revoked: Boolean(inviteRow.revoked),
                }
              : null
          );
          if (inviteCheck.ok && inviteRow) {
            inviteCodeValid = true;
            inviteCodeToConsume = inviteRow.code;
          } else if (!inviteCheck.ok) {
            inviteCodeError = inviteCheck.error;
          }
        }
      }

      const policy = evaluateRegistrationPolicy({
        existingUserCount,
        allowRegistrationEnv: process.env.ALLOW_REGISTRATION,
        allowPublicRegistrationOverride: allowPublicRegistration,
        inviteCodeValid,
        inviteCodeError,
      });

      if (!policy.allowed) {
        await client.query('ROLLBACK');
        res.status(403).json({ error: policy.reason ?? 'Registration is disabled.' });
        return;
      }

      const dupCheck = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1',
        [validation.normalizedUsername]
      );
      if (dupCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'That username is already taken.' });
        return;
      }

      if (inviteCodeToConsume) {
        const consumeRes = await client.query(
          `UPDATE invite_codes
           SET uses_count = uses_count + 1
           WHERE code = $1 AND revoked = false AND uses_count < max_uses`,
          [inviteCodeToConsume]
        );
        if (consumeRes.rowCount !== 1) {
          await client.query('ROLLBACK');
          res.status(403).json({ error: 'This invite code is no longer available.' });
          return;
        }
      }

      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(String(body.password));

      await client.query(
        `INSERT INTO users (id, username, password_hash, role, last_login_at, last_active_at)
         VALUES ($1, $2, $3, $4, NOW(), NOW())`,
        [userId, validation.username, passwordHash, policy.role]
      );

      await client.query(
        `INSERT INTO user_settings (user_id, encrypted_api_key, settings_json)
         VALUES ($1, NULL, '{}'::jsonb)
         ON CONFLICT (user_id) DO NOTHING`,
        [userId]
      );

      await client.query('COMMIT');

      const rawToken = await createSessionForUser(userId);
      setSessionCookie(req, res, rawToken);

      res.status(201).json({
        user: {
          id: userId,
          username: validation.username,
          role: policy.role,
        },
        allowRegistration: allowPublicRegistration,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        res.status(409).json({ error: 'That username is already taken.' });
        return;
      }
      res.status(500).json({ error: 'Could not create account. Please try again.' });
    } finally {
      client.release();
    }
  });

  router.post('/login', async (req: Request, res: Response) => {
    if (!isDbConfigured()) {
      res.status(400).json({ error: 'Authentication is unavailable when DATABASE_URL is not configured.' });
      return;
    }
    if (!isDbConnected()) {
      res.status(503).json({ error: 'Database is currently unavailable.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'Enter your username and password.' });
      return;
    }

    const ipRate = loginIpLimiter.checkAndRecord(resolveClientIpKey(req));
    if (!ipRate.allowed) {
      res.setHeader('Retry-After', String(ipRate.retryAfterSec));
      res.status(429).json({
        error: 'Too many sign-in attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const normalizedUsername = username.toLowerCase();
    const userRate = loginUsernameLimiter.checkAndRecord(normalizedUsername);
    if (!userRate.allowed) {
      res.setHeader('Retry-After', String(userRate.retryAfterSec));
      res.status(429).json({
        error: 'Too many sign-in attempts for this account. Please wait a few minutes and try again.',
      });
      return;
    }

    try {
      const pool = getPool();
      const result = await pool.query<{
        id: string;
        username: string;
        password_hash: string;
        role: string;
      }>(
        `SELECT id, username, password_hash, role
         FROM users
         WHERE LOWER(username) = $1
         LIMIT 1`,
        [normalizedUsername]
      );

      const userRow = result.rows[0];
      const valid = userRow ? await verifyPassword(password, userRow.password_hash) : false;
      if (!userRow || !valid) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      loginUsernameLimiter.reset(normalizedUsername);
      const rawToken = await createSessionForUser(userRow.id);
      lastActiveWriteCache.set(userRow.id, Date.now());
      await pool
        .query(`UPDATE users SET last_login_at = NOW(), last_active_at = NOW() WHERE id = $1`, [
          userRow.id,
        ])
        .catch(() => {});
      setSessionCookie(req, res, rawToken);

      res.json({
        user: {
          id: userRow.id,
          username: userRow.username,
          role: userRow.role === 'admin' ? 'admin' : 'user',
        },
      });
    } catch {
      res.status(500).json({ error: 'Could not sign in. Please try again.' });
    }
  });

  router.post('/logout', async (req: Request, res: Response) => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken && isDbConnected()) {
      try {
        const pool = getPool();
        await pool.query('DELETE FROM sessions WHERE token_hash = $1', [
          hashSessionToken(rawToken),
        ]);
      } catch {
        // Always clear cookie even if DB delete fails
      }
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/change-password', requireAuth, async (req: RequestWithAuth, res: Response) => {
    if (!isDbConfigured()) {
      res.status(400).json({ error: 'Password changes are unavailable in local-only mode.' });
      return;
    }
    if (!isDbConnected()) {
      res.status(503).json({ error: 'Database is currently unavailable.' });
      return;
    }
    if (!req.authUser?.id) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const userId = req.authUser.id;
    const rate = checkPasswordChangeRateLimit(userId);
    if (!rate.allowed) {
      res.status(429).json({
        error: 'Too many password change attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const validation = validatePasswordChange({
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
      confirmPassword: body.confirmPassword,
    });
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const pool = getPool();
    try {
      const userRes = await pool.query<{ id: string; password_hash: string }>(
        `SELECT id, password_hash FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      const userRow = userRes.rows[0];
      if (!userRow) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      const validCurrent = await verifyPassword(validation.currentPassword, userRow.password_hash);
      if (!validCurrent) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }

      const nextHash = await hashPassword(validation.newPassword);
      const cookies = parseCookieHeader(req.headers.cookie);
      const rawCurrentToken = cookies[SESSION_COOKIE_NAME];
      const currentTokenHash = rawCurrentToken ? hashSessionToken(rawCurrentToken) : null;

      const client = await pool.connect();
      let revokedOtherSessions = 0;
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [
          nextHash,
          userId,
        ]);
        // Guard so the caller's active session can never accidentally be invalidated
        if (currentTokenHash) {
          const delRes = await client.query(
            `DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`,
            [userId, currentTokenHash]
          );
          revokedOtherSessions = delRes.rowCount ?? 0;
        }
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      passwordChangeAttempts.delete(userId);
      res.json({ ok: true, revokedOtherSessions });
    } catch {
      res.status(500).json({ error: 'Could not update password. Please try again.' });
    }
  });

  return router;
}
