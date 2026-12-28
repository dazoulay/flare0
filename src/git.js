async function git(exec, cwd, args, env) {
  const result = await exec('git', args, { cwd, env });
  if (result.code !== 0) {
    throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

export async function init(exec, dir) {
  await git(exec, dir, ['init', '-b', 'main']);
}

export async function commitAll(exec, dir, message, identity) {
  await git(exec, dir, ['add', '-A']);
  const status = await git(exec, dir, ['status', '--porcelain']);
  if (!status.trim()) return false;
  // A headless server cannot answer a signing prompt, so these commits are unsigned.
  await git(exec, dir, ['commit', '--no-gpg-sign', '-m', message], {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  });
  return true;
}

// The commit the working copy is on.
export async function head(exec, dir) {
  return (await git(exec, dir, ['rev-parse', 'HEAD'])).trim();
}

// How many saved changes lead up to a commit, itself included: its version number.
export async function count(exec, dir, commit = 'HEAD') {
  return Number((await git(exec, dir, ['rev-list', '--count', commit])).trim());
}

// Makes the working copy match an earlier commit exactly, files added since included. History is
// kept: the caller commits the result as a new change.
export async function restoreTo(exec, dir, commit) {
  await git(exec, dir, ['restore', '--source', commit, '--staged', '--worktree', '--', '.']);
}

// The saved changes, newest first: [{ id, title, at }].
export async function log(exec, dir, limit = 200) {
  const out = await git(exec, dir, ['log', '-n', String(limit), '--format=%H%x1f%s%x1f%cI%x1e']);
  return out.split('\x1e').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [id, title, at] = entry.split('\x1f');
    return { id, title, at };
  });
}

// Every file git tracks, as paths from the project root.
export async function files(exec, dir) {
  return (await git(exec, dir, ['ls-files', '-z'])).split('\0').filter(Boolean);
}

// What one commit changed, as a unified diff.
export async function show(exec, dir, commit) {
  return git(exec, dir, ['show', '--format=', '--no-color', '--patch', commit]);
}

// Points the working copy at its repository, whether or not it was pointed at one before.
export async function addRemote(exec, dir, url) {
  const added = await exec('git', ['remote', 'add', 'origin', url], { cwd: dir });
  if (added.code !== 0) await git(exec, dir, ['remote', 'set-url', 'origin', url]);
}

// Passed through the environment so the token never lands in .git/config or the process list.
const signedIn = (token) => ({
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
  GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
});

export async function push(exec, dir, token) {
  await git(exec, dir, ['push', '-u', 'origin', 'main'], signedIn(token));
}

// Gives a folder that has just been started the history saved in its repository. Files already
// in the folder stay exactly as they are, to be saved as a change on top; only the ones that are
// not there are put back. Throws `empty` when the repository holds nothing.
export async function adopt(exec, dir, token) {
  const fetched = await exec('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: dir, env: signedIn(token), timeoutMs: 30 * 60_000 });
  if (fetched.code !== 0) {
    const said = (fetched.stderr || fetched.stdout).trim();
    throw Object.assign(new Error(said || 'git fetch failed'), { empty: /couldn't find remote ref/i.test(said), missing: /not found|does not exist|does not appear to be a git repository/i.test(said) });
  }
  await git(exec, dir, ['reset', '--quiet', 'origin/main']);
  const gone = await git(exec, dir, ['ls-files', '--deleted', '-z']);
  if (gone) {
    const back = await exec('git', ['checkout-index', '-z', '--stdin'], { cwd: dir, input: gone });
    if (back.code !== 0) throw new Error(`git checkout-index failed: ${(back.stderr || back.stdout).trim()}`);
  }
}

// Fetches a repository, with all of its history, into a folder that does not exist yet.
export async function clone(exec, url, dir, token) {
  const result = await exec('git', ['clone', '--quiet', '--', url, dir], { env: signedIn(token), timeoutMs: 30 * 60_000 });
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || 'git clone failed');
}

// The branch the working copy is on.
export async function branch(exec, dir) {
  return (await git(exec, dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

// Whether a commit is among the ones this copy has.
export async function has(exec, dir, commit) {
  return (await exec('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: dir })).code === 0;
}
