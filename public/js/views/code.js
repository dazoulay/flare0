import { api } from '../api.js';
import { h, openSheet } from '../dom.js';
import { markdown } from '../markdown.js';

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

const MARKDOWN = /\.(md|markdown|mdx)$/i;
const PICTURE = /\.(svg|png|ico|jpe?g|webp|gif)$/i;

// Where an address written in one file leads among the project's files, or null when it leaves them.
function beside(path, address) {
  let [plain] = address.split(/[?#]/);
  if (!plain || /^[a-z][a-z0-9+.-]*:/i.test(plain) || plain.startsWith('//')) return null;
  try {
    plain = decodeURIComponent(plain);
  } catch {}
  const parts = plain.startsWith('/') ? [] : path.split('/').slice(0, -1);
  for (const part of plain.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

// A file as it was written, each line with its number.
function written(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const pre = h('pre', { class: 'code lines', role: 'region', 'aria-label': 'The file as written', tabindex: '0' }, lines.map((line) => h('span', {}, `${line}\n`)));
  pre.style.setProperty('--digits', String(lines.length).length);
  return pre;
}

// One file, shown the way that reads best: a Markdown file as the page it describes, a picture as a
// picture, anything else as written. Where there are two ways, a switch chooses.
async function fileSheet(projectId, path, files) {
  const body = h('div', { class: 'file-view' }, h('p', { class: 'muted' }, 'Loading…'));
  openSheet(h('div', { class: 'stack' }, h('h2', { class: 'path' }, path), body));
  let file;
  try {
    file = await api('GET', `/projects/${projectId}/files?path=${encodeURIComponent(path)}`);
  } catch (err) {
    return void (body.isConnected && body.replaceChildren(h('p', { class: 'muted' }, err.message)));
  }
  if (!body.isConnected) return;
  const src = (of) => `/api/projects/${projectId}/files?picture&path=${encodeURIComponent(of)}`;
  const here = (address) => {
    const to = beside(path, address);
    return to && files.includes(to) ? to : null;
  };
  const page = () =>
    h(
      'div',
      { class: 'md doc' },
      markdown(file.text, {
        doc: true,
        // A link to another file of the project opens it here; one to a place in this page is left as words.
        link: (address) => {
          const to = here(address);
          return to ? { href: `#${to}`, onclick: (event) => (event.preventDefault(), fileSheet(projectId, to, files)) } : null;
        },
        picture: (address, alt) => {
          const to = here(address);
          return to && PICTURE.test(to) ? h('img', { src: src(to), alt, loading: 'lazy' }) : null;
        },
      }),
    );
  const ways = [];
  if (file.text != null && MARKDOWN.test(path)) ways.push(['Formatted', page]);
  if (file.picture) ways.push(['Picture', () => h('img', { class: 'picture', src: src(path), alt: `The picture ${path}` })]);
  if (file.text != null) ways.push(['As written', () => (file.text ? written(file.text) : h('p', { class: 'muted' }, 'This file is empty.'))]);
  if (!ways.length) return void body.replaceChildren(h('p', { class: 'muted' }, file.note));
  const shown = h('div', { class: 'stack' });
  const buttons = ways.map(([name], at) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => show(at) }, name));
  const show = (at) => {
    buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === at)));
    shown.replaceChildren(ways[at][1]());
  };
  // Only what is there is put in: the page's own way would write "null" where the buttons are not.
  body.replaceChildren(...(ways.length > 1 ? [h('div', { class: 'segmented', role: 'group', 'aria-label': 'How to show this file' }, buttons)] : []), shown);
  show(0);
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
      h('ul', { class: 'files' }, paths.map((path) => h('li', {}, h('button', { class: 'file', type: 'button', onclick: () => fileSheet(project.id, path, files) }, path.slice(folder ? folder.length + 1 : 0))))),
    );
  return [
    h('p', { class: 'muted' }, `${files.length} ${files.length === 1 ? 'file' : 'files'} in the repository. Tap one to read it. To see what a reply changed, use “View changes” under it in Build.`),
    ...[...folders].sort(([a], [b]) => a.localeCompare(b)).map(group),
  ];
}
