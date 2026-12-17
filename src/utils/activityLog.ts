export type ActivityEventKind =
  | 'connection'
  | 'memory'
  | 'resumption'
  | 'vision'
  | 'compression'
  | 'warning'
  | 'error'
  | 'info';

export interface ActivityEvent {
  id: string;
  timestamp: number;
  kind: ActivityEventKind;
  message: string;
  detail?: string;
}

export const MAX_ACTIVITY_EVENTS = 60;

let activityCounter = 0;

function createActivityId(timestamp: number): string {
  activityCounter += 1;
  return `evt-${timestamp}-${activityCounter}`;
}

/**
 * Prepends a new timestamped activity event and caps the in-memory ring buffer
 * at MAX_ACTIVITY_EVENTS (60) entries (newest first).
 */
export function appendActivityEvent(
  events: ReadonlyArray<ActivityEvent>,
  input: {
    kind: ActivityEventKind;
    message: string;
    detail?: string;
    timestamp?: number;
  },
  maxEvents = MAX_ACTIVITY_EVENTS
): ActivityEvent[] {
  const ts = input.timestamp ?? Date.now();
  const nextEvent: ActivityEvent = {
    id: createActivityId(ts),
    timestamp: ts,
    kind: input.kind,
    message: input.message,
    ...(input.detail ? { detail: input.detail } : {}),
  };
  const limit = Math.max(1, maxEvents);
  return [nextEvent, ...events].slice(0, limit);
}

/**
 * Formats an event timestamp as HH:MM:SS in 24-hour tabular format.
 */
export function formatActivityTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Masks a resumption handle down to its trailing characters for safe log display.
 */
export function formatShortHandle(handle: string | null | undefined): string {
  if (!handle) return 'none';
  const trimmed = handle.trim();
  if (trimmed.length <= 10) return trimmed;
  return `…${trimmed.slice(-8)}`;
}
