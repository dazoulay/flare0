import http from 'node:http';
import net from 'node:net';
import { statSync } from 'node:fs';
import { addressIsPublic } from './util.js';

// Which folder a path leads to just now: null when there is none. A folder that was removed and
// made again has the same path and is another folder.
const folderAt = (dir) => statSync(dir, { throwIfNoEntry: false })?.ino ?? null;

// A port nothing is listening on, for a preview to run on behind its door.
const anyPort = (host) =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, host, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const portFree = (port, host) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });

// A few lines added to each page of a shared preview, so the frame it is shown in can offer
// back, forward and reload, and show which page is open. A page is in another site's frame, out
// of reach from outside, so it has to do these itself when asked.
const HELPER_PATH = '/__flare0/preview.js';
const HELPER = `(() => {
  if (window.top === window || window.parent !== window.top || window.__flare0) return;
  window.__flare0 = true;
  const nav = window.navigation;
  const tell = () => parent.postMessage({ flare0: 'preview', url: location.href, back: !!(nav && nav.canGoBack), forward: !!(nav && nav.canGoForward) }, '*');
  addEventListener('message', (event) => {
    const go = event.data && event.data.flare0;
    if (go === 'back' && nav && nav.canGoBack) nav.back();
    else if (go === 'forward' && nav && nav.canGoForward) nav.forward();
    else if (go === 'reload') location.reload();
    else if (go === 'hello') tell();
  });
  if (nav) nav.addEventListener('currententrychange', tell);
  addEventListener('pageshow', tell);
  tell();
})();`;
const HELPER_TAG = `<script src="${HELPER_PATH}"></script>`;

// An app may forbid other sites from showing it in a frame, which is right for the app on the
// internet and leaves its preview blank: flare0 shows the preview in a frame, and to the browser
// flare0 is another site. So a preview, and only a preview, does not say it.
function allowFrame(headers) {
  delete headers['x-frame-options'];
  for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
    if (typeof headers[name] !== 'string') continue;
    const policies = headers[name].split(',').map((policy) => policy.split(';').filter((rule) => !/^\s*frame-ancestors(\s|$)/i.test(rule)).join(';'));
    const left = policies.filter((policy) => policy.trim()).join(',');
    if (left) headers[name] = left;
    else delete headers[name];
  }
}

// Whether what an app answers with lets another site show it in a frame, as flare0 would.
export function framable(headers) {
  if (/\b(deny|sameorigin)\b/i.test(headers.get('x-frame-options') ?? '')) return false;
  const rules = (headers.get('content-security-policy') ?? '').split(/[;,]/).map((rule) => rule.trim().split(/\s+/));
  return rules.every(([name, ...sources]) => name.toLowerCase() !== 'frame-ancestors' || sources.includes('*'));
}

// The cookie an app signs someone in with is written for its real address too. Over https, in
// flare0's frame, the preview is another site's page, and a cookie kept to its own site would
// never be stored there: it is allowed in the frame, in a jar of its own. Over plain http on this
// computer a cookie marked for https only is not kept by every browser, so the mark comes off.
function previewCookie(cookie, secure) {
  const [pair, ...rest] = cookie.split(';');
  const is = (pattern) => (part) => pattern.test(part.trim());
  const kept = rest.filter((part) => !is(/^(secure|partitioned)$/i)(part) && !is(/^samesite\s*=/i)(part));
  if (secure) return [pair, ...kept, ' Secure', ' SameSite=None', ' Partitioned'].join(';');
  // These two kinds of name are refused without the mark, so they are left as they are.
  if (/^\s*__(secure|host)-/i.test(pair)) return cookie;
  return [pair, ...kept, ...rest.filter(is(/^samesite\s*=\s*(lax|strict)$/i))].join(';');
}

// Stands between the browser and a preview, at an address of its own. It takes off what would
// keep the preview out of flare0's frame (see allowFrame and previewCookie) and gives pages the
// helper above. `secure` is for a public https address, where the preview itself only knows it
// is served over plain http: an app that redirects to its own address would send the browser to
// http://, which a page loaded over https refuses to show in a frame, so those redirects are put
// back on https. `at` and `bind` are the port and address to listen on.
export function frontDoor(port, host = '127.0.0.1', { secure = true, at = 0, bind = host } = {}) {
  const server = http.createServer((req, res) => {
    if (req.url === HELPER_PATH) return void res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }).end(HELPER);
    const page = req.method === 'GET' && /text\/html/.test(req.headers.accept ?? '');
    const asked = { ...req.headers };
    // A page is asked for uncompressed, so the helper can be written into it.
    if (page) delete asked['accept-encoding'];
    const up = http.request({ host, port, method: req.method, path: req.url, headers: asked }, (answer) => {
      const headers = { ...answer.headers };
      if (secure && headers.location?.startsWith(`http://${req.headers.host}`)) headers.location = `https${headers.location.slice(4)}`;
      allowFrame(headers);
      if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].map((cookie) => previewCookie(cookie, secure));
      if (!page || answer.statusCode !== 200 || !/^text\/html/.test(headers['content-type'] ?? '') || headers['content-encoding']) {
        res.writeHead(answer.statusCode, headers);
        return void answer.pipe(res);
      }
      const parts = [];
      answer.on('data', (part) => parts.push(part));
      answer.on('end', () => {
        const html = Buffer.concat(parts).toString();
        const head = html.match(/<head[^>]*>/i);
        const at = head ? head.index + head[0].length : html.length;
        const body = Buffer.from(html.slice(0, at) + HELPER_TAG + html.slice(at));
        delete headers['transfer-encoding'];
        headers['content-length'] = String(body.length);
        res.writeHead(200, headers);
        res.end(body);
      });
      answer.on('error', () => res.destroy());
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  // Live connections (web sockets) are passed straight through.
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(port, host, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Never what keeps flare0 itself running.
    server.unref();
    server.listen(at, bind, () =>
      resolve({
        port: server.address().port,
        close: () => {
          server.close();
          server.closeAllConnections();
        },
      }),
    );
  });
}

// Where a preview itself listens: on this computer only, behind its doors.
const INNER = '127.0.0.1';
const PROBLEM = /✘ \[ERROR\]|\[ERROR\]|Uncaught |\b\w*Error: /;
const MAX_PROBLEM = 1200;
const SETTLE_MS = 20_000;

// Runs "wrangler dev" for a project so it can be opened before, or without, deploying.
// Previews live only as long as this process: nothing is restored after a restart.
const SHARE_RETRIES = 6;
export class Previews {
  #running = new Map();
  #starting = new Map();
  #gate = Promise.resolve();

  // With `share`, each preview also gets its own public https address through a Cloudflare quick
  // tunnel, so it can be opened from wherever flare0 itself is being used.
  constructor({ launch, host = '127.0.0.1', basePort = 8800, share = false, confirm = addressIsPublic, retryMs = 20_000, front = frontDoor }) {
    this.front = front;
    this.retryMs = retryMs;
    this.confirm = confirm;
    this.launch = launch;
    this.share = share;
    this.host = host;
    this.basePort = basePort;
  }

  status(id) {
    const preview = this.#running.get(id);
    return preview ? { port: preview.port, ready: preview.ready, url: preview.url, problem: preview.problem } : null;
  }

  // Whether a running preview's folder has gone, or been replaced, since it started. Wrangler
  // keeps hold of the folder it was started in, so from then on it can only say that its files
  // are missing, even once the folder is back.
  adrift(id) {
    const preview = this.#running.get(id);
    return !!preview && folderAt(preview.dir) !== preview.folder;
  }

  // The door a preview is opened through on this computer and its network, at the first port
  // that is free. The preview itself runs behind it, on a port only this computer can reach.
  async #door(inner) {
    const taken = new Set([...this.#running.values()].map((preview) => preview.port));
    for (let port = this.basePort; port < this.basePort + 200; port++) {
      if (taken.has(port) || !(await portFree(port, this.host))) continue;
      try {
        return await this.front(inner, INNER, { secure: false, at: port, bind: this.host });
      } catch (err) {
        // Taken between looking and asking: the next one is tried.
        if (err.code !== 'EADDRINUSE') throw err;
      }
    }
    throw new Error('No free port for a preview');
  }

  // Two callers asking at the same moment share one start, so a project never gets two previews.
  start(id, dir) {
    if (this.#running.has(id)) return Promise.resolve(this.status(id));
    if (!this.#starting.has(id)) {
      // One at a time: several wranglers starting in the same moment knock each other over, so the
      // next waits until this one is up or has given up.
      const turn = this.#gate.then(() => this.#start(id, dir));
      this.#gate = turn.then(() => this.#settled(id), () => {});
      this.#starting.set(id, turn.finally(() => this.#starting.delete(id)));
    }
    return this.#starting.get(id);
  }

  // Resolves once a preview is ready, has stopped, or has taken too long to wait for.
  async #settled(id) {
    const preview = this.#running.get(id);
    for (let waited = 0; waited < SETTLE_MS && this.#running.get(id) === preview && preview && !preview.ready; waited += 100) {
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  async #start(id, dir) {
    const inner = await anyPort(INNER);
    const door = await this.#door(inner);
    const preview = { port: door.port, inner, ready: false, url: null, problem: null, handle: null, tunnel: null, door, shared: null, dir, folder: folderAt(dir) };
    this.#running.set(id, preview);
    try {
      preview.handle = this.launch('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(inner), '--ip', INNER], {
        cwd: dir,
        env: { WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: undefined },
        onOutput: (text) => {
          // Wrangler prints build failures and exceptions thrown by the app; the latest is kept so
          // the interface can offer to have it fixed.
          const problem = text.match(PROBLEM);
          if (problem) preview.problem = text.slice(problem.index).trim().slice(0, MAX_PROBLEM);
          if (!/Ready on|localhost:\d+/.test(text) || preview.ready) return;
          preview.ready = true;
          if (this.share && this.#running.get(id) === preview) this.#share(preview);
        },
      });
    } catch (err) {
      this.#running.delete(id);
      door.close();
      throw err;
    }
    preview.handle.exited.then(() => {
      preview.tunnel?.stop();
      preview.shared?.close();
      preview.door.close();
      if (this.#running.get(id) === preview) this.#running.delete(id);
    });
    return this.status(id);
  }

  async #share(preview, attempt = 0) {
    let checking = false;
    try {
      preview.shared ??= await this.front(preview.inner, INNER);
      if (![...this.#running.values()].includes(preview)) return preview.shared.close();
      const tunnel = this.launch('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://${INNER}:${preview.shared.port}`], {
        onOutput: (text) => {
          const address = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
          if (!address || checking) return;
          checking = true;
          // Published only once the address really works; see addressIsPublic.
          this.confirm(address).then((ok) => ok && preview.tunnel === tunnel && (preview.url = address));
        },
      });
      preview.tunnel = tunnel;
      // A tunnel that ends while its preview is still up was refused (too many asked for at once)
      // or dropped later. It is opened again, waiting a little longer each time.
      const alive = () => preview.tunnel === tunnel && [...this.#running.values()].includes(preview);
      tunnel.exited.then(() => {
        if (!alive()) return;
        preview.url = null;
        if (attempt < SHARE_RETRIES) setTimeout(() => alive() && this.#share(preview, attempt + 1), this.retryMs * (attempt + 1) + (preview.port % 10) * (this.retryMs / 10)).unref();
      });
    } catch {}
  }

  // Sharing switched on or off while previews are running, as phone access is in the Mac app:
  // each running preview gets a public address of its own, or gives it up.
  setShare(on) {
    this.share = on;
    for (const preview of this.#running.values()) {
      if (on) {
        if (preview.ready && !preview.tunnel) this.#share(preview);
        continue;
      }
      const tunnel = preview.tunnel;
      preview.tunnel = null;
      tunnel?.stop();
      preview.shared?.close();
      preview.shared = null;
      preview.url = null;
    }
  }

  // Forgets the last problem, once it has been dealt with or dismissed.
  clearProblem(id) {
    const preview = this.#running.get(id);
    if (preview) preview.problem = null;
  }

  stop(id) {
    const preview = this.#running.get(id);
    this.#running.delete(id);
    preview?.tunnel?.stop();
    preview?.shared?.close();
    preview?.door.close();
    preview?.handle?.stop();
  }

  stopAll() {
    for (const id of [...this.#running.keys()]) this.stop(id);
  }
}
