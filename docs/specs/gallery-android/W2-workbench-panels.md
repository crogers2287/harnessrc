# W2 — Collapsible, resizable, rearrangeable Workbench panels (web)

User request (2026-12-08): "we also cant see the chat if the terminal is open, these windows should
be collapsable. it would be nice if we could drag to rearrange, etc". The composer-hidden bug is
already fixed in `fe7598d` (terminal height reserved in the workspace columns); this phase adds the
panel controls. Reference code: `apps/web/src/WorkbenchShell.tsx`, `WorkbenchTerminal.tsx`,
`WorkbenchInspector.tsx` (the dock already has a resize separator; copy its pattern),
`SessionDrawer.tsx` (`.wb-sidebar`), `WorkspaceTabs.tsx`, `App.tsx` (`useWorkspaceTabs`, terminal
and inspector state), `workbench.css`.

Reviewer-owned acceptance test: `tests/e2e/panels.spec.ts` (read-only for you). The DOM contract
below is what it checks; labels must match exactly.

## Layout persistence

One `localStorage` key, `relay.workbench.layout`, JSON. Read once at start-up, written on change,
invalid or missing values fall back to defaults silently. It holds terminal placement / state /
height / width, explorer width, dock collapsed flag, and the open-tab order. Do not persist whether
the terminal is open.

## 1. Terminal panel (`section.wb-terminal`)

- Attributes: `data-placement="bottom|right"` and `data-state="normal|minimized|maximized"`.
- Header buttons (in this order, before the existing `Hide terminal`):
  - `Minimize terminal` ⇄ `Restore terminal` (same button, label flips). Minimized = only the 33px
    header shows; the xterm stays mounted (the shell connection must not drop), and the space is
    released to the chat.
  - `Maximize terminal` ⇄ `Restore terminal size`. Maximized fills the workspace (bottom placement:
    full height minus nothing; the chat stays mounted underneath). Header still visible.
  - `Move terminal to the right` ⇄ `Move terminal to the bottom`. Hidden below 850px viewport width
    (phones always use bottom).
- Bottom placement: existing separator `Resize terminal` (`aria-orientation="horizontal"`,
  `aria-valuenow` = height px, 160–800, ArrowUp/Down ±20, pointer drag). Right placement: the same
  separator on the terminal's left edge with `aria-orientation="vertical"`, `aria-valuenow` = width
  px (280–900, ArrowLeft/Right ±20, ArrowLeft widens), pointer drag.
- Right placement is a real grid column between `.wb-main` and the dock (not an overlay): the chat
  and composer shrink, nothing is covered.
- Drag to rearrange: pressing on the terminal header title (`.wb-termhead strong`) and dragging
  ≥ 12px starts a move. While moving, two drop zones render: `.wb-dropzone[data-zone="right"]`
  (right 30% of the workspace) and `.wb-dropzone[data-zone="bottom"]` (bottom 30%); the zone under
  the pointer gets `data-active="true"`. Releasing over a zone sets the placement; releasing
  elsewhere or pressing Escape cancels. Pointer events only (mouse, touch, pen). Zones are not
  rendered below 850px.
- The reserved space (`--workbench-terminal-height`) follows the state: minimized reserves only the
  header, right placement reserves none.

## 2. Explorer (`.wb-sidebar`)

- A separator `Resize explorer` (`role="separator"`, `aria-orientation="vertical"`,
  `aria-valuemin=180`, `aria-valuemax=480`, `aria-valuenow` = width px) on its right edge.
  ArrowRight/Left ±16, pointer drag. Drives the existing `--side` width. Persisted.
- Existing collapse behaviour (toggle in the top bar) unchanged.

## 3. Workbench dock (`aside.wb-dock`)

- A header button `Collapse workbench` that collapses the dock to a 40px strip
  (`data-collapsed="true"` on the aside) showing only a button `Expand workbench` and the tab icons
  vertically; the chat column takes the space. Persisted. Only in Docked mode at ≥ 850px; in
  overlay mode / phones the existing close button covers this.

## 4. Open-session tabs (`.wb-tabs`)

- Drag to reorder: pointer-drag a `.wb-tab` horizontally; a drop indicator shows the insertion
  point; release reorders. A drag shorter than 8px is a normal click (selects the tab).
- Keyboard: with focus on a tab's label button, `Alt+Shift+ArrowLeft/ArrowRight` moves the tab one
  place; focus stays on it.
- The order persists (it is the order of the existing workspace tab ids) and survives reload.

## 5. Phones (< 850px)

User decision (2026-12-08): "we dont need the moving panels on mobile mode, just desktop". All
rearranging is desktop-only (>= 850px): terminal placement buttons and drag/drop zones, AND tab
drag-reorder (on phones the tab row keeps its normal horizontal scroll; no drag handlers attached,
no Alt+Shift+Arrow needed). Phones keep only minimize / maximize / hide and the touch resize handle.

- Terminal: Minimize / Maximize / Hide present; `Move terminal to the right` absent; the resize
  separator works with touch; the composer is never covered in normal or minimized state.
- No horizontal page overflow in any state.

## Rules

- No new dependencies. Keep the Workbench look (tokens in `workbench.css`). 44px touch targets on
  phones (use the existing `::after` hit-area pattern for compact desktop buttons).
- Do not change gateway code, terminal protocol, or the gallery.
- Existing e2e tests that cover the shell (`workbench-shell.spec.ts`) and the terminal must keep
  passing; update a non-owned test only if its assertion encoded the old overlay-only geometry,
  and explain each such change in PROGRESS.md.

## Acceptance

- `scripts/validate-phase.sh W2` prints `RESULT: PASS`.
- Reviewer: screenshots at 1440×900 and 390×844 in dark and light for normal / minimized /
  maximized / right placement; live check on fred after deploy.
