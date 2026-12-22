import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, check, ok, service } from './setup.mjs';

test('make an address, get a mail, read it, delete it', async () => {
  const address = await ok('POST', 'addresses', { label: '  Discord ' });
  assert.match(address.address, /^[a-z]+\d+@(example|other)-post\.test$/);
  assert.equal(address.label, 'Discord');
  assert.equal(address.password, undefined);

  service.deliver(address.address, { subject: 'Your code', text: 'Your verification code is 482913. It expires in 10 minutes.' });
  const first = await check(address);
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].code, '482913');
  assert.equal(first.messages[0].read, false);
  assert.equal((await check(address, first.etag)).messages, undefined, 'nothing is sent when nothing changed');

  const id = first.messages[0].id;
  assert.match((await ok('GET', `messages/${address.id}/${id}`)).text, /482913/);
  assert.equal((await check(address, first.etag)).messages[0].read, true);

  await ok('DELETE', `messages/${address.id}/${id}`);
  assert.deepEqual((await check(address)).messages, [], 'a deleted mail does not come back');
  assert.equal((await call('GET', `messages/${address.id}/${id}`)).status, 404);
});

test('attachments are saved, retried, and never opened as a page', async () => {
  const address = await ok('POST', 'addresses', {});
  const data = Buffer.from('<script>alert(1)</script>');
  service.failFiles = 1;
  service.deliver(address.address, {
    html: '<p>Hi</p><img src="cid:logo@x">',
    attachments: [
      { filename: 'ticket.html', contentType: 'text/html', data },
      { filename: 'logo.png', contentType: 'image/png', disposition: 'inline', contentId: '<logo@x>', data: Buffer.from('png') },
    ],
  });
  await check(address);
  const [entry] = (await check(address)).messages;
  assert.equal(entry.files, 1);
  const mail = await ok('GET', `messages/${address.id}/${entry.id}`);
  assert.deepEqual(mail.attachments.map((a) => [a.saved, a.ref, a.url]), [[true, undefined, undefined], [true, 'cid:logo@x', undefined]]);
  const res = await call('GET', `files/${address.id}/${entry.id}/0`);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  assert.equal(res.headers.get('content-disposition'), 'attachment');
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
});

test('own name, taken name, bad name, bad domain', async () => {
  const address = await ok('POST', 'addresses', { name: 'My.Name', domain: 'other-post.test' });
  assert.equal(address.address, 'my.name@other-post.test');
  assert.equal((await call('POST', 'addresses', { name: 'my.name', domain: 'other-post.test' })).status, 409);
  assert.equal((await call('POST', 'addresses', { name: 'a b@c' })).status, 400);
  assert.equal((await call('POST', 'addresses', { domain: 'evil.test' })).status, 400);
});

test('deleting an address removes it here and at the service', async () => {
  const address = await ok('POST', 'addresses', {});
  service.deliver(address.address);
  await check(address);
  await ok('DELETE', `addresses/${address.id}`);
  const state = await ok('GET', 'state');
  assert.ok(!state.addresses.some((a) => a.id === address.id));
  assert.ok(!state.messages.some((m) => m.addressId === address.id));
  assert.ok(!service.accounts.has(address.address));
  assert.equal((await call('POST', 'check', { address: address.id })).status, 404);
});
