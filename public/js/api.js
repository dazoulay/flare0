let unauthorized = () => {};
export const onUnauthorized = (handler) => (unauthorized = handler);

async function failure(res) {
  const data = await res.json().catch(() => ({}));
  return new Error(data.error || `Request failed (${res.status})`);
}

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && path !== '/login') {
    unauthorized();
    throw new Error('Sign in to continue');
  }
  if (!res.ok) throw await failure(res);
  return res.json();
}
