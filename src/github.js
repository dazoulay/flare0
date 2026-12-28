import { UpstreamError } from './util.js';

const API = 'https://api.github.com';

export class GitHub {
  constructor({ token, fetch = globalThis.fetch }) {
    this.token = token;
    this.fetch = fetch;
  }

  async request(method, path, body) {
    const token = typeof this.token === 'function' ? await this.token() : this.token;
    const res = await this.fetch(API + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'flare0',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = [data?.message, ...(data?.errors ?? []).map((e) => e.message)].filter(Boolean).join(' ');
      throw new UpstreamError(`GitHub: ${detail || `HTTP ${res.status}`}`, res.status);
    }
    return data;
  }

  getUser() {
    return this.request('GET', '/user');
  }

  // The organisations the signed-in person belongs to, by name.
  async orgs() {
    return ((await this.request('GET', '/user/orgs?per_page=100')) ?? []).map((org) => org.login).filter(Boolean);
  }

  createRepo(name, description) {
    return this.request('POST', '/user/repos', { name, description, private: true, auto_init: false });
  }

  // A repository by its full name, or null when there is none.
  async repo(fullName) {
    try {
      return await this.request('GET', `/repos/${fullName}`);
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  // Whether a repository holds nothing yet. GitHub answers 409 when asked for the commits of one.
  async empty(fullName) {
    try {
      await this.request('GET', `/repos/${fullName}/commits?per_page=1`);
      return false;
    } catch (err) {
      if (err.status === 409) return true;
      throw err;
    }
  }
}
