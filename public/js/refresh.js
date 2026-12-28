// A page is the flare0 it was loaded from, and stays that one while the Mac moves on to a newer
// one. On a phone's Home Screen there is no button to load it again, so the page does it itself:
// every answer from the Mac says which flare0 gave it, and when that is no longer the one this
// page came from, the page is brought up to date, at once where nothing would be lost by it and
// with a bar to press otherwise.

import { api, onNewer } from './api.js';
import { h, sheet } from './dom.js';

let leaving = false;

// Loads the page again, once flare0 is there to give it. Asked for in the middle of a restart,
// a plain reload would leave an error page with no way back from it.
export async function refresh() {
  if (leaving) return;
  leaving = true;
  for (let tries = 0; tries < 60; tries++) {
    const there = await fetch('/', { cache: 'no-store' }).then((res) => res.ok, () => false);
    if (there) break;
    await new Promise((done) => setTimeout(done, 2000));
  }
  location.reload();
}

// Something the owner has begun and not sent: words in a box, a ticked answer, an open sheet.
const midway = () =>
  sheet.open ||
  [...document.querySelectorAll('textarea, input[type="text"], input[type="search"], input:not([type])')].some((box) => box.value.trim()) ||
  !!document.querySelector('form.ask input:checked');

function bar(version) {
  if (document.getElementById('updated')) return;
  const made = h('div', { id: 'updated', role: 'status' }, h('span', {}, h('b', {}, `flare0 ${version} is on your Mac now.`), ' Refresh to use it here.'), h('button', { class: 'primary', type: 'button', onclick: refresh }, 'Refresh'));
  (document.getElementById('reconnect') ?? document.getElementById('looking') ?? document.getElementById('skip')).after(made);
  // Screens with a bar of their own that sticks to the top leave room for these.
  document.body.style.setProperty('--banner', `${made.offsetHeight + (document.getElementById('reconnect')?.offsetHeight ?? 0)}px`);
}

const ASK_MS = 60_000;

export function watchForNewer() {
  onNewer((version) => {
    if (leaving) return;
    if (midway()) bar(version);
    else refresh();
  });
  // A page that sits still asks nothing, and so would hear nothing. It asks when it comes back
  // into view, which is when a Home Screen app is opened again, and now and then while in view.
  const ask = () => {
    if (document.visibilityState === 'visible' && !leaving) api('GET', '/session').catch(() => {});
  };
  document.addEventListener('visibilitychange', ask);
  window.addEventListener('pageshow', ask);
  window.addEventListener('online', ask);
  setInterval(ask, ASK_MS);
}
