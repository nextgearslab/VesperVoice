import { useSyncExternalStore } from 'react';

export interface CallDurationStore {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  setSeconds: (seconds: number) => void;
  increment: () => void;
  reset: () => void;
}

function normalizeSeconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function createCallDurationStore(): CallDurationStore {
  let seconds = 0;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getSnapshot: () => seconds,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSeconds: (rawSeconds: number) => {
      const next = normalizeSeconds(rawSeconds);
      if (next === seconds) return;
      seconds = next;
      emit();
    },
    increment: () => {
      seconds += 1;
      emit();
    },
    reset: () => {
      if (seconds === 0) return;
      seconds = 0;
      emit();
    },
  };
}

export const callDurationStore = createCallDurationStore();

export const getCallDurationSeconds = callDurationStore.getSnapshot;
export const subscribeCallDuration = callDurationStore.subscribe;
export const setCallDurationSeconds = callDurationStore.setSeconds;
export const incrementCallDurationSeconds = callDurationStore.increment;
export const resetCallDuration = callDurationStore.reset;

function getServerDurationSnapshot(): number {
  return 0;
}

/**
 * Leaf-only subscription hook for 1Hz active call duration ticks.
 */
export function useCallDurationSeconds(): number {
  return useSyncExternalStore(
    subscribeCallDuration,
    getCallDurationSeconds,
    getServerDurationSnapshot
  );
}
