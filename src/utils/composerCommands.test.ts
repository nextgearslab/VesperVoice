import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getComposerSlashCommandHints,
  parseComposerSlashCommand,
} from './composerCommands.ts';

test('parseComposerSlashCommand parses /mem, /pin-mem, /global, and /help cleanly', () => {
  assert.deepEqual(parseComposerSlashCommand('/mem Prefers dark roast coffee'), {
    type: 'mem',
    command: '/mem',
    fact: 'Prefers dark roast coffee',
  });

  assert.deepEqual(parseComposerSlashCommand('  /PIN-MEM   Works night shifts  '), {
    type: 'mem',
    command: '/pin-mem',
    fact: 'Works night shifts',
  });

  assert.deepEqual(parseComposerSlashCommand('/global Lives in Austin, TX'), {
    type: 'global',
    fact: 'Lives in Austin, TX',
  });

  assert.deepEqual(parseComposerSlashCommand('/help'), { type: 'help' });
  assert.deepEqual(parseComposerSlashCommand('  /HELP   '), { type: 'help' });
});

test('parseComposerSlashCommand returns empty-usage variants for bare /mem and /global', () => {
  assert.deepEqual(parseComposerSlashCommand('/mem'), {
    type: 'mem_empty',
    command: '/mem',
  });
  assert.deepEqual(parseComposerSlashCommand('/mem    '), {
    type: 'mem_empty',
    command: '/mem',
  });
  assert.deepEqual(parseComposerSlashCommand('/pin-mem'), {
    type: 'mem_empty',
    command: '/pin-mem',
  });
  assert.deepEqual(parseComposerSlashCommand('/global   '), {
    type: 'global_empty',
  });
});

test('parseComposerSlashCommand never hijacks unknown /words, paths, URLs, or normal text', () => {
  assert.equal(parseComposerSlashCommand(''), null);
  assert.equal(parseComposerSlashCommand('hello /mem not at start'), null);
  assert.equal(parseComposerSlashCommand('/usr/local/bin/node'), null);
  assert.equal(parseComposerSlashCommand('/api/personas/123/chat'), null);
  assert.equal(parseComposerSlashCommand('/memory lane story'), null);
  assert.equal(parseComposerSlashCommand('/globalization trends'), null);
  assert.equal(parseComposerSlashCommand('/help me debug this'), null);
  assert.equal(parseComposerSlashCommand('/unknown command'), null);
  assert.equal(parseComposerSlashCommand('/'), null);
});

test('getComposerSlashCommandHints shows pills strictly for /mem, /pin-mem, /global, and /h prefixes', () => {
  // Never clutters empty composer, bare "/", paths, or unrelated words
  assert.deepEqual(getComposerSlashCommandHints(''), []);
  assert.deepEqual(getComposerSlashCommandHints('   '), []);
  assert.deepEqual(getComposerSlashCommandHints('/'), []);
  assert.deepEqual(getComposerSlashCommandHints('/api/health'), []);
  assert.deepEqual(getComposerSlashCommandHints('/hello world'), []);
  assert.deepEqual(getComposerSlashCommandHints('/memory'), []);
  assert.deepEqual(getComposerSlashCommandHints('normal message'), []);

  // Matches /mem and /pin-mem
  const memHints = getComposerSlashCommandHints('/mem', 'Nova');
  assert.equal(memHints.length, 1);
  assert.equal(memHints[0].command, '/mem');
  assert.equal(memHints[0].insertText, '/mem ');
  assert.ok(memHints[0].description.includes("Nova's memory"));

  const memWithFactHints = getComposerSlashCommandHints('/mem likes espresso', 'Nova');
  assert.equal(memWithFactHints.length, 1);
  assert.equal(memWithFactHints[0].command, '/mem');

  const pinMemHints = getComposerSlashCommandHints('/pin-mem something', 'Nova');
  assert.equal(pinMemHints.length, 1);
  assert.equal(pinMemHints[0].command, '/mem');

  // Matches /global
  const globalHints = getComposerSlashCommandHints('/global');
  assert.equal(globalHints.length, 1);
  assert.equal(globalHints[0].command, '/global');
  assert.equal(globalHints[0].insertText, '/global ');

  // Matches /h -> /help prefixes
  const helpHints = getComposerSlashCommandHints('/h', 'Nova');
  assert.equal(helpHints.length, 3);
  assert.deepEqual(
    helpHints.map((h) => h.command),
    ['/help', '/mem', '/global']
  );
  assert.equal(getComposerSlashCommandHints('/hel').length, 3);
  assert.equal(getComposerSlashCommandHints('/help').length, 3);
});
