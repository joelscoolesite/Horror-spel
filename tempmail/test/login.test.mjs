import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PASSWORD, call, cookie } from './setup.mjs';

test('nothing works without logging in', async () => {
  for (const [method, path] of [['GET', 'state'], ['POST', 'check'], ['POST', 'check-all'], ['GET', 'domains'], ['POST', 'addresses'], ['DELETE', 'addresses/x'], ['GET', 'messages/a/b'], ['GET', 'files/a/b/0']]) {
    assert.equal((await call(method, path, method === 'POST' ? {} : undefined, { cookie: '' })).status, 401, path);
  }
  const [name, value] = cookie.split('=');
  const [expires, signature] = value.split('.');
  assert.equal((await call('GET', 'state', undefined, { cookie: `${name}=${Number(expires) + 1}.${signature}` })).status, 401);
  assert.equal((await call('GET', 'state', undefined, { cookie: `${name}=${expires}.` })).status, 401);
});

test('the site stays closed without a good password', async () => {
  for (const [value, problem] of [['', 'missing'], ['short', 'short']]) {
    process.env.APP_PASSWORD = value;
    const res = await call('POST', 'login', { password: value });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).problem, problem);
    assert.equal((await call('GET', 'state')).status, 503);
  }
  process.env.APP_PASSWORD = 'a different password';
  assert.equal((await call('GET', 'state')).status, 401, 'changing the password logs devices out');
  process.env.APP_PASSWORD = PASSWORD;
  assert.equal((await call('GET', 'state')).status, 200);
});

test('guessing the password gets locked, for that visitor only', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await call('POST', 'login', { password: `guess ${i}` }, { ip: '6.6.6.6' })).status, 401);
  assert.equal((await call('POST', 'login', { password: PASSWORD }, { ip: '6.6.6.6' })).status, 429);
  assert.equal((await call('POST', 'login', { password: PASSWORD }, { ip: '7.7.7.7' })).status, 200);
});

test('odd paths are refused', async () => {
  assert.equal((await call('GET', 'messages/..%2Fx/y')).status, 404);
  assert.equal((await call('GET', 'nope')).status, 404);
  assert.equal((await call('DELETE', 'addresses')).status, 404);
});

test('spaces around the password do not matter, on either side', async () => {
  assert.equal((await call('POST', 'login', { password: ` ${PASSWORD} ` }, { ip: '8.8.8.1' })).status, 200);
  process.env.APP_PASSWORD = `${PASSWORD}\n`;
  assert.equal((await call('POST', 'login', { password: PASSWORD }, { ip: '8.8.8.1' })).status, 200);
  process.env.APP_PASSWORD = ' short   ';
  assert.equal((await call('POST', 'login', { password: 'short' }, { ip: '8.8.8.1' })).status, 503);
  process.env.APP_PASSWORD = PASSWORD;
  assert.equal((await call('POST', 'login', { password: PASSWORD.toUpperCase() }, { ip: '8.8.8.1' })).status, 401);
});
