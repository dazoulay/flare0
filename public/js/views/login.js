import { api } from '../api.js';
import { focusHeading, h, setTitle, submitting, view } from '../dom.js';
import { drawTabs } from '../home.js';
import { nav } from '../nav.js';
import { session as known } from '../session.js';

export async function loginView() {
  nav.begin();
  drawTabs(null);
  view.classList.remove('home', 'split');
  // A username is only asked for when this flare0 was started with one.
  const session = await fetch('/api/session').then((res) => res.json()).catch(() => ({}));
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h(
    'form',
    { class: 'card stack' },
    session.username ? h('label', {}, 'Username', h('input', { type: 'text', name: 'username', required: true, autocomplete: 'username', autocapitalize: 'none', spellcheck: false })) : null,
    h('label', {}, 'Password', h('input', { type: 'password', name: 'password', required: true, autocomplete: 'current-password' })),
    error,
    h('button', { class: 'primary big', type: 'submit' }, 'Sign in'),
  );
  form.addEventListener(
    'submit',
    submitting(form, error, async ({ username, password }) => {
      await api('POST', '/login', { username, password });
      // Asked again now that it will say more: what this flare0 is, to someone signed in.
      known.info = null;
      nav.route();
    }),
  );
  setTitle('Sign in');
  view.replaceChildren(h('div', { class: 'signin' }, h('h1', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '' }), 'flare0', h('span', { class: 'sr' }, ': sign in')), form));
  focusHeading();
}
