import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './db.js';
import { ProjectService } from './projects.js';
import { Push } from './push.js';
import { Settings } from './settings.js';
import { Terminals } from './terminal.js';
import { Previews } from './preview.js';
import { exec as realExec, launch as realLaunch } from './util.js';

export function createRuntime({ dataDir, dbPath, fetch = globalThis.fetch, exec = realExec, launch = realLaunch, previewHost, sharePreviews = false, liveSessions = true, appDomains = [], repoPrefix = '', transcriptsRoot, log }) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The database keeps its old file name where one from before the rename is already there.
  const store = new Store(dbPath ?? (existsSync(join(dataDir, 'appflare.db')) ? join(dataDir, 'appflare.db') : join(dataDir, 'flare0.db')));
  store.recoverInterrupted();
  const settings = new Settings({ store, fetch, exec });
  const previews = new Previews({ launch, host: previewHost, share: sharePreviews });
  const terminals = liveSessions ? new Terminals({ exec }) : null;
  const push = new Push({ store, fetch, log });
  const service = new ProjectService({ store, settings, dataDir, exec, previews, terminals, repoPrefix, appDomains, transcriptsRoot, notify: (message) => push.send(message), log });
  return { store, settings, service, previews, push };
}
