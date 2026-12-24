import { exec as realExec } from './util.js';

// What flare0 needs on this machine. `required` ones stop it working at all; the rest each
// unlock one feature, named in `unlocks`, and `fix` says how to get it.
const CHECKS = [
  {
    name: 'Node.js 24 or newer',
    required: true,
    fix: 'Install a current Node.js from https://nodejs.org',
    run: async () => (Number(process.versions.node.split('.')[0]) >= 24 ? `v${process.versions.node}` : null),
  },
  { name: 'git', required: true, fix: 'Install git from https://git-scm.com', command: ['git', '--version'] },
  { name: 'npx', required: true, fix: 'npx comes with Node.js; reinstall Node.js', command: ['npx', '--version'] },
  {
    name: 'Claude Code',
    required: true,
    fix: 'Install it from https://claude.com/claude-code and run "claude" once to sign in',
    command: ['claude', '--version'],
  },
  {
    name: 'GitHub CLI',
    unlocks: 'saving projects to GitHub without pasting a token',
    fix: 'Install it from https://cli.github.com and run "gh auth login"',
    command: ['gh', 'auth', 'status'],
    detail: () => 'signed in',
  },
  {
    name: 'Wrangler',
    unlocks: 'deploying to Cloudflare without pasting a token',
    fix: 'Run "npx wrangler login"',
    command: ['npx', '--yes', 'wrangler@4', 'auth', 'token'],
    detail: () => 'signed in',
  },
  { name: 'tmux', unlocks: 'live Claude Code sessions (Terminal mode)', fix: 'Install tmux (brew install tmux, apt install tmux)', command: ['tmux', '-V'] },
  {
    name: 'cloudflared',
    unlocks: 'a secure address for your phone (FLARE0_TUNNEL=1)',
    fix: 'Install cloudflared (brew install cloudflared, or see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)',
    command: ['cloudflared', '--version'],
  },
];

async function runCheck(check, exec) {
  try {
    if (check.run) return await check.run();
    const [cmd, ...args] = check.command;
    const result = await exec(cmd, args, { timeoutMs: 60_000, env: { WRANGLER_SEND_METRICS: 'false' } });
    if (result.code !== 0) return null;
    return check.detail ? check.detail(result) : (result.stdout || result.stderr).trim().split('\n')[0];
  } catch {
    return null;
  }
}

// Returns { ok, lines }: ok is false when something required is missing.
export async function doctor({ exec = realExec } = {}) {
  const found = await Promise.all(CHECKS.map((check) => runCheck(check, exec)));
  const lines = [];
  let ok = true;
  CHECKS.forEach((check, i) => {
    if (found[i]) return lines.push(`  ✓ ${check.name} (${found[i]})`);
    if (check.required) ok = false;
    lines.push(`  ${check.required ? '✗' : '–'} ${check.name}: ${check.required ? 'missing' : `optional, for ${check.unlocks}`}`);
    lines.push(`      ${check.fix}`);
  });
  lines.push('', ok ? 'Ready. Start with: flare0' : 'Fix the lines marked ✗, then run this again.');
  return { ok, lines };
}
