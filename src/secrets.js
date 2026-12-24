import { exec as realExec } from './util.js';

// The things that must never be shown again once typed: pasted tokens and the phone access
// password. Everything else flare0 remembers is an ordinary setting.
export const SECRETS = ['cf_token', 'github_token', 'anthropic_api_key', 'phone_password'];

// Where secrets are kept. On the command line that is the database, as it always was. In the Mac
// app it is the macOS Keychain, reached through the app's own program (`keychain`), which is the
// only thing the Keychain will hand them to. They are read once, at the start, so the rest of
// flare0 can ask for one without waiting.
export class Secrets {
  #held = new Map();

  constructor({ store, exec = realExec, keychain = null }) {
    this.store = store;
    this.exec = exec;
    this.keychain = keychain;
  }

  async #helper(action, name, input) {
    const result = await this.exec(this.keychain, ['keychain', action, name], { input, timeoutMs: 20_000 });
    // 44 is the helper saying there is nothing under that name.
    if (result.code === 44) return null;
    if (result.code !== 0) throw new Error(`The Keychain could not be used: ${(result.stderr || result.stdout).trim() || `code ${result.code}`}`);
    return result.stdout;
  }

  // Reads every secret from the Keychain. One left in the database by an earlier version is moved
  // across, and its place in the database emptied.
  async load() {
    if (!this.keychain) return;
    for (const name of SECRETS) {
      let value = (await this.#helper('get', name)) || null;
      const before = this.store.getSetting(name);
      if (before) {
        if (!value) await this.#helper('set', name, (value = before));
        this.store.setSetting(name, '');
      }
      if (value) this.#held.set(name, value);
    }
  }

  get(name) {
    return (this.keychain ? this.#held.get(name) : this.store.getSetting(name)) || null;
  }

  // Takes effect at once for whoever asks next; in the Mac app the Keychain is written behind it.
  async set(name, value) {
    value = String(value ?? '');
    if (!this.keychain) return void this.store.setSetting(name, value);
    if (value) this.#held.set(name, value);
    else this.#held.delete(name);
    await this.#helper(value ? 'set' : 'delete', name, value || undefined);
  }
}
