import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCode, htmlToText, preview } from '../lib/text.mjs';

const cases = [
  ['Your verification code', 'Enter 482913 to continue', '482913'],
  ['Login', 'Use code 123 456 to sign in. © 2026 Company', '123456'],
  ['Je verificatiecode', 'Je code is: 0042', '0042'],
  ['739104 is your Instagram code', 'Hi there', '739104'],
  ['Steam Guard', 'Here is the code you need to login: 7KQ4M', '7KQ4M'],
  ['G-829104 is your Google verification code', '', '829104'],
  ['Order confirmed', 'Total €1234 for order #558211. Call +31612345678.', ''],
  ['Welcome', 'Thanks for joining us in 2026', ''],
  ['Confirm your email', 'Click https://site.test/verify/839201 to confirm', ''],
  ['Newsletter', 'We have 5000 new items', ''],
  ['Meeting code of conduct', 'On 2026-12-22 at 1400:30', ''],
];
for (const [subject, body, expected] of cases) {
  test(`code in "${subject}"`, () => assert.equal(findCode(subject, body), expected));
}

test('html becomes readable text', () => {
  assert.equal(htmlToText('<style>p{}</style><p>Tom &amp; J&#233;r&#xF4;me</p>').trim(), 'Tom & Jérôme');
  assert.equal(preview('  Hello\u200b\n\n https://x.test/a  there '), 'Hello there');
});
