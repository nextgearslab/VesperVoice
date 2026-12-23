import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendUserImageCaption,
  computeDistanceFromBottom,
  parseInlineFormatting,
  shouldPauseAutoScrollOnScroll,
  shouldResumeAutoScrollOnScroll,
  stripInlineFormatting,
  tokenizeInlineFormattingWithHighlight,
} from './captions.ts';
import {
  getDefaultVoiceSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  SETTINGS_STORAGE_KEY,
} from './settingsStorage.ts';
import type { StorageLike } from './settingsStorage.ts';
import {
  buildPersonaStatsCacheKey,
  computeClientFallbackStats,
  extractActivePersonaStats,
  formatHeaderPersonaStatsLabel,
  shouldCommitPersonaStatsResponse,
} from './statsHelpers.ts';
import type { Persona } from './personaStorage.ts';
import type { LocalMemoryStoreState } from './memoryStorage.ts';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Lightweight Inline Text Formatting + Search <mark> Highlighting
// ---------------------------------------------------------------------------

test('parseInlineFormatting renders *italic*, **bold**, and `inline code` safely', () => {
  const tokens = parseInlineFormatting(
    "You don't get to dictate *anything* here — **seriously**, run `npm run build` now."
  );

  assert.deepEqual(tokens, [
    { type: 'text', text: "You don't get to dictate " },
    { type: 'italic', text: 'anything' },
    { type: 'text', text: ' here — ' },
    { type: 'bold', text: 'seriously' },
    { type: 'text', text: ', run ' },
    { type: 'code', text: 'npm run build' },
    { type: 'text', text: ' now.' },
  ]);
  assert.equal(
    stripInlineFormatting("You don't get to dictate *anything* here."),
    "You don't get to dictate anything here."
  );
});

test('parseInlineFormatting keeps asterisks literal inside code, spaced math, and unclosed streaming text', () => {
  assert.deepEqual(parseInlineFormatting('Use `a * b * **c**` directly'), [
    { type: 'text', text: 'Use ' },
    { type: 'code', text: 'a * b * **c**' },
    { type: 'text', text: ' directly' },
  ]);

  assert.deepEqual(parseInlineFormatting('2 * 3 * 4 = 24'), [
    { type: 'text', text: '2 * 3 * 4 = 24' },
  ]);

  assert.deepEqual(parseInlineFormatting('Wait *what is **happening `now'), [
    { type: 'text', text: 'Wait *what is **happening `now' },
  ]);
});

test('tokenizeInlineFormattingWithHighlight preserves <mark> matches inside and across formatted tokens', () => {
  const singleToken = tokenizeInlineFormattingWithHighlight(
    "You don't get to dictate *anything* here.",
    'ANYTHING'
  );
  assert.deepEqual(singleToken, [
    { type: 'text', segments: [{ text: "You don't get to dictate ", matched: false }] },
    { type: 'italic', segments: [{ text: 'anything', matched: true }] },
    { type: 'text', segments: [{ text: ' here.', matched: false }] },
  ]);

  const crossBoundary = tokenizeInlineFormattingWithHighlight(
    "You don't get to dictate *anything* here.",
    'dictate anything'
  );
  assert.deepEqual(crossBoundary, [
    {
      type: 'text',
      segments: [
        { text: "You don't get to ", matched: false },
        { text: 'dictate ', matched: true },
      ],
    },
    {
      type: 'italic',
      segments: [{ text: 'anything', matched: true }],
    },
    {
      type: 'text',
      segments: [{ text: ' here.', matched: false }],
    },
  ]);

  // Special regex chars in query never throw or mis-match
  const literalRegexChars = tokenizeInlineFormattingWithHighlight(
    'Try `foo(bar)?` right **now**',
    '(bar)?'
  );
  assert.deepEqual(literalRegexChars[1], {
    type: 'code',
    segments: [
      { text: 'foo', matched: false },
      { text: '(bar)?', matched: true },
    ],
  });
});

// ---------------------------------------------------------------------------
// 2. Rock-Solid Continuous Auto-Scroll Helpers
// ---------------------------------------------------------------------------

test('shouldPauseAutoScrollOnScroll never unpins during programmatic scroll or layout growth', () => {
  assert.equal(
    computeDistanceFromBottom({ scrollHeight: 2000, scrollTop: 1500, clientHeight: 400 }),
    100
  );

  // Programmatic smooth scroll in flight: even if distance > 88px, must NOT pause
  assert.equal(
    shouldPauseAutoScrollOnScroll({
      prevScrollTop: 1200,
      nextScrollTop: 1100,
      scrollHeight: 2000,
      clientHeight: 400,
      isProgrammaticScroll: true,
    }),
    false
  );

  // Layout growth (new message or loaded image increases scrollHeight) while scrollTop stays steady
  assert.equal(
    shouldPauseAutoScrollOnScroll({
      prevScrollTop: 1400,
      nextScrollTop: 1400,
      scrollHeight: 2150,
      clientHeight: 400,
      isProgrammaticScroll: false,
    }),
    false
  );

  // Downward scroll must never pause
  assert.equal(
    shouldPauseAutoScrollOnScroll({
      prevScrollTop: 1400,
      nextScrollTop: 1520,
      scrollHeight: 2150,
      clientHeight: 400,
      isProgrammaticScroll: false,
    }),
    false
  );

  // Tiny upward bounce near bottom (< 88px from bottom) must NOT pause
  assert.equal(
    shouldPauseAutoScrollOnScroll({
      prevScrollTop: 1600,
      nextScrollTop: 1560,
      scrollHeight: 2000,
      clientHeight: 400,
      isProgrammaticScroll: false,
    }),
    false
  );

  // Genuine user scroll up far enough into history (>= 88px from bottom) DOES pause
  assert.equal(
    shouldPauseAutoScrollOnScroll({
      prevScrollTop: 1600,
      nextScrollTop: 1450,
      scrollHeight: 2000,
      clientHeight: 400,
      isProgrammaticScroll: false,
    }),
    true
  );
});

test('shouldResumeAutoScrollOnScroll resumes only when back near the bottom', () => {
  assert.equal(
    shouldResumeAutoScrollOnScroll({
      scrollHeight: 2000,
      scrollTop: 1450,
      clientHeight: 400,
    }),
    false
  );
  assert.equal(
    shouldResumeAutoScrollOnScroll({
      scrollHeight: 2000,
      scrollTop: 1570,
      clientHeight: 400,
    }),
    true
  );
});

test('appendUserImageCaption preserves imageThumbnail and attaches optional imageFullUrl', () => {
  const entries = appendUserImageCaption(
    [],
    'data:image/jpeg;base64,THUMB',
    'Pasted an image',
    1_700_000_000_000,
    'data:image/jpeg;base64,FULL768'
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].imageThumbnail, 'data:image/jpeg;base64,THUMB');
  assert.equal(entries[0].imageFullUrl, 'data:image/jpeg;base64,FULL768');

  const thumbOnly = appendUserImageCaption(
    [],
    'data:image/jpeg;base64,THUMB2',
    'Snapped screen',
    1_700_000_000_100
  );
  assert.equal(thumbOnly[0].imageThumbnail, 'data:image/jpeg;base64,THUMB2');
  assert.equal(thumbOnly[0].imageFullUrl, undefined);
});

// ---------------------------------------------------------------------------
// 3. Per-Persona Stats Shortcut Helpers
// ---------------------------------------------------------------------------

test('formatHeaderPersonaStatsLabel formats positive talk time or falls back to Stats', () => {
  assert.equal(formatHeaderPersonaStatsLabel(0), 'Stats');
  assert.equal(formatHeaderPersonaStatsLabel(null), 'Stats');
  assert.equal(formatHeaderPersonaStatsLabel(undefined), 'Stats');
  assert.equal(formatHeaderPersonaStatsLabel(45), '45s');
  assert.equal(formatHeaderPersonaStatsLabel(10 * 3600 + 4 * 60), '10h 4m');
});

test('extractActivePersonaStats extracts rank, share, You/AI split, and handles empty personas', () => {
  const now = new Date('2026-12-17T20:00:00.000Z');
  const maya: Persona = {
    id: 'persona-maya',
    name: 'Maya',
    avatarColor: '#06B6D4',
    voiceName: 'Aoede',
    mode: 'live',
    systemInstruction: 'Be Maya.',
    resumptionHandle: null,
    captions: [
      {
        id: 'm1',
        speaker: 'user',
        text: 'Hey Maya',
        timestamp: now.getTime() - 10_000,
        createdAt: new Date(now.getTime() - 10_000).toISOString(),
        isFinal: true,
        inputMode: 'voice',
      },
      {
        id: 'm2',
        speaker: 'model',
        text: 'Hey! What is up?',
        timestamp: now.getTime() - 5_000,
        createdAt: new Date(now.getTime() - 5_000).toISOString(),
        isFinal: true,
      },
      {
        id: 'm3',
        speaker: 'user',
        text: 'Pasted an image',
        timestamp: now.getTime() - 2_000,
        createdAt: new Date(now.getTime() - 2_000).toISOString(),
        isFinal: true,
        imageThumbnail: 'data:image/jpeg;base64,IMG',
      },
    ],
  };

  const kai: Persona = {
    id: 'persona-kai',
    name: 'Kai',
    avatarColor: '#E11D48',
    voiceName: 'Fenrir',
    mode: 'duplex',
    systemInstruction: 'Be Kai.',
    resumptionHandle: null,
    captions: [],
  };

  const memoryStore: LocalMemoryStoreState = {
    global: { content: '', updatedAt: null },
    byPersona: {
      'persona-maya': {
        memory: {
          personaId: 'persona-maya',
          content: '',
          memoryEnabled: true,
          autoUpdate: true,
          useGlobalMemory: false,
          injectRecaps: false,
          updatedAt: null,
        },
        summaries: [
          {
            id: 's1',
            personaId: 'persona-maya',
            mode: 'live',
            durationSeconds: 3600,
            messageCount: 120,
            summary: 'Talked for an hour.',
            createdAt: now.toISOString(),
          },
          {
            id: 's2',
            personaId: 'persona-maya',
            mode: 'live',
            durationSeconds: 1800,
            messageCount: 60,
            summary: 'Quick follow-up.',
            createdAt: now.toISOString(),
          },
        ],
      },
    },
  };

  const stats = computeClientFallbackStats([maya, kai], memoryStore, now, {
    timeframe: 'all',
    timeZone: 'UTC',
  });

  const mayaSnapshot = extractActivePersonaStats(stats, maya);
  assert.equal(mayaSnapshot.totalDurationSeconds, 5400);
  assert.equal(mayaSnapshot.averageCallSeconds, 2700);
  assert.equal(mayaSnapshot.callCount, 2);
  assert.equal(mayaSnapshot.userMessages, 2);
  assert.equal(mayaSnapshot.aiMessages, 1);
  assert.equal(mayaSnapshot.messageCount, 3);
  assert.equal(mayaSnapshot.userMessagePct, 67);
  assert.equal(mayaSnapshot.aiMessagePct, 33);
  assert.equal(mayaSnapshot.imagesSent, 1);
  assert.equal(mayaSnapshot.sharePct, 100);
  assert.equal(mayaSnapshot.rank, 1);
  assert.equal(mayaSnapshot.totalRankedPersonas, 1);

  const kaiSnapshot = extractActivePersonaStats(stats, kai);
  assert.equal(kaiSnapshot.totalDurationSeconds, 0);
  assert.equal(kaiSnapshot.callCount, 0);
  assert.equal(kaiSnapshot.messageCount, 0);
  assert.equal(kaiSnapshot.rank, null);
  assert.equal(kaiSnapshot.mode, 'duplex');
});

// ---------------------------------------------------------------------------
// 4. Optional Snowfall Settings Persistence
// ---------------------------------------------------------------------------

test('snowfallEnabled defaults ON and persists cleanly across partial settings saves', () => {
  assert.equal(getDefaultVoiceSettings().snowfallEnabled, true);

  // Legacy saved settings without snowfallEnabled default to true
  const legacyStorage = createMemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      customApiKey: '',
      systemInstruction: 'Stay chill.',
      callChimesEnabled: true,
    }),
  });
  assert.equal(loadVoiceSettings(legacyStorage).snowfallEnabled, true);

  // Toggling OFF persists
  saveVoiceSettings(
    { ...loadVoiceSettings(legacyStorage), snowfallEnabled: false },
    legacyStorage
  );
  assert.equal(loadVoiceSettings(legacyStorage).snowfallEnabled, false);

  // Partial save without snowfallEnabled preserves the user's OFF preference
  saveVoiceSettings(
    {
      customApiKey: '',
      systemInstruction: 'Stay chill.',
      callChimesEnabled: false,
    },
    legacyStorage
  );
  const afterPartial = loadVoiceSettings(legacyStorage);
  assert.equal(afterPartial.callChimesEnabled, false);
  assert.equal(afterPartial.snowfallEnabled, false);
});

test('persona stats cache key isolates personas and rejects stale/aborted responses', () => {
  assert.notEqual(
    buildPersonaStatsCacheKey('maya', 'all'),
    buildPersonaStatsCacheKey('kai', 'all')
  );
  assert.notEqual(
    buildPersonaStatsCacheKey('maya', '7d'),
    buildPersonaStatsCacheKey('maya', '30d')
  );
  assert.equal(buildPersonaStatsCacheKey('maya', 'today'), 'maya:today');

  assert.equal(
    shouldCommitPersonaStatsResponse({ expectedSeq: 3, currentSeq: 3, aborted: false }),
    true
  );
  assert.equal(
    shouldCommitPersonaStatsResponse({ expectedSeq: 2, currentSeq: 3, aborted: false }),
    false
  );
  assert.equal(
    shouldCommitPersonaStatsResponse({ expectedSeq: 3, currentSeq: 3, aborted: true }),
    false
  );
});
