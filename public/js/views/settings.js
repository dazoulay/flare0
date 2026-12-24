import { api } from '../api.js';
import { backHeader, h, icon, setTitle, submitting, toast, view } from '../dom.js';
import { pref } from '../format.js';
import { nav } from '../nav.js';
import { isOn, obstacle, turnOff, turnOn } from '../push.js';
import { session } from '../session.js';
import { phoneCard } from './phone.js';
import { signInControl } from './welcome.js';

export async function settingsView(my) {
  // The heading shows at once; the connections follow when they have loaded.
  view.classList.remove('split', 'home');
  setTitle('Settings');
  view.replaceChildren(backHeader('Settings'));
  const settings = await api('GET', '/settings');
  // True in the Mac app's own window, where signing in is done for you and phone access lives.
  const app = !!(await session.load()).phone;
  if (!nav.isCurrent(my)) return;
  const { cloudflare, github, ai } = settings;

  const saved = (title) => {
    toast(`${title} connected`);
    nav.route();
  };
  // A form whose submit button saves and whose errors show inline.
  const form = (title, button, fields, save) => {
    const error = h('p', { class: 'error', role: 'alert' });
    const el = h('form', { class: 'stack' }, fields, error, h('button', { class: 'primary', type: 'submit' }, button));
    el.addEventListener(
      'submit',
      submitting(el, error, async (values) => {
        await save(values);
        saved(title);
      }),
    );
    return el;
  };
  const secret = (name, label, placeholder) =>
    h('label', {}, label, h('input', { type: 'password', name, placeholder, autocomplete: 'off' }));
  const more = (summary, ...kids) => h('details', {}, h('summary', {}, summary), h('div', { class: 'stack' }, kids));
  const card = (name, title, connected, status, ...body) =>
    h(
      'section',
      { class: 'card stack' },
      h(
        'div',
        { class: 'conn' },
        icon(name),
        h('div', { class: 'grow' }, h('h2', {}, title), h('p', { class: 'muted' }, status)),
        h('span', { class: `dot ${connected ? 'ok' : ''}`, role: 'img', 'aria-label': connected ? 'Connected' : 'Not connected' }),
      ),
      body,
    );

  const cloudflareForm = form(
    'Cloudflare',
    'Connect Cloudflare',
    [
      h(
        'p',
        { class: 'muted' },
        'Create a token from the “Edit Cloudflare Workers” template, then add D1: Edit and Account Analytics: Read. To use your own domains, add a Zone policy for them with Workers Routes: Edit. ',
        h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener' }, 'Open Cloudflare tokens'),
      ),
      secret('token', 'API token', ''),
      h('label', {}, 'Account ID (optional)', h('input', { type: 'text', name: 'accountId', autocomplete: 'off', placeholder: 'Detected if left blank' })),
    ],
    (values) => api('PUT', '/settings/cloudflare', values),
  );

  // A button that connects with a sign-in already on this machine, and the place its error shows.
  const signIn = (title, label, primary, path, source) => {
    const error = h('p', { class: 'error', role: 'alert' });
    const button = h('button', { class: primary ? 'primary' : '', type: 'button' }, label);
    button.addEventListener('click', async () => {
      button.disabled = true;
      error.textContent = '';
      try {
        await api('PUT', path, { source });
        saved(title);
      } catch (err) {
        error.textContent = err.message;
        button.disabled = false;
      }
    });
    return [button, error];
  };
  // In the Mac app, connecting again is the same sign-in the welcome uses: a button, a page in the
  // browser, and the card noticing by itself when it is done.
  const again = (step, title, label, during) => {
    const box = h('div', { class: 'stack' });
    let job = null;
    const show = (status) => {
      const next = status[step].job;
      // Signed in just now: the job has gone and the connection is there.
      if (job && !next && (status[step].connected ?? status[step].ready)) return saved(title);
      if (JSON.stringify(next) !== JSON.stringify(job) || !box.firstChild) box.replaceChildren(...signInControl(step, (job = next), { label, during, act }).flat().filter(Boolean));
      if (job?.state === 'running' && nav.isCurrent(my)) setTimeout(() => nav.isCurrent(my) && api('GET', '/welcome').then(show).catch(() => {}), 1500);
    };
    const act = (method, path, body) => api(method, path, body).then(show, (err) => toast(err.message));
    api('GET', '/welcome').then(show).catch(() => {});
    return box;
  };
  const cloudflareSetup = app ? [again('cloudflare', 'Cloudflare', cloudflare.configured ? 'Sign in to Cloudflare again' : 'Connect Cloudflare', 'Waiting for you to press Allow on the Cloudflare page…')] : [
    h('p', { class: 'muted' }, 'Uses the account Wrangler is signed in with on this machine (npx wrangler login). Nothing is stored.'),
    signIn('Cloudflare', 'Use Wrangler sign-in', !cloudflare.configured, '/settings/cloudflare', 'wrangler'),
    more('Paste a token instead', cloudflareForm),
  ];
  const githubSetup = app ? [again('github', 'GitHub', github.configured ? 'Sign in to GitHub again' : 'Connect GitHub')] : [
    h('p', { class: 'muted' }, 'Uses the account the gh command is signed in with on this machine. Nothing is stored.'),
    signIn('GitHub', 'Use GitHub CLI sign-in', !github.configured, '/settings/github', 'cli'),
    more(
      'Paste a token instead',
      form('GitHub', 'Connect with token', [secret('token', 'Personal access token', 'Needs to create and push private repos')], (values) =>
        api('PUT', '/settings/github', values),
      ),
    ),
  ];

  const choice = (value, title, detail) =>
    h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'mode', value, checked: ai.mode === value }), h('span', {}, title, h('small', {}, detail)));
  const keyField = secret('apiKey', 'API key', ai.apiKeySet ? 'Saved. Leave blank to keep it.' : 'sk-ant-…');
  const claudeForm = form(
    'Claude',
    'Save',
    [h('div', { class: 'stack', role: 'radiogroup', 'aria-label': 'How Claude is paid for' }, choice('subscription', 'Claude subscription', 'Uses the account Claude Code is signed in with'), choice('api_key', 'Anthropic API key', 'Pay per use with your own key')), keyField],
    (values) => api('PUT', '/settings/ai', values),
  );
  const showKey = () => (keyField.hidden = new FormData(claudeForm).get('mode') !== 'api_key');
  claudeForm.addEventListener('change', showKey);
  showKey();

  const claudeReady = ai.mode === 'subscription' || ai.apiKeySet;
  const theme = pref.get('theme', 'dark');
  const done = [cloudflare.configured, github.configured, claudeReady].filter(Boolean).length;

  // Notifications are switched on per device, since each one has to give its own permission.
  const notices = h('section', { class: 'card stack' });
  async function drawNotices() {
    const blocked = obstacle();
    const on = !blocked && (await isOn().catch(() => false));
    const act = (work, done) => async (event) => {
      event.target.disabled = true;
      try {
        await work();
        if (done) toast(done);
      } catch (err) {
        toast(err.message);
      }
      drawNotices();
    };
    const parts = [
      h('div', { class: 'row' }, h('h2', {}, 'Notifications'), h('span', { class: 'muted' }, blocked ? 'Not available here' : on ? 'On for this device' : 'Off')),
      h('p', { class: 'muted' }, blocked ?? 'Get a notification on this device when Claude asks a question, finishes, or stops with a problem.'),
      blocked
        ? null
        : h(
            'div',
            { class: 'actions' },
            on ? h('button', { type: 'button', onclick: act(async () => (await api('POST', '/push/test')).sent || Promise.reject(new Error('The test could not be sent. Turn notifications off and on again.')), 'Test sent') }, 'Send a test') : h('button', { class: 'primary', type: 'button', onclick: act(turnOn, 'Notifications are on') }, 'Turn on for this device'),
            on ? h('button', { type: 'button', onclick: act(turnOff) }, 'Turn off') : null,
          ),
    ];
    notices.replaceChildren(...parts.filter(Boolean));
  }
  drawNotices();

  // Asked for apart from the rest, so a copy that cannot do it simply shows no such card.
  const startup = h('section', { class: 'card stack', hidden: true });
  api('GET', '/autostart')
    .then(({ available, on }) => {
      if (!available) return;
      const box = h('input', { type: 'checkbox', checked: on });
      box.addEventListener('change', async () => {
        box.disabled = true;
        try {
          box.checked = (await api('PUT', '/autostart', { on: box.checked })).on;
          toast(box.checked ? 'flare0 will start with this computer' : 'flare0 will no longer start by itself');
        } catch (err) {
          box.checked = !box.checked;
          toast(err.message);
        }
        box.disabled = false;
      });
      startup.replaceChildren(
        h('h2', {}, 'This computer'),
        h('label', { class: 'choice' }, box, h('span', {}, 'Start when this computer starts', h('small', {}, 'Runs flare0 when you sign in to the computer it is installed on, with the settings it was started with.'))),
      );
      startup.hidden = false;
    })
    .catch(() => {});

  view.classList.remove('split', 'home');
  view.replaceChildren(
    backHeader('Settings'),
    h(
      'div',
      { class: 'progress', role: 'img', 'aria-label': `${done} of 3 connected` },
      [0, 1, 2].map((i) => h('span', { class: i < done ? 'on' : '' })),
    ),
    h('p', { class: 'muted' }, done === 3 ? 'Everything is connected. You can build.' : `${done} of 3 connected. Finish the rest to start building.`),
    card(
      'cloud',
      'Cloudflare',
      cloudflare.configured,
      cloudflare.configured ? `${cloudflare.accountName || cloudflare.accountId}${app ? '' : ` · ${cloudflare.source === 'wrangler' ? 'Wrangler sign-in' : 'API token'}`}` : 'Where your apps run',
      cloudflare.configured ? more('Change sign-in', cloudflareSetup) : cloudflareSetup,
    ),
    card(
      'branch',
      'GitHub',
      github.configured,
      github.configured ? `${github.login}${app ? '' : ` · ${github.source === 'cli' ? 'GitHub CLI sign-in' : 'access token'}`}` : 'A private copy of the code of every app',
      github.configured ? more('Change sign-in', githubSetup) : githubSetup,
    ),
    app ? phoneCard(my) : null,
    notices,
    startup,
    h(
      'section',
      { class: 'card stack' },
      h('div', { class: 'row' }, h('h2', {}, 'Appearance'), h('span', { class: 'muted' }, theme === 'auto' ? 'Follows this device' : `Always ${theme}`)),
      h(
        'div',
        { class: 'segmented wide', role: 'group', 'aria-label': 'Appearance' },
        [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([value, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(theme === value), onclick: () => (pref.set('theme', value), window.applyTheme(value), nav.route()) }, label),
        ),
      ),
    ),
    card('spark', 'Claude', claudeReady, ai.mode === 'subscription' ? 'Claude subscription' : 'Anthropic API key', claudeForm),
  );
}
