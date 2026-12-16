import { anchoredStyle } from './Popover.tsx';

/**
 * Modern menus for every native <select> (REQ-025). With a mouse, the browser's own popup is
 * replaced by a styled, anchored listbox; the <select> stays the real control, so its value,
 * label, form validation and React onChange work as before. Touch screens keep the native picker.
 */
const fine = () => matchMedia('(pointer: fine)').matches;
const usable = (el: EventTarget | null): el is HTMLSelectElement =>
  el instanceof HTMLSelectElement && !el.multiple && el.size <= 1 && !el.disabled;
const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;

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

export function openSelectMenu(select: HTMLSelectElement) {
  open?.();
  const dialog = document.createElement('dialog');
  dialog.className = 'select-menu';
  dialog.setAttribute('aria-label', labelOf(select));
  const list = document.createElement('div');
  list.setAttribute('role', 'listbox');
  list.tabIndex = 0;
  list.setAttribute('aria-label', labelOf(select));
  dialog.append(list);

  const items: { el: HTMLElement; option: HTMLOptionElement }[] = [];
  let group: HTMLOptGroupElement | null = null;
  Array.from(select.options).forEach((option, i) => {
    if (option.hidden) return;
    const parent =
      option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
    if (parent && parent !== group) {
      const head = document.createElement('div');
      head.className = 'select-menu-group';
      head.setAttribute('role', 'presentation');
      head.textContent = parent.label;
      list.append(head);
    }
    group = parent;
    const el = document.createElement('div');
    el.id = `select-menu-option-${i}`;
    el.className = 'select-menu-option';
    el.setAttribute('role', 'option');
    el.dataset.value = option.value;
    const selected = option.value === select.value;
    el.setAttribute('aria-selected', String(selected));
    if (option.disabled || parent?.disabled) el.setAttribute('aria-disabled', 'true');
    const text = document.createElement('span');
    text.className = 'select-menu-label';
    text.textContent = option.textContent;
    el.append(text);
    if (option.title) {
      const hint = document.createElement('small');
      hint.textContent = option.title;
      el.append(hint);
    }
    list.append(el);
    items.push({ el, option });
  });

  const enabled = () => items.filter((x) => x.el.getAttribute('aria-disabled') !== 'true');
  let active = Math.max(
    0,
    items.findIndex((x) => x.option.value === select.value),
  );
  const activate = (i: number) => {
    items[active]?.el.classList.remove('active');
    active = i;
    const item = items[active];
    if (!item) return;
    item.el.classList.add('active');
    list.setAttribute('aria-activedescendant', item.el.id);
    item.el.scrollIntoView({ block: 'nearest' });
  };
  const step = (delta: number) => {
    const pool = enabled();
    if (!pool.length) return;
    const at = pool.findIndex((x) => x === items[active]);
    const next = pool[Math.max(0, Math.min(pool.length - 1, (at < 0 ? -1 : at) + delta))];
    activate(items.indexOf(next));
  };

  const close = (refocus = true) => {
    if (open !== close) return;
    open = undefined;
    removeEventListener('resize', onResize);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (refocus) select.focus({ preventScroll: true });
  };
  const onResize = () => close();
  const pick = (i: number) => {
    const item = items[i];
    if (!item || item.el.getAttribute('aria-disabled') === 'true') return;
    close();
    choose(select, item.option.value);
  };
  let typed = '';
  let typedAt = 0;

  list.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (e.key === 'Home') step(-items.length);
    else if (e.key === 'End') step(items.length);
    else if (e.key === 'PageDown') step(8);
    else if (e.key === 'PageUp') step(-8);
    else if (e.key === 'Enter' || e.key === ' ') pick(active);
    else if (e.key === 'Tab') return close();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typed = Date.now() - typedAt > 700 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = Date.now();
      const hit = enabled().find((x) =>
        (x.option.textContent ?? '').trim().toLowerCase().startsWith(typed),
      );
      if (hit) activate(items.indexOf(hit));
    } else return;
    e.preventDefault();
  });
  list.addEventListener('pointermove', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[role=option]');
    if (el && el.getAttribute('aria-disabled') !== 'true')
      activate(items.findIndex((x) => x.el === el));
  });
  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[role=option]');
    if (el) pick(items.findIndex((x) => x.el === el));
  });
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  const r = select.getBoundingClientRect();
  const width = Math.min(Math.max(r.width, 200), 420, innerWidth - 16);
  const place = anchoredStyle(r, width) as Record<string, string | number>;
  for (const [k, v] of Object.entries(place))
    dialog.style.setProperty(
      k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
      typeof v === 'number' ? `${v}px` : v,
    );
  dialog.style.width = `${width}px`;
  document.body.append(dialog);
  open = close;
  addEventListener('resize', onResize);
  dialog.showModal();
  list.focus({ preventScroll: true });
  activate(active);
}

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
  document.addEventListener(
    'keydown',
    (e) => {
      if (!fine() || !usable(e.target)) return;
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
