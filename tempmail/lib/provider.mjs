// Talks to the mail service. mail.tm and mail.gw share the same API.

const GAP = 200; // ms between requests, to stay under the rate limit

export class ApiError extends Error {
  constructor(status, message) {
    super(`HTTP ${status}: ${message}`);
    this.status = status;
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Lists come back as a plain array or wrapped in "hydra:member".
const list = (body) => (Array.isArray(body) ? body : body?.['hydra:member'] ?? body?.member ?? []);

export class Provider {
  #next = 0;

  constructor(name, base) {
    this.name = name;
    this.base = base.replace(/\/+$/, '');
  }

  async request(method, path, { token, body } = {}) {
    for (let attempt = 1; ; attempt++) {
      const at = Math.max(Date.now(), this.#next);
      this.#next = at + GAP;
      await sleep(at - Date.now());

      const headers = { accept: 'application/json' };
      if (body) headers['content-type'] = 'application/json';
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(this.base + path, {
        method,
        headers,
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return res;
      const message = (await res.text()).slice(0, 300);
      if (res.status !== 429 || attempt === 3) throw new ApiError(res.status, message);
      await sleep(attempt * 1000);
    }
  }

  async json(...args) {
    return (await this.request(...args)).json();
  }

  async domains() {
    return list(await this.json('GET', '/domains'))
      .filter((d) => d.domain && d.isActive !== false && !d.isPrivate)
      .map((d) => d.domain);
  }

  register(address, password) {
    return this.request('POST', '/accounts', { body: { address, password } });
  }

  async login(address, password) {
    const { token, id } = await this.json('POST', '/token', { body: { address, password } });
    if (!token) throw new Error('The mail service returned no token');
    return { token, accountId: id };
  }

  async messages(token, page) {
    return list(await this.json('GET', `/messages?page=${page}`, { token }));
  }

  message(token, id) {
    return this.json('GET', `/messages/${encodeURIComponent(id)}`, { token });
  }

  deleteMessage(token, id) {
    return this.request('DELETE', `/messages/${encodeURIComponent(id)}`, { token });
  }

  deleteAccount(token, id) {
    return this.request('DELETE', `/accounts/${encodeURIComponent(id)}`, { token });
  }

  // Only paths on the service itself are accepted, so the token never goes anywhere else.
  async download(token, url, limit) {
    const path = url.startsWith(this.base) ? url.slice(this.base.length) : url;
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Unexpected attachment address');
    const res = await this.request('GET', path, { token });
    if (Number(res.headers.get('content-length')) > limit) {
      await res.body?.cancel();
      return null;
    }
    const data = await res.arrayBuffer();
    return data.byteLength > limit ? null : data;
  }
}

// TEMPMAIL_PROVIDERS is only used by the tests: "name=url,name=url".
export function loadProviders(setting = process.env.TEMPMAIL_PROVIDERS) {
  const entries = setting
    ? setting.split(',').map((part) => part.split('='))
    : [['mail.tm', 'https://api.mail.tm'], ['mail.gw', 'https://api.mail.gw']];
  return new Map(entries.map(([name, base]) => [name, new Provider(name, base)]));
}
