import { existsSync } from 'node:fs';
import { PLACEHOLDER } from './services.js';

// Skills are written for a programmer at a terminal. This says how one is followed here, where
// Claude has files and the web to work with and nothing else, and the owner is not a programmer.
const SKILL_RULES = `- The owner may start a skill by name, as a slash command. Skills are written for a programmer at a terminal, so follow what one is for with what you have here. Where it says to run a command, start a subagent or a background agent, make a branch, commit, push or open a pull request: do none of that. Do the reading and the writing yourself in this turn, and keep what would have gone on a branch as files in the project: research under docs/research/, a prototype as a page of its own under public/prototype-<name>/, which the owner opens in the preview and you remove once it has answered its question. The issue tracker is files under .scratch/, as docs/agents/issue-tracker.md describes where it exists; flare0 saves the project for you after every turn. Wherever a skill interviews, grills or quizzes, ask with the AskUserQuestion tool, whatever the skill says about laying questions out. Say what you did and what comes next in plain words, without the skill's own jargon.`;

// How the app comes by what it needs on Cloudflare: Claude writes it into wrangler.toml, and
// flare0 creates it on the owner's account and tells them. Nothing is asked of the owner.
const CLOUD_RULES = `- When the app needs something on Cloudflare that it does not have yet, add it to wrangler.toml yourself. Never ask the owner to attach, create or set up anything on Cloudflare, and never say that something is missing: flare0 creates what is needed on the owner's Cloudflare account when the app goes live, and tells them in the chat. Until then the preview on this machine keeps stand-ins, which start empty.
  - A database (D1): a [[d1_databases]] section with binding = "DB", database_name = the app's "name", and database_id = "${PLACEHOLDER}".
  - A key-value store (KV): a [[kv_namespaces]] section with binding = "KV" and id = "${PLACEHOLDER}".
  - File storage (R2), for pictures and uploads: an [[r2_buckets]] section with binding = "FILES" and bucket_name = the app's "name" followed by "-files".
  - AI models (Workers AI): an [ai] section with binding = "AI". Nothing is created for it. To keep a record of the AI calls, pass { gateway: { id: "default" } } as the third argument of env.AI.run: Cloudflare creates that AI Gateway on first use. In the preview an AI call may fail, so answer a failed one gracefully.
  - Write that id exactly as given: flare0 replaces it with the real one. Never invent an id, and leave one that is already real as it is.
  - Durable Objects, cron triggers and Queues need nothing created beforehand. What flare0 cannot create, such as a Vectorize index or an address to send email from, say so plainly and offer another way.
  - Pick the smallest thing that does the job, and say in your summary, in plain words, what you added on Cloudflare and why.`;

export const BUILD_PROMPT = `You are building an app inside an flare0 project. It is a Cloudflare Worker that flare0 deploys with "wrangler deploy" after you finish.
Rules:
- The Worker entry is src/index.js (ES modules). The public/ directory is served as static assets and /api/* goes to the Worker.
- If the app needs no web page at all, delete public/ and remove the [assets] section from wrangler.toml, and answer unknown paths with a 404 from the Worker.
- There is no build step and no npm install. Write plain JavaScript, HTML and CSS that run as-is. Do not add dependencies.
- Apart from that, do not change "name", "main" or existing bindings in wrangler.toml, and never add a [build] section.
${CLOUD_RULES}
- If wrangler.toml has a D1 binding named DB, use env.DB for persistence and create tables with CREATE TABLE IF NOT EXISTS at request time.
- Do not deploy or run commands yourself. Edit the files, then reply with a short summary of what changed.
- Good engineering practice comes built in, as skills. When the Skill tool offers them, load "codebase-design" before shaping or reshaping modules, "diagnosing-bugs" when something is broken (as far as it applies without running commands), and "domain-modeling" to keep the glossary and decision records current as terms and decisions settle. Follow docs/agents/ in the project where it exists.
- The glossary is GLOSSARY.md. A project that already has CONTEXT.md keeps using that file instead.
- The owner is not a programmer. When a choice is really theirs to make and you cannot settle it from the project, ask with the AskUserQuestion tool: one to four questions, each with two to four short options, your recommended one first with "(Recommended)" at the end of its label. Otherwise decide yourself and say what you assumed.
- This app is past its planning: flare0 shows no Build button now, whatever was said earlier in the conversation. When an interview ends here (a grilling, say, or any skill that plans before it acts), never tell the owner to press Build or any other button. Ask them with AskUserQuestion whether to make the change now, and when they say yes, make it in this conversation.
${SKILL_RULES}`;

const PLAN_PROMPT = `You are planning an app with its owner inside an flare0 project, before anything is built. The app will be a Cloudflare Worker (src/index.js, plain JavaScript, no build step, no dependencies), with static pages in public/ if that directory exists, and whichever Cloudflare services it turns out to need: a database, a key-value store, file storage, AI models. flare0 sets those up by itself once the app is built, so never ask the owner whether one is attached or tell them to set one up; ask only what the app should do.
You are in a grilling session: interview the owner relentlessly until you share one understanding of what to build.
- If the Skill tool offers "grilling" and "domain-modeling", load them and follow them. Otherwise follow the rules below, which summarise them.
- Treat the plan as a tree of decisions. Each round, ask only the questions whose prerequisites are settled.
- Ask every round with the AskUserQuestion tool, never as plain text, whatever a skill says about how to lay questions out: at most three questions a round, each with two to four short options, your recommended one first with "(Recommended)" at the end of its label, and a description saying what choosing it means. The owner can always answer in their own words instead. Their answers arrive as the next message.
- The owner is on a phone and is not a programmer: plain words, no code, no jargon.
- Finding facts is your job: read the project files instead of asking about them. Decisions are the owner's.
- Keep a paper trail as you go: put each agreed term in GLOSSARY.md (a glossary, no implementation detail; a project that already has CONTEXT.md keeps using that file) the moment it settles, and record a decision in docs/adr/ only when it is hard to reverse, surprising without context and a real trade-off.
- Do not write or change app code yet, and never touch wrangler.toml. The owner presses the Build it button, shown under your questions, when they are ready, which may be before you have finished asking.
${SKILL_RULES}`;

export const BUILD_REQUEST = `Build it now. Implement the app we planned, using the glossary (GLOSSARY.md, or CONTEXT.md) and docs/adr/ if they exist. Where we left something open, take your recommended answer and say which assumptions you made.`;

// Where the review of a project's architecture is written: inside the project, out of its repository.
export const REVIEW_FILE = '.flare0/review.html';

// Matt Pocock's improve-codebase-architecture, as far as it goes without running commands: the
// history is handed over instead of read with git, and the report is a file flare0 shows.
export const reviewRequest = (history) => `Review this project's architecture and propose deepening opportunities: changes that turn shallow modules into deep ones, so the app is easier to change and to test. Change no app code in this turn.
1. If the Skill tool offers "codebase-design", load it and use its words exactly (module, interface, depth, seam, adapter, leverage, locality). Read the glossary (GLOSSARY.md, or CONTEXT.md) and docs/adr/ where they exist; do not reopen a recorded decision unless the friction is real.
2. Walk the code yourself. Let the files that keep changing pull your attention first: you cannot run commands, so the recent history is at the end of this message. Note where one idea is spread over many small modules, where a module's interface is nearly as complex as what is behind it, and what is hard to test through its interface. Apply the deletion test to anything that looks shallow.
3. Write what you found as one self-contained page at ${REVIEW_FILE}, which flare0 shows to the owner. Give each candidate a card: the files involved, the problem, the solution in plain English, the benefits, a before and after diagram side by side, and a badge for how strongly you recommend it (Strong, Worth exploring or Speculative). End with your top recommendation and why. Tailwind and Mermaid may be loaded from their CDNs. The owner is not a programmer: every card must make sense to them. If nothing is worth changing, say so on the page instead of inventing work.
4. Then ask the owner which candidate to explore, with AskUserQuestion: one option for each candidate, your top recommendation first, and one for leaving things as they are.
5. When they pick one, walk the decisions with them a round at a time, again with AskUserQuestion, keep the glossary and decision records current, and only then make the change.

Recent changes, newest first:
${history || '(none yet)'}`;

// Aliases the Claude Code CLI resolves to its current model of each family.
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
// How hard Claude thinks before it answers, as Claude Code names it.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// What a new project starts with, until the owner picks other defaults in Settings.
export const DEFAULT_MODEL = 'opus';
export const DEFAULT_EFFORT = 'medium';

// Tools the owner has chosen to allow on top of the standard ones, such as a browser from their own
// Claude Code setup: FLARE0_TOOLS="mcp__chrome-devtools". Without it Claude is asked for permission
// it has nobody to ask, and the tool is refused.
const extraTools = () => (process.env.FLARE0_TOOLS ?? '').split(',').map((name) => name.trim()).filter((name) => /^[\w-]+$/.test(name));
const allowed = () => ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'Skill', ...extraTools()].join(',');

// What Claude is told when it asks the owner something. The questions are shown on their screen
// and the turn ends there: the answers come back as the next message, however long that takes.
const ASKED = 'Your questions are now on the owner\'s screen, and their answers will arrive as the next message. Say in one short sentence that you are waiting for their answers, then stop. Do not ask again, and do not go on without them.';
const REFUSED = 'That tool is not available here.';

// Claude's questions as the interface shows them: nothing but text, and no more than it can hold.
function questionsOf(input) {
  const words = (value, most) => String(value ?? '').trim().slice(0, most);
  return (Array.isArray(input?.questions) ? input.questions : [])
    .slice(0, 4)
    .map((entry) => ({
      question: words(entry?.question, 500),
      header: words(entry?.header, 40),
      multi: entry?.multiSelect === true,
      options: (Array.isArray(entry?.options) ? entry.options : []).slice(0, 6).map((option) => ({ label: words(option?.label, 120), description: words(option?.description, 400) })).filter((option) => option.label),
    }))
    .filter((entry) => entry.question);
}

// `skills` is a folder holding a Claude Code plugin of skills that goes with every turn: in the
// Mac app, the copy of Matt Pocock's skills inside it.
const args = (mode, model, skills, effort) => [
  '-p',
  ...(model ? ['--model', model] : []),
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--replay-user-messages',
  '--verbose',
  '--permission-mode', 'acceptEdits',
  // Anything Claude needs a person for is asked of flare0, over the same pipe, instead of being
  // refused outright. That is what makes its questions to the owner arrive here.
  '--permission-prompt-tool', 'stdio',
  '--allowedTools', allowed(),
  ...(skills ? ['--plugin-dir', skills] : []),
  ...(effort ? ['--effort', effort] : []),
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
    if (block.type === 'tool_use' && block.name === 'AskUserQuestion') {
      const questions = questionsOf(block.input);
      if (questions.length) steps.push({ kind: 'ask', text: questions.map((entry) => entry.question).join(' '), questions });
    } else if (block.type === 'tool_use') {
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
// What a message says about the conversation's size. Claude names its model as it starts; each
// thing it says carries how many tokens it was holding when it said it (what a helper it sent off
// was holding is the helper's own business); and the result says how many the model can hold.
function usageOf(message) {
  if (message?.type === 'system' && message.subtype === 'init' && message.model) return [{ model: String(message.model) }];
  if (message?.type === 'assistant' && !message.parent_tool_use_id && message.message?.usage) {
    const { input_tokens: fresh = 0, cache_creation_input_tokens: written = 0, cache_read_input_tokens: read = 0, output_tokens: said = 0 } = message.message.usage;
    const used = fresh + written + read + said;
    return used > 0 ? [{ used }] : [];
  }
  if (message?.type === 'result' && message.modelUsage) {
    return Object.entries(message.modelUsage).filter(([, each]) => each?.contextWindow > 0).map(([model, each]) => ({ windowOf: model, window: each.contextWindow }));
  }
  return [];
}

// A turn may take as long as it takes: an hour of steady work is still work. Only one that has
// said nothing at all for this long is given up on, since the owner would otherwise wait for good.
// Claude writes a line for every step, so a silence this long is not thinking.
const QUIET_MS = 30 * 60_000;

export async function runClaude({ exec, cwd, prompt, sessionId = null, apiKey = null, mode = 'build', model = null, effort = null, skills = null, onStep = null, onStart = null, onUsage = null, talk = null, signal = null, quietMs = QUIET_MS }) {
  const base = args(mode, model, skills, effort);
  const extras = [];
  // A conversation is resumed whoever is signed in now: one brought in from another flare0 was
  // begun under someone else's Claude account, and so was one from before the owner changed how
  // Claude is paid for. Claude Code would otherwise turn it away. `switching` is false for a
  // Claude Code too old to know the option.
  const attempt = async (resume, switching = true) => {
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
        if (onUsage) for (const usage of usageOf(message)) onUsage(usage);
        if (message?.type === 'user' && message.isReplay) heard++;
        // Claude asking leave to use a tool. Its questions for the owner come this way: they are
        // already on their way to the screen as a step, so here it is only told to wait.
        if (message?.type === 'control_request' && message.request_id) {
          const { subtype, tool_name: tool } = message.request ?? {};
          const response = subtype === 'can_use_tool' ? { subtype: 'success', request_id: message.request_id, response: { behavior: 'deny', message: tool === 'AskUserQuestion' ? ASKED : REFUSED } } : { subtype: 'error', request_id: message.request_id, error: 'Not supported here.' };
          if (open) stdin?.write(`${JSON.stringify({ type: 'control_response', response })}\n`);
        }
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
      result = await exec('claude', resume ? [...base, ...(switching ? ['--allow-account-switch'] : []), '--resume', resume] : base, {
        cwd,
        input: said(prompt) + extras.map(said).join(''),
        quietMs,
        signal,
        onStdout,
        feed: (pipe) => (open ? (stdin = pipe) : pipe.end()),
        env: { ANTHROPIC_API_KEY: apiKey || undefined },
      });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      // The same answer comes back when the folder to run in is not there, which is not Claude's doing.
      if (cwd && !existsSync(cwd)) throw Object.assign(new Error('This project\'s folder is missing on this computer. Open its chat and choose how to bring it back.'), { fatal: true });
      const missing = new Error('Claude Code CLI not found. Install it and run "claude" once to sign in.');
      missing.fatal = true;
      throw missing;
    }
    open = false;
    clearTimeout(late);
    // Stopped by its owner: not a failure to retry, and whatever it had written so far stays.
    if (signal?.aborted) throw Object.assign(new Error('Stopped.'), { fatal: true, stopped: true });
    // Given up on for its silence. Not one to start over in a fresh conversation, which would
    // only wait as long again without what this one remembers.
    if (result.quiet) throw Object.assign(new Error(`Claude went quiet for ${Math.round(quietMs / 60_000)} minutes, so flare0 stopped waiting. What it changed so far is kept. Say “carry on” to pick it up.`), { fatal: true });
    return parse(result);
  };

  if (!sessionId) return attempt(null);
  try {
    return await attempt(sessionId);
  } catch (err) {
    if (err.fatal) throw err;
    if (/unknown option/i.test(err.message)) {
      try {
        return await attempt(sessionId, false);
      } catch (again) {
        if (again.fatal) throw again;
      }
    }
    return attempt(null);
  }
}
