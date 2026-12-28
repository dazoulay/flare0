import { glyph, h, svg } from '../dom.js';
import { ago, count } from '../format.js';

const WIDTH = 340;
const NODE = { w: 88, h: 54 };
const COLUMNS = [0, 126, 252];
const clip = (text, max = 13) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// Draws the app as boxes and arrows: who calls the Worker, what it serves and what it stores in.
function diagram(project, arch) {
  const nodes = [];
  const edges = [];
  const node = (column, y, kind, title, tone = '') => {
    nodes.push({ x: COLUMNS[column], y, kind, title, tone });
    return nodes.at(-1);
  };
  const workerName = arch.worker.name ?? project.slug;
  const browser = node(1, 8, 'Visitors', 'Browser');
  const worker = node(1, 122, 'Worker', workerName, 'main');
  edges.push({ from: browser, to: worker, label: project.url ? 'HTTPS' : 'preview' });
  if (arch.frontend) edges.push({ from: worker, to: node(0, 122, 'Static files', `${arch.frontend.directory}/`), label: 'serves', sideways: true });
  edges.push({ from: node(2, 122, 'Source', project.repo_full_name ? 'GitHub' : 'This machine'), to: worker, label: project.dev ? 'code' : 'deploys', sideways: true, dashed: true });
  arch.bindings.forEach((binding, index) => {
    const row = Math.floor(index / 3);
    const inRow = Math.min(3, arch.bindings.length - row * 3);
    const column = inRow === 1 ? 1 : inRow === 2 ? [0, 2][index % 3] : index % 3;
    edges.push({ from: worker, to: node(column, 236 + row * 96, binding.type, binding.detail ?? binding.name), label: `env.${binding.name}` });
  });

  const middle = (n) => n.x + NODE.w / 2;
  const line = ({ from, to, label, sideways, dashed }) => {
    // Sideways edges run between facing edges of neighbours; the rest drop from bottom to top.
    const [x1, y1, x2, y2] = sideways ? [from.x, from.y + NODE.h / 2, to.x + NODE.w, to.y + NODE.h / 2] : [middle(from), from.y + NODE.h, middle(to), to.y];
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    return svg(
      'g',
      {},
      svg('line', { x1, y1, x2: sideways ? x2 + 5 : x2, y2: sideways ? y2 : y2 - 5, class: `edge${dashed ? ' dashed' : ''}`, 'marker-end': 'url(#arrow)' }),
      !sideways && svg('rect', { x: mx - 34, y: my - 9, width: 68, height: 18, rx: 9, class: 'edge-pill' }),
      svg('text', { x: mx, y: sideways ? my - 6 : my + 4, class: 'edge-label', 'text-anchor': 'middle' }, clip(label, 12)),
    );
  };
  const box = (n) =>
    svg(
      'g',
      {},
      svg('rect', { x: n.x, y: n.y, width: NODE.w, height: NODE.h, rx: 10, class: `node ${n.tone}` }),
      svg('text', { x: middle(n), y: n.y + 21, class: `node-kind ${n.tone}`, 'text-anchor': 'middle' }, n.kind.toUpperCase()),
      svg('text', { x: middle(n), y: n.y + 40, class: `node-title ${n.tone}`, 'text-anchor': 'middle' }, clip(n.title)),
    );

  const uses = arch.bindings.length ? ` and uses ${arch.bindings.map((binding) => binding.type).join(', ')}` : '';
  return svg(
    'svg',
    {
      viewBox: `0 0 ${WIDTH} ${Math.max(...nodes.map((n) => n.y + NODE.h)) + 10}`,
      class: 'arch',
      role: 'img',
      'aria-label': `Diagram: the browser calls the Worker ${workerName}${arch.frontend ? ', which serves static files' : ''}${uses}.`,
    },
    svg('defs', {}, svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, svg('path', { d: 'M0 0 10 5 0 10Z', class: 'arrowhead' }))),
    edges.map(line),
    nodes.map(box),
  );
}

const fact = (label, items) => items.length > 0 && h('div', { class: 'fact' }, h('span', { class: 'kind' }, label), h('span', {}, items.join(', ')));

// A review by Claude of how the code is put together: what would make it easier to change, as a
// page to read, with the choice of what to do about it asked in the conversation.
function reviewCard(project, review, actions) {
  const planning = project.phase === 'plan';
  const start = h('button', { class: review ? '' : 'primary', type: 'button', disabled: planning || project.busy, onclick: () => actions.review() }, review ? 'Review again' : 'Review the architecture');
  return h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'Architecture review'),
    h('p', { class: 'muted' }, planning ? 'Once the app is built, Claude can review how its code is put together.' : review ? `Last reviewed ${ago(review)}. Claude asks in the chat which idea to take further; nothing changes until you pick one.` : 'Claude reads the code and suggests what would make the app easier to change and to test. Nothing changes until you pick an idea.'),
    // Claude wrote the page, so it is shown shut in a frame of its own.
    review && h('iframe', { class: 'review', title: 'Architecture review', src: `/api/projects/${project.id}/review?at=${encodeURIComponent(review)}`, sandbox: 'allow-scripts', loading: 'lazy' }),
    h('div', { class: 'row' }, start),
  );
}

// What the app uses on the owner's Cloudflare account beyond the Worker that runs it, each in
// plain words with where it stands: made by flare0, still to be made, or nothing to make.
function servicesCard(services = []) {
  const STATE = { made: 'Created', waiting: 'When it goes live', yours: 'Yours', cloudflare: 'By Cloudflare', owner: 'Needs you', none: 'In use' };
  const TONE = { made: 'ok', waiting: 'work', owner: 'bad' };
  return h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'Cloudflare services'),
    services.length === 0 && h('p', { class: 'muted' }, 'This app uses nothing on Cloudflare beyond the Worker that runs it. When it needs a database, file storage or AI, Claude adds it and flare0 sets it up on your account, and says so in the chat.'),
    services.length > 0 &&
      h(
        'ul',
        { class: 'services' },
        services.map((service) =>
          h(
            'li',
            {},
            glyph('cloud'),
            h(
              'div',
              {},
              h('div', { class: 'service-name' }, h('b', {}, service.title), h('span', { class: `chip ${TONE[service.state] ?? ''}` }, STATE[service.state] ?? 'In use')),
              h('p', { class: 'muted' }, [service.product, service.binding && `env.${service.binding}`, service.kind === 'cron' && service.name].filter(Boolean).join(' · ')),
              h('p', {}, service.does),
              service.status && h('p', { class: 'muted' }, service.status),
            ),
          ),
        ),
      ),
    services.length > 0 && h('p', { class: 'muted' }, 'Claude adds what the app needs, flare0 sets it up on your Cloudflare account, and each one is said in the chat as it happens.'),
  );
}

export function architecturePanel(project, { architecture: arch, review }, actions) {
  return [
    reviewCard(project, review, actions),
    h('section', { class: 'card stack' }, diagram(project, arch)),
    servicesCard(arch.services),
    h(
      'section',
      { class: 'card stack' },
      h('h2', {}, 'What is inside'),
      fact('Entry', [arch.worker.entry].filter(Boolean)),
      fact('Pages', arch.frontend?.pages ?? []),
      fact('API routes', arch.routes),
      fact('Storage', arch.bindings.map((binding) => `${binding.type} ${binding.name}`)),
      fact('Tables', arch.tables),
      fact('Scheduled', arch.crons),
      fact('Plan docs', arch.docs),
      fact('Size', [`${count(arch.files)} files`, `${count(arch.lines)} lines`]),
      h('p', { class: 'muted' }, 'Read from the code on this machine each time you open this tab.'),
    ),
  ];
}
