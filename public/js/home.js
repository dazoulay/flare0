// What the two home screens (Inbox and Projects) and the side panel share: how a project is
// drawn in a list, which Inbox group it belongs to, and the floating tab bar.

import { glyph, h } from './dom.js';
import { pref } from './format.js';
import { versionTag } from './session.js';
import { createSheet } from './sheets.js';

// What was last loaded, kept so a screen can draw at once on the way back to it and catch up after.
export const recent = { projects: null, settings: null, project: new Map() };

// Sixteen tints spread around the colour wheel, all deep enough for a white letter to read on.
const TINTS = ['#4fa894', '#d98558', '#6b8cee', '#a97bdb', '#d3a13f', '#d76a8b', '#4f9fcf', '#79ab62', '#e0685a', '#3fb1b5', '#8a7cf0', '#c9783f', '#5b9e6f', '#c86bc0', '#5f7fd6', '#b3924a'];

// A project's letter tile. Its colour is its place in the order projects were made, so no two
// share one until all sixteen are in use.
// An app with an icon of its own shows that instead; the letter stays underneath in case it fails to load.
export function avatar(project, mini = false) {
  const tile = h('span', { class: mini ? 'avatar mini' : 'avatar', style: `--tint: ${TINTS[(project.tint ?? 0) % TINTS.length]}`, 'aria-hidden': 'true' }, [...project.name.trim()][0] ?? '?');
  if (project.icon) {
    const picture = h('img', { src: `/api/projects/${project.id}/icon?v=${project.icon}`, alt: '', loading: 'lazy' });
    picture.addEventListener('error', () => (picture.remove(), tile.classList.remove('pictured')));
    picture.addEventListener('load', () => tile.classList.add('pictured'));
    tile.append(picture);
  }
  return tile;
}

// "3m", "2h", "5d": how long ago, short enough for the end of a row.
export function brief(iso) {
  if (!iso) return '';
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

// When each project was last looked at on this device, which is what makes finished work "Done"
// until you open it. Kept per device, since "have I seen this" is about the person holding it.
function readSeen() {
  try {
    return JSON.parse(pref.get('seen', 'null'));
  } catch {
    return null;
  }
}
export function markSeen(id) {
  pref.set('seen', JSON.stringify({ ...(readSeen() ?? {}), [id]: new Date().toISOString() }));
}
// On a device's first visit everything counts as seen, so the Inbox does not open full of old news.
export function seenFor(projects) {
  let seen = readSeen();
  if (!seen) {
    seen = Object.fromEntries(projects.map((project) => [project.id, new Date().toISOString()]));
    pref.set('seen', JSON.stringify(seen));
  }
  return seen;
}

// Where a project belongs in the Inbox, and the few words that say why.
export function stateOf(project, seen) {
  const unseen = !!project.last && project.last.at > (seen[project.id] ?? project.created_at ?? '');
  if (project.status === 'error') return { group: 'needs', note: 'Setup failed' };
  if (project.status === 'creating') return { group: 'working', note: 'Setting up' };
  if (project.busy) return { group: 'working', note: project.phase === 'plan' ? 'Thinking' : 'Working' };
  if (project.last?.status === 'error' && unseen) return { group: 'needs', note: 'Last step failed' };
  if (project.preview?.problem) return { group: 'needs', note: 'App error' };
  if (project.phase === 'plan') return { group: 'needs', note: 'Your answer needed' };
  return { group: unseen ? 'done' : 'idle', note: null };
}

// Where the app lives, in a couple of words.
export function hosting(project) {
  if (project.phase === 'plan') return 'Planning';
  if (!project.url) return 'On this machine';
  const host = project.url.replace(/^https?:\/\//, '');
  return project.undeployed ? `${host} · changes pending` : host;
}

export const needsCount = (projects) => {
  const seen = seenFor(projects);
  return projects.filter((project) => stateOf(project, seen).group === 'needs').length;
};

// The round buttons at the top right of a home screen.
export const heroBar = () =>
  h(
    'div',
    { class: 'hero-bar' },
    h('a', { class: 'brand', href: '#inbox', 'aria-label': 'flare0, home' }, h('img', { src: '/icon.svg', alt: '' }), 'flare0', versionTag()),
    h('div', { class: 'pillbar' }, h('button', { type: 'button', 'aria-label': 'New project', title: 'New project', onclick: createSheet }, glyph('plus')), h('a', { href: '#settings', 'aria-label': 'Settings', title: 'Settings' }, glyph('gear'))),
  );

const tabs = document.getElementById('tabs');
let tabsDrawn = '';
export function drawTabs(current, needs = 0) {
  tabs.hidden = !current;
  if (!current) return;
  // Redrawn only when something changed, so the keyboard is not thrown off it every few seconds.
  if (tabsDrawn === `${current}:${needs}`) return;
  tabsDrawn = `${current}:${needs}`;
  const tab = (name, label, icon) =>
    h('a', { href: `#${name}`, 'aria-current': current === name ? 'page' : null }, glyph(icon, true), label, name === 'inbox' && needs ? h('span', { class: 'badge' }, String(needs), h('span', { class: 'sr' }, ' need you')) : null);
  tabs.replaceChildren(tab('inbox', 'Inbox', 'inbox'), tab('projects', 'Projects', 'grid'));
}
