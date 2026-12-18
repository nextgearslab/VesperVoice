import dns from 'node:dns';
import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import zlib from 'node:zlib';
import {
  extractPlainTextPreview,
  extractReadablePagePreview,
  isBlockedIpAddress,
  isYoutubeUrl,
  normalizeYoutubeWatchUrl,
  validateExternalUrlCandidate,
} from '../utils/linkPreview.ts';
import type { LinkPreviewData } from '../utils/linkPreview.ts';

const REQUEST_TIMEOUT_MS = 6_000;
const MAX_REDIRECTS = 3;
const MAX_WIRE_BYTES = 512 * 1024; // 512 KB streaming byte cap
const MAX_DECOMPRESSED_BYTES = 1024 * 1024; // 1 MB decompressed cap (prevents gzip bombs)
const CACHE_MAX_ENTRIES = 100;
const CACHE_TTL_MS = 20 * 60 * 1000; // 20 minutes
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;

const ALLOWED_CONTENT_TYPES = new Set([
  'text/html',
  'text/plain',
  'application/xhtml+xml',
  'application/json',
]);

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const USER_AGENT =
  'Mozilla/5.0 (compatible; VesperVoiceLinkReader/1.0; +https://vesper.nextgearslab.com)';

export type LinkPreviewFetchResult =
  | {
      ok: true;
      status: 200;
      preview: LinkPreviewData;
      cached: boolean;
    }
  | {
      ok: false;
      status: 400 | 422 | 429 | 502 | 504;
      error: string;
    };

interface CacheEntry {
  preview: LinkPreviewData;
  expiresAt: number;
}

interface RawPinnedFetchSuccess {
  ok: true;
  finalUrl: string;
  contentType: string;
  bodyText: string;
  truncated: boolean;
}

interface RawPinnedFetchFailure {
  ok: false;
  status: 400 | 422 | 502 | 504;
  error: string;
  upstreamStatusCode?: number;
}

type RawPinnedFetchResult = RawPinnedFetchSuccess | RawPinnedFetchFailure;

const previewCache = new Map<string, CacheEntry>();
const rateLimitTimestampsByKey = new Map<string, number[]>();

function checkUserRateLimit(key: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;

  if (rateLimitTimestampsByKey.size > 500) {
    for (const [entryKey, stamps] of rateLimitTimestampsByKey) {
      const recent = stamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        rateLimitTimestampsByKey.delete(entryKey);
      } else {
        rateLimitTimestampsByKey.set(entryKey, recent);
      }
    }
  }

  const existing = (rateLimitTimestampsByKey.get(key) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateLimitTimestampsByKey.set(key, existing);
    return false;
  }
  existing.push(now);
  rateLimitTimestampsByKey.set(key, existing);
  return true;
}

function getCachedPreview(cacheKey: string): LinkPreviewData | null {
  const entry = previewCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    previewCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU recency
  previewCache.delete(cacheKey);
  previewCache.set(cacheKey, entry);
  return entry.preview;
}

function setCachedPreview(cacheKey: string, preview: LinkPreviewData): void {
  if (previewCache.has(cacheKey)) {
    previewCache.delete(cacheKey);
  }
  while (previewCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey === undefined) break;
    previewCache.delete(oldestKey);
  }
  previewCache.set(cacheKey, {
    preview,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
}

function parseContentTypeMedia(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return '';
  return raw.split(';')[0].trim().toLowerCase();
}

/**
 * Resolves all DNS records for `hostname` and rejects if ANY returned IP fails SSRF checks.
 * Returns the pinned IP + address family to bind directly onto the socket.
 */
async function resolveAndValidateHostIp(
  hostname: string,
  isIpLiteral: boolean
): Promise<{ ok: true; address: string; family: 4 | 6 } | { ok: false; status: 400 | 502; error: string }> {
  if (isIpLiteral) {
    if (isBlockedIpAddress(hostname)) {
      return { ok: false, status: 400, error: 'Blocked private, loopback, or reserved IP address.' };
    }
    return {
      ok: true,
      address: hostname,
      family: hostname.includes(':') ? 6 : 4,
    };
  }

  let records: LookupAddress[];
  try {
    records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  } catch {
    return { ok: false, status: 502, error: 'Could not resolve destination host.' };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, status: 502, error: 'Destination host returned no DNS records.' };
  }

  // Strict: reject if ANY resolved record points to a private/loopback/reserved IP
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      return {
        ok: false,
        status: 400,
        error: 'Blocked destination resolving to a private or reserved IP address.',
      };
    }
  }

  // Prefer IPv4 when both A and AAAA exist for maximum Docker container reachability
  const preferred = records.find((r) => r.family === 4) ?? records[0];
  return {
    ok: true,
    address: preferred.address,
    family: preferred.family === 6 ? 6 : 4,
  };
}

/**
 * Creates a custom `lookup` function pinned to a single pre-validated IP address.
 * Handles both `options.all === true` (required by Node 22 `autoSelectFamily`)
 * and single-address callback forms so DNS rebinding is impossible.
 */
function createPinnedLookup(pinnedIp: string, pinnedFamily: 4 | 6): LookupFunction {
  return ((
    _hostname: string,
    optionsOrCb: unknown,
    maybeCb?: unknown
  ) => {
    const callback =
      typeof optionsOrCb === 'function'
        ? (optionsOrCb as (...args: unknown[]) => void)
        : (maybeCb as (...args: unknown[]) => void);
    const options =
      typeof optionsOrCb === 'object' && optionsOrCb !== null
        ? (optionsOrCb as { all?: boolean })
        : undefined;

    process.nextTick(() => {
      if (options?.all) {
        callback(null, [{ address: pinnedIp, family: pinnedFamily }]);
      } else {
        callback(null, pinnedIp, pinnedFamily);
      }
    });
  }) as LookupFunction;
}

function executeSinglePinnedRequest(
  targetUrl: URL,
  pinnedIp: string,
  pinnedFamily: 4 | 6,
  remainingTimeoutMs: number,
  acceptHeader: string
): Promise<
  | { kind: 'redirect'; location: string }
  | { kind: 'response'; contentType: string; bodyText: string; truncated: boolean }
  | { kind: 'error'; status: 422 | 502 | 504; error: string; upstreamStatusCode?: number }
> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (
      result:
        | { kind: 'redirect'; location: string }
        | { kind: 'response'; contentType: string; bodyText: string; truncated: boolean }
        | { kind: 'error'; status: 422 | 502 | 504; error: string; upstreamStatusCode?: number }
    ) => {
      if (settled) return;
      settled = true;
      if (hardTimer) {
        clearTimeout(hardTimer);
      }
      resolve(result);
    };

    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const pinnedLookup = createPinnedLookup(pinnedIp, pinnedFamily);
    const port = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80;

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname.replace(/^\[|\]$/g, ''),
        port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'GET',
        lookup: pinnedLookup,
        ...(isHttps ? { servername: targetUrl.hostname.replace(/^\[|\]$/g, '') } : {}),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: acceptHeader,
          'Accept-Encoding': 'gzip, deflate, br',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;

        if (REDIRECT_STATUS_CODES.has(statusCode)) {
          const locationHeader = res.headers.location;
          const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
          res.resume();
          req.destroy();
          if (!location || !location.trim()) {
            finish({
              kind: 'error',
              status: 502,
              error: 'Upstream redirect missing Location header.',
              upstreamStatusCode: statusCode,
            });
            return;
          }
          finish({ kind: 'redirect', location: location.trim() });
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          req.destroy();
          finish({
            kind: 'error',
            status: 502,
            error: `Page returned HTTP ${statusCode}.`,
            upstreamStatusCode: statusCode,
          });
          return;
        }

        const contentType = parseContentTypeMedia(res.headers['content-type']);
        if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
          res.resume();
          req.destroy();
          finish({
            kind: 'error',
            status: 422,
            error: `Unsupported content type (${contentType || 'unknown'}).`,
          });
          return;
        }

        const encodingHeader = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
        let decoder: NodeJS.ReadWriteStream | null = null;
        if (encodingHeader === 'gzip' || encodingHeader === 'x-gzip') {
          decoder = zlib.createGunzip();
        } else if (encodingHeader === 'deflate') {
          decoder = zlib.createInflate();
        } else if (encodingHeader === 'br') {
          decoder = zlib.createBrotliDecompress();
        }

        const chunks: Buffer[] = [];
        let wireBytes = 0;
        let decodedBytes = 0;
        let truncated = false;
        let abortedForCap = false;

        const finalizeBody = () => {
          const combined = Buffer.concat(chunks);
          finish({
            kind: 'response',
            contentType,
            bodyText: combined.toString('utf8'),
            truncated,
          });
        };

        const abortAtByteCap = () => {
          if (abortedForCap) return;
          abortedForCap = true;
          truncated = true;
          try {
            req.destroy();
          } catch {
            // Ignore teardown errors
          }
          try {
            res.destroy();
          } catch {
            // Ignore teardown errors
          }
          if (decoder && 'destroy' in decoder && typeof decoder.destroy === 'function') {
            try {
              decoder.destroy();
            } catch {
              // Ignore teardown errors
            }
          }
          finalizeBody();
        };

        if (decoder) {
          res.on('data', (rawChunk: Buffer) => {
            if (settled || abortedForCap) return;
            wireBytes += rawChunk.length;
            if (wireBytes > MAX_WIRE_BYTES) {
              const allowedWire = MAX_WIRE_BYTES - (wireBytes - rawChunk.length);
              if (allowedWire > 0) {
                try {
                  decoder?.write(rawChunk.subarray(0, allowedWire));
                } catch {
                  // Ignore write errors at cap
                }
              }
              abortAtByteCap();
              return;
            }
            decoder?.write(rawChunk);
          });

          res.on('end', () => {
            if (!settled && !abortedForCap) {
              try {
                decoder?.end();
              } catch {
                finalizeBody();
              }
            }
          });

          res.on('error', () => {
            if (!settled && !abortedForCap) {
              finish({ kind: 'error', status: 502, error: 'Network stream interrupted.' });
            }
          });

          decoder.on('data', (outChunk: Buffer) => {
            if (settled || abortedForCap) return;
            const remaining = MAX_DECOMPRESSED_BYTES - decodedBytes;
            if (outChunk.length >= remaining) {
              if (remaining > 0) {
                chunks.push(outChunk.subarray(0, remaining));
                decodedBytes += remaining;
              }
              abortAtByteCap();
              return;
            }
            chunks.push(outChunk);
            decodedBytes += outChunk.length;
          });

          decoder.on('end', () => {
            if (!settled && !abortedForCap) {
              finalizeBody();
            }
          });

          decoder.on('error', () => {
            if (abortedForCap) {
              finalizeBody();
            } else if (!settled) {
              finish({ kind: 'error', status: 502, error: 'Failed to decode compressed response.' });
            }
          });
        } else {
          res.on('data', (rawChunk: Buffer) => {
            if (settled || abortedForCap) return;
            const remaining = MAX_WIRE_BYTES - wireBytes;
            if (rawChunk.length >= remaining) {
              if (remaining > 0) {
                chunks.push(rawChunk.subarray(0, remaining));
                wireBytes += remaining;
              }
              abortAtByteCap();
              return;
            }
            chunks.push(rawChunk);
            wireBytes += rawChunk.length;
          });

          res.on('end', () => {
            if (!settled && !abortedForCap) {
              finalizeBody();
            }
          });

          res.on('error', () => {
            if (!settled && !abortedForCap) {
              finish({ kind: 'error', status: 502, error: 'Network stream interrupted.' });
            }
          });
        }
      }
    );

    const hardTimer = setTimeout(() => {
      try {
        req.destroy();
      } catch {
        // Ignore teardown error
      }
      finish({ kind: 'error', status: 504, error: 'Link fetch timed out after 6 seconds.' });
    }, Math.max(250, remainingTimeoutMs));

    req.on('error', () => {
      finish({ kind: 'error', status: 502, error: 'Could not reach destination server.' });
    });

    req.end();
  });
}

/**
 * Fetches a URL with strict SSRF validation + DNS IP pinning on EVERY redirect hop (max 3 redirects),
 * a shared 6-second wall-clock deadline, and a 512 KB streaming wire byte cap.
 */
async function fetchPinnedWithRedirects(
  initialUrl: string,
  deadlineMs: number,
  acceptHeader: string
): Promise<RawPinnedFetchResult> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 100) {
      return { ok: false, status: 504, error: 'Link fetch timed out after 6 seconds.' };
    }

    const validated = validateExternalUrlCandidate(currentUrl);
    if (!validated.ok) {
      return { ok: false, status: 400, error: validated.error };
    }

    const resolved = await resolveAndValidateHostIp(validated.hostname, validated.isIpLiteral);
    if (!resolved.ok) {
      return { ok: false, status: resolved.status, error: resolved.error };
    }

    const stepResult = await executeSinglePinnedRequest(
      validated.url,
      resolved.address,
      resolved.family,
      remainingMs,
      acceptHeader
    );

    if (stepResult.kind === 'redirect') {
      if (hop >= MAX_REDIRECTS) {
        return { ok: false, status: 502, error: 'Too many redirects (max 3).' };
      }
      try {
        currentUrl = new URL(stepResult.location, validated.url).toString();
      } catch {
        return { ok: false, status: 502, error: 'Upstream returned an invalid redirect URL.' };
      }
      continue;
    }

    if (stepResult.kind === 'error') {
      return {
        ok: false,
        status: stepResult.status,
        error: stepResult.error,
        upstreamStatusCode: stepResult.upstreamStatusCode,
      };
    }

    return {
      ok: true,
      finalUrl: validated.normalizedUrl,
      contentType: stepResult.contentType,
      bodyText: stepResult.bodyText,
      truncated: stepResult.truncated,
    };
  }

  return { ok: false, status: 502, error: 'Too many redirects (max 3).' };
}

async function fetchYoutubeOembedPreview(
  originalUrl: string,
  canonicalWatchUrl: string,
  deadlineMs: number
): Promise<LinkPreviewFetchResult | null> {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatchUrl)}&format=json`;
  const fetched = await fetchPinnedWithRedirects(oembedUrl, deadlineMs, 'application/json');
  if (!fetched.ok) {
    return null;
  }

  if (fetched.truncated || !fetched.contentType.includes('json')) {
    return null;
  }

  try {
    const parsed = JSON.parse(fetched.bodyText) as {
      title?: unknown;
      author_name?: unknown;
      provider_name?: unknown;
    };
    const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
    const author = typeof parsed.author_name === 'string' ? parsed.author_name.trim() : '';
    if (!title) return null;

    const siteName = author ? `YouTube · ${author}` : 'YouTube';
    const description = author ? `YouTube video by ${author}` : 'YouTube video';
    const excerpt = author
      ? `YouTube video titled "${title}" on channel ${author}.`
      : `YouTube video titled "${title}".`;

    return {
      ok: true,
      status: 200,
      cached: false,
      preview: {
        url: originalUrl,
        finalUrl: canonicalWatchUrl,
        domain: 'youtube.com',
        siteName,
        title,
        description,
        excerpt,
        kind: 'youtube',
        fetchedAt: new Date().toISOString(),
      },
    };
  } catch {
    return null;
  }
}

/**
 * SSRF-safe server-side Link Reader with per-user rate limiting, bounded LRU/TTL cache,
 * YouTube oEmbed fast path, DNS IP pinning on every hop, 6s timeout, and 512 KB byte cap.
 */
export async function fetchSafeLinkPreview(
  rawUrl: string,
  options: { rateLimitKey?: string } = {}
): Promise<LinkPreviewFetchResult> {
  const validated = validateExternalUrlCandidate(rawUrl);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  const rateKey = options.rateLimitKey?.trim() || 'global';
  if (!checkUserRateLimit(rateKey)) {
    return {
      ok: false,
      status: 429,
      error: 'Too many link preview requests. Wait a moment and try again.',
    };
  }

  const canonicalYoutube = normalizeYoutubeWatchUrl(validated.normalizedUrl);
  const cacheKey = canonicalYoutube ?? validated.normalizedUrl;

  const cached = getCachedPreview(cacheKey);
  if (cached) {
    return {
      ok: true,
      status: 200,
      cached: true,
      preview: {
        ...cached,
        url: validated.normalizedUrl,
      },
    };
  }

  const deadlineMs = Date.now() + REQUEST_TIMEOUT_MS;

  // YouTube fast path via official oEmbed (still routed through the exact same SSRF-safe fetcher)
  if (canonicalYoutube && isYoutubeUrl(validated.normalizedUrl)) {
    const ytResult = await fetchYoutubeOembedPreview(
      validated.normalizedUrl,
      canonicalYoutube,
      deadlineMs
    );
    if (ytResult && ytResult.ok) {
      setCachedPreview(cacheKey, ytResult.preview);
      return ytResult;
    }
  }

  const fetched = await fetchPinnedWithRedirects(
    validated.normalizedUrl,
    deadlineMs,
    'text/html,application/xhtml+xml,text/plain;q=0.8,application/json;q=0.5'
  );
  if (!fetched.ok) {
    return { ok: false, status: fetched.status, error: fetched.error };
  }

  let preview: LinkPreviewData;
  if (fetched.contentType === 'text/html' || fetched.contentType === 'application/xhtml+xml') {
    preview = extractReadablePagePreview(fetched.bodyText, fetched.finalUrl, {
      originalUrl: validated.normalizedUrl,
      kind: canonicalYoutube ? 'youtube' : 'webpage',
    });
  } else if (fetched.contentType === 'application/json') {
    if (fetched.truncated) {
      return { ok: false, status: 422, error: 'JSON response exceeded the 512 KB size limit.' };
    }
    preview = extractPlainTextPreview(fetched.bodyText, fetched.finalUrl, {
      originalUrl: validated.normalizedUrl,
      contentType: fetched.contentType,
    });
  } else {
    preview = extractPlainTextPreview(fetched.bodyText, fetched.finalUrl, {
      originalUrl: validated.normalizedUrl,
      contentType: fetched.contentType,
    });
  }

  if (!preview.title && !preview.excerpt) {
    return { ok: false, status: 422, error: 'Could not extract readable content from this page.' };
  }

  setCachedPreview(cacheKey, preview);
  return {
    ok: true,
    status: 200,
    cached: false,
    preview,
  };
}
