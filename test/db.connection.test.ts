import type { Client } from 'pg';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Db } from '../src/db/db.js';
import { testConfig } from './support/config.js';
import { freshDatabase } from './support/database.js';

let owner: Client;
let drop: () => Promise<void>;
let db: Db;
beforeAll(async () => {
  const fresh = await freshDatabase();
  ({ owner, drop } = fresh);
  db = new Db(testConfig({}, fresh.name));
});
afterAll(async () => { await db.onApplicationShutdown(); await drop(); });

/** Without a listener on a connection in use, Node stops the whole app. Vitest reports that as an unhandled error. */
test('a connection that breaks while it is in use: this one call fails, and the next one works', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const cut = db.asCustomer('aurora', '+8801711000001', async (tx) => {
    const { pid } = (await tx.query('select pg_backend_pid() as pid')).rows[0];
    await owner.query('select pg_terminate_backend($1)', [pid]);
    await new Promise((r) => setTimeout(r, 200)); // the connection breaks between two queries
    await tx.query('select 1');
  });
  await expect(cut).rejects.toThrow();
  expect(await db.asCustomer('aurora', '+8801711000001', async (tx) => (await tx.query('select 1 as one')).rows)).toEqual([{ one: 1 }]);
  expect(log.mock.calls.join()).toContain('Busy app_customer connection lost');
  log.mockRestore();
});
