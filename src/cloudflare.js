import { randomInt } from 'node:crypto';
import { UpstreamError } from './util.js';

const API = 'https://api.cloudflare.com/client/v4';

const USAGE_QUERY = `query ($account: string!, $since: Time!, $until: Time!, $scripts: [string!]) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workersInvocationsAdaptive(
        limit: 10000
        filter: { datetime_geq: $since, datetime_leq: $until, scriptName_in: $scripts }
      ) {
        dimensions { scriptName }
        sum { requests errors cpuTimeUs }
      }
    }
  }
}`;

// A deployed Worker's requests day by day.
const TRAFFIC_QUERY = `query ($account: string!, $since: Time!, $until: Time!, $script: string!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until, scriptName: $script }) {
        dimensions { date }
        sum { requests errors cpuTimeUs }
      }
    }
  }
}`;

// How far back, and over how long a span, this domain's plan lets visitor numbers be asked for.
const VISITOR_LIMITS_QUERY = `query ($zone: string!) {
  viewer { zones(filter: { zoneTag: $zone }) { settings { httpRequestsAdaptiveGroups { enabled maxDuration notOlderThan } } } }
}`;

// People reaching one address: "eyeball" leaves out requests Cloudflare's own services make.
const visitorQuery = (dimension, order, limit, pagesOnly) => `query ($zone: string!, $since: Time!, $until: Time!, $host: string!) {
  viewer {
    zones(filter: { zoneTag: $zone }) {
      httpRequestsAdaptiveGroups(limit: ${limit}, orderBy: [${order}], filter: { datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host, requestSource: "eyeball"${pagesOnly ? ', edgeResponseContentTypeName: "html"' : ''} }) {
        count
        sum { visits }
        dimensions { ${dimension} }
      }
    }
  }
}`;

// Cloudflare's numbers for: this account has no workers.dev name yet, and this name is taken.
const NO_SUBDOMAIN = 10007;
const SUBDOMAIN_TAKEN = 10031;

export class Cloudflare {
  constructor({ token, accountId = null, fetch = globalThis.fetch }) {
    this.token = token;
    this.accountId = accountId;
    this.fetch = fetch;
  }

  // The token is either a string or a function that fetches a fresh one (a Wrangler sign-in expires hourly).
  async #bearer() {
    return `Bearer ${typeof this.token === 'function' ? await this.token() : this.token}`;
  }

  async #send(method, path, body) {
    const res = await this.fetch(API + path, {
      method,
      headers: {
        Authorization: await this.#bearer(),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    return { res, data };
  }

  async request(method, path, body) {
    const { res, data } = await this.#send(method, path, body);
    if (!res.ok || data?.success === false) {
      const detail = data?.errors?.map((e) => e.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
      // Cloudflare's own numbers for what went wrong, for the few cases told apart by them.
      throw Object.assign(new UpstreamError(`Cloudflare: ${detail}`, res.status), { codes: (data?.errors ?? []).map((e) => e.code) });
    }
    return data?.result ?? null;
  }

  get #account() {
    return `/accounts/${encodeURIComponent(this.accountId)}`;
  }

  async verifyToken() {
    let result;
    try {
      result = await this.request('GET', '/user/tokens/verify');
    } catch (err) {
      if (!this.accountId) throw err;
      result = await this.request('GET', `${this.#account}/tokens/verify`);
    }
    if (result?.status !== 'active') throw new UpstreamError('Cloudflare: this API token is not active', 401);
  }

  listAccounts() {
    return this.request('GET', '/accounts');
  }

  async workerExists(name) {
    const scripts = await this.request('GET', `${this.#account}/workers/scripts`);
    return (scripts ?? []).some((script) => script.id === name);
  }

  async #deleteIgnoringMissing(path) {
    try {
      await this.request('DELETE', path);
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }

  deleteWorker(name) {
    return this.#deleteIgnoringMissing(`${this.#account}/workers/scripts/${encodeURIComponent(name)}?force=true`);
  }

  createD1(name) {
    return this.request('POST', `${this.#account}/d1/database`, { name });
  }

  deleteD1(id) {
    return this.#deleteIgnoringMissing(`${this.#account}/d1/database/${encodeURIComponent(id)}`);
  }

  // A key-value store, as { id, title }.
  createKv(title) {
    return this.request('POST', `${this.#account}/storage/kv/namespaces`, { title });
  }

  deleteKv(id) {
    return this.#deleteIgnoringMissing(`${this.#account}/storage/kv/namespaces/${encodeURIComponent(id)}`);
  }

  // File storage, known by its name alone. An account has to have R2 switched on first.
  createR2(name) {
    return this.request('POST', `${this.#account}/r2/buckets`, { name });
  }

  // Cloudflare refuses while files are still in it.
  deleteR2(name) {
    return this.#deleteIgnoringMissing(`${this.#account}/r2/buckets/${encodeURIComponent(name)}`);
  }

  hasR2(name) {
    return this.#has(`${this.#account}/r2/buckets/${encodeURIComponent(name)}`);
  }

  // Whether something an app is bound to is on this account: true, false, or null when Cloudflare
  // would not say (a sign-in that may not look).
  async #has(path) {
    try {
      await this.request('GET', path);
      return true;
    } catch (err) {
      return err.status === 404 || err.status === 400 ? false : null;
    }
  }

  // What is already on the account under a name, as its id, or null when nothing is. Asked a
  // page at a time, and matched on the whole name: Cloudflare's own search matches part of one.
  async #named(path, name, pick) {
    for (let page = 1; page <= 20; page++) {
      const found = (await this.request('GET', `${this.#account}${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)) ?? [];
      const match = found.find((entry) => pick(entry).name === name);
      if (match) return pick(match).id;
      if (found.length < 100) break;
    }
    return null;
  }

  findD1(name) {
    return this.#named(`/d1/database?name=${encodeURIComponent(name)}`, name, (database) => ({ name: database.name, id: database.uuid }));
  }

  findKv(title) {
    return this.#named('/storage/kv/namespaces', title, (store) => ({ name: store.title, id: store.id }));
  }

  hasKv(id) {
    return this.#has(`${this.#account}/storage/kv/namespaces/${encodeURIComponent(id)}`);
  }

  hasD1(id) {
    return this.#has(`${this.#account}/d1/database/${encodeURIComponent(id)}`);
  }

  // Names of the domains on this account, which a deployed app can be given an address under.
  async zones() {
    const zones = await this.request('GET', `/zones?account.id=${encodeURIComponent(this.accountId)}&per_page=50`);
    return (zones ?? []).map((zone) => zone.name);
  }

  // The domain on this account that a name belongs to, as { id, name }, or null when none does.
  async zone(hostname) {
    const zones = await this.request('GET', `/zones?account.id=${encodeURIComponent(this.accountId)}&per_page=50`);
    const fits = (zones ?? []).filter((zone) => hostname === zone.name || hostname.endsWith(`.${zone.name}`)).sort((a, b) => b.name.length - a.name.length);
    return fits[0] ? { id: fits[0].id, name: fits[0].name } : null;
  }

  async #graphql(query, variables) {
    const { res, data } = await this.#send('POST', '/graphql', { query, variables });
    if (!res.ok || data?.errors?.length) throw new UpstreamError(`Cloudflare analytics: ${data?.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`}`, res.status);
    return data?.data?.viewer;
  }

  // One Worker's requests, errors and CPU time for each day in the span: [{ date, requests, errors, cpuMs }].
  async traffic(scriptName, since, until) {
    const viewer = await this.#graphql(TRAFFIC_QUERY, { account: this.accountId, since, until, script: scriptName });
    const days = new Map();
    for (const row of viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? []) {
      const day = days.get(row.dimensions.date) ?? { date: row.dimensions.date, requests: 0, errors: 0, cpuMs: 0 };
      day.requests += row.sum.requests ?? 0;
      day.errors += row.sum.errors ?? 0;
      day.cpuMs += (row.sum.cpuTimeUs ?? 0) / 1000;
      days.set(day.date, day);
    }
    return [...days.values()].sort((x, y) => x.date.localeCompare(y.date));
  }

  // Who came to one address on a domain of this account, for as many of the last `days` as the
  // domain's plan allows: { periodDays, days, countries, pages }. A visit is how Cloudflare counts
  // an arrival: a page opened from another site, a search or a direct link.
  async visitors(domain, days) {
    const zones = (await this.request('GET', `/zones?account.id=${encodeURIComponent(this.accountId)}&per_page=50`)) ?? [];
    const zone = zones.filter((entry) => domain === entry.name || domain.endsWith(`.${entry.name}`)).sort((x, y) => y.name.length - x.name.length)[0];
    if (!zone) throw new UpstreamError(`Cloudflare analytics: ${domain} is not on a domain in this account`, 404);
    const limits = (await this.#graphql(VISITOR_LIMITS_QUERY, { zone: zone.id }))?.zones?.[0]?.settings?.httpRequestsAdaptiveGroups;
    if (limits && limits.enabled === false) throw new UpstreamError('Cloudflare analytics: visitor numbers are not available on this domain\'s plan', 403);
    const periodDays = Math.max(1, Math.min(days, Math.floor((limits?.maxDuration ?? Infinity) / 86_400), Math.floor((limits?.notOlderThan ?? Infinity) / 86_400)));
    const until = new Date();
    const variables = { zone: zone.id, host: domain, since: new Date(until.getTime() - periodDays * 86_400_000).toISOString(), until: until.toISOString() };
    const rows = async (dimension, order, limit, pagesOnly = false) => (await this.#graphql(visitorQuery(dimension, order, limit, pagesOnly), variables))?.zones?.[0]?.httpRequestsAdaptiveGroups ?? [];
    const shape = (key) => (row) => ({ name: row.dimensions[key], visits: row.sum.visits ?? 0, requests: row.count ?? 0 });
    // The breakdowns are extras: one that this plan refuses must not take the totals down with it.
    const [byDay, countries, pages] = await Promise.all([
      rows('date', 'date_ASC', 1000),
      rows('clientCountryName', 'sum_visits_DESC', 6).catch(() => []),
      rows('clientRequestPath', 'count_DESC', 8, true).catch(() => []),
    ]);
    return { periodDays, days: byDay.map(shape('date')).map(({ name, ...rest }) => ({ date: name, ...rest })), countries: countries.map(shape('clientCountryName')), pages: pages.map(shape('clientRequestPath')) };
  }

  async subdomain() {
    return (await this.request('GET', `${this.#account}/workers/subdomain`))?.subdomain ?? null;
  }

  // The account's name on workers.dev, which the first address of every app hangs off:
  // my-app.<name>.workers.dev. A Cloudflare account that has never had a Worker has none, and
  // Wrangler will not deploy until one is chosen. Returns the name there is; where there is none,
  // registers `wanted`, or that with a few digits after it when someone else has it.
  async ensureSubdomain(wanted) {
    try {
      const have = await this.subdomain();
      if (have) return have;
    } catch (err) {
      if (!err.codes?.includes(NO_SUBDOMAIN)) throw err;
    }
    const base = String(wanted ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || 'flare0';
    let last = new UpstreamError('Cloudflare: no workers.dev name could be registered', 409);
    for (const name of [base, ...Array.from({ length: 4 }, () => `${base}-${randomInt(1000, 10_000)}`)]) {
      try {
        // Answers "not found" for a name that is free, which is the answer wanted here.
        await this.request('GET', `${this.#account}/workers/subdomains/${name}`);
      } catch (err) {
        last = err;
        if (err.codes?.includes(SUBDOMAIN_TAKEN)) continue;
      }
      try {
        return (await this.request('PUT', `${this.#account}/workers/subdomain`, { subdomain: name }))?.subdomain ?? name;
      } catch (err) {
        last = err;
      }
    }
    throw last;
  }
  async usage(scriptNames, since, until) {
    const { res, data } = await this.#send('POST', '/graphql', {
      query: USAGE_QUERY,
      variables: { account: this.accountId, since, until, scripts: scriptNames },
    });
    if (!res.ok || data?.errors?.length) {
      const detail = data?.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
      throw new UpstreamError(`Cloudflare analytics: ${detail}`, res.status);
    }
    const usage = {};
    for (const row of data?.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? []) {
      const entry = (usage[row.dimensions.scriptName] ??= { requests: 0, errors: 0, cpuMs: 0 });
      entry.requests += row.sum.requests ?? 0;
      entry.errors += row.sum.errors ?? 0;
      entry.cpuMs += (row.sum.cpuTimeUs ?? 0) / 1000;
    }
    return usage;
  }
}
