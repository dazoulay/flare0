// Starting flare0 when the computer starts: a launcher that repeats how this copy was started, and
// the small file the system reads at sign-in to run it. Nothing is running in the background that
// was not already; switching it off deletes both files.

import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { HttpError } from './util.js';

// Quoted so a shell reads the value back exactly, whatever it contains.
const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
const xml = (text) => String(text).replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
// The settings this copy was started with, and where its tools (git, claude, wrangler) are found.
const kept = (name) => name === 'PATH' || name === 'HOST' || name === 'PORT' || name === 'CLAUDE_CONFIG_DIR' || name.startsWith('FLARE0_');

export class Autostart {
  constructor({ dataDir, script, node = process.execPath, env = process.env, platform = process.platform, home = homedir() }) {
    this.launcher = join(dataDir, 'start.sh');
    this.log = join(dataDir, 'flare0.log');
    this.command = [node, '--disable-warning=ExperimentalWarning', script];
    this.env = Object.entries(env).filter(([name, value]) => kept(name) && value !== undefined);
    // Where each system looks for things to run at sign-in.
    this.entry = { darwin: join(home, 'Library', 'LaunchAgents', 'app.flare0.plist'), linux: join(home, '.config', 'autostart', 'flare0.desktop') }[platform] ?? null;
    this.platform = platform;
  }

  status() {
    if (!this.entry) return { available: false, on: false };
    return { available: true, on: existsSync(this.entry) && existsSync(this.launcher) };
  }

  set(on) {
    if (!this.entry) throw new HttpError(400, 'Starting with the computer is not available on this system');
    if (!on) {
      rmSync(this.entry, { force: true });
      rmSync(this.launcher, { force: true });
      return this.status();
    }
    const lines = ['#!/bin/sh', '# Written by flare0. Turn off "Start when this computer starts" in Settings to remove it.', ...this.env.map(([name, value]) => `export ${name}=${quote(value)}`), `exec ${this.command.map(quote).join(' ')} >> ${quote(this.log)} 2>&1`];
    // It can hold the sign-in password, so only this user may read it.
    writeFileSync(this.launcher, `${lines.join('\n')}\n`, { mode: 0o700 });
    chmodSync(this.launcher, 0o700);
    mkdirSync(dirname(this.entry), { recursive: true });
    writeFileSync(this.entry, this.platform === 'darwin' ? this.#plist() : this.#desktop());
    return this.status();
  }

  #plist() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>app.flare0</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(this.launcher)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
  }

  #desktop() {
    return `[Desktop Entry]\nType=Application\nName=flare0\nExec=/bin/sh "${this.launcher.replace(/["\\$`]/g, '\\$&')}"\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`;
  }
}
