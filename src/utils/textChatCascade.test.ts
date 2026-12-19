import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateTextModelCost } from './costEstimator.ts';
import {
  buildOllamaChatMessages,
  buildOllamaRequestBody,
  BURST_RATE_LIMIT_COOLDOWN_MS,
  classifyCascadeError,
  DAILY_QUOTA_COOLDOWN_MS,
  DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS,
  DEFAULT_OLLAMA_FALLBACK_MODEL,
  DEFAULT_TEXT_CHAT_MODEL_CHAIN,
  extractOllamaReplyText,
  formatCascadeAttemptOutcome,
  formatTextChatModelLabel,
  formatTextDmAttemptLog,
  formatTextDmStartLog,
  formatTextDmSummaryLog,
  isCascadeTimeoutError,
  isThinkingConfigUnsupportedError,
  MAX_GEMINI_ATTEMPT_TIMEOUT_MS,
  MIN_GEMINI_ATTEMPT_TIMEOUT_MS,
  MODEL_UNAVAILABLE_COOLDOWN_MS,
  ModelCooldownTracker,
  parseRetryAfterMs,
  parseTextChatModelChain,
  resolveGeminiAttemptTimeoutMs,
  resolveOllamaFallbackConfig,
  resolveThinkingLevelForModel,
  stripThinkingTags,
  TRANSIENT_ERROR_COOLDOWN_MS,
} from './textChatCascade.ts';

// ---------------------------------------------------------------------------
// 1. Cascade Ordering, Env Overrides & Per-Model Thinking Config
// ---------------------------------------------------------------------------

test('parseTextChatModelChain preserves verified default ladder and handles env/request overrides', () => {
  assert.deepEqual(parseTextChatModelChain(), [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual(DEFAULT_TEXT_CHAT_MODEL_CHAIN, [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);

  // Comma-separated TEXT_CHAT_MODEL_CHAIN trims, dedupes, and skips invalid entries
  assert.deepEqual(
    parseTextChatModelChain({
      envChain: ' gemini-3.8-flash, bad model!, gemini-3.5-flash-lite , gemini-3.8-flash ',
    }),
    ['gemini-3.8-flash', 'gemini-3.5-flash-lite']
  );

  // Explicit single-model request override wins and runs solo
  assert.deepEqual(
    parseTextChatModelChain({
      envChain: 'gemini-3.8-flash,gemini-3.5-flash-lite',
      requestedModel: 'gemini-3.1-flash-lite',
    }),
    ['gemini-3.1-flash-lite']
  );

  // Legacy TEXT_CHAT_MODEL prepends ahead of default chain without duplicating
  assert.deepEqual(
    parseTextChatModelChain({
      legacyEnvModel: 'gemini-3.5-flash-lite',
    }),
    [
      'gemini-3.5-flash-lite',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.1-flash-lite',
    ]
  );

  // All-invalid env chain safely falls back to defaults
  assert.deepEqual(
    parseTextChatModelChain({ envChain: ' , bad/model!, !! ' }),
    [...DEFAULT_TEXT_CHAT_MODEL_CHAIN]
  );
});

test('resolveThinkingLevelForModel maps per-model safe thinking levels and detects thinking errors', () => {
  assert.equal(resolveThinkingLevelForModel('gemini-4-hydrogen'), 'LOW');
  assert.equal(resolveThinkingLevelForModel('gemini-3.8-flash'), 'LOW');
  assert.equal(resolveThinkingLevelForModel('gemini-3.6-flash'), null);
  assert.equal(resolveThinkingLevelForModel('gemini-3.5-flash-lite'), 'MINIMAL');
  assert.equal(resolveThinkingLevelForModel('gemini-3.1-flash-lite'), 'MINIMAL');
  assert.equal(resolveThinkingLevelForModel('custom-future-model'), null);

  assert.equal(
    isThinkingConfigUnsupportedError(
      Object.assign(new Error('400 INVALID_ARGUMENT: thinkingConfig is not supported for this model'), {
        status: 400,
      })
    ),
    true
  );
  assert.equal(
    isThinkingConfigUnsupportedError(
      Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 })
    ),
    false
  );
});

// ---------------------------------------------------------------------------
// 2. Error Classification (429 daily vs burst, 503/500/504, 404, 401/403, 400)
// ---------------------------------------------------------------------------

test('classifyCascadeError routes 401/403 immediately, 429/503/404 to fall-through cooldowns, and respects Retry-After', () => {
  // 401 / 403 auth errors abort immediately without burning the chain
  const auth401 = classifyCascadeError(
    Object.assign(new Error('API_KEY_INVALID: API key not valid'), { status: 401 })
  );
  assert.equal(auth401.category, 'auth');
  assert.equal(auth401.shouldFallThrough, false);
  assert.equal(auth401.cooldownMs, 0);
  assert.equal(auth401.httpStatus, 401);

  const auth403 = classifyCascadeError(
    Object.assign(new Error('PERMISSION_DENIED'), { status: 403 })
  );
  assert.equal(auth403.category, 'auth');
  assert.equal(auth403.shouldFallThrough, false);

  // 429 daily quota exhaustion -> 60m cooldown + fall-through
  const daily429 = classifyCascadeError(
    Object.assign(
      new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for metric GenerateRequestsPerDayPerProjectPerModel'),
      { status: 429 }
    )
  );
  assert.equal(daily429.category, 'rate_limit_daily');
  assert.equal(daily429.shouldFallThrough, true);
  assert.equal(daily429.cooldownMs, DAILY_QUOTA_COOLDOWN_MS);

  // 429 RPM burst without Retry-After -> 90s default + fall-through
  const burst429 = classifyCascadeError(
    Object.assign(new Error('429 RESOURCE_EXHAUSTED: Too many requests per minute'), { status: 429 })
  );
  assert.equal(burst429.category, 'rate_limit_burst');
  assert.equal(burst429.shouldFallThrough, true);
  assert.equal(burst429.cooldownMs, BURST_RATE_LIMIT_COOLDOWN_MS);

  // 429 RPM burst with Retry-After header -> respects Retry-After
  const retryAfter429 = classifyCascadeError({
    status: 429,
    message: 'RESOURCE_EXHAUSTED',
    headers: { 'Retry-After': '120' },
  });
  assert.equal(retryAfter429.category, 'rate_limit_burst');
  assert.equal(retryAfter429.cooldownMs, 120_000);
  assert.equal(parseRetryAfterMs({ headers: { 'retry-after': '45' } }), 45_000);

  // 503 / 500 / 504 / timeout -> 60s transient cooldown + fall-through
  for (const status of [500, 503, 504]) {
    const res = classifyCascadeError(
      Object.assign(new Error(`HTTP ${status} UNAVAILABLE`), { status })
    );
    assert.equal(res.category, 'transient');
    assert.equal(res.shouldFallThrough, true);
    assert.equal(res.cooldownMs, TRANSIENT_ERROR_COOLDOWN_MS);
  }
  const timeoutErr = classifyCascadeError(new Error('Request timed out after 30s'));
  assert.equal(timeoutErr.category, 'transient');
  assert.equal(timeoutErr.shouldFallThrough, true);

  // 404 model unavailable -> long 60m cooldown + fall-through
  const err404 = classifyCascadeError(
    Object.assign(new Error('404 NOT_FOUND: models/gemini-x is not found'), { status: 404 })
  );
  assert.equal(err404.category, 'model_unavailable');
  assert.equal(err404.shouldFallThrough, true);
  assert.equal(err404.cooldownMs, MODEL_UNAVAILABLE_COOLDOWN_MS);

  // 400 non-thinking bad request -> abort immediately
  const err400 = classifyCascadeError(
    Object.assign(new Error('400 INVALID_ARGUMENT: image corrupted'), { status: 400 })
  );
  assert.equal(err400.category, 'bad_request');
  assert.equal(err400.shouldFallThrough, false);
});

// ---------------------------------------------------------------------------
// 3. Per-User / Per-Model Cooldown Tracker
// ---------------------------------------------------------------------------

test('ModelCooldownTracker isolates per-user cooldowns, skips cooling models, and expires cleanly', () => {
  const tracker = new ModelCooldownTracker();
  const t0 = 1_700_000_000_000;

  tracker.markCooldown('user-a', 'gemini-4-hydrogen', 60_000, 'Rate limited (429)', 'rate_limit_burst', t0);
  tracker.markCooldown('user-a', 'gemini-3.8-flash', 120_000, 'Transient (503)', 'transient', t0);

  // User A skips first 2 models, falls straight to gemini-3.6-flash
  const selA = tracker.selectCandidates(DEFAULT_TEXT_CHAT_MODEL_CHAIN, 'user-a', t0 + 10_000);
  assert.deepEqual(selA.active, [
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);
  assert.equal(selA.skippedCoolingDown.length, 2);
  assert.equal(selA.skippedCoolingDown[0].model, 'gemini-4-hydrogen');
  assert.equal(selA.skippedCoolingDown[0].retryInSec, 50);

  // User B is completely unaffected by User A's cooldowns
  const selB = tracker.selectCandidates(DEFAULT_TEXT_CHAT_MODEL_CHAIN, 'user-b', t0 + 10_000);
  assert.deepEqual(selB.active, [...DEFAULT_TEXT_CHAT_MODEL_CHAIN]);

  // After 61s, gemini-4-hydrogen expires automatically while gemini-3.8-flash stays cooled
  const selAfter61 = tracker.selectCandidates(DEFAULT_TEXT_CHAT_MODEL_CHAIN, 'user-a', t0 + 61_000);
  assert.equal(selAfter61.active[0], 'gemini-4-hydrogen');
  assert.equal(selAfter61.skippedCoolingDown.length, 1);
  assert.equal(selAfter61.skippedCoolingDown[0].model, 'gemini-3.8-flash');

  // clearCooldown immediately restores a model
  tracker.clearCooldown('user-a', 'gemini-3.8-flash');
  assert.equal(tracker.isCoolingDown('user-a', 'gemini-3.8-flash', t0 + 61_000), false);

  // When all models in a custom chain are cooling down, getSoonestRetrySeconds returns shortest remaining
  const smallChain = ['m1', 'm2'];
  tracker.markCooldown('user-c', 'm1', 90_000, '429', 'rate_limit_burst', t0);
  tracker.markCooldown('user-c', 'm2', 30_000, '503', 'transient', t0);
  assert.equal(tracker.getSoonestRetrySeconds(smallChain, 'user-c', t0 + 5_000), 25);
});

// ---------------------------------------------------------------------------
// 4. Optional Local Ollama Fallback Config, Prompt Trimming & Labels
// ---------------------------------------------------------------------------

test('resolveOllamaFallbackConfig is strictly opt-in and validates URL + model', () => {
  assert.equal(resolveOllamaFallbackConfig(undefined, undefined), null);
  assert.equal(resolveOllamaFallbackConfig('', 'qwen3.5:9b'), null);
  assert.equal(resolveOllamaFallbackConfig('ftp://ollama:11434/v1/chat/completions'), null);
  assert.equal(resolveOllamaFallbackConfig('not-a-url'), null);

  const defaultModelCfg = resolveOllamaFallbackConfig('http://ollama:11434/v1/chat/completions');
  assert.deepEqual(defaultModelCfg, {
    url: 'http://ollama:11434/v1/chat/completions',
    model: DEFAULT_OLLAMA_FALLBACK_MODEL,
  });

  const customCfg = resolveOllamaFallbackConfig(
    'http://127.0.0.1:11434/v1/chat/completions',
    'qwen3.5:9b'
  );
  assert.deepEqual(customCfg, {
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen3.5:9b',
  });
});

test('buildOllamaChatMessages trims oldest turns to fit ~4096 context budget and notes omitted images', () => {
  const longHistory = Array.from({ length: 24 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'model',
    text: `Turn ${idx + 1}: ${'word '.repeat(80)}`,
  }));

  const built = buildOllamaChatMessages({
    systemInstruction: `You are Nova.\n\n[TEXT DM MODE]\nBe concise.`,
    history: longHistory,
    currentText: 'What do you think of this screenshot?',
    hasImage: true,
    maxContextChars: 3_000,
    maxSystemChars: 1_000,
  });

  assert.equal(built.imageOmitted, true);
  assert.ok(built.droppedHistoryCount > 0, 'oldest history turns should be trimmed to fit budget');
  assert.equal(built.messages[0].role, 'system');
  assert.ok(
    built.messages[0].content.includes('cannot see images'),
    'system prompt should tell local fallback it cannot view the attached image'
  );
  const lastMsg = built.messages[built.messages.length - 1];
  assert.equal(lastMsg.role, 'user');
  assert.equal(lastMsg.content, 'What do you think of this screenshot?');

  // Total prompt stays comfortably within budget (allowing small per-turn framing margin)
  const totalChars = built.messages.reduce((sum, m) => sum + m.content.length, 0);
  assert.ok(totalChars <= 3_050, `expected trimmed prompt <= 3050 chars, got ${totalChars}`);

  // Newest history turn is preserved while earliest turn was dropped
  const joinedHistory = built.messages
    .slice(1, -1)
    .map((m) => m.content)
    .join('\n');
  assert.ok(joinedHistory.includes('Turn 24:'));
  assert.ok(!joinedHistory.includes('Turn 1:'));

  // Request body & reply extraction strip leaked <think> tags cleanly
  const reqBody = buildOllamaRequestBody({ model: 'qwen3.5:9b', messages: built.messages });
  assert.equal(reqBody.stream, false);
  assert.equal(reqBody.think, false);

  assert.equal(
    stripThinkingTags('<think>internal reasoning\nstep 2</think>\nHey, looks cool!'),
    'Hey, looks cool!'
  );
  assert.equal(
    extractOllamaReplyText({
      choices: [{ message: { content: '<think>hmm</think>Got it, cannot see the image though.' } }],
    }),
    'Got it, cannot see the image though.'
  );
});

test('formatTextChatModelLabel and calculateTextModelCost format quiet labels and keep local Ollama $0', () => {
  assert.equal(formatTextChatModelLabel('gemini-4-hydrogen'), 'Hydrogen');
  assert.equal(formatTextChatModelLabel('gemini-3.8-flash'), '3.8 Flash');
  assert.equal(formatTextChatModelLabel('gemini-3.6-flash'), '3.6 Flash');
  assert.equal(formatTextChatModelLabel('gemini-3.5-flash-lite'), 'Flash-Lite');
  assert.equal(formatTextChatModelLabel('gemini-3.1-flash-lite'), '3.1 Flash-Lite');
  assert.equal(formatTextChatModelLabel('qwen3.5:9b', 'ollama'), 'qwen3.5:9b');

  // Local Ollama fallback never counts toward Paid-API Gemini cost
  assert.equal(calculateTextModelCost('qwen3.5:9b', 50_000, 10_000), 0);
  assert.ok(calculateTextModelCost('gemini-4-hydrogen', 1_000_000, 1_000_000) > 0);
});

// ---------------------------------------------------------------------------
// 5. Per-Attempt Cloud Timeout & Structured [TextDM] Log Formatting
// ---------------------------------------------------------------------------

test('resolveGeminiAttemptTimeoutMs defaults to 14s and clamps valid overrides cleanly', () => {
  assert.equal(DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS, 14_000);
  assert.equal(resolveGeminiAttemptTimeoutMs(undefined), DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS);
  assert.equal(resolveGeminiAttemptTimeoutMs(''), DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS);
  assert.equal(resolveGeminiAttemptTimeoutMs('not-a-number'), DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS);
  assert.equal(resolveGeminiAttemptTimeoutMs(-500), DEFAULT_GEMINI_ATTEMPT_TIMEOUT_MS);
  assert.equal(resolveGeminiAttemptTimeoutMs('12000'), 12_000);
  assert.equal(resolveGeminiAttemptTimeoutMs(500), MIN_GEMINI_ATTEMPT_TIMEOUT_MS);
  assert.equal(resolveGeminiAttemptTimeoutMs(180_000), MAX_GEMINI_ATTEMPT_TIMEOUT_MS);
});

test('isCascadeTimeoutError and formatCascadeAttemptOutcome distinguish timeout vs HTTP statuses', () => {
  const abortErr = new DOMException('The operation was aborted', 'AbortError');
  assert.equal(isCascadeTimeoutError(abortErr), true);
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(abortErr), abortErr), 'timeout');

  const timeoutObj = { name: 'TimeoutError', message: 'The operation timed out' };
  assert.equal(isCascadeTimeoutError(timeoutObj), true);
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(timeoutObj), timeoutObj), 'timeout');

  const err504 = Object.assign(new Error('504 DEADLINE_EXCEEDED'), { status: 504 });
  assert.equal(isCascadeTimeoutError(err504), true);
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(err504), err504), 'timeout');

  const err503 = Object.assign(new Error('503 UNAVAILABLE'), { status: 503 });
  assert.equal(isCascadeTimeoutError(err503), false);
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(err503), err503), 'HTTP_503');

  const err429 = Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 });
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(err429), err429), 'HTTP_429');

  const err404 = Object.assign(new Error('404 NOT_FOUND'), { status: 404 });
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(err404), err404), 'HTTP_404');

  const err401 = Object.assign(new Error('401 API_KEY_INVALID'), { status: 401 });
  assert.equal(formatCascadeAttemptOutcome(classifyCascadeError(err401), err401), 'HTTP_401');
});

test('TextDM log formatters produce crisp single-line logs without newlines or leaks', () => {
  const startLine = formatTextDmStartLog({
    reqId: 'a1b2c3',
    personaId: 'persona-vesper',
    chain: ['gemini-4-hydrogen', 'gemini-3.8-flash'],
    hasImage: true,
    hasUrl: false,
    ollamaModel: 'qwen3.5:9b',
    attemptTimeoutMs: 14_000,
  });
  assert.equal(startLine.includes('\n'), false);
  assert.equal(
    startLine,
    '[TextDM] start req=a1b2c3 persona=persona-vesper image=true url=false timeout=14000ms chain=gemini-4-hydrogen,gemini-3.8-flash ollama=qwen3.5:9b'
  );

  const skippedLine = formatTextDmAttemptLog({
    reqId: 'a1b2c3',
    model: 'gemini-4-hydrogen',
    outcome: 'skipped_cooldown',
    elapsedMs: 0,
    retryInSec: 45,
    reason: 'Rate limited (429)',
    next: 'gemini-3.8-flash',
  });
  assert.equal(
    skippedLine,
    '[TextDM] attempt req=a1b2c3 model=gemini-4-hydrogen outcome=skipped_cooldown elapsed=0ms retryIn=45s reason="Rate limited (429)" next=gemini-3.8-flash'
  );

  const timeoutLine = formatTextDmAttemptLog({
    reqId: 'a1b2c3',
    model: 'gemini-4-hydrogen',
    outcome: 'timeout',
    elapsedMs: 14_004,
    cooldownSec: 60,
    reason: 'Transient error\n("timeout")',
    next: 'gemini-3.8-flash',
  });
  assert.equal(timeoutLine.includes('\n'), false);
  assert.equal(
    timeoutLine,
    '[TextDM] attempt req=a1b2c3 model=gemini-4-hydrogen outcome=timeout elapsed=14004ms cooldown=60s reason="Transient error (\'timeout\')" next=gemini-3.8-flash'
  );

  const okLine = formatTextDmAttemptLog({
    reqId: 'a1b2c3',
    model: 'gemini-3.8-flash',
    outcome: 'ok',
    elapsedMs: 1_842,
    tokens: { inputTokens: 312, outputTokens: 84 },
  });
  assert.equal(
    okLine,
    '[TextDM] attempt req=a1b2c3 model=gemini-3.8-flash outcome=ok elapsed=1842ms tokens=312/84'
  );

  const summaryLine = formatTextDmSummaryLog({
    reqId: 'a1b2c3',
    personaId: 'persona-vesper',
    status: 201,
    winner: 'ollama(qwen3.5:9b)',
    attempts: 3,
    skipped: 2,
    prepMs: 14,
    linkMs: 520,
    totalMs: 19_420,
    memCheckpoint: false,
  });
  assert.equal(summaryLine.includes('\n'), false);
  assert.equal(
    summaryLine,
    '[TextDM] done req=a1b2c3 persona=persona-vesper status=201 winner=ollama(qwen3.5:9b) attempts=3 skipped=2 prep=14ms link=520ms total=19420ms memCheckpoint=false'
  );
});
