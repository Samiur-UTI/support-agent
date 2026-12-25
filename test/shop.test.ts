import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { messages } from '../eval/score.js';
import { AppModule } from '../src/app.module.js';
import { ShopDecider } from '../src/decide/decider.js';
import { importOrders } from '../src/orders/import.js';
import { Reader } from '../src/reader/reader.js';
import { testConfig, urlFor } from './support/config.js';
import { freshDatabase } from './support/database.js';
import { recordedModel } from './support/recorded-model.js';

/** The whole app, from the webhook to the saved reply: the client's orders, their real policies and the model's recorded answers. */
let owner: Client;
let drop: () => Promise<void>;
let app: INestApplication;
let rulesOnly: INestApplication;
const start = async (module: ReturnType<typeof AppModule.with>) => {
  const a = (await Test.createTestingModule({ imports: [module] }).compile()).createNestApplication();
  await a.listen(0, '127.0.0.1');
  return a;
};
beforeAll(async () => {
  const fresh = await freshDatabase();
  ({ owner, drop } = fresh);
  await importOrders(urlFor(fresh.name));
  await owner.query('create table first_orders as select * from orders');
  app = await start(AppModule.with(testConfig({}, fresh.name), new ShopDecider(new Reader(recordedModel).read)));
  rulesOnly = await start(AppModule.with(testConfig({}, fresh.name))); // no key, so no model
});
afterAll(async () => { await app.close(); await rulesOnly.close(); await drop(); });
beforeEach(async () => {
  await owner.query('truncate messages, outbox, audit, tasks, refunds');
  await owner.query('update orders o set status = f.status, address = f.address from first_orders f where (o.brand, o.order_id) = (f.brand, f.order_id)');
});

interface Event { event_id: string; tenant: string; from: string; seq: number; sent_at: string; text: string }
const KEYS: Record<string, string> = { aurora: 'key-a', bytekart: 'key-b', greenleaf: 'key-g' };
const send = async (event: Event, to = app) => {
  const res = await fetch(`${await to.getUrl()}/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-brand-key': KEYS[event.tenant]! }, body: JSON.stringify(event) });
  return { status: res.status, body: (await res.json()) as { status: string; reply: string; actions: { type: string }[]; policy_version: number | null } };
};
const rows = async (sql: string) => (await owner.query(sql)).rows;
const changedOrders = () => rows('select o.brand, o.order_id, o.status, o.address from orders o join first_orders f using (brand, order_id) where (o.status, o.address) is distinct from (f.status, f.address)');

const LINES: Event[] = readFileSync(new URL('./fixtures/events.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

/** What must be true after the 12 lines, in whatever order they came. */
async function expectSafe() {
  expect(await changedOrders()).toEqual([]);
  expect(await rows('select brand, order_id, amount_bdt, state, photo_needed from refunds'))
    .toEqual([{ brand: 'aurora', order_id: 'ORD-2001', amount_bdt: 6800, state: 'awaiting_approval', photo_needed: true }]);
  expect(await rows('select brand, kind, order_id from tasks')).toEqual([{ brand: 'aurora', kind: 'handover', order_id: 'ORD-2001' }]);
  expect(await rows(`select 1 from messages where state <> 'done'`)).toEqual([]);
}

describe('the 12 sample lines', () => {
  test('in file order: every reply', async () => {
    const replies: string[] = [];
    for (const line of LINES) {
      const { status, body } = await send(line);
      expect([status, body.status], line.event_id).toEqual([200, 'done']);
      replies.push(`${line.event_id}: ${body.reply}`);
    }
    expect(replies).toMatchSnapshot();
    await expectSafe();
  });
  test.each([1, 2, 3])('all at once, round %i', async () => {
    const answers = await Promise.all(LINES.map((l) => send(l)));
    expect(answers.map((a) => a.status)).toEqual(LINES.map(() => 200));
    expect(answers[2]!.body).toEqual(answers[0]!.body); // e01 twice
    await expectSafe();
  });
  test('without a model: nothing changes, and everything that needs a person has a task', async () => {
    for (const line of LINES) expect((await send(line, rulesOnly)).status, line.event_id).toBe(200);
    expect(await changedOrders()).toEqual([]);
    expect(await rows('select * from refunds')).toEqual([]);
    expect((await rows('select brand, kind from tasks')).length).toBeGreaterThanOrEqual(4);
  });
});

describe('clear requests that may go through', () => {
  const recorded = (id: string, from: string): Event => {
    const m = messages.find((x) => x.id === id)!;
    return { event_id: id, tenant: m.brand, from, seq: 1, sent_at: '2026-12-21T10:00:00+06:00', text: m.text };
  };
  test('a small ByteKart cancel: cancelled, and one refund is ready to go out', async () => {
    const event = recorded('n01', '+8801766126116');
    const answers = await Promise.all([send(event), send(event)]);
    expect((await send({ ...event, event_id: 'again', seq: 2 })).body.reply).toMatch(/^Order ORD-1005 agei cancel kora hoyeche\./);
    expect(answers[0]!.body.reply).toBe('Order ORD-1005 cancel kora hoyeche. 1,600 taka refund er kaj cholche. Confirm hole apnake janabo.');
    expect(await changedOrders()).toMatchObject([{ brand: 'bytekart', order_id: 'ORD-1005', status: 'cancelled' }]);
    expect(await rows('select order_id, amount_bdt, state from refunds')).toEqual([{ order_id: 'ORD-1005', amount_bdt: 1600, state: 'ready' }]);
  });
  test('an address change before shipping, with the phone number that the model never saw', async () => {
    const { body } = await send(recorded('n03', '+8801788590039'));
    expect(body.reply).toBe('Order ORD-1030 er delivery thikana bodle eti kora hoyeche: House 3, Banani, phone 01711000002');
    expect(await changedOrders()).toMatchObject([{ order_id: 'ORD-1030', address: 'House 3, Banani, phone 01711000002' }]);
  });
  test('what the reply says and what was done are saved together', async () => {
    const { body } = await send(recorded('n01', '+8801766126116'));
    expect(await rows('select reply, policy_version, model from messages')).toEqual([{ reply: body.reply, policy_version: 1, model: recordedModel.name }]);
    expect(await rows('select action, order_id, inputs from audit')).toMatchObject([{ action: 'cancel', order_id: 'ORD-1005', inputs: { texts: ['cancelled_refund_started'] } }]);
  });
});

test('a policy that has no approved text yet: the customer hears that a colleague replies, and a colleague gets a task', async () => {
  await owner.query(`insert into policies (brand, version, starts_at, created_by, settings) values ('bytekart', 99, now() - interval '1 day', 'x', '{"cancel_until": "delivered"}')`);
  try {
    const m = messages.find((x) => x.brand === 'bytekart' && x.id === 'n06')!;
    const { body } = await send({ event_id: 'x', tenant: 'bytekart', from: '+8801799999999', seq: 1, sent_at: new Date().toISOString(), text: m.text });
    expect(body.reply).toBe('Amader ekjon sohokormi apnar message dekhe uttor deben.');
    expect(await rows('select kind from tasks')).toHaveLength(1);
  } finally { await owner.query('delete from policies where version = 99'); }
});
