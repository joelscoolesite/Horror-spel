// Runs the whole app on this computer with a fake mail service: npm run dev
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { startFakeService, startStorage } from './fake-service.mjs';

const port = Number(process.env.PORT ?? 8890);
await startStorage(await mkdtemp(join(tmpdir(), 'tempmail-dev-')));
const service = await startFakeService();
if (process.env.REAL !== '1') process.env.TEMPMAIL_PROVIDERS = `fake=${service.url}`;
process.env.APP_PASSWORD ??= 'testpassword';
const { default: handler } = await import('../netlify/functions/api.mjs');

const root = new URL('../public/', import.meta.url).pathname;
const policy = (await readFile(new URL('../../netlify.toml', import.meta.url), 'utf8')).match(/Content-Security-Policy = "(.*)"/)[1];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  if (url.pathname === '/dev/deliver') {
    // Drop a fake mail in an inbox: POST {address, subject, text, html}
    const { address, ...mail } = JSON.parse(body);
    for (const a of mail.attachments ?? []) a.data = Buffer.from(a.data, 'base64');
    res.end(service.deliver(address, mail));
  } else if (url.pathname.startsWith('/api/')) {
    const answer = await handler(
      new Request(url, { method: req.method, headers: req.headers, body: body.length ? body : undefined }),
      { ip: req.socket.remoteAddress },
    );
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  } else {
    const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = await readFile(join(root, path)).catch(() => null);
    res.writeHead(file ? 200 : 404, { 'content-type': types[extname(path)] ?? 'text/plain', 'content-security-policy': policy });
    res.end(file ?? 'Not found');
  }
}).listen(port, () => console.log(`http://localhost:${port}  password: ${process.env.APP_PASSWORD}`));
