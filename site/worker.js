// flare0.app: one page about the Mac app, the download, and the list the app's updater reads.
// The page is the files in public/. This answers the two addresses that are not files, both of
// which follow the newest release on GitHub, so that publishing a release is all it takes.

const RELEASES = 'https://github.com/dazoulay/flare0/releases/';

export function site({ fetch = globalThis.fetch, releases = RELEASES } = {}) {
  // The update list, as the release left it: it names the newest version and where its .dmg is.
  async function appcast() {
    const res = await fetch(`${releases}latest/download/appcast.xml`, { cf: { cacheTtl: 300, cacheEverything: true } }).catch(() => null);
    return res?.ok ? res.text() : null;
  }

  return async function handle(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/appcast.xml') {
      const list = await appcast();
      if (!list) return new Response('No release yet', { status: 404 });
      return new Response(list, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
    }
    if (pathname === '/download') {
      const list = await appcast();
      const url = list?.match(/<enclosure[^>]*\surl="([^"]+)"/)?.[1];
      // Only ever send people to a file of flare0's own releases.
      if (url?.startsWith(`${releases}download/`) && url.endsWith('.dmg')) return Response.redirect(url, 302);
      return Response.redirect(new URL('/#soon', request.url), 302);
    }
    return env.ASSETS.fetch(request);
  };
}

export default {
  fetch: (request, env) => site({ releases: env.RELEASES || RELEASES })(request, env),
};
