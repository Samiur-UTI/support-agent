import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { normalisePhone } from '../src/phone.js';
import { pauseRefund } from '../src/refunds/refund.pause.js';
import { Db } from '../src/db/db.js';
import { testConfig } from './support/config.js';
import type { Browser } from './support/browser.js';
import { addOrder, addRefund, RINA } from './support/refunds.js';
import { type StaffSetup, staffSetup } from './support/staff.js';

let s: StaffSetup;
let nadia: Browser;
let tariq: Browser;
let bina: Browser;
beforeAll(async () => { s = await staffSetup(); });
afterAll(() => s.close());
beforeEach(async () => {
  await s.reset();
  [nadia, tariq, bina] = await Promise.all([s.loggedIn('nadia'), s.loggedIn('tariq'), s.loggedIn('bina')]) as [Browser, Browser, Browser];
});

const refund = async (brand = 'aurora') => (await s.owner.query('select * from refunds where brand = $1', [brand])).rows[0];
const audit = async () => (await s.owner.query('select brand, phone, order_id, actor_type, actor, action, inputs from audit order by id')).rows;
const addTask = async (over: { brand?: string; note?: string; orderId?: string | null; eventId?: string } = {}): Promise<string> => {
  const { brand = 'aurora', note = 'please look', orderId = null, eventId = null } = over;
  return (await s.owner.query(`insert into tasks (brand, phone, kind, order_id, event_id, note) values ($1, $2, 'damaged_item', $3, $4, $5) returning id`,
    [brand, RINA, orderId, eventId, note])).rows[0].id;
};
const addMessage = (eventId: string, text: string, phone = RINA) => s.owner.query(
  `insert into messages (brand, event_id, phone, seq, sent_at, text, content_hash, next_at) values ('aurora', $1, $2, 1, now(), $3, 'h', now())`,
  [eventId, phone, text]);
const review = (note = 'eight refusals') => addRefund(s.owner, { amount: 6800, state: 'needs_review' })
  .then(() => s.owner.query('update refunds set note = $1', [note]));

describe('what each refund lets a person do', () => {
  test('waiting for approval: approve sends it, with the name from the session', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval', needsPerson: true });
    const { body } = await nadia.get('/staff');
    for (const text of ['ORD-1: BDT 6,800', 'waiting for approval', RINA, '/ORD-1/approve"', '/ORD-1/reject"']) expect(body).toContain(text);
    expect(body).not.toMatch(/try-again|settle/);
    // Extra fields that name another person or brand change nothing.
    expect(await nadia.click('/staff/refunds/ORD-1/approve', { username: 'tariq', brand: 'bytekart' })).toContain('You approved the refund for ORD-1');
    expect(await refund()).toMatchObject({ state: 'ready', approved_by: 'nadia' });
    expect(await nadia.notice()).toBe(''); // shown once
  });

  test('the policy asks for a photo: the page has a box, and without it nothing is approved', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    expect((await nadia.get('/staff')).body).not.toContain('photo_checked');
    await s.owner.query('update refunds set photo_needed = true');
    expect((await nadia.get('/staff')).body).toContain('I checked the customer’s photo');
    expect(await nadia.click('/staff/refunds/ORD-1/approve')).toContain('The policy asks for a photo');
    expect((await refund()).state).toBe('awaiting_approval');
    expect(await nadia.click('/staff/refunds/ORD-1/approve', { photo_checked: 'yes' })).toContain('You approved');
  });

  test('waiting for approval: reject needs a reason', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: ' \0 ' })).toContain('Write a reason');
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: 'x'.repeat(501) })).toContain('under 500');
    expect((await refund()).state).toBe('awaiting_approval');
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: 'worn, no tags' })).toContain('You rejected the refund for ORD-1');
    expect(await refund()).toMatchObject({ state: 'rejected', closed_by: 'nadia', reject_reason: 'worn, no tags' });
    expect((await nadia.get('/staff/outbox')).body).toContain('Reason: worn, no tags');
  });

  test('needs a look: try again', async () => {
    await review();
    const { body } = await nadia.get('/staff');
    for (const text of ['eight refusals', '/ORD-1/try-again"', '/ORD-1/reject"', '/ORD-1/settle"']) expect(body).toContain(text);
    expect(body).not.toContain('/ORD-1/approve"');
    expect(await nadia.click('/staff/refunds/ORD-1/try-again')).toContain('will try the refund for ORD-1 again');
    expect(await refund()).toMatchObject({ state: 'ready', approved_by: 'nadia' });
  });

  test('needs a look: settle by hand needs a note, and tells the customer', async () => {
    await review();
    expect(await nadia.click('/staff/refunds/ORD-1/settle')).toContain('Write a note');
    expect(await nadia.click('/staff/refunds/ORD-1/settle', { text: 'bKash TRX 9' })).toContain('You closed the refund for ORD-1 by hand');
    expect(await refund()).toMatchObject({ state: 'confirmed', closed_by: 'nadia', note: 'eight refusals; bKash TRX 9' });
    const { body } = await tariq.get('/staff/outbox');
    expect(body).toContain('Your refund of BDT 6,800 for order ORD-1 is confirmed.');
    expect((await bina.get('/staff/outbox')).body).not.toContain('ORD-1');
  });

  test('still being sent after 10 minutes: shown, with nothing to click', async () => {
    await addRefund(s.owner, { state: 'unknown' });
    expect((await nadia.get('/staff')).body).toContain('Refunds (0)');
    await s.owner.query(`update refunds set created_at = now() - interval '11 minutes'`);
    const { body } = await nadia.get('/staff');
    expect(body).toContain('longer than 10 minutes');
    expect(body).not.toContain('action="/staff/refunds');
  });
});

describe('a click that changes nothing says why', () => {
  test('money may have moved: warned before, refused after', async () => {
    await review();
    await s.owner.query('update refunds set uncertain = true');
    expect((await nadia.get('/staff')).body).toContain('The money may already be with the customer. Check');
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: 'no' })).toContain('The money may already be with the customer, so it can’t be rejected');
    expect((await refund()).state).toBe('needs_review');
  });

  test('the provider shows a payment, or does not answer', async () => {
    await review();
    s.provider.paid = [{ tenant: 'aurora', order_id: 'ORD-1', amount_bdt: 6800, refund_id: 'r1' }];
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: 'no' })).toContain('already shows a payment');
    s.provider.lookupsWork = false;
    expect(await nadia.click('/staff/refunds/ORD-1/reject', { text: 'no' })).toContain('did not answer');
    expect((await refund()).state).toBe('needs_review');
  });

  test('no such refund', async () => {
    for (const id of ['ORD-404', 'x%00', '..%2F..', '%3Cscript%3E', "ORD-1'--"]) {
      expect(await nadia.click(`/staff/refunds/${id}/approve`)).toBe('Nothing changed. Your shop has no such refund.');
    }
  });

  test('two approvers at once: one counts, the other hears who was first, what they did and when', async () => {
    for (let round = 0; round < 5; round += 1) {
      await s.owner.query('truncate orders, refunds, audit cascade');
      await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
      const people = { nadia, tariq };
      const csrf = { nadia: await nadia.csrf(), tariq: await tariq.csrf() };
      const names = ['nadia', 'tariq'] as const;
      await Promise.all(names.map((n) => people[n].post('/staff/refunds/ORD-1/approve', { csrf: csrf[n] })));
      const notices = await Promise.all(names.map((n) => people[n].notice()));
      const winner = (await refund()).approved_by as 'nadia' | 'tariq';
      const loser = winner === 'nadia' ? 1 : 0;
      expect(notices[1 - loser]).toContain('You approved the refund for ORD-1');
      expect(notices[loser]).toMatch(new RegExp(`^Nothing changed for ORD-1\\. ${winner} was first and approved it on \\d+ \\w+ \\d{4},? \\d\\d:\\d\\d\\. The refund is now approved`));
      expect((await audit()).filter((a) => a.action === 'refund_approved')).toHaveLength(1);
    }
  });

  test('a finished task on the same order does not look like the first decision on the refund', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    await nadia.click('/staff/refunds/ORD-1/approve');
    await tariq.click(`/staff/tasks/${await addTask({ orderId: 'ORD-1' })}/done`);
    expect(await tariq.click('/staff/refunds/ORD-1/reject', { text: 'no' })).toContain('nadia was first and approved it');
  });

  test('the customer was first, by changing their mind', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    const db = new Db(testConfig({}, (await s.owner.query('select current_database() as name')).rows[0].name));
    try {
      await db.asCustomer('aurora', RINA, (tx) => pauseRefund(tx, { brand: 'aurora', phone: RINA, orderId: 'ORD-1', eventId: 'e1' }));
    } finally { await db.onApplicationShutdown(); }
    expect(await nadia.click('/staff/refunds/ORD-1/approve')).toMatch(/The customer changed their mind on .* now stopped until a person looks at it/);
  });

  test('the system was first', async () => {
    await addRefund(s.owner, { state: 'confirmed' });
    expect(await nadia.click('/staff/refunds/ORD-1/approve')).toContain('It changed before your click. The refund is now confirmed.');
  });
});

describe('tasks', () => {
  test('done: saved with name, time and audit; the second person hears who was first', async () => {
    await addMessage('e1', 'the zip is broken');
    await addOrder(s.owner);
    const id = await addTask({ orderId: 'ORD-1', eventId: 'e1' });
    const { body } = await nadia.get('/staff');
    for (const text of ['Tasks (1)', 'damaged item: ORD-1', 'please look', 'the zip is broken', 'BDT 1,500']) expect(body).toContain(text);
    expect(await nadia.click(`/staff/tasks/${id}/done`)).toBe('The task is marked as done.');
    expect((await s.owner.query('select state, done_by, done_at from tasks')).rows).toEqual([{ state: 'done', done_by: 'nadia', done_at: expect.any(Date) }]);
    expect(await tariq.click(`/staff/tasks/${id}/done`)).toMatch(/^Nothing changed\. nadia was first and marked this task as done on \d/);
    expect(await audit()).toMatchObject([{ phone: RINA, actor_type: 'staff', actor: 'nadia', action: 'task_done', order_id: 'ORD-1', inputs: { task_id: id } }]);
    expect((await nadia.get('/staff')).body).toContain('Tasks (0)');
  });

  test('two people at once: one row in the audit', async () => {
    const id = await addTask();
    await Promise.all([nadia.click(`/staff/tasks/${id}/done`), tariq.click(`/staff/tasks/${id}/done`)]);
    expect(await audit()).toHaveLength(1);
  });

  test('no such task', async () => {
    for (const id of ['x', '7b0f3a52-0000-4000-8000-000000000000']) {
      expect(await nadia.click(`/staff/tasks/${id}/done`)).toBe('Nothing changed. Your shop has no such task.');
    }
  });

  test('a task that names somebody else’s order shows nothing about that order', async () => {
    await addOrder(s.owner, 'ORD-9', 7777, 'aurora', '+8801711000099');
    await addTask({ orderId: 'ORD-9' });
    expect((await nadia.get('/staff')).body).not.toContain('7,777');
  });
});

test("another brand's refund, task and test customer cannot be seen or changed, even with a crafted address", async () => {
  await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
  const id = await addTask();
  await nadia.post('/staff/test-customers', { csrf: await nadia.csrf() });
  const phone = (await s.owner.query(`select phone from audit where action = 'test_customer_created'`)).rows[0].phone;

  for (const path of ['/staff', '/staff?brand=aurora', '/staff/outbox?brand=aurora', '/staff/test-customers?brand=aurora']) {
    const { body } = await bina.get(path);
    for (const secret of ['ORD-', RINA, phone, id]) expect(body).not.toContain(secret);
  }
  for (const action of ['approve', 'reject', 'try-again', 'settle']) {
    expect(await bina.click(`/staff/refunds/ORD-1/${action}?brand=aurora`, { text: 'x', brand: 'aurora' })).toContain('has no such refund');
  }
  expect(await bina.click(`/staff/tasks/${id}/done?brand=aurora`, { brand: 'aurora' })).toContain('has no such task');
  expect((await refund()).state).toBe('awaiting_approval');
  expect((await s.owner.query('select state from tasks')).rows).toEqual([{ state: 'open' }]);

  // Both brands can have an ORD-1. The click counts for the person's own brand only.
  await addRefund(s.owner, { brand: 'bytekart', amount: 6800, state: 'awaiting_approval' });
  expect(await bina.click('/staff/refunds/ORD-1/approve')).toContain('You approved');
  expect([(await refund()).state, (await refund('bytekart')).state]).toEqual(['awaiting_approval', 'ready']);
});

test('a return: received or not accepted, never just done, and never by another brand', async () => {
  const open = async (id: string, amount: number) => {
    await addOrder(s.owner, id, amount);
    await s.owner.query(`update orders set status = 'delivered' where order_id = $1`, [id]);
    const task = await addTask({ orderId: id });
    await s.owner.query(`update tasks set kind = 'return' where id = $1`, [task]);
    return task;
  };
  const small = await open('ORD-1', 1450);
  const { body } = await nadia.get('/staff');
  for (const text of [`${small}/received"`, `${small}/refuse"`, 'write it kindly']) expect(body).toContain(text);
  expect(body).not.toContain(`${small}/done"`);
  expect(await nadia.click(`/staff/tasks/${small}/done`)).toContain('The customer waits for money');
  for (const action of ['received', 'refuse']) expect(await bina.click(`/staff/tasks/${small}/${action}`, { text: 'x' })).toContain('no such task');
  expect(await nadia.click(`/staff/tasks/${small}/received`)).toContain('The system will send the refund now');
  expect(await tariq.click(`/staff/tasks/${small}/received`)).toContain('nadia was first');
  expect(await nadia.click(`/staff/tasks/${await open('ORD-2', 6800)}/received`)).toContain('waits for approval');
  const worn = await open('ORD-3', 900);
  expect(await nadia.click(`/staff/tasks/${worn}/refuse`, { text: ' ' })).toContain('Write a reason');
  expect(await nadia.click(`/staff/tasks/${worn}/refuse`, { text: 'It was worn' })).toContain('told your reason');
  expect((await nadia.get('/staff/outbox')).body).toContain('Reason: It was worn');
});

test('text from customers and staff is shown as text, never as part of the page', async () => {
  const evil = (name: string) => `<script>${name}</script>"><img src=x onerror='${name}'>`;
  const shown = (name: string) => `&lt;script&gt;${name}&lt;/script&gt;&quot;&gt;&lt;img src=x onerror=&#39;${name}&#39;&gt;`;
  await addMessage('e1', evil('message'));
  await review(evil('note'));
  await s.owner.query(`update refunds set reason = $1, source_event_id = 'e1'`, [evil('reason')]);
  await s.owner.query('update orders set address = $1, problems = array[$2], item = $3', [evil('address'), evil('problem'), evil('item')]);
  await addTask({ note: evil('task') });
  await s.owner.query(`insert into outbox (brand, phone, kind, body) values ('aurora', $1, 'news', $2)`, [RINA, evil('outbox')]);

  const list = (await nadia.get('/staff')).body;
  for (const name of ['message', 'note', 'reason', 'address', 'problem', 'item', 'task']) expect(list).toContain(shown(name));
  const sent = (await nadia.get('/staff/outbox')).body;
  expect(sent).toContain(shown('outbox'));
  for (const page of [list, sent]) expect(page).not.toMatch(/<script|<img/);

  const res = await nadia.post('/staff/refunds/ORD-1/settle', { csrf: await nadia.csrf(), text: evil('settled') });
  expect(res.headers.get('location')).toBe('/staff'); // nothing from the form in the address
  expect((await nadia.get('/staff')).body).not.toMatch(/<script|<img/);

  // Even a notice cookie that somebody else wrote is only text.
  nadia.cookies.set('staff_notice', Buffer.from(JSON.stringify({ good: true, text: evil('cookie') })).toString('base64url'));
  expect((await nadia.get('/staff')).body).toContain(shown('cookie'));
  nadia.cookies.set('staff_notice', 'broken');
  expect((await nadia.get('/staff')).status).toBe(200);
});

describe('new test customer', () => {
  test('four orders of today, in the own brand, that the customer can really use', async () => {
    const res = await bina.post('/staff/test-customers', { csrf: await bina.csrf() });
    expect(res.headers.get('location')).toBe('/staff/test-customers');
    const { rows } = await s.owner.query(`select *, order_date = (now() at time zone 'Asia/Dhaka')::date as today from orders order by order_id`);
    expect(rows.map((o) => [o.brand, o.total_bdt, o.payment, o.status, o.today, o.problems])).toEqual([
      ['bytekart', 1600, 'bKash', 'placed', true, []],
      ['bytekart', 6800, 'bKash', 'placed', true, []],
      ['bytekart', 950, 'COD', 'placed', true, []],
      ['bytekart', 1450, 'bKash', 'delivered', true, []],
    ]);
    const { phone } = rows[0];
    expect(normalisePhone(phone)).toBe(phone);
    expect(new Set(rows.map((o) => o.phone)).size).toBe(1);
    const { body } = await bina.get('/staff/test-customers');
    for (const text of [phone, ...rows.map((o) => o.order_id)]) expect(body).toContain(text);
    expect(rows.every((o) => /^ORD-\d+$/.test(o.order_id))).toBe(true);
    expect(await audit()).toMatchObject([{ brand: 'bytekart', phone, actor: 'bina', action: 'test_customer_created' }]);

    // The customer role sees the orders and can open refunds on both sides of the limit.
    const db = new Db(testConfig({}, (await s.owner.query('select current_database() as name')).rows[0].name));
    try {
      await db.asCustomer('bytekart', phone, async (tx) => {
        expect((await tx.query('select 1 from orders')).rowCount).toBe(4);
        for (const [i, state] of [[0, 'ready'], [1, 'awaiting_approval']] as const) {
          await tx.query(`insert into refunds (brand, order_id, phone, amount_bdt, state, reason, needs_person) values ('bytekart', $1, $2, $3, $4, 'test', $5)`,
            [rows[i].order_id, phone, rows[i].total_bdt, state, i === 1]);
        }
      });
    } finally { await db.onApplicationShutdown(); }
    expect((await bina.get('/staff')).body).toContain(`${rows[1].order_id}: BDT 6,800`);
  });

  test('many at once never share a phone or an order', async () => {
    const csrf = await nadia.csrf();
    await Promise.all(Array.from({ length: 10 }, () => nadia.post('/staff/test-customers', { csrf })));
    const { rows } = await s.owner.query('select count(distinct phone)::int as phones, count(*)::int as orders from orders');
    expect(rows).toEqual([{ phones: 10, orders: 40 }]);
  });
});
