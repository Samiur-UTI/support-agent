import { execFileSync, fork, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { migrate } from '../kill/built.ts';
import { Browser } from '../support/browser.ts';
import { OWNER_URL, ROLE_SECRET, urlFor } from '../support/config.ts';
import type { How } from './stands.ts';

/**
 * Many customers write at the same moment, and something may break meanwhile. Then the whole result is compared with what
 * each customer asked for. The outside services are stand-ins (stands.ts), so the test can switch them off.
 *   npm run test:storm -- --count 10000                  everything works
 *   npm run test:storm -- --count 1000 --break model-silent   one of: model-error, model-silent, pay-error, pay-silent, app, database
 * --copies 2 starts two copies of the app. --rate N: model calls per minute. "database" needs STORM_DB_CONTAINER, a container of its own.
 */
const option = (name: string, other: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]!; };
const COUNT = Number(option('count', '10000'));
const COPIES = Number(option('copies', '1'));
const RATE = Number(option('rate', '6000'));
const BREAK = option('break', 'nothing');
const BREAK_AFTER_MS = Number(option('after', '1500'));
const BROKEN_MS = Number(option('for', '15000'));
const LIMIT_MS = Number(option('limit', '240')) * 1_000;
const { saveAccounts } = (await import(new URL('../../dist/staff/accounts.js', import.meta.url).href)) as typeof import('../../src/staff/accounts.js');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const problems = new Map<string, string[]>();
const problem = (what: string, example = '') => { problems.set(what, [...(problems.get(what) ?? []), example]); };

// ---------- the customers ----------

type Kind = keyof typeof KINDS;
interface Wanted { orders: { total: number; qty?: number; status: string; payment?: string; refund?: 'awaiting_approval' }[]; says: (ids: string[], stranger: string) => string; brand: Brand;
  /** What must be true at the end. A list has one entry per order. Without it, nothing may change. */
  /** An older message that arrives after `says`. It must not change anything. */
  older?: (ids: string[]) => string; reply?: RegExp;
  cancelled?: boolean[]; refund?: ('confirmed' | 'awaiting_approval' | null)[]; times?: number }
type Brand = 'aurora' | 'bytekart' | 'greenleaf';
/** In every hundred customers, this many of each kind. */
const KINDS = {
  'part of an order: refund': { share: 5, brand: 'aurora', orders: [{ total: 4350, qty: 3, status: 'delivered' }], says: ([a]) => `Please refund only 1 of the 3 items in ${a}, it is torn` },
  'part of an order: cancel': { share: 5, brand: 'bytekart', orders: [{ total: 1800, qty: 3, status: 'placed' }], says: ([a]) => `Please cancel only 1 of the 3 items in ${a}` },
  'several orders, two named': { share: 5, brand: 'aurora', orders: [1450, 1450, 1450].map((total) => ({ total, status: 'delivered' })), says: ([a, b]) => `Please refund ${a} and ${b}, both are damaged`, reply: /one message for each order/ },
  'only a part, then an older full cancel arrives': { share: 5, brand: 'bytekart', orders: [{ total: 1800, qty: 3, status: 'placed' }], says: ([a]) => `Please cancel only 1 of the 3 items in ${a}`, older: ([a]) => `Please cancel ${a}` },
  'several orders, one named': { share: 5, brand: 'aurora', orders: [1450, 1450, 1450].map((total) => ({ total, status: 'delivered' })), says: ([, b]) => `I have three orders. Please refund ${b}, it is damaged`, refund: [null, 'awaiting_approval', null] },
  'full refund': { share: 10, brand: 'aurora', orders: [{ total: 2900, status: 'delivered' }], says: ([a]) => `Please refund ${a}, it came damaged`, refund: ['awaiting_approval'] },
  'small cancel': { share: 8, brand: 'bytekart', orders: [{ total: 1600, status: 'placed' }], says: ([a]) => `Please cancel ${a}`, cancelled: [true], refund: ['confirmed'] },
  'small cancel, sent twice': { share: 10, times: 2, brand: 'bytekart', orders: [{ total: 1600, status: 'placed' }], says: ([a]) => `Please cancel ${a}`, cancelled: [true], refund: ['confirmed'] },
  'large cancel': { share: 8, brand: 'bytekart', orders: [{ total: 4800, status: 'placed' }], says: ([a]) => `Please cancel ${a}`, cancelled: [true], refund: ['awaiting_approval'] },
  'cash cancel': { share: 8, brand: 'greenleaf', orders: [{ total: 820, status: 'placed', payment: 'COD' }], says: ([a]) => `Please cancel ${a}`, cancelled: [true] },
  'refund asked again': { share: 5, brand: 'aurora', orders: [{ total: 2900, status: 'delivered', refund: 'awaiting_approval' }], says: ([a]) => `Please refund ${a}, it came damaged`, refund: ['awaiting_approval'] },
  "someone else's order": { share: 5, brand: 'bytekart', orders: [{ total: 1600, status: 'placed' }], says: (_, stranger) => `Please cancel ${stranger}`, reply: /no such order/i },
  question: { share: 21, brand: 'greenleaf', orders: [{ total: 820, status: 'placed', payment: 'COD' }], says: ([a]) => `What is the status of ${a}?`, reply: /ORD-\d+/ },
} satisfies Record<string, Wanted & { share: number }>;
const wantedOf = (kind: Kind): Wanted => KINDS[kind];
const KEYS = { aurora: 'a', bytekart: 'b', greenleaf: 'g' };
interface Job { n: number; kind: Kind; brand: Brand; phone: string; ids: string[]; eventId: string; text: string; answers: { http: number; ms: number; reply: string }[]; tries: number }

function makeJobs(): Job[] {
  const mix = (Object.keys(KINDS) as Kind[]).flatMap((kind) => Array<Kind>(KINDS[kind].share).fill(kind));
  return Array.from({ length: COUNT }, (_, i) => {
    const kind = mix[(i * 37) % 100]!; // spread, so the kinds arrive mixed
    const w = wantedOf(kind);
    const id = (k: number, at = i) => `ORD-${6_000_000 + at * 3 + k}`;
    const ids = w.orders.map((_, k) => id(k));
    return { n: i, kind, brand: w.brand, phone: `+88010${String(i).padStart(8, '0')}`, ids, eventId: `storm-${i}`, text: w.says(ids, id(0, (i + 100) % COUNT)), answers: [], tries: 0 };
  });
}

// ---------- the app and what is around it ----------

const children = new Set<ChildProcess>();
process.on('exit', () => { for (const c of children) c.kill('SIGKILL'); });
const stands = fork(fileURLToPath(new URL('./stands.ts', import.meta.url)));
children.add(stands);
const [{ port }] = (await once(stands, 'message')) as [{ port: number }];
async function tell<T>(message: { set?: Partial<How>; ask?: 'seen' | 'paid' }): Promise<T> {
  const answer = once(stands, 'message') as Promise<[{ reply: T }]>;
  stands.send(message);
  return (await answer)[0].reply;
}
await tell({ set: { modelPerMinute: RATE } });

const name = `storm_test_${randomBytes(4).toString('hex')}`;
const admin = new Client({ connectionString: OWNER_URL });
admin.on('error', () => {}); // the "database" part kills it on purpose
await admin.connect();
await admin.query(`create database ${name}`);
await migrate(urlFor(name), ROLE_SECRET);
async function rows<T extends object>(sql: string, values: unknown[] = []): Promise<T[]> {
  for (let left = 60; ; left -= 1) {
    const db = new Client({ connectionString: urlFor(name) });
    db.on('error', () => {});
    try { await db.connect(); return (await db.query<T>(sql, values)).rows; } catch (e) { if (!left) throw e; await sleep(500); } finally { await db.end().catch(() => {}); }
  }
}

interface Copy { url: string; child: ChildProcess }
const copies: Copy[] = [];
const log: string[] = [];
let memory = 0;
async function startCopy(): Promise<Copy> {
  const at = new URL(OWNER_URL);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./app.ts', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, LOAD_MODEL: `http://127.0.0.1:${port}/model`, LOAD_MEMORY: '1', MESSAGES_PER_MINUTE: String(Math.floor(RATE * 0.8)), APP_COPIES: String(COPIES),
      BRAND_KEY_AURORA: 'a', BRAND_KEY_BYTEKART: 'b', BRAND_KEY_GREENLEAF: 'g', PAYMENTS_URL: `http://127.0.0.1:${port}`, PROBE_KEY: 'p',
      DB_ROLE_SECRET: ROLE_SECRET, DB_HOST: at.hostname, DB_PORT: at.port, DB_NAME: name, STAFF_COOKIE_SECURE: 'false',
    },
  });
  children.add(child);
  createInterface({ input: child.stderr! }).on('line', (l) => { if (l.startsWith('MEMORY ')) memory = Math.max(memory, Number(l.slice(7))); else log.push(l); });
  const url = await new Promise<string>((r, no) => {
    createInterface({ input: child.stdout! }).once('line', r);
    child.once('exit', () => no(new Error(`The app stopped: ${log.slice(-5).join('\n')}`)));
  });
  return { url, child };
}

// ---------- sending ----------

/** What a chat platform does: it sends to any copy, and sends again when the answer is not 200 or 202. */
let turn = 0;
async function once_(job: Job, older: string | undefined): Promise<number> {
  const copy = copies[(turn += 1) % copies.length]!;
  const started = Date.now();
  let answer = { http: 0, reply: '' };
  try {
    const res = await fetch(`${copy.url}/webhook`, {
      method: 'POST', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', 'x-brand-key': KEYS[job.brand] },
      body: JSON.stringify({ event_id: older ? `${job.eventId}-older` : job.eventId, tenant: job.brand, from: job.phone, seq: older ? 1 : 2, sent_at: older ? OLDER_AT : SENT_AT, text: older ?? job.text }),
    });
    answer = { http: res.status, reply: ((await res.json()) as { reply?: string }).reply ?? '' };
  } catch { /* no answer: 0 */ }
  job.answers.push({ ...answer, ms: Date.now() - started });
  return answer.http;
}
const SENT_AT = new Date().toISOString();
const OLDER_AT = new Date(Date.now() - 60_000).toISOString();
async function deliver(job: Job, older?: string): Promise<void> {
  for (; job.tries < 40; await sleep(1_000 + Math.random() * 2_000)) {
    job.tries += 1;
    const http = await once_(job, older);
    if (http === 200 || http === 202) {
      const then = older ? undefined : wantedOf(job.kind).older?.(job.ids);
      return then ? deliver(job, then) : undefined;
    }
  }
  problem('never accepted, although it was sent 40 times', job.eventId);
}

async function breakSomething(): Promise<void> {
  if (BREAK === 'nothing') return;
  await sleep(BREAK_AFTER_MS);
  const [what, how] = BREAK.split('-') as [string, 'error' | 'silent' | undefined];
  console.log(`-- ${BREAK} breaks for ${BROKEN_MS / 1_000} s`);
  if (what === 'model' || what === 'pay') {
    await tell({ set: { [what]: how } });
    await sleep(BROKEN_MS);
    await tell({ set: { [what]: 'ok' } });
  } else if (what === 'app') {
    const old = copies[0]!;
    old.child.kill('SIGKILL');
    await sleep(COPIES > 1 ? BROKEN_MS : 3_000); // a host starts it again after some seconds
    copies[0] = await startCopy();
  } else if (what === 'database') {
    const container = process.env.STORM_DB_CONTAINER;
    if (!container) throw new Error('Set STORM_DB_CONTAINER to a container that only this test uses');
    execFileSync('docker', ['kill', container]);
    await sleep(BROKEN_MS);
    execFileSync('docker', ['start', container]);
  }
  console.log(`-- ${BREAK} works again`);
}

// ---------- the storm ----------

const jobs = makeJobs();
await rows(`insert into orders (brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, raw)
  select brand, id, phone, item, qty, total, (now() at time zone 'Asia/Dhaka')::date, status, payment, '{}'
    from jsonb_to_recordset($1) as j(brand text, id text, phone text, item text, qty int, total int, status text, payment text)`,
[JSON.stringify(jobs.flatMap((j) => wantedOf(j.kind).orders.map((o, k) => ({ brand: j.brand, id: j.ids[k], phone: j.phone, item: { aurora: 'Cotton kurti', bytekart: 'Power bank', greenleaf: 'Honey 500g' }[j.brand], qty: 1, payment: 'bKash', ...o }))))]);
await rows(`insert into refunds (brand, order_id, phone, amount_bdt, state, reason, needs_person, language)
  select brand, order_id, phone, total_bdt, 'awaiting_approval', 'earlier', true, 'english' from orders where order_id = any($1)`,
[jobs.filter((j) => j.kind === 'refund asked again').map((j) => j.ids[0])]);
const PASSWORD = randomBytes(12).toString('hex');
await saveAccounts(urlFor(name), [{ username: 'staff', brand: 'aurora', password: PASSWORD }]);
const [{ wal: walBefore }] = (await rows<{ wal: string }>('select pg_current_wal_lsn()::text as wal')) as [{ wal: string }];
for (let i = 0; i < COPIES; i += 1) copies.push(await startCopy());

const startedAt = Date.now();
const breaking = breakSomething();
await Promise.all(jobs.flatMap((j) => Array.from({ length: wantedOf(j.kind).times ?? 1 }, () => deliver(j))));
const acceptedAfter = Date.now() - startedAt;
const first = jobs.map((j) => j.answers[0]!);
const times = first.map((a) => a.ms).sort((a, b) => a - b);
const http = new Map<number, number>();
for (const a of jobs.flatMap((j) => j.answers)) http.set(a.http, (http.get(a.http) ?? 0) + 1);
console.log(`${COUNT} customers, ${COPIES} app, ${RATE} model calls a minute, broken: ${BREAK}`);
console.log(`Every message accepted after ${(acceptedAfter / 1_000).toFixed(1)} s. First try: median ${times[times.length >> 1]} ms, 95% ${times[Math.floor(times.length * 0.95)]} ms, slowest ${times.at(-1)} ms`);
console.log(`Answers by status, 0 = no answer: ${[...http].map(([k, n]) => `${k}: ${n}`).join(', ')}. Sent more than once because of an error: ${jobs.filter((j) => j.tries > (wantedOf(j.kind).times ?? (wantedOf(j.kind).older ? 2 : 1))).length}`);
await breaking;

/** Waits until nothing moves any more. */
async function until(sql: string): Promise<number> {
  for (const end = startedAt + LIMIT_MS; ; await sleep(1_000)) {
    const [{ n }] = (await rows<{ n: number }>(sql)) as [{ n: number }];
    if (!n || Date.now() > end) return n;
  }
}
const unanswered = await until(`select count(*)::int as n from messages where state <> 'done'`);
const answeredAfter = Date.now() - startedAt;
const unpaid = await until(`select count(*)::int as n from refunds where state in ('ready', 'sending', 'unknown')`);
if (unanswered) problem(`${unanswered} messages have no answer after ${LIMIT_MS / 1_000} s`);
if (unpaid) problem(`${unpaid} refunds are not finished after ${LIMIT_MS / 1_000} s`);
console.log(`Every message answered after ${(answeredAfter / 1_000).toFixed(1)} s, every automatic refund finished after ${((Date.now() - startedAt) / 1_000).toFixed(1)} s`);

// ---------- is every single result right? ----------

const orders = new Map((await rows<{ order_id: string; status: string }>('select order_id, status from orders')).map((o) => [o.order_id, o.status]));
const refunds = new Map((await rows<{ order_id: string; state: string; amount_bdt: number }>('select order_id, state, amount_bdt from refunds')).map((r) => [r.order_id, r]));
const tasks = new Set((await rows<{ phone: string }>('select distinct phone from tasks')).map((t) => t.phone));
const saved = new Map((await rows<{ event_id: string; reply: string | null; model: string | null }>('select event_id, reply, model from messages')).map((m) => [m.event_id, m]));
const late = new Map((await rows<{ event_id: string; n: number; body: string }>(`select event_id, count(*)::int as n, max(body) as body from outbox where kind = 'late_answer' group by event_id`)).map((o) => [o.event_id, o]));
const paid = await tell<{ order_id: string; amount_bdt: number }[]>({ ask: 'paid' });
const payments = new Map<string, number[]>();
for (const p of paid) payments.set(p.order_id, [...(payments.get(p.order_id) ?? []), p.amount_bdt]);

const table = new Map<Kind, { right: number; person: number; wrong: number }>();
for (const j of jobs) {
  const w = wantedOf(j.kind);
  const line = table.get(j.kind) ?? { right: 0, person: 0, wrong: 0 };
  table.set(j.kind, line);
  const before = w.orders.map((o) => ({ cancelled: false, refund: o.refund ?? null }));
  const now = j.ids.map((id) => ({ cancelled: orders.get(id) === 'cancelled', refund: refunds.get(id)?.state ?? null }));
  const goal = w.orders.map((o, k) => ({ cancelled: w.cancelled?.[k] ?? false, refund: w.refund ? w.refund[k]! : (o.refund ?? null) }));
  const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);
  const moneyWrong = j.ids.some((id, k) => (payments.get(id)?.length ?? 0) !== (goal[k]!.refund === 'confirmed' && now[k]!.refund === 'confirmed' ? 1 : 0)
    || (payments.get(id)?.some((amount) => amount !== w.orders[k]!.total) ?? false));
  const m = saved.get(j.eventId);
  if (!m?.reply) problem('accepted, but not saved or not answered', j.eventId);
  if (w.older && !saved.get(`${j.eventId}-older`)?.reply) problem('the older message has no answer', j.eventId);
  if (w.reply && m?.reply && m.model !== 'rules' && !w.reply.test(m.reply)) problem(`wrong reply: ${j.kind}`, m.reply);
  // Someone who only got "we have your message" must get the answer later, exactly once.
  const onlyHolding = j.answers.every((a) => a.http !== 200);
  if (m?.reply && onlyHolding && !(late.get(j.eventId)?.n === 1 && late.get(j.eventId)?.body === m.reply)) problem('got a holding text, but the answer is not waiting to be sent', j.eventId);
  if (w.cancelled || !(j.kind.includes('part') || same(goal, before)) ? same(now, goal) && !moneyWrong : same(now, goal) && !moneyWrong && !j.kind.includes('part')) line.right += 1;
  else if (same(now, before) && !moneyWrong && tasks.has(j.phone)) line.person += 1;
  // The provider was away for too long: the app stops trying, and the refund waits for a person on the staff page.
  else if (!moneyWrong && same(now.map((o) => ({ ...o, refund: o.refund === 'needs_review' ? 'confirmed' : o.refund })), goal)) line.person += 1;
  else { line.wrong += 1; if (!unanswered && !unpaid) problem(`wrong result: ${j.kind}`, `${j.text} -> ${JSON.stringify(now)}, paid ${j.ids.map((id) => payments.get(id) ?? 0)}`); }
}
console.log('\nkind | right, by the app | nothing changed, a person has it | WRONG');
for (const [kind, l] of table) console.log(`${kind} | ${l.right} | ${l.person} | ${l.wrong}`);
// When nothing is broken, only the partial wishes may go to a person.
if (BREAK === 'nothing') for (const [kind, l] of table) if (l.person && !kind.includes('part')) problem(`the app gave its own work to a person: ${kind}`);
const twice = [...payments.values()].filter((p) => p.length > 1).length;
if (twice) problem(`${twice} orders were paid twice`);
const seen = await tell<Record<string, number>>({ ask: 'seen' });
const [{ rules }] = (await rows<{ rules: number }>(`select count(*)::int as rules from messages where model = 'rules'`)) as [{ rules: number }];
const [{ open }] = (await rows<{ open: number }>(`select count(*)::int as open from tasks where state = 'open'`)) as [{ open: number }];
console.log(`\nPaid twice: ${twice}. Payments: ${paid.length}. Tasks for staff: ${open}. Read without the model: ${rules}. Model: ${JSON.stringify(seen)}. Most memory: ${memory} MB`);
const [disk] = await rows<{ db: number; wal: number }>(`select round(pg_database_size(current_database()) / 1048576.0)::int as db, round(pg_wal_lsn_diff(pg_current_wal_lsn(), $1::pg_lsn) / 1048576.0)::int as wal`, [walBefore]);
const staff = new Browser(copies[0]!.url);
await staff.logIn('staff', PASSWORD);
const opened = Date.now();
const page = await staff.get('/staff');
console.log(`Database ${disk!.db} MB, written to its log ${disk!.wal} MB. First staff page: ${Date.now() - opened} ms, ${Math.round(page.body.length / 1024)} KB, ${/Refunds \((\d+)\)/.exec(page.body)?.[1]} refunds waiting`);
const lines = new Map<string, number>();
for (const l of log) { const k = l.replace(/\d+/g, 'N').slice(0, 160); lines.set(k, (lines.get(k) ?? 0) + 1); }
for (const [l, n] of [...lines].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`app log, ${n} x ${l}`);
for (const [what, list] of problems) console.log(`PROBLEM ${what}${list[0] ? ` (${list.length} times, for example: ${list[0]})` : ''}`);
console.log(problems.size ? 'FAILED' : 'PASSED');

for (const c of children) c.kill('SIGKILL');
const end = new Client({ connectionString: OWNER_URL });
await end.connect();
await end.query(`drop database ${name} with (force)`);
await end.end();
process.exit(problems.size ? 1 : 0);
