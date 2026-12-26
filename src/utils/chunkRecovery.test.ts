import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_RELOAD_STORAGE_KEY,
  DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
  formatSafeRenderErrorMessage,
  isChunkLoadError,
  isChunkRecoveryActiveCall,
  isStaticAssetRequestPath,
  setChunkRecoveryActiveCall,
  shouldAutoReloadForChunkError,
  tryAutoReloadForChunkError,
} from './chunkRecovery.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}

test('isChunkLoadError detects Vite, browser dynamic import, and CSS preload failures', () => {
  const positiveCases: unknown[] = [
    new TypeError(
      'Failed to fetch dynamically imported module: https://vesper.nextgearslab.com/assets/MemoryDrawer-8gOzlmuk.js'
    ),
    new TypeError('Importing a module script failed.'),
    new Error('error loading dynamically imported module: /assets/SettingsDrawer-abc123.js'),
    new Error('Loading chunk 42 failed.'),
    new Error('Loading CSS chunk styles-987 failed.'),
    Object.assign(new Error('Something failed'), { name: 'ChunkLoadError' }),
    new Error('Unable to preload CSS for /assets/index-Ce0UKMmo.css'),
    'Failed to fetch dynamically imported module: /assets/StatsModal-123.js',
    { payload: new Error('Unable to preload CSS for /assets/index-abc.css') },
    new Error('Wrapper error', {
      cause: new TypeError('Failed to fetch dynamically imported module: /assets/a.js'),
    }),
  ];

  for (const sample of positiveCases) {
    assert.equal(isChunkLoadError(sample), true, `Expected chunk load error for: ${String(sample)}`);
  }
});

test('isChunkLoadError ignores unrelated runtime errors and empty inputs', () => {
  const negativeCases: unknown[] = [
    null,
    undefined,
    '',
    42,
    {},
    new Error('Cannot read properties of undefined (reading "id")'),
    new TypeError('Failed to fetch'),
    new RangeError('Maximum call stack size exceeded'),
    'WebSocket closed with code 1006',
  ];

  for (const sample of negativeCases) {
    assert.equal(isChunkLoadError(sample), false, `Expected non-chunk error for: ${String(sample)}`);
  }
});

test('shouldAutoReloadForChunkError suppresses auto-reload during an active voice call', () => {
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: null,
      nowMs: 1_000_000,
      isActiveCall: true,
    }),
    false
  );
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: 1_000_000 - 120_000,
      nowMs: 1_000_000,
      isActiveCall: true,
    }),
    false
  );
});

test('shouldAutoReloadForChunkError enforces cooldown to prevent infinite reload loops', () => {
  const nowMs = 1_000_000;

  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: null,
      nowMs,
      isActiveCall: false,
    }),
    true
  );

  // Immediately after a reload
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: nowMs,
      nowMs,
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      isActiveCall: false,
    }),
    false
  );

  // 1ms before cooldown expires
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: nowMs - (DEFAULT_CHUNK_RELOAD_COOLDOWN_MS - 1),
      nowMs,
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      isActiveCall: false,
    }),
    false
  );

  // Exactly when cooldown expires
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: nowMs - DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      nowMs,
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      isActiveCall: false,
    }),
    true
  );

  // Past cooldown
  assert.equal(
    shouldAutoReloadForChunkError({
      lastReloadAtMs: nowMs - 60_000,
      nowMs,
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      isActiveCall: false,
    }),
    true
  );
});

test('isStaticAssetRequestPath matches /assets/ paths and ignores SPA/API routes', () => {
  assert.equal(isStaticAssetRequestPath('/assets/MemoryDrawer-8gOzlmuk.js'), true);
  assert.equal(isStaticAssetRequestPath('/assets/index-Ce0UKMmo.css'), true);
  assert.equal(isStaticAssetRequestPath('/assets/index-Ce0UKMmo.css?v=1'), true);
  assert.equal(isStaticAssetRequestPath('/assets/fonts/inter.woff2'), true);
  assert.equal(isStaticAssetRequestPath('/assets/'), true);

  assert.equal(isStaticAssetRequestPath('/'), false);
  assert.equal(isStaticAssetRequestPath('/index.html'), false);
  assert.equal(isStaticAssetRequestPath('/manifest.webmanifest'), false);
  assert.equal(isStaticAssetRequestPath('/assets-overview'), false);
  assert.equal(isStaticAssetRequestPath('/api/assets/test'), false);
  assert.equal(isStaticAssetRequestPath('/icons/icon-192.png'), false);
  assert.equal(isStaticAssetRequestPath(''), false);
});

test('runtime active-call flag and tryAutoReloadForChunkError coordinate safely', () => {
  const storage = createMemoryStorage();
  let reloadCount = 0;
  const triggerReload = () => {
    reloadCount += 1;
  };

  setChunkRecoveryActiveCall(true);
  assert.equal(isChunkRecoveryActiveCall(), true);

  // Suppressed during active call — does not write reload timestamp or reload
  assert.equal(
    tryAutoReloadForChunkError({
      nowMs: 100_000,
      storage,
      reload: triggerReload,
    }),
    false
  );
  assert.equal(reloadCount, 0);
  assert.equal(storage.getItem(CHUNK_RELOAD_STORAGE_KEY), null);

  // Call ends -> idle reload succeeds once and records timestamp
  setChunkRecoveryActiveCall(false);
  assert.equal(isChunkRecoveryActiveCall(), false);
  assert.equal(
    tryAutoReloadForChunkError({
      nowMs: 100_000,
      storage,
      reload: triggerReload,
    }),
    true
  );
  assert.equal(reloadCount, 1);
  assert.equal(storage.getItem(CHUNK_RELOAD_STORAGE_KEY), '100000');

  // Second attempt inside 30s cooldown is suppressed
  assert.equal(
    tryAutoReloadForChunkError({
      nowMs: 115_000,
      storage,
      reload: triggerReload,
    }),
    false
  );
  assert.equal(reloadCount, 1);

  // Attempt after 30s cooldown is allowed again
  assert.equal(
    tryAutoReloadForChunkError({
      nowMs: 130_000,
      storage,
      reload: triggerReload,
    }),
    true
  );
  assert.equal(reloadCount, 2);
  assert.equal(storage.getItem(CHUNK_RELOAD_STORAGE_KEY), '130000');
});

test('tryAutoReloadForChunkError tolerates throwing sessionStorage gracefully', () => {
  setChunkRecoveryActiveCall(false);
  let reloaded = false;
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };

  const result = tryAutoReloadForChunkError({
    nowMs: 500_000,
    storage: throwingStorage,
    reload: () => {
      reloaded = true;
    },
  });

  assert.equal(result, true);
  assert.equal(reloaded, true);
});

test('formatSafeRenderErrorMessage redacts credentials and caps long text', () => {
  const leaky = new Error(
    'Failed request with key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234 and Bearer secret.jwt.token'
  );
  const sanitized = formatSafeRenderErrorMessage(leaky);
  assert.equal(sanitized.includes('AIzaSy'), false);
  assert.equal(sanitized.includes('secret.jwt.token'), false);
  assert.equal(sanitized.includes('[redacted'), true);

  assert.equal(
    formatSafeRenderErrorMessage(null),
    'An unexpected error interrupted this view. Reload Vesper to recover.'
  );
});
