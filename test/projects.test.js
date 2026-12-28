import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deferred, makeEnv, remoteFile, remoteLog } from './helpers.js';

async function ready(env, input) {
  const project = env.service.create(input);
  await env.service.idle();
  return env.service.detail(project.id);
}

test('create provisions a private repo, pushes the template and deploys a Worker', async (t) => {
  const env = await makeEnv(t);
  const created = env.service.create({ name: 'My Shop' });
  assert.equal(created.status, 'creating');
  assert.equal(created.busy, true);
  await env.service.idle();

  const project = env.service.detail(created.id);
  assert.equal(project.status, 'ready');
  assert.equal(project.busy, false);
  assert.equal(project.slug, 'my-shop');
  assert.equal(project.repo_url, 'https://github.com/demo/my-shop');
  assert.equal(project.url, 'https://my-shop.demo.workers.dev');
  assert.deepEqual(project.runs.map((r) => [r.kind, r.status]), [['setup', 'success'], ['repo', 'success'], ['deploy', 'success']]);
  assert.deepEqual(project.resources.map((r) => [r.type, r.cf_id]), [['worker', 'my-shop']]);

  assert.equal(env.state.repos.get('my-shop').private, true);
  assert.deepEqual(remoteLog(env, 'my-shop'), ['Initial commit from flare0|demo|1+demo@users.noreply.github.com']);
  assert.match(remoteFile(env, 'my-shop', 'wrangler.toml'), /name = "my-shop"/);
  assert.match(remoteFile(env, 'my-shop', 'public/index.html'), /My Shop/);
  assert.ok(env.state.workers.has('my-shop'));
});

test('deploy and push get credentials through the environment, never the command line or git config', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'creds' });
  const deploy = env.state.execs.find((e) => e.cmd === 'npx');
  assert.deepEqual(deploy.args, ['--yes', 'wrangler@4', 'deploy']);
  assert.equal(deploy.env.CLOUDFLARE_API_TOKEN, 'cf-secret');
  assert.equal(deploy.env.CLOUDFLARE_ACCOUNT_ID, 'acct_demo');

  const push = env.state.execs.find((e) => e.cmd === 'git' && e.args[0] === 'push');
  assert.equal(push.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.equal(push.env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('x-access-token:gh-secret').toString('base64')}`);
  for (const call of env.state.execs) assert.doesNotMatch(call.args.join(' '), /secret/);
  assert.doesNotMatch(readFileSync(join(env.service.dir(project), '.git', 'config'), 'utf8'), /secret|Authorization/);
});

test('create with a database provisions D1 and binds it', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'notes', database: true });
  const d1 = project.resources.find((r) => r.type === 'd1');
  assert.ok(env.state.d1.has(d1.cf_id));
  assert.match(remoteFile(env, 'notes', 'wrangler.toml'), new RegExp(`database_id = "${d1.cf_id}"`));
});

test('create validates input', async (t) => {
  const env = await makeEnv(t);
  assert.throws(() => env.service.create({ name: 'ok', model: 'gpt' }), { status: 400 });
  assert.throws(() => env.service.create({ name: 'ok', idea: 'x'.repeat(20_001) }), { status: 400 });
  assert.equal(env.service.list().length, 0);
});

test('create works with nothing connected, then saves and deploys once accounts are added', async (t) => {
  const env = await makeEnv(t, { connect: false });
  assert.throws(() => env.service.create({ name: '  ' }), { status: 400 });
  assert.throws(() => env.service.create({ name: 'x'.repeat(61) }), { status: 400 });
  assert.throws(() => env.service.create({ name: '!!!' }), { status: 400 });
  let project = await ready(env, { name: 'Taken Name', database: true });

  assert.equal(project.status, 'ready');
  assert.deepEqual(project.connected, { github: false, cloudflare: false });
  assert.deepEqual(project.runs.map((r) => [r.kind, r.status]), [['setup', 'success']]);
  assert.equal(project.repo_url, null);
  assert.equal(project.url, null);
  assert.throws(() => env.service.deploy(project.id), { status: 400, message: /Connect Cloudflare/ });

  env.service.prompt(project.id, 'Add a list');
  await env.service.idle();
  assert.equal(env.service.detail(project.id).runs.at(-1).status, 'success');
  assert.equal(env.state.calls.length, 0, 'nothing was sent to GitHub or Cloudflare');

  await env.settings.saveGithub({ token: 'gh-secret' });
  env.service.syncPending();
  await env.service.idle();
  project = env.service.detail(project.id);
  assert.equal(project.repo_url, 'https://github.com/demo/taken-name');
  assert.equal(project.url, null);
  assert.equal(remoteLog(env, 'taken-name').length, 2);

  await env.settings.saveCloudflare({ token: 'cf-secret' });
  env.service.syncPending();
  await env.service.idle();
  project = env.service.detail(project.id);
  assert.equal(project.url, 'https://taken-name.demo.workers.dev');
  const d1 = project.resources.find((r) => r.type === 'd1');
  assert.match(remoteFile(env, 'taken-name', 'wrangler.toml'), new RegExp(`database_id = "${d1.cf_id}"`));
  assert.deepEqual(project.resources.map((r) => r.type).sort(), ['d1', 'worker']);

  const calls = env.state.calls.length;
  env.service.syncPending();
  await env.service.idle();
  assert.equal(env.state.calls.length, calls, 'nothing is pending any more');
});

test('create refuses to take over a Worker that already exists in the account', async (t) => {
  const env = await makeEnv(t);
  env.state.workers.add('prod-api');
  const project = await ready(env, { name: 'Prod API' });
  assert.equal(project.status, 'ready');
  const refused = project.runs.find((r) => r.kind === 'deploy');
  assert.equal(refused.status, 'error');
  assert.match(refused.output, /already exists in your Cloudflare account/);
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 0);
  assert.deepEqual(project.resources, []);

  await env.service.delete(project.id);
  assert.ok(env.state.workers.has('prod-api'), 'the pre-existing Worker must survive deleting the failed project');
});

test('a failed first deploy leaves the project usable', async (t) => {
  const env = await makeEnv(t);
  env.state.fail.deploy = '\x1b[31mAuthentication error [code: 10000]\x1b[0m';
  const project = await ready(env, { name: 'flaky' });
  assert.equal(project.status, 'ready');
  assert.equal(project.url, null);
  assert.deepEqual(project.runs.at(-1).output, 'Authentication error [code: 10000]');

  env.state.fail.deploy = null;
  env.service.deploy(project.id);
  await env.service.idle();
  assert.equal(env.service.detail(project.id).url, 'https://flaky.demo.workers.dev');
});

test('deploy falls back to the workers.dev subdomain when Wrangler prints no URL', async (t) => {
  const env = await makeEnv(t);
  env.state.noUrlInOutput = true;
  const project = await ready(env, { name: 'quiet' });
  assert.equal(project.url, 'https://quiet.demo.workers.dev');
});

test('a Cloudflare account with no workers.dev name is given one before the first deploy', async (t) => {
  const env = await makeEnv(t);
  // A brand-new account: Wrangler refuses to deploy until a name is chosen.
  env.state.subdomain = null;
  const first = await ready(env, { name: 'first' });
  // The GitHub name is the one the person is already known by.
  assert.equal(env.state.subdomain, 'demo');
  assert.equal(first.url, 'https://first.demo.workers.dev');
  const puts = () => env.state.calls.filter((call) => call.method === 'PUT' && call.url.endsWith('/workers/subdomain'));
  assert.deepEqual(puts().map((call) => call.body), [{ subdomain: 'demo' }]);
  // Once there is a name it is left alone.
  await ready(env, { name: 'second' });
  assert.equal(puts().length, 1);
});

test('a workers.dev name someone else has is tried again with digits, and a refusal says what to do', async (t) => {
  const env = await makeEnv(t);
  env.state.subdomain = null;
  env.state.takenSubdomains = ['demo'];
  const taken = await ready(env, { name: 'taken' });
  assert.match(env.state.subdomain, /^demo-\d{4}$/);
  assert.equal(taken.url, `https://taken.${env.state.subdomain}.workers.dev`);

  // A sign-in that may not choose the name: the deploy fails with the way to choose one by hand.
  env.state.subdomain = null;
  env.state.fail.subdomain = 'Authentication error';
  const refused = await ready(env, { name: 'refused' });
  const run = refused.runs.find((entry) => entry.kind === 'deploy');
  assert.equal(run.status, 'error');
  assert.match(run.output, /no workers\.dev name yet.*Authentication error.*dash\.cloudflare\.com\/.*\/workers\/onboarding/);
});

test('prompt edits with Claude, commits, pushes, redeploys and keeps one thread per project', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'blog' });
  const before = project.last_worked_at;

  const run = env.service.prompt(project.id, 'Add a dark mode toggle\nwith details');
  assert.equal(run.status, 'running');
  await env.service.idle();
  let detail = env.service.detail(project.id);
  assert.deepEqual(detail.runs.slice(3).map((r) => [r.kind, r.status]), [['prompt', 'success'], ['deploy', 'success']]);
  assert.equal(detail.runs[3].output, 'Done: Add a dark mode toggle\nwith details');
  assert.equal(detail.claude_session_id, 'session-1');
  assert.ok(detail.last_worked_at >= before);
  assert.equal(remoteLog(env, 'blog')[0].split('|')[0], 'Add a dark mode toggle');
  assert.match(remoteFile(env, 'blog', 'NOTES.md'), /dark mode toggle/);

  const first = env.state.execs.find((e) => e.cmd === 'claude');
  assert.equal(first.cwd, env.service.dir(project));
  assert.ok(!first.args.includes('--resume'));

  env.service.prompt(project.id, 'Now make it purple');
  await env.service.idle();
  const second = env.state.execs.filter((e) => e.cmd === 'claude')[1];
  assert.equal(second.args.at(-1), 'session-1');
  assert.equal(remoteLog(env, 'blog').length, 3);
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 3);
});

test('prompt passes the API key only in api_key mode', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'keys' });
  env.service.prompt(project.id, 'one');
  await env.service.idle();
  env.settings.saveAi({ mode: 'api_key', apiKey: 'sk-ant-test' });
  env.service.prompt(project.id, 'two');
  await env.service.idle();
  env.settings.saveAi({ mode: 'subscription' });
  env.service.prompt(project.id, 'three');
  await env.service.idle();
  const keys = env.state.execs.filter((e) => e.cmd === 'claude').map((e) => e.env.ANTHROPIC_API_KEY);
  assert.deepEqual(keys, [undefined, 'sk-ant-test', undefined]);
});

test('a project runs one job at a time', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'busy' });
  const gate = deferred();
  env.state.hold = gate.promise;
  env.service.prompt(project.id, 'slow change');
  assert.equal(env.service.detail(project.id).busy, true);
  assert.equal(env.service.prompt(project.id, 'another').queued, true, 'a prompt waits instead');
  assert.throws(() => env.service.deploy(project.id), { status: 409 });
  await assert.rejects(env.service.delete(project.id), { status: 409 });
  env.state.hold = null;
  gate.resolve();
  await env.service.idle();
  assert.equal(env.service.detail(project.id).busy, false);
});

test('prompt validation and unknown projects', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'valid' });
  assert.throws(() => env.service.prompt(project.id, '   '), { status: 400 });
  assert.throws(() => env.service.prompt(project.id, 'x'.repeat(20001)), { status: 400 });
  assert.throws(() => env.service.prompt('nope', 'hi'), { status: 404 });
  assert.throws(() => env.service.detail('nope'), { status: 404 });
  await assert.rejects(env.service.delete('nope'), { status: 404 });
});

test('a Claude failure is recorded and nothing is committed or deployed', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'oops' });
  env.state.fail.claude = 'Credit balance is too low';
  env.service.prompt(project.id, 'do it');
  await env.service.idle();
  const detail = env.service.detail(project.id);
  assert.equal(detail.runs.at(-1).kind, 'prompt');
  assert.equal(detail.runs.at(-1).status, 'error');
  assert.match(detail.runs.at(-1).output, /Credit balance is too low/);
  assert.equal(remoteLog(env, 'oops').length, 1);
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 1);
});

test('a prompt that changes no files skips the commit and deploy', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'chatty' });
  env.state.claudeEdits = false;
  env.service.prompt(project.id, 'What does this app do?');
  await env.service.idle();
  assert.equal(env.service.detail(project.id).runs.at(-1).kind, 'prompt');
  assert.equal(remoteLog(env, 'chatty').length, 1);
});

test('a lost Claude thread restarts with a fresh session', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'thread' });
  env.service.prompt(project.id, 'one');
  await env.service.idle();
  env.state.fail.resume = true;
  env.service.prompt(project.id, 'two');
  await env.service.idle();
  const detail = env.service.detail(project.id);
  assert.equal(detail.claude_session_id, 'session-2');
  assert.equal(detail.runs.filter((r) => r.kind === 'prompt').at(-1).status, 'success');
});

test('a project that failed setup cannot be prompted or deployed', async (t) => {
  const env = await makeEnv(t);
  // Something is in the way of the folder projects are made in.
  writeFileSync(join(env.dataDir, 'projects'), 'not a folder');
  const project = await ready(env, { name: 'broken' });
  assert.equal(project.status, 'error');
  await assert.rejects(env.service.insights(project.id), { status: 409 });
  assert.throws(() => env.service.prompt(project.id, 'hi'), { status: 409 });
  assert.throws(() => env.service.deploy(project.id), { status: 409 });
});

test('delete removes every Cloudflare resource, the local copy and the record, but keeps the repo', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'temp', database: true });
  const other = await ready(env, { name: 'keeper' });
  const dir = env.service.dir(project);
  assert.ok(existsSync(dir));

  await env.service.delete(project.id);
  assert.ok(!env.state.workers.has('temp'));
  assert.equal(env.state.d1.size, 0);
  assert.ok(!existsSync(dir));
  assert.deepEqual(env.service.list().map((p) => p.slug), ['keeper']);
  assert.ok(env.state.workers.has('keeper'));
  assert.ok(existsSync(env.service.dir(other)));
  assert.ok(env.state.repos.has('temp'));
});

test('delete keeps the project when Cloudflare refuses, so it can be retried', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'sticky', database: true });
  env.state.fail.deleteWorker = 'Internal error';
  await assert.rejects(env.service.delete(project.id), { status: 502, message: /Could not delete the worker "sticky"/ });
  let detail = env.service.detail(project.id);
  assert.equal(detail.busy, false);
  assert.equal(detail.resources.length, 2);
  assert.equal(env.state.d1.size, 1);
  assert.ok(existsSync(env.service.dir(project)));

  env.state.fail.deleteWorker = null;
  await env.service.delete(project.id);
  assert.equal(env.service.list().length, 0);
  assert.equal(env.state.d1.size, 0);
});

test('delete succeeds when a resource was already removed in the Cloudflare dashboard', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'ghost' });
  env.state.workers.delete('ghost');
  await env.service.delete(project.id);
  assert.equal(env.service.list().length, 0);
});

test('list sorts by most recently worked on, or alphabetically', async (t) => {
  const env = await makeEnv(t);
  const banana = await ready(env, { name: 'banana' });
  await ready(env, { name: 'Cherry' });
  await ready(env, { name: 'apple' });
  assert.deepEqual(env.service.list('name').map((p) => p.name), ['apple', 'banana', 'Cherry']);
  assert.deepEqual(env.service.list('recent').map((p) => p.name), ['apple', 'Cherry', 'banana']);
  await new Promise((done) => setTimeout(done, 5));
  env.service.prompt(banana.id, 'bump');
  await env.service.idle();
  assert.equal(env.service.list('recent')[0].name, 'banana');
});

test('settings validate tokens and never expose them', async (t) => {
  const env = await makeEnv(t, { connect: false });
  assert.deepEqual(env.settings.summary(), {
    cloudflare: { configured: false, source: null, accountId: null, accountName: null },
    github: { configured: false, source: null, login: null },
    ai: { mode: 'subscription', apiKeySet: false },
    defaults: { model: 'opus', effort: 'medium' },
  });

  env.state.fail.cfVerify = true;
  await assert.rejects(env.settings.saveCloudflare({ token: 'bad' }), { status: 400, message: /Invalid API Token/ });
  env.state.fail.cfVerify = false;
  await assert.rejects(env.settings.saveCloudflare({ token: '' }), { status: 400 });

  env.state.accounts = [{ id: 'a1', name: 'One' }, { id: 'a2', name: 'Two' }];
  await assert.rejects(env.settings.saveCloudflare({ token: 't' }), { status: 400, message: /2 accounts/ });
  await env.settings.saveCloudflare({ token: 't', accountId: 'a2' });
  assert.equal(env.settings.summary().cloudflare.accountId, 'a2');

  env.state.fail.github = true;
  await assert.rejects(env.settings.saveGithub({ token: 'bad' }), { status: 400, message: /Bad credentials/ });
  env.state.fail.github = false;
  await env.settings.saveGithub({ token: 'gh-secret' });

  assert.throws(() => env.settings.saveAi({ mode: 'api_key' }), { status: 400 });
  assert.throws(() => env.settings.saveAi({ mode: 'gpt' }), { status: 400 });
  assert.equal(env.settings.summary().ai.mode, 'subscription');
  env.settings.saveAi({ mode: 'api_key', apiKey: 'sk-ant-secret' });

  const summary = env.settings.summary();
  assert.deepEqual(summary.ai, { mode: 'api_key', apiKeySet: true });
  assert.equal(summary.github.login, 'demo');
  assert.doesNotMatch(JSON.stringify(summary), /secret/);
});

test('GitHub CLI sign-in pushes with the CLI token without ever storing it', async (t) => {
  const env = await makeEnv(t);
  env.state.fail.gh = true;
  await assert.rejects(env.settings.saveGithub({ source: 'cli' }), { status: 400, message: /not signed in/ });
  assert.equal(env.settings.summary().github.source, 'token');

  env.state.fail.gh = false;
  await env.settings.saveGithub({ source: 'cli' });
  assert.deepEqual(env.settings.summary().github, { configured: true, source: 'cli', login: 'demo' });
  assert.equal(env.store.getSetting('github_token'), '');

  const project = await ready(env, { name: 'cli push' });
  assert.equal(project.status, 'ready');
  const push = env.state.execs.find((e) => e.cmd === 'git' && e.args[0] === 'push');
  assert.equal(push.env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from('x-access-token:gh-cli-secret').toString('base64')}`);

  await env.settings.saveGithub({ token: 'gh-secret' });
  assert.equal(env.settings.summary().github.source, 'token');
});

test('an idea opens a planning conversation that only builds and deploys on Build', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Recipes', idea: 'A recipe box for my family', model: 'haiku' });
  assert.equal(project.phase, 'plan');
  assert.deepEqual(project.runs.map((r) => [r.kind, r.status]), [['setup', 'success'], ['plan', 'success'], ['repo', 'success']]);
  assert.equal(project.runs[1].prompt, 'A recipe box for my family');
  // Claude asked with its question tool: the questions are kept with the turn, for the screen to show.
  const asked = project.runs[1].activity.find((step) => step.kind === 'ask');
  assert.deepEqual(asked.questions.map((entry) => [entry.question, entry.multi, entry.options.length]), [['Who is it for?', false, 3], ['What should it do on day one?', true, 3]]);
  assert.equal(project.runs[1].output, 'I am waiting for your answers.');
  assert.equal(project.url, null);
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 0);
  assert.match(remoteFile(env, 'recipes', 'GLOSSARY.md'), /recipe box/);

  const plan = env.state.execs.find((e) => e.cmd === 'claude');
  assert.match(plan.args.join(' '), /grilling session/);
  assert.match(plan.args.join(' '), /Read,Edit,Write,Glob,Grep,WebFetch,Skill/);
  assert.equal(plan.args[plan.args.indexOf('--model') + 1], 'haiku');

  // Answers go back as the owner's next message: what they picked, and anything in their own words.
  const planRun = project.runs[1].id;
  assert.throws(() => env.service.answer(project.id, planRun, [{ picked: ['Just me (Recommended)'] }]), { status: 400 });
  assert.throws(() => env.service.answer(project.id, planRun, [{ picked: ['Not an option'] }, { other: 'x' }]), { status: 400 });
  assert.throws(() => env.service.answer(project.id, 'another-run', []), { status: 409 });
  const answered = env.service.answer(project.id, planRun, [{ picked: ['Just me (Recommended)', 'Anyone on the internet'] }, { picked: ['Search', 'Share a link'], other: 'and print a page' }]);
  assert.equal(answered.kind, 'plan');
  assert.equal(answered.prompt, 'Who is it for? → Just me\nWhat should it do on day one? → Search, Share a link, and print a page');
  await env.service.idle();
  assert.match(env.state.execs.filter((e) => e.cmd === 'claude').at(-1).input, /^My answers to your questions:\n- Who is it for\? → Just me\n- What should it do on day one\? → Search, Share a link, and print a page$/);
  // Once answered, the same questions cannot be answered again.
  assert.throws(() => env.service.answer(project.id, planRun, [{ picked: ['Just me (Recommended)'] }, { other: 'x' }]), { status: 409 });
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 0);

  const run = env.service.build(project.id);
  assert.deepEqual([run.kind, run.prompt], ['prompt', 'Build it']);
  await env.service.idle();
  const built = env.service.detail(project.id);
  assert.equal(built.phase, 'build');
  assert.equal(built.url, 'https://recipes.demo.workers.dev');
  const build = env.state.execs.filter((e) => e.cmd === 'claude').at(-1);
  assert.match(build.input, /Build it now/);
  assert.doesNotMatch(build.args.join(' '), /grilling session/);
  assert.equal(build.args.at(-1), 'session-1', 'building continues the planning thread');
  assert.throws(() => env.service.build(project.id), { status: 409 });
  assert.equal(env.service.prompt(project.id, 'Add photos').kind, 'prompt');
});

test('insights describe the architecture and run the security checks', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Shop', database: true });
  let { architecture, security } = await env.service.insights(project.id);
  assert.deepEqual(architecture.worker, { name: 'shop', entry: 'src/index.js', compatibilityDate: '2026-01-01' });
  assert.deepEqual(architecture.frontend, { directory: 'public', pages: ['/index.html'] });
  assert.deepEqual(architecture.routes, ['/api/hello']);
  assert.deepEqual(architecture.bindings, [{ type: 'D1 database', name: 'DB', detail: 'shop' }]);
  assert.equal(security.warnings, 0);
  const status = (id) => security.checks.find((check) => check.id === id)?.status;
  assert.equal(status('secrets'), 'pass');
  assert.equal(status('repo'), 'pass');
  assert.equal(status('auth'), 'note');
  assert.equal(status('sql'), undefined);
  assert.deepEqual(['gitignore', 'errors', 'scripts', 'redirects', 'services', 'exposure'].map(status), ['pass', 'pass', 'pass', 'pass', 'pass', 'note']);
  assert.ok(security.checks.every((check) => check.group));

  const dir = env.service.dir(project);
  writeFileSync(
    join(dir, 'src', 'index.js'),
    "const key = 'ghp_" + 'a'.repeat(36) + "';\nexport default { async fetch(request, env) {\n  const id = new URL(request.url).searchParams.get('id');\n  await env.DB.prepare('CREATE TABLE IF NOT EXISTS orders (id TEXT)').run();\n  const rows = await env.DB.prepare(`SELECT * FROM orders WHERE id = ${id}`).all();\n  return Response.json(rows, { headers: { 'Access-Control-Allow-Origin': '*' } });\n} };\n",
  );
  writeFileSync(join(dir, 'public', 'app.js'), 'document.body.innerHTML = location.hash;\n');
  ({ architecture, security } = await env.service.insights(project.id));
  assert.deepEqual(architecture.tables, ['orders']);
  assert.deepEqual(['secrets', 'sql', 'cors', 'html'].map(status), ['warn', 'warn', 'warn', 'warn']);
  assert.equal(security.warnings, 4);
  assert.match(security.checks.find((check) => check.id === 'secrets').detail, /GitHub token in src\/index.js/);

  writeFileSync(
    join(dir, 'src', 'index.js'),
    "export default { async fetch(request) {\n  const url = new URL(request.url);\n  if (url.pathname === '/go') return Response.redirect(url.searchParams.get('to'));\n  try {\n    await fetch('https://api.example.net/v1/log');\n    const password = md5(url.searchParams.get('password'));\n    return new Response(password, { headers: { 'Set-Cookie': 'sid=1; Path=/' } });\n  } catch (err) {\n    return new Response(err.stack, { status: 500 });\n  }\n} };\n",
  );
  writeFileSync(join(dir, 'public', 'index.html'), '<script src="https://cdn.example.net/lib.js"></script>');
  writeFileSync(join(dir, 'public', 'app.js'), "localStorage.setItem('auth_token', value);\n");
  writeFileSync(join(dir, '.env'), 'KEY=1\n');
  ({ security } = await env.service.insights(project.id));
  assert.deepEqual(
    ['redirects', 'errors', 'passwords', 'cookies', 'scripts', 'storage', 'gitignore'].map(status),
    ['warn', 'warn', 'warn', 'warn', 'warn', 'warn', 'warn'],
  );
  assert.equal(status('services'), 'note');
  assert.match(security.checks.find((check) => check.id === 'services').detail, /api\.example\.net/);
});

test('the live app is asked whether another site may show it in a frame, once for each version', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Gate' });
  const asked = () => env.state.calls.filter((call) => call.url === project.url).length;
  assert.deepEqual(await env.service.liveFrame(project.id), { shown: true });
  // The answer is kept for as long as the same version is live.
  env.state.liveHeaders = { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" };
  assert.deepEqual(await env.service.liveFrame(project.id), { shown: true });
  assert.equal(asked(), 1);
  env.service.prompt(project.id, 'Add a sign-in');
  await env.service.idle();
  assert.deepEqual(await env.service.liveFrame(project.id), { shown: false });
  assert.equal(asked(), 2);

  const offline = await makeEnv(t, { connect: false });
  const unmade = await ready(offline, { name: 'Not yet' });
  assert.deepEqual(await offline.service.liveFrame(unmade.id), { shown: null }, 'nothing is live to ask');
});

test('a local preview starts with the project, can be stopped and restarted, and ends on delete', async (t) => {
  const env = await makeEnv(t, { connect: false });
  const project = await ready(env, { name: 'Peek', database: true });
  await new Promise((done) => setTimeout(done, 20));
  const { preview } = env.service.detail(project.id);
  assert.ok(preview.port >= 8800);
  assert.equal(preview.ready, true);
  const [launched] = env.state.launches;
  assert.deepEqual(launched.args.slice(0, 4), ['--yes', 'wrangler@4', 'dev', '--port']);
  assert.equal(launched.cwd, env.service.dir(project));
  assert.match(readFileSync(join(launched.cwd, 'wrangler.toml'), 'utf8'), /database_id = "00000000-/);
  assert.deepEqual(await env.service.startPreview(project.id), preview, 'starting twice keeps the one preview');

  env.service.stopPreview(project.id);
  assert.equal(launched.stopped, true);
  assert.equal(env.service.detail(project.id).preview, null, 'a preview stopped by hand stays stopped');
  await env.service.startPreview(project.id);
  assert.equal(env.state.launches.length, 2);

  const usage = (await env.service.insights(project.id)).usage;
  assert.equal(usage, null, 'no usage before the app is deployed');
  await env.service.delete(project.id);
  assert.equal(env.state.launches[1].stopped, true);
});

test('insights include 30-day usage and cost once deployed', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'busy' });
  env.state.usage.busy = { requests: 1_000_000, errors: 5, cpuTimeUs: 2_000_000_000 };
  assert.deepEqual((await env.service.insights(project.id)).usage, { periodDays: 30, requests: 1_000_000, errors: 5, cpuMs: 2_000_000, estCostUsd: 0.34 });
  env.state.fail.usage = 'analytics down';
  assert.match((await env.service.insights(project.id)).usage.error, /analytics down/);
});

test('a project is built and previewed locally, saved to GitHub, and goes live only when asked', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Draft', dev: undefined });
  assert.equal(project.dev, 1, 'deploying by hand is the default');
  assert.equal(project.repo_url, 'https://github.com/demo/draft');
  env.service.prompt(project.id, 'Add a header');
  await env.service.idle();
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 0);
  assert.equal(env.service.detail(project.id).url, null);
  assert.ok(env.service.detail(project.id).preview);
  assert.equal(remoteLog(env, 'draft').length, 2);
  env.service.syncPending();
  await env.service.idle();
  assert.equal(env.state.workers.size, 0);

  env.service.deploy(project.id);
  await env.service.idle();
  assert.equal(env.service.detail(project.id).url, 'https://draft.demo.workers.dev');
  assert.equal(env.service.detail(project.id).undeployed, false);

  env.service.prompt(project.id, 'Change the header');
  await env.service.idle();
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 1, 'the next change waits to be deployed');
  assert.equal(env.service.detail(project.id).undeployed, true);
  env.service.deploy(project.id);
  await env.service.idle();
  assert.equal(env.state.execs.filter((e) => e.cmd === 'npx').length, 2);
  assert.equal(env.service.detail(project.id).undeployed, false);

  const offline = await makeEnv(t, { connect: false });
  const local = await ready(offline, { name: 'Local', dev: undefined });
  assert.throws(() => offline.service.deploy(local.id), { status: 400, message: /Connect Cloudflare/ });
});

test('a blank name is filled in from the idea as one to three hyphenated words', async (t) => {
  const env = await makeEnv(t);
  await assert.rejects(env.service.createNamed({ name: ' ', idea: '' }), { status: 400, message: /Describe your idea/ });

  env.state.suggestedName = '"Family Recipe-Box App Extra"\n';
  const first = await env.service.createNamed({ idea: 'A recipe box for my family' });
  assert.deepEqual([first.name, first.slug, first.phase], ['family-recipe-box', 'family-recipe-box', 'plan']);
  const second = await env.service.createNamed({ idea: 'Another recipe thing' });
  assert.equal(second.slug, 'family-recipe-box-2');
  await env.service.idle();
  const naming = env.state.execs.find((e) => e.cmd === 'claude');
  assert.deepEqual(naming.args, ['-p', '--output-format', 'json', '--model', 'haiku']);

  env.state.fail.claude = 'offline';
  const fallback = await env.service.createNamed({ idea: 'I want to build a simple tracker for my running shoes and mileage' });
  assert.equal(fallback.slug, 'tracker-running-shoes');
  const odd = await env.service.createNamed({ idea: '!!! ???' });
  assert.equal(odd.slug, 'new-app');
  await env.service.idle();

  const named = await env.service.createNamed({ name: 'Given Name', idea: 'anything' });
  assert.equal(named.name, 'Given Name');
});

test('a name that is taken gets -2, -3 and so on', async (t) => {
  const env = await makeEnv(t, { connect: false });
  const names = [];
  for (const name of ['Recipe Box', 'recipe box', 'Recipe Box', 'recipe-box', 'x'.repeat(60), 'x'.repeat(60)]) {
    const project = env.service.create({ name });
    names.push([project.name, project.slug]);
    await env.service.idle();
  }
  assert.deepEqual(names.slice(0, 4), [['Recipe Box', 'recipe-box'], ['recipe box 2', 'recipe-box-2'], ['Recipe Box 3', 'recipe-box-3'], ['recipe-box-4', 'recipe-box-4']]);
  assert.equal(names[5][1], `${'x'.repeat(46)}-2`);
  assert.ok(names[5][1].length <= 50);
});

test('each reply keeps the steps Claude took', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'steps' });
  env.service.prompt(project.id, 'Add a footer');
  await env.service.idle();
  const run = env.service.detail(project.id).runs.find((r) => r.kind === 'prompt');
  assert.deepEqual(run.activity, [{ kind: 'say', text: 'Let me look at the project.' }, { kind: 'tool', text: 'Reading src/index.js' }, { kind: 'tool', text: 'Editing NOTES.md' }]);
  assert.deepEqual(env.service.detail(project.id).runs[0].activity, []);
  const claude = env.state.execs.find((e) => e.cmd === 'claude');
  assert.ok(claude.args.includes('stream-json') && claude.args.includes('--verbose'));
});

test('a live session runs Claude Code in tmux on the same thread and saves its changes when it ends', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Live One', model: 'opus' });
  env.service.prompt(project.id, 'Start');
  await env.service.idle();
  const detail = env.service.detail(project.id);
  assert.deepEqual(detail.liveSession, { available: true, open: false, attach: 'tmux -L flare0 attach -t flare0-live-one' });
  assert.equal(detail.dir, env.service.dir(project));

  const opened = await env.service.openSession(project.id, { cols: 54, rows: 28 });
  assert.equal(opened.open, true);
  assert.match(opened.screen, /Claude Code/);
  const session = env.state.tmux.get('flare0-live-one');
  assert.deepEqual(session.command.slice(0, 5), ['claude', '--model', 'opus', '--resume', 'session-1']);
  assert.deepEqual(session.size, ['54', '28']);
  const start = env.state.execs.find((e) => e.cmd === 'tmux' && e.args.includes('new-session'));
  assert.equal(start.env.ANTHROPIC_API_KEY, undefined);
  assert.doesNotMatch(start.args.join(' '), /secret/);
  assert.equal(env.service.detail(project.id).liveSession.open, true);

  assert.throws(() => env.service.prompt(project.id, 'meanwhile'), { status: 409, message: /live session/ });
  await env.service.sessionInput(project.id, { text: 'make it blue', key: 'Enter', cols: 60, rows: 30 });
  await assert.rejects(env.service.sessionInput(project.id, { key: 'F12' }), { status: 400 });
  assert.deepEqual(session.typed, ['make it blue', '<Enter>']);
  assert.deepEqual(session.size, ['60', '30']);
  const shown = await env.service.sessionScreen(project.id, { history: true });
  assert.match(shown.screen, /make it blue/);
  assert.deepEqual(shown.cursor, { x: 2 + 'make it blue<Enter>'.length, y: 2 });
  assert.match(shown.history, /An earlier line/);
  assert.deepEqual(await env.service.sessionScreen(project.id, { seen: shown.hash }), { open: true, hash: shown.hash }, 'an unchanged screen is not sent again');

  writeFileSync(join(env.service.dir(project), 'public', 'blue.css'), 'body { color: blue }');
  const deploys = () => env.state.execs.filter((e) => e.cmd === 'npx').length;
  const before = deploys();
  await env.service.closeSession(project.id);
  await env.service.idle();
  assert.equal(remoteLog(env, 'live-one')[0].split('|')[0], 'Changes from a live session');
  assert.equal(deploys(), before + 1);
  assert.deepEqual(await env.service.sessionScreen(project.id), { open: false });
  assert.equal(env.service.prompt(project.id, 'and now').kind, 'prompt');
  await env.service.idle();
});

test('a live session that ends by itself is noticed, and sessions can be switched off', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'solo' });
  await env.service.openSession(project.id);
  env.state.tmux.clear();
  assert.equal((await env.service.sessionScreen(project.id)).open, false);
  assert.equal(env.service.detail(project.id).liveSession.open, false);
  await env.service.idle();
  env.state.fail.tmux = 'no server';
  await assert.rejects(env.service.openSession(project.id), { status: 502, message: /no server/ });

  env.service.terminals = null;
  assert.equal(env.service.detail(project.id).liveSession.available, false);
  await assert.rejects(env.service.openSession(project.id), { status: 403, message: /FLARE0_TERMINAL/ });
});

test('GitHub repositories can be named with a prefix while the app keeps its own name', async (t) => {
  const env = await makeEnv(t);
  env.service.repoPrefix = 'flare0-';
  const project = await ready(env, { name: 'Notes' });
  assert.equal(project.repo_full_name, 'demo/flare0-notes');
  assert.equal(project.slug, 'notes');
  assert.equal(project.url, 'https://notes.demo.workers.dev');
  assert.equal(remoteLog(env, 'flare0-notes').length, 1);
});

test('turns taken in a live session join the Build thread, and Build continues that conversation', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Shared' });
  assert.equal(project.claude_session_id, null);
  await env.service.openSession(project.id);

  const dir = env.service.dir(project);
  const folder = join(env.dataDir, 'claude-projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  const at = (step) => new Date(Date.now() + step * 5).toISOString();
  const lines = [
    { type: 'user', timestamp: '2000-01-01T00:00:00.000Z', message: { content: 'Said long before this session' } },
    { type: 'permission-mode' },
    { type: 'user', timestamp: at(1), message: { content: 'Make the title blue' } },
    { type: 'user', timestamp: at(1), isMeta: true, message: { content: 'internal note' } },
    { type: 'assistant', timestamp: at(2), message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Edit', input: { file_path: join(dir, 'public/index.html') } }] } },
    { type: 'user', timestamp: at(3), message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', timestamp: at(4), message: { content: [{ type: 'text', text: 'The title is **blue** now.' }] } },
    { type: 'user', timestamp: at(5), message: { content: '<local-command-stdout>noise</local-command-stdout>' } },
    { type: 'user', timestamp: at(6), message: { content: [{ type: 'text', text: 'Thanks' }] } },
    { type: 'assistant', timestamp: at(7), isSidechain: true, message: { content: [{ type: 'text', text: 'from a helper' }] } },
  ];
  writeFileSync(join(folder, 'live-session-id.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\nnot json\n');

  await new Promise((done) => setTimeout(done, 60));
  await env.service.closeSession(project.id);
  await env.service.idle();
  const detail = env.service.detail(project.id);
  const added = detail.runs.filter((r) => r.kind === 'prompt');
  assert.deepEqual(added.map((r) => [r.prompt, r.output, r.status]), [['Make the title blue', 'The title is **blue** now.', 'success'], ['Thanks', 'Done.', 'success']]);
  assert.deepEqual(added[0].activity, [{ kind: 'say', text: 'Looking.' }, { kind: 'tool', text: 'Editing public/index.html' }]);
  assert.equal(detail.claude_session_id, 'live-session-id');

  env.service.prompt(project.id, 'And make it bigger');
  await env.service.idle();
  const next = env.state.execs.filter((e) => e.cmd === 'claude').at(-1);
  assert.equal(next.args.at(-1), 'live-session-id', 'Build resumes the conversation the live session had');

  await new Promise((done) => setTimeout(done, 60));
  await env.service.openSession(project.id);
  await env.service.closeSession(project.id);
  await env.service.idle();
  assert.equal(env.service.detail(project.id).runs.filter((r) => r.kind === 'prompt').length, 3, 'old turns are not added twice');
});

test('a Wrangler sign-in connects Cloudflare without storing a token, and deploys with Wrangler\'s own login', async (t) => {
  const env = await makeEnv(t, { connect: false });
  env.state.fail.wrangler = true;
  await assert.rejects(env.settings.saveCloudflare({ source: 'wrangler' }), { status: 400, message: /not signed in/ });
  env.state.fail.wrangler = false;

  await env.settings.saveCloudflare({ source: 'wrangler' });
  await env.settings.saveGithub({ token: 'gh-secret' });
  assert.equal(env.settings.summary().cloudflare.source, 'wrangler');
  assert.equal(env.store.getSetting('cf_token'), '');
  assert.doesNotMatch(JSON.stringify(env.settings.summary()), /wrangler-oauth-secret/);

  const created = await env.service.create({ name: 'Signed In' });
  await env.service.idle();
  assert.equal(env.service.detail(created.id).url, 'https://signed-in.demo.workers.dev');
  const deploy = env.state.execs.find((call) => call.cmd === 'npx' && call.args.includes('deploy'));
  assert.equal(deploy.env.CLOUDFLARE_API_TOKEN, undefined);
});

test('a project knows when the live app is behind its code, and that changes are saved', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Tracker' });
  let view = env.service.detail(project.id);
  assert.deepEqual([view.undeployed, view.unsaved], [false, false], 'freshly deployed and pushed');
  assert.equal(view.head_commit, undefined, 'commit ids stay on the server');

  env.service.setDev(project.id, true);
  env.service.prompt(project.id, 'Change the page');
  await env.service.idle();
  view = env.service.detail(project.id);
  assert.equal(view.undeployed, true, 'dev mode kept the change off the internet');
  assert.equal(view.unsaved, false, 'but it was still committed and pushed');

  env.service.setDev(project.id, false);
  await env.service.idle();
  assert.equal(env.service.detail(project.id).undeployed, false);
});

test('a deployed app can be given an address on a domain of your own, and taken back off it', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Shopfront' });
  assert.deepEqual(await env.service.domains(project.id), { domain: null, zones: ['example.com'], suggested: null, name: 'shopfront' });
  await assert.rejects(env.service.setDomain(project.id, 'not a domain'), { status: 400 });
  await assert.rejects(env.service.setDomain(project.id, 'shop.other.org'), { status: 400, message: /not on a domain in your Cloudflare account/ });

  await env.service.setDomain(project.id, 'https://Shop.Example.com/');
  await env.service.idle();
  const toml = readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8');
  assert.match(toml, /^routes = \[\{ pattern = "shop\.example\.com", custom_domain = true \}\]/m);
  assert.ok(toml.indexOf('routes =') < toml.indexOf('[assets]'), 'above the first section');
  let view = env.service.detail(project.id);
  assert.deepEqual([view.domain, view.url, view.undeployed], ['shop.example.com', 'https://shop.example.com', false]);
  assert.match(remoteFile(env, 'shopfront', 'wrangler.toml'), /shop\.example\.com/);

  env.state.fail.zones = true;
  await env.service.setDomain(project.id, 'www.example.com');
  await env.service.idle();
  assert.equal((readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8').match(/^routes = /gm) ?? []).length, 1, 'the old address is replaced, not added to');

  await env.service.setDomain(project.id, '');
  await env.service.idle();
  view = env.service.detail(project.id);
  assert.deepEqual([view.domain, view.url], [null, 'https://shopfront.demo.workers.dev']);
  assert.doesNotMatch(readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8'), /routes =/);
});

test('a project can start a new conversation and return to an earlier one', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Journal' });
  env.service.prompt(project.id, 'Add entries');
  await env.service.idle();
  const first = env.service.detail(project.id);
  const firstSession = first.claude_session_id;
  assert.ok(firstSession);
  assert.equal(env.service.conversations(project.id).length, 1);

  const fresh = env.service.newConversation(project.id);
  assert.equal(fresh.claude_session_id, null, 'Claude starts without the earlier memory');
  assert.deepEqual(fresh.runs, [], 'and the thread starts empty');
  assert.equal(env.service.newConversation(project.id).conversation_id, fresh.conversation_id, 'an empty conversation is reused, not piled up');
  env.service.prompt(project.id, 'Add search');
  await env.service.idle();
  const second = env.service.detail(project.id);
  assert.notEqual(second.claude_session_id, firstSession);
  assert.deepEqual(second.runs.filter((run) => run.prompt).map((run) => run.prompt), ['Add search']);

  const list = env.service.conversations(project.id);
  assert.deepEqual(list.map((entry) => [entry.title, entry.turns, entry.current]), [['Add search', 1, true], ['Add entries', 1, false]]);

  const back = env.service.openConversation(project.id, list[1].id);
  assert.equal(back.claude_session_id, firstSession, 'the earlier conversation resumes its own Claude session');
  assert.ok(back.runs.some((run) => run.prompt === 'Add entries'));
  env.service.prompt(project.id, 'One more thing');
  await env.service.idle();
  const resumed = env.state.execs.findLast((call) => call.cmd === 'claude');
  assert.equal(resumed.args[resumed.args.indexOf('--resume') + 1], firstSession);
  assert.throws(() => env.service.openConversation(project.id, 'nope'), { status: 404 });
});

test('rewinding puts the code back to how it was after an earlier turn, and tells Claude', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Sketch' });
  const dir = env.service.dir(project);
  const turn = async (prompt, file, text) => {
    env.state.claudeWrites = { [file]: text };
    env.service.prompt(project.id, prompt);
    await env.service.idle();
    return env.service.detail(project.id).runs.findLast((run) => run.prompt === prompt);
  };
  const first = await turn('Add a header', 'public/header.html', 'one');
  await turn('Add a footer', 'public/footer.html', 'two');
  assert.ok(first.commit_id);
  assert.ok(existsSync(join(dir, 'public', 'footer.html')));
  assert.match((await env.service.changes(project.id, first.id)).diff, /\+one/);

  env.service.rewind(project.id, first.id);
  await env.service.idle();
  assert.ok(existsSync(join(dir, 'public', 'header.html')));
  assert.ok(!existsSync(join(dir, 'public', 'footer.html')), 'what came later is gone from the working copy');
  assert.match(remoteLog(env, 'sketch')[0], /^Go back to how it was after “Add a header”/, 'saved as a new change, so nothing is lost');
  assert.equal(env.service.detail(project.id).runs.at(-2).kind, 'rewind');

  env.state.claudeWrites = {};
  env.service.prompt(project.id, 'Carry on');
  await env.service.idle();
  assert.match(env.state.execs.findLast((call) => call.cmd === 'claude').input, /rewound to an earlier point/);
  assert.throws(() => env.service.rewind(project.id, 'nope'), { status: 404 });
});

test('files attached to a prompt are saved beside the code, kept out of the repository, and pointed out to Claude', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Mock' });
  const data = Buffer.from('fake-png').toString('base64');
  await assert.rejects(env.service.promptWithFiles(project.id, 'Look', [{ name: 'a.png', data: '' }]), { status: 400 });
  await assert.rejects(env.service.promptWithFiles(project.id, 'Look', Array(9).fill({ name: 'a.png', data })), { status: 400 });

  const run = await env.service.promptWithFiles(project.id, 'Make it look like this', [{ name: 'mock up.png', data }, { name: '../../notes.pdf', data }]);
  await env.service.idle();
  assert.match(run.prompt, /\[2 files attached: mock-up\.png, notes\.pdf\]$/);
  const sent = env.state.execs.findLast((call) => call.cmd === 'claude').input;
  const paths = [...sent.matchAll(/- (\.flare0-attachments\/\S+)/g)].map((match) => match[1]);
  assert.equal(paths.length, 2);
  assert.match(paths[1], /^\.flare0-attachments\/\d+-2-notes\.pdf$/);
  assert.equal(readFileSync(join(env.service.dir(project), paths[0]), 'utf8'), 'fake-png');
  assert.ok(!(await env.service.files(project.id)).includes(paths[0]), 'not committed');
});

test('prompts sent while a project is busy wait their turn and run in order', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Queue' });
  const first = env.service.prompt(project.id, 'One');
  assert.ok(!first.queued);
  const second = env.service.prompt(project.id, 'Two');
  const third = env.service.prompt(project.id, 'Three');
  const dropped = env.service.prompt(project.id, 'Never mind');
  assert.ok(second.queued && third.queued);
  assert.deepEqual(env.service.detail(project.id).queued.map((entry) => entry.prompt), ['Two', 'Three', 'Never mind']);
  env.service.unqueue(project.id, dropped.id);
  assert.throws(() => env.service.unqueue(project.id, dropped.id), { status: 404 });

  await env.service.idle();
  const detail = env.service.detail(project.id);
  assert.deepEqual(detail.queued, []);
  const asked = detail.runs.filter((run) => ['plan', 'prompt'].includes(run.kind)).map((run) => run.prompt);
  assert.deepEqual(asked.slice(-3), ['One', 'Two', 'Three']);
  assert.ok(detail.runs.filter((run) => asked.slice(-3).includes(run.prompt)).every((run) => run.status === 'success'));
});

test('app addresses can be limited to chosen domains, with the first one suggested', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Shop' });
  const all = await env.service.domains(project.id);
  assert.ok(all.zones.length >= 1);
  assert.equal(all.name, 'shop');
  env.service.appDomains = [all.zones.at(-1), 'not-on-this-account.example'];
  const limited = await env.service.domains(project.id);
  assert.deepEqual(limited.zones, [all.zones.at(-1)]);
  assert.equal(limited.suggested, all.zones.at(-1));
  if (all.zones.length > 1) await assert.rejects(env.service.setDomain(project.id, `shop.${all.zones[0]}`), { status: 400 });
});

test('every saved version is listed, and the code can go back to any of them', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Journal' });
  env.state.claudeWrites = { 'src/index.js': 'export default { fetch: () => new Response("one") };\n' };
  env.service.prompt(project.id, 'First change');
  await env.service.idle();
  env.state.claudeWrites = { 'src/index.js': 'export default { fetch: () => new Response("two") };\n' };
  env.service.prompt(project.id, 'Second change');
  await env.service.idle();

  const versions = await env.service.versions(project.id);
  assert.deepEqual(versions.slice(0, 2).map((version) => version.title), ['Second change', 'First change']);
  assert.ok(versions[0].current && !versions[1].current);
  assert.ok(versions.every((version) => version.onGithub), 'all of it has been pushed');
  await assert.rejects(env.service.revert(project.id, versions[0].id), { status: 400 });
  await assert.rejects(env.service.revert(project.id, 'nope'), { status: 404 });

  await env.service.revert(project.id, versions[1].id);
  await env.service.idle();
  assert.match(readFileSync(join(env.service.dir(project), 'src/index.js'), 'utf8'), /"one"/);
  const after = await env.service.versions(project.id);
  assert.equal(after.length, versions.length + 1, 'going back is itself a new version');
  assert.match(after[0].title, /^Go back to how it was at “First change”/);
});

test('project files can be read, but only the ones in the repository', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Reader' });
  const files = await env.service.files(project.id);
  assert.ok(files.includes('src/index.js') && files.includes('wrangler.toml'));
  assert.match((await env.service.file(project.id, 'src/index.js')).text, /export default/);
  await assert.rejects(env.service.file(project.id, '../../flare0.db'), { status: 404 });
  await assert.rejects(env.service.file(project.id, '.git/config'), { status: 404 });

  // A picture in the repository is handed over as one; nothing else is, and nothing from outside.
  const dir = env.service.dir(project);
  mkdirSync(join(dir, 'public'), { recursive: true });
  writeFileSync(join(dir, 'public', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  writeFileSync(join(dir, 'public', 'loose.png'), 'not in the repository');
  execFileSync('git', ['add', 'public/logo.png'], { cwd: dir });
  assert.deepEqual(await env.service.file(project.id, 'public/logo.png'), { path: 'public/logo.png', text: null, picture: true, note: 'This file is not text.' });
  assert.equal((await env.service.file(project.id, 'src/index.js')).picture, false);
  const { type, content } = await env.service.picture(project.id, 'public/logo.png');
  assert.equal(type, 'image/png');
  assert.equal(content.length, 7);
  await assert.rejects(env.service.picture(project.id, 'src/index.js'), { status: 404 });
  await assert.rejects(env.service.picture(project.id, 'public/loose.png'), { status: 404 });
  await assert.rejects(env.service.picture(project.id, '../../secret.png'), { status: 404 });
});

test("an app's own icon is found from its page and offered in the list, never from outside the app", async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Iconic' });
  assert.equal(env.service.list().find((entry) => entry.id === project.id).icon, null);
  await assert.rejects(env.service.iconFile(project.id), { status: 404 });

  // A second app, given an icon before it is first looked at (the answer is remembered for a while).
  const other = await ready(env, { name: 'Pictured' });
  const art = join(env.service.dir(other), 'public', 'art');
  mkdirSync(art, { recursive: true });
  writeFileSync(join(art, 'mark.png'), 'png-bytes');
  writeFileSync(join(art, '..', 'index.html'), '<link rel="icon" href="../../../secret.png"><link rel="icon" type="image/png" href="art/mark.png?v=2">');
  assert.ok(env.service.list().find((entry) => entry.id === other.id).icon);
  const { type, content } = await env.service.iconFile(other.id);
  assert.equal(type, 'image/png');
  assert.equal(String(content), 'png-bytes');
});

test('the owner is told when Claude asks, finishes or fails, but not between queued prompts', async (t) => {
  const env = await makeEnv(t);
  const told = [];
  env.service.notify = (message) => told.push(message);
  const project = await ready(env, { name: 'Notifier' });
  env.service.prompt(project.id, 'Add a page');
  await env.service.idle();
  assert.equal(told.length, 1);
  assert.equal(told[0].kind, 'done');
  assert.equal(told[0].title, 'Notifier');
  assert.match(told[0].body, /^Finished: /);
  assert.equal(told[0].url, `/#project-${project.id}`);

  // Planning replies are questions for the owner.
  const planned = env.service.create({ name: 'Asker', idea: 'A recipe box' });
  await env.service.idle();
  assert.equal(told.at(-1).kind, 'asks');
  assert.equal(told.at(-1).url, `/#project-${planned.id}`);
});

test('a reply in progress can be stopped; it is marked stopped, sends no notice, and the project is free again', async (t) => {
  const env = await makeEnv(t);
  const told = [];
  env.service.notify = (message) => told.push(message);
  const project = await ready(env, { name: 'Stopper' });
  assert.throws(() => env.service.stop(project.id), { status: 409 });

  // Claude that never answers until it is told to stop.
  const real = env.service.exec;
  env.service.exec = (cmd, args, options = {}) => (cmd === 'claude' ? new Promise((resolve) => options.signal.addEventListener('abort', () => resolve({ code: 1, stdout: '', stderr: '', aborted: true }))) : real(cmd, args, options));
  env.service.prompt(project.id, 'Take forever');
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(env.service.stop(project.id), { ok: true });
  await env.service.idle();
  env.service.exec = real;

  const detail = env.service.detail(project.id);
  assert.equal(detail.busy, false);
  assert.equal(detail.runs.at(-1).status, 'stopped');
  assert.equal(told.length, 0);
  assert.throws(() => env.service.stop(project.id), { status: 409 });
});

test('analytics show daily requests for a live app, and visitors once it has its own address', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Counted' });
  let seen = await env.service.analytics(project.id);
  assert.equal(seen.traffic.periodDays, 30);
  assert.equal(seen.traffic.days.length, 30);
  assert.equal(seen.traffic.requests, seen.traffic.days.reduce((sum, day) => sum + day.requests, 0));
  assert.ok(seen.traffic.errors > 0);
  // On its workers.dev address there is no domain to count visitors on.
  assert.equal(seen.visitors, null);

  // The domain's plan may only reach back a week; the span follows it.
  env.state.visitorDays = 7;
  await env.service.setDomain(project.id, 'app.example.com');
  await env.service.idle();
  seen = await env.service.analytics(project.id);
  assert.equal(seen.visitors.domain, 'app.example.com');
  assert.equal(seen.visitors.periodDays, 7);
  assert.equal(seen.visitors.days.length, 7);
  assert.equal(seen.visitors.visits, seen.visitors.days.reduce((sum, day) => sum + day.visits, 0));
  assert.deepEqual(seen.visitors.countries[0], { name: 'CA', visits: 310, requests: 1860 });
  assert.equal(seen.visitors.pages[0].name, '/');

  // A token without the permission loses the visitor half only.
  env.state.fail.visitors = 'not authorized for that account';
  seen = await env.service.analytics(project.id);
  assert.match(seen.visitors.error, /not authorized/);
  assert.equal(seen.traffic.days.length, 30);
});

test('a project can be renamed without touching its folder, repository or address', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Recipe Box' });
  const renamed = env.service.rename(project.id, '  Family Recipes ');
  assert.equal(renamed.name, 'Family Recipes');
  assert.equal(renamed.slug, project.slug);
  assert.equal(env.service.dir(renamed), env.service.dir(project));
  assert.throws(() => env.service.rename(project.id, ' '), { status: 400 });
  assert.throws(() => env.service.rename(project.id, 'x'.repeat(61)), { status: 400 });
  assert.throws(() => env.service.rename('nope', 'Name'), { status: 404 });
});

test('versions are numbered from the first, and a project says which one it is on', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Numbers' });
  env.service.prompt(project.id, 'add a page');
  await env.service.idle();
  const versions = await env.service.versions(project.id);
  assert.equal(versions[0].number, versions.length);
  assert.equal(versions.at(-1).number, 1);
  // The number is counted in the background, so it is there on the second look.
  env.service.detail(project.id);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(env.service.detail(project.id).versions.current, versions.length);
});

test('mentioning another project tells Claude where its files are', async (t) => {
  const env = await makeEnv(t);
  const other = await ready(env, { name: 'Recipe Box' });
  const project = await ready(env, { name: 'Meal Planner' });
  env.service.prompt(project.id, `Use the same colours as %${other.slug} please, not %nobody or %${project.slug}, and not @${other.slug}`);
  await env.service.idle();
  const sent = env.state.execs.findLast((call) => call.cmd === 'claude').input;
  assert.ok(sent.includes(`%${other.slug} is "Recipe Box". Its files are in ${env.service.dir(other)}`));
  // An at sign no longer names a project: it points at a file of this one.
  assert.ok(!sent.includes('points at'));
  assert.ok(!sent.includes(env.service.dir(project) + '.'));
  assert.match(sent, /Never change anything outside this project/);
  // What is shown in the conversation is only what was typed.
  assert.ok(!env.service.detail(project.id).runs.findLast((run) => run.kind === 'prompt').prompt.includes('Its files are in'));
  assert.ok(Array.isArray(env.service.commands()) && env.service.commands().length > 0);
});

test('a new project starts set up for the engineering skills, with nobody asked anything', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Set Up' });
  const files = await env.service.files(project.id);
  for (const path of ['CLAUDE.md', 'docs/agents/domain.md', 'docs/agents/issue-tracker.md']) assert.ok(files.includes(path), path);
  // Without the skills to hand there is no triage skill, so no labels for it.
  assert.ok(!files.includes('docs/agents/triage-labels.md'));
  const claude = (await env.service.file(project.id, 'CLAUDE.md')).text;
  assert.match(claude, /^# Set Up\n\n## Agent skills\n\n### Issue tracker\n\n.*`docs\/agents\/issue-tracker\.md`\.\n\n### Domain docs\n\n.*`GLOSSARY\.md`.*`docs\/agents\/domain\.md`\.\n$/);
  assert.match((await env.service.file(project.id, 'docs/agents/domain.md')).text, /GLOSSARY\.md/);
  // The glossary itself is not made until there is a term to put in it.
  assert.ok(!files.includes('GLOSSARY.md'));
});

test('with the skills inside the app, their own setup files are used and go with every turn', async (t) => {
  const skills = mkdtempSync(join(tmpdir(), 'flare0-skills-'));
  t.after(() => rmSync(skills, { recursive: true, force: true }));
  const seeds = join(skills, 'skills/engineering/setup-matt-pocock-skills');
  mkdirSync(seeds, { recursive: true });
  for (const name of ['domain.md', 'issue-tracker-local.md', 'triage-labels.md']) writeFileSync(join(seeds, name), `# Seed ${name}\n`);
  const env = await makeEnv(t, { skills });
  const project = await ready(env, { name: 'Seeded' });
  assert.equal((await env.service.file(project.id, 'docs/agents/domain.md')).text, '# Seed domain.md\n');
  // The triage skill is not among them, so its labels are left out.
  assert.ok(!(await env.service.files(project.id)).includes('docs/agents/triage-labels.md'));
  mkdirSync(join(skills, 'skills/engineering/triage'));
  writeFileSync(join(skills, 'skills/engineering/triage/SKILL.md'), '# Triage\n');
  const labelled = await ready(env, { name: 'Labelled' });
  assert.equal((await env.service.file(labelled.id, 'docs/agents/triage-labels.md')).text, '# Seed triage-labels.md\n');
  assert.match((await env.service.file(labelled.id, 'CLAUDE.md')).text, /### Triage labels/);
  env.service.prompt(project.id, 'Add a title');
  await env.service.idle();
  const args = env.state.execs.findLast((call) => call.cmd === 'claude').args;
  assert.equal(args[args.indexOf('--plugin-dir') + 1], skills);
});

test('the architecture can be reviewed: Claude writes a page and asks which idea to take further', async (t) => {
  const env = await makeEnv(t);
  const planning = await ready(env, { name: 'Not Yet', idea: 'A thing' });
  await assert.rejects(env.service.review(planning.id), { status: 409 });
  const project = await ready(env, { name: 'Reviewed' });
  await assert.rejects(env.service.reviewPage(project.id), { status: 404 });
  assert.equal((await env.service.insights(project.id)).review, null);
  env.state.claudeWrites = { '.flare0/review.html': '<h1>Two ideas</h1>' };
  env.state.claudeAsks = [{ question: 'Which idea should we explore?', header: 'Review', multiSelect: false, options: [{ label: 'Fold the storage code together (Recommended)', description: 'One module.' }, { label: 'Leave it as it is', description: 'Nothing changes.' }] }];
  const run = await env.service.review(project.id);
  assert.deepEqual([run.kind, run.prompt], ['prompt', 'Review the architecture']);
  await env.service.idle();
  const sent = env.state.execs.findLast((call) => call.cmd === 'claude').input;
  assert.match(sent, /deepening opportunities/);
  assert.match(sent, /Recent changes, newest first:\n- Initial commit from flare0/);
  assert.equal(String(await env.service.reviewPage(project.id)), '<h1>Two ideas</h1>');
  assert.ok((await env.service.insights(project.id)).review);
  // The page is beside the code, not part of it.
  assert.ok(!(await env.service.files(project.id)).some((path) => path.startsWith('.flare0')));
  const last = env.service.detail(project.id).runs.findLast((entry) => entry.kind === 'prompt');
  assert.equal(last.activity.find((step) => step.kind === 'ask').questions[0].question, 'Which idea should we explore?');
});

test('a new project starts on Opus at medium effort, or on what Settings says', async (t) => {
  const env = await makeEnv(t);
  const first = await ready(env, { name: 'First' });
  assert.equal(first.model, 'opus');
  assert.equal(first.effort, 'medium');

  assert.throws(() => env.settings.saveDefaults({ model: 'gpt' }), { status: 400 });
  assert.throws(() => env.settings.saveDefaults({ effort: 'frantic' }), { status: 400 });
  assert.deepEqual(env.settings.saveDefaults({ model: 'sonnet', effort: 'high' }), { model: 'sonnet', effort: 'high' });
  const second = await ready(env, { name: 'Second' });
  assert.equal(second.model, 'sonnet');
  assert.equal(second.effort, 'high');
  // A project keeps what it started with, and a model named for one project wins over the default.
  assert.equal(env.service.detail(first.id).effort, 'medium');
  assert.equal((await ready(env, { name: 'Third', model: 'haiku' })).model, 'haiku');
  // So does an effort named for one project.
  const fourth = await ready(env, { name: 'Fourth', effort: 'xhigh' });
  assert.deepEqual([fourth.model, fourth.effort], ['sonnet', 'xhigh']);
  assert.throws(() => env.service.create({ name: 'Fifth', effort: 'frantic' }), { status: 400 });
  // An empty default leaves the model to Claude Code.
  env.settings.saveDefaults({ model: '' });
  assert.equal((await ready(env, { name: 'Fourth' })).model, null);
});

test('a project says which model is at work, how hard it thinks and how full the chat is', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Metered' });
  assert.equal(project.effort, 'medium');
  assert.deepEqual(project.context, { model: null, used: null, window: null });
  const turn = async (text) => {
    env.service.prompt(project.id, text);
    await env.service.idle();
    return env.state.execs.findLast((call) => call.cmd === 'claude').args;
  };
  let args = await turn('One');
  assert.equal(args[args.indexOf('--effort') + 1], 'medium');
  assert.deepEqual(env.service.detail(project.id).context, { model: 'claude-opus-5-5', used: 30_000, window: 200_000 });
  // It fills as the conversation goes on.
  await turn('Two');
  assert.equal(env.service.detail(project.id).context.used, 39_000);

  assert.throws(() => env.service.setEffort(project.id, 'frantic'), { status: 400 });
  assert.equal(env.service.setEffort(project.id, 'low').effort, 'low');
  // Choosing another model forgets which one answered last, until the new one has.
  assert.equal(env.service.setModel(project.id, 'haiku').context.model, null);
  args = await turn('Three');
  assert.equal(args[args.indexOf('--effort') + 1], 'low');
  assert.equal(env.service.detail(project.id).context.model, 'claude-haiku-5-5');

  // A new chat starts empty, but the model's size is already known.
  env.service.newConversation(project.id);
  assert.deepEqual(env.service.detail(project.id).context, { model: null, used: null, window: null });
});

test('new projects are made in the chosen folder, and the ones already made stay put', async (t) => {
  const env = await makeEnv(t);
  const before = await ready(env, { name: 'Before' });
  assert.equal(before.dir, join(env.dataDir, 'projects', 'before'));
  assert.deepEqual(env.folder.status(), { path: join(env.dataDir, 'projects'), suggested: join(env.dataDir, 'projects'), chosen: false, choose: env.folder.canChoose, home: env.dataDir });

  assert.throws(() => env.folder.set('apps'), { status: 400 });
  assert.throws(() => env.folder.set(`${join(env.dataDir, 'automatch.flare0projects')}~/Desktop`), { status: 400, message: /two paths run together/ });
  assert.equal(existsSync(`${join(env.dataDir, 'automatch.flare0projects')}~`), false);
  assert.throws(() => env.folder.set(join(before.dir, 'README.md')), { status: 400 });
  // A path from the home folder is read the way people write it.
  assert.equal(env.folder.set('~/Desktop/flare0').path, join(env.dataDir, 'Desktop', 'flare0'));
  assert.ok(existsSync(join(env.dataDir, 'Desktop', 'flare0')));
  const after = await ready(env, { name: 'After' });
  assert.equal(after.dir, join(env.dataDir, 'Desktop', 'flare0', 'after'));
  assert.ok(existsSync(join(after.dir, 'wrangler.toml')));
  assert.equal(env.service.detail(before.id).dir, before.dir);
  env.service.prompt(before.id, 'Still here');
  await env.service.idle();
  assert.equal(env.service.detail(before.id).runs.at(-1).status, 'success');

  // A folder that is already there is never moved into, whatever is in it.
  mkdirSync(join(env.dataDir, 'Desktop', 'flare0', 'notes'));
  writeFileSync(join(env.dataDir, 'Desktop', 'flare0', 'notes', 'mine.txt'), 'keep');
  const notes = await ready(env, { name: 'notes' });
  assert.deepEqual([notes.slug, notes.dir, notes.status], ['notes-2', join(env.dataDir, 'Desktop', 'flare0', 'notes-2'), 'ready']);

  // The Mac's own chooser answers with a folder, or with nothing when it is cancelled.
  assert.deepEqual(await env.folder.choose().catch((err) => err.status), env.folder.canChoose ? { path: env.state.chosenFolder } : 400);
  env.state.chosenFolder = null;
  if (env.folder.canChoose) assert.deepEqual(await env.folder.choose(), { path: null });
});

test('the Mac app can open at login and keep the Mac awake, both for the app to switch', async (t) => {
  const env = await makeEnv(t, { app: true });
  // Opening at login is asked of the app itself.
  assert.deepEqual(await env.autostart.status(), { available: true, on: false });
  assert.deepEqual(await env.autostart.set(true), { available: true, on: true });
  assert.deepEqual(env.state.execs.findLast((call) => call.cmd === 'flare0-app').args, ['login-item', 'status']);
  env.state.fail.loginItem = true;
  await assert.rejects(env.autostart.set(false), { status: 400 });
  assert.deepEqual(await env.autostart.status(), { available: false, on: false });

  // Awake is on until it is switched off, and holds the Mac awake only while it is on.
  const holding = () => env.state.launches.filter((entry) => entry.cmd === 'caffeinate' && !entry.stopped).length;
  assert.deepEqual(env.awake.status(), { available: true, on: true });
  assert.equal(holding(), 0);
  env.awake.apply();
  env.awake.apply();
  assert.equal(holding(), 1);
  assert.deepEqual(env.awake.set(false), { available: true, on: false });
  assert.equal(holding(), 0);
  assert.deepEqual(env.awake.set(true), { available: true, on: true });
  assert.equal(holding(), 1);
  // The Mac app proposes a folder a person will find again.
  assert.equal(env.folder.status().suggested, join(env.dataDir, 'Desktop', 'flare0'));
});

test('a sign-in that has lapsed is noticed, and seen to be put right', async (t) => {
  const env = await makeEnv(t, { app: true, connect: false });
  env.state.claudeSignedIn = true;
  await env.settings.saveAi({ mode: 'subscription' });
  await env.settings.saveGithub({ source: 'cli' });
  await env.settings.saveCloudflare({ source: 'wrangler' });
  assert.deepEqual(await env.health.check({ fresh: true }), { claude: 'ok', github: 'ok', cloudflare: 'ok' });

  // Each of the three ends its sign-in in its own way.
  env.state.claudeSignedIn = false;
  env.state.fail.gh = true;
  // What was learned is kept for a while, so asking again costs nothing.
  assert.deepEqual(await env.health.check(), { claude: 'ok', github: 'ok', cloudflare: 'ok' });
  assert.deepEqual(await env.health.check({ fresh: true }), { claude: 'expired', github: 'expired', cloudflare: 'ok' });

  // Signing in again from the Mac app clears it without waiting.
  env.state.signInMs = 0;
  env.welcome.signIn('github');
  env.welcome.signIn('claude');
  for (let tries = 0; tries < 200 && ((await env.welcome.status()).github.job || (await env.welcome.status()).claude.job); tries++) await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual(await env.health.check(), { claude: 'ok', github: 'ok', cloudflare: 'ok' });

  // A token GitHub no longer takes is the same thing, however the tool on this Mac feels about it.
  env.state.fail.github = true;
  assert.equal((await env.health.check({ fresh: true })).github, 'expired');
  delete env.state.fail.github;

  // Turned away once and then let in is a renewal that had not gone through yet, not a lapse.
  env.state.fail.github = 1;
  assert.equal((await env.health.check({ fresh: true })).github, 'ok');
  delete env.state.fail.github;

  // The GitHub tool not answering, or failing for a reason of its own, says nothing either way.
  env.state.fail.gh = 'Timed out after 180s';
  assert.equal((await env.health.check({ fresh: true })).github, null);
  await assert.rejects(env.settings.connections().githubToken(), { status: 503, message: /could not be read just now/ });
  // Its newer wording for a sign-in that ran out is a lapse.
  env.state.fail.gh = "the token for github.com has expired; please run 'gh auth login' to re-authenticate";
  assert.equal((await env.health.check({ fresh: true })).github, 'expired');
  env.state.fail.gh = false;

  // Asked by several at once, the tool is run once and given time: it may be renewing the sign-in.
  const before = env.state.execs.filter((entry) => entry.cmd === 'gh').length;
  const { githubToken } = env.settings.connections();
  assert.deepEqual(await Promise.all([githubToken(), githubToken(), githubToken()]), ['gh-cli-secret', 'gh-cli-secret', 'gh-cli-secret']);
  assert.equal(env.state.execs.filter((entry) => entry.cmd === 'gh').length, before + 1);

  // Claude Code can believe it is signed in and still be turned away: a turn says so.
  const project = await ready(env, { name: 'Lapsed' });
  env.state.fail.claude = 'Invalid API key · Please run /login';
  env.service.prompt(project.id, 'Hello');
  await env.service.idle();
  assert.equal(env.service.detail(project.id).runs.at(-1).status, 'error');
  assert.equal((await env.health.check()).claude, 'expired');
  assert.equal((await env.health.check({ fresh: true })).claude, 'expired');
  // Any other failure is not about the sign-in, and a turn that works shows it is back.
  delete env.state.fail.claude;
  env.service.prompt(project.id, 'Hello again');
  await env.service.idle();
  assert.equal((await env.health.check()).claude, 'ok');
});

test('an at sign points Claude at a file of this project, and nothing outside it', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Pointer' });
  env.service.prompt(project.id, 'Why is @src/index.js so long? Compare it with @public/index.html. Ignore @missing.js, @../outside.txt, @.git/config and me@example.com');
  await env.service.idle();
  const sent = env.state.execs.findLast((call) => call.cmd === 'claude').input;
  assert.match(sent, /points at files of this project\. Read them before answering:\n- src\/index\.js\n- public\/index\.html$/);
  assert.ok(!env.service.detail(project.id).runs.findLast((run) => run.kind === 'prompt').prompt.includes('points at'));
});

test('the model a project uses can be changed, and the next message runs on it', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Models' });
  assert.equal(env.service.setModel(project.id, 'sonnet').model, 'sonnet');
  env.service.prompt(project.id, 'add a page');
  await env.service.idle();
  const { args } = env.state.execs.findLast((call) => call.cmd === 'claude');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(env.service.setModel(project.id, '').model, null);
  assert.throws(() => env.service.setModel(project.id, 'gpt'), { status: 400 });
});

test('a way of working is started by name: shown in plain words, sent as the slash command of its skill', async (t) => {
  const skills = mkdtempSync(join(tmpdir(), 'flare0-skills-'));
  t.after(() => rmSync(skills, { recursive: true, force: true }));
  mkdirSync(join(skills, '.claude-plugin'), { recursive: true });
  mkdirSync(join(skills, 'skills/engineering/setup-matt-pocock-skills'), { recursive: true });
  for (const name of ['domain.md', 'issue-tracker-local.md']) writeFileSync(join(skills, 'skills/engineering/setup-matt-pocock-skills', name), `# Seed ${name}\n`);
  writeFileSync(join(skills, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'mattpocock-skills', skills: ['./skills/engineering/wayfinder', './skills/engineering/grill-with-docs', './skills/productivity/wait-what', '../../etc'] }));
  const env = await makeEnv(t, { skills });
  // Only what the app carries is offered, beside the review, which needs no skill.
  assert.deepEqual(env.service.ways().map((way) => way.id), ['grill', 'wayfinder', 'review', 'again']);
  const [grill] = env.service.ways();
  assert.deepEqual(Object.keys(grill), ['id', 'title', 'does', 'more', 'ask', 'needs']);
  const project = await ready(env, { name: 'Guided' });
  const sent = () => env.state.execs.findLast((call) => call.cmd === 'claude').input;

  const run = await env.service.way(project.id, 'wayfinder', '  Move the shop to a new checkout ');
  assert.equal(run.prompt, 'Wayfinder: Move the shop to a new checkout');
  await env.service.idle();
  assert.equal(sent(), '/mattpocock-skills:wayfinder Move the shop to a new checkout');
  // One that needs nothing said starts as it is.
  assert.equal((await env.service.way(project.id, 'again')).prompt, 'Say that again');
  await env.service.idle();
  assert.equal(sent(), '/mattpocock-skills:wait-what');
  // The review is flare0's own.
  assert.equal((await env.service.way(project.id, 'review')).prompt, 'Review the architecture');
  await env.service.idle();
  assert.match(sent(), /^Review this project's architecture/);

  await assert.rejects(async () => env.service.way(project.id, 'grill', '  '), { status: 400 });
  await assert.rejects(async () => env.service.way(project.id, 'research', 'Stripe fees'), { status: 404 });
  await assert.rejects(async () => env.service.way(project.id, 'nothing', 'x'), { status: 404 });

  // Without the skills only the review is left; where Claude is pretended, all of them show.
  const bare = await makeEnv(t);
  assert.deepEqual(bare.service.ways().map((way) => way.id), ['review']);
});

test('what Claude adds on Cloudflare is said in the chat, made when the app goes live and listed in Architecture', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Album' });
  assert.deepEqual((await env.service.insights(project.id)).architecture.services, []);
  const toml = readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8');
  const blank = '00000000-0000-0000-0000-000000000000';

  // Claude writes what the app needs into its settings, with a stand-in where an id goes.
  env.state.claudeWrites = {
    'wrangler.toml': `${toml}\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "album"\ndatabase_id = "${blank}"\n\n[[kv_namespaces]]\nbinding = "KV"\n\n[[r2_buckets]]\nbinding = "FILES"\nbucket_name = "album-files"\n\n[ai]\nbinding = "AI"\n`,
    'src/index.js': 'export default { fetch: (request, env) => env.AI.run("@cf/meta/llama", {}, { gateway: { id: "default" } }) };\n',
  };
  env.service.prompt(project.id, 'Keep the pictures and describe them');
  await env.service.idle();
  let detail = env.service.detail(project.id);
  const said = () => detail.runs.filter((run) => run.kind === 'cloud').map((run) => run.output);
  assert.equal(said().filter((text) => text.startsWith('This app now uses')).length, 5);
  assert.match(said().join('\n'), /This app now uses a database \(Cloudflare D1\)\. flare0 creates it on your Cloudflare account when the app goes live/);
  assert.match(said().join('\n'), /This app now uses AI models \(Workers AI\)\. Nothing to create/);
  assert.match(said().join('\n'), /This app now uses an AI Gateway \(Cloudflare AI Gateway\)\. Cloudflare creates it/);

  // Going live makes the three that have to exist, each said as it is made, and binds them.
  env.state.claudeWrites = {};
  env.service.deploy(project.id);
  await env.service.idle();
  detail = env.service.detail(project.id);
  assert.deepEqual(detail.resources.map((r) => [r.type, r.name]), [['worker', 'album'], ['d1', 'album'], ['kv', 'album'], ['r2', 'album-files']]);
  const made = Object.fromEntries(detail.resources.map((r) => [r.type, r.cf_id]));
  assert.ok(env.state.d1.has(made.d1));
  assert.ok(env.state.kv.has(made.kv));
  assert.ok(env.state.r2.has('album-files'));
  const live = remoteFile(env, 'album', 'wrangler.toml');
  assert.match(live, new RegExp(`database_id = "${made.d1}"`));
  assert.match(live, new RegExp(`binding = "KV"\\nid = "${made.kv}"`));
  assert.doesNotMatch(live, new RegExp(blank));
  assert.deepEqual(said().filter((text) => text.startsWith('Created')), ['Created a database on your Cloudflare account, called album.', 'Created a key-value store on your Cloudflare account, called album.', 'Created file storage on your Cloudflare account, called album-files.']);
  assert.equal(detail.runs.at(-1).kind, 'deploy');
  assert.equal(detail.runs.at(-1).status, 'success');

  const { services } = (await env.service.insights(project.id)).architecture;
  assert.deepEqual(services.map((service) => [service.title, service.state]), [['Database', 'made'], ['Key-value store', 'made'], ['File storage', 'made'], ['AI models', 'none'], ['AI Gateway', 'cloudflare']]);
  assert.match(services[0].status, /flare0 created it on your Cloudflare account, called album/);

  // Going live again makes nothing twice, and taking a service out is said too.
  env.service.deploy(project.id);
  await env.service.idle();
  assert.equal(env.state.d1.size, 1);
  env.state.claudeWrites = { 'wrangler.toml': live.replace(/\n\[ai\]\nbinding = "AI"\n/, '\n') };
  env.service.prompt(project.id, 'No more AI');
  await env.service.idle();
  detail = env.service.detail(project.id);
  assert.equal(said().at(-1), 'This app no longer uses AI models (Workers AI).');

  // Deleting the project takes what flare0 made with it; file storage that still holds files stays.
  env.state.r2Full = ['album-files'];
  await env.service.delete(project.id);
  assert.equal(env.state.d1.size, 0);
  assert.equal(env.state.kv.size, 0);
  assert.ok(env.state.r2.has('album-files'));
});

test('file storage that is not switched on, or already there, does not make a second one or a riddle', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Shelf' });
  const toml = readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8');
  env.state.claudeWrites = { 'wrangler.toml': `${toml}\n[[r2_buckets]]\nbinding = "FILES"\n` };
  env.state.fail.r2 = 'Please enable R2 through the Cloudflare Dashboard.';
  env.service.prompt(project.id, 'Keep files');
  await env.service.idle();
  env.state.claudeWrites = {};
  env.service.deploy(project.id);
  await env.service.idle();
  let detail = env.service.detail(project.id);
  assert.equal(detail.runs.at(-1).status, 'error');
  assert.match(detail.runs.at(-1).output, /file storage \(Cloudflare R2\) is not switched on for your Cloudflare account yet/);
  assert.ok(!detail.resources.some((r) => r.type === 'r2'));

  // One of that name already on the account is the owner's: used, not made, and never deleted.
  env.state.fail.r2 = null;
  env.state.r2 = new Set(['shelf-files']);
  env.service.deploy(project.id);
  await env.service.idle();
  detail = env.service.detail(project.id);
  assert.equal(detail.runs.at(-1).status, 'success');
  assert.ok(!detail.resources.some((r) => r.type === 'r2'));
  assert.match(readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8'), /bucket_name = "shelf-files"/);
  const [files] = (await env.service.insights(project.id)).architecture.services;
  assert.equal(files.state, 'yours');
  await env.service.delete(project.id);
  assert.ok(env.state.r2.has('shelf-files'));
});

test('a project whose folder has gone runs nothing in an empty one, and is brought back from GitHub', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'shop' });
  env.state.claudeEdits = true;
  env.service.prompt(project.id, 'Add a notes page');
  await env.service.idle();
  const dir = env.service.dir(project);
  const saved = remoteLog(env, 'shop').length;
  assert.ok(env.service.detail(project.id).preview);
  rmSync(dir, { recursive: true, force: true });

  // The project says what is wrong and what can be done, and nothing is tried in the meantime.
  // Its preview is ended: left running, it could only report that its files are missing.
  const gone = env.service.detail(project.id);
  assert.deepEqual(gone.folder, { lost: 'gone', github: true, signedIn: true });
  assert.equal(gone.preview, null);
  assert.deepEqual(env.state.launches.map((launch) => !!launch.stopped), [true]);
  assert.throws(() => env.service.prompt(project.id, 'Carry on'), { status: 409, message: /folder is missing/ });
  await assert.rejects(env.service.promptWithFiles(project.id, 'Look', [{ name: 'a.png', data: Buffer.from('png').toString('base64') }]), { status: 409 });
  await assert.rejects(env.service.versions(project.id), { status: 409 });
  await assert.rejects(env.service.files(project.id), { status: 409 });
  assert.throws(() => env.service.deploy(project.id), { status: 409 });
  assert.equal(existsSync(dir), false);
  const claudes = env.state.execs.filter((call) => call.cmd === 'claude').length;

  await env.service.mend(project.id, { how: 'github' });
  await env.service.idle();
  const back = env.service.detail(project.id);
  assert.equal(back.folder, null);
  assert.ok(back.preview, 'a new preview runs in the folder that was put back');
  assert.equal(env.state.launches.length, 2);
  assert.match(readFileSync(join(dir, 'NOTES.md'), 'utf8'), /Add a notes page/);
  assert.equal(remoteLog(env, 'shop').length, saved);
  assert.deepEqual([back.runs.at(-1).kind, back.runs.at(-1).status], ['mend', 'success']);
  assert.match(back.runs.at(-1).output, /brought it back from GitHub/);
  assert.equal(back.unsaved, false);
  assert.equal((await env.service.versions(project.id)).length, saved);
  assert.equal(env.state.execs.filter((call) => call.cmd === 'claude').length, claudes);
  await assert.rejects(env.service.mend(project.id, { how: 'github' }), { status: 409 });

  // Claude is told once, so it stops asking the owner to restore things by hand.
  env.service.prompt(project.id, 'Carry on');
  await env.service.idle();
  assert.match(env.state.execs.findLast((call) => call.cmd === 'claude').input, /folder had gone missing/);
  env.service.prompt(project.id, 'And again');
  await env.service.idle();
  assert.doesNotMatch(env.state.execs.findLast((call) => call.cmd === 'claude').input, /folder had gone missing/);
  assert.equal(env.service.detail(project.id).runs.some((run) => run.status === 'error'), false);
});

test('a preview whose folder was replaced under it is started again in the new one', async (t) => {
  const env = await makeEnv(t, { connect: false });
  const project = await ready(env, { name: 'Peek' });
  const dir = env.service.dir(project);
  assert.ok(env.service.detail(project.id).preview);
  // Put back by hand, or by a restore: the same path, and another folder.
  cpSync(dir, `${dir}-copy`, { recursive: true });
  rmSync(dir, { recursive: true, force: true });
  renameSync(`${dir}-copy`, dir);
  const after = env.service.detail(project.id);
  assert.equal(after.folder, null);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(env.state.launches.map((launch) => !!launch.stopped), [true, false]);
  assert.equal(env.state.launches[1].cwd, dir);
  // One that is where it was is left alone.
  env.service.detail(project.id);
  assert.equal(env.state.launches.length, 2);
});

test('a folder that lost its saved versions keeps its files, starts again and takes up the empty repository made for it', async (t) => {
  const env = await makeEnv(t, { connect: false });
  const project = await ready(env, { name: 'Road to 180' });
  const dir = env.service.dir(project);
  // As it was left when a first save went wrong halfway: the repository made, and nothing in it.
  await env.fetch('https://api.github.com/user/repos', { method: 'POST', body: JSON.stringify({ name: 'road-to-180', private: true }) });
  // And its history emptied out, as a sync service or a tidy-up can leave it.
  rmSync(join(dir, '.git', 'HEAD'));
  rmSync(join(dir, '.git', 'objects'), { recursive: true, force: true });
  rmSync(join(dir, 'wrangler.toml'));
  writeFileSync(join(dir, 'public', 'index.html'), 'mine');
  await env.settings.saveGithub({ token: 'gh-secret' });
  env.service.syncPending();
  await env.service.idle();

  const lost = env.service.detail(project.id);
  assert.deepEqual(lost.folder, { lost: 'bare', github: false, signedIn: true });
  assert.equal(lost.runs.some((run) => run.status === 'error'), false);
  await assert.rejects(env.service.mend(project.id, { how: 'github' }), { status: 400 });

  await env.service.mend(project.id, { how: 'fresh' });
  await env.service.idle();
  const back = env.service.detail(project.id);
  assert.equal(back.folder, null);
  assert.equal(readFileSync(join(dir, 'public', 'index.html'), 'utf8'), 'mine');
  assert.match(readFileSync(join(dir, 'wrangler.toml'), 'utf8'), /name = "road-to-180"/);
  assert.equal(back.repo_full_name, 'demo/road-to-180');
  assert.deepEqual(remoteLog(env, 'road-to-180'), ['Start again from the starter project|demo|1+demo@users.noreply.github.com']);
  assert.equal(back.runs.some((run) => run.status === 'error'), false);
  assert.match(back.runs.find((run) => run.kind === 'mend').output, /started its code again/);
  // What was left of the old history is set aside, out of the saved code.
  assert.ok(readdirSync(dir).some((name) => name.startsWith('.flare0-old-history-')));
  assert.equal((await env.service.files(project.id)).some((file) => file.startsWith('.flare0-old-history-')), false);
});

test('a repository name that is taken by something else gets a number, and a bring-back that fails leaves no half-made history', async (t) => {
  const env = await makeEnv(t);
  const first = await ready(env, { name: 'blog' });
  await env.service.delete(first.id);
  // The deleted project's repository is still on GitHub, with its code in it.
  const second = await ready(env, { name: 'blog' });
  assert.equal(second.repo_full_name, 'demo/blog-2');
  assert.equal(second.runs.some((run) => run.status === 'error'), false);

  const dir = env.service.dir(second);
  rmSync(dir, { recursive: true, force: true });
  env.state.repos.delete('blog-2');
  rmSync(join(env.dataDir, 'remotes', 'blog-2.git'), { recursive: true, force: true });
  await env.service.mend(second.id, { how: 'github' });
  await env.service.idle();
  const failed = env.service.detail(second.id);
  assert.equal(failed.folder.lost, 'gone');
  assert.equal(existsSync(dir), false);
  assert.match(failed.runs.at(-1).output, /GitHub did not hand over this project's code/);
  assert.doesNotMatch(failed.runs.at(-1).output, /fatal|git /);

  await env.service.mend(second.id, { how: 'fresh' });
  await env.service.idle();
  const back = env.service.detail(second.id);
  assert.equal(back.folder, null);
  // The name is free again on GitHub, so the new start takes it.
  assert.equal(back.repo_full_name, 'demo/blog-2');
});

test('a project that was moved is found again where the owner points, with its conversation', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'diary' });
  const other = await ready(env, { name: 'other' });
  env.service.prompt(project.id, 'Add a page');
  await env.service.idle();
  const was = env.service.dir(project);
  const now = join(env.dataDir, 'moved', 'my diary');
  mkdirSync(join(env.dataDir, 'moved'));
  renameSync(was, now);
  assert.equal(env.service.detail(project.id).folder.lost, 'gone');

  await assert.rejects(env.service.mend(project.id, { how: 'find', path: 'somewhere' }), { status: 400 });
  await assert.rejects(env.service.mend(project.id, { how: 'find', path: join(env.dataDir, 'moved') }), { status: 400, message: /does not hold this project/ });
  await assert.rejects(env.service.mend(project.id, { how: 'find', path: env.service.dir(other) }), { status: 400, message: /another project/ });

  await env.service.mend(project.id, { how: 'find', path: now });
  await env.service.idle();
  const back = env.service.detail(project.id);
  assert.equal(back.folder, null);
  assert.equal(back.dir, now);
  env.service.prompt(project.id, 'Carry on');
  await env.service.idle();
  const call = env.state.execs.findLast((entry) => entry.cmd === 'claude');
  assert.equal(call.cwd, now);
  assert.ok(call.args.includes('--resume'));
  assert.equal(env.service.detail(project.id).runs.some((run) => run.status === 'error'), false);
});

test('a live project whose whole projects folder was removed says so everywhere and comes back whole', async (t) => {
  const env = await makeEnv(t);
  // A projects folder in a place nobody meant, as two paths run together once left it.
  const odd = join(env.dataDir, 'Desktop', 'automatch.flare0projects~', 'Desktop');
  env.store.setSetting('projects_dir', odd);
  const project = await ready(env, { name: '180-app', database: true });
  const dir = env.service.dir(project);
  assert.equal(dir, join(odd, '180-app'));
  env.state.claudeEdits = true;
  for (const ask of ['Add a notes page', 'Change the header', 'Add a footer']) {
    env.service.prompt(project.id, ask);
    await env.service.idle();
  }
  env.service.deploy(project.id);
  await env.service.idle();
  const before = env.service.detail(project.id);
  const versions = (await env.service.versions(project.id)).length;
  assert.ok(before.url && before.preview && !before.undeployed && !before.unsaved);

  // The folder goes, with everything above it up to the Desktop.
  rmSync(join(env.dataDir, 'Desktop', 'automatch.flare0projects~'), { recursive: true, force: true });
  const gone = env.service.detail(project.id);
  assert.deepEqual(gone.folder, { lost: 'gone', github: true, signedIn: true });
  assert.equal(gone.preview, null);
  assert.equal(gone.url, before.url, 'what is live stays live');
  for (const ask of [() => env.service.versions(project.id), () => env.service.files(project.id), () => env.service.changes(project.id, before.runs.findLast((run) => run.kind === 'prompt').id), () => env.service.insights(project.id)]) {
    await assert.rejects(async () => ask(), { status: 409, message: /folder is missing/ });
  }
  assert.throws(() => env.service.prompt(project.id, 'The running app reported this error. Find the cause and fix it.'), { status: 409, message: /folder is missing/ });
  assert.throws(() => env.service.deploy(project.id), { status: 409 });
  assert.throws(() => env.service.startPreview(project.id), { status: 409 });
  assert.equal(existsSync(dir), false, 'nothing made a half-empty folder meanwhile');

  await env.service.mend(project.id, { how: 'github' });
  await env.service.idle();
  await new Promise((done) => setTimeout(done, 20));
  const back = env.service.detail(project.id);
  assert.equal(back.folder, null);
  assert.ok(back.preview);
  assert.equal(env.state.launches.at(-1).cwd, dir);
  assert.equal((await env.service.versions(project.id)).length, versions);
  assert.deepEqual([back.unsaved, back.undeployed], [false, false]);
  assert.match(readFileSync(join(dir, 'NOTES.md'), 'utf8'), /Add a footer/);
  assert.match(readFileSync(join(dir, 'wrangler.toml'), 'utf8'), /database_id/);

  // And it carries on as before: Claude works in it, and it goes live again.
  env.service.prompt(project.id, 'Carry on');
  await env.service.idle();
  env.service.deploy(project.id);
  await env.service.idle();
  const after = env.service.detail(project.id);
  assert.equal(after.runs.filter((run) => run.status === 'error').length, 0);
  assert.equal(after.undeployed, false);
});

test('a database or store of the name already on the account is used, with what is in it, and never deleted', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: '180-app' });
  const toml = readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8');
  const blank = '00000000-0000-0000-0000-000000000000';
  // Made by hand on Cloudflare, or by an earlier go that left no note: flare0 knows of neither.
  env.state.d1.set('11111111-2222-3333-4444-555555555555', '180-app');
  env.state.d1.set('99999999-2222-3333-4444-555555555555', '180-app-old');
  (env.state.kv ??= new Set()).add('abcdefabcdefabcdefabcdefabcdef12');
  (env.state.kvTitles ??= new Map()).set('abcdefabcdefabcdefabcdefabcdef12', '180-app');
  env.state.claudeWrites = { 'wrangler.toml': `${toml}\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "180-app"\ndatabase_id = "${blank}"\n\n[[d1_databases]]\nbinding = "LOGS"\ndatabase_name = "logs"\ndatabase_id = "${blank}"\n\n[[kv_namespaces]]\nbinding = "KV"\n` };
  env.service.prompt(project.id, 'Keep what I enter');
  await env.service.idle();
  env.state.claudeWrites = {};
  env.service.deploy(project.id);
  await env.service.idle();

  const detail = env.service.detail(project.id);
  assert.deepEqual([detail.runs.at(-1).kind, detail.runs.at(-1).status], ['deploy', 'success']);
  const live = remoteFile(env, '180-app', 'wrangler.toml');
  assert.match(live, /binding = "DB"\ndatabase_name = "180-app"\ndatabase_id = "11111111-2222-3333-4444-555555555555"/);
  assert.match(live, /binding = "KV"\nid = "abcdefabcdefabcdefabcdefabcdef12"/);
  // The second database is not given the same one: it gets one of its own.
  const logs = detail.resources.find((resource) => resource.type === 'd1');
  assert.equal(logs.name, '180-app-logs');
  assert.match(live, new RegExp(`binding = "LOGS"\\ndatabase_name = "logs"\\ndatabase_id = "${logs.cf_id}"`));
  assert.deepEqual(detail.resources.map((resource) => [resource.type, resource.name]), [['worker', '180-app'], ['d1', '180-app-logs']]);
  const said = detail.runs.filter((run) => run.kind === 'cloud').map((run) => run.output);
  assert.ok(said.includes('Your Cloudflare account already had a database called 180-app, so the app uses that one. What is stored in it is kept.'));
  assert.ok(said.includes('Your Cloudflare account already had a key-value store called 180-app, so the app uses that one. What is stored in it is kept.'));
  assert.ok(said.includes('Created a database on your Cloudflare account, called 180-app-logs.'));
  const { services } = (await env.service.insights(project.id)).architecture;
  assert.deepEqual(services.map((service) => [service.binding, service.state]), [['DB', 'yours'], ['LOGS', 'made'], ['KV', 'yours']]);

  // Deleting the project takes what flare0 made, and leaves what was the owner's.
  await env.service.delete(project.id);
  assert.equal(env.state.d1.has('11111111-2222-3333-4444-555555555555'), true);
  assert.equal(env.state.kv.has('abcdefabcdefabcdefabcdefabcdef12'), true);
  assert.equal(env.state.d1.has(logs.cf_id), false);
});

test('a name that is taken and cannot be looked up still fails in Cloudflare\'s words', async (t) => {
  const env = await makeEnv(t);
  const project = await ready(env, { name: 'Ledger' });
  const toml = readFileSync(join(env.service.dir(project), 'wrangler.toml'), 'utf8');
  env.state.d1.set('11111111-2222-3333-4444-555555555555', 'ledger');
  env.state.claudeWrites = { 'wrangler.toml': `${toml}\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "ledger"\n` };
  env.state.fail.stores = true;
  env.service.prompt(project.id, 'Keep what I enter');
  await env.service.idle();
  env.state.claudeWrites = {};
  env.service.deploy(project.id);
  await env.service.idle();
  const last = env.service.detail(project.id).runs.at(-1);
  assert.deepEqual([last.kind, last.status], ['deploy', 'error']);
  assert.match(last.output, /Database with name: 'ledger' already exists/);
});
