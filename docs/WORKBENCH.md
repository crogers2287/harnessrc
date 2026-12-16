# Relay Workbench — approved implementation contract

Status: initial React integration committed; production rollout requires passing the existing checks and the new functional acceptance matrix. This is not a new gateway or an alternative demo UI.

## Visual and interaction target

Cursor-inspired, conversation-first. Rectangular 0–3 px controls; neutral charcoal surfaces, restrained blue accent, no decorative cards/pills or large chat bubbles. Preserve system/light/dark/AMOLED and accessibility settings. Desktop touch-independent controls can be compact; mobile retains 48px hit targets.

Persistent conversation tabs and collapsible project/session tree on the left; transcript fills the middle. Tabs are presentation state, not process lifecycle. Close tab never stops a session or discards its draft. Preserve current message receipts, native interactions, attachments, voice, commands, OpenUI, scroll positions and goal semantics. All actual network requests continue through client-sdk. Prefer Blueprint primitives after pinning compatible React 19 versions and regenerating the lockfile; do not layer another full component system on top of OpenUI rich-response rendering.

## Non-negotiable terminal context (user decision)

Opening the bottom terminal while on a Pegfall conversation starts or reconnects to a HUMAN shell on that session's host, in the exact native CWD. Switching to GoDex immediately switches the displayed terminal to the GoDex context, including when the panel is already open. Returning to Pegfall reconnects to the original shell; no restart, no lost history, no interrupted build.

Use terminalContext and terminalContextKey in packages/protocol/src/terminal-context.ts. Identity includes session ID, host ID, exact CWD and native generation. Never key by label, repo basename, global selected shell, path alone, or browser-provided host/path. Do not normalize a remote path using local filesystem rules. Distinct sessions in the same CWD get separate shells by default. Switching tabs changes the bound stream before any keyboard input can be accepted; stale callbacks/frames from the prior tab are discarded. If the agent changes CWD or is replaced, close/release the client attachment to the old context, retain the old process for inspection, and resolve a new context; never silently send a command to the previous shell.

### Gateway implementation

1. Inspect the installed Herdr protocol with `herdr api schema --json` and actual CLI version on each configured host. Existing launch.ts already proves tab.create with workspace_id, cwd, label, focus:false and returns root_pane IDs. Do not assume current online docs match deployed version.
2. Introduce an explicit host opt-in for remote shell control. Administrator only, not ordinary read/control session grants (a shell has host-user privileges beyond the agent). Derive the target from the authorized session in store, verify host and current native generation with runtime.assertBinding when supported. No arbitrary cwd/host in client payload, no fallback to gateway shell, no arbitrary socket paths, no writes into agent-owned panes.
3. Provision a dedicated human-owned Herdr tab/PTY with the session's authoritative CWD, not the agent's terminalId. Persist shell mapping in a new storage migration with unique context key, stable pane/terminal identifiers, launch request ID, owner device, status, timestamps. Record pending before native create; serialize concurrent launch for a key. If creation confirmation is lost, mark uncertain and reconcile by authoritative native identity; no blind second create. Verify pane identity on reconnect and reject replacement. Never run a shell command solely because a tab was selected.
4. Use the deployed version's documented writable terminal stream. Herdr 0.8 CLI docs describe `herdr terminal session control <target> --cols N --rows N`, with terminal.frame output and terminal.input/resize/release messages. Verify the actual wire schema; no forced takeover. Where supported, bind the configured Herdr socket with HERDR_SOCKET_PATH, spawn without a shell, and attach only the dedicated human terminal. If unsupported, report unavailable, do not fake a terminal via agent.send or polling a chat transcript.
5. Integrate authenticated WebSocket stream through existing gateway auth and tailnet transport, strict origin checking, per-device revocation, bounded frames/backpressure, single controller lease, terminal ID and generation checks. Releasing a viewer does not kill its PTY. No terminal output or typed commands in analytics, model prompts, generic logs or session event feeds. Audit start/attach/release/explicit terminate metadata. Explicit termination must target verified human shell only; no auto-kill from archive or tab close.
6. Install pinned xterm.js and fit addon after verifying package compatibility and updating lockfile. Render raw ANSI through emulator (not HTML). Disable unsafe link handling and unsolicited clipboard operations. Fit on resize; keep terminal emulator/history scoped per context, detach when hidden; reconnect on explicit view with no input replay. Support Ctrl+backtick and bottom overlay, resize handle, terminal tabs per selected conversation, close/hide separately from terminate. Show host and launch CWD persistently; actual shell pwd may differ if the user deliberately cd's, so report it separately only if authoritative. No automatic cd into a running shell on tab switch.
7. Unsupported DSH/Zcode/remote hosts require a verified separate host PTY transport or a proven mapping to Herdr; don't silently use a host with similar name. Expose unavailable reason.

References: https://herdr.ink/docs/socket-api and https://github.com/herdrdev/herdr/blob/master/docs/versions/0.8.0/website/src/content/docs/cli-reference.mdx . Installed schema and smoke tests supersede web examples.

## Right-side workbench

Current initial integration moves existing authorized image and text previews into dock/overlay with three sizes. Expand to drag resizing, persistent per-project mode, optional detached window using an authenticated, isolated viewer. The desktop workbench is closed by default. Mobile shows a full-screen or drawer preview. Add artifact index, native image/PDF/document viewer, HTML preview, file explorer, plan/queue, subagents and independent helper. Reuse existing native event/media APIs and existing queue/subagent/helper components; do not invent parallel state or generic unrestricted file reads. Preview apps and generated HTML only on a separate origin with no Relay cookies, isolated sandbox, strict origin allowlist, restricted network/IPC and no access to session control. PDFs via PDF.js; documents via bounded conversion. Live dev server preview needs explicit registered host/port and authenticated proxy; no open SSRF proxy. Opening an artifact never sends a message or executes host commands. If content is unsupported, show download.

## Cleanup

14 days stale, 30 days review-eligible by default. Use true activity and last-opened timestamps, not snapshot timestamps. Protect working, blocked, unknown/unavailable, pinned, pending questions, queued tasks, uncertain receipts, open tabs, unsent drafts and any human shell with active work. Review-only first; bulk archive must revalidate each session on server immediately before archiving and return per-session reasons. No process termination, history deletion, filesystem deletion or automatic destructive actions. Existing preferences API supports explicit reversible archive; add a conditional batch archive endpoint for race-safe cleanup. Provide restore from history. Automatic archive remains opt-in after real testing.

## Acceptance gates

- Pegfall on Fred and GoDex on Randy (fixture paths are not assumed live paths): open both, verify actual pwd/hostname, run an innocuous long-running command in A, switch B, verify B receives input only, switch A and confirm running command/history; same CWD on two hosts; two sessions on same host/path; CWD changes; session replacement; offline host; missing CWD; rapid switching while frames arrive; stale input rejected. Verify no agent-owned pane receives terminal input. Multiple devices and revoke/expire authorization; no unauthenticated shell creation.
- Keyboard toggle, drag height, panel hide preserves shell, explicit terminate affects only chosen human terminal, reconnect never replays input, uncertain create recovery.
- Tabs preserve session-specific draft, attachment previews, scroll position, delivery receipts. Close last tab returns to session picker without deleting history. Browser Back and mobile drawers remain functional.
- Real preview bytes and zoom/download; dock does not overlay chat; overlay does not resize chat; detached window no opener privileges; isolated HTML cannot access Relay auth, parent DOM or privileged endpoints; unregistered port blocked; responsive preview and keyboard navigation.
- 320/375/430/768/1024/1440 widths, 200% zoom, software keyboard viewport resize/pan, long messages and tables, streaming while typing, reduced motion, both themes. Real mobile device validation separate.
- Preserve native approval exact IDs and permission semantics, idempotency, queue edit/order, and helper/subagent features. Test archived session protection under concurrent status changes.
- Run npm ci, npm run check, npm run test:e2e, and live smoke tests with authorized test sessions before merging. Save actual browser screenshots; compare against approved Workbench design. No fake controls or claims of passed tests without evidence.

## Android

Android 0.1.43 implements the same contract natively (see [ANDROID.md](ANDROID.md)): terminal context
key port with unit vectors, one socket per context, no automatic provisioning retries, input only after
`ready`, 8192-byte input chunks, resize clamped to 2-300 x 2-120. The WebView terminal loads only
bundled assets through `WebViewAssetLoader` and exposes only `input`/`resize` to the page.

## Current branch status

The Workbench source implementation is committed, including the session-bound Herdr/xterm terminal, right inspector, artifact viewer, file explorer, command palette and reversible cleanup. See [WORKBENCH_HANDOFF.md](WORKBENCH_HANDOFF.md) for exact implemented behavior, remaining limitations, verification failures and live installation instructions. The approved design and acceptance gates above remain authoritative. Do not deploy or merge until the handoff verification gates pass.
