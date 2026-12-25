import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describeSteps } from './claude.js';

// Claude Code keeps every conversation as a file of JSON lines, in a folder named after the
// directory it was run in. Reading it back is how turns taken in a live session reach flare0.
export const defaultTranscriptsRoot = () => join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');

// The name of the folder Claude Code files a directory's conversations under.
export const folderName = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

async function newestTranscript(root, cwd) {
  const candidates = new Set([cwd, await realpath(cwd).catch(() => cwd)]);
  let newest = null;
  for (const dir of candidates) {
    const folder = join(root, folderName(dir));
    for (const name of await readdir(folder).catch(() => [])) {
      if (!name.endsWith('.jsonl')) continue;
      const modified = (await stat(join(folder, name))).mtimeMs;
      if (!newest || modified > newest.modified) newest = { path: join(folder, name), sessionId: name.slice(0, -'.jsonl'.length), modified };
    }
  }
  return newest;
}

// What the person typed, or null for the entries Claude Code writes on its own behalf (tool results, command output).
function typedText(message) {
  const content = message?.content;
  const text = typeof content === 'string' ? content : (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
  const trimmed = text.trim();
  return trimmed && !trimmed.startsWith('<') ? trimmed : null;
}

// The turns of the most recent conversation in `cwd` that happened after `since` (an ISO time):
// each is what was asked, the last thing Claude said, and the steps in between.
export async function readTurns({ root, cwd, since }) {
  const transcript = await newestTranscript(root, cwd);
  if (!transcript) return null;
  const turns = [];
  for (const line of (await readFile(transcript.path, 'utf8')).split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.isSidechain || entry.isMeta || !(entry.timestamp > since)) continue;
    if (entry.type === 'user') {
      const prompt = typedText(entry.message);
      if (prompt) turns.push({ prompt, steps: [] });
    } else if (entry.type === 'assistant' && turns.length) {
      turns.at(-1).steps.push(...describeSteps(entry, cwd));
    }
  }
  for (const turn of turns) {
    // The last thing Claude said is the reply; everything before it is how it got there.
    const last = turn.steps.findLastIndex((step) => step.kind === 'say');
    turn.reply = last === -1 ? '' : turn.steps.splice(last, 1)[0].text;
  }
  return { sessionId: transcript.sessionId, turns };
}
