// How flare0 sits on the computer it runs on: whether the Mac app opens when the Mac starts,
// whether the Mac is kept awake, and which folder new projects are made in.

import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { HttpError } from './util.js';

// Opening at login is the system's own switch for the Mac app, the one in System Settings. Only
// the app itself may flip it, so the server asks the app: `flare0 login-item status|on|off`.
export class LoginItem {
  constructor({ exec, program }) {
    this.exec = exec;
    this.program = program;
  }

  async status() {
    try {
      const result = await this.exec(this.program, ['login-item', 'status'], { timeoutMs: 15_000 });
      if (result.code !== 0) return { available: false, on: false };
      return { available: true, on: result.stdout.trim() === 'on' };
    } catch {
      return { available: false, on: false };
    }
  }

  async set(on) {
    let result;
    try {
      result = await this.exec(this.program, ['login-item', on ? 'on' : 'off'], { timeoutMs: 15_000 });
    } catch {
      result = { code: 1 };
    }
    if (result.code !== 0) throw new HttpError(400, 'macOS did not let flare0 change that. Move flare0 to the Applications folder, open it from there and try again.');
    return this.status();
  }
}

// What the Mac app listens for on the server's output: a notification to show, as one line with
// the message after it, and the person having switched notifications on.
const NOTIFY = 'flare0: notify';
const ALLOW = 'flare0: allow notifications';

// Notifications on the Mac itself, shown by macOS under flare0's name when Claude has a question,
// has finished, or has stopped with a problem. Off until switched on in Settings, since macOS
// asks the person to allow them. The app shows them; `say` is how it is told, and `program` is the
// app itself, asked what macOS allows: "yes", "no", or "ask" while the person has not answered.
export class MacNotices {
  constructor({ store, exec, program, say = (line) => console.log(line) }) {
    Object.assign(this, { store, exec, program, say });
  }

  get on() {
    return this.store.getSetting('mac_notices') === '1';
  }

  async status() {
    let allowed = null;
    try {
      const result = await this.exec(this.program, ['notifications', 'status'], { timeoutMs: 15_000 });
      if (result.code === 0 && ['yes', 'no', 'ask'].includes(result.stdout.trim())) allowed = result.stdout.trim();
    } catch {}
    return { available: allowed !== null, on: this.on, allowed };
  }

  async set(on) {
    this.store.setSetting('mac_notices', on ? '1' : '0');
    if (on) this.say(ALLOW);
    return this.status();
  }

  // Shows one, if they are on. Whether flare0 is the app in front, where a notification would
  // only repeat what is on screen, is for the app to say.
  send({ kind = '', title = 'flare0', body = '', url = '', tag = '' }) {
    if (!this.on) return false;
    const message = { kind, title, body, url, tag };
    for (const key of Object.keys(message)) message[key] = String(message[key]).replace(/\s+/g, ' ').slice(0, 400);
    this.say(`${NOTIFY} ${Buffer.from(JSON.stringify(message)).toString('base64')}`);
    return true;
  }

  // Opens the Mac's own settings at Notifications, where flare0 can be allowed again.
  async openSettings() {
    await this.exec('open', ['x-apple.systempreferences:com.apple.Notifications-Settings.extension'], { timeoutMs: 15_000 }).catch(() => {});
    return { ok: true };
  }
}

// Keeps the Mac from going to sleep by itself while flare0 runs, so a build carries on and the
// phone still gets an answer. On unless switched off. caffeinate holds off sleep only while the
// Mac is on power, and ends with flare0; closing the lid still puts the Mac to sleep.
export class Awake {
  #holding = null;

  constructor({ store, launch, platform = process.platform }) {
    this.store = store;
    this.launch = launch;
    this.available = platform === 'darwin';
  }

  status() {
    return { available: this.available, on: this.available && this.store.getSetting('keep_awake') !== '0' };
  }

  // Makes what is running match the setting. Called as flare0 starts, and after every change.
  apply() {
    const { on } = this.status();
    if (on && !this.#holding) {
      try {
        this.#holding = this.launch('caffeinate', ['-s', '-w', String(process.pid)]);
        const mine = this.#holding;
        mine.exited?.then(() => this.#holding === mine && (this.#holding = null));
      } catch {
        this.#holding = null;
      }
    } else if (!on && this.#holding) {
      this.#holding.stop();
      this.#holding = null;
    }
    return this.status();
  }

  set(on) {
    if (!this.available) throw new HttpError(400, 'Keeping the computer awake is not available on this system');
    this.store.setSetting('keep_awake', on ? '1' : '0');
    return this.apply();
  }

  stop() {
    this.#holding?.stop();
    this.#holding = null;
  }
}

// The folder new projects are made in, each in a folder of its own named after the project.
// Projects that already exist stay where they are: Claude files its conversations by folder, so
// moving one would cut it loose from its history.
export class ProjectsFolder {
  constructor({ store, dataDir, exec, app = false, home = homedir(), platform = process.platform }) {
    this.store = store;
    this.exec = exec;
    this.home = home;
    this.before = join(dataDir, 'projects');
    // What the Mac app proposes: somewhere a person will find again.
    this.suggested = app ? join(home, 'Desktop', 'flare0') : this.before;
    this.canChoose = platform === 'darwin';
  }

  current() {
    return this.store.getSetting('projects_dir') || this.before;
  }

  status() {
    return { path: this.current(), suggested: this.suggested, chosen: !!this.store.getSetting('projects_dir'), choose: this.canChoose, home: this.home };
  }

  set(path) {
    path = String(path ?? '').trim();
    if (path === '~' || path.startsWith('~/')) path = join(this.home, path.slice(1));
    if (!path || !isAbsolute(path)) throw new HttpError(400, 'Give the whole path of a folder, such as ~/Desktop/flare0');
    // Two paths run together, as when a file is dropped on the field: the folder it names would be made, in a place nobody meant.
    if (path.includes('~/')) throw new HttpError(400, 'That looks like two paths run together: it has a ~ in the middle. Clear the field and type the folder again, or choose it.');
    path = resolve(path);
    try {
      mkdirSync(path, { recursive: true });
      if (!statSync(path).isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
      accessSync(path, constants.R_OK | constants.W_OK);
    } catch (err) {
      if (err.code === 'ENOTDIR' || err.code === 'EEXIST') throw new HttpError(400, 'That is a file, not a folder. Pick a folder.');
      throw new HttpError(400, 'flare0 is not allowed to use that folder. Allow it in System Settings, under Privacy & Security, Files and Folders, or pick another folder.');
    }
    this.store.setSetting('projects_dir', path);
    return this.status();
  }

  // Shows the Mac's own folder chooser, on the Mac's screen. Null when it was cancelled.
  async choose(what = 'projects') {
    if (!this.canChoose) throw new HttpError(400, 'Type the path of the folder instead');
    // One of two fixed questions: where new projects go, or where a project that was moved is now.
    const ask = what === 'project' ? 'Where is this project\'s folder now?' : 'Where should flare0 keep your projects?';
    const script = `POSIX path of (choose folder with prompt "${ask}" default location (path to desktop folder))`;
    let result;
    try {
      result = await this.exec('osascript', ['-e', script], { timeoutMs: 10 * 60_000 });
    } catch {
      return { path: null };
    }
    const path = result.code === 0 ? result.stdout.trim().replace(/(.)\/$/, '$1') : '';
    return { path: path || null };
  }
}
