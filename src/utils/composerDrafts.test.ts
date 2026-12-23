import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMPOSER_DRAFTS_STORAGE_KEY,
  deleteComposerDraft,
  loadComposerDrafts,
  MAX_COMPOSER_DRAFT_CHARS,
  MAX_COMPOSER_DRAFTS,
  removeComposerDraft,
  sanitizeComposerDraftMap,
  saveComposerDrafts,
  setComposerDraft,
} from './composerDrafts.ts';
import type { StorageLike } from './composerDrafts.ts';

function createMemoryStorage(initial?: Record<string, string>): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

test('setComposerDraft preserves raw leading whitespace and newlines in memory, deletes only on empty string', () => {
  const initial = {};
  const withSpaces = setComposerDraft(initial, 'maya', '   ');
  assert.equal(withSpaces.maya, '   ');

  const withNewline = setComposerDraft(withSpaces, 'maya', '\n');
  assert.equal(withNewline.maya, '\n');

  const withText = setComposerDraft(withNewline, 'maya', '  hello\nworld');
  assert.equal(withText.maya, '  hello\nworld');

  // Unchanged draft preserves reference
  assert.equal(setComposerDraft(withText, 'maya', '  hello\nworld'), withText);

  // Explicit empty string removes the key
  const cleared = setComposerDraft(withText, 'maya', '');
  assert.equal('maya' in cleared, false);
  assert.deepEqual(cleared, {});

  // Deleting an absent key preserves reference
  assert.equal(deleteComposerDraft(cleared, 'missing'), cleared);
});

test('setComposerDraft and sanitizeComposerDraftMap enforce maxChars and maxEntries caps cleanly', () => {
  const huge = 'x'.repeat(MAX_COMPOSER_DRAFT_CHARS + 500);
  const bounded = setComposerDraft({}, 'maya', huge);
  assert.equal(bounded.maya.length, MAX_COMPOSER_DRAFT_CHARS);

  const many: Record<string, string> = {};
  for (let i = 0; i < MAX_COMPOSER_DRAFTS + 5; i += 1) {
    many[`p-${i}`] = `draft ${i}`;
  }
  const sanitized = sanitizeComposerDraftMap(many);
  assert.equal(Object.keys(sanitized).length, MAX_COMPOSER_DRAFTS);
  assert.equal('p-0' in sanitized, false);
  assert.equal(sanitized[`p-${MAX_COMPOSER_DRAFTS + 4}`], `draft ${MAX_COMPOSER_DRAFTS + 4}`);
});

test('sanitizeComposerDraftMap drops whitespace-only entries, invalid values, and unsafe prototype keys', () => {
  const raw = JSON.parse(
    '{"__proto__":"evil","constructor":"evil","prototype":"evil","blank":"   \\n\\t ","valid":"  keep me\\nline2","num":123,"":"emptykey"," padded ":"bad"}'
  ) as unknown;

  const cleaned = sanitizeComposerDraftMap(raw);
  assert.deepEqual(cleaned, { valid: '  keep me\nline2' });
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned, 'prototype'), false);
});

test('saveComposerDrafts omits whitespace-only drafts when persisting without mutating live map, and removes key when empty', () => {
  const storage = createMemoryStorage();
  const live = { maya: 'hey there', kai: '   \n' };

  const persisted = saveComposerDrafts(live, storage);
  assert.deepEqual(persisted, { maya: 'hey there' });
  // Live React state map untouched so leading spaces/newlines are never swallowed mid-type
  assert.equal(live.kai, '   \n');

  const reloaded = loadComposerDrafts(storage);
  assert.deepEqual(reloaded, { maya: 'hey there' });

  // removeComposerDraft deletes a single persona draft cleanly and removes empty storage key
  const afterRemove = removeComposerDraft('maya', storage);
  assert.deepEqual(afterRemove, {});
  assert.equal(storage.data.has(COMPOSER_DRAFTS_STORAGE_KEY), false);
});

test('loadComposerDrafts and saveComposerDrafts recover gracefully from corrupt JSON and quota errors', () => {
  const corruptStorage = createMemoryStorage({
    [COMPOSER_DRAFTS_STORAGE_KEY]: '{not valid json',
  });
  assert.deepEqual(loadComposerDrafts(corruptStorage), {});

  const arrayStorage = createMemoryStorage({
    [COMPOSER_DRAFTS_STORAGE_KEY]: '["a","b"]',
  });
  assert.deepEqual(loadComposerDrafts(arrayStorage), {});

  const throwingStorage: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.deepEqual(loadComposerDrafts(throwingStorage), {});
  assert.deepEqual(saveComposerDrafts({ maya: 'hello' }, throwingStorage), { maya: 'hello' });
  assert.deepEqual(removeComposerDraft('maya', throwingStorage), {});
});
