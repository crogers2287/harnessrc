import { anchoredStyle } from './Popover.tsx';

/**
 * Modern menus for every native <select> (REQ-025, REQ-027). With a mouse, the browser's own
 * popup is replaced by a styled, anchored listbox; the <select> stays the real control, so its
 * value, label, form validation and React onChange work as before.
 *
 * Long lists (model catalogs run to hundreds) get a search field, natural sorting and grouping by
 * provider prefix ("codex/…", "fred/…"). Touch screens keep the native picker for short lists and
 * use this menu for long ones, where the native wheel is unusable.
 */
const LONG = 12;
const fine = () => matchMedia('(pointer: fine)').matches;
const usable = (el: EventTarget | null): el is HTMLSelectElement =>
  el instanceof HTMLSelectElement && !el.multiple && el.size <= 1 && !el.disabled;
const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let open: (() => void) | undefined;

function choose(select: HTMLSelectElement, value: string) {
  if (select.value === value) return;
  setValue.call(select, value);
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function labelOf(select: HTMLSelectElement) {
  const label = select.labels?.[0];
  const own = label
    ? Array.from(label.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join(' ')
        .trim()
    : '';
  return select.getAttribute('aria-label') || own || 'Options';
}

type Entry = {
  option: HTMLOptionElement;
  text: string;
  /** Label shown in the row: the text without the group prefix. */
  shown: string;
  group: string;
  pin: 'top' | 'bottom' | '';
  disabled: boolean;
  haystack: string;
};

/** Options in display order, with groups. Exported for unit tests. */
export function arrange(options: HTMLOptionElement[]): Entry[] {
  const visible = options.filter((o) => !o.hidden);
  const hasGroups = visible.some((o) => o.parentElement instanceof HTMLOptGroupElement);
  const long = visible.length > LONG;
  const slashy =
    long &&
    !hasGroups &&
    visible.filter((o) => (o.textContent ?? '').includes('/')).length >= visible.length / 4;
  const entries = visible.map((option): Entry => {
    const text = (option.textContent ?? '').trim();
    const parent =
      option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    const pin: Entry['pin'] =
      option.value === '__custom'
        ? 'bottom'
        : option.value === '' || /^default\b/i.test(text)
          ? 'top'
          : '';
    let group = parent?.label ?? '';
    let shown = text;
    if (slashy && !pin) {
      const cut = text.indexOf('/');
      group = cut > 0 ? text.slice(0, cut) : 'General';
      shown = cut > 0 ? text.slice(cut + 1) : text;
    }
    return {
      option,
      text,
      shown,
      group,
      pin,
      disabled: option.disabled || !!parent?.disabled,
      haystack: `${text} ${option.value} ${group} ${option.title}`.toLowerCase(),
    };
  });
  if (!long) return entries;
  const groupOrder = (g: string) => (g === 'General' ? '' : g);
  const rank = (e: Entry) => (e.pin === 'top' ? 0 : e.pin === 'bottom' ? 2 : 1);
  const groupIndex = new Map<string, number>();
  if (hasGroups)
    entries.forEach((e) => groupIndex.has(e.group) || groupIndex.set(e.group, groupIndex.size));
  return entries.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (hasGroups
        ? groupIndex.get(a.group)! - groupIndex.get(b.group)!
        : collator.compare(groupOrder(a.group), groupOrder(b.group))) ||
      collator.compare(a.shown, b.shown),
  );
}

/** Every whitespace-separated word must appear somewhere in the option. */
export const matches = (haystack: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));

export function openSelectMenu(select: HTMLSelectElement) {
  open?.();
  const label = labelOf(select);
  const entries = arrange(Array.from(select.options));
  const searchable = entries.length > LONG;
  const touch = !fine();

  const dialog = document.createElement('dialog');
  dialog.className = `select-menu${searchable ? ' is-long' : ''}${touch ? ' is-touch' : ''}`;
  dialog.setAttribute('aria-label', label);
  const list = document.createElement('div');
  list.className = 'select-menu-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', label);
  list.id = 'select-menu-listbox';
  const search = document.createElement('input');
  const count = document.createElement('div');
  if (searchable) {
    const bar = document.createElement('div');
    bar.className = 'select-menu-search';
    search.type = 'search';
    search.placeholder = `Search ${entries.length} options`;
    search.setAttribute('aria-label', `Search ${label}`);
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-controls', list.id);
    search.setAttribute('aria-expanded', 'true');
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.autocapitalize = 'none';
    count.className = 'select-menu-count';
    count.setAttribute('aria-live', 'polite');
    bar.append(search, count);
    dialog.append(bar);
  } else list.tabIndex = 0;
  dialog.append(list);
  const focusTarget: HTMLElement = searchable ? search : list;

  let shown: { el: HTMLElement; entry: Entry }[] = [];
  let active = -1;
  const activate = (i: number, center = false) => {
    shown[active]?.el.classList.remove('active');
    active = i;
    const item = shown[active];
    if (!item) return focusTarget.removeAttribute('aria-activedescendant');
    item.el.classList.add('active');
    focusTarget.setAttribute('aria-activedescendant', item.el.id);
    item.el.scrollIntoView({ block: center ? 'center' : 'nearest' });
  };
  const render = (query: string) => {
    list.replaceChildren();
    shown = [];
    let group: string | undefined;
    entries.forEach((entry, i) => {
      if (query && !entry.pin && !matches(entry.haystack, query)) return;
      if (query && entry.pin === 'top') return;
      const g = entry.pin ? '' : entry.group;
      if (g && g !== group) {
        const head = document.createElement('div');
        head.className = 'select-menu-group';
        head.setAttribute('role', 'presentation');
        head.textContent = g;
        list.append(head);
      }
      group = g;
      const el = document.createElement('div');
      el.id = `select-menu-option-${i}`;
      el.className = 'select-menu-option';
      el.setAttribute('role', 'option');
      el.dataset.value = entry.option.value;
      el.setAttribute('aria-selected', String(entry.option.value === select.value));
      if (entry.disabled) el.setAttribute('aria-disabled', 'true');
      const text = document.createElement('span');
      text.className = 'select-menu-label';
      text.textContent = entry.shown;
      if (entry.shown !== entry.text) el.title = entry.text;
      el.append(text);
      if (entry.option.title) {
        const hint = document.createElement('small');
        hint.textContent = entry.option.title;
        el.append(hint);
      }
      list.append(el);
      shown.push({ el, entry });
    });
    const real = shown.filter((x) => !x.entry.pin).length;
    if (searchable) {
      count.textContent = query ? `${real} match${real === 1 ? '' : 'es'}` : '';
      if (!real && query) {
        const none = document.createElement('div');
        none.className = 'select-menu-empty';
        none.textContent = 'No matches';
        list.prepend(none);
      }
    }
    active = -1;
    const selected = shown.findIndex((x) => x.entry.option.value === select.value);
    const first = shown.findIndex((x) => !x.entry.disabled && !(query && x.entry.pin));
    activate(query ? first : selected >= 0 ? selected : first, !query);
  };

  const step = (delta: number) => {
    const pool = shown.map((x, i) => (x.entry.disabled ? -1 : i)).filter((i) => i >= 0);
    if (!pool.length) return;
    const at = pool.indexOf(active);
    activate(pool[Math.max(0, Math.min(pool.length - 1, (at < 0 ? -1 : at) + delta))]);
  };
  const close = (refocus = true) => {
    if (open !== close) return;
    open = undefined;
    removeEventListener('resize', place);
    visualViewport?.removeEventListener('resize', place);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (refocus) select.focus({ preventScroll: true });
  };
  const pick = (i: number) => {
    const item = shown[i];
    if (!item || item.entry.disabled) return;
    close();
    choose(select, item.entry.option.value);
  };
  let typed = '';
  let typedAt = 0;

  focusTarget.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (e.key === 'PageDown') step(8);
    else if (e.key === 'PageUp') step(-8);
    else if (!searchable && e.key === 'Home') step(-shown.length);
    else if (!searchable && e.key === 'End') step(shown.length);
    else if (e.key === 'Enter' || (!searchable && e.key === ' ')) pick(active);
    else if (e.key === 'Tab') return close();
    else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typed = Date.now() - typedAt > 700 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = Date.now();
      const hit = shown.findIndex(
        (x) => !x.entry.disabled && x.entry.text.toLowerCase().startsWith(typed),
      );
      if (hit >= 0) activate(hit);
    } else return;
    e.preventDefault();
  });
  search.addEventListener('input', () => render(search.value.trim()));
  list.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = (e.target as Element).closest<HTMLElement>('[role=option]');
    const i = shown.findIndex((x) => x.el === el);
    if (i >= 0 && i !== active && !shown[i].entry.disabled) activate(i);
  });
  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[role=option]');
    if (el) pick(shown.findIndex((x) => x.el === el));
  });
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (search.value) {
      search.value = '';
      render('');
    } else close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  const anchor = select.getBoundingClientRect();
  function place() {
    const vw = visualViewport?.width ?? innerWidth;
    const vh = visualViewport?.height ?? innerHeight;
    const style: Record<string, string | number> = touch
      ? { left: 8, top: 8, bottom: 'auto', maxHeight: Math.min(vh - 16, 640) }
      : (anchoredStyle(anchor, 0) as Record<string, string | number>);
    const width = touch
      ? vw - 16
      : Math.min(Math.max(anchor.width, searchable ? 320 : 200), searchable ? 520 : 420, vw - 16);
    if (!touch) style.left = Math.max(8, Math.min(anchor.left, vw - width - 8));
    for (const [k, v] of Object.entries(style))
      dialog.style.setProperty(
        k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
        typeof v === 'number' ? `${v}px` : v,
      );
    dialog.style.width = `${width}px`;
    // A long menu takes the roomier side of the control and is clamped to stay on screen.
    if (!touch && searchable) {
      const h = Math.min(560, vh - 16);
      const below = vh - anchor.bottom - 14;
      const above = anchor.top - 14;
      const top = below >= h || below >= above ? anchor.bottom + 6 : anchor.top - 6 - h;
      dialog.style.top = `${Math.max(8, Math.min(top, vh - 8 - h))}px`;
      dialog.style.bottom = 'auto';
      dialog.style.maxHeight = `${h}px`;
    }
  }
  place();
  document.body.append(dialog);
  open = close;
  addEventListener('resize', place);
  visualViewport?.addEventListener('resize', place);
  dialog.showModal();
  render('');
  focusTarget.focus({ preventScroll: true });
}

const long = (s: HTMLSelectElement) => s.options.length > LONG;

/** Install once at startup. */
export function installSelectMenus() {
  document.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0 || !fine() || !usable(e.target)) return;
      e.preventDefault();
      e.target.focus({ preventScroll: true });
      openSelectMenu(e.target);
    },
    true,
  );
  // Touch: long lists only. Cancelling touchstart keeps the native wheel from opening.
  let pending: { select: HTMLSelectElement; x: number; y: number } | undefined;
  document.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches[0];
      if (fine() || !usable(e.target) || !long(e.target) || !t) return;
      e.preventDefault();
      pending = { select: e.target, x: t.clientX, y: t.clientY };
    },
    { capture: true, passive: false },
  );
  document.addEventListener(
    'touchend',
    (e) => {
      const p = pending;
      pending = undefined;
      const t = e.changedTouches[0];
      if (!p || !t || Math.hypot(t.clientX - p.x, t.clientY - p.y) > 12) return;
      e.preventDefault();
      openSelectMenu(p.select);
    },
    { capture: true, passive: false },
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (!usable(e.target) || (!fine() && !long(e.target))) return;
      const opens =
        e.key === ' ' ||
        e.key === 'Enter' ||
        e.key === 'F4' ||
        (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'));
      if (!opens) return;
      e.preventDefault();
      openSelectMenu(e.target);
    },
    true,
  );
}
