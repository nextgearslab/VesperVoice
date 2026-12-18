export type ComposerSlashCommand =
  | {
      type: 'mem';
      command: '/mem' | '/pin-mem';
      fact: string;
    }
  | {
      type: 'mem_empty';
      command: '/mem' | '/pin-mem';
    }
  | {
      type: 'global';
      fact: string;
    }
  | {
      type: 'global_empty';
    }
  | {
      type: 'help';
    };

export interface ComposerSlashHint {
  command: '/mem' | '/global' | '/help';
  usage: string;
  description: string;
  insertText: string;
}

const MEM_COMMAND_PATTERN = /^\/(mem|pin-mem)(?:\s+([\s\S]*))?$/i;
const GLOBAL_COMMAND_PATTERN = /^\/global(?:\s+([\s\S]*))?$/i;
const HELP_COMMAND_PATTERN = /^\/help\s*$/i;

/**
 * Parses exact composer slash commands without hijacking normal text, paths, or URLs.
 * Supported exact command prefixes:
 * - `/mem <fact>` (alias `/pin-mem <fact>`): pins `<fact>` to the viewed persona's memory
 * - `/global <fact>`: appends `<fact>` to Global Memory
 * - `/help`: lists available composer slash commands
 *
 * Unknown `/word` strings, filesystem paths (`/usr/bin`), and normal text return `null`.
 */
export function parseComposerSlashCommand(rawText: string): ComposerSlashCommand | null {
  if (typeof rawText !== 'string') return null;
  const trimmedStart = rawText.trimStart();
  if (!trimmedStart.startsWith('/')) return null;

  if (HELP_COMMAND_PATTERN.test(trimmedStart)) {
    return { type: 'help' };
  }

  const memMatch = MEM_COMMAND_PATTERN.exec(trimmedStart);
  if (memMatch) {
    const command: '/mem' | '/pin-mem' =
      memMatch[1].toLowerCase() === 'pin-mem' ? '/pin-mem' : '/mem';
    const fact = (memMatch[2] ?? '').replace(/\s+/g, ' ').trim();
    if (!fact) {
      return { type: 'mem_empty', command };
    }
    return { type: 'mem', command, fact };
  }

  const globalMatch = GLOBAL_COMMAND_PATTERN.exec(trimmedStart);
  if (globalMatch) {
    const fact = (globalMatch[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!fact) {
      return { type: 'global_empty' };
    }
    return { type: 'global', fact };
  }

  return null;
}

/**
 * Returns unobtrusive slash-command autocomplete/hint pills strictly when the composer
 * draft begins with `/mem`, `/pin-mem`, `/global`, or a `/h` prefix of `/help`.
 * Never shows for an empty composer, bare `/`, paths, or unrelated `/word` text.
 */
export function getComposerSlashCommandHints(
  draftText: string,
  personaName?: string
): ComposerSlashHint[] {
  if (typeof draftText !== 'string') return [];
  const trimmedStart = draftText.trimStart();
  if (!trimmedStart.startsWith('/')) return [];

  const firstToken = trimmedStart.split(/\s+/, 1)[0].toLowerCase();
  const safePersona = personaName?.trim() ? personaName.trim() : 'persona';

  const memHint: ComposerSlashHint = {
    command: '/mem',
    usage: '/mem <fact>',
    description: `Pin to ${safePersona}'s memory (no API call)`,
    insertText: '/mem ',
  };

  const globalHint: ComposerSlashHint = {
    command: '/global',
    usage: '/global <fact>',
    description: 'Add to Global Memory (no API call)',
    insertText: '/global ',
  };

  const helpHint: ComposerSlashHint = {
    command: '/help',
    usage: '/help',
    description: 'List slash commands',
    insertText: '/help',
  };

  if (firstToken === '/mem' || firstToken === '/pin-mem') {
    return [memHint];
  }

  if (firstToken === '/global') {
    return [globalHint];
  }

  if (
    firstToken === '/h' ||
    firstToken === '/he' ||
    firstToken === '/hel' ||
    firstToken === '/help'
  ) {
    return [helpHint, memHint, globalHint];
  }

  return [];
}
