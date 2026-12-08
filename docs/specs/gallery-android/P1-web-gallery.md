# P1 — Web image gallery

## Problem today

Every image opens its own `<dialog>` (`SentAttachment` in `apps/web/src/attachments.tsx`, and the
image branch of `MediaPreviewProvider` in `apps/web/src/NativeMedia.tsx`). Zoom is an
`<input type="range">` that widens the `<img>` inside a scrolling `.preview-viewport`, so the user
zooms with a slider and moves with scrollbars. There is no way to move to the previous/next image
without closing the viewer.

## Deliverables

1. `apps/web/src/gallery.ts` — pure, React-free:
   ```ts
   export type GalleryEntry =
     | { key: string; kind: 'native'; sessionId: string; eventId: string; index: number; name: string; title: string }
     | { key: string; kind: 'attachment'; sessionId: string; attachmentId: string; name: string; title: string; mime: string };
   export function conversationImages(events: Pick<Event, 'id' | 'sessionId' | 'sequence' | 'kind' | 'data'>[]): GalleryEntry[];
   ```
   Rules (all enforced by `packages/testing/src/gallery.test.ts`):
   - Events sorted by `sequence` ascending; duplicate event ids ignored.
   - Per event: first `data.attachments` whose `mime` is `image/png|jpeg|webp|gif` →
     `{kind:'attachment', key:'attachment:'+id, name, title:name, mime}`; then every entry of
     `nativeFiles(event)` (from `@harnessrc/protocol`) whose `mediaKind(path) === 'image'` →
     `{kind:'native', key:'native:'+eventId+':'+index, index}` where `index` is the position in the
     **unfiltered** `nativeFiles(event)` array (that is what `/api/sessions/:id/media/:event/:index`
     expects). `name` = basename of path, `title` = `description || name`.
   - Within one event, a repeated path keeps only its first index. Across the whole list, keys are
     unique (first wins).

2. `apps/web/src/ImageGallery.tsx` — `GalleryProvider` + `useGallery()`:
   - The provider is mounted **above** the virtualized transcript (next to `MediaPreviewProvider`) and
     is given the conversation's loaded events (the same array the transcript renders, including
     paged-in history). It computes `conversationImages(events)`.
   - `useGallery().open(key: string, fallback?: GalleryEntry)` opens the viewer at that key. If the
     key is not in the list (events not loaded), it opens a one-item gallery from `fallback`.
   - Image bytes load lazily with React Query using the **same query keys the thumbnails already use**
     (`['native-media', sessionId, eventId, index]` via `downloadNativeFile`; attachments via
     `downloadAttachment` under `['attachment', sessionId, attachmentId]`) so open/close never refetches
     what a thumbnail already has. Preload the neighbours (index ± 1). Revoke every object URL the
     viewer creates when it no longer needs it.

3. Wire every image entry point to the gallery and remove the old image dialogs:
   - `SentAttachment` image thumbnail (user screenshots and artifact images) → `open('attachment:'+id)`.
   - `NativeMedia` image button and its "Preview file" for images → `open('native:'+eventId+':'+index)`.
   - `ToolMediaTile` image tiles → `open('native:'+eventId+':0')`.
   - Delete the slider + `.preview-viewport` image markup from `SentAttachment` and from the
     `MediaPreviewProvider` image branch. `MediaPreviewProvider` keeps handling text, PDF and HTML.
   - The workbench **Artifacts** tab renders events through the same components, so its images open
     the gallery too (its provider gets the artifact events it shows).

## Viewer contract (exact DOM/ARIA — the acceptance tests depend on it)

- A modal `<dialog>` opened with `showModal()`, `aria-label="Image viewer"`. Full screen on screens
  narrower than 768px; otherwise centred, max 92vw × 92vh, over a dark backdrop. The viewer is
  dark-on-dark in every theme (photo viewer), using the Workbench tokens (`--wb-*`).
- Header: title (`.gallery-title`, the entry title), counter `<span class="gallery-counter"
  role="status">3 / 4</span>`, then buttons with these exact accessible names: `Previous image`,
  `Next image`, `Zoom out`, `Reset zoom`, `Zoom in`, `Download image`, `Share image`,
  `Close image viewer`. Previous/Next are `disabled` at the ends (no wrap-around). On phones the
  zoom buttons may live in an overflow row but must remain in the DOM and reachable.
- Stage: `<div class="gallery-stage" data-index="2" data-zoom="1" data-x="0" data-y="0">` with
  `overflow: hidden; touch-action: none; user-select: none`. Inside it exactly one visible
  `<img class="gallery-image" alt={title}>` rendered at "contain" fit, positioned by
  `transform: translate(x, y) scale(zoom)`. `data-zoom` / `data-x` / `data-y` always mirror the
  current transform (numbers, `data-zoom="1"` at fit, `data-x="0"` after reset).
- Filmstrip (only when there are 2+ images): `<div class="gallery-strip">` of buttons
  `aria-label="Show image N"` (1-based), the current one `aria-current="true"`, each showing a small
  thumbnail. The strip may scroll horizontally but must hide its scrollbar.
- Nothing inside the dialog except the filmstrip may scroll (no scrollbars anywhere). No
  `<input type="range">` anywhere.

### Gestures and keys

Use Pointer Events (one code path for touch, pen and mouse) with pointer capture on the stage.

- Zoom range 1–5. Navigation (strip, buttons, keys, swipe) always resets zoom to 1 and pan to 0.
- **Pinch** (two active pointers): scale by the ratio of the current to the starting pointer
  distance, anchored at the pinch midpoint (the content point under the fingers stays under the
  fingers). Releasing below 1 snaps to 1.
- **Double-tap / double-click** (two taps within 300 ms and 30 px, detected from pointer events, not
  `dblclick`): at zoom 1 → zoom 2.5 anchored at the tap point; otherwise → reset to 1, pan 0.
- **Drag at zoom 1** = swipe: the image follows the finger horizontally; on release, a horizontal
  travel > 50 px (or a fast flick) goes to the next (drag left) / previous (drag right) image if one
  exists, otherwise springs back. Vertical drag at zoom 1 does nothing (SHOULD: drag down > 120 px
  closes).
- **Drag at zoom > 1** = pan, clamped so the scaled image always covers the stage on any axis where
  it is larger than the stage, and stays centred on an axis where it is smaller. Panning never
  changes the image.
- **Ctrl/⌘ + wheel** (trackpad pinch) zooms around the cursor; plain wheel does nothing (no scroll).
- Keys while open: `ArrowLeft` / `ArrowRight` navigate, `+` / `=` zoom in ×1.25, `-` zoom out
  ÷1.25, `0` reset, `Escape` closes. Zoom in/out buttons use the same ×1.25 steps around the centre.
- Download saves the current image with its original file name (`beta.png`). Share uses
  `shareFile()` from `NativeMedia.tsx`.
- Focus returns to the thumbnail that opened the viewer when it closes (if still mounted).

## Acceptance (validator)

`scripts/validate-phase.sh P1` must pass. It runs typecheck, lint, all unit tests (including the
reviewer-owned `packages/testing/src/gallery.test.ts`), the web build, the reviewer-owned
`tests/e2e/gallery.spec.ts`, and the existing image/clipboard/attachment browser tests.

Reviewer-owned files (do not edit): `packages/testing/src/gallery.test.ts`,
`tests/e2e/gallery.spec.ts`, `tests/e2e/fixtures/gallery/*`, `scripts/validate-phase.sh`.

Existing test you MAY update, only to replace the removed slider steps with the gallery
equivalents (`Zoom in` button + `data-zoom` on `.gallery-stage`, dialog name `Image viewer`):
`tests/e2e/mobile.spec.ts` → `native image references render OpenUI previews with full-size view and download`.
Keep every other assertion in it (image loads, viewer survives virtualization, download name,
no horizontal overflow).

Reviewer checks beyond the validator: phone (390×844) and desktop (1440×900) screenshots in dark and
light themes; the viewer looks like a photo viewer (no scrollbars, no slider, controls not covering
the image centre); real-feeling swipe (image follows the finger).
