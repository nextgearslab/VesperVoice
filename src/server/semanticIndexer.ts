import type pg from 'pg';
import { buildMessageImageApiUrl } from '../utils/imageDataUrl.ts';
import { MIN_SEARCH_QUERY_LENGTH } from '../utils/messageSearch.ts';
import type { MessageSearchRoleFilter } from '../utils/messageSearch.ts';
import { sanitizeAvatarIcon, sanitizeAvatarImageUrl } from '../utils/personaAvatar.ts';
import {
  clampSemanticSearchLimit,
  computeSemanticAutoIndexDelayMs,
  decodeFloat32Vector,
  DEFAULT_MIN_SEMANTIC_SCORE,
  DEFAULT_SEMANTIC_SEARCH_LIMIT,
  encodeFloat32Vector,
  isZeroVector,
  MIN_EMBEDDABLE_TEXT_LENGTH,
  normalizeVector,
  prepareTextForEmbedding,
  rankSemanticMatches,
  resolveOllamaEmbedConfig,
  SEMANTIC_AUTO_INDEX_BACKOFF_MS,
  SEMANTIC_AUTO_INDEX_DEBOUNCE_MS,
  SEMANTIC_AUTO_INDEX_MAX_WAIT_MS,
} from '../utils/semanticSearch.ts';
import type {
  OllamaEmbedConfig,
  SemanticIndexStartResponse,
  SemanticRankCandidate,
  SemanticSearchResponse,
  SemanticSearchResultItem,
  SemanticSearchStatusResponse,
} from '../utils/semanticSearch.ts';
import { getPool, isDbConfigured, isDbConnected } from './db.ts';

export const OLLAMA_EMBED_TIMEOUT_MS = 45_000;
export const SEMANTIC_INDEX_BATCH_SIZE = 28;
const BATCH_YIELD_MS = 20;
const MAX_CACHED_USERS = 8;

interface CachedEmbeddingEntry extends SemanticRankCandidate {
  createdAtMs: number;
}

interface CachedUserEmbeddings {
  model: string;
  loadedAtMs: number;
  items: CachedEmbeddingEntry[];
}

interface ActiveIndexJob {
  userId: string;
  personaId: string | null;
  model: string;
  startedAtMs: number;
}

interface UnembeddedMessageRow {
  persona_id: string;
  id: string;
  text: string;
  created_at: Date | string;
}

interface StoredEmbeddingRow {
  persona_id: string;
  message_id: string;
  dims: number;
  embedding: Buffer;
  role: string;
  has_image: boolean;
  created_at: Date | string;
}

interface MatchedMessageDetailRow {
  id: string;
  persona_id: string;
  persona_name: string;
  avatar_color: string;
  avatar_icon: string | null;
  avatar_image_url: string | null;
  role: string;
  text: string;
  has_image: boolean;
  has_image_data: boolean;
  created_at: Date | string;
}

export class SemanticEmbedError extends Error {
  readonly statusCode: number;
  readonly code: 'disabled' | 'busy' | 'ollama_timeout' | 'ollama_unreachable' | 'ollama_http' | 'ollama_invalid';

  constructor(
    message: string,
    code: SemanticEmbedError['code'],
    statusCode: number
  ) {
    super(message);
    this.name = 'SemanticEmbedError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function getActiveEmbedConfig(): OllamaEmbedConfig | null {
  return resolveOllamaEmbedConfig(
    process.env.OLLAMA_EMBED_URL,
    process.env.OLLAMA_EMBED_MODEL
  );
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

/**
 * Calls Ollama's `/api/embed` endpoint (`{ model, input: string[] }`) with a 45s timeout
 * and returns L2-normalized `Float32Array` vectors matching the input order.
 */
async function embedTextsWithOllama(
  config: OllamaEmbedConfig,
  texts: readonly string[],
  callerSignal?: AbortSignal
): Promise<Float32Array[]> {
  if (texts.length === 0) return [];

  const timeoutSignal = AbortSignal.timeout(OLLAMA_EMBED_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;

  let res: Response;
  try {
    res = await fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        input: texts,
      }),
      signal,
    });
  } catch (err) {
    if (callerSignal?.aborted) {
      throw err;
    }
    if (isAbortOrTimeoutError(err)) {
      throw new SemanticEmbedError(
        `Ollama embedding timed out after ${Math.round(OLLAMA_EMBED_TIMEOUT_MS / 1000)}s.`,
        'ollama_timeout',
        504
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new SemanticEmbedError(
      `Could not reach Ollama embedding service (${detail}).`,
      'ollama_unreachable',
      502
    );
  }

  if (!res.ok) {
    let errBody = '';
    try {
      const parsed = (await res.json()) as { error?: unknown };
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        errBody = `: ${parsed.error.trim().slice(0, 180)}`;
      }
    } catch {
      // Ignore unparseable error body
    }
    throw new SemanticEmbedError(
      `Ollama embedding returned HTTP ${res.status}${errBody}`,
      'ollama_http',
      502
    );
  }

  const json = (await res.json().catch(() => null)) as
    | { embeddings?: unknown; embedding?: unknown }
    | null;

  let rawVectors: unknown[] | null = null;
  if (json && Array.isArray(json.embeddings)) {
    rawVectors = json.embeddings;
  } else if (json && Array.isArray(json.embedding) && texts.length === 1) {
    rawVectors = [json.embedding];
  }

  if (!rawVectors || rawVectors.length !== texts.length) {
    throw new SemanticEmbedError(
      'Ollama embedding response did not match the requested batch size.',
      'ollama_invalid',
      502
    );
  }

  const normalized: Float32Array[] = [];
  for (const candidate of rawVectors) {
    if (!Array.isArray(candidate) || candidate.length === 0) {
      throw new SemanticEmbedError(
        'Ollama returned an empty or malformed embedding vector.',
        'ollama_invalid',
        502
      );
    }
    const unit = normalizeVector(candidate as number[]);
    if (unit.length === 0 || isZeroVector(unit)) {
      throw new SemanticEmbedError(
        'Ollama returned a zero-norm embedding vector.',
        'ollama_invalid',
        502
      );
    }
    normalized.push(unit);
  }

  return normalized;
}

export interface SemanticIndexerService {
  getConfig(): OllamaEmbedConfig | null;
  isEnabled(): boolean;
  invalidateUserCache(userId: string): void;
  scheduleUserSemanticAutoIndex(userId: string): void;
  shutdown(): void;
  getStatus(
    pool: pg.Pool,
    userId: string,
    personaId?: string | null
  ): Promise<SemanticSearchStatusResponse>;
  startIndexing(
    pool: pg.Pool,
    userId: string,
    personaId?: string | null
  ): Promise<SemanticIndexStartResponse>;
  searchUserMessages(
    pool: pg.Pool,
    userId: string,
    params: {
      q: string;
      personaId?: string | null;
      role?: MessageSearchRoleFilter;
      hasImage?: boolean;
      limit?: number;
      minScore?: number;
    },
    signal?: AbortSignal
  ): Promise<SemanticSearchResponse>;
}

export function createSemanticIndexer(): SemanticIndexerService {
  const userCache = new Map<string, CachedUserEmbeddings>();
  const cacheVersionByUser = new Map<string, number>();
  const inFlightCacheLoads = new Map<string, Promise<CachedEmbeddingEntry[]>>();
  const lastErrorByUser = new Map<string, string>();
  const autoIndexTimerByUser = new Map<string, ReturnType<typeof setTimeout>>();
  const firstPendingAtByUser = new Map<string, number>();
  const backoffUntilByUser = new Map<string, number>();
  let activeJob: ActiveIndexJob | null = null;
  let isShuttingDown = false;
  const shutdownAbortController = new AbortController();

  function shutdown(): void {
    isShuttingDown = true;
    for (const timer of autoIndexTimerByUser.values()) {
      clearTimeout(timer);
    }
    autoIndexTimerByUser.clear();
    firstPendingAtByUser.clear();
    if (!shutdownAbortController.signal.aborted) {
      shutdownAbortController.abort();
    }
  }

  function clearScheduledAutoIndex(userId: string): void {
    const existing = autoIndexTimerByUser.get(userId);
    if (existing !== undefined) {
      clearTimeout(existing);
      autoIndexTimerByUser.delete(userId);
    }
    firstPendingAtByUser.delete(userId);
  }

  function scheduleUserSemanticAutoIndex(userId: string): void {
    if (isShuttingDown || !userId || !getActiveEmbedConfig() || !isDbConfigured() || !isDbConnected()) {
      return;
    }

    const nowMs = Date.now();
    const firstPendingAtMs = firstPendingAtByUser.get(userId) ?? nowMs;
    firstPendingAtByUser.set(userId, firstPendingAtMs);

    const backoffUntilMs = backoffUntilByUser.get(userId) ?? 0;
    const delayMs = computeSemanticAutoIndexDelayMs({
      nowMs,
      firstPendingAtMs,
      backoffUntilMs,
      debounceMs: SEMANTIC_AUTO_INDEX_DEBOUNCE_MS,
      maxWaitMs: SEMANTIC_AUTO_INDEX_MAX_WAIT_MS,
    });

    const prevTimer = autoIndexTimerByUser.get(userId);
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer);
    }

    const timer = setTimeout(() => {
      autoIndexTimerByUser.delete(userId);
      firstPendingAtByUser.delete(userId);

      const config = getActiveEmbedConfig();
      if (isShuttingDown || !config || !isDbConfigured() || !isDbConnected()) {
        return;
      }

      const fireNowMs = Date.now();
      const activeBackoffUntil = backoffUntilByUser.get(userId) ?? 0;
      if (activeBackoffUntil > fireNowMs) {
        scheduleUserSemanticAutoIndex(userId);
        return;
      }

      // Respect the single-flight lock (OLLAMA_NUM_PARALLEL=1): politely re-queue if busy.
      if (activeJob) {
        scheduleUserSemanticAutoIndex(userId);
        return;
      }

      activeJob = {
        userId,
        personaId: null,
        model: config.model,
        startedAtMs: fireNowMs,
      };

      void runIndexingLoop(getPool(), config, userId, null);
    }, delayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    autoIndexTimerByUser.set(userId, timer);
  }

  function invalidateUserCache(userId: string): void {
    cacheVersionByUser.set(userId, (cacheVersionByUser.get(userId) ?? 0) + 1);
    userCache.delete(userId);
    for (const key of inFlightCacheLoads.keys()) {
      if (key.startsWith(`${userId}::`)) {
        inFlightCacheLoads.delete(key);
      }
    }
  }

  function setCachedUserEmbeddings(
    userId: string,
    model: string,
    items: CachedEmbeddingEntry[]
  ): void {
    if (userCache.has(userId)) {
      userCache.delete(userId);
    } else if (userCache.size >= MAX_CACHED_USERS) {
      const oldestKey = userCache.keys().next().value;
      if (oldestKey !== undefined) {
        userCache.delete(oldestKey);
      }
    }
    userCache.set(userId, {
      model,
      loadedAtMs: Date.now(),
      items,
    });
  }

  async function queryCounts(
    pool: pg.Pool,
    userId: string,
    model: string,
    personaId?: string | null
  ): Promise<{ indexedCount: number; totalCount: number }> {
    const cleanPersonaId =
      typeof personaId === 'string' && personaId.trim().length > 0 && personaId.trim() !== 'all'
        ? personaId.trim()
        : null;

    const [totalRes, indexedRes] = await Promise.all([
      cleanPersonaId
        ? pool.query<{ total_count: number }>(
            `SELECT COUNT(*)::int AS total_count
             FROM messages
             WHERE user_id = $1
               AND persona_id = $2
               AND role IN ('user', 'model')
               AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
               AND LENGTH(BTRIM(text)) >= $3`,
            [userId, cleanPersonaId, MIN_EMBEDDABLE_TEXT_LENGTH]
          )
        : pool.query<{ total_count: number }>(
            `SELECT COUNT(*)::int AS total_count
             FROM messages
             WHERE user_id = $1
               AND role IN ('user', 'model')
               AND COALESCE(meta_json->>'kind', 'message') <> 'divider'
               AND LENGTH(BTRIM(text)) >= $2`,
            [userId, MIN_EMBEDDABLE_TEXT_LENGTH]
          ),
      cleanPersonaId
        ? pool.query<{ indexed_count: number }>(
            `SELECT COUNT(*)::int AS indexed_count
             FROM message_embeddings
             WHERE user_id = $1
               AND model = $2
               AND persona_id = $3`,
            [userId, model, cleanPersonaId]
          )
        : pool.query<{ indexed_count: number }>(
            `SELECT COUNT(*)::int AS indexed_count
             FROM message_embeddings
             WHERE user_id = $1
               AND model = $2`,
            [userId, model]
          ),
    ]);

    const totalCount = Math.max(0, Number(totalRes.rows[0]?.total_count) || 0);
    const indexedCount = Math.max(0, Number(indexedRes.rows[0]?.indexed_count) || 0);
    return { indexedCount, totalCount };
  }

  async function loadUserEmbeddings(
    pool: pg.Pool,
    userId: string,
    model: string
  ): Promise<CachedEmbeddingEntry[]> {
    const existing = userCache.get(userId);
    if (existing && existing.model === model) {
      // Touch LRU order
      userCache.delete(userId);
      userCache.set(userId, existing);
      return existing.items;
    }
    if (existing && existing.model !== model) {
      userCache.delete(userId);
    }

    const loadKey = `${userId}::${model}`;
    const inflight = inFlightCacheLoads.get(loadKey);
    if (inflight) {
      return inflight;
    }

    const startVersion = cacheVersionByUser.get(userId) ?? 0;
    const promise = (async () => {
      const res = await pool.query<StoredEmbeddingRow>(
        `SELECT
           e.persona_id,
           e.message_id,
           e.dims,
           e.embedding,
           m.role,
           (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
           m.created_at
         FROM message_embeddings e
         INNER JOIN messages m
           ON m.user_id = e.user_id
          AND m.persona_id = e.persona_id
          AND m.id = e.message_id
         WHERE e.user_id = $1
           AND e.model = $2
           AND m.role IN ('user', 'model')
           AND COALESCE(m.meta_json->>'kind', 'message') <> 'divider'`,
        [userId, model]
      );

      const items: CachedEmbeddingEntry[] = [];
      for (const row of res.rows) {
        const vector = decodeFloat32Vector(row.embedding, row.dims);
        if (!vector) continue;
        const createdAtMs = new Date(row.created_at).getTime();
        items.push({
          id: row.message_id,
          personaId: row.persona_id,
          role: row.role === 'user' ? 'user' : 'model',
          hasImage: Boolean(row.has_image),
          createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
          vector,
        });
      }

      if ((cacheVersionByUser.get(userId) ?? 0) === startVersion) {
        setCachedUserEmbeddings(userId, model, items);
      }
      return items;
    })();

    inFlightCacheLoads.set(loadKey, promise);
    try {
      return await promise;
    } finally {
      if (inFlightCacheLoads.get(loadKey) === promise) {
        inFlightCacheLoads.delete(loadKey);
      }
    }
  }

  async function upsertEmbeddingBatch(
    pool: pg.Pool,
    userId: string,
    model: string,
    records: Array<{ personaId: string; messageId: string; vector: Float32Array }>
  ): Promise<void> {
    if (records.length === 0) return;

    const params: unknown[] = [userId, model];
    const valueTuples: string[] = [];

    for (const rec of records) {
      const encoded = encodeFloat32Vector(rec.vector);
      const byteaBuf = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength);
      const baseIdx = params.length;
      params.push(rec.personaId, rec.messageId, rec.vector.length, byteaBuf);
      valueTuples.push(
        `($1, $${baseIdx + 1}, $${baseIdx + 2}, $2, $${baseIdx + 3}, $${baseIdx + 4}, NOW())`
      );
    }

    await pool.query(
      `INSERT INTO message_embeddings (
         user_id, persona_id, message_id, model, dims, embedding, created_at
       )
       VALUES ${valueTuples.join(', ')}
       ON CONFLICT (user_id, persona_id, message_id) DO UPDATE SET
         model = EXCLUDED.model,
         dims = EXCLUDED.dims,
         embedding = EXCLUDED.embedding,
         created_at = NOW()`,
      params
    );
  }

  async function runIndexingLoop(
    pool: pg.Pool,
    config: OllamaEmbedConfig,
    userId: string,
    personaId: string | null
  ): Promise<void> {
    let cursorCreatedAt: Date | string | null = null;
    let cursorId: string | null = null;
    let embeddedTotal = 0;

    try {
      while (!isShuttingDown) {
        const whereClauses: string[] = [
          'm.user_id = $1',
          `m.role IN ('user', 'model')`,
          `COALESCE(m.meta_json->>'kind', 'message') <> 'divider'`,
          `LENGTH(BTRIM(m.text)) >= ${MIN_EMBEDDABLE_TEXT_LENGTH}`,
          'e.message_id IS NULL',
        ];
        const queryParams: unknown[] = [userId, config.model];

        if (personaId) {
          queryParams.push(personaId);
          whereClauses.push(`m.persona_id = $${queryParams.length}`);
        }
        if (cursorCreatedAt !== null && cursorId !== null) {
          queryParams.push(cursorCreatedAt, cursorId);
          whereClauses.push(
            `(m.created_at, m.id) < ($${queryParams.length - 1}::timestamptz, $${queryParams.length}::text)`
          );
        }

        queryParams.push(SEMANTIC_INDEX_BATCH_SIZE);
        const limitPlaceholder = `$${queryParams.length}`;

        const batchRes = await pool.query<UnembeddedMessageRow>(
          `SELECT m.persona_id, m.id, m.text, m.created_at
           FROM messages m
           LEFT JOIN message_embeddings e
             ON e.user_id = m.user_id
            AND e.persona_id = m.persona_id
            AND e.message_id = m.id
            AND e.model = $2
           WHERE ${whereClauses.join(' AND ')}
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT ${limitPlaceholder}`,
          queryParams
        );

        const rows = batchRes.rows;
        if (rows.length === 0) {
          break;
        }

        const lastRow = rows[rows.length - 1];
        cursorCreatedAt = lastRow.created_at;
        cursorId = lastRow.id;

        const preparedBatch: Array<{
          personaId: string;
          messageId: string;
          text: string;
        }> = [];

        for (const row of rows) {
          const prepared = prepareTextForEmbedding(row.text, {
            model: config.model,
            kind: 'document',
            minChars: MIN_EMBEDDABLE_TEXT_LENGTH,
          });
          if (!prepared) continue;
          preparedBatch.push({
            personaId: row.persona_id,
            messageId: row.id,
            text: prepared,
          });
        }

        if (preparedBatch.length > 0) {
          const vectors = await embedTextsWithOllama(
            config,
            preparedBatch.map((item) => item.text),
            shutdownAbortController.signal
          );
          if (isShuttingDown) {
            break;
          }
          await upsertEmbeddingBatch(
            pool,
            userId,
            config.model,
            preparedBatch.map((item, idx) => ({
              personaId: item.personaId,
              messageId: item.messageId,
              vector: vectors[idx],
            }))
          );
          embeddedTotal += preparedBatch.length;
          invalidateUserCache(userId);
        }

        if (rows.length < SEMANTIC_INDEX_BATCH_SIZE) {
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, BATCH_YIELD_MS));
      }

      lastErrorByUser.delete(userId);
      backoffUntilByUser.delete(userId);
      if (embeddedTotal > 0) {
        console.log(
          `[Vesper Semantic] Indexed ${embeddedTotal} messages with ${config.model} for user ${userId.slice(0, 8)}.`
        );
      }
    } catch (err) {
      if (isShuttingDown || shutdownAbortController.signal.aborted) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      lastErrorByUser.set(userId, msg);
      if (
        err instanceof SemanticEmbedError &&
        (err.code === 'ollama_timeout' || err.code === 'ollama_unreachable')
      ) {
        backoffUntilByUser.set(userId, Date.now() + SEMANTIC_AUTO_INDEX_BACKOFF_MS);
      }
      console.warn(
        `[Vesper Semantic] Background indexing halted for user ${userId.slice(0, 8)} (${config.model}): ${msg}`
      );
    } finally {
      if (activeJob && activeJob.userId === userId) {
        activeJob = null;
      }
    }
  }

  return {
    getConfig: getActiveEmbedConfig,
    isEnabled(): boolean {
      return getActiveEmbedConfig() !== null;
    },
    invalidateUserCache,
    scheduleUserSemanticAutoIndex,
    shutdown,

    async getStatus(
      pool: pg.Pool,
      userId: string,
      personaId?: string | null
    ): Promise<SemanticSearchStatusResponse> {
      const config = getActiveEmbedConfig();
      if (!config) {
        return {
          enabled: false,
          model: null,
          indexedCount: 0,
          totalCount: 0,
          isIndexing: false,
        };
      }

      const { indexedCount, totalCount } = await queryCounts(pool, userId, config.model, personaId);
      const isIndexing = activeJob?.userId === userId;
      const lastError = isIndexing ? null : (lastErrorByUser.get(userId) ?? null);
      return {
        enabled: true,
        model: config.model,
        indexedCount,
        totalCount,
        isIndexing,
        ...(lastError ? { lastError } : {}),
      };
    },

    async startIndexing(
      pool: pg.Pool,
      userId: string,
      personaId?: string | null
    ): Promise<SemanticIndexStartResponse> {
      const config = getActiveEmbedConfig();
      if (!config) {
        throw new SemanticEmbedError(
          'Semantic search is not enabled on this server (OLLAMA_EMBED_URL is unset).',
          'disabled',
          503
        );
      }

      const cleanPersonaId =
        typeof personaId === 'string' && personaId.trim().length > 0 && personaId.trim() !== 'all'
          ? personaId.trim().slice(0, 120)
          : null;

      if (activeJob) {
        if (activeJob.userId === userId) {
          const status = await this.getStatus(pool, userId, cleanPersonaId);
          return {
            ...status,
            isIndexing: true,
            started: false,
            alreadyRunning: true,
          };
        }
        throw new SemanticEmbedError(
          'Another semantic indexing job is currently running. Wait a moment and try again.',
          'busy',
          409
        );
      }

      lastErrorByUser.delete(userId);
      backoffUntilByUser.delete(userId);
      clearScheduledAutoIndex(userId);
      const { indexedCount, totalCount } = await queryCounts(
        pool,
        userId,
        config.model,
        cleanPersonaId
      );

      activeJob = {
        userId,
        personaId: cleanPersonaId,
        model: config.model,
        startedAtMs: Date.now(),
      };

      // Run asynchronously without blocking HTTP response
      void runIndexingLoop(pool, config, userId, cleanPersonaId);

      return {
        enabled: true,
        model: config.model,
        indexedCount,
        totalCount,
        isIndexing: true,
        started: true,
        alreadyRunning: false,
      };
    },

    async searchUserMessages(
      pool: pg.Pool,
      userId: string,
      params: {
        q: string;
        personaId?: string | null;
        role?: MessageSearchRoleFilter;
        hasImage?: boolean;
        limit?: number;
        minScore?: number;
      },
      signal?: AbortSignal
    ): Promise<SemanticSearchResponse> {
      const config = getActiveEmbedConfig();
      if (!config) {
        throw new SemanticEmbedError(
          'Semantic search is not enabled on this server (OLLAMA_EMBED_URL is unset).',
          'disabled',
          503
        );
      }

      const preparedQuery = prepareTextForEmbedding(params.q, {
        model: config.model,
        kind: 'query',
        minChars: MIN_SEARCH_QUERY_LENGTH,
      });
      if (!preparedQuery) {
        return {
          results: [],
          totalMatches: 0,
          hasMore: false,
          indexedCount: 0,
          totalCount: 0,
          model: config.model,
        };
      }

      const limit = clampSemanticSearchLimit(params.limit, DEFAULT_SEMANTIC_SEARCH_LIMIT);

      const [queryVectors, cachedEntries, counts] = await Promise.all([
        embedTextsWithOllama(config, [preparedQuery], signal),
        loadUserEmbeddings(pool, userId, config.model),
        queryCounts(pool, userId, config.model, params.personaId),
      ]);

      const queryVector = queryVectors[0];
      if (!queryVector || cachedEntries.length === 0) {
        return {
          results: [],
          totalMatches: 0,
          hasMore: false,
          indexedCount: counts.indexedCount,
          totalCount: counts.totalCount,
          model: config.model,
        };
      }

      const ranked = rankSemanticMatches(queryVector, cachedEntries, {
        personaId: params.personaId,
        role: params.role,
        hasImage: params.hasImage,
        minScore: params.minScore ?? DEFAULT_MIN_SEMANTIC_SCORE,
        limit,
        candidatesPreNormalized: true,
      });

      if (ranked.length === 0) {
        return {
          results: [],
          totalMatches: 0,
          hasMore: false,
          indexedCount: counts.indexedCount,
          totalCount: counts.totalCount,
          model: config.model,
        };
      }

      const personaIds = ranked.map((r) => r.candidate.personaId);
      const messageIds = ranked.map((r) => r.candidate.id);

      const detailsRes = await pool.query<MatchedMessageDetailRow>(
        `SELECT
           m.id,
           m.persona_id,
           p.name AS persona_name,
           p.avatar_color,
           p.avatar_icon,
           p.avatar_image_url,
           m.role,
           m.text,
           (m.has_image OR m.image_data_url IS NOT NULL) AS has_image,
           (m.image_data_url IS NOT NULL AND m.image_data_url <> '') AS has_image_data,
           m.created_at
         FROM UNNEST($2::text[], $3::text[]) AS target(persona_id, message_id)
         INNER JOIN messages m
           ON m.user_id = $1
          AND m.persona_id = target.persona_id
          AND m.id = target.message_id
         INNER JOIN personas p
           ON p.user_id = m.user_id
          AND p.id = m.persona_id`,
        [userId, personaIds, messageIds]
      );

      const detailMap = new Map<string, MatchedMessageDetailRow>();
      for (const row of detailsRes.rows) {
        detailMap.set(`${row.persona_id}::${row.id}`, row);
      }

      const results: SemanticSearchResultItem[] = [];
      for (const match of ranked) {
        const key = `${match.candidate.personaId}::${match.candidate.id}`;
        const row = detailMap.get(key);
        if (!row) continue;

        const avatarIcon = sanitizeAvatarIcon(row.avatar_icon);
        const avatarImageUrl = sanitizeAvatarImageUrl(row.avatar_image_url);
        const createdAtDate = new Date(row.created_at);

        results.push({
          id: row.id,
          personaId: row.persona_id,
          personaName: row.persona_name,
          personaAvatar: {
            color: row.avatar_color,
            ...(avatarIcon ? { icon: avatarIcon } : {}),
            ...(avatarImageUrl ? { imageUrl: avatarImageUrl } : {}),
          },
          role: row.role === 'user' ? 'user' : 'model',
          text: row.text,
          hasImage: Boolean(row.has_image),
          ...(row.has_image_data
            ? { imageUrl: buildMessageImageApiUrl(row.id, row.persona_id) }
            : {}),
          createdAt: Number.isFinite(createdAtDate.getTime())
            ? createdAtDate.toISOString()
            : new Date().toISOString(),
          score: Math.round(match.score * 10_000) / 10_000,
          matchPercent: match.matchPercent,
        });
      }

      return {
        results,
        totalMatches: results.length,
        hasMore: false,
        indexedCount: counts.indexedCount,
        totalCount: counts.totalCount,
        model: config.model,
      };
    },
  };
}
