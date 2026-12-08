# P3 — Android workspace shell

Bring the web Workbench's navigation model to the native app without changing its Material 3 look.
Reference implementation (web): `apps/web/src/WorkbenchShell.tsx`, `SessionDrawer.tsx`,
`WorkspaceTabs.tsx`, `WorkspacePalette.tsx`, `App.tsx` (search `useWorkspaceTabs`, `WorkbenchStatus`).

## Deliverables

1. **Project explorer in the existing drawer** (`RelayApp.kt` `ModalNavigationDrawer`): keep New
   session, search and agent filter chips; group the session list under collapsible project headers
   (project = last path segment of `cwd`, subtitle = host), most recently active project first,
   with the same status dot colours as web `dotTone()` (working / needs attention / idle / ended).
   Collapsed state survives configuration changes (`rememberSaveable`). Saved/ended history keeps its
   existing toggle.
2. **Open-session tabs**: a horizontally scrollable tab row directly under the chat top bar showing
   sessions the user opened this run (persist ids in `SharedPreferences`, cap 20, prune ids that no
   longer exist). Each tab: status dot + `project / session label`, selected tab underlined, a close
   (×) button with `contentDescription = "Close tab <label>"`, ≥ 48dp tall touch targets. Tapping a
   tab selects that session exactly like choosing it in the drawer (drafts are per session already —
   keep that). Closing the selected tab selects its neighbour; closing the last returns to the drawer.
   Hidden while the IME is open, like web hides `.wb-tabs` with the keyboard.
3. **Status bar**: a 24dp strip at the bottom of the chat screen (above the system nav inset, below
   the composer) with connection state (`Connected` / `Reconnecting…`), current host and
   `N agents` working count, styled with `labelSmall` and `onSurfaceVariant`. Hidden while the IME is
   open.
4. **Command palette**: a search action in the chat top bar (`contentDescription = "Command palette"`)
   opens a full-screen dialog with a single search field (autofocused) listing matching actions
   (New session, Settings, Open workbench, Open terminal — the last two can be disabled until P4/P5)
   and sessions (label, host · cwd). Every whitespace-separated word must match (same rule as web
   `WorkspacePalette`). Selecting closes the palette and performs the action. Hardware keyboard:
   arrow keys move, Enter selects, Escape closes.
5. Unit-test the pure parts you add (grouping/ordering, tab persistence pruning, palette matching) in
   `app/src/test/java/pro/skinnyc/relay/WorkspaceShellTest.kt`.

## Acceptance

- `scripts/validate-phase.sh P3` passes.
- Reviewer emulator check (phone portrait, landscape, tablet width, dark + light, font scale 1.3):
  drawer groups, tabs switch sessions without losing drafts, status bar truthful, palette finds a
  session by two words, nothing overlaps the composer or system bars, IME open hides tabs/status.
