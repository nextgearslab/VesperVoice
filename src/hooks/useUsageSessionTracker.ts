import { useCallback, useEffect, useRef } from 'react';
import type { CallStatus } from './useLiveVoiceCall';
import type { PersonaMode } from '../utils/personaStorage';
import {
  endDbUsageSession,
  heartbeatDbUsageSession,
  startDbUsageSession,
} from '../utils/syncClient';
import {
  computeElapsedSeconds,
  nextUsageAction,
  USAGE_HEARTBEAT_MS,
} from '../utils/usageTracking';

interface ActiveUsageSession {
  id: string | null;
  startedAtMs: number;
  startPromise: Promise<string | null>;
  ending: boolean;
}

interface UseUsageSessionTrackerOptions {
  authEnabled: boolean;
  isAuthenticated: boolean;
  personaId: string;
  mode: PersonaMode;
  isCallActive: boolean;
  status: CallStatus;
}

/**
 * Tracks active voice calls in Postgres (`usage_sessions`) reliably:
 * - Stores the in-flight `startDbUsageSession` promise so an early call end waits for the
 *   session id and closes it cleanly (no orphaned `0m` rows from cancelled effects).
 * - Sends a lightweight heartbeat every ~20s while connected/active so `duration_seconds`
 *   and `last_seen_at` stay current in Postgres even if the browser crashes.
 * - Sends a `keepalive` heartbeat when the tab becomes hidden (mobile PWA backgrounding)
 *   and a `keepalive` `/end` request on `pagehide` (tab close / refresh).
 */
export function useUsageSessionTracker({
  authEnabled,
  isAuthenticated,
  personaId,
  mode,
  isCallActive,
  status,
}: UseUsageSessionTrackerOptions): {
  flushEndUsageSession: (options?: { keepalive?: boolean }) => void;
} {
  const sessionRef = useRef<ActiveUsageSession | null>(null);
  const canTrack = authEnabled && isAuthenticated;

  const flushEndUsageSession = useCallback((options: { keepalive?: boolean } = {}) => {
    const current = sessionRef.current;
    if (!current || current.ending) return;
    current.ending = true;
    sessionRef.current = null;

    const elapsedSec = computeElapsedSeconds(current.startedAtMs);
    if (current.id) {
      void endDbUsageSession(current.id, elapsedSec, options).catch(() => {});
      return;
    }

    // Start request is still in flight — wait for it to resolve, then close it cleanly.
    void current.startPromise.then((resolvedId) => {
      if (!resolvedId) return;
      const finalElapsedSec = computeElapsedSeconds(current.startedAtMs);
      void endDbUsageSession(resolvedId, finalElapsedSec, options).catch(() => {});
    });
  }, []);

  // Main call lifecycle edge tracker (start / end)
  useEffect(() => {
    const action = nextUsageAction({
      hasActiveSession: sessionRef.current !== null,
      canTrack,
      isCallActive,
      status,
    });

    if (action === 'start') {
      const startedAtMs = Date.now();
      const entry: ActiveUsageSession = {
        id: null,
        startedAtMs,
        startPromise: Promise.resolve(null),
        ending: false,
      };
      entry.startPromise = startDbUsageSession(personaId, mode)
        .then(({ id }) => {
          entry.id = id;
          return id;
        })
        .catch(() => {
          if (sessionRef.current === entry) {
            sessionRef.current = null;
          }
          return null;
        });
      sessionRef.current = entry;
    } else if (action === 'end') {
      flushEndUsageSession();
    }
  }, [canTrack, flushEndUsageSession, isCallActive, mode, personaId, status]);

  // Periodic ~20s heartbeat while a call is active
  useEffect(() => {
    if (!canTrack || !isCallActive) return;

    const sendHeartbeat = (keepalive = false) => {
      const current = sessionRef.current;
      if (!current || current.ending || !current.id) return;
      void heartbeatDbUsageSession(current.id, { keepalive }).catch(() => {});
    };

    const intervalId = window.setInterval(() => {
      sendHeartbeat(false);
    }, USAGE_HEARTBEAT_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        sendHeartbeat(true);
      }
    };

    const handlePageHide = () => {
      flushEndUsageSession({ keepalive: true });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [canTrack, flushEndUsageSession, isCallActive]);

  // Ensure unmount cleans up any open session
  useEffect(() => {
    return () => {
      flushEndUsageSession({ keepalive: true });
    };
  }, [flushEndUsageSession]);

  return { flushEndUsageSession };
}
