import { GEMINI_LIVE_VOICES } from '../constants/personas.ts';
import type {
  GeminiLiveVoiceName,
  GeminiLiveVoiceOption,
  VoiceGender,
  VoiceGenderFilter,
} from '../constants/personas.ts';

export type { VoiceGender, VoiceGenderFilter };

export interface VoiceCatalogCounts {
  all: number;
  female: number;
  male: number;
}

export interface VoiceFilterPosition {
  /** 0-based index within the filtered voice list, or -1 if the current voice is outside the filter. */
  index: number;
  total: number;
  inFilter: boolean;
}

export interface StepVoiceResult {
  voice: GeminiLiveVoiceOption;
  /** 0-based index of the stepped voice inside the active filter list. */
  index: number;
  total: number;
}

export function getVoiceById(
  voiceId: string,
  voices: readonly GeminiLiveVoiceOption[] = GEMINI_LIVE_VOICES
): GeminiLiveVoiceOption | undefined {
  return voices.find((voice) => voice.id === voiceId);
}

export function getVoiceCatalogCounts(
  voices: readonly GeminiLiveVoiceOption[] = GEMINI_LIVE_VOICES
): VoiceCatalogCounts {
  let female = 0;
  let male = 0;
  for (const voice of voices) {
    if (voice.gender === 'female') {
      female += 1;
    } else {
      male += 1;
    }
  }
  return {
    all: voices.length,
    female,
    male,
  };
}

export function filterVoicesByGender(
  filter: VoiceGenderFilter,
  voices: readonly GeminiLiveVoiceOption[] = GEMINI_LIVE_VOICES
): GeminiLiveVoiceOption[] {
  if (filter === 'all') {
    return [...voices];
  }
  return voices.filter((voice) => voice.gender === filter);
}

export function formatVoiceGenderLabel(gender: VoiceGender): 'Female' | 'Male' {
  return gender === 'female' ? 'Female' : 'Male';
}

export function formatVoiceGenderSymbol(gender: VoiceGender): '♀' | '♂' {
  return gender === 'female' ? '♀' : '♂';
}

export function formatVoiceOptionLabel(
  voice: Pick<GeminiLiveVoiceOption, 'label' | 'style' | 'gender'>,
  includeGender = true
): string {
  const base = `${voice.label} — ${voice.style}`;
  return includeGender ? `${base} (${formatVoiceGenderLabel(voice.gender)})` : base;
}

export function getVoicePositionInFilter(
  currentVoiceId: GeminiLiveVoiceName,
  filter: VoiceGenderFilter,
  voices: readonly GeminiLiveVoiceOption[] = GEMINI_LIVE_VOICES
): VoiceFilterPosition {
  const list = filterVoicesByGender(filter, voices);
  const index = list.findIndex((voice) => voice.id === currentVoiceId);
  return {
    index,
    total: list.length,
    inFilter: index >= 0,
  };
}

/**
 * Steps backward (-1) or forward (+1) through the voices matching `filter`, wrapping cleanly.
 * If `currentVoiceId` is outside the active filter (for example, viewing Male voices while a
 * Female voice is selected), Next (+1) jumps to the first matching voice and Prev (-1) jumps
 * to the last matching voice.
 */
export function stepVoiceInFilter(
  currentVoiceId: GeminiLiveVoiceName,
  direction: -1 | 1,
  filter: VoiceGenderFilter,
  voices: readonly GeminiLiveVoiceOption[] = GEMINI_LIVE_VOICES
): StepVoiceResult | null {
  const list = filterVoicesByGender(filter, voices);
  if (list.length === 0) {
    return null;
  }

  const currentIdx = list.findIndex((voice) => voice.id === currentVoiceId);
  let nextIdx: number;
  if (currentIdx === -1) {
    nextIdx = direction === 1 ? 0 : list.length - 1;
  } else {
    nextIdx = (currentIdx + direction + list.length) % list.length;
  }

  return {
    voice: list[nextIdx],
    index: nextIdx,
    total: list.length,
  };
}
