import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLiveCameoInjectionText } from './cameoMentions.ts';
import {
  appendRecalledMomentDivider,
  type CaptionEntry,
  extractSpokenCaptions,
  isDividerEntry,
} from './captions.ts';
import {
  buildLiveRecallInjection,
  buildTextDmRecallContext,
  extractMomentRecall,
  formatRecallWhenLabel,
  MAX_RECALL_CONTEXT_CHARS,
  MAX_RECALLED_MOMENT_LINES,
  MAX_RECALLED_MOMENT_PREVIEW_CHARS,
  MAX_SERVER_RECALL_CONTEXT_CHARS,
  sanitizeRecallContext,
  sanitizeRecalledMoment,
  toCaptionRecalledMoment,
} from './momentRecall.ts';
import { buildTextChatContents } from './textChat.ts';
import { buildOllamaChatMessages } from './textChatCascade.ts';

function makeCaption(
  id: string,
  speaker: 'user' | 'model' | 'system',
  text: string,
  extra: Partial<CaptionEntry> = {}
): CaptionEntry {
  const ts = extra.timestamp ?? Date.UTC(2026, 11, 18, 16, 10, 0);
  return {
    id,
    speaker,
    text,
    timestamp: ts,
    createdAt: new Date(ts).toISOString(),
    isFinal: true,
    kind: speaker === 'system' ? 'divider' : 'message',
    ...extra,
  };
}

test('formatRecallWhenLabel formats Today, Yesterday, same-year, and prior-year labels deterministically', () => {
  const now = Date.UTC(2026, 11, 19, 16, 24, 0); // Dec 19, 2026 11:24 AM America/New_York
  const tz = 'America/New_York';

  assert.equal(
    formatRecallWhenLabel(Date.UTC(2026, 11, 19, 15, 5, 0), { now, timeZone: tz }),
    'Today 10:05 AM'
  );
  assert.equal(
    formatRecallWhenLabel(Date.UTC(2026, 11, 18, 16, 10, 0), { now, timeZone: tz }),
    'Yesterday 11:10 AM'
  );
  assert.equal(
    formatRecallWhenLabel(Date.UTC(2026, 11, 17, 23, 18, 0), { now, timeZone: tz }),
    'Dec 17 · 6:18 PM'
  );
  assert.equal(
    formatRecallWhenLabel(Date.UTC(2025, 10, 14, 21, 5, 0), { now, timeZone: tz }),
    'Nov 14, 2025 · 4:05 PM'
  );
});

test('extractMomentRecall extracts target plus up to ±4 surrounding non-divider messages', () => {
  const now = Date.UTC(2026, 11, 19, 16, 24, 0);
  const captions: CaptionEntry[] = [];
  for (let i = 0; i < 15; i += 1) {
    captions.push(
      makeCaption(`m-${i}`, i % 2 === 0 ? 'user' : 'model', `Message line number ${i}`, {
        timestamp: Date.UTC(2026, 11, 18, 16, 10 + i, 0),
      })
    );
  }

  const recalled = extractMomentRecall({
    targetMessageId: 'm-7',
    captions,
    roomPersonaName: 'Aoede',
    now,
    timeZone: 'America/New_York',
  });

  assert.ok(recalled);
  assert.equal(recalled.messageId, 'm-7');
  assert.equal(recalled.excerptLines.length, 9);
  assert.equal(recalled.nearbyCount, 8);
  assert.equal(recalled.excerptLines[0], 'Aoede: Message line number 3');
  assert.equal(recalled.excerptLines[4], 'Aoede: Message line number 7');
  assert.equal(recalled.excerptLines[8], 'Aoede: Message line number 11');
  assert.equal(recalled.targetLineIndex, 4);
  assert.equal(recalled.whenLabel, 'Yesterday 11:17 AM');
  assert.equal(recalled.preview, 'Message line number 7');
});

test('extractMomentRecall clamps cleanly at start and end boundaries and skips dividers', () => {
  const now = Date.UTC(2026, 11, 19, 16, 24, 0);
  const captions: CaptionEntry[] = [
    makeCaption('div-0', 'system', 'New call started (memory loaded)', { kind: 'divider' }),
    makeCaption('m-0', 'user', 'First real line'),
    makeCaption('div-1', 'system', 'Call resumed', { kind: 'divider' }),
    makeCaption('m-1', 'model', 'Second real line'),
    makeCaption('m-2', 'user', 'Third real line'),
    makeCaption('m-3', 'model', 'Fourth real line'),
    makeCaption('m-4', 'user', 'Fifth real line'),
    makeCaption('m-5', 'model', 'Sixth real line'),
  ];

  // Start boundary: target is first real message -> 0 before, 4 after = 5 total
  const atStart = extractMomentRecall({
    targetMessageId: 'm-0',
    captions,
    roomPersonaName: 'Aoede',
    now,
    timeZone: 'America/New_York',
  });
  assert.ok(atStart);
  assert.equal(atStart.excerptLines.length, 5);
  assert.equal(atStart.nearbyCount, 4);
  assert.equal(atStart.targetLineIndex, 0);
  assert.ok(atStart.excerptLines.every((line) => !line.includes('New call started')));
  assert.ok(atStart.excerptLines.every((line) => !line.includes('Call resumed')));

  // End boundary: target is last real message -> 4 before, 0 after = 5 total
  const atEnd = extractMomentRecall({
    targetMessageId: 'm-5',
    captions,
    roomPersonaName: 'Aoede',
    now,
    timeZone: 'America/New_York',
  });
  assert.ok(atEnd);
  assert.equal(atEnd.excerptLines.length, 5);
  assert.equal(atEnd.nearbyCount, 4);
  assert.equal(atEnd.targetLineIndex, 4);
  assert.equal(atEnd.excerptLines[0], 'Aoede: Second real line');
  assert.equal(atEnd.excerptLines[4], 'Aoede: Sixth real line');

  // Divider target returns null
  assert.equal(
    extractMomentRecall({
      targetMessageId: 'div-1',
      captions,
      roomPersonaName: 'Aoede',
    }),
    null
  );

  // Unknown messageId returns null
  assert.equal(
    extractMomentRecall({
      targetMessageId: 'does-not-exist',
      captions,
      roomPersonaName: 'Aoede',
    }),
    null
  );
});

test('extractMomentRecall preserves cameo speaker attribution and image-only fallbacks', () => {
  const captions: CaptionEntry[] = [
    makeCaption('u-1', 'user', 'Hey @Kai check this out'),
    makeCaption('c-1', 'model', 'Whoa that shader looks sick!', {
      cameoSpeaker: { personaId: 'persona-kai', name: 'Kai', color: '#23A55A' },
    }),
    makeCaption('m-1', 'model', 'Agreed, the lighting pops.'),
    makeCaption('u-img', 'user', '', {
      imageThumbnail: 'data:image/jpeg;base64,abc123',
    }),
  ];

  const recalled = extractMomentRecall({
    targetMessageId: 'c-1',
    captions,
    roomPersonaName: 'Aoede',
  });

  assert.ok(recalled);
  assert.deepEqual(recalled.excerptLines, [
    'You: Hey @Kai check this out',
    'Kai: Whoa that shader looks sick!',
    'Aoede: Agreed, the lighting pops.',
    'You: [Shared an image]',
  ]);
  assert.equal(recalled.targetLineIndex, 1);
  assert.equal(recalled.nearbyCount, 3);
});

test('extractMomentRecall keeps target intact and clamps verbose windows <= 1,100 chars', () => {
  const verbose = 'word '.repeat(200).trim();
  const captions: CaptionEntry[] = [];
  for (let i = 0; i < 9; i += 1) {
    captions.push(
      makeCaption(
        `v-${i}`,
        i % 2 === 0 ? 'user' : 'model',
        i === 4 ? `TARGET_ANCHOR_TEXT ${verbose}` : `Neighbor_${i} ${verbose}`
      )
    );
  }

  const recalled = extractMomentRecall({
    targetMessageId: 'v-4',
    captions,
    roomPersonaName: 'Aoede',
    now: Date.UTC(2026, 11, 19, 16, 24, 0),
    timeZone: 'America/New_York',
  });

  assert.ok(recalled);
  assert.ok(recalled.excerptText.includes('TARGET_ANCHOR_TEXT'));
  assert.ok(recalled.excerptText.length <= MAX_RECALL_CONTEXT_CHARS);

  const dmContext = buildTextDmRecallContext(recalled);
  assert.ok(dmContext.length <= MAX_RECALL_CONTEXT_CHARS);
  assert.ok(dmContext.includes('TARGET_ANCHOR_TEXT'));

  const liveRemind = buildLiveRecallInjection({ recall: recalled });
  assert.ok(liveRemind.liveText.length <= MAX_RECALL_CONTEXT_CHARS);
  assert.ok(liveRemind.seedText.length <= MAX_RECALL_CONTEXT_CHARS);
  assert.ok(liveRemind.liveText.includes('TARGET_ANCHOR_TEXT'));
});

test('buildLiveRecallInjection handles 1-click remind and typed userNote modes cleanly', () => {
  const recall = extractMomentRecall({
    targetMessageId: 'm-2',
    captions: [
      makeCaption('m-1', 'user', 'Should we try Elden Ring co-op tonight?'),
      makeCaption('m-2', 'model', 'Only if you promise not to fat-roll off the bridge again.'),
      makeCaption('m-3', 'user', 'No promises.'),
    ],
    roomPersonaName: 'Aoede',
    now: Date.UTC(2026, 11, 19, 16, 24, 0),
    timeZone: 'America/New_York',
  });
  assert.ok(recall);

  const remind = buildLiveRecallInjection({ recall });
  assert.ok(remind.liveText.startsWith('[Recalled past moment from Yesterday 11:10 AM:\n'));
  assert.ok(remind.liveText.includes('Aoede: Only if you promise not to fat-roll off the bridge again.'));
  assert.ok(remind.liveText.includes('without reading bracketed labels literally'));
  assert.ok(!remind.liveText.includes("User's message now:"));
  assert.ok(remind.seedText.includes('Recalled past moment from Yesterday 11:10 AM'));

  const withNote = buildLiveRecallInjection({
    recall,
    userNote: 'Well guess what just happened again lol',
  });
  assert.ok(withNote.liveText.startsWith('[Recalled past moment from Yesterday 11:10 AM:\n'));
  assert.ok(withNote.liveText.includes('User\'s message now: "Well guess what just happened again lol"'));
  assert.ok(withNote.seedText.includes('Well guess what just happened again lol'));
});

test('sanitizeRecalledMoment strips extra keys/blobs and caps preview at 120 chars', () => {
  assert.equal(sanitizeRecalledMoment(null), null);
  assert.equal(sanitizeRecalledMoment({ messageId: '', whenLabel: 'Today 1:00 PM', preview: 'hi' }), null);
  assert.equal(sanitizeRecalledMoment({ messageId: 'm-1', whenLabel: '', preview: 'hi' }), null);

  const sanitized = sanitizeRecalledMoment({
    messageId: '  msg-42  ',
    whenLabel: 'Dec 17 · 6:18 PM\nextra',
    preview: 'x'.repeat(250),
    excerptText: 'MUST BE STRIPPED',
    imageDataUrl: 'data:image/jpeg;base64,HUGE_BLOB',
  });

  assert.ok(sanitized);
  assert.equal(sanitized.messageId, 'msg-42');
  assert.equal(sanitized.whenLabel, 'Dec 17 · 6:18 PM extra');
  assert.equal(sanitized.preview.length, MAX_RECALLED_MOMENT_PREVIEW_CHARS);
  assert.deepEqual(Object.keys(sanitized).sort(), ['messageId', 'preview', 'whenLabel']);

  // Backward-compatible legacy projection without excerptLines
  const legacyProjected = toCaptionRecalledMoment({
    messageId: 'msg-9',
    whenLabel: 'Yesterday 11:10 AM',
    preview: 'hello world',
  });
  assert.deepEqual(legacyProjected, {
    messageId: 'msg-9',
    whenLabel: 'Yesterday 11:10 AM',
    preview: 'hello world',
  });

  // Full projection preserves excerptLines & targetLineIndex cleanly
  const fullProjected = toCaptionRecalledMoment({
    messageId: 'msg-10',
    whenLabel: 'Today 10:00 AM',
    preview: 'bridge fail',
    excerptLines: ['You: watch out', 'Maya: bridge fail', 'You: oops'],
    targetLineIndex: 1,
  });
  assert.deepEqual(fullProjected, {
    messageId: 'msg-10',
    whenLabel: 'Today 10:00 AM',
    preview: 'bridge fail',
    excerptLines: ['You: watch out', 'Maya: bridge fail', 'You: oops'],
    targetLineIndex: 1,
  });
});

test('sanitizeRecalledMoment enforces max 9 lines, 1,100-char cap, and in-bounds targetLineIndex', () => {
  // Too many lines + blank line before anchor remaps targetLineIndex cleanly
  const withBlanksAndExtras = [
    '  You: line 0  ',
    '   ',
    'Maya:\nline 1',
    ...Array.from({ length: 12 }, (_, idx) => `You: extra ${idx}`),
  ];
  const cappedCount = sanitizeRecalledMoment({
    messageId: 'msg-cap',
    whenLabel: 'Today 1:00 PM',
    preview: 'line 1',
    excerptLines: withBlanksAndExtras,
    targetLineIndex: 2,
    bogusKey: 'strip-me',
  });
  assert.ok(cappedCount);
  assert.ok(cappedCount.excerptLines);
  assert.equal(cappedCount.excerptLines.length, MAX_RECALLED_MOMENT_LINES);
  assert.equal(cappedCount.excerptLines[0], 'You: line 0');
  assert.equal(cappedCount.excerptLines[1], 'Maya: line 1');
  assert.equal(cappedCount.targetLineIndex, 1);
  assert.ok(JSON.stringify(cappedCount.excerptLines).length <= MAX_RECALL_CONTEXT_CHARS);
  assert.equal('bogusKey' in cappedCount, false);

  // Oversized lines are strictly capped <= 1,100 serialized chars
  const oversized = sanitizeRecalledMoment({
    messageId: 'msg-big',
    whenLabel: 'Today 2:00 PM',
    preview: 'big',
    excerptLines: Array.from({ length: 9 }, (_, idx) => `Speaker: ${idx} ${'Z'.repeat(300)}`),
    targetLineIndex: 7,
  });
  assert.ok(oversized);
  assert.ok(oversized.excerptLines);
  assert.ok(oversized.excerptLines.length >= 1);
  assert.ok(JSON.stringify(oversized.excerptLines).length <= MAX_RECALL_CONTEXT_CHARS);
  // Anchor line index 7 was dropped by char budget -> targetLineIndex omitted safely
  assert.equal(oversized.targetLineIndex, undefined);

  // Out-of-bounds or non-integer targetLineIndex is stripped while keeping excerptLines
  const badTarget = sanitizeRecalledMoment({
    messageId: 'msg-oob',
    whenLabel: 'Today 3:00 PM',
    preview: 'oob',
    excerptLines: ['You: a', 'Maya: b'],
    targetLineIndex: 5,
  });
  assert.ok(badTarget);
  assert.deepEqual(badTarget.excerptLines, ['You: a', 'Maya: b']);
  assert.equal('targetLineIndex' in badTarget, false);

  // Omitted or empty excerptLines stays backward-compatible (omits keys)
  const emptyLines = sanitizeRecalledMoment({
    messageId: 'msg-empty',
    whenLabel: 'Today 4:00 PM',
    preview: 'empty',
    excerptLines: ['   ', 123 as unknown as string],
    targetLineIndex: 0,
  });
  assert.ok(emptyLines);
  assert.deepEqual(Object.keys(emptyLines).sort(), ['messageId', 'preview', 'whenLabel']);
});

test('sanitizeRecallContext trims and enforces 1,400-char server clamp', () => {
  assert.equal(sanitizeRecallContext('   '), null);
  assert.equal(sanitizeRecallContext(123), null);
  const longText = 'A'.repeat(2000);
  const clamped = sanitizeRecallContext(longText);
  assert.ok(clamped);
  assert.equal(clamped.length, MAX_SERVER_RECALL_CONTEXT_CHARS);
});

test('buildTextChatContents and buildOllamaChatMessages inject recallContext on Turn 1 and reused Turn 2+ cameos', () => {
  const recallContext = '[Recalled past moment from Dec 17 · 6:18 PM:\nYou: Remember the bridge incident?\nAoede: Never forgetting it.]';

  // Normal Turn 1 Gemini contents
  const geminiTurn1 = buildTextChatContents(
    [{ id: 'h-1', role: 'user', text: 'Hey' }, { id: 'h-2', role: 'model', text: 'Yo!' }],
    { text: 'It happened again', recallContext }
  );
  const lastTurn = geminiTurn1[geminiTurn1.length - 1];
  assert.equal(lastTurn.role, 'user');
  assert.ok('text' in lastTurn.parts[0]);
  assert.ok(lastTurn.parts[0].text.startsWith(recallContext));
  assert.ok(lastTurn.parts[0].text.endsWith('It happened again'));

  // Reused Turn 2+ cameo Gemini contents
  const geminiCameoTurn2 = buildTextChatContents(
    [
      { id: 'u-now', role: 'user', text: '@Kai @Nova did I really say that?' },
      {
        id: 'c-kai',
        role: 'model',
        text: '100% yes.',
        cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#23A55A' },
      },
    ],
    { text: '@Kai @Nova did I really say that?', recallContext },
    {
      cameoContext: {
        roomPersonaName: 'Aoede',
        cameoPersonaId: 'p-nova',
        cameoPersonaName: 'Nova',
      },
      reuseExistingUserMessage: true,
      existingUserMessageId: 'u-now',
    }
  );
  const combinedTurnText = geminiCameoTurn2
    .map((c) => c.parts.map((p) => ('text' in p ? p.text : '')).join(''))
    .join('\n');
  assert.ok(combinedTurnText.includes(recallContext));
  assert.ok(combinedTurnText.includes('@Kai @Nova did I really say that?'));

  // Ollama Turn 1 fallback
  const ollamaTurn1 = buildOllamaChatMessages({
    systemInstruction: 'You are Aoede.',
    history: [{ id: 'h-1', role: 'user', text: 'Hi' }, { id: 'h-2', role: 'model', text: 'Hey!' }],
    currentText: 'Remember this?',
    recallContext,
  });
  const ollamaLast = ollamaTurn1.messages[ollamaTurn1.messages.length - 1];
  assert.equal(ollamaLast.role, 'user');
  assert.ok(ollamaLast.content.startsWith(recallContext));
  assert.ok(ollamaLast.content.endsWith('Remember this?'));

  // Ollama Turn 2+ reused cameo fallback
  const ollamaTurn2 = buildOllamaChatMessages({
    systemInstruction: 'You are Nova.',
    history: [
      { id: 'u-now', role: 'user', text: '@Kai @Nova remember this?' },
      {
        id: 'c-kai',
        role: 'model',
        text: 'Yep!',
        cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#23A55A' },
      },
    ],
    currentText: '@Kai @Nova remember this?',
    recallContext,
    cameoContext: {
      roomPersonaName: 'Aoede',
      cameoPersonaId: 'p-nova',
      cameoPersonaName: 'Nova',
    },
    reuseExistingUserMessage: true,
    existingUserMessageId: 'u-now',
  });
  const ollamaAllText = ollamaTurn2.messages.map((m) => m.content).join('\n');
  assert.ok(ollamaAllText.includes(recallContext));

  // Live 1 cameo handoff with recalledSummary stays compact and includes summary
  const cameoHandoff = buildLiveCameoInjectionText({
    userText: '@Kai remember this?',
    replies: [{ cameoName: 'Kai', replyText: 'Haha classic.' }],
    recalledSummary: 'Recalled Dec 17 · 6:18 PM: "Remember the bridge incident?"',
  });
  assert.ok(cameoHandoff);
  assert.ok(cameoHandoff.liveText.includes('Recalled Dec 17 · 6:18 PM'));
  assert.ok(cameoHandoff.liveText.length <= 1_200);
});

test('appendRecalledMomentDivider creates a persistent divider excluded from spoken/recall extraction', () => {
  const recalledMoment = toCaptionRecalledMoment({
    messageId: 'msg-123',
    whenLabel: 'Yesterday 11:10 AM',
    preview: 'Remember that chaotic dungeon run?',
  });

  const existing: CaptionEntry[] = [
    makeCaption('div-call', 'system', 'New call started (memory loaded)', {
      kind: 'divider',
      timestamp: Date.UTC(2026, 11, 19, 12, 0, 0),
    }),
    makeCaption('m-1', 'model', 'Open host turn', {
      isFinal: false,
      timestamp: Date.UTC(2026, 11, 19, 12, 1, 0),
    }),
  ];

  const now = Date.UTC(2026, 11, 19, 12, 5, 0);
  const next = appendRecalledMomentDivider(existing, recalledMoment, now);

  assert.equal(next.length, 3);
  assert.equal(next[0].id, 'div-call');
  assert.equal(next[1].isFinal, true);

  const divider = next[2];
  assert.equal(divider.speaker, 'system');
  assert.equal(divider.kind, 'divider');
  assert.equal(divider.isFinal, true);
  assert.equal(divider.text, 'Recalled Yesterday 11:10 AM');
  assert.deepEqual(divider.recalledMoment, recalledMoment);
  assert.equal(isDividerEntry(divider), true);

  // Excluded from spoken captions (consolidation / Live 1 re-seeding)
  const spoken = extractSpokenCaptions(next);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].text, 'Open host turn');

  // Excluded from moment recall extraction and cannot be recalled as a message target
  assert.equal(
    extractMomentRecall({
      targetMessageId: divider.id,
      captions: next,
      roomPersonaName: 'Maya',
    }),
    null
  );
  const after = [
    ...next,
    makeCaption('m-2', 'model', 'Oh right, that dungeon run!', {
      timestamp: Date.UTC(2026, 11, 19, 12, 5, 5),
    }),
  ];
  const neighborRecall = extractMomentRecall({
    targetMessageId: 'm-2',
    captions: after,
    roomPersonaName: 'Maya',
  });
  assert.ok(neighborRecall);
  assert.deepEqual(neighborRecall.excerptLines, [
    'Maya: Open host turn',
    'Maya: Oh right, that dungeon run!',
  ]);
});
