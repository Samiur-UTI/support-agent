import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { PaymentsClient } from '../src/payments/payments.client.js';
import { compare, DailyReport, type RefundToCheck } from '../src/refunds/daily.report.js';
import type { Browser } from './support/browser.js';
import { testConfig } from './support/config.js';
import { startRealMock } from './support/provider.js';
import { addRefund, clean, refundSetup } from './support/refunds.js';
import { type StaffSetup, staffSetup } from './support/staff.js';

const paid = (order_id: string, amount_bdt = 1500, refund_id = 'r1', tenant = 'aurora') => ({ tenant, order_id, amount_bdt, refund_id });

describe('one refund against the provider', () => {
  const ours: RefundToCheck = { brand: 'aurora', order_id: 'A', amount_bdt: 1500, state: 'confirmed', provider_ref: 'r1', by_hand: false, old: false };
  test.each([
    ['confirmed and paid once', {}, [paid('A')], null],
    ['paid twice', {}, [paid('A'), paid('A', 1500, 'r2')], 'paid_twice'],
    ['confirmed, but no payment', {}, [], 'not_at_provider'],
    ['another amount', {}, [paid('A', 900)], 'other_payment'],
    ['another payment number', {}, [paid('A', 1500, 'r9')], 'other_payment'],
    ['settled by hand, nothing at the provider', { by_hand: true }, [], null],
    ['settled by hand, but the provider paid twice', { by_hand: true }, [paid('A'), paid('A')], 'paid_twice'],
    ['rejected, but paid', { state: 'rejected' }, [paid('A')], 'paid_not_confirmed'],
    ['waits for approval, but paid', { state: 'awaiting_approval' }, [paid('A')], 'paid_not_confirmed'],
    ['waits for approval', { state: 'awaiting_approval', old: true }, [], null],
    ['on its way', { state: 'sending' }, [paid('A')], null],
    ['on its way for too long', { state: 'unknown', old: true }, [], 'not_finished'],
  ] as const)('%s', (_name, change, list, expected) => {
    expect(compare({ ...ours, ...change } as RefundToCheck, [...list])).toBe(expected);
  });
});

describe('the report', () => {
  let s: Awaited<ReturnType<typeof refundSetup>>;
  let report: DailyReport;
  beforeAll(async () => {
    s = await refundSetup();
    report = new DailyReport(s.db, new PaymentsClient(testConfig({ paymentsUrl: s.providerUrl }, 'unused')));
    report.timings.askAgainMs = 5;
  });
  afterAll(() => s.close());
  beforeEach(async () => { await clean(s.owner); s.provider.reset(); s.provider.lookupsWork = true; s.provider.duringLookup = async () => {}; });
  const rows = async () => (await s.owner.query(`select brand, checked, confirmed_bdt::int, provider_bdt::int, problems from refund_reports order by brand`)).rows;
  const confirm = (id: string, ref: string) => s.owner.query(`update refunds set state = 'confirmed', provider_ref = $2 where order_id = $1`, [id, ref]);

  test('finds the double payments of December, for the right brand only', async () => {
    await addRefund(s.owner, { id: 'ORD-1' });
    await addRefund(s.owner, { id: 'ORD-2', amount: 820 });
    await addRefund(s.owner, { id: 'ORD-1', brand: 'bytekart' });
    await s.owner.query(`update refunds set state = 'confirmed', provider_ref = case when brand = 'bytekart' then 'b1' else 'r-' || order_id end`);
    s.provider.paid = [paid('ORD-1', 1500, 'r-ORD-1'), paid('ORD-2', 820, 'r-ORD-2'), paid('ORD-2', 820, 'again'), paid('ORD-1', 1500, 'b1', 'bytekart')];
    expect(await report.run('2026-12-26')).toBe(true);
    expect(await rows()).toEqual([
      { brand: 'aurora', checked: 2, confirmed_bdt: 2320, provider_bdt: 3140, problems: [{ order_id: 'ORD-2', kind: 'paid_twice', ours_bdt: 820, provider_bdt: 1640 }] },
      { brand: 'bytekart', checked: 1, confirmed_bdt: 1500, provider_bdt: 1500, problems: [] },
      { brand: 'greenleaf', checked: 0, confirmed_bdt: 0, provider_bdt: 0, problems: [] },
    ]);
  });

  test('it pays nothing and changes no refund', async () => {
    await addRefund(s.owner);
    const before = (await s.owner.query('select * from refunds')).rows;
    await report.run('2026-12-26');
    expect(s.provider.requests).toEqual([]);
    expect((await s.owner.query('select * from refunds')).rows).toEqual(before);
  });

  test('a refund that is confirmed while the report runs is not a problem', async () => {
    await addRefund(s.owner, { state: 'needs_review' });
    s.provider.paid = [paid('ORD-1')];
    s.provider.duringLookup = () => confirm('ORD-1', 'r1');
    await report.run('2026-12-26');
    expect((await rows())[0]).toMatchObject({ problems: [], confirmed_bdt: 1500 });
  });

  test('no answer from the provider: no report, never "everything matches"', async () => {
    await addRefund(s.owner);
    s.provider.lookupsWork = false;
    expect(await report.run('2026-12-26')).toBe(false);
    expect(await rows()).toEqual([]);
  });

  test('one lost answer is asked again and does not throw the report away', async () => {
    await addRefund(s.owner);
    s.provider.lookupsWork = false;
    s.provider.duringLookup = async () => { setTimeout(() => { s.provider.lookupsWork = true; }, 1); };
    expect(await report.run('2026-12-26')).toBe(true);
    expect(await rows()).toHaveLength(3);
  });

  test('finished refunds older than a week are left out, unfinished ones never are', async () => {
    for (const id of ['ORD-1', 'ORD-2']) await addRefund(s.owner, { id });
    await confirm('ORD-1', 'r1');
    await s.owner.query(`update refunds set updated_at = now() - interval '8 days', created_at = now() - interval '9 days'`);
    await report.run('2026-12-26');
    expect((await rows())[0]).toMatchObject({ checked: 1, problems: [{ order_id: 'ORD-2', kind: 'not_finished' }] });
  });

  test('due once a day from 06:00 in Bangladesh, and two copies leave one report', async () => {
    expect(await report.dueDay(new Date('2026-12-26T05:59:00+06:00'))).toBeNull();
    const at = new Date('2026-12-26T06:00:00+06:00');
    expect(await report.dueDay(at)).toBe('2026-12-26');
    await Promise.all([report.run('2026-12-26'), report.run('2026-12-26')]);
    expect(await rows()).toHaveLength(3);
    expect(await report.dueDay(at)).toBeNull();
    expect(await report.dueDay(new Date('2026-12-27T06:00:00+06:00'))).toBe('2026-12-27');
  });

  test('no app role can change a saved report', async () => {
    await report.run('2026-12-26');
    for (const sql of ['update refund_reports set checked = 9', 'delete from refund_reports']) {
      await expect(s.db.asWorker((tx) => tx.query(sql))).rejects.toThrow('permission denied');
      await expect(s.db.asStaff('aurora', (tx) => tx.query(sql))).rejects.toThrow('permission denied');
    }
  });

  test('stopping the app does not wait for the next round', async () => {
    const other = new DailyReport(s.db, new PaymentsClient(testConfig({ paymentsUrl: s.providerUrl }, 'unused')));
    other.start();
    const from = Date.now();
    await other.beforeApplicationShutdown();
    expect(Date.now() - from).toBeLessThan(2_000);
  });
});

describe('what staff see', () => {
  let s: StaffSetup;
  let nadia: Browser;
  let bina: Browser;
  beforeAll(async () => { s = await staffSetup(); });
  afterAll(() => s.close());
  beforeEach(async () => { await s.reset(); await s.owner.query('truncate refund_reports'); [nadia, bina] = await Promise.all([s.loggedIn('nadia'), s.loggedIn('bina')]) as [Browser, Browser]; });
  const save = (daysAgo: number, problems: object[]) => s.owner.query(`
    insert into refund_reports (day, brand, checked, confirmed_bdt, provider_bdt, problems)
    values ((now() at time zone 'Asia/Dhaka')::date - $1::int, 'aurora', 1, 820, 1640, $2)`, [daysAgo, JSON.stringify(problems)]);
  const twice = { order_id: 'ORD-2', kind: 'paid_twice', ours_bdt: 820, provider_bdt: 1640 };

  test('a warning on the first page and the details behind it, for this brand only', async () => {
    await save(0, [twice]);
    expect((await nadia.get('/staff')).body).toContain('1 refund in the daily report');
    const { body } = await nadia.get('/staff/reports');
    for (const text of ['ORD-2', 'The provider paid more than once', 'BDT 1,640']) expect(body).toContain(text);
    expect((await bina.get('/staff')).body).not.toContain('Open the daily report');
    expect((await bina.get('/staff/reports')).body).toContain('No report yet');
  });

  test('a clean report gives no warning, a missing one does', async () => {
    await save(1, []);
    expect((await nadia.get('/staff')).body).not.toContain('Open the daily report');
    await s.owner.query('update refund_reports set day = day - 1');
    expect((await nadia.get('/staff')).body).toContain('There is no daily refund report since');
  });
});

test("the client's own mock, paid twice without a key as in December: the report finds it and the exact extra amount", async () => {
  const mock = await startRealMock();
  const s = await refundSetup(mock.url);
  try {
    await clean(s.owner);
    const payOnce = async (order_id: string, amount_bdt: number): Promise<string> => {
      for (;;) { // the mock refuses some calls at random, and then pays nothing
        const res = await fetch(`${mock.url}/refund`, { method: 'POST', body: JSON.stringify({ tenant: 'aurora', order_id, amount_bdt }) });
        if (res.status === 200) return ((await res.json()) as { refund_id: string }).refund_id;
      }
    };
    await addRefund(s.owner, { id: 'ORD-3004', amount: 820 });
    await addRefund(s.owner, { id: 'ORD-3005', amount: 650 });
    const [twice, , once] = await Promise.all([payOnce('ORD-3004', 820), payOnce('ORD-3004', 820), payOnce('ORD-3005', 650)]);
    await s.owner.query(`update refunds set state = 'confirmed', provider_ref = case order_id when 'ORD-3004' then $1 else $2 end`, [twice, once]);
    expect(await new DailyReport(s.db, new PaymentsClient({ paymentsUrl: mock.url } as never)).run('2026-12-26')).toBe(true);
    const [r] = (await s.owner.query(`select confirmed_bdt::int, provider_bdt::int, problems from refund_reports where brand = 'aurora'`)).rows;
    expect(r).toEqual({ confirmed_bdt: 1470, provider_bdt: 2290, problems: [{ order_id: 'ORD-3004', kind: 'paid_twice', ours_bdt: 820, provider_bdt: 1640 }] });
  } finally {
    await s.close();
    await mock.stop();
  }
}, 60_000);
