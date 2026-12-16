import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/** Desktop with a mouse: small menus beside the control. Touch and narrow screens keep sheets. */
export const pointerMenu = () => matchMedia('(min-width: 768px) and (pointer: fine)').matches;

/** While mounted, the browser Back button closes the menu instead of leaving the page. */
export function useBackToClose(close: () => void, active = true) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!active) return;
    history.pushState({ ...history.state, relayMenu: true }, '', location.href);
    const pop = () => closeRef.current();
    window.addEventListener('popstate', pop);
    return () => {
      window.removeEventListener('popstate', pop);
      if (history.state?.relayMenu) history.back();
    };
  }, [active]);
}

/** Beside a control: above it in the lower half of the window, below it in the upper half. */
export function anchoredStyle(r: DOMRect, width: number): CSSProperties {
  const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
  return r.top > innerHeight / 2
    ? { left, top: 'auto', bottom: innerHeight - r.top + 6, maxHeight: r.top - 14 }
    : { left, top: r.bottom + 6, bottom: 'auto', maxHeight: innerHeight - r.bottom - 14 };
}

/** A small anchored menu. Escape, Back, or a click outside closes it. */
export function Popover({
  anchor,
  label,
  width = 320,
  close,
  children,
}: {
  anchor: DOMRect;
  label: string;
  width?: number;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useBackToClose(close);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus({ preventScroll: true });
  }, []);
  return (
    <dialog
      ref={dialog}
      className="popover-menu"
      aria-label={label}
      style={{ ...anchoredStyle(anchor, width), width }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      {children}
    </dialog>
  );
}
