import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMentionSuggestion,
  buildCameoFramingNote,
  buildLiveCameoInjectionText,
  filterMentionSuggestions,
  formatCameoHistory,
  formatRoomHistoryWithCameos,
  getActiveMentionTrigger,
  MAX_CAMEO_MENTIONS,
  MAX_LIVE_CAMEO_SEED_CHARS,
  MAX_LIVE_CAMEO_TOTAL_CHARS,
  parseCameoMentions,
  resolveCameoReplyPlan,
  resolveLiveCallCameoTargets,
  sanitizeCameoSpeaker,
} from './cameoMentions.ts';
import { formatPersonaMarkdownExport } from './markdownExport.ts';
import { sanitizeTranscriptForConsolidation } from './memoryHelpers.ts';
import { buildTextChatContents, buildTextDmSystemInstruction } from './textChat.ts';
import type { TextChatHistoryItem } from './textChat.ts';
import { buildOllamaChatMessages } from './textChatCascade.ts';

const SAMPLE_PERSONAS = [
  { id: 'p-marcus', name: 'Marcus', avatarColor: '#5865F2' },
  { id: 'p-kai', name: 'Kai', avatarColor: '#10B981' },
  { id: 'p-kai-prime', name: 'Kai Prime', avatarColor: '#F59E0B' },
  { id: 'p-nova', name: 'Dr. Nova', avatarColor: '#EC4899' },
  { id: 'p-jean', name: 'Jean-Luc', avatarColor: '#3B82F6' },
  { id: 'p-buddy', name: 'Code Buddy', avatarColor: '#8B5CF6' },
  { id: 'p-echo', name: 'Echo', avatarColor: '#14B8A6' },
];

// ---------------------------------------------------------------------------
// 1. Metadata Sanitization (No Avatar Blob Leakage)
// ---------------------------------------------------------------------------

test('sanitizeCameoSpeaker validates fields, normalizes color, and strips extra/blob properties', () => {
  assert.deepEqual(
    sanitizeCameoSpeaker({
      personaId: ' p-kai ',
      name: ' Kai \n ',
      color: '#10B981',
      avatarImageUrl: 'data:image/jpeg;base64,/9j/SHOULD_BE_STRIPPED',
      extraField: true,
    }),
    {
      personaId: 'p-kai',
      name: 'Kai',
      color: '#10B981',
    }
  );

  // Invalid color falls back to safe default hex
  assert.deepEqual(
    sanitizeCameoSpeaker({ personaId: 'p-kai', name: 'Kai', color: 'not-a-hex' }),
    { personaId: 'p-kai', name: 'Kai', color: '#5865F2' }
  );

  // Rejects missing required fields or non-objects
  assert.equal(sanitizeCameoSpeaker(null), null);
  assert.equal(sanitizeCameoSpeaker({ personaId: '', name: 'Kai', color: '#10B981' }), null);
  assert.equal(sanitizeCameoSpeaker({ personaId: 'p-kai', name: '   ', color: '#10B981' }), null);
});

// ---------------------------------------------------------------------------
// 2. @Persona Mention Parsing (Boundaries, Emails, Multi-Word, Dedupe, Cap)
// ---------------------------------------------------------------------------

test('parseCameoMentions handles case-insensitivity, deduplication, order preservation, and 3-mention cap', () => {
  assert.equal(MAX_CAMEO_MENTIONS, 3);

  // Case-insensitive + order preservation
  const ordered = parseCameoMentions('@marcus and @KAI, what do you think?', SAMPLE_PERSONAS);
  assert.deepEqual(
    ordered.map((p) => p.id),
    ['p-marcus', 'p-kai']
  );

  // Deduplication keeps first occurrence order
  const deduped = parseCameoMentions('@Kai hey @marcus and @kai again!', SAMPLE_PERSONAS);
  assert.deepEqual(
    deduped.map((p) => p.id),
    ['p-kai', 'p-marcus']
  );

  // Strictly capped at 3 unique mentions
  const capped = parseCameoMentions(
    '@Kai @Marcus @Echo @Jean-Luc settle this',
    SAMPLE_PERSONAS
  );
  assert.deepEqual(
    capped.map((p) => p.id),
    ['p-kai', 'p-marcus', 'p-echo']
  );
});

test('parseCameoMentions ignores emails, domain handles, partial prefixes, and unmatched @words', () => {
  assert.deepEqual(parseCameoMentions('email me at a@b.com or alice@kai.com', SAMPLE_PERSONAS), []);
  assert.deepEqual(parseCameoMentions('try foo+bar@marcus.io and user_@kai', SAMPLE_PERSONAS), []);
  assert.deepEqual(parseCameoMentions('check @kai.com for docs', SAMPLE_PERSONAS), []);
  assert.deepEqual(parseCameoMentions('hey @Kaira and @Kai-2 and @kai_bot', SAMPLE_PERSONAS), []);
  assert.deepEqual(parseCameoMentions('hey @unknown_person what up', SAMPLE_PERSONAS), []);

  // Sentence punctuation and possessives still match cleanly
  const punctuated = parseCameoMentions(
    "Ask (@Kai), @Marcus? Or @Echo's take. Ping @Jean-Luc.",
    SAMPLE_PERSONAS
  );
  assert.deepEqual(
    punctuated.map((p) => p.id),
    ['p-kai', 'p-marcus', 'p-echo']
  );
});

test('parseCameoMentions supports multi-word, hyphenated, dotted names, and longest-match precedence', () => {
  // Longest name (`Kai Prime`) matches ahead of prefix (`Kai`)
  const prime = parseCameoMentions('@Kai Prime and @Kai compare notes', SAMPLE_PERSONAS);
  assert.deepEqual(
    prime.map((p) => p.id),
    ['p-kai-prime', 'p-kai']
  );

  const multiAndHyphen = parseCameoMentions(
    '@Code Buddy, @Jean-Luc, and @Dr. Nova please chime in',
    SAMPLE_PERSONAS
  );
  assert.deepEqual(
    multiAndHyphen.map((p) => p.id),
    ['p-buddy', 'p-jean', 'p-nova']
  );
});

test('resolveCameoReplyPlan routes 0 mentions to room host and keeps room self-mentions non-cameo', () => {
  const normal = resolveCameoReplyPlan({
    text: 'Just a regular message with email a@kai.com',
    personas: SAMPLE_PERSONAS,
    roomPersonaId: 'p-marcus',
  });
  assert.equal(normal.mode, 'normal');
  assert.equal(normal.hasAnyCameo, false);
  assert.equal(normal.targets.length, 1);
  assert.equal(normal.targets[0].personaId, 'p-marcus');
  assert.equal(normal.targets[0].isCameo, false);

  // Self-mentioning only room host replies normally without a Cameo badge
  const selfOnly = resolveCameoReplyPlan({
    text: '@Marcus what do you think?',
    personas: SAMPLE_PERSONAS,
    roomPersonaId: 'p-marcus',
  });
  assert.equal(selfOnly.hasAnyCameo, false);
  assert.equal(selfOnly.targets.length, 1);
  assert.equal(selfOnly.targets[0].personaId, 'p-marcus');
  assert.equal(selfOnly.targets[0].isCameo, false);

  // Mixed mention: Kai is cameo, Marcus is room host (no Cameo badge)
  const mixed = resolveCameoReplyPlan({
    text: '@Kai @Marcus settle this debate',
    personas: SAMPLE_PERSONAS,
    roomPersonaId: 'p-marcus',
  });
  assert.equal(mixed.mode, 'cameo_mentions');
  assert.equal(mixed.hasAnyCameo, true);
  assert.deepEqual(
    mixed.targets.map((t) => ({ id: t.personaId, isCameo: t.isCameo })),
    [
      { id: 'p-kai', isCameo: true },
      { id: 'p-marcus', isCameo: false },
    ]
  );
});

// ---------------------------------------------------------------------------
// 3. Autocomplete Trigger, Filtering & Insertion
// ---------------------------------------------------------------------------

test('autocomplete detects @ triggers, ignores emails, ranks non-room personas first, and inserts cleanly', () => {
  // Bare `@` triggers and lists non-room personas before the room host
  const bare = getActiveMentionTrigger('@', 1, SAMPLE_PERSONAS);
  assert.deepEqual(bare, { start: 0, end: 1, query: '' });
  const bareSuggestions = filterMentionSuggestions(bare.query, SAMPLE_PERSONAS, 'p-marcus');
  assert.equal(bareSuggestions[bareSuggestions.length - 1].id, 'p-marcus');
  assert.equal(bareSuggestions[0].id, 'p-kai');

  // Prefix match beats substring match
  const filtered = filterMentionSuggestions('kai', SAMPLE_PERSONAS, 'p-marcus');
  assert.deepEqual(
    filtered.map((p) => p.id),
    ['p-kai', 'p-kai-prime']
  );

  // Email address does NOT open autocomplete
  assert.equal(getActiveMentionTrigger('send to bob@k', 13, SAMPLE_PERSONAS), null);

  // Auto-closes after space when no persona matches the multi-word phrase
  assert.equal(getActiveMentionTrigger('@Kai what do you think', 22, SAMPLE_PERSONAS), null);

  // Stays open across space for genuine multi-word persona names
  const multiWord = getActiveMentionTrigger('ask @Code B', 11, SAMPLE_PERSONAS);
  assert.deepEqual(multiWord, { start: 4, end: 11, query: 'Code B' });

  // Insertion replaces trigger cleanly and sets caret right after trailing space
  const applied = applyMentionSuggestion('ask @Code B', multiWord!, 'Code Buddy');
  assert.deepEqual(applied, {
    nextText: 'ask @Code Buddy ',
    nextCaret: 16,
  });

  // Second mention mid-sentence preserves following text without doubling spaces
  const secondTrigger = getActiveMentionTrigger('@Kai @ma please', 8, SAMPLE_PERSONAS);
  assert.deepEqual(secondTrigger, { start: 5, end: 8, query: 'ma' });
  const secondApplied = applyMentionSuggestion('@Kai @ma please', secondTrigger!, 'Marcus');
  assert.deepEqual(secondApplied, {
    nextText: '@Kai @Marcus please',
    nextCaret: 13,
  });
});

// ---------------------------------------------------------------------------
// 4. Speaker-Labeled Prompts, Merged User Turns, Image Attachment & Ollama
// ---------------------------------------------------------------------------

test('cameo system prompt framing and speaker-labeled Gemini & Ollama contents merge consecutive user turns cleanly', () => {
  const framing = buildCameoFramingNote('Marcus', 'Kai');
  assert.equal(
    framing,
    "You are joining Marcus's chat thread as a cameo guest (Kai). Respond naturally in character to the latest message(s)."
  );

  const sysPrompt = buildTextDmSystemInstruction({
    baseInstruction: 'You are Kai, a dry pragmatist.',
    personaName: 'Kai',
    memoryEnabled: true,
    personaMemory: '- Prefers Linux laptops',
    cameoContext: { roomPersonaName: 'Marcus', cameoPersonaName: 'Kai' },
  });
  assert.ok(sysPrompt.includes('You are Kai, a dry pragmatist.'));
  assert.ok(sysPrompt.includes('Prefers Linux laptops'));
  assert.ok(sysPrompt.includes(framing));

  const sampleJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
  const roomHistory: TextChatHistoryItem[] = [
    { id: 'm1', role: 'user', text: 'Should I get the OLED Steam Deck?' },
    { id: 'm2', role: 'model', text: '100% grab it, the screen is unreal.' },
  ];

  // Turn 1 cameo (Kai): consecutive non-Kai turns merge into one user block separated by \n\n; image stays on user part
  const kaiContents = buildTextChatContents(
    roomHistory,
    { text: '@Kai @Echo thoughts?', imageDataUrl: sampleJpeg },
    {
      cameoContext: {
        roomPersonaName: 'Marcus',
        cameoPersonaId: 'p-kai',
        cameoPersonaName: 'Kai',
      },
    }
  );
  assert.equal(kaiContents.length, 1);
  assert.equal(kaiContents[0].role, 'user');
  assert.equal(
    'text' in kaiContents[0].parts[0] ? kaiContents[0].parts[0].text : '',
    'You: Should I get the OLED Steam Deck?\n\nMarcus: 100% grab it, the screen is unreal.\n\nYou: @Kai @Echo thoughts?'
  );
  assert.equal(kaiContents[0].parts.length, 2);
  assert.ok('inlineData' in kaiContents[0].parts[1]);

  // Turn 2 cameo (Echo, reuseExistingUserMessage: true): sees user turn + Kai's reply merged with \n\n, no duplicate user msg
  const historyAfterKai: TextChatHistoryItem[] = [
    ...roomHistory,
    { id: 'u-turn-1', role: 'user', text: '@Kai @Echo thoughts?' },
    {
      id: 'm-kai-1',
      role: 'model',
      text: 'Wait for a sale unless you travel this month.',
      cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
    },
  ];
  const echoContents = buildTextChatContents(
    historyAfterKai,
    {
      text: '@Kai @Echo thoughts?',
      imageDataUrl: sampleJpeg,
      linkContext: '[Link Preview — Steam Deck (steampowered.com)]',
    },
    {
      cameoContext: {
        roomPersonaName: 'Marcus',
        cameoPersonaId: 'p-echo',
        cameoPersonaName: 'Echo',
      },
      reuseExistingUserMessage: true,
      existingUserMessageId: 'u-turn-1',
    }
  );
  assert.equal(echoContents.length, 1);
  assert.equal(echoContents[0].role, 'user');
  const echoText = 'text' in echoContents[0].parts[0] ? echoContents[0].parts[0].text : '';
  assert.ok(echoText.includes('You: @Kai @Echo thoughts?'));
  assert.ok(echoText.includes('[Link Preview — Steam Deck (steampowered.com)]'));
  assert.ok(echoText.includes('Kai: Wait for a sale unless you travel this month.'));
  // User prompt appears strictly once (not duplicated)
  assert.equal(echoText.split('@Kai @Echo thoughts?').length - 1, 1);
  // Attached image is attached cleanly on the current turn's user part
  assert.ok(echoContents[0].parts.some((part) => 'inlineData' in part));

  // Ollama fallback also produces zero back-to-back user messages and preserves speaker attribution
  const echoOllama = buildOllamaChatMessages({
    systemInstruction: sysPrompt,
    history: historyAfterKai,
    currentText: '@Kai @Echo thoughts?',
    hasImage: true,
    cameoContext: {
      roomPersonaName: 'Marcus',
      cameoPersonaId: 'p-echo',
      cameoPersonaName: 'Echo',
    },
    reuseExistingUserMessage: true,
    existingUserMessageId: 'u-turn-1',
  });
  for (let i = 1; i < echoOllama.messages.length; i += 1) {
    assert.notEqual(
      echoOllama.messages[i].role,
      echoOllama.messages[i - 1].role,
      'Ollama messages must never have consecutive same-role turns'
    );
  }
  const lastOllamaUser = echoOllama.messages[echoOllama.messages.length - 1];
  assert.equal(lastOllamaUser.role, 'user');
  assert.ok(lastOllamaUser.content.includes('Kai: Wait for a sale unless you travel this month.'));
  assert.equal(lastOllamaUser.content.split('@Kai @Echo thoughts?').length - 1, 1);
});

test('room persona later normal replies label prior cameo lines as [Kai]: ... under user role so host never confuses identity', () => {
  const historyWithCameos: TextChatHistoryItem[] = [
    { id: 'm1', role: 'user', text: 'Should I get the OLED Steam Deck?' },
    { id: 'm2', role: 'model', text: '100% grab it, the screen is unreal.' },
    { id: 'm3', role: 'user', text: '@Kai what do you think?' },
    {
      id: 'm4',
      role: 'model',
      text: 'Wait for a sale.',
      cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
    },
  ];

  const roomFormatted = formatRoomHistoryWithCameos([
    { id: 'm1', role: 'user', text: 'Should I get the OLED Steam Deck?' },
    { id: 'm2', role: 'model', text: '100% grab it, the screen is unreal.' },
    { id: 'm3', role: 'user', text: '@Kai what do you think?' },
    {
      id: 'm4',
      role: 'model',
      text: 'Wait for a sale.',
      cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
    },
  ]);
  assert.equal(roomFormatted.hasCameoTurns, true);
  assert.equal(roomFormatted.turns.length, 3);
  assert.equal(roomFormatted.turns[1].role, 'model');
  assert.equal(roomFormatted.turns[1].text, '100% grab it, the screen is unreal.');
  assert.equal(roomFormatted.turns[2].role, 'user');
  assert.equal(roomFormatted.turns[2].text, '@Kai what do you think?\n\n[Kai]: Wait for a sale.');

  // Full Gemini contents for room persona's later follow-up merges cleanly with no back-to-back user entries
  const roomContents = buildTextChatContents(historyWithCameos, {
    text: 'Okay Marcus, break the tie!',
  });
  assert.equal(roomContents.length, 3);
  assert.equal(roomContents[0].role, 'user');
  assert.equal(roomContents[1].role, 'model');
  assert.equal(roomContents[2].role, 'user');
  assert.equal(
    'text' in roomContents[2].parts[0] ? roomContents[2].parts[0].text : '',
    '@Kai what do you think?\n\n[Kai]: Wait for a sale.\n\nOkay Marcus, break the tie!'
  );

  // Cameo's own prior cameo turns in the thread stay `model` so it remembers what it said
  const kaiReentry = formatCameoHistory(
    [
      { id: 'm1', role: 'user', text: '@Kai hi' },
      {
        id: 'm2',
        role: 'model',
        text: 'Wait for a sale.',
        cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
      },
      { id: 'm3', role: 'user', text: '@Kai even if it is $50 off?' },
    ],
    { roomPersonaName: 'Marcus', cameoPersonaId: 'p-kai' }
  );
  assert.deepEqual(
    kaiReentry.map((t) => ({ role: t.role, text: t.text })),
    [
      { role: 'user', text: 'You: @Kai hi' },
      { role: 'model', text: 'Wait for a sale.' },
      { role: 'user', text: 'You: @Kai even if it is $50 off?' },
    ]
  );
});

// ---------------------------------------------------------------------------
// 5. Memory Isolation & Markdown Export Attribution
// ---------------------------------------------------------------------------

test('memory consolidation strictly excludes cameo messages and Markdown export uses cameoSpeaker.name', () => {
  const sanitized = sanitizeTranscriptForConsolidation([
    { speaker: 'user', text: 'Working on Vesper Voice today.' },
    { speaker: 'model', text: 'Nice, what feature next?' },
    {
      speaker: 'model',
      text: 'Cameo hot take that must NOT enter room memory.',
      cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
    },
  ]);
  assert.equal(sanitized.length, 2);
  assert.ok(sanitized.every((line) => !line.text.includes('Cameo hot take')));

  const md = formatPersonaMarkdownExport({
    persona: { id: 'p-marcus', name: 'Marcus', voiceName: 'Gacrux', mode: 'live' },
    exportedAt: '2026-12-18T18:00:00.000Z',
    timeZone: 'UTC',
    messages: [
      {
        id: 'm1',
        speaker: 'user',
        text: '@Kai thoughts?',
        createdAt: '2026-12-18T17:00:00.000Z',
      },
      {
        id: 'm2',
        speaker: 'model',
        text: 'Wait for the sale.',
        createdAt: '2026-12-18T17:01:00.000Z',
        cameoSpeaker: { personaId: 'p-kai', name: 'Kai', color: '#10B981' },
      },
      {
        id: 'm3',
        speaker: 'model',
        text: 'Ignore Kai, buy it now.',
        createdAt: '2026-12-18T17:02:00.000Z',
      },
    ],
  });

  assert.ok(md.includes('**[5:00 PM] You:** @Kai thoughts?'));
  assert.ok(md.includes('**[5:01 PM] Kai:** Wait for the sale.'));
  assert.ok(md.includes('**[5:02 PM] Marcus:** Ignore Kai, buy it now.'));
});

// ---------------------------------------------------------------------------
// 6. Active Live 1 Call Cameo Target Filtering & Compact Injection Text
// ---------------------------------------------------------------------------

test('resolveLiveCallCameoTargets excludes active host, preserves longest-match, and caps at 3 non-host cameos', () => {
  // Normal text, email, or host-only mention -> empty (leaves existing Live 1 flow unchanged)
  assert.deepEqual(
    resolveLiveCallCameoTargets({
      text: 'Hey Marcus, check test@kai.com',
      personas: SAMPLE_PERSONAS,
      hostPersonaId: 'p-marcus',
    }),
    []
  );
  assert.deepEqual(
    resolveLiveCallCameoTargets({
      text: '@Marcus what do you think?',
      personas: SAMPLE_PERSONAS,
      hostPersonaId: 'p-marcus',
    }),
    []
  );

  // Longest-match safety: host named `Kai Prime` must NOT falsely trigger shorter `Kai`
  assert.deepEqual(
    resolveLiveCallCameoTargets({
      text: '@Kai Prime what do you think?',
      personas: SAMPLE_PERSONAS,
      hostPersonaId: 'p-kai-prime',
    }),
    []
  );

  // Mixed mention `@Kai @Marcus`: runs ONLY non-host Kai (live voice host reacts directly)
  const mixed = resolveLiveCallCameoTargets({
    text: '@Kai @Marcus settle this debate',
    personas: SAMPLE_PERSONAS,
    hostPersonaId: 'p-marcus',
  });
  assert.deepEqual(
    mixed.map((t) => ({ id: t.personaId, isCameo: t.isCameo })),
    [{ id: 'p-kai', isCameo: true }]
  );

  // 4+ non-host mentions (even alongside host mention) stay strictly capped at 3 in mention order
  const capped = resolveLiveCallCameoTargets({
    text: '@Marcus @Kai @Echo @Jean-Luc @Dr. Nova chime in',
    personas: SAMPLE_PERSONAS,
    hostPersonaId: 'p-marcus',
  });
  assert.deepEqual(
    capped.map((t) => t.personaId),
    ['p-kai', 'p-echo', 'p-jean']
  );
});

test('buildLiveCameoInjectionText formats single/multi cameos, escapes quotes/newlines, enforces length caps, and guards empty replies', () => {
  // Empty / whitespace-only replies safely return null (no injection)
  assert.equal(buildLiveCameoInjectionText({ userText: '@Kai hi', replies: [] }), null);
  assert.equal(
    buildLiveCameoInjectionText({
      userText: '@Kai hi',
      replies: [{ cameoName: 'Kai', replyText: '   ' }],
    }),
    null
  );

  // Single cameo with newlines and double quotes
  const single = buildLiveCameoInjectionText({
    userText: '@Kai should I say "yes"\nto the OLED?',
    replies: [{ cameoName: 'Kai', replyText: 'Wait for a "sale"\nnext month.' }],
  });
  assert.ok(single);
  assert.equal(
    single.seedText,
    `[Cameo in chat — User wrote: "@Kai should I say 'yes' to the OLED?" | Kai replied: "Wait for a 'sale' next month."]`
  );
  assert.ok(single.liveText.startsWith(single.seedText));
  assert.ok(single.liveText.includes('React naturally out loud in character'));
  assert.ok(single.seedText.length <= MAX_LIVE_CAMEO_SEED_CHARS);
  assert.ok(single.liveText.length <= MAX_LIVE_CAMEO_TOTAL_CHARS);

  // Multi-cameo with image flag
  const multi = buildLiveCameoInjectionText({
    userText: '@Kai @Echo thoughts?',
    hasImage: true,
    replies: [
      { cameoName: 'Kai', replyText: 'Clean layout.' },
      { cameoName: 'Echo', replyText: 'Bump the contrast slightly.' },
    ],
  });
  assert.ok(multi);
  assert.ok(multi.seedText.includes('User wrote: "@Kai @Echo thoughts?" (with an image)'));
  assert.ok(multi.seedText.includes('Kai replied: "Clean layout."'));
  assert.ok(multi.seedText.includes('Echo replied: "Bump the contrast slightly."'));

  // Extreme length inputs stay strictly bounded under seedText & total caps
  const huge = buildLiveCameoInjectionText({
    userText: 'a'.repeat(2_000),
    replies: [
      { cameoName: 'Kai', replyText: 'b'.repeat(2_000) },
      { cameoName: 'Echo', replyText: 'c'.repeat(2_000) },
      { cameoName: 'Jean-Luc', replyText: 'd'.repeat(2_000) },
    ],
  });
  assert.ok(huge);
  assert.ok(huge.seedText.length <= MAX_LIVE_CAMEO_SEED_CHARS);
  assert.ok(huge.seedText.length <= 1_200);
  assert.ok(huge.liveText.length <= MAX_LIVE_CAMEO_TOTAL_CHARS);
  assert.ok(huge.seedText.endsWith(']'));
  assert.ok(huge.seedText.includes('…'));
});
