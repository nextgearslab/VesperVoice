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
export const MAX_VISION_ACTIVITY_EVENTS = 30;
export const MAX_TOTAL_ACTIVITY_EVENTS = MAX_ACTIVITY_EVENTS + MAX_VISION_ACTIVITY_EVENTS;

export type ActivityLogFilter = 'all' | 'events' | 'vision';

export interface ActivityEventCounts {
  total: number;
  nonVision: number;
  vision: number;
}

let activityCounter = 0;

function createActivityId(timestamp: number): string {
  activityCounter += 1;
  return `evt-${timestamp}-${activityCounter}`;
}

/**
 * Prepends a new timestamped activity event and caps non-vision and `vision` events
 * independently (up to `maxEvents` non-vision + `maxVisionEvents` vision, newest first)
 * so high-frequency `vision` frame/skip logs can never evict important session events.
 * Exact chronological interleaving is preserved.
 */
export function appendActivityEvent(
  events: ReadonlyArray<ActivityEvent>,
  input: {
    kind: ActivityEventKind;
    message: string;
    detail?: string;
    timestamp?: number;
  },
  maxEvents = MAX_ACTIVITY_EVENTS,
  maxVisionEvents = MAX_VISION_ACTIVITY_EVENTS
): ActivityEvent[] {
  const ts = input.timestamp ?? Date.now();
  const nextEvent: ActivityEvent = {
    id: createActivityId(ts),
    timestamp: ts,
    kind: input.kind,
    message: input.message,
    ...(input.detail ? { detail: input.detail } : {}),
  };
  const nonVisionLimit = Math.max(1, Math.floor(maxEvents));
  const visionLimit = Math.max(0, Math.floor(maxVisionEvents));

  const combined = [nextEvent, ...events];
  const pruned: ActivityEvent[] = [];
  let nonVisionCount = 0;
  let visionCount = 0;

  for (const event of combined) {
    if (event.kind === 'vision') {
      if (visionCount < visionLimit) {
        pruned.push(event);
        visionCount += 1;
      }
    } else if (nonVisionCount < nonVisionLimit) {
      pruned.push(event);
      nonVisionCount += 1;
    }
  }

  return pruned;
}

/**
 * Counts total, non-vision, and vision entries in the activity log buffer.
 */
export function countActivityEvents(events: ReadonlyArray<ActivityEvent>): ActivityEventCounts {
  let vision = 0;
  for (const event of events) {
    if (event.kind === 'vision') {
      vision += 1;
    }
  }
  return {
    total: events.length,
    nonVision: events.length - vision,
    vision,
  };
}

/**
 * Filters activity log entries by view mode while preserving newest-first order.
 */
export function filterActivityEvents(
  events: ReadonlyArray<ActivityEvent>,
  filter: ActivityLogFilter
): ActivityEvent[] {
  if (filter === 'events') {
    return events.filter((event) => event.kind !== 'vision');
  }
  if (filter === 'vision') {
    return events.filter((event) => event.kind === 'vision');
  }
  return [...events];
}

/**
 * Formats an event timestamp as 12-hour h:mm:ss AM/PM tabular format (e.g. "2:20:57 PM").
 */
export function formatActivityTime(timestamp: number): string {
  const date = new Date(timestamp);
  const rawHours = date.getHours();
  const period = rawHours >= 12 ? 'PM' : 'AM';
  const hour12 = rawHours % 12 || 12;
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hour12}:${mm}:${ss} ${period}`;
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
