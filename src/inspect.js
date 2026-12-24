import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', '.wrangler']);
const TEXT = /\.(js|mjs|ts|json|toml|html|css|md|txt|sql|svg|vars|env)$|^\.(dev\.vars|env.*)$/i;
const MAX_FILES = 800;
const MAX_BYTES = 500_000;

const SECRET_PATTERNS = [
  ['Anthropic API key', /sk-ant-[\w-]{20,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['Cloudflare token', /\bcfut_[A-Za-z0-9]{30,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Stripe live key', /\bsk_live_[A-Za-z0-9]{20,}/],
  ['Slack token', /\bxox[baprs]-[\w-]{10,}/],
  ['OpenAI key', /\bsk-[A-Za-z0-9]{40,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

async function walk(root) {
  const files = [];
  async function visit(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (files.length >= MAX_FILES) return;
      if (SKIP.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const name = relative(root, path);
        const text = TEXT.test(entry.name) && (await stat(path)).size <= MAX_BYTES ? await readFile(path, 'utf8') : null;
        files.push({ name, text });
      }
    }
  }
  await visit(root);
  return files;
}

const unique = (list) => [...new Set(list)].sort();
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);

function section(toml, header) {
  const blocks = [];
  const escaped = header.replace(/[[\]]/g, '\\$&');
  for (const match of toml.matchAll(new RegExp(`^${escaped}\\s*\\n((?:(?!^\\[).*\\n?)*)`, 'gm'))) {
    blocks.push(Object.fromEntries([...match[1].matchAll(/^\s*([\w-]+)\s*=\s*(.+)$/gm)].map(([, key, value]) => [key, value.trim().replace(/^"|"$/g, '')])));
  }
  return blocks;
}

function architecture(files) {
  const toml = files.find((file) => file.name === 'wrangler.toml')?.text ?? '';
  const top = toml.split(/^\[/m)[0];
  const field = (key) => top.match(new RegExp(`^${key}\\s*=\\s*"(.+)"`, 'm'))?.[1] ?? null;
  const assetsDir = section(toml, '[assets]')[0]?.directory?.replace(/^\.\//, '') ?? null;
  const inAssets = (file) => assetsDir && file.name.startsWith(`${assetsDir}/`);
  const code = files.filter((file) => file.text != null && /\.(js|mjs|ts)$/.test(file.name) && !inAssets(file));
  const source = code.map((file) => file.text).join('\n');

  const bindings = [
    ...section(toml, '[[d1_databases]]').map((b) => ({ type: 'D1 database', name: b.binding, detail: b.database_name })),
    ...section(toml, '[[kv_namespaces]]').map((b) => ({ type: 'KV store', name: b.binding, detail: null })),
    ...section(toml, '[[r2_buckets]]').map((b) => ({ type: 'R2 bucket', name: b.binding, detail: b.bucket_name })),
    ...section(toml, '[[durable_objects.bindings]]').map((b) => ({ type: 'Durable Object', name: b.name, detail: b.class_name })),
    ...section(toml, '[[queues.producers]]').map((b) => ({ type: 'Queue', name: b.binding, detail: b.queue })),
    ...section(toml, '[ai]').map((b) => ({ type: 'Workers AI', name: b.binding, detail: null })),
  ];
  const docs = files.map((file) => file.name).filter((name) => name === 'GLOSSARY.md' || name === 'CONTEXT.md' || name.startsWith('docs/adr/'));
  return {
    worker: { name: field('name'), entry: field('main'), compatibilityDate: field('compatibility_date') },
    frontend: assetsDir ? { directory: assetsDir, pages: files.filter((file) => inAssets(file) && file.name.endsWith('.html')).map((file) => file.name.slice(assetsDir.length)) } : null,
    routes: unique(all(source, /['"`](\/api\/[\w\-/:.]*)/g)),
    bindings,
    tables: unique(all(source, /CREATE TABLE (?:IF NOT EXISTS )?["`]?(\w+)/gi)),
    crons: all(toml, /crons\s*=\s*\[([^\]]*)\]/g).flatMap((list) => all(list, /"([^"]+)"/g)),
    docs,
    files: files.length,
    lines: files.reduce((total, file) => total + (file.text ? file.text.split('\n').length : 0), 0),
  };
}

function security(files, arch, project) {
  const toml = files.find((file) => file.name === 'wrangler.toml')?.text ?? '';
  const texts = files.filter((file) => file.text != null);
  const assetsDir = arch.frontend?.directory;
  const isFront = (file) => assetsDir && file.name.startsWith(`${assetsDir}/`);
  const back = texts.filter((file) => /\.(js|mjs|ts)$/.test(file.name) && !isFront(file));
  const front = texts.filter(isFront);
  const backSource = back.map((file) => file.text).join('\n');
  const where = (list, pattern) => list.filter((file) => pattern.test(file.text)).map((file) => file.name);
  const checks = [];
  // Each check belongs to a group, set before the checks in it are added, so the list reads by topic.
  let group = '';
  const add = (id, title, status, detail) => checks.push({ id, group, title, status, detail });
  const list = (names) => names.slice(0, 5).join(', ');

  group = 'Secrets';
  const leaks = texts.flatMap((file) => SECRET_PATTERNS.filter(([, pattern]) => pattern.test(file.text)).map(([label]) => `${label} in ${file.name}`));
  add('secrets', 'No secrets in the code', leaks.length ? 'warn' : 'pass', leaks.length ? `${leaks.slice(0, 5).join('; ')}. Move them to Worker secrets and rotate them.` : `Scanned ${texts.length} files for API keys and private keys.`);

  const riskyVars = Object.keys(section(toml, '[vars]')[0] ?? {}).filter((key) => /secret|token|password|passwd|api_?key|private/i.test(key));
  add('vars', 'Config holds no credentials', riskyVars.length ? 'warn' : 'pass', riskyVars.length ? `wrangler.toml [vars] has ${riskyVars.join(', ')}, which is stored in plain text. Use Worker secrets.` : 'wrangler.toml has no plain-text credentials.');

  const secretFiles = files.map((file) => file.name).filter((name) => /(^|\/)(\.dev\.vars|\.env(\.[\w.-]+)?)$/.test(name) && !/\.example$/.test(name));
  const ignored = files.find((file) => file.name === '.gitignore')?.text ?? '';
  const exposed = secretFiles.filter((name) => !ignored.split('\n').some((line) => line.trim() && name.split('/').pop().startsWith(line.trim().replace(/\*$/, ''))));
  add('gitignore', 'Local secret files stay out of the repository', exposed.length ? 'warn' : 'pass', exposed.length ? `${list(exposed)} is not listed in .gitignore, so it would be committed and pushed.` : secretFiles.length ? `${list(secretFiles)} is ignored by git.` : 'No .dev.vars or .env files, and .gitignore would keep them out.');

  const stored = where(front, /(localStorage|sessionStorage)\.setItem\(\s*['"`][^'"`]*(token|password|secret|api_?key)/i);
  if (front.length) add('storage', 'No credentials kept in browser storage', stored.length ? 'warn' : 'pass', stored.length ? `${list(stored)} saves a token or password in browser storage, where any script on the page can read it.` : 'The pages do not save tokens or passwords in browser storage.');

  group = 'Data';
  const queries = (backSource.match(/\.prepare\(/g) ?? []).length;
  if (queries || /\benv\.\w+\.exec\(/.test(backSource)) {
    const unsafe = where(back, /\.(prepare|exec)\(\s*(`[^`]*\$\{|[^)]*['"`]\s*\+)/);
    add('sql', 'Database queries use bound parameters', unsafe.length ? 'warn' : 'pass', unsafe.length ? `Queries built from strings in ${unsafe.join(', ')} can allow SQL injection.` : `${queries} prepared ${queries === 1 ? 'query' : 'queries'}, none built from strings.`);
  }

  if (/password/i.test(backSource)) {
    const weak = where(back, /\b(md5|sha-?1)\b/i);
    const strong = /pbkdf2|bcrypt|scrypt|argon2/i.test(backSource);
    add('passwords', 'Passwords are hashed properly', weak.length ? 'warn' : strong ? 'pass' : 'note', weak.length ? `${list(weak)} uses MD5 or SHA-1, which are too fast to protect passwords. Use PBKDF2 from Web Crypto.` : strong ? 'Passwords go through a slow hash made for the purpose.' : 'The code handles passwords but no slow hash (PBKDF2, bcrypt, scrypt, Argon2) was found. Confirm they are never stored as typed.');
  }

  const leaky = where(back, /\.stack\b/);
  if (back.length) add('errors', 'Errors do not reveal internals', leaky.length ? 'warn' : 'pass', leaky.length ? `${list(leaky)} uses an error's stack trace. Sent to a visitor, it shows how the code is laid out.` : 'No stack traces are sent to visitors.');

  group = 'Browser';
  const wildcard = where(back, /Access-Control-Allow-Origin['"`]?\s*[:,]\s*['"`]\*/i);
  add('cors', 'Other sites cannot call the API', wildcard.length ? 'warn' : 'pass', wildcard.length ? `${wildcard.join(', ')} allows every origin (Access-Control-Allow-Origin: *).` : 'No wildcard CORS header.');

  if (front.length) {
    const raw = where(front, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\(|document\.write\(|\beval\(|new Function\(/);
    add('html', 'Pages do not inject raw HTML', raw.length ? 'warn' : 'pass', raw.length ? `${raw.join(', ')} writes HTML or runs text as code. With user content this can allow script injection.` : 'No innerHTML, document.write or eval in the pages.');

    const unpinned = front.filter((file) => (file.text.match(/<script\b[^>]*\bsrc=["']https?:\/\/[^>]*>/gi) ?? []).some((tag) => !/\bintegrity=/i.test(tag))).map((file) => file.name);
    add('scripts', 'Scripts from other sites are pinned', unpinned.length ? 'warn' : 'pass', unpinned.length ? `${list(unpinned)} loads a script from another site without an integrity value, so that site could change what runs on your page.` : 'Every script is your own, or pinned with an integrity value.');
  }

  const cookies = backSource.match(/Set-Cookie['"`]?\s*[,:]\s*[`'"][^`'"]*/gi) ?? [];
  if (cookies.length) {
    const loose = cookies.filter((cookie) => !/httponly/i.test(cookie) || !/secure/i.test(cookie) || !/samesite/i.test(cookie)).length;
    add('cookies', 'Cookies are locked down', loose ? 'warn' : 'pass', loose ? `${loose} of ${cookies.length} cookies is missing HttpOnly, Secure or SameSite.` : `${cookies.length === 1 ? 'The cookie is' : `All ${cookies.length} cookies are`} HttpOnly, Secure and SameSite.`);
  }

  const everything = texts.map((file) => file.text).join('\n');
  const missing = [
    ['Content-Security-Policy', /content-security-policy/i],
    ['X-Content-Type-Options', /x-content-type-options/i],
    ['Referrer-Policy', /referrer-policy/i],
    ['framing protection', /x-frame-options|frame-ancestors/i],
  ].filter(([, pattern]) => !pattern.test(everything)).map(([name]) => name);
  add('headers', 'Protective headers', missing.length ? 'note' : 'pass', missing.length ? `Not set: ${missing.join(', ')}. They limit what a page can load and who can embed it.` : 'Content-Security-Policy, X-Content-Type-Options, Referrer-Policy and framing protection are all set.');

  group = 'Access';
  if (arch.routes.length) {
    const guarded = /authorization|cookie|session|password|bearer|jwt|cf-access/i.test(backSource);
    add('auth', 'API access', guarded ? 'pass' : 'note', guarded ? 'The Worker code checks credentials. Confirm every private route is covered.' : `${arch.routes.length} API ${arch.routes.length === 1 ? 'route' : 'routes'} with no sign-in: anyone with the address can call them.`);

    const limited = /rate.?limit/i.test(everything);
    add('ratelimit', 'Limits on repeated requests', limited ? 'pass' : 'note', limited ? 'The code or its configuration limits how fast it can be called.' : 'Nothing limits how often the API can be called. Consider a Cloudflare rate limiting rule before sharing the address widely.');
  }

  const bounce = where(back, /Response\.redirect\(\s*[^)'"`]*(searchParams|\.get\(|request\.)/);
  if (back.length) add('redirects', 'Redirects go only where intended', bounce.length ? 'warn' : 'pass', bounce.length ? `${list(bounce)} redirects to an address taken from the request, which lets a link to your app send people anywhere.` : 'No redirect takes its destination from the request.');

  group = 'Outside code and services';
  let packages = 0;
  try {
    const pkg = JSON.parse(files.find((file) => file.name === 'package.json')?.text ?? '{}');
    packages = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length;
  } catch {}
  add('dependencies', 'Third-party code', packages ? 'note' : 'pass', packages ? `${packages} npm packages. Each one is code you did not write.` : 'No npm packages, so nothing to keep patched.');

  const hosts = [...new Set([...backSource.matchAll(/fetch\(\s*[`'"]https?:\/\/([a-z0-9.-]+)/gi)].map((match) => match[1].toLowerCase()))];
  if (back.length) add('services', 'Services the app calls', hosts.length ? 'note' : 'pass', hosts.length ? `The Worker sends requests to ${list(hosts)}. What it sends there leaves your Cloudflare account.` : 'The Worker calls no outside services.');

  group = 'Hosting';
  add('exposure', 'Who can reach it', project.url ? 'note' : 'pass', project.url ? `Live at ${project.url}: anyone on the internet can open it.` : 'Not deployed. Only this machine and its previews serve it.');
  add('transport', 'Encrypted in transit', 'pass', 'Cloudflare serves deployed apps over HTTPS only.');
  add('repo', 'Source is private', project.repo_full_name ? 'pass' : 'note', project.repo_full_name ? `${project.repo_full_name} was created as a private repository.` : 'Not saved to GitHub yet. The code is only on this machine.');

  const tally = (status) => checks.filter((check) => check.status === status).length;
  return { passed: tally('pass'), warnings: tally('warn'), notes: tally('note'), checks };
}

// Reads a project's working copy and describes what it is made of and how it holds up
// against a fixed list of static checks. Heuristics, not an audit.
export async function inspectProject(dir, project) {
  const files = await walk(dir);
  const arch = architecture(files);
  return { architecture: arch, security: security(files, arch, project) };
}
