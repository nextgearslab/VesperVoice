import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_PROFILE_ALLOW_AUTO_OLLAMA,
  buildLocalLlmCapabilities,
  DEFAULT_MEMORY_BG_MODEL_CHAIN,
  DEFAULT_MEMORY_BG_TIMEOUT_MS,
  DEFAULT_PERSONA_GEN_MODEL_CHAIN,
  DEFAULT_PERSONA_GEN_TIMEOUT_MS,
  formatAiAttemptLog,
  formatAiSummaryLog,
  formatHumanReadableAiError,
  isRetryableGeminiError,
  resolveProfileAttemptTimeoutMs,
  resolveProfileModelChain,
} from './aiCascadeProfiles.ts';
import { EXPLICIT_OLLAMA_JSON_TIMEOUT_MS } from '../server/aiCascade.ts';

test('resolveProfileModelChain returns distinct task-specific ladders and respects safe overrides', () => {
  assert.deepEqual(resolveProfileModelChain('text_dm'), [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual(
    resolveProfileModelChain('text_dm', {
      textChatEnvChain: 'gemini-3.6-flash, gemini-3.5-flash-lite, bad model!',
    }),
    ['gemini-3.6-flash', 'gemini-3.5-flash-lite']
  );

  assert.deepEqual(resolveProfileModelChain('persona_gen'), [...DEFAULT_PERSONA_GEN_MODEL_CHAIN]);
  assert.deepEqual(DEFAULT_PERSONA_GEN_MODEL_CHAIN, [
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual(
    resolveProfileModelChain('persona_gen', {
      personaGenEnvChain: ' gemini-3.5-flash-lite, gemini-3.8-flash, gemini-3.5-flash-lite, invalid! ',
    }),
    ['gemini-3.5-flash-lite', 'gemini-3.8-flash']
  );
  // Empty/invalid override falls back to default persona_gen ladder
  assert.deepEqual(
    resolveProfileModelChain('persona_gen', { personaGenEnvChain: '!!!,   ' }),
    [...DEFAULT_PERSONA_GEN_MODEL_CHAIN]
  );

  // memory_bg is strictly locked to fast, high-RPD Gemini-only models (no 3.8-flash or 4-hydrogen)
  const memoryChain = resolveProfileModelChain('memory_bg', {
    textChatEnvChain: 'gemini-4-hydrogen',
    personaGenEnvChain: 'gemini-3.8-flash',
  });
  assert.deepEqual(memoryChain, [...DEFAULT_MEMORY_BG_MODEL_CHAIN]);
  assert.deepEqual(memoryChain, [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
  ]);
  const memoryChainIds: string[] = [...memoryChain];
  assert.equal(memoryChainIds.includes('gemini-3.8-flash'), false);
  assert.equal(memoryChainIds.includes('gemini-4-hydrogen'), false);

  // Only text_dm allows automatic Ollama fallback
  assert.equal(AI_PROFILE_ALLOW_AUTO_OLLAMA.text_dm, true);
  assert.equal(AI_PROFILE_ALLOW_AUTO_OLLAMA.persona_gen, false);
  assert.equal(AI_PROFILE_ALLOW_AUTO_OLLAMA.memory_bg, false);
});

test('profile timeout guardrails give persona_gen 25s and explicit Ollama >= 35s', () => {
  assert.equal(resolveProfileAttemptTimeoutMs('text_dm'), 14_000);
  assert.equal(resolveProfileAttemptTimeoutMs('persona_gen'), DEFAULT_PERSONA_GEN_TIMEOUT_MS);
  assert.equal(DEFAULT_PERSONA_GEN_TIMEOUT_MS, 25_000);
  assert.equal(resolveProfileAttemptTimeoutMs('memory_bg'), DEFAULT_MEMORY_BG_TIMEOUT_MS);
  assert.ok(EXPLICIT_OLLAMA_JSON_TIMEOUT_MS >= 35_000);
});

test('isRetryableGeminiError distinguishes transient/quota failures from auth and bad requests', () => {
  // Retryable
  assert.equal(
    isRetryableGeminiError(
      new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}')
    ),
    true
  );
  assert.equal(isRetryableGeminiError(Object.assign(new Error('Too many requests'), { status: 429 })), true);
  assert.equal(isRetryableGeminiError(Object.assign(new Error('Internal error'), { status: 500 })), true);
  assert.equal(isRetryableGeminiError(Object.assign(new Error('Bad gateway'), { status: 502 })), true);
  assert.equal(isRetryableGeminiError(Object.assign(new Error('Gateway timeout'), { status: 504 })), true);
  assert.equal(isRetryableGeminiError(Object.assign(new Error('Not found'), { status: 404 })), true);
  const timeoutErr = new Error('The operation was aborted due to timeout');
  timeoutErr.name = 'TimeoutError';
  assert.equal(isRetryableGeminiError(timeoutErr), true);
  assert.equal(isRetryableGeminiError(new Error('fetch failed: ECONNRESET')), true);

  // Non-retryable (abort immediately)
  assert.equal(isRetryableGeminiError(Object.assign(new Error('API_KEY_INVALID'), { status: 401 })), false);
  assert.equal(isRetryableGeminiError(Object.assign(new Error('PERMISSION_DENIED'), { status: 403 })), false);
  assert.equal(
    isRetryableGeminiError(Object.assign(new Error('INVALID_ARGUMENT: bad schema'), { status: 400 })),
    false
  );
});

test('formatHumanReadableAiError eliminates nested JSON error blobs across Gemini and Ollama', () => {
  const nested503 = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}'
  );
  const msg503 = formatHumanReadableAiError(nested503);
  assert.equal(msg503.includes('{'), false);
  assert.equal(msg503.includes('"error"'), false);
  assert.match(msg503, /busy|503/i);

  const msg429 = formatHumanReadableAiError(
    Object.assign(new Error('RESOURCE_EXHAUSTED quota exceeded'), { status: 429 }),
    { retryInSec: 25 }
  );
  assert.match(msg429, /429/);
  assert.match(msg429, /25s/);

  const msgAuth = formatHumanReadableAiError(new Error('API_KEY_INVALID'));
  assert.match(msgAuth, /api key/i);

  const timeoutErr = new Error('Request timed out');
  timeoutErr.name = 'TimeoutError';
  assert.match(formatHumanReadableAiError(timeoutErr), /timed out/i);

  assert.match(formatHumanReadableAiError(Object.assign(new Error('bad'), { status: 502 })), /502/);
  assert.match(formatHumanReadableAiError(Object.assign(new Error('missing'), { status: 404 })), /unavailable/i);

  const badReqJson = Object.assign(
    new Error('{"error":{"code":400,"message":"Invalid schema field.","status":"INVALID_ARGUMENT"}}'),
    { status: 400 }
  );
  const msg400 = formatHumanReadableAiError(badReqJson);
  assert.equal(msg400.includes('{'), false);
  assert.equal(msg400, 'Invalid schema field.');

  const ollamaTimeout = formatHumanReadableAiError(timeoutErr, {
    provider: 'ollama',
    model: 'qwen3.5:9b',
  });
  assert.match(ollamaTimeout, /qwen3\.5:9b/);
  assert.match(ollamaTimeout, /timed out/i);

  const ollamaParse = formatHumanReadableAiError(new Error('Could not parse generated persona JSON.'), {
    provider: 'ollama',
    model: 'qwen3.5:9b',
  });
  assert.match(ollamaParse, /invalid response/i);
});

test('buildLocalLlmCapabilities never leaks internal URLs and defaults model cleanly', () => {
  assert.deepEqual(buildLocalLlmCapabilities('', 'qwen3.5:9b'), {
    ollamaAvailable: false,
    ollamaModel: null,
  });
  assert.deepEqual(buildLocalLlmCapabilities('not-a-url', 'qwen3.5:9b'), {
    ollamaAvailable: false,
    ollamaModel: null,
  });

  const caps = buildLocalLlmCapabilities('http://ollama:11434/v1/chat/completions', '');
  assert.deepEqual(caps, {
    ollamaAvailable: true,
    ollamaModel: 'qwen3.5:9b',
  });
  assert.equal(JSON.stringify(caps).includes('http://'), false);
  assert.equal(JSON.stringify(caps).includes('11434'), false);
});

test('structured [AI:<profile>] logs omit API keys, URLs, and prompt content', () => {
  const attempt = formatAiAttemptLog({
    profile: 'persona_gen',
    reqId: 'abc123',
    model: 'gemini-3.8-flash',
    outcome: 'HTTP_503',
    elapsedMs: 1234.6,
    reason: 'Transient error (503)',
    next: 'gemini-3.6-flash',
    tokens: { inputTokens: 400, outputTokens: 150 },
  });
  assert.match(attempt, /^\[AI:persona_gen\] attempt req=abc123 model=gemini-3\.8-flash outcome=HTTP_503 elapsed=1235ms/);
  assert.match(attempt, /tokens=400\/150/);
  assert.match(attempt, /next=gemini-3\.6-flash/);

  const summary = formatAiSummaryLog({
    profile: 'memory_bg',
    reqId: 'abc123',
    status: 200,
    provider: 'gemini',
    winner: 'gemini-3.5-flash-lite',
    attempts: 2,
    totalMs: 2450,
  });
  assert.equal(
    summary,
    '[AI:memory_bg] done req=abc123 status=200 provider=gemini winner=gemini-3.5-flash-lite attempts=2 total=2450ms'
  );
});
