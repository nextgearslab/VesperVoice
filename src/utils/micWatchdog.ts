import type { MediaDeviceLike } from './audioDevices';

export type MicHealthStatus = 'ok' | 'disconnected' | 'os_muted' | 'device_changed';

export interface MicHealthResult {
  status: MicHealthStatus;
  message: string | null;
}

export interface MicHealthWarning {
  status: Exclude<MicHealthStatus, 'ok'>;
  message: string;
}

export interface ActiveMicTrackIdentity {
  deviceId?: string | null;
  label?: string | null;
}

export type MicWatchdogEvent =
  | {
      type: 'track_ended';
    }
  | {
      type: 'track_muted';
      /** Whether the app itself is muted (manual Mute or PTT released). */
      appMuted: boolean;
      /** Continuous duration in ms that the MediaStreamTrack has remained muted. */
      mutedDurationMs: number;
    }
  | {
      type: 'track_unmuted';
      /** Current watchdog status before unmute (e.g., clears os_muted while preserving disconnected). */
      currentStatus?: MicHealthStatus;
    }
  | {
      type: 'device_change';
      activeTrack: ActiveMicTrackIdentity;
      availableInputs: ReadonlyArray<MediaDeviceLike>;
    }
  | {
      type: 'healthy';
    };

export const OS_MUTE_DEBOUNCE_MS = 4000;

export const MIC_HEALTH_MESSAGES: Record<Exclude<MicHealthStatus, 'ok'>, string> = {
  disconnected: 'Microphone disconnected',
  os_muted: 'Mic muted by OS or Bluetooth',
  device_changed: 'Audio input device changed',
};

const GENERIC_DEVICE_IDS = new Set(['default', 'communications']);

function normalizeDeviceId(value?: string | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeDeviceLabel(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function stripRoutingPrefix(label: string): string {
  return label.replace(/^(default|communications)\s*[-–—:]\s*/i, '').trim();
}

function isConcreteDeviceId(deviceId: string): boolean {
  return deviceId.length > 0 && !GENERIC_DEVICE_IDS.has(deviceId.toLowerCase());
}

/**
 * Pure, read-only mic health classifier driven strictly by hardware/OS signals:
 * - `track_ended` -> `disconnected`
 * - `track_muted` for >= 4s while app itself is unmuted -> `os_muted`
 * - `track_unmuted` -> recovers back to `ok` (unless track already ended)
 * - `device_change` where the active mic's concrete deviceId (or exposed label)
 *   disappears from `enumerateDevices()` audio inputs -> `device_changed`
 *   (when labels are empty/redacted on non-empty audio inputs, returns `ok` to prevent false alarms)
 */
export function classifyMicHealthEvent(event: MicWatchdogEvent): MicHealthResult {
  switch (event.type) {
    case 'healthy':
      return { status: 'ok', message: null };

    case 'track_ended':
      return {
        status: 'disconnected',
        message: MIC_HEALTH_MESSAGES.disconnected,
      };

    case 'track_muted': {
      if (event.appMuted) {
        return { status: 'ok', message: null };
      }
      const duration = Number.isFinite(event.mutedDurationMs) ? event.mutedDurationMs : 0;
      if (duration >= OS_MUTE_DEBOUNCE_MS) {
        return {
          status: 'os_muted',
          message: MIC_HEALTH_MESSAGES.os_muted,
        };
      }
      return { status: 'ok', message: null };
    }

    case 'track_unmuted': {
      if (event.currentStatus === 'disconnected') {
        return {
          status: 'disconnected',
          message: MIC_HEALTH_MESSAGES.disconnected,
        };
      }
      return { status: 'ok', message: null };
    }

    case 'device_change': {
      const activeId = normalizeDeviceId(event.activeTrack?.deviceId);
      const activeLabel = normalizeDeviceLabel(event.activeTrack?.label);

      // Cannot verify disappearance if the active track exposed neither an ID nor a label
      if (!activeId && !activeLabel) {
        return { status: 'ok', message: null };
      }

      const audioInputs = Array.isArray(event.availableInputs)
        ? event.availableInputs.filter((d) => Boolean(d) && d.kind === 'audioinput')
        : [];

      // All audio inputs vanished while we had a known active track
      if (audioInputs.length === 0) {
        return {
          status: 'device_changed',
          message: MIC_HEALTH_MESSAGES.device_changed,
        };
      }

      // Preferred check: concrete hardware deviceId match
      if (isConcreteDeviceId(activeId)) {
        const stillPresent = audioInputs.some((d) => normalizeDeviceId(d.deviceId) === activeId);
        return stillPresent
          ? { status: 'ok', message: null }
          : {
              status: 'device_changed',
              message: MIC_HEALTH_MESSAGES.device_changed,
            };
      }

      // Fallback when track deviceId is empty / 'default' / 'communications':
      // check label ONLY when availableInputs actually exposes non-empty labels.
      if (!activeLabel) {
        return { status: 'ok', message: null };
      }

      const exposedLabels = audioInputs
        .map((d) => normalizeDeviceLabel(d.label))
        .filter((label) => label.length > 0);

      // Guardrail: if browser redacted/omitted labels on non-empty audio inputs,
      // do not fire a false 'device_changed' warning.
      if (exposedLabels.length === 0) {
        return { status: 'ok', message: null };
      }

      const strippedActiveLabel = stripRoutingPrefix(activeLabel);
      const labelStillPresent = exposedLabels.some((label) => {
        if (label === activeLabel) return true;
        return strippedActiveLabel.length > 0 && stripRoutingPrefix(label) === strippedActiveLabel;
      });

      return labelStillPresent
        ? { status: 'ok', message: null }
        : {
            status: 'device_changed',
            message: MIC_HEALTH_MESSAGES.device_changed,
          };
    }
  }
}

/**
 * Converts a MicHealthResult into a non-null warning object for UI state, or null when healthy.
 */
export function toMicHealthWarning(result: MicHealthResult): MicHealthWarning | null {
  if (result.status === 'ok' || !result.message) {
    return null;
  }
  return {
    status: result.status,
    message: result.message,
  };
}

/**
 * Picks the user's saved microphone `deviceId` if it is still present among current
 * `audioinput` devices; otherwise returns `undefined` so `getUserMedia` falls back to
 * the OS/browser default input (e.g., newly connected Bluetooth headset or phone mic).
 */
export function resolvePreferredReconnectDeviceId(
  savedDeviceId: string | null | undefined,
  availableInputs: ReadonlyArray<MediaDeviceLike>
): string | undefined {
  const trimmed = normalizeDeviceId(savedDeviceId);
  if (!isConcreteDeviceId(trimmed)) {
    return undefined;
  }
  if (!Array.isArray(availableInputs) || availableInputs.length === 0) {
    return undefined;
  }
  const hasMatch = availableInputs.some(
    (device) =>
      Boolean(device) &&
      device.kind === 'audioinput' &&
      normalizeDeviceId(device.deviceId) === trimmed
  );
  return hasMatch ? trimmed : undefined;
}
