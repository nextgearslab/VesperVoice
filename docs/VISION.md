# Vesper Voice — Product Vision & Design Rail

> **Status:** Active North Star (Updated Dec 17, 2026)  
> **Rule:** Every UI, UX, prompt, and backend change must align with this document. If a proposed change conflicts with this rail, update this doc deliberately first—never drift piecemeal.

---

## 1. What Vesper Voice Is
Vesper Voice is a **personal-first, Discord-grade Voice & Screen-Share AI Companion Workbench** built for daily use on Windows PC and Galaxy S25 Ultra PWA (`https://vesper.nextgearslab.com`).

Core experience:
- Hanging out on live voice calls with screen-watching, camera sharing, and mid-call text/image paste.
- Natural spoken English, dynamic pacing, tangents, and real banter/pushback (PG-13 / Google ToS compliant)—zero robotic assistant tone, disclaimers, or numbered lists.
- Deep workbench control over personas, raw system instructions, voices, live audio/vision engines, and optional memory.

## 2. Explicit Anti-Goals (What We Are NOT Building)
- **Not a stripped-down consumer SaaS wrapper.** Do not remove, hide, or dumb down power-user features (`System Instructions`, voice selector, `Live 1 / Duplex 1` switcher, BYOK API key management, Pro Telemetry, JSON export/import) to chase hypothetical mass-market users.
- **Not a Stripe / billing / pricing-tier project.** Multi-user Postgres auth and invite codes stay intact for clean self-hosting and optional friend access—do not build payment plumbing or artificial paywalls.
- **If a cleaner view is ever needed** (for sharing with non-technical friends or recording demo clips), add it strictly as an optional `Simple View / Developer Mode` UI toggle—never by gutting workbench capability.

## 3. Core Product & UX Principles

### A) Continuous Discord DM Model (Honest Session State)
- Each Persona represents a persistent Discord buddy/DM—not a ChatGPT multi-thread folder.
- **Never use ambiguous `"New Chat"` labels** for transcript actions.
- Reset/clear actions must state honestly what they wipe:
  - **`Clear Chat`**: clears visible transcript only; keeps persona prompt and stored memory intact.
  - **`Full Reset`**: clears visible transcript AND wipes that persona's accumulated memories/summaries, and cleanly handles/re-initializes any active live call so old context never silently ghosts back in.

### B) Memory = Opt-In, Scoped, Non-Intrusive
Long-term memory improves continuity only when wanted and properly bounded; otherwise it tangles unrelated conversations and causes annoying forced callbacks.
- **Togglable:** Memory must be cleanly togglable (per-persona setting and/or fresh stateless call toggle) so clean-slate hangouts stay untangled.
- **Scoped:** Avoid silent cross-persona bleed from `user_global_memory` by default unless explicitly enabled—Persona A's context shouldn't hijack Persona B.
- **Silent Background Only:** Memory injection into `systemInstruction` must explicitly forbid forced callbacks or harping on old summary lines. Past facts exist solely as quiet background context if directly relevant or asked.
- **Inspectable & Pruneable:** Stored memories and call summaries must be viewable and 1-click deletable so bad/noisy lines can be removed without nuking everything.

### C) Clean Hangout Stage, 1-Click Workbench Power
- Keep idle and active call stages visually calm and Discord-native (ambient room glow, compact signal pill by default, clean idle vs. in-call separation).
- Keep full tinkerer depth (`Customize`, `Call Settings`, telemetry toggle, memory tools) one click away without cluttering the conversation stage.

### D) Free Tier & Self-Hosted Discipline
- Runs on user-supplied Free Tier Gemini API keys (AES-256-GCM encrypted in Postgres `user_settings`, never exposed in exports).
- Keep Google Search Grounding off by default (HTTP 429 on Free Tier) and respect Duplex 1's strict Free Tier quotas (5 RPD / 2 RPM / 1 concurrent).
- Zero native C++ addons; keep pure-JS `pg` + `node:crypto` + `node:22-alpine` Docker simplicity.

## 4. Known Alignment Gaps to Fix Next
1. Replace `"New Chat"` with unambiguous `Clear Chat` / `Full Reset` behavior (including active-call context safety).
2. Add explicit Memory controls (per-persona / fresh stateless call toggle, optional global bleed, inspect/prune UI, and non-harping `systemInstruction` framing).
3. Keep `GEMINI.md` updated as a living repo map as components evolve.