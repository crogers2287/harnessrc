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
