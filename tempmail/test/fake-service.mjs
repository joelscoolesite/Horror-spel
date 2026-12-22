// A stand-in for mail.tm, so tests never touch the real service.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const PAGE = 30;

export async function startFakeService({ domains = ['example-post.test', 'other-post.test'], wrapped = false } = {}) {
  const service = { accounts: new Map(), tokens: new Map(), domains, files: new Map(), failFiles: 0, calls: [], down: false };

  service.deliver = (address, mail = {}) => {
    const id = randomUUID().replaceAll('-', '').slice(0, 24);
    const attachments = (mail.attachments ?? []).map((a, i) => {
      const url = `/messages/${id}/attachment/ATTACH${i}`;
      service.files.set(url, a.data);
      return { id: `ATTACH${i}`, filename: a.filename, contentType: a.contentType, disposition: a.disposition ?? 'attachment', contentId: a.contentId, downloadUrl: url };
    });
    service.accounts.get(address).messages.unshift({
      id,
      from: mail.from ?? { name: 'Sender', address: 'sender@site.test' },
      to: [{ name: '', address }],
      subject: mail.subject ?? 'Hello',
      text: mail.text ?? 'Body',
      html: mail.html ? [mail.html] : [],
      attachments,
      createdAt: mail.date ?? new Date().toISOString(),
      isDeleted: false,
    });
    return id;
  };
  service.expireTokens = () => service.tokens.clear();
  service.forget = (address) => service.accounts.delete(address);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    service.calls.push(`${req.method} ${url.pathname}`);
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const sendList = (items) => send(200, wrapped ? { 'hydra:member': items } : items);
    if (service.down) return send(503, { message: 'down' });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};

    if (url.pathname === '/domains') return sendList(service.domains.map((domain) => ({ id: domain, domain, isActive: true, isPrivate: false })));
    if (req.method === 'POST' && url.pathname === '/accounts') {
      if (service.accounts.has(body.address) || !service.domains.includes(body.address.split('@')[1])) return send(422, { detail: 'invalid' });
      service.accounts.set(body.address, { id: randomUUID(), password: body.password, messages: [] });
      return send(201, { id: service.accounts.get(body.address).id, address: body.address });
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const account = service.accounts.get(body.address);
      if (account?.password !== body.password) return send(401, { message: 'Invalid credentials.' });
      const token = randomUUID();
      service.tokens.set(token, body.address);
      return send(200, { id: account.id, token });
    }

    const address = service.tokens.get((req.headers.authorization ?? '').replace('Bearer ', ''));
    const account = service.accounts.get(address);
    if (!account) return send(401, { message: 'Expired token' });
    if (service.files.has(url.pathname)) {
      if (service.failFiles > 0) {
        service.failFiles--;
        return send(500, {});
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(service.files.get(url.pathname));
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/accounts/')) {
      service.accounts.delete(address);
      return send(204);
    }
    if (url.pathname === '/messages') {
      const page = Number(url.searchParams.get('page') ?? 1);
      return sendList(account.messages.slice((page - 1) * PAGE, page * PAGE).map(({ id, subject, isDeleted }) => ({ id, subject, isDeleted })));
    }
    const message = account.messages.find((m) => url.pathname === `/messages/${m.id}`);
    return message ? send(200, message) : send(404, {});
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  service.url = `http://127.0.0.1:${server.address().port}`;
  service.close = () => server.close();
  return service;
}

// A stand-in for Guerrilla Mail, built from answers of the real service.
export async function startFakeGuerrilla() {
  const service = { inboxes: new Map(), sessions: new Map() };
  service.deliver = (name, mail) => {
    if (!service.inboxes.has(name)) service.inboxes.set(name, []);
    const id = 900000 + Math.floor(Math.random() * 1e6);
    service.inboxes.get(name).unshift({ mail_id: String(id), mail_timestamp: String(Math.floor(Date.now() / 1000)), att: 0, content_type: 'text', ...mail });
  };
  const welcome = { mail_id: 1, mail_from: 'no-reply@guerrillamail.com', mail_timestamp: 0, mail_subject: 'Welcome to Guerrilla Mail', att: 0 };
  const server = createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const send = (body) => res.end(JSON.stringify(body));
    if (q.get('f') === 'set_email_user') {
      const sid = randomUUID();
      service.sessions.set(sid, q.get('email_user'));
      return send({ email_addr: `${q.get('email_user')}@guerrillamailblock.com`, sid_token: sid });
    }
    const name = service.sessions.get(q.get('sid_token'));
    if (!name) return send({ error: 'Please call get_email_address or set_email_user first' });
    const mails = [...(service.inboxes.get(name) ?? []), welcome];
    if (q.get('f') === 'get_email_list') {
      const offset = Number(q.get('offset'));
      return send({ list: mails.slice(offset, offset + 20).map(({ mail_id }) => ({ mail_id })), email: `${name}@guerrillamailblock.com` });
    }
    return send(mails.find((m) => String(m.mail_id) === q.get('email_id')) ?? false);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  service.url = `http://127.0.0.1:${server.address().port}`;
  service.close = () => server.close();
  return service;
}

// The real storage library against Netlify's own local storage server.
export async function startStorage(directory) {
  const { BlobsServer } = await import('@netlify/blobs/server');
  const blobs = new BlobsServer({ directory, token: 'test' });
  const { port } = await blobs.start();
  const url = `http://localhost:${port}`;
  process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(
    JSON.stringify({ edgeURL: url, uncachedEdgeURL: url, siteID: 'test-site', token: 'test' }),
  ).toString('base64');
  return blobs;
}
