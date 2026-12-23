# Timeline

Per-request log for this repo. Work before 2026-11-20 is recorded in `git log`
(182 commits up to 0a374c8, version 0.1.41).

## 2026-11-20

### REQ-001 — Web UI redesign and cross-harness session handoff

Source: Relay chat paste — "the web UI sucks … overlapping text, overlapping
windows … I accidentally restarted [St. Charles Tile Estimator] with Codex …
when I try to go back … it doesn't give me the option … create a compaction
report on the prior session and then use prompt master to continue that
session in the next harness."

#### Items

| Item                                                                        | Status   | Evidence                                                                                                       |
| --------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| 1. Unstick St. Charles Tile Estimator                                       | 🟡 fixed | Uncertain swap receipt reconciled to started (read-only receipt check). Queue still paused, left for the user. |
| 2. Continue in another harness (LLM handoff report → prefilled new session) | 🟡 fixed | `packages/testing/src/handoff.test.ts` 3/3; full suite 235/235; typecheck and eslint clean                     |
| 3. Web UI redesign, phase 1 (roundtable-reviewed)                           | 🟡 fixed | Unit 235/235; typecheck, eslint, build clean; e2e see below; before/after screenshots in session scratchpad    |

#### Files modified

- apps/gateway/src/handoff.ts — transcript, report brief, digest fallback, continuation prompt
- apps/gateway/src/helper.ts — `summaryConnection()`
- apps/gateway/src/server.ts — `POST /api/sessions/:id/handoff`
- apps/web/src/ProviderSwap.tsx, SessionActions.tsx, style.css — handoff button, labels
- docs/PROVIDER_SWAP.md — handoff section
- tests/e2e/mobile.spec.ts — renamed button

- apps/web/src/App.tsx — inline provider switch in details (no stacked Dialog), single header sub-row, details hide empty fields
- apps/web/src/ComposerStatus.tsx — no "not reported / not exposed" filler
- apps/web/src/style.css — command-center block: 340px sidebar, 3-line rows with ellipsis, one sub-row header, two-column details

Phase 1 decisions (cfrproxy roundtable, 4 profiles): single sidebar, details/launcher/settings in the
conversation pane, no stacked dialogs, hide placeholder text, 48px tap targets kept (e2e enforces it)
so density comes from layout. Later phases: phone bottom bar, tablet rail, launcher/settings density.

**REQ-001 status: IN-PROGRESS** (phase 1 deployed pending user review).

### REQ-002 — From-scratch web redesign (no pills, phone-first) — 2026-11-20
**Request:** "I just don't like the rounded pill buttons… make this a cool redesign from scratch for the web app… use [Open Design] to make sure we get the design nailed down."
**Status:** 🟡 AWAITING DIRECTION PICK
- Mockup `relay-redesign.html` is in Open Design on desktop2025, in project "Relay redesign" (id `relay-redesign`). It shows phone inbox, phone conversation and a 3-pane desktop console in two directions: A Console (dark, tech-utility) and B Paper (light, modern-minimal).
- Principles:
  - No rounded pills. Square hairline 48px controls.
  - Status is shown by a row edge stripe.
  - Rows are grouped Needs you, then Running, then Idle.
  - Mono metadata line on each row.
  - Desktop inspector replaces the details and provider dialogs.
- Next: implement the chosen direction in apps/web (keep features, e2e role names and 48px targets), then build, test, deploy and screenshot.

### REQ-003 — Android parity: Continue in another harness — 2026-11-22
**Request:** "Why aren't the new session and session swap and UI updates pushed to the mobile app?"
**Status:** ✅ DONE (APK 0.1.42-dsh-preview sent in chat)
- Android already had new-session launch and provider swap. Handoff was web-only.
- Added HandoffButton under the provider form (Model panel). It POSTs `/api/sessions/:id/handoff` with a 185 s timeout, saves a `launch.draft:<base>` prefill, and opens New session.
- `RelayApi.api(..., timeoutSeconds)` gives per-call longer timeouts. LaunchScreen prefills cwd/name/prompt from the draft and clears it on submit.
- Verified: `scripts/build-android.py --publish` BUILD SUCCESSFUL, sha256 553955b6…e7ab.
- 2026-11-22 follow-up: user reported "The handoff got cutoff". The report now goes to `<dataDir>/handoffs/<session>-<stamp>/handoff.md` and the prefilled prompt only points at that file, with the inline report kept as a fallback if the write fails. Commit 296ae60, deployed, health 200, tests 236/236.

### REQ-004 — Codex mid-turn messages hidden in Activity — 2026-12-07
**Request:** "I never get these messages in the chat. I have to dig through the activity log to find them."
**Status:** ✅ DONE
- Cause: Codex sends progress updates with the `send_message_to_user(_async)` tool. The transcript normalizer filed them as `tool.invocation`.
- Fix: `normalizeCodex` maps those calls to `assistant.message`; bad or empty arguments fall back to a tool row. Only new events are affected; already-stored updates stay in Activity.
- Verified: tests 237/237, commit 711468a deployed, health 200.

### REQ-005 — Integrate, verify and deploy Relay Workbench — 2026-12-07
**Request:** "Pull the `feat/relay-workbench` branch … take ownership of completing, validating, integrating, and deploying the new Relay Workbench into our existing installation."
**Status:** 🔄 IN-PROGRESS
- Merged experiment/dsh-conversation-layout; prettier (5673623).
- Zcode CI failure: fake binary shebang `#!/usr/bin/node` missing on runners → `#!/usr/bin/env node` (3f7fa92). 245/245 unit on Node 22 and 24.
- Herdr 0.9.5 `terminal session control` protocol verified live; shell persists after `terminal.release`.
- E2E regressions fixed: compact controls limited to `(min-width:1024px) and (pointer:fine)`; mobile drawer nav wraps; HTML artifact test asserts sandboxed iframe + View source.
- Live A→B→A on isolated staging gateway (DB copy, :4095, real Herdr): pegfall shell pid 1300782 and agentivr shell pid 1307637 stayed separate; `sleep 900` survived switching; restored A screen showed MARK-A with no B text; hide/reopen kept the screen; neither agent pane received input. Staging stopped and its two `relay-shell-*` tabs closed.
- Terminal no longer covers the composer: main pane reserves the overlay's measured height; short phones cap it (c9106e8). Matrix 1440/1024/768/430/390/320 × light/dark: no overlap, no overflow, no page errors.
- 2026-12-07 22:05 HARD STEER (steer.md, 27fb28e merged): legacy shell rejected; port the approved prototype (docs/design-reference/) into a dedicated WorkbenchShell with visual parity at 1440×900 and 390×844. Deploy is blocked until build, browser tests and the side-by-side comparison pass.
- Visual rewrite (e082a16, 8628903): WorkbenchShell + scoped workbench.css ported from the approved prototype; legacy CSS moved into a cascade layer. Geometry at 1440×900 measured: titlebar 42, status 25, rail 42, explorer 252, tabs 35, header 49, transcript/composer 850, dock 444, terminal 260 from rail edge to window edge. Evidence: docs/evidence/workbench-parity/ (reference-*, implementation-*, side-by-side-*, geometry.json).
- Deviation: primary fill #3672d4 instead of #3977d9 (white text 4.36:1 fails WCAG AA; 4.65:1 passes).
- Tests: typecheck, lint, 245/245 unit. E2E 61/70 → after jump-button fix only the 8 failures already present before the rewrite remain (515/520 Steer, 672/677 working composer, 1612/1619 notifications, 1667/1674 image refs, 1810/1817 close request, 2025/2032 Stop, 3289/3304 helper, 3742/3757 goals).
- Final e2e: 62/70 pass; the 8 failures all failed before the rewrite (Steer, working composer, notifications, image refs, close request, Stop, helper, goals). Unit 245/245, typecheck, lint clean.
- Deploy: DB online backup ~/.local/state/relay/backups/gateway-pre-workbench-20261207-233526.db (quick_check ok, 499 sessions); config backup ~/.config/relay/config.json.bak-20261207-225211; config adds only workbenchTerminalHosts/workbenchFileHosts ["fred"] (no preview origins: no separate HTTPS origin exists). Release releases/c14b5f3, health 200 in 4s, serves app-BMeTBpmH.css. Migration 015 additive.
- Deployed-code verification (release dir on :4095 against a DB copy; production DB is never written from outside): A pegfall shell pid 50680, B agentivr pid 63268; `sleep 900` survived; restored A screen, no B text; hide/reopen kept screen; agent panes received no input. Verification shells closed; production has 0 shell mappings. Evidence: docs/evidence/workbench-parity/deployed-*, side-by-side-deployed-*, live-*.
- Rollback: `ln -sfn ~/.local/share/relay/releases/711468a ~/.local/share/relay/current.next && mv -Tf ~/.local/share/relay/current.next ~/.local/share/relay/current && cp ~/.config/relay/config.json.bak-20261207-225211 ~/.config/relay/config.json && systemctl --user restart relay.service` (migration 015 table is harmless to 711468a).
- Known gaps: live preview needs a separate approved HTTPS origin (none configured); no GoDex session exists on fred (switching verified pegfall↔agentivr); mobile composer wraps to two rows when a model name is shown.

### REQ-008 — Connect to the pi-studio daemon on :6767; make Android as fluid as Pimote — 2026-12-11
Request: "it seems like the interface [Pimote, ~/piremote] is much more responsive and fluid. We need to fix ours to match. Also, we need to add support to connect to the running pi server at 6767." Later: "I much prefer the way Pimote handles its tool calling … ours is clunky." Owner OK with pi-studio staying reachable over Tailscale (sole tailnet user).
- pi-studio backend (branch feat/pi-studio, from deployed f4b934e): `packages/adapters/src/pi-studio.ts` (WebSocket client: hello v1 as clientType "cli", requestId RPCs, rpc_error, no Origin header, optional `pi-studio.bearer.<password>` subprotocol from `passwordEnv`; timeline → Relay events; adapter send/steer/interrupt/approvals) and `apps/gateway/src/pi-studio-host.ts` (agents → sessions, push routing, binding check on daemon serverId + agent presence). Config: `piStudio: [{id,name,url,passwordEnv?}]`. Interaction route `pi-studio-ui` (confirm → Yes/No, select → offered options, input/editor → text). Workbench terminal/files refuse pi-studio hosts.
- Streaming: live `assistant_message` pieces become `assistant.delta`; when the block closes one `assistant.message` with `replacesEventSourceIds` lands in place (before the next tool call). Pushes that overtake the subscribe reply are buffered and replayed (race found by test).
- Verified: typecheck, lint, unit 253/253 (5 new). Isolated test gateway (:4211, fresh data dir, never the production DB) against the live daemon 0.3.24: 3 pi sessions listed with correct status; history of 200 events per conversation; a labelled test session ("Relay connection test", cwd /tmp) took a Relay send, streamed, completed and closed its Relay task; a bad-model turn surfaced as turn.failed and failed the task. Test session archived, test gateway stopped.
- Not yet: launching new pi sessions from Relay, model switching, attachments/images to pi.

### REQ-009 — DSH: file downloads fail and Stop does nothing (2026-12-11)
- Downloads: DSH `/api/file?path=…` now answers 302 to the same route plus a content-version tag (`&v=…`). `DshClient.file` used `redirect: 'error'`, so every DSH file card showed "File unavailable". Fix: follow exactly one redirect when it stays on the same origin, the `/api/file` route and the same `path`; anything else is refused.
- Stop: Relay sent `session/cancel` as `{sessionId}`; DSH maps arguments by parameter name and expects `{request: {sessionId}}`, answering `gateway/arguments-invalid`. The unit test asserted the wrong shape. Fixed both.
- Verified live against DSH 0.2.2-rc.5 on a throwaway session ("Relay image test (safe to delete)"): bare shape → `gateway/arguments-invalid`; wrapped → `{accepted:true}` and the `sleep 90` turn stopped. Redirect followed → 200 text/html for scrapbot.html. typecheck, lint, 254/254 unit tests pass; new redirect test covers cross-origin and path-swap refusal.

### REQ-010 — Watch agent teams, agents and swarms work (2026-12-13)
Request: "can we make our app work better with agent teams, agents, and swarms? id like to be able to watch the teams work, etc"
- Found: Relay listed only flat Claude `subagents/agent-*.jsonl`. Workflow (swarm) agents under `subagents/workflows/wf_*/` were invisible; teammates showed as "Agent a<name>-<hash>"; no team/phase grouping, no message feed; teammates killed by the lead's `TaskStop` stayed "working".
- Probe: real 3-teammate team (claude-team-local, ~/relay-team-probe, Relay session "Relay team probe (safe to delete)"). Claude Code 2.1.345 writes `agent-*.meta.json` (name, description, taskKind in_process_teammate, teamName, color, workflowPhase, model); received messages arrive as `<teammate-message teammate_id summary>` in the recipient transcript; sent ones are `SendMessage {to, summary, message}` tool calls; `~/.claude/teams/<team>/config.json` lists only the lead for in-process teammates and inbox files are emptied on read, so transcripts are the source of truth.
- Gateway (`subagents.ts`, `subagent-metadata.ts`): discovers workflow agents (run dirs `^wf_[\w-]{1,80}$`, no symlinks, run name from `<session>/workflows/<run>.json` ≤8 MB), reads `.meta.json` (regular file ≤64 KB), adds kind/group/groupLabel/phase/color/description/lastAction, ends teammates stopped by `TaskStop {task_id: name}` (15 s abort tail allowed), and returns `messages` (sent + received, one row per sender/recipient/summary, idle notifications dropped, all redacted). Catalog cache 5 s → 1.5 s.
- Web: `TeamBoard.tsx` — Board (team / workflow-by-phase / sub-agent groups, colour stripe, pulsing status dot, last tool call, model, age, watch toggle), Watch (up to 6 live tails; side-by-side on desktop, swipe one-per-screen on phones), Messages (newest first, names open that agent). Catalog polls 2 s while any agent works. Main chat header shows "N agents · M working" and an Agents link (kept on phones, with a working-count badge).
- Android (`feat/android-teams` from e3b096c): `TeamBoard.kt` with the same three views (HorizontalPager watch with position dots); Workbench Agents tab and Sub-agent screen open it; chat header gets "· M working" and an Agents link; picker sheet links to the board.
- Verified: typecheck, lint, unit 256/256 (2 new team tests on fixture files incl. symlinked/invalid run dirs). Catalog run on the real probe team and a real 8-agent workflow (tempora-game-build): names, phases, colours, last actions, ended status and 20 messages correct. New e2e `agent-teams.spec.ts` (1440 and 390 px, axe clean); evidence docs/evidence/agent-teams/. Android: unit (3 new), lint 0 errors, debug build OK.

### REQ-011 — Project pane: easier to collapse on small windows (2026-12-13)
Request: "i cant collapse the projects pane on the left. i need to be able to maximize my view space in smaller windows" (then: found the top-left toggle). The toggle worked at 1440/1100/900/800 px but was easy to miss and was forgotten on reload.
- Collapsed state persists (`relay-sidebar-hidden`); Ctrl/Cmd+B toggles; the Projects rail icon now toggles like VS Code; a « "Hide project pane" button sits in the pane header; titlebar tooltip names the shortcut.
- Verified: typecheck, lint; new e2e `sidebar-collapse.spec.ts` (pane button, reload, rail, Ctrl+B, titlebar) plus panels/workbench-shell/agent-teams specs: 10/10.

### REQ-012 — Compact button: stop the turn and run /compact at once (2026-12-13)
Request: "add a button that lets us run /compact instantly, basically it will end the turn and send /compact imed"
- Gateway `POST /api/sessions/:id/compact-now {requestId, generation}` (`SessionCommands.compactNow`): only where the session's command catalog offers `compact`; if the turn is working/blocked it stops it (native interrupt, else Escape via the existing /stop or /esc path), polls the native turn state until idle (30 s limit, never sends /compact if the turn will not stop), then runs `/compact` through the normal command path. Each step has its own derived idempotent receipt, so a retry never stops or compacts twice. Shares the per-session command lock.
- Web: "Compact" button beside the token meter (title says whether it will stop a turn first); shows "Compacting…" and the result notice.
- Verified: 2 new unit tests (stop → idle → /compact order, retry replay, idle path, stale generation, give-up without sending); unit 258/258; new e2e `compact-now.spec.ts` (1280 and 390 px) plus composer/shortcut/shell/sidebar specs 6/6.
- Live check 1 (Claude Code, throwaway "Relay compact test (safe to delete)"): stop worked in 3 s, but Claude Code restored the interrupted prompt into its input box and `/compact` was typed after it, so both went out as one message. Fix: for herdr-cli panes read the input box (`❯`/`›`) after the stop and clear only text the stop restored (Herdr key `ctrl+u` + `backspace`, verified on the throwaway pane), confirm it is empty, else refuse; when the session was already idle and the box holds unsent text, refuse instead of erasing it.

- Live check 2 (release d0ab737 via isolated staging on a DB copy, same throwaway session): Compact pressed while the turn was running → turn interrupted 23:36:23, `/compact` ran 23:36:24, `compact_boundary` "Conversation compacted" 23:36:52. The restored-prompt path is covered by unit tests and the live `ctrl+u` key check. Staging and DB copy removed.

### REQ-013 — Agent-team pane teammates show as agents of their lead (2026-12-14)
- Request (Chad, via the cfrproxy session): Claude Code teammates that run in their own Herdr pane show as separate top-level sessions; the lead (CUG lead v3) shows "0 agents". Wanted: teammates listed under the lead with live status and readable conversations, no top-level clutter, default path "instruct the lead".
- Cause: Relay only looked in the lead's `subagents/` folder (in-process teammates). Pane teammates write their own transcript beside the lead's, marked `teamName`/`agentName`; nothing linked them.
- Change: `packages/adapters/src/claude-teams.ts` reads the team marker (first 64 KiB) and resolves the lead (team `config.json` `leadSessionId`, else `session-<8 chars>`). The agent catalog adds pane teammates (kind teammate, `pane: true`), status `ended` once the teammate approves a shutdown or Herdr reports the process gone. The gateway sets `parentSessionId` on teammate Herdr sessions so web and Android nest them under the lead; the catalog row carries the teammate's own `sessionId`, and the web agent view gets "Message directly".
- Verified: new unit test `claude-pane-teams.test.ts`; unit 260/260; typecheck, lint, build; e2e agent-teams 2/2.

### REQ-014 — Terminal-only prompt fallback (2026-12-14)
- Request: when a Claude Code AskUserQuestion/ExitPlanMode prompt is asked while the gateway is down, the PreToolUse hook fails open and the question exists only in the Herdr TUI; Relay then shows the session as blocked with nothing to answer (real case: session e67c2c7e…, pane w10:p81 — not touched). Wanted: a read-only view of the terminal screen plus an Esc button on web and Android.
- Gateway: `GET /api/sessions/:id/terminal-prompt` (`apps/gateway/src/terminal-prompt.ts`). Same read check as the conversation (`auth.allowed(device, id)`). Answers only when the stored session is `blocked`, `herdr-cli`, and has no pending/responding/answered/uncertain interaction that is still unexpired; otherwise 404. The pane id comes from the stored session (query parameters are ignored), `runtime.assertBinding` runs first, then Herdr `pane.read` (visible, 80 lines). ANSI/OSC/control characters stripped, tail capped to 12 000 characters, `redact()` applied. Never sends input.
- Web: `TerminalPrompt.tsx` card above the composer (blocked + herdr-cli + no pending request): "Waiting on a prompt in the terminal", monospace scroll block pinned to the bottom, refetch every 3 s, "Esc (cancel prompt)" through the existing `/esc` command path (draft preserved), hint "Press Esc, then send your answer as a normal message.", result line in the card (the composer footer hides notices while a session is blocked).
- E2E fixture: the e2e server adds a second mock Herdr host with a blocked Claude Code pane ("Release notes") whose `pane.read` returns a fixed prompt screen; MockHarness gained `pane.read`, `agent.send_keys`, a configurable workspace label and cwd. Transcripts in the e2e server now point at its temp dir.
- Verified: typecheck, lint clean; unit 262/262 (new `terminal-prompt.test.ts`: blocked + no interaction → text from the stored pane after a binding check; pending/answered → 404; resolved/expired → shown; not blocked → 404 without reading; ungranted device → 403, read-only grant → 200; no input methods called; cap/redaction). New e2e `terminal-prompt.spec.ts` (1440 and 390 px, axe clean, refresh, Esc via `/esc` with draft kept) passes 3/3 runs. Full e2e 76 passed / 9 failed; the same 9 fail on unmodified feat/agent-teams (Steer, voice ×2, notifications, close request, Stop, helper, goals, tab reorder). Evidence: docs/evidence/terminal-prompt/card-1440.png, card-390.png.
- Not deployed; not tried against the real blocked pane.
- Deployed 2026-12-14 08:20 as release 7278b48 (prev 4fa3916); health 200; node_modules resolves in release. Live pane.read on the real blocked pane w10:p81 returned the visible screen through cleanScreen (read-only). Post-deploy DB snapshot (VACUUM INTO) gateway-post-termprompt-20261214-082049.db, integrity ok, 598 sessions. Pre-deploy .backup was aborted mid-copy and discarded. APK 0.1.49 sent in chat.

## REQ-015 — 2026-12-14 — Steer bubble stuck at the bottom forever
- Report (Chad, screenshot): a steered message sits at the bottom showing "Delivered · applies at the next supported step" for 8+ prompts; new agent output renders above it.
- Cause: Claude steer 3e3ec7bc (session 9a7f3968, 18:36) was claimed by a PreToolUse hook invocation that never acknowledged it (hook killed/turn interrupted), so claude_hook_messages stayed 'claimed', no user.message echo was ever recorded, and the client keeps next-step bubbles until an echo. Confirmed bubbles had no Dismiss.
- Change: receipt endpoint returns `lost: true` for a steer whose hook row is 'stale' or 'claimed' >2 min with no echo; web and Android flip such bubbles to "This steer may not have reached the agent" with Restore draft / Dismiss (no Retry: steers are never re-delivered). Confirmed bubbles get a Dismiss button (outside the status text) on web and Android.
- Verified: unit 263/263 incl. new receipt test; delivery-related e2e 21 passed, 2 failed (mobile.spec 520 and 3315, both failing before this change); Android unit/lint/assembleRelease OK, 0.1.50.

## REQ-016 — Phone keeps saying the gateway is down (2026-12-14)
- Request (Chad): "I keep having trouble accessing from my phone. Keeps telling me the gateway goes down."
- Cause: fred at load 98–172 on 72 cores (CUG team dotnet builds, OpenClaw crash loop, a disk-wide find); Herdr requests from Relay timed out and Relay marked every Herdr session Disconnected. Relay itself used 1–1.7 cores: a 20 s CPU profile showed ~21% in the transcript-tree walk (`files()` in transcripts.ts) run once per session per poll.
- Change: `resolveTranscript` shares one transcript listing per root for 5 s (`listTranscripts`).
- Ops (same day, Chad approved): OpenClaw services disabled; four idle old CUG lead panes closed (v2, v3, v5b, first build). CUG v6 lead + 8 teammates untouched.
- Verification: typecheck, lint, unit 263/263.

## REQ-017 — Agent board shows the requested model, not the one that ran (2026-12-15)
- Report (Chad, screenshot): QEngine Live Assist team board labels q4-correction, q4-safety, q4-settlement and dual-stop "codex/gpt-6.3-astra", but the logs show the Qwen4 pool on Randy served them.
- Cause: Claude Code writes an `api-request` record with the requested model (`codex/gpt-6.3-astra`; the cfr router remaps it via `[[cfr:pool-flash]]`) after each response. The summary let that requested alias overwrite the served model from `assistant.message.model` (`qwen4-35b-a3b-qengine`).
- Change: `subagent-metadata.ts` uses the request's model only until a response has named the served model. The existing test that expected the alias to win now expects the served model.
- Verified: subagents/agent-teams/pane-teams tests 8/8, typecheck, lint, prettier. Real session 2a9c0a5b: the 8 Qwen-served teammates now resolve to qwen4-35b-a3b(-qengine); compact and qe-streaming correctly stay gpt-6.3-astra (every response in those transcripts came from astra).
- Deployed 2026-12-15 as release 5e11eb8 (prev 82a8d00); health 200 in 4 s; @harnessrc/adapters resolves inside the new release. Rollback: point ~/.local/share/relay/current back at releases/82a8d00 and restart relay.service.

## REQ-018 — Sessions stuck on launch prompts; answer them from chat (2026-12-15)
- Request (Chad, screenshot of Claude's folder-trust prompt): Codex/Claude launches keep stalling on startup prompts. Wanted: open the session's exact Herdr pane from the Terminal tab, and be able to answer whatever the harness asks from chat alone.
- Cause: launch already auto-accepts Claude's folder trust, but Claude Code 2.1.345 lowercased the hint ("enter to confirm") and moved the default cursor to "Yes, I trust this folder", so the matcher missed it. Such a pane reports `idle`, not `blocked`, so the REQ-014 terminal card never showed either.
- Change 1 (auto-accept): `isClaudeFolderTrust` matches both formats case-insensitively and returns where the cursor is; accept sends `enter` (cursor on Yes) or `down, enter` (cursor on No).
- Change 2 (chat answers): the terminal card shows for any live herdr-cli session with no open request, but the gateway only returns it when the session is blocked or a highlighted menu (2–12 options, ❯/›/▶ cursor, confirm/cancel/navigate footer) is on screen. New `POST /api/sessions/:id/terminal-prompt/answer` (control permission): `{choice, seen}` re-reads the screen and refuses with 409 if the menu changed or is gone, then sends ↑/↓ × distance + Enter; or `{key: up|down|enter|esc}`. One answer per session at a time; audited as `session.terminal_prompt.keys`. Web card shows options as buttons plus ↑ / ↓ / Enter keys.
- Verified: unit 264/264 (new: trust old/new formats, Claude/Codex menu parsing, ordinary composer not a menu, read-only grant 403, stale menu 409 with nothing sent, choice 0 → up+enter, bad key 400, gone prompt 409); typecheck, lint, build; e2e terminal-prompt 1/1 (on port 4187; 4080 is production).
- Still to do: Android card, Terminal-tab "Agent pane" attach.
- Deployed parts 1–2 on 2026-12-15 as release 3627f5a (prev 5e11eb8); health 200; adapters resolve inside the release. Android 0.1.51 (harnessrc-fluid 3c9daf7: menu option buttons + ↑/↓/Enter on the terminal card; the card now shows for live sessions, not only blocked ones) sent in chat.
- Part 3 (Terminal tab → Agent pane): the Terminal header gets a Shell | Agent pane switch. Agent pane is a live **read-only** mirror of the session's own Herdr pane via `herdr terminal session observe` (new WS `/api/sessions/:id/agent-pane/stream`, admin + opted-in host + binding/cwd verify + pane.get identity check every 5 s; audited `workbench.agent_pane.observe`). It never uses `control`: measured on a plain shell pane (w2:p5), `control --rows 10` resized the pane to 10 rows and the size stayed after detach; `observe` left both w2:p5 and this agent pane (52 rows) unchanged. Keys ↑ ↓ ← → Tab Esc Enter go through `POST /api/sessions/:id/agent-pane/keys` (control permission, context key, allow-list, one at a time, audited `workbench.agent_pane.keys`); typed text still goes through chat.
- Side effect of that measurement: shell pane w2:p5 (cfrproxy, no agent) is left at 10 rows until Herdr re-lays it out (view that tab or resize the window).
- Deployed 2026-12-15 as release 1e118fd (prev 3627f5a); health 200; adapters resolve in release; web bundle contains the agent-pane route. Rollback: point current at releases/3627f5a and restart relay.service.
- Verified: unit 265/265 (new: agent-pane keys refused on a host that did not opt in, sent to the exact pane and audited, ctrl+c/text/stale key/empty refused with nothing sent); typecheck, lint, build.

## REQ-019 — Compaction status, no tab strip, real right-click menu, live model/effort (2026-12-15)
- Request (Chad, screenshot of a compacting session): (1) chat never says the agent is compacting, only the Agent pane shows it; (2) remove the tab strip above the chat, the sidebar opens projects; (3) right-click / ⋯ on a session shows an empty overlay, want a normal context menu; (4) switch model (cfrproxy models) and thinking/effort from the composer without restarting the harness; (5) consult Astra 6.3 with screenshots on making the UI less clunky.
- Consulted codex/gpt-6.3-astra with 5 screenshots (fixture + Chad's live one). Its order: P0 menu fix, compaction status, remove tabs; P1 live Claude model/effort via `/model` + `/effort` with confirmation, then declutter.
- Cause (3): `workbench.css` hides every non-row child of `.session-row-wrap` (meant for the hover ⋯ button) with `opacity:0`; the action dialog is such a child, so it opened invisibly over its backdrop.
- Fix (3): hover-hide now targets only `.session-row-menu`; on desktop (fine pointer, ≥768px) right-click and ⋯ open the actions as a compact positioned menu, phones keep the sheet.
- Fix (1): gateway `GET /api/sessions/:id/terminal-activity` reads the bound pane of a working Herdr CLI session and reports `Compacting conversation… (4m 39s)` from Claude Code's status line; the working indicator polls it every 3 s and says "Claude Code is compacting".
- Fix (2): the `WorkspaceTabs` strip is no longer rendered; open-session tracking stays for cleanup.
- Fix (4): new `apps/gateway/src/claude-model.ts` gives every Herdr Claude Code session `models`/`setModel`. Models come from its launch profile (cfrproxy `/v1/models`), else opus/sonnet/haiku; efforts low/medium/high/xhigh/max. Changes are typed as `/model <id>` and `/effort <level>` only when the agent is idle, nothing is pending and the input box is empty, and pass only when Claude Code prints a new "Set model to"/"Set effort level to" line. cfrproxy launches pin the model with `X-CFR-Model` (cfrproxy overrides the body model with it), so for those the catalog sets `restartProfile` and the composer's Model panel shows "Switch model", which runs the existing provider-swap resume on the same profile (conversation kept); effort stays live.
- Not done from Astra's list: declutter items beyond removing tabs (raw terminal text behind a toggle, merged header controls, token bar + Compact as one "78% context" chip, slimmer sidebar footer). Android: tab strip removed in 0.1.53 (REQ-026).
- Verified: typecheck, eslint, build; unit 269/269 (new claude-model.test.ts: live /model + /effort typed in order, no-op repeat, bad effort/model refused, busy and dirty-input refused with nothing typed, cfrproxy pinned → model refused + effort live; terminal-prompt parseActivity). E2E panels + workbench-shell 7/7 (tab test replaced by "sessions open from the sidebar without a tab strip"; phone helper opens the drawer when another chat reopened). mobile.spec 60/68, the 8 failures are the known baseline (Steer, voice ×2, notifications, close request, Stop, helper, goals). Fixture screenshots: no `.wb-tabs`, right-click menu visible (opacity 1), Model panel lists models + thinking levels for the Claude session.
- Deployed bc4c8d9 to `~/.local/share/relay/releases/bc4c8d9`; relay.service active, `:4080/health` 200, adapters resolve inside the release. Rollback: `releases/1e118fd`.

## REQ-020 — Small click menus instead of full-page pop-ups (2026-12-15)
- Request (Relay c96c62bc): clicking Think opens a big "Thinking level" window in the top corner; Activity and similar buttons open giant panes. Wanted: simple small click menus that open where you click.
- Follow-up (Relay b3ada900): menus had dead space and filled the screen; the browser Back button left the page instead of closing the menu.
- Fix (desktop, fine pointer ≥768px; phones keep sheets):
  - New `Popover.tsx`: `anchoredStyle` opens a menu above or below its button; `useBackToClose` pushes a history entry while a menu is open, so Back closes the menu and keeps the URL.
  - Composer Think and model are one-click lists (`menuitemradio`, check mark). Thinking applies immediately; a model change restarts Claude Code and resumes.
  - Usage panel and agents picker are anchored popovers.
  - Header tasks icon opens a 400px popover (goal, plan, queued); ⋯ opens the right-click menu plus "Sub-agent conversations" and "All session details". Rename/switch forms are anchored, not full sheets.
  - Activity: tool cards no longer have 24px+20px gaps between them; summaries are 32px.
- Verify (2026-12-15):
  - typecheck OK; eslint clean on the 5 touched TSX files; `npm test` passes.
  - e2e 4187: workbench-shell 2/2, panels 5/6, mobile "composer exposes native token counters" passes.
  - panels "sessions open from the sidebar without a tab strip" fails the same way at HEAD 3ad896d (checked in a clean worktree), so it is not caused by this change.
  - Mock 4188 script: Think menu anchored above its button; Back with the menu open → 0 dialogs open and the same URL; outside click and Esc close the menus; ⋯ menu is 248px.

## REQ-021 — Quick restart and restart-with-new-settings for saved sessions (2026-12-15)
- Request (Relay hook): right-click a saved or archived session → quick restart that relaunches the same conversation when it can; otherwise starts a new session in the same folder with the same settings. Also add a menu option to relaunch with new harness settings.
- Design:
  - `POST /api/sessions/:id/relaunch` reuses the last launch settings from `provider_swaps` or `launches`: profile, model and permission. If the profile is gone, it uses the same harness on the same host.
  - Claude/Codex sessions with a UUID native id resume the same conversation (`--resume <id>` / Codex `thread/resume`), so they keep the same session row and history, and the session leaves the archive. Otherwise it starts fresh in the same folder.
  - The launcher refuses a resume when the conversation is already open in another pane. The first message is optional when resuming or restarting.
  - "Restart with new settings…" opens New session with the folder, name and harness prefilled, plus a "Continue the previous conversation" checkbox (Claude/Codex).
- Verify (2026-12-15):
  - typecheck OK; eslint/prettier clean on touched files; `npm test` passes, including new launch test "restart resumes the exact Claude conversation…" (resume args, no prompt, refused beside a live owner).
  - Mock 4188 script: archived Atlas API right-click shows "Quick restart" and "Restart with new settings…". The second option opens `/?view=new` with the folder prefilled; Back returns to the session.
  - Quick restart was not run against a real harness in the mock (the mock cannot launch).
  - Deployed f4cc0ef: health 200; node_modules is a real directory; rollback target a850694.

## REQ-022 — Auto-confirm the Claude account switch on deliberate relaunches (2026-12-16)
- Request (Relay): switching a Claude session from the API-key profile (claude-cfrproxy) to claude-native stopped at "This session belongs to another account". Enter picked the default "Exit Claude Code" and the session vanished. Wanted: bypass that prompt.
- Finding: `claude --allow-account-switch` only works with --print. Herdr reports the account screen as interactive-ready, so Relay recorded the swap as "started".
- Design:
  - `apps/gateway/src/claude-account-switch.ts` detects the question and finds the cursor. Only on a Relay resume or provider restart that the person started (exact pane, terminal, managed name, agent `claude`), it sends the fixed keys for "Copy to <account> and continue".
  - The copy is a new Claude conversation ID that Herdr misses (no SessionStart hook fires). Relay reads `~/.claude/sessions/<pid>.json` and reports the new ID to Herdr with `pane.report_agent_session`, as the Claude hook does. It does this only when that file names the old ID in `formerNames` and the pid and cwd match.
  - Provider restart binds the copy's Relay session (`receipt.successorSessionId`). Its diagnostic says Relay now follows the copy. Launch resume expects the copied ID.
  - `harnessReady` no longer counts the account screen as ready, so a swap can't falsely report "started".
- Verify (2026-12-16):
  - typecheck OK; eslint/prettier clean; `npm test` 275/275.
  - New tests: the detector, including the cursor variants; accept sends fixed keys only to the exact owner; the copy report refuses a missing formerNames, wrong cwd/pid or a non-UUID; an end-to-end provider-swap copy test.
  - Deployed 29cccb6: health 200; node_modules is a real directory; rollback target f4cc0ef.
  - Skygampo: Herdr already reports the copied ID e8944773 for pane w10:pAP (the compaction SessionStart hook fired). Relay binds it as session 3802e486 (working); the old row 8aadd1da is ended.
  - Not reproduced live: a throwaway probe (~/relay-acct-probe) never showed the question. Its transcript owner was the account, not ANTHROPIC_AUTH_TOKEN.

## REQ-023 — Modern composer bar; Stop no longer wraps on narrow panes (2026-12-16)
- Request (Relay, screenshot): on a vertical split monitor the composer bar wrapped and Stop dropped to its own row at the bottom-left. Wanted a cleaner, more modern text entry bar; the whole workspace should follow with modern theming, click and right-click actions.
- Design (phase 1, composer plus the global radius token):
  - Send/Stop is a 34px round icon button at the right end of the bar: arrow-up to send, a filled square to stop (inverted colors), pulsing while busy. The aria-labels are unchanged: Send message / Steer active turn / Queue instruction / Stop turn. The tooltip shows "Stop turn (Esc)".
  - The bar never wraps (`flex-wrap: nowrap`). The model and Think chips and the mode select are pills that shrink and ellipsize. Container queries tighten them at 560px and 420px; every control stays reachable.
  - The composer card has a 14px radius, field background, soft shadow and focus ring. `--wb-radius` goes from 3px to 6px across the workbench.
- Verify (2026-12-16):
  - typecheck and build OK; `npm test` passes; workbench-shell e2e passes (composer radius now 14px).
  - Mock 4188 screenshots at 960/720/560/390px: one row each time, with the send circle at the right.
  - mobile.spec: 8 failures that also fail on the baseline without this change (steer, voice ×2, notifications, native close, Stop confirm, helper drawer, Claude goals). They are not caused by this change and are left for a separate fix.
  - Deployed 3635c95: health 200; node_modules is a real directory; rollback target a744552.

## REQ-024 — Account usage at the top right (2026-12-16)
- Request (Relay): a Usage button at the top right showing account usage for Claude, Codex, CC Budget Pro, CC Budget, DeepSeek and zcode (Z.AI). Server-side only; about 60 s cache, refreshed on open; a failure stays on its own card; tolerate shape changes in the undocumented APIs.
- Design:
  - `apps/gateway/src/provider-usage.ts` builds one card per provider (plan, windows with % used and reset time, balances, or an error).
  - Claude and Codex read OAuth tokens from `~/.cli-proxy-api`. DeepSeek, both Command Code accounts and Z.AI decrypt their keys from cfrproxy's DB (opened read-only; AES-256-GCM, nonce‖ciphertext‖tag).
  - Tokens go only to their provider and are never returned or logged. Every field is parsed defensively; an unexpected shape becomes a card error.
  - `GET /api/provider-usage[?refresh=1]` uses the existing device auth. Cache: 60 s, and refresh refetches anything older than 15 s.
  - The web `ProviderUsage.tsx` adds a "Usage" button (gauge icon) at the left of the top-right group. It opens an anchored popover with cards, color-toned bars, reset countdowns, Refresh and "Updated" time.
  - Decision: built directly in Relay rather than waiting for cfrproxy `/admin/api/provider-usage`.
- Verify (2026-12-16):
  - Live run from fred: all 6 cards ok. Claude weekly 20%; Codex weekly 34% (prolite); CC Budget Pro and CC Budget windows and credits; DeepSeek $99.72; zcode 5-hour and weekly credits (lite).
  - typecheck/eslint/prettier clean. New `provider-usage.test.ts`: six-provider parse, a test that no secret appears in the output and each key goes only to its own host, per-card errors (401, reshaped JSON, non-JSON, missing files), cache timing. `npm test` 279/279.
  - workbench-shell e2e 3/3, including the new Usage popover test (the mock uses fixture cards and never calls real providers).
  - Deployed ae98284: health 200; unauthenticated /api/provider-usage → 401; node_modules is a real directory; no errors in the journal; rollback target 02a57cf.

## REQ-025 — Modern dropdowns and model picker (2026-12-16)
- Request (Relay, screenshots of Switch provider): "the model selectors and dropdowns are garbage too". The model field was an `<input list>` whose unstyled browser datalist popup covered the dialog title. Provider and Permissions were stock selects. The same request asked for Android parity and auto-update, which are handed to REQ-026 (a Relay-launched agent in `~/harnessrc-android`, branch `feat/android-parity`).
- Design:
  - `apps/web/src/selectMenu.ts`, installed once from `main.tsx`. With a mouse (`pointer: fine`), every single-choice `<select>` opens a styled anchored listbox instead of the browser popup. Features:
    - optgroup headers, a check on the selected option, disabled options, and `title` hints
    - keyboard: arrows, Home/End, PageUp/PageDown, type-ahead, Enter/Space, Esc/Tab
    - Esc closes only the menu, not the dialog it sits in
  - The `<select>` stays the real control: picking sets its value and fires input/change, so React state, labels, form validation and the existing tests work unchanged. Touch screens keep the native picker.
  - Closed state: one flat field look and an SVG chevron for every select.
  - Switch provider: the datalist is gone. Model is a select of the profile's models plus "Custom model…", which reveals a Custom model ID field (the same pattern as New session).
- Verify (2026-12-16):
  - typecheck and eslint clean; `npm test` 279/279.
  - Mock 4188, desktop, Switch provider with a 7-model Claude catalog:
    - The menu lists all 7 plus Custom model….
    - ArrowDown+Enter changed opus-5-5 → sonnet-5-5 and closed the menu.
    - Custom model… shows the ID field.
    - Esc closed the Permissions menu while the dialog stayed open.
  - workbench-shell and mobile e2e: 63 passed. The 8 failures are the same baseline failures noted in REQ-023; the provider-swap test passes.
  - Deployed 685e31f: health 200; node_modules is a real directory; the shipped CSS contains `select-menu`; rollback target ae98284.

## REQ-027 — Searchable, sorted model menus (2026-12-16)
- Request (Relay, screenshot of the New session Model menu): "There are like 900 models, no sorting, no filtering, very hard to select anything. All of the model selection menus are like this. Fix them."
- Design (all in `selectMenu.ts`, so every select gets it: New session, Switch provider, session model, helper):
  - Lists longer than 12 options open with a search field, focused. Each space-separated word must match, and the field shows a match count. Esc clears the query first, then closes the menu.
  - Long lists are sorted with a numeric collator. "Default: …" stays pinned at the top and "Custom model…" at the bottom.
  - When at least 25% of options contain `/` and there are no optgroups, rows are grouped under sticky provider headers (text before the first `/`), and each row shows the rest of the ID. Existing optgroups keep their order.
  - On phones, long lists now open the same searchable sheet (full width) instead of the native picker. Short lists keep the native picker. The menu repositions when the window or keyboard resizes instead of closing.
- Verify (2026-12-16):
  - typecheck, eslint and prettier clean; `npm test` 279/279.
  - Mock 4188 with a 904-model catalog:
    - In Switch provider, "gpt 6.1" filters to 1 match, and "qwen38"+Enter picks fred/qwen38-27b-gsq-3090.
    - The sticky header is opaque while scrolling (list top padding removed).
    - New session works on desktop (click) and on Pixel 7 (tap): the search is focused, Default is pinned first, and a pick sets the value.
  - workbench-shell and mobile e2e: 63 passed; the same 8 baseline failures.
  - Deployed ccc98d1: health 200; node_modules is a real directory; the shipped CSS contains `select-menu-search`; rollback target 685e31f.

## REQ-026 — Android parity with REQ-020..025 and in-app auto-update (2026-12-16)
- Request (main session brief): bring the native app to parity with the web changes REQ-020..025, and add auto-update. Gateway endpoints, build-script publish, a PackageInstaller install, never downgrade. Work in the `feat/android-parity` worktree only; no deploy.
- Design, app parity (first built as 0.1.43 / code 44; shipped as 0.1.52 / code 53, see the merge stamp below):
  - REQ-020: a long-press on a session row opens an anchored `SessionRowMenu` with 48dp items: restart, Switch provider, Rename, Pin, Hide, Stop turn. Stop turn opens the confirm dialog directly, with no full-height sheet.
  - REQ-021: Quick restart posts `/relaunch {requestId}` and reuses the ID after a failure. "Restart with new settings…" seeds the launch draft (`resumeHarness`, `resume`, `resumeOn`). The launch form adds "Continue the previous conversation".
  - REQ-022: the relaunch and swap bodies match the web's fields.
  - REQ-023: the composer is one 14dp row that never wraps; pills shrink and ellipsize; Send/Stop is a 34dp round icon. Every other radius is 6dp (`Theme.kt` Shapes).
  - REQ-024: a top-bar Usage icon opens an anchored popover of `/api/provider-usage` cards. `refresh=1` on open. Bars use warn ≥70 and high ≥90. Cards show resets-in, balances, a per-card error and "Updated".
  - REQ-025: `Pickers.kt` `ChoiceField` is an anchored searchable dropdown; Model accepts a custom ID. The composer model, policy and mode menus are anchored.
  - Compact: one-tap Compact came in with the merge (REQ-012, 0.1.48) and sits as a pill in the composer context row.
- Design, auto-update:
  - Gateway: `androidDir` config, defaulting to `dataDir/android`.
  - `GET /api/android/latest` returns `{versionCode, versionName, sha256, size, url}`, or 404 when nothing is published or the manifest is legacy. `/api/android/apk` is `no-store`.
  - `scripts/build-android.py --publish`:
    - Auto-bumps versionCode to published+1 and refuses a code that is not higher.
    - Writes `relay.apk` and `release.json` atomically.
  - The app's `AppUpdater` checks on start and resume (30 min throttle) and from Settings → Check for updates.
  - Download and verify:
    - Downloads over the authenticated HTTPS client.
    - Verifies size, sha256, package name and versionCode, and never installs a version that is not higher.
  - Install:
    - Uses a PackageInstaller session with `USER_ACTION_NOT_REQUIRED` on API 31+.
    - The banner reads "Updating to vX…".
    - It is silent only when Relay installed the current version; otherwise Android asks for confirmation.
- Verify (2026-12-16, worktree only; not deployed or published):
  - `npm run typecheck` and `npm run lint` are clean. `npm test` 280/280, including the new `/api/android/latest` tests.
  - `:app:testDebugUnitTest` 40/40, including the new `ParityTest` (10). The pre-existing `GalleryTest.kt` does not compile on HEAD (from 86414a2), so it was excluded for the run.
  - `:app:lintDebug`: 0 errors.
  - `scripts/build-android.py` assembleRelease passes; `apksigner verify` OK. The badging shows code 44 and `REQUEST_INSTALL_PACKAGES`.
  - A scratch-dir `--publish` twice: 44, then auto-bumped to 45 (the gradle file was restored to 44).
  - Disposable emulator (emulator-5590, `-read-only -wipe-data`, fixture MockWebServer): the new instrumentation `parityUsageMenuAndComposerPickersRenderAnchored` passes. The screenshots show the single-row composer with the round Stop, the anchored usage popover and the anchored model menu.
- 2026-12-16 "App not installed" on the user's Pixel: the phone had 0.1.51 (code 52) from the unmerged `fix/android-stuck-steer` chat uploads, so code 44 was a downgrade. Fix: merged `fix/android-stuck-steer` (0.1.45–0.1.51: Workbench theme, fluid motion, team board, Compact, terminal prompts) into this branch and shipped as 0.1.52 (code 53).
  - Conflicts: build.gradle.kts (code 53), Theme.kt (their Workbench theme, shapes set to 6dp/REQ-023), Screens.kt (ours; pickers stay in Pickers.kt), ComposerStatus.kt (ours plus their Compact pill), RelayApp.kt (their session rows and top bar plus Usage, row menu, update banner; REQ-023 composer row with their send spring), timeline.md (both).
  - Verify: compileDebugKotlin; `:app:testDebugUnitTest` 93/93 (GalleryTest compiles again after the merge); lintDebug 0 errors; `npm run typecheck`, `npm run lint`, `npm test` 280/280; disposable emulator-5590 (`-read-only -wipe-data`) parity instrumentation test OK (1 test), screenshots composer/usage/model menu inspected; emulator killed.
  - Note: `build-android.py --publish` bumps from the published release.json (still code 43); chat-only uploads (codes 44–52) are invisible to it, so pass the code explicitly or publish once from 53.
- 2026-12-16 "It still shows all the open tabs at the top" (0.1.52): Android never got web REQ-019's tab-strip removal. 0.1.53 (code 54) drops `OpenSessionTabs` above the chat; open-session tracking (`OpenTabs`, prefs) stays for cleanup, and the drawer opens sessions. Verify: unit 93/93, lintDebug 0 errors, disposable emulator-5590 screenshot shows the session header directly under the top bar; emulator killed.
- 2026-12-16 "Check for updates says up to date on 0.1.52": production (release 38db51d, pistudio de2faab) lacks 658aee8, so `/api/android/latest` 404s, and the app treated 404 as up to date. 0.1.54 (code 55, 992ee23) reports "No update is published on this gateway" instead. Auto-update needs 658aee8 deployed plus `build-android.py --publish` of code 55; the user chose to have the main session do that (this worktree does not deploy). Unit 93/93, lintDebug 0 errors.

### REQ-008 — Android app as fluid as Pimote — 2026-12-11

**Request:** make the Relay Android app feel as responsive and fluid as Pimote (steps A–H: off-main
reduction, recomposition, Markdown, auto-scroll, polling/lifecycle/drafts, motion, dependency bumps,
0.1.45); then port Pimote's tool-call/reasoning/activity presentation (step I).

**Resolution:** branch `feat/android-fluid`, one commit per step; see docs/ANDROID.md 0.1.45.

**Verification:** `testDebugUnitTest lintDebug assembleDebug compileDebugAndroidTestKotlin` pass per
step (unit tests 53 → 76, lint warnings only). Emulator check pending (reviewer).

### REQ-007 — Android app looks like the web Workbench — 2026-12-08

**Request:** "works great, but i need it to look and feel like the new webapp as well" (after installing 0.1.43).

**Resolution:** Android 0.1.44 adopts the web `--wb-*` tokens (Theme.kt), flat 3px shapes, the web top bar,
tabs, session header, Projects-style drawer, ruled user messages and the bordered composer with a blue Send.
Accent picker removed; system bar icons follow the app theme; first-run Connect contrast fixed.

**Verification:** emulator screenshots (dark + light) of chat, drawer, palette, Workbench sheet, terminal,
New session, details, settings; `testDebugUnitTest` 53/53; `lintDebug` clean; signed release 0.1.44
(versionCode 45) sha256 aa6a7a2c8b73ea201bab70c53189610fa30bae00f15ddf40ae16b0bc4405f047.

### REQ-006 — Image gallery, paste, panels, and Workbench in the Android app — 2026-12-08
**Request:** "fix the image display and turn it into more of a gallery … slide through prior images … pinch to zoom … create a full plan of spec, validators … give them to a 1 million context Qwen 4 endpoint on Randy … build it into [the Android app] … look and function like what we just built"; later "we also cant see the chat if the terminal is open, these windows should be collapsable … drag to rearrange", "we dont need the moving panels on mobile mode, just desktop", "please continue until the android apk is complete".
**Status:** ✅ DONE (APK 0.1.43 built; physical-phone check pending)
- Spec + reviewer-owned tests per phase in docs/specs/gallery-android/ (P1–P6, W2); progress in PROGRESS.md. Qwen (cfrproxy/randy/qengine via opencode) built each piece as narrow one-file tasks in separate worktrees; reviewer fixes listed per task.
- Web, deployed: gallery bcc3a43; paste diagnostics, readable steer bubble, composer above terminal fe7598d; desktop-only panels (minimize/maximize/resize/dock right, explorer width, dock collapse, tab reorder) f4b934e.
- Android 0.1.43 (code 44): gallery, project explorer, open tabs, status bar, palette, workbench sheet/side pane, session-bound terminal, workspace cleanup. Unit 53/53, lint, debug + signed release builds.
- Emulator verification: fixture gateway (UI/error paths) and a staging gateway on an online-backup DB copy (:4095): pegfall vs agentivr shells separate, `sleep 900 &` survived 3 switches and hide/reopen, agent panes got no input, 6/6 switches connected; cleanup refusals shown verbatim. Staging stopped; its 3 relay-shell tabs closed; production unchanged.
- Open: paste failure on the user's phone (diagnostics deployed, awaiting screenshot); physical-device, tablet, landscape and font-scale checks; a successful archive and Files upload on a files-enabled host from Android.

### REQ-009 — Android: running tool panel hid the last message (2026-12-11)
- Request: while a tool runs, the bottom "working" panel showed a full tool card (command, "No tool result received yet", Stop current turn) that could not be collapsed and covered the last message.
- Fix (0.1.46, versionCode 47): the panel is now a single status line ("Running … · 0:35"). The running tool already appears inline in the conversation with its own running state and tap-to-open details, so the duplicate card is gone. The duplicate "Stop current turn" button is gone too (the composer's Stop remains). Live terminal output and the long-running hint are behind a tap on the status line.
- Verified: emulator against real pi-studio via a throwaway test gateway; `sleep 60` tool call showed the previous reply, the user message and the inline running card with the panel at one line. Unit tests, lint and release build pass; same signing certificate.

### REQ-010 — Android: watch agent teams, agents and swarms (2026-12-13)
Request: "can we make our app work better with agent teams, agents, and swarms? id like to be able to watch the teams work". Gateway + web side shipped from feat/agent-teams (releases bf90f2f → faf0ee4 → e1aa009).
- `TeamBoard.kt`: Board (team / workflow-phase / sub-agent groups; colour stripe, pulsing status dot honouring Remove animations, last tool call, model, age, watch eye), Watch (HorizontalPager of live tails, position dots, Open / stop watching), Messages (newest first, coloured names open the agent). Polls 2 s while any agent works, else 5 s.
- Sub-agent screen and Workbench Agents tab open the board; chat header shows "· M working" and an Agents link; conversation picker links to the board. `AgentConversation(compact = true)` for tails.
- Verified: TeamBoardTest 3/3 + full unit suite, lint 0 errors, signed release 0.1.47 (versionCode 48, cert fc94e5e9…). Emulator (debug build) against an isolated staging gateway (release e1aa009, DB copy with devices cleared, :4096 via cookie proxy :4200, fred host only): real 6-teammate probe team shown with correct names, colours, Ended status, last actions; Watch pager and 32-message feed correct. Staging, proxy and DB copy removed afterwards. Evidence: docs/evidence/agent-teams/android-*.png.

### REQ-012 — Android: Compact button (2026-12-13)
- "Compact" in the composer's native-settings row (beside tokens), shown only when the gateway's command catalog for the session includes `compact`; calls `POST /api/sessions/:id/compact-now` (gateway d0ab737) with a saved idempotent request (`compact:<server>:<session>`), shows "Compacting…" and the result notice. Accessibility label says whether it will stop the turn first.
- Verified: unit, lint 0 errors, signed 0.1.48 (versionCode 49, cert fc94e5e9…). Emulator (debug) via isolated staging (DB copy) on the throwaway Claude session: tapped Compact mid-turn at 19:08:58 → "Turn stopped. Compacting the context now." → `compact_boundary` written by 19:09:34. Staging/proxy/DB copy removed. Evidence docs/evidence/agent-teams/android-compact.png.

### REQ-014 — Android: terminal-only prompt card (2026-12-14)
- Pairs with gateway `GET /api/sessions/:id/terminal-prompt` (harnessrc-pistudio branch feat/terminal-prompt). When the selected session is `blocked`, `herdr-cli` and has no open interaction, `TerminalPromptCard` (TerminalPrompt.kt) sits above the composer: "Waiting on a prompt in the terminal", the read-only screen in a monospace block (vertical + horizontal scroll, pinned to the bottom, refreshed every 3 s while the app is started), the hint "Press Esc, then send your answer as a normal message." and an "Esc (cancel prompt)" button using the existing `/esc` command (draft preserved). A 404 or failure hides the card.
- Version 0.1.49 (versionCode 50).

## REQ-028 — First message optional, and delivered when given (2026-12-16)
- Request (Relay): "I sent my first message… when I started the session it did not send it, it just sat there. This should be optional… if I type the prompt there and I send it, it should go with it."
- Cause: every Codex-on-CFRproxy launch (3 of 3) ended `uncertain`. Herdr 0.9.5 never sets `interactive_ready` for Codex, and `harnessReady` only had a screen-check fallback for Claude. The ready loop timed out after about 20 s, before `turn/start`, so the thread existed but the message was never sent.
- Fix:
  - `start-harness.ts`: a Codex agent is ready when it is idle, has its native session, and shows the `›` prompt.
  - `launch.ts`: launch failures now name the step and the fixed check message, in the receipt and the journal (`launch <id> stopped at <step>: <check>`). Native error text is still never shown.
  - The first message is optional: the schema no longer requires it, and the form marks it "(optional)". DSH and Z.ai still require one, because they create the session with it.
- Verify (2026-12-16):
  - typecheck and eslint clean; `npm test` 281/281, including new tests for the Codex readiness fallback and launching without a first message.
  - Live (deployed cd1a552, then 38db51d), with the same Codex · CFRproxy · randy/q4-a3b-pool settings:
    - Before the fix, the launch stopped at "ready: Agent did not become ready".
    - After the fix, the launch reached `started`, the thread's first turn completed, and the agent replied "OK". Both test panes were closed.
  - Mock: the New session form shows "First message (optional)".
  - Deployed 38db51d: health 200; node_modules is a real directory; rollback target ccc98d1.

## REQ-029 — Agampo (Pi) as a Relay harness with the cfrproxy model selector (2026-12-16)
- Request (Relay): "get [agampo] setup the same way in relay as a harness, same style model selector as the other cfrproxy selectors, harness features need to match the others in both our web and android apps".
- Herdr: `herdr integration install pi` wrote `~/agampo-harness/agent/extensions/herdr-agent-state.ts` (via the `~/.pi/agent` symlink); status went from "not installed" to "current (v9)". Herdr can now report session id and readiness.
- Gateway (feat/agampo-harness): `pi` harness gets the JSONL transcript reader and terminal control like Claude/Codex/OMP. Pi files are `<ts>_<uuid>.jsonl` and use the OMP parser. New `transcripts.pi` root, default `~/.pi/agent/sessions`. Resume and restart use `--session <id>`, and instructions use `--append-system-prompt` (Pi's `-c` means continue). Web labels: `pi` shows as "Agampo", `omp` as "OMP".
- Live profile `agampo` (harness `pi`, provider "Agampo · CFRproxy", `args --provider cfrproxy`, `modelsEndpoint` cfrproxy `/v1/models`, default `randy/q4-a3b-pool`, custom model allowed). Agampo accepts catalog ids outside its 17 configured models ("Using custom model id").
- Android: there is no launch screen. Sessions, chat, terminal and capabilities come from the server, and `Protocol.kt` already labels `pi`.
- Verified: typecheck, lint, tests 283/283 (new: pi transcript resolve and read; pi launch args and `--session` resume).
- Live smoke (first try): pane ran but Relay never saw it ready. Cause: Herdr detects agents by process name, and the launcher exec'd `pi-studio`. Fix (agampo-harness `bin/agampo`): exec through a symlink named `pi` in `agent/tmp/bin/` (gitignored), so comm=`pi`. Second launch: status `started`, Herdr `agent: pi`, Relay session bound with read/stream/send/queue/attach, transcript events `user.message` → `assistant.message "agampo ok"` → `turn.completed`.
- Resume parity: Herdr's pi integration binds sessions by transcript *path* (`kind: path`). Launch now matches `<ts>_<id>.jsonl` against the resume id (`sameNativeSession`), and quick restart, web "Relaunch with settings" and Android `restartDraft` take the id from the filename. Android label `pi` changed to "Agampo".
- Not wired (same as OMP): live steer, model change on a running session, subagent view, provider swap.
- Verified: typecheck, lint, tests 284/284, Android `testDebugUnitTest` green.

## REQ-030 — Codex subagents show in the Agents tab (2026-12-16)
- Request: "look at the Learns session, how Codex is trying to use sub-agents… make those show up the same way that the Claude Code ones do in the Agents tab." The user chose option A.
- Cause: Learns never called native `spawn_agent`. It started Claude workers through acpx (`claude-acp-randy`), which Relay cannot see. Through cfrproxy, Codex's namespace tools reach the model as opaque `cfrns_<hash>` aliases, so the model could not recognise `spawn_agent` or the Relay tools ("unsupported call").
- Fix (config only, outside the repo): `~/.codex/AGENTS.md` gained a "Subagents: native spawn_agent only" rule. It says: use `spawn_agent`/`send_input`/`wait_agent`/`close_agent` (picked by description even when aliased); never acpx, `claude -p`, `codex exec` or shell loops; if the tools are missing, stop and say so.
- Verify (2026-12-16):
  - Probe 1 was told to use spawn_agent explicitly. Children Hypatia and Ampere were listed by `relay_subagents` (kind subagent, model, status), and the conversation was readable.
  - Probe 2 came after the rule, with a plain "fan out 2 subagents" prompt. Native children Harvey→ALPHA and Kant→BETA.
- Open: `wait_agent`/`close_agent` still return "unsupported call" through the cfrproxy aliasing; results arrive through completion notifications instead. Option B (a cfrproxy alias fix) would close that.

## REQ-031 — Model and thinking controls for Agampo (pi) and pi-studio sessions (2026-12-16)
- Request (Relay, with a screenshot): "It is saying the model does not expose thinking or model or any of that stuff." The popover read "This harness does not expose live model or thinking changes." The session was agampo-smoke-2 (harness `pi`, changeModel false).
- Agampo (`apps/gateway/src/pi-model.ts`, `PiModels`):
  - Catalog: the agent dir's scoped `settings.enabledModels`, with names and reasoning from `models.json`. Pi's `/model` only accepts an exact reference from that list; anything else opens its picker.
  - Current model and thinking level: the last `model_change` / `thinking_level_change` in the session JSONL. The transcript must resolve inside `transcripts.pi`.
  - Changes are typed into the idle CLI as `/model <provider>/<id>` and `/thinking <level>` (off, minimal, low, medium, high). Each is confirmed by Pi's "Model: …" / "Thinking level: …" status line.
  - Guards, same as Claude: busy agent, unsent text in the editor (the box between the last two `───` rules), and a model outside the list.
  - Wired in runtime for `pi` sessions on hosts with `localFiles`.
- pi-studio daemon sessions (`PiStudioAdapter`): `changeModel`. Catalog from `list_provider_models`, grouped by model provider with per-model `thinkingLevels`. Current model from `list_agents_request`; default from `resolve_default_model`. Changes go through `agent_set_model_request` and `agent_set_thinking_request`, confirmed by re-reading. The host syncs `session.model` from `agent_update` pushes.
- Verify: typecheck and eslint clean; `npm test` 289/289 (new: pi-model ×4, pi-studio models ×1).
- Deployed a05adad (2026-12-16): health 200; rollback target a19a462. The live DB shows changeModel on for the `pi` session 3f3248a0 and the pi-studio sessions fcbc9e15 and dec01ff0.
- Live: `relay_settings` returns a cfrproxy catalog (15 models, thinking levels off…high) for 3f3248a0, and anthropic plus cfrproxy groups for fcbc9e15. `relay_set_model` on 3f3248a0 changed thinking from medium to low; the session JSONL recorded `thinking_level_change` low at 05:59:21Z. A second call set it back to medium; the returned current was confirmed.

## REQ-032 — Quick restart of a large Codex session fails (2026-12-21)
- Request: "I'm trying to restart the DK2 session using the quick restart from the app and it just keeps failing." Launches 140f8947 and f639262d stopped at `thread: Error`.
- Cause: `CodexDaemon` gave every call 5 s. Replaying the restart steps on DK2 (01a22e6f, 28 MB history): read, archive and unarchive took milliseconds; `thread/resume` took 7.35 s.
- Fix: `thread/resume` gets 60 s; other calls keep 5 s. Timeouts are now a `CodexTimeout`, so the receipt names the call ("thread: Codex thread/resume timed out") instead of "Error".
- Verify: typecheck and eslint clean. First `npm test` run 289/290 (Zcode bridge test failed; it then passed 3/3 alone), rerun 290/290. New: codex-daemon-timeout.
- Deployed b9b633d (2026-12-21): health 200; rollback target a05adad. Live: the deployed `resumeCodexProvider` resumed DK2 in 6.0 s (failed at 5 s before). The full quick restart (pane + CLI) from the app is not yet confirmed. History backup: `~/.local/state/relay/backups/`.
- Correction (2026-12-21): the 5 s timeout was real but was not what failed. All three app attempts (140f8947, f639262d, 27a0c541 at 14:17 after b9b633d) stopped in under a second. Replaying the exact request gave: "Cannot change this thread's model provider from `local_models` to `openai` on resume."
  - Cause: Relay did not start DK2, so `/relaunch` fell back to the first Codex profile (native Codex). DK2 runs on CFRproxy. The fallback would also have replaced its model with the profile default.
  - Fix: `/relaunch` reads the thread's provider and uses the matching profile, keeping the session's model. `/api/launch` with resume refuses a wrong profile before touching anything and names the right one.
  - Test: codex-relaunch (route picks the profile and model; wrong profile refused, only `thread/read` called).
  - Not changed: "Switch provider" on a Codex session uses the same `thread/resume` with a new provider, so Codex likely refuses it too.
- Deployed 03033f3 (2026-12-21): health 200, `npm test` 291/291; rollback target b9b633d. The full quick restart from the app is still to be confirmed by the user.

## REQ-033 — Per-harness controls map; live Claude Code permissions (2026-12-21)
- Request (Relay 331e403f, screenshot of the Permissions popover on a Claude Code session: "native connection does not expose permission changes yet"): each harness should have its capabilities mapped out by hand, so permissions, model and thinking can be changed on the fly and the app loads the right settings for the model in use.
- Design:
  - `packages/protocol/src/harness-controls.ts`: `HARNESS_CONTROLS`, one hand-written entry per launchable harness (claude, codex, pi, dsh, zcode, omp, opencode, hermes) for model, thinking, permissions and mode: `live`, `restart` or `none`, plus how it works. `GET /api/harness-controls` returns it; the permissions, mode and models routes use it for their "unavailable" reason instead of a generic one.
  - `apps/gateway/src/claude-permissions.ts`: Claude Code permission mode, live. Reads the mode from Claude's footer (`⏵⏵ … on` / `⏸ … on`; a status line's `▶▶` text is ignored) and presses Shift+Tab until the chosen mode shows. Cycle observed live on 2.1.345: bypass → auto → manual → accept edits → plan. A mode not in the session's cycle stops after one round, back on the starting mode, with the modes it does offer. Mid-turn, a change is refused when the path passes a looser mode than both ends (plan → manual passes bypass and auto); tightening mid-turn is allowed.
  - Web and Android already render `/permissions` generically, so no client change.
- Verify: typecheck and eslint clean; new `claude-permissions.test.ts` 5/5; `npm test` 296/296.
- Deployed abc93ce 2026-12-21: health 200; live permission read on a Claude Code probe returned the current mode and 5 options. A live permission change was not run (needs the user's go-ahead). Rollback: release 03033f3.

## REQ-034 — Files tab: downloads fail, no sorting (2026-12-21)
- Request (Relay c0445993, screenshot of the Android Files tab): nothing downloads from the file manager, and there are no sort options.
- Causes found:
  - The gateway refused files over 20 MiB (the folder's mp4 is 43 MB) and the app replaced the reason with "Could not download this file".
  - Errors from the download icon went to the app-wide notice behind the Files sheet, so they were not visible.
  - A save picker that never reported back left a stored "choosing" state that refused every later download.
  - Android cut every transfer off after 135 s in total; the web after 35 s.
  - Which of these hit the PNGs in the screenshot is not confirmed: the gateway does not log requests.
- Fix: `workbench-file` streams from the open descriptor (ranges, up to 4 GiB; uploads keep the 20 MiB limit). The listing returns size and mtime. Android shows the gateway's reason inside the Files tab, recovers from a stuck save, has no total time limit on saves, streams large files straight to a save, and sorts by name, newest, oldest, largest or type with size and date on each row. Web download limit is 30 min and shows the gateway's reason.
- Not done: sorting in the web Files view.
- Verify: typecheck clean; `npm test` 297/297; Android unit tests pass, including `WorkbenchSortTest`.
- Deployed 01cece7 2026-12-21: health 200, node_modules a real directory. Live: all 7 files in the reported folder (6 PNGs, 43,489,960-byte mp4) downloaded through the production gateway with matching SHA-256. Android 0.1.55 (code 56) published. Not tested on a phone. Rollback: release abc93ce.

## REQ-035 — DK2 restart fails with no reason (2026-12-22)
- Request (Relay): restarting DK2 fails without a reason; find out why and stop it recurring.
- Finding: the 00:06 EST attempt used the provider/model restart dialog (not Quick restart, fixed in REQ-032) with profile `codex-native`. DK2's thread belongs to provider `local_models`. It stopped at phase `resume`, after DK2's pane had been closed. The provider mismatch is inferred from the profile and the REQ-032 replay; the old receipt did not store the error. The 00:11 Quick restart succeeded.
- Fix:
  - The dialog offers only Codex profiles on the conversation's own provider, with the current profile and model preselected.
  - A mismatched provider is refused with 409 before anything closes.
  - A failure reports its phase and masked reason in the dialog, service log and audit, and says when Quick restart will reopen the conversation. The empty replacement pane is closed.
  - An unconfirmed restart no longer locks the session once the conversation is open and connected in one other pane (`superseded`).
  - Web and Android have "Choose settings again" after a failed restart.
- Verify: typecheck and eslint clean; `npm test` 299/299 (two new tests in `provider-swap.test.ts`); Android unit tests pass.
- Deployed 3d5a06a 2026-12-22: health 200, node_modules a real directory. Live, read-only: DK2's restart options list only `codex-cfrproxy` with its current model; the failed receipt 47b4f23f reads `superseded`; DK2 connected and idle. Android 0.1.56 (code 57) published. The empty pane left by the failed restart was closed. DK2 was not restarted again and the app was not tested on a phone. DK2's queue is still paused from the failed restart. Rollback: release 01cece7.

## REQ-036 — Handoff to another harness stops at Claude's folder trust prompt (2026-12-22)
- Request (Relay, screenshot): changing harness still cannot start automatically; it stops at "Is this a project you created or one you trust?" for ~/dk2.
- Finding: launch 6f06f9c6 (dk2 handoff, `claude-native`) timed out at `ready`. Claude asks this for each git repo even when the home folder is trusted. The menu starts on "No, exit"; Relay sent Down and Enter together, once. The screenshot shows the cursor on "Yes", so Down arrived and Enter did not, and Relay never retried. Why Claude dropped it is not known; the same prompt was accepted in a probe repo with the old code.
- Fix: `startup-menu.ts` sends one key per verified screen, waits for the menu to change, and repeats a lost key. Enter is only sent with the cursor on the wanted option. Used for the folder trust prompt and the account-copy prompt, in launches and provider restarts.
- Verify: typecheck and eslint clean; `npm test` 300/300, including lost-Enter and lost-Down cases.
- Deployed 5c00c0b 2026-12-22: health 200. Live: three `claude-native` launches in new git repos passed the trust prompt and answered their first message. The lost-key case itself is covered by tests only; it did not occur live. The dk2 handoff session (w10:pD5) is open but never received its handoff message. Rollback: release 3d5a06a.

## REQ-037 — Agent terminal cannot be used; hidden prompt lines; prompt lingers after Allow once (2026-12-22)
- Request (Relay): make the Agent pane interactive including Ctrl keys, distinguish it from Shell, let a cut-off prompt be read in full before approval, and check for stale prompt state. Preserve approval behaviour; do not deploy without asking.
- Findings:
  - The Agent pane only observed the terminal; it had no input path.
  - Lingering prompt: approval accepted 00:36:50.743Z, tool events from 00:36:59, next approval 00:37:57.791Z. The prompt shown between them was left over. Herdr's status at that moment was not recorded, so the cause is inferred.
- Fix:
  - `agent-input.ts`, `workbench-terminal.ts`: the agent pane opens in control mode. A second viewer watches and can take control. While an approval or terminal prompt is open, typed text (including letter and digit shortcuts) is refused with a reason, and Enter is held for 2 s after refused typing. Arrows, Enter, Esc, Ctrl keys and `q` pass, so a person can still answer the highlighted choice in the terminal. For a prompt Relay cannot identify, "type anyway" lifts the hold for that prompt only.
  - Web `AgentPane.tsx`, Android `TerminalPanel.kt`: tinted Agent terminal separate from "Your shell", with a key row (View all, Ctrl, Esc, Tab, arrows, PgUp/PgDn, Enter, Ctrl+C).
  - Prompt card: Expand, a note when lines are hidden, View all (Ctrl+A), Open terminal. Permission card (`ApprovalContext.tsx`): whole request, working directory, "Show the full request (N lines)".
  - `runtime.ts`: a block that began before the answer is hidden once the agent progresses (or within 5 s), for at most 120 s.

## REQ-038 — Workbench panes: Files, Queue, Plan, tabs, Assistant (2026-12-22)
- Request (Relay follow-up): Files sorting, filter, breadcrumbs and compact rows; test the queue end to end and split pending from history; explain the empty Plan; responsive tabs; evaluate the Relay Assistant without removing it.
- Queue finding: an unconfirmed or running task from a replaced agent process blocked the queue for good (about 43 production sessions had such tasks). Only the current process's work blocks it now. An unconfirmed task from the current process still does, and can be dismissed or queued again.
- Assistant evidence (production, read-only): 1 conversation and 8 messages in total; 9 notices, the last 2026-12-15. It opens from both the session header and a Workbench tab. Suggestion: keep it in the command palette only. Nothing removed.

## REQ-039 — New session, Settings, Needs attention, cleanup and Archived friction (2026-12-22)
- Request (Relay follow-ups): explain a disabled Start, consistent names, show the host-default permission, folder search and paging, haptics alignment, Settings navigation, device context, named attention cards, cleanup sort/search and wording, distinguishable archived duplicates and explained counts.
- Fix: all of the above on web; migration 016 adds device last-seen. Default permission is read from the host's own config and only displayed.
- Found in review: the haptics checkbox sat above its label because every `label` is a column by default; the Files styles targeted a class that no longer exists.
- Also found: below 850 px, and in overlay mode at any width, the web Workbench panel was squeezed to 1 px (absolute child placed in a grid column that does not exist there). Fixed for both.
- Verify (REQ-037 to 039): typecheck and lint clean; 314/314 unit; 88 browser tests pass, 7 fail and also fail on unmodified 62331f7; Android unit tests pass. Not tried on a phone or against a real agent's cut-off prompt.

## REQ-040 — New session stuck with no way to answer in Relay (2026-12-22)
- Request (Relay): a session started seconds earlier was stuck, with nowhere in the app to answer it.
- Cause: Claude's folder-trust question in a pane 2 rows high. Claude drew only "No, exit", so the REQ-036 check, which needs both options on screen, never matched and the launch gave up after 20 s. The app showed nothing because an agent without a native session is "observed", which hid the prompt card and failed the terminal's owner check.
- Immediate: opened the pane at 40 rows, confirmed the cursor was on "Yes, I trust this folder", accepted, and sent the original first message.
- Fix: `readable-pane.ts` holds a short pane at 100x40 while Claude starts or restarts, then releases it. Unbound sessions now show the prompt card and allow the terminal (gateway, web, Android). A very short pane's card includes the lines above the key hint.
- Verify: a throwaway launch in a new repo got stuck on the live server; on that session the check failed at 2 rows, then accepted at 40, Claude started, and the pane returned to 2 rows. Unit tests added.
- Deployed 2026-12-22 21:37 (REQ-037 to 040): release 3044696, health 200, rollback 5c00c0b. Android 0.1.57 (58) published, sha256 04ed22f2…. Live check: a Claude launch in a new git repo with a 2-row pane passed the trust question and became idle without help.
