import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { pauseRefund } from '../src/refunds/refund.pause.js';
import { refundConfirmedText } from '../src/refunds/refund.texts.js';
import { addRefund, clean, refundSetup, RINA } from './support/refunds.js';

let s: Awaited<ReturnType<typeof refundSetup>>;
beforeAll(async () => { s = await refundSetup(); });
afterAll(() => s.close());
beforeEach(async () => { await clean(s.owner); s.provider.reset(); });

const refund = async (id = 'ORD-1') => (await s.owner.query('select * from refunds where order_id = $1', [id])).rows[0];
const outbox = async () => (await s.owner.query('select * from outbox')).rows;
const audit = async () => (await s.owner.query('select actor_type, actor, action, inputs from audit order by id')).rows;
const set = (sql: string) => s.owner.query(`update refunds set ${sql}`);
const workUntilDone = async () => { for (let i = 0; i < 40; i += 1) if (!(await s.worker.step())) return; throw new Error('still working'); };
const pause = (phone = RINA) => s.db.asCustomer('aurora', phone, (tx) =>
  pauseRefund(tx, { brand: 'aurora', phone, orderId: 'ORD-1', eventId: 'e1' }));

describe('approve', () => {
  test('sends the refund, with the name of the person', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval', needsPerson: true });
    expect(await s.actions.approve('aurora', 'ORD-1', 'nadia')).toEqual({ ok: true });
    expect(await refund()).toMatchObject({ state: 'ready', approved_by: 'nadia', approved_at: expect.any(Date) });
    expect(await audit()).toEqual([{ actor_type: 'staff', actor: 'nadia', action: 'refund_approved', inputs: { amount_bdt: 6800 } }]);
    await workUntilDone();
    expect((await refund()).state).toBe('confirmed');
  });

  test('two people at once: one counts, the other hears who was first', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    const results = await Promise.all(['nadia', 'tariq'].map((who) => s.actions.approve('aurora', 'ORD-1', who)));
    const winner = (await refund()).approved_by;
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({
      ok: false, why: 'too_late', state: 'ready', first: { actor: winner, action: 'refund_approved', at: expect.any(Date) } });
    expect(await audit()).toHaveLength(1);
  });

  test('a finished task on the same order is not named as the first decision', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    await s.actions.approve('aurora', 'ORD-1', 'nadia');
    await s.owner.query(`insert into audit (brand, order_id, actor_type, actor, action) values ('aurora', 'ORD-1', 'staff', 'tariq', 'task_done')`);
    expect(await s.actions.approve('aurora', 'ORD-1', 'tariq')).toMatchObject({ ok: false, first: { actor: 'nadia', action: 'refund_approved' } });
  });

  test('only from awaiting_approval, only in the own brand, only by a real account', async () => {
    await addRefund(s.owner, { state: 'awaiting_approval' });
    expect(await s.actions.approve('bytekart', 'ORD-1', 'bina')).toEqual({ ok: false, why: 'not_found' });
    await expect(s.actions.approve('aurora', 'ORD-1', 'bina')).rejects.toMatchObject({ code: '23503' });
    await expect(s.actions.approve('aurora', 'ORD-1', 'nobody')).rejects.toMatchObject({ code: '23503' });
    for (const state of ['ready', 'sending', 'unknown', 'confirmed', 'needs_review']) {
      await set(`state = '${state}'`);
      expect(await s.actions.approve('aurora', 'ORD-1', 'nadia'), state).toEqual({ ok: false, why: 'too_late', state, first: null });
    }
    expect(await audit()).toEqual([]);
  });
});

describe('a photo that the policy asks for', () => {
  test.each(['awaiting_approval', 'needs_review'] as const)('from %s: no money before a person has checked it', async (state) => {
    await addRefund(s.owner, { amount: 6800, state });
    await set('photo_needed = true');
    const go = (checked?: boolean) => s.actions[state === 'needs_review' ? 'tryAgain' : 'approve']('aurora', 'ORD-1', 'nadia', checked);
    expect(await go()).toEqual({ ok: false, why: 'photo_not_checked' });
    expect(await refund()).toMatchObject({ state, approved_by: null });
    expect(await audit()).toEqual([]);
    expect(await go(true)).toEqual({ ok: true });
    expect(await audit()).toMatchObject([{ actor: 'nadia', inputs: { photo_checked: true } }]);
    expect(await go(true)).toMatchObject({ why: 'too_late' });
  });
  test('a rejection needs no photo', async () => {
    await addRefund(s.owner, { state: 'awaiting_approval' });
    await set('photo_needed = true');
    expect(await s.actions.reject('aurora', 'ORD-1', 'nadia', 'No photo came')).toEqual({ ok: true });
  });
});

describe("a customer's change of mind", () => {
  test('stops a refund that was not sent, and a waiting worker then pays nothing', async () => {
    await addRefund(s.owner);
    const held = (await s.worker.claim())!;
    expect(await pause()).toBe(true);
    await s.worker.handle(held);
    expect(await refund()).toMatchObject({ state: 'needs_review', note: 'the customer changed their mind' });
    expect(s.provider.requests).toEqual([]);
    expect(await audit()).toMatchObject([{ actor_type: 'code', action: 'refund_paused' }]);
  });

  test('is too late once it was sent, or when any attempt was unclear', async () => {
    await addRefund(s.owner);
    for (const now of [`state = 'sending'`, `state = 'unknown', uncertain = true`, `state = 'ready', uncertain = true`, `state = 'confirmed', uncertain = false`]) {
      await set(now);
      expect(await pause(), now).toBe(false);
    }
    expect(await audit()).toEqual([]);
  });

  test("cannot stop another customer's refund, or one that does not exist", async () => {
    expect(await pause()).toBe(false);
    await addRefund(s.owner);
    expect(await pause('+8801711000002')).toBe(false);
    expect((await refund()).state).toBe('ready');
  });

  test('against an approval at the same moment: whoever is first, the refund ends paused', async () => {
    for (let i = 0; i < 20; i += 1) {
      await clean(s.owner);
      await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
      const calls = [() => pause(), () => s.actions.approve('aurora', 'ORD-1', 'nadia')];
      if (i % 2) calls.reverse();
      await Promise.all(calls.map((c) => c()));
      expect((await refund()).state).toBe('needs_review');
    }
  });

  test('an approval that waited for the pause hears that the customer was first', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    let approval!: ReturnType<typeof s.actions.approve>;
    await s.db.asCustomer('aurora', RINA, async (tx) => {
      await pauseRefund(tx, { brand: 'aurora', phone: RINA, orderId: 'ORD-1', eventId: 'e1' });
      approval = s.actions.approve('aurora', 'ORD-1', 'nadia');
      await new Promise((r) => setTimeout(r, 100)); // the approval now waits for our row lock
    });
    expect(await approval).toMatchObject({ ok: false, why: 'too_late', state: 'needs_review', first: { actor: 'change-of-mind', action: 'refund_paused' } });
  });
});

describe('reject', () => {
  const reject = (reason = 'Tags are gone') => s.actions.reject('aurora', 'ORD-1', 'nadia', reason);

  test('from awaiting_approval, with a reason and a name', async () => {
    await addRefund(s.owner, { state: 'awaiting_approval' });
    expect(await reject(' ')).toEqual({ ok: false, why: 'text_missing' });
    expect(await reject()).toEqual({ ok: true });
    expect(await refund()).toMatchObject({ state: 'rejected', closed_by: 'nadia', reject_reason: 'Tags are gone' });
    expect(await audit()).toMatchObject([{ actor: 'nadia', action: 'refund_rejected', inputs: { reason: 'Tags are gone' } }]);
    expect(await outbox()).toMatchObject([{ kind: 'refund_rejected', body: expect.stringContaining('Reason: Tags are gone\n') }]); // the customer hears why, once
    expect(await s.actions.reject('aurora', 'ORD-1', 'tariq', 'again')).toMatchObject({ why: 'too_late', state: 'rejected', first: { actor: 'nadia' } });
  });

  test('from needs_review only when the provider says nothing was paid', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    s.provider.lookupsWork = false;
    expect(await reject()).toEqual({ ok: false, why: 'provider_not_reachable' });
    s.provider.lookupsWork = true;
    s.provider.paid.push({ tenant: 'aurora', order_id: 'ORD-1', amount_bdt: 1500, refund_id: 'x' });
    expect(await reject()).toEqual({ ok: false, why: 'provider_shows_a_payment' });
    expect((await refund()).state).toBe('needs_review');
    s.provider.reset();
    expect(await reject()).toEqual({ ok: true });
  });

  test('never when an attempt was unclear, even if the provider shows nothing', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    await set('uncertain = true');
    expect(await reject()).toEqual({ ok: false, why: 'may_already_be_paid' });
    expect((await refund()).state).toBe('needs_review');
  });

  test('loses when a colleague acts while we ask the provider, even if the refund is back in needs_review', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    s.provider.duringLookup = async () => {
      s.provider.duringLookup = async () => {};
      await s.actions.tryAgain('aurora', 'ORD-1', 'tariq');
      await set(`state = 'needs_review'`);
    };
    expect(await reject()).toMatchObject({ ok: false, why: 'too_late', state: 'needs_review', first: { actor: 'tariq', action: 'refund_retried' } });
    expect((await refund()).state).toBe('needs_review');
  });

  test('not from any other state, and not without a refund', async () => {
    expect(await reject()).toEqual({ ok: false, why: 'not_found' });
    await addRefund(s.owner);
    for (const state of ['ready', 'sending', 'unknown', 'confirmed']) {
      await set(`state = '${state}'`);
      expect(await reject(), state).toMatchObject({ ok: false, why: 'too_late', state });
    }
  });
});

describe('try again', () => {
  const tryAgain = (who = 'nadia') => s.actions.tryAgain('aurora', 'ORD-1', who);

  test('gives eight new attempts and records who decided, so a large refund can go out', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'needs_review', needsPerson: true });
    await set(`attempts = 8, next_at = now() + interval '1 day'`);
    expect(await tryAgain()).toEqual({ ok: true });
    expect(await refund()).toMatchObject({ state: 'ready', attempts: 0, lease_token: '1', approved_by: 'nadia', approved_at: expect.any(Date) });
    expect(await tryAgain('tariq')).toMatchObject({ why: 'too_late', first: { actor: 'nadia', action: 'refund_retried' } });
    await workUntilDone();
    expect((await refund()).state).toBe('confirmed');
  });

  test('keeps the first approver', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    await set(`approved_by = 'tariq', approved_at = '2026-12-01T00:00:00Z'`);
    await tryAgain();
    expect(await refund()).toMatchObject({ approved_by: 'tariq', approved_at: new Date('2026-12-01T00:00:00Z') });
    expect((await audit())[0]).toMatchObject({ actor: 'nadia', action: 'refund_retried' });
  });

  test('after an unclear attempt that did pay: found, not paid again', async () => {
    await addRefund(s.owner);
    s.provider.script = ['pay, answer lost'];
    await s.worker.step();
    await set(`state = 'needs_review'`);
    await tryAgain();
    await workUntilDone();
    expect((await refund()).state).toBe('confirmed');
    expect(s.provider.requests).toHaveLength(1);
  });

  test('after the provider forgot: it comes back to a person, unpaid', async () => {
    await addRefund(s.owner);
    s.provider.script = ['pay, answer lost'];
    await s.worker.step();
    s.provider.restart();
    await workUntilDone();
    await tryAgain();
    await workUntilDone();
    expect((await refund()).state).toBe('needs_review');
    expect(s.provider.requests).toHaveLength(1);
  });

  test('only from needs_review', async () => {
    await addRefund(s.owner);
    for (const state of ['awaiting_approval', 'ready', 'sending', 'unknown', 'confirmed']) {
      await set(`state = '${state}'`);
      expect(await tryAgain(), state).toMatchObject({ ok: false, why: 'too_late', state });
    }
  });
});

describe('settle by hand', () => {
  const settle = (note = 'Sent with bKash, reference 7K2') => s.actions.settleByHand('aurora', 'ORD-1', 'nadia', note);

  test('confirms with a name and a note, and tells the customer in the same words as the worker', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'needs_review', needsPerson: true, language: 'bangla' });
    await set(`note = 'the provider already shows a refund we did not expect'`);
    expect(await settle('')).toEqual({ ok: false, why: 'text_missing' });
    expect(await settle()).toEqual({ ok: true });
    expect(await refund()).toMatchObject({ state: 'confirmed', closed_by: 'nadia', approved_by: 'nadia',
      note: 'the provider already shows a refund we did not expect; Sent with bKash, reference 7K2' });
    expect(await outbox()).toMatchObject([{ kind: 'refund_confirmed', body: refundConfirmedText('bangla', 'ORD-1', 6800) }]);
    expect(await audit()).toMatchObject([{ action: 'refund_settled_by_hand', inputs: { note: 'Sent with bKash, reference 7K2' } }]);
    expect(await s.worker.step()).toBe(false); // the worker does not pay it as well
  });

  test('two people at once: the customer is told once', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    const results = await Promise.all(['nadia', 'tariq'].map((who) => s.actions.settleByHand('aurora', 'ORD-1', who, 'done')));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await outbox()).toHaveLength(1);
  });

  test('only from needs_review', async () => {
    await addRefund(s.owner);
    for (const state of ['awaiting_approval', 'ready', 'sending', 'unknown', 'confirmed']) {
      await set(`state = '${state}'`);
      expect(await settle(), state).toMatchObject({ ok: false, why: 'too_late', state });
    }
    expect(await outbox()).toEqual([]);
  });
});

test('the list shows what waits for a person and what is stuck, and warns when money may have moved', async () => {
  const add = async (id: string, state: string, sql = '') => {
    await addRefund(s.owner, { id, state });
    if (sql) await s.owner.query(`update refunds set ${sql} where order_id = $1`, [id]);
  };
  const old = `created_at = now() - interval '11 minutes'`;
  await add('A-waiting', 'awaiting_approval');
  await add('B-paused', 'needs_review');
  await add('C-refused', 'needs_review', 'attempts = 8');
  await add('D-unclear', 'needs_review', 'uncertain = true');
  await add('E-unexpected', 'needs_review', `note = 'the provider already shows more than one refund; the customer changed their mind'`);
  await add('F-stuck', 'unknown', `${old}, attempts = 1, updated_at = now()`); // retried a second ago, stuck all the same
  await add('G-new', 'ready');
  await add('H-just-approved', 'ready', `${old}, approved_by = 'nadia', approved_at = now()`);
  await add('I-finished', 'confirmed', old);
  await addRefund(s.owner, { id: 'Z-other-brand', brand: 'bytekart', state: 'needs_review' });

  const list = await s.actions.list('aurora');
  expect(Object.fromEntries(list.map((r) => [r.order_id, r.may_already_be_paid]))).toEqual({
    'A-waiting': false, 'B-paused': false, 'C-refused': true, 'D-unclear': true, 'E-unexpected': true, 'F-stuck': true });
  expect(list.find((r) => r.order_id === 'E-unexpected')!.note).toContain('more than one');
});

test('the confirmation text has the order and the amount in every language', () => {
  for (const language of ['bangla', 'banglish', 'english'] as const) {
    expect(refundConfirmedText(language, 'ORD-9', 6800)).toMatch(/ORD-9.*6,800|6,800.*ORD-9/);
  }
});
