import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './db.js';
import { ProjectService } from './projects.js';
import { Health } from './health.js';
import { Awake, LoginItem, MacNotices, ProjectsFolder } from './machine.js';
import { Push } from './push.js';
import { Settings } from './settings.js';
import { Terminals } from './terminal.js';
import { Transfer } from './transfer.js';
import { PhoneAccess } from './phone.js';
import { Previews } from './preview.js';
import { Secrets } from './secrets.js';
import { Welcome } from './welcome.js';
import { exec as realExec, launch as realLaunch } from './util.js';

// `app` is true inside the Mac app, which adds the welcome and phone access; `keychain` is then the
// program that keeps its secrets.
export function createRuntime({ dataDir, dbPath, fetch = globalThis.fetch, exec = realExec, launch = realLaunch, previewHost, sharePreviews = false, liveSessions = true, appDomains = [], repoPrefix = '', transcriptsRoot, log, app = false, appProgram = null, platform = process.platform, skills = null, pretend = false, keychain = null, home, phoneConfirm, front = () => {}, say, version = null }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The database keeps its old file name where one from before the rename is already there.
  const store = new Store(dbPath ?? (existsSync(join(dataDir, 'appflare.db')) ? join(dataDir, 'appflare.db') : join(dataDir, 'flare0.db')));
  store.recoverInterrupted();
  const secrets = new Secrets({ store, exec, keychain });
  const settings = new Settings({ store, fetch, exec, secrets });
  const previews = new Previews({ launch, host: previewHost, share: sharePreviews });
  const terminals = liveSessions && !app ? new Terminals({ exec }) : null;
  const push = new Push({ store, fetch, log });
  // Notifications on the Mac the app is on, beside the ones sent to phones and browsers.
  const notices = app && appProgram ? new MacNotices({ store, exec, program: appProgram, say }) : null;
  const health = new Health({ settings, exec });
  const folder = new ProjectsFolder({ store, dataDir, exec, app, home, platform });
  const service = new ProjectService({ store, settings, dataDir, exec, fetch, previews, terminals, terminalOffered: !app, skills, pretend, folder, health, repoPrefix, appDomains, transcriptsRoot, notify: (message) => (notices?.send(message), push.send(message)), log });
  // `front` brings flare0's own window forward: asked for when a step done in the browser is over.
  const welcome = app ? new Welcome({ store, settings, exec, launch, changed: () => health.reset(), front }) : null;
  // Its way in is made by the web server, which hands it over once it exists.
  const phone = app ? new PhoneAccess({ store, secrets, previews, launch, exec, home, keep: join(dataDir, 'cloudflared'), zoneOf: async (hostname) => (await settings.connections().cf?.zone(hostname)) ?? null, confirm: phoneConfirm, front }) : null;
  // What belongs to the Mac the app is on: opening at login, which only the app itself can
  // switch, and keeping the Mac awake.
  const autostart = app && appProgram ? new LoginItem({ exec, program: appProgram }) : null;
  const awake = app ? new Awake({ store, launch, platform }) : null;
  // Projects written to a file, and brought in from one made by another flare0.
  const transfer = new Transfer({ store, settings, service, exec, transcriptsRoot, dataDir, home, platform, version, log });
  return { store, settings, secrets, service, previews, push, welcome, phone, folder, awake, autostart, health, transfer, notices };
}
