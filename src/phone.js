import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HttpError, addressIsPublic, exec as realExec, launch as realLaunch } from './util.js';

const JOIN_MS = 10 * 60_000;
const RETRY_MS = 15_000;
const FRESH_MS = 15 * 60_000;
const MAX_RETRIES = 5;
const QUICK_ADDRESS = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

// The domain a permission from Cloudflare is for, by its id there, read from the file cloudflared
// keeps it in. Null when the file is not one this can read.
function allowedZone(cert) {
  try {
    const body = readFileSync(cert, 'utf8').split('\n').filter((line) => line && !line.startsWith('-----')).join('');
    return JSON.parse(Buffer.from(body, 'base64').toString('utf8')).zoneID ?? null;
  } catch {
    return null;
  }
}

// Whether cloudflared said it pointed exactly this name at the tunnel. Allowed on another domain
// only, it makes the name there instead (app.mine.example.other.example) and calls that success.
const pointedAt = (said, hostname) => new RegExp(`(?<![a-z0-9.-])${hostname.replaceAll('.', '\\.')}(?![a-z0-9-]|\\.[a-z0-9])`, 'i').test(said);

// A password a person can read off one screen and type on another: four groups of letters and
// digits, none of which look like each other.
function readablePassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('')).join('-');
}

// Phone access in the Mac app: using flare0 on a phone while it runs on the Mac. Switching it on
// opens a second way in to the same flare0, one that always asks for a password, and a Cloudflare
// tunnel that leads only to that door. The window on the Mac keeps using the first door, so
// nothing changes there, and nothing that arrives through the tunnel can skip the password.
export class PhoneAccess {
  #state = 'off'; // 'off' | 'starting' | 'on' | 'failed'
  #url = null;
  #error = null;
  #door = null;
  #tunnel = null;
  #awake = null;
  #joins = new Map(); // code -> when it stops working
  #setup = null; // a lasting address being set up: { state, step, url, error, handle }
  #retries = 0;

  // `door` makes the password-asking way in (see createApp). `confirm` waits until a quick
  // address really works for the whole internet before it is shown.
  // `keep` is a folder of flare0's own for the permission Cloudflare gives cloudflared, so that
  // one this computer already has for some other domain is neither used nor touched. `zoneOf`
  // says which domain of the person's Cloudflare account a name belongs to, when that is known.
  constructor({ store, secrets, door, previews = null, launch = realLaunch, exec = realExec, confirm = addressIsPublic, home = homedir(), keep = join(home, '.flare0', 'cloudflared'), zoneOf = async () => null, retryMs = RETRY_MS, front = () => {} }) {
    Object.assign(this, { store, secrets, door, previews, launch, exec, confirm, home, keep, zoneOf, retryMs, front });
  }

  get #cert() {
    return join(this.keep, '.cloudflared', 'cert.pem');
  }

  // The start of a cloudflared command about a tunnel made under flare0's own permission.
  get #own() {
    return ['tunnel', '--origincert', this.#cert];
  }

  // The same for the tunnel in use, which an earlier flare0 may have made under the permission
  // this computer already had.
  #mine(...rest) {
    return this.store.getSetting('phone_cert') === 'own' ? [...this.#own, ...rest] : ['tunnel', ...rest];
  }

  get password() {
    return this.secrets.get('phone_password');
  }

  get lasting() {
    const hostname = this.store.getSetting('phone_hostname');
    const tunnel = this.store.getSetting('phone_tunnel');
    return hostname && tunnel ? { hostname, tunnel } : null;
  }

  // A lasting address made in the last few minutes. The internet's directory of names (DNS)
  // learns a new name place by place, so for a while some phones cannot find it yet.
  get #fresh() {
    const made = Number(this.store.getSetting('phone_hostname_at'));
    return !!this.lasting && made > 0 && Date.now() - made < FRESH_MS;
  }

  // What the Mac's own window is told. The password is in it, so this is never sent to a phone.
  status() {
    const setup = this.#setup && { state: this.#setup.state, step: this.#setup.step, url: this.#setup.url, error: this.#setup.error };
    return { state: this.#state, url: this.#url, error: this.#error, password: this.password, lasting: this.lasting?.hostname ?? null, fresh: this.#fresh, setup };
  }

  // Comes back on by itself when flare0 starts, if it was on when flare0 stopped.
  async resume() {
    if (this.store.getSetting('phone_on') === '1') await this.turnOn().catch(() => {});
  }

  async turnOn() {
    if (this.#state === 'starting' || this.#state === 'on') return this.status();
    if (!this.password) await this.secrets.set('phone_password', readablePassword());
    this.store.setSetting('phone_on', '1');
    this.#retries = 0;
    await this.#open();
    return this.status();
  }

  async #open() {
    this.#state = 'starting';
    this.#url = null;
    this.#error = null;
    try {
      this.#door ??= await this.door({ password: () => this.password, redeem: (code) => this.redeem(code) });
    } catch (err) {
      return this.#fail(`Phone access could not start: ${err.message}`);
    }
    const target = `http://127.0.0.1:${this.#door.port}`;
    const { lasting } = this;
    let checking = false;
    let tunnel;
    try {
      tunnel = this.launch('cloudflared', lasting ? this.#mine('--no-autoupdate', 'run', '--url', target, lasting.tunnel) : ['tunnel', '--no-autoupdate', '--url', target], {
        onOutput: (text) => {
          if (this.#tunnel !== tunnel || this.#state !== 'starting') return;
          if (lasting) {
            // A lasting address is already known; it works once the tunnel has connected. One
            // made a moment ago is first waited for, so the code shown leads somewhere. If the
            // wait runs out it is shown anyway: the name may be known to all but the one asked.
            if (!/Registered tunnel connection/.test(text) || checking) return;
            const address = `https://${lasting.hostname}`;
            if (!this.#fresh) return this.#ready(address);
            checking = true;
            this.confirm(address).then(() => this.#tunnel === tunnel && this.#state === 'starting' && this.#ready(address));
            return;
          }
          const address = text.match(QUICK_ADDRESS)?.[0];
          if (!address || checking) return;
          checking = true;
          this.confirm(address).then((ok) => {
            if (this.#tunnel !== tunnel) return;
            if (ok) this.#ready(address);
            else this.#fail('The address for your phone never came up. Check this Mac is online, then switch phone access on again.');
          });
        },
      });
    } catch (err) {
      return this.#fail(`Phone access could not start: ${err.message}`);
    }
    this.#tunnel = tunnel;
    // The Mac must be awake to answer the phone. caffeinate holds off sleep only while on power,
    // and lets go by itself if flare0 stops without saying so.
    try {
      this.#awake ??= this.launch('caffeinate', ['-s', '-w', String(process.pid)]);
    } catch {}
    this.previews?.setShare(true);
    // A tunnel that ends while phone access is on was dropped; it is opened again a few times.
    tunnel.exited.then(() => {
      if (this.#tunnel !== tunnel) return;
      this.#tunnel = null;
      this.#url = null;
      if (this.#retries++ < MAX_RETRIES) {
        this.#state = 'starting';
        setTimeout(() => this.#state === 'starting' && !this.#tunnel && this.#open(), this.retryMs * this.#retries).unref();
      } else this.#fail('The connection for your phone keeps dropping. Check this Mac is online, then switch phone access on again.');
    });
  }

  #ready(url) {
    this.#state = 'on';
    this.#url = url;
    this.#retries = 0;
  }

  #fail(message) {
    this.#close();
    this.#state = 'failed';
    this.#error = message;
  }

  #close() {
    const tunnel = this.#tunnel;
    this.#tunnel = null;
    tunnel?.stop();
    this.#awake?.stop();
    this.#awake = null;
    this.#door?.close();
    this.#door = null;
    this.#url = null;
    this.#joins.clear();
    this.previews?.setShare(false);
  }

  turnOff() {
    this.store.setSetting('phone_on', '0');
    this.#close();
    this.#state = 'off';
    this.#error = null;
    return this.status();
  }

  // Stops everything without forgetting that phone access was on, for when flare0 itself stops.
  shutdown() {
    this.#setup?.handle?.stop();
    this.#close();
  }

  // The address to put in the code on the Mac's screen. It carries a one-time pass, good for ten
  // minutes, so the phone that scans it is signed in without typing the password.
  joinLink() {
    if (this.#state !== 'on') throw new HttpError(409, 'Phone access is not on');
    const now = Date.now();
    for (const [code, until] of this.#joins) if (until <= now) this.#joins.delete(code);
    const code = randomBytes(16).toString('hex');
    this.#joins.set(code, now + JOIN_MS);
    return { link: `${this.#url}/#join=${code}`, url: this.#url };
  }

  redeem(code) {
    const until = this.#joins.get(String(code ?? ''));
    if (!until) return false;
    this.#joins.delete(String(code));
    return until > Date.now();
  }

  // Changing the password signs every phone out, since each was let in under the old one.
  async setPassword(password) {
    password = String(password ?? '').trim();
    if (password.length < 8) throw new HttpError(400, 'Use at least 8 characters');
    await this.secrets.set('phone_password', password);
    return this.status();
  }

  async #cloudflared(args, timeoutMs = 60_000) {
    let result;
    try {
      result = await this.exec('cloudflared', args, { timeoutMs });
    } catch (err) {
      throw new Error(err.code === 'ENOENT' ? 'cloudflared was not found' : err.message);
    }
    const said = `${result.stdout}\n${result.stderr}`;
    if (result.code !== 0) throw new Error(said.trim().split('\n').at(-1)?.replace(/^.*?(ERR|error)\s*/i, '').slice(0, 300) || 'cloudflared failed');
    return said;
  }

  // Gives phone access an address that stays the same: a name on a domain in the person's own
  // Cloudflare account. Three steps, each done by cloudflared: let it act on that domain (a page
  // in the browser, once), make a tunnel, and point the name at it.
  setLasting(hostname) {
    hostname = String(hostname ?? '').trim().toLowerCase();
    if (!HOSTNAME.test(hostname)) throw new HttpError(400, 'Enter an address like flare0.example.com');
    if (this.#setup?.state === 'running') throw new HttpError(409, 'An address is already being set up');
    const setup = { state: 'running', step: 'allow', url: null, error: null, handle: null };
    this.#setup = setup;
    this.#makeLasting(hostname, setup).then(
      () => this.#setup === setup && (this.#setup = null),
      (err) => {
        if (this.#setup !== setup) return;
        setup.state = 'failed';
        setup.error = err.message;
      },
    );
    return this.status();
  }

  async #makeLasting(hostname, setup) {
    // The domain the name is on, when the person's Cloudflare account can say. A permission
    // flare0 holds for another domain is of no use here, so it is asked for again.
    const zone = await this.zoneOf(hostname).catch(() => null);
    const wrong = () => zone && allowedZone(this.#cert) && allowedZone(this.#cert) !== zone.id;
    const domain = zone?.name ?? hostname.split('.').slice(-2).join('.');
    if (existsSync(this.#cert) && wrong()) rmSync(this.#cert, { force: true });
    if (!existsSync(this.#cert)) {
      let said = '';
      // cloudflared writes the permission under the home folder it is told of: flare0's own,
      // which has to be there already.
      mkdirSync(this.keep, { recursive: true, mode: 0o700 });
      setup.handle = this.launch('cloudflared', ['tunnel', 'login'], {
        env: { HOME: this.keep },
        onOutput: (text) => {
          said = (said + text).slice(-4000);
          setup.url ??= said.match(/https:\/\/dash\.cloudflare\.com\/argotunnel\S+/)?.[0] ?? null;
        },
      });
      await setup.handle.exited;
      setup.handle = null;
      if (this.#setup !== setup) return;
      // Ended before it had a page to show, cloudflared says why on its last line.
      if (!existsSync(this.#cert) && !setup.url) throw new Error(`Cloudflare's page could not be opened${said.trim() ? `: ${said.trim().split('\n').at(-1).replace(/^.*?(ERR|error)\s*/i, '').slice(0, 300)}` : '. Try again.'}`);
      if (!existsSync(this.#cert)) throw new Error('Cloudflare was not given permission. Try again, and press Authorize on the page that opens.');
      // The person is on Cloudflare's page in the browser. The code to scan is back in flare0.
      this.front();
      if (wrong()) {
        rmSync(this.#cert, { force: true });
        throw new Error(`Another domain than ${domain} was chosen on Cloudflare's page. Try again, and choose ${domain} there.`);
      }
    }
    setup.step = 'make';
    setup.url = null;
    const name = `flare0-${randomBytes(4).toString('hex')}`;
    await this.#cloudflared([...this.#own, 'create', name]);
    try {
      const routed = await this.#cloudflared([...this.#own, 'route', 'dns', name, hostname]);
      // Only reached when the account could not say which domain the name is on: the name was
      // made on the domain that was allowed instead. The permission is dropped, to be asked for again.
      if (!pointedAt(routed, hostname)) {
        rmSync(this.#cert, { force: true });
        const stray = routed.toLowerCase().match(new RegExp(`${hostname.replaceAll('.', '\\.')}[a-z0-9.-]*`))?.[0];
        throw new Error(`Cloudflare was given permission for another domain than ${domain}. Try again, and choose ${domain} on the page that opens.${stray ? ` The name ${stray} was made on the other domain, and can be removed in Cloudflare.` : ''}`);
      }
    } catch (err) {
      await this.#cloudflared([...this.#own, 'delete', '-f', name]).catch(() => {});
      throw new Error(/already exists/i.test(err.message) ? `${hostname} is already in use on your domain. Choose another name.` : err.message);
    }
    const before = this.lasting && this.#mine('delete', '-f', this.lasting.tunnel);
    this.store.setSetting('phone_tunnel', name);
    this.store.setSetting('phone_hostname', hostname);
    this.store.setSetting('phone_hostname_at', String(Date.now()));
    this.store.setSetting('phone_cert', 'own');
    if (before) await this.#cloudflared(before).catch(() => {});
    await this.#restart();
  }

  // Gives up on an address being set up, leaving the one in use as it is.
  cancelSetup() {
    this.#setup?.handle?.stop();
    this.#setup = null;
    return this.status();
  }

  // Goes back to an address that changes. The name stays in the domain's records, pointing
  // nowhere, until it is removed in Cloudflare.
  async removeLasting() {
    const remove = this.lasting && this.#mine('delete', '-f', this.lasting.tunnel);
    this.#setup?.handle?.stop();
    this.#setup = null;
    this.store.setSetting('phone_tunnel', '');
    this.store.setSetting('phone_hostname', '');
    await this.#restart();
    if (remove) await this.#cloudflared(remove).catch(() => {});
    return this.status();
  }

  async #restart() {
    if (this.#state === 'off') return;
    const tunnel = this.#tunnel;
    this.#tunnel = null;
    tunnel?.stop();
    this.#retries = 0;
    await this.#open();
  }
}
