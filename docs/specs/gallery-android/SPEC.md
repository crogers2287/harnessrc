# Image gallery + Android Workbench — build spec

Owner of validation: Claude (reviewer). Builder: Qwen4 (randy/qengine, 1M context) via opencode.
Branch: `feat/gallery-android` (worktree `/home/crogers2287/harnessrc-qwen`). Base: `183db8b`.

## What the user asked for (verbatim intent)

1. "Fix the image display and turn it into more of a gallery. I want to be able to slide through
   prior images it's generated rather than having to click out on each one. And I should be able
   to touch and pinch to zoom rather than have to use a scroll bar."
2. "Use the original relay app that we created for Android and build it into what we have here
   along with the image fixes and everything else. Match what we did in the web app, but it needs
   to look and function like what we just built in the apk."

Interpretation used for this spec:
- (1) applies to **both** clients: the web app (`apps/web`) and the native Android app (`apps/android`).
- (2) means: bring the **Workbench features** that now exist in the web app (project explorer,
  open-session tabs, status bar, right workbench with Artifacts / Files / Plan / Queue / Agents /
  Preview, session-following terminal, command palette, workspace cleanup) into the **native
  Android app**, keeping the Android app's own Material 3 look, navigation and gestures. Android is
  not re-skinned to the web's VS-Code look and is not turned into a WebView app.

## Hard rules (violating any of these fails the phase)

- Read and obey `AGENTS.md` (repo root) and `apps/android/AGENTS.md`. Read `docs/CLIENT_PARITY.md`.
- Never weaken, skip, delete or `.only`/`.skip` an existing test. Never edit the reviewer-owned
  acceptance tests listed per phase (they are the validators). If you believe one is wrong, stop
  and write the reason in `docs/specs/gallery-android/QUESTIONS.md`.
- No new network endpoints in the gateway unless the phase says so. The gateway, Herdr and the
  database are authoritative; clients never trust client-supplied host/path for terminals or files.
- Android: Kotlin + Jetpack Compose only. The single permitted WebView is the terminal renderer in
  Phase 5, loading only bundled assets via `WebViewAssetLoader` (no remote URLs, no file access,
  JavaScript bridge limited to terminal bytes/resize).
- No new third-party dependencies except: web — none; Android — `androidx.compose.foundation`
  pager (already in the BOM) and `androidx.webkit:webkit` (Phase 5 only).
- Keep 48dp touch targets on Android, 44px hit areas on touch web, dark + light themes, system font
  scaling, Android insets and IME handling.
- Do not run `git push`, `systemctl`, deploy scripts, `adb` against a physical device, or anything
  touching `~/.local/share/relay`, `~/.config/relay` or `~/.local/state/relay`. Do not start or
  stop Herdr. Do not read or print secrets.
- Commit at the end of each phase with a message `Pn: <summary>` (stage explicit files only).
  Do not amend or rewrite earlier commits.
- Keep changes surgical. Match existing code style. No speculative abstractions.

## Phases

| Phase | Scope | Spec |
|---|---|---|
| P1 | Web gallery viewer: swipe between all conversation images, pinch/double-tap zoom, pan, no scrollbars | `P1-web-gallery.md` |
| P2 | Android gallery viewer: HorizontalPager over all conversation images, pinch/double-tap zoom, pan | `P2-android-gallery.md` |
| P3 | Android workspace shell: project explorer, open-session tabs, status bar, command palette | `P3-android-shell.md` |
| P4 | Android workbench sheet: Artifacts, Files, Plan, Queue, Agents, Preview | `P4-android-workbench.md` |
| P5 | Android session-following terminal | `P5-android-terminal.md` |
| P6 | Android workspace cleanup, version bump, docs, parity notes | `P6-android-finish.md` |

Work strictly one phase at a time. Do not start the next phase until the reviewer says
`APPROVED Pn`.

## Validation protocol

After each phase the builder runs `scripts/validate-phase.sh Pn` and pastes its summary into
`docs/specs/gallery-android/PROGRESS.md` (append; one section per attempt). The reviewer then
independently re-runs the validator, reads the diff, runs the app (browser screenshots for web,
Android emulator screenshots for native), and replies with either `APPROVED Pn` or a numbered list
of required fixes. Fix exactly those items, re-run the validator, and report again.

The validator is the floor, not the ceiling: a phase with a green validator can still be rejected
for visual or behavioural problems found in review.
