// flare0 as the Mac app runs it: the welcome, phone access, the Keychain and Look around.

import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LookAround } from '../src/lookaround.js';
import { Secrets } from '../src/secrets.js';
import { createApp } from '../src/server.js';
import { Updates } from '../src/updates.js';
import { command } from '../src/util.js';
import { makeEnv } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, '..', 'public');
const soon = (ms = 15) => new Promise((done) => setTimeout(done, ms));
// Waits for something that happens a moment later, such as a pretend sign-in being agreed to.
async function until(check, what) {
  for (let tries = 0; tries < 200; tries++) {
    if (await check()) return;
    await soon(5);
  }
  assert.fail(`Never happened: ${what}`);
}

const caller = (base) => async (method, path, body, headers = {}) => {
  const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, headers: res.headers };
};

// The Mac app's server, with the phone's way in handed to phone access as the real start does.
async function serveApp(t, options = {}) {
  const env = await makeEnv(t, { app: true, connect: false, ...options });
  const server = createApp({ service: env.service, settings: env.settings, store: env.store, publicDir, welcome: env.welcome, phone: env.phone, notices: env.notices });
  env.phone.door = server.door;
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { env, base, call: caller(base) };
}

test('in the Mac app, wrangler is the copy that ships inside it; everywhere else it is reached through npx', () => {
  const env = { FLARE0_WRANGLER: '/Applications/flare0.app/tools/wrangler.js' };
  assert.deepEqual(command('npx', ['--yes', 'wrangler@4', 'deploy'], env), [process.execPath, ['/Applications/flare0.app/tools/wrangler.js', 'deploy']]);
  assert.deepEqual(command('npx', ['--yes', 'wrangler@4', 'dev', '--port', '8800'], env), [process.execPath, ['/Applications/flare0.app/tools/wrangler.js', 'dev', '--port', '8800']]);
  assert.deepEqual(command('npx', ['--yes', 'wrangler@4', 'deploy'], {}), ['npx', ['--yes', 'wrangler@4', 'deploy']]);
  assert.deepEqual(command('npx', ['--yes', 'cowsay', 'hi'], env), ['npx', ['--yes', 'cowsay', 'hi']]);
  assert.deepEqual(command('git', ['status'], env), ['git', ['status']]);
});

test('secrets stay in the database on the command line, and go to the Keychain in the Mac app', async (t) => {
  const env = await makeEnv(t, { connect: false });
  const plain = new Secrets({ store: env.store });
  await plain.set('anthropic_api_key', 'sk-ant-plain');
  assert.equal(plain.get('anthropic_api_key'), 'sk-ant-plain');
  assert.equal(env.store.getSetting('anthropic_api_key'), 'sk-ant-plain');

  // A stand-in for the app's own program, which is all the Keychain answers to.
  const chain = new Map([['github_token', 'gh-from-keychain']]);
  const asked = [];
  const exec = async (cmd, args, { input } = {}) => {
    asked.push([cmd, ...args]);
    const [, action, name] = args;
    if (action === 'get') return chain.has(name) ? { code: 0, stdout: chain.get(name), stderr: '' } : { code: 44, stdout: '', stderr: '' };
    if (action === 'set') chain.set(name, input);
    else chain.delete(name);
    return { code: 0, stdout: '', stderr: '' };
  };
  const kept = new Secrets({ store: env.store, exec, keychain: '/Applications/flare0.app/Contents/MacOS/flare0' });
  await kept.load();
  // One an earlier version left in the database is moved across and its old place emptied.
  assert.equal(kept.get('anthropic_api_key'), 'sk-ant-plain');
  assert.equal(chain.get('anthropic_api_key'), 'sk-ant-plain');
  assert.equal(env.store.getSetting('anthropic_api_key'), '');
  assert.equal(kept.get('github_token'), 'gh-from-keychain');
  assert.equal(kept.get('cf_token'), null);

  await kept.set('phone_password', 'abcd-efgh');
  assert.equal(kept.get('phone_password'), 'abcd-efgh');
  assert.equal(chain.get('phone_password'), 'abcd-efgh');
  assert.equal(env.store.getSetting('phone_password'), null);
  // The value travels on the program's input, never among its arguments.
  assert.ok(asked.every((call) => !call.includes('abcd-efgh')));

  await kept.set('phone_password', '');
  assert.equal(kept.get('phone_password'), null);
  assert.equal(chain.has('phone_password'), false);

  const broken = new Secrets({ store: env.store, keychain: '/app', exec: async () => ({ code: 1, stdout: '', stderr: 'The user name or passphrase you entered is not correct.' }) });
  await assert.rejects(broken.set('cf_token', 'x'), /Keychain could not be used/);
});

test('the welcome fetches Claude Code, signs in to all three, and only then lets a project be made', async (t) => {
  const { env, call } = await serveApp(t, { fresh: true });
  const status = async () => (await call('GET', '/api/welcome')).data;

  assert.deepEqual((await call('GET', '/api/session')).data, { authRequired: false, authenticated: true, username: false, welcome: true, phone: true });
  let now = await status();
  assert.equal(now.needed, true);
  assert.deepEqual([now.claude.installed, now.claude.ready, now.github.connected, now.cloudflare.connected], [false, false, false, false]);
  assert.equal((await call('POST', '/api/projects', { name: 'Too Soon' })).status, 409);
  assert.equal((await call('POST', '/api/welcome/finish')).status, 400);

  // Claude Code comes from Anthropic's own installer.
  await call('POST', '/api/welcome/install');
  await until(async () => (await status()).claude.installed, 'Claude Code installed');
  const install = env.state.execs.find((entry) => entry.cmd === 'bash');
  assert.match(install.args.join(' '), /https:\/\/claude\.ai\/install\.sh/);

  // Each sign-in says where to go, then is noticed by itself once agreed to in the browser.
  env.state.signInMs = 40;
  now = (await call('POST', '/api/welcome/signin/claude')).data;
  assert.equal(now.claude.job.state, 'running');
  await until(async () => (await status()).claude.job?.url, 'the Claude page to open');
  assert.match((await status()).claude.job.url, /^https:\/\/claude\.ai\/oauth/);
  assert.equal(env.fronts.length, 0);
  await until(async () => (await status()).claude.ready, 'Claude signed in');
  assert.equal((await status()).claude.job, null);
  // The sign-in was agreed to in the browser, so flare0 asks for its own window back.
  assert.equal(env.fronts.length, 1);
  assert.equal((await call('PUT', '/api/welcome/code', { code: 'late' })).status, 400);

  await call('POST', '/api/welcome/signin/github');
  await until(async () => (await status()).github.job?.code, 'the GitHub code');
  assert.equal((await status()).github.job.code, 'FLAR-E000');
  await until(async () => (await status()).github.connected, 'GitHub connected');
  assert.equal((await status()).github.login, 'demo');
  assert.deepEqual(env.state.launches.find((entry) => entry.cmd === 'gh').args, ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https', '--no-expiring']);

  await call('POST', '/api/welcome/signin/cloudflare');
  await until(async () => (await status()).cloudflare.connected, 'Cloudflare connected');
  assert.equal((await status()).cloudflare.account, 'Demo account');
  // Signing in stored nothing secret: each tool is asked for its sign-in when it is needed.
  assert.deepEqual([env.store.getSetting('cf_token'), env.store.getSetting('github_token')], ['', '']);

  // The domain step is the last, and can be passed over.
  now = await status();
  assert.deepEqual(now.domain, { domains: [], skipped: false });
  now = (await call('POST', '/api/welcome/skip-domain')).data;
  assert.equal(now.domain.skipped, true);

  // Nothing is finished until the terms of use are agreed to, which is kept with their revision and the time.
  assert.deepEqual([now.terms, now.returning], [false, false]);
  const early = await call('POST', '/api/welcome/finish');
  assert.equal(early.status, 400);
  assert.match(early.data.error, /terms of use/);
  assert.equal((await call('POST', '/api/welcome/terms')).data.terms, true);
  assert.match(env.store.getSetting('terms_accepted'), /^\d+ \d{4}-\d\d-\d\dT/);

  const finished = await call('POST', '/api/welcome/finish');
  assert.equal(finished.data.needed, false);
  assert.equal((await call('GET', '/api/session')).data.welcome, false);
  const first = await call('POST', '/api/projects', { name: 'First App' });
  assert.equal(first.status, 201);
  await env.service.idle();
  // The Mac app has no terminal to offer, so building is by chat alone.
  const { liveSession } = (await call('GET', `/api/projects/${first.data.id}`)).data;
  assert.deepEqual([liveSession.available, liveSession.offered], [false, false]);
});

test('a sign-in that is abandoned or refused says so plainly and can be tried again', async (t) => {
  const { env, call } = await serveApp(t, { fresh: true });
  const status = async () => (await call('GET', '/api/welcome')).data;

  // Refused in the browser: the tool ends without having signed in.
  env.state.fail.signIn = true;
  await call('POST', '/api/welcome/signin/github');
  await until(async () => (await status()).github.job?.state === 'failed', 'the failure to show');
  assert.equal((await status()).github.job.error, 'GitHub did not finish connecting. Press the button to try again.');

  // Cancelled half way: the tool is stopped and nothing is left waiting.
  env.state.fail.signIn = false;
  env.state.signInMs = 60_000;
  await call('POST', '/api/welcome/signin/github');
  assert.equal((await status()).github.job.state, 'running');
  assert.equal((await call('DELETE', '/api/welcome/signin/github')).data.github.job, null);
  assert.equal(env.state.launches.filter((entry) => entry.cmd === 'gh').at(-1).stopped, true);

  env.state.signInMs = 0;
  await call('POST', '/api/welcome/signin/github');
  await until(async () => (await status()).github.connected, 'GitHub connected on the next try');

  assert.equal((await call('POST', '/api/welcome/signin/gitlab')).status, 404);
  env.state.fail.install = 'curl: (6) Could not resolve host: claude.ai';
  await call('POST', '/api/welcome/install');
  await until(async () => (await status()).claude.install?.state === 'failed', 'the failed download to show');
  assert.match((await status()).claude.install.error, /could not be installed.*Could not resolve host/);
});

test('a Cloudflare sign-in that can see several accounts asks which one, and one with none says what to do', async (t) => {
  const { env, call } = await serveApp(t, { fresh: true });
  const status = async () => (await call('GET', '/api/welcome')).data;
  env.state.accounts = [{ id: 'acct_home', name: 'Home' }, { id: 'acct_work', name: 'Work' }];
  await call('POST', '/api/welcome/signin/cloudflare');
  await until(async () => (await status()).cloudflare.job?.state === 'choose', 'the accounts to be offered');
  assert.deepEqual((await status()).cloudflare.job.accounts, [{ id: 'acct_home', name: 'Home' }, { id: 'acct_work', name: 'Work' }]);
  assert.equal((await call('PUT', '/api/welcome/account', { id: 'acct_other' })).status, 400);
  const chosen = (await call('PUT', '/api/welcome/account', { id: 'acct_work' })).data;
  assert.deepEqual([chosen.cloudflare.connected, chosen.cloudflare.account, chosen.cloudflare.job], [true, 'Work', null]);

  const other = await serveApp(t, { fresh: true });
  other.env.state.accounts = [];
  await other.call('POST', '/api/welcome/signin/cloudflare');
  await until(async () => (await other.call('GET', '/api/welcome')).data.cloudflare.job?.state === 'failed', 'the missing account to be explained');
  assert.match((await other.call('GET', '/api/welcome')).data.cloudflare.job.error, /has no account yet.*confirm your email/);
});

test('an Anthropic API key stands in for signing in to Claude, and a domain on the account is noticed', async (t) => {
  const { env, call } = await serveApp(t, { fresh: true });
  await call('POST', '/api/welcome/install');
  await until(async () => (await call('GET', '/api/welcome')).data.claude.installed, 'Claude Code installed');
  assert.equal((await call('PUT', '/api/welcome/key', { apiKey: ' ' })).status, 400);
  const keyed = (await call('PUT', '/api/welcome/key', { apiKey: 'sk-ant-mine' })).data;
  assert.deepEqual([keyed.claude.ready, keyed.claude.mode], [true, 'api_key']);
  assert.doesNotMatch(JSON.stringify(keyed), /sk-ant-mine/);

  // A domain already on the Cloudflare account shows up as soon as the account is connected.
  env.state.zones = ['mine.example'];
  assert.deepEqual((await call('GET', '/api/welcome')).data.domain.domains, []);
  for (const step of ['github', 'cloudflare']) await call('POST', `/api/welcome/signin/${step}`);
  await until(async () => (await call('GET', '/api/welcome')).data.cloudflare.connected, 'Cloudflare connected');
  assert.deepEqual((await call('GET', '/api/welcome')).data.domain, { domains: ['mine.example'], skipped: false });
  await call('POST', '/api/welcome/terms');
  assert.equal((await call('POST', '/api/welcome/finish')).data.needed, false);
});

test('the Mac app says its version and looks for a newer one when asked, on the Mac only', async (t) => {
  const env = await makeEnv(t, { app: true });
  const asked = [];
  const serve = async (options) => {
    const server = createApp({ service: env.service, settings: env.settings, store: env.store, publicDir, welcome: env.welcome, phone: env.phone, ...options });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => new Promise((done) => (server.closeAllConnections(), server.close(done))));
    return { server, call: caller(`http://127.0.0.1:${server.address().port}`) };
  };
  const updates = new Updates({ say: (line) => asked.push(line) });
  const { server, call } = await serve({ version: '1.2.3', updates });
  assert.deepEqual((await call('GET', '/api/app')).data, { version: '1.2.3', updates: true });
  // The same number sits beside flare0's name on every screen, for whoever is signed in.
  assert.equal((await call('GET', '/api/session')).data.version, '1.2.3');
  assert.deepEqual((await call('POST', '/api/app/update')).data, { asked: true });
  assert.deepEqual(asked, ['flare0: check for updates']);

  // A phone is not offered it: the window that would ask is on the Mac.
  const door = await server.door({ password: () => 'open sesame', redeem: () => false });
  t.after(() => door.close());
  const viaDoor = caller(`http://127.0.0.1:${door.port}`);
  const entered = await viaDoor('POST', '/api/login', { password: 'open sesame' });
  const cookie = { Cookie: entered.headers.get('set-cookie').split(';')[0] };
  assert.equal((await viaDoor('GET', '/api/app', undefined, cookie)).status, 404);
  assert.equal((await viaDoor('POST', '/api/app/update', undefined, cookie)).status, 404);
  // Every answer to a signed-in phone says which flare0 gave it, which is how a page left open
  // across an update learns it is behind. Someone not signed in is not told.
  assert.equal((await viaDoor('GET', '/api/projects', undefined, cookie)).headers.get('x-flare0-version'), '1.2.3');
  assert.equal((await viaDoor('GET', '/api/session')).headers.get('x-flare0-version'), null);
  // Nor, on a temporary address, the install that needs no window: flare0 would open again
  // at an address the phone does not know.
  assert.equal((await viaDoor('POST', '/api/app/install', undefined, cookie)).status, 404);
  assert.equal((await viaDoor('POST', '/api/app/look', undefined, cookie)).status, 404);
  assert.deepEqual(asked, ['flare0: check for updates']);

  // On the permanent address the phone may have the update installed, and follows what becomes of it.
  env.store.setSetting('phone_hostname', 'flare0.mine.example');
  env.store.setSetting('phone_tunnel', 'tunnel-1');
  const quiet = { state: 'idle', version: null, error: null, newer: null, known: false, checking: false };
  assert.deepEqual((await viaDoor('GET', '/api/app', undefined, cookie)).data, { version: '1.2.3', update: quiet });
  // Opening Settings asks the Mac whether there is a newer flare0, to show both numbers.
  assert.deepEqual((await viaDoor('POST', '/api/app/look', undefined, cookie)).data, { version: '1.2.3', update: { ...quiet, checking: true } });
  assert.equal(asked.at(-1), 'flare0: look for an update');
  updates.heard('update available 1.3.0');
  assert.deepEqual((await viaDoor('GET', '/api/app', undefined, cookie)).data.update, { ...quiet, newer: '1.3.0', known: true });
  assert.equal((await call('POST', '/api/app/look')).status, 404);
  assert.equal((await viaDoor('POST', '/api/app/look')).status, 401);
  assert.equal((await viaDoor('POST', '/api/app/update', undefined, cookie)).status, 404);
  assert.equal((await viaDoor('POST', '/api/app/install', undefined, cookie)).data.update.state, 'looking');
  assert.equal(asked.at(-1), 'flare0: install the update');
  updates.heard('update found 1.3.0');
  assert.deepEqual((await viaDoor('GET', '/api/app', undefined, cookie)).data.update, { ...quiet, state: 'downloading', version: '1.3.0', newer: '1.3.0', known: true });
  updates.heard('update installing 1.3.0');
  assert.equal((await viaDoor('GET', '/api/app', undefined, cookie)).data.update.state, 'installing');
  // The Mac's own window keeps its button and is not given this one.
  assert.equal((await call('POST', '/api/app/install')).status, 404);
  // Not without signing in.
  assert.equal((await viaDoor('POST', '/api/app/install')).status, 401);

  // Not while Claude is at work, which closing flare0 would cut short.
  const project = env.service.create({ name: 'Recipe box', dev: false });
  const refused = await viaDoor('POST', '/api/app/install', undefined, cookie);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /still working on Recipe box/);
  await env.service.idle();
  assert.equal((await viaDoor('POST', '/api/app/install', undefined, cookie)).status, 200);
  assert.ok(project.id);

  // A copy built on this Mac cannot update itself, and says so.
  const built = await serve({ version: '1.2.3' });
  assert.deepEqual((await built.call('GET', '/api/app')).data, { version: '1.2.3', updates: false });
  assert.equal((await built.call('POST', '/api/app/update')).status, 404);
});

test('when Claude cannot hand the browser back, the code its page shows finishes the sign-in', async (t) => {
  const { env, call } = await serveApp(t, { fresh: true });
  const status = async () => (await call('GET', '/api/welcome')).data;
  await call('POST', '/api/welcome/install');
  await until(async () => (await status()).claude.installed, 'Claude Code installed');
  // The browser never comes back by itself here.
  env.state.signInMs = 60_000;

  assert.equal((await call('PUT', '/api/welcome/code', { code: 'demo-code#demo' })).status, 400);
  await call('POST', '/api/welcome/signin/claude');
  for (const code of ['', 'two words', 'x'.repeat(2001)]) assert.equal((await call('PUT', '/api/welcome/code', { code })).status, 400);
  assert.equal((await status()).claude.job.state, 'running');

  // A code from another try is refused, and says to start again.
  await call('PUT', '/api/welcome/code', { code: 'stale#code' });
  await until(async () => (await status()).claude.job?.state === 'failed', 'the stale code to be refused');
  assert.match((await status()).claude.job.error, /did not accept that code/);

  await call('POST', '/api/welcome/signin/claude');
  await call('PUT', '/api/welcome/code', { code: ' demo-code#demo ' });
  await until(async () => (await status()).claude.ready, 'Claude signed in');
  assert.equal((await status()).claude.job, null);
  assert.equal(env.state.launches.filter((entry) => entry.cmd === 'claude').at(-1).typed, 'demo-code#demo\n');
});

test('a flare0 set up before the terms of use came with it, or before they changed, asks once, and serves them', async (t) => {
  const { env, call, base } = await serveApp(t, { fresh: true });
  env.store.setSetting('welcome_done', '1');
  let now = (await call('GET', '/api/welcome')).data;
  assert.deepEqual([now.needed, now.terms, now.returning, now.termsChanged], [true, false, true, false]);
  assert.equal((await call('GET', '/api/session')).data.welcome, true);
  assert.equal((await call('POST', '/api/projects', { name: 'Not Yet' })).status, 409);

  const terms = await fetch(`${base}/terms.md`);
  assert.equal(terms.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.match(await terms.text(), /^# flare0 Terms of Use[\s\S]*Fees and charges[\s\S]*indemnify/);

  now = (await call('POST', '/api/welcome/terms')).data;
  assert.deepEqual([now.needed, now.terms], [false, true]);
  const agreed = env.store.getSetting('terms_accepted');
  await call('POST', '/api/welcome/terms');
  assert.equal(env.store.getSetting('terms_accepted'), agreed);
  assert.equal((await call('POST', '/api/projects', { name: 'Now' })).status, 201);
  await env.service.idle();

  // Agreement to an earlier revision of the terms does not stand for the current one.
  env.store.setSetting('terms_accepted', '2026-12-24 2026-12-24T21:00:00.000Z');
  now = (await call('GET', '/api/welcome')).data;
  assert.deepEqual([now.needed, now.terms, now.termsChanged], [true, false, true]);
  now = (await call('POST', '/api/welcome/terms')).data;
  assert.deepEqual([now.needed, now.terms, now.termsChanged], [false, true, false]);
});

test('phone access opens a way in that always asks for the password, and a tunnel that leads only there', async (t) => {
  const { env, call } = await serveApp(t);
  assert.equal((await call('GET', '/api/phone')).data.state, 'off');
  assert.equal((await call('POST', '/api/phone/join')).status, 409);

  const on = (await call('PUT', '/api/phone', { on: true })).data;
  assert.match(on.password, /^([a-z2-9]{4}-){3}[a-z2-9]{4}$/);
  await until(async () => (await call('GET', '/api/phone')).data.state === 'on', 'phone access to come on');
  const status = (await call('GET', '/api/phone')).data;
  assert.equal(status.url, 'https://demo-phone.trycloudflare.com');
  assert.equal(env.store.getSetting('phone_on'), '1');

  // The tunnel points at the second way in, not at the one the Mac's own window uses.
  const tunnel = env.state.launches.find((entry) => entry.cmd === 'cloudflared');
  const door = tunnel.args.at(-1);
  assert.deepEqual(tunnel.args.slice(0, 3), ['tunnel', '--no-autoupdate', '--url']);
  assert.match(door, /^http:\/\/127\.0\.0\.1:\d+$/);
  // The Mac is kept awake only while on power, and only while this flare0 lives.
  assert.deepEqual(env.state.launches.find((entry) => entry.cmd === 'caffeinate').args, ['-s', '-w', String(process.pid)]);
  assert.equal(env.previews.share, true);

  // Through that door, as the tunnel would bring a phone: nothing without signing in.
  const phone = caller(door);
  const host = { Host: 'demo-phone.trycloudflare.com' };
  assert.deepEqual((await phone('GET', '/api/session', undefined, host)).data, { authRequired: true, authenticated: false, username: false });
  assert.equal((await phone('GET', '/api/projects', undefined, host)).status, 401);
  assert.equal((await phone('POST', '/api/login', { password: 'wrong-guess' }, host)).status, 401);
  const signedIn = await phone('POST', '/api/login', { password: status.password }, host);
  assert.equal(signedIn.status, 200);
  const cookie = { ...host, Cookie: signedIn.headers.get('set-cookie').split(';')[0] };
  assert.equal((await phone('GET', '/api/projects', undefined, cookie)).status, 200);
  // A signed-in phone is told there is no permanent address yet; nobody else is told anything.
  assert.equal((await phone('GET', '/api/session', undefined, cookie)).data.permanent, null);
  assert.equal('permanent' in (await call('GET', '/api/session')).data, false);
  // What belongs to the Mac itself is not offered to a phone, signed in or not.
  assert.equal((await phone('GET', '/api/phone', undefined, cookie)).status, 404);
  assert.equal((await phone('PUT', '/api/phone', { on: false }, cookie)).status, 404);
  assert.equal((await phone('GET', '/api/welcome', undefined, cookie)).status, 404);

  // The code on the Mac's screen carries a pass that lets one phone in, once.
  const { link } = (await call('POST', '/api/phone/join')).data;
  assert.match(link, /^https:\/\/demo-phone\.trycloudflare\.com\/#join=[0-9a-f]{32}$/);
  const join = link.split('#join=')[1];
  const scanned = await phone('POST', '/api/login', { join }, host);
  assert.equal(scanned.status, 200);
  assert.match(scanned.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const again = await phone('POST', '/api/login', { join }, host);
  assert.deepEqual([again.status, again.data.error], [401, 'That code has been used or has run out. Scan a new one.']);
  // A pass is no use at the Mac's own way in, which has no password to stand in for.
  assert.equal((await call('POST', '/api/login', { join: (await call('POST', '/api/phone/join')).data.link.split('#join=')[1] })).status, 401);

  // Changing the password signs every phone out.
  assert.equal((await call('PUT', '/api/phone/password', { password: 'short' })).status, 400);
  await call('PUT', '/api/phone/password', { password: 'a new long one' });
  assert.equal((await phone('GET', '/api/projects', undefined, cookie)).status, 401);
  assert.equal((await phone('POST', '/api/login', { password: 'a new long one' }, host)).status, 200);

  // Off: the tunnel, the door and the wakefulness all go.
  assert.equal((await call('PUT', '/api/phone', { on: false })).data.state, 'off');
  assert.equal(tunnel.stopped, true);
  assert.equal(env.state.launches.find((entry) => entry.cmd === 'caffeinate').stopped, true);
  assert.equal(env.previews.share, false);
  assert.equal(env.store.getSetting('phone_on'), '0');
  await assert.rejects(phone('GET', '/api/session', undefined, host));
});

test('phone access comes back on with flare0, tries again when its tunnel drops, and says when no address comes up', async (t) => {
  const { env, call } = await serveApp(t);
  env.phone.retryMs = 5;
  env.store.setSetting('phone_on', '1');
  await env.phone.resume();
  await until(() => env.phone.status().state === 'on', 'phone access to resume');

  // The tunnel ends by itself: a new one is opened to the same door, and the address returns.
  const tunnels = () => env.state.launches.filter((entry) => entry.cmd === 'cloudflared');
  const [first] = tunnels();
  first.end();
  await until(() => tunnels().length === 2 && env.phone.status().state === 'on', 'a new tunnel');
  assert.equal(tunnels()[1].args.at(-1), first.args.at(-1));

  // An address that never works for the whole internet is not shown as one.
  await call('PUT', '/api/phone', { on: false });
  env.state.fail.confirm = true;
  await call('PUT', '/api/phone', { on: true });
  await until(() => env.phone.status().state === 'failed', 'the failure to show');
  assert.match(env.phone.status().error, /never came up/);
  assert.equal(env.phone.status().url, null);
});

test('the Mac shows notifications once they are switched on, and only its own window switches them', async (t) => {
  const { env, call: mac } = await serveApp(t, { connect: true });
  env.welcome.acceptTerms();
  env.store.setSetting('welcome_done', '1');

  // Off to begin with: nothing is said to the app, and macOS has not been asked.
  assert.deepEqual((await mac('GET', '/api/mac-notices')).data, { available: true, on: false, allowed: 'ask' });
  assert.deepEqual((await mac('POST', '/api/mac-notices/test')).data, { sent: false });
  const made = env.service.create({ name: 'Quiet' });
  await env.service.idle();
  assert.deepEqual(env.said, []);

  // Switched on, the app is told to ask macOS, and each thing worth knowing goes to it as one line.
  assert.deepEqual((await mac('PUT', '/api/mac-notices', { on: true })).data, { available: true, on: true, allowed: 'ask' });
  assert.deepEqual(env.said, ['flare0: allow notifications']);
  env.state.noticesAllowed = 'yes';
  assert.equal((await mac('GET', '/api/mac-notices')).data.allowed, 'yes');
  assert.deepEqual((await mac('POST', '/api/mac-notices/test')).data, { sent: true });
  const shown = () => env.said.filter((line) => line.startsWith('flare0: notify ')).map((line) => JSON.parse(Buffer.from(line.slice('flare0: notify '.length), 'base64').toString('utf8')));
  assert.deepEqual(shown(), [{ kind: 'test', title: 'flare0', body: 'Notifications are working on this Mac.', url: '/#settings-notifications', tag: 'test' }]);
  env.service.prompt(made.id, 'Add a title');
  await env.service.idle();
  await until(() => shown().length === 2, 'the finished turn to be told');
  assert.deepEqual([shown()[1].kind, shown()[1].title, shown()[1].url, shown()[1].tag], ['done', 'Quiet', `/#project-${made.id}`, made.id]);
  assert.equal(env.said.every((line) => !line.includes('\n')), true);

  // Refused in System Settings, it says so, and offers the way there.
  env.state.noticesAllowed = 'no';
  assert.equal((await mac('GET', '/api/mac-notices')).data.allowed, 'no');
  assert.deepEqual((await mac('POST', '/api/mac-notices/settings')).data, { ok: true });
  assert.deepEqual(env.state.execs.at(-1).args, ['x-apple.systempreferences:com.apple.Notifications-Settings.extension']);

  // Switched off, nothing more is said. And a phone is never offered the switch.
  await mac('PUT', '/api/mac-notices', { on: false });
  const before = env.said.length;
  env.service.prompt(made.id, 'Add a footer');
  await env.service.idle();
  assert.equal(env.said.length, before);
  const door = await env.phone.door({ password: () => 'a-long-password' });
  t.after(() => door.close());
  const entered = await fetch(`http://127.0.0.1:${door.port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'a-long-password' }) });
  const asPhone = { cookie: entered.headers.get('set-cookie').split(';')[0] };
  assert.equal((await fetch(`http://127.0.0.1:${door.port}/api/projects`, { headers: asPhone })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${door.port}/api/mac-notices`, { headers: asPhone })).status, 404);
});

test('a lasting phone address is a name on the owner’s domain, made by cloudflared in three steps', async (t) => {
  const { env, call } = await serveApp(t);
  await call('PUT', '/api/phone', { on: true });
  await until(() => env.phone.status().state === 'on', 'phone access on');
  assert.equal((await call('PUT', '/api/phone/address', { hostname: 'not a name' })).status, 400);

  // Setting one up can be given up on while Cloudflare's page is open, and begun again.
  env.state.signInMs = 60_000;
  await call('PUT', '/api/phone/address', { hostname: 'flare0.mine.example' });
  await until(() => env.phone.status().setup?.url, 'the Cloudflare page to open');
  const given = (await call('DELETE', '/api/phone/address/setup')).data;
  assert.deepEqual([given.setup, given.lasting], [null, null]);
  assert.equal(env.state.launches.find((entry) => entry.cmd === 'cloudflared' && entry.args[1] === 'login').stopped, true);
  assert.equal(env.state.execs.filter((entry) => entry.cmd === 'cloudflared').length, 0);

  env.state.signInMs = 30;
  const started = (await call('PUT', '/api/phone/address', { hostname: 'Flare0.Mine.Example' })).data;
  assert.deepEqual([started.setup.state, started.setup.step], ['running', 'allow']);
  await until(() => env.phone.status().setup?.url, 'the Cloudflare page to open');
  assert.match(env.phone.status().setup.url, /^https:\/\/dash\.cloudflare\.com\/argotunnel/);
  assert.equal((await call('PUT', '/api/phone/address', { hostname: 'other.mine.example' })).status, 409);
  assert.equal(env.fronts.length, 0);
  await until(() => env.phone.status().lasting, 'the address to be made');
  // Agreeing happened in the browser, so flare0 asks for its own window back, once.
  assert.equal(env.fronts.length, 1);
  await until(() => env.phone.status().state === 'on', 'phone access on its lasting address');
  // A phone that signs in is now told that address, to know when it is on it.
  const target = env.state.launches.filter((entry) => entry.cmd === 'cloudflared' && entry.args.includes('run')).at(-1).args.at(-2);
  const viaDoor = caller(target);
  const entered = await viaDoor('POST', '/api/login', { password: env.phone.status().password }, { Host: 'flare0.mine.example' });
  const asPhone = { Host: 'flare0.mine.example', Cookie: entered.headers.get('set-cookie').split(';')[0] };
  assert.equal((await viaDoor('GET', '/api/session', undefined, asPhone)).data.permanent, 'flare0.mine.example');
  assert.equal('permanent' in (await viaDoor('GET', '/api/session', undefined, { Host: 'flare0.mine.example' })).data, false);

  // Every step is done under a permission flare0 keeps in a folder of its own, asked for with
  // that folder as cloudflared's home, so one this computer already has is never used.
  const cert = join(env.dataDir, 'cloudflared', '.cloudflared', 'cert.pem');
  const own = ['tunnel', '--origincert', cert];
  assert.equal(env.state.launches.find((entry) => entry.cmd === 'cloudflared' && entry.args[1] === 'login').env.HOME, join(env.dataDir, 'cloudflared'));
  // That folder is made before cloudflared is started, which gives up at once without it.
  assert.equal(statSync(join(env.dataDir, 'cloudflared')).mode & 0o777, 0o700);
  const made = env.state.execs.filter((entry) => entry.cmd === 'cloudflared').map((entry) => entry.args);
  const name = made[0].at(-1);
  assert.match(name, /^flare0-[0-9a-f]{8}$/);
  assert.deepEqual(made, [[...own, 'create', name], [...own, 'route', 'dns', name, 'flare0.mine.example']]);
  assert.deepEqual([env.phone.status().lasting, env.phone.status().url, env.phone.status().setup], ['flare0.mine.example', 'https://flare0.mine.example', null]);
  // For its first minutes it is marked new, so the owner is told a phone may not find it yet.
  assert.equal(env.phone.status().fresh, true);
  env.store.setSetting('phone_hostname_at', String(Date.now() - 16 * 60_000));
  assert.equal(env.phone.status().fresh, false);
  // The tunnel now running is the named one, still leading to the password door.
  const running = env.state.launches.filter((entry) => entry.cmd === 'cloudflared' && entry.args.includes('run')).at(-1);
  assert.deepEqual([running.args.slice(0, 6), running.args.at(-1), running.stopped], [[...own, '--no-autoupdate', 'run', '--url'], name, false]);
  assert.equal(existsSync(cert), true);
  assert.equal(existsSync(join(env.dataDir, '.cloudflared', 'cert.pem')), false);

  // Given permission for another domain, cloudflared makes the name there instead, with that
  // domain on its end, and calls it done. That is refused and undone, and the permission is
  // dropped so that the next try asks for it again.
  env.state.routedAs = 'phone.mine.example.other.example';
  await call('PUT', '/api/phone/address', { hostname: 'phone.mine.example' });
  await until(() => env.phone.status().setup?.state === 'failed', 'the wrong domain to be noticed');
  assert.match(env.phone.status().setup.error, /permission for another domain than mine\.example.*phone\.mine\.example\.other\.example was made on the other domain/);
  assert.equal(env.phone.status().lasting, 'flare0.mine.example');
  assert.deepEqual(env.state.execs.filter((entry) => entry.cmd === 'cloudflared').at(-1).args, [...own, 'delete', '-f', env.state.execs.filter((entry) => entry.cmd === 'cloudflared').at(-1).args.at(-1)]);
  assert.equal(existsSync(cert), false);

  // When the Cloudflare account knows which domain the name is on, a permission for another one
  // is caught before anything is made: nothing is left behind on the wrong domain.
  env.state.routedAs = null;
  env.state.zones = ['mine.example', 'other.example'];
  await env.settings.saveCloudflare({ token: 'cf-secret' });
  env.state.allowedZone = 'zone-other.example';
  const before = env.state.execs.filter((entry) => entry.cmd === 'cloudflared').length;
  await call('PUT', '/api/phone/address', { hostname: 'phone.mine.example' });
  await until(() => env.phone.status().setup?.state === 'failed', 'the wrong choice to be noticed');
  assert.match(env.phone.status().setup.error, /Another domain than mine\.example was chosen on Cloudflare’s page|Another domain than mine\.example was chosen/);
  assert.deepEqual([env.state.execs.filter((entry) => entry.cmd === 'cloudflared').length, existsSync(cert)], [before, false]);
  // Chosen right the next time, the name is made, and the tunnel before it is removed.
  env.state.allowedZone = 'zone-mine.example';
  await call('PUT', '/api/phone/address', { hostname: 'phone.mine.example' });
  await until(() => env.phone.status().lasting === 'phone.mine.example', 'the new address to be made');
  assert.deepEqual(env.state.execs.filter((entry) => entry.cmd === 'cloudflared').at(-1).args, [...own, 'delete', '-f', name]);
  const renamed = env.store.getSetting('phone_tunnel');

  // Going back to an address that changes removes the tunnel.
  const back = (await call('DELETE', '/api/phone/address')).data;
  assert.equal(back.lasting, null);
  assert.equal(back.fresh, false);
  assert.deepEqual(env.state.execs.filter((entry) => entry.cmd === 'cloudflared').at(-1).args, [...own, 'delete', '-f', renamed]);
  await until(() => env.phone.status().url === 'https://demo-phone.trycloudflare.com', 'the changing address to return');
});

test('outside the Mac app there is no welcome and no phone access', async (t) => {
  const env = await makeEnv(t);
  assert.deepEqual([env.welcome, env.phone], [null, null]);
  const server = createApp({ service: env.service, settings: env.settings, publicDir });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const call = caller(`http://127.0.0.1:${server.address().port}`);
  assert.equal((await call('GET', '/api/welcome')).status, 404);
  assert.equal((await call('GET', '/api/phone')).status, 404);
  assert.equal((await call('POST', '/api/projects', { name: 'Straight In' })).status, 201);
  await env.service.idle();
});

test('look around starts a pretend flare0 that knows the way back, and stops with the real one', async (t) => {
  const look = new LookAround({ script: join(here, '..', 'bin', 'flare0.js'), back: () => 'http://127.0.0.1:8789/' });
  t.after(() => look.stop());
  const { url } = await look.start();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.deepEqual(await look.start(), { url });
  const session = await (await fetch(`${url}api/session`)).json();
  // It says which flare0 it is, as the real one does, for the small number beside the name.
  const { version: said, ...rest } = session;
  assert.match(said, /^\d+\.\d+\.\d+/);
  assert.deepEqual(rest, { authRequired: false, authenticated: true, username: false, lookAround: 'http://127.0.0.1:8789/' });
  // It is the demo: accounts are already connected, and a project can be made at once.
  const settings = await (await fetch(`${url}api/settings`)).json();
  assert.deepEqual([settings.cloudflare.configured, settings.github.configured], [true, true]);

  look.stop();
  await until(async () => !(await fetch(url).then(() => true, () => false)), 'the pretend flare0 to stop');
});

test('the ways of working are listed for the message box, and one is started over the web', async (t) => {
  const { env, call } = await serveApp(t, { connect: true });
  // No skills in this flare0, so the review is what there is.
  assert.deepEqual((await call('GET', '/api/ways')).data.map((way) => way.id), ['review']);
  const project = env.service.create({ name: 'Guided' });
  await env.service.idle();
  const started = await call('POST', `/api/projects/${project.id}/ways`, { way: 'review' });
  assert.equal(started.status, 202);
  assert.equal(started.data.prompt, 'Review the architecture');
  await env.service.idle();
  assert.equal((await call('POST', `/api/projects/${project.id}/ways`, { way: 'wayfinder', about: 'A big move' })).status, 404);
});
