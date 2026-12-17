import express from 'express';
import type { Response } from 'express';
import {
  ALLOW_PUBLIC_REGISTRATION_CONFIG_KEY,
  getPublicRegistrationSetting,
} from './auth.ts';
import type { RequestWithAuth } from './auth.ts';
import { generateReadableInviteCode, normalizeInviteCode } from './cryptoUtils.ts';
import { getPool } from './db.ts';
import {
  ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS,
  reconcileStaleUsageSessions,
  resolveSafePostgresTimeZone,
  USAGE_EFFECTIVE_SECONDS_SQL,
} from './usageSessions.ts';

interface InviteRow {
  code: string;
  label: string;
  max_uses: number;
  uses_count: number;
  expires_at: Date | string | null;
  revoked: boolean;
  created_at: Date | string;
  created_by_username: string | null;
}

interface AdminUserRow {
  id: string;
  username: string;
  role: string;
  created_at: Date | string;
  last_login_at: Date | string | null;
  last_active_at: Date | string | null;
  latest_session_seen_at: Date | string | null;
  in_call: boolean;
  active_engine: string | null;
  total_calls: string | number;
  live_seconds: string | number;
  duplex_seconds: string | number;
  user_messages: string | number;
  ai_messages: string | number;
  message_count: string | number;
}

interface StorageHealthRow {
  db_size_bytes: string | number;
  users_count: string | number;
  personas_count: string | number;
  messages_count: string | number;
  usage_sessions_count: string | number;
  persona_memory_count: string | number;
  call_summaries_count: string | number;
}

interface ServerTalkTimeRow {
  today_seconds: string | number;
  last_7d_seconds: string | number;
  last_30d_seconds: string | number;
  all_time_seconds: string | number;
  active_calls_now: string | number;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function mapInviteRow(row: InviteRow) {
  const expiresAt = row.expires_at ? new Date(row.expires_at) : null;
  const createdAt = new Date(row.created_at);
  return {
    code: row.code,
    label: row.label ?? '',
    maxUses: Math.max(1, Number(row.max_uses) || 1),
    usesCount: Math.max(0, Number(row.uses_count) || 0),
    expiresAt:
      expiresAt && Number.isFinite(expiresAt.getTime()) ? expiresAt.toISOString() : null,
    revoked: Boolean(row.revoked),
    createdAt: Number.isFinite(createdAt.getTime())
      ? createdAt.toISOString()
      : new Date().toISOString(),
    createdByUsername: row.created_by_username ?? null,
  };
}

/**
 * Admin-only API routes (mounted behind requireAuth + requireAdmin):
 *   GET    /api/admin/overview
 *   PUT    /api/admin/config
 *   POST   /api/admin/invites
 *   DELETE /api/admin/invites/:code
 */
export function createAdminRouter(): express.Router {
  const router = express.Router();

  router.get('/overview', async (req: RequestWithAuth, res: Response) => {
    try {
      const pool = getPool();
      // Close abandoned / legacy open sessions so Talk Time totals & live badges are accurate.
      const [timeZone] = await Promise.all([
        resolveSafePostgresTimeZone(pool, req.query.tz),
        reconcileStaleUsageSessions(pool, null).catch(() => {}),
      ]);

      const [allowPublicRegistration, invitesRes, usersRes, storageRes, talkTimeRes] =
        await Promise.all([
          getPublicRegistrationSetting(pool),
          pool.query<InviteRow>(
            `SELECT
               ic.code,
               ic.label,
               ic.max_uses,
               ic.uses_count,
               ic.expires_at,
               ic.revoked,
               ic.created_at,
               u.username AS created_by_username
             FROM invite_codes ic
             LEFT JOIN users u ON u.id = ic.created_by
             ORDER BY ic.created_at DESC
             LIMIT 100`
          ),
          pool.query<AdminUserRow>(
            `SELECT
               u.id,
               u.username,
               u.role,
               u.created_at,
               u.last_login_at,
               u.last_active_at,
               us.latest_session_seen_at,
               COALESCE(us.in_call, false) AS in_call,
               us.active_engine,
               COALESCE(us.total_calls, 0) AS total_calls,
               COALESCE(us.live_seconds, 0) AS live_seconds,
               COALESCE(us.duplex_seconds, 0) AS duplex_seconds,
               COALESCE(msg.user_messages, 0) AS user_messages,
               COALESCE(msg.ai_messages, 0) AS ai_messages,
               COALESCE(msg.message_count, 0) AS message_count
             FROM users u
             LEFT JOIN (
               SELECT
                 user_id,
                 COUNT(*)::int AS total_calls,
                 COALESCE(SUM(CASE WHEN engine = 'live1' OR (engine IS NULL AND mode = 'live') THEN ${USAGE_EFFECTIVE_SECONDS_SQL} ELSE 0 END), 0)::int AS live_seconds,
                 COALESCE(SUM(CASE WHEN engine = 'duplex1' OR mode = 'duplex' THEN ${USAGE_EFFECTIVE_SECONDS_SQL} ELSE 0 END), 0)::int AS duplex_seconds,
                 MAX(COALESCE(last_seen_at, ended_at, started_at)) AS latest_session_seen_at,
                 COALESCE(
                   BOOL_OR(
                     ended_at IS NULL
                     AND COALESCE(last_seen_at, started_at) >= NOW() - INTERVAL '${ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS} seconds'
                   ),
                   false
                 ) AS in_call,
                 MAX(COALESCE(NULLIF(engine, ''), CASE WHEN mode = 'duplex' THEN 'duplex1' ELSE 'live1' END)) FILTER (
                   WHERE ended_at IS NULL
                     AND COALESCE(last_seen_at, started_at) >= NOW() - INTERVAL '${ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS} seconds'
                 ) AS active_engine
               FROM usage_sessions
               GROUP BY user_id
             ) us ON us.user_id = u.id
             LEFT JOIN (
               SELECT
                 user_id,
                 COUNT(*) FILTER (WHERE role = 'user')::int AS user_messages,
                 COUNT(*) FILTER (WHERE role = 'model')::int AS ai_messages,
                 COUNT(*)::int AS message_count
               FROM messages
               WHERE role IN ('user', 'model')
               GROUP BY user_id
             ) msg ON msg.user_id = u.id
             ORDER BY u.created_at ASC`
          ),
          pool.query<StorageHealthRow>(
            `SELECT
               pg_database_size(current_database())::bigint AS db_size_bytes,
               (SELECT COUNT(*)::int FROM users) AS users_count,
               (SELECT COUNT(*)::int FROM personas) AS personas_count,
               (SELECT COUNT(*)::int FROM messages) AS messages_count,
               (SELECT COUNT(*)::int FROM usage_sessions) AS usage_sessions_count,
               (SELECT COUNT(*)::int FROM persona_memory) AS persona_memory_count,
               (SELECT COUNT(*)::int FROM call_summaries) AS call_summaries_count`
          ),
          pool.query<ServerTalkTimeRow>(
            `SELECT
               COALESCE(SUM(${USAGE_EFFECTIVE_SECONDS_SQL}) FILTER (WHERE started_at >= (DATE_TRUNC('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1)), 0)::int AS today_seconds,
               COALESCE(SUM(${USAGE_EFFECTIVE_SECONDS_SQL}) FILTER (WHERE started_at >= ((DATE_TRUNC('day', NOW() AT TIME ZONE $1) - INTERVAL '6 days') AT TIME ZONE $1)), 0)::int AS last_7d_seconds,
               COALESCE(SUM(${USAGE_EFFECTIVE_SECONDS_SQL}) FILTER (WHERE started_at >= ((DATE_TRUNC('day', NOW() AT TIME ZONE $1) - INTERVAL '29 days') AT TIME ZONE $1)), 0)::int AS last_30d_seconds,
               COALESCE(SUM(${USAGE_EFFECTIVE_SECONDS_SQL}), 0)::int AS all_time_seconds,
               COUNT(*) FILTER (
                 WHERE ended_at IS NULL
                   AND COALESCE(last_seen_at, started_at) >= NOW() - INTERVAL '${ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS} seconds'
               )::int AS active_calls_now
             FROM usage_sessions`,
            [timeZone]
          ),
        ]);

      const storageRow = storageRes.rows[0];
      const talkRow = talkTimeRes.rows[0];

      res.json({
        allowPublicRegistration,
        inviteCodes: invitesRes.rows.map(mapInviteRow),
        instanceHealth: {
          timeZone,
          databaseSizeBytes: Math.max(0, Number(storageRow?.db_size_bytes) || 0),
          activeCallsNow: Math.max(0, Number(talkRow?.active_calls_now) || 0),
          rowCounts: {
            users: Math.max(0, Number(storageRow?.users_count) || 0),
            personas: Math.max(0, Number(storageRow?.personas_count) || 0),
            messages: Math.max(0, Number(storageRow?.messages_count) || 0),
            usageSessions: Math.max(0, Number(storageRow?.usage_sessions_count) || 0),
            personaMemory: Math.max(0, Number(storageRow?.persona_memory_count) || 0),
            callSummaries: Math.max(0, Number(storageRow?.call_summaries_count) || 0),
          },
          talkTimeSeconds: {
            today: Math.max(0, Number(talkRow?.today_seconds) || 0),
            last7Days: Math.max(0, Number(talkRow?.last_7d_seconds) || 0),
            last30Days: Math.max(0, Number(talkRow?.last_30d_seconds) || 0),
            allTime: Math.max(0, Number(talkRow?.all_time_seconds) || 0),
          },
        },
        users: usersRes.rows.map((row) => {
          const created = new Date(row.created_at);
          const lastActiveCandidates = [
            toIsoOrNull(row.last_active_at),
            toIsoOrNull(row.latest_session_seen_at),
          ].filter((iso): iso is string => Boolean(iso));
          const latestActiveIso =
            lastActiveCandidates.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
          const userMessages = Math.max(0, Number(row.user_messages) || 0);
          const aiMessages = Math.max(0, Number(row.ai_messages) || 0);
          return {
            id: row.id,
            username: row.username,
            role: row.role === 'admin' ? ('admin' as const) : ('user' as const),
            createdAt: Number.isFinite(created.getTime())
              ? created.toISOString()
              : new Date().toISOString(),
            lastLoginAt: toIsoOrNull(row.last_login_at),
            lastActiveAt: latestActiveIso,
            inCall: Boolean(row.in_call),
            activeEngine:
              row.active_engine === 'duplex1'
                ? ('duplex1' as const)
                : row.active_engine === 'live1'
                  ? ('live1' as const)
                  : null,
            totalCalls: Math.max(0, Number(row.total_calls) || 0),
            liveSeconds: Math.max(0, Number(row.live_seconds) || 0),
            duplexSeconds: Math.max(0, Number(row.duplex_seconds) || 0),
            userMessages,
            aiMessages,
            messageCount: userMessages + aiMessages,
          };
        }),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load admin overview.' });
    }
  });

  router.put('/config', async (req: RequestWithAuth, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    if (typeof body.allowPublicRegistration !== 'boolean') {
      res.status(400).json({ error: 'allowPublicRegistration must be a boolean.' });
      return;
    }

    try {
      const pool = getPool();
      const value = body.allowPublicRegistration ? 'true' : 'false';
      await pool.query(
        `INSERT INTO app_config (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET
           value = EXCLUDED.value,
           updated_at = NOW()`,
        [ALLOW_PUBLIC_REGISTRATION_CONFIG_KEY, value]
      );
      res.json({
        ok: true,
        allowPublicRegistration: body.allowPublicRegistration,
      });
    } catch {
      res.status(500).json({ error: 'Failed to update registration configuration.' });
    }
  });

  router.post('/invites', async (req: RequestWithAuth, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 80) : '';
    const rawMaxUses = Number(body.maxUses ?? 1);
    const maxUses = Number.isFinite(rawMaxUses)
      ? Math.max(1, Math.min(1000, Math.floor(rawMaxUses)))
      : 1;

    let expiresAt: Date | null = null;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== '') {
      const days = Number(body.expiresInDays);
      if (Number.isFinite(days) && days > 0) {
        const clampedDays = Math.min(365, Math.max(1, Math.floor(days)));
        expiresAt = new Date(Date.now() + clampedDays * 24 * 60 * 60 * 1000);
      }
    }

    try {
      const pool = getPool();
      let inserted: InviteRow | null = null;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidateCode = generateReadableInviteCode();
        try {
          const insertRes = await pool.query<Omit<InviteRow, 'created_by_username'>>(
            `INSERT INTO invite_codes (code, created_by, label, max_uses, uses_count, expires_at, revoked)
             VALUES ($1, $2, $3, $4, 0, $5, false)
             RETURNING code, label, max_uses, uses_count, expires_at, revoked, created_at`,
            [candidateCode, req.authUser?.id ?? null, label, maxUses, expiresAt]
          );
          if (insertRes.rows[0]) {
            inserted = {
              ...insertRes.rows[0],
              created_by_username: req.authUser?.username ?? null,
            };
            break;
          }
        } catch (err) {
          const pgErr = err as { code?: string };
          if (pgErr?.code === '23505') {
            continue;
          }
          throw err;
        }
      }

      if (!inserted) {
        res.status(500).json({ error: 'Could not generate a unique invite code. Please try again.' });
        return;
      }

      res.status(201).json({
        invite: mapInviteRow(inserted),
      });
    } catch {
      res.status(500).json({ error: 'Failed to create invite code.' });
    }
  });

  router.delete('/invites/:code', async (req: RequestWithAuth, res: Response) => {
    const normalized = normalizeInviteCode(req.params.code);
    if (!normalized) {
      res.status(400).json({ error: 'Invalid invite code.' });
      return;
    }

    try {
      const pool = getPool();
      const result = await pool.query<{ code: string }>(
        `UPDATE invite_codes
         SET revoked = true
         WHERE UPPER(code) = $1
         RETURNING code`,
        [normalized]
      );
      if (result.rows.length === 0) {
        res.status(404).json({ error: 'Invite code not found.' });
        return;
      }
      res.json({ ok: true, code: result.rows[0].code, revoked: true });
    } catch {
      res.status(500).json({ error: 'Failed to revoke invite code.' });
    }
  });

  return router;
}
