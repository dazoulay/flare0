import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakes } from '../src/demo.js';
import { createRuntime } from '../src/runtime.js';

// With `app`, it is flare0 as the Mac app runs it, with the welcome and phone access; with
// `fresh` as well, on a Mac where nothing is installed or signed in yet.
export async function makeEnv(t, { connect = true, app = false, fresh = false, skills = null } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'flare0-test-'));
  const fakes = createFakes(dataDir, { fresh });
  const logged = [];
  // How many times flare0 asked for its own window to come forward.
  const fronts = [];
  // What flare0 told the Mac app on its output, such as a notification to show.
  const said = [];
  const runtime = createRuntime({ say: (line) => said.push(line), front: () => fronts.push(Date.now()), dataDir, dbPath: ':memory:', fetch: fakes.fetch, exec: fakes.exec, launch: fakes.launch, transcriptsRoot: join(dataDir, 'claude-projects'), log: (err) => logged.push(err), app, appProgram: app ? 'flare0-app' : null, platform: app ? 'darwin' : process.platform, skills, home: dataDir, phoneConfirm: async () => !fakes.state.fail.confirm });
  // Projects default to dev mode; most tests exercise deploying, so they opt out unless they say otherwise.
  const create = runtime.service.create.bind(runtime.service);
  runtime.service.create = (input = {}) => create({ dev: false, ...input });
  if (connect) {
    await runtime.settings.saveCloudflare({ token: 'cf-secret' });
    await runtime.settings.saveGithub({ token: 'gh-secret' });
  }
  t.after(async () => {
    await runtime.service.idle();
    runtime.welcome?.stopAll();
    runtime.phone?.shutdown();
    runtime.previews.stopAll();
    runtime.store.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { ...runtime, ...fakes, dataDir, logged, fronts, said };
}

export function remoteLog(env, slug) {
  const { path } = env.state.repos.get(slug);
  return execFileSync('git', ['--git-dir', path, 'log', '--format=%s|%an|%ae', 'main'], { encoding: 'utf8' })
    .trim()
    .split('\n');
}

export function remoteFile(env, slug, file) {
  const { path } = env.state.repos.get(slug);
  return execFileSync('git', ['--git-dir', path, 'show', `main:${file}`], { encoding: 'utf8' });
}

export function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}
