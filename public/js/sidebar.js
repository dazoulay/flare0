// On a wide screen the way around sits in a panel down the left side: a switch between the inbox
// and the plain list of projects, with every project one click away. On a phone the panel does not exist and the tab bar does that job.

import { glyph, h, swap } from './dom.js';
import { ago, pref } from './format.js';
import { avatar, seenFor, stateOf } from './home.js';
import { session, versionTag } from './session.js';
import { createSheet } from './sheets.js';

const side = document.getElementById('side');
const wide = window.matchMedia('(min-width: 60rem)');
const REFRESH_MS = 4000;
let timer = null;
let drawn = '';

const currentId = () => (location.hash.startsWith('#project-') ? location.hash.slice('#project-'.length) : null);

// The panel stays as it was left: folded away only when its button is pressed, and until it is
// pressed again, whichever project is opened meanwhile. Remembered on this device.
const collapsed = () => !!currentId() && pref.get('side', 'open') === 'closed';
function toggle() {
  pref.set('side', collapsed() ? 'open' : 'closed');
  drawn = '';
  refreshSidebar();
}

const GROUPS = [['working', 'Working'], ['needs', 'Needs you'], ['done', 'Done'], ['idle', 'Idle']];
// Which list the panel shows: the inbox (projects grouped by what they need from you) unless
// the plain list of projects was chosen. Remembered on this device.
const mode = () => (pref.get('side-view', 'inbox') === 'projects' ? 'projects' : 'inbox');
const order = () => (mode() === 'projects' && pref.get('sort', 'recent') === 'name' ? 'name' : 'recent');

function draw(projects) {
  const here = currentId();
  const page = location.hash.slice(1) || 'inbox';
  const showing = mode();
  const sort = pref.get('sort', 'recent');
  const seen = seenFor(projects);
  const states = projects.map((project) => stateOf(project, seen));
  document.body.classList.toggle('side-collapsed', collapsed());
  // Redrawn only when something changed, so a list you are scrolling or hovering stays still.
  const key = JSON.stringify([location.hash, collapsed(), showing, sort, projects.map((p, at) => [p.id, p.name, ago(p.last_worked_at), states[at].group, states[at].note])]);
  if (key === drawn) return;
  drawn = key;

  const needs = states.filter((state) => state.group === 'needs').length;
  const mark = (state) => (state.group === 'needs' ? h('span', { class: 'mark-needs', role: 'img', 'aria-label': 'Needs you' }) : state.group === 'working' ? h('span', { class: 'spin', role: 'img', 'aria-label': 'Working' }) : state.group === 'done' ? h('span', { class: 'unread', role: 'img', 'aria-label': 'New' }) : null);
  const item = (project, at) =>
    h('li', {}, h('a', { class: `pick${project.id === here ? ' current' : ''}`, href: `#project-${project.id}`, 'aria-current': project.id === here ? 'page' : null }, avatar(project, true), h('span', { class: 'grow' }, h('span', { class: 'name' }, project.name), h('span', { class: 'when' }, (showing === 'inbox' && states[at].note) || `Worked on ${ago(project.last_worked_at)}`)), mark(states[at])));
  const choose = (name, value, current, label, extra) => h('button', { type: 'button', 'aria-pressed': String(current === value), onclick: () => (pref.set(name, value), refreshSidebar()) }, label, extra);

  let list;
  if (!projects.length) list = h('p', { class: 'muted grow' }, 'No projects yet.');
  else if (showing === 'inbox') {
    // The same groups as the Inbox screen: what is running first, the quiet ones last.
    list = h(
      'div',
      { class: 'grow' },
      GROUPS.flatMap(([group, label]) => {
        const members = projects.map((project, at) => [project, at]).filter(([, at]) => states[at].group === group);
        return members.length ? [h('h2', { class: 'label' }, label, h('span', {}, h('span', { class: 'sr' }, ': '), String(members.length))), h('ul', { class: 'list' }, members.map(([project, at]) => item(project, at)))] : [];
      }),
    );
  } else {
    list = h(
      'div',
      { class: 'grow' },
      projects.length > 1 ? h('div', { class: 'label' }, 'Sort', h('div', { class: 'segmented', role: 'group', 'aria-label': 'Sort' }, choose('sort', 'recent', sort, 'Recent'), choose('sort', 'name', sort, 'A–Z'))) : null,
      h('ul', { class: 'list' }, projects.map(item)),
    );
  }

  swap(
    side,
    h(
      'div',
      { class: 'top' },
      h('a', { class: 'brand', href: '#inbox' }, h('img', { src: '/icon.svg', alt: '' }), 'flare0', versionTag()),
      here && h('button', { class: 'toggle', type: 'button', 'aria-expanded': String(!collapsed()), 'aria-label': collapsed() ? 'Show the panel' : 'Hide the panel', title: collapsed() ? 'Show the panel' : 'Hide the panel', onclick: toggle }, collapsed() ? '☰' : '«'),
    ),
    h('button', { class: 'primary', type: 'button', onclick: createSheet }, 'New project'),
    h(
      'div',
      { class: 'segmented wide views', role: 'group', 'aria-label': 'What to list' },
      choose('side-view', 'inbox', showing, 'Inbox', needs ? h('span', { class: 'badge' }, String(needs), h('span', { class: 'sr' }, ' need you')) : null),
      choose('side-view', 'projects', showing, 'Projects'),
    ),
    list,
    h('a', { class: `pick${page.startsWith('settings') ? ' current' : ''}`, href: '#settings', 'aria-current': page.startsWith('settings') ? 'page' : null }, glyph('gear'), h('span', { class: 'grow' }, 'Settings')),
  );
}

// Called on every screen change, and then keeps itself current while the panel is showing.
export async function refreshSidebar() {
  clearTimeout(timer);
  document.body.classList.toggle('side-collapsed', collapsed());
  if (!wide.matches) return document.body.classList.remove('with-side');
  try {
    // Plain fetch: when signed out this should stay quiet and leave the sign-in screen alone.
    const res = await fetch(`/api/projects?sort=${order()}`);
    if (!res.ok) throw new Error();
    draw(await res.json());
    document.body.classList.add('with-side');
  } catch {
    document.body.classList.remove('with-side');
  }
  timer = setTimeout(refreshSidebar, REFRESH_MS);
}

wide.addEventListener('change', refreshSidebar);
