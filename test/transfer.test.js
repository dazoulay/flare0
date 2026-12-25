import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { exportFrom, exportProjects, importProjects, inspectBundle } from '../src/transfer.js';
import { makeEnv } from './helpers.js';

const claudeFolder = (env, dir) => join(env.dataDir, 'claude-projects', realpathSync(dir).replace(/[^a-zA-Z0-9]/g, '-'));
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'flare0-move-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// A project with a turn taken in it, a conversation Claude Code has on file, a note Claude kept
// and a file attached in its chat: everything that is not in its repository.
async function worked(env, name = 'Recipe Box') {
  const created = env.service.create({ name });
  await env.service.idle();
  env.service.prompt(created.id, 'Add a search box');
  await env.service.idle();
  const project = env.service.detail(created.id);
  const dir = realpathSync(project.dir);
  const folder = claudeFolder(env, dir);
  mkdirSync(join(folder, 'memory'), { recursive: true });
  writeFileSync(join(folder, `${project.claude_session_id}.jsonl`), `${JSON.stringify({ type: 'user', cwd: dir, sessionId: project.claude_session_id, message: { role: 'user', content: `Read ${dir}/src/index.js and ${folder}/memory/MEMORY.md` } })}\n${JSON.stringify({ type: 'assistant', cwd: dir, message: { content: [{ type: 'text', text: 'Done' }] } })}\n`);
  writeFileSync(join(folder, 'memory', 'MEMORY.md'), `- The owner likes green. Notes are in ${folder}/memory.\n`);
  mkdirSync(join(dir, '.flare0-attachments'));
  writeFileSync(join(dir, '.flare0-attachments', '1700000000000-1-logo.png'), 'not really a picture');
  return project;
}

const exportTo = (env, out, only = null) => exportProjects({ db: env.store.db, dataDir: env.dataDir, out, only, exec: env.exec, transcriptsRoot: join(env.dataDir, 'claude-projects'), version: '9.9.9' });
const importInto = (env, file, owner = 'acme', extra = {}) => importProjects({ file, owner, store: env.store, settings: env.settings, projectsDir: env.service.projectsDir, exec: env.exec, transcriptsRoot: join(env.dataDir, 'claude-projects'), ...extra });
// The repositories were copied to the other person's GitHub beforehand, under the same names.
const mirror = (from, to) => from.state.repos.forEach((repo, name) => to.state.repos.set(name, repo));

test('a project exported from one flare0 arrives in another with its conversations, ready to work on and not live', async (t) => {
  const here = await makeEnv(t);
  const project = await worked(here);
  const out = join(scratch(t), 'mine.flare0projects');
  const result = await exportTo(here, out);
  assert.deepEqual(result.projects.map((entry) => [entry.slug, entry.repo, entry.conversations, entry.attachments, entry.memory]), [['recipe-box', 'recipe-box', 1, 1, 1]]);
  assert.deepEqual(result.skipped, []);

  // Nothing that signs in to anything is in the file, and neither is where it came from.
  const packed = readFileSync(out);
  for (const secret of ['cf-secret', 'gh-secret', 'acct_demo', here.dataDir]) assert.equal(packed.includes(secret), false, secret);

  const there = await makeEnv(t);
  mirror(here, there);
  const before = there.state.execs.length;
  const { imported, skipped } = await importInto(there, out);
  assert.deepEqual(skipped, []);
  assert.equal(imported.length, 1);
  const arrived = there.service.detail(imported[0].id);
  assert.equal(arrived.id, project.id);
  assert.equal(arrived.status, 'ready');
  assert.equal(arrived.name, 'Recipe Box');
  assert.equal(arrived.imported, true);
  assert.equal(arrived.url, null);
  assert.equal(arrived.dev, 1);
  assert.equal(arrived.repo_full_name, 'acme/recipe-box');
  assert.equal(arrived.repo_url, 'https://github.com/acme/recipe-box');
  assert.equal(arrived.unsaved, false);
  assert.equal(arrived.dir, join(there.service.projectsDir, 'recipe-box'));
  assert.deepEqual(arrived.resources, []);
  assert.deepEqual(arrived.runs.map((run) => [run.kind, run.status, run.prompt]), project.runs.map((run) => [run.kind, run.status, run.prompt]));
  assert.deepEqual(arrived.runs.at(-2).activity, project.runs.at(-2).activity);
  assert.match(readFileSync(join(arrived.dir, 'NOTES.md'), 'utf8'), /Add a search box/);

  // Fetched with the sign-in passed through the environment, and nothing was deployed or pushed.
  const since = there.state.execs.slice(before);
  const clone = since.find((call) => call.cmd === 'git' && call.args[0] === 'clone');
  assert.ok(clone.args.includes('https://github.com/acme/recipe-box.git'));
  assert.match(clone.env.GIT_CONFIG_VALUE_0, /^Authorization: Basic /);
  assert.equal(since.some((call) => call.cmd === 'npx' || (call.cmd === 'git' && call.args[0] === 'push')), false);
  assert.equal(there.state.workers.has('recipe-box'), false);
  assert.doesNotMatch(readFileSync(join(arrived.dir, '.git', 'config'), 'utf8'), /secret|Authorization/);

  // The conversation is filed under the new folder, with the new folder's path in it.
  const dir = realpathSync(arrived.dir);
  const filed = readFileSync(join(claudeFolder(there, dir), `${project.claude_session_id}.jsonl`), 'utf8');
  const [first] = filed.split('\n').map((line) => line && JSON.parse(line));
  assert.equal(first.cwd, dir);
  assert.equal(first.message.content, `Read ${dir}/src/index.js and ${claudeFolder(there, dir)}/memory/MEMORY.md`);
  assert.equal(filed.includes(here.dataDir), false);
  assert.equal(readFileSync(join(claudeFolder(there, dir), 'memory', 'MEMORY.md'), 'utf8'), `- The owner likes green. Notes are in ${claudeFolder(there, dir)}/memory.\n`);
  // What was attached is back beside the code, and still kept out of the repository.
  assert.equal(readFileSync(join(dir, '.flare0-attachments', '1700000000000-1-logo.png'), 'utf8'), 'not really a picture');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '');

  // The next message carries on the same conversation with Claude.
  there.service.prompt(arrived.id, 'Make it green');
  await there.service.idle();
  const turn = there.state.execs.findLast((call) => call.cmd === 'claude');
  assert.equal(turn.args[turn.args.indexOf('--resume') + 1], project.claude_session_id);
  assert.equal(there.service.detail(arrived.id).url, null);
  assert.equal(there.state.workers.has('recipe-box'), false);
});

test('an imported project goes live only from Hosting, once what it is tied to is on this Cloudflare account', async (t) => {
  const here = await makeEnv(t);
  const project = await worked(here, 'Shop');
  // It is bound to a key-value store and answers on a domain, both on the account it comes from.
  here.state.claudeWrites = {
    'wrangler.toml': readFileSync(join(project.dir, 'wrangler.toml'), 'utf8').replace(/^\[/m, 'routes = [{ pattern = "shop.theirs.example", custom_domain = true }] # custom domain, managed by flare0\n[') + '\n[[kv_namespaces]]\nbinding = "DATA"\nid = "aaaa1111bbbb2222cccc3333dddd4444"\n',
  };
  here.service.prompt(project.id, 'Keep the orders');
  await here.service.idle();
  const out = join(scratch(t), 'shop.flare0projects');
  await exportTo(here, out);

  const there = await makeEnv(t);
  mirror(here, there);
  // Its Worker was copied over beforehand, and so was its store, under a new id.
  there.state.workers.add('shop');
  there.state.kv = new Set(['5555eeee6666ffff7777000088889999']);
  const { imported } = await importInto(there, out, 'acme', { use: { aaaa1111bbbb2222cccc3333dddd4444: '5555eeee6666ffff7777000088889999' } });
  const { id } = imported[0];
  assert.equal(there.service.detail(id).domain, 'shop.theirs.example');

  // Deploy, wherever else it is pressed, sends its owner to Hosting.
  await assert.rejects(async () => there.service.deploy(id), { status: 409, message: /Open Hosting/ });
  assert.throws(() => there.service.setDev(id, false), { status: 409 });
  let arrival = await there.service.arrival(id);
  assert.equal(arrival.was, 'https://shop.demo.workers.dev');
  assert.deepEqual(arrival.checks.map((check) => [check.kind, check.state]), [['worker', 'ok'], ['kv', 'stuck'], ['address', 'stuck']]);
  assert.equal(arrival.checks[1].suggested, '5555eeee6666ffff7777000088889999');
  await assert.rejects(there.service.deploy(id, { arrived: true }), { status: 409, message: /key-value store/ });
  assert.equal(there.state.execs.some((call) => call.cmd === 'npx'), false);

  // The store is pointed at the copy on this account; one that is not here is refused.
  await assert.rejects(there.service.relink(id, { from: 'aaaa1111bbbb2222cccc3333dddd4444', to: '00000000000000000000000000000000' }), { status: 400, message: /no key-value store/ });
  await there.service.relink(id, { from: 'aaaa1111bbbb2222cccc3333dddd4444', to: '5555eeee6666ffff7777000088889999' });
  await there.service.idle();
  assert.match(readFileSync(join(there.service.detail(id).dir, 'wrangler.toml'), 'utf8'), /id = "5555eeee6666ffff7777000088889999"/);
  // The address is taken off, as it would be for any project.
  await there.service.setDomain(id, '');
  await there.service.idle();
  assert.equal(there.state.workers.has('shop') && there.service.detail(id).url, null);
  arrival = await there.service.arrival(id);
  assert.deepEqual(arrival.checks.map((check) => [check.kind, check.state]), [['worker', 'ok'], ['kv', 'ok']]);

  await there.service.deploy(id, { arrived: true });
  await there.service.idle();
  const live = there.service.detail(id);
  assert.equal(live.url, 'https://shop.demo.workers.dev');
  assert.equal(live.imported, false);
  assert.deepEqual(live.resources.map((resource) => [resource.type, resource.cf_id]), [['worker', 'shop']]);
  assert.equal(await there.service.arrival(id), null);
  // From here on it is a project like any other.
  there.service.deploy(id);
  await there.service.idle();
  assert.equal(there.service.detail(id).runs.at(-1).kind, 'deploy');
});

test('what Cloudflare will not say is shown as unsure and does not stop a project going live', async (t) => {
  const here = await makeEnv(t);
  const project = await worked(here, 'Ledger');
  here.state.claudeWrites = { 'wrangler.toml': `${readFileSync(join(project.dir, 'wrangler.toml'), 'utf8')}\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "ledger"\ndatabase_id = "0b9c8f4e-1111-4222-8333-444455556666"\n` };
  here.service.prompt(project.id, 'Keep the books');
  await here.service.idle();
  const out = join(scratch(t), 'ledger.flare0projects');
  await exportTo(here, out);
  const there = await makeEnv(t);
  mirror(here, there);
  const { imported } = await importInto(there, out);
  there.state.fail.stores = true;
  const arrival = await there.service.arrival(imported[0].id);
  assert.deepEqual(arrival.checks.map((check) => [check.kind, check.state]), [['worker', 'ok'], ['d1', 'unsure']]);
  delete there.state.fail.stores;
  assert.deepEqual((await there.service.arrival(imported[0].id)).checks.map((check) => check.state), ['ok', 'stuck']);
});

test('a project that cannot come in is left out with the reason, and leaves nothing behind', async (t) => {
  const here = await makeEnv(t);
  const first = await worked(here, 'First');
  await worked(here, 'Second');
  const out = join(scratch(t), 'two.flare0projects');
  await exportTo(here, out);

  const there = await makeEnv(t);
  // Only one of the two repositories was copied, and a project called "first" is already here.
  there.service.create({ name: 'First' });
  await there.service.idle();
  const listed = await inspectBundle({ file: out, store: there.store, projectsDir: there.service.projectsDir, exec: there.exec });
  assert.deepEqual(listed.projects.map((entry) => [entry.slug, entry.here]), [['first', true], ['second', false]]);
  const { imported, skipped } = await importInto(there, out);
  assert.deepEqual(imported, []);
  assert.deepEqual(skipped.map((entry) => entry.slug), ['first', 'second']);
  assert.match(skipped[0].why, /already here/);
  assert.match(skipped[1].why, /No repository called second was found under acme/);
  assert.equal(there.store.listProjects().length, 1);
  assert.equal(existsSync(join(there.service.projectsDir, 'second')), false);
  assert.equal(existsSync(join(there.dataDir, 'claude-projects')), false);

  // Chosen by name, and to somewhere GitHub is not connected, nothing is fetched at all.
  await assert.rejects(importInto(there, out, 'not a name'), { status: 400 });
  const offline = await makeEnv(t, { connect: false });
  await assert.rejects(importInto(offline, out), { status: 400, message: /Connect GitHub/ });
  // A project already here by id, under another name, gets ids of its own the second time.
  const third = await makeEnv(t);
  mirror(here, third);
  const once = await importInto(third, out, 'acme', { only: ['first'] });
  assert.equal(once.imported[0].id, first.id);
  renameSync(join(third.service.projectsDir, 'first'), join(third.service.projectsDir, 'first-old'));
  third.store.db.prepare("UPDATE projects SET slug = 'first-old', dir = ? WHERE id = ?").run(join(third.service.projectsDir, 'first-old'), first.id);
  const again = await importInto(third, out, 'acme', { only: ['first'] });
  assert.equal(again.imported.length, 1);
  assert.notEqual(again.imported[0].id, first.id);
  assert.equal(third.service.detail(again.imported[0].id).runs.length, first.runs.length);
  assert.equal(third.service.detail(first.id).runs.length, first.runs.length);
});

test('exporting leaves out what cannot be moved and says why', async (t) => {
  const env = await makeEnv(t, { connect: false });
  env.service.create({ name: 'Local Only' });
  await env.service.idle();
  await assert.rejects(exportTo(env, join(scratch(t), 'none.flare0projects')), { status: 400, message: /not on GitHub yet/ });
  await assert.rejects(exportTo(env, join(scratch(t), 'none.flare0projects'), ['missing']), { status: 400, message: /No project here is called missing/ });
});

test('a file that is not what flare0 writes is refused before anything in it is used', async (t) => {
  const env = await makeEnv(t);
  const dir = scratch(t);
  const pack = (name, make) => {
    const root = join(dir, name);
    mkdirSync(join(root, 'flare0-projects'), { recursive: true });
    make(join(root, 'flare0-projects'));
    execFileSync('tar', ['-cf', join(dir, `${name}.tar`), '-C', root, 'flare0-projects'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    return join(dir, `${name}.tar`);
  };
  const manifest = (projects) => JSON.stringify({ format: 'flare0-projects', version: 1, projects });
  const refused = (file) => assert.rejects(importInto(env, file), { status: 400, message: /not a file of flare0 projects/ });

  writeFileSync(join(dir, 'words.txt'), 'hello');
  await refused(join(dir, 'words.txt'));
  await refused(pack('stray', (top) => (writeFileSync(join(top, 'manifest.json'), manifest([])), writeFileSync(join(top, 'extra.sh'), 'echo'))));
  await refused(pack('link', (top) => (writeFileSync(join(top, 'manifest.json'), manifest([])), mkdirSync(join(top, 'app')), symlinkSync('/etc/hosts', join(top, 'app', 'project.json')))));
  await refused(pack('names', (top) => writeFileSync(join(top, 'manifest.json'), manifest([{ slug: '../up', name: 'Up', repo: 'up' }]))));
  await refused(pack('repo', (top) => writeFileSync(join(top, 'manifest.json'), manifest([{ slug: 'app', name: 'App', repo: 'a b; rm' }]))));
  // Two that are told apart from "not ours", since each has its own way out: a file that stops
  // before its end, as an unfinished download does, and one this computer will not let be read.
  const whole = pack('whole', (top) => (writeFileSync(join(top, 'manifest.json'), manifest([])), mkdirSync(join(top, 'app')), writeFileSync(join(top, 'app', 'project.json'), 'x'.repeat(40_000))));
  writeFileSync(join(dir, 'short.tar'), readFileSync(whole).subarray(0, 12_000));
  await assert.rejects(importInto(env, join(dir, 'short.tar')), { status: 400, message: /incomplete.*Fetch it again/ });
  chmodSync(whole, 0o000);
  await assert.rejects(importInto(env, whole), { status: 403, message: /did not let flare0 read that file/ });
  await assert.rejects(importInto(env, pack('newer', (top) => writeFileSync(join(top, 'manifest.json'), JSON.stringify({ format: 'flare0-projects', version: 2, projects: [] })))), { status: 400, message: /newer flare0/ });

  // One whose record says more than flare0 would have written is taken in as flare0 would have written it.
  env.service.create({ name: 'Plain' });
  await env.service.idle();
  const odd = pack('odd', (top) => {
    writeFileSync(join(top, 'manifest.json'), manifest([{ slug: 'odd', name: 'Odd', repo: 'plain', sessions: ['../../x'], attachments: ['../y'] }]));
    mkdirSync(join(top, 'odd'));
    writeFileSync(join(top, 'odd', 'project.json'), JSON.stringify({ project: { slug: 'odd', name: 'Odd', model: 'made-up', effort: 'huge', phase: 'live', from: { url: 'javascript:alert(1)' } }, conversations: [], runs: [{ kind: 'prompt', status: 'running', prompt: 'hi', activity: '{"not":"a list"}' }, { kind: 'shell', status: 'success' }] }));
  });
  const { imported } = await importInto(env, odd, 'demo');
  const arrived = env.service.detail(imported[0].id);
  assert.deepEqual([arrived.model, arrived.phase, arrived.runs.length, arrived.runs[0].status, arrived.runs[0].activity], [null, 'build', 1, 'error', []]);
  assert.equal((await env.service.arrival(arrived.id)).was, null);
});

// A database as an older flare0 left it: before effort, the chosen folder and the rest.
function olderInstall(dataDir) {
  const db = new DatabaseSync(join(dataDir, 'appflare.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, status TEXT NOT NULL, error TEXT, repo_full_name TEXT, repo_url TEXT, clone_url TEXT, url TEXT, claude_session_id TEXT, created_at TEXT NOT NULL, last_worked_at TEXT NOT NULL, phase TEXT NOT NULL DEFAULT 'build', wants_d1 INTEGER NOT NULL DEFAULT 0, model TEXT, dev INTEGER NOT NULL DEFAULT 1, head_commit TEXT, pushed_commit TEXT, deployed_commit TEXT, domain TEXT, conversation_id TEXT);
    CREATE TABLE resources (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, cf_id TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, prompt TEXT, status TEXT NOT NULL, output TEXT, started_at TEXT NOT NULL, finished_at TEXT, activity TEXT, conversation_id TEXT, commit_id TEXT);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, claude_session_id TEXT, created_at TEXT NOT NULL);
    PRAGMA user_version = 6;
    INSERT INTO settings VALUES ('cf_token', 'old-cf-secret'), ('web_sessions', 'old-session-secret'), ('push_keys', 'old-push-secret'), ('github_login', 'someone');
    INSERT INTO projects (id, name, slug, status, repo_full_name, url, claude_session_id, created_at, last_worked_at, model, head_commit, pushed_commit, deployed_commit, domain, conversation_id)
      VALUES ('p1', 'Old App', 'old-app', 'ready', 'someone/appflare-old-app', 'https://old.theirs.example', 'aaaaaaaa-1111-4222-8333-444455556666', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'opus', '${'a'.repeat(40)}', '${'a'.repeat(40)}', '${'a'.repeat(40)}', 'old.theirs.example', 'c1'),
             ('p2', 'Half Made', 'half-made', 'creating', NULL, NULL, NULL, '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z', NULL, NULL, NULL, NULL, NULL, 'c2');
    INSERT INTO conversations VALUES ('c1', 'p1', NULL, '2026-11-01T00:00:00.000Z'), ('c2', 'p2', NULL, '2026-11-02T00:00:00.000Z');
    INSERT INTO resources (project_id, type, cf_id, name) VALUES ('p1', 'worker', 'old-app', 'old-app');
    INSERT INTO runs VALUES ('r1', 'p1', 'setup', NULL, 'success', 'Project created.', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:01.000Z', NULL, 'c1', NULL),
                            ('r2', 'p1', 'prompt', 'Say hello', 'success', 'Hello.', '2026-11-01T00:01:00.000Z', '2026-11-01T00:02:00.000Z', '[{"kind":"tool","text":"Reading src/index.js"}]', 'c1', '${'a'.repeat(40)}');
  `);
  db.close();
}
const fingerprint = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => `${file} ${createHash('sha256').update(readFileSync(file)).digest('hex')}`).join('\n');

test('an older flare0 is exported from its data folder without a byte of it changing, and never its settings', async (t) => {
  const old = scratch(t);
  olderInstall(old);
  const dir = join(old, 'projects', 'old-app');
  mkdirSync(join(dir, '.flare0-attachments'), { recursive: true });
  writeFileSync(join(dir, '.flare0-attachments', '1-1-notes.pdf'), 'pdf');
  const claude = join(old, 'claude');
  const folder = join(claude, realpathSync(dir).replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'aaaaaaaa-1111-4222-8333-444455556666.jsonl'), `${JSON.stringify({ type: 'user', cwd: realpathSync(dir), message: { role: 'user', content: 'Say hello' } })}\n`);
  const before = fingerprint(old);

  const out = join(scratch(t), 'old.flare0projects');
  const result = await exportFrom({ dataDir: old, out, transcriptsRoot: claude });
  assert.equal(fingerprint(old), before);
  assert.deepEqual(result.projects.map((entry) => [entry.slug, entry.repo, entry.turns, entry.conversations, entry.attachments]), [['old-app', 'appflare-old-app', 1, 1, 1]]);
  assert.deepEqual(result.skipped.map((entry) => entry.slug), ['half-made']);
  const packed = readFileSync(out);
  for (const secret of ['old-cf-secret', 'old-session-secret', 'old-push-secret', 'someone']) assert.equal(packed.includes(secret), false, secret);

  // And arrives in a current flare0, under whoever has the repository now.
  const there = await makeEnv(t);
  const bare = join(scratch(t), 'appflare-old-app.git');
  const seed = scratch(t);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  writeFileSync(join(seed, 'wrangler.toml'), 'name = "old-app"\nmain = "src/index.js"\nroutes = [{ pattern = "old.theirs.example", custom_domain = true }] # custom domain, managed by Appflare\n');
  execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'add', '-A'], { cwd: seed });
  execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'first'], { cwd: seed });
  execFileSync('git', ['clone', '-q', '--bare', seed, bare]);
  there.state.repos.set('appflare-old-app', { path: bare, private: true });
  const { imported, skipped } = await importInto(there, out, 'Their-Team');
  assert.deepEqual(skipped, []);
  const arrived = there.service.detail(imported[0].id);
  assert.deepEqual([arrived.repo_full_name, arrived.model, arrived.effort, arrived.domain, arrived.url, arrived.runs.length], ['Their-Team/appflare-old-app', 'opus', 'medium', 'old.theirs.example', null, 2]);
  assert.match(imported[0].notes.join(' '), /does not have the last changes/);
  assert.equal(JSON.parse(readFileSync(join(claudeFolder(there, arrived.dir), 'aaaaaaaa-1111-4222-8333-444455556666.jsonl'), 'utf8')).cwd, realpathSync(arrived.dir));
  assert.equal(readFileSync(join(arrived.dir, '.flare0-attachments', '1-1-notes.pdf'), 'utf8'), 'pdf');
  assert.deepEqual((await there.service.arrival(arrived.id)).checks.map((check) => [check.kind, check.state]), [['worker', 'ok'], ['address', 'stuck']]);
});

test('the command line exports an older data folder and lists what a file holds', async (t) => {
  const old = scratch(t);
  olderInstall(old);
  mkdirSync(join(old, 'projects', 'old-app'), { recursive: true });
  const dir = scratch(t);
  const out = join(dir, 'cli.flare0projects');
  const script = fileURLToPath(new URL('../bin/flare0.js', import.meta.url));
  const flare0 = (...args) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', script, ...args], { encoding: 'utf8', env: { ...process.env, FLARE0_DATA_DIR: join(dir, 'data') } });
  const before = fingerprint(old);
  const said = flare0('export', '--from', old, '--out', out, '--claude', join(dir, 'claude'));
  assert.match(said, /Exported 1 project/);
  assert.match(said, /Half Made \(half-made\): It did not finish setting up/);
  assert.equal(fingerprint(old), before);
  assert.throws(() => flare0('export', '--from', old, '--out', out), /already there/);
  assert.match(flare0('import', out, '--list'), /Old App \(old-app\): repository appflare-old-app, 1 message/);
  // Bringing projects in is never what updates an older flare0's data.
  assert.throws(() => flare0('import', out, '--owner', 'acme', '--into', old), /older flare0/);
  assert.equal(fingerprint(old), before);
});

test('Settings moves projects from the Mac itself: export to a file, then bring it in elsewhere', async (t) => {
  const here = await makeEnv(t, { app: true });
  await here.welcome.acceptTerms();
  here.store.setSetting('welcome_done', '1');
  await worked(here, 'Garden');
  const out = join(scratch(t), 'chosen');
  here.state.savedAs = out;
  const serve = async (env) => {
    const server = createApp({ ...env, publicDir: fileURLToPath(new URL('../public', import.meta.url)) });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(() => (server.close(), server.closeAllConnections()));
    const call = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    return { server, call };
  };
  const mac = await serve(here);
  assert.equal((await mac.call('GET', '/transfer')).body.job, null);
  const started = await mac.call('POST', '/transfer/export', { slugs: ['garden'] });
  assert.equal(started.body.job.state, 'running');
  await here.transfer.task;
  const done = (await mac.call('GET', '/transfer')).body.job;
  assert.deepEqual([done.kind, done.state, done.result.file, done.result.projects.length], ['export', 'done', `${out}.flare0projects`, 1]);

  // A phone is not offered any of it.
  const door = await mac.server.door({ password: () => 'pw' });
  t.after(() => door.close());
  const login = await fetch(`http://127.0.0.1:${door.port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }) });
  const phone = await fetch(`http://127.0.0.1:${door.port}/api/transfer`, { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  assert.equal(phone.status, 404);

  const there = await makeEnv(t, { app: true });
  await there.welcome.acceptTerms();
  there.store.setSetting('welcome_done', '1');
  mirror(here, there);
  there.state.orgs = ['acme'];
  there.state.chosenFile = `${out}.flare0projects`;
  const other = await serve(there);
  assert.equal((await other.call('POST', '/transfer/import', { owner: 'acme' })).status, 409);
  const found = (await other.call('POST', '/transfer/open', {})).body;
  assert.deepEqual([found.file, found.owners, found.github, found.projects.map((entry) => [entry.slug, entry.here])], ['chosen.flare0projects', ['demo', 'acme'], true, [['garden', false]]]);
  assert.equal((await other.call('POST', '/transfer/import', { owner: 'acme', slugs: ['garden'] })).status, 202);
  await there.transfer.task;
  const job = (await other.call('GET', '/transfer')).body.job;
  assert.deepEqual([job.kind, job.state, job.result.imported.map((entry) => entry.slug)], ['import', 'done', ['garden']]);
  const id = job.result.imported[0].id;
  assert.equal((await other.call('POST', `/projects/${id}/deploy`)).status, 409);
  assert.deepEqual((await other.call('GET', `/projects/${id}/arrival`)).body.checks.map((check) => check.state), ['ok']);
  assert.equal((await other.call('POST', `/projects/${id}/deploy`, { arrived: true })).status, 202);
  await there.service.idle();
  assert.equal(there.service.detail(id).url, 'https://garden.demo.workers.dev');
  // Cancelling the panel does nothing.
  there.state.fail.choose = true;
  assert.equal((await other.call('POST', '/transfer/open', {})).body.cancelled, true);
});
