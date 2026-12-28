import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLACEHOLDER } from './services.js';

const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Stands in for the database id until Cloudflare is connected. It is enough for a local preview.
export const D1_PLACEHOLDER = PLACEHOLDER;

const d1Binding = (d1) => `\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${d1.name}"\ndatabase_id = "${d1.id}"\n`;

function wranglerToml({ slug, d1 }) {
  return `name = "${slug}"
main = "src/index.js"
compatibility_date = "2026-01-01"

[assets]
directory = "./public"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = ["/api/*"]
${d1 ? d1Binding(d1) : ''}`;
}

function workerSource(name) {
  return `export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/hello') {
      return Response.json({ message: ${JSON.stringify(`Hello from ${name}`)} });
    }
    return env.ASSETS.fetch(request);
  },
};
`;
}

function indexHtml(name) {
  const title = escapeHtml(name);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 15vh auto; padding: 0 1.5rem; }
    </style>
  </head>
  <body>
    <h1>${title}</h1>
    <p id="message">Loading…</p>
    <script>
      fetch('/api/hello')
        .then((res) => res.json())
        .then((data) => (document.getElementById('message').textContent = data.message));
    </script>
  </body>
</html>
`;
}

// What Matt Pocock's setup command leaves in a repository, with its recommended answer taken at
// every step so nobody is asked anything: where issues live (as files, since a new project has no
// repository yet), the triage labels, and where the glossary and decision records go. `skills` is
// the folder holding his skills, whose own starting files are used when it is there.
const SETUP_SEEDS = 'skills/engineering/setup-matt-pocock-skills';
const DOMAIN_DOC = `# Domain docs

Single-context: one \`GLOSSARY.md\` at the root of the repository, and decision records in \`docs/adr/\`.

- Before exploring the code, read \`GLOSSARY.md\` and the decision records that touch the area. If they do not exist yet, carry on without them: they are created when the first term or decision settles.
- Name domain concepts with the glossary's words, and avoid the synonyms it rules out.
- If your output contradicts a decision record, say so instead of silently overriding it.
`;
const ISSUES_DOC = `# Issue tracker: local markdown

Issues and specs for this repository live as markdown files in \`.scratch/\`.

- One feature per directory: \`.scratch/<feature-slug>/\`
- The spec is \`.scratch/<feature-slug>/spec.md\`
- One file per ticket at \`.scratch/<feature-slug>/issues/<NN>-<slug>.md\`, numbered from \`01\`
`;

export function setupFiles({ name, skills = null, read = (path) => readFileSync(path, 'utf8') }) {
  const seed = (file, fallback) => {
    try {
      if (skills) return read(join(skills, SETUP_SEEDS, file));
    } catch {}
    return fallback;
  };
  // Labels are for the triage skill, so they are written only where that skill is.
  const triage = seed('../triage/SKILL.md', null) && seed('triage-labels.md', null);
  const block = [
    '## Agent skills',
    '### Issue tracker\n\nIssues and specs live as markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.',
    ...(triage ? ['### Triage labels\n\nThe five default labels, each named after its role. See `docs/agents/triage-labels.md`.'] : []),
    '### Domain docs\n\nSingle-context: one `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.',
  ].join('\n\n');
  return {
    'CLAUDE.md': `# ${name}\n\n${block}\n`,
    'docs/agents/issue-tracker.md': seed('issue-tracker-local.md', ISSUES_DOC),
    'docs/agents/domain.md': seed('domain.md', DOMAIN_DOC),
    ...(triage ? { 'docs/agents/triage-labels.md': triage } : {}),
  };
}

// Every project starts as a page with an API behind it. Claude reshapes it to fit the idea,
// including removing the page when the app turns out to be an API only.
export function templateFiles({ name, slug, d1 = null }) {
  return {
    'wrangler.toml': wranglerToml({ slug, d1 }),
    'src/index.js': workerSource(name),
    'public/index.html': indexHtml(name),
    '.gitignore': 'node_modules\n.wrangler\n.dev.vars\n',
    'README.md': `# ${name}\n\nBuilt with flare0. Deployed as the Cloudflare Worker \`${slug}\`.\n\nDeploy by hand with \`npx wrangler deploy\`.\n`,
  };
}
