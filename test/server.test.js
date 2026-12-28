import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { makeEnv } from './helpers.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

async function serve(t, { password = null, username = null, connect = true } = {}) {
  const env = await makeEnv(t, { connect });
  const server = createApp({ service: env.service, settings: env.settings, password, username, publicDir });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, data, headers: res.headers };
  };
  return { env, base, call, port: server.address().port };
}

function rawRequest(port, { method = 'GET', path = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('full flow over HTTP: create, prompt, delete', async (t) => {
  const { env, call } = await serve(t);

  const created = await call('POST', '/api/projects', { name: 'Todo App', database: true });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'creating');
  const id = created.data.id;
  await env.service.idle();

  const detail = await call('GET', `/api/projects/${id}`);
  assert.equal(detail.data.status, 'ready');
  assert.equal(detail.data.url, 'https://todo-app.demo.workers.dev');
  assert.equal(detail.data.resources.length, 2);

  const prompted = await call('POST', `/api/projects/${id}/prompts`, { prompt: 'Add due dates' });
  assert.equal(prompted.status, 202);
  assert.equal(prompted.data.kind, 'prompt');
  await env.service.idle();
  const after = await call('GET', `/api/projects/${id}`);
  // The database made for it on Cloudflare is said in the conversation, like everything made there.
  assert.deepEqual(after.data.runs.map((r) => r.kind), ['setup', 'cloud', 'repo', 'deploy', 'prompt', 'deploy']);
  assert.equal(after.data.runs[1].output, 'Created a database on your Cloudflare account, called todo-app.');

  const redeploy = await call('POST', `/api/projects/${id}/deploy`);
  assert.equal(redeploy.status, 202);
  await env.service.idle();

  await call('POST', '/api/projects', { name: 'alpha' });
  await env.service.idle();
  assert.deepEqual((await call('GET', '/api/projects?sort=name')).data.map((p) => p.slug), ['alpha', 'todo-app']);
  assert.deepEqual((await call('GET', '/api/projects')).data.map((p) => p.slug), ['alpha', 'todo-app']);

  const removed = await call('DELETE', `/api/projects/${id}`);
  assert.deepEqual(removed.data, { ok: true });
  assert.ok(!env.state.workers.has('todo-app'));
  assert.equal(env.state.d1.size, 0);
  assert.equal((await call('GET', `/api/projects/${id}`)).status, 404);
});

test('errors map to useful status codes', async (t) => {
  const { env, call } = await serve(t);
  assert.equal((await call('POST', '/api/projects', { name: '' })).status, 400);
  assert.equal((await call('POST', '/api/projects', '{not json')).status, 400);
  assert.equal((await call('POST', '/api/projects', '[1]')).status, 400);
  assert.equal((await call('POST', '/api/projects', { name: 'x', pad: 'y'.repeat(1_100_000) })).status, 413);
  assert.equal((await call('GET', '/api/nope')).status, 404);
  assert.equal((await call('GET', '/api/projects/a/b/c')).status, 404);
  assert.equal((await call('PUT', '/api/settings/other', {})).status, 404);
  assert.equal((await call('POST', '/api/projects/missing/prompts', { prompt: 'hi' })).status, 404);
  assert.equal((await call('POST', '/index.html', {})).status, 405);

  await call('POST', '/api/projects', { name: 'app' });
  await env.service.idle();
  assert.equal((await call('POST', '/api/projects', { name: 'App' })).data.slug, 'app-2');
  assert.equal((await call('GET', '/api/usage')).status, 404);
});

test('settings endpoints save, validate and never return secrets', async (t) => {
  const { env, call } = await serve(t, { connect: false });
  const early = await call('POST', '/api/projects', { name: 'early' });
  assert.equal(early.status, 201);
  await env.service.idle();
  env.state.fail.cfVerify = true;
  assert.equal((await call('PUT', '/api/settings/cloudflare', { token: 'bad' })).status, 400);
  env.state.fail.cfVerify = false;
  const cf = await call('PUT', '/api/settings/cloudflare', { token: 'cf-secret' });
  assert.deepEqual(cf.data.cloudflare, { configured: true, source: 'token', accountId: 'acct_demo', accountName: 'Demo account' });
  await call('PUT', '/api/settings/github', { token: 'gh-secret' });
  const ai = await call('PUT', '/api/settings/ai', { mode: 'api_key', apiKey: 'sk-ant-secret' });
  assert.deepEqual(ai.data.ai, { mode: 'api_key', apiKeySet: true });

  await env.service.idle();
  const saved = await call('GET', `/api/projects/${early.data.id}`);
  assert.equal(saved.data.url, 'https://early.demo.workers.dev', 'connecting accounts deploys what was waiting');
  assert.equal(saved.data.repo_url, 'https://github.com/demo/early');

  const live = await call('POST', `/api/projects/${early.data.id}/session`, { cols: 50, rows: 20 });
  assert.equal(live.data.open, true);
  const typed = await call('PUT', `/api/projects/${early.data.id}/session`, { text: 'hello' });
  assert.match(typed.data.screen, /hello/);
  assert.deepEqual((await call('DELETE', `/api/projects/${early.data.id}/session`)).data, { open: false });
  await env.service.idle();

  const insights = await call('GET', `/api/projects/${early.data.id}/insights`);
  assert.equal(insights.data.architecture.worker.name, 'early');
  const dev = await call('PUT', `/api/projects/${early.data.id}/dev`, { on: true });
  assert.equal(dev.data.dev, 1);
  const built = await call('POST', `/api/projects/${early.data.id}/build`);
  assert.equal(built.status, 409);

  const summary = await call('GET', '/api/settings');
  assert.equal(summary.data.github.login, 'demo');
  assert.doesNotMatch(JSON.stringify(summary.data), /secret/);
});

test('without a password only loopback hosts and same-origin writes are accepted', async (t) => {
  const { call, port } = await serve(t);
  const rebinding = await rawRequest(port, { path: '/api/projects', headers: { Host: 'evil.example' } });
  assert.equal(rebinding.status, 403);
  const local = await rawRequest(port, { path: '/api/projects', headers: { Host: `localhost:${port}` } });
  assert.equal(local.status, 200);

  const crossSite = await call('POST', '/api/projects', { name: 'csrf' }, { Origin: 'https://evil.example' });
  assert.equal(crossSite.status, 403);
  const sameOrigin = await call('POST', '/api/projects', { name: 'legit' }, { Origin: `http://127.0.0.1:${port}` });
  assert.equal(sameOrigin.status, 201);
  assert.deepEqual((await call('GET', '/api/session')).data, { authRequired: false, authenticated: true, username: false });
});

test('with no password on an open network, IP addresses are accepted but other sites still are not', async (t) => {
  const env = await makeEnv(t);
  const server = createApp({ service: env.service, settings: env.settings, openNetwork: true, publicDir });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const { port } = server.address();
  const status = async (headers, method = 'GET') => (await rawRequest(port, { method, path: '/api/projects', headers })).status;
  assert.equal(await status({ Host: `192.168.1.20:${port}` }), 200);
  assert.equal(await status({ Host: 'evil.example' }), 403);
  assert.equal(await status({ Host: `192.168.1.20:${port}`, Origin: 'https://evil.example' }, 'POST'), 403);
});

test('with a password every API call needs a signed-in session', async (t) => {
  const { call } = await serve(t, { password: 'hunter2' });
  assert.deepEqual((await call('GET', '/api/session')).data, { authRequired: true, authenticated: false, username: false });
  assert.equal((await call('GET', '/api/projects')).status, 401);
  assert.equal((await call('GET', '/api/settings')).status, 401);
  assert.equal((await call('DELETE', '/api/projects/x')).status, 401);
  assert.equal((await call('GET', '/api/projects', undefined, { Cookie: 'flare0_session=guess' })).status, 401);
  assert.equal((await call('GET', '/')).status, 200, 'the login screen itself must load');

  assert.equal((await call('POST', '/api/login', { password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/api/login', {})).status, 401);
  const login = await call('POST', '/api/login', { password: 'hunter2' });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await call('GET', '/api/projects', undefined, { Cookie: cookie })).status, 200);
  assert.deepEqual((await call('GET', '/api/session', undefined, { Cookie: cookie })).data, { authRequired: true, authenticated: true, username: false });
});

test('a signed-in device stays signed in across restarts, until the password changes', async (t) => {
  const env = await makeEnv(t);
  const start = async (password) => {
    const server = createApp({ service: env.service, settings: env.settings, store: env.store, password, publicDir });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => new Promise((done) => server.close(done)));
    return `http://127.0.0.1:${server.address().port}`;
  };
  const first = await start('hunter2');
  const login = await fetch(`${first}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'hunter2' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.doesNotMatch(env.store.getSetting('web_sessions'), new RegExp(cookie.split('=')[1]), 'only a hash of the cookie is stored');

  const restarted = await start('hunter2');
  assert.equal((await fetch(`${restarted}/api/projects`, { headers: { Cookie: cookie } })).status, 200);
  const changed = await start('new-password');
  assert.equal((await fetch(`${changed}/api/projects`, { headers: { Cookie: cookie } })).status, 401);
});

test('repeated wrong passwords are locked out', async (t) => {
  const { call } = await serve(t, { password: 'hunter2' });
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/api/login', { password: `guess-${i}` })).status, 401);
  assert.equal((await call('POST', '/api/login', { password: 'hunter2' })).status, 429);
});

test('with a username set, sign-in needs both the name and the password', async (t) => {
  const { call } = await serve(t, { password: 'hunter2', username: 'Carl' });
  assert.equal((await call('GET', '/api/session')).data.username, true);
  assert.equal((await call('POST', '/api/login', { password: 'hunter2' })).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'someone', password: 'hunter2' })).status, 401);
  assert.equal((await call('POST', '/api/login', { username: ' carl ', password: 'hunter2' })).status, 200);
});

test('static files are served with safe headers and cannot escape the public folder', async (t) => {
  const { call, port } = await serve(t);
  const home = await call('GET', '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(home.data, /flare0/);
  assert.match((await call('GET', '/js/main.js')).headers.get('content-type'), /text\/javascript/);
  assert.match((await call('GET', '/style.css')).headers.get('content-type'), /text\/css/);
  assert.equal((await call('GET', '/missing.js')).status, 404);
  assert.match((await call('GET', '/some/client/route')).data, /flare0/);

  // The page is never kept and names its files under a version tag; those can be kept forever.
  assert.equal(home.headers.get('cache-control'), 'no-store');
  const tagged = home.data.match(/src="(\/v\/[a-z0-9]+\/js\/main\.js)"/)[1];
  assert.match(home.data, /href="\/v\/[a-z0-9]+\/style\.css"/);
  const script = await call('GET', tagged);
  assert.equal(script.status, 200);
  assert.match(script.headers.get('cache-control'), /immutable/);
  assert.equal((await call('GET', '/v/abc/../../package.json')).status === 200, false);

  for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json', '/../src/server.js']) {
    const res = await rawRequest(port, { path, headers: { Host: `127.0.0.1:${port}` } });
    assert.doesNotMatch(res.body, /"name": "flare0"|createApp/, path);
  }
});

test('started by the Mac app, flare0 stops when the app goes away', async (t) => {
  const { spawn } = await import('node:child_process');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dataDir = mkdtempSync(join(tmpdir(), 'flare0-shell-'));
  const script = fileURLToPath(new URL('../bin/flare0.js', import.meta.url));
  const env = { ...process.env, FLARE0_SHELL: '1', FLARE0_DATA_DIR: dataDir, HOST: '127.0.0.1', PORT: '0' };
  for (const name of ['FLARE0_PASSWORD', 'FLARE0_TUNNEL', 'FLARE0_TUNNEL_NAME']) delete env[name];
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  t.after(() => {
    child.kill('SIGKILL');
    rmSync(dataDir, { recursive: true, force: true });
  });

  let printed = '';
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      printed += chunk;
      if (printed.includes('flare0 is running')) resolve();
    });
    exited.then(() => reject(new Error(`flare0 stopped before it was running: ${printed}`)));
  });

  // The app holds standard input open for as long as it lives. Letting go of it is the app going away.
  child.stdin.end();
  assert.equal(await exited, 0);
});

test('a missing folder is said on the project, answered in plain words, and put back by asking', async (t) => {
  const { env, call } = await serve(t);
  const { data: made } = await call('POST', '/api/projects', { name: 'Lost one' });
  await env.service.idle();
  assert.equal((await call('GET', `/api/projects/${made.id}`)).data.folder, null);
  assert.equal((await call('POST', `/api/projects/${made.id}/folder`, { how: 'fresh' })).status, 409);

  rmSync(env.service.dir(env.store.getProject(made.id)), { recursive: true, force: true });
  const lost = (await call('GET', `/api/projects/${made.id}`)).data;
  assert.equal(lost.folder.lost, 'gone');
  assert.equal(lost.folder.github, true);
  const sent = await call('POST', `/api/projects/${made.id}/prompts`, { prompt: 'Look at this', files: [{ name: 'a.png', data: Buffer.from('png').toString('base64') }] });
  assert.equal(sent.status, 409);
  assert.match(sent.data.error, /folder is missing/);
  assert.equal((await call('GET', `/api/projects/${made.id}/versions`)).status, 409);
  assert.equal((await call('POST', `/api/projects/${made.id}/folder`, { how: 'sideways' })).status, 400);

  assert.equal((await call('POST', `/api/projects/${made.id}/folder`, { how: 'github' })).status, 202);
  await env.service.idle();
  const back = (await call('GET', `/api/projects/${made.id}`)).data;
  assert.equal(back.folder, null);
  assert.equal(back.runs.at(-1).kind, 'mend');
});
