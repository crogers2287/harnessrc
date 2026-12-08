# Relay Workbench — installation-agent handoff

> **P0 visual correction:** Read [the owner-approved hard steer](../steer.md) before implementing or deploying. The original [interactive prototype](design-reference/relay-workbench.html) and [stylesheet](design-reference/relay-workbench-reference.css) are now committed as the exact visual source. Prior partial shell styling is rejected; port the reference DOM and styling into the real React application, preserve working native functions, and require screenshot parity before deployment.

## Mission

Integrate and deploy the approved Cursor-inspired Relay Workbench into the EXISTING Relay/Herdr installation. This is an implementation branch, not a clean-room replacement. Continue from the committed code, resolve the verification failures, and deliver actual working software. Preserve all existing sessions, host mappings, permissions, queued messages, approvals, tokens, and native workers. Do not report success until the real installation passes the gates below.

Repository: https://github.com/crogers2287/harnessrc
Branch: feat/relay-workbench
Draft PR: https://github.com/crogers2287/harnessrc/pull/3
Base at branch creation: setup/cloud-environment, 4a88a19bd867aa3dc3201dd54c08c051d5e0f6be.
Read docs/WORKBENCH.md (approved design contract), docs/DEPLOYMENT.md (existing install and immutable release mechanism), AGENTS.md if present, package.json and the actual config schema before modifying or deploying.

## Implemented source

- Conversation-first UI, persistent conversation tabs, collapsible workspace tree, compact square controls, command palette (Ctrl/Cmd+K).
- Optional right workbench: Preview, Artifacts, Files, Plan, Queue, Agents; dock/overlay, drag resizing, independent helper. Existing event/queue/agent components remain authoritative.
- Bottom xterm.js terminal overlay, resizable, Ctrl+backtick, automatically bound to selected session. Herdr human-shell provisioning, authenticated stream, lease and reconnect, persisted shell identity in migration 015.
- Published single-file HTML sandbox, image/text/PDF previews and downloads, approved HTTPS live preview origins and detached preview windows.
- Admin-only CWD-rooted file explorer, no-symlink traversal, bounded downloads, exclusive new-file uploads, opt-in shared filesystem hosts.
- Explicit reversible stale-session review and archive with server revalidation, local open/draft protection and native-work protections. No automatic archive or process termination.

Key files: apps/gateway/src/workbench-terminal.ts, workbench-files.ts, server.ts; apps/web/src/WorkbenchTerminal.tsx, WorkbenchInspector.tsx, WorkbenchFiles.tsx, WorkspaceCleanup.tsx, WorkspacePalette.tsx, NativeMedia.tsx, App.tsx; packages/protocol/src/terminal-context.ts; packages/client-sdk/src/index.ts; migrations/015-workbench-shells.sql; packages/testing/src/workbench.test.ts and terminal-context.test.ts.

## Verification status at handoff

GitHub Actions run 47967629726 (implementation revision 75ed230dbc56892994aa1fa8a1d4c075c07fc432): npm ci, design-skill check, TypeScript and ESLint passed; 236 of 237 tests passed, including Workbench tests. The Zcode native bridge integration timed out waiting for bridge/info at packages/testing/src/zcode.test.ts:151. Two consecutive revisions reproduced the timeout. This is not proven to be a pre-existing failure; investigate against the base revision, capture the child process stderr/exit and actual environment, and fix the cause. Do not skip the test or weaken checks. Production build and Playwright were not reached because npm run check failed. Android SDK setup also failed before compilation; this branch does not redesign native Android. See https://github.com/crogers2287/harnessrc/actions/runs/47967629726. Local network restrictions prevented a full clone/build in the authoring environment. Live deployment has NOT been attempted.

## 1. Discover the installation and prepare an isolated build

Inspect git remotes and status, systemctl --user cat relay.service, systemctl --user show relay.service -p WorkingDirectory -p ExecStart, the actual RC_CONFIG/config location (do not print secrets), current release symlink, Node and npm versions, current Herdr version and socket for each host, gateway port/ingress and Tailnet ACL. Identify exact existing host IDs and native session IDs. Do not assume Fred or Randy paths from fixtures. Ensure Node >=22.20 per package engines. Preserve dirty local checkout and any uncommitted changes.

In the real repository checkout:
```sh
git status --short
git fetch origin feat/relay-workbench
git log -1 --oneline origin/feat/relay-workbench
git worktree add --detach "$HOME/relay-workbench-staging" origin/feat/relay-workbench
cd "$HOME/relay-workbench-staging"
npm ci
python3 scripts/verify-design-skills.py
npm run check
npx playwright install chromium
npm run test:e2e
```
Use a different staging directory if it already exists; don't remove an existing worktree. For code fixes create a local branch tracking feat/relay-workbench or commit on a dedicated integration branch and push to PR with normal non-force operations. Use a separate mock data directory and port for staging; never run two gateways writing the production database. Run existing smoke/diagnose scripts with the real config only when appropriate. Use the installed Herdr schema and CLI help as authority, not a guessed command protocol.

## 2. Critical terminal contract

The terminal is a HUMAN shell, not the selected agent's own pane. A terminal belongs to the exact tuple (Relay session ID, host ID, canonical native CWD, session generation). Resolve host and CWD server-side from selected bound session; never trust a client arbitrary path or silently fall back to the gateway host. Create a dedicated Herdr tab with explicit cwd and unique relay-shell label, focus false; persist exact pane/terminal identity. Never issue agent.prompt, send keys to an agent-owned terminal, or use a heuristic title/CWD match for shell ownership.

Inspect actual Herdr version (target >=0.9.5), installed socket schema and herdr terminal session control --help; verify the available controller stream framing, terminal ID and attach lifecycle. Verify HERDR_SOCKET_PATH is correct for each host and executable reachable from systemd. For remote-only DSH/Zcode hosts implement an authorized native transport or explicitly report unavailable; do not pretend a local shell is remote.

The visible overlay follows every active conversation change immediately. A -> B releases A's controller without terminating A's PTY and binds B; B -> A reconnects to A, keeping its working directory, processes and terminal state. If user intentionally cd's within a shell, do not auto-cd on reconnect. If the *agent session* CWD or generation changes, use a new context; reject stale frames/input. If the overlay is closed, release controller only. Reopening must not spawn duplicate shells. If native create outcome is uncertain, do not retry automatically; reconcile exact label/pane/terminal or require explicit recovery. Add verified explicit terminate/new/recovery controls if needed: terminate only the selected human shell, never an agent; no blind delete of mappings. A single controller per shell prevents input races; handle lease contention visibly, never seize another controller. Keep browser xterm OSC clipboard protections, bounded frames and no reconnect input replay.

LIVE acceptance using two actual sessions (e.g., Pegfall and GoDex):
- On A open terminal, run pwd and hostname. Compare against actual selected agent metadata. Start harmless running command (e.g. sleep 60).
- Switch to B with overlay open. Verify hostname/pwd and input belongs only to B. Switch back; A still running; hide/reopen; A remains intact. Verify separate human pane IDs and agent pane input untouched.
- Repeat same CWD on different hosts, two sessions on same host/CWD, native CWD update, generation replacement, offline/missing CWD, fast switching, two devices and revoked access.
- Capture actual browser screenshots and sanitized logs. Do not enable shell access for a host until this passes.

## 3. Configure features safely

Merge optional keys into existing config, using discovered real IDs, not sample IDs: workbenchTerminalHosts (array of host IDs), workbenchFileHosts (array of host IDs), workbenchPreviewOrigins (array of exact approved HTTPS origins without path/trailing slash). All default disabled. Terminal access grants full OS-shell capabilities: verify admin authorization, existing public pairing and private tailnet policies; restrict to trusted operator devices and private ingress if public admin access is not intended. Never widen Tailscale ACLs or expose Herdr socket publicly. The deployment currently treats verified tailnet peers as admin; audit who can reach the private listener before opting in. File hosts additionally require existing hosts[].localFiles and verified shared Linux filesystem; do not enable for mismapped paths. Keep traversal protections, file-size bounds, exclusive create; no arbitrary write/delete endpoints.

Live previews require explicitly registered HTTPS origin and sandbox; do not add an arbitrary URL-fetch/SSRF proxy. Configure separate approved origins with no Relay cookies and valid frame policy. Test denied origins, popup noopener, sandbox/CSP, no parent/auth/network/privileged API access. Only published artifacts for the selected session can be rendered as interactive single-file HTML. PDF native browser display has a download fallback; implement PDF.js and bounded Office conversion if needed. Remote file transport, multi-terminal tabs per context, full detached inspector, persistent per-project panel mode and cross-device workspace/draft synchronization remain extensions. Current CSS uses existing OpenUI + custom flat tokens, not a completed Blueprint library migration; keep approved design and avoid overlapping component systems. Finish requested supported behavior and disclose any remaining unsupported capability; no fake UI.

## 4. Regression and visual gates

- Check desktop 1440/1024 and mobile 768/430/390/320, 200% zoom, keyboard navigation, both themes, reduced motion, long messages/tables, streaming and composer resize.
- Main conversation stays central; panel dock resizes, overlay does not; detached views safe; sidebar collapses; tabs preserve drafts/attachments/scroll/receipts and close without deleting history; terminal never overlaps inaccessible controls.
- Verify file tree scope on actual CWD, reject traversal and symlinks, bounded transfers, no overwrite. Test artifact image/text/PDF/HTML, wrong-session/unauthenticated access, preview origin rejection, sandbox. Documents not supported must offer download.
- Preserve native approvals exact IDs, queue delivery/idempotency/order, helper and subagents. Review stale sessions >=30 days; recheck before archive, protect working/blocked/unknown/live/pinned/open/unsent/queued/pending/uncertain/shell-bound sessions. Never kill or delete; restore from history. Auto-archive disabled; cross-device draft protection not yet guaranteed, so do not enable automation.
- Run full npm run check, build and Playwright; resolve the Zcode test, compare actual screenshots against approved Workbench reference, and complete live terminal tests. Do not replace runtime code with mock data or mark failed gates as passed.

## 5. Deploy without interrupting agents

Use existing docs/DEPLOYMENT.md immutable release mechanism. Fred's documented service runs from ~/.local/share/relay/current -> releases/<commit>; verify actual installation. A pull into ~/harnessrc alone does NOT update that service. Stage exact tested commit and build assets/dependencies in a new immutable release directory, ensure workspace links resolve within release, retain old release and record current symlink. Back up config, database consistently with supported SQLite online backup or stop gateway only and preserve database/WAL, and preserve bridge state, permissions and secrets. Apply additive config changes only. Use the existing deploy procedure to atomically switch current, restart only relay.service, verify health, authenticated UI, live events, approvals, queued receipts, and real terminal switching. Do not restart Herdr, agent processes or inference servers. No parallel gateway against production database. If unhealthy, stop gateway and atomically restore previous release/config; avoid restoring stale DB over new live state without explicit reconciliation. Re-run diagnostics and browser checks. Do not merge the draft PR until verification gates pass.

## 6. Required completion report

Commit actual fixes to the integration branch/PR. Provide tested SHA, installed release path, previous release/rollback reference, config keys enabled and real host IDs, gateway/Herdr versions, CI + Playwright results, actual screenshots of chat/preview/terminal/cleanup and the A->B->A host/CWD/process-preservation evidence. List any unsupported features and failing checks honestly. Do not disclose secrets. No claim of production readiness before proof.
