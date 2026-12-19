import { formatMessageCount } from './captions.ts';
import type { CaptionCameoSpeaker, CaptionSpeaker } from './captions.ts';
import { sanitizeCaptionLinkPreview } from './linkPreview.ts';
import type { CaptionLinkPreview } from './linkPreview.ts';
import {
  formatBirthdayFact,
  formatCallJournalDuration,
  formatCallSummaryModeLabel,
  formatMemoryItemDisplayMeta,
  hasAboutYouProfileContent,
  isValidIanaTimeZone,
  parseMemoryBulletItems,
  resolveMemoryItems,
  sanitizeAboutYouProfile,
  sortMemoryItemsForDisplay,
} from './memoryHelpers.ts';
import type {
  AboutYouProfile,
  CallSummaryEntry,
  MemoryItem,
} from './memoryHelpers.ts';
import type { PinnedMessageEntry } from './pinnedMessages.ts';

export interface PersonaMarkdownExportMessage {
  id?: string;
  speaker: CaptionSpeaker;
  text: string;
  createdAt?: string | null;
  timestamp?: number;
  hasImage?: boolean;
  imageThumbnail?: string | null;
  imageFullUrl?: string | null;
  inputMode?: 'voice' | 'text' | null;
  interrupted?: boolean;
  grounded?: boolean;
  linkPreview?: CaptionLinkPreview | null;
  cameoSpeaker?: CaptionCameoSpeaker | null;
  kind?: 'message' | 'divider';
}

export interface PersonaMarkdownExportInput {
  persona: {
    id?: string;
    name: string;
    voiceName?: string | null;
    mode?: 'live' | 'duplex' | string | null;
  };
  exportedAt?: Date | string | number | null;
  timeZone?: string;
  totalMessageCount?: number;
  includeGlobalMemory?: boolean;
  aboutYouProfile?: AboutYouProfile | null;
  globalMemoryContent?: string | null;
  personaMemory?: {
    content?: string | null;
    items?: MemoryItem[] | null;
    updatedAt?: string | null;
  } | null;
  pinnedMessages?: PinnedMessageEntry[] | null;
  callSummaries?: CallSummaryEntry[] | null;
  messages?: PersonaMarkdownExportMessage[] | null;
}

function resolveValidDate(input?: Date | string | number | null): Date | null {
  if (input === null || input === undefined) return null;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isFinite(date.getTime()) ? date : null;
}

function resolveSafeZone(timeZone?: string): string | undefined {
  if (!timeZone || typeof timeZone !== 'string') return undefined;
  const trimmed = timeZone.trim();
  return trimmed && isValidIanaTimeZone(trimmed) ? trimmed : undefined;
}

function normalizeFormattedSpaces(value: string): string {
  return value.replace(/[\u00a0\u202f]+/g, ' ').trim();
}

function formatDateInZone(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string
): string {
  const safeZone = resolveSafeZone(timeZone);
  try {
    return normalizeFormattedSpaces(
      new Intl.DateTimeFormat('en-US', safeZone ? { ...options, timeZone: safeZone } : options).format(
        date
      )
    );
  } catch {
    return normalizeFormattedSpaces(new Intl.DateTimeFormat('en-US', options).format(date));
  }
}

function getDateStampYmd(date: Date, timeZone?: string): string {
  const safeZone = resolveSafeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      ...(safeZone ? { timeZone: safeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const yyyy = parts.find((p) => p.type === 'year')?.value;
    const mm = parts.find((p) => p.type === 'month')?.value;
    const dd = parts.find((p) => p.type === 'day')?.value;
    if (yyyy && mm && dd) {
      return `${yyyy}-${mm}-${dd}`;
    }
  } catch {
    // Fall back to local date parts below
  }
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatLocal24HourTime(date: Date, timeZone?: string): string {
  const safeZone = resolveSafeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      ...(safeZone ? { timeZone: safeZone } : {}),
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      hourCycle: 'h23',
    }).formatToParts(date);
    let hh = parts.find((p) => p.type === 'hour')?.value ?? '';
    const mm = parts.find((p) => p.type === 'minute')?.value ?? '';
    if (hh === '24') hh = '00';
    if (hh && mm) {
      return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
    }
  } catch {
    // Fall back to local Date methods below
  }
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function formatFullDateTimeLabel(date: Date, timeZone?: string): string {
  const datePart = formatDateInZone(
    date,
    { month: 'short', day: 'numeric', year: 'numeric' },
    timeZone
  );
  const timePart = formatDateInZone(
    date,
    { hour: 'numeric', minute: '2-digit' },
    timeZone
  );
  return `${datePart} · ${timePart}`;
}

function formatDateHeading(date: Date, timeZone?: string): string {
  return formatDateInZone(date, { month: 'short', day: 'numeric', year: 'numeric' }, timeZone);
}

function sanitizeInlineHeadingText(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || fallback;
}

function escapeMarkdownLinkLabel(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([\\[\]])/g, '\\$1');
}

function sanitizeMarkdownLinkUrl(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/\s+/g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

function normalizeMessageMultilineText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  const lines = normalized.split('\n');
  if (lines.length === 1) return lines[0];
  return lines
    .map((line, idx) => (idx === 0 ? line : line.length > 0 ? `  ${line}` : ''))
    .join('\n');
}

function resolveMessageDate(msg: PersonaMarkdownExportMessage): Date | null {
  if (msg.createdAt) {
    const parsed = resolveValidDate(msg.createdAt);
    if (parsed) return parsed;
  }
  if (typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp) && msg.timestamp > 0) {
    return new Date(msg.timestamp);
  }
  return null;
}

function isExportableMessage(msg: PersonaMarkdownExportMessage): boolean {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.kind === 'divider' || msg.speaker === 'system') return false;
  if (msg.speaker !== 'user' && msg.speaker !== 'model') return false;
  const hasImage = Boolean(msg.hasImage || msg.imageThumbnail || msg.imageFullUrl);
  const hasText = typeof msg.text === 'string' && msg.text.trim().length > 0;
  return hasText || hasImage;
}

/**
 * Produces a safe, cross-platform `.md` filename (e.g. `vesper-aoede-2026-12-18.md`),
 * stripping path separators, quotes, control chars, and reserved Windows characters.
 */
export function sanitizeMarkdownExportFilename(
  personaName: string,
  now?: Date | string | number | null,
  timeZone?: string
): string {
  const refDate = resolveValidDate(now) ?? new Date();
  const normalized = (typeof personaName === 'string' ? personaName : '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60)
    .replace(/-+$/g, '');

  const slug = normalized || 'persona';
  const dateStamp = getDateStampYmd(refDate, timeZone);
  return `${slug}-${dateStamp}.md`;
}

/**
 * Builds an injection-safe RFC 6266 `Content-Disposition: attachment` header value.
 */
export function buildContentDispositionAttachment(filename: string): string {
  const cleaned = filename
    .replace(/[\r\n\x00-\x1f\x7f"/\\]+/g, '')
    .trim();
  const safeName = cleaned.toLowerCase().endsWith('.md')
    ? cleaned
    : `${cleaned || 'persona-export'}.md`;
  const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

/**
 * Safely extracts a suggested filename from a server `Content-Disposition` header.
 */
export function parseFilenameFromContentDisposition(
  headerValue: string | null | undefined
): string | null {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;
  const utf8Match = headerValue.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim()).replace(/[/\\:*?"<>|\r\n\x00-\x1f]/g, '');
      if (decoded.trim()) return decoded.trim();
    } catch {
      // Fall through to plain filename match
    }
  }
  const plainMatch = headerValue.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  if (plainMatch?.[1]) {
    const cleaned = plainMatch[1].trim().replace(/[/\\:*?"<>|\r\n\x00-\x1f]/g, '');
    if (cleaned) return cleaned;
  }
  return null;
}

/**
 * Compiles a clean, human-readable Markdown dossier for a single persona.
 * Pure and DB-free so the Express backend and local-only client fallback share one formatter.
 */
export function formatPersonaMarkdownExport(input: PersonaMarkdownExportInput): string {
  const personaName = sanitizeInlineHeadingText(input.persona?.name ?? '', 'Persona');
  const voiceName = sanitizeInlineHeadingText(input.persona?.voiceName ?? '', 'Default');
  const modeLabel = input.persona?.mode === 'duplex' ? 'Duplex 1' : 'Live 1';
  const exportedDate = resolveValidDate(input.exportedAt) ?? new Date();
  const safeZone = resolveSafeZone(input.timeZone);

  const exportableMessages = Array.isArray(input.messages)
    ? input.messages.filter(isExportableMessage)
    : [];

  const totalCount = Math.max(
    exportableMessages.length,
    typeof input.totalMessageCount === 'number' && Number.isFinite(input.totalMessageCount)
      ? Math.max(0, Math.floor(input.totalMessageCount))
      : 0
  );

  const sections: string[] = [];

  // 1. Header
  const headerLines = [
    `# ${personaName}`,
    '',
    `- **Voice:** ${voiceName} · **Mode:** ${modeLabel}`,
    `- **Exported:** ${formatFullDateTimeLabel(exportedDate, safeZone)}`,
    `- **Total Messages:** ${formatMessageCount(totalCount)}`,
  ];
  sections.push(headerLines.join('\n'));

  // 2. Optional About You & Global Memory (only when explicitly requested)
  if (input.includeGlobalMemory === true) {
    const cleanProfile = sanitizeAboutYouProfile(input.aboutYouProfile);
    if (hasAboutYouProfileContent(cleanProfile)) {
      const profileLines: string[] = ['## About You', ''];
      if (cleanProfile.name) {
        profileLines.push(`- **Name:** ${cleanProfile.name}`);
      }
      if (cleanProfile.birthdayOrAge) {
        const bday = formatBirthdayFact(cleanProfile.birthdayOrAge, exportedDate, safeZone);
        if (bday) {
          profileLines.push(`- **${bday.label}:** ${bday.value}`);
        } else {
          profileLines.push(`- **Birthday:** ${cleanProfile.birthdayOrAge}`);
        }
      }
      if (cleanProfile.gender) {
        profileLines.push(`- **Gender:** ${cleanProfile.gender}`);
      }
      if (cleanProfile.location) {
        profileLines.push(`- **Location:** ${cleanProfile.location}`);
      }
      sections.push(profileLines.join('\n'));
    }

    const globalBullets = parseMemoryBulletItems(input.globalMemoryContent);
    if (globalBullets.length > 0) {
      const globalLines = ['## Global Memory', '', ...globalBullets.map((item) => `- ${item}`)];
      sections.push(globalLines.join('\n'));
    }
  }

  // 3. Persona Memory (structured items with [PINNED], ×N mentions, and timestamps)
  const resolvedPersonaItems = input.personaMemory
    ? sortMemoryItemsForDisplay(
        resolveMemoryItems(
          input.personaMemory.items,
          input.personaMemory.content,
          input.personaMemory.updatedAt
        )
      )
    : [];

  if (resolvedPersonaItems.length > 0) {
    const memLines = ['## Persona Memory', ''];
    for (const item of resolvedPersonaItems) {
      const prefix = item.pinned ? '**[PINNED]** ' : '';
      const meta = formatMemoryItemDisplayMeta(item, exportedDate, safeZone);
      const metaParts: string[] = [];
      if (item.mentions > 1) {
        metaParts.push(`×${item.mentions}`);
      }
      if (meta.compactLabel) {
        metaParts.push(meta.compactLabel);
      }
      const metaSuffix = metaParts.length > 0 ? ` *(${metaParts.join(' · ')})*` : '';
      memLines.push(`- ${prefix}${item.text}${metaSuffix}`);
    }
    sections.push(memLines.join('\n'));
  }

  // 4. Pinned Messages
  const pinnedList = Array.isArray(input.pinnedMessages)
    ? input.pinnedMessages.filter(
        (pin) => pin && (pin.text.trim().length > 0 || pin.hasImage)
      )
    : [];

  if (pinnedList.length > 0) {
    const pinLines = ['## Pinned Messages', ''];
    for (const pin of pinnedList) {
      const pinDate = resolveValidDate(pin.createdAt) ?? resolveValidDate(pin.pinnedAt);
      const dateStr = pinDate ? formatFullDateTimeLabel(pinDate, safeZone) : 'Unknown date';
      const speakerLabel = pin.role === 'user' ? 'You' : personaName;
      const bodyText = normalizeMessageMultilineText(pin.text);
      const imageTag = pin.hasImage ? '[Image attached]' : '';
      const combined =
        bodyText && imageTag ? `${bodyText} ${imageTag}` : bodyText || imageTag;
      pinLines.push(`- **${dateStr} — ${speakerLabel}:** ${combined}`);
    }
    sections.push(pinLines.join('\n'));
  }

  // 5. Call Journal / Recaps
  const validSummaries = Array.isArray(input.callSummaries)
    ? input.callSummaries.filter((entry) => entry && entry.summary.trim().length > 0)
    : [];

  if (validSummaries.length > 0) {
    const recapLines = ['## Call Journal / Recaps', ''];
    for (const summary of validSummaries) {
      const recapDate = resolveValidDate(summary.startedAt ?? summary.createdAt);
      const dateStr = recapDate ? formatFullDateTimeLabel(recapDate, safeZone) : 'Unknown date';
      const recapMode = formatCallSummaryModeLabel(summary.mode);
      const durationBadge = formatCallJournalDuration(summary.durationSeconds);
      const metaParts = [`**${dateStr}**`, recapMode];
      if (durationBadge) {
        metaParts.push(`\`${durationBadge}\``);
      }
      if (summary.messageCount > 0) {
        metaParts.push(
          `${formatMessageCount(summary.messageCount)} ${summary.messageCount === 1 ? 'turn' : 'turns'}`
        );
      }
      const cleanSummary = summary.summary.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      recapLines.push(`- ${metaParts.join(' · ')} — ${cleanSummary}`);
    }
    sections.push(recapLines.join('\n'));
  }

  // 6. Full Transcript grouped chronologically by local date heading
  if (exportableMessages.length > 0) {
    const transcriptLines = ['## Transcript'];
    let currentDayKey: string | null = null;

    for (const msg of exportableMessages) {
      const msgDate = resolveMessageDate(msg);
      const dayKey = msgDate ? getDateStampYmd(msgDate, safeZone) : 'unknown';
      if (dayKey !== currentDayKey) {
        currentDayKey = dayKey;
        const heading = msgDate ? formatDateHeading(msgDate, safeZone) : 'Undated';
        transcriptLines.push('', `### ${heading}`, '');
      }

      const timeStr = msgDate ? formatLocal24HourTime(msgDate, safeZone) : '--:--';
      const speakerLabel =
        msg.speaker === 'user'
          ? 'You'
          : msg.cameoSpeaker?.name
            ? sanitizeInlineHeadingText(msg.cameoSpeaker.name, personaName)
            : personaName;
      const bodyText = normalizeMessageMultilineText(msg.text);
      const hasImage = Boolean(msg.hasImage || msg.imageThumbnail || msg.imageFullUrl);
      const imageMarker = hasImage ? '[Image attached]' : '';
      const combinedText =
        bodyText && imageMarker ? `${bodyText} ${imageMarker}` : bodyText || imageMarker;

      transcriptLines.push(`- **[${timeStr}] ${speakerLabel}:** ${combinedText}`);

      const cleanPreview = sanitizeCaptionLinkPreview(msg.linkPreview);
      if (cleanPreview) {
        const title = escapeMarkdownLinkLabel(cleanPreview.title || cleanPreview.domain || cleanPreview.url);
        const safeUrl = sanitizeMarkdownLinkUrl(cleanPreview.url);
        const domainSuffix =
          cleanPreview.domain && !title.toLowerCase().includes(cleanPreview.domain.toLowerCase())
            ? ` · ${cleanPreview.domain}`
            : '';
        transcriptLines.push(`  > Link: [${title}](${safeUrl})${domainSuffix}`);
      }
    }

    sections.push(transcriptLines.join('\n'));
  }

  return `${sections.join('\n\n')}\n`;
}
