/**
 * Pure, DOM-free shared helpers for MediaRecorder -> Gemini Audio Transcription
 * (`POST /api/transcribe-audio`) used by both `server.ts` and `PersonaModal.tsx`.
 */

/**
 * Ordered fast, high-RPD Gemini Flash-Lite / Flash fallback ladder (all verified
 * in `TEXT_MODEL_REFERENCE_RATES` inside `src/utils/costEstimator.ts`).
 */
export const AUDIO_TRANSCRIBE_MODEL_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
] as const;

export const AUDIO_TRANSCRIBE_ATTEMPT_TIMEOUT_MS = 20_000;
export const AUDIO_TRANSCRIBE_MAX_DURATION_MS = 90_000;
export const AUDIO_TRANSCRIBE_MIN_DURATION_MS = 400;
export const AUDIO_TRANSCRIBE_BITRATE_BPS = 64_000;

/**
 * Max accepted base64 string length (~2.25 MB raw audio).
 * At 64 kbps Opus, 90 seconds of speech is ~720 KB raw (~960 KB base64),
 * leaving ample headroom for container overhead and higher browser bitrates.
 */
export const AUDIO_TRANSCRIBE_MAX_BASE64_CHARS = 3_000_000;

export const AUDIO_TRANSCRIBE_ALLOWED_MIME_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
] as const;

export type TranscribeAudioMimeType = (typeof AUDIO_TRANSCRIBE_ALLOWED_MIME_TYPES)[number];

export const AUDIO_TRANSCRIBE_PROMPT =
  'Transcribe the spoken words in this audio verbatim with natural punctuation and capitalization. Output ONLY the transcribed text with no commentary, labels, or surrounding quotes. If the audio is silent, noise-only, or unintelligible, return an empty string.';

const ALLOWED_MIME_SET = new Set<string>(AUDIO_TRANSCRIBE_ALLOWED_MIME_TYPES);
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const SILENCE_SENTINELS = new Set([
  '""',
  "''",
  'silence',
  '(silence)',
  '[silence]',
  'no speech',
  '(no speech)',
  '[no speech]',
  'no speech detected',
  '(no speech detected)',
  '[no speech detected]',
  'inaudible',
  '(inaudible)',
  '[inaudible]',
  'empty',
  '(empty)',
  '[empty]',
]);

/**
 * Normalizes a recorder/upload audio MIME type by lowercasing and stripping
 * codec parameters (e.g. `audio/webm;codecs=opus` -> `audio/webm`), returning
 * `null` if it is not in the strict audio allowlist.
 */
export function normalizeTranscribeAudioMimeType(
  rawMimeType: unknown
): TranscribeAudioMimeType | null {
  if (typeof rawMimeType !== 'string') return null;
  const base = rawMimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!base || !ALLOWED_MIME_SET.has(base)) {
    return null;
  }
  return base as TranscribeAudioMimeType;
}

/**
 * Estimates decoded byte length from a validated base64 string.
 */
function estimateDecodedBase64Bytes(base64: string): number {
  const len = base64.length;
  if (len === 0) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

/**
 * Strips whitespace from a raw base64 audio string and enforces size/format bounds.
 * Rejects data URL prefixes so the API strictly receives raw base64 bytes.
 */
export function stripBase64WhitespaceAndValidate(
  rawBase64: unknown,
  maxChars: number = AUDIO_TRANSCRIBE_MAX_BASE64_CHARS
): { ok: true; base64: string; approxBytes: number } | { ok: false; error: string } {
  if (typeof rawBase64 !== 'string') {
    return { ok: false, error: 'Missing audio data.' };
  }
  if (rawBase64.length > maxChars + 64_000) {
    return {
      ok: false,
      error: 'Audio recording is too large. Keep recordings under 90 seconds.',
    };
  }
  const compact = rawBase64.replace(/\s+/g, '');
  if (!compact) {
    return { ok: false, error: 'Audio recording is empty.' };
  }
  if (compact.startsWith('data:')) {
    return { ok: false, error: 'Invalid audio encoding format.' };
  }
  if (compact.length > maxChars) {
    return {
      ok: false,
      error: 'Audio recording is too large. Keep recordings under 90 seconds.',
    };
  }
  if (!BASE64_PATTERN.test(compact)) {
    return { ok: false, error: 'Invalid base64 audio payload.' };
  }
  const approxBytes = estimateDecodedBase64Bytes(compact);
  if (approxBytes <= 0) {
    return { ok: false, error: 'Audio recording is empty.' };
  }
  return { ok: true, base64: compact, approxBytes };
}

/**
 * Validates the JSON request body for `POST /api/transcribe-audio`.
 */
export function validateTranscribeAudioPayload(
  body: unknown
):
  | { ok: true; audioBase64: string; mimeType: TranscribeAudioMimeType }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Invalid transcription request body.' };
  }
  const record = body as Record<string, unknown>;
  const mimeType = normalizeTranscribeAudioMimeType(record.mimeType);
  if (!mimeType) {
    return {
      ok: false,
      error: 'Unsupported audio format. Please record using WebM, OGG, MP4, MP3, or WAV.',
    };
  }
  const audio = stripBase64WhitespaceAndValidate(record.audioBase64);
  if (!audio.ok) {
    return audio;
  }
  return {
    ok: true,
    audioBase64: audio.base64,
    mimeType,
  };
}

/**
 * Returns true when an accidental tap or empty capture should be discarded
 * locally without wasting a Gemini API request.
 */
export function shouldDiscardShortDictation(durationMs: number, blobSize: number): boolean {
  if (!Number.isFinite(blobSize) || blobSize <= 0) return true;
  if (!Number.isFinite(durationMs) || durationMs < AUDIO_TRANSCRIBE_MIN_DURATION_MS) {
    return true;
  }
  return false;
}

/**
 * Formats dictation elapsed milliseconds as `0:00` through `1:30`, clamped cleanly.
 */
export function formatDictationElapsed(
  elapsedMs: number,
  maxMs: number = AUDIO_TRANSCRIBE_MAX_DURATION_MS
): string {
  const safeMax =
    Number.isFinite(maxMs) && maxMs > 0 ? maxMs : AUDIO_TRANSCRIBE_MAX_DURATION_MS;
  const clamped = Number.isFinite(elapsedMs)
    ? Math.max(0, Math.min(safeMax, elapsedMs))
    : 0;
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Cleans verbatim transcription output from Gemini, stripping accidental
 * wrapping quotes/code fences and converting silence sentinels into `""`.
 */
export function cleanTranscribedText(rawText: unknown): string {
  if (typeof rawText !== 'string') return '';
  let text = rawText.trim();
  if (!text) return '';

  // Strip wrapping markdown code fence if model emits one
  const fenceMatch = text.match(/^```(?:[a-z0-9_-]+)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }

  // Strip single pair of wrapping straight or curly quotes
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")) ||
      (text.startsWith('“') && text.endsWith('”')))
  ) {
    text = text.slice(1, -1).trim();
  }

  // Collapse stray line breaks / repeated spaces into clean single-line prose
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  if (SILENCE_SENTINELS.has(text.toLowerCase())) {
    return '';
  }

  return text;
}

/**
 * Strips a `data:<mime>;base64,` prefix produced by `FileReader.readAsDataURL()`.
 */
export function extractBase64FromDataUrl(dataUrl: string): string {
  if (typeof dataUrl !== 'string') return '';
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.trim();
  return dataUrl.slice(commaIdx + 1).trim();
}

/**
 * Detects browser `OverconstrainedError` (including `{ cause }` wrappers) so
 * off-call/fallback `getUserMedia` can retry once with `{ audio: true }`.
 */
export function isOverconstrainedMicError(err: unknown): boolean {
  const candidates: unknown[] = [err];
  if (err && typeof err === 'object' && 'cause' in err) {
    candidates.push((err as { cause?: unknown }).cause);
  }
  for (const candidate of candidates) {
    if (
      candidate &&
      typeof candidate === 'object' &&
      'name' in candidate &&
      (candidate as { name?: unknown }).name === 'OverconstrainedError'
    ) {
      return true;
    }
  }
  return false;
}
