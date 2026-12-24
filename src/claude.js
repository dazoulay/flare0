export const BUILD_PROMPT = `You are building an app inside an flare0 project. It is a Cloudflare Worker that flare0 deploys with "wrangler deploy" after you finish.
Rules:
- The Worker entry is src/index.js (ES modules). The public/ directory is served as static assets and /api/* goes to the Worker.
- If the app needs no web page at all, delete public/ and remove the [assets] section from wrangler.toml, and answer unknown paths with a 404 from the Worker.
- There is no build step and no npm install. Write plain JavaScript, HTML and CSS that run as-is. Do not add dependencies.
- Apart from that, do not change "name", "main" or existing bindings in wrangler.toml, and never add a [build] section.
- If wrangler.toml has a D1 binding named DB, use env.DB for persistence and create tables with CREATE TABLE IF NOT EXISTS at request time.
- Do not deploy or run commands yourself. Edit the files, then reply with a short summary of what changed.`;

const PLAN_PROMPT = `You are planning an app with its owner inside an flare0 project, before anything is built. The app will be a Cloudflare Worker (src/index.js, plain JavaScript, no build step, no dependencies), with static pages in public/ if that directory exists and a D1 database if one is attached.
You are in a grilling session: interview the owner relentlessly until you share one understanding of what to build.
- If the Skill tool offers "grill-with-docs", or "grilling" and "domain-modeling", load them and follow them. Otherwise follow the rules below, which summarise them.
- Treat the plan as a tree of decisions. Each round, ask only the questions whose prerequisites are settled, number them, and give your recommended answer to each. Then stop and wait.
- The owner is on a phone and may be listening rather than reading: at most three short questions a round, plain words, no code.
- Finding facts is your job: read the project files instead of asking about them. Decisions are the owner's.
- Keep a paper trail as you go: put each agreed term in CONTEXT.md (a glossary, no implementation detail) the moment it settles, and record a decision in docs/adr/ only when it is hard to reverse, surprising without context and a real trade-off.
- Do not write or change app code yet, and never touch wrangler.toml. The owner presses Build when they are ready, which may be before you have finished asking.`;

export const BUILD_REQUEST = `Build it now. Implement the app we planned, using CONTEXT.md and docs/adr/ if they exist. Where we left something open, take your recommended answer and say which assumptions you made.`;

// Aliases the Claude Code CLI resolves to its current model of each family.
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];

// Tools the owner has chosen to allow on top of the standard ones, such as a browser from their own
// Claude Code setup: FLARE0_TOOLS="mcp__chrome-devtools". Without it Claude is asked for permission
// it has nobody to ask, and the tool is refused.
const extraTools = () => (process.env.FLARE0_TOOLS ?? '').split(',').map((name) => name.trim()).filter((name) => /^[\w-]+$/.test(name));
const allowed = (mode) => ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', ...(mode === 'plan' ? ['Skill'] : []), ...extraTools()].join(',');

const args = (mode, model) => [
  '-p',
  ...(model ? ['--model', model] : []),
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--replay-user-messages',
  '--verbose',
  '--permission-mode', 'acceptEdits',
  '--allowedTools', allowed(mode),
  '--append-system-prompt', mode === 'plan' ? PLAN_PROMPT : BUILD_PROMPT,
];

const NAME_REQUEST = 'Name this app idea in one to three lowercase words joined by hyphens, like "recipe-box" or "trip-planner". Reply with the name only.\n\nIdea: ';

// Asks the fastest model for a short project name. Returns raw text; the caller cleans it.
export async function suggestName({ exec, cwd, idea, apiKey = null }) {
  const result = await exec('claude', ['-p', '--output-format', 'json', '--model', 'haiku'], {
    cwd,
    input: NAME_REQUEST + idea.slice(0, 2000),
    timeoutMs: 45_000,
    env: { ANTHROPIC_API_KEY: apiKey || undefined },
  });
  return parse(result).text;
}

// The CLI prints one JSON message per line (or, without streaming, a single one). The last "result" is the answer.
function messages(stdout) {
  const out = [];
  for (const line of stdout.split('\n')) {
    try {
      const data = JSON.parse(line);
      out.push(...(Array.isArray(data) ? data : [data]));
    } catch {}
  }
  return out;
}

// What is said to Claude goes in as one JSON message per line, which is what lets more be said
// while it is still working.
const said = (text) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;

// The plain words inside input written by `said`, for anything standing in for the CLI.
export function spoken(input) {
  const texts = messages(String(input ?? '')).flatMap((message) => (message?.message?.content ?? []).map((block) => block.text ?? ''));
  return texts.length ? texts.join('\n\n') : String(input ?? '');
}

function parse(result) {
  // More than one answer means something said along the way arrived too late to join the first.
  const results = messages(result.stdout).filter((message) => message?.type === 'result');
  const data = results.at(-1) ?? null;
  if (result.code !== 0 || !data || data.is_error) {
    const detail = data?.result || result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
    throw new Error(`Claude Code failed: ${detail}`);
  }
  return { text: results.map((entry) => String(entry.result ?? '').trim()).filter(Boolean).join('\n\n'), sessionId: data.session_id ?? null };
}

const TOOL_VERBS = { Read: 'Reading', Edit: 'Editing', Write: 'Writing', Glob: 'Looking for', Grep: 'Searching for', Skill: 'Loading skill' };

// Turns one streamed message into the short lines the live view shows: what Claude said and which files it touched.
export function describeSteps(message, cwd) {
  if (message?.type !== 'assistant') return [];
  const steps = [];
  for (const block of message.message?.content ?? []) {
    if (block.type === 'text' && block.text?.trim()) steps.push({ kind: 'say', text: block.text.trim().slice(0, 400) });
    if (block.type === 'tool_use') {
      const input = block.input ?? {};
      const target = String(input.file_path ?? input.pattern ?? input.skill ?? '').replace(`${cwd}/`, '');
      steps.push({ kind: 'tool', text: `${TOOL_VERBS[block.name] ?? block.name} ${target}`.trim() });
    }
  }
  return steps;
}

// How long to wait, after an answer, for Claude to start on something said that it has not
// acknowledged yet, before taking the answer as final.
const LATE_MS = 20_000;

// One engine for both auth modes: with apiKey the CLI bills the Anthropic API,
// without it the CLI uses whatever account it is signed in with (a Claude subscription).
// `onStart` is given what Claude reports as it starts.
// `talk` is handed a function that says one more thing to Claude while it works, as typing into
// its terminal would: Claude takes it up when it next can. It returns false once it is too late.
export async function runClaude({ exec, cwd, prompt, sessionId = null, apiKey = null, mode = 'build', model = null, onStep = null, onStart = null, talk = null, signal = null, timeoutMs = 15 * 60_000 }) {
  const base = args(mode, model);
  const extras = [];
  const attempt = async (resume) => {
    let result;
    let pending = '';
    let stdin = null;
    let open = true;
    let late = null;
    // Everything said so far, and how much of it Claude has shown it received.
    let told = 1 + extras.length;
    let heard = 0;
    const close = () => {
      open = false;
      clearTimeout(late);
      stdin?.end();
    };
    // Messages arrive a line at a time; a chunk can end mid-line, so keep the tail for the next one.
    const onStdout = (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const message of messages(lines.join('\n'))) {
        clearTimeout(late);
        // Claude opens by saying what it has to hand, its slash commands among it.
        if (message?.type === 'system' && message.subtype === 'init') onStart?.(message);
        if (message?.type === 'user' && message.isReplay) heard++;
        // The answer ends the run, unless something said meanwhile is still to be taken up. (A
        // slash command Claude Code answers by itself is never echoed back, so with nothing
        // added there is nothing to wait for.)
        if (message?.type === 'result') heard >= told || !extras.length || message.is_error ? close() : (late = setTimeout(close, LATE_MS));
        if (onStep) for (const step of describeSteps(message, cwd)) onStep(step);
      }
    };
    talk?.((text) => {
      if (!open || !stdin) return false;
      extras.push(text);
      told++;
      stdin.write(said(text));
      return true;
    });
    try {
      result = await exec('claude', resume ? [...base, '--resume', resume] : base, {
        cwd,
        input: said(prompt) + extras.map(said).join(''),
        timeoutMs,
        signal,
        onStdout,
        feed: (pipe) => (open ? (stdin = pipe) : pipe.end()),
        env: { ANTHROPIC_API_KEY: apiKey || undefined },
      });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const missing = new Error('Claude Code CLI not found. Install it and run "claude" once to sign in.');
      missing.fatal = true;
      throw missing;
    }
    open = false;
    clearTimeout(late);
    // Stopped by its owner: not a failure to retry, and whatever it had written so far stays.
    if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { fatal: true, stopped: true });
    return parse(result);
  };

  if (!sessionId) return attempt(null);
  try {
    return await attempt(sessionId);
  } catch (err) {
    if (err.fatal) throw err;
    return attempt(null);
  }
}
