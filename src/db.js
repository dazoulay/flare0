import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  error TEXT,
  repo_full_name TEXT,
  repo_url TEXT,
  clone_url TEXT,
  url TEXT,
  claude_session_id TEXT,
  created_at TEXT NOT NULL,
  last_worked_at TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'build',
  wants_d1 INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  dev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  cf_id TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE (project_id, type, cf_id)
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  prompt TEXT,
  status TEXT NOT NULL,
  output TEXT,
  activity TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
`;

// Columns added after the first databases were created. A fresh database already has them from SCHEMA.
const ADDED_COLUMNS = [
  ['projects', 'phase', "TEXT NOT NULL DEFAULT 'build'"],
  ['projects', 'wants_d1', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'model', 'TEXT'],
  ['projects', 'dev', 'INTEGER NOT NULL DEFAULT 1'],
  ['runs', 'activity', 'TEXT'],
];

// One entry per schema version, applied in order and never edited once released: to change the
// schema, append a function. The database remembers how many have run (PRAGMA user_version).
const MIGRATIONS = [
  (db) => {
    db.exec(SCHEMA);
    for (const [table, column, type] of ADDED_COLUMNS) {
      const has = db.prepare(`PRAGMA table_info(${table})`).all().some((info) => info.name === column);
      if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  },
  // Which commit is current, which one is on GitHub and which one is deployed, so the interface can
  // say whether the live app is behind the code.
  (db) => {
    for (const column of ['head_commit', 'pushed_commit', 'deployed_commit']) db.exec(`ALTER TABLE projects ADD COLUMN ${column} TEXT`);
  },
  // A domain of your own for the deployed app, instead of its workers.dev address.
  (db) => db.exec('ALTER TABLE projects ADD COLUMN domain TEXT'),
  // A project can have several conversations with Claude. Each run belongs to one, and the project
  // points at the one in use; its claude_session_id is always that conversation's.
  (db) => {
    db.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        claude_session_id TEXT,
        created_at TEXT NOT NULL
      );
      ALTER TABLE projects ADD COLUMN conversation_id TEXT;
      ALTER TABLE runs ADD COLUMN conversation_id TEXT;
    `);
    for (const project of db.prepare('SELECT id, claude_session_id, created_at FROM projects').all()) {
      const id = randomUUID();
      db.prepare('INSERT INTO conversations (id, project_id, claude_session_id, created_at) VALUES (?, ?, ?, ?)').run(id, project.id, project.claude_session_id, project.created_at);
      db.prepare('UPDATE projects SET conversation_id = ? WHERE id = ?').run(id, project.id);
      db.prepare('UPDATE runs SET conversation_id = ? WHERE project_id = ?').run(id, project.id);
    }
  },
  // The commit the code was on when a turn finished: what its changes are read from, and where
  // rewinding to that turn goes back to.
  (db) => db.exec('ALTER TABLE runs ADD COLUMN commit_id TEXT'),
  // Going live became a button: nothing reaches the internet on its own any more, so the projects
  // that used to deploy every change now wait to be told, like the rest.
  (db) => db.exec('UPDATE projects SET dev = 1'),
  // How hard Claude thinks on a project, and for each conversation which model answered last and
  // how full its memory is, so the chat can always say.
  (db) =>
    db.exec(`
      ALTER TABLE projects ADD COLUMN effort TEXT;
      ALTER TABLE conversations ADD COLUMN model_name TEXT;
      ALTER TABLE conversations ADD COLUMN context_used INTEGER;
      ALTER TABLE conversations ADD COLUMN context_window INTEGER;
    `),
  // Where a project's files are. Projects from before the folder could be chosen have none, and
  // stay where they always were.
  (db) => db.exec('ALTER TABLE projects ADD COLUMN dir TEXT'),
  // Set on a project brought in from another flare0, until it has gone live from this one: where
  // it was live before, so that going live here is asked about and not done blindly.
  (db) => db.exec('ALTER TABLE projects ADD COLUMN imported TEXT'),
];

// How many changes of shape a database made by this flare0 has been through.
export const SCHEMA_VERSION = MIGRATIONS.length;

function migrate(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) throw new Error('This database was made by a newer flare0. Update flare0 to open it.');
  for (let next = version; next < MIGRATIONS.length; next++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[next](db);
      db.exec(`PRAGMA user_version = ${next + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

const PROJECT_COLUMNS = new Set([
  'name', 'model', 'effort', 'status', 'error', 'repo_full_name', 'repo_url', 'clone_url', 'url', 'claude_session_id', 'last_worked_at', 'phase', 'dev', 'head_commit', 'pushed_commit', 'deployed_commit', 'domain', 'conversation_id', 'imported', 'dir',
]);

const now = () => new Date().toISOString();
const plain = (row) => (row ? { ...row } : null);

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    migrate(this.db);
  }

  close() {
    this.db.close();
  }

  getSetting(key) {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  createProject({ name, slug, phase = 'build', wantsD1 = false, model = null, effort = null, dev = true, dir = null }) {
    const id = randomUUID();
    const at = now();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, slug, status, created_at, last_worked_at, phase, wants_d1, model, effort, dev, dir)
         VALUES (?, ?, ?, 'creating', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, slug, at, at, phase, wantsD1 ? 1 : 0, model, effort, dev ? 1 : 0, dir);
    this.startConversation(id);
    return this.getProject(id);
  }

  // A project arriving from another flare0, with its conversations and everything said in them, all
  // or nothing. Ids are kept where they are free here and made anew where they are not. It arrives
  // ready to work on and not live: nothing of it is on this Cloudflare account yet.
  importProject({ project, conversations, runs }) {
    const taken = (table, id) => !id || !!this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);
    const fresh = (table, id) => (taken(table, id) ? randomUUID() : id);
    this.db.exec('BEGIN');
    try {
      const id = fresh('projects', project.id);
      this.db
        .prepare(
          `INSERT INTO projects (id, name, slug, status, repo_full_name, repo_url, clone_url, claude_session_id, created_at, last_worked_at, phase, wants_d1, model, effort, dev, head_commit, pushed_commit, domain, dir, imported)
           VALUES (?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .run(id, project.name, project.slug, project.repo_full_name, project.repo_url, project.clone_url, project.claude_session_id ?? null, project.created_at, project.last_worked_at, project.phase, project.wants_d1 ? 1 : 0, project.model ?? null, project.effort ?? null, project.head_commit ?? null, project.pushed_commit ?? null, project.domain ?? null, project.dir, project.imported);
      const talks = new Map();
      for (const talk of conversations) {
        const talkId = fresh('conversations', talk.id);
        talks.set(talk.id, talkId);
        this.db
          .prepare('INSERT INTO conversations (id, project_id, claude_session_id, created_at, model_name, context_used, context_window) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(talkId, id, talk.claude_session_id ?? null, talk.created_at, talk.model_name ?? null, talk.context_used ?? null, talk.context_window ?? null);
      }
      for (const run of runs) {
        this.db
          .prepare('INSERT INTO runs (id, project_id, conversation_id, kind, prompt, status, output, activity, started_at, finished_at, commit_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(fresh('runs', run.id), id, talks.get(run.conversation_id) ?? null, run.kind, run.prompt ?? null, run.status, run.output ?? null, run.activity ?? null, run.started_at, run.finished_at ?? null, run.commit_id ?? null);
      }
      this.db.prepare('UPDATE projects SET conversation_id = ? WHERE id = ?').run(talks.get(project.conversation_id) ?? [...talks.values()].at(-1), id);
      this.db.exec('COMMIT');
      return this.getProject(id);
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getProject(id) {
    return plain(this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id));
  }

  getProjectBySlug(slug) {
    return plain(this.db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug));
  }

  listProjects(sort = 'recent') {
    const order = sort === 'name' ? 'name COLLATE NOCASE ASC' : 'last_worked_at DESC, rowid DESC';
    return this.db.prepare(`SELECT * FROM projects ORDER BY ${order}`).all().map(plain);
  }

  updateProject(id, fields) {
    const keys = Object.keys(fields);
    for (const key of keys) if (!PROJECT_COLUMNS.has(key)) throw new Error(`Unknown project column: ${key}`);
    if (!keys.length) return;
    const values = keys.map((key) => fields[key] ?? null);
    this.db.prepare(`UPDATE projects SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`).run(...values, id);
  }

  touchProject(id) {
    this.updateProject(id, { last_worked_at: now() });
  }

  deleteProject(id) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  addResource(projectId, type, cfId, name) {
    this.db
      .prepare('INSERT OR IGNORE INTO resources (project_id, type, cf_id, name) VALUES (?, ?, ?, ?)')
      .run(projectId, type, cfId, name);
  }

  listResources(projectId) {
    return this.db.prepare('SELECT * FROM resources WHERE project_id = ? ORDER BY id').all(projectId).map(plain);
  }

  removeResource(id) {
    this.db.prepare('DELETE FROM resources WHERE id = ?').run(id);
  }

  // Opens a new, empty conversation and makes it the one in use. The one being left keeps its
  // Claude session so it can be returned to.
  startConversation(projectId) {
    const project = this.getProject(projectId);
    if (project.conversation_id) this.db.prepare('UPDATE conversations SET claude_session_id = ? WHERE id = ?').run(project.claude_session_id, project.conversation_id);
    const id = randomUUID();
    this.db.prepare('INSERT INTO conversations (id, project_id, created_at) VALUES (?, ?, ?)').run(id, projectId, now());
    this.updateProject(projectId, { conversation_id: id, claude_session_id: null });
    return id;
  }

  // What the conversation in use last heard from Claude: the model that answered, how many tokens
  // it is holding, and how many it can hold. Only what is given changes.
  noteContext(projectId, { model, used, window }) {
    this.db
      .prepare(
        `UPDATE conversations SET model_name = COALESCE(?, model_name), context_used = COALESCE(?, context_used), context_window = COALESCE(?, context_window)
         WHERE id = (SELECT conversation_id FROM projects WHERE id = ?)`,
      )
      .run(model ?? null, used ?? null, window ?? null, projectId);
  }

  // Forgets which model answered last, when another has been chosen.
  forgetModel(projectId) {
    this.db.prepare('UPDATE conversations SET model_name = NULL WHERE id = (SELECT conversation_id FROM projects WHERE id = ?)').run(projectId);
  }

  // The same, read back. A model's size is known from any conversation it has answered in.
  context(projectId) {
    const row = this.db.prepare('SELECT model_name, context_used, context_window FROM conversations WHERE id = (SELECT conversation_id FROM projects WHERE id = ?)').get(projectId);
    if (!row) return { model: null, used: null, window: null };
    const window = row.context_window ?? (row.model_name ? this.db.prepare('SELECT context_window FROM conversations WHERE model_name = ? AND context_window IS NOT NULL ORDER BY rowid DESC LIMIT 1').get(row.model_name)?.context_window : null) ?? null;
    return { model: row.model_name, used: row.context_used, window };
  }

  // Returns to an earlier conversation. False when it is not one of this project's.
  openConversation(projectId, conversationId) {
    const project = this.getProject(projectId);
    const target = this.db.prepare('SELECT * FROM conversations WHERE id = ? AND project_id = ?').get(conversationId, projectId);
    if (!target) return false;
    if (target.id === project.conversation_id) return true;
    this.db.prepare('UPDATE conversations SET claude_session_id = ? WHERE id = ?').run(project.claude_session_id, project.conversation_id);
    this.updateProject(projectId, { conversation_id: target.id, claude_session_id: target.claude_session_id });
    return true;
  }

  // Newest first, each titled by the first thing that was asked in it.
  listConversations(projectId) {
    return this.db
      .prepare(
        `SELECT c.id, c.created_at,
           (SELECT prompt FROM runs WHERE conversation_id = c.id AND prompt IS NOT NULL ORDER BY rowid LIMIT 1) AS title,
           (SELECT COUNT(*) FROM runs WHERE conversation_id = c.id AND prompt IS NOT NULL) AS turns,
           (SELECT MAX(started_at) FROM runs WHERE conversation_id = c.id) AS last_at
         FROM conversations c WHERE c.project_id = ? ORDER BY c.rowid DESC`,
      )
      .all(projectId)
      .map(plain);
  }

  createRun(projectId, kind, prompt = null) {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO runs (id, project_id, conversation_id, kind, prompt, status, started_at) VALUES (?, ?, (SELECT conversation_id FROM projects WHERE id = ?), ?, ?, 'running', ?)`)
      .run(id, projectId, projectId, kind, prompt, now());
    return this.getRun(id);
  }

  getRun(id) {
    return plain(this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id));
  }

  // `activity` is the list of steps Claude took, kept so a finished reply can still show its work.
  finishRun(id, status, output = null, activity = null) {
    this.db
      .prepare('UPDATE runs SET status = ?, output = ?, activity = ?, finished_at = ? WHERE id = ?')
      .run(status, output, activity?.length ? JSON.stringify(activity) : null, now(), id);
  }

  setRunCommit(id, commit) {
    this.db.prepare('UPDATE runs SET commit_id = ? WHERE id = ?').run(commit, id);
  }

  // The runs of the conversation in use.
  // The newest thing that happened in a project, and the newest thing asked of Claude in it.
  lastRun(projectId) {
    const last = this.db.prepare('SELECT kind, status, started_at, finished_at FROM runs WHERE project_id = ? ORDER BY rowid DESC LIMIT 1').get(projectId);
    if (!last) return null;
    const asked = this.db.prepare('SELECT prompt FROM runs WHERE project_id = ? AND prompt IS NOT NULL ORDER BY rowid DESC LIMIT 1').get(projectId);
    return { kind: last.kind, status: last.status, at: last.finished_at ?? last.started_at, prompt: asked?.prompt ?? null };
  }

  listRuns(projectId) {
    return this.db
      .prepare('SELECT * FROM runs WHERE project_id = ? AND conversation_id IS (SELECT conversation_id FROM projects WHERE id = ?) ORDER BY rowid')
      .all(projectId, projectId)
      .map((row) => ({ ...row, activity: row.activity ? JSON.parse(row.activity) : [] }));
  }

  recoverInterrupted() {
    this.db
      .prepare(`UPDATE runs SET status = 'error', output = 'Interrupted by a restart.', finished_at = ? WHERE status = 'running'`)
      .run(now());
    this.db
      .prepare(
        `UPDATE projects SET status = 'error', error = 'Setup was interrupted. Delete this project and create it again.'
         WHERE status = 'creating'`,
      )
      .run();
  }
}
