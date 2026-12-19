/**
 * Bidirectional Cross-Room Cameo Continuity — pure, read-only prompt-context helpers.
 *
 * Inbound  (`@B` enters room A): B sees a short excerpt of its OWN room's recent chat.
 * Outbound (user talks to B in B's own room): B sees its recent cameo appearances in other rooms.
 *
 * Nothing here persists or mutates anything; output strings live only inside a transient
 * `systemInstruction`.
 */

export const MAX_INBOUND_OWN_ROOM_MESSAGES = 6;
export const MAX_INBOUND_OWN_ROOM_CHARS = 700;
export const INBOUND_OWN_ROOM_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_OUTBOUND_CAMEO_APPEARANCES = 6;
export const MAX_OUTBOUND_CAMEO_CHARS = 800;
export const OUTBOUND_CAMEO_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Hard cap for a client-supplied continuity block in local-only mode. */
export const MAX_CLIENT_CONTINUITY_BLOCK_CHARS = 800;

const MAX_LINE_CHARS = 140;
const MAX_PROMPT_CHARS = 110;

export interface OwnRoomExcerptRow {
  role: 'user' | 'model';
  text: string;
  createdAt?: Date | string | number | null;
  kind?: string | null;
  cameoSpeaker?: { personaId?: string; name: string } | null;
}

export interface CameoAppearance {
  roomPersonaId: string;
  roomPersonaName: string;
  at: Date | string | number;
  userText?: string | null;
  replyText: string;
}

function toMs(value: Date | string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function squash(text: string | null | undefined): string {
  return typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
}

function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function formatWhen(ms: number, timeZone: string | undefined, withDate: boolean): string {
  const opts: Intl.DateTimeFormatOptions = withDate
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
    : { hour: 'numeric', minute: '2-digit' };
  const build = (tz?: string) =>
    new Intl.DateTimeFormat('en-US', tz ? { ...opts, timeZone: tz } : opts)
      .format(new Date(ms))
      .replace(/[\u202f\u00a0]/g, ' ');
  try {
    return build(timeZone);
  } catch {
    return build(undefined);
  }
}

// ---------------------------------------------------------------- Inbound

const INBOUND_PREFIX =
  '[Your recent private chat with the user in your own room (context only — stay consistent with any promises/jokes from it; do not recite it unprompted): ';

/**
 * Formats up to the last 6 non-divider messages (oldest → newest) from B's own room as a read-only
 * context block `<= 700` chars. Returns `''` when there is nothing usable.
 */
export function formatInboundOwnRoomBlock(
  rows: readonly OwnRoomExcerptRow[] | null | undefined,
  options: { selfName: string; now?: Date | number; maxChars?: number }
): string {
  if (!rows || rows.length === 0) return '';
  const maxChars = Math.min(MAX_INBOUND_OWN_ROOM_CHARS, options.maxChars ?? MAX_INBOUND_OWN_ROOM_CHARS);
  const nowMs = toMs(options.now ?? Date.now()) ?? Date.now();
  const selfName = squash(options.selfName) || 'You';

  let lines: string[] = [];
  for (const row of rows) {
    if (!row || row.kind === 'divider') continue;
    if (row.role !== 'user' && row.role !== 'model') continue;
    const text = squash(row.text);
    if (!text) continue;
    const ms = toMs(row.createdAt);
    if (ms !== null && nowMs - ms > INBOUND_OWN_ROOM_WINDOW_MS) continue;
    const label =
      row.role === 'user' ? 'You' : row.cameoSpeaker?.name ? squash(row.cameoSpeaker.name) : selfName;
    lines.push(`${label}: ${clamp(text, MAX_LINE_CHARS)}`);
  }
  lines = lines.slice(-MAX_INBOUND_OWN_ROOM_MESSAGES);
  if (lines.length === 0) return '';

  const suffix = ']';
  const render = () => `${INBOUND_PREFIX}${lines.join(' | ')}${suffix}`;
  while (lines.length > 1 && render().length > maxChars) lines.shift();
  let out = render();
  if (out.length > maxChars) {
    const room = maxChars - INBOUND_PREFIX.length - suffix.length;
    if (room < 20) return '';
    out = `${INBOUND_PREFIX}${clamp(lines[0], room)}${suffix}`;
  }
  return out;
}

// --------------------------------------------------------------- Outbound

const OUTBOUND_PREFIX =
  '[Recent cameo appearances in other chats (context only — you were actually there; reference naturally if brought up): ';

/**
 * Formats recent cameo appearances by B in OTHER rooms (last 48h, at most 6, newest kept),
 * grouped by room in chronological order. Repeat visits to one room are merged into one group.
 * Returns `''` when nothing falls inside the window.
 */
export function formatOutboundCameoBlock(
  appearances: readonly CameoAppearance[] | null | undefined,
  options: { now?: Date | number; timeZone?: string; maxChars?: number } = {}
): string {
  if (!appearances || appearances.length === 0) return '';
  const maxChars = Math.min(MAX_OUTBOUND_CAMEO_CHARS, options.maxChars ?? MAX_OUTBOUND_CAMEO_CHARS);
  const nowMs = toMs(options.now ?? Date.now()) ?? Date.now();

  interface Entry {
    ms: number;
    roomId: string;
    roomName: string;
    user: string;
    reply: string;
  }
  let entries: Entry[] = [];
  for (const a of appearances) {
    if (!a) continue;
    const ms = toMs(a.at);
    const reply = squash(a.replyText);
    if (ms === null || !reply) continue;
    if (nowMs - ms > OUTBOUND_CAMEO_WINDOW_MS || ms > nowMs + 5 * 60_000) continue;
    entries.push({
      ms,
      roomId: a.roomPersonaId,
      roomName: squash(a.roomPersonaName) || 'another chat',
      user: clamp(squash(a.userText), MAX_PROMPT_CHARS),
      reply: clamp(reply, MAX_LINE_CHARS),
    });
  }
  entries.sort((x, y) => x.ms - y.ms);
  entries = entries.slice(-MAX_OUTBOUND_CAMEO_APPEARANCES);
  if (entries.length === 0) return '';

  const render = (list: Entry[]): string => {
    const order: string[] = [];
    const byRoom = new Map<string, Entry[]>();
    for (const e of list) {
      if (!byRoom.has(e.roomId)) {
        byRoom.set(e.roomId, []);
        order.push(e.roomId);
      }
      byRoom.get(e.roomId)!.push(e);
    }
    const groups = order.map((id) => {
      const g = byRoom.get(id)!;
      const visits = g
        .map((e) => {
          const when = formatWhen(e.ms, options.timeZone, nowMs - e.ms > 12 * 3600_000);
          const prompt = e.user ? `You: "${e.user}" → ` : '';
          return `(${when}) ${prompt}you: "${e.reply}"`;
        })
        .join('; ');
      return `In ${g[0].roomName}'s chat: ${visits}`;
    });
    return `${OUTBOUND_PREFIX}${groups.join(' | ')}]`;
  };

  while (entries.length > 1 && render(entries).length > maxChars) entries.shift();
  const out = render(entries);
  return out.length <= maxChars ? out : `${out.slice(0, maxChars - 2).trimEnd()}…]`;
}

// ------------------------------------------------------------- Local-only

interface LocalCaption {
  speaker?: string;
  text?: string;
  timestamp?: number;
  createdAt?: string;
  kind?: string;
  cameoSpeaker?: { personaId?: string; name: string } | null;
}
interface LocalPersona {
  id: string;
  name: string;
  captions?: readonly LocalCaption[];
}

function captionMs(c: LocalCaption): number | null {
  return toMs(c.createdAt) ?? toMs(c.timestamp);
}

/** Local-only (no DB): derive B's own-room excerpt from in-memory captions. */
export function buildLocalInboundBlock(
  personas: readonly LocalPersona[],
  cameoPersonaId: string,
  options: { now?: Date | number } = {}
): string {
  const self = personas.find((p) => p.id === cameoPersonaId);
  if (!self?.captions) return '';
  const rows: OwnRoomExcerptRow[] = [];
  for (const c of self.captions) {
    if (c.kind === 'divider') continue;
    const role = c.speaker === 'user' ? 'user' : c.speaker === 'model' ? 'model' : null;
    if (!role || typeof c.text !== 'string') continue;
    rows.push({
      role,
      text: c.text,
      createdAt: captionMs(c),
      kind: c.kind,
      cameoSpeaker: c.cameoSpeaker ?? null,
    });
  }
  return formatInboundOwnRoomBlock(rows.slice(-MAX_INBOUND_OWN_ROOM_MESSAGES * 3), {
    selfName: self.name,
    now: options.now,
  });
}

/** Local-only (no DB): derive B's recent cameo appearances in other rooms from in-memory captions. */
export function buildLocalOutboundBlock(
  personas: readonly LocalPersona[],
  personaId: string,
  options: { now?: Date | number; timeZone?: string } = {}
): string {
  const appearances: CameoAppearance[] = [];
  for (const room of personas) {
    if (room.id === personaId || !room.captions) continue;
    const caps = room.captions;
    for (let i = 0; i < caps.length; i += 1) {
      const c = caps[i];
      if (c.kind === 'divider' || c.speaker !== 'model' || c.cameoSpeaker?.personaId !== personaId) {
        continue;
      }
      const at = captionMs(c);
      if (at === null || typeof c.text !== 'string') continue;
      let userText: string | null = null;
      for (let j = i - 1; j >= 0; j -= 1) {
        const p = caps[j];
        if (p.kind === 'divider') continue;
        if (p.speaker === 'user' && typeof p.text === 'string') {
          userText = p.text;
          break;
        }
      }
      appearances.push({
        roomPersonaId: room.id,
        roomPersonaName: room.name,
        at,
        userText,
        replyText: c.text,
      });
    }
  }
  appearances.sort((a, b) => (toMs(a.at) ?? 0) - (toMs(b.at) ?? 0));
  return formatOutboundCameoBlock(appearances, options);
}

/** Sanitizes a client-supplied block (local-only mode): string, known prefix, hard clamp. */
export function sanitizeClientContinuityBlocks(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw.slice(0, 2)) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (
      !trimmed.startsWith(INBOUND_PREFIX.slice(0, 30)) &&
      !trimmed.startsWith(OUTBOUND_PREFIX.slice(0, 30))
    ) {
      continue;
    }
    out.push(clamp(trimmed, MAX_CLIENT_CONTINUITY_BLOCK_CHARS));
  }
  return out;
}
