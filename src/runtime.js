import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './db.js';
import { ProjectService } from './projects.js';
import { Push } from './push.js';
import { Settings } from './settings.js';
import { Terminals } from './terminal.js';
import { PhoneAccess } from './phone.js';
import { Previews } from './preview.js';
import { Secrets } from './secrets.js';
import { Welcome } from './welcome.js';
import { exec as realExec, launch as realLaunch } from './util.js';

// `app` is true inside the Mac app, which adds the welcome and phone access; `keychain` is then the
// program that keeps its secrets.
export function createRuntime({ dataDir, dbPath, fetch = globalThis.fetch, exec = realExec, launch = realLaunch, previewHost, sharePreviews = false, liveSessions = true, appDomains = [], repoPrefix = '', transcriptsRoot, log, app = false, skills = null, keychain = null, home, phoneConfirm }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The database keeps its old file name where one from before the rename is already there.
  const store = new Store(dbPath ?? (existsSync(join(dataDir, 'appflare.db')) ? join(dataDir, 'appflare.db') : join(dataDir, 'flare0.db')));
  store.recoverInterrupted();
  const secrets = new Secrets({ store, exec, keychain });
  const settings = new Settings({ store, fetch, exec, secrets });
  const previews = new Previews({ launch, host: previewHost, share: sharePreviews });
  const terminals = liveSessions && !app ? new Terminals({ exec }) : null;
  const push = new Push({ store, fetch, log });
  const service = new ProjectService({ store, settings, dataDir, exec, previews, terminals, terminalOffered: !app, skills, repoPrefix, appDomains, transcriptsRoot, notify: (message) => push.send(message), log });
  const welcome = app ? new Welcome({ store, settings, exec, launch }) : null;
  // Its way in is made by the web server, which hands it over once it exists.
  const phone = app ? new PhoneAccess({ store, secrets, previews, launch, exec, home, confirm: phoneConfirm }) : null;
  return { store, settings, secrets, service, previews, push, welcome, phone };
}
