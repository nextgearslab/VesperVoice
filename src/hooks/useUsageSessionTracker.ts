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
  latchVisionUsageFlags,
  nextUsageAction,
  normalizeUsageEngine,
  normalizeUsageModel,
  USAGE_HEARTBEAT_MS,
} from '../utils/usageTracking';
import type { UsageSessionTelemetryCounters } from '../utils/usageTracking';

interface ActiveUsageSession {
  id: string | null;
  personaId: string;
  startedAtMs: number;
  startPromise: Promise<string | null>;
  ending: boolean;
  baselineCaptionIds: Set<string>;
  baselineImagesSentSeq: number;
  screenWatchUsed: boolean;
  cameraUsed: boolean;
  pendingImmediateFlush: boolean;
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
 * - Latches `screen_watch_used` / `camera_used` monotonically mid-call and flushes immediately on
 *   first latch (as well as every ~20s heartbeat and `/end`) so short toggles or background kills
 *   never drop vision telemetry.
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
  markBaselineCaptionIds: (targetPersonaId: string, captionIds: readonly string[]) => void;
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
        if (cap.cameoSpeaker) continue;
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

  const sendHeartbeat = useCallback(
    (keepalive = false) => {
      const current = sessionRef.current;
      if (!current || current.ending || !current.id) return;
      current.pendingImmediateFlush = false;
      const counters = buildTelemetrySnapshot(current);
      void heartbeatDbUsageSession(current.id, counters, { keepalive }).catch(() => {});
    },
    [buildTelemetrySnapshot]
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

  // Main call lifecycle edge tracker (start / end) — runs BEFORE the vision latch effect
  // so `sessionRef.current` is always initialized before any same-render latch runs.
  useEffect(() => {
    if (
      sessionRef.current &&
      !sessionRef.current.ending &&
      sessionRef.current.personaId !== personaId
    ) {
      flushEndUsageSession();
    }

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
      const initialScreenWatch = isWatchingScreenRef.current;
      const initialCamera = isWatchingCameraRef.current;
      const entry: ActiveUsageSession = {
        id: null,
        personaId,
        startedAtMs,
        startPromise: Promise.resolve(null),
        ending: false,
        baselineCaptionIds: new Set(captionsRef.current.map((c) => c.id)),
        baselineImagesSentSeq: imagesSentSeqRef.current,
        screenWatchUsed: initialScreenWatch,
        cameraUsed: initialCamera,
        pendingImmediateFlush: initialScreenWatch || initialCamera,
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
          if (!entry.ending && (entry.pendingImmediateFlush || entry.screenWatchUsed || entry.cameraUsed)) {
            entry.pendingImmediateFlush = false;
            const counters = buildTelemetrySnapshot(entry);
            void heartbeatDbUsageSession(id, counters, { keepalive: false }).catch(() => {});
          }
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
  }, [
    buildTelemetrySnapshot,
    canTrack,
    flushEndUsageSession,
    isCallActive,
    mode,
    personaId,
    personaName,
    status,
  ]);

  // Latch in-call vision flags (flushing immediately on first false -> true edge)
  // and count reconnect/rollover transitions
  useEffect(() => {
    const current = sessionRef.current;
    if (!current || current.ending) return;

    const latched = latchVisionUsageFlags(
      { screenWatchUsed: current.screenWatchUsed, cameraUsed: current.cameraUsed },
      { isWatchingScreen, isWatchingCamera }
    );
    current.screenWatchUsed = latched.screenWatchUsed;
    current.cameraUsed = latched.cameraUsed;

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

    if (latched.newlyLatched) {
      if (current.id) {
        sendHeartbeat(false);
      } else {
        current.pendingImmediateFlush = true;
      }
    }
  }, [isWatchingCamera, isWatchingScreen, model, sendHeartbeat, status]);

  // Periodic ~20s heartbeat while a call is active
  useEffect(() => {
    if (!canTrack || !isCallActive) return;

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
  }, [canTrack, flushEndUsageSession, isCallActive, sendHeartbeat]);

  // Ensure unmount cleans up any open session
  useEffect(() => {
    return () => {
      flushEndUsageSession({ keepalive: true });
    };
  }, [flushEndUsageSession]);

  const markBaselineCaptionIds = useCallback(
    (targetPersonaId: string, captionIds: readonly string[]) => {
      const current = sessionRef.current;
      if (!current || current.ending || current.personaId !== targetPersonaId) return;
      for (const id of captionIds) {
        if (id) {
          current.baselineCaptionIds.add(id);
        }
      }
    },
    []
  );

  return { flushEndUsageSession, markBaselineCaptionIds };
}
