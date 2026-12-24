// The Mac app's first-run setup. One action per screen: a sentence on why, what will happen in
// order, and one button. The screen watches for the thing to be done and moves on by itself.

import { api } from '../api.js';
import { announce, focusHeading, glyph, h, setTitle, toast, view } from '../dom.js';
import { pref } from '../format.js';
import { drawTabs } from '../home.js';
import { nav } from '../nav.js';
import { loadMachine, machineForm } from './machine.js';
import { phoneCard } from './phone.js';
import { termsSheet } from '../terms.js';
import { session } from '../session.js';

const CHECK_MS = 1500;
// The phone step is there only where flare0 can be reached from a phone at all: in the Mac app.
const steps = () => ['install', 'claude', 'github', 'cloudflare', 'domain', session.info?.phone ? 'phone' : null, 'machine'].filter(Boolean);

// Pages on other sites. In the Mac app these open in the person's own browser, where they are
// signed in; flare0's window stays on the welcome.
export const LINKS = {
  plans: 'https://claude.com/pricing',
  keys: 'https://console.anthropic.com/settings/keys',
  githubSignUp: 'https://github.com/signup',
  githubDevice: 'https://github.com/login/device',
  cloudflareSignUp: 'https://dash.cloudflare.com/sign-up',
  buyDomain: 'https://dash.cloudflare.com/?to=/:account/domains/register',
  addDomain: 'https://dash.cloudflare.com/?to=/:account/add-site',
};

export const out = (href, label, primary = false) => h('a', { class: primary ? 'button primary big' : 'button', href, target: '_blank', rel: 'noopener' }, label);
const numbered = (...items) => h('ol', { class: 'howto' }, items.map((item) => h('li', {}, item)));
export const waiting = (...words) => h('p', { class: 'pulse', role: 'status' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('span', { class: 'doing' }, words));
const ticked = (...words) => h('p', { class: 'ticked' }, h('span', { class: 'mark pass', 'aria-hidden': 'true' }, '✓'), h('span', {}, words));

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Older browsers, and pages not on a secure address: the long way round.
    const field = h('textarea', { value: text });
    document.body.append(field);
    field.select();
    document.execCommand('copy');
    field.remove();
  }
}

// The welcome follows the Mac's light or dark appearance. This switches to the other one, and
// the choice is the same one Settings shows under Appearance.
const otherTheme = () => (window.themeShown() === 'dark' ? 'light' : 'dark');
function paintSwitch(button) {
  const other = otherTheme();
  button.replaceChildren(glyph(other === 'light' ? 'sun' : 'moon'));
  button.title = `Switch to ${other}`;
  button.setAttribute('aria-label', `Switch to ${other} appearance`);
}
function themeSwitch() {
  const button = h('button', { class: 'theme-switch', type: 'button' });
  button.addEventListener('click', () => {
    const other = otherTheme();
    pref.set('theme', other);
    window.applyTheme(other);
  });
  paintSwitch(button);
  return button;
}
// Keeps the switch on screen in step, also when the Mac itself changes appearance.
window.addEventListener('themechange', () => document.querySelectorAll('.theme-switch').forEach(paintSwitch));

// Which screen comes next, read from what is already done.
function current(status) {
  if (pref.get('welcome', '') !== 'started' || !status.terms) return 'intro';
  if (!status.claude.installed) return 'install';
  if (!status.claude.ready) return 'claude';
  if (!status.github.connected) return 'github';
  if (!status.cloudflare.connected) return 'cloudflare';
  if (!status.domain.skipped && pref.get('welcome-domain', '') !== 'seen') return 'domain';
  if (session.info?.phone && pref.get('welcome-phone', '') !== 'seen') return 'phone';
  if (pref.get('welcome-machine', '') !== 'saved') return 'machine';
  return 'done';
}

// The part of a sign-in screen that changes: the button, then what is being waited for, then
// what went wrong. Shared with Settings, where the same sign-ins can be done again.
export function signInControl(step, job, { label, during, act }) {
  const start = h('button', { class: 'primary big', type: 'button', onclick: () => act('POST', `/welcome/signin/${step}`) }, job?.state === 'failed' ? 'Try again' : label);
  if (!job || job.state === 'failed') return [job?.error ? h('p', { class: 'error', role: 'alert' }, job.error) : null, start];
  const cancel = h('button', { class: 'linkish', type: 'button', onclick: () => act('DELETE', `/welcome/signin/${step}`) }, 'Cancel');

  if (job.state === 'choose') {
    return [
      h('p', {}, 'This sign-in can use more than one Cloudflare account. Which one should your apps go on?'),
      h('div', { class: 'stack' }, job.accounts.map((account) => h('button', { class: 'pick', type: 'button', onclick: () => act('PUT', '/welcome/account', { id: account.id }) }, h('span', { class: 'name' }, account.name)))),
      cancel,
    ];
  }
  if (step === 'github') {
    if (!job.code) return [waiting('Asking GitHub for a code…'), cancel];
    return [
      h('p', { class: 'muted' }, 'Your code'),
      h('p', { class: 'code-big', 'aria-label': `Your code is ${job.code.split('').join(' ')}` }, job.code),
      h('button', { class: 'primary big', type: 'button', onclick: async () => (await copy(job.code), toast('Code copied'), window.open(LINKS.githubDevice, '_blank', 'noopener')) }, 'Copy the code and open GitHub'),
      waiting('Waiting for you to finish on the GitHub page…'),
      cancel,
    ];
  }
  if (step === 'claude') return [waiting(during), h('p', { class: 'muted' }, cancel), job.url ? pasteCode(job.url, act) : null];
  return [waiting(during), h('p', { class: 'muted' }, job.url ? [out(job.url, 'Open the page again'), ' '] : null, cancel)];
}

// Claude's page ends by handing the browser back to this Mac. Some browsers and networks do not
// allow that, and the page that results says it cannot connect. This other way through shows a
// code on Claude's page instead, to paste here.
function pasteCode(url, act) {
  const error = h('p', { class: 'error', role: 'alert' });
  const code = h('input', { type: 'text', name: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Paste the code here', 'aria-label': 'Code from the Claude page' });
  const form = h('form', { class: 'stack' }, code, error, h('button', { class: 'primary', type: 'submit' }, 'Continue'));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = code.value.trim() ? '' : 'Paste the code from the Claude page first.';
    if (code.value.trim()) await act('PUT', '/welcome/code', { code: code.value.trim() });
  });
  return h(
    'details',
    {},
    h('summary', {}, 'The page said it can’t connect, or nothing happened?'),
    h('div', { class: 'stack' }, numbered('Open the other Claude page with the button below.', 'Sign in there and press Authorize. Claude shows you a code.', 'Copy the code, paste it here and press Continue.'), out(url, 'Open the other Claude page'), form),
  );
}

// A sign-in done again after the welcome: in Settings, and wherever one has lapsed. `done` is
// called once it holds; `alive` says whether anyone is still looking.
export function signInAgain(step, { label, during, done, alive = () => true }) {
  const box = h('div', { class: 'stack' });
  let job = null;
  const show = (status) => {
    const next = status[step].job;
    // Signed in just now: the job has gone and the connection is there.
    if (job && !next && (status[step].connected ?? status[step].ready)) return done();
    if (JSON.stringify(next) !== JSON.stringify(job) || !box.firstChild) box.replaceChildren(...signInControl(step, (job = next), { label, during, act }).flat().filter(Boolean));
    if (job?.state === 'running' && alive()) setTimeout(() => alive() && api('GET', '/welcome').then(show).catch(() => {}), 1500);
  };
  const act = (method, path, body) => api(method, path, body).then(show, (err) => toast(err.message));
  api('GET', '/welcome').then(show).catch(() => {});
  return box;
}

export async function welcomeView(my) {
  document.body.classList.add('setup');
  drawTabs(null);
  view.classList.remove('home', 'split');
  setTitle('Welcome');

  // Coming back from a look around: the pretend flare0 is stopped, and setup begins.
  if (location.hash === '#setup') {
    api('DELETE', '/welcome/look-around').catch(() => {});
    pref.set('welcome', 'started');
    history.replaceState(null, '', location.pathname);
  }

  let status = await api('GET', '/welcome');
  if (!nav.isCurrent(my)) return;
  let drawn = null;
  // How flare0 sits on this Mac, asked for once the last step is reached.
  let machine = null;

  const act = async (method, path, body) => {
    try {
      status = await api(method, path, body);
    } catch (err) {
      toast(err.message);
    }
    draw();
  };

  const frame = (name, title, ...body) => {
    const STEPS = steps();
    const at = STEPS.indexOf(name);
    return h(
      'div',
      { class: 'welcome' },
      themeSwitch(),
      at >= 0 ? [h('div', { class: 'progress', role: 'img', 'aria-label': `Step ${at + 1} of ${STEPS.length}` }, STEPS.map((_, i) => h('span', { class: i < at ? 'on' : i === at ? 'now' : '' }))), h('p', { class: 'muted step' }, `Step ${at + 1} of ${STEPS.length}`)] : null,
      h('h1', {}, title),
      body,
    );
  };

  const leave = () => {
    session.info.welcome = false;
    document.body.classList.remove('setup');
    location.hash = '#inbox';
    nav.route();
  };

  // Setting up starts with agreeing to the terms of use; the button waits for the tick.
  const agreement = (label = 'Set up flare0') => {
    const box = h('input', { type: 'checkbox', name: 'terms', checked: !!status.terms });
    const start = h('button', { class: 'primary big', type: 'button', disabled: !status.terms }, label);
    box.addEventListener('change', () => (start.disabled = !box.checked));
    start.addEventListener('click', async () => {
      start.disabled = true;
      await act('POST', '/welcome/terms');
      if (status.terms && !status.needed) return leave();
      if (status.terms) pref.set('welcome', 'started');
      draw();
    });
    return [
      h('label', { class: 'choice' }, box, h('span', {}, 'I agree to the terms of use', h('small', {}, 'In short: what you make with flare0 is yours and is your responsibility, and it must not be used to harm or deceive people. flare0 is free, but Claude, Cloudflare and GitHub may charge you for what you use, and you pay them directly. flare0 comes with no warranty.'))),
      h('p', { class: 'muted' }, h('button', { class: 'linkish', type: 'button', onclick: termsSheet }, 'Read the terms of use')),
      start,
    ];
  };

  const screens = {
    intro: () =>
      status.returning
        ? frame(
            'intro',
            h('span', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '' }), 'One thing before you carry on'),
            h('p', { class: 'lead' }, status.termsChanged ? 'The terms of use have changed.' : 'flare0 now comes with terms of use.', ' Please read them and agree, and you are back where you were. Nothing of yours has changed.'),
            agreement('Carry on'),
          )
        : frame(
            'intro',
            h('span', { class: 'brand' }, h('img', { src: '/icon.svg', alt: '' }), 'Welcome to flare0'),
            h('p', { class: 'lead' }, 'Say what app you want. Claude plans it with you and builds it while you watch it run. When you like it, one button puts it on the internet.'),
            h('p', { class: 'muted' }, 'Everything is yours. Your apps run on your own Cloudflare account, their code is kept on your own GitHub, and Claude works through your own Claude plan. Setting those up takes about ten minutes, and you only do it once.'),
            agreement(),
            h('button', { class: 'big', type: 'button', onclick: lookAround }, 'Look around first'),
            h('p', { class: 'muted center' }, 'Look around opens a pretend flare0 to try. Nothing in it is real, and nothing you make there is kept.'),
          ),

    install: () => {
      const job = status.claude.install;
      return frame(
        'install',
        'Get Claude Code',
        h('p', { class: 'lead' }, 'Claude Code is the program from Anthropic that does the building. flare0 downloads it from Anthropic and keeps it on this Mac.'),
        job?.state === 'running'
          ? waiting('Downloading Claude Code. This can take a minute or two…')
          : [job?.error ? h('p', { class: 'error', role: 'alert' }, job.error) : null, h('button', { class: 'primary big', type: 'button', onclick: () => act('POST', '/welcome/install') }, job?.error ? 'Try again' : 'Download Claude Code')],
      );
    },

    claude: () => {
      const error = h('p', { class: 'error', role: 'alert' });
      const key = h('input', { type: 'password', name: 'apiKey', placeholder: 'sk-ant-…', autocomplete: 'off', 'aria-label': 'Anthropic API key' });
      const form = h('form', { class: 'stack' }, h('p', { class: 'muted' }, 'Pay Anthropic for what you use, without a plan. Create a key on the Anthropic console, then paste it here. ', out(LINKS.keys, 'Open the Anthropic console')), key, error, h('button', { type: 'submit' }, 'Use this key'));
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        try {
          status = await api('PUT', '/welcome/key', { apiKey: key.value });
          draw();
        } catch (err) {
          error.textContent = err.message;
        }
      });
      return frame(
        'claude',
        'Sign in to Claude',
        h('p', { class: 'lead' }, 'flare0 builds with your own Claude plan. That needs a paid plan from Claude: Pro or Max.'),
        numbered('Press the button below. A Claude page opens in your browser.', 'Sign in there, or create an account, and press Authorize.', 'Come back to flare0. This screen moves on by itself.'),
        signInControl('claude', status.claude.job, { label: 'Sign in to Claude', during: 'Waiting for you to finish on the Claude page…', act }),
        h('p', { class: 'muted' }, 'No paid plan yet? ', out(LINKS.plans, 'See Claude plans')),
        h('details', {}, h('summary', {}, 'Use an Anthropic API key instead'), form),
      );
    },

    github: () =>
      frame(
        'github',
        'Connect GitHub',
        h('p', { class: 'lead' }, 'GitHub keeps a private copy of the code of every app you make, so nothing is lost and any change can be undone. It is free.'),
        numbered(
          ['No GitHub account yet? Make one first, then come back here. ', out(LINKS.githubSignUp, 'Create a free GitHub account')],
          'Press Connect GitHub. flare0 shows you a short code.',
          'Press “Copy the code and open GitHub”. On the GitHub page, paste the code and press Continue, then press Authorize.',
          'Come back to flare0. This screen moves on by itself.',
        ),
        signInControl('github', status.github.job, { label: 'Connect GitHub', act }),
      ),

    cloudflare: () =>
      frame(
        'cloudflare',
        'Connect Cloudflare',
        h('p', { class: 'lead' }, 'Cloudflare is where your apps run and get their address on the internet. Its free plan is enough to start.'),
        numbered(
          ['No Cloudflare account yet? Make one first, and press the link in the email Cloudflare sends to confirm your address. ', out(LINKS.cloudflareSignUp, 'Create a free Cloudflare account')],
          'Press Connect Cloudflare. A Cloudflare page opens in your browser.',
          'Sign in there and press Allow.',
          'Come back to flare0. This screen moves on by itself.',
        ),
        signInControl('cloudflare', status.cloudflare.job, { label: 'Connect Cloudflare', during: 'Waiting for you to press Allow on the Cloudflare page…', act }),
      ),

    domain: () => {
      const { domains } = status.domain;
      const next = () => (pref.set('welcome-domain', 'seen'), draw());
      return frame(
        'domain',
        'Give your apps a name of their own',
        h('p', { class: 'lead' }, 'A domain is a name on the internet that belongs to you, like yourname.com.'),
        h(
          'ul',
          { class: 'compare' },
          h('li', {}, h('b', {}, 'Without one'), ' an app’s address looks like my-app.yourname.workers.dev, and the address for using flare0 on your phone changes every time flare0 starts.'),
          h('li', {}, h('b', {}, 'With one'), ' an app can live at app.yourname.com, and your phone keeps one address for good.'),
        ),
        domains.length
          ? [ticked(domains.length === 1 ? `${domains[0]} is on your Cloudflare account.` : `${domains.join(', ')} are on your Cloudflare account.`), h('button', { class: 'primary big', type: 'button', onclick: next }, 'Continue')]
          : [
              h(
                'section',
                { class: 'card stack' },
                h('h2', {}, 'Buy a new domain'),
                h('p', { class: 'muted' }, 'Cloudflare sells domains at what they cost it, with nothing added. A .com is around ten dollars a year.'),
                numbered('Press the button and search for a name you like.', 'Pick one that is free and pay with a card.', 'It shows up here a minute or two later.'),
                out(LINKS.buyDomain, 'Find a domain on Cloudflare', true),
              ),
              h(
                'section',
                { class: 'card stack' },
                h('h2', {}, 'Use a domain you already own'),
                h('p', { class: 'muted' }, 'Your domain stays registered where you bought it. You only tell it to let Cloudflare answer for it.'),
                numbered(
                  'Press the button, type your domain, and choose the Free plan.',
                  'Cloudflare shows you two nameservers: two names ending in ns.cloudflare.com. Keep that page open.',
                  'Sign in at the company you bought the domain from, find its nameservers setting, and replace what is there with Cloudflare’s two.',
                  'The switch can take a few hours. flare0 notices when it is done, so there is no need to wait here.',
                ),
                out(LINKS.addDomain, 'Add my domain to Cloudflare'),
                h('p', { class: 'muted' }, 'Later you can also move the registration itself to Cloudflare, which usually makes renewing cheaper. Cloudflare calls that a transfer, and it is optional.'),
              ),
              waiting('Watching your Cloudflare account for a domain…'),
              h('button', { class: 'big', type: 'button', onclick: () => act('POST', '/welcome/skip-domain') }, 'Not now'),
              h('p', { class: 'muted center' }, 'You can do this any time. flare0 works without a domain.'),
            ],
      );
    },

    phone: () =>
      frame(
        'phone',
        'Use flare0 on your phone',
        h('p', { class: 'lead' }, 'Carry on with your apps from anywhere: your phone talks to flare0 on this Mac. This is optional.'),
        phoneCard(my, { heading: false }),
        h('button', { class: 'primary big', type: 'button', onclick: () => (pref.set('welcome-phone', 'seen'), draw()) }, 'Continue'),
        h('p', { class: 'muted center' }, 'You can switch this on, or off, any time in Settings.'),
      ),

    machine: () => {
      if (!machine) {
        loadMachine().then((loaded) => {
          machine = loaded;
          if (nav.isCurrent(my)) draw();
        });
        return frame('machine', 'A few last choices', waiting('One moment…'));
      }
      return frame(
        'machine',
        'A few last choices',
        h('p', { class: 'lead' }, 'How flare0 lives on this Mac. All of it can be changed later in Settings.'),
        machineForm(machine, () => (pref.set('welcome-machine', 'saved'), draw())),
      );
    },

    done: () =>
      frame(
        'done',
        'You are all set',
        ticked('Claude is ready to build.'),
        ticked('GitHub', status.github.login ? ` (${status.github.login})` : '', ' keeps your code.'),
        ticked('Cloudflare', status.cloudflare.account ? ` (${status.cloudflare.account})` : '', ' runs your apps.'),
        status.domain.domains.length ? ticked(`${status.domain.domains[0]} is ready for your apps.`) : h('p', { class: 'muted' }, 'No domain yet. You can add one later from Settings.'),
        h('button', {
          class: 'primary big',
          type: 'button',
          onclick: async () => {
            try {
              await api('POST', '/welcome/finish');
              leave();
            } catch (err) {
              toast(err.message);
            }
          },
        }, 'Make your first app'),
      ),
  };

  async function lookAround(event) {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = 'Opening…';
    try {
      location.href = (await api('POST', '/welcome/look-around')).url;
    } catch (err) {
      toast(err.message);
      button.disabled = false;
      button.textContent = 'Look around first';
    }
  }

  // Redrawn only when what it shows has changed, so the keyboard and anything typed stay put.
  function draw() {
    const name = current(status);
    const key = JSON.stringify([name, status.claude.install, status.claude.job, status.github.job, status.cloudflare.job, name === 'domain' || name === 'done' ? status.domain : null, name === 'machine' ? !!machine : null]);
    if (key === drawn) return;
    const moved = drawn !== null && JSON.parse(drawn)[0] !== name;
    drawn = key;
    view.replaceChildren(screens[name]());
    if (moved) {
      window.scrollTo(0, 0);
      focusHeading();
      announce(view.querySelector('h1')?.textContent ?? '');
    }
  }

  const check = async () => {
    try {
      status = await api('GET', '/welcome');
    } catch {}
    if (!nav.isCurrent(my)) return;
    draw();
    nav.later(check, CHECK_MS);
  };
  draw();
  nav.later(check, CHECK_MS);
}
