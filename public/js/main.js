import { api, onUnauthorized } from './api.js';
import { focusHeading, h, holdFocus, scrollPage, sheet, toast, view } from './dom.js';
import { drawTabs } from './home.js';
import { suggestHomeScreen } from './homescreen.js';
import { nav } from './nav.js';
import './panels.js';
import { startWorker } from './push.js';
import { checkConnections, hideConnections } from './reconnect.js';
import { watchForNewer } from './refresh.js';
import { session } from './session.js';
import { refreshSidebar } from './sidebar.js';
import { inboxView } from './views/inbox.js';
import { loginView } from './views/login.js';
import { projectView } from './views/project.js';
import { projectsView } from './views/projects.js';
import { settingsView } from './views/settings.js';
import { welcomeView } from './views/welcome.js';

// The address after # picks the screen: #inbox (home), #projects, #project-<id> or #settings
// (#settings-accounts and the like open Settings on one of its tabs).
let shown = null; // the address last drawn; null until the first screen
async function route() {
  const my = nav.begin();
  // A phone that scanned the code on the Mac's screen arrives with a one-time pass in its address.
  if (location.hash.startsWith('#join=')) {
    const join = location.hash.slice('#join='.length);
    history.replaceState(null, '', location.pathname);
    await api('POST', '/login', { join }).catch((err) => toast(err.message));
    session.info = null;
  }
  const info = await session.load();
  if (!nav.isCurrent(my)) return;
  lookAroundBar(info.lookAround);
  // In the Mac app nothing else is offered until the welcome has been finished once.
  if (info.welcome) hideConnections();
  else if (info.authenticated) {
    checkConnections();
    suggestHomeScreen();
  }
  if (info.welcome) return welcomeView(my).catch((err) => view.replaceChildren(h('h1', {}, 'flare0'), h('p', { class: 'error', role: 'alert' }, err.message), h('button', { onclick: route }, 'Try again')));
  const hash = location.hash.slice(1);
  // A screen drawn again in place keeps the keyboard where it was; a new screen is read from its heading.
  const moved = shown !== null && hash !== shown;
  const first = shown === null;
  shown = hash;
  const restore = moved || first ? null : holdFocus(view);
  if (sheet.open) sheet.close();
  scrollPage(0);
  // Each screen sets its own layout as it draws, so the screen being left keeps its shape until then.
  // The floating tab bar belongs to the two home screens, which draw it themselves.
  if (hash.startsWith('project-') || hash.startsWith('settings')) drawTabs(null);
  refreshSidebar();
  try {
    if (hash.startsWith('project-')) await projectView(hash.slice('project-'.length), my);
    else if (hash.startsWith('settings')) await settingsView(my, hash.split('-')[1] ?? null);
    else if (hash === 'projects') await projectsView(my);
    else await inboxView(my);
  } catch (err) {
    if (nav.isCurrent(my)) view.classList.remove('split', 'home'), view.replaceChildren(h('h1', {}, 'flare0'), h('p', { class: 'error', role: 'alert' }, err.message), h('button', { onclick: route }, 'Try again'));
  }
  if (!nav.isCurrent(my) || first) return;
  if (moved || !restore()) {
    // Left alone if the keyboard is already at work in the new screen, such as in its search box.
    const active = document.activeElement;
    if (moved && active && active !== view && view.contains(active)) return;
    focusHeading();
  }
}

// A "look around" copy says so on every screen, with the way back to the real flare0.
function lookAroundBar(back) {
  if (!back || document.getElementById('looking')) return;
  document.body.classList.add('looking');
  document.body.prepend(h('div', { id: 'looking', role: 'note' }, h('span', {}, h('b', {}, 'You are looking around.'), ' Claude, GitHub and Cloudflare are pretend here, and nothing you make is kept.'), h('a', { class: 'button primary small', href: `${back}#setup` }, 'Set up flare0')));
}

// The first thing the Tab key reaches: a way past the project list to the screen itself.
document.getElementById('skip').addEventListener('click', focusHeading);

nav.setRouter(route);
onUnauthorized(loginView);
watchForNewer();
window.addEventListener('hashchange', route);
route();
startWorker();

// On an iPhone, leaving the app with the keyboard up can leave the screen measured as if the
// keyboard were still there, so the message bar floats mid-screen. The keyboard is put away on
// the way out, and on the way back the page is nudged so the phone measures the screen again.
function settle() {
  const y = window.scrollY;
  window.scrollTo(0, y + 1);
  requestAnimationFrame(() => window.scrollTo(0, y));
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) matchMedia('(pointer: coarse)').matches && document.activeElement?.blur?.();
  else settle();
});
window.addEventListener('pageshow', settle);
// The keyboard takes a moment to slide away after a field is left.
document.addEventListener('focusout', () => setTimeout(() => document.activeElement?.matches?.('input, textarea, select') || settle(), 300));
