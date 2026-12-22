import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateFlashLiteTokenEvents,
  calculateFlashLiteCost,
  estimatePaidApiCost,
} from './costEstimator.ts';
import {
  buildTextChatContents,
  buildTextDmSystemInstruction,
  canSubmitComposerMessage,
  DEFAULT_TEXT_CHAT_CONTEXT_WINDOW,
  DEFAULT_TEXT_CHAT_MODEL,
  MAX_TEXT_CHAT_CONTEXT_WINDOW,
  parseImageDataUrl,
  resolveComposerChannel,
  resolveTextChatModel,
  TEXT_DM_AUTO_CONSOLIDATE_TURNS,
  TEXT_DM_SYSTEM_HINT,
  trimTextChatHistory,
} from './textChat.ts';
import type { TextChatHistoryItem } from './textChat.ts';

// ---------------------------------------------------------------------------
// 1. Model Resolution & Constants
// ---------------------------------------------------------------------------

test('resolveTextChatModel defaults to gemini-3.5-flash-lite and validates overrides', () => {
  assert.equal(DEFAULT_TEXT_CHAT_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_TEXT_CHAT_CONTEXT_WINDOW, 28);
  assert.equal(MAX_TEXT_CHAT_CONTEXT_WINDOW, 30);
  assert.equal(TEXT_DM_AUTO_CONSOLIDATE_TURNS, 12);

  assert.equal(resolveTextChatModel(), 'gemini-3.5-flash-lite');
  assert.equal(resolveTextChatModel(undefined, 'gemini-3.5-flash'), 'gemini-3.5-flash');
  assert.equal(
    resolveTextChatModel('gemini-3.5-flash-lite', 'gemini-3.5-flash'),
    'gemini-3.5-flash-lite'
  );
  // Rejects whitespace/injection strings cleanly
  assert.equal(resolveTextChatModel('bad model/name!', 'also invalid '), 'gemini-3.5-flash-lite');
  assert.equal(resolveTextChatModel('', '  '), 'gemini-3.5-flash-lite');
});

// ---------------------------------------------------------------------------
// 2. Context-Window Trimming (24–30 Non-System Messages) & Multimodal Turns
// ---------------------------------------------------------------------------

test('trimTextChatHistory strips system/dividers, caps at 28 default and 30 max, and preserves image placeholders without base64', () => {
  const raw: TextChatHistoryItem[] = [];
  for (let i = 1; i <= 40; i += 1) {
    if (i % 10 === 0) {
      raw.push({ role: 'system', kind: 'divider', text: 'New call started (memory loaded)' });
    }
    raw.push({
      role: i % 2 === 1 ? 'user' : 'model',
      text: `Message #${i}`,
    });
  }
  // Add a historical image-only turn with no text and verify base64 is NOT echoed
  raw.push({
    role: 'user',
    text: '',
    hasImage: true,
    imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  raw.push({
    role: 'model',
    text: 'Nice screenshot!',
  });

  const defaultTrimmed = trimTextChatHistory(raw);
  assert.equal(defaultTrimmed.length, 28);
  assert.equal(defaultTrimmed[0].text, 'Message #15');
  assert.equal(defaultTrimmed[defaultTrimmed.length - 2].text, '[Shared an image]');
  assert.equal(defaultTrimmed[defaultTrimmed.length - 1].text, 'Nice screenshot!');
  assert.ok(defaultTrimmed.every((m) => m.role === 'user' || m.role === 'model'));

  // Supports 24-message window and clamps anything > 30 down to 30
  assert.equal(trimTextChatHistory(raw, 24).length, 24);
  assert.equal(trimTextChatHistory(raw, 99).length, 30);
});

test('buildTextChatContents aligns leading model turns, coalesces consecutive roles, and attaches current JPEG image', () => {
  const history: TextChatHistoryItem[] = [
    { role: 'model', text: 'Orphaned leading model message after trim' },
    { role: 'user', text: 'First user line' },
    { role: 'user', text: 'Second consecutive user line' },
    { role: 'model', text: 'Model reply' },
    { role: 'system', text: 'Divider ignored' },
  ];

  const sampleJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const contents = buildTextChatContents(history, {
    text: 'Check out this bug',
    imageDataUrl: sampleJpeg,
  });

  assert.equal(contents.length, 3);
  assert.equal(contents[0].role, 'user');
  assert.deepEqual(contents[0].parts, [{ text: 'First user line\nSecond consecutive user line' }]);
  assert.equal(contents[1].role, 'model');
  assert.deepEqual(contents[1].parts, [{ text: 'Model reply' }]);
  assert.equal(contents[2].role, 'user');
  assert.deepEqual(contents[2].parts, [
    { text: 'Check out this bug' },
    {
      inlineData: {
        mimeType: 'image/jpeg',
        data: '/9j/4AAQSkZJRgABAQAAAQABAAD/',
      },
    },
  ]);

  // Image-only turn without text gets a subtle prompt alongside inlineData
  const imageOnly = buildTextChatContents([], {
    text: '   ',
    imageDataUrl: sampleJpeg,
  });
  assert.equal(imageOnly.length, 1);
  assert.equal(imageOnly[0].role, 'user');
  assert.equal(imageOnly[0].parts.length, 2);
  assert.ok('text' in imageOnly[0].parts[0] && imageOnly[0].parts[0].text.length > 0);
  assert.ok('inlineData' in imageOnly[0].parts[1]);

  // Consecutive user turn when history already ends on user merges cleanly
  const mergedTrailingUser = buildTextChatContents(
    [{ role: 'user', text: 'Hey?' }],
    { text: 'You there?' }
  );
  assert.equal(mergedTrailingUser.length, 1);
  assert.equal(mergedTrailingUser[0].role, 'user');
  assert.deepEqual(mergedTrailingUser[0].parts, [{ text: 'Hey?\nYou there?' }]);
});

test('parseImageDataUrl validates MIME types, normalizes jpg, and enforces size caps', () => {
  const validJpg = parseImageDataUrl('data:image/jpg;base64,AAAA');
  assert.ok(validJpg);
  assert.equal(validJpg.mimeType, 'image/jpeg');
  assert.equal(validJpg.data, 'AAAA');

  assert.equal(parseImageDataUrl('data:text/plain;base64,AAAA'), null);
  assert.equal(parseImageDataUrl('https://example.com/pic.jpg'), null);
  assert.equal(parseImageDataUrl('data:image/jpeg;base64,AAAA', 10), null);
});

// ---------------------------------------------------------------------------
// 3. Text-DM Prompt Composition
// ---------------------------------------------------------------------------

test('buildTextDmSystemInstruction composes persona name, local time, Living Memory, and Discord text-DM hint', () => {
  const fixedNow = new Date('2026-12-18T14:30:00.000Z');
  const fullPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are a sharp, witty buddy.',
    personaName: 'Nova',
    now: fixedNow,
    timeZone: 'America/New_York',
    memoryEnabled: true,
    useGlobalMemory: true,
    injectRecaps: false,
    globalMemory: '- Uses TypeScript and Postgres',
    aboutYouProfile: {
      name: 'Alex',
      birthdayOrAge: '1999-01-01',
      gender: '',
      location: 'Austin',
      syncToGlobalMemory: true,
    },
    personaMemory: '- Building Vesper Voice together',
    recentSummaries: [{ summary: 'Talked about audio worklets', createdAt: '2026-12-17T10:00:00Z' }],
  });

  assert.ok(fullPrompt.includes('Your name is "Nova".'));
  assert.ok(fullPrompt.includes('Current local date & time:'));
  assert.ok(fullPrompt.includes('December 18, 2026'));
  assert.ok(fullPrompt.includes('[LIVING MEMORY — BACKGROUND CONTEXT]'));
  assert.ok(fullPrompt.includes('Name: Alex'));
  assert.ok(fullPrompt.includes('Building Vesper Voice together'));
  // Recaps stay excluded when injectRecaps is false
  assert.ok(!fullPrompt.includes('Talked about audio worklets'));
  // Discord text-DM hint is appended
  assert.ok(fullPrompt.includes(TEXT_DM_SYSTEM_HINT));
  assert.ok(fullPrompt.includes('[TEXT DM MODE]'));

  // When memoryEnabled is false, memory blocks are omitted while identity, time & text-DM hint stay
  const statelessPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are a sharp, witty buddy.',
    personaName: 'Nova',
    now: fixedNow,
    timeZone: 'America/New_York',
    memoryEnabled: false,
    globalMemory: '- Should not appear',
    personaMemory: '- Should not appear either',
  });
  assert.ok(statelessPrompt.includes('Your name is "Nova".'));
  assert.ok(statelessPrompt.includes('Current local date & time:'));
  assert.ok(!statelessPrompt.includes('Should not appear'));
  assert.ok(statelessPrompt.includes('[TEXT DM MODE]'));

  // Text DM with >= 2h gap injects passive Last conversation ended line; < 2h omits it
  const afterGapPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are a sharp, witty buddy.',
    personaName: 'Nova',
    now: new Date('2026-12-18T20:00:00.000Z'), // 3:00 PM EST
    timeZone: 'America/New_York',
    lastMessageAt: new Date('2026-12-18T15:00:00.000Z'), // 10:00 AM EST (~5h ago)
    memoryEnabled: true,
  });
  assert.ok(
    afterGapPrompt.includes(
      'Last conversation ended: ~5 hours ago. (A brand-new conversation is starting now; prior messages are past history, not seconds ago. Do not greet by announcing the elapsed time unless it comes up naturally.)'
    )
  );
  assert.ok(afterGapPrompt.includes('[TEXT DM MODE]'));

  const sameSessionPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are a sharp, witty buddy.',
    personaName: 'Nova',
    now: new Date('2026-12-18T20:00:00.000Z'),
    timeZone: 'America/New_York',
    lastMessageAt: new Date('2026-12-18T19:55:00.000Z'), // 5m ago
    memoryEnabled: true,
  });
  assert.ok(!sameSessionPrompt.includes('Last conversation ended:'));

  const shortBreakDmPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are a sharp, witty buddy.',
    personaName: 'Nova',
    now: new Date('2026-12-18T20:00:00.000Z'), // 3:00 PM EST
    timeZone: 'America/New_York',
    lastMessageAt: new Date('2026-12-18T19:15:00.000Z'), // 45m ago (2:15 PM EST)
    memoryEnabled: true,
  });
  assert.ok(
    shortBreakDmPrompt.includes('Last conversation ended: 45 minutes ago (2:15 PM).')
  );

  // buildTextChatContents injects temporal boundary note after >= 2h / multi-day gap and omits it when < 2h
  const staleDmContents = buildTextChatContents(
    [
      { role: 'user', text: 'Make me.', createdAt: '2026-12-06T23:42:00.000Z' },
      { role: 'model', text: 'Get lost.', createdAt: '2026-12-06T23:42:10.000Z' },
    ],
    { text: 'Who is this?' },
    {
      now: '2026-12-21T16:53:00.000Z',
      timeZone: 'America/New_York',
    }
  );
  const lastPart = staleDmContents[staleDmContents.length - 1]?.parts[0];
  assert.ok(lastPart && 'text' in lastPart);
  assert.ok(
    lastPart.text.includes(
      'End of past history — 15 days have passed. Brand-new text exchange starting now on Dec 21, 11:53 AM.'
    )
  );
  assert.ok(lastPart.text.includes('Who is this?'));

  const recentDmContents = buildTextChatContents(
    [
      { role: 'user', text: 'Hey', createdAt: '2026-12-21T16:48:00.000Z' },
      { role: 'model', text: 'Yo', createdAt: '2026-12-21T16:48:10.000Z' },
    ],
    { text: 'Still there?' },
    {
      now: '2026-12-21T16:53:00.000Z',
      timeZone: 'America/New_York',
    }
  );
  const recentLastPart = recentDmContents[recentDmContents.length - 1]?.parts[0];
  assert.ok(recentLastPart && 'text' in recentLastPart);
  assert.ok(!recentLastPart.text.includes('End of past history'));
  assert.equal(recentLastPart.text, 'Still there?');

  const shortGapDmContents = buildTextChatContents(
    [
      { role: 'user', text: 'Hey', createdAt: '2026-12-21T16:30:00.000Z' },
      { role: 'model', text: 'Yo', createdAt: '2026-12-21T16:30:10.000Z' },
    ],
    { text: 'Still there?' },
    {
      now: '2026-12-21T16:53:00.000Z',
      timeZone: 'America/New_York',
    }
  );
  const shortGapLastPart = shortGapDmContents[shortGapDmContents.length - 1]?.parts[0];
  assert.ok(shortGapLastPart && 'text' in shortGapLastPart);
  assert.ok(
    shortGapLastPart.text.includes(
      'End of past history — 23 minutes have passed (last message at 11:30 AM). Brand-new text exchange starting now on Dec 21, 11:53 AM.'
    )
  );
});

// ---------------------------------------------------------------------------
// 4. Composer Channel Routing (Idle, Browsing Other Mid-Call, Active Call)
// ---------------------------------------------------------------------------

test('resolveComposerChannel unlocks text_dm whenever viewed persona is not in a call and preserves live/duplex calls', () => {
  // Idle (even for Duplex-mode personas) -> unlocked text_dm
  assert.equal(
    resolveComposerChannel({
      isCallActive: false,
      callStatus: 'idle',
      callPersonaId: null,
      viewedPersonaId: 'p-duplex',
      isCallDuplex: true,
    }),
    'text_dm'
  );

  // Browsing Persona B while on active Live 1 or Duplex 1 call with Persona A -> unlocked text_dm
  assert.equal(
    resolveComposerChannel({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-b',
      isCallDuplex: false,
    }),
    'text_dm'
  );
  assert.equal(
    resolveComposerChannel({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-b',
      isCallDuplex: true,
    }),
    'text_dm'
  );

  // Viewing active connected Live 1 call persona -> live_call (unchanged WS path)
  assert.equal(
    resolveComposerChannel({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-a',
      isCallDuplex: false,
    }),
    'live_call'
  );

  // Viewing active connecting/reconnecting Live 1 call persona -> call_transitioning
  assert.equal(
    resolveComposerChannel({
      isCallActive: true,
      callStatus: 'reconnecting',
      callPersonaId: 'p-a',
      viewedPersonaId: 'p-a',
      isCallDuplex: false,
    }),
    'call_transitioning'
  );

  // Viewing active Duplex 1 call persona -> duplex_locked
  assert.equal(
    resolveComposerChannel({
      isCallActive: true,
      callStatus: 'connected',
      callPersonaId: 'p-b',
      viewedPersonaId: 'p-b',
      isCallDuplex: true,
    }),
    'duplex_locked'
  );
});

test('canSubmitComposerMessage allows image-only sends in any composable mode and blocks empty or locked sends', () => {
  // Empty / whitespace-only without image -> disabled
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: false,
      hasSlashCommandHint: false,
      draftText: '',
      hasStagedImage: false,
    }),
    false
  );
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: false,
      hasSlashCommandHint: false,
      draftText: '   \n\t  ',
      hasStagedImage: false,
    }),
    false
  );

  // Image-only attachment with empty text -> enabled whenever composable (both Text DM and Live 1 call)
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: false,
      hasSlashCommandHint: false,
      draftText: '',
      hasStagedImage: true,
    }),
    true
  );

  // Text-only without image -> enabled
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: false,
      hasSlashCommandHint: false,
      draftText: 'hello',
      hasStagedImage: false,
    }),
    true
  );

  // Blocked while sending unless slash command hint overrides
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: true,
      hasSlashCommandHint: false,
      draftText: '',
      hasStagedImage: true,
    }),
    false
  );
  assert.equal(
    canSubmitComposerMessage({
      canCompose: true,
      isTextChatSending: true,
      hasSlashCommandHint: true,
      draftText: '/help',
      hasStagedImage: false,
    }),
    true
  );

  // Blocked when composer cannot compose (duplex_locked / call_transitioning)
  assert.equal(
    canSubmitComposerMessage({
      canCompose: false,
      isTextChatSending: false,
      hasSlashCommandHint: false,
      draftText: 'hello',
      hasStagedImage: true,
    }),
    false
  );
});

// ---------------------------------------------------------------------------
// 5. text_chat Token & Paid-API Value Aggregation
// ---------------------------------------------------------------------------

test('aggregateFlashLiteTokenEvents combines memory consolidation and text_chat events cleanly', () => {
  const aggregated = aggregateFlashLiteTokenEvents([
    { operation: 'memory_auto', inputTokens: 2_000, outputTokens: 300, totalTokens: 2_300 },
    { operation: 'memory_checkpoint', inputTokens: 1_500, outputTokens: 200, totalTokens: 1_700 },
    { operation: 'text_chat', inputTokens: 1_000, outputTokens: 150, totalTokens: 1_150 },
    { operation: 'text_chat', inputTokens: 1_500, outputTokens: 350, totalTokens: 1_850 },
  ]);

  assert.equal(aggregated.runs, 4);
  assert.equal(aggregated.memoryRuns, 2);
  assert.equal(aggregated.textChatRuns, 2);
  assert.equal(aggregated.inputTokens, 6_000);
  assert.equal(aggregated.outputTokens, 1_000);
  assert.equal(aggregated.totalTokens, 7_000);
  assert.equal(aggregated.memoryTokens, 4_000);
  assert.equal(aggregated.textChatTokens, 3_000);
  assert.equal(aggregated.textChatInputTokens, 2_500);
  assert.equal(aggregated.textChatOutputTokens, 500);

  // Exact Flash-Lite cost: (6000/1e6)*0.30 + (1000/1e6)*2.50 = 0.0018 + 0.0025 = $0.0043
  assert.equal(aggregated.flashLiteCost, calculateFlashLiteCost(6_000, 1_000));
  assert.equal(aggregated.flashLiteCost, 0.0043);

  // Text-only usage with 0 Live 1 voice duration yields exact Flash-Lite cost and $0 Live 1 cost
  const textOnlyEstimate = estimatePaidApiCost({
    timeframe: 'today',
    flashLiteInputTokens: aggregated.inputTokens,
    flashLiteOutputTokens: aggregated.outputTokens,
    live1DurationSeconds: 0,
    live1UserTurns: 0,
    live1AiTurns: 0,
  });
  assert.equal(textOnlyEstimate.live1Cost, 0);
  assert.equal(textOnlyEstimate.duplex1Cost, 0);
  assert.equal(textOnlyEstimate.flashLiteCost, 0.0043);
  assert.equal(textOnlyEstimate.totalEstimatedCost, 0.0043);
});
