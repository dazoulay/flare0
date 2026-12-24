import { h, stat } from '../dom.js';

const MARK = { pass: '✓', warn: '!', note: 'i' };
const SPOKEN = { pass: 'Passed', warn: 'To fix', note: 'To know' };

// Automatic checks of the project's code, by topic: what passed, what to fix and what to know.
// `actions.fix(check)` asks Claude to fix a finding.
export function securityPanel(project, { security }, actions) {
  const check = ({ status, title, detail }, item) =>
    h(
      'li',
      {},
      h('span', { class: `mark ${status}`, role: 'img', 'aria-label': SPOKEN[status] ?? status }, MARK[status]),
      h('div', { class: 'grow' }, h('b', {}, title), h('p', { class: 'muted' }, detail), status === 'warn' && h('button', { class: 'small', type: 'button', disabled: project.busy, 'aria-label': `Fix with Claude: ${title}`, onclick: () => actions.fix(item) }, 'Fix with Claude')),
    );
  const groups = [...new Set(security.checks.map((item) => item.group))];
  const verdict = security.warnings ? `${security.warnings} ${security.warnings === 1 ? 'thing' : 'things'} to fix` : 'Nothing to fix';
  return [
    h(
      'section',
      { class: 'card stack' },
      h('div', { class: 'row' }, h('h2', {}, verdict), h('span', { class: `dot ${security.warnings ? '' : 'ok'}` })),
      h('div', { class: 'stats' }, stat(security.passed, 'passed', 'ok'), stat(security.warnings, 'to fix', security.warnings ? 'bad' : ''), stat(security.notes, 'to know')),
      h('p', { class: 'muted' }, 'These checks read the code on this machine each time you open this tab. They catch common mistakes, not everything: have anything important reviewed.'),
    ),
    ...groups.map((name) => h('section', { class: 'card stack' }, h('h2', {}, name), h('ul', { class: 'checks' }, security.checks.filter((item) => item.group === name).map((item) => check(item, item))))),
  ];
}
