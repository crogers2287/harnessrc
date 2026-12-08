# P2 — Android image gallery

## Problem today

`MediaCard` (`Screens.kt`) opens a per-image `Dialog` with a pinch-only `graphicsLayer` scale (no
pan, no double-tap, no swipe to other images). `ToolMediaStrip` (`RelayApp.kt`) opens a `Dialog`
around a `MediaCard`. Attachment images in user messages have no viewer at all.

## Deliverables

1. `apps/android/app/src/main/java/pro/skinnyc/relay/Gallery.kt`:
   ```kotlin
   data class GalleryImage(val key: String, val path: String, val name: String, val title: String)
   fun galleryImages(sessionId: String, events: List<ChatEvent>): List<GalleryImage>
   object ZoomMath {
       fun clampScale(scale: Float): Float                       // 1f..5f
       fun clampOffset(offset: Float, scale: Float, content: Float, container: Float): Float
   }
   ```
   Same rules as the web `conversationImages` (P1): sort by `sequence`, ignore duplicate ids,
   per event first image attachments (`png|jpeg|webp|gif` mime) then image entries of
   `conversationFiles(kind, body)` keeping the unfiltered index, first index wins for a repeated
   path, keys `attachment:<id>` / `native:<eventId>:<index>`. `path` is the gateway path with each
   segment encoded like JavaScript `encodeURIComponent` (space → `%20`, never `+`):
   `/api/sessions/<sid>/attachments/<id>` or `/api/sessions/<sid>/media/<eventId>/<index>`.
   `clampOffset`: `content` is the fitted (scale 1) size on that axis; if `content*scale <= container`
   return 0, else clamp to ±`(content*scale - container)/2`.
   Reviewer-owned test: `app/src/test/java/pro/skinnyc/relay/GalleryTest.kt` (do not edit).

2. `GalleryViewer` composable (same file): a full-screen `Dialog`
   (`usePlatformDefaultWidth = false`, `decorFitsSystemWindows` handled, edge-to-edge black
   background, `safeDrawingPadding` for controls only):
   - `HorizontalPager` over `galleryImages(...)`, starting at the tapped key; `beyondViewportPageCount = 1`
     so neighbours preload. Coil `AsyncImage` with the app's authenticated image loader
     (`vm.api.base + path`, exactly how `MediaCard` loads today), `ContentScale.Fit`.
   - Per page zoom state: pinch (two fingers, anchored at the centroid), pan with `ZoomMath` clamping,
     double-tap toggles 1× ↔ 2.5× at the tap point. While a page is zoomed (> 1.01×) the pager's
     `userScrollEnabled` is false so one-finger drags pan instead of changing image; at 1× swipes page.
     Leaving a page resets its zoom.
   - Top bar: Close (Back also closes), title, counter text `"3 / 4"` (with
     `semantics { liveRegion = Polite }`), Share, Save (reuse the existing `saveFile` download path).
     Bottom: thumbnail filmstrip (`LazyRow`, 56dp thumbs, current one outlined, tap jumps) when 2+ images.
   - Content descriptions: image = title; buttons "Close image viewer", "Share image", "Save image",
     "Show image N". All controls ≥ 48dp. Respect dark/light (viewer itself stays dark).
3. Wire every image entry point to open the gallery at its key, replacing the old dialogs:
   `MediaCard` image tap, `ToolMediaStrip` image tiles, and user-message attachment thumbnails
   (add a thumbnail for image attachments if none is shown today, sized like `MediaCard`'s preview).
   The gallery list comes from the currently loaded transcript events of `vm.selected`.
   Videos keep their existing player behaviour.

## Acceptance

- `scripts/validate-phase.sh P2` passes (web core + Android unit tests incl. `GalleryTest`, lint,
  debug APK).
- Reviewer runs the debug APK on the disposable emulator against the e2e fixture gateway and checks:
  swipe between images, pinch, double-tap, pan clamping, pager locked while zoomed, Back closes,
  filmstrip jump, light/dark, font scale 1.3.
