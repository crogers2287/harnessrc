import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Maximize, Share2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { downloadAttachment, downloadNativeFile, downloadWorkbenchFile } from '@harnessrc/client-sdk';
import { conversationImages, type GalleryEntry, type GalleryEvent } from './gallery.ts';
import { shareFile } from './NativeMedia.tsx';

export type { GalleryEntry };

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
const DOUBLE_TAP_MS = 300;
const TAP_SLOP = 30;
const SWIPE_PX = 50;
const CLOSE_PX = 120;

type Point = { x: number; y: number };
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
/** data-* attributes carry clean numbers: no "-0", no float noise. */
const fmt = (n: number) => String(Math.round(n * 1e6) / 1e6 || 0);

type GalleryOpen = (key: string, fallback?: GalleryEntry) => void;
const GalleryContext = createContext<GalleryOpen>(() => {});

/** Opens the conversation gallery at `key`; falls back to a one-item gallery when the events
 * holding that key are not loaded (subagent views, inspector artifacts). */
export function useGallery(): GalleryOpen {
  return useContext(GalleryContext);
}

export function GalleryProvider({
  events,
  children,
}: {
  events: GalleryEvent[];
  children: ReactNode;
}) {
  const entries = useMemo(() => conversationImages(events), [events]);
  const [view, setView] = useState<{ list: GalleryEntry[]; index: number }>();
  const open = useCallback<GalleryOpen>(
    (key, fallback) => {
      const index = entries.findIndex((entry) => entry.key === key);
      if (index >= 0) setView({ list: entries, index });
      else if (fallback) setView({ list: [fallback], index: 0 });
    },
    [entries],
  );
  return (
    <GalleryContext.Provider value={open}>
      {children}
      <GalleryViewer view={view} close={() => setView(undefined)} />
    </GalleryContext.Provider>
  );
}

function useGalleryBlob(entry: GalleryEntry | undefined) {
  const queryKey = entry
    ? entry.kind === 'native'
      ? ['native-media', entry.sessionId, entry.eventId, entry.index]
      : entry.kind === 'attachment'
        ? ['attachment', entry.sessionId, entry.attachmentId]
        : ['workbench-file', entry.sessionId, entry.context, entry.relative]
    : ['gallery', 'idle'];
  return useQuery({
    queryKey,
    queryFn: () =>
      entry!.kind === 'native'
        ? downloadNativeFile(entry!.sessionId, entry!.eventId, entry!.index)
        : entry!.kind === 'attachment'
          ? downloadAttachment(entry!.sessionId, entry!.attachmentId)
          : downloadWorkbenchFile(entry!.sessionId, entry!.relative, entry!.context),
    enabled: !!entry,
    staleTime: Infinity,
    retry: false,
  });
}

/** Warms the React Query cache for a neighbour so swiping never waits on a fetch. */
function GalleryPreload({ entry }: { entry: GalleryEntry }) {
  useGalleryBlob(entry);
  return null;
}

function StripThumb({ entry }: { entry: GalleryEntry }) {
  const query = useGalleryBlob(entry);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!query.data) return;
    const value = URL.createObjectURL(query.data);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [query.data]);
  return url ? <img className="gallery-thumb" src={url} alt="" draggable={false} /> : null;
}

/** One button slot (64px thumb + 6px gap): thumbnails load within this distance of the
 * visible strip, so opening a long conversation never downloads every full image. */
const THUMB_SLOT_PX = 70;

function GalleryStrip({
  list,
  index,
  onSelect,
}: {
  list: GalleryEntry[];
  index: number;
  onSelect: (next: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [near, setNear] = useState<ReadonlySet<number>>(() => new Set());
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(new Set(list.map((_, i) => i)));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setNear((current) => {
          const next = new Set(current);
          let changed = false;
          for (const item of entries) {
            const i = Number((item.target as HTMLElement).dataset.index);
            if (item.isIntersecting && !next.has(i)) {
              next.add(i);
              changed = true;
            } else if (!item.isIntersecting && next.has(i)) {
              next.delete(i);
              changed = true;
            }
          }
          return changed ? next : current;
        });
      },
      { root: el, rootMargin: `0px ${THUMB_SLOT_PX}px 0px ${THUMB_SLOT_PX}px` },
    );
    for (const button of buttons.current) if (button) observer.observe(button);
    return () => observer.disconnect();
  }, [list]);
  useEffect(() => {
    buttons.current[index]?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [index]);
  return (
    <div className="gallery-strip" ref={root} aria-label="Image thumbnails">
      {list.map((item, i) => (
        <button
          key={item.key}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          data-index={i}
          aria-label={`Show image ${i + 1}`}
          aria-current={i === index ? 'true' : undefined}
          onClick={() => onSelect(i)}
        >
          {near.has(i) ? <StripThumb entry={item} /> : null}
        </button>
      ))}
    </div>
  );
}

type Gesture =
  | { mode: 'none' }
  | { mode: 'swipe'; startX: number; startY: number; startedAt: number; dx: number; dy: number }
  | { mode: 'pan'; startX: number; startY: number; base: Point }
  | {
      mode: 'pinch';
      dist0: number;
      zoom0: number;
      pan0: Point;
      mid0: Point;
    };

function GalleryViewer({
  view,
  close,
}: {
  view: { list: GalleryEntry[]; index: number } | undefined;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const restoreFocus = useRef<Element | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture>({ mode: 'none' });
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const zoomRef = useRef(1);
  const panRef = useRef<Point>({ x: 0, y: 0 });
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [shareError, setShareError] = useState('');
  // ≥600px keeps every control in the header row; below that the nav/zoom group moves to a
  // compact toolbar between the stage and the strip so the header stays one line.
  const [wide, setWide] = useState(() => matchMedia('(min-width: 600px)').matches);
  useEffect(() => {
    const media = matchMedia('(min-width: 600px)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const entry = view?.list[index];

  // Sync transform state during render (not in an effect) so the first committed frame of a
  // newly opened viewer already shows the requested image at fit.
  const [syncedView, setSyncedView] = useState(view);
  if (syncedView !== view) {
    setSyncedView(view);
    setIndex(view?.index ?? 0);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setShareError('');
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    pointers.current.clear();
    gesture.current = { mode: 'none' };
    lastTap.current = null;
  }

  const apply = useCallback((z: number, p: Point) => {
    zoomRef.current = z;
    panRef.current = p;
    setZoom(z);
    setPan(p);
  }, []);

  useEffect(() => {
    if (!view) return;
    restoreFocus.current = document.activeElement;
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    return () => {
      const target = restoreFocus.current;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
  }, [view]);

  const stageCenter = (): Point => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: 0, y: 0 };
  };

  /** Keeps the scaled image covering the stage on any axis where it is larger, centred otherwise. */
  const clampPan = useCallback((p: Point, z: number): Point => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img || !img.clientWidth || !img.clientHeight) return { x: 0, y: 0 };
    const maxX = Math.max(0, (img.clientWidth * z - stage.clientWidth) / 2);
    const maxY = Math.max(0, (img.clientHeight * z - stage.clientHeight) / 2);
    return { x: clamp(p.x, -maxX, maxX), y: clamp(p.y, -maxY, maxY) };
  }, []);

  /** Zoom to `z` keeping the content point under `cursor` (stage-centre coordinates) fixed. */
  const anchorZoom = useCallback((p0: Point, z0: number, z1: number, cursor: Point): Point => {
    const scale = z1 / z0;
    return { x: cursor.x - (cursor.x - p0.x) * scale, y: cursor.y - (cursor.y - p0.y) * scale };
  }, []);

  const zoomBy = useCallback(
    (factor: number) => {
      const z = clamp(zoomRef.current * factor, MIN_ZOOM, MAX_ZOOM);
      apply(z, clampPan(anchorZoom(panRef.current, zoomRef.current, z, { x: 0, y: 0 }), z));
    },
    [apply, clampPan, anchorZoom],
  );

  const select = useCallback(
    (next: number) => {
      if (!view) return;
      const target = clamp(next, 0, view.list.length - 1);
      if (target === index) return;
      setIndex(target);
      setShareError('');
      apply(1, { x: 0, y: 0 });
    },
    [view, index, apply],
  );

  const handleTap = useCallback(
    (clientX: number, clientY: number) => {
      const now = performance.now();
      const last = lastTap.current;
      if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(clientX - last.x, clientY - last.y) < TAP_SLOP) {
        lastTap.current = null;
        if (zoomRef.current > 1) apply(1, { x: 0, y: 0 });
        else {
          const center = stageCenter();
          const cursor = { x: clientX - center.x, y: clientY - center.y };
          const z = 2.5;
          apply(z, clampPan(anchorZoom(panRef.current, zoomRef.current, z, cursor), z));
        }
        return;
      }
      lastTap.current = { t: now, x: clientX, y: clientY };
    },
    [apply, clampPan, anchorZoom],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Buttons inside the stage (Retry in the error state) must keep their native click:
    // pointer capture would retarget the click event to the stage.
    if (e.target instanceof Element && e.target.closest('button')) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const count = pointers.current.size;
    if (count === 1) {
      gesture.current =
        zoomRef.current > 1
          ? { mode: 'pan', startX: e.clientX, startY: e.clientY, base: { ...panRef.current } }
          : { mode: 'swipe', startX: e.clientX, startY: e.clientY, startedAt: performance.now(), dx: 0, dy: 0 };
    } else if (count === 2) {
      const [a, b] = [...pointers.current.values()];
      const center = stageCenter();
      gesture.current = {
        mode: 'pinch',
        dist0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        zoom0: zoomRef.current,
        pan0: { ...panRef.current },
        mid0: { x: (a.x + b.x) / 2 - center.x, y: (a.y + b.y) / 2 - center.y },
      };
    } else {
      gesture.current = { mode: 'none' };
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g.mode === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const z = clamp((g.zoom0 * dist) / g.dist0, MIN_ZOOM, MAX_ZOOM);
      const center = stageCenter();
      const mid = { x: (a.x + b.x) / 2 - center.x, y: (a.y + b.y) / 2 - center.y };
      const scale = z / g.zoom0;
      const anchored = {
        x: mid.x - (g.mid0.x - g.pan0.x) * scale,
        y: mid.y - (g.mid0.y - g.pan0.y) * scale,
      };
      apply(z, clampPan(anchored, z));
    } else if (g.mode === 'pan') {
      apply(
        zoomRef.current,
        clampPan(
          { x: g.base.x + (e.clientX - g.startX), y: g.base.y + (e.clientY - g.startY) },
          zoomRef.current,
        ),
      );
    } else if (g.mode === 'swipe') {
      g.dx = e.clientX - g.startX;
      g.dy = e.clientY - g.startY;
      apply(zoomRef.current, { x: g.dx, y: g.dy });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g.mode === 'pinch') {
      // Lifting out of a pinch must never leave a phantom tap behind.
      gesture.current = { mode: 'none' };
      return;
    }
    if (pointers.current.size > 0) return;
    gesture.current = { mode: 'none' };
    if (g.mode === 'pan') {
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      if (Math.hypot(dx, dy) < TAP_SLOP) handleTap(e.clientX, e.clientY);
      else apply(zoomRef.current, clampPan(panRef.current, zoomRef.current));
      return;
    }
    if (g.mode === 'swipe') {
      const { dx, dy, startedAt } = g;
      const dt = performance.now() - startedAt;
      if (Math.abs(dx) < TAP_SLOP && Math.abs(dy) < TAP_SLOP && dt < 400) {
        apply(1, { x: 0, y: 0 });
        handleTap(e.clientX, e.clientY);
        return;
      }
      const flick = dt < 250 && Math.abs(dx) > 20 && Math.abs(dx) / dt > 0.5;
      if (dy > CLOSE_PX && dy >= Math.abs(dx)) {
        close();
        return;
      }
      if (Math.abs(dx) > SWIPE_PX || flick) {
        const next = clamp(index + (dx < 0 ? 1 : -1), 0, (view?.list.length ?? 1) - 1);
        if (next !== index) select(next);
        else apply(1, { x: 0, y: 0 });
        return;
      }
      apply(1, { x: 0, y: 0 });
    }
  };

  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      gesture.current = { mode: 'none' };
      apply(zoomRef.current > 1 ? zoomRef.current : 1, clampPan(panRef.current, zoomRef.current));
    }
  };

  // React's onWheel is passive; a native listener is the only way to preventDefault a trackpad pinch.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !view) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cursor = {
        x: e.clientX - rect.left - rect.width / 2,
        y: e.clientY - rect.top - rect.height / 2,
      };
      const z = clamp(zoomRef.current * Math.exp(-e.deltaY * 0.002), MIN_ZOOM, MAX_ZOOM);
      apply(z, clampPan(anchorZoom(panRef.current, zoomRef.current, z, cursor), z));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view, apply, clampPan, anchorZoom]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      select(index - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      select(index + 1);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomBy(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomBy(1 / 1.25);
    } else if (e.key === '0') {
      e.preventDefault();
      apply(1, { x: 0, y: 0 });
    }
  };

  const query = useGalleryBlob(entry);
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!query.data) {
      setUrl('');
      return;
    }
    const value = URL.createObjectURL(query.data);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [query.data]);

  const blob = async () => query.data ?? (await query.refetch()).data;
  const download = async () => {
    if (!entry) return;
    const data = await blob();
    if (!data) return;
    const value = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = value;
    link.download = entry.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(value), 1000);
  };
  const share = async () => {
    if (!entry) return;
    const data = await blob();
    if (!data) return;
    try {
      await shareFile(data, entry.name);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        setShareError('Sharing failed. Download the image to share it.');
    }
  };

  if (!view || !entry) return null;
  const last = view.list.length - 1;
  const navButtons = (
    <>
      <button type="button" className="gallery-button" aria-label="Previous image" disabled={index === 0} onClick={() => select(index - 1)}>
        <ChevronLeft size={22} aria-hidden="true" />
      </button>
      <button type="button" className="gallery-button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
        <ZoomOut size={22} aria-hidden="true" />
      </button>
      <button type="button" className="gallery-button" aria-label="Reset zoom" onClick={() => apply(1, { x: 0, y: 0 })}>
        <Maximize size={22} aria-hidden="true" />
      </button>
      <button type="button" className="gallery-button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
        <ZoomIn size={22} aria-hidden="true" />
      </button>
      <button type="button" className="gallery-button" aria-label="Next image" disabled={index === last} onClick={() => select(index + 1)}>
        <ChevronRight size={22} aria-hidden="true" />
      </button>
    </>
  );
  return (
    <>
      {index > 0 && <GalleryPreload key={view.list[index - 1].key} entry={view.list[index - 1]} />}
      {index < last && <GalleryPreload key={view.list[index + 1].key} entry={view.list[index + 1]} />}
      <dialog
        ref={dialog}
        className="image-gallery"
        aria-label="Image viewer"
        onClose={close}
        onKeyDown={onKeyDown}
      >
        <header className="gallery-head">
          <strong className="gallery-title" title={entry.title}>
            {entry.title}
          </strong>
          <span className="gallery-counter" role="status">
            {index + 1} / {view.list.length}
          </span>
          <span className="gallery-spacer" />
          {wide && <span className="gallery-navgroup">{navButtons}</span>}
          <button type="button" className="gallery-button" aria-label="Download image" onClick={() => void download()}>
            <Download size={22} aria-hidden="true" />
          </button>
          <button type="button" className="gallery-button" aria-label="Share image" onClick={() => void share()}>
            <Share2 size={22} aria-hidden="true" />
          </button>
          <button type="button" className="gallery-button" aria-label="Close image viewer" onClick={close}>
            <X size={22} aria-hidden="true" />
          </button>
        </header>
        <div
          className="gallery-stage"
          ref={stageRef}
          data-index={index}
          data-zoom={fmt(zoom)}
          data-x={fmt(pan.x)}
          data-y={fmt(pan.y)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        >
          {url ? (
            <img
              ref={imgRef}
              className="gallery-image"
              src={url}
              alt={entry.title}
              draggable={false}
              style={{
                transform: `translate(-50%, -50%) translate(${fmt(pan.x)}px, ${fmt(pan.y)}px) scale(${fmt(zoom)})`,
              }}
            />
          ) : query.isError ? (
            <div className="gallery-status" role="alert">
              <p>This image could not be loaded.</p>
              <button type="button" onClick={() => void query.refetch()}>
                Retry
              </button>
            </div>
          ) : (
            <span className="gallery-status" role="status">
              Loading image…
            </span>
          )}
          {shareError && (
            <p className="gallery-share-error" role="alert">
              {shareError}
            </p>
          )}
        </div>
        {!wide && <div className="gallery-toolbar">{navButtons}</div>}
        {view.list.length > 1 && (
          <GalleryStrip list={view.list} index={index} onSelect={select} />
        )}
      </dialog>
    </>
  );
}