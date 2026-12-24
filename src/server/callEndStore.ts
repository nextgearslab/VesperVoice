import type pg from 'pg';
import {
  mergeCallEndRecord,
  sanitizeCallEndRecord,
} from '../utils/callEndReason.ts';
import type { CallEndRecord } from '../utils/callEndReason.ts';

export interface PersistPersonaCallEndInput {
  userId: string;
  personaId: string;
  record: CallEndRecord;
  /** Optional WS/HTTP close code for structured server logging only. */
  code?: number | null;
  /** Short origin tag for structured server logging (e.g. 'live_ws', 'client_api', 'server_shutdown', 'stale_reconcile'). */
  source?: string;
}

export interface PersistPersonaCallEndResult {
  persisted: boolean;
  record: CallEndRecord | null;
}

function logCallEndLine(params: {
  mode: string;
  userId: string;
  personaId: string;
  reason: string;
  code: number | null;
  durationSec: number | null;
  source: string;
}): void {
  const codeVal = typeof params.code === 'number' && Number.isFinite(params.code)
    ? String(params.code)
    : 'none';
  const durationVal = typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
    ? String(Math.max(0, Math.floor(params.durationSec)))
    : 'unknown';
  console.log(
    `[CallEnd] mode=${params.mode} user=${params.userId} persona=${params.personaId} reason=${params.reason} code=${codeVal} durationSec=${durationVal} source=${params.source}`
  );
}

/**
 * Precedence-safe persistence for `personas.last_call_end` (strictly `user_id`-scoped,
 * works identically on `is_locked = true` personas with zero password prompts).
 * Emits a single structured `[CallEnd]` log line whenever the stored record is created or upgraded.
 */
export async function persistPersonaCallEnd(
  pool: pg.Pool,
  input: PersistPersonaCallEndInput
): Promise<PersistPersonaCallEndResult> {
  const userId = input.userId.trim();
  const personaId = input.personaId.trim().slice(0, 120);
  if (!userId || !personaId) {
    return { persisted: false, record: null };
  }

  const incoming = sanitizeCallEndRecord(input.record);
  if (!incoming) {
    return { persisted: false, record: null };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{ last_call_end: unknown; mode: string | null }>(
      `SELECT last_call_end, mode
       FROM personas
       WHERE user_id = $1 AND id = $2
       FOR UPDATE`,
      [userId, personaId]
    );
    const row = existingRes.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { persisted: false, record: null };
    }

    const existing = sanitizeCallEndRecord(row.last_call_end);
    const effectiveMode = incoming.mode ?? (row.mode === 'duplex' ? 'duplex' : 'live');
    const normalizedIncoming: CallEndRecord = {
      ...incoming,
      mode: effectiveMode,
    };

    const { record: merged, changed } = mergeCallEndRecord(existing, normalizedIncoming);
    if (!changed) {
      await client.query('COMMIT');
      return { persisted: false, record: merged };
    }

    await client.query(
      `UPDATE personas
       SET last_call_end = $3::jsonb
       WHERE user_id = $1 AND id = $2`,
      [userId, personaId, JSON.stringify(merged)]
    );
    await client.query('COMMIT');

    logCallEndLine({
      mode: merged.mode ?? effectiveMode,
      userId,
      personaId,
      reason: merged.reason,
      code: input.code ?? null,
      durationSec: merged.durationSec ?? null,
      source: input.source ?? 'server',
    });

    return { persisted: true, record: merged };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[CallEnd] Failed to persist last_call_end (${personaId}): ${msg}`);
    return { persisted: false, record: null };
  } finally {
    client.release();
  }
}
