export interface AudioInputOption {
  deviceId: string;
  label: string;
}

export interface MediaDeviceLike {
  deviceId: string;
  kind: string;
  label: string;
}

/**
 * Builds WebRTC getUserMedia audio constraints with explicit echoCancellation,
 * noiseSuppression, and autoGainControl enabled, plus an optional preferred deviceId.
 */
export function buildMicTrackConstraints(deviceId?: string | null): MediaTrackConstraints {
  const constraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (trimmed.length > 0 && trimmed !== 'default') {
    constraints.deviceId = { ideal: trimmed };
  }

  return constraints;
}

/**
 * Filters and deduplicates MediaDeviceInfo entries to clean microphone options,
 * falling back to readable numbered labels when browser permissions have not yet
 * revealed hardware device names.
 */
export function normalizeAudioInputDevices(
  devices: ReadonlyArray<MediaDeviceLike>
): AudioInputOption[] {
  const seen = new Set<string>();
  const result: AudioInputOption[] = [];
  let unnamedCount = 0;

  for (const device of devices) {
    if (!device || device.kind !== 'audioinput') continue;
    const id = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!id || id === 'default' || seen.has(id)) continue;
    seen.add(id);

    const rawLabel = typeof device.label === 'string' ? device.label.trim() : '';
    let label = rawLabel;
    if (!label) {
      unnamedCount += 1;
      label = `Microphone ${unnamedCount}`;
    }

    result.push({ deviceId: id, label });
  }

  return result;
}

/**
 * Maps browser MediaDevices DOMExceptions into concise, user-friendly messages.
 */
export function formatMicError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No microphone detected. Connect a microphone and try again.';
    }
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Microphone permission was denied. Allow microphone access in your browser settings and try again.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Your microphone is currently in use by another app. Close it and try again.';
    }
    if (err.name === 'OverconstrainedError') {
      return 'Selected microphone is unavailable. Switch to System Default and try again.';
    }
  }
  return err instanceof Error ? err.message : 'Could not access microphone.';
}

/**
 * Cleans up verbose browser microphone labels (e.g. "Default - NVIDIA Broadcast (046d:0825)")
 * into a concise card-friendly device name (e.g. "NVIDIA Broadcast" or "Default Mic").
 */
export function formatShortMicName(rawLabel?: string | null, maxLength = 26): string {
  const raw = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!raw) {
    return 'Default Mic';
  }
  let cleaned = raw
    .replace(/^(Default|Communications)\s*[-–—:]\s*/i, '')
    .replace(/\s*\([0-9a-fA-F]{4}:[0-9a-fA-F]{4}\)\s*$/g, '')
    .replace(/^Microphone\s*\((.+)\)$/i, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || /^default$/i.test(cleaned)) {
    return 'Default Mic';
  }
  if (cleaned.length > maxLength) {
    return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return cleaned;
}

