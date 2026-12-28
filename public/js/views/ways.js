// Ways to work: the sheet behind the button under the message box. It lists the ways of working
// with Claude that are started on purpose (a grilling, a map of a big piece of work, a review of
// the architecture and so on), each said in plain words, and starts the one that is picked.

import { api } from '../api.js';
import { h, openSheet, sheet } from '../dom.js';

// The same on every project, so it is asked for once.
let offered = null;

// `typed` is what is in the message box, offered as what the way is about. `start(way, about)`
// starts it and answers whether it began.
export async function waysSheet({ planning = false, typed = '', start }) {
  offered ??= api('GET', '/ways').catch(() => null);
  const ways = (await offered) ?? [];
  if (!ways.length) offered = null;

  const list = () =>
    openSheet(
      h(
        'div',
        { class: 'stack' },
        h('h2', {}, 'Ways to work'),
        h('p', { class: 'muted' }, ways.length ? 'You can always just say what you want. These are for when you want Claude to go about it a particular way. Pick one to read more.' : 'The list could not be loaded. Close this and try again.'),
        h('ul', { class: 'list' }, ways.map((way) => h('li', {}, h('button', { class: 'pick way', type: 'button', onclick: () => detail(way) }, h('span', { class: 'name' }, way.title), h('span', { class: 'muted' }, way.does))))),
        ways.length ? h('p', { class: 'muted fine' }, 'Most of these are ', h('a', { href: 'https://github.com/mattpocock/skills', target: '_blank', rel: 'noopener' }, 'Matt Pocock’s skills'), ', which come with flare0.') : null,
      ),
    );

  function detail(way) {
    // The review looks at code, and there is none before the app is built.
    const early = way.id === 'review' && planning;
    const about = way.ask ? h('textarea', { rows: 3 }) : null;
    if (about) about.value = typed;
    const error = h('p', { class: 'error', role: 'alert' });
    const go = h('button', { class: 'primary big', type: 'submit', disabled: early }, 'Start');
    const form = h(
      'form',
      { class: 'stack' },
      h('h2', {}, way.title),
      h('p', {}, way.does),
      h('p', { class: 'muted' }, way.more),
      early ? h('p', { class: 'muted' }, 'Once the app is built, there is something to review.') : null,
      about ? h('label', {}, way.ask, about) : null,
      error,
      go,
      h('button', { class: 'linkish', type: 'button', onclick: list }, 'Back to the list'),
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const said = about?.value.trim() ?? '';
      if (way.needs && !said) return void (error.textContent = 'Say a little about it first.');
      go.disabled = true;
      if (await start(way, said)) sheet.close();
      else go.disabled = false;
    });
    // Command and Return starts it, as it sends a message.
    about?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) (event.preventDefault(), form.requestSubmit());
    });
    openSheet(form);
  }

  list();
}
