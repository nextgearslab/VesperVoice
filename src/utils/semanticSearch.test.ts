import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampSemanticSearchLimit,
  computeSemanticAutoIndexDelayMs,
  computeUnindexedCount,
  cosineSimilarity,
  decodeFloat32Vector,
  DEFAULT_OLLAMA_EMBED_MODEL,
  encodeFloat32Vector,
  formatSidebarSemanticTooltip,
  formatUnindexedMicroBadge,
  isZeroVector,
  normalizeVector,
  prepareTextForEmbedding,
  rankSemanticMatches,
  resolveOllamaEmbedConfig,
  scoreToMatchPercent,
  SEMANTIC_AUTO_INDEX_DEBOUNCE_MS,
  SEMANTIC_AUTO_INDEX_MAX_WAIT_MS,
  SEMANTIC_SIDEBAR_UNINDEXED_THRESHOLD,
  shouldShowSidebarSemanticDot,
  shouldUseNomicTaskPrefix,
} from './semanticSearch.ts';
import type { SemanticRankCandidate } from './semanticSearch.ts';

function assertClose(actual: number, expected: number, eps = 1e-5): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

// ---------------------------------------------------------------------------
// 1. Opt-In Env Config & Text Preparation
// ---------------------------------------------------------------------------

test('resolveOllamaEmbedConfig is strictly opt-in and validates URL + model', () => {
  assert.equal(resolveOllamaEmbedConfig(undefined, undefined), null);
  assert.equal(resolveOllamaEmbedConfig('', 'nomic-embed-text'), null);
  assert.equal(resolveOllamaEmbedConfig('   ', 'nomic-embed-text'), null);
  assert.equal(resolveOllamaEmbedConfig('not-a-url', 'nomic-embed-text'), null);
  assert.equal(resolveOllamaEmbedConfig('ftp://ollama:11434/api/embed', 'nomic-embed-text'), null);

  const defaultModelCfg = resolveOllamaEmbedConfig('http://ollama:11434/api/embed', undefined);
  assert.deepEqual(defaultModelCfg, {
    url: 'http://ollama:11434/api/embed',
    model: DEFAULT_OLLAMA_EMBED_MODEL,
  });

  const customCfg = resolveOllamaEmbedConfig(
    '  https://ollama.internal/api/embed  ',
    'nomic-embed-text:latest'
  );
  assert.deepEqual(customCfg, {
    url: 'https://ollama.internal/api/embed',
    model: 'nomic-embed-text:latest',
  });

  // Invalid model name safely falls back to default
  const badModelCfg = resolveOllamaEmbedConfig('http://ollama:11434/api/embed', 'bad model name!');
  assert.equal(badModelCfg?.model, DEFAULT_OLLAMA_EMBED_MODEL);
});

test('prepareTextForEmbedding strips markdown, skips <3 chars, truncates, and applies Nomic prefixes', () => {
  assert.equal(shouldUseNomicTaskPrefix('nomic-embed-text'), true);
  assert.equal(shouldUseNomicTaskPrefix('NOMIC-EMBED-TEXT:latest'), true);
  assert.equal(shouldUseNomicTaskPrefix('mxbai-embed-large'), false);

  // Trivially short / whitespace / markdown-wrapped <3 chars strings are skipped
  assert.equal(prepareTextForEmbedding(''), null);
  assert.equal(prepareTextForEmbedding('  hi  '), null);
  assert.equal(prepareTextForEmbedding('**a**'), null);
  assert.equal(prepareTextForEmbedding('**ok**'), null);

  // Custom minChars allows 2-char queries
  assert.equal(
    prepareTextForEmbedding('AI', { model: 'nomic-embed-text', kind: 'query', minChars: 2 }),
    'search_query: AI'
  );

  // Document vs query prefixes for nomic-embed-text
  assert.equal(
    prepareTextForEmbedding('We talked about **late-night** `ramen`!\n\nSo good.', {
      model: 'nomic-embed-text',
      kind: 'document',
    }),
    'search_document: We talked about late-night ramen! So good.'
  );
  assert.equal(
    prepareTextForEmbedding('midnight noodle snack', {
      model: 'nomic-embed-text',
      kind: 'query',
    }),
    'search_query: midnight noodle snack'
  );

  // Non-nomic model stays unprefixed
  assert.equal(
    prepareTextForEmbedding('midnight noodle snack', {
      model: 'mxbai-embed-large',
      kind: 'query',
    }),
    'midnight noodle snack'
  );

  // Truncation honors maxChars
  const truncated = prepareTextForEmbedding('a'.repeat(500), {
    model: 'mxbai-embed-large',
    maxChars: 50,
  });
  assert.equal(truncated?.length, 50);
});

// ---------------------------------------------------------------------------
// 2. Normalization & Float32 Binary Encode/Decode (Including Unaligned Offsets)
// ---------------------------------------------------------------------------

test('normalizeVector produces unit length and safely handles zero / non-finite vectors', () => {
  const unit = normalizeVector([3, 4]);
  assert.equal(unit.length, 2);
  assertClose(unit[0], 0.6);
  assertClose(unit[1], 0.8);
  assertClose(unit[0] * unit[0] + unit[1] * unit[1], 1.0);
  assert.equal(isZeroVector(unit), false);

  const zero = normalizeVector([0, 0, 0]);
  assert.deepEqual(Array.from(zero), [0, 0, 0]);
  assert.equal(isZeroVector(zero), true);

  const empty = normalizeVector([]);
  assert.equal(empty.length, 0);
  assert.equal(isZeroVector(empty), true);

  // Non-finite elements become 0 before normalizing remaining finite elements
  const partialFinite = normalizeVector([NaN, 0, -5, Infinity]);
  assertClose(partialFinite[0], 0);
  assertClose(partialFinite[1], 0);
  assertClose(partialFinite[2], -1);
  assertClose(partialFinite[3], 0);
});

test('encodeFloat32Vector and decodeFloat32Vector round-trip accurately including unaligned byte offsets', () => {
  const original = normalizeVector([0.125, -0.5, 1.75, -2.25, 0, 0.3333333]);
  const encoded = encodeFloat32Vector(original);
  assert.equal(encoded.byteLength, original.length * 4);

  // Direct decode
  const decoded = decodeFloat32Vector(encoded, original.length);
  assert.ok(decoded);
  assert.equal(decoded.length, original.length);
  for (let i = 0; i < original.length; i += 1) {
    assertClose(decoded[i], original[i], 1e-6);
  }

  // Unaligned Uint8Array views (byteOffset = 1, 2, 3, 5) — simulating pooled Node Buffer slices
  for (const offset of [1, 2, 3, 5]) {
    const backing = new ArrayBuffer(encoded.byteLength + offset + 3);
    const full = new Uint8Array(backing);
    full.fill(0xff);
    full.set(encoded, offset);
    const unalignedSlice = new Uint8Array(backing, offset, encoded.byteLength);
    assert.equal(unalignedSlice.byteOffset, offset);

    const decodedUnaligned = decodeFloat32Vector(unalignedSlice, original.length);
    assert.ok(decodedUnaligned, `Failed to decode unaligned slice at byteOffset=${offset}`);
    for (let i = 0; i < original.length; i += 1) {
      assertClose(decodedUnaligned[i], original[i], 1e-6);
    }
  }

  // Invalid byte lengths & dimension mismatches return null
  assert.equal(decodeFloat32Vector(new Uint8Array(0)), null);
  assert.equal(decodeFloat32Vector(new Uint8Array(3)), null);
  assert.equal(decodeFloat32Vector(new Uint8Array(6)), null);
  assert.equal(decodeFloat32Vector(encoded, original.length + 1), null);
  assert.equal(decodeFloat32Vector(null), null);

  // Non-finite float payload (NaN) rejected cleanly
  const nanBuf = new ArrayBuffer(4);
  new DataView(nanBuf).setFloat32(0, Number.NaN, true);
  assert.equal(decodeFloat32Vector(new Uint8Array(nanBuf), 1), null);
});

// ---------------------------------------------------------------------------
// 3. Cosine Similarity Edge Cases
// ---------------------------------------------------------------------------

test('cosineSimilarity handles identical, scaled, orthogonal, opposite, zero, and mismatched vectors', () => {
  // Identical & positively scaled
  assertClose(cosineSimilarity([1, 2, 3], [1, 2, 3]), 1.0);
  assertClose(cosineSimilarity([1, 2, 3], [10, 20, 30]), 1.0);

  // Orthogonal
  assertClose(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0.0);

  // Opposite
  assertClose(cosineSimilarity([2, -3], [-4, 6]), -1.0);

  // Zero vectors
  assert.equal(cosineSimilarity([0, 0, 0], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([1, 2, 3], [0, 0, 0]), 0);
  assert.equal(cosineSimilarity([0, 0], [0, 0]), 0);

  // Empty & length mismatch
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);

  // Pre-normalized fast path matches full cosine
  const u1 = normalizeVector([1, 3, -2, 4]);
  const u2 = normalizeVector([2, 1, 0, 3]);
  assertClose(
    cosineSimilarity(u1, u2, { preNormalized: true }),
    cosineSimilarity(u1, u2, { preNormalized: false }),
    1e-6
  );
});

// ---------------------------------------------------------------------------
// 4. Semantic Ranking, Filtering, Tie-Breaking & Top-K Slicing
// ---------------------------------------------------------------------------

function makeCandidate(
  id: string,
  personaId: string,
  role: 'user' | 'model',
  rawVec: number[],
  opts: { hasImage?: boolean; createdAtMs?: number } = {}
): SemanticRankCandidate {
  return {
    id,
    personaId,
    role,
    hasImage: opts.hasImage ?? false,
    createdAtMs: opts.createdAtMs ?? 1_000,
    vector: normalizeVector(rawVec),
  };
}

test('rankSemanticMatches ranks descending, enforces minScore, tie-breaks deterministically, filters, and slices top-K', () => {
  const query = normalizeVector([1, 0, 0]);
  const candidates: SemanticRankCandidate[] = [
    // Exact match (score 1.0)
    makeCandidate('msg-exact-old', 'p1', 'user', [1, 0, 0], { createdAtMs: 1_000 }),
    // Exact match newer (tie-break wins over msg-exact-old)
    makeCandidate('msg-exact-new', 'p1', 'model', [5, 0, 0], {
      hasImage: true,
      createdAtMs: 2_000,
    }),
    // High similarity (~0.8)
    makeCandidate('msg-high', 'p2', 'user', [0.8, 0.6, 0], { hasImage: true, createdAtMs: 3_000 }),
    // Medium similarity (~0.5)
    makeCandidate('msg-mid', 'p1', 'model', [0.5, 0.8660254, 0], { createdAtMs: 4_000 }),
    // Below default threshold (0.1 < 0.25)
    makeCandidate('msg-low', 'p1', 'user', [0.1, 0.995, 0], { createdAtMs: 5_000 }),
    // Opposite (-1.0)
    makeCandidate('msg-neg', 'p1', 'user', [-1, 0, 0], { createdAtMs: 6_000 }),
    // Dimension mismatch (2 dims instead of 3) — must be skipped safely
    makeCandidate('msg-bad-dims', 'p1', 'user', [1, 0], { createdAtMs: 7_000 }),
  ];

  // Full ranking with default threshold (0.25)
  const all = rankSemanticMatches(query, candidates, { candidatesPreNormalized: true });
  assert.deepEqual(
    all.map((m) => m.candidate.id),
    ['msg-exact-new', 'msg-exact-old', 'msg-high', 'msg-mid']
  );
  assert.equal(all[0].matchPercent, 100);
  assert.equal(all[2].matchPercent, 80);
  assert.equal(all[3].matchPercent, 50);

  // Top-K slicing
  const top2 = rankSemanticMatches(query, candidates, {
    candidatesPreNormalized: true,
    limit: 2,
  });
  assert.deepEqual(
    top2.map((m) => m.candidate.id),
    ['msg-exact-new', 'msg-exact-old']
  );

  // Persona filter
  const p2Only = rankSemanticMatches(query, candidates, {
    personaId: 'p2',
    candidatesPreNormalized: true,
  });
  assert.deepEqual(
    p2Only.map((m) => m.candidate.id),
    ['msg-high']
  );

  // Role filter
  const userOnly = rankSemanticMatches(query, candidates, {
    role: 'user',
    candidatesPreNormalized: true,
  });
  assert.deepEqual(
    userOnly.map((m) => m.candidate.id),
    ['msg-exact-old', 'msg-high']
  );

  // Has Image filter
  const imageOnly = rankSemanticMatches(query, candidates, {
    hasImage: true,
    candidatesPreNormalized: true,
  });
  assert.deepEqual(
    imageOnly.map((m) => m.candidate.id),
    ['msg-exact-new', 'msg-high']
  );

  // Custom higher minScore
  const strict = rankSemanticMatches(query, candidates, {
    minScore: 0.75,
    candidatesPreNormalized: true,
  });
  assert.deepEqual(
    strict.map((m) => m.candidate.id),
    ['msg-exact-new', 'msg-exact-old', 'msg-high']
  );

  // Zero query vector returns empty cleanly
  assert.deepEqual(rankSemanticMatches([0, 0, 0], candidates), []);
});

test('scoreToMatchPercent and clampSemanticSearchLimit clamp boundaries safely', () => {
  assert.equal(scoreToMatchPercent(0.844), 84);
  assert.equal(scoreToMatchPercent(0.846), 85);
  assert.equal(scoreToMatchPercent(1.4), 100);
  assert.equal(scoreToMatchPercent(-0.5), 0);
  assert.equal(scoreToMatchPercent(Number.NaN), 0);

  assert.equal(clampSemanticSearchLimit(undefined), 25);
  assert.equal(clampSemanticSearchLimit(0), 1);
  assert.equal(clampSemanticSearchLimit(-5), 1);
  assert.equal(clampSemanticSearchLimit(200), 50);
  assert.equal(clampSemanticSearchLimit('12'), 12);
});

// ---------------------------------------------------------------------------
// 5. Background Auto-Index Debounce / Backoff & Unindexed Badge Formatting
// ---------------------------------------------------------------------------

test('computeSemanticAutoIndexDelayMs debounces, caps max-wait, and respects backoff', () => {
  const t0 = 1_000_000;

  // Fresh message uses standard 60s debounce
  assert.equal(
    computeSemanticAutoIndexDelayMs({ nowMs: t0, firstPendingAtMs: t0 }),
    SEMANTIC_AUTO_INDEX_DEBOUNCE_MS
  );

  // Near 5-min max-wait cap trims remaining delay down to 15s
  assert.equal(
    computeSemanticAutoIndexDelayMs({
      nowMs: t0 + SEMANTIC_AUTO_INDEX_MAX_WAIT_MS - 15_000,
      firstPendingAtMs: t0,
    }),
    15_000
  );

  // Past max-wait fires immediately (0ms) unless backoff is active
  assert.equal(
    computeSemanticAutoIndexDelayMs({
      nowMs: t0 + SEMANTIC_AUTO_INDEX_MAX_WAIT_MS + 10_000,
      firstPendingAtMs: t0,
    }),
    0
  );

  // Active failure backoff overrides both debounce and expired max-wait
  assert.equal(
    computeSemanticAutoIndexDelayMs({
      nowMs: t0 + SEMANTIC_AUTO_INDEX_MAX_WAIT_MS + 10_000,
      firstPendingAtMs: t0,
      backoffUntilMs: t0 + SEMANTIC_AUTO_INDEX_MAX_WAIT_MS + 130_000,
    }),
    120_000
  );
});

test('unindexed count, micro-badge, sidebar dot, and tooltip format cleanly', () => {
  assert.equal(computeUnindexedCount(null), 0);
  assert.equal(
    computeUnindexedCount({ enabled: false, indexedCount: 0, totalCount: 500 }),
    0
  );
  assert.equal(
    computeUnindexedCount({ enabled: true, indexedCount: 120, totalCount: 100 }),
    0
  );
  assert.equal(
    computeUnindexedCount({ enabled: true, indexedCount: 120, totalCount: 175 }),
    55
  );

  assert.equal(formatUnindexedMicroBadge(0), null);
  assert.equal(formatUnindexedMicroBadge(-4), null);
  assert.equal(formatUnindexedMicroBadge(12), '+12');
  assert.equal(formatUnindexedMicroBadge(999), '+999');
  assert.equal(formatUnindexedMicroBadge(1_000), '+1k');
  assert.equal(formatUnindexedMicroBadge(1_450), '+1.5k');
  assert.equal(formatUnindexedMicroBadge(12_345), '+12k');

  assert.equal(
    shouldShowSidebarSemanticDot({ enabled: false, indexedCount: 0, totalCount: 500 }),
    false
  );
  assert.equal(
    shouldShowSidebarSemanticDot({
      enabled: true,
      indexedCount: 100,
      totalCount: 100 + SEMANTIC_SIDEBAR_UNINDEXED_THRESHOLD - 1,
    }),
    false
  );
  assert.equal(
    shouldShowSidebarSemanticDot({
      enabled: true,
      indexedCount: 100,
      totalCount: 100 + SEMANTIC_SIDEBAR_UNINDEXED_THRESHOLD,
    }),
    true
  );

  assert.equal(
    formatSidebarSemanticTooltip(1),
    '1 message not yet semantically indexed — open Search to scan'
  );
  assert.equal(
    formatSidebarSemanticTooltip(1240),
    '1,240 messages not yet semantically indexed — open Search to scan'
  );
});
