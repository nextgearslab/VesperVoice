import { useSyncExternalStore } from 'react';

export interface AudioLevelSnapshot {
  readonly userLevel: number;
  readonly userClipping: boolean;
  readonly modelLevel: number;
}

export const ZERO_AUDIO_LEVELS: AudioLevelSnapshot = Object.freeze({
  userLevel: 0,
  userClipping: false,
  modelLevel: 0,
});

const NOOP_UNSUBSCRIBE = () => {};
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE;

export interface AudioLevelStore {
  getSnapshot: () => AudioLevelSnapshot;
  subscribe: (listener: () => void) => () => void;
  setUserLevel: (userLevel: number, userClipping: boolean) => void;
  setModelLevel: (modelLevel: number) => void;
  reset: () => void;
}

function normalizeLevel(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

export function createAudioLevelStore(): AudioLevelStore {
  let snapshot: AudioLevelSnapshot = ZERO_AUDIO_LEVELS;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setUserLevel: (rawLevel: number, rawClipping: boolean) => {
      const userLevel = normalizeLevel(rawLevel);
      const userClipping = Boolean(rawClipping);
      if (snapshot.userLevel === userLevel && snapshot.userClipping === userClipping) {
        return;
      }
      snapshot =
        userLevel === 0 && !userClipping && snapshot.modelLevel === 0
          ? ZERO_AUDIO_LEVELS
          : Object.freeze({
              userLevel,
              userClipping,
              modelLevel: snapshot.modelLevel,
            });
      emit();
    },
    setModelLevel: (rawLevel: number) => {
      const modelLevel = normalizeLevel(rawLevel);
      if (snapshot.modelLevel === modelLevel) {
        return;
      }
      snapshot =
        modelLevel === 0 && snapshot.userLevel === 0 && !snapshot.userClipping
          ? ZERO_AUDIO_LEVELS
          : Object.freeze({
              userLevel: snapshot.userLevel,
              userClipping: snapshot.userClipping,
              modelLevel,
            });
      emit();
    },
    reset: () => {
      if (snapshot === ZERO_AUDIO_LEVELS) return;
      snapshot = ZERO_AUDIO_LEVELS;
      emit();
    },
  };
}

export const audioLevelStore = createAudioLevelStore();

export const getAudioLevelSnapshot = audioLevelStore.getSnapshot;
export const subscribeAudioLevels = audioLevelStore.subscribe;
export const setUserAudioLevel = audioLevelStore.setUserLevel;
export const setModelAudioLevel = audioLevelStore.setModelLevel;
export const resetAudioLevels = audioLevelStore.reset;

function getZeroSnapshot(): AudioLevelSnapshot {
  return ZERO_AUDIO_LEVELS;
}

/**
 * Leaf-only subscription hook for 20Hz live mic / AI audio levels.
 * Always returns cached immutable snapshot references (and ZERO_AUDIO_LEVELS when inactive)
 * so React 19 `useSyncExternalStore` never loops or re-renders parent containers.
 */
export function useAudioLevels(active = true): AudioLevelSnapshot {
  return useSyncExternalStore(
    active ? subscribeAudioLevels : NOOP_SUBSCRIBE,
    active ? getAudioLevelSnapshot : getZeroSnapshot,
    getZeroSnapshot
  );
}
