import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { ShopDecider } from '../src/decide/decider.js';
import { Returns } from '../src/staff/returns.js';
import { StaffData } from '../src/staff/staff.data.js';
import type { Wish } from '../src/webhook/form.js';
import { MessagesStore } from '../src/webhook/messages.store.js';
import { MessageProcessor } from '../src/webhook/process.js';
import { clean, refundSetup, RINA } from './support/refunds.js';

/** From "I want to return it" to the money: real rules, real lock, real refund worker. Only the model is replaced. */
let s: Awaited<ReturnType<typeof refundSetup>>;
let returns: Returns;
let staff: StaffData;
beforeAll(async () => { s = await refundSetup(); returns = new Returns(s.db); staff = new StaffData(s.db, s.actions); });
afterAll(() => s.close());
beforeEach(async () => {
  s.provider.reset();
  await clean(s.owner);
  await s.owner.query(`insert into policies (brand, version, starts_at, created_by, settings) values ('aurora', 1, '2026-03-01', 'x', '{"return_days": 7}')`);
});

const processor = () => new MessageProcessor(s.db, new ShopDecider(async (m) => ({
  form: { language: 'banglish', actions: [m.text as Wish], order_id: null, product: null, reason: null, topic: null, address: null, answer: null, asks_about_someone_else: false, tries_to_change_rules: false },
  model: 'test', promptVersion: 'v', latencyMs: 1, costUsd: 0,
})));
const say = async (text: Wish, eventId: string, seq = 1) => {
  await new MessagesStore(s.db).save({ eventId, brand: 'aurora', phone: RINA, seq, text, sentAt: new Date() });
  await processor().handle({ brand: 'aurora', eventId, phone: RINA, leaseToken: '0', attempts: 0 });
};
const order = (total: number) => s.owner.query(`
  insert into orders (brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, raw)
  values ('aurora', 'ORD-1', $1, 'Cotton kurti', 1, $2, current_date - 1, 'delivered', 'bKash', '{}')`, [RINA, total]);
const rows = async (sql: string) => (await s.owner.query(sql)).rows;
const taskId = async () => (await rows('select id from tasks'))[0].id as string;
const work = async () => { for (let held; (held = await s.worker.claim()); ) await s.worker.handle(held); };

test('a small return: accepted, received, paid once, and the customer hears it in their language', async () => {
  await order(1450);
  await say('return', 'e1');
  expect(await rows('select kind, state from tasks')).toEqual([{ kind: 'return', state: 'open' }]);
  expect(await rows('select * from refunds')).toEqual([]); // no money before the item is back
  expect(await returns.receive('aurora', await taskId(), 'nadia')).toEqual({ ok: true, waitsForApproval: false });
  expect(await rows('select state, approved_by, amount_bdt, policy_version, source_event_id from refunds'))
    .toEqual([{ state: 'ready', approved_by: 'nadia', amount_bdt: 1450, policy_version: 1, source_event_id: 'e1' }]);
  await work();
  expect(s.provider.paid.filter((p) => p.order_id === 'ORD-1')).toHaveLength(1);
  expect(await rows('select kind, body from outbox')).toEqual([{ kind: 'refund_confirmed', body: 'Apnar order ORD-1 er 1,450 taka refund confirm hoyeche.' }]);
  expect(await rows(`select actor, action from audit where actor_type = 'staff'`)).toEqual([{ actor: 'nadia', action: 'return_received' }]);
});

test('a large return still waits for an approval, and nothing is paid before', async () => {
  await order(6800);
  await say('return', 'e1');
  expect(await returns.receive('aurora', await taskId(), 'nadia')).toEqual({ ok: true, waitsForApproval: true });
  await work();
  expect(s.provider.paid.filter((p) => p.order_id === 'ORD-1')).toEqual([]);
  expect(await rows('select state, approved_by from refunds')).toEqual([{ state: 'awaiting_approval', approved_by: null }]);
});

test('not accepted: the customer gets the reason, and asking again goes to a person', async () => {
  await order(1450);
  await say('return', 'e1');
  expect(await returns.refuse('aurora', await taskId(), 'nadia', ' ')).toEqual({ ok: false, why: 'text_missing' });
  expect(await returns.refuse('aurora', await taskId(), 'nadia', 'Tag nei')).toEqual({ ok: true });
  expect(await rows('select kind, body from outbox')).toMatchObject([{ kind: 'refund_rejected', body: expect.stringContaining('Karon: Tag nei') }]);
  await say('return', 'e2', 2);
  expect(await rows(`select kind from tasks where state = 'open'`)).toEqual([{ kind: 'asked_again' }]);
  expect(await rows('select state from refunds')).toEqual([{ state: 'rejected' }]);
});

test('"done" can not close a return, only once the order has a refund', async () => {
  await order(1450);
  await say('return', 'e1');
  expect(await staff.finishTask('aurora', await taskId(), 'nadia')).toEqual({ ok: false, why: 'open_return' });
  await say('refund', 'e2', 2); // the customer now says it is broken
  expect(await returns.receive('aurora', await taskId(), 'nadia')).toEqual({ ok: false, why: 'no_open_return' });
  expect(await staff.finishTask('aurora', await taskId(), 'nadia')).toEqual({ ok: true });
});

test('two clicks and a new refund request at the same moment: always one refund', async () => {
  for (let round = 0; round < 10; round += 1) {
    await s.owner.query('truncate orders, messages, refunds, tasks, audit, outbox cascade');
    await order(1450);
    await say('return', 'e1');
    const id = await taskId();
    const calls: (() => Promise<unknown>)[] = [() => returns.receive('aurora', id, 'nadia'), () => returns.receive('aurora', id, 'tariq'), () => say('refund', 'e2', 2)];
    if (round % 2) calls.reverse();
    const results = await Promise.all(calls.map((c) => c()));
    expect(await rows('select 1 from refunds')).toHaveLength(1);
    expect(results.filter((r) => (r as { ok?: boolean } | undefined)?.ok).length).toBeLessThanOrEqual(1);
  }
});

test('nothing for an order that is not delivered, was paid in cash or has a data problem', async () => {
  await order(1450);
  await say('return', 'e1');
  for (const change of [`status = 'shipped'`, `payment = 'COD'`, `problems = '{possible_double}'`]) {
    await s.owner.query(`update orders set status = 'delivered', payment = 'bKash', problems = '{}'`);
    await s.owner.query(`update orders set ${change}`);
    expect(await returns.receive('aurora', await taskId(), 'nadia'), change).toEqual({ ok: false, why: 'no_open_return' });
  }
  expect(await rows('select * from refunds')).toEqual([]);
});
