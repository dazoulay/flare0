import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

// What an app uses on Cloudflare beyond the Worker that runs it, read from its wrangler.toml and
// its code, in the words flare0 uses for each with its owner. Claude adds a service by writing
// it into wrangler.toml; flare0 creates what has to exist on the owner's Cloudflare account when
// the app goes live, and says so in the conversation and in the Architecture tab.

// Stands in for the id of a database or key-value store until flare0 has made the real one.
// Wrangler accepts it for a preview on this machine.
export const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';

const REAL_ID = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

// `made` says who brings the thing into being: "flare0" creates it on the owner's account,
// "cloudflare" makes it by itself the first time it is needed, and null is nothing to create.
const KINDS = {
  d1: { title: 'Database', a: 'a database', product: 'Cloudflare D1', does: 'Keeps the app’s data in tables.', made: 'flare0', header: '[[d1_databases]]', idKey: 'database_id', nameKey: 'database_name' },
  kv: { title: 'Key-value store', a: 'a key-value store', product: 'Workers KV', does: 'Keeps small things by name, such as settings and sign-ins.', made: 'flare0', header: '[[kv_namespaces]]', idKey: 'id' },
  r2: { title: 'File storage', a: 'file storage', product: 'Cloudflare R2', does: 'Keeps files such as pictures and uploads.', made: 'flare0', header: '[[r2_buckets]]', nameKey: 'bucket_name' },
  ai: { title: 'AI models', a: 'AI models', product: 'Workers AI', does: 'Runs AI models on Cloudflare when the app asks for one.', made: null, header: '[ai]', setup: 'Nothing to create: Cloudflare runs them as the app asks, and may charge for use beyond its free allowance.' },
  gateway: { title: 'AI Gateway', a: 'an AI Gateway', product: 'Cloudflare AI Gateway', does: 'Keeps a record of the app’s AI calls, and can limit and reuse them.', made: 'cloudflare', setup: 'Cloudflare creates it on your account the first time the app uses it.' },
  do: { title: 'Durable Object', a: 'a Durable Object', product: 'Durable Objects', does: 'Keeps something live in one place, such as a room or a counter.', made: null, header: '[[durable_objects.bindings]]', bindingKey: 'name', nameKey: 'class_name', setup: 'Nothing to create: it is part of the app and goes live with it.' },
  queue: { title: 'Queue', a: 'a queue', product: 'Cloudflare Queues', does: 'Lines up work for the app to do a little later.', made: 'cloudflare', header: '[[queues.producers]]', nameKey: 'queue', setup: 'Cloudflare creates it on your account when the app goes live.' },
  cron: { title: 'Schedule', a: 'a schedule', product: 'Cron Triggers', does: 'Runs part of the app at set times.', made: null, setup: 'Nothing to create: it goes live with the app.' },
  vectorize: { title: 'Search by meaning', a: 'search by meaning', product: 'Vectorize', does: 'Finds things that mean something alike.', made: 'owner', header: '[[vectorize]]', nameKey: 'index_name', setup: 'flare0 cannot create this one: its index has to exist on your Cloudflare account before the app goes live.' },
  browser: { title: 'Browser', a: 'a browser', product: 'Browser Rendering', does: 'Opens web pages to read them or to take a picture of them.', made: null, header: '[browser]', setup: 'Nothing to create: Cloudflare runs it as the app asks, and may charge for use beyond its free allowance.' },
  analytics: { title: 'Counting', a: 'counting of what happens', product: 'Workers Analytics Engine', does: 'Counts what happens in the app, to look at later.', made: null, header: '[[analytics_engine_datasets]]', nameKey: 'dataset', setup: 'Nothing to create: it goes live with the app.' },
  email: { title: 'Sending email', a: 'sending email', product: 'Cloudflare Email', does: 'Lets the app send email.', made: 'owner', header: '[[send_email]]', bindingKey: 'name', setup: 'flare0 cannot set this one up: the address it sends from has to be set up on your Cloudflare account.' },
};

const article = (kind) => KINDS[kind].a;

// The sections of a wrangler.toml, each with the lines it spans and the plain fields in it.
function sections(toml) {
  const lines = toml.split('\n');
  const found = [];
  let current = { header: '', start: 0, fields: {} };
  lines.forEach((line, at) => {
    const header = line.match(/^\s*(\[\[?[^\]]+\]\]?)\s*(#.*)?$/);
    if (header) {
      found.push({ ...current, end: at });
      current = { header: header[1].replace(/\s+/g, ''), start: at + 1, fields: {} };
      return;
    }
    const pair = line.match(/^\s*([\w-]+)\s*=\s*"([^"]*)"/);
    if (pair) current.fields[pair[1]] = pair[2];
  });
  found.push({ ...current, end: lines.length });
  return found;
}

// Every Cloudflare service the app uses: [{ kind, binding, name, id, pending, at }]. `pending`
// is a database or store that is asked for and not made yet, or file storage with no name;
// `at` is where its section sits, for fill(). `source` is the Worker's code, where the use of an
// AI Gateway shows, since nothing in wrangler.toml names one.
export function services(toml = '', source = '') {
  const found = [];
  for (const section of sections(toml)) {
    const kind = Object.keys(KINDS).find((key) => KINDS[key].header === section.header);
    if (!kind) continue;
    const { idKey, nameKey, bindingKey = 'binding' } = KINDS[kind];
    const id = idKey ? section.fields[idKey] ?? '' : null;
    const name = nameKey ? section.fields[nameKey] ?? '' : '';
    const pending = idKey ? !REAL_ID.test(id) || id === PLACEHOLDER : kind === 'r2' ? !BUCKET.test(name) : false;
    found.push({ kind, binding: section.fields[bindingKey] ?? '', name, id: pending ? null : id, pending, at: { start: section.start, end: section.end } });
  }
  const crons = [...toml.matchAll(/^\s*crons\s*=\s*\[([^\]]*)\]/gm)].flatMap((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((cron) => cron[1]));
  if (crons.length) found.push({ kind: 'cron', binding: '', name: crons.join(', '), id: null, pending: false });
  const gateway = source.match(/gateway\s*:\s*\{\s*id\s*:\s*['"`]([\w-]+)['"`]/)?.[1] ?? source.match(/\.gateway\(\s*['"`]([\w-]+)['"`]/)?.[1] ?? (/gateway\.ai\.cloudflare\.com/.test(source) ? 'default' : null);
  if (gateway) found.push({ kind: 'gateway', binding: '', name: gateway, id: null, pending: false });
  return found;
}

// One service told from another across a change to the files.
export const serviceKey = (service) => `${service.kind}:${service.binding || service.name}`;

// wrangler.toml with what was made for a pending service written into its section: the id of a
// database or store, or the name of the file storage.
export function fill(toml, service, value) {
  const key = KINDS[service.kind].idKey ?? KINDS[service.kind].nameKey;
  const lines = toml.split('\n');
  const { start, end } = service.at;
  const line = `${key} = "${value}"`;
  const at = lines.findIndex((text, index) => index >= start && index < end && new RegExp(`^\\s*${key}\\s*=`).test(text));
  if (at >= 0) lines[at] = line;
  else {
    // After the last line of the section that says anything.
    let last = start - 1;
    for (let index = start; index < end; index++) if (lines[index].trim()) last = index;
    lines.splice(last + 1, 0, line);
  }
  return lines.join('\n');
}

// What a new thing on Cloudflare is called: the app's own name for the first of its kind, and
// that with the binding after it for the rest. `taken` are names this project already uses.
export function cloudName(slug, service, taken = []) {
  const suffix = (service.binding || service.kind).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || service.kind;
  const wanted = service.kind === 'r2' ? [`${slug}-${suffix === 'r2' ? 'files' : suffix}`] : [slug, `${slug}-${suffix}`];
  for (let n = 2; n < 20; n++) wanted.push(`${wanted.at(-1).replace(/-\d+$/, '')}-${n}`);
  return wanted.find((name) => !taken.includes(name)).slice(0, 63).replace(/-+$/, '');
}

// The service in plain words, with where it stands on the owner's account. `resources` are the
// things flare0 made for this project; `live` is whether the app is on the internet.
export function describe(service, resources = [], live = false) {
  const kind = KINDS[service.kind];
  const mine = resources.some((resource) => resource.type === service.kind && (service.kind === 'r2' ? resource.name === service.name : resource.cf_id === service.id));
  let state = 'none';
  let status = kind.setup ?? '';
  if (kind.made === 'flare0') {
    const called = service.name && service.kind !== 'kv' ? `, called ${service.name}` : '';
    if (mine) [state, status] = ['made', `flare0 created it on your Cloudflare account${called}.`];
    else if (service.pending || (service.kind === 'r2' && !live)) [state, status] = ['waiting', 'flare0 creates it on your Cloudflare account when the app goes live. Until then the preview keeps a stand-in on this Mac.'];
    else [state, status] = ['yours', `It is on your Cloudflare account${called}. flare0 did not make it, and will not delete it with the project.`];
  } else if (kind.made === 'cloudflare') state = 'cloudflare';
  else if (kind.made === 'owner') state = 'owner';
  return { kind: service.kind, title: kind.title, product: kind.product, does: kind.does, binding: service.binding, name: service.name, state, status };
}

// What the conversation is told when a turn of Claude's leaves the app using something it did
// not use before, or no longer using something it did.
export function added(service) {
  const kind = KINDS[service.kind];
  const tail = kind.made === 'flare0' ? (service.pending || service.kind === 'r2' ? 'flare0 creates it on your Cloudflare account when the app goes live. Until then the preview keeps a stand-in on this Mac.' : 'It is one already on your Cloudflare account.') : kind.setup;
  return `This app now uses ${article(service.kind)} (${kind.product}). ${tail}`;
}

export function dropped(service, resources = []) {
  const mine = resources.some((resource) => resource.type === service.kind);
  return `This app no longer uses ${article(service.kind)} (${KINDS[service.kind].product}).${mine ? ' The one flare0 made is still on your Cloudflare account, with what is in it, until the project is deleted.' : ''}`;
}

export const created = (service, name) => `Created ${article(service.kind)} on your Cloudflare account, called ${name}.`;
// One of that name was there already, so nothing was made: the app is given that one, with what is in it.
export const reused = (service, name) => `Your Cloudflare account already had ${article(service.kind)} called ${name}, so the app uses that one. What is stored in it is kept.`;

const CODE = /\.(js|mjs|ts)$/;
const MAX_FILES = 200;
const MAX_BYTES = 300_000;

// The services of the project in this folder, read from its settings and from the Worker's code.
export async function readServices(dir) {
  const toml = await readFile(join(dir, 'wrangler.toml'), 'utf8').catch(() => '');
  const texts = [];
  let seen = 0;
  async function visit(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (seen >= MAX_FILES) return;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) await visit(path);
      } else if (entry.isFile() && CODE.test(entry.name)) {
        seen++;
        if ((await stat(path)).size <= MAX_BYTES) texts.push(await readFile(path, 'utf8'));
      }
    }
  }
  await visit(join(dir, 'src'));
  return services(toml, texts.join('\n'));
}
