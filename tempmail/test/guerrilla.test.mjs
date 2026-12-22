import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, check, guerrilla, ok, service, sync } from './setup.mjs';

test('used when the first service has no domains', async () => {
  const domains = service.domains;
  service.domains = [];
  const address = await ok('POST', 'addresses', {});
  service.domains = domains;
  const name = address.address.split('@')[0];
  assert.match(name, /^[a-z]+\d{6}$/);
  assert.deepEqual((await check(address)).messages ?? [], [], 'the welcome mail is left out');

  guerrilla.deliver(name, { mail_from: 'Tom &amp; Co <a@b.test>', mail_subject: 'It&#039;s your code', mail_body: '<pre>Code: 771203\r\n&laquo;hi&raquo; <a href="https://b.test">https://b.test</a></pre>' });
  guerrilla.deliver(name, { mail_from: 'news@b.test', mail_subject: 'Html', content_type: 'html', att: 1, mail_body: '<p>Hi</p><img src="/res.php?r=1&n=img&q=https%3A%2F%2Fb.test%2Fx.png">' });
  const { messages } = await check(address);
  const [text, html] = ['It\'s your code', 'Html'].map((s) => messages.find((m) => m.subject === s));
  assert.equal(text.code, '771203');
  assert.deepEqual(text.from, { name: 'Tom & Co', address: 'a@b.test' });
  assert.match((await ok('GET', `messages/${address.id}/${text.id}`)).text, /«hi» https:\/\/b\.test/);
  const mail = await ok('GET', `messages/${address.id}/${html.id}`);
  assert.equal(mail.html, '<p>Hi</p><img src="https://b.test/x.png">');
  assert.equal(mail.from.address, 'news@b.test');
  assert.equal(mail.attachments[0].unavailable, true);

  // An hour later the service has thrown everything away, session included.
  guerrilla.inboxes.clear();
  guerrilla.sessions.clear();
  await sync();
  assert.equal((await check(address)).messages.length, 2);
});

test('the same name on two domains would share one inbox, so it is refused', async () => {
  await ok('POST', 'addresses', { name: 'only-once', domain: 'grr.la' });
  assert.equal((await call('POST', 'addresses', { name: 'only-once', domain: 'spam4.me' })).status, 409);
});
