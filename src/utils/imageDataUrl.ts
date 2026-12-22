export const ALLOWED_MESSAGE_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export type AllowedMessageImageMimeType = (typeof ALLOWED_MESSAGE_IMAGE_MIME_TYPES)[number];

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_MESSAGE_IMAGE_MIME_TYPES);

export interface DecodedRasterImageDataUrl {
  mimeType: AllowedMessageImageMimeType;
  bytes: Uint8Array;
}

const DATA_URL_BASE64_REGEX = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

/**
 * Strictly parses a base64-encoded raster `data:image/...;base64,...` URL into raw bytes
 * and an allowlisted MIME type (explicitly excluding `image/svg+xml`).
 * Returns `null` for non-image, SVG, malformed, or empty payloads.
 */
export function decodeRasterImageDataUrl(raw: unknown): DecodedRasterImageDataUrl | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match = DATA_URL_BASE64_REGEX.exec(trimmed);
  if (!match) return null;

  let mime = match[1].toLowerCase();
  if (mime === 'image/jpg') {
    mime = 'image/jpeg';
  }
  if (!ALLOWED_MIME_SET.has(mime)) {
    return null;
  }

  const base64Body = match[2].replace(/\s+/g, '');
  if (!base64Body) return null;

  // Reject clearly invalid base64 character lengths
  if (base64Body.length % 4 === 1) {
    return null;
  }

  // Validate canonical base64 padding position
  const firstPad = base64Body.indexOf('=');
  if (firstPad !== -1 && firstPad < base64Body.length - 2) {
    return null;
  }

  try {
    let bytes: Uint8Array;
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(base64Body, 'base64');
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } else if (typeof atob === 'function') {
      const binary = atob(base64Body);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      return null;
    }

    if (bytes.byteLength === 0) return null;

    return {
      mimeType: mime as AllowedMessageImageMimeType,
      bytes,
    };
  } catch {
    return null;
  }
}

/**
 * Builds the authenticated, cacheable API URL for fetching a message's stored image
 * without bloating search JSON payloads with inline base64 data URLs.
 */
export function buildMessageImageApiUrl(
  messageId: string,
  personaId?: string | null
): string {
  const base = `/api/messages/${encodeURIComponent(messageId)}/image`;
  const cleanPersonaId = typeof personaId === 'string' ? personaId.trim() : '';
  if (cleanPersonaId) {
    return `${base}?personaId=${encodeURIComponent(cleanPersonaId)}`;
  }
  return base;
}
