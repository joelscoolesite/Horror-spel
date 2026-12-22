import { randomInt, randomBytes } from 'node:crypto';
import { ApiError, loadProviders } from './provider.mjs';
import { findCode, htmlToText, preview } from './text.mjs';
import * as store from './store.mjs';

const MAX_FILE = 19 * 1024 * 1024; // Netlify can't send files over 20 MB back
const MAX_HTML = 3 * 1024 * 1024;
const MAX_FILE_TRIES = 8;

let cache;
const providers = () => (cache ??= loadProviders());

export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
class GoneError extends Error {}

const FIRST = 'amber,brisk,calm,clever,cosmic,crisp,dusty,early,faint,gentle,golden,hidden,icy,jolly,late,lucky,mellow,misty,noble,odd,plain,proud,quick,quiet,rapid,rusty,silent,silver,sly,snowy,solar,steady,sunny,swift,tidy,velvet,vivid,wild,windy,young'.split(',');
const SECOND = 'badger,beacon,birch,bison,brook,canyon,cedar,comet,coral,crane,ember,falcon,fern,finch,fjord,fox,glacier,harbor,hazel,heron,island,juniper,lantern,lark,lynx,maple,marsh,meadow,moth,otter,owl,panda,pebble,pine,raven,reef,river,sparrow,spruce,walnut'.split(',');
const pick = (items) => items[randomInt(items.length)];

async function listDomains() {
  const results = await Promise.allSettled(
    [...providers().values()].map(async (p) => (await p.domains()).map((domain) => ({ domain, provider: p.name, open: Boolean(p.open) }))),
  );
  const seen = new Set();
  const domains = results
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((d) => !seen.has(d.domain) && seen.add(d.domain));
  if (!domains.length) throw new UserError(502, "Can't reach the mail service right now. Try again in a minute.");
  return domains;
}

export async function createAddress({ name = '', domain = '', label = '' }) {
  name = String(name).trim().toLowerCase();
  if (name && !/^[a-z0-9](?:[a-z0-9._-]{1,38})[a-z0-9]$/.test(name)) {
    throw new UserError(400, 'Use 3 to 40 letters, numbers, dots or dashes for the name.');
  }
  const domains = await listDomains();
  if (domain && !domains.some((d) => d.domain === domain)) throw new UserError(400, 'That domain is no longer available. Pick another one.');

  // Without a chosen domain, a service that refuses is followed by the next one.
  const services = domain ? [domains.find((d) => d.domain === domain).provider] : [...new Set(domains.map((d) => d.provider))];
  for (const service of services) {
    const host = domain || pick(domains.filter((d) => d.provider === service)).domain;
    const email = await register(providers().get(service), name, host);
    if (!email) continue;
    const address = {
      id: randomBytes(9).toString('base64url'),
      ...email,
      provider: service,
      label: cleanLabel(label),
      createdAt: new Date().toISOString(),
      gone: false,
    };
    await store.changeAddresses((all) => void all.push(address));
    return publicAddress(address);
  }
  throw new UserError(502, "The mail service didn't accept a new address. Try again in a minute.");
}

async function register(provider, name, host) {
  const taken = new UserError(409, 'That name is already taken. Try another one.');
  // Without passwords, the same name on another domain would be the same inbox.
  if (name && provider.open) {
    const same = (a) => a.provider === provider.name && a.address.split('@')[0] === name;
    if ((await store.getAddresses()).some(same)) throw taken;
  }
  const password = randomBytes(18).toString('base64url');
  for (let attempt = 0; attempt < 4; attempt++) {
    const number = provider.open ? randomInt(100_000, 1_000_000) : randomInt(10, 1000);
    const address = `${name || pick(FIRST) + pick(SECOND) + number}@${host}`;
    try {
      await provider.register(address, password);
      return { address, password };
    } catch (error) {
      if (error.status === 422 && name) throw taken;
      if (error.status === 422) continue;
      console.error(`${provider.name} refused a new address:`, error.message);
      return null;
    }
  }
  return null;
}

export const cleanLabel = (label) => String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

const publicAddress = ({ id, address, label, createdAt, gone }) => ({ id, address, label, createdAt, gone });

const publicDomain = ({ domain, open }) => ({ domain, open });
export const domainChoices = async () => (await listDomains()).map(publicDomain);

const listEntries = (address, entries) =>
  Object.entries(entries)
    .filter(([, e]) => !e.deleted)
    .map(([id, e]) => ({ id, addressId: address, from: e.from, subject: e.subject, preview: e.preview, code: e.code, date: e.date, read: e.read, files: e.files }));

export async function fullState() {
  const addresses = await store.getAddresses();
  const indexes = await Promise.all(addresses.map((a) => store.getIndex(a.id)));
  return {
    addresses: addresses.map(publicAddress).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    messages: addresses.flatMap((a, i) => listEntries(a.id, indexes[i].entries)),
  };
}

// Runs an action with a login token, and logs in again when the token has expired.
async function withToken(address, action) {
  const provider = providers().get(address.provider);
  const saved = await store.getToken(address.id);
  if (saved) {
    try {
      return await action(provider, saved);
    } catch (error) {
      if (error.status !== 401) throw error;
    }
  }
  const { token } = await login(provider, address);
  await store.putToken(address.id, token);
  return action(provider, token);
}

async function login(provider, address) {
  try {
    return await provider.login(address.address, address.password);
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  // The service forgot this address. Claim the same one again if that is still possible.
  try {
    await provider.register(address.address, address.password);
  } catch (error) {
    if (error.status === 422 || error.status === 400) throw new GoneError(address.address);
    throw error;
  }
  return provider.login(address.address, address.password);
}

async function saveFiles(provider, token, address, id, message) {
  for (const [n, file] of message.attachments.entries()) {
    if (file.saved || file.tooBig || file.unavailable) continue;
    try {
      const data = await provider.download(token, file.url, MAX_FILE);
      if (!data) {
        file.tooBig = true;
        continue;
      }
      await store.putFile(address.id, id, n, data);
      file.size = data.byteLength;
      file.saved = true;
    } catch (error) {
      console.warn(`attachment ${n} of ${id} not saved yet:`, error.message);
    }
  }
  return message.attachments.filter((f) => !f.saved && !f.tooBig && !f.unavailable).length;
}

function toMessage(remote) {
  const html = remote.html.slice(0, MAX_HTML);
  return {
    ...remote,
    html,
    attachments: remote.attachments.map(({ refs, ...file }) => {
      const ref = refs.find((r) => html.includes(r));
      return { ...file, ...(ref && { ref }), size: 0, saved: false };
    }),
  };
}

function toEntry(message, missing) {
  const body = message.text.trim() ? message.text : htmlToText(message.html);
  return {
    from: message.from,
    subject: message.subject,
    preview: preview(body),
    code: findCode(message.subject, body),
    date: message.date,
    read: false,
    files: message.attachments.filter((a) => !a.ref).length,
    ...(missing && { missing, tries: 1 }),
  };
}

// Copies everything new for one address into our own storage.
export async function syncAddress(address, deadline) {
  const { entries } = await store.getIndex(address.id);
  await withToken(address, async (provider, token) => {
    // The service lists newest first. Go back until a page has nothing new.
    const unknown = new Map();
    for (let page = 1; page <= 50; page++) {
      const before = unknown.size;
      for (const id of await provider.messages(token, page)) {
        if (!entries[store.safeId(id)]) unknown.set(id, page);
      }
      if (unknown.size === before) break;
    }

    // Save oldest first: if time runs out, the rest is still newer than everything
    // we have, so the next sync finds it again.
    const fresh = {};
    try {
      for (const remoteId of [...unknown.keys()].reverse()) {
        if (Date.now() > deadline) break;
        const id = store.safeId(remoteId);
        let remote;
        try {
          remote = await provider.message(token, remoteId);
        } catch (error) {
          if (error.status === 404) continue;
          throw error;
        }
        const message = toMessage(remote);
        const missing = await saveFiles(provider, token, address, id, message);
        await store.putMessage(address.id, id, message);
        fresh[id] = toEntry(message, missing);
      }
    } finally {
      if (Object.keys(fresh).length) {
        await store.changeIndex(address.id, (all) => {
          for (const [id, entry] of Object.entries(fresh)) all[id] ??= entry;
        });
      }
    }

    // Attachments that failed earlier.
    for (const [id, entry] of Object.entries(entries)) {
      if (!entry.missing || entry.tries >= MAX_FILE_TRIES || Date.now() > deadline) continue;
      const message = await store.getMessage(address.id, id);
      if (!message) continue;
      const missing = await saveFiles(provider, token, address, id, message);
      await store.putMessage(address.id, id, message);
      await store.changeIndex(address.id, (all) => {
        if (!all[id] || all[id].deleted) return false;
        all[id].missing = missing;
        all[id].tries = entry.tries + 1;
      });
    }
  });
}

// Live check from the app. Returns only what changed since `etag`.
export async function check(id, etag) {
  const address = await store.getAddress(id);
  if (!address) throw new UserError(404, 'This address no longer exists.');
  let reachable = true;
  if (!address.gone) reachable = await trySync(address, Date.now() + 8000);
  const now = await store.getIndex(id);
  const gone = address.gone || reachable === 'gone';
  if (now.etag === etag) return { reachable: Boolean(reachable), gone, etag };
  return { reachable: Boolean(reachable), gone, etag: now.etag, messages: listEntries(id, now.entries) };
}

async function trySync(address, deadline) {
  try {
    await syncAddress(address, deadline);
    if (address.gone) await store.changeAddress(address.id, { gone: false });
    return true;
  } catch (error) {
    if (error instanceof GoneError) {
      await store.changeAddress(address.id, { gone: true });
      return 'gone';
    }
    console.warn(`sync of ${address.id} failed:`, error.message);
    return false;
  }
}

// Used by the scheduled job and by "All mail". Random order, so a timeout never skips the same address twice.
export async function syncAll(budget, { includeGone = false } = {}) {
  const deadline = Date.now() + budget;
  const queue = (await store.getAddresses())
    .filter((a) => includeGone || !a.gone)
    .map((a) => [Math.random(), a])
    .sort(([a], [b]) => a - b)
    .map(([, a]) => a);
  let done = 0;
  const work = async () => {
    while (queue.length && Date.now() < deadline) {
      if (await trySync(queue.shift(), deadline)) done++;
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  return done;
}

export async function openMessage(address, id) {
  const message = await store.getMessage(address, id);
  if (!message) throw new UserError(404, 'This mail no longer exists.');
  await store.changeIndex(address, (all) => {
    if (!all[id] || all[id].deleted || all[id].read) return false;
    all[id].read = true;
  });
  const { attachments, ...rest } = message;
  return {
    ...rest,
    attachments: attachments.map(({ url, ...file }) => file),
  };
}

export async function deleteAddress(id) {
  const address = await store.getAddress(id);
  if (!address) return;
  try {
    const provider = providers().get(address.provider);
    const { token, accountId } = await provider.login(address.address, address.password);
    await provider.deleteAccount(token, accountId);
  } catch (error) {
    if (!(error instanceof ApiError)) console.warn('remote delete failed:', error.message);
  }
  await store.removeAddress(id);
}
