import assert from 'node:assert/strict';
import test from 'node:test';
import type { CaptionEntry } from './captions.ts';
import {
  buildSearchSnippet,
  clampAroundWindowCount,
  enterHistoricalJumpView,
  escapeSqlLikePattern,
  formatJumpBannerDate,
  formatSearchResultTimestamp,
  normalizeMessageSearchQuery,
  normalizeSearchRoleFilter,
  parseSearchBooleanParam,
  resolveJumpTargetMode,
  searchLocalPersonasMessages,
  shouldExitHistoricalJumpViewOnEvent,
  validateMessageSearchFilters,
} from './messageSearch.ts';
import type { MessagesAroundResponse } from './messageSearch.ts';
import { createStarterPersonas } from './personaStorage.ts';
import type { Persona } from './personaStorage.ts';

function makeCaption(
  id: string,
  timestamp: number,
  speaker: 'user' | 'model' | 'system' = 'user',
  text = `Message ${id}`,
  extra: Partial<CaptionEntry> = {}
): CaptionEntry {
  return {
    id,
    speaker,
    text,
    timestamp,
    createdAt: new Date(timestamp).toISOString(),
    isFinal: true,
    kind: speaker === 'system' ? 'divider' : 'message',
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// 1. Query Normalization, Filter Validation & SQL LIKE Escaping
// ---------------------------------------------------------------------------

test('normalizeMessageSearchQuery collapses whitespace/newlines and enforces max length', () => {
  assert.equal(normalizeMessageSearchQuery('  hello   world \n\t there  '), 'hello world there');
  assert.equal(normalizeMessageSearchQuery('   '), '');
  assert.equal(normalizeMessageSearchQuery(null), '');
  assert.equal(normalizeMessageSearchQuery(123), '');
  assert.equal(normalizeMessageSearchQuery('a'.repeat(300)).length, 200);
});

test('validateMessageSearchFilters enforces q.length >= 2 unless hasImage=true and clamps pagination', () => {
  // Too short without hasImage -> rejected
  const empty = validateMessageSearchFilters({ q: '' });
  assert.equal(empty.valid, false);
  assert.ok(empty.error);

  const singleChar = validateMessageSearchFilters({ q: 'a' });
  assert.equal(singleChar.valid, false);

  // hasImage=true alone is valid even with empty q
  const imagesOnly = validateMessageSearchFilters({ q: '', hasImage: 'true', role: 'USER' });
  assert.equal(imagesOnly.valid, true);
  assert.equal(imagesOnly.hasImage, true);
  assert.equal(imagesOnly.role, 'user');
  assert.equal(imagesOnly.limit, 40);
  assert.equal(imagesOnly.offset, 0);

  // Substring query >= 2 chars is valid + clamps limit/offset + normalizes personaId='all'
  const full = validateMessageSearchFilters({
    q: '  smell  ',
    personaId: 'all',
    role: 'invalid-role',
    limit: 999,
    offset: -50,
  });
  assert.equal(full.valid, true);
  assert.equal(full.q, 'smell');
  assert.equal(full.personaId, null);
  assert.equal(full.role, 'all');
  assert.equal(full.limit, 100);
  assert.equal(full.offset, 0);

  // Explicit personaId preserved
  const scoped = validateMessageSearchFilters({ q: 'pizza', personaId: 'persona-luna', role: 'model' });
  assert.equal(scoped.valid, true);
  assert.equal(scoped.personaId, 'persona-luna');
  assert.equal(scoped.role, 'model');

  // Helper checks
  assert.equal(normalizeSearchRoleFilter('Model'), 'model');
  assert.equal(normalizeSearchRoleFilter('system'), 'all');
  assert.equal(parseSearchBooleanParam('1'), true);
  assert.equal(parseSearchBooleanParam('false'), false);
  assert.equal(clampAroundWindowCount(250), 100);
  assert.equal(clampAroundWindowCount(-5), 0);
  assert.equal(clampAroundWindowCount(undefined), 25);
});

test('escapeSqlLikePattern safely escapes %, _, and \\ for Postgres ILIKE', () => {
  assert.equal(escapeSqlLikePattern('smell'), 'smell');
  assert.equal(escapeSqlLikePattern('100% legit_test\\path'), '100\\% legit\\_test\\\\path');
});

// ---------------------------------------------------------------------------
// 2. Snippet Windowing, Inline-Formatting Stripping & Highlighting
// ---------------------------------------------------------------------------

test('buildSearchSnippet strips inline markdown, centers long text on match, and produces safe highlight segments', () => {
  const shortRes = buildSearchSnippet('That **smells** like *fresh* coffee!', 'smell');
  assert.equal(shortRes.snippet, 'That smells like fresh coffee!');
  assert.equal(shortRes.truncatedStart, false);
  assert.equal(shortRes.truncatedEnd, false);
  assert.deepEqual(shortRes.segments, [
    { text: 'That ', matched: false },
    { text: 'smell', matched: true },
    { text: 's like fresh coffee!', matched: false },
  ]);

  const longPrefix = 'word '.repeat(35);
  const longSuffix = 'more '.repeat(35);
  const longText = `${longPrefix}my secret espresso recipe right here ${longSuffix}`;
  const windowed = buildSearchSnippet(longText, 'espresso', { maxLength: 90, contextBefore: 30 });
  assert.equal(windowed.truncatedStart, true);
  assert.equal(windowed.truncatedEnd, true);
  assert.ok(windowed.snippet.startsWith('…'));
  assert.ok(windowed.snippet.endsWith('…'));
  assert.ok(windowed.segments.some((seg) => seg.matched && seg.text.toLowerCase() === 'espresso'));

  // Empty query returns unhighlighted plain snippet
  const noQuery = buildSearchSnippet('Check `this` out', '');
  assert.equal(noQuery.snippet, 'Check this out');
  assert.deepEqual(noQuery.segments, [{ text: 'Check this out', matched: false }]);
});

test('formatSearchResultTimestamp and formatJumpBannerDate format today, yesterday, and older dates cleanly', () => {
  const now = new Date(2026, 11, 18, 15, 30, 0).getTime(); // Dec 18, 2026 3:30 PM local
  const todayIso = new Date(2026, 11, 18, 10, 5, 0).toISOString();
  const yesterdayIso = new Date(2026, 11, 17, 21, 15, 0).toISOString();
  const earlierIso = new Date(2026, 10, 27, 9, 0, 0).toISOString();

  assert.ok(formatSearchResultTimestamp(todayIso, now).startsWith('Today · '));
  assert.ok(formatSearchResultTimestamp(yesterdayIso, now).startsWith('Yesterday · '));
  assert.ok(formatSearchResultTimestamp(earlierIso, now).startsWith('Nov 27 · '));

  assert.equal(formatJumpBannerDate(todayIso, now), 'Today');
  assert.equal(formatJumpBannerDate(yesterdayIso, now), 'Yesterday');
  assert.equal(formatJumpBannerDate(earlierIso, now), 'November 27, 2026');
});

// ---------------------------------------------------------------------------
// 3. Local Fallback Global Search Semantics (Mirroring Postgres Endpoint)
// ---------------------------------------------------------------------------

test('searchLocalPersonasMessages matches substrings, excludes dividers, filters by persona/role/image, and paginates newest-first', () => {
  const starters = createStarterPersonas();
  const t0 = Date.UTC(2026, 11, 1, 10, 0, 0);

  const personas: Persona[] = [
    {
      ...starters[0],
      id: 'p-luna',
      name: 'Luna',
      captions: [
        makeCaption('div-1', t0, 'system', 'smell divider should be ignored'),
        makeCaption('m-1', t0 + 1000, 'user', 'That pizza smells awesome'),
        makeCaption('m-2', t0 + 2000, 'model', 'Wait let me smell the garlic knots too', {
          imageThumbnail: 'data:image/jpeg;base64,ABC',
        }),
      ],
    },
    {
      ...starters[1],
      id: 'p-vex',
      name: 'Vex',
      captions: [
        makeCaption('m-3', t0 + 3000, 'user', 'Do you smell rain outside?'),
        makeCaption('m-4', t0 + 4000, 'model', 'Totally unrelated weather update'),
      ],
    },
  ];

  // Global substring search ("smell" matches "smells" & "smell") ordered newest-first
  const allRes = searchLocalPersonasMessages(personas, { q: 'smell' });
  assert.equal(allRes.totalMatches, 3);
  assert.equal(allRes.hasMore, false);
  assert.deepEqual(
    allRes.results.map((r) => `${r.personaId}:${r.id}`),
    ['p-vex:m-3', 'p-luna:m-2', 'p-luna:m-1']
  );

  // Role + Persona + Has Image filters
  const imgOnly = searchLocalPersonasMessages(personas, { hasImage: true });
  assert.equal(imgOnly.totalMatches, 1);
  assert.equal(imgOnly.results[0].id, 'm-2');
  assert.equal(imgOnly.results[0].hasImage, true);

  const lunaUserOnly = searchLocalPersonasMessages(personas, {
    q: 'smell',
    personaId: 'p-luna',
    role: 'user',
  });
  assert.equal(lunaUserOnly.totalMatches, 1);
  assert.equal(lunaUserOnly.results[0].id, 'm-1');

  // Pagination (limit=2, offset=0 -> hasMore=true; offset=2 -> hasMore=false)
  const page1 = searchLocalPersonasMessages(personas, { q: 'smell', limit: 2, offset: 0 });
  assert.equal(page1.results.length, 2);
  assert.equal(page1.hasMore, true);

  const page2 = searchLocalPersonasMessages(personas, { q: 'smell', limit: 2, offset: 2 });
  assert.equal(page2.results.length, 1);
  assert.equal(page2.hasMore, false);
});

// ---------------------------------------------------------------------------
// 4. Jump-Target Resolution & Non-Destructive Historical Slice State Transitions
// ---------------------------------------------------------------------------

test('resolveJumpTargetMode distinguishes loaded fast path vs deep-history remote window vs missing persona', () => {
  const t0 = Date.UTC(2026, 11, 18, 9, 0, 0);
  const personas = [
    {
      id: 'p-1',
      captions: [makeCaption('recent-1', t0), makeCaption('recent-2', t0 + 1000)],
    },
    {
      id: 'p-2',
      captions: [makeCaption('other-1', t0)],
    },
  ];

  // Fast path: already loaded in memory
  assert.deepEqual(
    resolveJumpTargetMode({ personas, targetPersonaId: 'p-1', targetMessageId: 'recent-2' }),
    { kind: 'loaded_in_memory', personaId: 'p-1', messageId: 'recent-2' }
  );

  // Deep history path: persona exists, message is older than loaded tail
  assert.deepEqual(
    resolveJumpTargetMode({ personas, targetPersonaId: 'p-1', targetMessageId: 'old-3-weeks-ago' }),
    { kind: 'needs_remote_window', personaId: 'p-1', messageId: 'old-3-weeks-ago' }
  );

  // Missing persona
  assert.deepEqual(
    resolveJumpTargetMode({ personas, targetPersonaId: 'p-deleted', targetMessageId: 'recent-1' }),
    { kind: 'missing_persona' }
  );
});

test('enterHistoricalJumpView and shouldExitHistoricalJumpViewOnEvent manage read-only slice transitions safely', () => {
  const oldTs = Date.UTC(2026, 10, 27, 14, 0, 0);
  const aroundRes: MessagesAroundResponse = {
    anchorMessageId: 'anchor-50',
    messages: [
      makeCaption('old-49', oldTs - 60_000, 'user', 'Before anchor'),
      makeCaption('anchor-50', oldTs, 'model', 'Exact 3-week-old anchor message'),
      makeCaption('old-51', oldTs + 60_000, 'user', 'After anchor'),
    ],
    hasOlder: true,
    hasNewer: true,
    totalCount: 1428,
  };

  const jumpView = enterHistoricalJumpView('p-1', aroundRes);
  assert.equal(jumpView.personaId, 'p-1');
  assert.equal(jumpView.anchorMessageId, 'anchor-50');
  assert.equal(jumpView.anchorCreatedAt, new Date(oldTs).toISOString());
  assert.equal(jumpView.messages.length, 3);
  assert.equal(jumpView.hasOlder, true);
  assert.equal(jumpView.hasNewer, true);
  assert.equal(jumpView.totalCount, 1428);

  // Same-persona no-op switch keeps jump view intact; switching to another persona exits it
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'persona_switch', nextPersonaId: 'p-1' }),
    false
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'persona_switch', nextPersonaId: 'p-2' }),
    true
  );

  // Sending a message / resetting / deleting in that persona exits back to present; unrelated persona does not
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'send_message', personaId: 'p-1' }),
    true
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'send_message', personaId: 'p-2' }),
    false
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'reset_or_clear', personaId: 'p-1' }),
    true
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'delete_persona', personaId: 'p-1' }),
    true
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'manual_return' }),
    true
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(jumpView, { type: 'logout' }),
    true
  );
  assert.equal(
    shouldExitHistoricalJumpViewOnEvent(null, { type: 'manual_return' }),
    false
  );
});
