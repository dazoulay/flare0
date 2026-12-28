import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { spoken } from './claude.js';
import { PLACEHOLDER } from './services.js';
import { exec as realExec } from './util.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (result) => json({ success: true, errors: [], result });
const cfError = (message, status, code) => json({ success: false, errors: [{ message, ...(code ? { code } : {}) }] }, status);

// In-memory stand-ins for Cloudflare, GitHub, Wrangler and Claude Code. Git stays real:
// each fake GitHub repo is a bare repository on disk, so pushes are exercised for real.
// With `fresh`, it is a Mac nothing has been set up on: no Claude Code, and nobody signed in to
// anything, until the welcome's own steps change that.
// What the simulated Claude asks while planning.
// What the pretend Claude finds when asked to review the architecture.
const DEMO_REVIEW = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Architecture review</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;padding:1.25rem;background:#0f1115;color:#e9eaee}h1{font-size:1.4rem}article{background:#191c23;border-radius:1rem;padding:1rem 1.1rem;margin:1rem 0}h2{font-size:1.05rem;margin:0 0 .4rem}.badge{display:inline-block;font-size:.75rem;font-weight:700;padding:.15rem .6rem;border-radius:1rem;background:#1f4d3a;color:#7be0b0}.badge.maybe{background:#4d401f;color:#e0c47b}p{margin:.4rem 0;color:#b9bcc6}</style>
<h1>Two ways to make this app easier to change</h1>
<article><span class="badge">Strong</span><h2>Keep everything about saving in one place</h2><p><b>Files:</b> src/index.js</p><p>Reading and writing entries is spread over every route. Gathering it behind one small module means a change to how things are saved touches one file, and it can be tested without the web server.</p></article>
<article><span class="badge maybe">Worth exploring</span><h2>Split the page from its data</h2><p><b>Files:</b> public/index.html</p><p>The page builds its own data in three places. One loader would make the page simpler to restyle.</p></article>
<p><b>Top recommendation:</b> the first. It is small, and it makes every later feature cheaper.</p>`;
const DEMO_REVIEW_QUESTIONS = [
  {
    question: 'Which idea should we explore?',
    header: 'Review',
    multiSelect: false,
    options: [
      { label: 'Keep saving in one place (Recommended)', description: 'Small, and it makes every later feature cheaper.' },
      { label: 'Split the page from its data', description: 'Makes the page simpler to restyle.' },
      { label: 'Leave it as it is', description: 'Nothing changes.' },
    ],
  },
];

const DEMO_QUESTIONS = [
  {
    question: 'Who is it for?',
    header: 'Audience',
    multiSelect: false,
    options: [
      { label: 'Just me (Recommended)', description: 'No sign-in to build. It keeps the first version small.' },
      { label: 'Me and a few people I invite', description: 'Each person signs in and sees their own things.' },
      { label: 'Anyone on the internet', description: 'Open sign-up, which needs more care about misuse.' },
    ],
  },
  {
    question: 'What should it do on day one?',
    header: 'First version',
    multiSelect: true,
    options: [
      { label: 'Add and edit entries', description: 'The one screen you would open most.' },
      { label: 'Search', description: 'Find an entry by a word in it.' },
      { label: 'Share a link', description: 'Send one entry to someone who has no account.' },
    ],
  },
];

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };

// Stands in for `wrangler dev` where a preview is to be looked at: the project's public folder,
// served as it is. Enough for the pretend flare0 to show the app it has just "built".
function servePublic(dir, port, host) {
  const root = join(dir, 'public');
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    for (const file of [join(root, path), join(root, path, 'index.html'), join(root, 'index.html')]) {
      try {
        const body = readFileSync(file);
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(body);
      } catch {}
    }
    res.writeHead(404).end('Not found');
  });
  server.on('error', () => {});
  server.listen(port, host);
  return server;
}

// `serve` makes previews real pages (see servePublic); tests leave it off and open no ports.
export function createFakes(root, { delayMs = 0, fresh = false, serve = false } = {}) {
  const state = {
    workers: new Set(),
    d1: new Map(),
    repos: new Map(),
    usage: {},
    calls: [],
    execs: [],
    launches: [],
    tmux: new Map(),
    fail: fresh ? { gh: true, wrangler: true } : {},
    claudeMissing: fresh,
    claudeSignedIn: !fresh,
    // How long a pretend sign-in in the browser takes.
    signInMs: delayMs * 3,
    // The code Claude's page shows when it cannot hand the browser back to this Mac.
    signInCode: 'demo-code#demo',
    zones: fresh ? [] : undefined,
    hold: null,
    claudeEdits: true,
    sessions: 0,
    held: {},
    loginItem: false,
    // What the pretend folder chooser answers with.
    chosenFolder: join(root, 'Documents', 'My apps'),
  };
  const pause = () => (delayMs ? new Promise((done) => setTimeout(done, delayMs)) : null);

  async function fetch(url, init = {}) {
    const target = new URL(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    state.calls.push({ method, url: String(url), headers: init.headers ?? {}, body });

    if (target.host === 'api.github.com') {
      // A number turns that many asks away and then lets the rest through.
      if (typeof state.fail.github === 'number' ? state.fail.github-- > 0 : state.fail.github) return json({ message: 'Bad credentials' }, 401);
      if (target.pathname === '/user') return json({ login: 'demo', id: 1 });
      if (target.pathname === '/user/orgs') return json((state.orgs ?? []).map((login) => ({ login })));
      if (target.pathname === '/user/repos' && method === 'POST') {
        if (state.repos.has(body.name)) {
          return json({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }, 422);
        }
        const path = join(root, 'remotes', `${body.name}.git`);
        mkdirSync(path, { recursive: true });
        execFileSync('git', ['init', '--bare', '-b', 'main', path]);
        state.repos.set(body.name, { path, private: body.private });
        return json({ full_name: `demo/${body.name}`, html_url: `https://github.com/demo/${body.name}`, clone_url: path }, 201);
      }
      let found;
      if ((found = target.pathname.match(/^\/repos\/demo\/([^/]+)(\/commits)?$/)) && method === 'GET') {
        const repo = state.repos.get(found[1]);
        if (!repo) return json({ message: 'Not Found' }, 404);
        if (!found[2]) return json({ full_name: `demo/${found[1]}`, html_url: `https://github.com/demo/${found[1]}`, clone_url: repo.path, private: repo.private });
        try {
          execFileSync('git', ['--git-dir', repo.path, 'rev-parse', '--verify', '--quiet', 'main'], { stdio: 'ignore' });
          return json([{ sha: 'pretend' }]);
        } catch {
          return json({ message: 'Git Repository is empty.' }, 409);
        }
      }
    }

    if (target.host === 'api.cloudflare.com') {
      const path = target.pathname.replace('/client/v4', '');
      let match;
      if (path === '/user/tokens/verify') {
        return state.fail.cfVerify ? cfError('Invalid API Token', 401) : ok({ status: 'active' });
      }
      if (path === '/zones') return state.fail.zones ? cfError('Forbidden', 403) : ok((state.zones ?? ['example.com']).map((name) => ({ name, id: `zone-${name}` })));
      if (path === '/accounts') return ok(state.accounts ?? [{ id: 'acct_demo', name: 'Demo account' }]);
      if (path === '/graphql') {
        if (state.fail.usage) return json({ data: null, errors: [{ message: state.fail.usage }] });
        // Simulated numbers, steady enough to look like an app with some use.
        const lastDays = (count) => Array.from({ length: count }, (_, back) => new Date(Date.now() - (count - 1 - back) * 86_400_000).toISOString().slice(0, 10));
        if (body.variables.script) {
          const days = state.workers.has(body.variables.script) ? lastDays(30).map((date, at) => ({ dimensions: { date }, sum: { requests: 400 + ((at * 137) % 500), errors: at % 9 === 0 ? 3 : 0, cpuTimeUs: 2_000_000 + at * 50_000 } })) : [];
          return json({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: days }] } }, errors: null });
        }
        if (body.variables.zone) {
          if (state.fail.visitors) return json({ data: null, errors: [{ message: state.fail.visitors }] });
          if (!body.variables.host) return json({ data: { viewer: { zones: [{ settings: { httpRequestsAdaptiveGroups: { enabled: true, maxDuration: (state.visitorDays ?? 30) * 86_400, notOlderThan: 90 * 86_400 } } }] } }, errors: null });
          const span = Math.round((new Date(body.variables.until) - new Date(body.variables.since)) / 86_400_000);
          const groups = body.query.includes('clientCountryName')
            ? [['CA', 310], ['US', 120], ['FR', 40]].map(([name, visits]) => ({ count: visits * 6, sum: { visits }, dimensions: { clientCountryName: name } }))
            : body.query.includes('clientRequestPath')
              ? [['/', 900], ['/about', 240], ['/pricing', 130]].map(([name, count]) => ({ count, sum: { visits: Math.round(count / 3) }, dimensions: { clientRequestPath: name } }))
              : lastDays(span).map((date, at) => ({ count: 180 + ((at * 53) % 140), sum: { visits: 12 + ((at * 7) % 15) }, dimensions: { date } }));
          return json({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: groups }] } }, errors: null });
        }
        const rows = body.variables.scripts
          .filter((name) => state.workers.has(name))
          .map((name) => ({
            dimensions: { scriptName: name },
            sum: state.usage[name] ?? { requests: name.length * 12_500, errors: name.length, cpuTimeUs: name.length * 9_000_000 },
          }));
        return json({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: rows }] } }, errors: null });
      }
      if (path.endsWith('/workers/scripts') && method === 'GET') return ok([...state.workers].map((id) => ({ id })));
      // `subdomain: null` is a Cloudflare account that has never had a Worker: no workers.dev name yet.
      if (path.endsWith('/workers/subdomain')) {
        if (method === 'PUT') return state.fail.subdomain ? cfError(state.fail.subdomain, 403) : ok({ subdomain: (state.subdomain = JSON.parse(init.body).subdomain) });
        return state.subdomain === null ? cfError('workers.dev subdomain not found', 404, 10007) : ok({ subdomain: state.subdomain ?? 'demo' });
      }
      if ((match = path.match(/\/workers\/subdomains\/([^/]+)$/))) return (state.takenSubdomains ?? []).includes(match[1]) ? cfError('subdomain unavailable', 409, 10031) : cfError('subdomain not found', 404, 10032);
      if ((match = path.match(/\/workers\/scripts\/([^/]+)$/)) && method === 'DELETE') {
        if (state.fail.deleteWorker) return cfError(state.fail.deleteWorker, 500);
        return state.workers.delete(match[1]) ? ok(null) : cfError('Worker not found', 404);
      }
      // Whether a store an app is bound to is on this account.
      if ((match = path.match(/\/storage\/kv\/namespaces\/([^/]+)$/)) && method === 'GET') {
        if (state.fail.stores) return cfError('Authentication error', 403, 10000);
        return (state.kv ?? new Set()).has(match[1]) ? ok({ id: match[1], title: 'data' }) : cfError('namespace not found', 404, 10013);
      }
      if ((match = path.match(/\/d1\/database\/([^/]+)$/)) && method === 'GET') {
        if (state.fail.stores) return cfError('Authentication error', 403, 10000);
        return state.d1.has(match[1]) ? ok({ uuid: match[1], name: state.d1.get(match[1]) }) : cfError('Database not found', 404, 7404);
      }
      // Key-value stores and file storage, made for an app that asks for them.
      if (path.endsWith('/storage/kv/namespaces') && method === 'POST') {
        if (state.fail.createKv) return cfError(state.fail.createKv, 403, 10000);
        if ([...(state.kvTitles ?? new Map())].some(([id, title]) => state.kv?.has(id) && title === body.title)) return cfError('a namespace with this account ID and title already exists', 400, 10014);
        const id = randomUUID().replace(/-/g, '');
        (state.kv ??= new Set()).add(id);
        (state.kvTitles ??= new Map()).set(id, body.title);
        return ok({ id, title: body.title });
      }
      if (path.endsWith('/storage/kv/namespaces') && method === 'GET') {
        if (state.fail.stores) return cfError('Authentication error', 403, 10000);
        return ok([...(state.kvTitles ?? new Map())].filter(([id]) => state.kv?.has(id)).map(([id, title]) => ({ id, title })));
      }
      if ((match = path.match(/\/storage\/kv\/namespaces\/([^/]+)$/)) && method === 'DELETE') {
        return (state.kv ?? new Set()).delete(match[1]) ? ok(null) : cfError('namespace not found', 404, 10013);
      }
      if (path.endsWith('/r2/buckets') && method === 'POST') {
        if (state.fail.r2) return cfError(state.fail.r2, 403, 10042);
        if ((state.r2 ??= new Set()).has(body.name)) return cfError('The bucket you tried to create already exists, and you own it.', 409, 10004);
        state.r2.add(body.name);
        return ok({ name: body.name });
      }
      if ((match = path.match(/\/r2\/buckets\/([^/]+)$/)) && method === 'GET') {
        if (state.fail.r2) return cfError(state.fail.r2, 403, 10042);
        return (state.r2 ?? new Set()).has(match[1]) ? ok({ name: match[1] }) : cfError('The specified bucket does not exist.', 404, 10006);
      }
      if ((match = path.match(/\/r2\/buckets\/([^/]+)$/)) && method === 'DELETE') {
        if ((state.r2Full ?? []).includes(match[1])) return cfError('The bucket you tried to delete is not empty.', 409, 10008);
        return (state.r2 ?? new Set()).delete(match[1]) ? ok(null) : cfError('The specified bucket does not exist.', 404, 10006);
      }
      if (path.endsWith('/d1/database') && method === 'GET') {
        if (state.fail.stores) return cfError('Authentication error', 403, 10000);
        // As Cloudflare searches: by part of the name.
        return ok([...state.d1].filter(([, name]) => name.includes(target.searchParams.get('name') ?? '')).map(([uuid, name]) => ({ uuid, name })));
      }
      if (path.endsWith('/d1/database') && method === 'POST') {
        if ([...state.d1.values()].includes(body.name)) return cfError(`Database with name: '${body.name}' already exists`, 400, 7502);
        const uuid = randomUUID();
        state.d1.set(uuid, body.name);
        return ok({ uuid, name: body.name });
      }
      if ((match = path.match(/\/d1\/database\/([^/]+)$/)) && method === 'DELETE') {
        return state.d1.delete(match[1]) ? ok(null) : cfError('Database not found', 404);
      }
    }
    // A live app, asked for its first page: it answers with the headers a test gives it.
    if (target.host.endsWith('.workers.dev')) return new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html', ...state.liveHeaders } });
    return cfError(`Unhandled fake request: ${method} ${url}`, 500);
  }

  async function exec(cmd, args, options = {}) {
    if (cmd === 'claude') options = { ...options, input: spoken(options.input) };
    state.execs.push({ cmd, args, cwd: options.cwd, env: options.env ?? {}, input: options.input });
    // Fetching from GitHub fetches from the pretend one: whoever is named as the owner, the
    // repository of that name is the one on disk here, if there is one.
    if (cmd === 'git' && args[0] === 'clone') {
      const name = args.find((arg) => arg.startsWith('https://github.com/'))?.match(/\/([^/]+)\.git$/)?.[1];
      const repo = state.repos.get(name);
      if (!repo) return { code: 128, stdout: '', stderr: 'remote: Repository not found.\nfatal: repository not found' };
      return realExec(cmd, args.map((arg) => (arg.startsWith('https://github.com/') ? repo.path : arg)), options);
    }
    // Git and tar stay real: they only touch the files they are pointed at.
    if (cmd === 'git' || cmd === 'tar') return realExec(cmd, args, options);

    if (cmd === 'tmux') {
      const rest = args.slice(2);
      const at = (flag) => rest[rest.indexOf(flag) + 1]?.replace(/^=|:$/g, '');
      if (rest.includes('new-session')) {
        if (state.fail.tmux) return { code: 1, stdout: '', stderr: state.fail.tmux };
        state.tmux.set(at('-s'), { typed: [], command: rest.slice(rest.indexOf('claude')), size: [at('-x'), at('-y')] });
        return { code: 0, stdout: '', stderr: '' };
      }
      const session = state.tmux.get(at('-t'));
      if (rest[0] === 'kill-session') state.tmux.delete(at('-t'));
      else if (!session) return { code: 1, stdout: '', stderr: "can't find session" };
      else if (rest[0] === 'send-keys') session.typed.push(rest.includes('-l') ? rest.at(-1) : `<${rest.at(-1)}>`);
      else if (rest[0] === 'resize-window') session.size = [at('-x'), at('-y')];
      else if (rest.includes('display-message')) {
        const typed = session.typed.join('');
        return { code: 0, stdout: `${2 + typed.length} 2\n\x1b[1mClaude Code\x1b[0m (simulated)\n\n\x1b[32m❯\x1b[0m ${typed}\n\n`, stderr: '' };
      } else if (rest[0] === 'capture-pane') return { code: 0, stdout: 'An earlier line\nAnother earlier line\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    }

    await pause();
    if (state.hold) await state.hold;

    // What the Mac app's welcome asks: is Claude Code here and signed in, and fetching it.
    // The Mac app, asked whether it opens at login.
    // And whether macOS lets it show notifications: "ask" until the person has answered.
    if (cmd === 'flare0-app' && args[0] === 'notifications') return state.fail.notices ? { code: 1, stdout: '', stderr: 'no' } : { code: 0, stdout: `${state.noticesAllowed ?? 'ask'}\n`, stderr: '' };
    if (cmd === 'open') return { code: 0, stdout: '', stderr: '' };
    if (cmd === 'flare0-app' && args[0] === 'login-item') {
      if (state.fail.loginItem) return { code: 1, stdout: '', stderr: 'Operation not permitted' };
      if (args[1] !== 'status') state.loginItem = args[1] === 'on';
      return { code: 0, stdout: state.loginItem ? 'on\n' : 'off\n', stderr: '' };
    }
    // The Mac's folder chooser: the person picks a folder, or cancels.
    // The Mac's panels for naming a file to save and for picking one, which answer the same way.
    if (cmd === 'osascript' && /choose file/.test(args[1] ?? '')) {
      const chosen = /choose file name/.test(args[1]) ? (state.savedAs ?? join(root, 'flare0-projects.flare0projects')) : (state.chosenFile ?? state.savedAs ?? join(root, 'flare0-projects.flare0projects'));
      return state.fail.choose ? { code: 1, stdout: '', stderr: 'User canceled. (-128)' } : { code: 0, stdout: `${chosen}\n`, stderr: '' };
    }
    if (cmd === 'osascript') return state.chosenFolder ? { code: 0, stdout: `${state.chosenFolder}/\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'User canceled. (-128)' };
    if (cmd === 'claude' && state.claudeMissing) throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    if (cmd === 'claude' && args[0] === 'auth') return { code: state.claudeSignedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn: state.claudeSignedIn }), stderr: '' };
    if (cmd === 'bash') {
      if (state.fail.install) return { code: 1, stdout: '', stderr: state.fail.install };
      state.claudeMissing = false;
      return { code: 0, stdout: 'Claude Code successfully installed!\n', stderr: '' };
    }
    // cloudflared making, pointing and removing the tunnel behind a lasting phone address.
    if (cmd === 'cloudflared') {
      if (state.fail.cloudflared) return { code: 1, stdout: '', stderr: `ERR ${state.fail.cloudflared}` };
      // What is asked for comes after where the permission is kept, when that is said.
      const act = args.find((arg, at) => at > 0 && !arg.startsWith('-') && args[at - 1] !== '--origincert');
      const out = act === 'route' ? `Added CNAME ${state.routedAs ?? args.at(-1)} which will route to this tunnel` : act === 'create' ? `Created tunnel ${args.at(-1)} with id demo` : 'Deleted';
      return { code: 0, stdout: '', stderr: `INF ${out}\n` };
    }

    if (cmd === 'gh') {
      // True for a plain signed-out answer, or the words of some other failure.
      if (state.fail.gh) return { code: 1, stdout: '', stderr: typeof state.fail.gh === 'string' ? state.fail.gh : 'not logged in' };
      return { code: 0, stdout: 'gh-cli-secret\n', stderr: '' };
    }

    if (cmd === 'npx' && args.includes('auth')) {
      if (state.fail.wrangler) return { code: 1, stdout: '', stderr: 'Not logged in' };
      return { code: 0, stdout: 'wrangler-oauth-secret\n', stderr: '' };
    }

    if (cmd === 'npx') {
      if (state.fail.deploy) return { code: 1, stdout: '', stderr: state.fail.deploy };
      if (state.subdomain === null) return { code: 1, stdout: '', stderr: 'You need to register a workers.dev subdomain before publishing to workers.dev' };
      const name = readFileSync(join(options.cwd, 'wrangler.toml'), 'utf8').match(/^name = "(.+)"$/m)[1];
      state.workers.add(name);
      const url = state.noUrlInOutput ? '' : `  https://${name}.${state.subdomain ?? 'demo'}.workers.dev\n`;
      return { code: 0, stdout: `Uploaded ${name}\nDeployed ${name} triggers\n${url}`, stderr: '' };
    }

    if (cmd === 'claude') {
      if (state.fail.claude) {
        return { code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, result: state.fail.claude }), stderr: '' };
      }
      if (args.includes('--resume') && state.fail.resume) {
        return { code: 1, stdout: '', stderr: 'No conversation found with session ID' };
      }
      if (options.input.startsWith('Name this app idea')) {
        return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: state.suggestedName ?? 'Fresh Idea', session_id: 'naming' }), stderr: '' };
      }
      const planning = args.join(' ').includes('grilling session');
      if (state.claudeEdits) appendFileSync(join(options.cwd, planning ? 'GLOSSARY.md' : 'NOTES.md'), `- ${options.input}\n`);
      // Looking around: asked for a database, the pretend Claude adds one the way the real one
      // does, so that what flare0 says and does about it can be seen.
      if (serve && !planning && /\bdatabase\b/i.test(options.input)) {
        const settings = join(options.cwd, 'wrangler.toml');
        const toml = existsSync(settings) ? readFileSync(settings, 'utf8') : '';
        if (toml && !toml.includes('[[d1_databases]]')) appendFileSync(settings, `\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${toml.match(/^name = "([^"]+)"/m)?.[1] ?? 'app'}"\ndatabase_id = "${PLACEHOLDER}"\n`);
      }
      // Tests can have the simulated Claude write particular files.
      for (const [path, text] of Object.entries(state.claudeWrites ?? {})) {
        mkdirSync(dirname(join(options.cwd, path)), { recursive: true });
        writeFileSync(join(options.cwd, path), text);
      }
      const sessionId = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : `session-${++state.sessions}`;
      // While planning it asks the way the real one is told to: with its question tool, which
      // flare0 answers by telling it to wait. Tests can have it ask while building too.
      const reviewing = options.input.startsWith("Review this project's architecture");
      if (reviewing && !state.claudeWrites) {
        mkdirSync(join(options.cwd, '.flare0'), { recursive: true });
        writeFileSync(join(options.cwd, '.flare0/review.html'), DEMO_REVIEW);
      }
      const questions = state.claudeAsks ?? (planning ? DEMO_QUESTIONS : reviewing ? DEMO_REVIEW_QUESTIONS : null);
      // A way of working arrives as the slash command of its skill, which the pretend Claude has not got.
      const text = questions ? 'I am waiting for your answers.' : options.input.startsWith('/') ? 'In this pretend flare0 I only say what would happen: the real Claude would start on that now, and ask you what it needs to know.' : `Done: ${options.input}`;
      const file = join(options.cwd, planning ? 'GLOSSARY.md' : 'NOTES.md');
      // It says which model it is and how much it is holding, as the real one does: a little
      // more every turn of a conversation.
      const named = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'opus';
      const model = { fable: 'claude-fable-5-2', opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' }[named] ?? named;
      const held = (state.held[sessionId] = (state.held[sessionId] ?? 21_000) + 9_000);
      const stream = [
        { type: 'system', subtype: 'init', model, session_id: sessionId },
        { type: 'assistant', message: { usage: { input_tokens: 40, cache_read_input_tokens: held - 240, cache_creation_input_tokens: 0, output_tokens: 200 }, content: [{ type: 'text', text: 'Let me look at the project.' }, { type: 'tool_use', name: 'Read', input: { file_path: join(options.cwd, 'src/index.js') } }] } },
        ...(state.claudeEdits ? [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: file } }] } }] : []),
        ...(questions ? [{ type: 'assistant', message: { content: [{ type: 'text', text: 'A few things to settle first.' }, { type: 'tool_use', name: 'AskUserQuestion', input: { questions } }] } }, { type: 'control_request', request_id: `ask-${state.sessions}`, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } }] : []),
        { type: 'assistant', message: { content: [{ type: 'text', text }] } },
        { type: 'result', subtype: 'success', is_error: false, result: text, session_id: sessionId, modelUsage: { [model]: { contextWindow: 200_000 } } },
      ];
      const stdout = stream.map((message) => JSON.stringify(message)).join('\n') + '\n';
      // Delivered in two ragged pieces, the way a real pipe splits lines.
      options.onStdout?.(stdout.slice(0, 40));
      options.onStdout?.(stdout.slice(40));
      return { code: 0, stdout, stderr: '' };
    }

    const missing = new Error(`spawn ${cmd} ENOENT`);
    missing.code = 'ENOENT';
    throw missing;
  }

  function launch(cmd, args, options = {}) {
    let finish;
    const exited = new Promise((resolve) => (finish = resolve));
    // `end` is the command ending by itself, as a dropped tunnel does.
    const entry = { cmd, args, cwd: options.cwd, env: options.env ?? {}, stopped: false, end: () => finish() };
    state.launches.push(entry);
    let served = null;
    const stop = () => ((entry.stopped = true), served?.close(), served?.closeAllConnections(), finish());
    // A sign-in: says where to go in the browser, then, a moment later, has been agreed to there.
    const signIn = (says, agreed) => {
      queueMicrotask(() => options.onOutput?.(says));
      const agreeing = setTimeout(() => {
        if (entry.stopped || entry.typed) return;
        if (!state.fail.signIn) agreed();
        finish(state.fail.signIn ? 1 : 0);
      }, state.signInMs);
      // Given up on, it has nothing left to wait for.
      exited.then(() => clearTimeout(agreeing));
      // A code typed to the sign-in ends it at once: the right one signs in, any other is refused.
      const write = (text) => {
        if (entry.stopped || entry.typed) return;
        entry.typed = text;
        if (text.trim() === state.signInCode) agreed();
        finish(text.trim() === state.signInCode ? 0 : 1);
      };
      return { exited, stop, write };
    };
    if (cmd === 'claude' && args[0] === 'auth') return signIn("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?demo\n", () => (state.claudeSignedIn = true));
    if (cmd === 'gh') return signIn('! One-time code (FLAR-E000) copied to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n', () => delete state.fail.gh);
    if (cmd === 'npx' && args.includes('login')) return signIn('Attempting to login via OAuth...\nVisit this link to authenticate: https://dash.cloudflare.com/oauth2/auth?demo\n', () => delete state.fail.wrangler);
    if (cmd === 'cloudflared' && args[1] === 'login') {
      // As the real one does, it gives up at once when the home folder it is told of is not there.
      if (options.env?.HOME && !existsSync(options.env.HOME)) {
        queueMicrotask(() => options.onOutput?.(`mkdir ${options.env.HOME}/.cloudflared: no such file or directory\n`));
        setTimeout(() => finish(1), 5);
        return { exited, stop, write: () => {} };
      }
      return signIn('Please open the following URL and log in with your Cloudflare account:\n\nhttps://dash.cloudflare.com/argotunnel?demo\n', () => {
        // Written under the home folder cloudflared was told of, and for the domain "chosen on the page".
        const home = options.env?.HOME ?? root;
        mkdirSync(join(home, '.cloudflared'), { recursive: true });
        const token = Buffer.from(JSON.stringify({ zoneID: state.allowedZone ?? `zone-${(state.zones ?? ['example.com'])[0]}`, accountID: 'demo', apiToken: 'demo' })).toString('base64');
        writeFileSync(join(home, '.cloudflared', 'cert.pem'), `-----BEGIN ARGO TUNNEL TOKEN-----\n${token}\n-----END ARGO TUNNEL TOKEN-----\n`);
      });
    }
    // Phone access: a tunnel that announces its address and stays up, and the Mac kept awake.
    if (cmd === 'cloudflared') queueMicrotask(() => options.onOutput?.(args.includes('run') ? 'INF Registered tunnel connection connIndex=0' : state.fail.tunnel ? 'failed to request quick Tunnel' : 'https://demo-phone.trycloudflare.com'));
    else if (cmd !== 'caffeinate') {
      if (serve && args.includes('dev')) served = servePublic(options.cwd, Number(args[args.indexOf('--port') + 1]), args[args.indexOf('--ip') + 1]);
      queueMicrotask(() => options.onOutput?.('Ready on http://localhost'));
    }
    return { exited, stop };
  }

  return { fetch, exec, launch, state };
}
