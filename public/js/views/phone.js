// Phone access, in the Mac app's Settings: a switch, a code to scan, and the address behind it.

import { api } from '../api.js';
import { h, toast } from '../dom.js';
import { nav } from '../nav.js';
import { qrSvg } from '../qr.js';
import { LINKS, out, waiting } from './welcome.js';

const CHECK_MS = 2000;
// A code lets one phone in, once, for ten minutes. A fresh one is drawn well before that.
const CODE_MS = 8 * 60_000;

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast(text);
  }
}

// What the lasting address section shows, by where its setup has got to.
function lastingSection(status, domains, act) {
  const { setup, lasting } = status;
  if (setup?.state === 'running') {
    return setup.step === 'allow'
      ? [waiting('A Cloudflare page has opened in your browser. Choose your domain there and press Authorize.'), setup.url ? h('p', { class: 'muted' }, out(setup.url, 'Open the page again')) : null]
      : [waiting('Making the address. This takes a few seconds…')];
  }
  if (lasting) {
    return [
      h('p', {}, 'Your phone always uses ', h('b', {}, `https://${lasting}`), '.'),
      h('button', { type: 'button', onclick: () => act('DELETE', '/phone/address') }, 'Go back to an address that changes'),
      h('p', { class: 'muted' }, `Going back leaves the name ${lasting} in your domain’s records, pointing nowhere. You can remove it in Cloudflare.`),
    ];
  }
  if (!domains.length) {
    return [
      h('p', { class: 'muted' }, 'This needs a domain of your own on your Cloudflare account, like yourname.com. Cloudflare sells them at what they cost it, around ten dollars a year for a .com, or you can bring one you already own.'),
      h('div', { class: 'actions' }, out(LINKS.buyDomain, 'Find a domain on Cloudflare'), out(LINKS.addDomain, 'Add a domain I own')),
    ];
  }
  const error = h('p', { class: 'error', role: 'alert' }, setup?.error ?? '');
  const form = h(
    'form',
    { class: 'stack' },
    h(
      'div',
      { class: 'row domain' },
      h('input', { type: 'text', name: 'sub', value: 'flare0', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, required: true, 'aria-label': 'Name' }),
      h('span', { class: 'muted' }, '.'),
      h('select', { name: 'zone', 'aria-label': 'Domain' }, domains.map((zone) => h('option', { value: zone }, zone))),
    ),
    h('p', { class: 'muted' }, 'A Cloudflare page opens once, to let flare0 add this name to your domain. Choose the same domain there.'),
    error,
    h('button', { class: 'primary', type: 'submit' }, 'Use this address'),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { sub, zone } = Object.fromEntries(new FormData(form));
    act('PUT', '/phone/address', { hostname: `${sub.trim().replace(/\.+$/, '')}.${zone}` }, error);
  });
  return [form];
}

export function phoneCard(my) {
  const card = h('section', { class: 'card stack' });
  let status = null;
  let domains = [];
  let code = { link: null, at: 0, url: null };
  let drawn = null;

  const act = async (method, path, body, errorEl) => {
    try {
      status = await api(method, path, body);
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message;
      else toast(err.message);
    }
    await refresh();
  };

  async function freshCode(force = false) {
    if (status?.state !== 'on') return (code = { link: null, at: 0, url: null });
    if (!force && code.link && code.url === status.url && Date.now() - code.at < CODE_MS) return;
    try {
      const { link, url } = await api('POST', '/phone/join');
      code = { link, url, at: Date.now() };
    } catch {}
  }

  function draw() {
    const key = JSON.stringify([status, code.link, domains]);
    if (key === drawn) return;
    // Left alone while someone is typing in it; the next change of state draws it.
    if (drawn && card.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    drawn = key;
    const { state } = status;
    const box = h('input', { type: 'checkbox', checked: state !== 'off' });
    box.addEventListener('change', () => ((box.disabled = true), act('PUT', '/phone', { on: box.checked })));
    const picture = h('div', { class: 'qr', role: 'img', 'aria-label': 'A code to scan with your phone' });
    if (code.link) picture.innerHTML = qrSvg(code.link);

    const password = h('input', { type: 'text', name: 'password', minlength: 8, required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, 'aria-label': 'New password' });
    const passwordError = h('p', { class: 'error', role: 'alert' });
    const passwordForm = h('form', { class: 'stack' }, h('p', { class: 'muted' }, 'Changing the password signs every phone out. They can scan a new code, or type the new password.'), password, passwordError, h('button', { type: 'submit' }, 'Change password'));
    passwordForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      await act('PUT', '/phone/password', { password: password.value }, passwordError);
      if (!passwordError.textContent) toast('Password changed');
    });

    const parts = [
      h('div', { class: 'row' }, h('h2', {}, 'Use flare0 on your phone'), h('span', { class: 'muted' }, state === 'on' ? 'On' : state === 'starting' ? 'Starting…' : 'Off')),
      h('label', { class: 'choice' }, box, h('span', {}, 'Phone access', h('small', {}, 'Scan a code with your phone and carry on from anywhere. flare0 keeps running on this Mac, so the Mac has to be on.'))),
      state === 'starting' ? waiting('Getting an address for your phone. This takes about half a minute…') : null,
      state === 'failed' ? h('p', { class: 'error', role: 'alert' }, status.error) : null,
      state === 'on' && code.link
        ? [
            picture,
            h('p', { class: 'center' }, 'Point your phone’s camera at this code and tap the link it shows.'),
            h('div', { class: 'link-row' }, h('a', { class: 'link', href: status.url, target: '_blank', rel: 'noopener' }, h('span', { class: 'kind' }, 'Address'), h('b', {}, status.url.replace(/^https:\/\//, '')), h('span', { class: 'muted' }, status.lasting ? 'Stays the same' : 'Changes each time flare0 starts')), h('button', { class: 'small', type: 'button', onclick: () => copy(status.url) }, 'Copy')),
            h('p', { class: 'muted' }, 'A code lets one phone in and stops working after ten minutes. ', h('button', { class: 'linkish', type: 'button', onclick: async () => (await freshCode(true), draw()) }, 'Draw a new code')),
            h('p', { class: 'muted' }, 'If a phone asks for a password, it is ', h('b', { class: 'v' }, status.password), '.'),
            h('p', { class: 'muted' }, 'While this is on and the Mac is plugged in, flare0 keeps the Mac awake. Closing the lid still puts it to sleep.'),
          ]
        : null,
      h('details', {}, h('summary', {}, status.lasting ? 'Your lasting address' : 'Keep one address for good'), h('div', { class: 'stack' }, lastingSection(status, domains, act))),
      status.password ? h('details', {}, h('summary', {}, 'Change the password'), passwordForm) : null,
    ];
    card.replaceChildren(...parts.flat(Infinity).filter(Boolean));
  }

  async function refresh() {
    try {
      status = await api('GET', '/phone');
      await freshCode();
    } catch {}
    if (status) draw();
  }

  const check = async () => {
    if (!nav.isCurrent(my)) return;
    await refresh();
    setTimeout(check, CHECK_MS);
  };
  api('GET', '/welcome')
    .then((welcome) => (domains = welcome.domain.domains))
    .catch(() => {})
    .then(check);
  return card;
}
