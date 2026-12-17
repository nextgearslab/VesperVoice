/**
 * Persona avatar icon catalog, strict validation/sanitization helpers (DB- & DOM-free),
 * and client-side HTML5 Canvas 256x256 center-crop & compression to <= 60KB data URLs.
 */

export const MAX_AVATAR_IMAGE_BYTES = 60 * 1024; // 60 KB decoded budget
export const AVATAR_IMAGE_DIMENSION = 256;

export const PERSONA_AVATAR_ICONS = [
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'flame', label: 'Flame' },
  { id: 'headphones', label: 'Headphones' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'gamepad-2', label: 'Gamepad' },
  { id: 'coffee', label: 'Coffee' },
  { id: 'moon', label: 'Moon' },
  { id: 'zap', label: 'Zap' },
  { id: 'brain', label: 'Brain' },
  { id: 'ghost', label: 'Ghost' },
  { id: 'music', label: 'Music' },
  { id: 'shield', label: 'Shield' },
  { id: 'crown', label: 'Crown' },
  { id: 'compass', label: 'Compass' },
  { id: 'heart', label: 'Heart' },
  { id: 'bot', label: 'Bot' },
  { id: 'cat', label: 'Cat' },
  { id: 'rocket', label: 'Rocket' },
] as const;

export type PersonaAvatarIconId = (typeof PERSONA_AVATAR_ICONS)[number]['id'];

const AVATAR_ICON_ID_SET = new Set<string>(PERSONA_AVATAR_ICONS.map((item) => item.id));

const ALLOWED_IMAGE_DATA_URL_PREFIXES = [
  'data:image/jpeg;base64,',
  'data:image/webp;base64,',
  'data:image/png;base64,',
] as const;

export function isValidAvatarIcon(value: unknown): value is PersonaAvatarIconId {
  return typeof value === 'string' && AVATAR_ICON_ID_SET.has(value);
}

export function sanitizeAvatarIcon(value: unknown): PersonaAvatarIconId | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isValidAvatarIcon(trimmed) ? trimmed : null;
}

export function estimateDataUrlDecodedBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!b64) return 0;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

/**
 * Validates and sanitizes an uploaded persona avatar data URL.
 * Strictly allows only JPEG, WebP, or PNG base64 data URLs <= 60KB decoded
 * (explicitly rejecting SVG, external URLs, and oversized payloads).
 */
export function sanitizeAvatarImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const matchedPrefix = ALLOWED_IMAGE_DATA_URL_PREFIXES.find((prefix) =>
    trimmed.startsWith(prefix)
  );
  if (!matchedPrefix) {
    return null;
  }

  const base64Body = trimmed.slice(matchedPrefix.length);
  if (base64Body.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Body)) {
    return null;
  }

  const decodedBytes = estimateDataUrlDecodedBytes(trimmed);
  if (decodedBytes <= 0 || decodedBytes > MAX_AVATAR_IMAGE_BYTES) {
    return null;
  }

  return trimmed;
}

function loadImageElementFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode selected image. Please choose a valid PNG, JPEG, or WebP file.'));
    };
    img.src = objectUrl;
  });
}

function renderCenterCroppedSquare(img: HTMLImageElement, targetSize: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas 2D context is unavailable.');
  }

  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (naturalW <= 0 || naturalH <= 0) {
    throw new Error('Selected image has invalid dimensions.');
  }

  const cropSide = Math.min(naturalW, naturalH);
  const sx = Math.floor((naturalW - cropSide) / 2);
  const sy = Math.floor((naturalH - cropSide) / 2);

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Neutral dark fill behind transparent PNGs so JPEG fallback looks crisp
  ctx.fillStyle = '#1A1B1E';
  ctx.fillRect(0, 0, targetSize, targetSize);
  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, targetSize, targetSize);
  return canvas;
}

/**
 * Client-side HTML5 Canvas center-crop & resize to 256x256 WebP/JPEG <= 60KB data URL
 * so persona avatars sync cleanly in Postgres and render sharply across all UI surfaces.
 */
export async function resizeAvatarImageFile(file: File): Promise<string> {
  if (typeof document === 'undefined') {
    throw new Error('Image resizing is only available in the browser.');
  }
  if (!file.type || !file.type.startsWith('image/')) {
    throw new Error('Please choose a PNG, JPEG, or WebP image file.');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image file is too large (max 15 MB).');
  }

  const img = await loadImageElementFromFile(file);
  const qualitySteps = [0.85, 0.74, 0.62, 0.5, 0.38, 0.28];
  const dimensionSteps = [AVATAR_IMAGE_DIMENSION, 192];

  for (const dim of dimensionSteps) {
    const canvas = renderCenterCroppedSquare(img, dim);

    // Try WebP first if browser supports WebP encoding, then JPEG
    for (const mime of ['image/webp', 'image/jpeg'] as const) {
      for (const quality of qualitySteps) {
        const candidate = canvas.toDataURL(mime, quality);
        if (!candidate.startsWith(`data:${mime};base64,`)) {
          // Browser doesn't support encoding this MIME type (e.g. WebP in older Safari)
          break;
        }
        const sanitized = sanitizeAvatarImageUrl(candidate);
        if (sanitized) {
          return sanitized;
        }
      }
    }
  }

  throw new Error('Could not compress image under 60 KB. Try a simpler image.');
}
