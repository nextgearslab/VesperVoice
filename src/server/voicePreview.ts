import type { GeminiLiveVoiceName } from '../constants/personas.ts';
import {
  validateVoicePreviewName,
  VOICE_PREVIEW_MODEL,
  VOICE_PREVIEW_SAMPLE_TEXT,
} from '../utils/voicePreviewCache.ts';

export { VOICE_PREVIEW_MODEL, VOICE_PREVIEW_SAMPLE_TEXT };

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
 * Validates the requested voice against all 30 supported Gemini Live voices and
 * builds the official gemini-3.8-flash-lite-tts generateContent request payload.
 */
export function buildVoicePreviewRequest(
  rawVoiceName: unknown
): VoicePreviewRequestPayload | null {
  const voiceName = validateVoicePreviewName(rawVoiceName);
  if (!voiceName) {
    return null;
  }

  return {
    model: VOICE_PREVIEW_MODEL,
    voiceName,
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
            voiceName,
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
