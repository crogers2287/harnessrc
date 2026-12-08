# P6 — Workspace cleanup, version, docs

1. **Workspace cleanup** (admin devices only, same gateway route as web `WorkspaceCleanup.tsx`,
   `POST /api/workbench/archive`): a "Clean up workspace" entry in the palette and the drawer overflow
   menu opens a dialog listing ended sessions eligible for archiving with checkboxes (all unchecked
   by default), a summary of what will be archived, and an explicit "Archive N sessions" confirm.
   Show the server's per-session results; never archive open/shell-bound sessions (the server
   refuses; surface its reason).
2. Bump `versionCode` +1 and `versionName` to `0.1.43` in `apps/android/app/build.gradle.kts`.
3. Update `docs/ANDROID.md` (new features + what was verified on emulator vs. still needs a physical
   device), `docs/CLIENT_PARITY.md` (a dated section: gallery on both clients; Android Workbench
   explorer/tabs/status/palette/workbench sheet/terminal/cleanup, with explicit platform
   differences: bottom sheet vs dock, Custom Tab preview vs iframe, WebView-hosted xterm renderer),
   and `docs/WORKBENCH.md` (Android section).
4. No functional changes beyond the above.

## Acceptance

- `scripts/validate-phase.sh P6` passes.
- Reviewer: full regression pass on the emulator of P2–P5 features plus existing core flows (send,
  steer, queue, approvals, image paste via IME, dictation draft, Back behaviour), then builds the
  signed release with `scripts/build-android.py` (reviewer only — the builder never touches signing).
