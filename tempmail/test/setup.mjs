import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { startFakeGuerrilla, startFakeService, startStorage } from './fake-service.mjs';

export const PASSWORD = 'correct horse battery';

const folder = await mkdtemp(join(tmpdir(), 'tempmail-'));
const storage = await startStorage(folder);
export const service = await startFakeService();
export const guerrilla = await startFakeGuerrilla();
process.env.TEMPMAIL_PROVIDERS = `fake=${service.url},guerrilla=${guerrilla.url}`;
process.env.APP_PASSWORD = PASSWORD;
const { default: handler } = await import('../netlify/functions/api.mjs');
export const { default: sync } = await import('../netlify/functions/sync.mjs');

after(async () => {
  service.close();
  guerrilla.close();
  await storage.stop();
  await rm(folder, { recursive: true, force: true });
});

export let cookie = '';
export function call(method, path, body, { cookie: own = cookie, ip = '10.0.0.1' } = {}) {
  return handler(
    new Request(`https://site.test/api/${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie: own },
      body: body && JSON.stringify(body),
    }),
    { ip },
  );
}
export const ok = async (...args) => {
  const res = await call(...args);
  const data = await res.json();
  assert.ok(res.ok, `${args[0]} ${args[1]} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
};
export const check = (address, etag) => ok('POST', 'check', { address: address.id, etag });

cookie = (await call('POST', 'login', { password: PASSWORD })).headers.get('set-cookie').split(';')[0];
