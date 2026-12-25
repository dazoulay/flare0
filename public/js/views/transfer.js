// Settings, Move projects: writing projects to a file, and bringing in the ones in a file made by
// another flare0. Both are done on the Mac itself, where the file is.

import { api } from '../api.js';
import { h, openSheet, sheet, submitting, toast } from '../dom.js';
import { nav } from '../nav.js';

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const notes = (list) => (list?.length ? h('ul', { class: 'muted notes' }, list.map((note) => h('li', {}, note))) : null);

// What the last export or import came to, or how far along the one under way is.
function outcome(job) {
  if (!job) return null;
  if (job.state === 'running') return h('p', { class: 'muted', role: 'status' }, job.step);
  if (job.state === 'error') return h('p', { class: 'error', role: 'alert' }, job.error);
  const { result } = job;
  const left = result.skipped?.length ? h('div', { class: 'stack' }, h('p', {}, h('b', {}, 'Left out')), h('ul', { class: 'muted notes' }, result.skipped.map((entry) => h('li', {}, h('b', {}, entry.name), ': ', entry.why)))) : null;
  if (job.kind === 'export') {
    return h(
      'div',
      { class: 'stack', role: 'status' },
      h('p', {}, h('b', {}, `Saved ${plural(result.projects.length, 'project')}`), h('br'), h('span', { class: 'muted' }, result.file)),
      h('ul', { class: 'muted notes' }, result.projects.map((project) => h('li', {}, h('b', {}, project.name), `: ${plural(project.turns, 'message')}, ${plural(project.attachments, 'attached file')}`, notes(project.notes)))),
      left,
      h('p', { class: 'muted' }, 'The file holds conversations and attached files, so give it only to the person it is for. It holds no password, token or key. They bring it in from Settings in their flare0.'),
    );
  }
  return h(
    'div',
    { class: 'stack', role: 'status' },
    h('p', {}, h('b', {}, result.imported.length ? `Brought in ${plural(result.imported.length, 'project')}` : 'Nothing was brought in')),
    result.imported.length ? h('ul', { class: 'notes' }, result.imported.map((project) => h('li', {}, h('a', { href: `#project-${project.id}` }, project.name), notes(project.notes)))) : null,
    left,
    result.imported.length ? h('p', { class: 'muted' }, 'None of them is on the internet from here yet. Open each one and look under Hosting to go live.') : null,
  );
}

const ticks = (projects, usable = () => true) =>
  h(
    'div',
    { class: 'stack', role: 'group', 'aria-label': 'Projects' },
    projects.map((project) =>
      h(
        'label',
        { class: 'choice' },
        h('input', { type: 'checkbox', name: 'slug', value: project.slug, checked: usable(project), disabled: !usable(project) }),
        h('span', {}, project.name, h('small', {}, project.detail)),
      ),
    ),
  );
const ticked = (form) => [...form.querySelectorAll('input[name=slug]:checked')].map((input) => input.value);

export function moveCard(status, my) {
  const shown = h('div', { class: 'stack' });
  const buttons = h('div', { class: 'actions' });
  let job = status.job;

  const draw = () => {
    const busy = job?.state === 'running';
    buttons.replaceChildren(h('button', { type: 'button', disabled: busy, onclick: exportSheet }, 'Export projects…'), h('button', { type: 'button', disabled: busy, onclick: () => importSheet() }, 'Import projects…'));
    shown.replaceChildren(...[outcome(job)].filter(Boolean));
  };
  // Looks again every second while something is under way, for as long as Settings is open.
  const follow = async () => {
    while (job?.state === 'running' && nav.isCurrent(my)) {
      await new Promise((done) => setTimeout(done, 1000));
      job = (await api('GET', '/transfer').catch(() => ({ job }))).job;
      if (nav.isCurrent(my)) draw();
    }
  };
  const started = (next) => {
    job = next.job;
    sheet.close();
    draw();
    follow();
  };

  async function exportSheet() {
    const projects = (await api('GET', '/projects?sort=name').catch(() => [])).filter((project) => project.status === 'ready');
    if (!projects.length) return toast('There are no projects to export yet');
    const error = h('p', { class: 'error', role: 'alert' });
    const usable = (project) => !!project.repo_full_name;
    const form = h(
      'form',
      { class: 'stack' },
      h('h2', {}, 'Export projects'),
      h('p', { class: 'muted' }, 'Writes one file to take to another Mac with flare0. It holds each project’s conversations, what Claude remembers of it and the files attached in its chats. The code is not in the file: it is fetched from GitHub when the file is brought in.'),
      ticks(projects.map((project) => ({ ...project, detail: !usable(project) ? 'Its code is not on GitHub yet' : project.unsaved ? 'Its latest changes are not on GitHub yet' : (project.url ?? 'Not on the internet') })), usable),
      status.choose ? null : h('label', {}, 'Save as', h('input', { type: 'text', name: 'path', value: status.suggested, autocomplete: 'off', spellcheck: false })),
      error,
      h('button', { class: 'primary big', type: 'submit' }, status.choose ? 'Choose where to save…' : 'Export'),
    );
    form.addEventListener(
      'submit',
      submitting(form, error, async ({ path }) => {
        const slugs = ticked(form);
        if (!slugs.length) throw new Error('Tick at least one project');
        const next = await api('POST', '/transfer/export', { slugs, ...(path ? { path } : {}) });
        if (!next.cancelled) started(next);
      }),
    );
    openSheet(form);
  }

  // Without the Mac's own panel to pick a file with, its path is asked for first.
  async function importSheet(path) {
    if (!status.choose && !path) {
      const error = h('p', { class: 'error', role: 'alert' });
      const ask = h('form', { class: 'stack' }, h('h2', {}, 'Import projects'), h('label', {}, 'The file of projects', h('input', { type: 'text', name: 'path', placeholder: '~/Desktop/flare0-projects.flare0projects', autocomplete: 'off', spellcheck: false, autofocus: true })), error, h('button', { class: 'primary big', type: 'submit' }, 'Open'));
      ask.addEventListener('submit', submitting(ask, error, ({ path }) => importSheet(path)));
      return openSheet(ask);
    }
    let found;
    try {
      found = await api('POST', '/transfer/open', path ? { path } : {});
    } catch (err) {
      if (path) throw err;
      return toast(err.message);
    }
    if (found.cancelled) return;
    const error = h('p', { class: 'error', role: 'alert' });
    const fresh = found.projects.filter((project) => !project.here);
    const submit = h('button', { class: 'primary big', type: 'submit', disabled: !fresh.length || !found.github }, 'Bring them in');
    const owner = h('input', { type: 'text', name: 'owner', value: found.owners[0] ?? '', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, required: true });
    // Set as an attribute: the property of the same name can only be read.
    owner.setAttribute('list', 'transfer-owners');
    const form = h(
      'form',
      { class: 'stack' },
      h('h2', {}, 'Import projects'),
      h('p', { class: 'muted' }, `${found.file}${found.exportedAt ? `, made ${new Date(found.exportedAt).toLocaleDateString()}` : ''}. Each project gets a folder of its own in ${found.folder}.`),
      ticks(found.projects.map((project) => ({ ...project, detail: project.here ? 'A project with this name is already here' : `${plural(project.turns, 'message')} · repository ${project.repo}` })), (project) => !project.here),
      found.projects.flatMap((project) => project.notes).length ? notes(found.projects.flatMap((project) => project.notes.map((note) => `${project.name}: ${note}`))) : null,
      h(
        'label',
        {},
        'Whose repositories on GitHub',
        owner,
        h('datalist', { id: 'transfer-owners' }, found.owners.map((owner) => h('option', { value: owner }))),
      ),
      h('p', { class: 'muted' }, 'The code of each project is fetched from GitHub: from a repository with the name shown above, belonging to this person or organisation. Your GitHub sign-in must be able to see it.'),
      found.github ? null : h('p', { class: 'error' }, 'Connect GitHub above first.'),
      h('p', { class: 'muted' }, 'Bring in a file only from someone you trust: it carries their conversations with Claude, which Claude will go on from. Nothing is put on the internet, and nothing is sent to GitHub, until you say so in each project.'),
      error,
      submit,
    );
    form.addEventListener(
      'submit',
      submitting(form, error, async ({ owner }) => {
        const slugs = ticked(form);
        if (!slugs.length) throw new Error('Tick at least one project');
        started(await api('POST', '/transfer/import', { owner, slugs }));
      }),
    );
    openSheet(form);
  }

  draw();
  follow();
  return h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'Move projects'),
    h('p', { class: 'muted' }, 'Take your projects to another Mac with flare0, or bring in projects from one, with their conversations.'),
    buttons,
    shown,
  );
}
