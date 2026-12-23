import type { Client, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Db } from '../src/db/db.js';
import { migrate } from '../src/db/migrate.js';
import { ROLE_SECRET, testConfig, urlFor } from './support/config.js';
import { freshDatabase } from './support/database.js';

const RINA = '+8801711000001';
const KARIM = '+8801711000002';
const DENIED = { code: '42501' }; // PostgreSQL: insufficient privilege, or a row-level security refusal

let owner: Client;
let drop: () => Promise<void>;
let name: string;
let db: Db;

beforeAll(async () => {
  ({ name, owner, drop } = await freshDatabase());
  db = new Db(testConfig({}, name));
});
afterAll(async () => { await db.onApplicationShutdown(); await drop(); });

const order = (brand: string, id: string, phone: string, total = 1500) =>
  owner.query(`insert into orders (brand, order_id, phone, item, qty, total_bdt, status, payment, raw)
               values ($1, $2, $3, 'Thing', 1, $4, 'placed', 'bKash', '{}')`, [brand, id, phone, total]);
const saveMessage = (tx: PoolClient, brand: string, id: string, phone: string) =>
  tx.query(`insert into messages (brand, event_id, phone, seq, sent_at, text, content_hash, next_at)
            values ($1, $2, $3, 1, now(), 'secret text', 'h', now()) on conflict do nothing`, [brand, id, phone]);
const openRefund = (tx: PoolClient, id: string, amount: number, state: string, phone = RINA) =>
  tx.query(`insert into refunds (brand, order_id, phone, amount_bdt, state, reason) values ('aurora', $1, $2, $3, $4, 'test')`,
    [id, phone, amount, state]);

beforeEach(async () => {
  await owner.query('truncate orders, messages, refunds, tasks, audit, outbox, markers, open_questions, staff_sessions, staff_accounts cascade');
  await order('aurora', 'ORD-1', RINA);
  await order('aurora', 'ORD-2', KARIM);
  await order('bytekart', 'ORD-1', RINA);
  await order('aurora', 'ORD-9', RINA, 6800);
});

describe('customers', () => {
  const ids = (brand: string, phone: string) => db.asCustomer(brand, phone, async (tx) =>
    (await tx.query('select brand, order_id from orders order by 2')).rows.map((r) => `${r.brand}/${r.order_id}`));

  test('see only their own orders at that brand', async () => {
    expect(await ids('aurora', RINA)).toEqual(['aurora/ORD-1', 'aurora/ORD-9']);
    expect(await ids('bytekart', RINA)).toEqual(['bytekart/ORD-1']);
    expect(await ids('aurora', '+8801799999999')).toEqual([]);
    expect(await ids('greenleaf', RINA)).toEqual([]);
  });

  test("cannot change someone else's order", async () => {
    const n = await db.asCustomer('aurora', RINA, async (tx) =>
      (await tx.query(`update orders set status = 'cancelled' where order_id = 'ORD-2'`)).rowCount);
    expect(n).toBe(0);
  });

  test('cannot save a row under another phone', async () => {
    await expect(db.asCustomer('aurora', RINA, (tx) => saveMessage(tx, 'aurora', 'e1', KARIM))).rejects.toMatchObject(DENIED);
  });

  test('get no row and no error when the event ID belongs to another phone, so the code can answer 409', async () => {
    await db.asCustomer('aurora', RINA, (tx) => saveMessage(tx, 'aurora', 'e1', RINA));
    const seen = await db.asCustomer('aurora', KARIM, async (tx) => ({
      saved: (await saveMessage(tx, 'aurora', 'e1', KARIM)).rowCount,
      visible: (await tx.query(`select 1 from messages where event_id = 'e1'`)).rowCount,
    }));
    expect(seen).toEqual({ saved: 0, visible: 0 });
  });

  test('cannot read tasks, the audit, staff accounts or markers', async () => {
    for (const t of ['tasks', 'audit', 'outbox', 'staff_accounts', 'staff_sessions', 'markers']) {
      await expect(db.asCustomer('aurora', RINA, (tx) => tx.query(`select * from ${t}`)), t).rejects.toMatchObject(DENIED);
    }
  });

  test('open at most one handover, without being able to read tasks', async () => {
    for (let i = 0; i < 2; i += 1) {
      await db.asCustomer('aurora', RINA, (tx) =>
        tx.query(`insert into tasks (brand, phone, kind) values ('aurora', $1, 'handover') on conflict do nothing`, [RINA]));
    }
    expect((await owner.query('select 1 from tasks')).rowCount).toBe(1);
  });
});

test('nothing leaks when the brand and phone were never set, or were set by the previous user', async () => {
  await db.asCustomer('aurora', RINA, (tx) => tx.query('select 1'));
  const rows = await db.asCustomer('aurora', RINA, async (tx) => {
    await tx.query(`select set_config('app.brand', '', true), set_config('app.phone', '', true)`);
    return (await tx.query('select 1 from orders')).rowCount;
  });
  expect(rows).toBe(0);
  expect(() => db.asCustomer('aurora', '', async () => 1)).toThrow();
  // Same pool, same connection, no settings: the earlier ones ended with their transaction.
  const left = await (db as any).pools.app_customer.query(`select count(*)::int as n from orders`);
  expect(left.rows[0].n).toBe(0);
});

describe('staff', () => {
  test('see every customer of their brand and nothing of another brand', async () => {
    const seen = await db.asStaff('aurora', async (tx) => (await tx.query('select distinct brand from orders')).rows);
    expect(seen).toEqual([{ brand: 'aurora' }]);
    await expect(db.asStaff('aurora', (tx) => tx.query(`insert into tasks (brand, phone, kind) values ('bytekart', $1, 'x')`, [RINA])))
      .rejects.toMatchObject(DENIED);
  });

  test('cannot read accounts or rewrite the audit', async () => {
    await expect(db.asStaff('aurora', (tx) => tx.query('select * from staff_accounts'))).rejects.toMatchObject(DENIED);
    await expect(db.asStaff('aurora', (tx) => tx.query(`update audit set actor = 'x'`))).rejects.toMatchObject(DENIED);
    await expect(db.asStaff('aurora', (tx) => tx.query('delete from audit'))).rejects.toMatchObject(DENIED);
  });
});

describe('refunds', () => {
  test('one per order, forever', async () => {
    await db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-1', 1500, 'ready'));
    await expect(db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-1', 1500, 'ready'))).rejects.toMatchObject({ code: '23505' });
  });

  test("the database refuses an amount or phone that is not the order's own", async () => {
    await expect(db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-1', 1499, 'ready'))).rejects.toMatchObject({ code: '23503' });
    await expect(db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-2', 1500, 'ready'))).rejects.toMatchObject({ code: '23503' });
  });

  test('BDT 2,000 can start alone, 2,001 cannot', async () => {
    await order('aurora', 'ORD-2000', RINA, 2000);
    await order('aurora', 'ORD-2001', RINA, 2001);
    await db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-2000', 2000, 'ready'));
    await expect(db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-2001', 2001, 'ready'))).rejects.toMatchObject(DENIED);
  });

  test('nobody can send a large refund without an approver, not even the worker', async () => {
    await db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-9', 6800, 'awaiting_approval'));
    for (const state of ['ready', 'sending', 'confirmed']) {
      await expect(db.asWorker((tx) => tx.query('update refunds set state = $1', [state]))).rejects.toMatchObject({ code: '23514' });
    }
    await expect(db.asWorker((tx) => tx.query(`update refunds set approved_by = 'me'`))).rejects.toMatchObject(DENIED);
    await expect(db.asWorker((tx) => tx.query('update refunds set amount_bdt = 1'))).rejects.toMatchObject(DENIED);
  });

  test('a customer can stop a refund before it is sent, and never after', async () => {
    const pause = () => db.asCustomer('aurora', RINA, async (tx) =>
      (await tx.query(`update refunds set state = 'needs_review', lease_token = lease_token + 1 where order_id = 'ORD-1'`)).rowCount);
    await db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-1', 1500, 'ready'));
    await db.asWorker((tx) => tx.query(`update refunds set state = 'sending'`));
    expect(await pause()).toBe(0);
    await db.asWorker((tx) => tx.query(`update refunds set state = 'ready'`));
    expect(await pause()).toBe(1);
  });

  test('the worker sees refunds of every brand, but no orders and no messages', async () => {
    await db.asCustomer('aurora', RINA, (tx) => openRefund(tx, 'ORD-1', 1500, 'ready'));
    expect(await db.asWorker(async (tx) => (await tx.query('select * from refunds')).rowCount)).toBe(1);
    await expect(db.asWorker((tx) => tx.query('select * from orders'))).rejects.toMatchObject(DENIED);
    await expect(db.asWorker((tx) => tx.query('select * from messages'))).rejects.toMatchObject(DENIED);
  });
});

test('pickup finds unfinished messages of every customer after a crash, but cannot read or answer them', async () => {
  await db.asCustomer('aurora', RINA, (tx) => saveMessage(tx, 'aurora', 'e1', RINA));
  await db.asCustomer('bytekart', KARIM, (tx) => saveMessage(tx, 'bytekart', 'e2', KARIM));
  await db.asCustomer('bytekart', KARIM, (tx) => tx.query(`update messages set state = 'done', reply = 'ok'`));
  const claimed = await db.asPickup(async (tx) => (await tx.query(`
    update messages m set next_at = now() + interval '30 seconds', lease_token = m.lease_token + 1
      from (select brand, event_id from messages where state <> 'done' and next_at <= now() for update skip locked) due
     where m.brand = due.brand and m.event_id = due.event_id returning m.event_id, m.phone`)).rows);
  expect(claimed).toEqual([{ event_id: 'e1', phone: RINA }]);
  await expect(db.asPickup((tx) => tx.query('select text from messages'))).rejects.toMatchObject(DENIED);
  await expect(db.asPickup((tx) => tx.query(`update messages set reply = 'x'`))).rejects.toMatchObject(DENIED);
});

test('login reads accounts and nothing else', async () => {
  await db.asLogin((tx) => tx.query('select * from staff_accounts'));
  await expect(db.asLogin((tx) => tx.query('select * from orders'))).rejects.toMatchObject(DENIED);
});

describe('start checks', () => {
  test('every table forces row-level security', async () => {
    const { rows } = await owner.query(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where nspname = 'public' and relkind = 'r' and not (relrowsecurity and relforcerowsecurity)`);
    expect(rows).toEqual([]);
  });

  test('pass for the five roles, and fail when one owns a table', async () => {
    await db.waitForSchema(0);
    await db.assertSafeRoles();
    await owner.query('create table oops (id int); alter table oops owner to app_staff');
    await expect(db.assertSafeRoles()).rejects.toThrow('app_staff');
    await owner.query('drop table oops');
  });

  test('running the migrations again changes nothing', async () => {
    expect(await migrate(urlFor(name), ROLE_SECRET)).toEqual([]);
  });
});
