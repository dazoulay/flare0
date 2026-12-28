import { api } from '../api.js';
import { backHeader, h, icon, setTitle, submitting, toast, view } from '../dom.js';
import { pref } from '../format.js';
import { couldInstall, homeScreenSheet } from '../homescreen.js';
import { nav } from '../nav.js';
import { isOn, obstacle, turnOff, turnOn } from '../push.js';
import { refresh } from '../refresh.js';
import { session } from '../session.js';
import { EFFORTS, MODELS } from '../sheets.js';
import { loadMachine, macNoticesCard, machineCard } from './machine.js';
import { phoneCard } from './phone.js';
import { termsSheet } from '../terms.js';
import { moveCard } from './transfer.js';
import { signInAgain } from './welcome.js';

// The tab last looked at, kept while the page is open.
let lastTab = null;

// On a phone using the permanent address: whether there is a newer flare0, with both version
// numbers, and the way to have it installed from where you are, with nothing to answer on the
// Mac. flare0 closes for it and opens again at the same address, and this card follows it
// through and brings the page back.
function updateFromAfar(first) {
  const card = h('section', { class: 'card stack' });
  let timer = null;
  // Once the install has begun, the next answer comes from the flare0 that opened after it.
  let leaving = false;
  const again = (ms) => (clearTimeout(timer), (timer = setTimeout(look, ms)));
  async function look() {
    if (!card.isConnected) return;
    const info = await api('GET', '/app').catch(() => null);
    // The flare0 that answers is no longer the one this page came from: the update is in.
    if (info?.version && info.version !== first.version) return refresh();
    if (leaving && info?.update && info.update.state !== 'installing') return refresh();
    // No answer: flare0 has closed for the update, or the phone is out of reach for a moment.
    if (!info?.update) return again(3000);
    draw(info);
  }
  // `path` is '/app/install', or '/app/look' to ask again whether there is a newer one.
  async function ask(button, path) {
    button.disabled = true;
    try {
      draw(await api('POST', path));
    } catch (err) {
      button.disabled = false;
      toast(err.message);
    }
  }
  function draw({ version, update }) {
    const { state, newer } = update;
    if (state === 'installing') leaving = true;
    const working = ['looking', 'downloading', 'installing'].includes(state);
    const named = update.version ? ` ${update.version}` : '';
    // What to say, and what the button does: 'install', 'look', or nothing while something is under way.
    let said = 'Your Mac did not say whether there is a newer flare0. You can have it install one if there is.';
    let offer = 'install';
    if (state === 'looking') [said, offer] = [named ? `Asking your Mac for flare0${named}…` : 'Looking for a newer flare0…', null];
    else if (state === 'downloading') [said, offer] = [`Downloading flare0${named}…`, null];
    else if (state === 'installing') [said, offer] = [`Installing flare0${named}. flare0 is closing and will open again by itself. This page comes back in a minute or so.`, null];
    else if (state === 'failed') said = update.error;
    else if (newer) said = `flare0 ${newer} is available. Your Mac has flare0 ${version}.`;
    else if (update.checking) [said, offer] = ['Looking for a newer flare0…', null];
    else if (update.known || state === 'none') [said, offer] = [`flare0 ${version} is the newest.`, 'look'];
    card.replaceChildren(
      ...[
        h('div', { class: 'row' }, h('h2', {}, 'Updates'), h('span', { class: 'muted' }, `flare0 ${version}`)),
        h('p', { class: 'muted', role: 'status' }, said),
        offer === 'install' ? h('p', { class: 'muted' }, 'Nothing has to be answered on your Mac. flare0 closes and opens again, which takes a minute or so. Then you carry on here.') : null,
        offer === 'install' ? h('button', { type: 'button', onclick: (event) => ask(event.currentTarget, '/app/install') }, newer ? `Install flare0 ${newer} and restart` : 'Install update and restart') : null,
        offer === 'look' ? h('button', { type: 'button', onclick: (event) => ask(event.currentTarget, '/app/look') }, 'Look again') : null,
      ].filter(Boolean),
    );
    if (working) again(state === 'installing' ? 3000 : 2000);
    else if (update.checking) again(1000);
  }
  draw(first);
  return card;
}

// `wanted` is the tab named in the address, as in #settings-accounts.
export async function settingsView(my, wanted = null) {
  // The heading shows at once; the connections follow when they have loaded.
  view.classList.remove('split', 'home');
  setTitle('Settings');
  view.replaceChildren(backHeader('Settings'));
  const settings = await api('GET', '/settings');
  // True in the Mac app's own window, where signing in is done for you and phone access lives.
  const here = await session.load();
  const app = !!here.phone;
  if (!nav.isCurrent(my)) return;
  const { cloudflare, github, ai } = settings;
  // The Mac app's own version, and whether it can look for a newer one.
  const about = app ? await api('GET', '/app').catch(() => null) : null;
  // A phone on the permanent address is told of a newer flare0, and may have it installed from
  // where it is. Opening Settings is what asks the Mac to look.
  const away = !app && here.permanent ? await api('POST', '/app/look').catch(() => null) : null;
  if (!nav.isCurrent(my)) return;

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
  const again = (step, title, label, during) => signInAgain(step, { label, during, done: () => saved(title), alive: () => nav.isCurrent(my) });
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

  // What a new project starts with. Each choice is kept as soon as it is made.
  const defaults = settings.defaults ?? { model: 'opus', effort: 'medium' };
  const starting = (name, label, choices) => {
    const select = h('select', { name }, choices.map(([value, text]) => h('option', { value, selected: value === defaults[name] }, text)));
    select.addEventListener('change', async () => {
      try {
        await api('PUT', '/settings/defaults', { [name]: select.value });
        toast('Saved');
      } catch (err) {
        toast(err.message);
      }
    });
    return h('label', {}, label, select);
  };
  const newProjects = h(
    'section',
    { class: 'card stack' },
    h('h2', {}, 'New projects'),
    h('p', { class: 'muted' }, 'The Claude model a new project starts with, and how hard it thinks before it answers. Each project can change both from its chat.'),
    starting('model', 'Model', MODELS),
    starting('effort', 'Effort', EFFORTS),
  );

  // On a phone using the permanent address: the steps for keeping flare0 on its Home Screen.
  const homeScreen = h('div', {});
  couldInstall().then((can) => {
    if (!can || !nav.isCurrent(my)) return;
    homeScreen.replaceChildren(
      h('section', { class: 'card stack' }, h('h2', {}, 'On your Home Screen'), h('p', { class: 'muted' }, 'Keep flare0 among your apps: it opens full screen and can send you notifications.'), h('button', { type: 'button', onclick: homeScreenSheet }, 'Show me how')),
    );
  });

  const claudeReady = ai.mode === 'subscription' || ai.apiKeySet;
  const theme = pref.get('theme', 'auto');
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

  // Asked for apart from the rest, so a copy that can do none of it simply shows no such card.
  const startup = h('div', { class: 'stack', hidden: true });
  loadMachine()
    .then((machine) => {
      const card = machineCard(machine);
      if (!card || !nav.isCurrent(my)) return;
      startup.replaceChildren(card);
      startup.hidden = false;
    })
    .catch(() => {});

  // Offered only on the Mac itself, where the file of projects is.
  const moving = h('div', { class: 'stack', hidden: true });
  api('GET', '/transfer')
    .then((status) => {
      if (!nav.isCurrent(my)) return;
      moving.replaceChildren(moveCard(status, my));
      moving.hidden = false;
    })
    .catch(() => {});

  const appearance = h(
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
  );
  const updates = about?.version
    ? h(
        'section',
        { class: 'card stack' },
        h('div', { class: 'row' }, h('h2', {}, 'Updates'), h('span', { class: 'muted' }, `flare0 ${about.version}`)),
        about.updates
          ? [
              h('p', { class: 'muted' }, 'flare0 looks for a newer version by itself about once a day, and asks before installing it. You can also look now.'),
              h('button', { type: 'button', onclick: () => api('POST', '/app/update').then(() => toast('Looking for a newer flare0…'), (err) => toast(err.message)) }, 'Check for updates'),
            ]
          : h('p', { class: 'muted' }, 'This copy was built on this Mac, so it does not update itself.'),
      )
    : null;

  // Settings in tabs, each holding what belongs together. One with nothing to show here (remote
  // access outside the Mac app's own window) is left out.
  const tabs = [
    ['general', 'General', [appearance, startup, app ? null : homeScreen, updates, away?.update ? updateFromAfar(away) : null, h('p', { class: 'muted center' }, app ? null : h('button', { class: 'linkish', type: 'button', onclick: refresh }, 'Refresh flare0'), app ? null : ' · ', h('button', { class: 'linkish', type: 'button', onclick: termsSheet }, 'Terms of use'))]],
    [
      'accounts',
      'Accounts',
      [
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
        card('spark', 'Claude', claudeReady, ai.mode === 'subscription' ? 'Claude subscription' : 'Anthropic API key', claudeForm),
      ],
    ],
    app ? ['remote', 'Remote access', [phoneCard(my), homeScreen]] : null,
    // In the Mac app the Mac itself shows them. A phone switches its own on in its own Settings.
    ['notifications', 'Notifications', app ? [macNoticesCard(() => nav.isCurrent(my)), h('p', { class: 'muted center' }, 'To be notified on your phone as well, open Settings in flare0 on the phone.')] : [notices]],
    ['projects', 'Projects', [newProjects, moving]],
  ].filter(Boolean);
  // Opened on the tab the address names, else the one last looked at, else on Accounts while
  // something there is still to connect.
  let tab = [wanted, lastTab, done < 3 ? 'accounts' : 'general'].find((name) => tabs.some(([key]) => key === name));
  const bar = h('div', { class: 'segmented tabs wide', role: 'group', 'aria-label': 'Settings' });
  const panel = h('div', { class: 'stack' });
  const show = (name) => {
    tab = lastTab = name;
    // The address follows the tab, so opening it again or reloading comes back to the same one.
    history.replaceState(null, '', `#settings-${name}`);
    bar.replaceChildren(...tabs.map(([key, label]) => h('button', { type: 'button', 'aria-pressed': String(key === tab), onclick: () => key === tab || show(key) }, label)));
    panel.replaceChildren(...tabs.find(([key]) => key === tab)[2].flat().filter(Boolean));
  };
  view.classList.remove('split', 'home');
  view.replaceChildren(backHeader('Settings'), bar, panel);
  show(tab);
}
