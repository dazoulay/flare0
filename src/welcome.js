import { HttpError, exec as realExec, launch as realLaunch } from './util.js';

// Anthropic's own installer for Claude Code. flare0 may not ship Claude Code inside the Mac app,
// so the welcome fetches it from its maker.
const INSTALL = 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash';
const CLAUDE_CHECK_MS = 8_000;
// Which revision of TERMS.md this copy asks the owner to agree to. Raise it whenever the terms
// change, and the owner is asked again.
const TERMS_VERSION = '2';
const DOMAIN_CHECK_MS = 10_000;

const SIGN_INS = {
  // Claude's page hands the browser back to this Mac. Where that fails, the page shows a code
  // instead, which is typed to the sign-in here.
  claude: { cmd: 'claude', args: ['auth', 'login'], input: true, failed: 'Claude did not finish signing in. Press the button to try again.', refused: 'Claude did not accept that code. Each try has a code of its own: press the button to start again, then paste the new code.' },
  // A sign-in that does not run out. The kind that does is renewed every few hours, signs out any
  // older GitHub CLI on the same Mac, and can be lost when a renewal is cut short.
  github: { cmd: 'gh', args: ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https', '--no-expiring'], failed: 'GitHub did not finish connecting. Press the button to try again.' },
  cloudflare: { cmd: 'npx', args: ['--yes', 'wrangler@4', 'login'], failed: 'Cloudflare did not finish connecting. Press the button to try again.' },
};

// The Mac app's first-run setup. Each step is one action taken somewhere else (an installer, a
// page in the browser), so the work here is starting that action, saying what it needs from the
// person (a page to open, a code to type), and noticing by itself when it is done.
export class Welcome {
  #jobs = new Map(); // step -> { state: 'running' | 'failed' | 'choose', url, code, error, accounts, handle }
  #claude = { at: 0, installed: false, signedIn: false };
  #domains = { at: 0, names: [] };

  constructor({ store, settings, exec = realExec, launch = realLaunch, changed = () => {}, front = () => {} }) {
    // Told whenever a sign-in has just been made, here or again later from Settings.
    this.changed = changed;
    this.front = front;
    this.store = store;
    this.settings = settings;
    this.exec = exec;
    this.launch = launch;
  }

  // Until the welcome has been finished once, and the terms of use agreed to, no project can be made.
  needed() {
    return this.store.getSetting('welcome_done') !== '1' || this.#agreed() !== TERMS_VERSION;
  }

  // The revision of the terms of use the owner agreed to, if any. It is kept as "revision when".
  #agreed() {
    return this.store.getSetting('terms_accepted')?.split(' ')[0] ?? null;
  }

  // Whether Claude Code is on this Mac and signed in. Asking starts a program, so the answer is
  // kept for a few seconds while it is still "no", and for good once it is "yes".
  async #checkClaude(fresh = false) {
    const known = this.#claude;
    if (!fresh && known.at && (known.signedIn || Date.now() - known.at < CLAUDE_CHECK_MS)) return known;
    let installed = true;
    let signedIn = false;
    try {
      const result = await this.exec('claude', ['auth', 'status'], { timeoutMs: 30_000 });
      signedIn = JSON.parse(result.stdout).loggedIn === true;
    } catch (err) {
      if (err.code === 'ENOENT') installed = false;
    }
    return (this.#claude = { at: Date.now(), installed, signedIn });
  }

  async #checkDomains(connected) {
    if (!connected) return [];
    if (Date.now() - this.#domains.at < DOMAIN_CHECK_MS) return this.#domains.names;
    let names = this.#domains.names;
    try {
      names = await this.settings.cloudflare().zones();
    } catch {}
    this.#domains = { at: Date.now(), names };
    return names;
  }

  #job(step) {
    const job = this.#jobs.get(step);
    return job ? { state: job.state, url: job.url, code: job.code, error: job.error, accounts: job.accounts } : null;
  }

  async status() {
    const claude = await this.#checkClaude();
    const { cloudflare, github, ai } = this.settings.summary();
    const domains = await this.#checkDomains(cloudflare.configured);
    return {
      needed: this.needed(),
      // Whether the owner has agreed to the terms of use, which setting up starts with.
      terms: this.#agreed() === TERMS_VERSION,
      // An earlier revision was agreed to, and the terms have changed since.
      termsChanged: this.#agreed() !== null && this.#agreed() !== TERMS_VERSION,
      // Set up before the terms came with flare0: only the agreement is still to do.
      returning: this.store.getSetting('welcome_done') === '1',
      claude: {
        installed: claude.installed,
        // An API key stands in for signing in, but Claude Code itself is needed either way.
        ready: claude.installed && (ai.mode === 'api_key' ? ai.apiKeySet : claude.signedIn),
        mode: ai.mode,
        install: this.#job('install'),
        job: this.#job('claude'),
      },
      github: { connected: github.configured, login: github.login, job: this.#job('github') },
      cloudflare: { connected: cloudflare.configured, account: cloudflare.accountName || cloudflare.accountId, job: this.#job('cloudflare') },
      domain: { domains, skipped: this.store.getSetting('welcome_domain') === 'skipped' },
    };
  }

  // Fetches Claude Code with Anthropic's installer.
  install() {
    if (this.#jobs.get('install')?.state === 'running') return;
    const job = { state: 'running', error: null };
    this.#jobs.set('install', job);
    this.exec('bash', ['-c', INSTALL], { timeoutMs: 15 * 60_000 })
      .then(async (result) => {
        const { installed } = await this.#checkClaude(true);
        if (installed) return void this.#jobs.delete('install');
        job.state = 'failed';
        job.error = `Claude Code could not be installed. Check your internet connection and try again.${result.code ? ` (${(result.stderr || result.stdout).trim().split('\n').at(-1)?.slice(0, 200) ?? ''})` : ''}`;
      })
      .catch((err) => {
        job.state = 'failed';
        job.error = `Claude Code could not be installed: ${err.message}`;
      });
  }

  // Starts one of the three sign-ins. Each opens, or asks for, a page in the browser and ends by
  // itself once the person has agreed there.
  signIn(step) {
    const signIn = SIGN_INS[step];
    if (!signIn) throw new HttpError(404, 'Not found');
    if (this.#jobs.get(step)?.state === 'running') return;
    const job = { state: 'running', url: null, code: null, error: null, accounts: null, handle: null };
    this.#jobs.set(step, job);
    let said = '';
    const failed = (message) => {
      if (this.#jobs.get(step) !== job) return;
      job.state = 'failed';
      job.error = message;
    };
    try {
      job.handle = this.launch(signIn.cmd, signIn.args, {
        env: { WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: undefined, GH_TOKEN: undefined, GITHUB_TOKEN: undefined },
        input: !!signIn.input,
        onOutput: (text) => {
          said = (said + text).slice(-6000);
          // GitHub gives a short code to type on its page; the others give only a page.
          // Its wording has changed between versions of gh: "one-time code: ABCD-1234", then "One-time code (ABCD-1234)".
          job.code ??= said.match(/one-time code\W{1,3}([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1] ?? null;
          job.url ??= said.match(/https:\/\/(?:github\.com\/login\/device|claude\.(?:ai|com)\/\S*oauth\S*|dash\.cloudflare\.com\/oauth2\/\S+)/)?.[0] ?? null;
        },
      });
    } catch {
      return failed(signIn.failed);
    }
    job.handle.exited.then(async () => {
      // Stopped on purpose, or replaced by a new try.
      if (this.#jobs.get(step) !== job) return;
      try {
        await this.#finish(step, job);
      } catch (err) {
        failed(err instanceof HttpError && err.friendly ? err.message : job.typed && signIn.refused ? signIn.refused : signIn.failed);
      }
    });
  }

  // The code Claude's page shows when it could not hand the browser back to this Mac.
  enterCode(code) {
    const job = this.#jobs.get('claude');
    const text = String(code ?? '').trim();
    if (job?.state !== 'running') throw new HttpError(400, 'Press the button to sign in to Claude first');
    if (!text || text.length > 2000 || /\s/.test(text)) throw new HttpError(400, 'Paste the code exactly as the Claude page shows it');
    job.typed = true;
    job.handle.write(`${text}\n`);
  }

  // What the sign-in achieved is asked of the tool itself, not read from how it ended.
  async #finish(step, job) {
    if (step === 'claude') {
      if (!(await this.#checkClaude(true)).signedIn) throw new Error('not signed in');
      await this.settings.saveAi({ mode: 'subscription' });
    } else if (step === 'github') {
      await this.settings.saveGithub({ source: 'cli' });
    } else {
      try {
        await this.settings.saveCloudflare({ source: 'wrangler' });
      } catch (err) {
        if (!/can see \d+ accounts/.test(err.message)) throw err;
        // More than one Cloudflare account, or none yet: the person picks, or finishes signing up.
        const accounts = await this.settings.wranglerAccounts();
        if (!accounts.length) throw Object.assign(new HttpError(400, 'This Cloudflare sign-in has no account yet. Finish creating it on the Cloudflare page, confirm your email address, then try again.'), { friendly: true });
        this.front();
        job.state = 'choose';
        job.accounts = accounts.map(({ id, name }) => ({ id, name }));
        return;
      }
    }
    this.#jobs.delete(step);
    this.changed();
    // The person is in the browser, where they agreed. The next thing to do is back in flare0.
    this.front();
  }

  async chooseAccount(id) {
    const job = this.#jobs.get('cloudflare');
    if (job?.state !== 'choose' || !job.accounts.some((account) => account.id === id)) throw new HttpError(400, 'Choose one of the accounts listed');
    await this.settings.saveCloudflare({ source: 'wrangler', accountId: id });
    this.store.setSetting('cf_account_name', job.accounts.find((account) => account.id === id).name);
    this.#jobs.delete('cloudflare');
    this.changed();
  }

  // The other way to connect Claude: paying per use with a key from the Anthropic console.
  async useKey(apiKey) {
    if (!String(apiKey ?? '').trim()) throw new HttpError(400, 'Enter an Anthropic API key');
    await this.settings.saveAi({ mode: 'api_key', apiKey });
    this.cancel('claude');
    this.changed();
  }

  cancel(step) {
    const job = this.#jobs.get(step);
    this.#jobs.delete(step);
    job?.handle?.stop();
  }

  // Kept with the version agreed to and when, so it can be shown if it is ever asked.
  acceptTerms() {
    if (this.#agreed() !== TERMS_VERSION) this.store.setSetting('terms_accepted', `${TERMS_VERSION} ${new Date().toISOString()}`);
  }

  skipDomain() {
    this.store.setSetting('welcome_domain', 'skipped');
  }

  // Ends the welcome, once everything it asks for is there.
  async finish() {
    const status = await this.status();
    if (!status.terms) throw new HttpError(400, 'Agree to the terms of use first');
    if (!status.claude.ready || !status.github.connected || !status.cloudflare.connected) throw new HttpError(400, 'Finish connecting Claude, GitHub and Cloudflare first');
    this.store.setSetting('welcome_done', '1');
    return { ...status, needed: false };
  }

  stopAll() {
    for (const step of [...this.#jobs.keys()]) this.cancel(step);
  }
}
