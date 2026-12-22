import { createHash } from 'node:crypto';
import { getStore } from '@netlify/blobs';

// Everything lives in Netlify Blobs, which keeps it until it is deleted here:
//   addresses                      all addresses
//   index/<address>                what the inbox list shows, per address
//   messages/<address>/<message>   the full message
//   files/<address>/<message>/<n>  attachments
//   tokens/<address>               login token for the mail service
const blobs = () => getStore({ name: 'tempmail', consistency: 'strong' });

// Ids come from the mail service, so make sure they can't form a different key.
export const safeId = (id) =>
  /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : 'x' + createHash('sha256').update(String(id)).digest('hex').slice(0, 32);

// Changes a JSON value without losing changes made at the same time by the scheduled sync or another device.
async function change(key, empty, edit) {
  const store = blobs();
  for (let attempt = 0; attempt < 12; attempt++) {
    const current = await store.getWithMetadata(key, { type: 'json' });
    const value = current?.data ?? empty();
    if (edit(value) === false) return value;
    const { modified } = await store.setJSON(
      key,
      value,
      current ? { onlyIfMatch: current.etag } : { onlyIfNew: true },
    );
    if (modified) return value;
    await new Promise((done) => setTimeout(done, 30 + Math.random() * 120));
  }
  throw new Error(`Could not save ${key}: too many changes at once`);
}

export const getAddresses = async () => (await blobs().get('addresses', { type: 'json' })) ?? [];
export const getAddress = async (id) => (await getAddresses()).find((a) => a.id === id);
export const changeAddresses = (edit) => change('addresses', () => [], edit);
export const changeAddress = (id, fields) =>
  changeAddresses((all) => {
    const address = all.find((a) => a.id === id);
    if (!address || Object.keys(fields).every((k) => address[k] === fields[k])) return false;
    Object.assign(address, fields);
  });

export async function getIndex(address) {
  const found = await blobs().getWithMetadata(`index/${address}`, { type: 'json' });
  return { entries: found?.data ?? {}, etag: found?.etag ?? '' };
}
export const changeIndex = (address, edit) => change(`index/${address}`, () => ({}), edit);

export const getMessage = (address, id) => blobs().get(`messages/${address}/${id}`, { type: 'json' });
export const putMessage = (address, id, message) => blobs().setJSON(`messages/${address}/${id}`, message);

export const getFile = (address, id, n) => blobs().get(`files/${address}/${id}/${n}`, { type: 'stream' });
export const putFile = (address, id, n, data) => blobs().set(`files/${address}/${id}/${n}`, data);

export const getToken = (address) => blobs().get(`tokens/${address}`);
export const putToken = (address, token) => blobs().set(`tokens/${address}`, token);

async function removeAll(prefix) {
  const store = blobs();
  const { blobs: found } = await store.list({ prefix });
  for (let i = 0; i < found.length; i += 20) {
    await Promise.all(found.slice(i, i + 20).map((b) => store.delete(b.key)));
  }
}

export async function removeMessage(address, id) {
  // The entry stays as a marker, so the next sync doesn't bring the message back.
  await changeIndex(address, (entries) => {
    if (!entries[id]) return false;
    entries[id] = { deleted: true };
  });
  await blobs().delete(`messages/${address}/${id}`);
  await removeAll(`files/${address}/${id}/`);
}

export async function removeAddress(address) {
  await changeAddresses((all) => {
    const at = all.findIndex((a) => a.id === address);
    if (at < 0) return false;
    all.splice(at, 1);
  });
  await Promise.all([
    blobs().delete(`index/${address}`),
    blobs().delete(`tokens/${address}`),
    removeAll(`messages/${address}/`),
    removeAll(`files/${address}/`),
  ]);
}

// Failed logins, per visitor.
export const getAttempts = async (who) => (await blobs().get(`attempts/${who}`, { type: 'json' })) ?? { count: 0, until: 0 };
export const changeAttempts = (who, edit) => change(`attempts/${who}`, () => ({ count: 0, until: 0 }), edit);
export const clearAttempts = (who) => blobs().delete(`attempts/${who}`);
