import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { cleanOrders, readCsv, readDate, type OrderRow } from '../src/orders/clean.js';
import { Db } from '../src/db/db.js';
import { importName, readOrdersFile } from '../src/orders/file.js';
import { importOrders } from '../src/orders/import.js';
import { renderReport } from '../src/orders/report.js';
import { testConfig, urlFor } from './support/config.js';
import { freshDatabase } from './support/database.js';

const HEADER = 'order_id,tenant,phone,item,qty,total_bdt,order_date,status,payment';
const ROW = 'ORD-1,aurora,+8801711000001,Cotton kurti,1,1450,2026-12-05,placed,COD';
/** Builds a file the way the client's is built, with CRLF line endings. */
const file = (...rows: string[]) => [HEADER, ...rows, ''].join('\r\n');
const one = (row: string) => {
  const { rows, report } = cleanOrders(file(row));
  return { ...rows[0]!, group: report.entries[0]!.group };
};
const ids = (rows: OrderRow[], problem: string) =>
  rows.filter((r) => (r.problems as string[]).includes(problem)).map((r) => `${r.brand} ${r.order_id}`);

describe("the client's file", async () => {
  const { rows, report } = cleanOrders(await readOrdersFile());

  test('every row lands in exactly one group', () => {
    expect(report.totals).toEqual({ clean: 20, fixed: 136, rejected: 1, undecided: 28 });
    expect(report.entries).toHaveLength(185);
    expect(rows).toHaveLength(184);
  });

  test('the one exact duplicate is rejected and the first copy is kept', () => {
    const rejected = report.entries.filter((e) => e.group === 'rejected');
    expect(rejected).toMatchObject([{ line: 182, sameKeyAsLine: 12, order: { brand: 'aurora', order_id: 'ORD-1010' } }]);
  });

  test('the problems are on the right orders', () => {
    expect(ids(rows, 'blank_status')).toHaveLength(26);
    expect(ids(rows, 'bad_date')).toEqual(['bytekart ORD-1010']);
    expect(ids(rows, 'negative_total')).toEqual(['aurora ORD-1005']);
    expect(ids(rows, 'changed_duplicate')).toEqual([]);
    expect(ids(rows, 'possible_double')).toEqual(['bytekart ORD-1014', 'bytekart ORD-1015', 'bytekart ORD-1050', 'bytekart ORD-1056']);
    expect(ids(rows, 'possible_reversal')).toEqual(['aurora ORD-1044']);
  });

  test('a possible double alone does not make a row undecided', () => {
    const groups = report.entries.filter((e) => e.order.brand === 'bytekart' && ['ORD-1050', 'ORD-1056'].includes(e.order.order_id));
    expect(groups.map((e) => e.group)).toEqual(['fixed', 'fixed']);
  });

  test('the same order ID stays apart per brand', () => {
    const same = rows.filter((r) => r.order_id === 'ORD-2001').map((r) => [r.brand, r.phone, r.total_bdt]);
    expect(same).toEqual([['aurora', '+8801711000001', 6800], ['bytekart', '+8801711000003', 24500]]);
  });

  test('the committed report is what the code writes', async () => {
    const committed = await readFile(new URL('../docs/orders-report.md', import.meta.url), 'utf8');
    expect(committed.replaceAll('\r\n', '\n')).toBe(renderReport(report));
    expect(committed).not.toMatch(/01[0-9]{3}-?[0-9]{6}/); // no whole phone number
  });
});

describe('one row', () => {
  test.each(['01711000001', '01711-000001', '8801711000001', '+8801711000001'])('phone %s', (phone) => {
    const row = one(ROW.replace('+8801711000001', phone));
    expect(row.phone).toBe('+8801711000001');
    expect(row.group).toBe(phone.startsWith('+') ? 'clean' : 'fixed');
    expect(row.raw.phone).toBe(phone);
  });

  test.each([
    ['2026-12-05', '2026-12-05'],
    ['07/12/2026', '2026-12-07'], // day first, not 12 July
    ['4 Dec 2026', '2026-12-04'],
    ['31/11/2026', null], ['2026-02-29', null], ['5 Foo 2026', null], ['12/31/2026', null], ['', null],
  ])('date %s', (raw, expected) => expect(readDate(raw)).toBe(expected));

  test('an impossible date is stored empty, with the original text kept', () => {
    expect(one(ROW.replace('2026-12-05', '31/11/2026')))
      .toMatchObject({ order_date: null, problems: ['bad_date'], group: 'undecided', raw: { order_date: '31/11/2026' } });
  });

  test('the hidden line ending never reaches the payment', () => {
    expect(one(ROW)).toMatchObject({ payment: 'COD', raw: { payment: 'COD' }, group: 'clean' });
  });

  test.each([
    ['phone', ROW.replace('+8801711000001', '12345')], ['tenant', ROW.replace('aurora', 'other')],
    ['status', ROW.replace('placed', 'lost')], ['payment', ROW.replace('COD', 'cash')],
    ['qty', ROW.replace(',1,1450', ',0,1450')], ['total_bdt', ROW.replace('1450', '14.5')],
  ])('a %s the table cannot hold stops the import, without printing the value', (column, row) => {
    expect(() => cleanOrders(file(row))).toThrow(new Error(`Line 2: cannot read ${column}`));
  });
});

describe('the file as a whole', () => {
  test('quoted fields', () => {
    expect(readCsv('a,"b, ""c""\n",\r\nd,e,f')).toEqual([
      { line: 1, fields: ['a', 'b, "c"\n', ''] },
      { line: 3, fields: ['d', 'e', 'f'] },
    ]);
    expect(() => readCsv('a,"b')).toThrow('never closed');
    expect(() => readCsv('a,"b"c')).toThrow('unexpected character');
  });

  test('a wrong header, a missing field or no orders stops the import', () => {
    expect(() => cleanOrders(file(ROW).replace('tenant,phone', 'phone,tenant'))).toThrow('Wrong header');
    expect(() => cleanOrders(file(ROW.replace(',COD', '')))).toThrow('Line 2: expected 9 fields, found 8');
    expect(() => cleanOrders(file())).toThrow('no orders');
    expect(() => cleanOrders('')).toThrow('Wrong header');
  });

  test('a repeat in another format is still an exact duplicate', () => {
    const { rows, report } = cleanOrders(file(ROW, ROW.replace('+880', '0').replace('2026-12-05', '5 Dec 2026')));
    expect(rows).toHaveLength(1);
    expect(report.totals).toEqual({ clean: 1, fixed: 0, rejected: 1, undecided: 0 });
  });

  test('a repeat with different content blocks the order and shows both lines', () => {
    const { rows, report } = cleanOrders(file(ROW, ROW.replace('1450', '9000')));
    expect(rows).toMatchObject([{ total_bdt: 1450, problems: ['changed_duplicate'] }]);
    expect(report.totals).toEqual({ clean: 0, fixed: 0, rejected: 0, undecided: 2 });
    expect(renderReport(report)).toContain('| 3 | Aurora ORD-1 |');
  });

  test('two unknown dates, or another customer, are not a possible double', () => {
    const second = ROW.replace('ORD-1', 'ORD-2');
    expect(ids(cleanOrders(file(ROW, second)).rows, 'possible_double')).toHaveLength(2);
    expect(ids(cleanOrders(file(ROW, second.replace('000001', '000002'))).rows, 'possible_double')).toEqual([]);
    const noDate = (row: string) => row.replace('2026-12-05', '31/11/2026');
    expect(ids(cleanOrders(file(noDate(ROW), noDate(second))).rows, 'possible_double')).toEqual([]);
  });
});

describe('import', () => {
  let owner: Client;
  let drop: () => Promise<void>;
  let url: string;
  let folder: string;
  beforeAll(async () => {
    const db = await freshDatabase();
    ({ owner, drop } = db);
    url = urlFor(db.name);
    folder = await mkdtemp(join(tmpdir(), 'orders-'));
  });
  afterAll(async () => { await drop(); await rm(folder, { recursive: true }); });
  beforeEach(async () => { await owner.query('truncate orders cascade'); });
  const count = async () => (await owner.query('select count(*)::int as n from orders')).rows[0].n;

  test('stores every order as cleaned', async () => {
    expect(await importOrders(url)).toMatchObject({ added: 184, alreadyThere: 0 });
    const { rows } = await owner.query(`select order_date::text, status, total_bdt, problems, raw->>'order_date' as sent
      from orders where brand = 'bytekart' and order_id in ('ORD-1010', 'ORD-1014') order by order_id`);
    expect(rows).toEqual([
      { order_date: null, status: 'delivered', total_bdt: 4800, problems: ['bad_date'], sent: '31/11/2026' },
      { order_date: '2026-12-05', status: null, total_bdt: 73500, problems: ['blank_status', 'possible_double'], sent: '2026-12-05' },
    ]);
  });

  test('a second import keeps a live cancel and a new address', async () => {
    await importOrders(url);
    await owner.query(`update orders set status = 'cancelled', address = 'Road 5' where brand = 'bytekart' and order_id = 'ORD-1051'`);
    expect(await importOrders(url)).toMatchObject({ added: 0, alreadyThere: 184 });
    const { rows } = await owner.query(`select status, address from orders where brand = 'bytekart' and order_id = 'ORD-1051'`);
    expect(rows).toEqual([{ status: 'cancelled', address: 'Road 5' }]);
  });

  test('two imports at once store each order once', async () => {
    const results = await Promise.all([importOrders(url), importOrders(url)]);
    expect(results.map((r) => r.added).sort()).toEqual([0, 184]);
    expect(await count()).toBe(184);
  });

  test('a missing or broken file fails with a clear message and stores nothing', async () => {
    const at = (name: string) => pathToFileURL(join(folder, name));
    await expect(importOrders(url, at('missing.csv'))).rejects.toThrow('Cannot read the orders file');
    await writeFile(at('broken.csv'), file(ROW, 'ORD-2,aurora'));
    await expect(importOrders(url, at('broken.csv'))).rejects.toThrow('Line 3: expected 9 fields, found 2');
    expect(await count()).toBe(0);
  });

  test('the app refuses to start until this file was imported', async () => {
    const fresh = await freshDatabase();
    const db = new Db(testConfig({}, fresh.name));
    const needed = [importName(await readOrdersFile())];
    try {
      await expect(db.waitForSchema(0, needed)).rejects.toThrow('missing orders.csv');
      await importOrders(urlFor(fresh.name));
      await db.waitForSchema(0, needed);
      expect(importName('another file')).not.toBe(needed[0]);
    } finally {
      await db.onApplicationShutdown();
      await fresh.drop();
    }
  });
});
