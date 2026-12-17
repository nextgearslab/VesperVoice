import { base64ToBytes, OUTPUT_SAMPLE_RATE } from './audioCodec';

export interface CachedVoicePreview {
  voiceName: string;
  audioBase64: string;
  mimeType: string;
}

/**
 * Module-level in-memory cache of generated voice previews keyed by Gemini Live voice name.
 * Re-clicking Preview for the same voice plays instantly with zero extra API calls.
 */
const voicePreviewCache = new Map<string, CachedVoicePreview>();

export function getCachedVoicePreview(voiceName: string): CachedVoicePreview | null {
  return voicePreviewCache.get(voiceName) ?? null;
}

export function setCachedVoicePreview(entry: CachedVoicePreview): void {
  voicePreviewCache.set(entry.voiceName, entry);
}

export function clearVoicePreviewCache(): void {
  voicePreviewCache.clear();
}

/**
 * Detects whether a byte buffer already begins with a RIFF/WAVE header.
 */
export function hasWavRiffHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Wraps headerless 16-bit mono PCM (24kHz) into a standard 44-byte RIFF WAV container.
 * Used only as a defensive fallback if a TTS response ever returns raw PCM instead of WAV.
 */
export function wrapPcm16AsWav(
  pcmBytes: Uint8Array,
  sampleRate = OUTPUT_SAMPLE_RATE
): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBytes.byteLength;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  wav.set(pcmBytes, 44);

  return wav;
}

/**
 * Converts a base64 audio payload into a playable Blob ready for HTMLAudioElement.
 */
export function createPlayableAudioBlob(audioBase64: string, mimeType = 'audio/wav'): Blob {
  const bytes = base64ToBytes(audioBase64);
  const lowerMime = mimeType.toLowerCase();

  // Unary gemini-3.8-flash-lite-tts returns complete WAV; play directly without re-wrapping
  if (hasWavRiffHeader(bytes) || lowerMime.includes('mpeg') || lowerMime.includes('mp3') || lowerMime.includes('ogg')) {
    const cleanType = hasWavRiffHeader(bytes) ? 'audio/wav' : mimeType;
    return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: cleanType,
    });
  }

  // Defensive fallback if raw L16 PCM is returned
  const wavBytes = wrapPcm16AsWav(bytes, OUTPUT_SAMPLE_RATE);
  return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
}
