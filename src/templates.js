const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Stands in for the database id until Cloudflare is connected. It is enough for a local preview.
export const D1_PLACEHOLDER = '00000000-0000-0000-0000-000000000000';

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
