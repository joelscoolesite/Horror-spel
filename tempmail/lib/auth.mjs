import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import * as store from './store.mjs';

const COOKIE = 'tempmail_session';
const DAYS = 180;
const MAX_ATTEMPTS = 8;
const LOCK_MS = 15 * 60 * 1000;

// Spaces around it are ignored: they slip in when pasting or typing on a phone.
const password = () => (process.env.APP_PASSWORD ?? '').trim();
export const passwordProblem = () =>
  !password() ? 'missing' : password().length < 8 ? 'short' : null;

const hash = (value) => createHash('sha256').update(value).digest();

// The signing key comes from the password, so changing the password logs every device out.
let key;
let keyFor;
function signingKey() {
  if (keyFor !== password()) {
    key = scryptSync(password(), 'tempmail-session', 32);
    keyFor = password();
  }
  return key;
}
const sign = (expires) => createHmac('sha256', signingKey()).update(String(expires)).digest('base64url');

const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

export function isLoggedIn(req) {
  if (passwordProblem()) return false;
  const value = (req.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const [expires, signature] = (value ?? '').split('.');
  if (!signature || !(Number(expires) > Date.now())) return false;
  return timingSafeEqual(hash(signature), hash(sign(expires)));
}

// Returns the cookie for a right password, or an error message.
export async function login(attempt, ip) {
  const who = hash(ip || 'unknown').toString('hex').slice(0, 24);
  const { until } = await store.getAttempts(who);
  if (until > Date.now()) {
    return { status: 429, error: `Too many wrong passwords. Try again in ${Math.ceil((until - Date.now()) / 60000)} minutes.` };
  }
  if (!timingSafeEqual(hash(String(attempt ?? '').trim()), hash(password()))) {
    await store.changeAttempts(who, (a) => {
      a.count++;
      if (a.count >= MAX_ATTEMPTS) Object.assign(a, { count: 0, until: Date.now() + LOCK_MS });
    });
    return { status: 401, error: "That password isn't right." };
  }
  await store.clearAttempts(who);
  const expires = Date.now() + DAYS * 86400_000;
  return { cookie: cookie(`${expires}.${sign(expires)}`, DAYS * 86400) };
}

export const logoutCookie = () => cookie('', 0);
