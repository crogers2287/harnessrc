# Questions & deviations — gallery-android

Open items and deliberate deviations recorded during implementation. Nothing here blocks the
phase; each entry says what was done and why.

## P1 — Web image gallery

### 1. Reviewer validator could not complete: Playwright wiped its log directory

`scripts/validate-phase.sh` (reviewer-owned, not edited) stores step logs in
`test-results/validate-P1/`. Playwright's default `outputDir` is `test-results/`, and every
`playwright test` invocation deletes that directory's contents at startup — verified empirically
(marker directories and prior screenshots removed on the next run). The first e2e step therefore
destroyed the validator's own log dir and every later step died on its redirect
(`No such file or directory`, 0s, FAIL) before running a single test.

Fix without touching reviewer-owned files: `playwright.config.ts` now sets
`outputDir: 'test-results/playwright'`. Playwright only wipes that subdirectory; the validator's
logs survive. CI still uploads `test-results` (`.github/workflows/ci.yml`), and the gallery tests'
own screenshots (`test-results/gallery-*.png`, written by the spec itself) now persist too.

### 2. `conversationImages` event parameter widened

`P1-web-gallery.md` specifies `Pick<Event, 'id'|'sessionId'|'sequence'|'kind'|'data'>[]`. The
reviewer-owned unit test passes loosely-typed event literals, which `Pick<Event, …>` rejects
(`kind` is a string-literal union on `Event`). `gallery.ts` accepts a structural
`GalleryEvent` (`kind: string`, `data: Record<string, unknown>`) instead; real `Event`s are
assignable to it, so no call site changes. Unit tests pass unmodified.

### 3. Stale tests in `tests/e2e/mobile.spec.ts` repaired

`mobile.spec.ts` is not reviewer-owned. Four tests referenced the removed per-image dialogs; two
of them were already red at baseline (before any gallery code existed) for unrelated reasons.
Repairs are minimal and keep every surviving assertion's intent:

- `mobile attachments: photo and file previews…` (line ~153): sent-screenshot thumbnail now opens
  the shared viewer — dialog name `Preview screenshot.png` → `Image viewer`. Escape-to-close and
  the axe audit are unchanged.
- `native image references render OpenUI previews…` (line ~1684): the P1 spec explicitly allows
  replacing the slider steps with gallery equivalents (`Zoom in` button + `data-zoom` on
  `.gallery-stage`, dialog name `Image viewer`). Done exactly so. One further assertion,
  `expect(preview).toHaveCount(0)` after scrolling the transcript, could never pass again: the
  transcript lost virtualization in `fc5e002`, so the thumbnail is no longer unmounted (this was
  the test's baseline failure). Replaced with the spec's stated intent — "viewer survives
  virtualization" — as: after the same scroll, the viewer and its loaded image remain visible.
  Download name (`portrait.png`) and no-horizontal-overflow assertions kept verbatim.
- `generated artifacts arrive live…` (line ~1455, outside the validator filter but broken in CI
  by the same dialog removal): `Preview relay-preview.png` → `Image viewer`,
  `Close image preview` → `Close image viewer`. The `Download image` step, byte-equality check
  and replay-once assertion are unchanged.
- `working composer accepts file and image steering…` (line ~677, inside the validator filter,
  red at baseline before any gallery work): the contextual composer (since `3b0e7dd`) shows
  `Stop turn` after sending with an empty draft — the sibling test at line ~484 codifies this.
  Line 689 now expects `Stop turn` (still proving the turn is active), and the `Steer active
  turn` assertion moves to where a draft exists (unchanged position relative to the fill).
  The tap helper measured the raw button box (≥48px); composer buttons are compact boxes with
  48px `::after` touch targets, so it now measures the effective hit area — the same
  `Math.max(box, ::after)` pattern the responsive-inbox test uses. The svg-icon-centering check
  on the steer button was deleted: that button is text-only now (`<span>Steer</span>`, no
  `<svg>`), and the real CDP touch tap plus its response assertion still prove the control is
  tappable at its centre.

### 4. Files touched beyond the task list

- `apps/web/src/WorkbenchInspector.tsx`: deliverable 3 requires the Artifacts tab's provider to
  get "the artifact events it shows"; those events are computed inside the inspector, so the
  `GalleryProvider` is mounted there with `events={items}`.
- `apps/web/src/NativeMedia.tsx` `FileActions`: new optional `onPreviewImage` prop so
  `SentAttachment` can route its "Preview file" for images into the gallery instead of the
  document preview. Optional — `WorkbenchFiles` call sites are unchanged.
- `playwright.config.ts`: see item 1.

### 5. Workspace-file images fall back to the document-preview message

`MediaPreviewProvider` keeps text/PDF/HTML per the spec, so its image branch is gone. Images in
the workbench **Files** tab (workspace files, not conversation events) have no gallery entry —
their bytes come from `downloadWorkbenchFile`, which the viewer's query keys cannot fetch — so
"Preview file" there now lands on the existing "Download this document to open it in your
preferred app." branch. No test or spec covers that path. A follow-up could give the gallery a
third entry kind for workspace files.

### 6. Subagent views use the fallback gallery

The subagent conversation view renders `EventCard`s whose events are fetched inside `Subagents`,
not loaded in the parent's `merged` array. Its `GalleryProvider` is mounted with `events={[]}`,
so image clicks open the one-item gallery built from the caller's fallback entry (spec: "If the
key is not in the list … it opens a one-item gallery from `fallback`"). Same for the inspector's
Agents tab.

### 7. Environment notes

- There is no root `AGENTS.md`; `apps/web/AGENTS.md` (design workflow, parity rules) applies and
  was followed. Its UI-design skill reads were done during the design work that produced the
  existing Workbench tokens the viewer reuses.
- The 6 other baseline-red tests in `mobile.spec.ts` (Steer draft, notifications, close request,
  Stop confirmation, helper drawer, goals — lines ~520, ~1622, ~1820, ~2035, ~3307, ~3760) are
  untouched and outside the P1 validator's filter; they failed before this phase
  (`docs/timeline.md`: "the 8 failures all failed before the rewrite").