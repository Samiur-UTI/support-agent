import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Browser } from './support/browser.js';
import { addRefund, RINA } from './support/refunds.js';
import { type StaffSetup, staffSetup } from './support/staff.js';

let s: StaffSetup;
let nadia: Browser;
let bina: Browser;
beforeAll(async () => { s = await staffSetup(); });
afterAll(() => s.close());
beforeEach(async () => {
  await s.reset();
  [nadia, bina] = await Promise.all([s.loggedIn('nadia'), s.loggedIn('bina')]) as [Browser, Browser];
});

const addMessage = (eventId: string, text: string, { phone = RINA, minutes = 0, brand = 'aurora' } = {}) => s.owner.query(`
  insert into messages (brand, event_id, phone, seq, sent_at, received_at, text, content_hash, next_at, state, reply)
  values ($1, $2, $3, 1, now(), now() + $5 * interval '1 minute', $4, 'h', now(), 'done', 'our reply to ' || $2)`, [brand, eventId, phone, text, minutes]);
const addAudit = (over: { brand?: string; event?: string; order?: string; actorType?: string; actor?: string; action?: string; inputs?: object } = {}) => {
  const { brand = 'aurora', event = null, order = null, actorType = 'code', actor = 'rules', action = 'answer', inputs = {} } = over;
  return s.owner.query(`
    insert into audit (brand, phone, event_id, order_id, actor_type, actor, action, inputs, policy_version, model, prompt_version)
    values ($1, $2, $3, $4, $5, $6, $7, $8, 2, 'gemma', 'v2')`, [brand, RINA, event, order, actorType, actor, action, JSON.stringify(inputs)]);
};
const open = async (query = '', who = nadia) => (await who.get(`/staff/audit${query}`)).body;
const cards = (body: string) => body.split('<article').length - 1;

describe('the history page', () => {
  test('one decision: who, when, why, which policy, which model, and the words of both sides', async () => {
    await s.owner.query(`insert into policies (brand, version, starts_at, created_by, settings) values ('aurora', 2, '2026-11-15T00:00:00+06:00', 'x', '{}')`);
    await addMessage('e1', 'saree ta chhera');
    await addAudit({ event: 'e1', order: 'ORD-1', action: 'refund_request', inputs: { form: { reason: 'damaged' } } });
    const body = await open();
    for (const text of ['Opened a refund request: ORD-1', 'by the system (rules)', RINA, 'version 2, from 15 Nov 2026', 'gemma, prompt v2', 'saree ta chhera', 'our reply to e1', '&quot;reason&quot;: &quot;damaged&quot;']) {
      expect(body).toContain(text);
    }
  });
  test('a click by staff shows up with the name', async () => {
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    await nadia.click('/staff/refunds/ORD-1/approve');
    const body = await open('?q=ORD-1');
    expect(body).toContain('Approved the refund: ORD-1');
    expect(body).toContain('by nadia (staff)');
  });
  test('search: an order, also when a message only named it, but never a longer number', async () => {
    await addMessage('asked', 'where is ord-1?');
    await addMessage('other', 'where is ORD-12?');
    await addAudit({ event: 'asked' });
    await addAudit({ event: 'other' });
    await addAudit({ order: 'ORD-1', action: 'cancel' });
    const body = await open('?q=ORD-1');
    expect(cards(body)).toBe(2);
    expect(body).not.toContain('ORD-12');
    expect(cards(await open('?q=other'))).toBe(1);
    expect(await open('?q=ORD-999')).toContain('Nothing found');
  });
  test('another brand sees nothing of it, not even with the right ID', async () => {
    await addMessage('e1', 'a secret');
    await addAudit({ event: 'e1', order: 'ORD-1' });
    for (const query of ['', '?q=ORD-1', '?q=e1']) expect(await open(query, bina)).toContain('Nothing found');
  });
  test('a phone number is not looked up, and strange addresses do no harm', async () => {
    expect(await open('?q=%2B8801711000001')).toContain('Phone numbers are not allowed here');
    expect(await open('?q=01711000001')).toContain('Phone numbers are not allowed here');
    await addMessage('e1', 'some text');
    await addAudit({ event: 'e1' });
    for (const query of ['?q=%00', '?q=a&q=b', "?q='%3B--", '?q=%5B(', '?before=x', '?before=999999999999999999999']) expect((await nadia.get(`/staff/audit${query}`)).status, query).toBe(200);
    expect(await open('?q=%3Cscript%3E')).not.toContain('<script>');
  });
  test('customer text is shown as text, also inside the facts', async () => {
    await addMessage('e1', '<img src=x>');
    await addAudit({ event: 'e1', inputs: { form: { address: '</pre><script>' } } });
    expect(await open()).not.toMatch(/<img|<script/);
  });
  test('long lists have an "older" link, and nothing is lost or shown twice', async () => {
    for (let i = 0; i < 60; i += 1) await addAudit({ order: `ORD-${1000 + i}` });
    const first = await open();
    expect(cards(first)).toBe(50);
    const link = /href="\/staff\/audit(\?q=&amp;before=\d+)"/.exec(first)![1]!.replace('&amp;', '&');
    const second = await open(link);
    expect(cards(second)).toBe(10);
    expect(second).not.toContain('Older entries');
    expect(new Set((first + second).match(/ORD-\d+/g)).size).toBe(60);
  });
  test('only for people who are logged in', async () => {
    expect((await fetch(`${s.url}/staff/audit`, { redirect: 'manual' })).status).toBe(303);
  });
});

describe('later messages on a refund', () => {
  const card = async () => (await nadia.get('/staff')).body;
  beforeEach(async () => {
    await addMessage('ask', 'taka ferot chai');
    await addRefund(s.owner, { amount: 6800, state: 'awaiting_approval' });
    await s.owner.query(`update refunds set source_event_id = 'ask'`);
  });
  test('nothing later: no box', async () => {
    await addMessage('before', 'hello', { minutes: -5 });
    expect(await card()).not.toContain('wrote again');
  });
  test('the person who decides sees what came after, in order', async () => {
    await addMessage('l2', 'please keep it', { minutes: 2 });
    await addMessage('l1', 'wait a moment', { minutes: 1 });
    const body = await card();
    expect(body).toContain('The customer wrote again after this');
    expect(body.indexOf('wait a moment')).toBeLessThan(body.indexOf('please keep it'));
  });
  test('only this customer and this brand', async () => {
    await addMessage('x', 'someone else', { phone: '+8801799999999', minutes: 1 });
    await addMessage('y', 'other shop', { brand: 'bytekart', minutes: 1 });
    expect(await card()).not.toContain('wrote again');
  });
  test('many messages: the last five, and how many there are', async () => {
    for (let i = 1; i <= 7; i += 1) await addMessage(`m${i}`, `text number ${i}`, { minutes: i });
    const body = await card();
    expect(body).toContain('the last 5 of 7 messages');
    expect(body).not.toContain('text number 2');
    expect(body).toContain('text number 7');
  });
});
