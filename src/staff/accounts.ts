import { Client } from 'pg';
import { BRANDS } from '../config.js';
import { hashPassword, passwordMatches } from './passwords.js';

export interface NewAccount { username: string; brand: string; password: string }

const SHORTEST_PASSWORD = 12;

/**
 * Reads STAFF_ACCOUNTS: "username:brand:password,username:brand:password".
 * A password may contain ":" but not ",". The errors give the position only, because the text holds passwords.
 */
export function readAccounts(value: string | undefined): NewAccount[] {
  if (!value?.trim()) return [];
  const accounts = value.split(',').map((entry, i) => {
    const wrong = (what: string) => new Error(`STAFF_ACCOUNTS: entry ${i + 1} ${what}`);
    // No "-" in a username: the audit already uses names like "change-of-mind" for our own code.
    const parts = /^([^:]*):([^:]*):(.*)$/s.exec(entry.trim());
    if (!parts) throw wrong('is not username:brand:password');
    const [username, brand, password] = parts.slice(1) as [string, string, string];
    if (!/^[a-z][a-z0-9_]{1,29}$/.test(username)) throw wrong('needs a username of 2 to 30 small letters, digits or _');
    if (!(BRANDS as readonly string[]).includes(brand)) throw wrong('has an unknown brand');
    if (password.length < SHORTEST_PASSWORD) throw wrong(`needs a password of ${SHORTEST_PASSWORD} characters or more`);
    return { username, brand, password };
  });
  if (new Set(accounts.map((a) => a.username)).size !== accounts.length) throw new Error('STAFF_ACCOUNTS: a username is there twice');
  return accounts;
}

/** Runs as the table owner, in the migration job. The app can never create an account or change a password. */
export async function saveAccounts(ownerUrl: string, accounts: NewAccount[]): Promise<{ added: number; changed: number; same: number }> {
  const count = { added: 0, changed: 0, same: 0 };
  const db = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 5_000 });
  try {
    await db.connect();
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(727276)'); // two jobs at once: the second waits
    for (const [i, { username, brand, password }] of accounts.entries()) {
      const old = (await db.query('select brand, password_hash from staff_accounts where username = $1', [username])).rows[0];
      if (old && old.brand !== brand) throw new Error(`entry ${i + 1} already belongs to another brand`);
      // This job runs in every release. An unchanged password must not log people out or lift a lock.
      if (old && (await passwordMatches(password, old.password_hash))) { count.same += 1; continue; }
      await db.query(
        `insert into staff_accounts (username, brand, password_hash) values ($1, $2, $3)
         on conflict (username) do update set password_hash = excluded.password_hash, failed_attempts = 0, locked_until = null`,
        [username, brand, await hashPassword(password)],
      );
      // A new password ends every open session, or a thief would stay logged in.
      await db.query('delete from staff_sessions where username = $1', [username]);
      count[old ? 'changed' : 'added'] += 1;
    }
    await db.query('commit');
    return count;
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw new Error(`STAFF_ACCOUNTS: ${(e as Error).message}`); // only the message: the details can hold a row
  } finally {
    await db.end().catch(() => {});
  }
}
