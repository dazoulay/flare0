// flare0.app: the download and the update list follow the newest release.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { site } from '../site/worker.js';

const list = (url) => `<?xml version="1.0"?><rss><channel><item><title>1.2.0</title>
  <enclosure url="${url}" length="1" type="application/octet-stream" sparkle:edSignature="abc"/></item></channel></rss>`;
const env = { ASSETS: { fetch: async () => new Response('the page') } };
const asked = (url) => new Request(`https://flare0.app${url}`);

test('the download goes to the newest release, and the updater is given the same list', async () => {
  const dmg = 'https://github.com/dazoulay/flare0/releases/download/v1.2.0/flare0-1.2.0.dmg';
  const calls = [];
  const handle = site({ fetch: async (url) => (calls.push(url), new Response(list(dmg))) });

  const download = await handle(asked('/download'), env);
  assert.deepEqual([download.status, download.headers.get('location')], [302, dmg]);
  assert.deepEqual(calls, ['https://github.com/dazoulay/flare0/releases/latest/download/appcast.xml']);

  const appcast = await handle(asked('/appcast.xml'), env);
  assert.equal(appcast.headers.get('content-type'), 'application/rss+xml; charset=utf-8');
  assert.equal(await appcast.text(), list(dmg));

  assert.equal(await (await handle(asked('/'), env)).text(), 'the page');
});

test('before there is a release, the download says so on the page', async () => {
  for (const fetch of [async () => new Response('Not Found', { status: 404 }), async () => Promise.reject(new Error('offline'))]) {
    const handle = site({ fetch });
    const download = await handle(asked('/download'), env);
    assert.deepEqual([download.status, download.headers.get('location')], [302, 'https://flare0.app/#soon']);
    assert.equal((await handle(asked('/appcast.xml'), env)).status, 404);
  }
});

test('the download never sends anyone to a file that is not one of flare0’s releases', async () => {
  for (const url of ['https://evil.example/flare0.dmg', 'https://github.com/someone-else/flare0/releases/download/v1/flare0.dmg', 'https://github.com/dazoulay/flare0/releases/download/v1/setup.pkg']) {
    const handle = site({ fetch: async () => new Response(list(url)) });
    assert.equal((await handle(asked('/download'), env)).headers.get('location'), 'https://flare0.app/#soon');
  }
});
