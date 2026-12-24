import { spawn } from 'node:child_process';
import net from 'node:net';

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// "Look around", offered on the first welcome screen: a second flare0 beside the real one, in
// which Claude, GitHub and Cloudflare are imitated and nothing made is kept. It is the demo the
// command line has always had, started here and told where the real flare0 is so it can lead back.
export class LookAround {
  #child = null;
  #url = null;
  #starting = null;

  constructor({ script, back, node = process.execPath }) {
    this.script = script;
    this.back = back;
    this.node = node;
  }

  // Resolves with its address once it is answering. Asking again while it runs gives the same one.
  start() {
    if (this.#url) return Promise.resolve({ url: this.#url });
    this.#starting ??= this.#start().finally(() => (this.#starting = null));
    return this.#starting;
  }

  async #start() {
    const port = await freePort();
    const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), FLARE0_BACK: this.back(), FLARE0_FOLLOW: '1' };
    // The imitation is nobody's real flare0: it has no welcome, no Keychain and no phone access.
    for (const name of ['FLARE0_SHELL', 'FLARE0_KEYCHAIN', 'FLARE0_WRANGLER', 'FLARE0_PASSWORD', 'FLARE0_TUNNEL', 'FLARE0_TUNNEL_NAME', 'FLARE0_DATA_DIR']) delete env[name];
    // It watches its input, which this process holds open, so it can never outlive the real one.
    const child = spawn(this.node, ['--disable-warning=ExperimentalWarning', this.script, '--demo'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = child;
    child.stdin.on('error', () => {});
    try {
      await new Promise((resolve, reject) => {
        let said = '';
        child.stdout.on('data', (chunk) => (said += chunk).includes('flare0 is running') && resolve());
        child.once('error', reject);
        child.once('exit', () => reject(new Error('The look around could not start.')));
        setTimeout(() => reject(new Error('The look around took too long to start.')), 20_000).unref();
      });
    } catch (err) {
      this.stop();
      throw err;
    }
    child.once('exit', () => this.#child === child && ((this.#child = null), (this.#url = null)));
    this.#url = `http://127.0.0.1:${port}/`;
    return { url: this.#url };
  }

  stop() {
    this.#child?.kill('SIGTERM');
    this.#child = null;
    this.#url = null;
  }
}
