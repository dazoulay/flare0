// Whether the three sign-ins flare0 works through still hold. Sign-ins expire on their own
// schedule (a password changed, a token revoked, weeks gone by), and the first the owner would
// otherwise hear of it is a build or a deploy failing. So each one is tried now and then, and one
// that has lapsed is said out loud, with the way to sign in again.

import { HttpError, UpstreamError, exec as realExec } from './util.js';

const CHECK_MS = 10 * 60_000;
// Looked at sooner while something has lapsed, so putting it right shows without a wait.
const LAPSED_MS = 30_000;
// What Claude Code says when its sign-in is what stopped a turn.
const CLAUDE_SIGNED_OUT = /please run \/login|invalid api key|oauth token (?:has )?expired|authentication_error|not logged in|invalid bearer token/i;

// A refusal that means "sign in again", as opposed to a network that is down or a busy service:
// those say nothing about the sign-in, and are left as not known.
const refused = (err, statuses) => (err instanceof UpstreamError && statuses.includes(err.status)) || (err instanceof HttpError && /not signed in/i.test(err.message));

export class Health {
  #known = { claude: null, github: null, cloudflare: null };
  #at = 0;
  #checking = null;
  #refused = false;

  constructor({ settings, exec = realExec, now = () => Date.now() }) {
    this.settings = settings;
    this.exec = exec;
    this.now = now;
  }

  // 'ok', 'expired', or null where nothing is connected or nothing could be learned.
  async #claude() {
    // A turn that was turned away says more than anything that can be asked here.
    if (this.#refused) return 'expired';
    // A pasted key is only proved by using it.
    if (this.settings.ai().mode !== 'subscription') return null;
    try {
      const result = await this.exec('claude', ['auth', 'status'], { timeoutMs: 30_000 });
      return JSON.parse(result.stdout).loggedIn === true ? 'ok' : 'expired';
    } catch {
      return null;
    }
  }

  async #github() {
    const { github } = this.settings.connections();
    if (!github) return null;
    // Asked twice before it is called lapsed. The GitHub CLI may hold a sign-in it renews every few
    // hours, and a renewal that did not go through leaves a token GitHub turns away just once.
    for (let tries = 0; ; tries++) {
      try {
        await github.getUser();
        return 'ok';
      } catch (err) {
        if (!refused(err, [401])) return null;
        if (tries) return 'expired';
      }
    }
  }

  async #cloudflare() {
    const { cf, cfToken } = this.settings.connections();
    if (!cf) return null;
    try {
      // A pasted token can be asked whether it is still good; a sign-in is proved by using it.
      await (cfToken ? cf.verifyToken() : cf.workerExists(''));
      return 'ok';
    } catch (err) {
      return refused(err, [401, 403]) ? 'expired' : null;
    }
  }

  // What a turn of Claude's just showed: it ran, or it was turned away at the door.
  heard(error) {
    const refused = error != null && CLAUDE_SIGNED_OUT.test(String(error));
    if (refused === this.#refused || (error != null && !refused)) return;
    this.#refused = refused;
    this.#known.claude = refused ? 'expired' : 'ok';
  }

  // Something was just signed in to or set up again, so everything is looked at afresh.
  reset() {
    this.#refused = false;
    this.#at = 0;
  }

  // The last known state, looked at again when it is old. Never throws.
  async check({ fresh = false } = {}) {
    const lapsed = Object.values(this.#known).includes('expired');
    if (fresh || !this.#at || this.now() - this.#at > (lapsed ? LAPSED_MS : CHECK_MS)) {
      this.#checking ??= Promise.all([this.#claude(), this.#github(), this.#cloudflare()])
        .then(([claude, github, cloudflare]) => {
          this.#known = { claude, github, cloudflare };
          this.#at = this.now();
        })
        .catch(() => {})
        .finally(() => (this.#checking = null));
      await this.#checking;
    }
    return { ...this.#known };
  }
}
