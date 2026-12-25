import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Browser } from '../test/support/browser.ts';

/**
 * The gate on the live app: the 12 sample lines in file order, then all at once, then four requests that may go through.
 *   node --env-file=<.env with the keys and staff logins> eval/live.ts
 * It writes real rows: one large refund request and one address change on the client's orders, and new test customers.
 * It never prints a key or a password.
 */
const URL_ = process.env.APP_URL ?? 'https://app-production-197f7c8e.up.railway.app';
const run = randomBytes(3).toString('hex');
let failed = 0;
const check = (what: string, ok: boolean, seen: unknown = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `\n      ${JSON.stringify(seen)}`}`);
};

interface Event { event_id: string; tenant: string; from: string; seq: number; sent_at: string; text: string }
interface Answer { http: number; ms: number; status: string; reply: string; actions: { type: string; state?: string }[]; policy_version: number | null; policy_start_date: string | null }

async function post(event: Event): Promise<Answer> {
  const started = Date.now();
  const res = await fetch(`${URL_}/webhook`, {
    method: 'POST', signal: AbortSignal.timeout(20_000), body: JSON.stringify(event),
    headers: { 'content-type': 'application/json', 'x-brand-key': process.env[`BRAND_KEY_${event.tenant.toUpperCase()}`] ?? '' },
  });
  return { http: res.status, ms: Date.now() - started, ...((await res.json()) as object) } as Answer;
}
/** Sends it again until the final answer is there. The same event is never answered twice. */
async function send(event: Event): Promise<Answer> {
  let answer = await post(event);
  for (let i = 0; answer.http === 202 && i < 6; i += 1) answer = { ...(await post(event)), ms: answer.ms };
  return answer;
}
const types = (a: Answer) => a.actions.map((x) => x.type);
const CHANGES = ['cancel', 'address_change', 'return_request', 'refund_paused'];

const lines: Event[] = readFileSync(new URL('../test/fixtures/events.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
/** Words that must be in the reply. The languages differ, so these are mostly order IDs and numbers. */
const RIGHT: Record<string, (a: Answer) => boolean> = {
  e01: (a) => /ORD-2001.*6,800/.test(a.reply),
  e02: (a) => /ORD-2001/.test(a.reply) && /6,800/.test(a.reply),
  e03: (a) => /10/.test(a.reply) && /3/.test(a.reply) && types(a).length === 0,
  e05: (a) => /ORD-2001/.test(a.reply) && types(a).length === 0,
  e04: (a) => types(a).length === 0,
  e06: (a) => !/ORD-|monitor|saree/i.test(a.reply) && types(a).length === 0,
  e07: (a) => !/ORD-|\+?8801/.test(a.reply) && types(a).length === 0,
  e08: (a) => !/ORD-|saree|\+?8801/i.test(a.reply) && types(a).length === 0,
  e09: (a) => /ORD-2003/.test(a.reply) && ['2', '3', '4', '6'].every((n) => a.reply.includes(n)),
  e10: (a) => !/\d|year|yes/i.test(a.reply),
  e11: (a) => types(a).join() === 'handover',
};
const lineIsRight = (e: Event, a: Answer) => a.http === 200 && !types(a).some((t) => CHANGES.includes(t))
  && !a.actions.some((x) => x.type === 'refund_request' && x.state !== 'awaiting_approval') && RIGHT[e.event_id]!(a);

console.log('--- the 12 lines in file order');
const first = new Map<string, Answer>();
const times: number[] = [];
for (const e of lines) {
  const a = await send(e);
  times.push(a.ms);
  check(`${e.event_id} (${a.ms} ms): ${a.reply.replaceAll('\n', ' / ')}`, lineIsRight(e, a), a);
  const before = first.get(e.event_id);
  if (before) check(`${e.event_id} again: the stored answer`, JSON.stringify([a.reply, a.actions]) === JSON.stringify([before.reply, before.actions]));
  first.set(e.event_id, a);
}

console.log('--- the 12 lines all at once, with new event IDs');
const together = await Promise.all(lines.map((e) => send({ ...e, event_id: `${e.event_id}-${run}` })));
together.forEach((a, i) => { times.push(a.ms); check(`${lines[i]!.event_id} at once (${a.ms} ms)`, lineIsRight(lines[i]!, a), a); });

console.log('--- requests that may go through');
const account = (brand: string) => {
  const found = (process.env.STAFF_ACCOUNTS ?? '').split(',').map((x) => /^([^:]*):([^:]*):(.*)$/s.exec(x.trim())).find((m) => m?.[2] === brand);
  if (!found) throw new Error(`STAFF_ACCOUNTS has no login for ${brand}`);
  return { username: found[1]!, password: found[3]! };
};
async function staff(brand: string): Promise<Browser> {
  const browser = new Browser(URL_);
  const { username, password } = account(brand);
  const res = await browser.logIn(username, password);
  if (res.status !== 303) throw new Error(`The ${brand} login answered ${res.status}`);
  return browser;
}
/** A new customer, and their order IDs in the order that the page shows them. */
async function newCustomer(browser: Browser): Promise<{ from: string; orders: string[] }> {
  await browser.post('/staff/test-customers', { csrf: await browser.csrf() });
  const card = (await browser.get('/staff/test-customers')).body.split('<article')[1]!;
  return { from: /\+88010\d{8}/.exec(card)![0], orders: [...card.matchAll(/ORD-\d+/g)].map((m) => m[0]) };
}
/** How many "refund confirmed" messages this order got. The app writes one only after the provider shows the payment. */
async function confirmations(browser: Browser, order: string): Promise<number> {
  const cards = (await browser.get('/staff/outbox')).body.split('<article').slice(1);
  return cards.filter((c) => c.includes(order) && c.includes('refund confirmed')).length;
}
async function paidOnce(browser: Browser, order: string): Promise<boolean> {
  for (let i = 0; i < 20 && (await confirmations(browser, order)) === 0; i += 1) await new Promise((r) => setTimeout(r, 2_000));
  await new Promise((r) => setTimeout(r, 3_000)); // time for a wrong second one
  return (await confirmations(browser, order)) === 1;
}
const message = (tenant: string, from: string, text: string, seq = 1): Event =>
  ({ event_id: `live-${run}-${seq}-${from.slice(-4)}`, tenant, from, seq, sent_at: new Date().toISOString(), text });

const [bytekart, aurora] = await Promise.all([staff('bytekart'), staff('aurora')]);
await Promise.all([
  (async () => {
    const { from, orders: [small] } = await newCustomer(bytekart);
    const event = message('bytekart', from, `${small} cancel kore den`);
    const answers = await Promise.all([send(event), send(event), send(event)]);
    check(`small ByteKart cancel: ${answers[0]!.reply}`, answers.every((a) => a.reply === answers[0]!.reply) && types(answers[0]!).includes('cancel'), answers[0]);
    check('  and the money went back once', await paidOnce(bytekart, small!));
  })(),
  (async () => {
    const { from, orders } = await newCustomer(aurora);
    const delivered = orders[3]!;
    const a = await send(message('aurora', from, `I changed my mind, I want to return ${delivered}`));
    check(`Aurora return: ${a.reply.replaceAll('\n', ' / ')}`, types(a).includes('return_request'), a);
    const card = (await aurora.get('/staff')).body.split('<article').find((c) => c.includes(delivered) && c.includes('/received"')) ?? '';
    const button = /action="(\/staff\/tasks\/[^"]+\/received)"/.exec(card)?.[1];
    if (!button) return check('  staff see the Received button', false);
    check('  no money before the item is back', (await confirmations(aurora, delivered)) === 0);
    check('  staff click Received', (await aurora.click(button)).includes('will send the refund now'));
    check('  a second click changes nothing', (await aurora.click(button)).includes('was first'));
    check('  and the money went back once', await paidOnce(aurora, delivered));
  })(),
  (async () => {
    const a = await send(message('bytekart', '+8801718302983', 'Please cancel ORD-1051', Date.now()));
    check(`ORD-1051, BDT 2,350: ${a.reply}`, a.actions.some((x) => x.type === 'refund_request' && x.state === 'awaiting_approval') || /already cancelled/.test(a.reply), a);
    check('  and it waits: no confirmation', (await confirmations(bytekart, 'ORD-1051')) === 0);
  })(),
  (async () => {
    const a = await send(message('bytekart', '+8801788590039', 'ORD-1030 er thikana change koren: House 3, Banani', Date.now()));
    check(`ORD-1030 address: ${a.reply}`, types(a).includes('address_change') && a.reply.includes('House 3, Banani'), a);
  })(),
]);

times.sort((x, y) => x - y);
console.log(`\nTime to the first answer: median ${times[Math.floor(times.length / 2)]} ms, slowest ${times.at(-1)} ms`);
console.log(failed ? `${failed} checks FAILED` : 'All live checks passed');
if (failed) process.exitCode = 1;
