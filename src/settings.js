import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORTS, MODELS } from './claude.js';
import { Cloudflare } from './cloudflare.js';
import { GitHub } from './github.js';
import { Secrets } from './secrets.js';
import { HttpError, UpstreamError, exec as realExec } from './util.js';

const AI_MODES = ['subscription', 'api_key'];
const WRANGLER_TOKEN_MS = 5 * 60_000;
const GH_TOKEN_MS = 3 * 60_000;
// What the GitHub CLI says when there is no sign-in to use, in its older and newer wording.
const GH_SIGNED_OUT = /no oauth token|not logged in|has expired|gh auth login/i;

async function rejecting(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof UpstreamError) throw new HttpError(400, err.message);
    throw err;
  }
}

export class Settings {
  constructor({ store, fetch = globalThis.fetch, exec = realExec, secrets = new Secrets({ store }) }) {
    this.store = store;
    // Pasted tokens: in the database on the command line, in the Keychain in the Mac app.
    this.secrets = secrets;
    this.fetch = fetch;
    this.exec = exec;
  }

  // Asks the GitHub CLI for its token each time, so it never lands in our database. One ask at a
  // time, and given minutes rather than seconds: a sign-in of the kind that runs out is renewed by
  // this very command, and a renewal cut short can lose the sign-in altogether.
  #asking = null;

  #cliToken() {
    return (this.#asking ??= this.#askCli().finally(() => (this.#asking = null)));
  }

  async #askCli() {
    const hint = 'Install the GitHub CLI and run "gh auth login", or paste a token instead.';
    let result;
    try {
      result = await this.exec('gh', ['auth', 'token'], { timeoutMs: GH_TOKEN_MS });
    } catch {
      throw new HttpError(400, `The GitHub CLI (gh) was not found. ${hint}`);
    }
    const token = result.stdout.trim();
    if (result.code === 0 && token) return token;
    // Only its own word for it means signed out. Anything else (no answer in time, a renewal that
    // could not reach GitHub) says nothing about the sign-in.
    if (GH_SIGNED_OUT.test(result.stderr)) throw new HttpError(400, `The GitHub CLI is not signed in. ${hint}`);
    throw new HttpError(503, 'The GitHub sign-in could not be read just now. Try again in a moment.');
  }

  // Asks Wrangler for its sign-in token, which it refreshes itself. Kept in memory for a few minutes
  // because each ask starts a process; never written to the database.
  #wrangler = { token: null, at: 0 };

  async #wranglerToken() {
    if (this.#wrangler.token && Date.now() - this.#wrangler.at < WRANGLER_TOKEN_MS) return this.#wrangler.token;
    const hint = 'Run "npx wrangler login" on this machine, or paste an API token instead.';
    let result;
    try {
      result = await this.exec('npx', ['--yes', 'wrangler@4', 'auth', 'token'], { timeoutMs: 60_000, env: { CLOUDFLARE_API_TOKEN: undefined, WRANGLER_SEND_METRICS: 'false' } });
    } catch {
      throw new HttpError(400, `Wrangler could not be started (is npx installed?). ${hint}`);
    }
    const token = result.stdout.trim().split('\n').at(-1)?.trim();
    if (result.code !== 0 || !token || /\s/.test(token)) throw new HttpError(400, `Wrangler is not signed in. ${hint}`);
    this.#wrangler = { token, at: Date.now() };
    return token;
  }

  #cloudflareSource() {
    if (this.store.getSetting('cf_source') === 'wrangler') return 'wrangler';
    return this.secrets.get('cf_token') ? 'token' : null;
  }

  #githubSource() {
    if (this.store.getSetting('github_source') === 'cli') return 'cli';
    return this.secrets.get('github_token') ? 'token' : null;
  }

  // Never includes a secret: the browser only learns whether each one is set.
  summary() {
    const { store } = this;
    return {
      cloudflare: {
        configured: !!this.#cloudflareSource(),
        source: this.#cloudflareSource(),
        accountId: store.getSetting('cf_account_id'),
        accountName: store.getSetting('cf_account_name'),
      },
      github: { configured: !!this.#githubSource(), source: this.#githubSource(), login: store.getSetting('github_login') },
      ai: { mode: store.getSetting('ai_mode') ?? 'subscription', apiKeySet: !!this.secrets.get('anthropic_api_key') },
      defaults: this.defaults(),
    };
  }

  // The model and the effort a new project starts with. An empty model leaves the choice to Claude Code.
  defaults() {
    return { model: this.store.getSetting('default_model') ?? DEFAULT_MODEL, effort: this.store.getSetting('default_effort') ?? DEFAULT_EFFORT };
  }

  saveDefaults({ model, effort } = {}) {
    if (model !== undefined) {
      model = String(model ?? '').trim();
      if (model && !MODELS.includes(model)) throw new HttpError(400, 'Unknown model');
      this.store.setSetting('default_model', model);
    }
    if (effort !== undefined) {
      if (!EFFORTS.includes(effort)) throw new HttpError(400, 'Unknown effort');
      this.store.setSetting('default_effort', effort);
    }
    return this.defaults();
  }

  async saveCloudflare({ token, accountId, source } = {}) {
    const wrangler = source === 'wrangler';
    if (wrangler) this.#wrangler = { token: null, at: 0 };
    token = wrangler ? await this.#wranglerToken() : String(token ?? '').trim();
    accountId = String(accountId ?? '').trim() || null;
    if (!token) throw new HttpError(400, 'Enter a Cloudflare API token');
    const cf = new Cloudflare({ token, accountId, fetch: this.fetch });
    // A Wrangler sign-in is not an API token, so there is nothing to verify: listing accounts proves it works.
    if (!wrangler) await rejecting(cf.verifyToken());
    let accountName = null;
    if (!accountId) {
      const accounts = await rejecting(cf.listAccounts());
      if (accounts.length !== 1) {
        throw new HttpError(400, `This sign-in can see ${accounts.length} accounts. Enter the account ID to use.`);
      }
      accountId = accounts[0].id;
      accountName = accounts[0].name;
    }
    else if (wrangler) await rejecting(cf.workerExists(''));
    this.store.setSetting('cf_source', wrangler ? 'wrangler' : 'token');
    await this.secrets.set('cf_token', wrangler ? '' : token);
    this.store.setSetting('cf_account_id', accountId);
    this.store.setSetting('cf_account_name', accountName ?? '');
  }

  // The accounts a Wrangler sign-in can see, for choosing between them when there are several.
  async wranglerAccounts() {
    this.#wrangler = { token: null, at: 0 };
    return rejecting(new Cloudflare({ token: await this.#wranglerToken(), fetch: this.fetch }).listAccounts());
  }

  async saveGithub({ token, source } = {}) {
    const cli = source === 'cli';
    token = cli ? await this.#cliToken() : String(token ?? '').trim();
    if (!token) throw new HttpError(400, 'Enter a GitHub token');
    const user = await rejecting(new GitHub({ token, fetch: this.fetch }).getUser());
    this.store.setSetting('github_source', cli ? 'cli' : 'token');
    await this.secrets.set('github_token', cli ? '' : token);
    this.store.setSetting('github_login', user.login);
    this.store.setSetting('github_user_id', user.id);
  }

  saveAi({ mode, apiKey } = {}) {
    if (!AI_MODES.includes(mode)) throw new HttpError(400, 'Choose "subscription" or "api_key"');
    const key = String(apiKey ?? '').trim();
    if (mode === 'api_key' && !key && !this.secrets.get('anthropic_api_key')) {
      throw new HttpError(400, 'Enter an Anthropic API key');
    }
    this.store.setSetting('ai_mode', mode);
    // Refused at once when something is wrong; what is returned only waits for the key to be put away.
    return key ? this.secrets.set('anthropic_api_key', key) : Promise.resolve();
  }

  ai() {
    const mode = this.store.getSetting('ai_mode') ?? 'subscription';
    return { mode, apiKey: mode === 'api_key' ? this.secrets.get('anthropic_api_key') : null };
  }

  // Whatever is connected right now. Nothing here is required to start a project:
  // a missing GitHub or Cloudflare connection only delays saving or deploying.
  connections() {
    const { store } = this;
    const cfSource = this.#cloudflareSource();
    // With a Wrangler sign-in, Wrangler deploys with its own login, so no token is handed to it.
    const cfToken = cfSource === 'token' ? this.secrets.get('cf_token') : undefined;
    const source = this.#githubSource();
    const stored = this.secrets.get('github_token');
    const githubToken = source === 'cli' ? () => this.#cliToken() : async () => stored;
    const accountId = store.getSetting('cf_account_id');
    const login = store.getSetting('github_login');
    return {
      cf: cfSource ? new Cloudflare({ token: cfToken ?? (() => this.#wranglerToken()), accountId, fetch: this.fetch }) : null,
      github: source ? new GitHub({ token: githubToken, fetch: this.fetch }) : null,
      cfToken,
      accountId,
      githubToken,
      identity: source
        ? { name: login, email: `${store.getSetting('github_user_id')}+${login}@users.noreply.github.com` }
        : { name: 'flare0', email: 'flare0@localhost' },
    };
  }

  cloudflare() {
    const { cf } = this.connections();
    if (!cf) throw new HttpError(400, 'Connect Cloudflare in Settings first');
    return cf;
  }
}
