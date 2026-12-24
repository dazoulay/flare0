// Bottom sheets that more than one screen opens.

import { api } from './api.js';
import { h, openSheet, sheet, submitting } from './dom.js';
import { ago } from './format.js';

// The model a new project starts on, unless another is picked.
const DEFAULT_MODEL = 'opus';
const MODELS = [['', 'Claude Code default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];

export function statusChip(project) {
  if (project.status === 'creating') return h('span', { class: 'chip work' }, 'Setting up…');
  if (project.status === 'error') return h('span', { class: 'chip bad' }, 'Setup failed');
  if (project.busy) return h('span', { class: 'chip work' }, project.phase === 'plan' ? 'Thinking…' : 'Working…');
  if (project.phase === 'plan') return h('span', { class: 'chip work' }, 'Planning');
  // Where the app is: only on this machine, on the internet, or on the internet but behind the code.
  if (!project.url) return h('span', { class: 'chip' }, 'Local only');
  return project.undeployed ? h('span', { class: 'chip work' }, 'Live · changes pending') : h('span', { class: 'chip ok' }, 'Live');
}

const option = (name, title, detail, checked) =>
  h('label', { class: 'choice' }, h('input', { type: 'checkbox', name, checked }), h('span', {}, title, h('small', {}, detail)));

export async function createSheet() {
  const settings = await api('GET', '/settings').catch(() => null);
  const missing = settings ? [!settings.github.configured && 'GitHub', !settings.cloudflare.configured && 'Cloudflare'].filter(Boolean) : [];
  const error = h('p', { class: 'error', role: 'alert' });
  const idea = h('textarea', { id: 'idea', name: 'idea', rows: 3, maxLength: 20000, placeholder: 'What do you want to make? Claude will plan it with you.' });
  const submit = h('button', { class: 'primary big', type: 'submit' }, 'Create project');
  idea.addEventListener('input', () => (submit.textContent = idea.value.trim() ? 'Start planning' : 'Create project'));

  const form = h(
    'form',
    { class: 'stack' },
    h('h2', {}, 'New project'),
    h('div', { class: 'field' }, h('label', { for: 'idea' }, 'Your idea'), idea),
    h('label', {}, 'Name (optional)', h('input', { type: 'text', name: 'name', maxLength: 60, placeholder: 'Blank: named from your idea', autocomplete: 'off' })),
    h(
      'details',
      {},
      h('summary', {}, 'More options'),
      h(
        'div',
        { class: 'stack' },
        option('database', 'Add a database', 'A Cloudflare D1 database for this app', false),
        h('label', {}, 'Model', h('select', { name: 'model' }, MODELS.map(([value, label]) => h('option', { value, selected: value === DEFAULT_MODEL }, label)))),
      ),
    ),
    h('p', { class: 'muted' }, missing.length ? `Starts right away on this machine. Connect ${missing.join(' and ')} in Settings whenever you want it saved and online.` : 'Starts on this machine, saved to a private GitHub repo. It goes on the internet when you press Deploy.'),
    error,
    submit,
  );
  form.addEventListener(
    'submit',
    submitting(form, error, async ({ name, database, model }) => {
      if (!name.trim() && !idea.value.trim()) throw new Error('Describe your idea, or give the project a name.');
      const project = await api('POST', '/projects', { name, database: database === 'on', model, idea: idea.value });
      sheet.close();
      location.hash = `project-${project.id}`;
    }),
  );
  openSheet(form);
  idea.focus();
}

// Jump straight from one project to another without going back to the list.
export async function switchSheet(currentId) {
  const projects = await api('GET', '/projects?sort=recent').catch(() => []);
  const go = (hash) => () => {
    sheet.close();
    location.hash = hash;
  };
  const pick = (project) =>
    h('li', {}, h('button', { class: `pick${project.id === currentId ? ' current' : ''}`, type: 'button', 'aria-current': project.id === currentId ? 'true' : null, onclick: go(`project-${project.id}`) }, h('span', { class: 'name' }, project.name), statusChip(project)));
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, 'Projects'),
      h('ul', { class: 'list' }, projects.map(pick)),
    ),
  );
}

// A project's conversations: start a new one, or go back to an earlier one. `changed` runs after either.
export async function chatsSheet(projectId, changed) {
  const chats = await api('GET', `/projects/${projectId}/conversations`).catch(() => []);
  const go = (method, body) => async () => {
    await api(method, `/projects/${projectId}/conversations`, body).catch(() => {});
    sheet.close();
    changed();
  };
  const pick = (chat) =>
    h(
      'li',
      {},
      h(
        'button',
        { class: `pick${chat.current ? ' current' : ''}`, type: 'button', 'aria-current': chat.current ? 'true' : null, onclick: go('PUT', { id: chat.id }) },
        h('span', { class: 'name' }, chat.title ?? 'New chat'),
        h('span', { class: 'muted' }, chat.last_at ? ago(chat.last_at) : 'empty'),
      ),
    );
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, 'Chats'),
      h('p', { class: 'muted' }, 'A new chat starts Claude fresh, which helps when a long one has drifted. The code and its notes carry over; earlier chats stay here to return to.'),
      h('button', { class: 'primary big', type: 'button', onclick: go('POST') }, h('span', { 'aria-hidden': 'true' }, '+ '), 'New chat'),
      h('ul', { class: 'list' }, chats.map(pick)),
    ),
  );
}

// Which Claude model works on a project, as "/model" chooses it in a terminal.
export function modelSheet(project, onChanged) {
  const error = h('p', { class: 'error', role: 'alert' });
  const choose = (value) => async () => {
    error.textContent = '';
    try {
      await api('PATCH', `/projects/${project.id}`, { model: value });
      sheet.close();
      onChanged(MODELS.find(([each]) => each === value)[1]);
    } catch (err) {
      error.textContent = err.message;
    }
  };
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, 'Model'),
      h('p', { class: 'muted' }, 'The Claude model that works on this project. A change applies from your next message.'),
      h('ul', { class: 'list' }, MODELS.map(([value, label]) => h('li', {}, h('button', { class: `pick${(project.model ?? '') === value ? ' current' : ''}`, type: 'button', 'aria-current': (project.model ?? '') === value ? 'true' : null, onclick: choose(value) }, h('span', { class: 'name' }, label), (project.model ?? '') === value ? h('span', { class: 'muted' }, 'In use') : null)))),
      error,
    ),
  );
}

export function renameSheet(project, onRenamed) {
  const error = h('p', { class: 'error', role: 'alert' });
  const name = h('input', { type: 'text', name: 'name', value: project.name, maxlength: 60, autocomplete: 'off', autofocus: true, 'aria-label': 'Project name' });
  const save = h('button', { class: 'primary big', type: 'submit' }, 'Rename');
  const form = h(
    'form',
    { class: 'stack' },
    h('h2', {}, 'Rename project'),
    h('p', { class: 'muted' }, 'Changes the name shown in flare0. The web address and GitHub repository keep the names they have.'),
    name,
    error,
    save,
    h('button', { type: 'button', onclick: () => sheet.close() }, 'Cancel'),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    save.disabled = true;
    error.textContent = '';
    try {
      await api('PATCH', `/projects/${project.id}`, { name: name.value });
      sheet.close();
      onRenamed();
    } catch (err) {
      error.textContent = err.message;
      save.disabled = false;
    }
  });
  openSheet(form);
  name.select();
}

export function deleteSheet(project, onDeleted) {
  const error = h('p', { class: 'error', role: 'alert' });
  const confirm = h('button', { class: 'danger solid big', type: 'button' }, 'Delete project');
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    error.textContent = '';
    try {
      await api('DELETE', `/projects/${project.id}`);
      sheet.close();
      onDeleted();
    } catch (err) {
      error.textContent = err.message;
      confirm.disabled = false;
    }
  });
  openSheet(
    h(
      'div',
      { class: 'stack' },
      h('h2', {}, `Delete ${project.name}?`),
      h('p', { class: 'muted' }, 'This deletes its Worker, database and every other Cloudflare resource it created, plus the copy on this machine. The GitHub repo is kept.'),
      error,
      confirm,
      h('button', { autofocus: true, onclick: () => sheet.close() }, 'Cancel'),
    ),
  );
}
