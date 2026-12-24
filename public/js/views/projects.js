// Every project, grouped by where it runs: on the internet, or only on this machine.

import { api } from '../api.js';
import { glyph, h, setTitle, swap, view } from '../dom.js';
import { ago, pref } from '../format.js';
import { avatar, drawTabs, heroBar, needsCount, recent, seenFor, stateOf } from '../home.js';
import { nav } from '../nav.js';
import { createSheet } from '../sheets.js';

const REFRESH_MS = 4000;

function row(project, state) {
  const mark = state.group === 'needs' ? h('span', { class: 'count' }, h('span', { 'aria-hidden': 'true' }, '1'), h('span', { class: 'sr' }, 'Needs you')) : state.group === 'working' ? h('span', { class: 'spin', role: 'img', 'aria-label': 'Working' }) : state.group === 'done' ? h('span', { class: 'unread', role: 'img', 'aria-label': 'New' }) : null;
  const where = project.url ? project.url.replace(/^https?:\/\//, '') + (project.undeployed ? ' · changes pending' : '') : project.phase === 'plan' ? 'Planning' : 'Not deployed';
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'item', href: `#project-${project.id}` },
      avatar(project),
      h('span', { class: 'lines' }, h('span', { class: 'head' }, h('span', { class: 'name' }, project.name)), h('span', { class: 'sub' }, `${state.note ?? where} · ${ago(project.last_worked_at)}`)),
      h('span', { class: 'tail' }, mark, glyph('chevron')),
    ),
  );
}

export async function projectsView(my) {
  // Drawn at once with what was last known, then brought up to date.
  let projects = recent.projects ?? [];
  let loaded = !!recent.projects;
  const inOrder = (list) => (pref.get('sort', 'recent') === 'name' ? [...list].sort((x, y) => x.name.localeCompare(y.name)) : list);
  projects = inOrder(projects);
  const groups = h('div', {});

  let drawn = null;
  function draw() {
    const sort = pref.get('sort', 'recent');
    const seen = seenFor(projects);
    drawTabs('projects', needsCount(projects));
    if (!loaded) return (drawn = null), groups.replaceChildren();
    if (!projects.length) return (drawn = null), groups.replaceChildren(h('p', { class: 'empty' }, 'No projects yet. Start one by saying what you want to make.'), h('button', { class: 'primary big', type: 'button', onclick: createSheet }, 'New project'));
    const sortButton = (value, label) => h('button', { type: 'button', 'aria-pressed': String(sort === value), onclick: () => (pref.set('sort', value), reload()) }, label);
    const sorter = projects.length > 1 ? h('div', { class: 'segmented', role: 'group', 'aria-label': 'Sort' }, sortButton('recent', 'Recent'), sortButton('name', 'A–Z')) : null;
    const sections = [['Live', projects.filter((project) => project.url)], ['On this machine', projects.filter((project) => !project.url)]].filter(([, members]) => members.length);
    const key = JSON.stringify([sort, projects.map((project) => [project.id, project.name, project.url, project.undeployed, project.phase, stateOf(project, seen), ago(project.last_worked_at), project.icon])]);
    if (key === drawn) return;
    drawn = key;
    swap(groups, sections.flatMap(([label, members], at) => [h('h2', { class: 'group-label' }, label, at === 0 ? sorter : null), h('ul', { class: 'group' }, members.map((project) => row(project, stateOf(project, seen))))]));
  }

  async function reload() {
    try {
      const latest = await api('GET', `/projects?sort=${pref.get('sort', 'recent')}`);
      if (!nav.isCurrent(my)) return;
      projects = latest;
      if (pref.get('sort', 'recent') !== 'name') recent.projects = latest;
      loaded = true;
      draw();
    } catch (err) {
      if (!loaded && nav.isCurrent(my)) groups.replaceChildren(h('p', { class: 'error' }, err.message));
    }
    if (nav.isCurrent(my)) nav.later(reload, REFRESH_MS);
  }

  view.classList.remove('split');
  view.classList.add('home');
  setTitle('Projects');
  view.replaceChildren(heroBar(), h('h1', { class: 'hero' }, 'Projects'), groups);
  draw();
  await reload();
}
