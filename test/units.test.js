import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, createVerify, hkdfSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { runClaude, spoken } from '../src/claude.js';
import { Previews, framable, frontDoor } from '../src/preview.js';
import { Cloudflare } from '../src/cloudflare.js';
import { estimateCost } from '../src/costs.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/db.js';
import { doctor } from '../src/doctor.js';
import { GitHub } from '../src/github.js';
import { Push } from '../src/push.js';
import { templateFiles } from '../src/templates.js';
import { Updates } from '../src/updates.js';
import { exec, slugify, stripAnsi, UpstreamError } from '../src/util.js';

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

function recordingFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    return handler(calls.at(-1));
  };
  return { fetch, calls };
}

test('slugify makes names safe for Workers and repos', () => {
  assert.equal(slugify('My Cool App!'), 'my-cool-app');
  assert.equal(slugify('  --Café  Münü-- '), 'cafe-munu');
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd');
  assert.equal(slugify('日本語'), '');
  assert.ok(slugify('a'.repeat(49) + ' b c').length <= 50);
  assert.doesNotMatch(slugify('a'.repeat(49) + ' b c'), /-$/);
});

test('stripAnsi removes colour codes', () => {
  assert.equal(stripAnsi('\x1b[32mok\x1b[0m'), 'ok');
});

test('exec passes stdin, removes undefined env vars and reports missing commands', async () => {
  process.env.FLARE0_TEST_VAR = 'set';
  const script = 'process.stdin.on("data", d => process.stdout.write(d + "|" + process.env.FLARE0_TEST_VAR + "|" + process.env.EXTRA))';
  const out = await exec(process.execPath, ['-e', script], { input: 'hello', env: { FLARE0_TEST_VAR: undefined, EXTRA: 'x' } });
  delete process.env.FLARE0_TEST_VAR;
  assert.equal(out.code, 0);
  assert.equal(out.stdout, 'hello|undefined|x');
  await assert.rejects(exec('flare0-no-such-command', []), { code: 'ENOENT' });
});

test('exec stops a command that exceeds its timeout', async () => {
  const out = await exec(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 100 });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /Timed out/);
});

test('exec stops a command that has gone quiet, however long one that keeps talking runs', async () => {
  // Longer at work than the silence allowed, and never silent that long.
  const busy = await exec(process.execPath, ['-e', 'let n = 0; const t = setInterval(() => { process.stdout.write("."); if (++n === 8) clearInterval(t); }, 60)'], { quietMs: 300 });
  assert.equal(busy.code, 0);
  assert.equal(busy.stdout, '........');
  assert.equal(busy.quiet, undefined);
  const silent = await exec(process.execPath, ['-e', 'process.stdout.write("one"); setTimeout(() => {}, 10000)'], { quietMs: 150 });
  assert.equal(silent.code, 1);
  assert.equal(silent.quiet, true);
  assert.equal(silent.stdout, 'one');
  assert.match(silent.stderr, /Nothing was heard/);
});

test('a turn has no time limit, and one given up on for its silence is not started over', async () => {
  const calls = [];
  const quiet = async (cmd, args, options) => (calls.push({ args, options }), { code: 1, stdout: '', stderr: 'Nothing was heard from it for 1800s', quiet: true });
  await assert.rejects(runClaude({ exec: quiet, cwd: '/p', prompt: 'x', sessionId: 's-1' }), (err) => err.fatal === true && /went quiet for 30 minutes/.test(err.message) && /carry on/.test(err.message));
  // Once, in the conversation it was in: not again in a fresh one.
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.timeoutMs, undefined);
  assert.equal(calls[0].options.quietMs, 30 * 60_000);
});

test('estimateCost uses Workers paid usage rates', () => {
  assert.equal(estimateCost({ requests: 1_000_000, cpuMs: 0 }), 0.3);
  assert.equal(estimateCost({ requests: 0, cpuMs: 50_000_000 }), 1);
  assert.equal(estimateCost({}), 0);
});

test('store sorts by recent work or name and cascades deletes', () => {
  const store = new Store(':memory:');
  const zebra = store.createProject({ name: 'zebra', slug: 'zebra' });
  const apple = store.createProject({ name: 'Apple', slug: 'apple' });
  const mango = store.createProject({ name: 'mango', slug: 'mango' });
  store.updateProject(zebra.id, { last_worked_at: '2030-01-01T00:00:00.000Z' });
  assert.deepEqual(store.listProjects('recent').map((p) => p.slug), ['zebra', 'mango', 'apple']);
  assert.deepEqual(store.listProjects('name').map((p) => p.slug), ['apple', 'mango', 'zebra']);

  store.addResource(apple.id, 'worker', 'apple', 'apple');
  store.addResource(apple.id, 'worker', 'apple', 'apple');
  assert.equal(store.listResources(apple.id).length, 1);
  store.createRun(apple.id, 'setup');
  store.deleteProject(apple.id);
  assert.equal(store.listResources(apple.id).length, 0);
  assert.equal(store.listRuns(apple.id).length, 0);
  assert.throws(() => store.updateProject(mango.id, { slug: 'x' }), /Unknown project column/);
});

test('store brings an older database up to date and refuses one from a newer flare0', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flare0-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'old.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, status TEXT NOT NULL, error TEXT,
    repo_full_name TEXT, repo_url TEXT, clone_url TEXT, url TEXT, claude_session_id TEXT, created_at TEXT NOT NULL, last_worked_at TEXT NOT NULL);
    INSERT INTO projects VALUES ('p1', 'Old', 'old', 'live', NULL, NULL, NULL, NULL, NULL, NULL, '2026-01-01', '2026-01-01');`);
  old.close();

  const store = new Store(path);
  assert.equal(store.getProject('p1').dev, 1);
  assert.equal(store.getProject('p1').phase, 'build');
  assert.deepEqual(store.listRuns('p1'), []);
  store.db.exec('PRAGMA user_version = 999');
  store.close();
  assert.throws(() => new Store(path), /newer flare0/);
});

test('doctor reports what is missing and only fails on what is required', async () => {
  const missing = (names) => async (cmd) => (names.includes(cmd) ? Promise.reject(new Error('ENOENT')) : { code: 0, stdout: 'v1\n', stderr: '' });
  const optional = await doctor({ exec: missing(['tmux', 'cloudflared']) });
  assert.equal(optional.ok, true);
  assert.match(optional.lines.join('\n'), /– tmux: optional, for live Claude Code sessions/);
  const required = await doctor({ exec: missing(['claude']) });
  assert.equal(required.ok, false);
  assert.match(required.lines.join('\n'), /✗ Claude Code: missing/);
});

test('store marks work interrupted by a restart as failed', () => {
  const store = new Store(':memory:');
  const project = store.createProject({ name: 'a', slug: 'a' });
  const run = store.createRun(project.id, 'setup');
  store.recoverInterrupted();
  assert.equal(store.getRun(run.id).status, 'error');
  assert.equal(store.getProject(project.id).status, 'error');
});

test('cloudflare client authenticates and surfaces API errors', async () => {
  const { fetch, calls } = recordingFetch(({ url }) =>
    url.endsWith('/d1/database')
      ? reply({ success: true, result: { uuid: 'db-1' } })
      : reply({ success: false, errors: [{ message: 'Authentication error' }] }, 403),
  );
  const cf = new Cloudflare({ token: 'tok', accountId: 'acct', fetch });
  assert.deepEqual(await cf.createD1('shop'), { uuid: 'db-1' });
  assert.equal(calls[0].url, 'https://api.cloudflare.com/client/v4/accounts/acct/d1/database');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  assert.deepEqual(calls[0].body, { name: 'shop' });
  await assert.rejects(cf.workerExists('x'), (err) => err instanceof UpstreamError && err.status === 403 && /Authentication error/.test(err.message));
});

test('cloudflare deletes treat missing resources as already gone, but not other failures', async () => {
  let status = 404;
  const { fetch, calls } = recordingFetch(() => reply({ success: false, errors: [{ message: 'nope' }] }, status));
  const cf = new Cloudflare({ token: 't', accountId: 'acct', fetch });
  await cf.deleteWorker('gone');
  await cf.deleteD1('gone');
  assert.equal(calls[0].method, 'DELETE');
  assert.match(calls[0].url, /\/workers\/scripts\/gone\?force=true$/);
  status = 500;
  await assert.rejects(cf.deleteWorker('x'), /nope/);
});

test('cloudflare token check falls back to the account-token endpoint', async () => {
  const { fetch, calls } = recordingFetch(({ url }) =>
    url.includes('/user/tokens/verify')
      ? reply({ success: false, errors: [{ message: 'Invalid API Token' }] }, 401)
      : reply({ success: true, result: { status: 'active' } }),
  );
  await new Cloudflare({ token: 't', accountId: 'acct', fetch }).verifyToken();
  assert.match(calls[1].url, /\/accounts\/acct\/tokens\/verify$/);
  await assert.rejects(new Cloudflare({ token: 't', fetch }).verifyToken(), /Invalid API Token/);
});

test('cloudflare usage totals requests, errors and CPU per Worker', async () => {
  const rows = [
    { dimensions: { scriptName: 'a' }, sum: { requests: 10, errors: 1, cpuTimeUs: 5000 } },
    { dimensions: { scriptName: 'a' }, sum: { requests: 5, errors: 0, cpuTimeUs: 1000 } },
    { dimensions: { scriptName: 'b' }, sum: { requests: 2, errors: 2, cpuTimeUs: 0 } },
  ];
  const { fetch, calls } = recordingFetch(() => reply({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: rows }] } } }));
  const cf = new Cloudflare({ token: 't', accountId: 'acct', fetch });
  assert.deepEqual(await cf.usage(['a', 'b'], 's', 'u'), {
    a: { requests: 15, errors: 1, cpuMs: 6 },
    b: { requests: 2, errors: 2, cpuMs: 0 },
  });
  assert.deepEqual(calls[0].body.variables, { account: 'acct', since: 's', until: 'u', scripts: ['a', 'b'] });

  const failing = recordingFetch(() => reply({ data: null, errors: [{ message: 'not authorized' }] }));
  await assert.rejects(new Cloudflare({ token: 't', accountId: 'a', fetch: failing.fetch }).usage(['a'], 's', 'u'), /not authorized/);
});

test('github client creates private repos and explains failures', async () => {
  const { fetch, calls } = recordingFetch(({ body }) =>
    body.name === 'taken'
      ? reply({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }, 422)
      : reply({ full_name: 'me/app' }, 201),
  );
  const github = new GitHub({ token: 'gh', fetch });
  assert.deepEqual(await github.createRepo('app', 'desc'), { full_name: 'me/app' });
  assert.equal(calls[0].body.private, true);
  assert.equal(calls[0].headers.Authorization, 'Bearer gh');
  await assert.rejects(github.createRepo('taken', ''), /name already exists/);
});

test('templates: one starter with a page and an API, and D1 adds a binding', () => {
  const full = templateFiles({ name: 'A <b> "app"', slug: 'a-b-app' });
  assert.match(full['wrangler.toml'], /^name = "a-b-app"$/m);
  assert.match(full['wrangler.toml'], /\[assets\]/);
  assert.match(full['public/index.html'], /A &lt;b&gt; &quot;app&quot;/);
  assert.match(full['src/index.js'], /Hello from A <b> \\"app\\"/);
  assert.match(full['src/index.js'], /env\.ASSETS\.fetch/);
  assert.doesNotMatch(full['wrangler.toml'], /d1_databases/);

  const api = templateFiles({ name: 'api', slug: 'api', d1: { id: 'uuid-1', name: 'api' } });
  assert.match(api['wrangler.toml'], /binding = "DB"\ndatabase_name = "api"\ndatabase_id = "uuid-1"/);
});

function claudeExec(responses) {
  const calls = [];
  const fake = async (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { exec: fake, calls };
}
const success = (extra = {}) => ({
  code: 0,
  stdout: JSON.stringify({ type: 'result', is_error: false, result: 'Added a page', session_id: 's-1', ...extra }),
  stderr: '',
});

test('claude runs headless with file-only tools and the prompt on stdin', async () => {
  const { exec: fake, calls } = claudeExec([success()]);
  const out = await runClaude({ exec: fake, cwd: '/proj', prompt: 'add a page' });
  assert.deepEqual(out, { text: 'Added a page', sessionId: 's-1' });
  const { cmd, args, options } = calls[0];
  assert.equal(cmd, 'claude');
  assert.ok(args.includes('-p'));
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Read,Edit,Write,Glob,Grep,WebFetch,Skill');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.ok(!args.includes('--resume'));
  assert.equal(options.cwd, '/proj');
  assert.equal(spoken(options.input), 'add a page');
});

test('claude uses the API key when given and strips it for subscription mode', async () => {
  const withKey = claudeExec([success()]);
  await runClaude({ exec: withKey.exec, cwd: '/p', prompt: 'x', apiKey: 'sk-ant-1' });
  assert.equal(withKey.calls[0].options.env.ANTHROPIC_API_KEY, 'sk-ant-1');

  const subscription = claudeExec([success()]);
  await runClaude({ exec: subscription.exec, cwd: '/p', prompt: 'x' });
  assert.ok('ANTHROPIC_API_KEY' in subscription.calls[0].options.env);
  assert.equal(subscription.calls[0].options.env.ANTHROPIC_API_KEY, undefined);
});

test('claude resumes the project thread and starts fresh if the thread is gone', async () => {
  const resumed = claudeExec([success()]);
  await runClaude({ exec: resumed.exec, cwd: '/p', prompt: 'x', sessionId: 's-1' });
  assert.equal(resumed.calls[0].args.at(-2), '--resume');
  assert.equal(resumed.calls[0].args.at(-1), 's-1');
  // Whoever is signed in to Claude now may carry it on, since it may have been begun by someone else.
  assert.ok(resumed.calls[0].args.includes('--allow-account-switch'));
  // A Claude Code from before that could be said is asked again without it, and keeps the thread.
  const older = claudeExec([{ code: 1, stdout: '', stderr: "error: unknown option '--allow-account-switch'" }, success({ session_id: 's-1' })]);
  assert.equal((await runClaude({ exec: older.exec, cwd: '/p', prompt: 'x', sessionId: 's-1' })).sessionId, 's-1');
  assert.deepEqual([older.calls[1].args.includes('--allow-account-switch'), older.calls[1].args.at(-1)], [false, 's-1']);

  const lost = claudeExec([{ code: 1, stdout: '', stderr: 'No conversation found' }, success({ session_id: 's-2' })]);
  const out = await runClaude({ exec: lost.exec, cwd: '/p', prompt: 'x', sessionId: 's-1' });
  assert.equal(out.sessionId, 's-2');
  assert.ok(!lost.calls[1].args.includes('--resume'));
});

test('claude reports errors, a missing CLI, and accepts array output', async () => {
  const failed = claudeExec([{ code: 0, stdout: JSON.stringify({ type: 'result', is_error: true, result: 'Credit balance too low' }), stderr: '' }]);
  await assert.rejects(runClaude({ exec: failed.exec, cwd: '/p', prompt: 'x' }), /Credit balance too low/);

  const garbage = claudeExec([{ code: 0, stdout: 'not json', stderr: '' }]);
  await assert.rejects(runClaude({ exec: garbage.exec, cwd: '/p', prompt: 'x' }), /Claude Code failed: not json/);

  const missing = claudeExec([Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })]);
  await assert.rejects(runClaude({ exec: missing.exec, cwd: process.cwd(), prompt: 'x', sessionId: 's' }), /CLI not found/);
  assert.equal(missing.calls.length, 1);
  // The same answer from the system when the folder to run in has gone is said as what it is.
  const nowhere = claudeExec([Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })]);
  await assert.rejects(runClaude({ exec: nowhere.exec, cwd: '/no/such/folder', prompt: 'x' }), { message: /folder is missing/, fatal: true });

  const array = claudeExec([{ code: 0, stdout: JSON.stringify([{ type: 'system' }, { type: 'result', result: 'ok', session_id: 's-9' }]), stderr: '' }]);
  assert.deepEqual(await runClaude({ exec: array.exec, cwd: '/p', prompt: 'x' }), { text: 'ok', sessionId: 's-9' });
});

test('extra tools can be allowed by name, and anything that is not a plain name is dropped', async () => {
  process.env.FLARE0_TOOLS = 'mcp__chrome-devtools, Bash(rm -rf /), ';
  try {
    let seen;
    const exec = async (_command, args) => ((seen = args), { code: 0, stdout: JSON.stringify({ type: 'result', result: 'ok', session_id: 's' }), stderr: '' });
    await runClaude({ exec, cwd: '/tmp', prompt: 'hi' });
    assert.equal(seen[seen.indexOf('--allowedTools') + 1], 'Read,Edit,Write,Glob,Grep,WebFetch,Skill,mcp__chrome-devtools');
  } finally {
    delete process.env.FLARE0_TOOLS;
  }
});

// What a browser does with a push message: the reverse of encrypt(), by RFC 8291.
function openPush(body, browser, auth) {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + keyLength);
  const sealed = body.subarray(21 + keyLength);
  const ikm = Buffer.from(hkdfSync('sha256', browser.computeSecret(serverKey), auth, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), serverKey]), 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  assert.equal(plain.at(-1), 2);
  return String(plain.subarray(0, -1));
}

test('push notifications reach each device encrypted and signed, and a device that is gone is forgotten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flare0-push-'));
  const store = new Store(join(dir, 'test.db'));
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const auth = randomBytes(16);
  const device = (endpoint) => ({ endpoint, keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } });
  const calls = [];
  const push = new Push({ store, fetch: async (url, options) => (calls.push({ url, ...options }), { ok: !url.includes('gone'), status: url.includes('gone') ? 410 : 201 }) });
  try {
    assert.throws(() => push.subscribe({ endpoint: 'http://insecure.example/x', keys: device('x').keys }), { status: 400 });
    push.subscribe(device('https://push.example/abc'));
    push.subscribe(device('https://push.example/gone'));
    assert.equal(push.status().devices, 2);

    assert.equal(await push.send({ title: 'Recipe Box', body: 'Finished: added search' }), 1);
    const call = calls.find((entry) => entry.url.endsWith('/abc'));
    assert.deepEqual(JSON.parse(openPush(Buffer.from(call.body), browser, auth)), { title: 'Recipe Box', body: 'Finished: added search' });
    assert.equal(call.headers['Content-Encoding'], 'aes128gcm');

    // The signature is made with the key the browser was given when it subscribed.
    const [, token, key] = call.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
    assert.equal(key, push.status().key);
    const [head, claims, signature] = token.split('.');
    assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://push.example');
    const point = Buffer.from(key, 'base64url');
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
    assert.ok(createVerify('SHA256').update(`${head}.${claims}`).verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));

    assert.equal(push.status().devices, 1);
    push.unsubscribe('https://push.example/abc');
    assert.equal(push.status().devices, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a running command can be stopped, and a stopped Claude reply is not retried', async () => {
  const stopper = new AbortController();
  const started = Date.now();
  setTimeout(() => stopper.abort(), 100);
  const result = await exec('sleep', ['20'], { signal: stopper.signal });
  assert.equal(result.aborted, true);
  assert.ok(Date.now() - started < 5000);

  // With a conversation to resume, a failure is normally tried again from scratch; a stop is not.
  let calls = 0;
  const fake = async (_cmd, _args, { signal }) => (calls++, new Promise((resolve) => signal.addEventListener('abort', () => resolve({ code: 1, stdout: '', stderr: '', aborted: true }))));
  const second = new AbortController();
  setTimeout(() => second.abort(), 20);
  await assert.rejects(runClaude({ exec: fake, cwd: '/proj', prompt: 'hi', sessionId: 's-1', signal: second.signal }), { stopped: true });
  assert.equal(calls, 1);
});

test('a question Claude puts to the owner becomes a step, and Claude is told to wait for the answer', async () => {
  const written = [];
  const steps = [];
  const line = (message) => `${JSON.stringify(message)}\n`;
  const questions = [{ question: 'Who is it for?', header: 'Audience', multiSelect: false, options: [{ label: 'Just me (Recommended)', description: 'Small.' }, { label: 'Everyone', description: 'Open.' }] }];
  const fake = (cmd, args, options) =>
    new Promise((resolve) => {
      let out = '';
      const emit = (message) => ((out += line(message)), options.onStdout(line(message)));
      options.feed({ write: (text) => written.push(JSON.parse(text)), end: () => resolve({ code: 0, stdout: out, stderr: '' }) });
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: { questions } }] } });
      emit({ type: 'control_request', request_id: 'r-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } });
      emit({ type: 'control_request', request_id: 'r-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
      emit({ type: 'control_request', request_id: 'r-3', request: { subtype: 'something_else' } });
      emit({ type: 'result', is_error: false, result: 'Waiting for your answers.', session_id: 's-1' });
    });
  const out = await runClaude({ exec: fake, cwd: '/p', prompt: 'plan it', mode: 'plan', onStep: (step) => steps.push(step) });
  assert.equal(out.text, 'Waiting for your answers.');
  assert.deepEqual(steps, [{ kind: 'ask', text: 'Who is it for?', questions: [{ question: 'Who is it for?', header: 'Audience', multi: false, options: [{ label: 'Just me (Recommended)', description: 'Small.' }, { label: 'Everyone', description: 'Open.' }] }] }]);
  const [asked, refused, unknown] = written.map((entry) => entry.response);
  assert.deepEqual([asked.request_id, asked.response.behavior], ['r-1', 'deny']);
  assert.match(asked.response.message, /their answers will arrive as the next message/);
  assert.deepEqual([refused.request_id, refused.response.behavior, refused.response.message], ['r-2', 'deny', 'That tool is not available here.']);
  assert.deepEqual([unknown.request_id, unknown.subtype], ['r-3', 'error']);
});

test('more can be said to Claude while it works, and its answer waits until that has been taken up', async () => {
  const written = [];
  let say;
  let ended = 0;
  const line = (message) => `${JSON.stringify(message)}\n`;
  const replay = { type: 'user', isReplay: true, message: { content: [{ type: 'text', text: 'x' }] } };
  const fake = (cmd, args, options) =>
    new Promise((resolve) => {
      let out = '';
      const emit = (message) => ((out += line(message)), options.onStdout(line(message)));
      options.feed({ write: (text) => written.push(spoken(text)), end: () => (ended++, resolve({ code: 0, stdout: out, stderr: '' })) });
      emit(replay);
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/p/a.js' } }] } });
      assert.equal(say('and make it blue'), true);
      // An answer given before the second message was taken up is not the end.
      emit({ type: 'result', is_error: false, result: 'Made the page.', session_id: 's-9' });
      assert.equal(ended, 0);
      emit(replay);
      emit({ type: 'result', is_error: false, result: 'Now it is blue.', session_id: 's-9' });
    });
  const out = await runClaude({ exec: fake, cwd: '/p', prompt: 'make a page', talk: (send) => (say = send) });
  assert.deepEqual(out, { text: 'Made the page.\n\nNow it is blue.', sessionId: 's-9' });
  assert.deepEqual(written, ['and make it blue']);
  assert.equal(ended, 1);
  // Once the answer is in, it is too late to add to it.
  assert.equal(say('one more thing'), false);
});

test('a shared preview keeps redirects on https and gives each page the helper for back and forward', async () => {
  const app = createServer((req, res) => {
    if (req.url === '/') return void res.writeHead(302, { location: `http://${req.headers.host}/portal` }).end();
    if (req.url === '/data') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"a":1}');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><html><head><title>x</title></head><body>hi</body></html>');
  });
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const door = await frontDoor(app.address().port);
  try {
    const at = `http://127.0.0.1:${door.port}`;
    const moved = await fetch(`${at}/`, { redirect: 'manual', headers: { host: 'x.example' } });
    assert.equal(moved.headers.get('location'), `https://127.0.0.1:${door.port}/portal`);
    const page = await (await fetch(`${at}/portal`, { headers: { accept: 'text/html' } })).text();
    assert.match(page, /<head><script src="\/__flare0\/preview\.js"><\/script><title>/);
    assert.equal(await (await fetch(`${at}/data`)).text(), '{"a":1}');
    const helper = await fetch(`${at}/__flare0/preview.js`);
    assert.match(helper.headers.get('content-type'), /javascript/);
    assert.match(await helper.text(), /canGoBack/);
  } finally {
    door.close();
    app.close();
  }
});

// An app as one with a sign-in is often written: no other site may show it in a frame, and its
// cookie is for https and its own site only.
const guarded = () =>
  createServer((req, res) => {
    const safety = { 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" };
    if (req.url === '/login') return void res.writeHead(200, { ...safety, 'content-type': 'application/json', 'set-cookie': ['sid=1; Path=/; HttpOnly; Secure; SameSite=Lax', '__Host-keep=1; Path=/; Secure; SameSite=Strict'] }).end('{}');
    if (req.url === '/only') return void res.writeHead(200, { 'content-type': 'text/plain', 'content-security-policy': "frame-ancestors 'none'" }).end('x');
    if (req.url === '/') return void res.writeHead(302, { ...safety, location: `http://${req.headers.host}/portal` }).end();
    res.writeHead(200, { ...safety, 'content-type': 'text/html' }).end('<html><head></head><body>sign in</body></html>');
  });

test('a preview can be shown in flare0\'s frame and signed in to there, whatever the app says of frames and cookies', async () => {
  const app = guarded();
  await new Promise((done) => app.listen(0, '127.0.0.1', done));
  const local = await frontDoor(app.address().port, '127.0.0.1', { secure: false });
  const shared = await frontDoor(app.address().port);
  try {
    for (const door of [local, shared]) {
      const page = await fetch(`http://127.0.0.1:${door.port}/portal`, { headers: { accept: 'text/html' } });
      assert.equal(page.headers.get('x-frame-options'), null);
      assert.equal(page.headers.get('content-security-policy'), "default-src 'self'", 'the rest of what the app asks of the browser is kept');
      assert.match(await page.text(), /preview\.js/);
      const only = await fetch(`http://127.0.0.1:${door.port}/only`);
      assert.equal(only.headers.get('content-security-policy'), null);
    }
    // On this computer, over plain http: a cookie marked for https would not be kept by every browser.
    const here = await fetch(`http://127.0.0.1:${local.port}/login`);
    assert.deepEqual(here.headers.getSetCookie(), ['sid=1; Path=/; HttpOnly; SameSite=Lax', '__Host-keep=1; Path=/; Secure; SameSite=Strict']);
    const moved = await fetch(`http://127.0.0.1:${local.port}/`, { redirect: 'manual' });
    assert.equal(moved.headers.get('location'), `http://127.0.0.1:${local.port}/portal`, 'a redirect stays on http there');
    // Through the public address the preview is another site's page inside flare0's.
    const away = await fetch(`http://127.0.0.1:${shared.port}/login`);
    assert.deepEqual(away.headers.getSetCookie(), ['sid=1; Path=/; HttpOnly; Secure; SameSite=None; Partitioned', '__Host-keep=1; Path=/; Secure; SameSite=None; Partitioned']);
  } finally {
    local.close();
    shared.close();
    app.close();
  }
});

test('every preview is opened through a door of its own, which closes with it', async (t) => {
  const launched = [];
  const launch = (cmd, args, options) => {
    const app = guarded();
    let stop;
    const exited = new Promise((done) => (stop = done));
    app.listen(Number(args[args.indexOf('--port') + 1]), args[args.indexOf('--ip') + 1], () => options.onOutput('Ready on http://localhost'));
    launched.push(args);
    return { exited, stop: () => (app.close(), app.closeAllConnections(), stop()) };
  };
  const previews = new Previews({ launch, basePort: 28_800 });
  t.after(() => previews.stopAll());
  const { port } = await previews.start('p1', process.cwd());
  const [args] = launched;
  assert.ok(port >= 28_800 && port < 29_000);
  assert.equal(args[args.indexOf('--ip') + 1], '127.0.0.1', 'the preview itself is reachable from this computer only');
  assert.notEqual(Number(args[args.indexOf('--port') + 1]), port);
  const page = await fetch(`http://127.0.0.1:${port}/portal`, { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), null);
  assert.equal(page.headers.get('content-security-policy'), "default-src 'self'");
  await page.text();
  // A second preview takes a port of its own.
  const other = await previews.start('p2', process.cwd());
  assert.ok(other.port > port);
  assert.equal((await fetch(`http://127.0.0.1:${other.port}/portal`)).status, 200);
  previews.stopAll();
  await assert.rejects(fetch(`http://127.0.0.1:${port}/portal`));
  await assert.rejects(fetch(`http://127.0.0.1:${other.port}/portal`));
});

test('an app says by its headers whether another site may show it in a frame', () => {
  const says = (headers) => framable(new Headers(headers));
  assert.equal(says({}), true);
  assert.equal(says({ 'content-security-policy': "default-src 'self'" }), true);
  assert.equal(says({ 'x-frame-options': 'SAMEORIGIN' }), false);
  assert.equal(says({ 'x-frame-options': 'deny' }), false);
  assert.equal(says({ 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" }), false);
  assert.equal(says({ 'content-security-policy': "frame-ancestors 'none'" }), false);
  assert.equal(says({ 'content-security-policy': 'frame-ancestors *' }), true);
});

test('a slash command Claude Code answers by itself ends the run at once', async () => {
  let ended = 0;
  const fake = (cmd, args, options) =>
    new Promise((resolve) => {
      const out = `${JSON.stringify({ type: 'result', is_error: false, result: 'Current model: Opus', session_id: 's-2' })}\n`;
      options.feed({ write: () => {}, end: () => (ended++, resolve({ code: 0, stdout: out, stderr: '' })) });
      // No echo of the message comes back for these, only the answer.
      options.onStdout(out);
    });
  const out = await runClaude({ exec: fake, cwd: '/p', prompt: '/model' });
  assert.deepEqual(out, { text: 'Current model: Opus', sessionId: 's-2' });
  assert.equal(ended, 1);
});

test('starting with the computer writes a launcher that repeats this start, and removes it again', async () => {
  const { Autostart } = await import('../src/autostart.js');
  const { readFileSync, statSync, existsSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'flare0-home-'));
  const dataDir = join(home, 'data');
  (await import('node:fs')).mkdirSync(dataDir);
  const env = { PATH: '/usr/bin', HOST: '0.0.0.0', FLARE0_PASSWORD: "it's $ecret", SECRET_OTHER: 'no' };
  const mac = new Autostart({ dataDir, script: '/opt/flare 0/bin/flare0.js', node: '/usr/local/bin/node', env, platform: 'darwin', home });
  assert.deepEqual(mac.status(), { available: true, on: false });
  assert.deepEqual(mac.set(true), { available: true, on: true });
  const launcher = readFileSync(join(dataDir, 'start.sh'), 'utf8');
  assert.match(launcher, /export FLARE0_PASSWORD='it'\\''s \$ecret'/);
  assert.match(launcher, /exec '\/usr\/local\/bin\/node' '--disable-warning=ExperimentalWarning' '\/opt\/flare 0\/bin\/flare0.js'/);
  assert.doesNotMatch(launcher, /SECRET_OTHER/);
  assert.equal(statSync(join(dataDir, 'start.sh')).mode & 0o777, 0o700);
  const plist = readFileSync(join(home, 'Library', 'LaunchAgents', 'app.flare0.plist'), 'utf8');
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.ok(plist.includes(join(dataDir, 'start.sh')));
  assert.doesNotMatch(plist, /ecret/);
  assert.deepEqual(mac.set(false), { available: true, on: false });
  assert.equal(existsSync(join(home, 'Library', 'LaunchAgents', 'app.flare0.plist')), false);

  const linux = new Autostart({ dataDir, script: '/x/flare0.js', env, platform: 'linux', home });
  linux.set(true);
  assert.match(readFileSync(join(home, '.config', 'autostart', 'flare0.desktop'), 'utf8'), /^Exec=\/bin\/sh ".*start\.sh"$/m);
  const windows = new Autostart({ dataDir, script: '/x/flare0.js', env, platform: 'win32', home });
  assert.deepEqual(windows.status(), { available: false, on: false });
  assert.throws(() => windows.set(true), /not available/);
  rmSync(home, { recursive: true, force: true });
});

test('the GitHub sign-in finds the code in either wording gh has used', async () => {
  const { Welcome } = await import('../src/welcome.js');
  for (const said of ['! First copy your one-time code: ABCD-1234\n', '! One-time code (ABCD-1234) copied to clipboard\n']) {
    const welcome = new Welcome({
      store: { getSetting: () => null },
      settings: { summary: () => ({ cloudflare: {}, github: {}, ai: {} }) },
      exec: async () => ({ stdout: '{"loggedIn":false}' }),
      launch: (cmd, args, { onOutput }) => {
        onOutput(`${said}Open this URL to continue in your web browser: https://github.com/login/device\n`);
        return { exited: new Promise(() => {}), stop() {} };
      },
    });
    welcome.signIn('github');
    const { job } = (await welcome.status()).github;
    assert.equal(job.code, 'ABCD-1234');
    assert.equal(job.url, 'https://github.com/login/device');
  }
});

test('an update asked for from a phone is followed by what the Mac app says of it', () => {
  const said = [];
  let now = 0;
  const updates = new Updates({ say: (line) => said.push(line), now: () => now });
  const quiet = { state: 'idle', version: null, error: null, newer: null, known: false, checking: false };
  assert.deepEqual(updates.status(), quiet);
  // What the app says unasked of an install changes nothing.
  updates.heard('update none');
  updates.heard('update failed No connection');
  assert.deepEqual(updates.status(), quiet);

  // A look asks the app once, and its answer names the newer flare0 or says there is none.
  assert.equal(updates.look().checking, true);
  updates.look();
  assert.deepEqual(said, ['flare0: look for an update']);
  updates.heard('update newest');
  assert.deepEqual(updates.status(), { ...quiet, known: true });
  updates.look();
  updates.heard('update available 1.3.0');
  assert.deepEqual(updates.status(), { ...quiet, newer: '1.3.0', known: true });
  // One that could not tell leaves what was known, and one never answered is given up on.
  updates.look();
  updates.heard('update unknown');
  assert.deepEqual(updates.status(), { ...quiet, newer: '1.3.0', known: true });
  assert.equal(updates.look().checking, true);
  now += 60_000;
  assert.equal(updates.status().checking, false);
  // The app says by itself when it has downloaded one.
  updates.heard('update ready 1.4.0');
  assert.equal(updates.status().newer, '1.4.0');
  said.length = 0;

  assert.deepEqual(updates.install(), { ...quiet, state: 'looking', version: '1.4.0', newer: '1.4.0', known: true });
  assert.deepEqual(said, ['flare0: install the update']);
  // Nothing is looked for while that is under way.
  updates.look();
  assert.deepEqual(said, ['flare0: install the update']);
  updates.heard('update installing 1.4.0\n');
  assert.equal(updates.status().state, 'installing');
  assert.equal(updates.status().version, '1.4.0');
  updates.heard('update failed The update could not be checked.');
  assert.deepEqual(updates.status(), { ...quiet, state: 'failed', version: '1.4.0', error: 'The update could not be checked.', newer: '1.4.0', known: true });
  // Looking again puts that behind.
  assert.equal(updates.look().state, 'idle');

  // Nothing newer.
  const fresh = new Updates({ say: () => {}, now: () => now });
  fresh.install();
  fresh.heard('update none');
  assert.deepEqual(fresh.status(), { ...quiet, state: 'none', known: true });
  // No answer at all is given up on, where a download is left the time it takes.
  fresh.install();
  now += 3 * 60_000;
  assert.equal(fresh.status().state, 'failed');
  assert.match(fresh.status().error, /did not answer/);
  fresh.install();
  fresh.heard('update found 1.3.0');
  now += 30 * 60_000;
  assert.deepEqual(fresh.status(), { ...quiet, state: 'downloading', version: '1.3.0', newer: '1.3.0', known: true });
});
