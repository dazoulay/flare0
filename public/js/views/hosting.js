import { api } from '../api.js';
import { h, submitting, toast } from '../dom.js';
import { nav } from '../nav.js';
import { deleteSheet, renameSheet } from '../sheets.js';

const onThisMachine = () => ['localhost', '127.0.0.1'].includes(location.hostname);
const reachable = () => /^(localhost|\[.*\]|[\d.]+)$/.test(location.hostname);

// Copies an address. Plain http pages have no clipboard access, so there it goes by way of a hidden field.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = h('textarea', { style: 'position: fixed; opacity: 0' }, text);
    document.body.append(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    if (!copied) return toast(text);
  }
  toast('Address copied');
}

// An address to open, with a button beside it to copy it.
const link = (label, href, detail) =>
  h(
    'div',
    { class: 'link-row' },
    h('a', { class: 'link', href, target: '_blank', rel: 'noopener' }, h('span', { class: 'kind' }, label), h('b', {}, href.replace(/^https?:\/\//, '')), h('span', { class: 'muted' }, detail)),
    h('button', { class: 'small', type: 'button', 'aria-label': `Copy the ${label.toLowerCase()} address`, onclick: () => copyText(href) }, 'Copy'),
  );

// Where the app runs: only on this machine, or on the internet, and whether that copy is current.
function appCard(project, actions) {
  const { url, undeployed, connected, busy, preview } = project;
  const can = connected.cloudflare && project.phase !== 'plan';
  const at = project.versions ?? {};
  const number = project.versions?.current ? ` v${project.versions.current}` : '';
  const [title, detail] = !url
    ? ['Local only', `This app runs on this machine and is not on the internet. ${connected.cloudflare ? 'Deploy it to put it there.' : 'Connect Cloudflare in Settings to deploy it.'}`]
    : undeployed
      ? ['Live, with changes pending', 'The app on the internet is older than the code here. New changes stay on this machine until you deploy them.']
      : ['Live and up to date', 'The app on the internet matches the code here. The next changes will wait for you to deploy them.'];
  return h(
    'section',
    { class: 'card stack' },
    h('div', { class: 'row' }, h('h2', {}, title), h('span', { class: `dot ${url && !undeployed ? 'ok' : ''}` })),
    h('p', { class: 'muted' }, detail),
    // Which version each copy is running, so it is plain what deploying would change.
    h(
      'div',
      { class: 'envs' },
      h('div', {}, h('span', { class: 'muted' }, 'Preview'), h('b', {}, at.current ? `v${at.current}` : '–'), h('span', { class: 'muted' }, 'the code as it is now')),
      h('div', {}, h('span', { class: 'muted' }, 'Live'), h('b', {}, url ? (at.live ? `v${at.live}` : '–') : 'Not live'), h('span', { class: 'muted' }, !url ? 'not on the internet yet' : undeployed && at.current && at.live ? `${at.current - at.live} ${at.current - at.live === 1 ? 'version' : 'versions'} behind` : 'up to date')),
    ),
    url && link('Live app', url, 'On your Cloudflare account'),
    preview && reachable() && link('Local preview', `http://${location.hostname}:${preview.port}`, !preview.ready ? 'Starting…' : onThisMachine() ? 'Only on this machine' : 'Any device on this network'),
    preview?.url && link('Shared preview', preview.url, 'Anyone with this address'),
    h(
      'div',
      { class: 'actions' },
      can && (!url || undeployed) && h('button', { class: 'primary', type: 'button', disabled: busy, onclick: actions.redeploy }, url ? `Deploy${number} to live` : `Go live with${number || ' it'}`),
      can && url && !undeployed && h('button', { type: 'button', disabled: busy, onclick: actions.redeploy }, 'Redeploy'),
      h('button', { type: 'button', onclick: () => actions.preview(!preview) }, preview ? 'Stop preview' : 'Start preview'),
    ),
  );
}

// The address the deployed app answers on: its workers.dev one, or a domain of your own.
function domainCard(project, actions) {
  const typed = h('input', { type: 'text', name: 'domain', value: project.domain ?? '', placeholder: 'app.example.com', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, 'aria-label': 'Your domain' });
  const fields = h('div', {}, typed);
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h(
    'form',
    { class: 'stack' },
    fields,
    h('p', { class: 'muted' }, 'The domain must already be on your Cloudflare account. Cloudflare sets up the DNS record and certificate.'),
    error,
    h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'submit' }, project.domain ? 'Change address' : 'Use this address'), project.domain && h('button', { type: 'button', onclick: () => actions.setDomain('') }, 'Remove')),
  );
  form.addEventListener(
    'submit',
    submitting(form, error, ({ domain, sub, zone }) => actions.setDomain(zone ? [sub.trim().replace(/\.+$/, ''), zone].filter(Boolean).join('.') : domain, true)),
  );
  // When the connection may list the account's domains, pick one and optionally name a subdomain.
  api('GET', `/projects/${project.id}/domain`)
    .then(({ zones, suggested, name }) => {
      // With no domain on the account yet, say how to get one, where it helps most.
      if (!zones.length) return void form.before(h('p', { class: 'muted' }, 'No domain of your own yet? Cloudflare sells them at what they cost it, around ten dollars a year for a .com, and one you already own can be added too. ', h('a', { href: 'https://dash.cloudflare.com/?to=/:account/domains/register', target: '_blank', rel: 'noopener' }, 'Find a domain on Cloudflare')));
      const current = zones.filter((zone) => project.domain === zone || project.domain?.endsWith(`.${zone}`)).sort((x, y) => y.length - x.length)[0];
      // A project with no address yet is offered its own name on the suggested domain.
      const sub = current ? project.domain.slice(0, -current.length).replace(/\.$/, '') : project.domain ? '' : name;
      fields.replaceChildren(
        h(
          'div',
          { class: 'row domain' },
          h('input', { type: 'text', name: 'sub', value: sub, placeholder: 'app (optional)', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, 'aria-label': 'Subdomain' }),
          h('span', { class: 'muted' }, '.'),
          h('select', { name: 'zone', 'aria-label': 'Domain' }, zones.map((zone) => h('option', { value: zone, selected: zone === (current ?? suggested) }, zone))),
        ),
      );
    })
    .catch(() => {});
  const status = !project.domain
    ? 'The live app uses its workers.dev address. You can give it an address on a domain of your own.'
    : project.url === `https://${project.domain}` && !project.undeployed
      ? `The live app answers on ${project.domain}.`
      : `${project.domain} is set and takes effect with the next deploy.`;
  return h('section', { class: 'card stack' }, h('h2', {}, 'Address'), h('p', { class: 'muted' }, status), form);
}

// Where the code is kept. Changes are committed without being asked.
function codeCard(project) {
  const [title, detail] = !project.repo_url
    ? ['Code on this machine', 'Every change is committed here automatically. Connect GitHub in Settings to back it up.']
    : project.unsaved
      ? ['Code not fully backed up', 'Every change is committed on this machine, but the latest is not on GitHub yet. It is pushed with the next change.']
      : ['Code saved to GitHub', 'Every change is committed and pushed automatically.'];
  return h(
    'section',
    { class: 'card stack' },
    h('div', { class: 'row' }, h('h2', {}, title), h('span', { class: `dot ${project.repo_url && !project.unsaved ? 'ok' : ''}` })),
    h('p', { class: 'muted' }, detail),
    project.repo_url && link('Repository', project.repo_url, 'Private, on your GitHub account'),
  );
}

// `actions` is { preview(on), redeploy(), setDomain(domain, strict) }, supplied by the project view.
export function hostingPanel(project, _insights, actions) {
  return [
    appCard(project, actions),
    domainCard(project, actions),
    codeCard(project),
    h('button', { class: 'big', type: 'button', onclick: () => renameSheet(project, () => nav.route()) }, 'Rename project'),
    h('button', { class: 'danger big', type: 'button', onclick: () => deleteSheet(project, () => (location.hash = 'inbox')) }, 'Delete project'),
  ];
}
