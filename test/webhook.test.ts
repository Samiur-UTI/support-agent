import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/db/db.js';
import { normalisePhone } from '../src/phone.js';
import { testConfig } from './support/config.js';
import { freshDatabase } from './support/database.js';

const E01 = {
  event_id: 'e01', tenant: 'aurora', from: '+8801711000001', seq: 1, sent_at: '2026-12-21T10:00:00+06:00',
  text: 'Amar saree ta te ekta chhera ache, taka ferot chai. ORD-2001',
};

let owner: Client;
let drop: () => Promise<void>;
let app: INestApplication;
let url: string;

beforeAll(async () => {
  const fresh = await freshDatabase();
  ({ owner, drop } = fresh);
  const module = await Test.createTestingModule({ imports: [AppModule.with(testConfig({}, fresh.name), null)] }).compile();
  app = module.createNestApplication();
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
afterAll(async () => { await app.close(); await drop(); });
beforeEach(() => owner.query('truncate messages'));

const send = async (body: unknown, key: string | null = 'key-a') => {
  const res = await fetch(`${url}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key === null ? {} : { 'x-brand-key': key }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};
const saved = async () => (await owner.query('select * from messages')).rows;

describe('the brand key', () => {
  test('missing or wrong: 401 that names the header, and nothing is saved', async () => {
    for (const key of [null, '', 'nope']) {
      const res = await send(E01, key);
      expect(res.status).toBe(401);
      expect(res.body.message).toContain('X-Brand-Key');
    }
    expect(await saved()).toEqual([]);
  });

  test("another brand's key: 403, and nothing is saved", async () => {
    expect((await send(E01, 'key-b')).status).toBe(403);
    expect((await send({ ...E01, tenant: 'nobody' })).status).toBe(403);
    expect(await saved()).toEqual([]);
  });

  test('the app refuses to start when a key is missing or shared by two brands', () => {
    const env = { PAYMENTS_URL: 'x', PROBE_KEY: 'x', DB_HOST: 'x', DB_NAME: 'x', DB_ROLE_SECRET: 'x', BRAND_KEY_AURORA: 'a', BRAND_KEY_BYTEKART: 'b' };
    expect(() => loadConfig(env)).toThrow('BRAND_KEY_GREENLEAF');
    expect(() => loadConfig({ ...env, BRAND_KEY_GREENLEAF: 'a' })).toThrow('same BRAND_KEY');
    expect(loadConfig({ ...env, BRAND_KEY_GREENLEAF: 'g' }).release).toBe('local');
    expect(loadConfig({ ...env, BRAND_KEY_GREENLEAF: 'g', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '' }).cloudflare).toBeNull();
    expect(() => loadConfig({ ...env, BRAND_KEY_GREENLEAF: 'g', CLOUDFLARE_API_TOKEN: 'half' })).toThrow('both');
    expect(loadConfig({ ...env, BRAND_KEY_GREENLEAF: 'g' }).brandKeys).toEqual({ aurora: 'a', bytekart: 'b', greenleaf: 'g' });
  });
});

test.each([
  ['event_id', [undefined, '', 'has space', 'x'.repeat(101), 7]],
  ['from', [undefined, '', '12345', '+15551234567', '+8801711000001 or 1=1', 1711000001]],
  ['seq', [undefined, '1', 1.5, -1, 2 ** 60]],
  ['sent_at', [undefined, 'yesterday', '2026-12-21', '2026-12-21T10:00:00', '2026-02-31T10:00:00+06:00', '2026-13-01T10:00:00Z']],
  ['text', [undefined, '', '   ', 'x'.repeat(2001), 'zero \0 character', ['a']]],
  ['tenant', [undefined, 5]],
])('a bad %s: 422 that names the field, and nothing is saved', async (field, values) => {
  for (const value of values) {
    const res = await send({ ...E01, [field]: value });
    expect(res.status, String(value)).toBe(422);
    expect(res.body.problems.join()).toContain(field);
  }
  expect((await send([E01])).status).toBe(422);
  expect(await saved()).toEqual([]);
});

test('every phone format in the client file becomes the same number', () => {
  for (const raw of ['+8801711000001', '8801711000001', '01711000001', '01711-000001']) expect(normalisePhone(raw)).toBe('+8801711000001');
});

test('a new message is saved first, and the holding reply promises nothing', async () => {
  const res = await send({ ...E01, from: '01711-000001' });
  expect(res.status).toBe(202);
  expect(res.body).toEqual({ event_id: 'e01', status: 'received', reply: expect.stringContaining('message'), actions: [], policy_version: null, policy_start_date: null });
  const [row] = await saved();
  expect(row).toMatchObject({ brand: 'aurora', phone: '+8801711000001', seq: '1', state: 'received', reply: null, text: E01.text });
  expect(row.next_at.getTime()).toBeGreaterThan(Date.now()); // still ours, so pickup leaves it alone
  expect((await send({ ...E01, event_id: 'e09', text: 'আমার মধুর অর্ডারটা কবে আসবে?' })).body.reply).toMatch(/^আপনার/);
});

describe('the same event again', () => {
  test('fifty copies at once save one row', async () => {
    const all = await Promise.all(Array.from({ length: 50 }, () => send(E01)));
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([202]));
    expect(await saved()).toHaveLength(1);
  });

  test('returns the stored answer once there is one', async () => {
    await send(E01);
    await owner.query(`update messages set state = 'done', reply = 'Final', actions = '[{"type":"x"}]', policy_version = 2`); // Aurora's notice of 15 November
    expect(await send(E01)).toEqual({
      status: 200, body: { event_id: 'e01', status: 'done', reply: 'Final', actions: [{ type: 'x' }], policy_version: 2, policy_start_date: '2026-11-15' },
    });
  });

  test('with other text, seq or phone: 409 that shows nothing from the first message', async () => {
    await send(E01);
    await owner.query(`update messages set state = 'done', reply = 'PRIVATE'`);
    const clashes = [await send({ ...E01, text: 'other' }), await send({ ...E01, seq: 2 }), await send({ ...E01, from: '+8801799999999' })];
    for (const res of clashes) {
      expect(res.status).toBe(409);
      expect(res.body).toEqual(clashes[0]!.body);
      expect(JSON.stringify(res.body)).not.toContain('PRIVATE');
    }
    expect(await saved()).toHaveLength(1);
  });

  test('at another brand is a different message', async () => {
    await send(E01);
    expect((await send({ ...E01, tenant: 'bytekart' }, 'key-b')).status).toBe(202);
    expect(await saved()).toHaveLength(2);
  });
});

test('two messages with the same phone and seq are both kept (e07 and e09)', async () => {
  await send(E01);
  expect((await send({ ...E01, event_id: 'e09' })).status).toBe(202);
  expect(await saved()).toHaveLength(2);
});

test('when the database fails: 503 that asks to send it again, never a reply that claims it was saved', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const broken = vi.spyOn(app.get(Db), 'asCustomer').mockRejectedValue(new Error('down'));
  const res = await send(E01);
  expect(res.status).toBe(503);
  expect(res.body.reply).toBeUndefined();
  expect(log.mock.calls.join()).not.toContain(E01.text);
  broken.mockRestore();
  log.mockRestore();
});
