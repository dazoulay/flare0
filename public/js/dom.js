// Element helpers and the two pieces of page chrome every view shares: the sheet and the toast.

export const view = document.getElementById('view');
export const sheet = document.getElementById('sheet');
const toastEl = document.getElementById('toast');

// Scrolls the page. Beside a preview the conversation column scrolls by itself (the body, so the
// scrollbar sits next to the chat); everywhere else the window does.
const scrollsAlone = () => getComputedStyle(document.body).overflowY === 'auto';
export function scrollPage(to) {
  const alone = scrollsAlone();
  const y = to === 'end' ? (alone ? document.body : document.documentElement).scrollHeight : to;
  window.scrollTo(0, alone ? 0 : y);
  if (alone) document.body.scrollTop = y;
}
// Widening the window into that layout must not leave the window itself scrolled.
window.matchMedia('(min-width: 75rem)').addEventListener('change', () => scrollsAlone() && window.scrollTo(0, 0));

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  el.append(...kids.flat(Infinity).filter((kid) => kid != null && kid !== false));
  return el;
}

const ICONS = {
  cloud: 'M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9.5a4.25 4.25 0 0 1-.5 8.5Z',
  branch: 'M7 4v10m0 0a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Zm10-5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm0 0c0 4-10 2-10 6',
  history: 'M4.5 12a7.5 7.5 0 1 0 2.4-5.500M4.500 4.500v3.500h3.500M12 8v4.200l2.800 1.800',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4 0a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 18.500a7.500 7.500 0 1 0 0-15 7.500 7.500 0 0 0 0 15Zm9.500 2-4.200-4.200',
  chevron: 'M9 6l6 6-6 6',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2m3.450-6.890L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.450-6.890A2 2 0 0 0 16.760 4H7.240a2 2 0 0 0-1.790 1.110Z',
  grid: 'M5.500 4h4A1.500 1.500 0 0 1 11 5.500v4A1.500 1.500 0 0 1 9.500 11h-4A1.500 1.500 0 0 1 4 9.500v-4A1.500 1.500 0 0 1 5.500 4Zm9 0h4A1.500 1.500 0 0 1 20 5.500v4A1.500 1.500 0 0 1 18.500 11h-4A1.500 1.500 0 0 1 13 9.500v-4A1.500 1.500 0 0 1 14.500 4Zm-9 9h4A1.500 1.500 0 0 1 11 14.500v4A1.500 1.500 0 0 1 9.500 20h-4A1.500 1.500 0 0 1 4 18.500v-4A1.500 1.500 0 0 1 5.500 13Zm9 0h4A1.500 1.500 0 0 1 20 14.500v4A1.500 1.500 0 0 1 18.500 20h-4A1.500 1.500 0 0 1 13 18.500v-4A1.500 1.500 0 0 1 14.500 13Z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-13v2m0 14v2M3 12h2m14 0h2M5.600 5.600l1.400 1.400m10 10 1.400 1.400m0-12.800-1.400 1.400m-10 10-1.400 1.400',
  moon: 'M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.500 10.500Z',
  spark: 'M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4Zm6.5 11.5.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8Z',
};

export const glyph = (name, solid = false) => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: solid ? 'glyph solid' : 'glyph' }, svg('path', { d: ICONS[name] }));
export const icon = (name) => h('span', { class: 'tile' }, glyph(name));

let toastTimer = null;
export function toast(message) {
  // Shown for those who see it and spoken for those who do not.
  announce(message);
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 6000);
}

// Says something to a screen reader without moving its place on the page. The words are cleared
// first, so saying the same thing twice is still heard twice.
const liveEl = document.getElementById('live');
let liveTimer = null;
export function announce(message) {
  liveEl.textContent = '';
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => (liveEl.textContent = message), 60);
}

// The name of the screen, shown on the browser tab and read out when it changes.
export const setTitle = (name) => (document.title = name ? `${name} · flare0` : 'flare0');

// What tells one control from another when the page is redrawn around it.
const ident = (el) => el.id || el.getAttribute('href') || el.getAttribute('aria-label') || el.getAttribute('name') || el.textContent.trim().slice(0, 80);

// Remembers where the keyboard is inside `root`, and returns a function that puts it back after
// a redraw: on the same element if it survived, otherwise on the one that took its place.
export function holdFocus(root) {
  const active = document.activeElement;
  if (!active || active === root || !root.contains(active)) return () => false;
  const path = [];
  for (let el = active; el !== root; el = el.parentElement) path.unshift([...el.parentElement.children].indexOf(el));
  const tag = active.tagName;
  const id = ident(active);
  return () => {
    if (root.contains(active)) {
      if (document.activeElement !== active) active.focus({ preventScroll: true });
      return true;
    }
    let there = root;
    for (const at of path) there = there?.children[at];
    const fits = (el) => !!el && el.tagName === tag && !el.disabled;
    const next = (fits(there) && ident(there) === id && there) || [...root.querySelectorAll(tag)].find((el) => fits(el) && ident(el) === id) || (fits(there) && there);
    if (next) next.focus({ preventScroll: true });
    return !!next;
  };
}

// Makes an element hold exactly these children. Ones already in place are left untouched, so a
// screen reader keeps its place in them, and the keyboard stays where it was.
export function swap(parent, ...kids) {
  const restore = holdFocus(parent);
  let at = parent.firstChild;
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    if (kid === at) at = at.nextSibling;
    else parent.insertBefore(kid, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
  restore();
}

// Moves a screen reader to the top of a newly opened screen: its main heading.
export function focusHeading() {
  const heading = view.querySelector('h1') ?? view;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

let sheetCount = 0;
export function openSheet(...kids) {
  // Every sheet can be closed with a button, since not everyone can tap outside it or press Escape.
  const close = h('button', { class: 'close', type: 'button', 'aria-label': 'Close', onclick: () => sheet.close() }, '✕');
  sheet.replaceChildren(close, ...kids);
  // A sheet is named by its heading, which is also where reading starts unless a field asks for the keyboard.
  const heading = sheet.querySelector('h2');
  if (heading) {
    heading.id = `sheet-title-${++sheetCount}`;
    heading.tabIndex = -1;
    sheet.setAttribute('aria-labelledby', heading.id);
  } else sheet.removeAttribute('aria-labelledby');
  if (!sheet.open) sheet.showModal();
  if (heading && !sheet.querySelector('[autofocus]')) heading.focus();
}
sheet.addEventListener('click', (event) => {
  if (event.target === sheet) sheet.close();
});

// Runs a form action with the button disabled and any failure shown inline.
export function submitting(form, errorEl, action) {
  return async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    errorEl.textContent = '';
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
}

export const backHeader = (title) =>
  h('div', { class: 'row' }, h('a', { class: 'back', href: '#inbox', 'aria-label': 'Back to the inbox' }, '‹'), h('h1', { class: 'grow title' }, title));

export const stat = (value, label, tone = '') => h('div', { class: 'stat' }, h('b', { class: tone }, value), h('span', {}, label));

// What Return does in a box for a message. Alone it sends; with Command held (Control on other
// keyboards) it starts a new line, as Shift and Return does by itself. A touch keyboard has no
// Command key, so there Return keeps starting a new line and the button sends; with a keyboard
// attached, Command and Return sends. Says whether it took the key.
export function returnKey(event, field, send) {
  if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.altKey) return false;
  const held = event.metaKey || event.ctrlKey;
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && !held) return false;
  event.preventDefault();
  if (touch || !held) return send(), true;
  field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
