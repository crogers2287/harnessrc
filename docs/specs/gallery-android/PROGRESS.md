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
- Workspace-file images (workbench **Files** tab) keep the generic document-preview message —
  the gallery has no entry kind for `downloadWorkbenchFile` bytes. Follow-up candidate.
- The six baseline-red `mobile.spec.ts` tests unrelated to images (Steer draft, notifications,
  close request, Stop confirmation, helper drawer, goals) remain red; they failed before this
  phase and are outside the P1 filter.
- Android-side gallery (P2+) untouched, as specified.