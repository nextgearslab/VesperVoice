import { isDividerEntry, resolveCaptionTimestamp } from './captions.ts';
import type { Persona } from './personaStorage.ts';

/**
 * Resolves the latest spoken message timestamp (ms) for a persona, combining persisted
 * `lastMessageAt` with the latest spoken caption in memory so live incoming messages
 * bump recency immediately. Returns null if the persona has no spoken messages yet.
 */
export function resolvePersonaLastActiveMs(
  persona: Pick<Persona, 'lastMessageAt' | 'captions'>
): number | null {
  let latestMs: number | null = null;

  if (typeof persona.lastMessageAt === 'string' && persona.lastMessageAt.trim().length > 0) {
    const parsed = Date.parse(persona.lastMessageAt);
    if (Number.isFinite(parsed)) {
      latestMs = parsed;
    }
  }

  if (Array.isArray(persona.captions)) {
    for (let i = persona.captions.length - 1; i >= 0; i -= 1) {
      const entry = persona.captions[i];
      if (isDividerEntry(entry)) continue;
      if (entry.speaker !== 'user' && entry.speaker !== 'model') continue;
      if (!entry.text.trim() && !entry.imageThumbnail) continue;
      const ts = resolveCaptionTimestamp(entry);
      if (Number.isFinite(ts) && (latestMs === null || ts > latestMs)) {
        latestMs = ts;
      }
      break;
    }
  }

  return latestMs;
}

function resolveUpdatedAtMs(persona: Pick<Persona, 'updatedAt'>): number {
  if (typeof persona.updatedAt === 'string' && persona.updatedAt.trim().length > 0) {
    const parsed = Date.parse(persona.updatedAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
}

/** Parses persisted `createdAt` (ISO) into epoch ms, or null when missing/invalid. */
export function resolvePersonaCreatedAtMs(persona: Pick<Persona, 'createdAt'>): number | null {
  if (typeof persona.createdAt === 'string' && persona.createdAt.trim().length > 0) {
    const parsed = Date.parse(persona.createdAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

/**
 * Sidebar recency key: `Math.max(lastMessageAtMs, createdAtMs)` so a brand-new persona
 * (no messages yet) immediately sorts to the top of the non-pinned list.
 * Returns null when neither timestamp exists.
 */
export function resolvePersonaRecencyMs(
  persona: Pick<Persona, 'lastMessageAt' | 'captions' | 'createdAt'>
): number | null {
  const lastActive = resolvePersonaLastActiveMs(persona);
  const created = resolvePersonaCreatedAtMs(persona);
  if (lastActive === null) return created;
  if (created === null) return lastActive;
  return Math.max(lastActive, created);
}

/**
 * Discord DM-style persona sort:
 * 1) Pinned personas first
 * 2) Most recent of (`lastMessageAt` / latest spoken caption, `createdAt`) descending
 * 3) Fallback: `updatedAt` descending -> `sortOrder` ascending -> original index ascending
 */
export function sortPersonasForSidebar<T extends Persona>(personas: readonly T[]): T[] {
  return personas
    .map((persona, index) => ({
      persona,
      index,
      pinned: Boolean(persona.pinned),
      lastActiveMs: resolvePersonaRecencyMs(persona),
      updatedAtMs: resolveUpdatedAtMs(persona),
      sortOrder:
        typeof persona.sortOrder === 'number' && Number.isFinite(persona.sortOrder)
          ? persona.sortOrder
          : index,
    }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      if (a.lastActiveMs !== null || b.lastActiveMs !== null) {
        if (a.lastActiveMs === null) return 1;
        if (b.lastActiveMs === null) return -1;
        if (b.lastActiveMs !== a.lastActiveMs) {
          return b.lastActiveMs - a.lastActiveMs;
        }
      }
      if (b.updatedAtMs !== a.updatedAtMs) {
        return b.updatedAtMs - a.updatedAtMs;
      }
      if (a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      return a.index - b.index;
    })
    .map((item) => item.persona);
}

/**
 * Filters personas by case-insensitive substring match against name, groupName, sidebarNote, or voiceName.
 */
export function filterPersonasByQuery<
  T extends Pick<Persona, 'name' | 'voiceName' | 'groupName' | 'sidebarNote'>,
>(personas: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...personas];
  return personas.filter(
    (persona) =>
      persona.name.toLowerCase().includes(needle) ||
      persona.voiceName.toLowerCase().includes(needle) ||
      (typeof persona.groupName === 'string' && persona.groupName.toLowerCase().includes(needle)) ||
      (typeof persona.sidebarNote === 'string' &&
        persona.sidebarNote.toLowerCase().includes(needle))
  );
}

/**
 * Formats a crisp relative last-active label for the Discord DM sidebar:
 * `now`, `5m`, `2h`, `Yesterday`, `Dec 15`, or `Dec 15, 2025` (prior year).
 */
export function formatRelativeLastActive(
  timestampMs: number | null | undefined,
  now = Date.now()
): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return '';
  }

  const diffMs = now - timestampMs;
  if (diffMs < 60_000) {
    return 'now';
  }
  if (diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)}m`;
  }

  const targetDate = new Date(timestampMs);
  const nowDate = new Date(now);
  const startOfTarget = new Date(
    targetDate.getFullYear(),
    targetDate.getMonth(),
    targetDate.getDate()
  );
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfTarget.getTime()) / 86_400_000);

  if (diffDays === 0) {
    const hours = Math.max(1, Math.floor(diffMs / 3_600_000));
    return `${hours}h`;
  }
  if (diffDays === 1) {
    return 'Yesterday';
  }

  if (targetDate.getFullYear() === nowDate.getFullYear()) {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
    }).format(targetDate);
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(targetDate);
}
