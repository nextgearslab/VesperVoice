import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildContentDispositionAttachment,
  formatPersonaMarkdownExport,
  formatPersonaMemoryMarkdownExport,
  parseFilenameFromContentDisposition,
  sanitizeMarkdownExportFilename,
  sanitizeMemoryExportFilename,
} from './markdownExport.ts';
import {
  updateMemoryBulletItem,
  updateMemoryItemTextById,
} from './memoryHelpers.ts';
import type { MemoryItem } from './memoryHelpers.ts';
import { diffMemoryItems } from './memoryHistory.ts';

test('sanitizeMarkdownExportFilename cleans unsafe characters, accents, and empty names with timezone date', () => {
  const refDate = '2026-12-19T02:15:00.000Z'; // Dec 18, 2026 in America/New_York
  assert.equal(
    sanitizeMarkdownExportFilename('Aoede / Night Owl?!', refDate, 'America/New_York'),
    'aoede-night-owl-2026-12-18.md'
  );
  assert.equal(
    sanitizeMarkdownExportFilename('../..\\secret:"<name>|\r\n', refDate, 'UTC'),
    'secret-name-2026-12-19.md'
  );
  assert.equal(
    sanitizeMarkdownExportFilename('Café ☕ Buddy', refDate, 'UTC'),
    'cafe-buddy-2026-12-19.md'
  );
  assert.equal(
    sanitizeMarkdownExportFilename('   !!!   ', refDate, 'UTC'),
    'persona-2026-12-19.md'
  );

  const header = buildContentDispositionAttachment('aoede"bad\r\nname.md');
  assert.match(header, /^attachment; filename="[^"\r\n]+\.md"; filename\*=UTF-8''/);
  assert.equal(header.includes('\r'), false);
  assert.equal(header.includes('\n'), false);

  assert.equal(
    parseFilenameFromContentDisposition(
      `attachment; filename="vesper-2026-12-18.md"; filename*=UTF-8''vesper-2026-12-18.md`
    ),
    'vesper-2026-12-18.md'
  );
});

test('formatPersonaMarkdownExport omits empty sections cleanly and defaults to excluding Global/About You', () => {
  const md = formatPersonaMarkdownExport({
    persona: {
      name: 'Gacrux',
      voiceName: 'Gacrux',
      mode: 'live',
    },
    exportedAt: '2026-12-18T21:30:00.000Z',
    timeZone: 'America/New_York',
    aboutYouProfile: {
      name: 'Alex',
      birthdayOrAge: '1999-01-01',
      gender: '',
      location: 'Toronto',
    },
    globalMemoryContent: '- Uses Windows 11 and S25 Ultra',
    personaMemory: { content: '', items: [], updatedAt: null },
    pinnedMessages: [],
    callSummaries: [],
    messages: [],
  });

  assert.match(md, /^# Gacrux\n/);
  assert.match(md, /- \*\*Voice:\*\* Gacrux · \*\*Mode:\*\* Live 1/);
  assert.match(md, /- \*\*Total Messages:\*\* 0/);
  assert.equal(md.includes('## About You'), false);
  assert.equal(md.includes('## Global Memory'), false);
  assert.equal(md.includes('## Persona Memory'), false);
  assert.equal(md.includes('## Pinned Messages'), false);
  assert.equal(md.includes('## Call Journal / Recaps'), false);
  assert.equal(md.includes('## Transcript'), false);
});

test('formatPersonaMarkdownExport includes About You and Global Memory when includeGlobalMemory is true', () => {
  const md = formatPersonaMarkdownExport({
    persona: { name: 'Aoede', voiceName: 'Aoede', mode: 'duplex' },
    exportedAt: '2026-12-18T21:30:00.000Z',
    timeZone: 'America/New_York',
    includeGlobalMemory: true,
    aboutYouProfile: {
      name: 'Alex',
      birthdayOrAge: '1999-01-01',
      gender: '',
      location: 'Toronto',
    },
    globalMemoryContent: '- Uses Windows 11 PC\n- Prefers dark mode',
  });

  assert.match(md, /\*\*Mode:\*\* Duplex 1/);
  assert.match(md, /## About You/);
  assert.match(md, /- \*\*Name:\*\* Alex/);
  assert.match(md, /- \*\*Birthday:\*\* Jan 1, 1999 \(Age: 27\)/);
  assert.match(md, /- \*\*Location:\*\* Toronto/);
  assert.match(md, /## Global Memory/);
  assert.match(md, /- Uses Windows 11 PC/);
  assert.match(md, /- Prefers dark mode/);
});

test('formatPersonaMarkdownExport renders pinned/metadata Persona Memory, Pinned Messages, Call Recaps, and date-grouped Transcript with image & link annotations', () => {
  const personaItems: MemoryItem[] = [
    {
      id: 'm_regular',
      text: 'Testing local Unraid server backups',
      createdAt: '2026-12-16T18:00:00.000Z',
      lastReinforcedAt: '2026-12-16T18:00:00.000Z',
      mentions: 1,
      pinned: false,
    },
    {
      id: 'm_core',
      text: 'Prefers blunt banter over polite filler',
      createdAt: '2026-12-10T15:00:00.000Z',
      lastReinforcedAt: '2026-12-17T22:17:00.000Z',
      mentions: 4,
      pinned: true,
    },
  ];

  const md = formatPersonaMarkdownExport({
    persona: { name: 'Aoede', voiceName: 'Aoede', mode: 'live' },
    exportedAt: '2026-12-18T21:30:00.000Z',
    timeZone: 'America/New_York',
    totalMessageCount: 4203,
    personaMemory: {
      items: personaItems,
      updatedAt: '2026-12-17T22:17:00.000Z',
    },
    pinnedMessages: [
      {
        id: 'msg-2',
        messageId: 'msg-2',
        role: 'model',
        text: 'Never deploy on Friday without checking Docker logs.',
        hasImage: false,
        createdAt: '2026-12-17T21:42:00.000Z',
        pinnedAt: '2026-12-17T21:43:00.000Z',
      },
      {
        id: 'msg-3',
        messageId: 'msg-3',
        role: 'user',
        text: 'Wiring diagram',
        hasImage: true,
        createdAt: '2026-12-18T14:05:00.000Z',
        pinnedAt: '2026-12-18T14:06:00.000Z',
      },
    ],
    callSummaries: [
      {
        id: 'sum-1',
        personaId: 'p-1',
        mode: 'live',
        summary: 'Debugged Docker auto-update script and planned weekend build.',
        durationSeconds: 8880, // 2h 28m
        messageCount: 42,
        createdAt: '2026-12-17T23:00:00.000Z',
        startedAt: '2026-12-17T20:32:00.000Z',
      },
    ],
    messages: [
      {
        id: 'div-1',
        speaker: 'system',
        text: 'New call started (memory loaded)',
        createdAt: '2026-12-17T21:40:00.000Z',
        kind: 'divider',
      },
      {
        id: 'msg-1',
        speaker: 'user',
        text: 'Check this guide https://example.com/docker_(v2)',
        createdAt: '2026-12-17T21:41:00.000Z',
        linkPreview: {
          url: 'https://example.com/docker_(v2)',
          finalUrl: 'https://example.com/docker_(v2)',
          title: 'Docker [Compose] Guide',
          description: 'Fast container tips',
          domain: 'example.com',
          siteName: 'Example Docs',
          kind: 'webpage',
          fetchedAt: '2026-12-17T21:41:00.000Z',
        },
      },
      {
        id: 'msg-2',
        speaker: 'model',
        text: 'Never deploy on Friday without checking Docker logs.',
        createdAt: '2026-12-17T21:42:00.000Z',
      },
      {
        id: 'msg-3',
        speaker: 'user',
        text: 'Wiring diagram',
        createdAt: '2026-12-18T14:05:00.000Z',
        hasImage: true,
        imageThumbnail: 'data:image/jpeg;base64,SHOULD_NEVER_BE_IN_MARKDOWN',
      },
    ],
  });

  // Total message count uses formatted count
  assert.match(md, /- \*\*Total Messages:\*\* 4,203/);

  // Persona Memory: pinned item comes first with [PINNED], ×4, and timestamp; unpinned has no ×1
  const pinnedIdx = md.indexOf('- **[PINNED]** Prefers blunt banter over polite filler *(×4 · Dec 17 · 5:17 PM)*');
  const regularIdx = md.indexOf('- Testing local Unraid server backups *(Dec 16 · 1:00 PM)*');
  assert.ok(pinnedIdx > 0, 'Expected pinned memory item with ×4 and timestamp');
  assert.ok(regularIdx > pinnedIdx, 'Expected pinned item sorted before unpinned item');
  assert.equal(md.includes('×1'), false);

  // Pinned Messages
  assert.match(md, /## Pinned Messages/);
  assert.match(md, /- \*\*Dec 17, 2026 · 4:42 PM — Aoede:\*\* Never deploy on Friday without checking Docker logs\./);
  assert.match(md, /- \*\*Dec 18, 2026 · 9:05 AM — You:\*\* Wiring diagram \[Image attached\]/);

  // Call Journal / Recaps
  assert.match(md, /## Call Journal \/ Recaps/);
  assert.match(md, /- \*\*Dec 17, 2026 · 3:32 PM\*\* · Live 1 · `2h 28m` · 42 turns — Debugged Docker auto-update script and planned weekend build\./);

  // Transcript date groupings, local 24h HH:MM, divider exclusion, image marker, and link preview escaping
  assert.match(md, /## Transcript/);
  assert.match(md, /### Dec 17, 2026/);
  assert.match(md, /### Dec 18, 2026/);
  assert.equal(md.includes('New call started (memory loaded)'), false);
  assert.match(md, /- \*\*\[4:41 PM\] You:\*\* Check this guide https:\/\/example\.com\/docker_\(v2\)/);
  assert.match(
    md,
    / {2}> Link: \[Docker \\\[Compose\\\] Guide\]\(https:\/\/example\.com\/docker_%28v2%29\) · example\.com/
  );
  assert.match(md, /- \*\*\[4:42 PM\] Aoede:\*\* Never deploy on Friday without checking Docker logs\./);
  assert.match(md, /- \*\*\[9:05 AM\] You:\*\* Wiring diagram \[Image attached\]/);
  assert.equal(md.includes('SHOULD_NEVER_BE_IN_MARKDOWN'), false);
});

test('updateMemoryItemTextById preserves all item metadata, trims whitespace/bullets, rejects empty/duplicates, and diffs cleanly for History', () => {
  const initial: MemoryItem[] = [
    {
      id: 'm_keep_meta',
      text: 'Runs Unraid server on old Ryzen rig',
      createdAt: '2026-11-10T10:00:00.000Z',
      lastReinforcedAt: '2026-12-17T19:00:00.000Z',
      mentions: 5,
      pinned: true,
    },
    {
      id: 'm_other',
      text: 'Uses Galaxy S25 Ultra daily',
      createdAt: '2026-12-01T12:00:00.000Z',
      lastReinforcedAt: '2026-12-01T12:00:00.000Z',
      mentions: 2,
      pinned: false,
    },
  ];

  // Empty / whitespace / bullet-only rejected
  const emptyRes = updateMemoryItemTextById(initial, 'm_keep_meta', '   -   \n  ');
  assert.equal(emptyRes.empty, true);
  assert.equal(emptyRes.updated, false);
  assert.deepEqual(emptyRes.items, initial);

  // Unchanged no-op
  const unchangedRes = updateMemoryItemTextById(
    initial,
    'm_keep_meta',
    '  - Runs Unraid server on old Ryzen rig  '
  );
  assert.equal(unchangedRes.unchanged, true);
  assert.equal(unchangedRes.updated, false);

  // Duplicate against another item rejected
  const dupRes = updateMemoryItemTextById(
    initial,
    'm_keep_meta',
    'uses galaxy s25 ultra daily.'
  );
  assert.equal(dupRes.duplicate, true);
  assert.equal(dupRes.updated, false);

  // Valid edit updates ONLY text while keeping id, createdAt, lastReinforcedAt, mentions, pinned intact
  const edited = updateMemoryItemTextById(
    initial,
    'm_keep_meta',
    '  - Runs Unraid server on\n  Ryzen 9 rig  '
  );
  assert.equal(edited.updated, true);
  assert.equal(edited.empty, false);
  assert.equal(edited.duplicate, false);
  assert.deepEqual(edited.items[0], {
    id: 'm_keep_meta',
    text: 'Runs Unraid server on Ryzen 9 rig',
    createdAt: '2026-11-10T10:00:00.000Z',
    lastReinforcedAt: '2026-12-17T19:00:00.000Z',
    mentions: 5,
    pinned: true,
  });
  assert.equal(
    edited.content,
    '- Runs Unraid server on Ryzen 9 rig\n- Uses Galaxy S25 Ultra daily'
  );

  // History diff recognizes this as a single modified bullet (not remove + add)
  const diff = diffMemoryItems(initial, edited.items, { source: 'manual' });
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.modified[0].id, 'm_keep_meta');
  assert.equal(diff.modified[0].before, 'Runs Unraid server on old Ryzen rig');
  assert.equal(diff.modified[0].after, 'Runs Unraid server on Ryzen 9 rig');
});

test('updateMemoryBulletItem updates Global Memory bullet by exact index with trim, empty, unchanged, and duplicate guards', () => {
  const raw = '- Lives in Toronto\n- Works late nights\n- Loves coffee';

  const empty = updateMemoryBulletItem(raw, 1, '   ');
  assert.equal(empty.empty, true);
  assert.equal(empty.updated, false);
  assert.equal(empty.content, raw);

  const unchanged = updateMemoryBulletItem(raw, 1, '- Works late nights');
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.updated, false);

  const dup = updateMemoryBulletItem(raw, 1, 'Loves coffee!');
  assert.equal(dup.duplicate, true);
  assert.equal(dup.updated, false);

  const edited = updateMemoryBulletItem(raw, 1, '  Works  late\nnights on side projects  ');
  assert.equal(edited.updated, true);
  assert.equal(
    edited.content,
    '- Lives in Toronto\n- Works late nights on side projects\n- Loves coffee'
  );
});

test('formatPersonaMarkdownExport includes System Instructions, setup metadata, and Today Arc when provided', () => {
  const md = formatPersonaMarkdownExport({
    persona: {
      id: 'persona-maya',
      name: 'Maya',
      voiceName: 'Callirrhoe',
      mode: 'live',
      groupName: 'Favorites',
      sidebarNote: 'Main hangout buddy',
      thinkingLevel: 'low',
      voiceFx: {
        enabled: true,
        preset: 'custom',
        warmth: 2,
        analog: 15,
        deHarsh: 25,
        air: 1,
        presence: 40,
        room: 10,
        micCharacter: 'broadcast',
      },
      systemInstruction: 'Role & Identity:\nSharp, quick-witted Discord friend.',
    },
    exportedAt: '2026-12-23T19:00:00.000Z',
    timeZone: 'America/New_York',
    todayArc: {
      personaId: 'persona-maya',
      wakingDayStartedAt: '2026-12-23T16:00:00.000Z',
      lastActivityAt: '2026-12-23T18:30:00.000Z',
      lastSummarizedMessageId: 'm-99',
      lastSummarizedCreatedAt: '2026-12-23T18:30:00.000Z',
      updatedAt: '2026-12-23T18:30:00.000Z',
      beats: [
        {
          id: 'beat-1',
          timeLabel: '11:00 AM–1:30 PM',
          startedAt: '2026-12-23T16:00:00.000Z',
          endedAt: '2026-12-23T18:30:00.000Z',
          summary: 'Brainstormed backup integrity and tested Living Memory exports.',
          turnCount: 24,
          createdAt: '2026-12-23T18:30:00.000Z',
        },
      ],
    },
  });

  assert.match(md, /\*\*Group:\*\* Favorites · \*\*Thinking:\*\* Low · \*\*Voice FX:\*\* Custom/);
  assert.match(md, /- \*\*Note:\*\* Main hangout buddy/);
  assert.match(md, /## System Instructions\n\nRole & Identity:\nSharp, quick-witted Discord friend\./);
  assert.match(md, /## Today's Arc\n\n- \*\*\[11:00 AM–1:30 PM\]\*\* Brainstormed backup integrity/);
});

test('formatPersonaMemoryMarkdownExport and sanitizeMemoryExportFilename export Living Memory without chat transcript', () => {
  const filename = sanitizeMemoryExportFilename(
    'Maya / Main',
    '2026-12-23T19:00:00.000Z',
    'America/New_York'
  );
  assert.equal(filename, 'maya-main-memory-2026-12-23.md');

  const jsonHeader = buildContentDispositionAttachment('vesper-backup-all-2026-12-23', '.json');
  assert.match(jsonHeader, /^attachment; filename="vesper-backup-all-2026-12-23\.json"/);

  const md = formatPersonaMemoryMarkdownExport({
    persona: {
      id: 'persona-maya',
      name: 'Maya',
      voiceName: 'Callirrhoe',
      mode: 'live',
    },
    exportedAt: '2026-12-23T19:00:00.000Z',
    timeZone: 'America/New_York',
    includeGlobalMemory: true,
    aboutYouProfile: {
      name: 'Noah',
      birthdayOrAge: '',
      gender: '',
      location: 'Toronto',
    },
    globalMemoryContent: '- Uses Windows 11',
    personaMemory: {
      content: '- Loves late-night banter',
      items: [
        {
          id: 'pm-1',
          text: 'Loves late-night banter',
          createdAt: '2026-12-10T10:00:00.000Z',
          lastReinforcedAt: '2026-12-23T15:00:00.000Z',
          mentions: 3,
          pinned: true,
        },
      ],
      updatedAt: '2026-12-23T15:00:00.000Z',
    },
    todayArc: {
      personaId: 'persona-maya',
      wakingDayStartedAt: '2026-12-23T16:00:00.000Z',
      lastActivityAt: '2026-12-23T18:30:00.000Z',
      lastSummarizedMessageId: 'm-1',
      lastSummarizedCreatedAt: '2026-12-23T18:30:00.000Z',
      updatedAt: '2026-12-23T18:30:00.000Z',
      beats: [
        {
          id: 'beat-1',
          timeLabel: '1:00–1:30 PM',
          startedAt: '2026-12-23T18:00:00.000Z',
          endedAt: '2026-12-23T18:30:00.000Z',
          summary: 'Checked memory export format.',
          turnCount: 10,
          createdAt: '2026-12-23T18:30:00.000Z',
        },
      ],
    },
    callSummaries: [
      {
        id: 'cs-1',
        personaId: 'persona-maya',
        mode: 'live',
        summary: 'Discussed backup reliability.',
        durationSeconds: 600,
        messageCount: 14,
        createdAt: '2026-12-22T20:00:00.000Z',
      },
    ],
  });

  assert.match(md, /^# Maya — Living Memory\n/);
  assert.equal(md.includes('## Transcript'), false);
  assert.equal(md.includes('Total Messages'), false);
  assert.match(md, /## Persona Memory/);
  assert.match(md, /\*\*\[PINNED\]\*\* Loves late-night banter/);
  assert.match(md, /## Today's Arc/);
  assert.match(md, /## Call Journal \/ Recaps/);
  assert.match(md, /## About You/);
  assert.match(md, /## Global Memory/);
});
