import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spoken } from './claude.js';
import { exec as realExec } from './util.js';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = (result) => json({ success: true, errors: [], result });
const cfError = (message, status) => json({ success: false, errors: [{ message }] }, status);

// In-memory stand-ins for Cloudflare, GitHub, Wrangler and Claude Code. Git stays real:
// each fake GitHub repo is a bare repository on disk, so pushes are exercised for real.
// With `fresh`, it is a Mac nothing has been set up on: no Claude Code, and nobody signed in to
// anything, until the welcome's own steps change that.
// What the simulated Claude asks while planning.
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

export function createFakes(root, { delayMs = 0, fresh = false } = {}) {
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
    zones: fresh ? [] : undefined,
    hold: null,
    claudeEdits: true,
    sessions: 0,
  };
  const pause = () => (delayMs ? new Promise((done) => setTimeout(done, delayMs)) : null);

  async function fetch(url, init = {}) {
    const target = new URL(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    state.calls.push({ method, url: String(url), headers: init.headers ?? {}, body });

    if (target.host === 'api.github.com') {
      if (state.fail.github) return json({ message: 'Bad credentials' }, 401);
      if (target.pathname === '/user') return json({ login: 'demo', id: 1 });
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
      if (path.endsWith('/workers/subdomain')) return ok({ subdomain: 'demo' });
      if ((match = path.match(/\/workers\/scripts\/([^/]+)$/)) && method === 'DELETE') {
        if (state.fail.deleteWorker) return cfError(state.fail.deleteWorker, 500);
        return state.workers.delete(match[1]) ? ok(null) : cfError('Worker not found', 404);
      }
      if (path.endsWith('/d1/database') && method === 'POST') {
        const uuid = randomUUID();
        state.d1.set(uuid, body.name);
        return ok({ uuid, name: body.name });
      }
      if ((match = path.match(/\/d1\/database\/([^/]+)$/)) && method === 'DELETE') {
        return state.d1.delete(match[1]) ? ok(null) : cfError('Database not found', 404);
      }
    }
    return cfError(`Unhandled fake request: ${method} ${url}`, 500);
  }

  async function exec(cmd, args, options = {}) {
    if (cmd === 'claude') options = { ...options, input: spoken(options.input) };
    state.execs.push({ cmd, args, cwd: options.cwd, env: options.env ?? {}, input: options.input });
    if (cmd === 'git') return realExec(cmd, args, options);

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
      const out = args[1] === 'route' ? `Added CNAME ${state.routedAs ?? args.at(-1)} which will route to this tunnel` : args[1] === 'create' ? `Created tunnel ${args.at(-1)} with id demo` : 'Deleted';
      return { code: 0, stdout: '', stderr: `INF ${out}\n` };
    }

    if (cmd === 'gh') {
      if (state.fail.gh) return { code: 1, stdout: '', stderr: 'not logged in' };
      return { code: 0, stdout: 'gh-cli-secret\n', stderr: '' };
    }

    if (cmd === 'npx' && args.includes('auth')) {
      if (state.fail.wrangler) return { code: 1, stdout: '', stderr: 'Not logged in' };
      return { code: 0, stdout: 'wrangler-oauth-secret\n', stderr: '' };
    }

    if (cmd === 'npx') {
      if (state.fail.deploy) return { code: 1, stdout: '', stderr: state.fail.deploy };
      const name = readFileSync(join(options.cwd, 'wrangler.toml'), 'utf8').match(/^name = "(.+)"$/m)[1];
      state.workers.add(name);
      const url = state.noUrlInOutput ? '' : `  https://${name}.demo.workers.dev\n`;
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
      if (state.claudeEdits) appendFileSync(join(options.cwd, planning ? 'CONTEXT.md' : 'NOTES.md'), `- ${options.input}\n`);
      // Tests can have the simulated Claude write particular files.
      for (const [path, text] of Object.entries(state.claudeWrites ?? {})) {
        mkdirSync(dirname(join(options.cwd, path)), { recursive: true });
        writeFileSync(join(options.cwd, path), text);
      }
      const sessionId = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : `session-${++state.sessions}`;
      // While planning it asks the way the real one is told to: with its question tool, which
      // flare0 answers by telling it to wait. Tests can have it ask while building too.
      const questions = state.claudeAsks ?? (planning ? DEMO_QUESTIONS : null);
      const text = questions ? 'I am waiting for your answers.' : `Done: ${options.input}`;
      const file = join(options.cwd, planning ? 'CONTEXT.md' : 'NOTES.md');
      const stream = [
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Let me look at the project.' }, { type: 'tool_use', name: 'Read', input: { file_path: join(options.cwd, 'src/index.js') } }] } },
        ...(state.claudeEdits ? [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: file } }] } }] : []),
        ...(questions ? [{ type: 'assistant', message: { content: [{ type: 'text', text: 'A few things to settle first.' }, { type: 'tool_use', name: 'AskUserQuestion', input: { questions } }] } }, { type: 'control_request', request_id: `ask-${state.sessions}`, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } }] : []),
        { type: 'assistant', message: { content: [{ type: 'text', text }] } },
        { type: 'result', subtype: 'success', is_error: false, result: text, session_id: sessionId },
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
    const entry = { cmd, args, cwd: options.cwd, stopped: false, end: () => finish() };
    state.launches.push(entry);
    const stop = () => ((entry.stopped = true), finish());
    // A sign-in: says where to go in the browser, then, a moment later, has been agreed to there.
    const signIn = (says, agreed) => {
      queueMicrotask(() => options.onOutput?.(says));
      setTimeout(() => {
        if (entry.stopped) return;
        if (!state.fail.signIn) agreed();
        finish(state.fail.signIn ? 1 : 0);
      }, state.signInMs);
      return { exited, stop };
    };
    if (cmd === 'claude' && args[0] === 'auth') return signIn("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?demo\n", () => (state.claudeSignedIn = true));
    if (cmd === 'gh') return signIn('! First copy your one-time code: FLAR-E000\nOpen this URL to continue in your web browser: https://github.com/login/device\n', () => delete state.fail.gh);
    if (cmd === 'npx' && args.includes('login')) return signIn('Attempting to login via OAuth...\nVisit this link to authenticate: https://dash.cloudflare.com/oauth2/auth?demo\n', () => delete state.fail.wrangler);
    if (cmd === 'cloudflared' && args[1] === 'login') {
      return signIn('Please open the following URL and log in with your Cloudflare account:\n\nhttps://dash.cloudflare.com/argotunnel?demo\n', () => {
        mkdirSync(join(root, '.cloudflared'), { recursive: true });
        writeFileSync(join(root, '.cloudflared', 'cert.pem'), 'demo');
      });
    }
    // Phone access: a tunnel that announces its address and stays up, and the Mac kept awake.
    if (cmd === 'cloudflared') queueMicrotask(() => options.onOutput?.(args.includes('run') ? 'INF Registered tunnel connection connIndex=0' : state.fail.tunnel ? 'failed to request quick Tunnel' : 'https://demo-phone.trycloudflare.com'));
    else if (cmd !== 'caffeinate') queueMicrotask(() => options.onOutput?.('Ready on http://localhost'));
    return { exited, stop };
  }

  return { fetch, exec, launch, state };
}
