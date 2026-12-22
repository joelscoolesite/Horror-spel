import { syncAll } from '../../lib/mail.mjs';

// Guerrilla Mail throws mail away after an hour. This copies it into our own storage well before that.
export const config = { schedule: '*/20 * * * *' };

export default async function sync() {
  const done = await syncAll(22_000, { includeGone: true });
  console.log(`synced ${done} addresses`);
}
