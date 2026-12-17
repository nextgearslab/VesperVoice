import { useCallback, useEffect, useRef } from 'react';
import type { CallStatus } from './useLiveVoiceCall';
import { isDividerEntry } from '../utils/captions';
import type { CaptionEntry } from '../utils/captions';
import type { PersonaMode } from '../utils/personaStorage';
import {
  endDbUsageSession,
  heartbeatDbUsageSession,
  startDbUsageSession,
} from '../utils/syncClient';
import {
  computeElapsedSeconds,
  detectClientDeviceType,
  nextUsageAction,
  normalizeUsageEngine,
  normalizeUsageModel,
  USAGE_HEARTBEAT_MS,
} from '../utils/usageTracking';
import type { UsageSessionTelemetryCounters } from '../utils/usageTracking';

interface ActiveUsageSession {
  id: string | null;
  startedAtMs: number;
  startPromise: Promise<string | null>;
  ending: boolean;
  baselineCaptionIds: Set<string>;
  baselineImagesSentSeq: number;
  screenWatchUsed: boolean;
  cameraUsed: boolean;
  reconnectCount: number;
  lastStatus: CallStatus;
  model: string | null;
}

interface UseUsageSessionTrackerOptions {
  authEnabled: boolean;
  isAuthenticated: boolean;
  personaId: string;
  personaName: string;
  mode: PersonaMode;
  model: string;
  captions: CaptionEntry[];
  isCallActive: boolean;
  status: CallStatus;
  isWatchingScreen: boolean;
  isWatchingCamera: boolean;
  imagesSentSeq: number;
}

/**
 * Tracks active voice calls in Postgres (`usage_sessions`) reliably with lightweight
 * metadata & counters only (never raw media):
 * - Captures engine (`live1`/`duplex1`), exact model, `persona_name_snapshot`, and `device_type`.
 * - Tracks per-call finalized `user_turns`, `ai_turns`, discrete `images_sent`, `screen_watch_used`,
 *   `camera_used`, and `reconnect_count`.
 * - Sends a lightweight heartbeat every ~20s while connected/active so `duration_seconds`,
 *   `last_seen_at`, and counters stay current even if the browser crashes.
 * - Sends a `keepalive` heartbeat when hidden (mobile PWA backgrounding) and `keepalive` `/end` on `pagehide`.
 */
export function useUsageSessionTracker({
  authEnabled,
  isAuthenticated,
  personaId,
  personaName,
  mode,
  model,
  captions,
  isCallActive,
  status,
  isWatchingScreen,
  isWatchingCamera,
  imagesSentSeq,
}: UseUsageSessionTrackerOptions): {
  flushEndUsageSession: (options?: { keepalive?: boolean }) => void;
} {
  const sessionRef = useRef<ActiveUsageSession | null>(null);
  const captionsRef = useRef<CaptionEntry[]>(captions);
  captionsRef.current = captions;
  const imagesSentSeqRef = useRef<number>(imagesSentSeq);
  imagesSentSeqRef.current = imagesSentSeq;
  const isWatchingScreenRef = useRef<boolean>(isWatchingScreen);
  isWatchingScreenRef.current = isWatchingScreen;
  const isWatchingCameraRef = useRef<boolean>(isWatchingCamera);
  isWatchingCameraRef.current = isWatchingCamera;
  const modelRef = useRef<string>(model);
  modelRef.current = model;

  const canTrack = authEnabled && isAuthenticated;

  const buildTelemetrySnapshot = useCallback(
    (entry: ActiveUsageSession): UsageSessionTelemetryCounters => {
      let userTurns = 0;
      let aiTurns = 0;
      for (const cap of captionsRef.current) {
        if (!cap.isFinal || isDividerEntry(cap)) continue;
        if (entry.baselineCaptionIds.has(cap.id)) continue;
        if (cap.speaker === 'user') {
          userTurns += 1;
        } else if (cap.speaker === 'model') {
          aiTurns += 1;
        }
      }
      return {
        userTurns,
        aiTurns,
        imagesSent: Math.max(0, imagesSentSeqRef.current - entry.baselineImagesSentSeq),
        screenWatchUsed: entry.screenWatchUsed || isWatchingScreenRef.current,
        cameraUsed: entry.cameraUsed || isWatchingCameraRef.current,
        reconnectCount: entry.reconnectCount,
        model: modelRef.current || entry.model,
      };
    },
    []
  );

  const flushEndUsageSession = useCallback(
    (options: { keepalive?: boolean } = {}) => {
      const current = sessionRef.current;
      if (!current || current.ending) return;
      current.ending = true;
      sessionRef.current = null;

      const elapsedSec = computeElapsedSeconds(current.startedAtMs);
      const counters = buildTelemetrySnapshot(current);
      if (current.id) {
        void endDbUsageSession(current.id, elapsedSec, counters, options).catch(() => {});
        return;
      }

      // Start request is still in flight — wait for it to resolve, then close it cleanly.
      void current.startPromise.then((resolvedId) => {
        if (!resolvedId) return;
        const finalElapsedSec = computeElapsedSeconds(current.startedAtMs);
        const finalCounters = buildTelemetrySnapshot(current);
        void endDbUsageSession(resolvedId, finalElapsedSec, finalCounters, options).catch(() => {});
      });
    },
    [buildTelemetrySnapshot]
  );

  // Latch in-call vision flags and count reconnect/rollover transitions
  useEffect(() => {
    const current = sessionRef.current;
    if (!current || current.ending) return;
    if (isWatchingScreen) {
      current.screenWatchUsed = true;
    }
    if (isWatchingCamera) {
      current.cameraUsed = true;
    }
    if (
      (status === 'reconnecting' || status === 'rolling_over') &&
      current.lastStatus !== 'reconnecting' &&
      current.lastStatus !== 'rolling_over'
    ) {
      current.reconnectCount += 1;
    }
    current.lastStatus = status;
    if (model) {
      current.model = model;
    }
  }, [isWatchingCamera, isWatchingScreen, model, status]);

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
      const engine = normalizeUsageEngine(undefined, mode);
      const normalizedModel = normalizeUsageModel(modelRef.current, engine);
      const deviceType = detectClientDeviceType();
      const entry: ActiveUsageSession = {
        id: null,
        startedAtMs,
        startPromise: Promise.resolve(null),
        ending: false,
        baselineCaptionIds: new Set(captionsRef.current.map((c) => c.id)),
        baselineImagesSentSeq: imagesSentSeqRef.current,
        screenWatchUsed: isWatchingScreenRef.current,
        cameraUsed: isWatchingCameraRef.current,
        reconnectCount: 0,
        lastStatus: status,
        model: normalizedModel,
      };
      entry.startPromise = startDbUsageSession({
        personaId,
        personaNameSnapshot: personaName.trim().slice(0, 80) || undefined,
        mode,
        engine,
        model: normalizedModel,
        deviceType,
      })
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
  }, [canTrack, flushEndUsageSession, isCallActive, mode, personaId, personaName, status]);

  // Periodic ~20s heartbeat while a call is active
  useEffect(() => {
    if (!canTrack || !isCallActive) return;

    const sendHeartbeat = (keepalive = false) => {
      const current = sessionRef.current;
      if (!current || current.ending || !current.id) return;
      const counters = buildTelemetrySnapshot(current);
      void heartbeatDbUsageSession(current.id, counters, { keepalive }).catch(() => {});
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
  }, [buildTelemetrySnapshot, canTrack, flushEndUsageSession, isCallActive]);

  // Ensure unmount cleans up any open session
  useEffect(() => {
    return () => {
      flushEndUsageSession({ keepalive: true });
    };
  }, [flushEndUsageSession]);

  return { flushEndUsageSession };
}
