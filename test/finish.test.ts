import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { type Decision, finishMessage, type HeldMessage } from '../src/webhook/finish.js';
import { MessagesStore } from '../src/webhook/messages.store.js';
import { type Decider, MessagePickup } from '../src/webhook/pickup.js';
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

const DECISION: Decision = {
  reply: 'We saved your request.', actions: [{ type: 'refund_request' }], policyVersion: 2,
  audit: { actorType: 'code', actor: 'rules', action: 'refund_requested', inputs: { why: 'damaged' } },
  refund: { orderId: 'ORD-1', state: 'awaiting_approval', needsPerson: true, reason: 'damaged', language: 'banglish' },
  task: { kind: 'photo', orderId: 'ORD-1', note: 'Ask for a photo' },
};

describe('finishing a message', () => {
  test('saves the answer, the refund, the task and the audit together', async () => {
    await save();
    expect(await finish(held(), DECISION)).toBe(true);
    expect(await rows('messages')).toMatchObject([{ state: 'done', reply: DECISION.reply, actions: DECISION.actions, policy_version: 2, decided_at: expect.any(Date) }]);
    // The amount is the order's own. The decision has no field for it.
    expect(await rows('refunds')).toMatchObject([{ amount_bdt: 1500, state: 'awaiting_approval', needs_person: true, language: 'banglish', source_event_id: 'e1', policy_version: 2 }]);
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
    await new MessagePickup(s.db, async () => DECISION).claim();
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
    const module = await Test.createTestingModule({ imports: [AppModule.with(testConfig())] }).compile();
    expect(module.get(MessagePickup).start()).toBe(false);
    await module.close();
    await save();
    await expireLease();
    expect(await new MessagePickup(s.db).step()).toBe(false);
    expect(await rows('messages')).toMatchObject([{ attempts: 0, lease_token: '0' }]);
  });

  test('leaves a message alone while its first holder may still be busy', async () => {
    await save();
    expect(await new MessagePickup(s.db, async () => DECISION).step()).toBe(false);
  });

  test('a crash between claim and finish: the message is picked up again and answered once', async () => {
    await save();
    await expireLease();
    const crashing = new MessagePickup(s.db, async () => { throw new Error('crashed'); });
    await expect(crashing.step()).rejects.toThrow('crashed');
    const decide = vi.fn<Decider>(async () => DECISION);
    const next = new MessagePickup(s.db, decide);
    expect(await next.step()).toBe(false); // the lease of the dead holder still runs
    await expireLease();
    expect(await next.step()).toBe(true);
    expect(decide.mock.calls).toEqual([[{ eventId: 'e1', brand: 'aurora', phone: RINA, seq: 1, sentAt: new Date('2026-12-21T04:00:00Z'), text: 'taka ferot chai' }]]);
    expect(await rows('messages')).toMatchObject([{ state: 'done', attempts: 2, lease_token: '2' }]);
    expect(await rows('refunds')).toHaveLength(1);
    expect(await next.step()).toBe(false);
  });

  test('the loop answers what is due, survives an error, and stops', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await save('e1');
    await save('e2');
    await expireLease();
    const decide = vi.fn<Decider>(async () => ({ ...DECISION, refund: undefined })).mockRejectedValueOnce(new Error('model away'));
    const pickup = new MessagePickup(s.db, decide);
    Object.assign(pickup.timings, { leaseMs: 50, idleMs: 10 });
    expect(pickup.start()).toBe(true);
    await vi.waitFor(async () => expect((await rows('messages')).map((m) => m.state)).toEqual(['done', 'done']));
    await pickup.beforeApplicationShutdown();
    expect(log.mock.calls.join()).toContain('model away');
    log.mockRestore();
  });
});
