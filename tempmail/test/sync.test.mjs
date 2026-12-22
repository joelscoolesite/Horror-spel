import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, ok, service, sync } from './setup.mjs';

test('mail stays when the service throws it away or loses the address', async () => {
  const address = await ok('POST', 'addresses', {});
  service.deliver(address.address, { subject: 'Keep me' });
  await sync();
  service.accounts.get(address.address).messages = [];
  await sync();
  service.forget(address.address);
  service.expireTokens();
  const result = await check(address);
  assert.equal(result.gone, false, 'the same address is claimed again');
  assert.equal(result.messages[0].subject, 'Keep me');

  service.deliver(address.address, { subject: 'Still works' });
  assert.equal((await check(address)).messages.length, 2);

  service.forget(address.address);
  service.expireTokens();
  const domains = service.domains;
  service.domains = ['brand-new.test'];
  const gone = await check(address);
  assert.equal(gone.gone, true);
  assert.equal(gone.messages.length, 2);
  service.domains = domains;
  await sync();
  assert.equal((await ok('GET', 'state')).addresses.find((a) => a.id === address.id).gone, false, 'the scheduled job tries again');
});

test('an outage changes nothing and is reported', async () => {
  const address = await ok('POST', 'addresses', {});
  service.deliver(address.address);
  await check(address);
  service.down = true;
  const result = await check(address);
  assert.equal(result.reachable, false);
  assert.equal(result.gone, false);
  assert.equal(result.messages.length, 1);
  assert.match((await ok('POST', 'addresses', {})).address, /\d{6}@(sharklasers|guerrillamailblock|grr|pokemail|spam4|guerrillamail)\./, 'the other service takes over');
  service.down = false;
});

test('two devices checking at once keep everything', async () => {
  const address = await ok('POST', 'addresses', {});
  for (let i = 0; i < 6; i++) service.deliver(address.address, { subject: `Both ${i}` });
  await Promise.all([check(address), check(address), sync()]);
  assert.equal((await check(address)).messages.length, 6);
  const made = await Promise.all([1, 2, 3, 4].map(() => ok('POST', 'addresses', {})));
  const all = (await ok('GET', 'state')).addresses.map((a) => a.id);
  assert.ok(made.every((a) => all.includes(a.id)));
});
