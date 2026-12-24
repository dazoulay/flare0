// On a wide screen the three panels (projects, chat, preview) are divided by two grips. Dragging
// one changes the widths on either side of it; the choice is remembered on this device.

import { pref } from './format.js';

const REM = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const PREVIEW_MIN = 20 * REM;
// The project list's width as drawn, folded or not; nothing when the screen is too narrow to show it.
const sideWidth = () => (document.body.classList.contains('with-side') ? document.getElementById('side').getBoundingClientRect().width : 0);

// Each grip: the setting it keeps, the style it sets, how far it may go, and where a pointer at x puts it.
const GRIPS = {
  side: { key: 'side-width', style: '--side-open', min: () => 12 * REM, max: () => 28 * REM, at: (x) => x },
  chat: { key: 'chat-width', style: '--chat-open', min: () => 22 * REM, max: () => window.innerWidth - sideWidth() - PREVIEW_MIN, at: (x) => x - sideWidth() },
};

function apply(grip, width) {
  if (width == null) return document.body.style.removeProperty(grip.style);
  document.body.style.setProperty(grip.style, `${Math.round(Math.max(grip.min(), Math.min(grip.max(), width)))}px`);
}

// A divider that takes the keyboard has to say where it stands and how far it can go.
function describe(handle, grip, width) {
  handle.setAttribute('aria-valuemin', String(Math.round(grip.min())));
  handle.setAttribute('aria-valuemax', String(Math.round(grip.max())));
  handle.setAttribute('aria-valuenow', String(Math.round(width)));
  handle.setAttribute('aria-valuetext', `${Math.round(width)} pixels wide`);
}

for (const [name, grip] of Object.entries(GRIPS)) {
  const saved = Number(pref.get(grip.key, ''));
  if (saved) apply(grip, saved);
  const handle = document.querySelector(`.grip.${name}`);
  const current = () => parseFloat(document.body.style.getPropertyValue(grip.style)) || handle.getBoundingClientRect().left + handle.offsetWidth / 2 - (name === 'chat' ? sideWidth() : 0);
  const keep = () => pref.set(grip.key, String(parseFloat(document.body.style.getPropertyValue(grip.style)) || ''));

  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    // Captured, so the drag carries on over the preview, which would otherwise swallow the pointer.
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    const move = (moved) => apply(grip, grip.at(moved.clientX));
    const done = () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      keep();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done, { once: true });
    handle.addEventListener('pointercancel', done, { once: true });
  });
  // Double-click puts the divider back where it started.
  handle.addEventListener('dblclick', () => (apply(grip, null), pref.set(grip.key, '')));
  handle.addEventListener('focus', () => describe(handle, grip, current()));
  handle.addEventListener('keydown', (event) => {
    // Enter does what a double-click does: puts the divider back where it started.
    if (event.key === 'Enter') return apply(grip, null), pref.set(grip.key, ''), describe(handle, grip, current());
    const step = { ArrowLeft: -REM, ArrowRight: REM }[event.key];
    if (!step) return;
    event.preventDefault();
    apply(grip, current() + step);
    keep();
    describe(handle, grip, current());
  });
}

// The message box is resized by the top edge of its bar: up for taller, down for shorter. The
// height is remembered on this device like the panel widths.
const BOX = { key: 'composer-height', style: '--composer', min: () => 3 * REM, max: () => Math.max(6 * REM, window.innerHeight * 0.5) };
const boxSaved = Number(pref.get(BOX.key, ''));
if (boxSaved) apply(BOX, boxSaved);

export function composerGrip(input) {
  const handle = document.createElement('div');
  handle.className = 'grip box';
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'horizontal');
  handle.setAttribute('aria-label', 'Height of the message box. Arrow keys resize, Enter resets');
  const say = () => {
    describe(handle, BOX, input.offsetHeight);
    handle.setAttribute('aria-valuetext', `${Math.round(input.offsetHeight)} pixels tall`);
  };
  const keep = () => pref.set(BOX.key, String(parseFloat(document.body.style.getPropertyValue(BOX.style)) || ''));
  const reset = () => (apply(BOX, null), pref.set(BOX.key, ''), say());

  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    const from = { y: event.clientY, height: input.offsetHeight };
    const move = (moved) => apply(BOX, from.height + from.y - moved.clientY);
    const done = () => {
      handle.removeEventListener('pointermove', move);
      handle.classList.remove('dragging');
      document.body.classList.remove('resizing');
      keep();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', done, { once: true });
    handle.addEventListener('pointercancel', done, { once: true });
  });
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('focus', say);
  handle.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') return reset();
    const step = { ArrowUp: REM, ArrowDown: -REM }[event.key];
    if (!step) return;
    event.preventDefault();
    apply(BOX, input.offsetHeight + step);
    keep();
    say();
  });
  return handle;
}
