let unauthorized = () => {};
export const onUnauthorized = (handler) => (unauthorized = handler);

async function failure(res) {
  const data = await res.json().catch(() => ({}));
  return new Error(data.error || `Request failed (${res.status})`);
}

// Which flare0 the Mac is running, as its answers say: the one this page was loaded from, until
// an answer names another.
let loaded = null;
let newer = () => {};
export const onNewer = (handler) => (newer = handler);

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const serving = res.headers.get('X-Flare0-Version');
  if (serving) {
    loaded ??= serving;
    if (serving !== loaded) newer(serving);
  }
  if (res.status === 401 && path !== '/login') {
    unauthorized();
    throw new Error('Sign in to continue');
  }
  if (!res.ok) throw await failure(res);
  return res.json();
}
