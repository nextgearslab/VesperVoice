import { isValidVoiceName } from '../constants/personas.ts';
import type { GeminiLiveVoiceName } from '../constants/personas.ts';

export const VOICE_PREVIEW_MODEL = 'gemini-3.8-flash-lite-tts';
export const VOICE_PREVIEW_SAMPLE_TEXT =
  "Hey, what's up? This is how I'll sound when we're hanging out on a call.";

export interface VoicePreviewRequestPayload {
  model: string;
  voiceName: GeminiLiveVoiceName;
  contents: Array<{
    role: 'user';
    parts: Array<{ text: string }>;
  }>;
  config: {
    responseModalities: ['AUDIO'];
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: GeminiLiveVoiceName;
        };
      };
    };
  };
}

/**
 * Validates the requested voice against the 14 supported Gemini Live voices and
 * builds the official gemini-3.8-flash-lite-tts generateContent request payload.
 */
export function buildVoicePreviewRequest(
  rawVoiceName: unknown
): VoicePreviewRequestPayload | null {
  if (typeof rawVoiceName !== 'string') {
    return null;
  }
  const trimmed = rawVoiceName.trim();
  if (!isValidVoiceName(trimmed)) {
    return null;
  }

  return {
    model: VOICE_PREVIEW_MODEL,
    voiceName: trimmed,
    contents: [
      {
        role: 'user',
        parts: [{ text: VOICE_PREVIEW_SAMPLE_TEXT }],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: trimmed,
          },
        },
      },
    },
  };
}

interface CandidatePartLike {
  inlineData?: {
    data?: string;
    mimeType?: string;
  };
}

interface GenerateAudioResponseLike {
  candidates?: Array<{
    content?: {
      parts?: CandidatePartLike[];
    };
  }>;
}

/**
 * Extracts base64 audio bytes and MIME type from a Gemini TTS generateContent response.
 * Unary gemini-3.8-flash-lite-tts returns a complete audio/wav file by default.
 */
export function extractVoicePreviewAudio(
  response: GenerateAudioResponseLike | null | undefined
): { audioBase64: string; mimeType: string } | null {
  const parts = response?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return null;
  }
  for (const part of parts) {
    const data = part?.inlineData?.data;
    if (typeof data === 'string' && data.trim().length > 0) {
      return {
        audioBase64: data.trim(),
        mimeType:
          typeof part.inlineData?.mimeType === 'string' && part.inlineData.mimeType.trim().length > 0
            ? part.inlineData.mimeType.trim()
            : 'audio/wav',
      };
    }
  }
  return null;
}
