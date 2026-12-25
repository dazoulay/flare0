// Home: every project sorted by what it needs from you. What is running first, then what
// waits on you, then finished work you have not looked at, then the rest.

import { api } from '../api.js';
import { announce, glyph, h, setTitle, swap, view } from '../dom.js';
import { avatar, brief, drawTabs, heroBar, hosting, recent, seenFor, stateOf } from '../home.js';
import { nav } from '../nav.js';
import { createSheet } from '../sheets.js';

const GROUPS = [['working', 'Working'], ['needs', 'Needs you'], ['done', 'Done'], ['idle', 'Idle']];
const REFRESH_MS = 4000;

function row(project, state) {
  const mark = state.group === 'needs' ? h('span', { class: 'chip needs' }, 'Needs you') : state.group === 'working' ? h('span', { class: 'spin', role: 'img', 'aria-label': 'Working' }) : state.group === 'done' ? h('span', { class: 'unread', role: 'img', 'aria-label': 'New' }) : null;
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'item', href: `#project-${project.id}` },
      avatar(project),
      h('span', { class: 'lines' }, h('span', { class: 'head' }, h('span', { class: 'name' }, project.name), project.last?.prompt ? h('span', { class: 'snippet' }, project.last.prompt) : null), h('span', { class: 'sub' }, state.group === 'needs' ? state.note : state.note ? `${state.note} · ${hosting(project)}` : hosting(project))),
      // A row that needs you says so in place of the time, which matters less than the ask.
      h('span', { class: 'tail' }, mark, state.group === 'needs' ? null : h('span', {}, brief(project.last?.at ?? project.last_worked_at), h('span', { class: 'sr' }, ' ago')), glyph('chevron')),
    ),
  );
}

export async function inboxView(my) {
  // The screen is drawn at once with what was last known, then brought up to date.
  let projects = recent.projects ?? [];
  let loaded = !!recent.projects;

  const search = h('input', { type: 'search', placeholder: 'Jump to a project…', 'aria-label': 'Jump to a project', autocomplete: 'off' });
  const groups = h('div', {});

  let drawn = null;
  function draw() {
    const seen = seenFor(projects);
    const wanted = search.value.trim().toLowerCase();
    const shown = projects.filter((project) => !wanted || project.name.toLowerCase().includes(wanted) || (project.last?.prompt ?? '').toLowerCase().includes(wanted));
    const states = new Map(shown.map((project) => [project.id, stateOf(project, seen)]));
    drawTabs('inbox', projects.filter((project) => stateOf(project, seen).group === 'needs').length);
    if (!loaded) return (drawn = null), groups.replaceChildren();
    if (!projects.length) return (drawn = null), groups.replaceChildren(h('p', { class: 'empty' }, 'Nothing here yet. Start a project by saying what you want to make.'), h('button', { class: 'primary big', type: 'button', onclick: createSheet }, 'New project'));
    if (!shown.length) return (drawn = null), groups.replaceChildren(h('p', { class: 'empty' }, `No project matches “${search.value.trim()}”.`));
    // Left as it is when nothing changed, so a screen reader or the Tab key keeps its place in the list.
    const key = JSON.stringify(shown.map((project) => [project.id, project.name, project.last?.prompt, states.get(project.id), hosting(project), brief(project.last?.at ?? project.last_worked_at), project.icon]));
    if (key === drawn) return;
    drawn = key;
    swap(
      groups,
      GROUPS.flatMap(([key, label]) => {
        const members = shown.filter((project) => states.get(project.id).group === key);
        return members.length ? [h('h2', { class: 'group-label' }, label), h('ul', { class: 'group' }, members.map((project) => row(project, states.get(project.id))))] : [];
      }),
    );
  }
  search.addEventListener('input', () => {
    draw();
    const found = groups.querySelectorAll('a.item').length;
    announce(search.value.trim() ? `${found} ${found === 1 ? 'project matches' : 'projects match'}` : '');
  });
  // Enter opens the first match, so jumping to a project is a few letters and a key.
  search.addEventListener('keydown', (event) => {
    const first = event.key === 'Enter' && groups.querySelector('a.item');
    if (first) location.hash = first.getAttribute('href');
  });

  // Says which accounts are still to be connected; empty and out of the way when none are.
  const banner = h('a', { class: 'banner', href: '#settings-accounts', hidden: true });
  const drawBanner = (settings) => {
    const missing = settings ? [!settings.github.configured && 'GitHub', !settings.cloudflare.configured && 'Cloudflare'].filter(Boolean) : [];
    banner.hidden = !missing.length;
    banner.replaceChildren(h('span', {}, 'Apps stay on this machine'), h('b', {}, `Connect ${missing.join(' & ')}`));
  };
  drawBanner(recent.settings);
  view.classList.remove('split');
  view.classList.add('home');
  setTitle('Inbox');
  view.replaceChildren(
    ...[
      heroBar(),
      h('h1', { class: 'hero' }, 'Inbox'),
      banner,
      h('div', { class: 'search' }, glyph('search'), search),
      groups,
    ].filter(Boolean),
  );
  draw();

  // Only the list is redrawn as things change, so a search being typed is left alone.
  const poll = async () => {
    try {
      const latest = await api('GET', '/projects?sort=recent');
      if (!nav.isCurrent(my)) return;
      projects = recent.projects = latest;
      loaded = true;
      draw();
    } catch (err) {
      // Nothing to show at all is worth saying; a missed update on a drawn screen is not.
      if (!loaded && nav.isCurrent(my)) groups.replaceChildren(h('p', { class: 'error' }, err.message));
    }
    if (nav.isCurrent(my)) nav.later(poll, REFRESH_MS);
  };
  api('GET', '/settings').then((settings) => ((recent.settings = settings), nav.isCurrent(my) && drawBanner(settings))).catch(() => {});
  await poll();
}
