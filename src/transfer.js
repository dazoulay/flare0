// Moving projects from one flare0 to another: a different Mac, with its own GitHub and Cloudflare.
// Exporting writes one file. Importing reads it, fetches each project's code from GitHub, and puts
// its conversations back where Claude Code looks for them, so they carry on where they left off.
//
// The file holds, for each project, what flare0 remembers of it (its record, its conversations and
// everything said in them), what Claude Code remembers (its transcripts and notes), and the files
// attached in its chats, which are not in the repository. It never holds a setting, a token, a
// password, a key or a sign-in, and it names a repository without saying whose it is: whoever
// imports says where the repositories are now.

import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open as openFile, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { EFFORTS, MODELS } from './claude.js';
import { SCHEMA_VERSION, Store } from './db.js';
import * as git from './git.js';
import { ProjectsFolder } from './machine.js';
import { ATTACHMENTS, STORE_ID, managedDomain } from './projects.js';
import { Secrets } from './secrets.js';
import { Settings } from './settings.js';
import { defaultTranscriptsRoot, folderName } from './transcript.js';
import { HttpError, defaultDataDir, exec as realExec } from './util.js';

const FORMAT = 'flare0-projects';
const VERSION = 1;
// The one folder everything in the file sits in.
const TOP = 'flare0-projects';
export const EXTENSION = '.flare0projects';

// What stands in the file where the project's own folder, and Claude Code's folder for it, were
// named: both are somewhere else on the Mac the file is opened on.
const HERE = '@@flare0-project-folder@@';
const CLAUDE_HERE = '@@flare0-claude-folder@@';

// Everything named in a file of projects is checked against these before it is used as a path, a
// web address or an argument: the file comes from someone else's computer.
const SLUG = '[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?';
const SESSION = '[A-Za-z0-9][A-Za-z0-9-]{0,63}';
const FILE = '[A-Za-z0-9_][A-Za-z0-9._-]{0,199}';
const NOTE = '[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\\.md';
const whole = (pattern) => new RegExp(`^${pattern}$`);
const ENTRY = whole(`${TOP}/(?:|manifest\\.json|${SLUG}/(?:|project\\.json|sessions/(?:|${SESSION}\\.jsonl\\.gz)|memory/(?:|${NOTE})|attachments/(?:|${FILE})))`);
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const COMMIT = /^[0-9a-f]{40,64}$/;
const WHEN = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const RUN_KINDS = ['setup', 'repo', 'push', 'deploy', 'cloud', 'mend', 'plan', 'prompt', 'rewind'];
const RUN_STATUSES = ['success', 'error', 'stopped'];
const MAX_ENTRIES = 50_000;
const MAX_NOTE_BYTES = 1_000_000;
const MAX_RECORD_BYTES = 300_000_000;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
// A path as it reads inside a line of JSON, which is what a transcript is made of.
const inJson = (text) => JSON.stringify(text).slice(1, -1);

// Rewrites a stream of text a line at a time, swapping each [from, to]. A line is never cut in
// two, however large, so nothing is missed where two pieces meet.
function swapping(pairs) {
  pairs = pairs.filter(([from]) => from);
  const swap = (text) => pairs.reduce((out, [from, to]) => out.split(from).join(to), text);
  let held = [];
  return new Transform({
    transform(chunk, _encoding, done) {
      const end = chunk.lastIndexOf(10);
      if (end === -1) {
        held.push(chunk);
        return done();
      }
      const lines = Buffer.concat([...held, chunk.subarray(0, end + 1)]).toString('utf8');
      held = [chunk.subarray(end + 1)];
      done(null, swap(lines));
    },
    flush(done) {
      const last = Buffer.concat(held).toString('utf8');
      done(null, last ? swap(last) : undefined);
    },
  });
}

async function tar(exec, args, { cwd } = {}) {
  let result;
  try {
    // Without this the Mac's tar adds a second, hidden entry beside every file that has attributes.
    result = await exec('tar', args, { cwd, env: { COPYFILE_DISABLE: '1' }, timeoutMs: 60 * 60_000 });
  } catch {
    throw new Error('The tar command was not found on this computer.');
  }
  if (result.code !== 0) throw new Error(`tar failed: ${(result.stderr || result.stdout).trim().slice(-400)}`);
  return result.stdout;
}

const regular = async (path) => (await lstat(path).catch(() => null))?.isFile() === true;

// ---------------------------------------------------------------------------------------------
// Exporting

// A copy of a flare0 database to read from, so the one in use is never opened: not a byte of it or
// of the files beside it changes. Copied again if it changed while being copied.
async function snapshot(dataDir, into) {
  const name = ['appflare.db', 'flare0.db'].find((file) => existsSync(join(dataDir, file)));
  if (!name) throw new HttpError(400, `There is no flare0 database in ${dataDir}`);
  const source = join(dataDir, name);
  const sides = [source, `${source}-wal`];
  const state = async () => (await Promise.all(sides.map((file) => stat(file).then((info) => `${info.size}:${info.mtimeMs}`, () => 'none')))).join(' ');
  const copy = join(into, 'copy.db');
  for (let attempt = 0; attempt < 6; attempt++) {
    const before = await state();
    await copyFile(source, copy);
    await rm(`${copy}-wal`, { force: true });
    await rm(`${copy}-shm`, { force: true });
    await copyFile(`${source}-wal`, `${copy}-wal`).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if ((await state()) === before) {
      const db = new DatabaseSync(copy);
      try {
        if (db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok') return db;
      } catch {}
      db.close();
    }
    await sleep(400);
  }
  throw new HttpError(409, 'The database kept changing while it was being copied. Try again in a moment.');
}

// Every project in a database with what belongs to it, whichever version of flare0 made the
// database. The settings table, where the tokens and passwords of a command-line flare0 are, is
// never read.
function records(db, dataDir) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
  if (!tables.has('projects') || !tables.has('runs')) throw new HttpError(400, 'That database is not a flare0 database');
  const all = (sql, ...values) => db.prepare(sql).all(...values).map((row) => ({ ...row }));
  return all('SELECT * FROM projects ORDER BY created_at, rowid').map((project) => {
    let conversations = tables.has('conversations') ? all('SELECT * FROM conversations WHERE project_id = ? ORDER BY rowid', project.id) : [];
    let runs = all('SELECT * FROM runs WHERE project_id = ? ORDER BY rowid', project.id);
    // From before a project could have several conversations: everything said is the one.
    if (!conversations.length) {
      const id = randomUUID();
      conversations = [{ id, claude_session_id: project.claude_session_id ?? null, created_at: project.created_at }];
      runs = runs.map((run) => ({ ...run, conversation_id: id }));
      project = { ...project, conversation_id: id };
    }
    const resources = tables.has('resources') ? all('SELECT type, cf_id, name FROM resources WHERE project_id = ? ORDER BY id', project.id) : [];
    return { project, conversations, runs, resources, dir: project.dir ?? join(dataDir, 'projects', project.slug) };
  });
}

// The files of one kind in a folder whose names are safe to carry, largest names last.
async function plainFiles(folder, pattern) {
  const names = [];
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) if (entry.isFile() && pattern.test(entry.name)) names.push(entry.name);
  return names.sort();
}

// Writes the projects of a flare0 database into one file at `out`.
// `db` is a database to read (the one a running flare0 has open, or a copy), and `dataDir` the
// folder that flare0 keeps its data in, where projects made before the folder could be chosen are.
export async function exportProjects({ db, dataDir, out, only = null, exec = realExec, transcriptsRoot = defaultTranscriptsRoot(), version = null, progress = () => {} }) {
  const found = records(db, dataDir);
  const wanted = found.filter(({ project }) => !only || only.includes(project.slug));
  const missing = (only ?? []).filter((slug) => !found.some(({ project }) => project.slug === slug));
  if (missing.length) throw new HttpError(400, `No project here is called ${missing.join(', ')}`);
  if (!wanted.length) throw new HttpError(400, 'There are no projects to export');
  const staging = await mkdtemp(join(tmpdir(), 'flare0-export-'));
  const exported = [];
  const skipped = [];
  try {
    const top = join(staging, TOP);
    await mkdir(top);
    for (const [at, { project, conversations, runs, resources, dir }] of wanted.entries()) {
      const { slug, name } = project;
      progress(`Exporting ${name} (${at + 1} of ${wanted.length})…`);
      const skip = (why) => skipped.push({ slug, name, why });
      if (project.status !== 'ready') {
        skip('It did not finish setting up.');
        continue;
      }
      if (!whole(SLUG).test(slug)) {
        skip('Its folder name is not one flare0 can carry.');
        continue;
      }
      const repo = String(project.repo_full_name ?? '').split('/').pop();
      if (!REPO.test(repo)) {
        skip('Its code is not on GitHub yet, and GitHub is where an import fetches the code from.');
        continue;
      }
      const notes = [];
      const unsaved = !!(project.head_commit && project.pushed_commit && project.head_commit !== project.pushed_commit);
      if (unsaved) notes.push('Its latest changes are not on GitHub yet, so they will not come along. Send it one more message, or wait for it to save, and export again.');
      const folder = join(top, slug);
      await mkdir(folder);

      // Where the project is, both as flare0 names it and as the system does, which is the name
      // Claude Code files its conversations under.
      const places = [...new Set([await realpath(dir).catch(() => dir), dir])];
      const claudeDirs = places.map((place) => join(transcriptsRoot, folderName(place)));
      const stands = [...claudeDirs.map((place) => [place, CLAUDE_HERE]), ...places.map((place) => [place, HERE])];

      // The conversations Claude can still be returned to: the one in use and any left open.
      const sessions = [];
      const ids = [...new Set([project.claude_session_id, ...conversations.map((talk) => talk.claude_session_id)].filter((id) => typeof id === 'string' && whole(SESSION).test(id)))];
      for (const id of ids) {
        const file = (await Promise.all(claudeDirs.map(async (place) => ((await regular(join(place, `${id}.jsonl`))) ? join(place, `${id}.jsonl`) : null)))).find(Boolean);
        if (!file) continue;
        await mkdir(join(folder, 'sessions'), { recursive: true });
        await pipeline(createReadStream(file), swapping(stands.map(([from, to]) => [inJson(from), to])), createGzip(), createWriteStream(join(folder, 'sessions', `${id}.jsonl.gz`)));
        sessions.push(id);
      }
      if (project.claude_session_id && !sessions.includes(project.claude_session_id)) notes.push('Claude Code no longer has its conversation, so Claude will start without its memory of it. Everything said is still shown.');

      // The notes Claude keeps about the project between conversations.
      const memory = [];
      for (const place of claudeDirs) {
        for (const note of await plainFiles(join(place, 'memory'), whole(NOTE))) {
          if (memory.includes(note) || (await stat(join(place, 'memory', note))).size > MAX_NOTE_BYTES) continue;
          await mkdir(join(folder, 'memory'), { recursive: true });
          const text = await readFile(join(place, 'memory', note), 'utf8');
          await writeFile(join(folder, 'memory', note), stands.reduce((out, [from, to]) => out.split(from).join(to), text));
          memory.push(note);
        }
      }

      // What was attached in its chats. Kept beside the code and out of the repository, so a
      // fresh copy from GitHub has none of it.
      const attachments = await plainFiles(join(dir, ATTACHMENTS), whole(FILE));
      if (attachments.length) await mkdir(join(folder, 'attachments'));
      for (const file of attachments) await copyFile(join(dir, ATTACHMENTS, file), join(folder, 'attachments', file));

      const record = {
        project: {
          id: project.id,
          name,
          slug,
          repo,
          phase: project.phase === 'plan' ? 'plan' : 'build',
          wants_d1: !!project.wants_d1,
          model: project.model ?? null,
          effort: project.effort ?? null,
          created_at: project.created_at,
          last_worked_at: project.last_worked_at,
          head_commit: project.head_commit ?? null,
          claude_session_id: project.claude_session_id ?? null,
          conversation_id: project.conversation_id ?? null,
          // How it stood where it came from. None of this is taken to hold anywhere else.
          from: { url: project.url ?? null, domain: project.domain ?? null, resources },
        },
        conversations: conversations.map((talk) => ({ id: talk.id, claude_session_id: talk.claude_session_id ?? null, created_at: talk.created_at, model_name: talk.model_name ?? null, context_used: talk.context_used ?? null, context_window: talk.context_window ?? null })),
        runs: runs.map((run) => ({ id: run.id, conversation_id: run.conversation_id ?? null, kind: run.kind, prompt: run.prompt ?? null, status: run.status, output: run.output ?? null, activity: run.activity ?? null, started_at: run.started_at, finished_at: run.finished_at ?? null, commit_id: run.commit_id ?? null })),
      };
      await writeFile(join(folder, 'project.json'), JSON.stringify(record));
      exported.push({ slug, name, repo, sessions, memory, attachments, turns: runs.filter((run) => run.prompt).length, notes });
    }
    if (!exported.length) throw new HttpError(400, `Nothing could be exported. ${skipped.map((entry) => `${entry.name}: ${entry.why}`).join(' ')}`);
    await writeFile(join(top, 'manifest.json'), JSON.stringify({ format: FORMAT, version: VERSION, exported_at: new Date().toISOString(), flare0: version, projects: exported }, null, 2));
    progress('Writing the file…');
    // Written under another name first, so a file with the right name is always a whole one.
    await tar(exec, ['-cf', `${out}.part`, '-C', staging, TOP]);
    await rename(`${out}.part`, out);
  } finally {
    await rm(`${out}.part`, { force: true });
    await rm(staging, { recursive: true, force: true });
  }
  return { file: out, projects: exported.map(({ attachments, memory, sessions, ...rest }) => ({ ...rest, conversations: sessions.length, notes: rest.notes, attachments: attachments.length, memory: memory.length })), skipped };
}

// The same, from the folder a flare0 keeps its data in, without opening anything in it for
// writing: its database is copied first and the copy is read. This is how a flare0 that is
// running, or an older one, is exported from the command line.
export async function exportFrom({ dataDir, ...rest }) {
  const scratch = await mkdtemp(join(tmpdir(), 'flare0-read-'));
  let db = null;
  try {
    db = await snapshot(dataDir, scratch);
    return await exportProjects({ db, dataDir, ...rest });
  } finally {
    db?.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Importing

// Looks at a file of projects without unpacking it: every name in it must be one this module
// would have written, and every entry a plain file or folder. Returns its list of contents.
async function manifestOf(file, exec) {
  if (!(await regular(file))) throw new HttpError(400, 'That file was not found');
  const refuse = () => new HttpError(400, 'That is not a file of flare0 projects. Choose the file that Export projects wrote, whose name ends in .flare0projects.');
  // Said apart, because each has its own way out: a file this Mac will not let flare0 read, one
  // that is something else altogether, and one of ours that stops before its end.
  let start;
  try {
    const handle = await openFile(file, 'r');
    try {
      start = (await handle.read(Buffer.alloc(512), 0, 512, 0)).buffer;
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') throw new HttpError(403, 'This Mac did not let flare0 read that file. Move it to another folder, such as your home folder, and choose it again. Or allow flare0 to reach the folder it is in: System Settings, Privacy & Security, Files and Folders.');
    throw new HttpError(400, `That file could not be read (${err.code ?? err.message})`);
  }
  if (start.subarray(257, 262).toString('latin1') !== 'ustar') throw refuse();
  const cut = () => new HttpError(400, 'That file is incomplete: it stops before its end, so it may not have finished downloading or copying. Fetch it again, then choose it.');
  let names;
  let listing;
  try {
    names = (await tar(exec, ['-tf', file])).split('\n').filter(Boolean);
    listing = (await tar(exec, ['-tvf', file])).split('\n').filter(Boolean);
  } catch (err) {
    if (/not permitted|permission denied/i.test(err.message)) throw new HttpError(403, 'This Mac did not let flare0 read that file. Move it to another folder, such as your home folder, and choose it again.');
    throw /truncated|unexpected eof|premature|damaged/i.test(err.message) ? cut() : refuse();
  }
  if (!names.length || names.length > MAX_ENTRIES || names.some((name) => !ENTRY.test(name))) throw refuse();
  // Nothing in it may be a link to somewhere else.
  if (listing.length !== names.length || listing.some((line) => !/^[-d]/.test(line))) throw refuse();
  if (!names.includes(`${TOP}/manifest.json`)) throw refuse();
  let manifest;
  try {
    manifest = JSON.parse(await tar(exec, ['-xOf', file, `${TOP}/manifest.json`]));
  } catch {
    throw refuse();
  }
  if (manifest?.format !== FORMAT || !Array.isArray(manifest.projects)) throw refuse();
  if (!(manifest.version <= VERSION)) throw new HttpError(400, 'That file was made by a newer flare0. Update flare0 to open it.');
  const list = (value, pattern) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string' && whole(pattern).test(name)) : []);
  const projects = [];
  const seen = new Set();
  for (const entry of manifest.projects) {
    if (typeof entry?.slug !== 'string' || !whole(SLUG).test(entry.slug) || !REPO.test(entry.repo ?? '') || seen.has(entry.slug)) throw refuse();
    seen.add(entry.slug);
    projects.push({
      slug: entry.slug,
      name: String(entry.name ?? entry.slug).trim().slice(0, 60) || entry.slug,
      repo: entry.repo,
      sessions: list(entry.sessions, SESSION),
      memory: list(entry.memory, NOTE),
      attachments: list(entry.attachments, FILE),
      turns: Number.isInteger(entry.turns) ? entry.turns : 0,
      notes: (Array.isArray(entry.notes) ? entry.notes : []).filter((note) => typeof note === 'string').map((note) => note.slice(0, 400)).slice(0, 10),
    });
  }
  return { exportedAt: WHEN.test(manifest.exported_at ?? '') ? manifest.exported_at : null, projects };
}

// What is in a file of projects, and which of them cannot come in because one of that name is
// already here.
export async function inspectBundle({ file, store, projectsDir, exec = realExec }) {
  const { exportedAt, projects } = await manifestOf(file, exec);
  return {
    file,
    exportedAt,
    projects: projects.map(({ slug, name, repo, sessions, attachments, turns, notes }) => ({ slug, name, repo, turns, conversations: sessions.length, attachments: attachments.length, notes, here: !!store.getProjectBySlug(slug) || existsSync(join(projectsDir, slug)) })),
  };
}

const words = (value, most) => (typeof value === 'string' ? value.slice(0, most) : null);
const when = (value, otherwise) => (typeof value === 'string' && WHEN.test(value) ? value : otherwise);
const count = (value) => (Number.isInteger(value) && value >= 0 && value < 1e9 ? value : null);

// One project's record as it may be kept here: every field is of the kind and size flare0 itself
// would have written, whatever the file said.
function cleaned(data, entry) {
  const from = data?.project;
  if (!from || from.slug !== entry.slug || !Array.isArray(data.conversations) || !Array.isArray(data.runs)) throw new Error('its record is damaged');
  const now = new Date().toISOString();
  const session = (value) => (typeof value === 'string' && whole(SESSION).test(value) ? value : null);
  const id = (value) => (typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value) ? value : null);
  const conversations = data.conversations.slice(0, 5000).map((talk) => ({
    id: id(talk?.id) ?? randomUUID(),
    was: talk?.id,
    claude_session_id: session(talk?.claude_session_id),
    created_at: when(talk?.created_at, now),
    model_name: words(talk?.model_name, 100),
    context_used: count(talk?.context_used),
    context_window: count(talk?.context_window),
  }));
  if (!conversations.length) conversations.push({ id: randomUUID(), was: null, claude_session_id: session(from.claude_session_id), created_at: when(from.created_at, now), model_name: null, context_used: null, context_window: null });
  const talkOf = new Map(conversations.map((talk) => [talk.was, talk.id]));
  // The conversation in use, which is also where anything said outside a known one is shown.
  const current = talkOf.get(from.conversation_id) ?? conversations.at(-1).id;
  const runs = [];
  for (const run of data.runs.slice(0, 200_000)) {
    if (!RUN_KINDS.includes(run?.kind)) continue;
    let activity = null;
    try {
      // Steps are shown as they are, so only a list of them is kept.
      if (typeof run.activity === 'string' && Array.isArray(JSON.parse(run.activity))) activity = run.activity;
    } catch {}
    // A turn that was still under way when the file was made never finished, as far as this Mac knows.
    const finished = RUN_STATUSES.includes(run.status);
    runs.push({
      id: id(run.id) ?? randomUUID(),
      conversation_id: talkOf.get(run.conversation_id) ?? current,
      kind: run.kind,
      prompt: words(run.prompt, 200_000),
      status: finished ? run.status : 'error',
      output: finished ? words(run.output, 2_000_000) : 'This was still under way when the project was exported.',
      activity,
      started_at: when(run.started_at, now),
      finished_at: when(run.finished_at, null),
      commit_id: typeof run.commit_id === 'string' && COMMIT.test(run.commit_id) ? run.commit_id : null,
    });
  }
  const name = String(from.name ?? '').trim().slice(0, 60) || entry.slug;
  return {
    project: {
      id: id(from.id),
      name,
      slug: entry.slug,
      phase: from.phase === 'plan' ? 'plan' : 'build',
      wants_d1: from.wants_d1 === true,
      model: MODELS.includes(from.model) ? from.model : null,
      effort: EFFORTS.includes(from.effort) ? from.effort : null,
      created_at: when(from.created_at, now),
      last_worked_at: when(from.last_worked_at, now),
      head_commit: typeof from.head_commit === 'string' && COMMIT.test(from.head_commit) ? from.head_commit : null,
      claude_session_id: session(from.claude_session_id),
      conversation_id: current,
      was: { url: /^https:\/\/[^\s"'<>]{1,300}$/.test(from.from?.url ?? '') ? from.from.url : null },
    },
    conversations: conversations.map(({ was, ...talk }) => talk),
    runs,
  };
}

// The name of a person or an organisation on GitHub, however it was typed or pasted.
export function ownerOf(input) {
  const owner = String(input ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/^@/, '').replace(/\/.*$/, '');
  if (!OWNER.test(owner)) throw new HttpError(400, 'Give the GitHub name that has the repositories: a person or an organisation, such as “octocat”.');
  return owner;
}

// Brings the projects in a file into this flare0. Each is fetched from GitHub, where `owner` (a
// person or an organisation) has a repository of the name the file gives, into a folder of its own
// in `projectsDir`. Nothing is deployed and nothing is pushed: a project arrives ready to work on
// and not live. One that cannot come in is left out with the reason, and the rest still arrive.
// `use` says which store on this Cloudflare account stands for one on the account the projects
// came from, by id: { theirs: ours }. It is only kept, to be offered when a project goes live.
export async function importProjects({ file, owner, only = null, use = {}, store, settings, projectsDir, exec = realExec, transcriptsRoot = defaultTranscriptsRoot(), progress = () => {} }) {
  owner = ownerOf(owner);
  use = Object.fromEntries(Object.entries(use ?? {}).filter(([theirs, ours]) => STORE_ID.test(theirs) && STORE_ID.test(ours)));
  const conn = settings.connections();
  if (!conn.github) throw new HttpError(400, 'Connect GitHub first: the code of each project is fetched from there.');
  const token = await conn.githubToken();
  const { projects } = await manifestOf(file, exec);
  const wanted = projects.filter((entry) => !only || only.includes(entry.slug));
  if (!wanted.length) throw new HttpError(400, 'None of those projects are in that file');
  const scratch = await mkdtemp(join(tmpdir(), 'flare0-import-'));
  const imported = [];
  const skipped = [];
  try {
    progress('Opening the file…');
    await tar(exec, ['-xf', file, '-C', scratch]);
    await mkdir(projectsDir, { recursive: true });
    for (const [at, entry] of wanted.entries()) {
      const { slug, name, repo } = entry;
      progress(`Bringing in ${name} (${at + 1} of ${wanted.length})…`);
      const skip = (why) => skipped.push({ slug, name, why });
      const dir = join(projectsDir, slug);
      if (store.getProjectBySlug(slug)) {
        skip('A project with that name is already here.');
        continue;
      }
      if (existsSync(dir)) {
        skip(`There is already a folder called ${slug} in ${projectsDir}.`);
        continue;
      }
      const from = join(scratch, TOP, slug);
      // Whatever is written outside the project's own folder, to take back if it cannot finish.
      const made = [];
      try {
        const source = join(from, 'project.json');
        if (!(await regular(source)) || (await stat(source)).size > MAX_RECORD_BYTES) throw new Error('its record is missing');
        const record = cleaned(JSON.parse(await readFile(source, 'utf8')), entry);

        try {
          await git.clone(exec, `https://github.com/${owner}/${repo}.git`, dir, token);
        } catch (err) {
          if (/No space left|unable to write|ENOSPC/i.test(err.message)) throw new Error('this computer ran out of room while its code was being fetched. Free some space, then bring it in again');
          throw new Error(/not found|does not exist|could not read|403|401/i.test(err.message) ? `no repository called ${repo} was found under ${owner} on GitHub, or this GitHub sign-in may not see it` : `GitHub would not hand over ${owner}/${repo}: ${err.message.slice(-300)}`);
        }
        let head;
        try {
          head = await git.head(exec, dir);
        } catch {
          throw new Error(`${owner}/${repo} on GitHub is empty`);
        }
        const notes = [...entry.notes];
        const branch = await git.branch(exec, dir).catch(() => 'main');
        if (branch !== 'main') notes.push(`Its code on GitHub is on a branch called “${branch}”. flare0 saves to “main”, so saving will not work until that is the main branch.`);
        if (record.project.head_commit && record.project.head_commit !== head) {
          notes.push((await git.has(exec, dir, record.project.head_commit)) ? 'The copy on GitHub has changes made after the export. They are here too.' : 'The copy on GitHub does not have the last changes made before the export.');
        }

        // Kept beside the code and out of its repository, as they were.
        const exclude = join(dir, '.git', 'info', 'exclude');
        await mkdir(dirname(exclude), { recursive: true });
        await writeFile(exclude, `${(await readFile(exclude, 'utf8').catch(() => '')).replace(/\n*$/, '\n')}${ATTACHMENTS}/\n.flare0/\n`);
        for (const attached of entry.attachments) {
          if (!(await regular(join(from, 'attachments', attached)))) continue;
          await mkdir(join(dir, ATTACHMENTS), { recursive: true });
          await copyFile(join(from, 'attachments', attached), join(dir, ATTACHMENTS, attached));
        }

        // Claude Code files conversations under the folder they were had in, as the system names
        // it. Put under this folder's name, with this folder's path in them, they are resumed
        // here as if they had always been here.
        const here = await realpath(dir);
        const claudeDir = join(transcriptsRoot, folderName(here));
        let kept = 0;
        for (const session of entry.sessions) {
          const packed = join(from, 'sessions', `${session}.jsonl.gz`);
          const target = join(claudeDir, `${session}.jsonl`);
          if (!(await regular(packed)) || existsSync(target)) continue;
          await mkdir(claudeDir, { recursive: true });
          made.push(target);
          await pipeline(createReadStream(packed), createGunzip(), swapping([[CLAUDE_HERE, inJson(claudeDir)], [HERE, inJson(here)]]), createWriteStream(target, { mode: 0o600 }));
          kept++;
        }
        for (const note of entry.memory) {
          const target = join(claudeDir, 'memory', note);
          if (!(await regular(join(from, 'memory', note))) || (await stat(join(from, 'memory', note))).size > MAX_NOTE_BYTES || existsSync(target)) continue;
          await mkdir(join(claudeDir, 'memory'), { recursive: true });
          made.push(target);
          await writeFile(target, (await readFile(join(from, 'memory', note), 'utf8')).split(CLAUDE_HERE).join(claudeDir).split(HERE).join(here));
        }
        if (record.project.claude_session_id && !existsSync(join(claudeDir, `${record.project.claude_session_id}.jsonl`)) && !notes.some((note) => /without its memory/.test(note))) notes.push('Claude starts without its memory of the conversation in use. Everything said is still shown.');

        const toml = await readFile(join(dir, 'wrangler.toml'), 'utf8').catch(() => '');
        const { was, ...project } = record.project;
        const added = store.importProject({
          project: {
            ...project,
            repo_full_name: `${owner}/${repo}`,
            repo_url: `https://github.com/${owner}/${repo}`,
            clone_url: `https://github.com/${owner}/${repo}.git`,
            // What GitHub has is what is here, so there is nothing waiting to be saved.
            head_commit: head,
            pushed_commit: head,
            // The address its own settings ask for, which is checked before it goes live here.
            domain: managedDomain(toml),
            dir,
            imported: JSON.stringify({ at: new Date().toISOString(), url: was.url, use }),
          },
          conversations: record.conversations,
          runs: record.runs,
        });
        imported.push({ id: added.id, slug, name: added.name, conversations: kept, notes });
      } catch (err) {
        for (const path of made) await rm(path, { force: true });
        await rm(dir, { recursive: true, force: true });
        const why = err.code === 'ENOSPC' ? 'this computer ran out of room. Free some space, then bring it in again' : err.message;
        skip(`${why[0].toUpperCase()}${why.slice(1)}.`.replace(/\.\.$/, '.'));
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return { imported, skipped };
}

// ---------------------------------------------------------------------------------------------
// In the app: Settings, Move projects

const today = () => new Date().toISOString().slice(0, 10);

// Exporting and importing as the interface asks for them: one at a time, in the background, with
// something to say about how far along it is.
export class Transfer {
  #job = null;
  #opened = null;

  constructor({ store, settings, service, exec = realExec, transcriptsRoot = defaultTranscriptsRoot(), dataDir, home = homedir(), platform = process.platform, version = null, log = console.error }) {
    Object.assign(this, { store, settings, service, exec, transcriptsRoot, dataDir, home, version, log });
    // The Mac's own panels for naming a file to save and picking one to open.
    this.canChoose = platform === 'darwin';
    this.task = Promise.resolve();
  }

  status() {
    return { choose: this.canChoose, suggested: join(this.home, 'Desktop', `flare0-projects-${today()}${EXTENSION}`), job: this.#job && { ...this.#job } };
  }

  #path(input) {
    let path = String(input ?? '').trim();
    if (path === '~' || path.startsWith('~/')) path = join(this.home, path.slice(1));
    if (!path || !isAbsolute(path)) throw new HttpError(400, 'Give the whole path of the file, such as ~/Desktop/my-projects.flare0projects');
    return resolve(path);
  }

  // Asks on the Mac's screen. Null when the panel was cancelled.
  async #ask(script) {
    if (!this.canChoose) throw new HttpError(400, 'Type the path of the file instead');
    let result;
    try {
      result = await this.exec('osascript', ['-e', script], { timeoutMs: 10 * 60_000 });
    } catch {
      return null;
    }
    return result.code === 0 ? result.stdout.trim() || null : null;
  }

  #run(kind, work) {
    if (this.#job?.state === 'running') throw new HttpError(409, 'flare0 is already moving projects. Wait for that to finish.');
    const job = (this.#job = { kind, state: 'running', step: 'Starting…', result: null, error: null });
    this.task = work((step) => (job.step = step)).then(
      (result) => Object.assign(job, { state: 'done', result }),
      (err) => {
        Object.assign(job, { state: 'error', error: err instanceof HttpError ? err.message : `It could not be finished: ${err.message}` });
        if (!(err instanceof HttpError)) this.log(err);
      },
    );
    return this.status();
  }

  // Writes the chosen projects (all of them, when none are named) to a file. Without a path the
  // Mac asks where to save it.
  async save({ path, slugs } = {}) {
    if (this.#job?.state === 'running') throw new HttpError(409, 'flare0 is already moving projects. Wait for that to finish.');
    const only = Array.isArray(slugs) && slugs.length ? slugs.map(String) : null;
    let out = path ? this.#path(path) : await this.#ask(`POSIX path of (choose file name with prompt "Save your projects as" default name "flare0-projects-${today()}${EXTENSION}" default location (path to desktop folder))`);
    if (!out) return { ...this.status(), cancelled: true };
    if (!out.endsWith(EXTENSION)) out += EXTENSION;
    return this.#run('export', (progress) => exportProjects({ db: this.store.db, dataDir: this.dataDir, out, only, exec: this.exec, transcriptsRoot: this.transcriptsRoot, version: this.version, progress }));
  }

  // Looks into a file of projects, which the Mac asks for when no path is given, and says what
  // is in it and whose repositories this GitHub sign-in could fetch them from.
  async open({ path } = {}) {
    const file = path ? this.#path(path) : await this.#ask('POSIX path of (choose file with prompt "Choose the file of projects to bring in")');
    if (!file) return { cancelled: true };
    const found = await inspectBundle({ file, store: this.store, projectsDir: this.service.projectsDir, exec: this.exec });
    this.#opened = file;
    const { github } = this.settings.connections();
    const login = this.store.getSetting('github_login');
    // The organisations this sign-in belongs to, offered beside the person's own name.
    const owners = github ? [login, ...(await github.orgs().catch(() => []))].filter(Boolean) : [];
    return { ...found, file: basename(file), folder: this.service.projectsDir, github: !!github, owners };
  }

  // Brings in the file that was last looked into.
  bring({ owner, slugs } = {}) {
    if (!this.#opened) throw new HttpError(409, 'Choose the file first');
    const file = this.#opened;
    const only = Array.isArray(slugs) && slugs.length ? slugs.map(String) : null;
    owner = ownerOf(owner);
    return this.#run('import', (progress) => importProjects({ file, owner, only, store: this.store, settings: this.settings, projectsDir: this.service.projectsDir, exec: this.exec, transcriptsRoot: this.transcriptsRoot, progress }));
  }
}

// ---------------------------------------------------------------------------------------------
// From the command line

const USAGE = `Usage:
  flare0 export [--from <folder>] [--out <file>] [--only <name,name>]
      Write this flare0's projects to one file. --from names the folder another flare0 keeps its
      data in (an older one's ~/.appflare, say): it is only read, through a copy of its database.
  flare0 import <file> --list
      Show what is in a file of projects.
  flare0 import <file> --owner <github name> [--only <name,name>] [--map <their id>=<your id>,…]
      Bring the projects in that file into this flare0. Each is fetched from the repository of
      the same name that <github name> (a person or an organisation) has on GitHub. Nothing is
      deployed and nothing is pushed. --map says which key-value store or database on your
      Cloudflare account stands for one on the account the projects came from; it is offered
      when a project goes live here.`;

function options(argv, flags) {
  const found = { rest: [] };
  for (let at = 0; at < argv.length; at++) {
    const [name, inline] = argv[at].split(/=(.*)/s);
    if (!name.startsWith('--')) found.rest.push(argv[at]);
    else if (flags[name.slice(2)] === 'flag') found[name.slice(2)] = true;
    else if (flags[name.slice(2)] === 'value') found[name.slice(2)] = inline ?? argv[++at];
    else throw new HttpError(400, `Unknown option ${name}`);
  }
  return found;
}

// `flare0 export` and `flare0 import`. Returns the exit code.
export async function transferCommand(command, argv, { print = console.log, complain = console.error, version = null, exec = realExec } = {}) {
  try {
    const given = options(argv, { from: 'value', out: 'value', only: 'value', owner: 'value', into: 'value', claude: 'value', map: 'value', list: 'flag', help: 'flag' });
    if (given.help) return print(USAGE), 0;
    const only = given.only ? given.only.split(',').map((slug) => slug.trim()).filter(Boolean) : null;
    const transcriptsRoot = given.claude ? resolve(given.claude) : defaultTranscriptsRoot();
    const progress = (step) => print(step);
    const said = (list) => list.forEach((note) => print(`    ${note}`));

    if (command === 'export') {
      if (given.rest.length) throw new HttpError(400, USAGE);
      const dataDir = resolve(given.from ?? defaultDataDir());
      const out = resolve(given.out ?? `flare0-projects-${today()}${EXTENSION}`);
      if (existsSync(out)) throw new HttpError(400, `${out} is already there. Name another file with --out, or move that one away.`);
      const { projects, skipped } = await exportFrom({ dataDir, out, only, exec, transcriptsRoot, version, progress });
      print(`\nExported ${plural(projects.length, 'project')} from ${dataDir}:`);
      for (const project of projects) {
        print(`  ${project.name} (${project.slug}): ${plural(project.turns, 'message')}, ${plural(project.conversations, 'Claude conversation')}, ${plural(project.attachments, 'attached file')}, code from the repository ${project.repo}`);
        said(project.notes);
      }
      if (skipped.length) print('\nLeft out:');
      for (const project of skipped) print(`  ${project.name} (${project.slug}): ${project.why}`);
      print(`\n${out}\nIt holds conversations and attached files, so share it only with the person it is for. It holds no token, password or key.`);
      return 0;
    }

    const [file, ...extra] = given.rest;
    if (!file || extra.length) throw new HttpError(400, USAGE);
    const dataDir = resolve(given.into ?? defaultDataDir());
    const dbPath = existsSync(join(dataDir, 'appflare.db')) ? join(dataDir, 'appflare.db') : join(dataDir, 'flare0.db');
    // A database from an older flare0 is left as it is: bringing projects in must never be what
    // updates it, least of all under an older flare0 that is still running.
    // Its version is read from a copy, since even looking at a database in place leaves files beside it.
    if (existsSync(dbPath)) {
      const aside = await mkdtemp(join(tmpdir(), 'flare0-read-'));
      let made;
      try {
        const peek = await snapshot(dataDir, aside);
        made = peek.prepare('PRAGMA user_version').get().user_version;
        peek.close();
      } finally {
        await rm(aside, { recursive: true, force: true });
      }
      if (made !== SCHEMA_VERSION) throw new HttpError(400, `The flare0 data in ${dataDir} is from ${made < SCHEMA_VERSION ? 'an older' : 'a newer'} flare0 than this one. Start this flare0 on it once first, or name another folder with --into.`);
    }
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const store = new Store(dbPath);
    try {
      const projectsDir = new ProjectsFolder({ store, dataDir, exec }).current();
      if (given.list) {
        const { projects, exportedAt } = await inspectBundle({ file: resolve(file), store, projectsDir, exec });
        print(`${plural(projects.length, 'project')}${exportedAt ? `, exported ${new Date(exportedAt).toLocaleDateString()}` : ''}:`);
        for (const project of projects) {
          print(`  ${project.name} (${project.slug}): repository ${project.repo}, ${plural(project.turns, 'message')}${project.here ? ' — already here' : ''}`);
          said(project.notes);
        }
        return 0;
      }
      if (!given.owner) throw new HttpError(400, 'Say whose repositories these are on GitHub with --owner <name>: a person or an organisation.');
      const secrets = new Secrets({ store, exec, keychain: process.env.FLARE0_KEYCHAIN || null });
      await secrets.load();
      const settings = new Settings({ store, exec, secrets });
      const use = Object.fromEntries((given.map ?? '').split(',').map((pair) => pair.trim().split('=')).filter((pair) => pair.length === 2));
      const { imported, skipped } = await importProjects({ file: resolve(file), owner: given.owner, only, use, store, settings, projectsDir, exec, transcriptsRoot, progress });
      print(`\nBrought in ${plural(imported.length, 'project')} to ${projectsDir}:`);
      for (const project of imported) {
        print(`  ${project.name} (${project.slug})`);
        said(project.notes);
      }
      if (skipped.length) print('\nLeft out:');
      for (const project of skipped) print(`  ${project.name} (${project.slug}): ${project.why}`);
      if (imported.length) print('\nNone of them is live here yet. Open each one in flare0 and look under Hosting to put it on the internet from this computer.');
      return imported.length || !skipped.length ? 0 : 1;
    } finally {
      store.close();
    }
  } catch (err) {
    complain(err instanceof HttpError ? err.message : `Could not finish: ${err.message}`);
    return 1;
  }
}
