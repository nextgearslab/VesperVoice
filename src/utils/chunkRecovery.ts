export const CHUNK_RELOAD_STORAGE_KEY = 'vesper_chunk_reload_at';
export const DEFAULT_CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CHUNK_LOAD_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading (?:css )?chunk/i,
  /chunkloaderror/i,
  /unable to preload css/i,
];

let activeCallForChunkRecovery = false;

function collectErrorStrings(error: unknown, depth = 0, seen = new Set<unknown>()): string[] {
  if (error == null || depth > 3) {
    return [];
  }
  if (typeof error === 'string') {
    return [error];
  }
  if (typeof error !== 'object') {
    return [];
  }
  if (seen.has(error)) {
    return [];
  }
  seen.add(error);

  const out: string[] = [];
  const record = error as Record<string, unknown>;

  if (typeof record.name === 'string' && record.name.trim()) {
    out.push(record.name);
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    out.push(record.message);
  }
  if (typeof record.reason === 'string' && record.reason.trim()) {
    out.push(record.reason);
  } else if (record.reason && typeof record.reason === 'object') {
    out.push(...collectErrorStrings(record.reason, depth + 1, seen));
  }
  if (record.payload !== undefined) {
    out.push(...collectErrorStrings(record.payload, depth + 1, seen));
  }
  if (record.cause !== undefined) {
    out.push(...collectErrorStrings(record.cause, depth + 1, seen));
  }

  return out;
}

/**
 * Detects Vite / browser dynamic JS chunk import and CSS preload failures
 * typically caused by a redeploy replacing hashed `/assets/*` files while
 * an existing tab or PWA stays open.
 */
export function isChunkLoadError(error: unknown): boolean {
  const texts = collectErrorStrings(error);
  if (texts.length === 0) {
    return false;
  }
  return texts.some((text) => CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => pattern.test(text)));
}

export interface ShouldAutoReloadOptions {
  lastReloadAtMs: number | null;
  nowMs?: number;
  cooldownMs?: number;
  isActiveCall?: boolean;
}

/**
 * Decides whether a stale-chunk error should trigger an automatic page reload.
 * Always suppresses auto-reload during an active voice call or within the
 * anti-loop cooldown window.
 */
export function shouldAutoReloadForChunkError({
  lastReloadAtMs,
  nowMs = Date.now(),
  cooldownMs = DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
  isActiveCall = false,
}: ShouldAutoReloadOptions): boolean {
  if (isActiveCall) {
    return false;
  }
  if (typeof lastReloadAtMs === 'number' && Number.isFinite(lastReloadAtMs)) {
    const elapsedMs = nowMs - lastReloadAtMs;
    if (elapsedMs >= 0 && elapsedMs < cooldownMs) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true for Vite static asset paths (`/assets/...`) so Express never
 * serves `index.html` as a fallback for missing hashed JS/CSS chunks.
 */
export function isStaticAssetRequestPath(pathname: string): boolean {
  if (typeof pathname !== 'string' || pathname.length === 0) {
    return false;
  }
  const cleanPath = pathname.split(/[?#]/, 1)[0];
  return cleanPath.startsWith('/assets/');
}

export function setChunkRecoveryActiveCall(active: boolean): void {
  activeCallForChunkRecovery = Boolean(active);
}

export function isChunkRecoveryActiveCall(): boolean {
  return activeCallForChunkRecovery;
}

export interface TryAutoReloadOptions {
  nowMs?: number;
  cooldownMs?: number;
  isActiveCall?: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload?: () => void;
}

function getDefaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore storage access errors (private browsing / restricted iframes)
  }
  return null;
}

function readLastReloadTimestamp(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null
): number | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastReloadTimestamp(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  nowMs: number
): void {
  if (!storage) return;
  try {
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    // Ignore quota / security errors
  }
}

/**
 * Attempts a loop-protected, active-call-safe page reload for stale-chunk recovery.
 * Returns `true` if a reload was initiated, or `false` if suppressed.
 */
export function tryAutoReloadForChunkError(options: TryAutoReloadOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const cooldownMs = options.cooldownMs ?? DEFAULT_CHUNK_RELOAD_COOLDOWN_MS;
  const isActiveCall = options.isActiveCall ?? activeCallForChunkRecovery;
  const storage = options.storage !== undefined ? options.storage : getDefaultSessionStorage();

  const lastReloadAtMs = readLastReloadTimestamp(storage);
  if (
    !shouldAutoReloadForChunkError({
      lastReloadAtMs,
      nowMs,
      cooldownMs,
      isActiveCall,
    })
  ) {
    return false;
  }

  writeLastReloadTimestamp(storage, nowMs);

  if (options.reload) {
    options.reload();
    return true;
  }

  try {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
      return true;
    }
  } catch {
    // Ignore reload errors in non-browser environments
  }

  return false;
}

/**
 * Formats an unexpected render error into concise, safe UI copy without leaking
 * API keys, bearer tokens, or overly long stack dumps.
 */
export function formatSafeRenderErrorMessage(error: unknown, maxLength = 220): string {
  const fallback = 'An unexpected error interrupted this view. Reload Vesper to recover.';
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
          ? error.message
          : '';

  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (!singleLine) {
    return fallback;
  }

  const redacted = singleLine
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1[redacted]');

  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
