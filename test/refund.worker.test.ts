import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { PaymentsClient } from '../src/payments/payments.client.js';
import { RefundWorker } from '../src/refunds/refund.worker.js';
import { startRealMock } from './support/provider.js';
import { addRefund, clean, refundSetup } from './support/refunds.js';

let s: Awaited<ReturnType<typeof refundSetup>>;
beforeAll(async () => { s = await refundSetup(); });
afterAll(() => s.close());
beforeEach(async () => { await clean(s.owner); s.provider.reset(); });

const refund = async (id = 'ORD-1') => (await s.owner.query('select * from refunds where order_id = $1', [id])).rows[0];
const outbox = async () => (await s.owner.query('select * from outbox')).rows;
const auditActions = async () => (await s.owner.query('select action from audit order by id')).rows.map((r) => r.action);
/** Steps until nothing is due. The limit catches a refund that would go round forever. */
const workUntilDone = async () => {
  for (let i = 0; i < 40; i += 1) if (!(await s.worker.step())) return;
  throw new Error('still working after 40 steps');
};
const expireLease = () => s.owner.query(`update refunds set next_at = now() - interval '1 second'`);

test('a clear yes: paid once, and state, customer news and audit are saved together', async () => {
  await addRefund(s.owner, { language: 'banglish' });
  await workUntilDone();
  expect(await refund()).toMatchObject({ state: 'confirmed', provider_ref: s.provider.paidFor('ORD-1')[0]!.refund_id, attempts: 1 });
  expect(s.provider.requests).toEqual([{ key: 'refund:aurora:ORD-1', tenant: 'aurora', order_id: 'ORD-1', amount_bdt: 1500 }]);
  expect(await outbox()).toMatchObject([{ kind: 'refund_confirmed', order_id: 'ORD-1', body: 'Apnar order ORD-1 er 1,500 taka refund confirm hoyeche.' }]);
  expect((await s.owner.query('select * from audit')).rows).toMatchObject([
    { actor_type: 'worker', action: 'refund_confirmed', order_id: 'ORD-1', inputs: { amount_bdt: 1500, proven_by: 'answer' } }]);
});

test('"sending" is saved before the provider is called', async () => {
  await addRefund(s.owner);
  let during: { state: string; attempts: number } | undefined;
  s.provider.duringPayment = async () => { during = await refund(); };
  await workUntilDone();
  expect(during).toMatchObject({ state: 'sending', attempts: 1 });
});

test('refunds that wait for approval, or are finished, are left alone', async () => {
  await addRefund(s.owner, { state: 'awaiting_approval' });
  await addRefund(s.owner, { id: 'ORD-2', state: 'needs_review' });
  expect(await s.worker.step()).toBe(false);
  expect(s.provider.requests).toEqual([]);
});

describe('unclear answers', () => {
  test('a slow answer that still arrives in time counts', async () => {
    await addRefund(s.owner);
    s.provider.script = [{ payThenAnswerAfterMs: 150 }];
    await workUntilDone();
    expect(await refund()).toMatchObject({ state: 'confirmed', attempts: 1, uncertain: false });
  });

  test('paid, but the answer comes after we stopped waiting: found by lookup, not paid again', async () => {
    await addRefund(s.owner);
    s.provider.script = [{ payThenAnswerAfterMs: 600 }];
    await s.worker.step();
    expect(await refund()).toMatchObject({ state: 'unknown', uncertain: true });
    expect(await outbox()).toEqual([]);
    await workUntilDone();
    expect(await refund()).toMatchObject({ state: 'confirmed', attempts: 1 });
    expect(s.provider.requests).toHaveLength(1);
    expect(await outbox()).toHaveLength(1);
  });

  test('a false "nothing refunded" after a lost attempt is not believed', async () => {
    await addRefund(s.owner);
    // The first attempt gets lost on the way. The second is refused, but by then the first one has arrived.
    s.provider.script = ['line breaks', 500];
    s.provider.duringPayment = async () => {
      if (s.provider.requests.length === 2) s.provider.paid.push({ tenant: 'aurora', order_id: 'ORD-1', amount_bdt: 1500, refund_id: 'late' });
    };
    await s.worker.step();
    await s.worker.step();
    expect(await refund()).toMatchObject({ state: 'unknown', uncertain: true, attempts: 2 });
    await workUntilDone();
    expect(await refund()).toMatchObject({ state: 'confirmed', provider_ref: 'late' });
    expect(s.provider.paidFor('ORD-1')).toHaveLength(1);
  });

  test('a lost attempt that never arrived is sent again with the same key', async () => {
    await addRefund(s.owner);
    s.provider.script = ['line breaks', 'pay'];
    await workUntilDone();
    expect(s.provider.requests.map((r) => r.key)).toEqual(['refund:aurora:ORD-1', 'refund:aurora:ORD-1']);
    expect(await refund()).toMatchObject({ state: 'confirmed', attempts: 2 });
  });

  test('while lookups fail, nothing is paid and no attempt is used up', async () => {
    await addRefund(s.owner);
    s.provider.lookupsWork = false;
    await s.worker.step();
    await s.worker.step();
    expect(await refund()).toMatchObject({ state: 'ready', attempts: 0 });
    expect(s.provider.requests).toEqual([]);
    s.provider.lookupsWork = true;
    await workUntilDone();
    expect((await refund()).state).toBe('confirmed');
  });
});

describe('cases for a person', () => {
  const expectReview = async (note: string) => {
    expect(await refund()).toMatchObject({ state: 'needs_review', note: expect.stringContaining(note) });
    expect(await auditActions()).toEqual(['refund_needs_review']);
    expect(await outbox()).toEqual([]);
  };

  test('eight refusals, always with the same key', async () => {
    await addRefund(s.owner);
    s.provider.script = Array(20).fill(429).fill(500, 4);
    await workUntilDone();
    expect(s.provider.requests).toHaveLength(8);
    expect(new Set(s.provider.requests.map((r) => r.key)).size).toBe(1);
    expect((await refund()).uncertain).toBe(false);
    await expectReview('8 attempts');
  });

  test('the provider restarted after an unclear attempt: never paid again', async () => {
    await addRefund(s.owner);
    s.provider.script = ['pay, answer lost'];
    await s.worker.step();
    s.provider.restart();
    await workUntilDone();
    expect(s.provider.requests).toHaveLength(1);
    await expectReview('restarted');
  });

  test('a restart does not matter when every attempt had a clear answer', async () => {
    await addRefund(s.owner);
    s.provider.script = [500];
    await s.worker.step();
    s.provider.restart();
    await workUntilDone();
    expect((await refund()).state).toBe('confirmed');
    expect((await s.owner.query('select 1 from markers where ready')).rowCount).toBe(2);
  });

  test('a refund at the provider that we never sent', async () => {
    await addRefund(s.owner);
    s.provider.paid.push({ tenant: 'aurora', order_id: 'ORD-1', amount_bdt: 1500, refund_id: 'other-system' });
    await workUntilDone();
    expect(s.provider.requests).toEqual([]);
    await expectReview('a refund we did not expect');
  });

  test('two refunds at the provider, or one with another amount', async () => {
    const other = (amount_bdt: number) => ({ tenant: 'aurora', order_id: 'ORD-1', amount_bdt, refund_id: 'x' });
    for (const [paid, note] of [[[other(1500), other(1500)], 'more than one'], [[other(99)], 'did not expect']] as const) {
      await clean(s.owner);
      s.provider.reset();
      await addRefund(s.owner);
      s.provider.script = ['line breaks'];
      await s.worker.step();
      s.provider.paid.push(...paid);
      await workUntilDone();
      await expectReview(note);
    }
  });

  test.each([[400, 'request is wrong'], [409, 'other data']])('answer %i', async (status, note) => {
    await addRefund(s.owner);
    s.provider.script = [status];
    await workUntilDone();
    await expectReview(note);
  });
});

describe('leases', () => {
  test('two workers at once never take the same refund', async () => {
    for (let i = 0; i < 5; i += 1) await addRefund(s.owner, { id: `ORD-${i}` });
    const other = s.newWorker();
    const claimed = await Promise.all([s.worker, other, s.worker, other, s.worker, other].map((w) => w.claim()));
    expect(claimed.filter(Boolean).map((r) => r!.order_id).sort()).toEqual(['ORD-0', 'ORD-1', 'ORD-2', 'ORD-3', 'ORD-4']);
  });

  test('a holder whose lease was taken over pays nothing and writes nothing', async () => {
    await addRefund(s.owner);
    const old = (await s.worker.claim())!;
    await expireLease();
    await s.newWorker().claim();
    const before = await refund();
    await s.worker.handle(old);
    expect(await refund()).toEqual(before);
    expect(s.provider.requests).toEqual([]);
  });

  test('a holder that loses its lease while it waits for the answer saves no state, no news and no audit', async () => {
    for (const behaviour of ['pay', 400] as const) {
      await clean(s.owner);
      s.provider.reset();
      await addRefund(s.owner);
      s.provider.script = [behaviour];
      s.provider.duringPayment = async () => { await expireLease(); await s.newWorker().claim(); };
      await s.worker.step();
      expect(await refund()).toMatchObject({ state: 'sending', uncertain: true });
      expect(await outbox()).toEqual([]);
      expect(await auditActions()).toEqual([]);
    }
  });

  test('a crash after the payment: the next holder finds it by lookup, and the customer is told once', async () => {
    await addRefund(s.owner);
    // The worker's database connection dies while the provider pays.
    const crash = vi.spyOn(s.db, 'asWorker');
    s.provider.duringPayment = async () => { crash.mockRejectedValue(new Error('crashed')); };
    await expect(s.worker.step()).rejects.toThrow('crashed');
    crash.mockRestore();
    expect(await refund()).toMatchObject({ state: 'sending' });
    expect(await s.worker.step()).toBe(false); // the lease still protects it
    await expireLease();
    await workUntilDone();
    expect(await refund()).toMatchObject({ state: 'confirmed', uncertain: true, attempts: 1 });
    expect(s.provider.paidFor('ORD-1')).toHaveLength(1);
    expect(await outbox()).toHaveLength(1);
  });

  test('when the news cannot be saved, the refund is not confirmed either', async () => {
    await addRefund(s.owner);
    await s.owner.query('revoke insert on outbox from app_worker');
    try {
      await expect(s.worker.step()).rejects.toThrow('outbox');
    } finally {
      await s.owner.query('grant insert on outbox to app_worker');
    }
    expect((await refund()).state).toBe('sending');
    expect(await auditActions()).toEqual([]);
  });
});

describe('start and stop', () => {
  test('stop waits for a payment in progress and takes nothing new', async () => {
    await addRefund(s.owner);
    const worker = s.newWorker();
    let paying!: () => void;
    const started = new Promise<void>((r) => { paying = r; });
    s.provider.script = [{ payThenAnswerAfterMs: 150 }];
    s.provider.duringPayment = async () => paying();
    worker.start();
    await started;
    await worker.beforeApplicationShutdown();
    expect((await refund()).state).toBe('confirmed');
    await addRefund(s.owner, { id: 'ORD-2' });
    await new Promise((r) => setTimeout(r, 50));
    expect((await refund('ORD-2')).state).toBe('ready');
  });

  test('an error is logged and does not stop the worker', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const worker = s.newWorker();
    vi.spyOn(worker, 'claim').mockRejectedValueOnce(new Error('database away'));
    await addRefund(s.owner);
    worker.start();
    await vi.waitFor(async () => expect((await refund()).state).toBe('confirmed'));
    await worker.stop();
    expect(log.mock.calls.join()).toContain('database away');
    log.mockRestore();
  });

  test('the real lease is longer than the real payment timeout, and that is longer than the 12 s stall', () => {
    const payments = new PaymentsClient({} as never);
    expect(payments.timeouts.payMs).toBeGreaterThan(12_000);
    expect(new RefundWorker(s.db, payments).timings.leaseMs).toBeGreaterThan(payments.timeouts.payMs);
  });
});

test("the client's own mock, two workers, 40 refunds: every order is paid exactly once", async () => {
  const mock = await startRealMock();
  const real = await refundSetup(mock.url);
  try {
    await clean(real.owner);
    for (let i = 0; i < 40; i += 1) await addRefund(real.owner, { id: `ORD-${i}` });
    const workers = [real.worker, real.newWorker()];
    workers.forEach((w) => w.start());
    const open = () => real.owner.query(`select 1 from refunds where state not in ('confirmed', 'needs_review')`);
    await vi.waitFor(async () => expect((await open()).rowCount).toBe(0), { timeout: 50_000, interval: 200 });
    await Promise.all(workers.map((w) => w.stop()));

    const { rows } = await real.owner.query('select order_id, state, uncertain, attempts from refunds');
    const payments = new PaymentsClient({ paymentsUrl: mock.url } as never);
    for (const r of rows) {
      const paid = (await payments.lookup('aurora', r.order_id))!.length;
      // Eight refusals in a row are rare but possible. Then nothing may have been paid.
      expect(paid, JSON.stringify(r)).toBe(r.state === 'confirmed' ? 1 : 0);
    }
    const told = (await real.owner.query('select order_id from outbox')).rows.map((r) => r.order_id).sort();
    expect(told).toEqual(rows.filter((r) => r.state === 'confirmed').map((r) => r.order_id).sort());
    expect(rows.some((r) => r.uncertain)).toBe(true); // the mock really did lose some answers
  } finally {
    await real.close();
    await mock.stop();
  }
}, 60_000);
