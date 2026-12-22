// Talks to the mail services. Both classes below offer the same methods.
import { decodeEntities, htmlToText } from './text.mjs';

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

class Service {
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

}

// mail.tm: every address has its own password, so only this app can read it.
class MailTm extends Service {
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
    return list(await this.json('GET', `/messages?page=${page}`, { token }))
      .filter((m) => m.id && !m.isDeleted)
      .map((m) => m.id);
  }

  async message(token, id) {
    const mail = await this.json('GET', `/messages/${encodeURIComponent(id)}`, { token });
    const joined = (value) => (Array.isArray(value) ? value.join('\n') : String(value ?? ''));
    return {
      from: { name: mail.from?.name ?? '', address: mail.from?.address ?? '' },
      to: (mail.to ?? []).map((t) => t.address),
      subject: mail.subject ?? '',
      text: joined(mail.text),
      html: joined(mail.html),
      date: mail.createdAt ?? new Date().toISOString(),
      attachments: (mail.attachments ?? []).map((a) => ({
        name: a.filename || 'attachment',
        type: a.contentType || 'application/octet-stream',
        url: a.downloadUrl ?? '',
        // How the mail itself points to this file, when it's a picture in the text.
        refs: [`attachment:${a.id}`, ...(a.contentId ? [`cid:${a.contentId.replace(/^<|>$/g, '')}`] : [])],
      })),
    };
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

// Guerrilla Mail: no passwords, and mail is thrown away after an hour. Anyone who knows
// a name can open its inbox, so random names get extra digits here.
const GUERRILLA_DOMAINS = ['sharklasers.com', 'guerrillamailblock.com', 'grr.la', 'pokemail.net', 'spam4.me', 'guerrillamail.com'];
const WELCOME = '1'; // the service puts its own welcome mail in every inbox

class Guerrilla extends Service {
  open = true;

  async ajax(f, params) {
    const answer = await this.json('GET', `/ajax.php?${new URLSearchParams({ f, ...params })}`);
    // An expired session answers with status 200 and an error text.
    if (answer?.error) throw new ApiError(401, answer.error);
    return answer;
  }

  async domains() {
    return GUERRILLA_DOMAINS;
  }

  async register(address, password) {
    await this.login(address, password);
  }

  async login(address) {
    const name = address.split('@')[0];
    const session = await this.ajax('set_email_user', { email_user: name, lang: 'en' });
    if (session.email_addr?.split('@')[0] !== name) throw new ApiError(422, 'name not accepted');
    return { token: `${session.sid_token} ${name}` };
  }

  async messages(token, page) {
    const [sid, name] = token.split(' ');
    const { list: mails, email } = await this.ajax('get_email_list', { offset: (page - 1) * 20, sid_token: sid });
    if (email?.split('@')[0] !== name) throw new ApiError(401, 'session belongs to another address');
    return (mails || []).map((m) => String(m.mail_id)).filter((id) => id !== WELCOME);
  }

  async message(token, id) {
    const mail = await this.ajax('fetch_email', { email_id: id, sid_token: token.split(' ')[0] });
    if (!mail?.mail_id) throw new ApiError(404, 'mail not found');
    const [, name, address] = decodeEntities(mail.mail_from ?? '').match(/^\s*"?(.*?)"?\s*<([^<>]+)>\s*$/) ?? [null, '', mail.mail_from ?? ''];
    const body = String(mail.mail_body ?? '');
    const isText = /^text(\/plain)?\b/i.test(mail.content_type ?? '') || /^\s*<pre>/i.test(body);
    const files = Array.isArray(mail.att_info) ? mail.att_info : [];
    return {
      from: { name, address },
      to: [],
      subject: decodeEntities(mail.mail_subject ?? ''),
      text: isText ? htmlToText(body) : '',
      html: isText ? '' : body.replace(PROXIED, (all, url) => decodeURIComponent(url)),
      date: new Date(Number(mail.mail_timestamp) * 1000 || Date.now()).toISOString(),
      attachments: Array.from({ length: Math.max(Number(mail.att) || 0, files.length) }, (_, n) => ({
        name: files[n]?.f || `Attachment ${n + 1}`,
        type: files[n]?.t || 'application/octet-stream',
        unavailable: true,
        refs: [],
      })),
    };
  }

  async deleteAccount() {} // Nothing to delete: it empties itself within an hour.
}

// Pictures come rewritten to go through the service: /res.php?...&q=<real address>
const PROXIED = /(?:https?:\/\/(?:www\.)?guerrillamail\.com)?\/res\.php\?[^"'\s>]*?\bq=(https?%3A%2F%2F[^"'&\s>]+)[^"'\s>]*/gi;

// TEMPMAIL_PROVIDERS is only used by the tests: "name=url,name=url".
// The first service that has domains is used for random addresses.
export function loadProviders(setting = process.env.TEMPMAIL_PROVIDERS) {
  const entries = setting
    ? setting.split(',').map((part) => part.split('='))
    : [['mail.tm', 'https://api.mail.tm'], ['guerrilla', 'https://api.guerrillamail.com']];
  return new Map(entries.map(([name, base]) => [name, new (name === 'guerrilla' ? Guerrilla : MailTm)(name, base)]));
}
