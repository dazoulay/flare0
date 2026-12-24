import { HttpError, stripAnsi } from './util.js';

// A private tmux server, so flare0's sessions never mix with the user's own.
const SOCKET = 'flare0';
const SCROLLBACK = 1000;
const KEYS = new Set(['Enter', 'Escape', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BTab', 'BSpace', 'C-c']);
const clamp = (value, low, high, fallback) => Math.min(high, Math.max(low, Math.round(Number(value)) || fallback));

// Runs the interactive Claude Code interface for a project inside tmux. The phone sees it as
// snapshots of the screen and sends keys back; on the computer itself the same session can be
// attached to directly. tmux is the only thing here that knows what a terminal is.
export class Terminals {
  constructor({ exec }) {
    this.exec = exec;
  }

  static name = (project) => `flare0-${project.slug}`;
  static attachCommand = (project) => `tmux -L ${SOCKET} attach -t ${Terminals.name(project)}`;

  async #tmux(args, options) {
    try {
      return await this.exec('tmux', ['-L', SOCKET, ...args], options);
    } catch (err) {
      if (err.code === 'ENOENT') throw new HttpError(400, 'Live sessions need tmux. Install it (for example "brew install tmux") and try again.');
      throw err;
    }
  }

  // "=" asks tmux for an exact match: without it "app" would also find "app-2".
  #session = (project) => `=${Terminals.name(project)}`;
  #pane = (project) => `=${Terminals.name(project)}:`;

  async running(project) {
    return (await this.#tmux(['has-session', '-t', this.#session(project)])).code === 0;
  }

  async start(project, { dir, sessionId, apiKey, model, systemPrompt, cols, rows }) {
    if (await this.running(project)) return;
    const claude = ['claude', ...(model ? ['--model', model] : []), ...(sessionId ? ['--resume', sessionId] : []), '--append-system-prompt', systemPrompt];
    const result = await this.#tmux(
      [
        // The key travels in the environment, not on a command line: tmux copies the names listed here from this call into the new session, and removes them when they are absent.
        'set-option', '-g', 'update-environment', 'ANTHROPIC_API_KEY', ';',
        'set-option', '-g', 'status', 'off', ';',
        'set-option', '-g', 'focus-events', 'on', ';',
        'new-session', '-d', '-s', Terminals.name(project), '-x', String(clamp(cols, 30, 200, 80)), '-y', String(clamp(rows, 10, 80, 30)), '-c', dir, ...claude,
      ],
      { env: { ANTHROPIC_API_KEY: apiKey || undefined } },
    );
    if (result.code !== 0) throw new HttpError(502, `Could not start the live session: ${(result.stderr || result.stdout).trim()}`);
    await this.#trustFolder(project);
  }

  // Claude Code asks once whether to trust a folder it has not been opened in before. flare0 made
  // this folder itself, so it answers yes rather than leave the question on a phone screen.
  async #trustFolder(project) {
    const pause = (ms) => new Promise((done) => setTimeout(done, ms));
    for (let attempt = 0; attempt < 30; attempt++) {
      const screen = stripAnsi((await this.screen(project))?.text ?? '');
      if (/trust this folder/i.test(screen)) {
        // Only confirm once the marker is seen on "Yes": the dialog ignores keys until it has finished drawing.
        if (/❯\s*Yes\b/.test(screen)) return this.send(project, { key: 'Enter' });
        if (/❯\s*No\b/.test(screen)) await this.send(project, { key: 'Down' });
      } else if (/Claude Code/.test(screen) || !(await this.running(project))) return;
      await pause(300);
    }
  }

  // What is on the screen right now, with colour codes left in for the browser to draw, and where the cursor is.
  async screen(project) {
    const pane = this.#pane(project);
    const result = await this.#tmux(['display-message', '-p', '-t', pane, '#{cursor_x} #{cursor_y}', ';', 'capture-pane', '-p', '-e', '-t', pane]);
    if (result.code !== 0) return null;
    const [first, ...lines] = result.stdout.split('\n');
    const [x, y] = first.split(' ').map(Number);
    return { text: lines.join('\n').replace(/\n+$/, ''), cursor: { x, y } };
  }

  // The lines that have scrolled off the top. They change rarely, so they are fetched apart from the screen.
  async history(project) {
    const result = await this.#tmux(['capture-pane', '-p', '-e', '-S', `-${SCROLLBACK}`, '-E', '-1', '-t', this.#pane(project)]);
    return result.code === 0 ? result.stdout.replace(/\n+$/, '') : '';
  }

  async send(project, { text, key } = {}) {
    if (key != null && !KEYS.has(key)) throw new HttpError(400, 'Unknown key');
    if (typeof text === 'string' && text) await this.#tmux(['send-keys', '-t', this.#pane(project), '-l', '--', text.slice(0, 20_000)]);
    if (key) await this.#tmux(['send-keys', '-t', this.#pane(project), key]);
  }

  async resize(project, cols, rows) {
    await this.#tmux(['resize-window', '-t', this.#pane(project), '-x', String(clamp(cols, 30, 200, 80)), '-y', String(clamp(rows, 10, 80, 30))]);
  }

  async stop(project) {
    await this.#tmux(['kill-session', '-t', this.#session(project)]);
  }
}
