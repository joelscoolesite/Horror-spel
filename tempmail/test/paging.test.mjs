import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ok, service, sync } from './setup.mjs';

test('more than one page, and a sync that runs out of time', async () => {
  const address = await ok('POST', 'addresses', {});
  for (let i = 0; i < 65; i++) service.deliver(address.address, { subject: `Mail ${i}` });
  const { syncAddress } = await import('../lib/mail.mjs');
  const { getAddress, getIndex } = await import('../lib/store.mjs');
  const full = await getAddress(address.id);
  await syncAddress(full, Date.now() + 3000);
  const some = Object.values((await getIndex(address.id)).entries);
  assert.ok(some.length > 0 && some.length < 65, `${some.length} saved`);
  assert.ok(some.some((e) => e.subject === 'Mail 0'), 'oldest first');
  await syncAddress(full, Date.now() + 60_000);
  assert.equal(Object.keys((await getIndex(address.id)).entries).length, 65);
});
