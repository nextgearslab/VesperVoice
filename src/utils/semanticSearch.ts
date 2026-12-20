import { stripInlineFormatting } from './captions.ts';
import type { MessageSearchResultItem, MessageSearchRoleFilter } from './messageSearch.ts';

export const DEFAULT_OLLAMA_EMBED_MODEL = 'nomic-embed-text';
export const MIN_EMBEDDABLE_TEXT_LENGTH = 3;
export const MAX_EMBED_INPUT_CHARS = 2_000;
export const DEFAULT_SEMANTIC_SEARCH_LIMIT = 25;
export const MAX_SEMANTIC_SEARCH_LIMIT = 50;
export const DEFAULT_MIN_SEMANTIC_SCORE = 0.25;

export const SEMANTIC_AUTO_INDEX_DEBOUNCE_MS = 60_000;
export const SEMANTIC_AUTO_INDEX_MAX_WAIT_MS = 5 * 60_000;
export const SEMANTIC_AUTO_INDEX_BACKOFF_MS = 5 * 60_000;
export const SEMANTIC_SIDEBAR_UNINDEXED_THRESHOLD = 50;

const SAFE_OLLAMA_MODEL_PATTERN = /^[a-z0-9][a-z0-9._:/-]{0,119}$/i;

export type SemanticSearchMode = 'keyword' | 'semantic';

export interface OllamaEmbedConfig {
  url: string;
  model: string;
}

export interface SemanticSearchStatusResponse {
  enabled: boolean;
  model: string | null;
  indexedCount: number;
  totalCount: number;
  isIndexing: boolean;
  lastError?: string | null;
}

export interface SemanticIndexStartResponse extends SemanticSearchStatusResponse {
  started: boolean;
  alreadyRunning: boolean;
}

export interface SemanticSearchResultItem extends MessageSearchResultItem {
  score: number;
  matchPercent: number;
}

export interface SemanticSearchResponse {
  results: SemanticSearchResultItem[];
  totalMatches: number;
  hasMore: boolean;
  indexedCount: number;
  totalCount: number;
  model: string;
}

export interface SemanticRankCandidate {
  id: string;
  personaId: string;
  role: 'user' | 'model';
  hasImage: boolean;
  vector: Float32Array;
  createdAtMs?: number;
}

export interface RankSemanticOptions {
  personaId?: string | null;
  role?: MessageSearchRoleFilter;
  hasImage?: boolean;
  minScore?: number;
  limit?: number;
  candidatesPreNormalized?: boolean;
}

export interface SemanticRankedMatch<T extends SemanticRankCandidate> {
  candidate: T;
  score: number;
  matchPercent: number;
}

/**
 * Resolves strictly opt-in Ollama `/api/embed` config from env vars.
 * Returns `null` when `OLLAMA_EMBED_URL` is unset or invalid so local dev and
 * non-Ollama installs stay on keyword search with zero errors.
 */
export function resolveOllamaEmbedConfig(
  envUrl?: unknown,
  envModel?: unknown
): OllamaEmbedConfig | null {
  if (typeof envUrl !== 'string' || !envUrl.trim()) {
    return null;
  }
  const trimmedUrl = envUrl.trim();
  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
  } catch {
    return null;
  }

  const rawModel = typeof envModel === 'string' ? envModel.trim() : '';
  const model =
    rawModel && SAFE_OLLAMA_MODEL_PATTERN.test(rawModel)
      ? rawModel
      : DEFAULT_OLLAMA_EMBED_MODEL;

  return {
    url: trimmedUrl,
    model,
  };
}

/**
 * Nomic `nomic-embed-text` models use asymmetric task prefixes (`search_document:` /
 * `search_query:`) for significantly better semantic retrieval separation.
 */
export function shouldUseNomicTaskPrefix(model: string): boolean {
  return typeof model === 'string' && model.toLowerCase().includes('nomic-embed');
}

/**
 * Cleans message or query text for embedding: strips inline markdown formatting,
 * collapses whitespace, rejects trivially short strings (`< 3` chars), truncates to
 * `maxChars`, and applies Nomic task prefixes when using a `nomic-embed` model.
 */
export function prepareTextForEmbedding(
  rawText: string,
  options: {
    model?: string;
    kind?: 'document' | 'query';
    minChars?: number;
    maxChars?: number;
  } = {}
): string | null {
  if (typeof rawText !== 'string') return null;

  const cleaned = stripInlineFormatting(rawText)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const minChars = Math.max(1, Math.floor(options.minChars ?? MIN_EMBEDDABLE_TEXT_LENGTH));
  if (cleaned.length < minChars) {
    return null;
  }

  const maxChars = Math.max(
    minChars,
    Math.floor(options.maxChars ?? MAX_EMBED_INPUT_CHARS)
  );
  const truncated = cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() : cleaned;
  if (truncated.length < minChars) {
    return null;
  }

  const model = options.model ?? '';
  if (shouldUseNomicTaskPrefix(model)) {
    const prefix = options.kind === 'query' ? 'search_query: ' : 'search_document: ';
    return `${prefix}${truncated}`;
  }

  return truncated;
}

/**
 * Returns true if all elements are zero or non-finite.
 */
export function isZeroVector(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v) && v !== 0) {
      return false;
    }
  }
  return true;
}

/**
 * L2-normalizes a numeric vector into a unit-length `Float32Array`.
 * Non-finite entries are treated as 0; zero-norm vectors return a zero-filled `Float32Array`.
 */
export function normalizeVector(values: ArrayLike<number>): Float32Array {
  const len = values.length;
  const out = new Float32Array(len);
  if (len === 0) return out;

  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const raw = values[i];
    const v = Number.isFinite(raw) ? raw : 0;
    out[i] = v;
    sumSq += v * v;
  }

  if (!Number.isFinite(sumSq) || sumSq <= 0) {
    out.fill(0);
    return out;
  }

  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < len; i += 1) {
    out[i] *= invNorm;
  }
  return out;
}

/**
 * Encodes a numeric vector as compact little-endian IEEE 754 `float32` bytes (`Uint8Array`)
 * suitable for Postgres `BYTEA` storage with zero endianness or alignment issues.
 */
export function encodeFloat32Vector(vector: ArrayLike<number>): Uint8Array {
  const len = vector.length;
  const buffer = new ArrayBuffer(len * 4);
  const view = new DataView(buffer);
  for (let i = 0; i < len; i += 1) {
    const raw = vector[i];
    view.setFloat32(i * 4, Number.isFinite(raw) ? raw : 0, true);
  }
  return new Uint8Array(buffer);
}

/**
 * Safely decodes little-endian IEEE 754 `float32` bytes into a `Float32Array`.
 * Uses `DataView` over `(bytes.buffer, bytes.byteOffset, bytes.byteLength)` so unaligned
 * slices (e.g. pooled Node `Buffer` views with `byteOffset % 4 !== 0`) never throw or corrupt.
 */
export function decodeFloat32Vector(
  bytes: Uint8Array | null | undefined,
  expectedDims?: number
): Float32Array | null {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) {
    return null;
  }
  const dims = bytes.byteLength / 4;
  if (expectedDims !== undefined && dims !== expectedDims) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(dims);
  for (let i = 0; i < dims; i += 1) {
    const val = view.getFloat32(i * 4, true);
    if (!Number.isFinite(val)) {
      return null;
    }
    out[i] = val;
  }
  return out;
}

/**
 * Computes cosine similarity in `[-1, 1]` between two equal-length vectors.
 * Returns `0` for empty, length-mismatched, zero-norm, or non-finite inputs.
 * Set `preNormalized: true` when both vectors are already L2 unit-normalized for fast dot products.
 */
export function cosineSimilarity(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  options: { preNormalized?: boolean } = {}
): number {
  const len = a.length;
  if (len === 0 || len !== b.length) {
    return 0;
  }

  if (options.preNormalized) {
    let dot = 0;
    for (let i = 0; i < len; i += 1) {
      dot += a[i] * b[i];
    }
    if (!Number.isFinite(dot)) return 0;
    return Math.max(-1, Math.min(1, dot));
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return 0;
    }
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(denom) || denom <= 0) {
    return 0;
  }

  const raw = dot / denom;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(-1, Math.min(1, raw));
}

/**
 * Converts a cosine similarity score into a clean display percentage (`0..100`).
 */
export function scoreToMatchPercent(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.round(Math.max(0, Math.min(1, score)) * 100);
}

/**
 * Clamps the requested semantic search result limit to `[1, MAX_SEMANTIC_SEARCH_LIMIT]`.
 */
export function clampSemanticSearchLimit(
  raw: unknown,
  fallback = DEFAULT_SEMANTIC_SEARCH_LIMIT
): number {
  const parsed = Number(raw ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(MAX_SEMANTIC_SEARCH_LIMIT, Math.floor(parsed)));
}

/**
 * Filters and ranks embedded message candidates by descending cosine similarity against
 * `queryVector`, applying persona/role/hasImage filters, minimum score threshold,
 * deterministic tie-breaking (`createdAtMs DESC`, then `id DESC`), and top-K slicing.
 */
export function rankSemanticMatches<T extends SemanticRankCandidate>(
  queryVector: ArrayLike<number>,
  candidates: readonly T[],
  options: RankSemanticOptions = {}
): Array<SemanticRankedMatch<T>> {
  const queryDims = queryVector.length;
  if (queryDims === 0 || candidates.length === 0) {
    return [];
  }

  const unitQuery = normalizeVector(queryVector);
  if (isZeroVector(unitQuery)) {
    return [];
  }

  const personaId =
    typeof options.personaId === 'string' &&
    options.personaId.trim().length > 0 &&
    options.personaId.trim() !== 'all'
      ? options.personaId.trim()
      : null;
  const role: MessageSearchRoleFilter =
    options.role === 'user' || options.role === 'model' ? options.role : 'all';
  const requireImage = options.hasImage === true;
  const minScore =
    typeof options.minScore === 'number' && Number.isFinite(options.minScore)
      ? options.minScore
      : DEFAULT_MIN_SEMANTIC_SCORE;
  const limit = clampSemanticSearchLimit(options.limit, DEFAULT_SEMANTIC_SEARCH_LIMIT);
  const preNormalized = options.candidatesPreNormalized === true;

  const ranked: Array<SemanticRankedMatch<T>> = [];

  for (const candidate of candidates) {
    if (personaId && candidate.personaId !== personaId) continue;
    if (role !== 'all' && candidate.role !== role) continue;
    if (requireImage && !candidate.hasImage) continue;
    if (!candidate.vector || candidate.vector.length !== queryDims) continue;

    const score = cosineSimilarity(unitQuery, candidate.vector, {
      preNormalized,
    });
    if (score < minScore) continue;

    ranked.push({
      candidate,
      score,
      matchPercent: scoreToMatchPercent(score),
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aTs = a.candidate.createdAtMs ?? 0;
    const bTs = b.candidate.createdAtMs ?? 0;
    if (bTs !== aTs) return bTs - aTs;
    return b.candidate.id < a.candidate.id ? -1 : b.candidate.id > a.candidate.id ? 1 : 0;
  });

  return ranked.slice(0, limit);
}

/**
 * Computes the delay (in ms) before firing a per-user background semantic auto-index job.
 * Resets on each new message (`debounceMs`), caps starvation during marathon live calls
 * (`maxWaitMs` since `firstPendingAtMs`), and respects any active failure backoff window.
 */
export function computeSemanticAutoIndexDelayMs(params: {
  nowMs: number;
  firstPendingAtMs: number;
  backoffUntilMs?: number;
  debounceMs?: number;
  maxWaitMs?: number;
}): number {
  const debounceMs = Math.max(0, params.debounceMs ?? SEMANTIC_AUTO_INDEX_DEBOUNCE_MS);
  const maxWaitMs = Math.max(debounceMs, params.maxWaitMs ?? SEMANTIC_AUTO_INDEX_MAX_WAIT_MS);
  const elapsedMs = Math.max(0, params.nowMs - params.firstPendingAtMs);
  const remainingMaxWaitMs = Math.max(0, maxWaitMs - elapsedMs);
  const debouncedDelayMs = Math.min(debounceMs, remainingMaxWaitMs);

  const backoffUntilMs = params.backoffUntilMs ?? 0;
  const remainingBackoffMs = backoffUntilMs > params.nowMs ? backoffUntilMs - params.nowMs : 0;

  return Math.max(debouncedDelayMs, remainingBackoffMs);
}

/**
 * Returns the number of embeddable messages not yet semantically indexed.
 * Returns `0` when semantic search is disabled or status is unavailable.
 */
export function computeUnindexedCount(
  status: Pick<SemanticSearchStatusResponse, 'enabled' | 'indexedCount' | 'totalCount'> | null | undefined
): number {
  if (!status || !status.enabled) return 0;
  const total = Math.max(0, Number(status.totalCount) || 0);
  const indexed = Math.max(0, Number(status.indexedCount) || 0);
  return Math.max(0, total - indexed);
}

/**
 * Formats a compact micro-badge label (`+12`, `+1.2k`) for unindexed semantic messages.
 * Returns `null` when caught up (`<= 0`).
 */
export function formatUnindexedMicroBadge(unindexedCount: number): string | null {
  const count = Math.max(0, Math.floor(Number(unindexedCount) || 0));
  if (count <= 0) return null;
  if (count < 1_000) return `+${count}`;
  if (count >= 10_000) return `+${Math.round(count / 1_000)}k`;
  const roundedTenths = Math.round(count / 100) / 10;
  return `+${roundedTenths.toFixed(1).replace(/\.0$/, '')}k`;
}

/**
 * Sidebar indicator dot stays completely hidden when semantic search is disabled or caught up;
 * only appears once unindexed messages reach `threshold` (default 50).
 */
export function shouldShowSidebarSemanticDot(
  status: Pick<SemanticSearchStatusResponse, 'enabled' | 'indexedCount' | 'totalCount'> | null | undefined,
  threshold = SEMANTIC_SIDEBAR_UNINDEXED_THRESHOLD
): boolean {
  if (!status || !status.enabled) return false;
  return computeUnindexedCount(status) >= Math.max(1, Math.floor(threshold));
}

/**
 * Human-readable tooltip explaining the sidebar semantic catch-up dot.
 */
export function formatSidebarSemanticTooltip(unindexedCount: number): string {
  const count = Math.max(0, Math.floor(Number(unindexedCount) || 0));
  const formatted = count.toLocaleString('en-US');
  return `${formatted} ${count === 1 ? 'message' : 'messages'} not yet semantically indexed — open Search to scan`;
}
