// On a phone that reached flare0 by its permanent address, suggests keeping flare0 on the Home
// Screen and shows the steps for that phone. Never on a temporary address: an icon made from one
// stops working the next time flare0 starts.

import { h, openSheet, sheet } from './dom.js';
import { pref } from './format.js';

// Android's own "install" offer, kept for the button in the sheet when the browser makes one.
let install = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  install = event;
});

const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const touch = () => window.matchMedia('(pointer: coarse)').matches;
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const otherBrowser = /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);

// Whether this is a phone or tablet, in a browser tab, on the address that never changes.
export async function couldInstall() {
  if (installed() || !touch()) return false;
  try {
    const { permanent } = await (await fetch('/api/session')).json();
    return !!permanent && permanent === location.hostname;
  } catch {
    return false;
  }
}

function steps() {
  if (apple) {
    return [
      otherBrowser ? 'Tap the Share button: the square with an arrow pointing up, at the end of the address bar.' : 'Tap the Share button: the square with an arrow pointing up, at the bottom of Safari (at the top on an iPad).',
      ['Scroll down the list and tap ', h('b', {}, 'Add to Home Screen'), '.'],
      ['Tap ', h('b', {}, 'Add'), '. flare0 appears among your apps.'],
    ];
  }
  return [
    'Tap the menu: the three dots at the top right of your browser.',
    ['Tap ', h('b', {}, 'Add to Home screen'), ' (it may say ', h('b', {}, 'Install app'), ').'],
    ['Tap ', h('b', {}, 'Install'), ' or ', h('b', {}, 'Add'), '. flare0 appears among your apps.'],
  ];
}

export function homeScreenSheet() {
  const offer = install;
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, 'Add flare0 to your Home Screen'),
      h('p', { class: 'muted' }, 'It then opens like any app, filling the screen, and can notify you when Claude finishes or has a question. Your address never changes, so the icon keeps working.'),
      offer
        ? h('button', { class: 'primary big', type: 'button', onclick: () => (sheet.close(), offer.prompt(), (install = null)) }, 'Add to Home Screen')
        : h('ol', { class: 'howto' }, steps().map((step) => h('li', {}, step))),
      h('button', { class: offer ? '' : 'primary', type: 'button', onclick: () => sheet.close() }, offer ? 'Not now' : 'Got it'),
      h('p', { class: 'muted' }, 'You can find these steps again in Settings.'),
    ),
  );
}

// Said once, by itself, a moment after the first screen has drawn.
let asked = false;
export async function suggestHomeScreen() {
  if (asked || pref.get('home-screen', '') === 'seen') return;
  asked = true;
  if (!(await couldInstall())) return;
  setTimeout(() => {
    if (sheet.open || installed()) return (asked = false);
    pref.set('home-screen', 'seen');
    homeScreenSheet();
  }, 1200);
}
