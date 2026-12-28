#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Autostart } from '../src/autostart.js';
import { createFakes } from '../src/demo.js';
import { doctor } from '../src/doctor.js';
import { LookAround } from '../src/lookaround.js';
import { createRuntime } from '../src/runtime.js';
import { createApp } from '../src/server.js';
import { transferCommand } from '../src/transfer.js';
import { Updates } from '../src/updates.js';
import { addressIsPublic, defaultDataDir } from '../src/util.js';

const command = process.argv[2];
if (command === 'doctor') {
  console.log('Checking this machine for what flare0 needs…\n');
  const { ok, lines } = await doctor();
  console.log(lines.join('\n'));
  process.exit(ok ? 0 : 1);
}
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// Projects written to a file, or brought in from one made by another flare0.
if (command === 'export' || command === 'import') process.exit(await transferCommand(command, process.argv.slice(3), { version }));
if (command && !['--demo'].includes(command)) {
  console.log(`Usage:
  flare0           Start flare0 (http://localhost:8788)
  flare0 doctor    Check this machine has what flare0 needs
  flare0 export    Write your projects to a file, to move them to another flare0
  flare0 import    Bring in the projects in such a file (see "flare0 import --help")
  flare0 --demo    Start with Cloudflare, GitHub and Claude simulated

Settings are environment variables; see the README.`);
  process.exit(['--help', '-h', 'help'].includes(command) ? 0 : 1);
}

const demo = command === '--demo';
// What the Mac app listens for on this program's output, to bring its window forward.
const FRONT = 'flare0: bring the window forward';

// Started by the Mac app, which adds the welcome and phone access, opens at login by its own
// means, and keeps secrets in the Keychain.
// With --demo as well, it is the Mac app's welcome and phone access with everything simulated.
const shell = process.env.FLARE0_SHELL === '1';
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8788);
const password = process.env.FLARE0_PASSWORD || null;
// Optional: a username to ask for along with the password.
const username = (password && process.env.FLARE0_USER) || null;
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);

// Running without a password on a network is allowed only when asked for by name.
const openNetwork = !password && process.env.FLARE0_NO_PASSWORD === '1';

if (!loopback && !password && !openNetwork) {
  console.error(`Refusing to listen on ${host} without a password. Set FLARE0_PASSWORD, or FLARE0_NO_PASSWORD=1 if everyone on this network may use flare0.`);
  process.exit(1);
}

// A tunnel gives this machine a public https address, so going without a password has to be asked
// for by name: then the hard-to-guess address is the only thing keeping strangers out.
// FLARE0_TUNNEL=1 opens a quick tunnel with a new random address each start. FLARE0_TUNNEL_NAME runs
// a tunnel you created yourself with cloudflared, which keeps its own domain name.
const tunnelName = process.env.FLARE0_TUNNEL_NAME || null;
const tunnel = process.env.FLARE0_TUNNEL === '1' || !!tunnelName;
if (tunnel && !password && !openNetwork) {
  console.error('FLARE0_TUNNEL puts flare0 on a public address. Set FLARE0_PASSWORD to use it, or FLARE0_NO_PASSWORD=1 to let anyone with the link in.');
  process.exit(1);
}
const openTunnel = tunnel && openNetwork;

const previewHost = loopback ? '127.0.0.1' : '0.0.0.0';
// A live session is an interactive Claude Code that can run commands on this machine, so reaching it
// from other devices is something you switch on deliberately.
// The Mac app has no Terminal mode at all: nothing in it runs commands.
const liveSessions = !shell && ((loopback && !tunnel) || process.env.FLARE0_TERMINAL === '1');
// GitHub repositories are named with this in front of the project name, so they group together.
const repoPrefix = process.env.FLARE0_REPO_PREFIX ?? 'flare0-';
// The domains offered for app addresses, the first one suggested: "apps.example,example.com".
const appDomains = (process.env.FLARE0_DOMAINS ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
if (!/^[A-Za-z0-9._-]*$/.test(repoPrefix)) {
  console.error('FLARE0_REPO_PREFIX may only contain letters, numbers, dots, dashes and underscores.');
  process.exit(1);
}
// Skills that go with every turn Claude takes: in the Mac app, Matt Pocock's, which ship inside it.
const skillsDir = process.env.FLARE0_SKILLS && existsSync(join(process.env.FLARE0_SKILLS, 'skills')) ? process.env.FLARE0_SKILLS : null;
let runtime;
let dataDir;
if (demo) {
  // The pretend Wrangler answers to "npx", so the copy inside the Mac app is left out of it.
  delete process.env.FLARE0_WRANGLER;
  dataDir = mkdtempSync(join(tmpdir(), 'flare0-demo-'));
  const fakes = createFakes(dataDir, { delayMs: 1500, fresh: shell, serve: true });
  runtime = createRuntime({ dataDir, fetch: fakes.fetch, exec: fakes.exec, launch: fakes.launch, repoPrefix, app: shell, appProgram: shell ? 'flare0-app' : null, home: dataDir, phoneConfirm: async () => true, pretend: true, version });
  // The pretend Mac app starts with nothing connected, so its welcome has something to do.
  if (!shell) {
    await runtime.settings.saveCloudflare({ token: 'demo-token' });
    await runtime.settings.saveGithub({ token: 'demo-token' });
  }
  console.log(`Demo mode: Cloudflare, GitHub and Claude are simulated. Data in ${dataDir}`);
} else {
  dataDir = defaultDataDir();
  runtime = createRuntime({ dataDir, previewHost, sharePreviews: tunnel, liveSessions, repoPrefix, appDomains, app: shell, appProgram: (shell && process.env.FLARE0_APP) || null, skills: skillsDir, keychain: (shell && process.env.FLARE0_KEYCHAIN) || null, front: () => console.log(FRONT), version });
  await runtime.secrets.load();
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const shown = loopback ? 'localhost' : (Object.values(networkInterfaces()).flat().find((address) => address.family === 'IPv4' && !address.internal)?.address ?? host);
// A demo is thrown away when it stops, so there is nothing to start again.
const autostart = demo || shell ? null : new Autostart({ dataDir, script: fileURLToPath(import.meta.url) });
// "Look around" on the Mac app's first welcome screen: a demo beside this flare0, which leads back here.
const lookAround = shell && !demo ? new LookAround({ script: fileURLToPath(import.meta.url), back: () => `http://127.0.0.1:${port}/` }) : null;
// Only a released Mac app can update itself; it says so when it starts this program.
const updates = shell && (demo || process.env.FLARE0_UPDATES === '1') ? new Updates({ say: (line) => console.log(line) }) : null;
const server = createApp({ ...runtime, updates, version, autostart: runtime.autostart ?? autostart, password, username, openNetwork, openTunnel, publicDir, lookAround, back: (demo && process.env.FLARE0_BACK) || null });
if (runtime.phone) runtime.phone.door = server.door;
server.listen(port, host, () => {
  console.log(`flare0 is running at http://${shown}:${port}`);
  runtime.phone?.resume();
  runtime.awake?.apply();
  if (openNetwork && !loopback) console.log('No password is set: anyone on this network can use flare0.');
  // Projects still waiting for a GitHub repo or a first deploy catch up now, not at the next settings change.
  if (!demo) setTimeout(() => runtime.service.syncPending(), 3000);
  if (openTunnel) console.log('WARNING: no password on a public address. Anyone who has the link can use flare0 as you.');
});

// A Cloudflare quick tunnel: a public https address with a real certificate that forwards to this
// machine, so a phone can reach flare0 from anywhere. Needs no account.
let tunnelProcess = null;
if (tunnel) {
  const target = `http://127.0.0.1:${port}`;
  tunnelProcess = spawn('cloudflared', tunnelName ? ['tunnel', '--no-autoupdate', 'run', '--url', target, tunnelName] : ['tunnel', '--no-autoupdate', '--url', target], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (tunnelName) console.log(`Running your Cloudflare tunnel "${tunnelName}". It is reachable at the address you routed to it.`);
  let announced = false;
  tunnelProcess.stderr.on('data', (chunk) => {
    const url = String(chunk).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
    if (url && !announced) {
      announced = true;
      console.log('Opening a tunnel…');
      addressIsPublic(url).then((ok) => console.log(ok ? `Secure address for your phone: ${url}` : `The tunnel address never came up: ${url}`));
    }
  });
  tunnelProcess.on('error', () => console.error('Could not start the tunnel: cloudflared was not found. Run "flare0 doctor".'));
  tunnelProcess.on('exit', (code) => {
    if (code) console.error(`The tunnel stopped (cloudflared exited with ${code}).`);
  });
}

function stop() {
  tunnelProcess?.kill();
  lookAround?.stop();
  runtime.welcome?.stopAll();
  runtime.phone?.shutdown();
  runtime.previews.stopAll();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
// Whatever started this flare0 as its own (the Mac app, or a flare0 showing a "look around")
// holds the other end of standard input: when that closes it has gone, however it went, and
// nothing should be left running behind it.
if ((shell && !demo) || process.env.FLARE0_FOLLOW === '1') process.stdin.on('end', stop).on('error', stop).resume();
// The Mac app also says there, a line at a time, what became of an update it was asked to install.
if (shell && !demo && updates) createInterface({ input: process.stdin }).on('line', (line) => updates.heard(line));
