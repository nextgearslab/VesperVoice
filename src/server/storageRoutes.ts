import crypto from 'node:crypto';
import express from 'express';
import type { Response } from 'express';
import {
  DEFAULT_LIVE_MODEL_ID,
  DEFAULT_SYSTEM_INSTRUCTIONS,
  normalizeLiveModelId,
} from '../constants/defaultPrompt.ts';
import { AVATAR_COLOR_OPTIONS, isValidVoiceName } from '../constants/personas.ts';
import type { RequestWithAuth } from './auth.ts';
import {
  decryptSecret,
  encryptSecret,
  maskApiKeyPreview,
  resolveSessionSecret,
} from './cryptoUtils.ts';
import { getPool, isDbConfigured, isDbConnected } from './db.ts';

interface PersonaRow {
  id: string;
  name: string;
  avatar_color: string;
  voice_name: string;
  mode: string;
  system_instruction: string;
  sort_order: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface MessageRow {
  id: string;
  persona_id: string;
  role: string;
  text: string;
  image_data_url: string | null;
  meta_json: Record<string, unknown> | null;
  created_at: Date | string;
}

function getActiveSessionSecret(): string {
  return resolveSessionSecret({
    envSecret: process.env.SESSION_SECRET,
    hasDatabaseUrl: isDbConfigured(),
    isProduction: process.env.NODE_ENV === 'production',
  });
}

function requireAuthedDbUser(req: RequestWithAuth, res: Response): { userId: string } | null {
  if (!isDbConfigured() || !isDbConnected()) {
    res.status(503).json({ error: 'Database persistence is not enabled on this server.' });
    return null;
  }
  if (!req.authUser?.id) {
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }
  return { userId: req.authUser.id };
}

function sanitizePersonaInput(raw: unknown, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 120)
      : `persona-${crypto.randomUUID().slice(0, 12)}`;
  const name =
    typeof obj.name === 'string' && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 60)
      : `Persona ${fallbackIndex + 1}`;
  const avatarColor =
    typeof obj.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.avatarColor)
      ? obj.avatarColor
      : AVATAR_COLOR_OPTIONS[fallbackIndex % AVATAR_COLOR_OPTIONS.length].hex;
  const voiceName = isValidVoiceName(obj.voiceName) ? obj.voiceName : 'Aoede';
  const mode = obj.mode === 'duplex' ? 'duplex' : 'live';
  const systemInstruction =
    typeof obj.systemInstruction === 'string' && obj.systemInstruction.trim().length > 0
      ? obj.systemInstruction.slice(0, 64_000)
      : DEFAULT_SYSTEM_INSTRUCTIONS;
  const sortOrder =
    typeof obj.sortOrder === 'number' && Number.isFinite(obj.sortOrder)
      ? Math.floor(obj.sortOrder)
      : fallbackIndex;

  return {
    id,
    name,
    avatarColor,
    voiceName,
    mode,
    systemInstruction,
    sortOrder,
  };
}

function parseTimestampToDate(rawCreatedAt: unknown, rawTimestamp: unknown): Date {
  if (typeof rawCreatedAt === 'string' && rawCreatedAt.trim()) {
    const parsed = Date.parse(rawCreatedAt);
    if (Number.isFinite(parsed)) {
      return new Date(parsed);
    }
  }
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) && rawTimestamp > 0) {
    return new Date(rawTimestamp);
  }
  return new Date();
}

function sanitizeMessageInput(raw: unknown, fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawRole = typeof obj.role === 'string' ? obj.role : typeof obj.speaker === 'string' ? obj.speaker : '';
  if (rawRole !== 'user' && rawRole !== 'model' && rawRole !== 'system') {
    return null;
  }
  const text = typeof obj.text === 'string' ? obj.text.slice(0, 32_000) : '';
  const createdAtDate = parseTimestampToDate(obj.createdAt, obj.timestamp);
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 140)
      : `${rawRole}-${createdAtDate.getTime()}-${fallbackIndex + 1}`;

  const rawImage =
    typeof obj.imageDataUrl === 'string'
      ? obj.imageDataUrl
      : typeof obj.imageThumbnail === 'string'
        ? obj.imageThumbnail
        : null;
  const imageDataUrl =
    rawImage && rawImage.startsWith('data:image/') && rawImage.length <= 1_500_000
      ? rawImage
      : null;

  if (!text.trim() && !imageDataUrl) {
    return null;
  }

  const metaJson: Record<string, unknown> = {
    kind: obj.kind === 'divider' || rawRole === 'system' ? 'divider' : 'message',
  };
  if (obj.interrupted === true) metaJson.interrupted = true;
  if (obj.grounded === true) metaJson.grounded = true;
  if (typeof obj.transcriptId === 'string' && obj.transcriptId.trim()) {
    metaJson.transcriptId = obj.transcriptId.trim().slice(0, 140);
  }

  return {
    id,
    role: rawRole,
    text,
    imageDataUrl,
    metaJson,
    createdAtDate,
  };
}

function mapMessageRowToCaption(row: MessageRow) {
  const createdAtDate = new Date(row.created_at);
  const timestamp = Number.isFinite(createdAtDate.getTime()) ? createdAtDate.getTime() : Date.now();
  const meta = row.meta_json && typeof row.meta_json === 'object' ? row.meta_json : {};
  const speaker =
    row.role === 'user' || row.role === 'model' || row.role === 'system' ? row.role : 'model';

  return {
    id: row.id,
    ...(typeof meta.transcriptId === 'string' ? { transcriptId: meta.transcriptId } : {}),
    speaker,
    text: row.text,
    timestamp,
    createdAt: createdAtDate.toISOString(),
    isFinal: true,
    ...(meta.interrupted === true ? { interrupted: true } : {}),
    ...(meta.grounded === true ? { grounded: true } : {}),
    ...(row.image_data_url ? { imageThumbnail: row.image_data_url } : {}),
    kind: meta.kind === 'divider' || speaker === 'system' ? 'divider' : 'message',
  };
}

function sanitizeSyncedSettingsPatch(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  if (obj.liveModel !== undefined) {
    patch.liveModel = normalizeLiveModelId(obj.liveModel);
  }
  if (typeof obj.googleSearchEnabled === 'boolean') {
    patch.googleSearchEnabled = obj.googleSearchEnabled;
  }
  if (typeof obj.pushToTalkEnabled === 'boolean') {
    patch.pushToTalkEnabled = obj.pushToTalkEnabled;
  }
  if (typeof obj.callChimesEnabled === 'boolean') {
    patch.callChimesEnabled = obj.callChimesEnabled;
  }
  if (typeof obj.aiVolume === 'number' && Number.isFinite(obj.aiVolume)) {
    patch.aiVolume = Math.max(0, Math.min(1, Math.round(obj.aiVolume * 100) / 100));
  }
  if (typeof obj.activePersonaId === 'string' && obj.activePersonaId.trim()) {
    patch.activePersonaId = obj.activePersonaId.trim().slice(0, 120);
  }
  // Explicitly omit micDeviceId (stays per-device in localStorage) and customApiKey (handled separately via AES-256-GCM)
  return patch;
}

export function createStorageRouter(): express.Router {
  const router = express.Router();

  // ---- Personas CRUD ----

  router.get('/personas', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const personasRes = await pool.query<PersonaRow>(
        `SELECT id, name, avatar_color, voice_name, mode, system_instruction, sort_order, created_at, updated_at
         FROM personas
         WHERE user_id = $1
         ORDER BY sort_order ASC, created_at ASC`,
        [auth.userId]
      );

      if (personasRes.rows.length === 0) {
        res.json({ personas: [], isEmptyAccount: true });
        return;
      }

      const messagesRes = await pool.query<MessageRow>(
        `SELECT id, persona_id, role, text, image_data_url, meta_json, created_at
         FROM (
           SELECT
             id, persona_id, role, text, image_data_url, meta_json, created_at,
             ROW_NUMBER() OVER (PARTITION BY persona_id ORDER BY created_at DESC, id DESC) AS rn
           FROM messages
           WHERE user_id = $1
         ) ranked
         WHERE rn <= 300
         ORDER BY created_at ASC, id ASC`,
        [auth.userId]
      );

      const messagesByPersona = new Map<string, ReturnType<typeof mapMessageRowToCaption>[]>();
      for (const row of messagesRes.rows) {
        const list = messagesByPersona.get(row.persona_id) ?? [];
        list.push(mapMessageRowToCaption(row));
        messagesByPersona.set(row.persona_id, list);
      }

      const personas = personasRes.rows.map((p) => ({
        id: p.id,
        name: p.name,
        avatarColor: p.avatar_color,
        voiceName: isValidVoiceName(p.voice_name) ? p.voice_name : 'Aoede',
        mode: p.mode === 'duplex' ? 'duplex' : 'live',
        systemInstruction: p.system_instruction,
        captions: messagesByPersona.get(p.id) ?? [],
        resumptionHandle: null,
      }));

      res.json({ personas, isEmptyAccount: false });
    } catch {
      res.status(500).json({ error: 'Failed to load personas from database.' });
    }
  });

  router.post('/personas', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const clean = sanitizePersonaInput(req.body, 0);
    if (!clean) {
      res.status(400).json({ error: 'Invalid persona payload.' });
      return;
    }

    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO personas (id, user_id, name, avatar_color, voice_name, mode, system_instruction, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (user_id, id) DO UPDATE SET
           name = EXCLUDED.name,
           avatar_color = EXCLUDED.avatar_color,
           voice_name = EXCLUDED.voice_name,
           mode = EXCLUDED.mode,
           system_instruction = EXCLUDED.system_instruction,
           sort_order = EXCLUDED.sort_order,
           updated_at = NOW()`,
        [
          clean.id,
          auth.userId,
          clean.name,
          clean.avatarColor,
          clean.voiceName,
          clean.mode,
          clean.systemInstruction,
          clean.sortOrder,
        ]
      );

      res.status(201).json({
        persona: {
          ...clean,
          captions: [],
          resumptionHandle: null,
        },
      });
    } catch {
      res.status(500).json({ error: 'Failed to save persona.' });
    }
  });

  router.put('/personas/:id', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    try {
      const pool = getPool();
      const existingRes = await pool.query<PersonaRow>(
        `SELECT id, name, avatar_color, voice_name, mode, system_instruction, sort_order
         FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1`,
        [auth.userId, personaId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        const created = sanitizePersonaInput({ ...body, id: personaId }, 0);
        if (!created) {
          res.status(404).json({ error: 'Persona not found.' });
          return;
        }
        await pool.query(
          `INSERT INTO personas (id, user_id, name, avatar_color, voice_name, mode, system_instruction, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            created.id,
            auth.userId,
            created.name,
            created.avatarColor,
            created.voiceName,
            created.mode,
            created.systemInstruction,
            created.sortOrder,
          ]
        );
        res.json({ ok: true, id: created.id });
        return;
      }

      const nextName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 60)
          : existing.name;
      const nextColor =
        typeof body.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.avatarColor)
          ? body.avatarColor
          : existing.avatar_color;
      const nextVoice =
        body.voiceName !== undefined && isValidVoiceName(body.voiceName)
          ? body.voiceName
          : existing.voice_name;
      const nextMode =
        body.mode !== undefined ? (body.mode === 'duplex' ? 'duplex' : 'live') : existing.mode;
      const nextInstruction =
        typeof body.systemInstruction === 'string' && body.systemInstruction.trim()
          ? body.systemInstruction.slice(0, 64_000)
          : existing.system_instruction;
      const nextSortOrder =
        typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
          ? Math.floor(body.sortOrder)
          : existing.sort_order;

      await pool.query(
        `UPDATE personas
         SET name = $3, avatar_color = $4, voice_name = $5, mode = $6,
             system_instruction = $7, sort_order = $8, updated_at = NOW()
         WHERE user_id = $1 AND id = $2`,
        [
          auth.userId,
          personaId,
          nextName,
          nextColor,
          nextVoice,
          nextMode,
          nextInstruction,
          nextSortOrder,
        ]
      );

      res.json({ ok: true, id: personaId });
    } catch {
      res.status(500).json({ error: 'Failed to update persona.' });
    }
  });

  router.delete('/personas/:id', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    if (!personaId) {
      res.status(400).json({ error: 'Invalid persona ID.' });
      return;
    }

    try {
      const pool = getPool();
      await pool.query('DELETE FROM personas WHERE user_id = $1 AND id = $2', [
        auth.userId,
        personaId,
      ]);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete persona.' });
    }
  });

  // ---- Messages CRUD ----

  router.get('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const rawLimit = Number(req.query.limit ?? 150);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(300, Math.floor(rawLimit))) : 150;
    const rawBefore = typeof req.query.before === 'string' ? req.query.before.trim() : '';
    const beforeMs = rawBefore ? Date.parse(rawBefore) : NaN;

    try {
      const pool = getPool();
      const rowsRes = Number.isFinite(beforeMs)
        ? await pool.query<MessageRow>(
            `SELECT id, persona_id, role, text, image_data_url, meta_json, created_at
             FROM messages
             WHERE user_id = $1 AND persona_id = $2 AND created_at < $3
             ORDER BY created_at DESC, id DESC
             LIMIT $4`,
            [auth.userId, personaId, new Date(beforeMs), limit + 1]
          )
        : await pool.query<MessageRow>(
            `SELECT id, persona_id, role, text, image_data_url, meta_json, created_at
             FROM messages
             WHERE user_id = $1 AND persona_id = $2
             ORDER BY created_at DESC, id DESC
             LIMIT $3`,
            [auth.userId, personaId, limit + 1]
          );

      const hasMore = rowsRes.rows.length > limit;
      const pageRows = rowsRes.rows.slice(0, limit).reverse();
      res.json({
        messages: pageRows.map(mapMessageRowToCaption),
        hasMore,
      });
    } catch {
      res.status(500).json({ error: 'Failed to load messages.' });
    }
  });

  router.post('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawItems = Array.isArray(body.messages) ? body.messages : [body];

    const sanitized = rawItems
      .map((item, idx) => sanitizeMessageInput(item, idx))
      .filter((item): item is NonNullable<typeof item> => item !== null);

    if (sanitized.length === 0) {
      res.status(400).json({ error: 'No valid message payload provided.' });
      return;
    }

    try {
      const pool = getPool();
      const ownerCheck = await pool.query<{ id: string }>(
        'SELECT id FROM personas WHERE user_id = $1 AND id = $2 LIMIT 1',
        [auth.userId, personaId]
      );
      if (ownerCheck.rows.length === 0) {
        res.status(404).json({ error: 'Persona not found.' });
        return;
      }

      for (const msg of sanitized) {
        await pool.query(
          `INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, meta_json, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
           ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
             text = EXCLUDED.text,
             image_data_url = COALESCE(EXCLUDED.image_data_url, messages.image_data_url),
             meta_json = EXCLUDED.meta_json`,
          [
            msg.id,
            personaId,
            auth.userId,
            msg.role,
            msg.text,
            msg.imageDataUrl,
            JSON.stringify(msg.metaJson),
            msg.createdAtDate,
          ]
        );
      }

      res.status(201).json({ ok: true, savedCount: sanitized.length });
    } catch {
      res.status(500).json({ error: 'Failed to persist message.' });
    }
  });

  router.delete('/personas/:id/messages/:messageId', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);
    const messageId = String(req.params.messageId ?? '').trim().slice(0, 140);

    try {
      const pool = getPool();
      await pool.query(
        'DELETE FROM messages WHERE user_id = $1 AND persona_id = $2 AND id = $3',
        [auth.userId, personaId, messageId]
      );
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to delete message.' });
    }
  });

  router.delete('/personas/:id/messages', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const personaId = String(req.params.id ?? '').trim().slice(0, 120);

    try {
      const pool = getPool();
      await pool.query('DELETE FROM messages WHERE user_id = $1 AND persona_id = $2', [
        auth.userId,
        personaId,
      ]);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to clear chat history.' });
    }
  });

  // ---- User Settings (Synced prefs + AES-256-GCM encrypted API key) ----

  router.get('/settings', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<{
        encrypted_api_key: string | null;
        settings_json: Record<string, unknown> | null;
      }>(
        `SELECT encrypted_api_key, settings_json
         FROM user_settings
         WHERE user_id = $1
         LIMIT 1`,
        [auth.userId]
      );

      const row = result.rows[0];
      const rawSettings = row?.settings_json && typeof row.settings_json === 'object' ? row.settings_json : {};
      const decryptedKey = row?.encrypted_api_key
        ? decryptSecret(row.encrypted_api_key, getActiveSessionSecret())
        : null;

      res.json({
        settings: {
          liveModel: normalizeLiveModelId(rawSettings.liveModel ?? DEFAULT_LIVE_MODEL_ID),
          googleSearchEnabled:
            typeof rawSettings.googleSearchEnabled === 'boolean'
              ? rawSettings.googleSearchEnabled
              : false,
          pushToTalkEnabled:
            typeof rawSettings.pushToTalkEnabled === 'boolean'
              ? rawSettings.pushToTalkEnabled
              : false,
          callChimesEnabled:
            typeof rawSettings.callChimesEnabled === 'boolean'
              ? rawSettings.callChimesEnabled
              : true,
          aiVolume:
            typeof rawSettings.aiVolume === 'number' && Number.isFinite(rawSettings.aiVolume)
              ? Math.max(0, Math.min(1, rawSettings.aiVolume))
              : 1,
          activePersonaId:
            typeof rawSettings.activePersonaId === 'string' ? rawSettings.activePersonaId : null,
        },
        hasSavedCustomApiKey: Boolean(decryptedKey),
        apiKeyPreview: maskApiKeyPreview(decryptedKey),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load synced settings.' });
    }
  });

  router.put('/settings', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const settingsPatch = sanitizeSyncedSettingsPatch(body.settings ?? body);

    const clearCustomApiKey = body.clearCustomApiKey === true;
    const incomingApiKey =
      typeof body.customApiKey === 'string' ? body.customApiKey.trim().slice(0, 256) : '';

    try {
      const pool = getPool();
      const existingRes = await pool.query<{
        encrypted_api_key: string | null;
        settings_json: Record<string, unknown> | null;
      }>(
        `SELECT encrypted_api_key, settings_json
         FROM user_settings
         WHERE user_id = $1
         LIMIT 1`,
        [auth.userId]
      );

      const existing = existingRes.rows[0];
      const mergedSettings = {
        ...(existing?.settings_json && typeof existing.settings_json === 'object'
          ? existing.settings_json
          : {}),
        ...settingsPatch,
      };

      const secret = getActiveSessionSecret();
      let nextEncryptedKey = existing?.encrypted_api_key ?? null;
      if (clearCustomApiKey) {
        nextEncryptedKey = null;
      } else if (incomingApiKey.length > 0) {
        nextEncryptedKey = encryptSecret(incomingApiKey, secret);
      }

      await pool.query(
        `INSERT INTO user_settings (user_id, encrypted_api_key, settings_json, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           encrypted_api_key = EXCLUDED.encrypted_api_key,
           settings_json = EXCLUDED.settings_json,
           updated_at = NOW()`,
        [auth.userId, nextEncryptedKey, JSON.stringify(mergedSettings)]
      );

      const decryptedKey = nextEncryptedKey ? decryptSecret(nextEncryptedKey, secret) : null;
      res.json({
        settings: mergedSettings,
        hasSavedCustomApiKey: Boolean(decryptedKey),
        apiKeyPreview: maskApiKeyPreview(decryptedKey),
      });
    } catch {
      res.status(500).json({ error: 'Failed to save synced settings.' });
    }
  });

  // ---- 1-Click Bulk Import (Merges/Upserts personas & messages cleanly; NEVER imports raw API keys) ----

  router.post('/import', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const rawPersonas = Array.isArray(body.personas) ? body.personas : [];
    if (rawPersonas.length === 0) {
      res.status(400).json({ error: 'No personas provided to import.' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let importedPersonas = 0;
      let importedMessages = 0;

      for (let i = 0; i < rawPersonas.length; i += 1) {
        const rawPersona = rawPersonas[i];
        const cleanPersona = sanitizePersonaInput(rawPersona, i);
        if (!cleanPersona) continue;

        await client.query(
          `INSERT INTO personas (id, user_id, name, avatar_color, voice_name, mode, system_instruction, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id, id) DO UPDATE SET
             name = EXCLUDED.name,
             avatar_color = EXCLUDED.avatar_color,
             voice_name = EXCLUDED.voice_name,
             mode = EXCLUDED.mode,
             system_instruction = EXCLUDED.system_instruction,
             sort_order = EXCLUDED.sort_order,
             updated_at = NOW()`,
          [
            cleanPersona.id,
            auth.userId,
            cleanPersona.name,
            cleanPersona.avatarColor,
            cleanPersona.voiceName,
            cleanPersona.mode,
            cleanPersona.systemInstruction,
            cleanPersona.sortOrder,
          ]
        );
        importedPersonas += 1;

        const rawCaptions =
          rawPersona && typeof rawPersona === 'object' && Array.isArray((rawPersona as Record<string, unknown>).captions)
            ? ((rawPersona as Record<string, unknown>).captions as unknown[])
            : [];

        for (let j = 0; j < rawCaptions.length; j += 1) {
          const cleanMsg = sanitizeMessageInput(rawCaptions[j], j);
          if (!cleanMsg) continue;

          await client.query(
            `INSERT INTO messages (id, persona_id, user_id, role, text, image_data_url, meta_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
             ON CONFLICT (user_id, persona_id, id) DO UPDATE SET
               text = EXCLUDED.text,
               image_data_url = COALESCE(EXCLUDED.image_data_url, messages.image_data_url),
               meta_json = EXCLUDED.meta_json`,
            [
              cleanMsg.id,
              cleanPersona.id,
              auth.userId,
              cleanMsg.role,
              cleanMsg.text,
              cleanMsg.imageDataUrl,
              JSON.stringify(cleanMsg.metaJson),
              cleanMsg.createdAtDate,
            ]
          );
          importedMessages += 1;
        }
      }

      // Optionally merge safe non-secret preferences if provided
      const safeSettingsPatch = sanitizeSyncedSettingsPatch(body.settings);
      if (typeof body.activePersonaId === 'string' && body.activePersonaId.trim()) {
        safeSettingsPatch.activePersonaId = body.activePersonaId.trim().slice(0, 120);
      }
      if (Object.keys(safeSettingsPatch).length > 0) {
        await client.query(
          `INSERT INTO user_settings (user_id, settings_json, updated_at)
           VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (user_id) DO UPDATE SET
             settings_json = user_settings.settings_json || EXCLUDED.settings_json,
             updated_at = NOW()`,
          [auth.userId, JSON.stringify(safeSettingsPatch)]
        );
      }

      await client.query('COMMIT');
      res.json({
        ok: true,
        importedPersonas,
        importedMessages,
      });
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      res.status(500).json({ error: 'Failed to import personas and chats.' });
    } finally {
      client.release();
    }
  });

  // ---- Usage Session Tracking ----

  router.post('/usage/start', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const personaId =
      typeof body.personaId === 'string' && body.personaId.trim()
        ? body.personaId.trim().slice(0, 120)
        : 'unknown';
    const mode = body.mode === 'duplex' ? 'duplex' : 'live';
    const sessionId = crypto.randomUUID();

    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO usage_sessions (id, user_id, persona_id, mode, started_at, duration_seconds)
         VALUES ($1, $2, $3, $4, NOW(), 0)`,
        [sessionId, auth.userId, personaId, mode]
      );
      res.status(201).json({ id: sessionId });
    } catch {
      res.status(500).json({ error: 'Failed to log usage session start.' });
    }
  });

  router.post('/usage/:id/end', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    const sessionId = String(req.params.id ?? '').trim();
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const durationSeconds =
      typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)
        ? Math.max(0, Math.floor(body.durationSeconds))
        : 0;

    try {
      const pool = getPool();
      await pool.query(
        `UPDATE usage_sessions
         SET ended_at = NOW(), duration_seconds = $3
         WHERE id = $1 AND user_id = $2`,
        [sessionId, auth.userId, durationSeconds]
      );
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Failed to update usage session.' });
    }
  });

  router.get('/usage', async (req: RequestWithAuth, res: Response) => {
    const auth = requireAuthedDbUser(req, res);
    if (!auth) return;

    try {
      const pool = getPool();
      const result = await pool.query<{
        id: string;
        persona_id: string;
        mode: string;
        started_at: Date | string;
        ended_at: Date | string | null;
        duration_seconds: number;
      }>(
        `SELECT id, persona_id, mode, started_at, ended_at, duration_seconds
         FROM usage_sessions
         WHERE user_id = $1
         ORDER BY started_at DESC
         LIMIT 50`,
        [auth.userId]
      );
      res.json({ sessions: result.rows });
    } catch {
      res.status(500).json({ error: 'Failed to load usage sessions.' });
    }
  });

  return router;
}
