import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class UpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// The folder flare0 keeps its data in. An install from before the rename keeps its data where it
// is: moving project folders would cut their Claude conversations loose, since Claude Code files
// those by folder.
export function defaultDataDir(env = process.env, home = homedir()) {
  const before = join(home, '.appflare');
  return env.FLARE0_DATA_DIR ?? (existsSync(before) && !existsSync(join(home, '.flare0')) ? before : join(home, '.flare0'));
}

export function slugify(name) {
  return String(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
}

export function stripAnsi(text) {
  return String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

export function tail(text, max = 2000) {
  const clean = stripAnsi(text).trim();
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

// In the Mac app Wrangler ships inside it, and FLARE0_WRANGLER names its program. Every caller
// still asks for "npx wrangler", as the command-line version runs it; here that becomes the copy
// inside the app, run with the Node this server runs on.
export function command(cmd, args, env = process.env) {
  const at = args[0] === '--yes' ? 1 : 0;
  if (cmd === 'npx' && env.FLARE0_WRANGLER && /^wrangler(@|$)/.test(args[at] ?? '')) return [process.execPath, [env.FLARE0_WRANGLER, ...args.slice(at + 1)]];
  return [cmd, args];
}

// `signal` ends the command early; the result then carries `aborted: true`. With `feed`, the
// command's input is left open after `input` and handed over as { write, end }, so more can be
// said to it while it runs; whoever takes it must end it. `timeoutMs` ends a command that takes
// longer than that altogether; `quietMs` ends one that has written nothing for that long, however
// long it has been at work, and the result then carries `quiet: true`.
export function exec(cmd, args, { cwd, env = {}, input, timeoutMs, quietMs, onStdout, signal, feed } = {}) {
  return new Promise((resolve, reject) => {
    const merged = { ...process.env };
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    const child = spawn(...command(cmd, args), { cwd, env: merged, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let wentQuiet = false;
    let quiet = null;
    const heard = () => {
      if (!quietMs) return;
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        wentQuiet = true;
        child.kill('SIGTERM');
      }, quietMs);
    };
    heard();
    child.stdout.on('data', (chunk) => {
      heard();
      stdout += chunk;
      onStdout?.(String(chunk));
    });
    child.stderr.on('data', (chunk) => {
      heard();
      stderr += chunk;
    });
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, timeoutMs)
      : null;
    const abort = () => child.kill('SIGTERM');
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      clearTimeout(quiet);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(quiet);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) resolve({ code: 1, stdout, stderr, aborted: true });
      else if (wentQuiet) resolve({ code: 1, stdout, stderr: `${stderr}\nNothing was heard from it for ${Math.round(quietMs / 1000)}s`, quiet: true });
      else if (timedOut) resolve({ code: 1, stdout, stderr: `${stderr}\nTimed out after ${Math.round(timeoutMs / 1000)}s` });
      else resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    if (!feed) return void child.stdin.end(input ?? '');
    child.stdin.write(input ?? '');
    feed({ write: (text) => child.stdin.writable && child.stdin.write(text), end: () => child.stdin.end() });
  });
}

// Starts a long-running command in its own process group, so stop() also ends whatever it spawned.
// With `input`, the program can also be typed to, through the `write` that comes back.
export function launch(cmd, args, { cwd, env = {}, onOutput = () => {}, input = false } = {}) {
  const merged = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  const child = spawn(...command(cmd, args), { cwd, env: merged, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true });
  // A program that has gone must not take flare0 with it when it is typed to.
  child.stdin?.on('error', () => {});
  child.stdout.on('data', (chunk) => onOutput(stripAnsi(chunk)));
  child.stderr.on('data', (chunk) => onOutput(stripAnsi(chunk)));
  const exited = new Promise((resolve) => {
    child.on('close', resolve);
    child.on('error', resolve);
  });
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {}
  };
  const write = (text) => child.stdin?.writable && child.stdin.write(text);
  return { stop, exited, write };
}

// Waits until a newly made tunnel address exists for the whole internet, then resolves true.
// A quick tunnel announces its address before the name is published, and a device that looks the
// name up too early remembers that it does not exist. So the name is checked here through
// DNS-over-HTTPS, which leaves this network's own resolver untouched, and only then handed out.
// Asking even this way too early gets "no such name" remembered for a minute, so it waits before the
// first look and keeps trying for longer than that.
export async function addressIsPublic(url, { fetch = globalThis.fetch, tries = 30, firstMs = 5000, pauseMs = 5000, settleMs = 3000 } = {}) {
  const name = new URL(url).hostname;
  const has = async (type) => {
    try {
      const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${name}&type=${type}`, { headers: { accept: 'application/dns-json' } });
      return ((await res.json()).Answer ?? []).length > 0;
    } catch {
      return false;
    }
  };
  await new Promise((done) => setTimeout(done, firstMs));
  for (let attempt = 0; attempt < tries; attempt++) {
    if ((await has('A')) && (await has('AAAA'))) {
      await new Promise((done) => setTimeout(done, settleMs));
      return true;
    }
    await new Promise((done) => setTimeout(done, pauseMs));
  }
  return false;
}
