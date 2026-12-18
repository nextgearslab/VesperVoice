# GEMINI.md — Vesper Voice Agent Instructions & Living Repo Map

> **Mandatory First Step:** Read `docs/VISION.md` before planning or implementing any UI, UX, prompt, or backend change.

## 1. Agent Operating Rules
- **Respect the Vision:** Vesper Voice is a **personal-first Discord Voice & Screen-Share AI Companion Workbench**. Never strip power features (`Live 1 / Duplex 1`, raw `System Instructions`, BYOK API keys, Pro Telemetry, JSON backup) or invent SaaS billing/Stripe flows.
- **Maintain This Living Map:** Whenever you add, rename, move, or remove files, API routes, DB tables, or major architecture behaviors, **update `GEMINI.md`** in the same task so all agents stay synced.
- **Be Direct & Practical:** No over-engineering, no corporate fluff, no unrequested abstractions.
- **Zero Native C++ Addons:** Keep `node:22-alpine` clean. Use pure-JS `pg` and `node:crypto` (AES-256-GCM) only.

## 2. Strict Do-Not-Regress Boundaries
**DO NOT MODIFY** these files without explicit user instruction:
- `src/duplex/duplexClient.ts`
- `src/server/duplexBridge.ts`
- `src/server/liveConfig.ts`

Critical engine invariants to preserve:
- **Live 1 (Daily Driver — BidiGenerateContent WS):**
  - `gemini-live-1` GA default (`gemini-4-live` legacy fallback), `ThinkingLevel.MINIMAL`, `contextWindowCompression` (14k/8k), `sessionResumption` across ~10m `goAway` + 30-line fallback re-seed.
  - Flush on Mute (`audioStreamEnd: true`), VAD (`START_SENSITIVITY_LOW` / `END_SENSITIVITY_HIGH`, 200ms/500ms), proactive audio (no aggressive 7–12s watchdog).
  - Google Search Grounding defaulted OFF (HTTP 429 on Free Tier).
  - Supports mid-call text/Ctrl+V image paste, Snap Screen, Camera, and Watch Screen (1 frame/8s).
- **Duplex 1 (Full-Duplex + 1 FPS Screen/Camera — `/ws/duplex`):**
  - `gemini-live-duplex-1` (`v1beta`, 5 RPD / 2 RPM / 1 concurrent, 15m max / 60s idle auto-disconnect).
  - Upstream URL `wss://generativelanguage.googleapis.com/v1beta/interactions/live` (no `/ws/`), HTTP header `x-goog-api-key` (prefers custom/decrypted DB key).
  - `interaction.create` top-level `store: false`, `input.audio.append` & `input.video.append` with NO `mime_type`, `input.audio.stop`, `interaction.disconnect`, strict `transcript_id` Map role separation (`user` vs `model`).

## 3. Stack & Infrastructure
- **Frontend:** React 19, Vite 8, Tailwind v4, installable dark-mode PWA (`manifest.webmanifest`, `100dvh` safe-area layout).
- **Backend:** Express + `ws` (`tsx server.ts` on port `3000`).
- **Database:** PostgreSQL 16 (`pg` pure JS with auto-migrations).
- **Deployment:** Self-hosted Docker (`vesper-voice` + `vesper-db`) behind Cloudflare Tunnel at `https://vesper.nextgearslab.com`. A 1-minute cron (`update.sh`) pulls `main`, sets `BUILD_SHA` & `BUILD_TIME`, and rebuilds automatically on push.

## 4. Living Codebase Map
*(Agents: keep exact `src/` file paths accurate here whenever adding, renaming, moving, or removing files.)*

### Docs & Server Entry
- `docs/VISION.md` — Product North Star, anti-goals, memory & session-reset rails.
- `GEMINI.md` — Agent rules, do-not-regress boundaries, living architecture map.
- `server.ts` — Express server, Live 1 `/ws/live` bridge (`attachLiveBridge`), WS upgrade routing (`/ws/live` & `/ws/duplex`), `/api/health` (`BUILD_SHA` / `BUILD_TIME`), `/api/personas/generate`, `/api/voices/preview`, and router mounts.

### Backend (`src/server/`)
- `src/server/liveConfig.ts` *(DO NOT REGRESS)* — Live 1 session config, API key resolution, resumption fallback helpers, and caption seed turns.
- `src/server/duplexBridge.ts` *(DO NOT REGRESS)* — Duplex 1 upstream WebSocket bridge (`/ws/duplex`).
- `src/server/db.ts` — PostgreSQL 16 `pg` pool and idempotent auto-migrations (`MIGRATION_SQL`).
- `src/server/auth.ts` — Auth routes (`/api/auth/me`, `/register`, `/login`, `/logout`), 30-day HTTP-only session cookies, `requireAuth`, `requireAdmin`, `authenticateWsUpgrade`, `touchUserLastActive` (60s-throttled `last_active_at` + login `last_login_at`), and `getUserDecryptedApiKey`.
- `src/server/cryptoUtils.ts` — Pure-JS `node:crypto` AES-256-GCM API key encryption/decryption and `SESSION_SECRET` helpers.
- `src/server/storageRoutes.ts` — Protected REST API (`/api/personas*`, `/api/personas/:id/messages*` with `input_mode`/`has_image`/`attachment_count`, `/api/personas/:id/reset`, `/api/templates*`, `/api/settings`, `/api/import`, `/api/memory/global`, `/api/personas/:id/memory`, `/api/personas/:id/memory/consolidate` with exact `ai_token_events` logging per trigger, `/api/personas/:id/summaries/:summaryId`, `/api/usage/*` with granular session telemetry counters, `/api/stats?range=today|7d|30d|all&tz=...` with Flash-Lite token stats & Paid-API value estimates).
- `src/server/memoryEngine.ts` — 3-layer memory distiller (`gemini-3.5-flash-lite`) structured `personaMemoryItems` schema & prompt builders (passes `id`, `PINNED`, `mentions`, `age`; protects pinned lore, reinforces existing items instead of duplicating, and smartly compacts around the ~400w budget), plus `extractGeminiUsageMetadata`; re-exports pure helpers from `src/utils/memoryHelpers.ts`.
- `src/server/adminRoutes.ts` — Admin-only endpoints (`/api/admin/overview?tz=...` with Postgres storage health, table row counts incl. `ai_token_events`, Today/7D/30D talk time, server Flash-Lite exact token stats & Estimated Paid-API Value saved, live `<60s` In-Call status, Last Active/Login, and You/AI message split; `/config`; `/invites`; `/invites/:code`) for `VSP-XXXX-XXXX` invites & public registration toggle (`app_config`).
- `src/server/usageSessions.ts` — Usage session duration clamping, abandoned session reconciliation, `ACTIVE_CALL_HEARTBEAT_WINDOW_SECONDS` (60s), and `resolveSafePostgresTimeZone` IANA validator.
- `src/server/personaGenerator.ts` — Structured JSON persona generator prompt & schema.
- `src/server/voicePreview.ts` — Gemini TTS voice preview request/response helpers.
- `src/server/buildInfo.ts` — Resolves `BUILD_SHA` and `BUILD_TIME` for `/api/health`.

### Frontend Shell, Components & Media (`src/`)
- `src/main.tsx`, `src/index.css` — React 19 entry point and Tailwind v4 dark-mode / `100dvh` safe-area styles.
- `src/App.tsx` — Root workbench shell, auth/DB hydration, persona & memory state, Start/End Call orchestration, mid-call & post-call memory consolidation, keyboard shortcuts, and modal/drawer wiring.
- `src/components/VoiceStage.tsx` — Active & idle Discord hangout stage, ambient aura, call controls, screen/camera actions, and `loading_memory` status display.
- `src/components/LiveCaptions.tsx` — Persistent persona transcript view with clickable pasted/snapped image thumbnails (`TranscriptImageLightbox`), rock-solid continuous auto-scroll (persistent `Follow` / `Paused` header toggle, `ResizeObserver` + image `onLoad` re-pinning, intentional scroll-up detection & animated `↓ Latest captions` pill), safe inline text formatting (`*italic*`, `**bold**`, `` `code` ``) preserving `<mark>` search highlighting & plain-text copy, delete line, mid-call text/image composer, and compact `Reset` menu (`Clear Chat` vs. `Full Reset` with inline confirmation).
- `src/components/TranscriptImageLightbox.tsx` — Native `<dialog>` fullscreen lightbox for pasted/snapped transcript images with zoom/pan (`Fit`, `100%`, `150%`, `200%`, `−`/`+` up to `400%`, wheel/pinch zoom, drag pan, double-click toggle), caption/timestamp header, natural dimensions/KB readout, and `Esc` / light-dismiss close.
- `src/components/PersonaStatsModal.tsx` — Native `<dialog>` per-persona stats shortcut modal (triggered next to `Customize`) showing `Today`/`7D`/`30D`/`All Time` talk time, `% of total`, rank, calls, You/AI message split, images sent, voice/mode, saved memory summary, and link to Full Stats & Insights.
- `src/components/SnowfallOverlay.tsx` — Lightweight `pointer-events-none` `<canvas>` seasonal snowfall overlay (pauses when tab is hidden, respects `prefers-reduced-motion`) paired with optional subtle frost dock/card accents controlled by `SettingsDrawer`.
- `src/components/PersonaSidebar.tsx` — Persona DM list (pinned + recency sorted), search, quick switch, and new-persona entry.
- `src/components/VisionPreviewStage.tsx` — Live screen-share / camera preview stage (`Live Video | AI Frame` toggle, `Flip`/`Switch`, `Stop`) with Expand / click-to-expand native `<dialog>` fullscreen lightbox, exact transmitted frame resolution & KB readout, and zoom/pan (`Fit`, `100%`, `150%`, `200%`, `−`/`+` up to `400%`, wheel/pinch zoom, drag pan, `Esc`).
- `src/components/AudioVisualizerCanvas.tsx` — Real-time input/output audio waveform/orb visualizer.
- `src/components/MiniCallOverlay.tsx` — Document Picture-in-Picture mini call overlay.
- `src/components/PersonaAvatar.tsx` — Color, icon, or image avatar renderer for personas.
- `src/components/TelemetryStrip.tsx` — Compact Discord-style Signal Pill (default) expanding to a 2-tier Pro Telemetry grid (2×2 mobile / 4-column desktop metrics + uniform active mode badge rail with clarified `Camera · Next Xs` / `Watch · Next Xs` / `1 FPS` labels) and hover+tap plain-English `(i)` native top-layer tooltips.
- `src/components/MemoryDrawer.tsx` — 3-layer Living Memory drawer (`Persona`, `Global` with compact `About You` structured profile, clear `Birthday` input + calendar picker + auto-calculated age badge & `Copy to Global Memory`, `Recaps` tabs; Persona items show inline date + local time e.g. `Dec 17 · 5:17 PM`, `×N` reinforcement pills when `> 1`, and 1-click `Pin / Unpin` next to `×`, plus `+ Add item` and metadata-preserving `Raw` edit; unambiguous `Memory Enabled`, `Include Global & About You`, `Auto-update after calls`, and `Include Call Recaps in calls` toggles; manual `Consolidate Now`; 1-click recap delete).
- `src/components/PersonaModal.tsx` — Persona Customize / Create / AI Generate modal (voice preview, mode, avatar, raw `System Instructions`, `Save as Template`, and `Templates` tab with user custom templates CRUD + 6 built-in starters, primary `Use Template` editor load + secondary `Quick Add`).
- `src/components/SettingsDrawer.tsx` — Call Settings drawer (BYOK API key, Live model, Google Search toggle, PTT, call chimes, Pro Telemetry toggle, local `Snowfall Effect` toggle, audio devices, JSON export/import).
- `src/components/ActivityLogDrawer.tsx` — Live call & memory event log drawer.
- `src/components/StatsModal.tsx` — Personal analytics modal with `Today` / `7D` / `30D` / `All Time` switcher, `Daily` / `Weekly` / `Monthly` rollup chart, You vs AI & Voice vs Typed message breakdown, Images/Screen/Camera/Reconnect counters, Engines/Models/Devices (`Desktop`/`Mobile`/`PWA`) breakdown, `API Usage & Estimated Value` card (exact `gemini-3.5-flash-lite` runs/tokens/cost, Live 1 / Duplex 1 / Flash-Lite split, Total Saved on Free Tier, and Projected 30-Day Pace), 24h local Peak Hours bar chart, and Per-Persona `% share` (preserving deleted personas via `persona_name_snapshot`).
- `src/components/AdminModal.tsx` — Admin-only Instance & Storage Health strip (`pg_database_size`, table row counts incl. `ai_token_events`, Today/7D/30D server talk time, active calls, server Flash-Lite exact tokens/runs & Estimated Paid-API Value saved), live `<60s` `In Call` / `Online` badges, `Last Active` & `Last Login`, `You / AI` message split, invite code manager (`VSP-XXXX-XXXX`), and public registration toggle.
- `src/components/AuthScreen.tsx` — Login / invite-gated registration screen.

### Hooks, Transport, Audio & Constants
- `src/hooks/useLiveVoiceCall.ts` — Live 1 WebSocket (`/ws/live`) lifecycle, VAD/mic/PTT, vision watch, session resumption, fresh Start Call `resolveSystemInstruction` handoff, and 30-line fallback transcript seeding.
- `src/hooks/useDuplexVoiceCall.ts` — Duplex 1 (`/ws/duplex`) call lifecycle, 1 FPS vision streaming, and fresh Start Call `resolveSystemInstruction` / `composedSystemInstruction` handoff.
- `src/hooks/useUsageSessionTracker.ts` — Tracks active call sessions (`/api/usage/start` with `engine`, `model`, `persona_name_snapshot`, `device_type`; 20s heartbeat, immediate first-latch flush on mid-call `screenWatchUsed`/`cameraUsed`, and keepalive `/end` with monotonic `user_turns`, `ai_turns`, `images_sent`, `screen_watch_used`, `camera_used`, `reconnect_count`).
- `src/hooks/useDocumentPip.ts` — Document Picture-in-Picture window lifecycle for `MiniCallOverlay`.
- `src/duplex/duplexClient.ts` *(DO NOT REGRESS)* — Duplex 1 client transport and `transcript_id` role separation.
- `src/audio/voiceAudioEngine.ts`, `src/audio/audioCheckEngine.ts`, `src/audio/callChimes.ts` — WebAudio PCM capture/playback, mic check, and call chimes.
- `src/constants/defaultPrompt.ts`, `src/constants/personas.ts`, `src/constants/personaTemplates.ts` — Default Live model IDs, voice catalog, starter personas, and prompt templates.

### Client Storage, API Sync & Pure Utilities (`src/utils/`)
- `src/utils/syncClient.ts` — Typed REST client for auth, personas, custom persona templates (`/api/templates*`), messages (`clearDbMessages`, `deleteDbMessage`, `resetDbPersona`), settings, bulk import, usage/stats, admin, and 3-layer memory endpoints.
- `src/utils/memoryHelpers.ts` — Pure 3-layer memory types (`MemoryItem`, `AboutYouProfile`, `GlobalMemoryState`, `PersonaMemoryState`), defaults (`memoryEnabled: true`, `injectRecaps: false`), structured per-item metadata (`migratePlainTextToMemoryItems`, `resolveMemoryItems`, `serializeMemoryItemsToContent`, `reconcileMemoryItemsWithRawText`, `addMemoryItem`, `removeMemoryItemById`, `togglePinMemoryItemById`, `rewritePersonaNameInMemoryItems`, `sortMemoryItemsForDisplay`, `mergeConsolidatedMemoryItems`, `enforcePersonaMemoryBudget`, `formatMemoryItemAgeForPrompt`, `formatMemoryItemDisplayMeta`), Start Call local date/time formatting & injection (`formatCurrentLocalDateTime`, `buildCurrentLocalDateTimeLine`, `ensureCurrentLocalDateTimeInInstruction`), birthday/age parsing & auto-calculation (`parseBirthdayInput`, `calculateAgeFromBirthday`, `formatBirthdayFact`), `ensurePersonaNameInInstruction`, `systemInstructionMentionsPersonaName`, `composeSystemInstructionWithMemory`, `dedupeMemoryBulletItems`, `parseMemoryBulletItems`, `serializeMemoryBulletItems`, `addMemoryBulletItem`, `removeMemoryBulletItem`, `syncAboutYouToGlobalMemory`, `parseMemoryConsolidationPayload`, `rewritePersonaNameInMemoryText`, `formatMemoryInjectionLog`, `shouldRunPostCallConsolidation`, and sanitizers.
- `src/utils/memoryStorage.ts` — Local-only fallback persistence (`vesper_memory_state_v1`) for global memory, per-persona memory, call summaries, and `resetPersonaMemoryInStore`.
- `src/utils/personaStorage.ts` — Persona store types, starter creation, CRUD, and `clearPersonaChatInStore`.
- `src/utils/personaTemplateStorage.ts` — Custom persona template types, sanitizers, persona↔template conversion helpers (`createTemplateInputFromPersona`, `buildPersonaDraftFromTemplate`), and local-only fallback persistence (`vesper_custom_persona_templates_v1`).
- `src/utils/settingsStorage.ts` — Local settings persistence (`vesper_voice_settings_v1`, including local `snowfallEnabled` default ON) and `VoiceEngineMode` types.
- `src/utils/captions.ts` — Caption types (incl. optional `imageFullUrl`), day dividers, `appendCallMemoryDivider`, `extractSpokenCaptions`, safe inline formatting (`parseInlineFormatting`, `stripInlineFormatting`, `tokenizeInlineFormattingWithHighlight`), auto-scroll helpers (`computeDistanceFromBottom`, `shouldPauseAutoScrollOnScroll`, `shouldResumeAutoScrollOnScroll`), and search highlighting.
- `src/utils/backupTransfer.ts` — JSON export/import and merge helpers (never exports raw API keys).
- `src/utils/costEstimator.ts` — Pure DB-free Paid-API reference rate estimator (`PAID_TIER_REFERENCE_RATES`, `ESTIMATED_PAID_VALUE_BADGE`, `calculateFlashLiteCost`, `estimateLive1Cost`, `estimateDuplex1Cost`, `resolveProjectionWindowDays`, `estimatePaidApiCost`, `formatUsd`, `formatCompactTokens`).
- `src/utils/statsHelpers.ts` — Pure stats & telemetry aggregators (`normalizeStatsTimeframe`, `buildDailyActivitySeries`, `build14DayActivitySeries`, `buildWeeklyRollupSeries`, `buildMonthlyRollupSeries`, `build24HourActivitySeries`, `findPeakActivityHour`, `computeConsecutiveDayStreak`, `computePercentageShare`, `formatTalkDuration`, `formatHeaderPersonaStatsLabel`, `extractActivePersonaStats`, `formatByteSize`, `formatRelativeTimestamp`, `isHeartbeatActive`, `toTimeZoneDateKey`, `computeClientFallbackStats`).
- `src/utils/usageTracking.ts` — Pure call session state machine (`nextUsageAction`, `computeElapsedSeconds`, `latchVisionUsageFlags`), device detection (`detectClientDeviceType`), engine/model/device normalizers & formatters, and monotonic telemetry counter sanitizer (`sanitizeUsageTelemetryCounters`).
- `src/utils/activityLog.ts`, `src/utils/audioCodec.ts`, `src/utils/audioDevices.ts`, `src/utils/imageFrame.ts` (includes fullscreen zoom/pan clamping helpers), `src/utils/personaAvatar.ts`, `src/utils/personaSorting.ts`, `src/utils/telemetry.ts` (includes `TELEMETRY_TOOLTIPS` & `formatTelemetryVisionLabel`), `src/utils/visualizerMath.ts`, `src/utils/voicePreviewCache.ts` — Pure frontend helpers.
- `src/utils/*.test.ts` — DB-free unit tests (`analyticsTelemetry`, `audioCodec`, `backupTransfer`, `costEstimator`, `duplexClient`, `liveSessionLogic`, `memoryMetadata`, `overhaulFeatures`, `pass1Features`, `personaGenerator`, `personaStorage`, `phase1–4Features`, `telemetry`, `upgradeFeatures`, `voicePreview`).

### Postgres Schema Overview (`src/server/db.ts`)
- `users` (`last_login_at`, throttled `last_active_at`), `sessions` (30-day HTTP-only cookie), `user_settings` (AES-256-GCM encrypted API key), `personas`, `persona_templates` (user-scoped custom persona templates), `messages` (`input_mode`, `has_image`, `attachment_count`; indexed on `(user_id, created_at DESC)`, `(persona_id, role)`, `(user_id, persona_id, created_at DESC)`), `usage_sessions` (`engine`, `model`, `persona_name_snapshot`, `device_type`, `user_turns`, `ai_turns`, `images_sent`, `screen_watch_used`, `camera_used`, `reconnect_count`; indexed on `(user_id, started_at DESC)`, `(persona_id, started_at DESC)`, open sessions), `ai_token_events` (`persona_id`, `model`, `operation`, `input_tokens`, `output_tokens`, `total_tokens`; indexed on `(user_id, created_at DESC)`), `user_global_memory` (`content`, `profile_json` JSONB), `persona_memory` (`content`, `items_json` JSONB, `memory_enabled`, `auto_update`, `use_global_memory`, `inject_recaps`), `call_summaries`, `invite_codes`, `app_config`.

## 5. Persona & Voice Style Baseline
- Natural spoken English, dynamic pacing, tangents, real pushback/banter (PG-13 / Google ToS compliant).
- No robotic assistant tone, disclaimers, or numbered lists.
- Preferred voices: `Aoede`, `Callirrhoe`, `Gacrux`, `Zubenelgenubi`, `Despina`, `Umbriel`, `Algenib`, `Enceladus`, `Fenrir`.

## 6. Mandatory Verification & Commit Handoff
Before concluding ANY code task, run all three checks:
1. `node --import tsx --test src/utils/*.test.ts`
2. `npm run lint`
3. `npm run build`

Always end every code-editing task with a ready-to-paste `git commit` command (note: pushing to `main` triggers auto-deploy via `update.sh`).

## 7. Decision & Milestone Log
- **2026-12-17:** Created `docs/VISION.md` and `GEMINI.md` to lock in the personal-first Discord Workbench vision, define honest session-reset & opt-in/non-harping memory rails, and establish a living codebase map.
- **2026-12-17:** Replaced `"New Chat"` with explicit `Clear Chat` and `Full Reset` actions (`POST /api/personas/:id/reset`, local fallback reset, and active-call consolidation suppression guards).
- **2026-12-17:** Implemented Step 2 memory & identity upgrades: persona name self-awareness injection for Live 1 & Duplex 1, strict Persona-bullet vs 1-sentence Recap distiller separation (and legacy-name suppression), master `memory_enabled` & `inject_recaps` columns/toggles with `Memory: Off` UI indicator, structured `About You` profile (`profile_json`) with deduplicated `Copy to Global Memory`, and individual pruneable bullet items with `+ Add item`.
- **2026-12-17:** Implemented Step 3 upgrades: fresh Start Call current local date/time injection for Live 1 & Duplex 1 + About You / Global Memory deduplication, clear `Birthday` input with calendar picker + auto-calculated current age (`Birthday: Jan 1, 1999 (Age: 27)`) and clean in-place Global Memory updates, and reusable Custom Persona Templates (`persona_templates` Postgres table + `/api/templates*` routes + local fallback + `Save as Template` + primary `Use Template` editor flow & secondary `Quick Add`).
- **2026-12-17:** Implemented Granular Long-Term Analytics & Admin Telemetry: auto-migrated lightweight metadata/counter columns & targeted indexes on `usage_sessions`, `messages`, and `users` (60s-throttled `last_active_at` + `last_login_at`); upgraded `GET /api/stats` & `StatsModal` with `Today`/`7D`/`30D`/`All Time` switcher, `Daily`/`Weekly`/`Monthly` rollups, strict `role IN ('user', 'model')` You vs AI & Voice vs Typed splits, Models & Devices (`Desktop`/`Mobile`/`PWA`) breakdown, 24h local Peak Hours, and Per-Persona `% share` with deleted-persona snapshot preservation; upgraded `GET /api/admin/overview` & `AdminModal` with Instance & Storage Health strip (`pg_database_size`, 6 table row counts, Today/7D/30D talk time, live `<60s` In-Call status) and `Last Active`/`Last Login`/`You / AI` user columns.
- **2026-12-17:** Completed Final UI & Telemetry Polish Pass: added Expand / click-to-expand native `<dialog>` fullscreen zoom/pan viewer (`Fit`, `100%`, `150%`, `200%`, `−`/`+` up to `400%`, wheel/pinch zoom, drag pan, exact AI frame resolution & KB readout, `Live Video | AI Frame`, `Flip`/`Switch`, `Stop`, `Esc`) to `VisionPreviewStage.tsx`; redesigned expanded `TelemetryStrip.tsx` into a crisp 2-tier layout (2×2 mobile / 4-column desktop metric grid + uniform status badge rail) with clarified vision cadence labels (`Camera · Next Xs`, `Watch · Next Xs`, `1 FPS`) and safely wrapped native top-layer `(i)` hover+tap plain-English tooltips; hardened mid-call `screenWatchUsed`/`cameraUsed` latching in `useUsageSessionTracker.ts` with immediate first-latch heartbeat flush.
- **2026-12-17:** Implemented Memory Metadata & Smart Pruning: added `persona_memory.items_json` JSONB (kept synced with `content` and lazily migrating legacy plain-text bullets on read) storing per-item `id`, `text`, `createdAt`, `lastReinforcedAt`, `mentions`, and `pinned`; upgraded `memoryEngine.ts` + `memoryHelpers.ts` to pass `[id | PINNED | mentions | age]` to `gemini-3.5-flash-lite`, strictly protect pinned items (in prompt + code, even when pinned items alone exceed 400w), bump `mentions`/`lastReinforcedAt` on reinforcement without duplicating, and prune stale `mentions: 1` one-offs first under the ~400w budget; upgraded `MemoryDrawer.tsx` with subtle timestamps, `×N` reinforcement pills, 1-click `Pin / Unpin`, and metadata-preserving `Raw` editing; added `src/utils/memoryMetadata.test.ts`.
- **2026-12-17:** Implemented Exact `gemini-3.5-flash-lite` Token Logging, Estimated Paid-API Value Analytics & Inline Memory Timestamps: updated `formatMemoryItemDisplayMeta` (`Dec 17 · 5:17 PM` inline on Persona memory cards); auto-migrated `ai_token_events` Postgres table and logged exact `usageMetadata` per consolidation trigger (`memory_checkpoint`, `memory_auto`, `memory_manual`); added pure `src/utils/costEstimator.ts` (`Est. Paid-API Value · Free Tier $0` reference rates for Flash-Lite exact tokens, Live 1 duration/turn/cache/vision estimate, and Duplex 1 `$0.09/$0.105` per min); added `API Usage & Estimated Value` card to `StatsModal.tsx` (respecting `Today`/`7D`/`30D`/`All Time`) and server-wide Flash-Lite & Paid-API Value summary to `AdminModal.tsx`; added `src/utils/costEstimator.test.ts`.
- **2026-12-17:** Implemented Pass 1 UX Polish — Transcript Image Lightbox, Continuous Auto-Scroll, Per-Persona Stats Shortcut, Optional Snowfall & Inline Formatting: added native `<dialog>` `TranscriptImageLightbox.tsx` with zoom/pan (`Fit`/`100%`/`150%`/`200%`/wheel/pinch/drag) and crisp 768px `imageFullUrl` handoff for pasted/snapped transcript images; fixed stuck `↓ Latest captions` auto-scroll bug in `LiveCaptions.tsx` with persistent `Follow`/`Paused` toggle, `ResizeObserver` + thumbnail `onLoad` re-pinning, and intentional scroll-up detection; added safe React-node inline formatting (`*italic*`, `**bold**`, `` `code` ``) preserving `<mark>` search highlighting and plain-text copy; added compact header talk-time `Stats` pill next to `Customize` opening native `<dialog>` `PersonaStatsModal.tsx` (`Today`/`7D`/`30D`/`All Time`, rank, `% share`, You/AI split, images, link to full Stats); added optional `SnowfallOverlay.tsx` `<canvas>` + subtle frost dock/card accents + `Snowfall Effect` toggle in `SettingsDrawer.tsx` (default ON, persisted in `vesper_voice_settings_v1`); added `src/utils/pass1Features.test.ts`.