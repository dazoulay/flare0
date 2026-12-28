import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { HttpError, UpstreamError } from './util.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
};
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const IP_ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])$/i;
const COOKIE = 'flare0_session';
const MAX_BODY = 1_000_000;
const MAX_UPLOAD = 60_000_000; // a prompt with files attached
const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const SESSION_DAYS = 30;

// Returned by a route that has already written its own response.
const RAW = Symbol('raw');

const digest = (text) => createHash('sha256').update(String(text)).digest();

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit) {
  let size = 0;
  const chunks = [];
  // Keep reading past the limit without storing: stopping early would reset the connection before the 413 arrives.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
    else if (size > limit * 20) throw new HttpError(413, 'Request body too large');
  }
  if (size > limit) throw new HttpError(413, 'Request body too large');
  return Buffer.concat(chunks);
}

async function readJson(req, limit = MAX_BODY) {
  const raw = await readBody(req, limit);
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw new HttpError(400, 'Expected a JSON object');
}

function sessionCookie(req) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE) return value;
  }
  return null;
}

// Signed-in devices, remembered across restarts so each one signs in once. Only a hash of each
// cookie is stored, and changing the password signs every device out.
// `password` is asked for each time, since phone access in the Mac app can change it while running.
function sessionStore(store, password, KEY = 'web_sessions') {
  let saved = null;
  const current = () => {
    const owner = digest(password() ?? '').toString('hex');
    if (saved?.owner === owner) return saved;
    saved = { owner, sessions: {} };
    try {
      const loaded = JSON.parse(store?.getSetting(KEY) ?? 'null');
      if (loaded?.owner === owner) saved = loaded;
    } catch {}
    return saved;
  };
  const hash = (token) => digest(token).toString('hex');
  return {
    has: (token) => !!token && current().sessions[hash(token)] > Date.now(),
    add(token) {
      const saved = current();
      const nowMs = Date.now();
      for (const [key, expires] of Object.entries(saved.sessions)) if (expires <= nowMs) delete saved.sessions[key];
      saved.sessions[hash(token)] = nowMs + SESSION_DAYS * 86_400_000;
      store?.setSetting(KEY, JSON.stringify(saved));
    },
  };
}

// `welcome`, `phone` and `lookAround` exist only in the Mac app. `back` is set in a "look around"
// copy: the address of the real flare0 it was started from.
export function createApp({ service, settings, transfer = null, notices = null, updates = null, version = null, push = null, autostart = null, awake = null, folder = null, health = null, store = null, password = null, username = null, openNetwork = false, openTunnel = false, publicDir, welcome = null, phone = null, lookAround = null, back = null }) {
  const root = resolve(publicDir);
  // A way in, and who it lets through. The first is the one flare0 was started with. The Mac app
  // can open a second for phones (see `door` below), which always asks for a password and cannot
  // reach what belongs to the Mac itself: the welcome and the phone access switch.
  const main = { local: true, password: () => password, username, openNetwork, openTunnel, redeem: null, sessions: sessionStore(store, () => password), failures: [] };
  const authed = (req, way) => !way.password() || way.sessions.has(sessionCookie(req));

  function guard(req, way) {
    const { openNetwork, openTunnel } = way;
    const password = way.password();
    const host = req.headers.host ?? '';
    // Without a password, a web page elsewhere must not be able to reach this server through the
    // browser (DNS rebinding). Such a page can only arrive under a domain name, so only this
    // machine's own names are accepted, plus bare IP addresses when the network is opened up.
    const name = host.replace(/:\d+$/, '');
    // A tunnel opened without a password is reached under its own address, and only that kind.
    const tunnelled = openTunnel && name.endsWith('.trycloudflare.com');
    if (!password && !LOOPBACK.has(name) && !(openNetwork && IP_ADDRESS.test(name)) && !tunnelled) throw new HttpError(403, 'Forbidden host');
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      let originHost = null;
      try {
        originHost = new URL(req.headers.origin).host;
      } catch {}
      if (originHost !== host) throw new HttpError(403, 'Cross-origin request blocked');
    }
  }

  async function login(req, res, way) {
    const { username } = way;
    const password = way.password();
    const nowMs = Date.now();
    way.failures = way.failures.filter((at) => nowMs - at < LOGIN_WINDOW_MS);
    if (way.failures.length >= MAX_LOGIN_FAILURES) throw new HttpError(429, 'Too many attempts. Try again later.');
    const body = await readJson(req);
    // A phone that scanned the code on the Mac's screen brings a one-time pass instead of the password.
    const joined = typeof body.join === 'string' && !!way.redeem?.(body.join);
    // Both are always compared, so a wrong name takes as long to refuse as a wrong password.
    const nameOk = !username || timingSafeEqual(digest(String(body.username ?? '').trim().toLowerCase()), digest(username.toLowerCase()));
    const passwordOk = !!password && timingSafeEqual(digest(body.password ?? ''), digest(password));
    if (!joined && (!nameOk || !passwordOk)) {
      way.failures.push(nowMs);
      throw new HttpError(401, typeof body.join === 'string' ? 'That code has been used or has run out. Scan a new one.' : username ? 'Wrong username or password' : 'Wrong password');
    }
    const token = randomBytes(32).toString('hex');
    way.sessions.add(token);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure}`);
    return { ok: true };
  }

  async function api(req, res, url, way) {
    const [, , a, b, c, extra] = url.pathname.split('/');
    const method = req.method;
    // Every answer to someone signed in says which flare0 gave it, so that a page left open
    // across an update can tell it is behind and load itself again.
    if (version && authed(req, way)) res.setHeader('X-Flare0-Version', version);
    // What belongs to the Mac itself is offered only through the Mac's own way in.
    const mac = way.local;
    if (extra === undefined) {
      if (a === 'session' && method === 'GET' && !b) {
        return {
          authRequired: !!way.password(),
          authenticated: authed(req, way),
          username: !!(way.password() && way.username),
          // Only said where it applies: in the Mac app's own window, and in a "look around" copy.
          ...(mac && (welcome || phone) ? { welcome: !!welcome?.needed(), phone: !!phone } : {}),
          ...(back ? { lookAround: back } : {}),
          // Which flare0 this is, shown beside its name to whoever is signed in.
          ...(version && authed(req, way) ? { version } : {}),
          // A signed-in phone is told the address that never changes, when there is one, so it
          // can tell whether it is on it: only then is an icon on its Home Screen worth making.
          ...(!mac && phone && authed(req, way) ? { permanent: phone.lasting?.hostname ?? null } : {}),
        };
      }
      if (a === 'login' && method === 'POST' && !b) return login(req, res, way);
      if (!authed(req, way)) throw new HttpError(401, 'Sign in required');

      // The Mac app's first-run setup: what is done, and starting each thing that is not.
      if (a === 'welcome' && welcome && mac) {
        if (!b && method === 'GET') return welcome.status();
        if (b === 'install' && !c && method === 'POST') welcome.install();
        else if (b === 'signin' && c && method === 'POST') welcome.signIn(c);
        else if (b === 'signin' && c && method === 'DELETE') welcome.cancel(c);
        else if (b === 'account' && !c && method === 'PUT') await welcome.chooseAccount((await readJson(req)).id);
        else if (b === 'key' && !c && method === 'PUT') await welcome.useKey((await readJson(req)).apiKey);
        else if (b === 'code' && !c && method === 'PUT') welcome.enterCode((await readJson(req)).code);
        else if (b === 'skip-domain' && !c && method === 'POST') welcome.skipDomain();
        else if (b === 'terms' && !c && method === 'POST') welcome.acceptTerms();
        else if (b === 'finish' && !c && method === 'POST') return welcome.finish();
        else if (b === 'look-around' && !c && lookAround && method === 'POST') return lookAround.start();
        else if (b === 'look-around' && !c && lookAround && method === 'DELETE') lookAround.stop();
        else throw new HttpError(404, 'Not found');
        return welcome.status();
      }

      // Phone access in the Mac app: the switch, the code to scan, the password and the address.
      if (a === 'phone' && phone && mac) {
        if (!b && method === 'GET') return phone.status();
        if (!b && method === 'PUT') return (await readJson(req)).on === true ? phone.turnOn() : phone.turnOff();
        if (b === 'join' && !c && method === 'POST') return phone.joinLink();
        if (b === 'password' && !c && method === 'PUT') return phone.setPassword((await readJson(req)).password);
        if (b === 'address' && !c && method === 'PUT') return phone.setLasting((await readJson(req)).hostname);
        if (b === 'address' && !c && method === 'DELETE') return phone.removeLasting();
        if (b === 'address' && c === 'setup' && method === 'DELETE') return phone.cancelSetup();
      }

      // Notifications for this device: what it needs to subscribe, then on, off, and a trial one.
      if (a === 'push' && push) {
        if (method === 'GET' && !b) return push.status();
        if (method === 'POST' && !b) return push.subscribe((await readJson(req)).subscription);
        if (method === 'DELETE' && !b) return push.unsubscribe((await readJson(req)).endpoint);
        if (method === 'POST' && b === 'test' && !c) return { sent: await push.send({ kind: 'test', title: 'flare0', body: 'Notifications are working on this device.', url: '/#settings-notifications', tag: 'test' }) };
      }

      // Whether flare0 starts when this computer does.
      // Notifications on the Mac itself: only its own window switches them.
      if (a === 'mac-notices' && notices && mac) {
        if (method === 'GET' && !b) return notices.status();
        if (method === 'PUT' && !b) return notices.set((await readJson(req)).on === true);
        if (method === 'POST' && b === 'test' && !c) return { sent: notices.send({ kind: 'test', title: 'flare0', body: 'Notifications are working on this Mac.', url: '/#settings-notifications', tag: 'test' }) };
        if (method === 'POST' && b === 'settings' && !c) return notices.openSettings();
      }
      if (a === 'autostart' && autostart && mac && !b) {
        if (method === 'GET') return autostart.status();
        if (method === 'PUT') return autostart.set((await readJson(req)).on === true);
      }
      // Whether the sign-ins to Claude, GitHub and Cloudflare still hold, and where one that has
      // lapsed can be done again: right here in the Mac app's own window, in Settings on the
      // command line, and from a phone only by going to the Mac.
      if (a === 'health' && health && !b && method === 'GET') {
        return { ...(await health.check({ fresh: url.searchParams.has('fresh') })), signIn: !mac ? 'mac' : welcome ? 'here' : 'settings' };
      }
      // Whether the Mac is kept awake while flare0 runs.
      if (a === 'awake' && awake && mac && !b) {
        if (method === 'GET') return awake.status();
        if (method === 'PUT') return awake.set((await readJson(req)).on === true);
      }
      // The folder new projects are made in. Choosing opens the Mac's own folder chooser, on the
      // Mac's screen, so like the rest of these it is not offered to a phone.
      if (a === 'folder' && folder && mac) {
        if (method === 'GET' && !b) return folder.status();
        if (method === 'PUT' && !b) return folder.set((await readJson(req)).path);
        if (method === 'POST' && b === 'choose' && !c) return folder.choose((await readJson(req).catch(() => ({})))?.for === 'project' ? 'project' : 'projects');
      }

      // The Mac app's own version, and a look for a newer one, which the app itself then offers.
      if (a === 'app' && mac && !b && method === 'GET') return { version, updates: !!updates };
      if (a === 'app' && mac && updates && b === 'update' && !c && method === 'POST') {
        updates.check();
        return { asked: true };
      }
      // A phone has no use for that window, so it may have the update installed without it:
      // flare0 closes, and opens again as the newer one. Only on the address that never changes,
      // where flare0 comes back to the same place; a temporary address would be a new one.
      if (a === 'app' && !mac && updates && phone?.lasting) {
        if (!b && method === 'GET') return { version, update: updates.status() };
        if (b === 'look' && !c && method === 'POST') return { version, update: updates.look() };
        if (b === 'install' && !c && method === 'POST') {
          const busy = service.list().filter((project) => project.busy);
          if (busy.length) throw new HttpError(409, `Claude is still working on ${busy.length === 1 ? busy[0].name : `${busy.length} projects`}. Install the update when it has finished.`);
          return { version, update: updates.install() };
        }
      }

      // Projects written to a file, and brought in from one. The file is on the Mac and is chosen
      // on its screen, so like the rest of these it is not offered to a phone.
      if (a === 'transfer' && transfer && mac) {
        if (!b && method === 'GET') return transfer.status();
        if (welcome?.needed()) throw new HttpError(409, 'Finish setting up flare0 first');
        if (b === 'export' && !c && method === 'POST') return transfer.save(await readJson(req));
        if (b === 'open' && !c && method === 'POST') return transfer.open(await readJson(req));
        if (b === 'import' && !c && method === 'POST') {
          res.statusCode = 202;
          return transfer.bring(await readJson(req));
        }
      }

      if (a === 'commands' && !b && method === 'GET') return service.commands();
      if (a === 'ways' && !b && method === 'GET') return service.ways();
      if (a === 'settings') {
        if (method === 'GET' && !b) return settings.summary();
        if (method === 'PUT' && b === 'defaults' && !c) {
          settings.saveDefaults(await readJson(req));
          return settings.summary();
        }
        if (method === 'PUT' && !c && ['cloudflare', 'github', 'ai'].includes(b)) {
          const body = await readJson(req);
          if (b === 'cloudflare') await settings.saveCloudflare(body);
          else if (b === 'github') await settings.saveGithub(body);
          else await settings.saveAi(body);
          if (b !== 'ai') service.syncPending();
          health?.reset();
          return settings.summary();
        }
      }

      if (a === 'projects') {
        if (!b && method === 'GET') return service.list(url.searchParams.get('sort') === 'name' ? 'name' : 'recent');
        if (!b && method === 'POST') {
          if (welcome?.needed()) throw new HttpError(409, 'Finish setting up flare0 first');
          const project = await service.createNamed(await readJson(req));
          res.statusCode = 201;
          return project;
        }
        if (b && !c && method === 'GET') {
          const detail = service.detail(b);
          // Pointing at where a folder was moved to needs the Mac's own folder chooser, on its screen.
          if (detail.folder) detail.folder.find = !!(mac && folder?.canChoose);
          return detail;
        }
        if (b && c === 'folder' && method === 'POST') {
          const { how, path } = await readJson(req);
          if (how === 'find' && !(mac && folder?.canChoose)) throw new HttpError(400, 'Do this on the Mac itself, where the folder can be pointed at');
          res.statusCode = 202;
          return service.mend(b, { how, path });
        }
        if (b && !c && method === 'PATCH') {
          const body = await readJson(req);
          return 'model' in body ? service.setModel(b, body.model) : 'effort' in body ? service.setEffort(b, body.effort) : service.rename(b, body.name);
        }
        if (b && !c && method === 'DELETE') {
          await service.delete(b);
          return { ok: true };
        }
        if (b && c === 'prompts' && method === 'POST') {
          const body = await readJson(req, MAX_UPLOAD);
          const run = body.files?.length ? await service.promptWithFiles(b, body.prompt, body.files) : service.prompt(b, body.prompt);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'ways' && method === 'POST') {
          const body = await readJson(req);
          const run = await service.way(b, body.way, body.about);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'answers' && method === 'POST') {
          const body = await readJson(req);
          const run = service.answer(b, body.run, body.answers);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'stop' && method === 'POST') return service.stop(b);
        if (b && c === 'queue' && method === 'DELETE') {
          service.unqueue(b, url.searchParams.get('id'));
          return { ok: true };
        }
        if (b && c === 'build' && method === 'POST') {
          const run = service.build(b);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'dev' && method === 'PUT') return service.setDev(b, (await readJson(req)).on !== false);
        if (b && c === 'conversations' && method === 'GET') return service.conversations(b);
        if (b && c === 'conversations' && method === 'POST') return service.newConversation(b);
        if (b && c === 'conversations' && method === 'PUT') return service.openConversation(b, (await readJson(req)).id);
        if (b && c === 'domain' && method === 'GET') return service.domains(b);
        if (b && c === 'domain' && method === 'PUT') return service.setDomain(b, (await readJson(req)).domain);
        if (b && c === 'insights' && method === 'GET') return service.insights(b);
        if (b && c === 'analytics' && method === 'GET') return service.analytics(b);
        if (b && c === 'session') {
          if (method === 'GET') return service.sessionScreen(b, { seen: url.searchParams.get('seen'), history: url.searchParams.get('history') === '1' });
          if (method === 'POST') return service.openSession(b, await readJson(req));
          if (method === 'PUT') {
            await service.sessionInput(b, await readJson(req));
            return service.sessionScreen(b);
          }
          if (method === 'DELETE') {
            await service.closeSession(b);
            return { open: false };
          }
        }
        if (b && c === 'rewind' && method === 'POST') {
          const run = service.rewind(b, (await readJson(req)).run);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'icon' && method === 'GET') {
          // An app's icon is its author's file, not ours: served as a picture only, shut in a sandbox
          // so that opening it directly cannot run anything as this site.
          const { type, content } = await service.iconFile(b);
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': url.searchParams.has('v') ? 'private, max-age=31536000, immutable' : 'no-cache', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' });
          res.end(content);
          return RAW;
        }
        if (b && c === 'review' && method === 'POST') {
          const run = await service.review(b);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'review' && method === 'GET') {
          // Claude wrote this page, so it is shown shut in a sandbox: its scripts may draw its
          // diagrams, but it is not this site and cannot reach anything that is.
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': 'sandbox allow-scripts', 'X-Content-Type-Options': 'nosniff' });
          res.end(await service.reviewPage(b));
          return RAW;
        }
        if (b && c === 'files' && method === 'GET' && url.searchParams.has('picture')) {
          // A picture from the project, shown where its files are read. Its author's file, not ours:
          // served as a picture only, shut in a sandbox like the app's icon.
          const { type, content } = await service.picture(b, url.searchParams.get('path') ?? '');
          res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' });
          res.end(content);
          return RAW;
        }
        if (b && c === 'files' && method === 'GET') return url.searchParams.has('path') ? service.file(b, url.searchParams.get('path')) : service.files(b);
        if (b && c === 'versions' && method === 'GET') return service.versions(b);
        if (b && c === 'versions' && method === 'POST') {
          const run = await service.revert(b, (await readJson(req)).version);
          res.statusCode = 202;
          return run;
        }
        if (b && c === 'changes' && method === 'GET') return service.changes(b, url.searchParams.get('run'));
        if (b && c === 'frame' && method === 'GET') return service.liveFrame(b);
        if (b && c === 'preview' && method === 'PUT') {
          service.dismissPreviewProblem(b);
          return { ok: true };
        }
        if (b && c === 'preview' && method === 'POST') return { preview: await service.startPreview(b) };
        if (b && c === 'preview' && method === 'DELETE') {
          service.stopPreview(b);
          return { preview: null };
        }
        // What a project brought in from another flare0 needs before it goes live here.
        if (b && c === 'arrival' && method === 'GET') return (await service.arrival(b)) ?? { checks: [] };
        if (b && c === 'arrival' && method === 'PUT') return service.relink(b, await readJson(req));
        if (b && c === 'deploy' && method === 'POST') {
          // Sent with nothing, except from Hosting on a project that came from another flare0.
          const body = Number(req.headers['content-length']) > 0 ? await readJson(req) : {};
          await service.deploy(b, { arrived: body.arrived === true });
          res.statusCode = 202;
          return { ok: true };
        }
      }
    }
    throw new HttpError(404, 'Not found');
  }

  // The newest change among the page's files, as a short tag. The page loads its scripts and styles
  // under /v/<tag>/, so a browser or a proxy in front (Cloudflare keeps scripts for hours whatever
  // this server says) can hold them forever and still pick up every change at once.
  async function assetVersion() {
    let newest = 0;
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) newest = Math.max(newest, (await stat(join(entry.parentPath, entry.name))).mtimeMs);
    }
    return Math.round(newest).toString(36);
  }

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    const path = url.pathname.replace(/^\/v\/[a-z0-9]+(?=\/)/, '');
    const tagged = path !== url.pathname;
    let file = resolve(root, `.${path === '/' ? '/index.html' : path}`);
    if (!file.startsWith(root + sep)) throw new HttpError(403, 'Forbidden');
    // The terms of use are the one file served from beside the interface, where the licence also is.
    if (path === '/terms.md') file = resolve(root, '..', 'TERMS.md');
    let content;
    try {
      content = await readFile(file);
    } catch {
      if (extname(file)) throw new HttpError(404, 'Not found');
      file = resolve(root, 'index.html');
      content = await readFile(file);
    }
    const page = file === resolve(root, 'index.html');
    if (page) {
      const tag = await assetVersion();
      // Every script is asked for at once, not one after another as each discovers what it imports,
      // which is most of the wait when the page opens cold through a tunnel.
      const scripts = (await readdir(join(root, 'js'), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => join(entry.parentPath, entry.name).slice(root.length).split(sep).join('/'));
      const preloads = scripts.filter((path) => path !== '/js/main.js').map((path) => `<link rel="modulepreload" href="/v/${tag}${path}" />`).join('\n    ');
      content = Buffer.from(String(content).replace(/(href|src)="\/(style\.css|theme\.js|js\/main\.js)"/g, `$1="/v/${tag}/$2"`).replace('</head>', `  ${preloads}\n  </head>`));
    }
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      // The page itself is never kept, so it always names the current files.
      'Cache-Control': page ? 'no-store' : tagged ? 'public, max-age=31536000, immutable' : 'no-cache',
      // blob: lets the page take frames from a video being attached. On a secure address, a preview
      // that sends itself to an http:// page (apps build redirects from the address they see, and
      // behind a tunnel that is plain http) is taken to the https one, not shown as a blank frame.
      'Content-Security-Policy': `default-src 'self'; media-src 'self' blob:; frame-src http: https:; frame-ancestors 'none'${req.headers['x-forwarded-proto'] === 'https' ? '; upgrade-insecure-requests' : ''}`,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  }

  const handlerFor = (way) => async (req, res) => {
    try {
      guard(req, way);
      const url = new URL(req.url, 'http://local');
      if (url.pathname.startsWith('/api/')) {
        const body = await api(req, res, url, way);
        if (body !== RAW) send(res, res.statusCode, body);
      } else {
        await serveStatic(req, res, url);
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : err instanceof UpstreamError ? 502 : 500;
      if (status === 500) console.error(err);
      send(res, status, { error: status === 500 ? 'Something went wrong inside flare0. Try that again, and restart flare0 if it keeps happening.' : err.message });
    }
  };
  const server = http.createServer(handlerFor(main));
  // Opens a second way in on this machine only, for a tunnel to lead to. It serves the same
  // flare0 but always asks for `password()`, or a one-time pass that `redeem` accepts.
  server.door = ({ password, redeem = null }) => {
    const way = { local: false, password, username: null, openNetwork: false, openTunnel: false, redeem, sessions: sessionStore(store, password, 'phone_sessions'), failures: [] };
    const door = http.createServer(handlerFor(way));
    return new Promise((resolve, reject) => {
      door.once('error', reject);
      door.listen(0, '127.0.0.1', () =>
        resolve({
          port: door.address().port,
          close: () => {
            door.close();
            door.closeAllConnections();
          },
        }),
      );
    });
  };
  return server;
}
