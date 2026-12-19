import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import {
  buildVoicePreviewCacheKey,
  hashVoicePreviewPrompt,
  validateVoicePreviewAudioBytes,
  validateVoicePreviewName,
  VOICE_PREVIEW_MODEL,
  VOICE_PREVIEW_SAMPLE_TEXT,
} from '../utils/voicePreviewCache.ts';
import { getPool, isDbConnected } from './db.ts';

export interface StoredVoicePreview {
  cacheKey: string;
  voiceName: GeminiLiveVoiceName;
  model: string;
  promptHash: string;
  mimeType: string;
  audioBytes: Buffer;
  byteSize: number;
  updatedAt: string;
}

export interface SaveVoicePreviewInput {
  voiceName: GeminiLiveVoiceName;
  model?: string;
  sampleText?: string;
  mimeType: string;
  audioBytes: Buffer;
}

export interface VoicePreviewCacheStatus {
  model: string;
  promptHash: string;
  cachedVoices: GeminiLiveVoiceName[];
  updatedAtByVoice: Record<string, string>;
  cachedCount: number;
  persistent: boolean;
}

interface VoicePreviewCacheRow {
  cache_key: string;
  voice_name: string;
  model: string;
  prompt_hash: string;
  mime_type: string;
  audio_bytes: Buffer;
  byte_size: number;
  updated_at: Date | string;
}

interface VoicePreviewStatusRow {
  voice_name: string;
  updated_at: Date | string;
}

// Local-only fallback store used strictly when PostgreSQL is not configured (dev mode).
const localFallbackCache = new Map<string, StoredVoicePreview>();

function toIsoTimestamp(value: Date | string | null | undefined): string {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

/**
 * Looks up a cached voice preview by canonical cache_key.
 * Uses Postgres `voice_preview_cache` when connected, otherwise local in-memory Map.
 */
export async function getStoredVoicePreview(cacheKey: string): Promise<StoredVoicePreview | null> {
  if (!cacheKey) return null;

  if (!isDbConnected()) {
    return localFallbackCache.get(cacheKey) ?? null;
  }

  const pool = getPool();
  const result = await pool.query<VoicePreviewCacheRow>(
    `SELECT cache_key, voice_name, model, prompt_hash, mime_type, audio_bytes, byte_size, updated_at
     FROM voice_preview_cache
     WHERE cache_key = $1
     LIMIT 1`,
    [cacheKey]
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  const validVoice = validateVoicePreviewName(row.voice_name);
  if (!validVoice || !Buffer.isBuffer(row.audio_bytes)) {
    return null;
  }

  const check = validateVoicePreviewAudioBytes(row.audio_bytes, row.mime_type);
  if (!check.ok) {
    return null;
  }

  return {
    cacheKey: row.cache_key,
    voiceName: validVoice,
    model: row.model,
    promptHash: row.prompt_hash,
    mimeType: check.mimeType,
    audioBytes: row.audio_bytes,
    byteSize: check.byteSize,
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

/**
 * Validates and persists a generated voice preview clip.
 * In Postgres mode, runs the UPSERT and stale-key DELETE for the same voice inside a
 * single transaction so a partial failure never leaves a previously cached voice missing.
 */
export async function saveStoredVoicePreview(
  input: SaveVoicePreviewInput
): Promise<StoredVoicePreview> {
  const voiceName = validateVoicePreviewName(input.voiceName);
  if (!voiceName) {
    throw new Error('Cannot cache preview for an unsupported voice name.');
  }

  const model = (input.model ?? VOICE_PREVIEW_MODEL).trim();
  const sampleText = (input.sampleText ?? VOICE_PREVIEW_SAMPLE_TEXT).trim();
  const cacheKey = buildVoicePreviewCacheKey(voiceName, model, sampleText);
  if (!cacheKey) {
    throw new Error('Cannot build cache key for voice preview.');
  }

  const validation = validateVoicePreviewAudioBytes(input.audioBytes, input.mimeType);
  if (!validation.ok) {
    throw new Error(validation.reason);
  }

  const promptHash = hashVoicePreviewPrompt(sampleText);

  if (!isDbConnected()) {
    const updatedAt = new Date().toISOString();
    const stored: StoredVoicePreview = {
      cacheKey,
      voiceName,
      model,
      promptHash,
      mimeType: validation.mimeType,
      audioBytes: Buffer.from(input.audioBytes),
      byteSize: validation.byteSize,
      updatedAt,
    };
    localFallbackCache.set(cacheKey, stored);
    for (const [key, entry] of localFallbackCache) {
      if (entry.voiceName === voiceName && key !== cacheKey) {
        localFallbackCache.delete(key);
      }
    }
    return stored;
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const upsertRes = await client.query<{ updated_at: Date | string }>(
      `INSERT INTO voice_preview_cache (
         cache_key, voice_name, model, prompt_hash, mime_type, audio_bytes, byte_size, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (cache_key) DO UPDATE SET
         mime_type = EXCLUDED.mime_type,
         audio_bytes = EXCLUDED.audio_bytes,
         byte_size = EXCLUDED.byte_size,
         updated_at = NOW()
       RETURNING updated_at`,
      [
        cacheKey,
        voiceName,
        model,
        promptHash,
        validation.mimeType,
        input.audioBytes,
        validation.byteSize,
      ]
    );
    await client.query(
      `DELETE FROM voice_preview_cache
       WHERE voice_name = $1 AND cache_key <> $2`,
      [voiceName, cacheKey]
    );
    await client.query('COMMIT');

    return {
      cacheKey,
      voiceName,
      model,
      promptHash,
      mimeType: validation.mimeType,
      audioBytes: input.audioBytes,
      byteSize: validation.byteSize,
      updatedAt: toIsoTimestamp(upsertRes.rows[0]?.updated_at),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Returns lightweight cache status for the active preview model + prompt without loading audio bytes.
 */
export async function listStoredVoicePreviewStatus(
  model = VOICE_PREVIEW_MODEL,
  sampleText = VOICE_PREVIEW_SAMPLE_TEXT
): Promise<VoicePreviewCacheStatus> {
  const cleanModel = model.trim();
  const promptHash = hashVoicePreviewPrompt(sampleText);

  if (!isDbConnected()) {
    const cachedVoices: GeminiLiveVoiceName[] = [];
    const updatedAtByVoice: Record<string, string> = {};
    for (const entry of localFallbackCache.values()) {
      if (entry.model === cleanModel && entry.promptHash === promptHash) {
        cachedVoices.push(entry.voiceName);
        updatedAtByVoice[entry.voiceName] = entry.updatedAt;
      }
    }
    return {
      model: cleanModel,
      promptHash,
      cachedVoices,
      updatedAtByVoice,
      cachedCount: cachedVoices.length,
      persistent: false,
    };
  }

  const pool = getPool();
  const result = await pool.query<VoicePreviewStatusRow>(
    `SELECT voice_name, updated_at
     FROM voice_preview_cache
     WHERE model = $1 AND prompt_hash = $2`,
    [cleanModel, promptHash]
  );

  const cachedVoices: GeminiLiveVoiceName[] = [];
  const updatedAtByVoice: Record<string, string> = {};
  for (const row of result.rows) {
    const validVoice = validateVoicePreviewName(row.voice_name);
    if (!validVoice) continue;
    cachedVoices.push(validVoice);
    updatedAtByVoice[validVoice] = toIsoTimestamp(row.updated_at);
  }

  return {
    model: cleanModel,
    promptHash,
    cachedVoices,
    updatedAtByVoice,
    cachedCount: cachedVoices.length,
    persistent: true,
  };
}
