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
  async choose() {
    if (!this.canChoose) throw new HttpError(400, 'Type the path of the folder instead');
    const script = 'POSIX path of (choose folder with prompt "Where should flare0 keep your projects?" default location (path to desktop folder))';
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
