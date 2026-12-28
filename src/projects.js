import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { BUILD_PROMPT, BUILD_REQUEST, EFFORTS, MODELS, REVIEW_FILE, reviewRequest, runClaude, suggestName } from './claude.js';
import { estimateCost } from './costs.js';
import * as git from './git.js';
import { inspectProject } from './inspect.js';
import { framable } from './preview.js';
import { D1_PLACEHOLDER, setupFiles, templateFiles } from './templates.js';
import { added, cloudName, created, describe, dropped, fill, readServices, reused, serviceKey, services } from './services.js';
import { Terminals } from './terminal.js';
import { defaultTranscriptsRoot, folderName, readTurns } from './transcript.js';
import { HttpError, slugify, tail } from './util.js';
import { WAYS, skillCommands, waysOffered } from './ways.js';

const STATS_DAYS = 30;
const MAX_PROMPT = 20_000;
const FILLER = new Set('a an and app application are as at be build can could create for from i in is it like make me my need of on or please simple site so that the this to tool want we web website where which will with would you'.split(' '));

// One to three lowercase words joined by hyphens.
const shortName = (text) => slugify(text).split('-').filter(Boolean).slice(0, 3).join('-');

// Said to Claude once after the folder was put back, so it stops telling the owner to restore it.
const MENDED_NOTE = '(A note from flare0: this project\'s folder had gone missing on this computer, and flare0 has just put it back with its saved versions. Nothing needs restoring by hand any more, so do not ask the owner to. The files may differ from what you remember: read them again before changing anything.)';
const FOLDER_LOST = 'This project\'s folder is missing on this computer. Open its chat and choose how to bring it back.';
const REWOUND_NOTE = '(The code was just rewound to an earlier point in this conversation, so files may differ from what you remember. Read them again before changing anything.)';
export const ATTACHMENTS = '.flare0-attachments';
const MAX_FILES = 8;
const MAX_QUEUED = 10;
const MAX_ATTACHMENT_BYTES = 25_000_000;
const MAX_FILE_BYTES = 300_000;
const MAX_PICTURE_BYTES = 8_000_000;
const MAX_DIFF = 200_000;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const DOMAIN_LINE = /^routes = .*# custom domain, managed by (?:flare0|Appflare)\n/m; // the old name too, for projects made before the rename

// wrangler.toml with the app's own domain set, replaced or removed. The line has to sit above the
// first [section], where top-level settings live.
export function withDomain(toml, domain) {
  const rest = toml.replace(DOMAIN_LINE, '');
  if (!domain) return rest;
  const line = `routes = [{ pattern = "${domain}", custom_domain = true }] # custom domain, managed by flare0\n`;
  const section = rest.search(/^\[/m);
  return section < 0 ? `${rest.replace(/\n*$/, '\n')}${line}` : `${rest.slice(0, section)}${line}${rest.slice(section)}`;
}

// The address wrangler.toml asks for in the line flare0 manages, or null.
export function managedDomain(toml) {
  const domain = toml.match(/^routes = \[\{ pattern = "([^"]+)", custom_domain = true \}\] # custom domain, managed by (?:flare0|Appflare)$/m)?.[1] ?? null;
  return domain && DOMAIN.test(domain) ? domain : null;
}

// What wrangler.toml ties the app to on a Cloudflare account, beyond its own name: the stores it
// is bound to, each known there by an id, and the addresses it asks to answer on.
export function ties(toml) {
  const found = { stores: [], addresses: [] };
  let section = '';
  let fields = {};
  const close = () => {
    if (section === '[[kv_namespaces]]' && fields.id) found.stores.push({ kind: 'kv', binding: fields.binding ?? '', id: fields.id });
    if (section === '[[d1_databases]]' && fields.database_id) found.stores.push({ kind: 'd1', binding: fields.binding ?? '', id: fields.database_id });
    fields = {};
  };
  for (const line of toml.split('\n')) {
    const header = line.match(/^\s*(\[\[?[^\]]+\]\]?)\s*(#.*)?$/);
    if (header) {
      close();
      section = header[1].replace(/\s+/g, '');
      continue;
    }
    const pair = line.match(/^\s*([A-Za-z_]+)\s*=\s*"([^"]*)"/);
    if (pair) fields[pair[1]] = pair[2];
    // Addresses are settings of the app itself, above the first section.
    if (!section && /^\s*routes?\s*=/.test(line)) {
      for (const [, pattern] of line.replace(/#.*$/, '').matchAll(/"([^"]+)"/g)) {
        const host = pattern.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\.?/, '').toLowerCase();
        if (DOMAIN.test(host) && !found.addresses.includes(host)) found.addresses.push(host);
      }
    }
  }
  close();
  return found;
}

const NOT_LIVE_HERE = 'This project came from another flare0 and is not live here yet. Open Hosting to see what it needs, and go live from there.';
const STORE_NAMES = { kv: 'key-value store', d1: 'database', r2: 'file storage' };
// Cloudflare's numbers for: file storage is not switched on for this account, and this account
// already has file storage of this name.
const R2_OFF = 10042;
const R2_EXISTS = 10004;
const R2_NOT_ON = (accountId) =>
  `This app keeps files, and file storage (Cloudflare R2) is not switched on for your Cloudflare account yet. Switch it on once at https://dash.cloudflare.com/${accountId ?? ''}/r2/overview, where Cloudflare asks for a payment card and has a free allowance, then go live again.`;
const CREATE_RIGHT = { d1: '“D1: Edit”', kv: '“Workers KV Storage: Edit”', r2: '“Workers R2 Storage: Edit”' };
export const STORE_ID = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;

// Said when a new Cloudflare account has no workers.dev name and flare0 could not choose one.
const NO_WORKERS_NAME = (accountId, why) =>
  `Your Cloudflare account has no workers.dev name yet, which every app's first address needs, and flare0 could not choose one for you${why ? ` (${why})` : ''}. Choose one at https://dash.cloudflare.com/${accountId ?? ''}/workers/onboarding, then press Deploy again.`;
const DOMAIN_ACCESS = (domain) =>
  `Cloudflare would not let this sign-in put the app on ${domain}. The API token needs “Workers Routes: Edit” on that domain: edit the token in Cloudflare and add a policy of type Zone for that domain with Workers Routes → Edit, or connect with Wrangler in Settings instead. Then deploy again, or remove the domain under Hosting.`;

const ICON_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const ICON_RECHECK_MS = 15_000;

const COMMANDS = 'slash_commands';
// Offered until Claude has run once and said what it really has.
const DEFAULT_COMMANDS = ['compact', 'context', 'code-review', 'security-review', 'simplify', 'init'];

export class ProjectService {
  #busy = new Set();
  #queue = new Map(); // prompts sent while a project was busy, waiting their turn: id -> [{ id, shown, sent }]
  #syncAgain = new Set(); // busy projects that still need saving or deploying once they are free
  #previewsOff = new Set(); // projects whose preview was stopped by hand, so it is not started again unasked
  #liveFrames = new Map(); // project -> whether the version of it now live lets itself be shown in a frame
  #tasks = new Set();
  #stops = new Map(); // project id -> the switch that ends the reply Claude is working on
  #numbers = new Map(); // commit -> its version number, worked out once
  #talks = new Map(); // project id -> { say, steps } while Claude is working and can still be told more
  #live = new Map(); // run id -> steps taken so far, while Claude is still working
  #sessions = new Map(); // projects with a live session open -> when it opened; its turns and changes are saved when it ends

  constructor({ store, settings, dataDir, exec, fetch = globalThis.fetch, previews = null, terminals = null, terminalOffered = true, skills = null, pretend = false, folder = null, health = null, repoPrefix = '', appDomains = [], transcriptsRoot = defaultTranscriptsRoot(), notify = null, log = console.error }) {
    this.notify = notify;
    // The Mac app is for people who do not use a terminal: there, the live session is not shown at all.
    this.terminalOffered = terminalOffered;
    // A folder of skills that goes with every turn, and whose setup every new project starts with.
    this.skills = skills;
    // The skills in it that the owner can start by name, and whether Claude is only pretended
    // here, where every way of working is shown without being there.
    this.skillCommands = skillCommands(skills);
    this.pretend = pretend;
    this.store = store;
    this.settings = settings;
    this.exec = exec;
    this.fetch = fetch;
    this.previews = previews;
    this.terminals = terminals;
    this.repoPrefix = repoPrefix;
    this.appDomains = appDomains;
    this.transcriptsRoot = transcriptsRoot;
    this.log = log;
    // Where projects were kept before the folder could be chosen, and still are unless one is.
    this.dataDir = dataDir;
    this.folder = folder;
    // Told how each turn of Claude's went, which is how a lapsed sign-in is noticed.
    this.health = health;
  }

  // The folder new projects are made in.
  get projectsDir() {
    return this.folder?.current() ?? join(this.dataDir, 'projects');
  }

  // A project stays in the folder it was made in, whatever is chosen for new ones later.
  dir(project) {
    return project.dir ?? join(this.dataDir, 'projects', project.slug);
  }

  // What has become of a project's folder: null while it is there with its saved versions, 'gone'
  // when the folder is not where it was, 'bare' when it is there without them. Nothing can be
  // saved, shown or built in either state, so nothing is tried until the owner has it put back.
  #lost(project) {
    if (project?.status !== 'ready') return null;
    const dir = this.dir(project);
    if (!existsSync(dir)) return 'gone';
    // What git itself asks of a history before it will use it. One that a tidy-up or a sync
    // service emptied fails this just as one that is not there does.
    return ['HEAD', 'objects', 'refs'].every((part) => existsSync(join(dir, '.git', part))) ? null : 'bare';
  }

  // The project, once it is certain its files can be read.
  #here(project) {
    if (project.status !== 'ready') throw new HttpError(409, 'This project did not finish setting up');
    if (this.#lost(project)) throw new HttpError(409, FOLDER_LOST);
    return project;
  }

  async idle() {
    while (this.#tasks.size) await Promise.allSettled([...this.#tasks]);
  }

  #view(project) {
    const { head_commit: head, pushed_commit: pushed, deployed_commit: deployed, imported, ...rest } = project;
    return {
      ...rest,
      // Brought in from another flare0 and not yet live from this one.
      imported: !!imported,
      busy: this.#busy.has(project.id),
      queued: (this.#queue.get(project.id) ?? []).map(({ id, shown }) => ({ id, prompt: shown })),
      preview: this.previews?.status(project.id) ?? null,
      // True when the code has moved on since it was last deployed, or last pushed to GitHub.
      undeployed: !!(project.url && head && deployed && head !== deployed),
      unsaved: !!(project.repo_full_name && head && pushed && head !== pushed),
    };
  }

  #background(id, work) {
    this.#busy.add(id);
    const task = work()
      .then(() => this.#noteHead(id))
      .catch((err) => this.log(err))
      .finally(() => {
        this.#busy.delete(id);
        this.#tasks.delete(task);
        // Prompts sent in the meantime go next, one at a time, in the order they were sent.
        this.#runQueued(id);
        // A project that was busy when an account was connected catches up now.
        if (this.#syncAgain.delete(id)) this.syncPending();
      });
    this.#tasks.add(task);
  }

  // Ends the reply Claude is working on. Messages already queued behind it go next.
  stop(id) {
    this.#get(id);
    const stopper = this.#stops.get(id);
    if (!stopper) throw new HttpError(409, 'Nothing is running that can be stopped');
    stopper.abort();
    return { ok: true };
  }

  // Lets the owner know, wherever they are, that a project wants them or has finished. A question
  // is quoted from its last line, where the asking is; anything else from its first.
  #tell(project, kind, text) {
    if (!this.notify) return;
    const lines = String(text ?? '').split('\n').map((line) => line.replace(/[*_`#>]/g, '').trim()).filter(Boolean);
    const quote = (kind === 'asks' ? lines.at(-1) : lines[0])?.slice(0, 180);
    const lead = { asks: 'Has a question', done: 'Finished', failed: 'Stopped with a problem' }[kind];
    Promise.resolve()
      .then(() => this.notify({ kind, title: project.name, body: quote ? `${lead}: ${quote}` : lead, url: `/#project-${project.id}`, tag: project.id }))
      .catch((err) => this.log(err));
  }

  // Every piece of background work may have committed, so each one ends by recording where the code is.
  async #noteHead(id) {
    const project = this.store.getProject(id);
    if (project?.status !== 'ready' || this.#lost(project)) return;
    const head = await git.head(this.exec, this.dir(project));
    this.store.updateProject(id, { head_commit: head });
    // Counted before the work is reported finished, so the screen has the new number at once.
    if (this.#numbers.get(head) == null) this.#numbers.set(head, await git.count(this.exec, this.dir(project), head).catch(() => null));
  }

  #get(id) {
    const project = this.store.getProject(id);
    if (!project) throw new HttpError(404, 'Project not found');
    return project;
  }

  #available(id) {
    const project = this.#get(id);
    if (this.#busy.has(id)) throw new HttpError(409, 'This project is busy. Wait for the current step to finish.');
    if (this.#sessions.has(id)) throw new HttpError(409, 'A live session is open for this project. End it first.');
    return project;
  }

  #keepPreview(project) {
    if (project.status !== 'ready' || !this.previews) return;
    // One left running in a folder that went from under it is ended: it would only go on saying
    // that its files are missing, and offering to have Claude fix that.
    if (this.previews.adrift(project.id)) this.previews.stop(project.id);
    if (this.#lost(project) || this.#previewsOff.has(project.id) || this.previews.status(project.id)) return;
    this.previews.start(project.id, this.dir(project)).catch((err) => this.log(err));
  }

  // The app's own icon, if its pages name one or it has a file with one of the usual names:
  // { file, type, version }, or null. Looked for again only now and then, since lists are asked for often.
  #icons = new Map();
  icon(project) {
    const known = this.#icons.get(project.id);
    if (known && Date.now() - known.at < ICON_RECHECK_MS) return known.icon;
    let icon = null;
    try {
      const pub = join(this.dir(project), 'public');
      const inside = (href) => {
        const file = resolve(pub, `./${href.split(/[?#]/)[0]}`);
        return file.startsWith(pub + sep) && ICON_TYPES[extname(file).toLowerCase()] && existsSync(file) ? file : null;
      };
      const pages = readdirSync(pub).filter((name) => name.endsWith('.html')).sort((x, y) => (y === 'index.html') - (x === 'index.html')).slice(0, 5);
      let file = null;
      for (const page of pages) {
        const links = [...readFileSync(join(pub, page), 'utf8').slice(0, 20_000).matchAll(/<link\b[^>]*>/gi)].map(([tag]) => ({ rel: tag.match(/\brel=["']([^"']*)["']/i)?.[1].toLowerCase() ?? '', href: tag.match(/\bhref=["']([^"']*)["']/i)?.[1] ?? '' }));
        // A plain icon is drawn for small sizes; the home-screen one is the fallback.
        for (const rel of ['icon', 'shortcut icon', 'apple-touch-icon']) file ??= links.filter((link) => link.rel === rel && link.href && !/^(https?:|data:|\/\/)/i.test(link.href)).map((link) => inside(link.href)).find(Boolean) ?? null;
        if (file) break;
      }
      for (const name of ['favicon.svg', 'favicon.png', 'favicon.ico', 'icon.svg', 'icon.png']) file ??= inside(name);
      if (file) icon = { file, type: ICON_TYPES[extname(file).toLowerCase()], version: Math.round(statSync(file).mtimeMs).toString(36) };
    } catch {}
    this.#icons.set(project.id, { at: Date.now(), icon });
    return icon;
  }

  // The icon's bytes, for the route that serves it.
  async iconFile(id) {
    const icon = this.icon(this.#get(id));
    if (!icon) throw new HttpError(404, 'This app has no icon');
    return { type: icon.type, content: await readFile(icon.file) };
  }

  list(sort) {
    // Each project carries its latest activity, which is what the Inbox sorts and labels by.
    // `tint` is the project's place in the order they were made, which the page turns into a colour.
    const made = this.store.listProjects().map((project) => project.id + project.created_at).sort((a, b) => a.slice(36).localeCompare(b.slice(36)));
    return this.store.listProjects(sort).map((project) => {
      const last = this.store.lastRun(project.id);
      return { ...this.#view(project), icon: this.icon(project)?.version ?? null, tint: made.indexOf(project.id + project.created_at), last: last && { ...last, prompt: last.prompt?.split('\n')[0].slice(0, 140) ?? null } };
    });
  }

  detail(id) {
    const { github, cf } = this.settings.connections();
    const project = this.#get(id);
    // Every project has a local preview by default, so opening one brings its preview back after a restart.
    this.#keepPreview(project);
    const lost = this.#lost(project);
    return {
      ...this.#view(project),
      // Set while the folder is missing or has lost its saved versions, with what can be done:
      // `github` is whether a copy was saved there, `signedIn` whether it can be fetched now.
      folder: lost ? { lost, github: !!(project.clone_url && project.pushed_commit), signedIn: !!github } : null,
      effort: project.effort ?? this.settings.defaults().effort,
      // The model that last answered in this conversation, and how full its memory is.
      context: this.store.context(id),
      // The conversation in use, by what was first asked in it.
      chat: { title: this.conversations(id).find((entry) => entry.current)?.title ?? null },
      dir: this.dir(project),
      liveSession: { available: !!this.terminals, ...(this.terminalOffered ? {} : { offered: false }), open: this.#sessions.has(id), attach: Terminals.attachCommand(project) },
      // v1 is the first saved change. Which one the code is on, and which one is on the internet.
      versions: { current: this.#number(project, project.head_commit), live: project.url ? this.#number(project, project.deployed_commit) : null },
      runs: this.store.listRuns(id).map((run) => (this.#live.has(run.id) ? { ...run, activity: this.#live.get(run.id) } : run)),
      resources: this.store.listResources(id),
      connected: { github: !!github, cloudflare: !!cf },
    };
  }

  // Which Claude model works on this project from its next message on. Blank is Claude Code's own default.
  setModel(id, model) {
    this.#get(id);
    model = String(model ?? '').trim() || null;
    if (model && !MODELS.includes(model)) throw new HttpError(400, 'Unknown model');
    this.store.updateProject(id, { model });
    // Until the new one has answered, what is shown is the choice, not the one that answered last.
    this.store.forgetModel(id);
    return this.detail(id);
  }

  // How hard Claude thinks on this project from its next message on.
  setEffort(id, effort) {
    this.#get(id);
    if (!EFFORTS.includes(effort)) throw new HttpError(400, 'Unknown effort');
    this.store.updateProject(id, { effort });
    return this.detail(id);
  }

  // A commit's version number if it is known, and otherwise null while it is being counted, so
  // that a screen asking again a moment later has it.
  #number(project, commit) {
    if (!commit) return null;
    if (!this.#numbers.has(commit)) {
      this.#numbers.set(commit, null);
      git.count(this.exec, this.dir(project), commit).then((n) => this.#numbers.set(commit, n), () => this.#numbers.delete(commit));
    }
    return this.#numbers.get(commit);
  }

  // The slash commands Claude listed the last time it started, for the prompt box to offer.
  commands() {
    try {
      const saved = JSON.parse(this.store.getSetting(COMMANDS) ?? 'null');
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {}
    return DEFAULT_COMMANDS;
  }

  // Two ways to point at something in a prompt. "@src/index.js" is a file of this project, for
  // Claude to read before it answers. "%other-project" is another of the owner's projects: where
  // its files are, to read and learn from but not to change.
  #mentions(id, text) {
    const dir = this.dir(this.store.getProject(id));
    const inside = (path) => {
      const file = resolve(dir, path);
      return file.startsWith(dir + sep) && !path.split('/').includes('.git') && statSync(file, { throwIfNoEntry: false })?.isFile();
    };
    // A path at the end of a sentence is followed by its full stop, which is not part of it.
    const paths = [...text.matchAll(/(?:^|\s)@([\w.\/-]*\w)/g)].map((match) => match[1]);
    const files = [...new Set(paths)].filter(inside).slice(0, 20);
    if (files.length) text = `${text}\n\nThis message points at ${files.length === 1 ? 'a file' : 'files'} of this project. Read ${files.length === 1 ? 'it' : 'them'} before answering:\n${files.map((path) => `- ${path}`).join('\n')}`;
    const named = new Set([...text.matchAll(/(?:^|\s)%([a-z0-9][a-z0-9-]*)/g)].map((match) => match[1]));
    if (!named.size) return text;
    const others = this.store.listProjects().filter((project) => project.id !== id && named.has(project.slug) && project.status === 'ready');
    if (!others.length) return text;
    const lines = others.map((project) => `- %${project.slug} is "${project.name}". Its files are in ${this.dir(project)}${project.url ? `, and it is live at ${project.url}` : ''}.`);
    return `${text}\n\nThis message mentions ${others.length === 1 ? 'another of my projects' : 'other projects of mine'}. Read ${others.length === 1 ? 'its' : 'their'} files with Read, Glob and Grep to answer or to borrow from; the glossary (GLOSSARY.md or CONTEXT.md) and docs/ there explain ${others.length === 1 ? 'it' : 'them'}, where they exist. Never change anything outside this project.\n${lines.join('\n')}`;
  }

  // Changes only the name shown for a project. Its folder, repository and web address were made
  // from the first name and stay as they are, so nothing that points at them breaks.
  rename(id, name) {
    this.#get(id);
    name = String(name ?? '').trim();
    if (!name || name.length > 60) throw new HttpError(400, 'Give the project a name of up to 60 characters');
    this.store.updateProject(id, { name });
    return this.detail(id);
  }

  // Like create, but a blank name is filled in from the idea: by Claude, or from the idea's own words if that fails.
  async createNamed(input = {}) {
    if (String(input.name ?? '').trim()) return this.create(input);
    const idea = String(input.idea ?? '').trim();
    if (!idea) throw new HttpError(400, 'Describe your idea, or give the project a name');
    if (idea.length > MAX_PROMPT) throw new HttpError(400, 'That idea is too long (20,000 characters at most)');
    let name = '';
    try {
      await mkdir(this.projectsDir, { recursive: true });
      name = shortName(await suggestName({ exec: this.exec, cwd: this.projectsDir, idea, apiKey: this.settings.ai().apiKey }));
    } catch {}
    name ||= shortName(idea.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word && !FILLER.has(word)).slice(0, 3).join('-')) || 'new-app';
    return this.create({ ...input, name });
  }

  create({ name, database = false, idea = '', model, effort, dev = true } = {}) {
    name = String(name ?? '').trim();
    idea = String(idea ?? '').trim();
    // Not said: the model from Settings. Said and empty: whatever Claude Code itself would use.
    const defaults = this.settings.defaults();
    model = String(model ?? defaults.model).trim() || null;
    effort = String(effort ?? '').trim() || defaults.effort;
    if (!name || name.length > 60) throw new HttpError(400, 'Give the project a name of up to 60 characters');
    if (model && !MODELS.includes(model)) throw new HttpError(400, 'Unknown model');
    if (!EFFORTS.includes(effort)) throw new HttpError(400, 'Unknown effort');
    if (idea.length > MAX_PROMPT) throw new HttpError(400, 'That idea is too long (20,000 characters at most)');
    let slug = slugify(name);
    if (!slug) throw new HttpError(400, 'The name needs at least one letter or number');
    // A taken name gets -2, -3 and so on rather than an error. So does one whose folder is
    // already there, whatever is in it: a project never moves into a folder it did not make.
    const base = { name, slug: slug.slice(0, 46).replace(/-+$/, '') };
    const folder = this.projectsDir;
    for (let n = 2; this.store.getProjectBySlug(slug) || existsSync(join(folder, slug)); n++) {
      slug = `${base.slug}-${n}`;
      name = base.name === base.slug ? slug : `${base.name} ${n}`;
    }
    const project = this.store.createProject({ name, slug, phase: idea ? 'plan' : 'build', wantsD1: !!database, model, effort, dev: dev !== false, dir: join(folder, slug) });
    this.#background(project.id, async () => {
      if (!(await this.#setup(project))) return;
      // With an idea the project opens in a planning conversation and waits for Build before deploying.
      if (idea) await this.#converse(project, this.store.createRun(project.id, 'plan', idea), idea, 'plan');
      else await this.#sync(project.id, { deploy: true });
    });
    return this.#view(project);
  }

  // Everything here is local, so a project can start with nothing connected.
  async #setup(project) {
    const { store, exec } = this;
    const { id, slug, name } = project;
    const run = store.createRun(id, 'setup');
    try {
      const dir = this.dir(project);
      await mkdir(dirname(dir), { recursive: true });
      await mkdir(dir);
      for (const [path, content] of Object.entries({ ...templateFiles({ name, slug, d1: project.wants_d1 ? { id: D1_PLACEHOLDER, name: slug } : null }), ...setupFiles({ name, skills: this.skills }) })) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
      }
      await git.init(exec, dir);
      await git.commitAll(exec, dir, 'Initial commit from flare0', this.settings.connections().identity);
      // Where the code starts, so the first reply's changes can be told apart from it.
      store.setRunCommit(run.id, await git.head(exec, dir));
      store.updateProject(id, { status: 'ready' });
      store.finishRun(run.id, 'success', 'Project created.');
      // A local preview makes the project openable straight away, before anything is connected.
      this.previews?.start(id, dir).catch((err) => this.log(err));
      return true;
    } catch (err) {
      store.updateProject(id, { status: 'error', error: err.message });
      store.finishRun(run.id, 'error', err.message);
      return false;
    }
  }

  // Brings GitHub and Cloudflare up to date with the working copy, as far as each is connected.
  async #sync(id, { deploy = false, asked = false } = {}) {
    const conn = this.settings.connections();
    if (this.#lost(this.store.getProject(id))) return;
    // A project is built and previewed on this machine, and goes on the internet only when its
    // owner asks for that: a change never deploys itself.
    if (this.store.getProject(id).dev && !asked) deploy = false;
    // And one brought in from another flare0 not at all, until it has been let through from Hosting.
    if (this.store.getProject(id).imported) deploy = false;
    const cloud = deploy && conn.cf ? await this.#attachCloud(this.store.getProject(id), conn) : false;
    await this.#push(this.store.getProject(id), conn);
    if (cloud) await this.#deploy(this.store.getProject(id), conn);
  }

  async #push(project, conn) {
    if (!conn.github) return;
    const { store, exec } = this;
    const dir = this.dir(project);
    try {
      if (!project.repo_full_name) {
        const repo = await this.#repo(conn, project);
        await git.addRemote(exec, dir, repo.clone_url);
        store.updateProject(project.id, { repo_full_name: repo.full_name, repo_url: repo.html_url, clone_url: repo.clone_url });
        store.finishRun(store.createRun(project.id, 'repo').id, 'success', `Created private repo ${repo.full_name}.`);
      }
      await git.push(exec, dir, await conn.githubToken());
      store.updateProject(project.id, { pushed_commit: await git.head(exec, dir) });
    } catch (err) {
      store.finishRun(store.createRun(project.id, 'push').id, 'error', err.message);
    }
  }

  // A private repository for the project. Its name may be taken on the account already. One that
  // is private and still empty is what flare0 made for this project a moment before something
  // went wrong, and is used. Anything else is left alone, and the name gets -2, -3 and so on.
  async #repo(conn, project) {
    const base = this.repoPrefix + project.slug;
    let login = null;
    for (let n = 1; n <= 9; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      try {
        return await conn.github.createRepo(name, `${project.name} — built with flare0`);
      } catch (err) {
        if (!/already exists/i.test(err.message)) throw err;
        login ??= (await conn.github.getUser()).login;
        const there = await conn.github.repo(`${login}/${name}`);
        if (there?.private && (await conn.github.empty(there.full_name))) return there;
      }
    }
    throw new Error(`Your GitHub account already has repositories named ${base}, ${base}-2 and so on. Rename or delete one of them there, then send another message.`);
  }

  // Claims the Worker name and creates what the app asks for on Cloudflare and does not have yet:
  // its databases, key-value stores and file storage. Each is said in the conversation as it is
  // made. False means do not deploy.
  async #attachCloud(project, conn) {
    const { store, exec } = this;
    const { id, slug } = project;
    try {
      // Deploying to a taken name would overwrite a Worker this project does not own.
      if (!store.listResources(id).some((r) => r.type === 'worker') && (await conn.cf.workerExists(slug))) {
        throw new Error(`A Worker named "${slug}" already exists in your Cloudflare account. Delete this project and create it under a different name.`);
      }
      const file = join(this.dir(project), 'wrangler.toml');
      const before = await readFile(file, 'utf8');
      let toml = before;
      const say = (service, name) => store.finishRun(store.createRun(id, 'cloud').id, 'success', created(service, name));
      // Names found taken on the account by something that is not this app's, to try the next.
      const passed = [];
      for (let want, turns = 0; turns++ < 40 && (want = services(toml).find((service) => service.pending)); ) {
        const mine = store.listResources(id);
        const names = mine.filter((resource) => resource.type === want.kind).map((resource) => resource.name);
        if (want.kind === 'r2') {
          // File storage is known by its name, so one that was asked for without a name is given one.
          toml = fill(toml, want, cloudName(slug, want, names));
          continue;
        }
        // One made for this project before and since lost from its settings, by a rewind say, is
        // used again in place of a second one.
        const used = services(toml).map((service) => service.id);
        let have = mine.find((resource) => resource.type === want.kind && !used.includes(resource.cf_id));
        if (!have) {
          const name = cloudName(slug, want, [...names, ...passed.filter((taken) => taken.kind === want.kind).map((taken) => taken.name)]);
          try {
            const made = await this.#create(conn, want.kind, name);
            store.addResource(id, want.kind, made, name);
            say(want, name);
            have = { cf_id: made };
          } catch (err) {
            // One of that name is on the account already, made by hand or by this project when
            // flare0 kept no note of it. A second one would start empty and leave what the app
            // has stored behind, so the app is given the one that is there. It stays the
            // owner's: not noted as made by flare0, and so not deleted with the project.
            const there = /already exists/i.test(err.message) ? await (want.kind === 'd1' ? conn.cf.findD1(name) : conn.cf.findKv(name)).catch(() => null) : null;
            if (!there) throw err;
            passed.push({ kind: want.kind, name });
            // Unless it is plainly something else's: bound elsewhere in this app, or made for another project here.
            if (used.includes(there) || store.listProjects().some((other) => store.listResources(other.id).some((resource) => resource.cf_id === there))) continue;
            store.finishRun(store.createRun(id, 'cloud').id, 'success', reused(want, name));
            have = { cf_id: there };
          }
        }
        toml = fill(toml, want, have.cf_id);
      }
      for (const bucket of services(toml).filter((service) => service.kind === 'r2')) {
        if (store.listResources(id).some((resource) => resource.type === 'r2' && resource.name === bucket.name)) continue;
        // One that is already on the account is the owner's own, and is left as it is.
        if ((await conn.cf.hasR2(bucket.name)) === true) continue;
        const made = await this.#create(conn, 'r2', bucket.name);
        if (!made) continue;
        store.addResource(id, 'r2', bucket.name, bucket.name);
        say(bucket, bucket.name);
      }
      if (toml !== before) {
        await writeFile(file, toml);
        await git.commitAll(exec, this.dir(project), 'Attach what the app uses on Cloudflare', conn.identity);
      }
      return true;
    } catch (err) {
      store.finishRun(store.createRun(id, 'deploy').id, 'error', err.message);
      return false;
    }
  }

  // Makes one thing on the owner's Cloudflare account and returns what it is known by there, or
  // null for file storage that turned out to be there already.
  async #create(conn, kind, name) {
    try {
      if (kind === 'd1') return (await conn.cf.createD1(name)).uuid;
      if (kind === 'kv') return (await conn.cf.createKv(name)).id;
      await conn.cf.createR2(name);
      return name;
    } catch (err) {
      if (kind === 'r2' && err.codes?.includes(R2_EXISTS)) return null;
      if (kind === 'r2' && (err.codes?.includes(R2_OFF) || /enable R2/i.test(err.message))) throw new Error(R2_NOT_ON(conn.accountId));
      if (err.status === 401 || err.status === 403) throw new Error(`Cloudflare would not let this sign-in create ${STORE_NAMES[kind] === 'file storage' ? 'file storage' : `a ${STORE_NAMES[kind]}`} for the app (${err.message.replace(/^Cloudflare: /, '')}). Connect Cloudflare with Wrangler in Settings, or give the API token ${CREATE_RIGHT[kind]}, then go live again.`);
      throw err;
    }
  }

  async #deploy(project, conn) {
    const { store } = this;
    const run = store.createRun(project.id, 'deploy');
    try {
      // Recorded before deploying so a half-finished deploy is still cleaned up on delete.
      store.addResource(project.id, 'worker', project.slug, project.slug);
      // A new Cloudflare account has no workers.dev name, and Wrangler will not deploy without
      // one. It is taken from the GitHub name, which is how the person is already known.
      let noName = null;
      await conn.cf?.ensureSubdomain(conn.identity.name).catch((err) => (noName = err));
      const result = await this.exec('npx', ['--yes', 'wrangler@4', 'deploy'], {
        cwd: this.dir(project),
        timeoutMs: 5 * 60_000,
        env: { CLOUDFLARE_API_TOKEN: conn.cfToken, CLOUDFLARE_ACCOUNT_ID: conn.accountId },
      });
      if (result.code !== 0) {
        const output = tail(result.stderr || result.stdout);
        // The usual way a custom domain fails: the sign-in may edit Workers but not the domain.
        if (project.domain && /\/zones\/[^)\s]*workers\/routes/.test(output)) throw new Error(DOMAIN_ACCESS(project.domain));
        if (/register a workers\.dev subdomain/i.test(output)) throw new Error(NO_WORKERS_NAME(conn.accountId, noName?.message));
        throw new Error(output);
      }
      let url = project.domain ? `https://${project.domain}` : tail(result.stdout, 20000).match(/https:\/\/[^\s]+\.workers\.dev/)?.[0];
      if (!url) {
        const subdomain = await conn.cf.subdomain();
        if (subdomain) url = `https://${project.slug}.${subdomain}.workers.dev`;
      }
      store.updateProject(project.id, { ...(url ? { url } : {}), deployed_commit: await git.head(this.exec, this.dir(project)) });
      store.finishRun(run.id, 'success', url ? `Deployed to ${url}` : 'Deployed.');
    } catch (err) {
      const message = err.code === 'ENOENT' ? 'npx was not found. Install Node.js with npm to deploy.' : err.message;
      store.finishRun(run.id, 'error', message);
    }
  }

  #ready(id) {
    const project = this.#available(id);
    return this.#here(project);
  }

  // One turn with Claude, then save and (when building) deploy whatever it changed.
  async #converse(project, run, text, mode) {
    const { store, exec } = this;
    const { id } = project;
    const dir = this.dir(project);
    const { apiKey } = this.settings.ai();
    const steps = [];
    // Claude is never started in a folder that is not the project: it would only build on nothing.
    if (this.#lost(store.getProject(id))) return void store.finishRun(run.id, 'error', FOLDER_LOST);
    // What the app uses on Cloudflare as the turn begins, to say afterwards what the turn changed.
    let uses = null;
    this.#live.set(run.id, steps);
    const stopper = new AbortController();
    this.#stops.set(id, stopper);
    try {
      const sessionId = store.getProject(id).claude_session_id;
      this.previews?.clearProblem(id);
      uses = await readServices(dir);
      // After a rewind the files no longer match what Claude remembers of this conversation.
      // And after the folder was put back, Claude may still believe it is missing.
      const before = store.listRuns(id).filter((entry) => entry.id !== run.id && (['prompt', 'plan', 'rewind'].includes(entry.kind) || (entry.kind === 'mend' && entry.status === 'success'))).at(-1)?.kind;
      if (sessionId && (before === 'rewind' || before === 'mend')) text = `${before === 'mend' ? MENDED_NOTE : REWOUND_NOTE}\n\n${text}`;
      const reply = await runClaude({ exec, cwd: dir, prompt: text, sessionId, apiKey, mode, model: project.model, effort: project.effort ?? this.settings.defaults().effort, skills: this.skills, onUsage: (usage) => this.#noteUsage(id, usage), signal: stopper.signal, onStep: (step) => steps.push(step), talk: (say) => this.#talks.set(id, { say, steps }), onStart: (start) => Array.isArray(start.slash_commands) && store.setSetting(COMMANDS, JSON.stringify(start.slash_commands.filter((name) => typeof name === 'string' && !name.startsWith('_')).slice(0, 300))) });
      store.updateProject(id, { claude_session_id: reply.sessionId });
      this.health?.heard(null);
      // The last thing Claude says is the reply itself, so it is not repeated as a step.
      if (steps.at(-1)?.kind === 'say') steps.pop();
      store.finishRun(run.id, 'success', reply.text, steps);
      // A reply that asks, or any reply while planning, is waiting on the owner. Questions Claude
      // put to them outright are what the notice quotes.
      const asked = steps.findLast((step) => step.kind === 'ask');
      const asks = !!asked || mode === 'plan' || /\?\s*$/.test(reply.text ?? '');
      if (asks || !this.#queue.get(id)?.length) this.#tell(project, asks ? 'asks' : 'done', asked?.questions[0].question ?? reply.text);
    } catch (err) {
      // Stopping is the owner's own doing, so it is neither a failure nor news to send them.
      if (err.stopped) store.finishRun(run.id, 'stopped', 'Stopped. Anything already changed is still in the files; say what to do next.', steps);
      else {
        store.finishRun(run.id, 'error', err.message, steps);
        this.health?.heard(err.message);
        this.#tell(project, 'failed', err.message);
      }
      return;
    } finally {
      this.#talks.delete(id);
      this.#stops.delete(id);
      this.#live.delete(run.id);
      // Whether the turn ended well or not: what it left in the files is what the app now uses.
      if (uses) await this.#sayServices(id, uses, await readServices(dir)).catch(() => {});
    }
    let changed = false;
    try {
      changed = await git.commitAll(exec, dir, (run.prompt ?? text).split('\n')[0].slice(0, 72), this.settings.connections().identity);
      store.setRunCommit(run.id, await git.head(exec, dir));
    } catch (err) {
      store.finishRun(store.createRun(id, 'push').id, 'error', err.message);
    }
    const current = store.getProject(id);
    this.#keepPreview(current);
    if (changed || !current.repo_full_name || (mode === 'build' && !current.url)) {
      await this.#sync(id, { deploy: mode === 'build' && (changed || !current.url) });
    }
  }

  // Says in the conversation which Cloudflare services a turn brought into the app or took out
  // of it, so that nothing is used on the owner's account without their being told.
  async #sayServices(id, before, after) {
    const { store } = this;
    const say = (text) => store.finishRun(store.createRun(id, 'cloud').id, 'success', text);
    const had = new Set(before.map(serviceKey));
    const has = new Set(after.map(serviceKey));
    for (const service of after) if (!had.has(serviceKey(service))) say(added(service));
    const resources = store.listResources(id);
    for (const service of before) if (!has.has(serviceKey(service))) say(dropped(service, resources));
  }

  #start(project, shown, text, mode) {
    const run = this.store.createRun(project.id, mode === 'plan' ? 'plan' : 'prompt', shown);
    this.store.touchProject(project.id);
    this.#background(project.id, () => this.#converse(project, run, text, mode));
    return run;
  }

  // A prompt may be sent while the project is busy: it then waits in the queue for its turn.
  #checkPrompt(id, text) {
    text = String(text ?? '').trim();
    if (!text) throw new HttpError(400, 'Describe what you want to build or change');
    if (text.length > MAX_PROMPT) throw new HttpError(400, 'That prompt is too long (20,000 characters at most)');
    const waits = this.#busy.has(id);
    const project = this.#here(waits ? this.#get(id) : this.#ready(id));
    if ((this.#queue.get(id)?.length ?? 0) >= MAX_QUEUED) throw new HttpError(409, `${MAX_QUEUED} messages are already waiting. Let some of them run first.`);
    return { text, project };
  }

  // Starts the turn now. While Claude is working the message goes straight to it, as it would
  // typed into its terminal, and Claude decides when to take it up. Only when the project is busy
  // with something else (setting up, saving, deploying) does it wait in line.
  #submit(id, shown, sent) {
    sent = this.#mentions(id, sent);
    if (this.#busy.has(id)) {
      const talking = this.#talks.get(id);
      if (talking?.say(sent)) {
        talking.steps.push({ kind: 'you', text: shown });
        this.store.touchProject(id);
        return { id: randomUUID(), prompt: shown, joined: true };
      }
      const entry = { id: randomUUID(), shown, sent };
      this.#queue.set(id, [...(this.#queue.get(id) ?? []), entry]);
      return { id: entry.id, prompt: shown, queued: true };
    }
    const project = this.#ready(id);
    return this.#start(project, shown, sent, project.phase === 'plan' ? 'plan' : 'build');
  }

  #runQueued(id) {
    const waiting = this.#queue.get(id);
    if (!waiting?.length || this.#busy.has(id)) return;
    const project = this.store.getProject(id);
    // A live session has the project to itself, so the queue waits until it is ended.
    if (!project || project.status !== 'ready') return void this.#queue.delete(id);
    if (this.#sessions.has(id)) return;
    const [next, ...rest] = waiting;
    rest.length ? this.#queue.set(id, rest) : this.#queue.delete(id);
    this.#start(project, next.shown, next.sent, project.phase === 'plan' ? 'plan' : 'build');
  }

  // Takes back a prompt that has not started yet.
  unqueue(id, queuedId) {
    const waiting = this.#queue.get(id) ?? [];
    if (!waiting.some((entry) => entry.id === queuedId)) throw new HttpError(404, 'That message has already started');
    const rest = waiting.filter((entry) => entry.id !== queuedId);
    rest.length ? this.#queue.set(id, rest) : this.#queue.delete(id);
  }

  prompt(id, input) {
    const { text } = this.#checkPrompt(id, input);
    return this.#submit(id, text, text);
  }

  // The owner's answers to the questions Claude asked in its last turn, sent as their next
  // message: [{ picked: [labels], other: 'their own words' }], one for each question in order.
  answer(id, runId, answers) {
    const last = this.store.listRuns(id).findLast((run) => run.kind === 'prompt' || run.kind === 'plan');
    const asked = last?.id === runId && last.status === 'success' ? last.activity.findLast((step) => step.kind === 'ask') : null;
    if (!asked) throw new HttpError(409, 'Those questions are no longer waiting for an answer');
    const lines = asked.questions.map((entry, at) => {
      const given = Array.isArray(answers) ? answers[at] : null;
      const picked = (Array.isArray(given?.picked) ? given.picked : []).map(String).filter((label) => entry.options.some((option) => option.label === label));
      const own = String(given?.other ?? '').trim().slice(0, 2000);
      const said = [...(entry.multi ? picked : picked.slice(0, 1)).map((label) => label.replace(/\s*\(Recommended\)\s*$/i, '')), own].filter(Boolean).join(', ');
      if (!said) throw new HttpError(400, 'Answer every question first');
      return `${entry.question} → ${said}`;
    });
    const { text } = this.#checkPrompt(id, lines.join('\n'));
    return this.#submit(id, text, `My answers to your questions:\n${lines.map((line) => `- ${line}`).join('\n')}`);
  }

  // A prompt with files for Claude to look at: [{ name, type, data }] with base64 data.
  async promptWithFiles(id, input, files) {
    const { text, project } = this.#checkPrompt(id, input);
    const saved = await this.#saveFiles(project, files);
    const shown = `${text}\n\n[${saved.length} ${saved.length === 1 ? 'file' : 'files'} attached: ${saved.map((file) => file.name).join(', ')}]`;
    // Claude Code looks at a file by reading it, so the prompt says where they are.
    const sent = `${text}\n\nI attached ${saved.length === 1 ? 'a file' : 'files'} for you to look at before answering. Read pictures, PDFs and text with the Read tool. You cannot watch a video: the pictures named after a video are frames taken from it, in order.\n${saved.map((file) => `- ${file.path}`).join('\n')}`;
    return this.#submit(id, shown, sent);
  }

  // Attachments are kept beside the code but out of the repository, since a screenshot is not part
  // of the app. Claude can copy one into the app when asked to use it.
  async #saveFiles(project, files) {
    if (!Array.isArray(files) || !files.length) throw new HttpError(400, 'No files were attached');
    if (files.length > MAX_FILES) throw new HttpError(400, `Attach ${MAX_FILES} files at most`);
    const dir = this.dir(project);
    await mkdir(join(dir, ATTACHMENTS), { recursive: true });
    await this.#exclude(dir, `${ATTACHMENTS}/`);
    const saved = [];
    const stamp = Date.now();
    for (const [index, file] of files.entries()) {
      const bytes = Buffer.from(String(file?.data ?? ''), 'base64');
      if (!bytes.length) throw new HttpError(400, 'An attached file was empty');
      if (bytes.length > MAX_ATTACHMENT_BYTES) throw new HttpError(400, 'Each file can be 25 MB at most');
      // The name is only ever letters, digits, dots and dashes, so it cannot leave the folder.
      const name = String(file?.name ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'file';
      const path = `${ATTACHMENTS}/${stamp}-${index + 1}-${name}`;
      await writeFile(join(dir, path), bytes);
      saved.push({ name, path });
    }
    return saved;
  }

  // Puts the code back to how it was when an earlier turn finished. Nothing is lost: the rewind is
  // saved as a new change on top, so it can itself be rewound.
  rewind(id, runId) {
    const project = this.#ready(id);
    const target = this.store.listRuns(id).find((entry) => entry.id === runId);
    if (!target?.commit_id) throw new HttpError(404, 'That point in the conversation cannot be returned to');
    return this.#restore(project, target.commit_id, `after “${(target.prompt ?? '').split('\n')[0].slice(0, 60)}”`);
  }

  // Every saved version of the code, newest first, with where each one stands: the one in use,
  // saved to GitHub, and the one that is live.
  async versions(id) {
    const project = this.#here(this.#get(id));
    const saved = await git.log(this.exec, this.dir(project));
    const total = saved.length ? await git.count(this.exec, this.dir(project)) : 0;
    const pushedAt = saved.findIndex((version) => version.id === project.pushed_commit);
    return saved.map((version, at) => ({ ...version, number: total - at, current: at === 0, onGithub: pushedAt !== -1 && at >= pushedAt, live: !!project.url && version.id === project.deployed_commit }));
  }

  // Goes back to any saved version. Like a rewind, it is saved as a new version on top.
  async revert(id, versionId) {
    const project = this.#ready(id);
    const saved = await git.log(this.exec, this.dir(project));
    const target = saved.find((version) => version.id === versionId);
    if (!target) throw new HttpError(404, 'That version was not found');
    if (target === saved[0]) throw new HttpError(400, 'The code is already at that version');
    return this.#restore(this.#ready(id), target.id, `at “${target.title.slice(0, 60)}”`);
  }

  #restore(project, commit, where) {
    const { id } = project;
    const run = this.store.createRun(id, 'rewind');
    this.store.touchProject(id);
    this.#background(id, async () => {
      const dir = this.dir(project);
      try {
        if (!(await git.has(this.exec, dir, commit))) throw new Error('That point is from before this project\'s code was started again, so it cannot be returned to.');
        await git.restoreTo(this.exec, dir, commit);
        const changed = await git.commitAll(this.exec, dir, `Go back to how it was ${where}`.slice(0, 100), this.settings.connections().identity);
        this.store.setRunCommit(run.id, await git.head(this.exec, dir));
        this.store.finishRun(run.id, 'success', changed ? `Code put back to how it was ${where}.` : `The code is already as it was ${where}.`);
        if (changed) await this.#sync(id, { deploy: true });
      } catch (err) {
        this.store.finishRun(run.id, 'error', err.message);
      }
    });
    return run;
  }

  // The project's files, for reading. Only what git tracks is listed, so nothing ignored is exposed.
  async files(id) {
    const project = this.#here(this.#get(id));
    return git.files(this.exec, this.dir(project));
  }

  async file(id, path) {
    if (!(await this.files(id)).includes(path)) throw new HttpError(404, 'File not found');
    const bytes = await readFile(join(this.dir(this.#get(id)), path));
    // A picture is shown as one, which `picture` below hands over.
    const picture = !!ICON_TYPES[extname(path).toLowerCase()] && bytes.length <= MAX_PICTURE_BYTES;
    if (bytes.length > MAX_FILE_BYTES) return { path, text: null, picture, note: 'This file is too large to show.' };
    if (bytes.includes(0)) return { path, text: null, picture, note: 'This file is not text.' };
    return { path, text: bytes.toString('utf8'), picture };
  }

  // A picture among the project's files, for the route that serves it.
  async picture(id, path) {
    const type = ICON_TYPES[extname(path).toLowerCase()];
    if (!type || !(await this.files(id)).includes(path)) throw new HttpError(404, 'Picture not found');
    const content = await readFile(join(this.dir(this.#get(id)), path));
    if (content.length > MAX_PICTURE_BYTES) throw new HttpError(413, 'This picture is too large to show.');
    return { type, content };
  }

  // What one turn changed, as a diff.
  async changes(id, runId) {
    const project = this.#get(id);
    const run = this.store.getRun(runId);
    if (run?.project_id !== id || !run.commit_id) throw new HttpError(404, 'No recorded changes for that turn');
    this.#here(project);
    if (!(await git.has(this.exec, this.dir(project), run.commit_id))) throw new HttpError(404, 'That turn is from before this project\'s code was started again, so its changes are no longer kept');
    const diff = await git.show(this.exec, this.dir(project), run.commit_id);
    return { diff: diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n… (cut short)` : diff };
  }

  dismissPreviewProblem(id) {
    this.#get(id);
    this.previews?.clearProblem(id);
  }

  // Ends planning, whenever the owner decides, and builds what was agreed so far.
  build(id) {
    const project = this.#ready(id);
    if (project.phase !== 'plan') throw new HttpError(409, 'This project is already being built');
    this.store.updateProject(id, { phase: 'build' });
    return this.#start({ ...project, phase: 'build' }, 'Build it', BUILD_REQUEST, 'build');
  }

  // Keeps what a turn says about the conversation's size. A model's capacity is kept only when it
  // is the model this conversation is on, since a turn can also use smaller ones for odd jobs.
  #noteUsage(id, { model, used, windowOf, window }) {
    if (windowOf) {
      const on = this.store.context(id).model;
      if (on && (on === windowOf || on.startsWith(windowOf) || windowOf.startsWith(on))) this.store.noteContext(id, { window });
    } else this.store.noteContext(id, { model, used });
  }

  // Has Claude review the architecture: it writes what it found as a page, then asks which of its
  // suggestions to take further. Nothing is changed until the owner picks one.
  async review(id) {
    const project = this.#ready(id);
    if (project.phase !== 'build') throw new HttpError(409, 'Build the app first: there is nothing to review yet');
    const dir = this.dir(project);
    await this.#exclude(dir, '.flare0/');
    const history = (await git.log(this.exec, dir).catch(() => [])).slice(0, 30).map((version) => `- ${version.title}`).join('\n');
    return this.#start(project, 'Review the architecture', reviewRequest(history), 'build');
  }

  // The ways of working offered beside the message box: see ways.js.
  ways() {
    return waysOffered(this.skillCommands, this.pretend);
  }

  // Starts one of them. `about` is what the owner said it is about, where it asks. It is shown in
  // the chat by its own name, and reaches Claude as the slash command that starts its skill.
  way(id, wayId, about) {
    const way = WAYS.find((each) => each.id === wayId);
    const command = way?.skill ? (this.skillCommands[way.skill] ?? (this.pretend ? `mattpocock-skills:${way.skill}` : null)) : null;
    if (!way || (way.skill && !command)) throw new HttpError(404, 'That way of working is not available here');
    if (!way.skill) return this.review(id);
    about = String(about ?? '').trim();
    if (way.needs && !about) throw new HttpError(400, way.ask);
    const { text } = this.#checkPrompt(id, about ? `${way.title}: ${about}` : way.title);
    return this.#submit(id, text, `/${command}${about ? ` ${about}` : ''}`);
  }

  // The page the last review left, and when: served shut in a sandbox, since Claude wrote it.
  async reviewPage(id) {
    const project = this.#get(id);
    try {
      return await readFile(join(this.dir(project), REVIEW_FILE));
    } catch {
      throw new HttpError(404, 'No review yet');
    }
  }

  // Keeps a folder that sits beside the code out of its repository.
  async #exclude(dir, folder) {
    const exclude = join(dir, '.git', 'info', 'exclude');
    const excluded = await readFile(exclude, 'utf8').catch(() => '');
    if (!excluded.split('\n').includes(folder)) await writeFile(exclude, `${excluded.replace(/\n*$/, '\n')}${folder}\n`);
  }

  // Puts back a project's folder that has gone from this computer, or lost its saved versions.
  // 'github' brings back what was saved there. 'fresh' starts the code again from the starter
  // project, keeping the conversation. 'find' takes the folder the owner points at, for one they
  // moved or renamed. Whichever it is, files found in the folder are never overwritten or removed.
  async mend(id, { how, path } = {}) {
    const project = this.#available(id);
    if (project.status !== 'ready') throw new HttpError(409, 'This project did not finish setting up');
    const lost = this.#lost(project);
    if (!lost) throw new HttpError(409, 'This project\'s folder is in place');
    if (how === 'find') return this.#moveTo(project, path);
    if (how !== 'github' && how !== 'fresh') throw new HttpError(400, 'Choose how to bring the folder back');
    const conn = this.settings.connections();
    const saved = !!(project.clone_url && project.pushed_commit);
    if (how === 'github' && !saved) throw new HttpError(400, 'Nothing of this project was saved to GitHub');
    if (how === 'github' && !conn.github) throw new HttpError(400, 'Connect GitHub in Settings first, then bring the folder back');
    const { store, exec } = this;
    const run = store.createRun(id, 'mend');
    store.touchProject(id);
    this.#background(id, async () => {
      const dir = this.dir(project);
      try {
        await mkdir(dir, { recursive: true });
        // What is left of a damaged history is set aside in the folder, not deleted and not built on.
        const aside = existsSync(join(dir, '.git')) ? `.flare0-old-history-${Date.now()}` : null;
        if (aside) await rename(join(dir, '.git'), join(dir, aside));
        await git.init(exec, dir);
        if (aside) await this.#exclude(dir, `${aside}/`);
        if (how === 'github') {
          await git.addRemote(exec, dir, project.clone_url);
          await git.adopt(exec, dir, await conn.githubToken());
          store.updateProject(id, { pushed_commit: await git.head(exec, dir) });
        } else {
          for (const [file, content] of Object.entries({ ...templateFiles({ name: project.name, slug: project.slug, d1: project.wants_d1 ? { id: D1_PLACEHOLDER, name: project.slug } : null }), ...setupFiles({ name: project.name, skills: this.skills }) })) {
            if (existsSync(join(dir, file))) continue;
            await mkdir(dirname(join(dir, file)), { recursive: true });
            await writeFile(join(dir, file), content);
          }
          // What was saved to GitHub before stays there untouched: the new start gets a repository
          // of its own. One that was made and never saved to is simply used.
          if (saved) store.updateProject(id, { repo_full_name: null, repo_url: null, clone_url: null, pushed_commit: null });
          else if (project.clone_url) await git.addRemote(exec, dir, project.clone_url);
        }
        if (existsSync(join(dir, ATTACHMENTS))) await this.#exclude(dir, `${ATTACHMENTS}/`);
        const kept = await git.commitAll(exec, dir, how === 'github' ? 'Keep the files found in the folder' : 'Start again from the starter project', this.settings.connections().identity);
        store.setRunCommit(run.id, await git.head(exec, dir));
        const what = lost === 'gone' ? 'This project\'s folder was missing on this computer.' : 'This project\'s folder had lost its saved versions.';
        store.finishRun(run.id, 'success', how === 'github' ? `${what} flare0 brought it back from GitHub, as it was last saved there.${kept ? ' The files it found in the folder were kept, as a new version on top.' : ''}` : `${what} flare0 started its code again from the starter project${lost === 'bare' ? ', leaving the files it found as they were' : ''}. The conversation is kept.`);
      } catch (err) {
        // A history started here and not finished would pass for a whole one, so it is taken away again.
        await rm(join(dir, '.git'), { recursive: true, force: true }).catch(() => {});
        if (lost === 'gone') await rmdir(dir).catch(() => {});
        const why = err.empty ? 'The copy on GitHub turned out to be empty. Start again from the starter project instead.' : err.missing ? 'GitHub did not hand over this project\'s code. It is no longer there, or this GitHub sign-in cannot see it. Sign in to GitHub again in Settings and try once more, or start again from the starter project.' : /could not resolve host|unable to access|timed out/i.test(err.message) ? 'GitHub could not be reached. Check the internet connection and try again.' : /authentication|403|401|denied/i.test(err.message) ? 'GitHub did not let flare0 in. Sign in to GitHub again in Settings, then try again.' : err.message;
        return void store.finishRun(run.id, 'error', why);
      }
      this.#keepPreview(store.getProject(id));
      await this.#sync(id);
    });
    return run;
  }

  // The folder a project was moved to. It has to be this project: the version the code was last
  // on must be among the ones saved in it.
  async #moveTo(project, path) {
    const { store, exec } = this;
    const { id } = project;
    path = String(path ?? '').trim();
    if (!path || !isAbsolute(path)) throw new HttpError(400, 'Pick the folder this project is in now');
    path = resolve(path);
    const was = this.dir(project);
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(400, 'That is not a folder. Pick the folder this project is in now.');
    if (store.listProjects().some((other) => other.id !== id && resolve(this.dir(other)) === path)) throw new HttpError(400, 'That folder belongs to another project');
    const known = project.head_commit ?? store.listRuns(id).findLast((entry) => entry.commit_id)?.commit_id;
    const same = existsSync(join(path, '.git')) && (known ? await git.has(exec, path, known) : existsSync(join(path, 'wrangler.toml')));
    if (!same) throw new HttpError(400, `That folder does not hold this project's saved versions. Pick the one that used to be called ${basename(was)}.`);
    // Claude files its conversations by folder, so they go along to where the folder is now.
    await cp(join(this.transcriptsRoot, folderName(was)), join(this.transcriptsRoot, folderName(path)), { recursive: true, force: false }).catch(() => {});
    store.updateProject(id, { dir: path });
    // A preview still running is running in the folder that was left.
    this.previews?.stop(id);
    store.finishRun(store.createRun(id, 'mend').id, 'success', `This project's folder was not where flare0 left it. It now uses the folder you pointed to: ${path}`);
    this.#background(id, () => this.#sync(id));
    this.#keepPreview(store.getProject(id));
    return store.listRuns(id).at(-1);
  }

  // Dev mode on: stop deploying (whatever is already live stays live). Off: go live now.
  setDev(id, on) {
    const project = this.#ready(id);
    if (!on && project.imported) throw new HttpError(409, NOT_LIVE_HERE);
    if (!on) this.settings.cloudflare();
    this.store.updateProject(id, { dev: on ? 1 : 0 });
    if (!on && project.phase === 'build') this.#background(id, () => this.#sync(id, { deploy: true }));
    return this.#view(this.store.getProject(id));
  }

  // A project's conversations with Claude, newest first, marking the one in use.
  conversations(id) {
    const project = this.#get(id);
    return this.store.listConversations(id).map((entry) => ({ ...entry, title: entry.title?.split('\n')[0].slice(0, 80) ?? null, current: entry.id === project.conversation_id }));
  }

  // Starts a fresh conversation: Claude begins without the earlier one's memory, but the code,
  // glossary and the decision records are all still there for it to read.
  newConversation(id) {
    const project = this.#ready(id);
    if (!this.store.listRuns(id).some((run) => run.prompt)) return this.detail(id);
    this.store.startConversation(id);
    if (project.phase === 'plan') this.store.updateProject(id, { phase: 'build' });
    return this.detail(id);
  }

  // Goes back to an earlier conversation, which Claude resumes with its memory of it.
  openConversation(id, conversationId) {
    this.#ready(id);
    if (!this.store.openConversation(id, String(conversationId ?? ''))) throw new HttpError(404, 'Conversation not found');
    return this.detail(id);
  }

  // The domains on the Cloudflare account that this app could be given an address under.
  async domains(id) {
    const project = this.#get(id);
    const { cf } = this.settings.connections();
    let zones = [];
    try {
      zones = cf ? await cf.zones() : [];
    } catch {
      // Not every API token may list domains; the address can still be typed.
    }
    // When this flare0 names the domains apps may use, only those are offered, the first suggested.
    // Otherwise every domain on the account is, and the one other projects already use is suggested.
    const { appDomains } = this;
    if (appDomains.length) zones = zones.length ? appDomains.filter((name) => zones.includes(name)) : appDomains;
    const inUse = this.store.listProjects().map((other) => other.domain && zones.filter((zone) => other.domain.endsWith(`.${zone}`))[0]).filter(Boolean)[0];
    return { domain: project.domain ?? null, zones, suggested: (appDomains.length ? zones[0] : inUse) ?? null, name: project.slug };
  }

  // Gives the deployed app an address on a domain of your own (or, with nothing, takes it back to
  // its workers.dev address). Written into wrangler.toml, so Wrangler sets up DNS and the certificate.
  async setDomain(id, input) {
    const project = this.#ready(id);
    const domain = String(input ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') || null;
    if (domain && !DOMAIN.test(domain)) throw new HttpError(400, 'Enter an address like app.example.com');
    if (domain) {
      const { zones } = await this.domains(id);
      if (zones.length && !zones.some((zone) => domain === zone || domain.endsWith(`.${zone}`))) {
        throw new HttpError(400, `${domain} is not on a domain in your Cloudflare account (${zones.join(', ')}).`);
      }
    }
    if (domain === (project.domain ?? null)) return this.#view(project);
    const dir = this.dir(project);
    const file = join(dir, 'wrangler.toml');
    await writeFile(file, withDomain(await readFile(file, 'utf8'), domain));
    this.store.updateProject(id, { domain });
    this.#background(id, async () => {
      await git.commitAll(this.exec, dir, domain ? `Use ${domain}` : 'Go back to the workers.dev address', this.settings.connections().identity);
      await this.#sync(id, { deploy: true });
    });
    return this.#view(this.store.getProject(id));
  }

  // Puts the code as it is now on the internet. The one way anything goes live.
  // A project brought in from another flare0 goes live only from Hosting, where what it is tied
  // to has been looked at (`arrived`), and only once all of it is on this Cloudflare account.
  deploy(id, { arrived = false } = {}) {
    const project = this.#ready(id);
    if (project.phase !== 'build') throw new HttpError(409, 'There is nothing to deploy until the app has been built');
    this.settings.cloudflare();
    if (project.imported) return this.#goLiveHere(project, arrived);
    this.#background(id, () => this.#sync(id, { deploy: true, asked: true }));
  }

  async #goLiveHere(project, arrived) {
    const { id } = project;
    if (!arrived) throw new HttpError(409, NOT_LIVE_HERE);
    const stuck = (await this.arrival(id)).checks.find((check) => check.state === 'stuck');
    if (stuck) throw new HttpError(409, stuck.text);
    const toml = await readFile(join(this.dir(project), 'wrangler.toml'), 'utf8').catch(() => '');
    this.#ready(id);
    // A Worker of this name, if one is there, is this app's: its owner has just said so. The
    // same goes for the database it asked for, so that a second one is not made for it.
    this.store.addResource(id, 'worker', project.slug, project.slug);
    const database = project.wants_d1 ? this.#ties(toml).stores.find((store) => store.kind === 'd1') : null;
    if (database) this.store.addResource(id, 'd1', database.id, project.slug);
    this.store.updateProject(id, { imported: null });
    this.#background(id, () => this.#sync(id, { deploy: true, asked: true }));
  }

  // What the app is tied to, leaving out a database that is still to be made for it.
  #ties(toml) {
    const found = ties(toml);
    return { ...found, stores: found.stores.filter((store) => store.id !== D1_PLACEHOLDER) };
  }

  // What a project brought in from another flare0 is tied to, and whether each of those things is
  // on the Cloudflare account this flare0 uses: { was, checks: [{ kind, state, text, … }] }, or
  // null for a project that was made here or has gone live here since. A state is "ok", "stuck"
  // (going live would fail or reach the wrong thing) or "unsure" (Cloudflare would not say).
  async arrival(id) {
    const project = this.#get(id);
    if (!project.imported) return null;
    let was = null;
    let use = {};
    try {
      ({ url: was = null, use = {} } = JSON.parse(project.imported));
    } catch {}
    const { cf } = this.settings.connections();
    if (!cf) return { was, checks: [{ kind: 'account', state: 'stuck', text: 'Connect Cloudflare in Settings first.' }] };
    const { stores, addresses } = this.#ties(await readFile(join(this.dir(project), 'wrangler.toml'), 'utf8').catch(() => ''));
    const checks = [];
    const exists = await cf.workerExists(project.slug).catch(() => null);
    checks.push(
      exists
        ? { kind: 'worker', state: 'ok', text: `Your Cloudflare account already has a Worker called ${project.slug}. Going live replaces its code with this project's, which is right if it is this app, copied over.` }
        : { kind: 'worker', state: exists === false ? 'ok' : 'unsure', text: exists === false ? `It will run as a new Worker called ${project.slug} on your Cloudflare account.` : `flare0 could not see whether a Worker called ${project.slug} is already on your Cloudflare account. If one is, going live replaces its code.` },
    );
    for (const store of stores) {
      const what = `the ${STORE_NAMES[store.kind]} it calls ${store.binding || 'its own'}`;
      const there = await (store.kind === 'kv' ? cf.hasKv(store.id) : cf.hasD1(store.id));
      checks.push({
        kind: store.kind,
        id: store.id,
        binding: store.binding,
        state: there ? 'ok' : there === false ? 'stuck' : 'unsure',
        // The one on this account that stands for it, when whoever brought the project in said.
        ...(there === false && use?.[store.id] ? { suggested: use[store.id] } : {}),
        text: there ? `${what[0].toUpperCase()}${what.slice(1)} is on your Cloudflare account.` : there === false ? `Its settings point at ${what} on the Cloudflare account it came from (${store.id}), which is not on yours. Give the id of the one on your account.` : `flare0 could not see whether ${what} (${store.id}) is on your Cloudflare account.`,
      });
    }
    let zones = null;
    if (addresses.length) zones = await cf.zones().catch(() => null);
    for (const address of addresses) {
      const mine = zones && zones.some((zone) => address === zone || address.endsWith(`.${zone}`));
      checks.push({
        kind: 'address',
        address,
        state: mine ? 'ok' : zones ? 'stuck' : 'unsure',
        text: mine ? `It will answer on ${address}, which is on a domain in your Cloudflare account.` : zones ? `Its settings ask for the address ${address}, on a domain that is not in your Cloudflare account. Change or remove the address below.` : `flare0 could not see whether ${address} is on a domain in your Cloudflare account.`,
      });
    }
    return { was, checks };
  }

  // Points a project brought in from another flare0 at a store on this Cloudflare account, in
  // place of the one it was bound to where it came from.
  async relink(id, { from, to } = {}) {
    const project = this.#ready(id);
    if (!project.imported) throw new HttpError(409, 'This project is already live here');
    to = String(to ?? '').trim();
    const file = join(this.dir(project), 'wrangler.toml');
    const toml = await readFile(file, 'utf8').catch(() => '');
    const store = this.#ties(toml).stores.find((entry) => entry.id === from);
    if (!store) throw new HttpError(404, 'That is no longer in this project\'s settings');
    if (!STORE_ID.test(to)) throw new HttpError(400, `Paste the id of the ${STORE_NAMES[store.kind]}: letters a to f and digits, as Cloudflare shows it.`);
    const there = await (store.kind === 'kv' ? this.settings.cloudflare().hasKv(to) : this.settings.cloudflare().hasD1(to));
    if (there === false) throw new HttpError(400, `Your Cloudflare account has no ${STORE_NAMES[store.kind]} with that id.`);
    this.#ready(id);
    await writeFile(file, toml.split(`"${from}"`).join(`"${to}"`));
    // Saved like any other change, which also sends it to GitHub. Nothing goes live.
    this.#background(id, async () => {
      await git.commitAll(this.exec, this.dir(project), `Use this account's ${STORE_NAMES[store.kind]}${store.binding ? ` for ${store.binding}` : ''}`, this.settings.connections().identity);
      await this.#sync(id);
    });
    return this.#view(this.store.getProject(id));
  }

  // After a connection is added: save and deploy the projects that were waiting for it.
  syncPending() {
    const conn = this.settings.connections();
    for (const project of this.store.listProjects()) {
      if (this.#busy.has(project.id)) this.#syncAgain.add(project.id);
      if (project.status !== 'ready' || this.#busy.has(project.id)) continue;
      const deploy = !!conn.cf && !project.dev && project.phase === 'build' && !project.url;
      if (deploy || (conn.github && !project.repo_full_name)) this.#background(project.id, () => this.#sync(project.id, { deploy }));
    }
  }

  #terminals() {
    if (!this.terminals) throw new HttpError(403, 'Live sessions are off. Start flare0 with FLARE0_TERMINAL=1 to allow them from other devices.');
    return this.terminals;
  }

  // Opens the interactive Claude Code interface on this project's own conversation.
  async openSession(id, { cols, rows } = {}) {
    const terminals = this.#terminals();
    const project = this.#sessions.has(id) ? this.#get(id) : this.#ready(id);
    await terminals.start(project, {
      dir: this.dir(project),
      sessionId: project.claude_session_id,
      apiKey: this.settings.ai().apiKey,
      model: project.model,
      systemPrompt: BUILD_PROMPT,
      cols,
      rows,
    });
    this.#noteSession(id);
    this.store.touchProject(id);
    return this.sessionScreen(id);
  }

  // The current screen, or the news that the session has ended (which is when its work gets saved).
  // `seen` is the fingerprint of the screen the caller already has: an unchanged screen is not sent again.
  async sessionScreen(id, { seen = null, history = false } = {}) {
    const project = this.#get(id);
    const view = this.terminals && (await this.terminals.running(project)) ? await this.terminals.screen(project) : null;
    if (!view) {
      this.#endSession(id);
      return { open: false };
    }
    this.#noteSession(id);
    const hash = createHash('sha1').update(JSON.stringify(view)).digest('hex').slice(0, 16);
    return {
      open: true,
      hash,
      ...(hash === seen ? {} : { screen: view.text, cursor: view.cursor }),
      ...(history ? { history: await this.terminals.history(project) } : {}),
    };
  }

  async sessionInput(id, { text, key, cols, rows } = {}) {
    const project = this.#get(id);
    const terminals = this.#terminals();
    if (cols && rows) await terminals.resize(project, cols, rows);
    await terminals.send(project, { text, key });
  }

  async closeSession(id) {
    await this.#terminals().stop(this.#get(id));
    this.#endSession(id);
  }

  // Remembers when a session opened. One found already running (after a restart, say) is dated
  // from the last thing recorded here, so nothing said in it is missed.
  #noteSession(id) {
    if (this.#sessions.has(id)) return;
    const lastRun = this.store.listRuns(id).at(-1);
    this.#sessions.set(id, lastRun?.finished_at ?? lastRun?.started_at ?? new Date().toISOString());
  }

  // When a live session ends, what was said in it joins the Build thread, and whatever it changed
  // is committed, pushed and (when live) deployed, like any other change.
  #endSession(id) {
    const since = this.#sessions.get(id);
    if (!this.#sessions.delete(id)) return;
    const project = this.store.getProject(id);
    if (!project || this.#busy.has(id)) return;
    this.#background(id, async () => {
      await this.#importTurns(project, since).catch((err) => this.log(err));
      const changed = await git.commitAll(this.exec, this.dir(project), 'Changes from a live session', this.settings.connections().identity);
      if (changed) await this.#sync(id, { deploy: true });
    });
  }

  async #importTurns(project, since) {
    const transcript = await readTurns({ root: this.transcriptsRoot, cwd: this.dir(project), since });
    if (!transcript) return;
    // A session started before any prompt has a conversation of its own: Build continues it from here.
    this.store.updateProject(project.id, { claude_session_id: transcript.sessionId });
    for (const turn of transcript.turns) {
      const run = this.store.createRun(project.id, 'prompt', turn.prompt);
      this.store.finishRun(run.id, 'success', turn.reply || 'Done.', turn.steps);
    }
  }

  startPreview(id) {
    const project = this.#get(id);
    this.#here(project);
    if (!this.previews) throw new HttpError(400, 'Previews are not available');
    this.#previewsOff.delete(id);
    return this.previews.start(id, this.dir(project));
  }

  stopPreview(id) {
    this.#get(id);
    this.#previewsOff.add(id);
    this.previews?.stop(id);
  }

  // Whether the live app can be shown in flare0's frame. An app may forbid other sites from
  // framing it, and a preview is made to allow it, but the live app answers for itself: it is
  // asked, once for each version put live. `shown` is null while that cannot be told.
  async liveFrame(id) {
    const project = this.#get(id);
    if (!project.url) return { shown: null };
    const key = `${project.url} ${project.deployed_commit}`;
    const known = this.#liveFrames.get(id);
    if (known?.key === key) return { shown: known.shown };
    try {
      const answer = await this.fetch(project.url, { signal: AbortSignal.timeout(8000) });
      await answer.body?.cancel();
      this.#liveFrames.set(id, { key, shown: framable(answer.headers) });
    } catch {
      return { shown: null };
    }
    return { shown: this.#liveFrames.get(id).shown };
  }

  // What the Architecture, Security and Costs tabs show: read from the code and from Cloudflare.
  async insights(id) {
    const project = this.#here(this.#get(id));
    const insights = await inspectProject(this.dir(project), project);
    // What the app uses on Cloudflare, and where each of those things stands on the account.
    const resources = this.store.listResources(id);
    insights.architecture.services = (await readServices(this.dir(project))).map((service) => describe(service, resources, !!project.url));
    // When the architecture was last reviewed, if it has been.
    insights.review = statSync(join(this.dir(project), REVIEW_FILE), { throwIfNoEntry: false })?.mtime.toISOString() ?? null;
    const { cf } = this.settings.connections();
    let usage = null;
    if (cf && this.store.listResources(id).some((r) => r.type === 'worker')) {
      try {
        const until = new Date();
        const since = new Date(until.getTime() - STATS_DAYS * 86_400_000);
        const used = (await cf.usage([project.slug], since.toISOString(), until.toISOString()))[project.slug] ?? { requests: 0, errors: 0, cpuMs: 0 };
        usage = { periodDays: STATS_DAYS, requests: used.requests, errors: used.errors, cpuMs: Math.round(used.cpuMs), estCostUsd: estimateCost(used) };
      } catch (err) {
        usage = { error: err.message };
      }
    }
    return { ...insights, usage };
  }

  // How the live app is being used: its requests day by day, and, when it has an address on a
  // domain of the owner's, who is visiting. Each half reports its own failure, since they need
  // different permissions.
  async analytics(id) {
    const project = this.#get(id);
    const { cf } = this.settings.connections();
    if (!cf || !this.store.listResources(id).some((resource) => resource.type === 'worker')) return { traffic: null, visitors: null };
    const until = new Date();
    const since = new Date(until.getTime() - STATS_DAYS * 86_400_000);
    const traffic = cf.traffic(project.slug, since.toISOString(), until.toISOString()).then(
      (days) => ({ periodDays: STATS_DAYS, days: days.map((day) => ({ ...day, cpuMs: Math.round(day.cpuMs) })), requests: days.reduce((sum, day) => sum + day.requests, 0), errors: days.reduce((sum, day) => sum + day.errors, 0), cpuMs: Math.round(days.reduce((sum, day) => sum + day.cpuMs, 0)) }),
      (err) => ({ error: err.message }),
    );
    // Visitor numbers come from the domain, so an app on its workers.dev address has none.
    const live = project.domain && project.url === `https://${project.domain}`;
    const visitors = !live
      ? null
      : cf.visitors(project.domain, STATS_DAYS).then(
          (seen) => ({ ...seen, domain: project.domain, visits: seen.days.reduce((sum, day) => sum + day.visits, 0), requests: seen.days.reduce((sum, day) => sum + day.requests, 0) }),
          (err) => ({ error: err.message }),
        );
    return { traffic: await traffic, visitors: await visitors };
  }

  async delete(id) {
    const project = this.#available(id);
    // The Worker first, since what it is bound to cannot go while it is still there.
    const resources = this.store.listResources(id).sort((a, b) => (a.type === 'worker' ? 0 : 1) - (b.type === 'worker' ? 0 : 1));
    this.#busy.add(id);
    try {
      if (resources.length) {
        const cf = this.settings.cloudflare();
        for (const resource of resources) {
          try {
            if (resource.type === 'worker') await cf.deleteWorker(resource.cf_id);
            else if (resource.type === 'kv') await cf.deleteKv(resource.cf_id);
            // File storage with files still in it stays on Cloudflare: the files are the owner's.
            else if (resource.type === 'r2') await cf.deleteR2(resource.cf_id).catch(() => {});
            else await cf.deleteD1(resource.cf_id);
          } catch (err) {
            throw new HttpError(502, `Could not delete the ${STORE_NAMES[resource.type] ?? resource.type} "${resource.name}": ${err.message}. The project was kept so you can retry.`);
          }
          this.store.removeResource(resource.id);
        }
      }
      this.previews?.stop(id);
      await this.terminals?.stop(project);
      this.#queue.delete(id);
      this.#sessions.delete(id);
      await rm(this.dir(project), { recursive: true, force: true });
      this.store.deleteProject(id);
    } finally {
      this.#busy.delete(id);
    }
  }
}
