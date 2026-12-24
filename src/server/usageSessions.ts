import type pg from 'pg';
import { persistPersonaCallEnd } from './callEndStore.ts';

/** Hard cap for a single call duration (12h) so a stuck open row can never explode totals. */
export const MAX_USAGE_SESSION_SECONDS = 43_200;

/**
 * A session with no heartbeat for this long is considered stale/asleep (OS sleep, hibernate,
 * crashed tab). Kept at 210s (3.5m) so Chrome's ~60s hidden-tab timer throttling on an awake PC
 * never falsely closes a live muted call, while real sleep gaps always freeze at `last_seen_at`.
 */
export const SLEEP_STALE_USAGE_SESSION_SECONDS = 210;

/** Backward-compatible alias for `SLEEP_STALE_USAGE_SESSION_SECONDS`. */
export const STALE_USAGE_SESSION_SECONDS = SLEEP_STALE_USAGE_SESSION_SECONDS;

/** A session with a heartbeat within this window is shown as actively in-call in Admin telemetry. */
export const ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS = 60;

/** Legacy (pre-heartbeat) rows are estimated from message timestamps, capped at 6h. */
export const LEGACY_ESTIMATE_MAX_SECONDS = 21_600;

const verifiedTimeZoneCache = new Map<string, boolean>();
const TIMEZONE_NAME_PATTERN = /^[A-Za-z0-9_+\-/]{1,64}$/;

/**
 * Validates an IANA timezone name against PostgreSQL `pg_timezone_names` (cached in-memory)
 * so user-supplied `?tz=` params safely drive local `Today` / `Peak Hours` / rollup SQL queries.
 */
export async function resolveSafePostgresTimeZone(
  pool: pg.Pool,
  rawTimeZone: unknown
): Promise<string> {
  if (typeof rawTimeZone !== 'string') return 'UTC';
  const candidate = rawTimeZone.trim();
  if (!candidate || candidate.toUpperCase() === 'UTC' || !TIMEZONE_NAME_PATTERN.test(candidate)) {
    return 'UTC';
  }

  const cached = verifiedTimeZoneCache.get(candidate);
  if (cached !== undefined) {
    return cached ? candidate : 'UTC';
  }

  try {
    const res = await pool.query<{ name: string }>(
      `SELECT name FROM pg_timezone_names WHERE name = $1 LIMIT 1`,
      [candidate]
    );
    const isValid = res.rows.length > 0;
    if (verifiedTimeZoneCache.size > 200) {
      verifiedTimeZoneCache.clear();
    }
    verifiedTimeZoneCache.set(candidate, isValid);
    return isValid ? candidate : 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Server-authoritative elapsed seconds for an open usage session, computed from `started_at`.
 * Always clamped to [0, MAX_USAGE_SESSION_SECONDS].
 */
export const USAGE_ELAPSED_SQL = `LEAST(GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at))))::int, ${MAX_USAGE_SESSION_SECONDS})`;

/**
 * Effective duration in seconds for reporting queries (`/api/stats`, `/api/admin/overview`):
 * for closed sessions uses stored `duration_seconds`; for an active (unended) session uses
 * the greater of stored heartbeat seconds and live server elapsed time.
 */
export const USAGE_EFFECTIVE_SECONDS_SQL = `(CASE WHEN ended_at IS NULL THEN GREATEST(duration_seconds, ${USAGE_ELAPSED_SQL}) ELSE GREATEST(duration_seconds, 0) END)`;

/**
 * Reconciles abandoned usage sessions so Talk Time / Longest Call stay accurate even when a
 * call never sent a clean `/end` (refresh, closed tab, killed PWA, crash, network loss).
 *
 * 1) One-time legacy estimate: rows that never received a heartbeat
 *    (`last_seen_at IS NULL AND ended_at IS NULL AND duration_seconds = 0`) and are already stale
 *    get their duration estimated from the last spoken message for that persona between
 *    `started_at` and the next session start (or +6h), clamped with GREATEST(0, ...).
 * 2) Heartbeat-tracked stale rows are closed at their last heartbeat (`last_seen_at`) so the
 *    duration is never inflated by the time the tab was dead.
 *
 * Pass `userId = null` to reconcile across all users (admin overview).
 */
export async function reconcileStaleUsageSessions(
  pool: pg.Pool,
  userId: string | null
): Promise<void> {
  const params: unknown[] = userId ? [userId] : [];
  const userFilter = userId ? 'AND us.user_id = $1' : '';

  // 1) Legacy rows (pre-heartbeat): estimate from spoken message timestamps.
  await pool.query(
    `WITH est AS (
       SELECT
         us.id,
         GREATEST(
           0,
           LEAST(
             ${LEGACY_ESTIMATE_MAX_SECONDS},
             COALESCE(
               (
                 SELECT FLOOR(EXTRACT(EPOCH FROM (MAX(m.created_at) - us.started_at)))::int
                 FROM messages m
                 WHERE m.user_id = us.user_id
                   AND m.persona_id = us.persona_id
                   AND m.role IN ('user', 'model')
                   AND m.created_at >= us.started_at
                   AND m.created_at < LEAST(
                     us.started_at + INTERVAL '${LEGACY_ESTIMATE_MAX_SECONDS} seconds',
                     COALESCE(
                       (
                         SELECT MIN(nxt.started_at)
                         FROM usage_sessions nxt
                         WHERE nxt.user_id = us.user_id
                           AND nxt.started_at > us.started_at
                       ),
                       'infinity'::timestamptz
                     )
                   )
               ),
               0
             )
           )
         )::int AS secs
       FROM usage_sessions us
       WHERE us.last_seen_at IS NULL
         AND us.ended_at IS NULL
         AND us.duration_seconds = 0
         AND us.started_at < NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds'
         ${userFilter}
     )
     UPDATE usage_sessions u
     SET duration_seconds = est.secs,
         ended_at = u.started_at + make_interval(secs => est.secs)
     FROM est
     WHERE u.id = est.id`,
    params
  );

  // 2) Heartbeat-tracked rows abandoned mid-call: close at the last heartbeat and backfill
  //    `heartbeat_timeout` on `personas.last_call_end` (precedence-safe so `tab_closed` /
  //    `user_ended` / `server_restarted` / `upstream_closed` are never overwritten).
  const staleRes = await pool.query<{
    user_id: string;
    persona_id: string;
    mode: string;
    started_at: Date | string;
    last_seen_at: Date | string;
    duration_seconds: number;
  }>(
    `UPDATE usage_sessions us
     SET
       duration_seconds = GREATEST(
         us.duration_seconds,
         LEAST(
           ${MAX_USAGE_SESSION_SECONDS},
           GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (us.last_seen_at - us.started_at))))::int
         )
       ),
       ended_at = us.last_seen_at
     WHERE us.ended_at IS NULL
       AND us.last_seen_at IS NOT NULL
       AND us.last_seen_at < NOW() - INTERVAL '${SLEEP_STALE_USAGE_SESSION_SECONDS} seconds'
       ${userFilter}
     RETURNING us.user_id, us.persona_id, us.mode, us.started_at, us.last_seen_at, us.duration_seconds`,
    params
  );

  for (const row of staleRes.rows) {
    if (!row.persona_id || row.persona_id === 'unknown') continue;
    const endedAt = new Date(row.last_seen_at);
    const startedAt = new Date(row.started_at);
    if (!Number.isFinite(endedAt.getTime())) continue;
    await persistPersonaCallEnd(pool, {
      userId: row.user_id,
      personaId: row.persona_id,
      record: {
        reason: 'heartbeat_timeout',
        endedAt: endedAt.toISOString(),
        ...(Number.isFinite(startedAt.getTime()) ? { startedAt: startedAt.toISOString() } : {}),
        durationSec: Math.max(0, Number(row.duration_seconds) || 0),
        mode: row.mode === 'duplex' ? 'duplex' : 'live',
      },
      source: 'stale_reconcile',
    }).catch(() => {});
  }
}
