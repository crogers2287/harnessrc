# Progress — gallery-android

## P1 — Web image gallery ✅

Branch `feat/gallery-android`, working tree on top of `86414a2` (spec + reviewer-owned
validators). Commit: `P1: web image gallery with swipe, pinch zoom and pan`.

### Files changed

- `apps/web/src/gallery.ts` (new) — pure `conversationImages(events)`: sequence-ordered,
  deduplicated image index (attachment images first per event, then unfiltered `nativeFiles`
  image entries), keys `attachment:{id}` / `native:{eventId}:{index}` matching the thumbnail
  query keys. Verified by the reviewer-owned `packages/testing/src/gallery.test.ts` (unmodified).
- `apps/web/src/ImageGallery.tsx` (new) — `GalleryProvider` + `useGallery().open(key, fallback?)`
  + the viewer `<dialog aria-label="Image viewer">`. Pointer-Events gestures (swipe with
  finger-follow, anchored pinch 1–5×, clamped pan, double-tap 2.5×/reset, drag-down >120px
  close), Ctrl/⌘+wheel zoom via a native non-passive listener, arrow/±/0 keys, filmstrip with
  cached thumbnails, neighbour preloading through the same React Query keys the thumbnails use
  (`staleTime: Infinity`), object URLs revoked on change/unmount, focus returned to the opener.
- `apps/web/src/NativeMedia.tsx` — image button, "Preview file" for images and `ToolMediaTile`
  route to the gallery; `MediaPreviewProvider` lost its slider + `.preview-viewport` image
  branch (keeps text/PDF/HTML); `FileActions` gained optional `onPreviewImage`.
- `apps/web/src/attachments.tsx` — `SentAttachment` thumbnails open the gallery; its manual
  fetch effect became `useQuery(['attachment', sessionId, id])` so the viewer never refetches
  what the thumbnail has; the old zoom-slider dialog is deleted.
- `apps/web/src/App.tsx` — `GalleryProvider events={merged}` wraps the conversation transcript
  (beside `MediaPreviewProvider`); subagent view mounts one with `events={[]}` (fallback gallery).
- `apps/web/src/WorkbenchInspector.tsx` — Artifacts-tab provider gets the artifact events it
  shows (`events={items}`).
- `apps/web/src/workbench.css` — gallery styles: dark-on-dark in every theme (charcoal `--wb-*`
  values re-declared on the dialog), fullscreen <768px / centred 92vw×92vh above, 44px controls,
  `overflow:hidden; touch-action:none` stage, scrollbar-hidden filmstrip (the only scroller).
- `playwright.config.ts` — `outputDir: 'test-results/playwright'` so Playwright's per-run
  cleanup stops deleting `test-results/validate-<phase>/` (the reviewer validator's log dir).
  See `QUESTIONS.md` item 1.
- `tests/e2e/mobile.spec.ts` — four stale tests repaired (dialog names, slider → `Zoom in` +
  `data-zoom`, contextual-Stop expectation, effective hit-area measurement). Details and the
  two baseline-red repairs: `QUESTIONS.md` item 3.

### Design decisions

- One viewer for all entry points; galleries are computed views over already-loaded events, so
  the transcript stays the source of truth and navigation order equals transcript order.
- Bytes are never re-fetched: viewer, thumbnails and preloads share one React Query cache per
  image. Closing and reopening is instant for anything already on screen.
- Gesture state lives in refs (mirrored into state for the `data-zoom`/`data-x`/`data-y`
  attributes the acceptance tests read); pinch anchors the content point under the initial
  midpoint; pan clamps keep the scaled image covering the stage on any larger axis and centred
  on smaller ones.
- The viewer re-declares the Workbench charcoal tokens on itself, so light/amoled themes cannot
  wash out a photo viewer, and nothing inside it scrolls except the filmstrip.

### Validator summary (verbatim)

Run against the working tree immediately before the commit (`@ 86414a2` = last commit at run
time; logs in `test-results/validate-P1/`):

```
== validate-phase P1 @ 86414a2 2026-12-08T14:27:00Z
PASS  typecheck (14s)
PASS  lint (6s)
PASS  unit tests (25s)
PASS  web build (25s)
PASS  e2e: gallery (14s)
PASS  e2e: image, clipboard, attachment flows (23s)
PASS  e2e: workbench shell (9s)
RESULT: PASS
```

Unit tests: 248/248 (incl. reviewer `gallery.test.ts`). Reviewer `gallery.spec.ts`: both tests
(phone gestures + desktop keys/filmstrip/download) pass unmodified. Full `mobile.spec.ts` after
the phase: 62 passed / 6 failed — the 6 are the pre-existing baseline reds unrelated to images
(Steer draft, notifications, close request, Stop confirmation, helper drawer, goals); baseline
was 60 passed / 8 failed, so this phase fixed its two image-related reds and added no failures.

### What could not be done (yet)

- Visual inspection of the viewer screenshots (phone/desktop, light/dark) was not performed in
  this environment (no image input available); the automated contract checks in
  `gallery.spec.ts` (nothing scrolls, controls present, no slider) cover the structure, and the
  spec assigns the themed screenshot review to the reviewer.
- ~~Workspace-file images (workbench **Files** tab) keep the generic document-preview message~~ —
  resolved in the P1 fixes below via the `workspace` entry kind.
- The six baseline-red `mobile.spec.ts` tests unrelated to images (Steer draft, notifications,
  close request, Stop confirmation, helper drawer, goals) remain red; they failed before this
  phase and are outside the P1 filter.
- Android-side gallery (P2+) untouched, as specified.

## P1 fixes

Reviewer re-review of `8b22f62` (validator passing, owned files intact) requested three fixes.
All three are implemented, the phase validator re-passes, and the new assertions live in
`tests/e2e/gallery-lazy.spec.ts` (own file, not reviewer-owned, not part of the validator).

### 1. Lazy strip thumbnails

`GalleryStrip` (new in `ImageGallery.tsx`) replaces the eager inline filmstrip. Every strip
button is observed by one `IntersectionObserver` whose `root` is the `.gallery-strip` element and
whose `rootMargin` is `0px 70px` — one button slot (64px thumb + 6px gap) beyond the visible
area. A button fetches and renders its `StripThumb` only while it is inside that window; leaving
the window unmounts the thumb (React Query keeps the bytes, `staleTime: Infinity`, so scrolling
back is instant and never refetches). The selected thumb scrolls into view with
`scrollIntoView({ inline: 'nearest', block: 'nearest' })` whenever `index` changes. The ±1
neighbour `GalleryPreload` is unchanged.

Measured with the new e2e test (390×844, 40 seeded images, opened at image 1): **6 media
requests**, versus 39 for the eager strip — well under the required `< 12`. The test seeds the 39
non-entry images as `tool.invocation` events and hides them from the transcript with the
`activity: 'responses'` preference, so every counted `/media/` request is the viewer's own (the
test asserts the pre-open count is exactly 0).

### 2. Files-tab images open the gallery

`GalleryEntry` gained a third kind:
`{ kind: 'workspace'; key: 'workspace:${context}:${relative}'; sessionId; relative; context; name; title }`.
`useGalleryBlob` fetches it through the existing `downloadWorkbenchFile(sessionId, relative, context)`
under a `['workbench-file', …]` key. `conversationImages` is untouched — it never emits workspace
entries, so the reviewer unit test passes unmodified. `WorkbenchFiles` now passes an
`onPreviewImage` to `FileActions` for image rows only; the click calls
`open(key, fallbackEntry)`, and since the key is never in the conversation list it opens through
the fallback path as a one-item gallery. The e2e test routes the workbench-file APIs, opens
Workbench → Files, previews `photo.png`, and asserts the `Image viewer` opens at `1 / 1` with the
image loaded and no filmstrip.

### 3. Phone toolbar

Below 600px the header wraps to two rows. The viewer now reads `matchMedia('(min-width: 600px)')`:
at ≥600px the Previous/Zoom-out/Reset/Zoom-in/Next group renders in the header (`.gallery-navgroup`)
as before; below 600px the same five buttons render into a single compact `.gallery-toolbar` row
between the stage and the strip, and the header keeps only title, counter, Download, Share and
Close on one line. The buttons, their `aria-label`s and 44px targets are identical in both places —
only one group is ever in the DOM, so no duplicate accessible names. The lazy-strip e2e test
asserts at 390px that the header is a single row (<70px tall), that `Previous image` is absent from
the header but present in the toolbar, and that the toolbar is visible. `gallery.spec.ts` (phone +
desktop) still passes unmodified.

### 4. Share-error, Retry and focus restore confirmed

Verified by the third `gallery-lazy.spec.ts` test at 390×844, after all three fixes:

- **Retry** — the attachment route is failed with a 500, the viewer opens in its error state
  (`role="alert"` "This image could not be loaded." + Retry). Fixing the route and clicking Retry
  refetches in place: `img.gallery-image` appears and the alert clears. This exposed a real bug —
  the stage's `setPointerCapture` was retargeting the click away from the Retry button, so Retry
  did nothing; `onPointerDown` now ignores pointerdowns that land on a `button`, and the trace
  confirms the recovery request fires.
- **Share-error alert** — `navigator.canShare`/`share` are stubbed to reject; clicking Share image
  shows the `.gallery-share-error` alert ("Sharing failed. Download the image to share it.")
  instead of failing silently.
- **Focus restore** — closing the viewer returns focus to the thumbnail that opened it
  (`expect(thumb).toBeFocused()`), which still holds after the toolbar move.

### Validator re-run (verbatim)

```
== validate-phase P1 @ 8b22f62 2026-12-08T14:49:46Z
PASS  typecheck (13s)
PASS  lint (6s)
PASS  unit tests (26s)
PASS  web build (22s)
PASS  e2e: gallery (15s)
PASS  e2e: image, clipboard, attachment flows (22s)
PASS  e2e: workbench shell (10s)
RESULT: PASS
```
## Reviewer: APPROVED P1 (759d528), 2026-12-08
Validator re-run by reviewer: PASS. gallery-lazy.spec.ts 3/3 pass. Phone header single row verified on screenshot.

## P2 — built as 4 narrow parallel tasks (2026-12-08)

Tasks A (Gallery.kt model), B (GalleryViewer.kt), C (wiring in Screens.kt/RelayApp.kt), D (viewer gesture fixes), each ~2 min of builder time with fresh context.
Reviewer fixes after emulator testing: crash on release while zoomed (unspecified centroid), filmstrip clipped under the navigation bar (dialog laid out taller than its visible frame).
Emulator (API 35) against the e2e fixture via a test-only image proxy: open at tapped image (4 / 4), swipe both ways, double-tap zoom, pager locked while zoomed, Back closes, filmstrip jump (1 / 4 sketch.png), no crashes.
Validator P2: PASS.

## P3–P6 (Android shell, workbench, terminal, cleanup) — 2026-12-08

Built as narrow parallel Qwen tasks (one file each, separate git worktrees), reviewer wiring in
`RelayApp.kt`/`RelayModel.kt`. Reviewer-owned tests: `WorkspaceShellTest` (7), `WorkbenchSheetTest` (6),
`TerminalProtocolTest` (4), `WorkspaceCleanupTest` (3); hashes unchanged.

| Task | File | Result |
|---|---|---|
| P3a | WorkspaceShell.kt (grouping, dot tone, tabs, palette match) | tests pass first run |
| P3b | WorkspaceTabs.kt (tabs, status bar, project header) | reviewer fixed: underline had 0 width in LazyRow (IntrinsicSize.Max); header dot missing |
| P3c | CommandPalette.kt | first run cut off by an engine restart on randy; rerun passed. Reviewer: "Coming soon" -> "Unavailable" |
| P4a | WorkbenchApi.kt (context key port, paths, preview allowlist) | tests pass |
| P4b | WorkbenchSheet.kt | reviewer: Files tab wrapped in its own GalleryHost (images did nothing outside chat) |
| P4c | WorkbenchFilesTab.kt | reviewer: horizontal padding |
| P5a | TerminalProtocol.kt | tests pass |
| P5b | TerminalPanel.kt + assets/terminal/{index.html,terminal.js} | reviewer: named `TerminalBridge` (lint JavascriptInterface), close previous socket and ignore stale-socket callbacks, wait for page size instead of fixed 1.5 s, WebView MATCH_PARENT (page height was 0 -> blank terminal), header shows progress only |
| P6a | WorkspaceCleanup.kt | tests pass |

Reviewer additions: `RelayApi.websocket(path, listener)`, `androidx.webkit:webkit:1.11.0`, bundled
@xterm/xterm 5.5.0 + addon-fit 0.10.0 (eslint ignores the vendored files), open tabs + `hasDraft` in
`RelayModel`, top bar (Palette, Workbench, Terminal, Details; Agent tasks and Helper moved to the
palette/Workbench/drawer), version 0.1.43 (code 44), docs.

Validation: Android unit tests 53/53, lintDebug, assembleDebug, web lint/typecheck/unit/build pass.
Emulator (API 35) checks are listed in docs/ANDROID.md 0.1.43. Staging used a SQLite online backup of
the production DB on port 4095; the three Herdr shell tabs it created were closed afterwards;
production `relay.service` untouched.
