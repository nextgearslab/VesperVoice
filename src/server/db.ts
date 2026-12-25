import pg from 'pg';
import { isUsingDevFallbackSecret, resolveSessionSecret } from './cryptoUtils.ts';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let dbConnected = false;

export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function isDbConnected(): boolean {
  return dbConnected && pool !== null;
}

export function getPool(): pg.Pool {
  if (!pool || !dbConnected) {
    throw new Error('PostgreSQL database is not connected.');
  }
  return pool;
}

function resolveSslConfig(connectionString: string): boolean | { rejectUnauthorized: boolean } {
  const sslEnv = process.env.DATABASE_SSL?.trim().toLowerCase();
  if (sslEnv === 'false' || sslEnv === '0' || sslEnv === 'no') {
    return false;
  }
  if (
    sslEnv === 'true' ||
    sslEnv === '1' ||
    sslEnv === 'require' ||
    connectionString.includes('sslmode=require') ||
    connectionString.includes('sslmode=verify')
  ) {
    return { rejectUnauthorized: false };
  }
  return false;
}

const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  encrypted_api_key TEXT NULL,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS user_avatar_type TEXT NULL;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS user_avatar_value TEXT NULL;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS user_accent_color TEXT NULL;
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS voice_fx_presets JSONB NULL;

CREATE TABLE IF NOT EXISTS personas (
  id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar_color TEXT NOT NULL,
  voice_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  system_instruction TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_personas_user_sort ON personas(user_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  image_data_url TEXT NULL,
  meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id, id),
  FOREIGN KEY (user_id, persona_id) REFERENCES personas(user_id, id) ON DELETE CASCADE
);

DROP INDEX IF EXISTS idx_messages_user_persona_created;

CREATE INDEX IF NOT EXISTS idx_messages_user_persona_created_id
  ON messages(user_id, persona_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS usage_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_usage_sessions_user_started
  ON usage_sessions(user_id, started_at DESC);

ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_usage_sessions_open
  ON usage_sessions(user_id) WHERE ended_at IS NULL;

ALTER TABLE personas ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ NULL;

UPDATE personas p
SET last_message_at = sub.max_created_at
FROM (
  SELECT user_id, persona_id, MAX(created_at) AS max_created_at
  FROM messages
  WHERE role IN ('user', 'model')
  GROUP BY user_id, persona_id
) sub
WHERE p.user_id = sub.user_id
  AND p.id = sub.persona_id
  AND (p.last_message_at IS NULL OR p.last_message_at < sub.max_created_at);

CREATE INDEX IF NOT EXISTS idx_personas_user_pinned_activity
  ON personas(user_id, pinned DESC, last_message_at DESC NULLS LAST, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_global_memory (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL DEFAULT '',
  profile_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_global_memory ADD COLUMN IF NOT EXISTS profile_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS persona_memory (
  user_id UUID NOT NULL,
  persona_id TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  memory_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_update BOOLEAN NOT NULL DEFAULT true,
  use_global_memory BOOLEAN NOT NULL DEFAULT true,
  inject_recaps BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id),
  FOREIGN KEY (user_id, persona_id) REFERENCES personas(user_id, id) ON DELETE CASCADE
);

ALTER TABLE persona_memory ADD COLUMN IF NOT EXISTS memory_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE persona_memory ADD COLUMN IF NOT EXISTS inject_recaps BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE persona_memory ADD COLUMN IF NOT EXISTS items_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS call_summaries (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  summary TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id, persona_id) REFERENCES personas(user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_call_summaries_user_persona_created
  ON call_summaries(user_id, persona_id, created_at DESC);

CREATE TABLE IF NOT EXISTS persona_today_arc (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  beats_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  waking_day_started_at TIMESTAMPTZ NULL,
  last_activity_at TIMESTAMPTZ NULL,
  last_summarized_message_id TEXT NULL,
  last_summarized_created_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id),
  FOREIGN KEY (user_id, persona_id) REFERENCES personas(user_id, id) ON DELETE CASCADE
);

ALTER TABLE personas ADD COLUMN IF NOT EXISTS avatar_icon TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS avatar_image_url TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS group_name TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS sidebar_note TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS vibe_prompt TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS thinking_level TEXT NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS voice_fx JSONB NULL;
ALTER TABLE personas ADD COLUMN IF NOT EXISTS last_call_end JSONB NULL;

CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  created_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  label TEXT NOT NULL DEFAULT '',
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NULL,
  revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invite_codes_created_at
  ON invite_codes(created_at DESC);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS persona_templates (
  id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  default_name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  avatar_color TEXT NOT NULL,
  avatar_icon TEXT NULL,
  avatar_image_url TEXT NULL,
  voice_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'live',
  system_instruction TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_persona_templates_user_updated
  ON persona_templates(user_id, updated_at DESC, created_at DESC);

-- Granular Long-Term Analytics & Admin Telemetry (lightweight metadata/counters only)
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS engine TEXT NULL;
UPDATE usage_sessions
SET engine = CASE WHEN mode = 'duplex' THEN 'duplex1' ELSE 'live1' END
WHERE engine IS NULL;
ALTER TABLE usage_sessions ALTER COLUMN engine SET DEFAULT 'live1';
ALTER TABLE usage_sessions ALTER COLUMN engine SET NOT NULL;

ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS model TEXT NULL;
UPDATE usage_sessions
SET model = 'gemini-live-duplex-1'
WHERE model IS NULL AND (engine = 'duplex1' OR mode = 'duplex');

ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS persona_name_snapshot TEXT NULL;
UPDATE usage_sessions us
SET persona_name_snapshot = p.name
FROM personas p
WHERE us.user_id = p.user_id
  AND us.persona_id = p.id
  AND us.persona_name_snapshot IS NULL;

ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT 'desktop';
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS user_turns INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS ai_turns INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS images_sent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS screen_watch_used BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS camera_used BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS reconnect_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS thinking_level TEXT NULL;
ALTER TABLE usage_sessions ADD COLUMN IF NOT EXISTS thoughts_tokens_total INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_usage_sessions_persona_started
  ON usage_sessions(persona_id, started_at DESC);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS input_mode TEXT NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS has_image BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS turn_metrics JSONB NULL;

UPDATE messages
SET has_image = true,
    attachment_count = GREATEST(attachment_count, 1)
WHERE image_data_url IS NOT NULL
  AND (has_image = false OR attachment_count = 0);

CREATE INDEX IF NOT EXISTS idx_messages_user_created
  ON messages(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_persona_role
  ON messages(persona_id, role);
CREATE INDEX IF NOT EXISTS idx_messages_user_cameo_speaker_created
  ON messages (user_id, (meta_json->'cameoSpeaker'->>'personaId'), created_at DESC, id DESC)
  WHERE role = 'model' AND meta_json ? 'cameoSpeaker';

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NULL;

UPDATE users u
SET last_active_at = sub.last_ts
FROM (
  SELECT user_id, MAX(ts) AS last_ts
  FROM (
    SELECT user_id, COALESCE(last_seen_at, ended_at, started_at) AS ts
    FROM usage_sessions
    UNION ALL
    SELECT user_id, created_at AS ts
    FROM messages
    WHERE role IN ('user', 'model')
  ) activity
  GROUP BY user_id
) sub
WHERE u.id = sub.user_id
  AND u.last_active_at IS NULL;

CREATE TABLE IF NOT EXISTS ai_token_events (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_token_events_user_created
  ON ai_token_events(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS persona_memory_snapshots (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  added_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  removed_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  modified_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  word_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (user_id, persona_id) REFERENCES personas(user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_persona_memory_snapshots_user_persona_created
  ON persona_memory_snapshots(user_id, persona_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pinned_messages (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  pinned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id, message_id),
  FOREIGN KEY (user_id, persona_id, message_id)
    REFERENCES messages(user_id, persona_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pinned_messages_user_persona_pinned
  ON pinned_messages(user_id, persona_id, pinned_at DESC, message_id DESC);

ALTER TABLE call_summaries ADD COLUMN IF NOT EXISTS start_message_id TEXT NULL;
ALTER TABLE call_summaries ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NULL;
ALTER TABLE call_summaries ADD COLUMN IF NOT EXISTS duration_seconds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_summaries ADD COLUMN IF NOT EXISTS end_reason TEXT NULL;
ALTER TABLE call_summaries ADD COLUMN IF NOT EXISTS end_detail TEXT NULL;

CREATE TABLE IF NOT EXISTS message_embeddings (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  persona_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  embedding BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, persona_id, message_id),
  FOREIGN KEY (user_id, persona_id, message_id)
    REFERENCES messages(user_id, persona_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_message_embeddings_user_model
  ON message_embeddings(user_id, model);

CREATE TABLE IF NOT EXISTS voice_preview_cache (
  cache_key TEXT PRIMARY KEY,
  voice_name TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  audio_bytes BYTEA NOT NULL,
  byte_size INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_voice_preview_cache_model_prompt
  ON voice_preview_cache(model, prompt_hash);
`;

export async function initDatabase(): Promise<{ configured: boolean; connected: boolean }> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    dbConnected = false;
    pool = null;
    console.log(
      '[Vesper DB] DATABASE_URL is not set — running in local-only fallback mode (browser localStorage, auth disabled).'
    );
    return { configured: false, connected: false };
  }

  // Validate SESSION_SECRET eagerly at startup (throws in production if missing)
  resolveSessionSecret({
    envSecret: process.env.SESSION_SECRET,
    hasDatabaseUrl: true,
    isProduction: process.env.NODE_ENV === 'production',
  });
  if (isUsingDevFallbackSecret()) {
    console.warn(
      '[Vesper Auth] WARNING: SESSION_SECRET is unset in development — using deterministic dev fallback secret. Set SESSION_SECRET before deploying to production.'
    );
  }

  const nextPool = new Pool({
    connectionString,
    ssl: resolveSslConfig(connectionString),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
  });

  nextPool.on('error', (err) => {
    console.error('[Vesper DB] Unexpected idle client error:', err.message);
  });

  try {
    await nextPool.query('SELECT 1');
    await nextPool.query(MIGRATION_SQL);
    // Optional fast substring trigram index — never block startup if extension permissions are restricted
    try {
      await nextPool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
      await nextPool.query(
        'CREATE INDEX IF NOT EXISTS idx_messages_text_trgm ON messages USING GIN (text gin_trgm_ops)'
      );
    } catch (trgmErr) {
      const trgmMsg = trgmErr instanceof Error ? trgmErr.message : String(trgmErr);
      console.warn(
        `[Vesper DB] Optional pg_trgm search index skipped (falling back to standard scan): ${trgmMsg}`
      );
    }
    await nextPool.query('DELETE FROM sessions WHERE expires_at <= NOW()');
    pool = nextPool;
    dbConnected = true;
    console.log('[Vesper DB] PostgreSQL connected and schema migrations verified.');
    return { configured: true, connected: true };
  } catch (err) {
    dbConnected = false;
    await nextPool.end().catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Vesper DB] Failed to connect/migrate PostgreSQL: ${message}`);
    throw err;
  }
}

export async function closeDatabase(timeoutMs = 2_000): Promise<void> {
  dbConnected = false;
  if (pool) {
    const closing = pool;
    pool = null;
    const boundedMs = Math.max(250, Math.floor(timeoutMs));
    await Promise.race([
      closing.end().catch(() => {}),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, boundedMs);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
      }),
    ]);
  }
}
