import { isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import { base64ToBytes, OUTPUT_SAMPLE_RATE } from './audioCodec.ts';

export const VOICE_PREVIEW_MODEL = 'gemini-3.8-flash-lite-tts';
export const VOICE_PREVIEW_SAMPLE_TEXT =
  "Hey, what's up? This is how I'll sound when we're hanging out on a call.";
export const VOICE_PREVIEW_CACHE_VERSION = 'v1';

export const VOICE_PREVIEW_MIN_BYTES = 128;
export const VOICE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024; // 10 MB safety ceiling

export const VOICE_PREVIEW_REFRESH_COOLDOWN_MS = 5_000;
export const VOICE_PREVIEW_REFRESH_WINDOW_MS = 60_000;
export const VOICE_PREVIEW_REFRESH_MAX_PER_WINDOW = 10;

export interface CachedVoicePreview {
  voiceName: string;
  audioBase64: string;
  mimeType: string;
  cacheKey?: string;
  updatedAt?: string | null;
}

export type VoicePreviewAudioValidationResult =
  | { ok: true; mimeType: string; byteSize: number }
  | { ok: false; reason: string };

export type VoiceRefreshRateLimitResult =
  | { allowed: true }
  | {
      allowed: false;
      retryAfterSeconds: number;
      reason: 'voice_cooldown' | 'window_limit';
    };

/**
 * Validates a raw voice name against the strict 30-voice Gemini Live catalog.
 */
export function validateVoicePreviewName(rawVoiceName: unknown): GeminiLiveVoiceName | null {
  if (typeof rawVoiceName !== 'string') {
    return null;
  }
  const trimmed = rawVoiceName.trim();
  return isValidVoiceName(trimmed) ? trimmed : null;
}

/**
 * Tiny deterministic 64-bit FNV-1a hash over UTF-8 bytes, returned as 16 lowercase hex chars.
 * Shared identically between Node and browsers for cache-key prompt fingerprinting.
 */
export function fnv1a64Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Hashes the voice preview sample prompt so changing the sample phrase invalidates old entries.
 */
export function hashVoicePreviewPrompt(sampleText = VOICE_PREVIEW_SAMPLE_TEXT): string {
  return fnv1a64Hex(sampleText.trim());
}

/**
 * Builds the canonical cache key for an allowlisted voice + model + prompt text.
 * Returns null if the voice is not in the 30-voice catalog or model/prompt is blank.
 */
export function buildVoicePreviewCacheKey(
  rawVoiceName: unknown,
  model = VOICE_PREVIEW_MODEL,
  sampleText = VOICE_PREVIEW_SAMPLE_TEXT
): string | null {
  const voiceName = validateVoicePreviewName(rawVoiceName);
  const cleanModel = typeof model === 'string' ? model.trim() : '';
  const cleanText = typeof sampleText === 'string' ? sampleText.trim() : '';
  if (!voiceName || !cleanModel || !cleanText) {
    return null;
  }
  const promptHash = hashVoicePreviewPrompt(cleanText);
  return `${VOICE_PREVIEW_CACHE_VERSION}:${voiceName}:${cleanModel}:${promptHash}`;
}

/**
 * Validates decoded preview audio bytes and MIME type before storing in persistent cache.
 * Rejects empty/corrupt/oversized payloads and non-audio MIME types so errors are never cached.
 */
export function validateVoicePreviewAudioBytes(
  bytes: Uint8Array | null | undefined,
  rawMimeType?: string | null
): VoicePreviewAudioValidationResult {
  if (!bytes || bytes.byteLength < VOICE_PREVIEW_MIN_BYTES) {
    return {
      ok: false,
      reason: 'Preview audio payload is empty or too small to be valid audio.',
    };
  }
  if (bytes.byteLength > VOICE_PREVIEW_MAX_BYTES) {
    return {
      ok: false,
      reason: 'Preview audio payload exceeds maximum allowed cache size.',
    };
  }
  const normalizedMime =
    typeof rawMimeType === 'string' && rawMimeType.trim().length > 0
      ? rawMimeType.trim().toLowerCase()
      : 'audio/wav';
  if (!normalizedMime.startsWith('audio/')) {
    return {
      ok: false,
      reason: `Unsupported preview MIME type: ${normalizedMime}`,
    };
  }
  return {
    ok: true,
    mimeType: normalizedMime,
    byteSize: bytes.byteLength,
  };
}

/**
 * Parses force-refresh flags from query string (?refresh=1 / ?refresh=true) or JSON body ({ forceRefresh: true }).
 */
export function parseForceRefreshFlag(queryValue: unknown, bodyValue: unknown): boolean {
  if (bodyValue === true || bodyValue === 'true' || bodyValue === '1' || bodyValue === 1) {
    return true;
  }
  if (typeof queryValue === 'string') {
    const normalized = queryValue.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }
  if (Array.isArray(queryValue) && queryValue.length > 0) {
    return parseForceRefreshFlag(queryValue[0], false);
  }
  return false;
}

/**
 * Verifies whether a client L1 (RAM or IndexedDB) voice preview entry is fresh against both
 * the expected cache key and the server's reported updatedAt timestamp (cross-device invalidation).
 */
export function isClientVoicePreviewFresh(
  entry: Pick<CachedVoicePreview, 'cacheKey' | 'updatedAt'> | null | undefined,
  expectedCacheKey: string,
  serverUpdatedAt?: string | null
): boolean {
  if (!entry) {
    return false;
  }
  if (entry.cacheKey && entry.cacheKey !== expectedCacheKey) {
    return false;
  }
  if (typeof serverUpdatedAt === 'string' && serverUpdatedAt.trim().length > 0) {
    return typeof entry.updatedAt === 'string' && entry.updatedAt === serverUpdatedAt;
  }
  return true;
}

/**
 * Lightweight in-memory rate limiter for force-refresh requests to guard against accidental
 * double-clicks or spam without throttling normal cache hits or initial misses.
 */
export class VoicePreviewRefreshLimiter {
  private readonly cooldownMs: number;
  private readonly windowMs: number;
  private readonly maxPerWindow: number;
  private readonly lastByActorVoice = new Map<string, number>();
  private readonly historyByActor = new Map<string, number[]>();

  constructor(options?: {
    cooldownMs?: number;
    windowMs?: number;
    maxPerWindow?: number;
  }) {
    this.cooldownMs = options?.cooldownMs ?? VOICE_PREVIEW_REFRESH_COOLDOWN_MS;
    this.windowMs = options?.windowMs ?? VOICE_PREVIEW_REFRESH_WINDOW_MS;
    this.maxPerWindow = options?.maxPerWindow ?? VOICE_PREVIEW_REFRESH_MAX_PER_WINDOW;
  }

  checkAndRecord(
    actorKey: string,
    voiceName: GeminiLiveVoiceName,
    nowMs = Date.now()
  ): VoiceRefreshRateLimitResult {
    const cleanActor = actorKey.trim() || 'anonymous';
    const voiceKey = `${cleanActor}:${voiceName}`;

    const lastVoiceAt = this.lastByActorVoice.get(voiceKey);
    if (lastVoiceAt !== undefined && nowMs - lastVoiceAt < this.cooldownMs) {
      const remainingMs = this.cooldownMs - (nowMs - lastVoiceAt);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
        reason: 'voice_cooldown',
      };
    }

    const recent = (this.historyByActor.get(cleanActor) ?? []).filter(
      (ts) => nowMs - ts < this.windowMs
    );
    if (recent.length >= this.maxPerWindow) {
      const oldest = recent[0];
      const remainingMs = Math.max(1000, this.windowMs - (nowMs - oldest));
      this.historyByActor.set(cleanActor, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
        reason: 'window_limit',
      };
    }

    recent.push(nowMs);
    this.historyByActor.set(cleanActor, recent);
    this.lastByActorVoice.set(voiceKey, nowMs);

    // Opportunistic cleanup so maps remain tiny over long server uptime
    if (this.lastByActorVoice.size > 500) {
      for (const [key, ts] of this.lastByActorVoice) {
        if (nowMs - ts >= this.cooldownMs) {
          this.lastByActorVoice.delete(key);
        }
      }
    }
    if (this.historyByActor.size > 200) {
      for (const [actor, timestamps] of this.historyByActor) {
        const active = timestamps.filter((ts) => nowMs - ts < this.windowMs);
        if (active.length === 0) {
          this.historyByActor.delete(actor);
        } else {
          this.historyByActor.set(actor, active);
        }
      }
    }

    return { allowed: true };
  }

  clear(): void {
    this.lastByActorVoice.clear();
    this.historyByActor.clear();
  }
}

/**
 * Module-level in-memory L1 cache of generated voice previews keyed by Gemini Live voice name.
 * Re-clicking Preview for the same voice plays instantly with zero extra network/API calls.
 */
const voicePreviewCache = new Map<string, CachedVoicePreview>();

export function getCachedVoicePreview(
  voiceName: string,
  serverUpdatedAt?: string | null
): CachedVoicePreview | null {
  const entry = voicePreviewCache.get(voiceName) ?? null;
  if (!entry) return null;
  const expectedKey = buildVoicePreviewCacheKey(voiceName);
  if (expectedKey && !isClientVoicePreviewFresh(entry, expectedKey, serverUpdatedAt)) {
    return null;
  }
  return entry;
}

export function setCachedVoicePreview(entry: CachedVoicePreview): void {
  const expectedKey = entry.cacheKey ?? buildVoicePreviewCacheKey(entry.voiceName) ?? undefined;
  voicePreviewCache.set(entry.voiceName, {
    ...entry,
    cacheKey: expectedKey,
  });
}

export function deleteCachedVoicePreview(voiceName: string): void {
  voicePreviewCache.delete(voiceName);
}

export function clearVoicePreviewCache(): void {
  voicePreviewCache.clear();
}

// Fail-safe browser IndexedDB L1 cache (also provides reload persistence in local-only dev mode)
const VOICE_PREVIEW_IDB_NAME = 'vesper_voice_preview_cache_v1';
const VOICE_PREVIEW_IDB_STORE = 'previews';

interface PersistedVoicePreviewRecord {
  cacheKey: string;
  voiceName: string;
  audioBase64: string;
  mimeType: string;
  updatedAt: string | null;
}

function openVoicePreviewDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = globalThis.indexedDB.open(VOICE_PREVIEW_IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(VOICE_PREVIEW_IDB_STORE)) {
          db.createObjectStore(VOICE_PREVIEW_IDB_STORE, { keyPath: 'cacheKey' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadPersistedVoicePreview(
  voiceName: GeminiLiveVoiceName,
  serverUpdatedAt?: string | null
): Promise<CachedVoicePreview | null> {
  const cacheKey = buildVoicePreviewCacheKey(voiceName);
  if (!cacheKey) return null;

  const db = await openVoicePreviewDb();
  if (!db) return null;

  try {
    const record = await new Promise<PersistedVoicePreviewRecord | null>((resolve) => {
      try {
        const tx = db.transaction(VOICE_PREVIEW_IDB_STORE, 'readonly');
        const store = tx.objectStore(VOICE_PREVIEW_IDB_STORE);
        const req = store.get(cacheKey);
        req.onsuccess = () => {
          const val = req.result as PersistedVoicePreviewRecord | undefined;
          resolve(val && typeof val.audioBase64 === 'string' ? val : null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    if (!record) return null;
    if (!isClientVoicePreviewFresh(record, cacheKey, serverUpdatedAt)) {
      return null;
    }

    return {
      voiceName: record.voiceName,
      audioBase64: record.audioBase64,
      mimeType: record.mimeType || 'audio/wav',
      cacheKey: record.cacheKey,
      updatedAt: record.updatedAt ?? null,
    };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

export async function savePersistedVoicePreview(entry: CachedVoicePreview): Promise<void> {
  const cacheKey = entry.cacheKey ?? buildVoicePreviewCacheKey(entry.voiceName);
  if (!cacheKey) return;

  const db = await openVoicePreviewDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(VOICE_PREVIEW_IDB_STORE, 'readwrite');
        const store = tx.objectStore(VOICE_PREVIEW_IDB_STORE);
        const record: PersistedVoicePreviewRecord = {
          cacheKey,
          voiceName: entry.voiceName,
          audioBase64: entry.audioBase64,
          mimeType: entry.mimeType || 'audio/wav',
          updatedAt: entry.updatedAt ?? null,
        };
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

export async function listPersistedVoicePreviewNames(): Promise<GeminiLiveVoiceName[]> {
  const db = await openVoicePreviewDb();
  if (!db) return [];

  try {
    const keys = await new Promise<string[]>((resolve) => {
      try {
        const tx = db.transaction(VOICE_PREVIEW_IDB_STORE, 'readonly');
        const store = tx.objectStore(VOICE_PREVIEW_IDB_STORE);
        const req = store.getAllKeys();
        req.onsuccess = () => {
          const rawKeys = Array.isArray(req.result) ? req.result : [];
          resolve(rawKeys.filter((k): k is string => typeof k === 'string'));
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    const keySet = new Set(keys);
    const matched: GeminiLiveVoiceName[] = [];
    for (const key of keySet) {
      const parts = key.split(':');
      if (parts.length < 4) continue;
      const validVoice = validateVoicePreviewName(parts[1]);
      if (validVoice && buildVoicePreviewCacheKey(validVoice) === key) {
        matched.push(validVoice);
      }
    }
    return matched;
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

/**
 * Detects whether a byte buffer already begins with a RIFF/WAVE header.
 */
export function hasWavRiffHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Wraps headerless 16-bit mono PCM (24kHz) into a standard 44-byte RIFF WAV container.
 * Used only as a defensive fallback if a TTS response ever returns raw PCM instead of WAV.
 */
export function wrapPcm16AsWav(
  pcmBytes: Uint8Array,
  sampleRate = OUTPUT_SAMPLE_RATE
): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  wav.set(pcmBytes, 44);

  return wav;
}

/**
 * Converts a base64 audio payload into a playable Blob ready for HTMLAudioElement.
 */
export function createPlayableAudioBlob(audioBase64: string, mimeType = 'audio/wav'): Blob {
  const bytes = base64ToBytes(audioBase64);
  const lowerMime = mimeType.toLowerCase();

  // Unary gemini-3.8-flash-lite-tts returns complete WAV; play directly without re-wrapping
  if (
    hasWavRiffHeader(bytes) ||
    lowerMime.includes('mpeg') ||
    lowerMime.includes('mp3') ||
    lowerMime.includes('ogg')
  ) {
    const cleanType = hasWavRiffHeader(bytes) ? 'audio/wav' : mimeType;
    return new Blob(
      [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
      {
        type: cleanType,
      }
    );
  }

  // Defensive fallback if raw L16 PCM is returned
  const wavBytes = wrapPcm16AsWav(bytes, OUTPUT_SAMPLE_RATE);
  return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
}
