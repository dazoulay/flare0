// A sign-in that has lapsed, said on every screen with the way to sign in again. Claude, GitHub
// and Cloudflare each end a sign-in on their own schedule, and without this the first sign of it
// would be a build or a deploy that fails.

import { api } from './api.js';
import { h, openSheet, sheet, toast } from './dom.js';
import { signInAgain } from './views/welcome.js';

const CHECK_MS = 5 * 60_000;
const WATCH_MS = 15_000;
const SERVICES = {
  claude: { name: 'Claude', why: 'Claude cannot build or answer until you sign in again.', label: 'Sign in to Claude again', during: 'Waiting for you to finish on the Claude page…' },
  github: { name: 'GitHub', why: 'Your code stays safe on this Mac, but it is not being saved to GitHub until you sign in again.', label: 'Sign in to GitHub again', during: null },
  cloudflare: { name: 'Cloudflare', why: 'Your live apps keep running, but nothing new can go on the internet until you sign in again.', label: 'Sign in to Cloudflare again', during: 'Waiting for you to press Allow on the Cloudflare page…' },
};
const list = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

let timer = null;
let lapsed = []; // the sign-ins that need doing again, as keys of SERVICES
let how = 'settings'; // where they can be done: 'here', in 'settings', or only on the 'mac'

function draw() {
  const bar = document.getElementById('reconnect');
  if (!lapsed.length) {
    bar?.remove();
    document.body.style.removeProperty('--banner');
    return;
  }
  const names = lapsed.map((key) => SERVICES[key].name);
  const text = `${list(names)} ${names.length === 1 ? 'needs' : 'need'} you to sign in again.`;
  const made = h('div', { id: 'reconnect', role: 'status' }, h('span', {}, h('b', {}, text), how === 'mac' ? ' Open flare0 on your Mac to do it.' : ''), how === 'mac' ? null : h('button', { class: 'primary', type: 'button', onclick: open }, 'Sign in again'));
  if (bar) bar.replaceWith(made);
  else (document.getElementById('looking') ?? document.getElementById('skip')).after(made);
  // Screens with a bar of their own that sticks to the top leave room for this one.
  document.body.style.setProperty('--banner', `${made.offsetHeight}px`);
}

// One sign-in after another, each the same as in the welcome.
function open() {
  if (how !== 'here') {
    location.hash = '#settings-accounts';
    return;
  }
  const parts = lapsed.map((key) => {
    const { name, why, label, during } = SERVICES[key];
    const done = async () => {
      toast(`${name} is connected again`);
      await checkConnections(true);
      if (sheet.open) lapsed.length ? open() : sheet.close();
    };
    return h('section', { class: 'stack' }, h('h3', {}, name), h('p', { class: 'muted' }, why), signInAgain(key, { label, during, done, alive: () => sheet.open }));
  });
  openSheet(h('div', { class: 'stack' }, h('h2', {}, 'Sign in again'), h('p', { class: 'muted' }, 'A sign-in ends by itself now and then. Signing in again takes a minute, and nothing you made is affected.'), parts));
}

// Asked on every change of screen, and by the clock: often while something has lapsed, so the bar
// goes as soon as it is put right, and seldom otherwise.
export async function checkConnections(fresh = false) {
  clearTimeout(timer);
  try {
    const health = await api('GET', `/health${fresh ? '?fresh=1' : ''}`);
    const next = Object.keys(SERVICES).filter((key) => health[key] === 'expired');
    how = health.signIn ?? 'settings';
    if (next.join() !== lapsed.join() || !!document.getElementById('reconnect') !== !!next.length) {
      lapsed = next;
      draw();
    }
  } catch {}
  timer = setTimeout(() => checkConnections(), lapsed.length ? WATCH_MS : CHECK_MS);
}

// Nothing is said while signing in for the first time, or while signed out of flare0 itself.
export function hideConnections() {
  clearTimeout(timer);
  lapsed = [];
  draw();
}
