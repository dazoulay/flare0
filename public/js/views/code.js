import { api } from '../api.js';
import { h, openSheet } from '../dom.js';

// One line of a diff, coloured by what happened to it.
const diffLine = (line) => h('span', { class: line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : line.startsWith('@@') || line.startsWith('diff ') ? 'hunk' : null }, `${line}\n`);

// Shows what one turn changed.
export async function changesSheet(projectId, run) {
  const body = h('pre', { class: 'code diff', role: 'region', 'aria-label': 'The changes', tabindex: '0' }, 'Loading…');
  openSheet(h('div', { class: 'stack' }, h('h2', {}, 'What changed'), h('p', { class: 'muted' }, (run.prompt ?? '').split('\n')[0]), body));
  try {
    const { diff } = await api('GET', `/projects/${projectId}/changes?run=${encodeURIComponent(run.id)}`);
    body.replaceChildren(...(diff.trim() ? diff.split('\n').map(diffLine) : ['No files changed.']));
  } catch (err) {
    body.textContent = err.message;
  }
}

async function fileSheet(projectId, path) {
  const body = h('pre', { class: 'code', role: 'region', 'aria-label': 'The file', tabindex: '0' }, 'Loading…');
  openSheet(h('div', { class: 'stack' }, h('h2', { class: 'path' }, path), body));
  try {
    const file = await api('GET', `/projects/${projectId}/files?path=${encodeURIComponent(path)}`);
    body.textContent = file.text ?? file.note;
  } catch (err) {
    body.textContent = err.message;
  }
}

// The project's files, grouped by folder, to read. Changing them is Claude's job, in Build.
export function codePanel(project, _insights, _actions, files = []) {
  const folders = new Map();
  for (const path of files) {
    const cut = path.lastIndexOf('/');
    const folder = cut < 0 ? '' : path.slice(0, cut);
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(path);
  }
  const group = ([folder, paths]) =>
    h(
      'section',
      { class: 'card stack' },
      h('h2', { class: 'path' }, folder ? `${folder}/` : 'Top level'),
      h('ul', { class: 'files' }, paths.map((path) => h('li', {}, h('button', { class: 'file', type: 'button', onclick: () => fileSheet(project.id, path) }, path.slice(folder ? folder.length + 1 : 0))))),
    );
  return [
    h('p', { class: 'muted' }, `${files.length} ${files.length === 1 ? 'file' : 'files'} in the repository. Tap one to read it. To see what a reply changed, use “View changes” under it in Build.`),
    ...[...folders].sort(([a], [b]) => a.localeCompare(b)).map(group),
  ];
}
