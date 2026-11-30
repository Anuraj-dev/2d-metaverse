# Decisions — 2D Metaverse
> Append-only log of load-bearing choices and WHY. Newest at the bottom.
> Format: `## YYYY-MM-DD — <decision>` then a short **Why:** line.

## 2026-07-04 — `@metaverse/shared` is the single source of truth for every wire shape (inferred at adoption)
**Why:** Every socket/REST payload is a zod schema defined once in `shared/src`; the backend `safeParse`s it and the frontend imports the erased inferred type. A frontend/backend disagreement becomes a compile error, not a prod-only runtime bug. Never re-declare a payload in `backend/` or `frontend/`.

## 2026-07-04 — npm-workspaces monorepo on a single root lockfile, shared built first (inferred at adoption)
**Why:** Consumers resolve `@metaverse/shared` from its built `dist/`, so `npm run build:shared` must precede any consumer typecheck/build. The backend Docker image build context is the repo root because the image builds `shared` from source.

## 2026-07-04 — Repo-wide strict compiler standard, tests held to product bar (inferred at adoption)
**Why:** Every tsconfig has `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes` on; `tsc -b` gates CI. No new `!` without a justifying comment; production `src/` is assertion-free. Prevents a class of latent bugs and keeps the three packages honest.

## 2026-07-04 — Frontend game logic is pure modules; WorldScene is glue (inferred at adoption)
**Why:** Game rules live in pure `frontend/src/game/*.ts` (no Phaser/net/DOM imports), each with a vitest file; `WorldScene.ts` only orchestrates. Makes rules unit-testable and keeps decision logic out of the scene.

## 2026-07-04 — Board games are server-authoritative in shared rules; arcade is client-trusted REST (inferred at adoption)
**Why:** Board tables (tic-tac-toe, Connect-4) are turn-based matches the server owns end-to-end via one pure rules impl in `shared/src/games/` used by both sides; illegal moves get a typed `board-error`. Arcade cabinets are single-player with client-reported high scores trusted at REST level (documented Phase-1 caveat). Two deliberately different trust models.

## 2026-07-04 — Zone-gated proximity audio, computed client-side (inferred at adoption)
**Why:** World voice is proximity audio gated by audio zone (one zone per `roomBounds` room interior) so there is no voice through walls. Zones are derived client-side from already-broadcast positions — no wire-format change, no server involvement. Any new aurally-private area must be authored as a `roomBounds` rect with a `roomId`.

## 2026-07-04 — Context system (docs/) adopted (inferred at adoption)
**Why:** A fresh agent orients from `docs/STATE.md` instead of scanning 310 files. The pre-existing 22k `CLAUDE.md` rulebook was preserved (router prepended), and `AGENTS.md` points Codex/opencode at both.

## 2026-07-04 — Room passwords replaced by admin knock/approve (PRD 14, #50)
**Why:** shared keys are annoying (typed every entry) and leak; Google-Meet model chosen instead — first-in is admin, knock → approve/deny (30s auto-deny), Free-Fire-style admin succession, allow-all toggle (door disappears; reappears with alert at capacity). Rejected: keeping keys as a bypass path (two parallel systems to maintain).

## 2026-07-04 — Legacy `space` map deleted; hostel reuses room IDs 1–3 (PRD 13, #49)
**Why:** one canonical world; freed IDs keep rooms contiguous 1–6 and `ROOM_*_KEY`-era seed rows meaningful. Rejected: numbering hostel rooms 7–9 (permanent gap for no benefit).

## 2026-07-04 — Stage voice: keyless, position-validated broadcast with confirm prompt (PRD 17, #53)
**Why:** stage should be spontaneous — stand still 2s on stage → confirm → server-wide voice (except private rooms); backend validates on-stage position before issuing publish token. STAGE_KEY removed. Rejected: key-gated broadcast (kills spontaneity) and auto-broadcast without confirm (accidental hot-mic).

## 2026-07-05 — Two-agent PR loop: Opus coder implements, Codex reviews, orchestrator merges
**Why:** Each PRD gets a FRESH Opus coder (xhigh, spawn-time frontmatter) on its own branch; Codex GPT 5.5 (medium) reviews via PR comments only and never edits code; the Fable orchestrator merges only on `✅ READY FOR MERGE` gated on a green `npm run build`. Separates implementation from review (independent adversarial check) and keeps each coder's context small. Alternative rejected: one agent self-reviewing (no independent check) or resuming a heavy coder across PRDs (context bloat).

## 2026-07-05 — Parallel PRDs run in separate git worktrees, overlapping ones rebase before merge
**Why:** To ship faster, independent PRDs (#51 speech-ducking, #53 stage-voice) ran concurrently in worktrees under `$CLAUDE_JOB_DIR/tmp` rather than serially. Overlap on `shared/src/socket.ts` + e2e helpers is kept trivial by append-only schema edits; the second-to-merge rebases onto the first. Alternative rejected: strict serialization (slower) or long-lived divergent branches (painful merges).

## 2026-07-05 — Agent effort is set at spawn time, not via prompt text
**Why:** Prompt wording like "Effort: high" is a no-op; reasoning effort must be pinned in the agent definition frontmatter (`reasoningEffort:`) or a spawn-time `effort` option. Standing levels: Opus coders xhigh, Sonnet helpers medium. Coders also delegate token-heavy reading/browser work DOWN to Sonnet subagents (tiered delegation) to save the driver's context/cost.

## 2026-07-05 — Codex reviewer runs the local ChatGPT-account CLI with the default model
**Why:** The `codex` CLI on this box authenticates as a ChatGPT account, which rejects the `gpt-5.5-codex` model id (400). Reviews run `codex exec` with the account default model + `-c model_reasoning_effort=medium`, sandboxed `--sandbox workspace-write -c sandbox_workspace_write.network_access=true` (the auto-mode classifier blocks `--dangerously-bypass-approvals-and-sandbox`).

## 2026-07-07 — UX overhaul locked as six PRDs (18–23, issues #63–68), grilled with Raja
**Why:** One decision set, six shippable slices in priority order (emoji/typography → landing → HUD → audio → naming → meetings) instead of a mega-PRD, matching the one-subsystem PRD cadence. Load-bearing calls: UI-chrome emojis replaced by lucide + a CI emoji-grep guard (regression-proof), user chat content untouched; one self-hosted rounded sans app-wide (rejected pixel-font headings and CDN fonts); landing hero becomes a pixel-campus diorama with an explicit quality-bar fallback to a static shot (rejected multi-section marketing site); chat becomes a persistent bottom-left panel reusing the EXISTING world/room channels (no new wire shapes) and ONE global media control bar bottom-center replaces the seated-only + meeting-duplicate controls (rejected per-surface bars); voice volume ramps ~500ms for same-zone distance changes but zone/door cuts stay INSTANT (privacy invariant, explicitly tested — rejected smoothing everything); music switches to 2–3 curated calm tracks with Minecraft-style multi-minute silence gaps at lower default volume (testers muted the constant loop; curation not composition per locked audio direction); display naming via a shared `AREA_NAMES` registry (Mandakini rooms 1–3, Cauvery rooms 4–6, Stage, Game Arcade) with in-world banners/signs authored in gen_campus.py — wire ids unchanged; board tables relocate into the arcade hall which deliberately stays non-roomBounds (ungated, no meeting trigger); fullscreen map is view-only with click-to-locate (rejected click-to-teleport as a movement/cheat hazard); screen share is meetings-only via LiveKit publish, most-recent share wins the focus tile, no server arbitration.

## 2026-07-07 — One media-control surface: all publishers behind one fan-out, prefs win everywhere
**Why:** PRD 20's global bar promised "exactly one mute button". Codex review caught the stage publisher (PRD 17) outside the new fan-out — on-air players' bar buttons controlled nothing they were publishing. Locked: `media/mediaControls.ts` fans mic/cam to EVERY publisher (worldAudio, roomVideo, stageVideo — future publishers must join it), and every publish/(re)connect replays `mediaPrefs` instead of coming up hot. Prefs-win semantics chosen over "Go Live implies intent to be heard": going on-air with a muted pref yields on-air-but-muted, controllable from the bar; the alternative (auto-unmute on Go Live) was rejected as a privacy surprise, noted as a possible follow-up.

## 2026-07-11 — Device consent is session-scoped and defaults off
**Why:** A new arrival must never request or publish microphone/camera before an explicit choice. Mic/cam preferences therefore default off and persist only in `sessionStorage`: the choice survives reloads and world/room/stage transitions in the same tab page-session, while an empty page session returns to off (explicitly duplicated tabs may inherit a browser-provided copy). `localStorage` persistence was rejected because it would silently carry yesterday's publish consent into a future visit. Fresh LiveKit connections skip capture APIs entirely for disabled devices; existing serialized room/stage privacy cut-offs remain immediate.

## 2026-07-07 — Stacked PRs: don't delete the base branch before retargeting the child
**Why:** PRD 20 shipped as stacked PRs (#71 base main, #72 based on #71's branch). Squash-merging #71 with `--delete-branch` made GitHub AUTO-CLOSE #72 (it does not retarget), and reopen is refused once the head is force-pushed — the child had to be recreated as #73 (rebased from the recorded fork point with `git rebase --onto main <forkpoint>`). Rule going forward: either retarget the child PR to main BEFORE deleting the base branch, or skip `--delete-branch` until the child is retargeted.

## 2026-07-09 — EXPERIMENT: within ONE PRD, fan work out to multiple sub-agents only when the PRD is large AND cleanly separable
**Why:** Raja is running a repo experiment to test whether splitting a single PRD's implementation across multiple sub-agents (not just the one coder) is more token-efficient and higher quality. Rule to follow: for a LARGE PRD, the coder may dispatch multiple agents *within that one PRD* — but ONLY when the work genuinely decomposes into independent, low-overlap chunks (separate files/subsystems). If the slices are tightly coupled (shared files like `App.tsx`/`App.css`/a single transport module, or a design that must stay coherent), do NOT split — multiple agents then re-load overlapping context and step on each other, which is token-HUNGRY and slower, the opposite of the goal. Token-heavy *reading/exploration* still routes DOWN to Sonnet scouts as before; this is specifically about parallelising *implementation*. Reporting requirement: whenever multiple agents are run for one PRD, the coder must state at the end whether it was efficient or not, so the experiment can be judged case by case.

## 2026-07-09 — No full local build/test runs; CI is the only verifier
**Why:** Parallel agent gate-runs (root `npm run build`/`npm test` + codex re-running install/build/test on a /tmp export per review) crashed Raja's PC. Alternative rejected: throttled/serialized local runs — still redundant with CI, which already runs the full matrix. Coders may run only the single vitest files they touched; codex reviews from `gh pr diff` and gates verdicts on `gh pr checks` (the "Lint · Typecheck · Test · Build" job is the build gate).

## 2026-07-09 — Merge authorization broadened to all PRs (Codex ✅ + green CI)
**Why:** Raja extended the PRD-queue grant to any current/future branch to keep the loop hands-off; the double gate (Codex verdict + full CI incl. E2E) stays mandatory.

## 2026-07-09 — Sonnet-5 experiment (this repo): high codes, low scouts
**Why:** Test cost-efficiency + correctness vs Opus coders. Agent defs `.claude/agents/sonnet-coder-high.md` / `sonnet-scout-low.md`; log per task in memory `sonnet-experiment`. Early signal: coder cost ≈ Opus, low-effort scouts flaky on broad exploration briefs.

## 2026-07-09 — Browser QA runs on headless Playwright, not Claude-in-Chrome
**Why:** Claude-in-Chrome automates background tabs (`visibilityState: hidden`), which pauses Phaser's rAF loop — avatars can't move, so world interactions are untestable. Headless Playwright pages (repo's own tooling, fake media devices) against prod work identically to the e2e suite. Also: prod is reachable ONLY via https://space.raja-dev.me — backend CORS rejects the `*.vercel.app` deployment URLs, and `2d-metaverse.vercel.app` is an unrelated third-party app (rejected: testing via Vercel URLs).

## 2026-07-09 — Signage: no plaque signs; floor-painted fading names
**Why:** Raja rejected facade plaques (occlude avatars, block doors, visual noise). Wayfinding is now ground direction labels (text+arrow) + bold area names painted on interior floors that fade out when the player is inside that area (containment reused from areaDim — no second registry). Alternative rejected: sprite/plaque signage of any kind.

## 2026-07-09 — LiveKit server pinned v1.9.12 (not latest major line jump)
**Why:** prod v1.9.1 predates the /rtc/v1 signaling path (added v1.9.10; v1.9.10 has a panic bug, v1.9.11/12 fix it) that livekit-client 2.19 requires. v1.9.12 = smallest safe jump with identical config keys; deploy script now pulls livekit so pin bumps actually roll out.

## 2026-07-11 — Hyprverse is a private Student Social World for one launch community
**Why:** Raja's original goal is a coherent campus where online students find familiar people, talk or meet, and play together. Study-first positioning was too narrow, while game-first positioning would create an expensive content treadmill. Launching with one reachable community concentrates presence and lets the basic social loop be validated before public discovery, academic workflows, missions, crews, progression, or economies are built. The canonical direction and MVP boundary are in `docs/product-direction.md`.

## 2026-07-11 — Pilot delivery is a dependency graph of reviewed vertical slices
**Why:** Privacy, safety, access, authority, reliability, and measurement defects can invalidate pilot results, while the arrival, media, world, and game work overlaps in a few coordination hotspots. PRD 25 sequences narrow end-to-end slices, keeps full verification in CI, requires independent review per slice, chooses usable phone portrait and landscape controls for the pilot, generates server geometry from the authored map, and preserves the existing shared-contract, state-machine, media-isolation, and server-authoritative board architecture.

## 2026-07-11 — Server geometry manifest: generated, versioned, committed under backend/assets (PRD 25.20)
**Why:** The backend previously mirrored campus geometry by hand in three places (`seed.ts` door zones/seats, `stage.ts` stage/presenter rects, `socket.ts` spawn), with zero coupling to `campus.json` — silent drift risk. `gen_campus.py` now emits one versioned manifest (`backend/assets/campus.geometry.json`) from the same authored data as `campus.json`, covering world bounds, walkability (walls grid), doors, private-room seats, board chairs, stage/presenter zones, and portals. Schema + version live in `@metaverse/shared` (`geometryManifestSchema` / `GEOMETRY_MANIFEST_VERSION`); the backend `safeParse`s it and refuses readiness (and fails startup) on an invalid or version-mismatched (stale) manifest. **Location:** committed next to the backend and copied into the Docker image (`COPY backend/assets`) — the image ships no frontend assets, and the build context is the repo root, so an inside-the-image artifact is the only reliable server-side source. **Manual mirrors kept but cross-checked:** rather than a risky big-bang replacement, `stage.ts`/`seed.ts`/`spawn` stay as-is but `backend/test/geometry.test.ts` asserts each equals the manifest (seats carry a documented tile-centre +½-tile offset), so drift now fails CI. Downstream slices 25.21–25.24 (movement envelope, walkability/collision, door/seat/board proximity, stage hardening) consume this manifest instead of re-deriving geometry. Analytics/security-event emission for this slice is deferred until the analytics foundation (#99) merges.
## 2026-07-11 — Product analytics is server-stamped, allowlisted, and operator-read
**Why:** Pilot measurement must not become a second identity/content collection system. Pre-auth sign-in outcomes therefore use anonymous server-generated attempt UUIDs and coarse results retained for 7 days; authenticated client events derive actor and time on the server, pass a strict shared allowlist, deduplicate the full bounded payload by event UUID, and expire after 90 days. The backend physically prunes expiry on startup and every six hours without relying on traffic, while every operator query independently excludes expired rows. Reads stay behind operator database credentials through reviewed SQL summary/export files; there is no public analytics read API. The foundation allowlist contains only a deployment-verification probe excluded from KPI summaries; each later feature slice must add and emit its own bounded privacy-reviewed schema.

## 2026-07-25 — Arcade 2.0 (spec 27): race-not-duel, space merge theme, plausibility-only anti-cheat, Opus 5 builds everything
**Why:** Raja judged the arcade's retention near-zero (Snake "trash": one too-fast speed, no levels; bare visuals everywhere; static all-time boards). Locked in a grilling session: (1) **Race mode over score-duel** — a duel forces the early-dead player to wait for the survivor, killing flow; a race (identical seed/layout, first-to-goal wins, most-progress on all-dead) keeps everyone playing to the last second, works 1–N players, and solo becomes race-the-clock. (2) **Merge-drop flagship uses an original space theme** (pebble→…→sun) — merge-on-collision mechanics are IP-safe but fruit/Suika theming is not; Tetris-likes rejected outright on litigation history. (3) **Anti-cheat = plausibility checks only** (ceilings, pace vs duration, monotonicity) — Raja chose it over deterministic replay-verification despite the reducers making replay feasible; leaderboard credibility vs work trade-off, revisitable later. (4) **Opus 5 implements all four tickets, UI AND backend** — deliberate override of the "heavy backend → GPT Sol" routing to benchmark Opus 5 end-to-end (`docs/benchmark.md`, orchestrator-owned); review rigor unchanged (Sol high first pass + codex cloud experiment). Spec: GitHub #162; tickets #163–#166.

## 2026-07-30 — Arcade overlay: Escape = pause menu, never auto-fullscreen (three-model consult)
**Why:** Two Esc/fullscreen iterations were rejected by Raja (auto-fullscreen double-Escape, then quit-confirm-on-Escape). Fable 5, Opus 5, and Sol were consulted independently with one brief and unanimously converged: the overlay never takes browser fullscreen on its own (full-bleed CSS shell instead; ⛶ is an explicit opt-in), Escape opens a pause menu (Resume/Restart/Quit — the menu IS the quit confirmation, dialog deleted), and a browser-eaten Escape in opt-in fullscreen lands on the same pause menu with the fullscreen intent restored inside Resume's gesture. Benchmark: Opus's state machine won, Fable's rationale/CSS second, Sol third but strongest as reviewer (caught over-phase resurrection + flappy resize-teleport). All fullscreen calls go through one hardened door (`ui/arcade/fullscreen.ts`) after a sync-throw bug left the button permanently disabled. Alternative rejected: any auto-fullscreen or confirm-dialog variant.

## 2026-07-30 — Snake feel: renderer-only interpolation + forced-early-tick input, reducer untouched
**Why:** The faithful-port snake jumped cell-by-cell (~8fps look). Fix lives entirely in the renderer: per-segment lerp at display refresh rate, with a short fixed glide (60ms, not the full tick — a full-tick glide left the display a tick behind the committed state, which played as input lag and unfair wall deaths), snap on multi-tick/pause/death, eyes turn from `dirQueue` on the next frame. For near-instant response, a legal turn tops up the tick accumulator so the turn commits on the very next frame instead of waiting out the interval (accepted trade: zigzag inputs can slightly speed the snake — self-endangering only, scores are food-based). Alternative rejected: changing tick cadence or rules in the pure reducer (determinism + tests locked, byte-identical to the original game's logic).

## 2026-08-01 — Flappy difficulty: one continuous Dino-style ramp, no difficulty menu (PR #171)
**Why:** Raja's friend found the fixed tuning too hard while Raja scored 14–20 comfortably; a three-tier easy/normal/hard plan (mirroring Snake's) was drafted, then Raja pivoted to Chrome-Dino principles after a scout pulled Chromium's actual constants (single monotonic speed ramp, gap scales with speed, cap = skill plateau, near-failure-proof opening). Result: `t = min(1, score/RAMP_END_SCORE)` lerps speed 160→196, gap 245→158, spacing 330→272; the plateau is exactly the old tuning so prior high scores stay meaningful; physics (gravity/flap) never change so the bird feels identical all run. Scoring is 10/pipe (Dino-style motivation; ramp completes at 400). One leaderboard per game stays valid because everyone plays the same curve — the tier plan's score-comparability problem disappears. Alternatives rejected: discrete tiers (leaderboard ambiguity, menu friction), tuning physics per tier (changes feel, breaks muscle memory).

## 2026-08-01 — Campus art lives in per-district `campus_decor/` modules, not in `gen_campus.py`
**Why:** furnishing 9 districts meant ~700 new prop placements in a 950-line sequential generator that
one agent at a time could edit. Splitting each district into its own module behind a tiny two-phase
`DecorContext` (`furn` + `fill_pattern` + four floor blocks) let 8 agents work concurrently with zero
shared-file contention, and keeps `gen_campus.py` as the structural author (walls, rooms, seats, doors,
interactables) so frozen geometry stays in one place. Rejected: editing the generator directly (serial,
and every agent would conflict), and a data-file format for props (a DSL to build and debug for no gain
over plain `ctx.furn(...)` calls). The two phases are load-bearing: the floor pass must run before the
grass-variety RNG scatter or regeneration stops being deterministic.

## 2026-08-01 — Placement legality is checked centrally, never by the agent that places props
**Why:** in the first wave, 5 of 8 district agents each invented their own approximation of the
collision-body rule, validated against it, and were confident and wrong in 5 different ways — 79 bad
props. The fix was not a better brief but an executable oracle: given the exact violation list plus a
runnable checker, all 5 cleared to zero in one round. Consequence: `DecorContext` deliberately exposes
no `is_seat`/`is_wall`-style predicates (they also silently returned wrong answers, since the backing
lists are empty during the floor phase). `frontend/src/game/maps.test.ts` is the single authority.

## 2026-08-01 — Compact pixel-paper chat is the canonical HUD composition
**Why:** Raja selected the attached mockup with one integrated bottom-left chat card, a command tray tucked over its lower-right edge, and the media controls in a compact horizontal bottom-centre bar. The earlier numbered-mockup wording was ambiguous, so the selected image itself is now the authority. Rejected: the split Field Notes cards and vertical control rail. Help remains reachable through `?` and Settings instead of becoming another floating button.

## 2026-08-01 — Selected bubble/map concepts and presenter-only broadcast authority
**Why:** Raja chose bubble concept 1 without its duplicate `You` tab and map concept 2's wooden noticeboard composition; the images, not their earlier ordering, are canonical. The world nameplate already identifies speakers, and a warm pinned roster fits the pixel-paper HUD better than the charcoal modal. Separately, auditorium presence/audio remains the full audience area, but broadcast prompt arming and backend token authorization require the generated `presenter` platform: being an audience member must never imply permission to broadcast. Successful media toggles use their already-visible button state; aria-live status is reserved for denied/unavailable/failed outcomes.

## 2026-08-01 — Stage broadcast is one explicit live session
**Why:** Separate “Go on air” and “Go Live (video)” paths produced overlapping prompts and two competing transport lifecycles. The presenter now gets one explicit `Go Live` action that enables microphone audio and starts the stage session; the existing global camera control adds or removes video from that same session, and `Stop Live` ends it. User-facing state is `LIVE` / `NOT LIVE`. This supersedes the 2026-07-07 “muted preference wins when going on air” choice: the new explicit Go Live click is itself consent to start audio, while camera consent remains independent.

## 2026-08-01 — Prefer Claude residual review over Codex cloud review
**Why:** Codex cloud PR review limits are exhausted. Merge gate remains exact-head green CI (incl. E2E) plus a Claude residual review for actionable P0–P2; do not burn or invoke `@codex review` until limits reset.

## 2026-08-08 — Preserve Snake leaderboard comparability during the faithful restore
**Why:** The restored Snake changes ordinary food from 1 point to 10 and adds timed bonuses. Migration `007_snake_score_scale.sql` multiplies existing `snake` bests by 10 before the new reducer runs, preserving the public cabinet ID and keeping historical ordinary-food scores on the same unit instead of silently mixing incompatible values.

## 2026-08-08 — Keep instant Snake steering inside the pure frame reducer
**Why:** Renderer-side accumulator forcing could schedule a valid turn behind an illegal reversal while `snakeTick` consumed only the reversal. `snakeFrame` now owns immediate-turn scheduling and uses the pure queued-input preview; the renderer only forwards input and draws the result.

## 2026-08-08 — Version Snake score namespaces instead of rescaling live rows
**Why:** A migration that multiplied `snake` rows could race an independently deployed frontend and backend, double-scaling a new 10-point score. Current Snake therefore submits to `snake-v2`; legacy `snake` remains accepted for old clients, and historical rows are left untouched.

## 2026-08-08 — Stage the backend namespace before the Snake frontend switch
**Why:** Frontend Vercel and backend production deploys run independently. The backend accepting `snake-v2` was deployed at PR head `09f39f0` before the frontend can merge, eliminating the window where new clients would submit to an unknown score namespace and lose runs.

## 2026-08-08 — Keep Snake bonus scoring tick-based and reduced-motion terminal state immediate
**Why:** Difficulty changes movement speed while all Snake modes share one leaderboard, so wall-clock bonus decay made identical movement paths earn different values. Bonus decay now advances once per movement tick, and reduced-motion users see the terminal card immediately because decorative effects are disabled. The alternative of preserving the visual delay would violate the reduced-motion contract.

## 2026-11-30 — Meeting room joins the pixel-paper HUD; admin controls dock inside it
**Why:** The meeting surface used a dark navy video-call skin that broke the warm pixel-paper system, and the in-room admin card (room name, admin badge, allow-all, approve/deny) floated at top-centre over the meeting's top bar and tiles at z-110, hiding the participant count/timer and covering faces; outside meetings it also collided with the room-entry toast and the countdown. Decision: one top-centre HUD column (admin card + room toast + countdown) and, during a meeting, the same store-backed controls docked into the overlay's top bar and a People tab, with knocks as transient toasts until People is open. Room-admin state became one ref-counted external store (`ui/roomAdminStore.ts`) so the late-mounting overlay sees the admin seed without double subscriptions or duplicated sound cues. Rejected: z-index juggling (the overlap is a layout problem, not a stacking one) and a second admin panel with its own subscriptions.

## 2026-11-30 — Meeting hands/reactions are a stateless relay; speaking is shown at every level
**Why:** Users couldn't tell who was talking: the meeting tile's speaking ring was an outer box-shadow on an element clipped by the tile's `overflow: hidden`, and the world ring was a thin foot ellipse hidden under sprites. Speaking now uses an `outline` (never clipped) + pulse, a top-bar "X is speaking" line, face/People indicators and a world nameplate badge. Hands and reactions ride one new `meeting-signal` event relayed by `meeting-manager` exactly like meeting chat (participant-gated, block-filtered, rate-limited) with no server state — reactions are ids from a fixed set (no free-form content, no glyphs on the wire). Rejected: persisting hands server-side (would add a second state machine beside `meeting.ts` for a flourish; latecomers missing earlier hands is an accepted caveat).

## 2026-11-30 — Meeting occupancy is the room interior, not the room channel
**Why:** Meetings "sometimes didn't start in large rooms even though everyone sat". The trigger counted every socket in the room channel as an occupant, and a player joins the channel the moment their knock is approved (or they touch an open door) — before walking in. An approved visitor lingering at the door, or a backgrounded tab that never walked in, blocked the all-seated predicate forever; large rooms see the most knock traffic. Now the shell counts only channel members whose authoritative anchor (foot point, mirroring the client) is inside the room's `roomBounds`, and crossing that boundary dispatches a new `zone-change` event so the pure machine re-checks (idle → may arm; countdown → cancels only if the predicate breaks; active → no-op). The rule in `meeting.ts` is unchanged — "every player in the room zone is seated" — the snapshot now matches its wording. Rejected: dropping the occupant check (a standing person inside should still hold the meeting) and client-side heuristics. A client card names who is still standing so a blocked room is explainable.
