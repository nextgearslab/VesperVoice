/**
 * Bidirectional Cross-Room Cameo Continuity — pure, read-only prompt-context helpers.
 *
 * Inbound  (`@B` enters room A): B sees a short excerpt of its OWN room's recent chat.
 * Outbound (user talks to B in B's own room OR `@B` enters room C): B sees its recent
 * cameo appearances in OTHER rooms (with optional immediate non-cameo host reaction).
 *
 * Nothing here persists or mutates anything; output strings live only inside a transient
 * `systemInstruction`.
 */

export const MAX_INBOUND_OWN_ROOM_MESSAGES = 6;
export const MAX_INBOUND_OWN_ROOM_CHARS = 700;
export const INBOUND_OWN_ROOM_WINDOW_MS = 24 * 60 * 60 * 1000;

export const MAX_OUTBOUND_CAMEO_APPEARANCES = 6;
export const MAX_OUTBOUND_CAMEO_CHARS = 1_600;
export const OUTBOUND_CAMEO_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Hard cap for a client-supplied continuity block in local-only mode. */
export const MAX_CLIENT_CONTINUITY_BLOCK_CHARS = 1_600;

const MAX_INBOUND_LINE_CHARS = 140;
export const MAX_OUTBOUND_PROMPT_CHARS = 140;
export const MAX_OUTBOUND_REPLY_CHARS = 280;
export const MAX_OUTBOUND_HOST_FOLLOWUP_CHARS = 180;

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
  /** Optional immediate non-cameo reply from the host persona after this cameo turn. */
  hostFollowUpText?: string | null;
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

/** Formats a compact relative age label (e.g. `just now`, `5m ago`, `3h ago`, `1d ago`). */
export function formatRelativeCameoAge(eventMs: number, nowMs: number): string {
  const diffMs = Math.max(0, nowMs - eventMs);
  if (diffMs < 60_000) return 'just now';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}h ago`;
  return `${Math.floor(diffMs / 86_400_000)}d ago`;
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
  const maxChars = Math.min(
    MAX_INBOUND_OWN_ROOM_CHARS,
    options.maxChars ?? MAX_INBOUND_OWN_ROOM_CHARS
  );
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
      row.role === 'user'
        ? 'You'
        : row.cameoSpeaker?.name
          ? squash(row.cameoSpeaker.name)
          : selfName;
    lines.push(`${label}: ${clamp(text, MAX_INBOUND_LINE_CHARS)}`);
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

export const OUTBOUND_HEADER = '[RECENT CAMEO APPEARANCES IN OTHER CHATS — CONTEXT ONLY]';
const LEGACY_OUTBOUND_PREFIX = '[Recent cameo appearances in other chats';
const OUTBOUND_INTRO =
  'You actually joined these chats recently (even if this private DM has been quiet longer). Do not recite this unprompted, and never deny having said these things if the user brings them up or reacts to them.';

export interface FormatOutboundCameoOptions {
  now?: Date | number;
  timeZone?: string;
  maxChars?: number;
  /** Excludes appearances from a room whose rolling thread is already included (Cameo → Cameo). */
  excludeRoomPersonaId?: string | null;
  /** Private DM last message timestamp — adds an explicit recency note when a cameo is newer. */
  lastPrivateDmAt?: Date | string | number | null;
}

/**
 * Formats recent cameo appearances by B in OTHER rooms (last 48h, at most 6, newest kept),
 * grouped by room in chronological order with relative age labels and optional immediate
 * non-cameo host reaction. Always preserves the newest event (clamped if needed).
 * Returns `''` when nothing falls inside the window.
 */
export function formatOutboundCameoBlock(
  appearances: readonly CameoAppearance[] | null | undefined,
  options: FormatOutboundCameoOptions = {}
): string {
  if (!appearances || appearances.length === 0) return '';
  const maxChars = Math.min(
    MAX_OUTBOUND_CAMEO_CHARS,
    options.maxChars ?? MAX_OUTBOUND_CAMEO_CHARS
  );
  const nowMs = toMs(options.now ?? Date.now()) ?? Date.now();
  const excludedRoomId = options.excludeRoomPersonaId?.trim() || null;
  const lastPrivateDmMs = toMs(options.lastPrivateDmAt);

  interface Entry {
    ms: number;
    roomId: string;
    roomName: string;
    user: string;
    reply: string;
    hostFollowUp: string;
  }

  let entries: Entry[] = [];
  for (const a of appearances) {
    if (!a) continue;
    if (excludedRoomId && a.roomPersonaId === excludedRoomId) continue;
    const ms = toMs(a.at);
    const reply = squash(a.replyText);
    if (ms === null || !reply) continue;
    if (nowMs - ms > OUTBOUND_CAMEO_WINDOW_MS || ms > nowMs + 5 * 60_000) continue;
    entries.push({
      ms,
      roomId: a.roomPersonaId,
      roomName: squash(a.roomPersonaName) || 'another chat',
      user: clamp(squash(a.userText), MAX_OUTBOUND_PROMPT_CHARS),
      reply: clamp(reply, MAX_OUTBOUND_REPLY_CHARS),
      hostFollowUp: clamp(squash(a.hostFollowUpText), MAX_OUTBOUND_HOST_FOLLOWUP_CHARS),
    });
  }
  entries.sort((x, y) => x.ms - y.ms);
  entries = entries.slice(-MAX_OUTBOUND_CAMEO_APPEARANCES);
  if (entries.length === 0) return '';

  const newestMs = entries[entries.length - 1].ms;
  const recencyNote =
    lastPrivateDmMs !== null && newestMs > lastPrivateDmMs
      ? `Your latest appearance (${formatRelativeCameoAge(newestMs, nowMs)}) happened AFTER your older private DM messages above.`
      : '';

  const headerLines = [OUTBOUND_HEADER, OUTBOUND_INTRO];
  if (recencyNote) headerLines.push(recencyNote);
  const header = headerLines.join('\n');

  const formatEntryLine = (e: Entry): string => {
    const age = formatRelativeCameoAge(e.ms, nowMs);
    const when = formatWhen(e.ms, options.timeZone, nowMs - e.ms > 12 * 3_600_000);
    const parts = [`- In ${e.roomName}'s chat (${age}, ${when}):`];
    if (e.user) parts.push(`  User: "${e.user}"`);
    parts.push(`  You: "${e.reply}"`);
    if (e.hostFollowUp) parts.push(`  ${e.roomName} reacted: "${e.hostFollowUp}"`);
    return parts.join('\n');
  };

  const render = (list: Entry[]): string => `${header}\n${list.map(formatEntryLine).join('\n')}`;

  // Drop oldest events first so the newest cameo appearance is always preserved.
  while (entries.length > 1 && render(entries).length > maxChars) {
    entries.shift();
  }

  let out = render(entries);
  if (out.length > maxChars) {
    // Preserve the single newest event cleanly by progressively shrinking its variable fields.
    const latest = { ...entries[0] };
    const minimalPrefix = `${header}\n`;
    if (minimalPrefix.length >= maxChars - 30) {
      return clamp(out, maxChars);
    }
    while (render([latest]).length > maxChars && latest.hostFollowUp.length > 0) {
      if (latest.hostFollowUp.length <= 24) {
        latest.hostFollowUp = '';
      } else {
        latest.hostFollowUp = clamp(latest.hostFollowUp, Math.floor(latest.hostFollowUp.length * 0.7));
      }
    }
    while (render([latest]).length > maxChars && latest.user.length > 0) {
      if (latest.user.length <= 20) {
        latest.user = '';
      } else {
        latest.user = clamp(latest.user, Math.floor(latest.user.length * 0.7));
      }
    }
    if (render([latest]).length > maxChars) {
      const overhead = render([{ ...latest, reply: '' }]).length;
      const roomForReply = maxChars - overhead;
      if (roomForReply >= 8) {
        latest.reply = clamp(latest.reply, roomForReply);
      } else {
        return clamp(render([latest]), maxChars);
      }
    }
    out = render([latest]);
    if (out.length > maxChars) {
      out = clamp(out, maxChars);
    }
  }
  return out;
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

/**
 * Local-only (no DB): derive B's recent cameo appearances in other rooms from in-memory captions,
 * mirroring the DB lateral queries (preceding user prompt + optional immediate non-cameo host reaction).
 */
export function buildLocalOutboundBlock(
  personas: readonly LocalPersona[],
  personaId: string,
  options: FormatOutboundCameoOptions = {}
): string {
  const excludedRoomId = options.excludeRoomPersonaId?.trim() || null;
  const appearances: CameoAppearance[] = [];
  for (const room of personas) {
    if (room.id === personaId || (excludedRoomId && room.id === excludedRoomId) || !room.captions) {
      continue;
    }
    const caps = room.captions;
    for (let i = 0; i < caps.length; i += 1) {
      const c = caps[i];
      if (
        c.kind === 'divider' ||
        c.speaker !== 'model' ||
        c.cameoSpeaker?.personaId !== personaId
      ) {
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

      // Skip sibling cameo replies on multi-mention turns; stop at the next user turn.
      let hostFollowUpText: string | null = null;
      for (let k = i + 1; k < caps.length; k += 1) {
        const n = caps[k];
        if (n.kind === 'divider') continue;
        if (n.speaker === 'user') break;
        if (n.speaker === 'model' && !n.cameoSpeaker && typeof n.text === 'string') {
          hostFollowUpText = n.text;
          break;
        }
      }

      appearances.push({
        roomPersonaId: room.id,
        roomPersonaName: room.name,
        at,
        userText,
        replyText: c.text,
        hostFollowUpText,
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
      !trimmed.startsWith(OUTBOUND_HEADER) &&
      !trimmed.startsWith(LEGACY_OUTBOUND_PREFIX)
    ) {
      continue;
    }
    out.push(clamp(trimmed, MAX_CLIENT_CONTINUITY_BLOCK_CHARS));
  }
  return out;
}
