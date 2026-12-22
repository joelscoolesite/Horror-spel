import { syncAll } from '../../lib/mail.mjs';

// The mail service throws mail away after a while. This copies it into our own storage first.
export const config = { schedule: '@hourly' };

export default async function sync() {
  const done = await syncAll(22_000, { includeGone: true });
  console.log(`synced ${done} addresses`);
}
