/**
 * Pure, DOM-free security, rate-limiting, lock-enforcement, and payload-bounds helpers
 * shared across server routes, WebSocket upgrades, and client lock checks.
 */

export const MAX_IMPORT_PERSONAS = 200;
export const MAX_IMPORT_MESSAGES_PER_PERSONA = 50_000;
export const MAX_IMPORT_TOTAL_MESSAGES = 100_000;
export const MAX_IMPORT_SUMMARIES_PER_PERSONA = 500;
export const MAX_IMPORT_PINS_PER_PERSONA = 500;
export const MAX_MESSAGE_BATCH_COUNT = 500;

/**
 * Strips API keys, auth headers, and bearer tokens from upstream/SDK error messages
 * before sending them to HTTP JSON responses, WebSocket error frames, or logs.
 */
export function redactSensitiveErrorText(raw: unknown, maxChars = 240): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/([?&](?:key|api_key|apikey)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/(\bBearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{16,}\b/g, '[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const limit = Math.max(16, Math.floor(maxChars));
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, limit - 1).trimEnd()}…`;
}

export interface SlidingWindowRateLimiterOptions {
  windowMs: number;
  maxAttempts: number;
  maxKeys?: number;
}

export type RateLimitCheckResult =
  | { allowed: true }
  | { allowed: false; retryAfterSec: number };

/**
 * Bounded in-memory fixed/sliding-window rate limiter with automatic expiration pruning
 * so maps remain tiny over multi-week server uptime.
 */
export class SlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxAttempts: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.windowMs = Math.max(1_000, Math.floor(options.windowMs));
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts));
    this.maxKeys = Math.max(16, Math.floor(options.maxKeys ?? 2_000));
  }

  private pruneIfNeeded(nowMs: number): void {
    if (this.buckets.size < this.maxKeys) return;
    const cutoff = nowMs - this.windowMs;
    for (const [key, stamps] of this.buckets) {
      const recent = stamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, recent);
      }
    }
    while (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  private getRecent(key: string, nowMs: number): number[] {
    const existing = this.buckets.get(key);
    if (!existing || existing.length === 0) return [];
    const cutoff = nowMs - this.windowMs;
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.buckets.delete(key);
    } else if (recent.length !== existing.length) {
      this.buckets.set(key, recent);
    }
    return recent;
  }

  check(key: string, nowMs = Date.now()): RateLimitCheckResult {
    const cleanKey = key.trim();
    if (!cleanKey) return { allowed: true };
    const recent = this.getRecent(cleanKey, nowMs);
    if (recent.length >= this.maxAttempts) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterMs = Math.max(1_000, this.windowMs - (nowMs - oldest));
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }
    return { allowed: true };
  }

  record(key: string, nowMs = Date.now()): void {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    this.pruneIfNeeded(nowMs);
    const recent = this.getRecent(cleanKey, nowMs);
    recent.push(nowMs);
    this.buckets.set(cleanKey, recent);
  }

  checkAndRecord(key: string, nowMs = Date.now()): RateLimitCheckResult {
    const result = this.check(key, nowMs);
    if (!result.allowed) {
      return result;
    }
    this.record(key, nowMs);
    return { allowed: true };
  }

  reset(key: string): void {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    this.buckets.delete(cleanKey);
  }

  size(): number {
    return this.buckets.size;
  }
}

function firstHeaderValue(value: string | string[] | null | undefined): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return '';
}

function normalizeHostAuthority(rawHost: string, protocol: 'http:' | 'https:'): string {
  const lowered = rawHost.trim().toLowerCase();
  if (!lowered) return '';
  if (protocol === 'https:' && lowered.endsWith(':443')) {
    return lowered.slice(0, -4);
  }
  if (protocol === 'http:' && lowered.endsWith(':80')) {
    return lowered.slice(0, -3);
  }
  return lowered;
}

function extractHostnameOnly(authority: string): string {
  const lowered = authority.trim().toLowerCase();
  if (!lowered) return '';
  if (lowered.startsWith('[')) {
    const closeIdx = lowered.indexOf(']');
    return closeIdx !== -1 ? lowered.slice(0, closeIdx + 1) : lowered;
  }
  const colonIdx = lowered.lastIndexOf(':');
  return colonIdx !== -1 ? lowered.slice(0, colonIdx) : lowered;
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

export interface WsOriginCheckInput {
  originHeader?: string | string[] | null;
  hostHeader?: string | string[] | null;
  forwardedHostHeader?: string | string[] | null;
  isProduction?: boolean;
}

/**
 * Validates the HTTP `Origin` header on WebSocket upgrades (`/ws/live`, `/ws/duplex`)
 * as defense-in-depth against Cross-Site WebSocket Hijacking (CSWSH).
 * - Allows requests without an `Origin` header (non-browser clients).
 * - Compares `Origin` authority against both `Host` and the first comma-separated entry
 *   of `X-Forwarded-Host` (trimmed & lowercased) so Cloudflare Tunnel works cleanly.
 * - Allows `localhost`/`127.0.0.1` cross-port dev origins ONLY when `isProduction === false`.
 */
export function isAllowedWsOrigin(input: WsOriginCheckInput): boolean {
  const rawOrigin = firstHeaderValue(input.originHeader);
  if (!rawOrigin) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  const originAuthority = normalizeHostAuthority(parsedOrigin.host, parsedOrigin.protocol);
  if (!originAuthority) {
    return false;
  }

  const candidateHosts: string[] = [];
  const rawHost = firstHeaderValue(input.hostHeader);
  if (rawHost) {
    candidateHosts.push(rawHost.toLowerCase());
  }
  const rawForwarded = firstHeaderValue(input.forwardedHostHeader);
  if (rawForwarded) {
    const firstForwarded = rawForwarded.split(',')[0]?.trim().toLowerCase() ?? '';
    if (firstForwarded) {
      candidateHosts.push(firstForwarded);
    }
  }

  if (candidateHosts.length === 0) {
    return false;
  }

  for (const host of candidateHosts) {
    if (normalizeHostAuthority(host, parsedOrigin.protocol) === originAuthority) {
      return true;
    }
  }

  // Dev-only cross-port localhost/127.0.0.1 convenience (strictly disabled in production)
  if (!input.isProduction) {
    const originHostname = parsedOrigin.hostname.toLowerCase();
    if (
      isLoopbackHostname(originHostname) &&
      candidateHosts.some((host) => isLoopbackHostname(extractHostnameOnly(host)))
    ) {
      return true;
    }
  }

  return false;
}

export interface LockedPersonaIdentitySnapshot {
  name?: string | null;
  systemInstruction?: string | null;
  voiceName?: string | null;
  mode?: string | null;
  avatarColor?: string | null;
  avatarIcon?: string | null;
  avatarImageUrl?: string | null;
  vibePrompt?: string | null;
}

function normStr(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normNullableStr(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns `true` when an update modifies protected identity/prompt fields on an
 * `is_locked = true` persona (`name`, `systemInstruction`, `voiceName`, `mode`,
 * `vibePrompt`, `avatarColor`, `avatarIcon`, `avatarImageUrl`).
 *
 * Lock-safe organizational & runtime fields (`pinned`, `groupName`, `sidebarNote`,
 * `sortOrder`, `voiceFx`, `thinkingLevel`, `isLocked: true`) always return `false`.
 */
export function hasProtectedLockedPersonaFieldChange(
  existing: LockedPersonaIdentitySnapshot,
  next: LockedPersonaIdentitySnapshot
): boolean {
  if (normStr(existing.name) !== normStr(next.name)) return true;
  if ((existing.systemInstruction ?? '') !== (next.systemInstruction ?? '')) return true;
  if (normStr(existing.voiceName) !== normStr(next.voiceName)) return true;
  const existingMode = existing.mode === 'duplex' ? 'duplex' : 'live';
  const nextMode = next.mode === 'duplex' ? 'duplex' : 'live';
  if (existingMode !== nextMode) return true;
  if (normStr(existing.avatarColor).toLowerCase() !== normStr(next.avatarColor).toLowerCase()) {
    return true;
  }
  if (normNullableStr(existing.avatarIcon) !== normNullableStr(next.avatarIcon)) return true;
  if (normNullableStr(existing.avatarImageUrl) !== normNullableStr(next.avatarImageUrl)) return true;
  if (normNullableStr(existing.vibePrompt) !== normNullableStr(next.vibePrompt)) return true;
  return false;
}

export type ImportBoundsCheckResult =
  | { ok: true; personaCount: number; totalMessages: number }
  | { ok: false; error: string };

/**
 * Validates array/row bounds on `POST /api/import` BEFORE opening a PostgreSQL transaction,
 * protecting the connection pool (`max: 10`) against row-explosion payloads while keeping
 * large multi-persona personal backups comfortably supported.
 */
export function validateImportPayloadBounds(rawPersonas: unknown): ImportBoundsCheckResult {
  if (!Array.isArray(rawPersonas) || rawPersonas.length === 0) {
    return { ok: false, error: 'No personas provided to import.' };
  }
  if (rawPersonas.length > MAX_IMPORT_PERSONAS) {
    return {
      ok: false,
      error: `Import exceeds the maximum of ${MAX_IMPORT_PERSONAS} personas per file.`,
    };
  }

  let totalMessages = 0;
  for (let i = 0; i < rawPersonas.length; i += 1) {
    const item = rawPersonas[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;

    if (Array.isArray(rec.captions)) {
      if (rec.captions.length > MAX_IMPORT_MESSAGES_PER_PERSONA) {
        return {
          ok: false,
          error: `A single persona exceeds the maximum of ${MAX_IMPORT_MESSAGES_PER_PERSONA.toLocaleString()} messages per import.`,
        };
      }
      totalMessages += rec.captions.length;
      if (totalMessages > MAX_IMPORT_TOTAL_MESSAGES) {
        return {
          ok: false,
          error: `Import exceeds the maximum of ${MAX_IMPORT_TOTAL_MESSAGES.toLocaleString()} total messages per file.`,
        };
      }
    }

    const rawSummaries = Array.isArray(rec.callSummaries)
      ? rec.callSummaries
      : Array.isArray(rec.summaries)
        ? rec.summaries
        : null;
    if (rawSummaries && rawSummaries.length > MAX_IMPORT_SUMMARIES_PER_PERSONA) {
      return {
        ok: false,
        error: `A persona exceeds the maximum of ${MAX_IMPORT_SUMMARIES_PER_PERSONA} call recaps per import.`,
      };
    }

    if (Array.isArray(rec.pinnedMessages) && rec.pinnedMessages.length > MAX_IMPORT_PINS_PER_PERSONA) {
      return {
        ok: false,
        error: `A persona exceeds the maximum of ${MAX_IMPORT_PINS_PER_PERSONA} pinned messages per import.`,
      };
    }
  }

  return {
    ok: true,
    personaCount: rawPersonas.length,
    totalMessages,
  };
}
