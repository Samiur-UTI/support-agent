import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { type Decision, finishMessage, type HeldMessage } from '../src/webhook/finish.js';
import { Gate } from '../src/webhook/gate.js';
import { MessagesStore } from '../src/webhook/messages.store.js';
import { lockCustomer } from '../src/db/lock.js';
import { MessagePickup } from '../src/webhook/pickup.js';
import { type Decider, MAX_ATTEMPTS, MessageProcessor } from '../src/webhook/process.js';
import { testConfig } from './support/config.js';
import { addOrder, clean, refundSetup, RINA } from './support/refunds.js';

let s: Awaited<ReturnType<typeof refundSetup>>;
beforeAll(async () => { s = await refundSetup(); });
afterAll(() => s.close());
beforeEach(async () => { await clean(s.owner); await addOrder(s.owner); });

const rows = async (table: string) => (await s.owner.query(`select * from ${table}`)).rows;
const save = (eventId = 'e1') => new MessagesStore(s.db).save({
  eventId, brand: 'aurora', phone: RINA, seq: 1, sentAt: new Date('2026-12-21T04:00:00Z'), text: 'taka ferot chai' });
const held = (eventId = 'e1', leaseToken = '0'): HeldMessage => ({ brand: 'aurora', eventId, phone: RINA, leaseToken });
const finish = (message: HeldMessage, decision: Decision) => s.db.asCustomer('aurora', RINA, (tx) => finishMessage(tx, message, decision));
const expireLease = () => s.owner.query(`update messages set next_at = now() - interval '1 second'`);

const READING = { form: { language: 'banglish' }, model: 'test-model', promptVersion: 'v1', latencyMs: 12, costUsd: 0.0001 };
/** The real processor and pickup around a decider that the test controls. */
const pickupWith = (decide: Decider['decide'], read: Decider['read'] = async () => READING) =>
  new MessagePickup(s.db, new MessageProcessor(s.db, { read, decide }), new Gate(testConfig()));

const DECISION: Decision = {
  reply: 'We saved your request.', actions: [{ type: 'refund_request' }], policyVersion: 2,
  audit: { actorType: 'code', actor: 'rules', action: 'refund_requested', inputs: { why: 'damaged' } },
  refund: { orderId: 'ORD-1', state: 'awaiting_approval', needsPerson: true, photoNeeded: true, reason: 'damaged', language: 'banglish' },
  tasks: [{ kind: 'photo', orderId: 'ORD-1', note: 'Ask for a photo' }],
};

describe('finishing a message', () => {
  test('saves the answer, the refund, the task and the audit together', async () => {
    await save();
    expect(await finish(held(), DECISION)).toBe(true);
    expect(await rows('messages')).toMatchObject([{ state: 'done', reply: DECISION.reply, actions: DECISION.actions, policy_version: 2, decided_at: expect.any(Date) }]);
    // The amount is the order's own. The decision has no field for it.
    expect(await rows('refunds')).toMatchObject([{ amount_bdt: 1500, state: 'awaiting_approval', needs_person: true, photo_needed: true, language: 'banglish', source_event_id: 'e1', policy_version: 2 }]);
    expect(await rows('tasks')).toMatchObject([{ kind: 'photo', order_id: 'ORD-1', event_id: 'e1' }]);
    expect(await rows('audit')).toMatchObject([{ actor_type: 'code', event_id: 'e1', order_id: 'ORD-1', policy_version: 2, inputs: { why: 'damaged', refund_opened: true } }]);
  });

  test('twice, even at the same moment, makes one refund, one task and one audit row', async () => {
    await save();
    const results = await Promise.all([finish(held(), DECISION), finish(held(), { ...DECISION, reply: 'other' })]);
    expect(results.sort()).toEqual([false, true]);
    for (const t of ['refunds', 'tasks', 'audit']) expect(await rows(t), t).toHaveLength(1);
  });

  test('a second message about the same order is answered, but opens no second refund', async () => {
    await save('e1');
    await save('e2');
    await finish(held('e1'), DECISION);
    expect(await finish(held('e2'), DECISION)).toBe(true);
    expect(await rows('refunds')).toHaveLength(1);
    expect((await rows('audit')).map((a) => a.inputs.refund_opened)).toEqual([true, false]);
  });

  test('a holder with an old lease writes nothing', async () => {
    await save();
    await expireLease();
    await pickupWith(async () => DECISION).claim();
    expect(await finish(held('e1', '0'), DECISION)).toBe(false);
    expect(await rows('messages')).toMatchObject([{ state: 'received', reply: null }]);
    for (const t of ['refunds', 'tasks', 'audit']) expect(await rows(t), t).toEqual([]);
  });

  test('when one part is refused, nothing is saved and the message stays open', async () => {
    await save();
    await addOrder(s.owner, 'ORD-9', 6800);
    const refund = { ...DECISION.refund!, needsPerson: false, state: 'ready' as const };
    // Too large to go out alone, and an order this customer does not have.
    await expect(finish(held(), { ...DECISION, refund: { ...refund, orderId: 'ORD-9' } })).rejects.toMatchObject({ code: '42501' });
    await expect(finish(held(), { ...DECISION, refund: { ...refund, orderId: 'ORD-404' } })).rejects.toThrow('does not have');
    expect(await rows('messages')).toMatchObject([{ state: 'received' }]);
    for (const t of ['refunds', 'tasks', 'audit']) expect(await rows(t), t).toEqual([]);
  });
});

describe('pickup', () => {
  test('stays off without a decider: nothing is claimed', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule.with(testConfig(), null)] }).compile();
    expect(module.get(MessagePickup).start()).toBe(false);
    await module.close();
    await save();
    await expireLease();
    expect(await new MessagePickup(s.db, new MessageProcessor(s.db), new Gate(testConfig())).step()).toBe(false);
    expect(await rows('messages')).toMatchObject([{ attempts: 0, lease_token: '0' }]);
  });

  test('leaves a message alone while its first holder may still be busy', async () => {
    await save();
    expect(await pickupWith(async () => DECISION).step()).toBe(false);
  });

  test('a crash between claim and finish: the message is picked up again and answered once', async () => {
    await save();
    await expireLease();
    const read = vi.fn<Decider['read']>(async () => READING);
    const crashing = pickupWith(async () => { throw new Error('crashed'); }, read);
    await expect(crashing.step()).rejects.toThrow('crashed');
    const next = pickupWith(async () => DECISION, read);
    expect(await next.step()).toBe(false); // the lease of the dead holder still runs
    await expireLease();
    expect(await next.step()).toBe(true);
expect(read.mock.calls).toEqual([[{
      eventId: 'e1', brand: 'aurora', phone: RINA, seq: 1, sentAt: new Date('2026-12-21T04:00:00Z'), receivedAt: expect.any(Date), text: 'taka ferot chai',
    }]]); // once: the second try used the saved reading
    expect(await rows('messages')).toMatchObject([{ state: 'done', attempts: 2, lease_token: '2', form: READING.form, model: 'test-model', prompt_version: 'v1', latency_ms: 12 }]);
    expect(await rows('refunds')).toHaveLength(1);
    expect(await next.step()).toBe(false);
  });

  test('the loop answers what is due, survives an error, and stops', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await save('e1');
    await save('e2');
    await expireLease();
    const read = vi.fn<Decider['read']>(async () => READING).mockRejectedValueOnce(new Error('model away'));
    const pickup = pickupWith(async () => ({ ...DECISION, refund: undefined }), read);
    Object.assign(pickup.timings, { leaseMs: 50, idleMs: 10 });
    expect(pickup.start()).toBe(true);
    await vi.waitFor(async () => expect((await rows('messages')).map((m) => m.state)).toEqual(['done', 'done']));
    await pickup.beforeApplicationShutdown();
    expect(log.mock.calls.join()).toContain('model away');
    log.mockRestore();
  });

  test('after five tries a person gets the message, and the customer is told', async () => {
    await save();
    const failing = pickupWith(async () => DECISION, async () => { throw new Error('broken'); });
    for (let i = 1; i <= MAX_ATTEMPTS; i += 1) {
      await expireLease();
      await expect(failing.step()).rejects.toThrow('broken');
    }
    await expireLease();
    expect(await failing.step()).toBe(true);
    const [message] = await rows('messages');
    expect(message).toMatchObject({ state: 'done', reply: expect.stringContaining('colleague') });
    expect(await rows('tasks')).toMatchObject([{ kind: 'unanswered', event_id: 'e1', state: 'open' }]);
    expect(await rows('outbox')).toMatchObject([{ kind: 'late_answer', event_id: 'e1', body: message.reply }]);
    expect(await rows('refunds')).toEqual([]);
  });
});

describe('changing an order', () => {
  const act = (change: Partial<Decision>): Decision => ({ ...DECISION, refund: undefined, tasks: undefined, ...change });
  const cancel = { orderId: 'ORD-1', seenStatus: 'placed' };

  test('the cancel, its refund, the reply and the audit are saved together', async () => {
    await save();
    expect(await finish(held(), act({ cancel, refund: { ...DECISION.refund!, state: 'ready', needsPerson: false } }))).toBe(true);
    expect(await rows('orders')).toMatchObject([{ status: 'cancelled' }]);
    expect(await rows('refunds')).toMatchObject([{ state: 'ready', amount_bdt: 1500 }]);
    expect(await rows('audit')).toMatchObject([{ order_id: 'ORD-1' }]);
  });

  test('a new address is saved, and its audit row names the order', async () => {
    await save();
    await finish(held(), act({ addressChange: { ...cancel, address: "House 7'; drop table orders; --" } }));
    expect(await rows('orders')).toMatchObject([{ status: 'placed', address: "House 7'; drop table orders; --" }]);
    expect(await rows('audit')).toMatchObject([{ order_id: 'ORD-1' }]);
  });

  test.each([
    ['shipped in the meantime', `update orders set status = 'shipped'`],
    ['has a known problem', `update orders set problems = '{possible_double}'`],
    ['belongs to someone else', `update orders set phone = '+8801799999999'`],
  ])('an order that %s is not changed, and nothing is saved', async (_, sql) => {
    await save();
    await s.owner.query(sql);
    const before = await rows('orders');
    await expect(finish(held(), act({ cancel }))).rejects.toThrow('may not be changed');
    await expect(finish(held(), act({ addressChange: { ...cancel, address: 'x' } }))).rejects.toThrow('may not be changed');
    expect(await rows('orders')).toEqual(before);
    expect(await rows('messages')).toMatchObject([{ state: 'received', reply: null }]);
    expect(await rows('audit')).toEqual([]);
  });

  test('a refund that was sent in the meantime cannot be paused: decide again, with the new facts', async () => {
    await save();
    await finish(held(), { ...DECISION, refund: { ...DECISION.refund!, state: 'ready', needsPerson: false } });
    await save('e2');
    await expireLease();
    const seen: string[] = [];
    const pickup = pickupWith(async (tx) => {
      const { state } = (await tx.query('select state from refunds')).rows[0];
      seen.push(state);
      // The worker does not take the customer lock, so it can send the refund right after we looked.
      if (seen.length === 1) await s.owner.query(`update refunds set state = 'sending'`);
      return state === 'ready' ? act({ pauseRefund: { orderId: 'ORD-1' }, reply: 'Stopped' }) : act({ reply: 'Too late' });
    });
    await pickup.step();
    expect(seen).toEqual(['ready', 'sending']);
    expect(await rows('refunds')).toMatchObject([{ state: 'sending' }]);
    expect((await rows('messages')).find((m) => m.event_id === 'e2')).toMatchObject({ reply: 'Too late' });
  });
});

test('one customer at a time: the second message sees what the first one saved', async () => {
  await save('e1');
  await save('e2');
  await expireLease();
  const seen: number[] = [];
  // Both messages would see "no refund yet" without the lock.
  const pickup = pickupWith(async (tx, m) => {
    seen.push((await tx.query('select 1 from refunds')).rowCount!);
    await new Promise((r) => setTimeout(r, 100));
    return { ...DECISION, reply: m.eventId };
  });
  await Promise.all([pickup.step(), pickup.step()]);
  expect(seen).toEqual([0, 1]);

  // Another customer does not have to wait.
  await s.db.asCustomer('aurora', RINA, async (tx) => {
    await lockCustomer(tx, 'aurora', RINA);
    await s.db.asCustomer('aurora', '+8801799999999', (other) => lockCustomer(other, 'aurora', '+8801799999999'));
    await s.db.asCustomer('bytekart', RINA, (other) => lockCustomer(other, 'bytekart', RINA));
  });
});
