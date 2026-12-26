import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { migrate } from '../kill/built.ts';
import { Browser } from '../support/browser.ts';
import { OWNER_URL, ROLE_SECRET, urlFor } from '../support/config.ts';
import { startRealMock } from '../support/provider.ts';
import { markdown } from './report.ts';

/**
 * The load test: the compiled app in its own process, a real Postgres and the client's own payment mock.
 *   npm run test:load              a stand-in for the model, all four parts
 *   npm run test:load -- --real    the real model for parts 1 to 3 (about 100 calls), and the stand-in for the rest. Writes docs/load-test-report.md
 */
const { saveAccounts } = (await import(new URL('../../dist/staff/accounts.js', import.meta.url).href)) as typeof import('../../src/staff/accounts.js');
const real = process.argv.includes('--real');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const problems: string[] = [];
/** How often each line is in the list. */
function tally(lines: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}
const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };

async function admin(sql: string): Promise<void> {
  const db = new Client({ connectionString: OWNER_URL });
  await db.connect();
  try { await db.query(sql); } finally { await db.end(); }
}

// ---------- one app with its own database and provider ----------

const PASSWORD = randomBytes(12).toString('hex');
async function start(model: 'real' | 'stand-in') {
  const name = `load_test_${randomBytes(4).toString('hex')}`;
  await admin(`create database ${name}`);
  await migrate(urlFor(name), ROLE_SECRET);
  await saveAccounts(urlFor(name), [{ username: 'first', brand: 'bytekart', password: PASSWORD }, { username: 'second', brand: 'bytekart', password: PASSWORD }]);
  const owner = new Client({ connectionString: urlFor(name) });
  await owner.connect();
  const mock = await startRealMock();
  const at = new URL(OWNER_URL);
  const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, ...env } = process.env;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./app.ts', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...env, ...(model === 'real' && { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN }), LOAD_MODEL: model,
      ...(model === 'stand-in' && { MESSAGES_PER_MINUTE: '100000' }), // the stand-in has no limit, so this measures the app
      BRAND_KEY_AURORA: 'a', BRAND_KEY_BYTEKART: 'b', BRAND_KEY_GREENLEAF: 'g', PAYMENTS_URL: mock.url, PROBE_KEY: 'p',
      DB_ROLE_SECRET: ROLE_SECRET, DB_HOST: at.hostname, DB_PORT: at.port, DB_NAME: name, STAFF_COOKIE_SECURE: 'false',
    },
  });
  const log: string[] = [];
  createInterface({ input: child.stderr! }).on('line', (l) => log.push(l));
  const url = await new Promise<string>((r, no) => {
    createInterface({ input: child.stdout! }).once('line', r);
    child.once('exit', () => no(new Error(`The app stopped: ${log.join('\n')}`)));
  });
  return {
    url, name, owner, mock, log,
    rows: async <T extends object>(sql: string, values: unknown[] = []) => (await owner.query<T>(sql, values)).rows,
    close: async () => { child.kill(); await mock.stop(); await owner.end(); await admin(`drop database ${name} with (force)`); },
  };
}
type Place = Awaited<ReturnType<typeof start>>;

// ---------- messages ----------

const KEYS = { bytekart: 'b', greenleaf: 'g' };
type Kind = 'small cancel' | 'large cancel' | 'cash cancel' | 'address' | 'status';
interface Job { kind: Kind; brand: keyof typeof KEYS; phone: string; order: string; eventId: string; text: string }
const SENT_AT = new Date().toISOString(); // copies must be equal
let made = 0;

/** New customers, each with one order of today and one message. In every ten: 2 small, 2 large and 2 cash cancels, 1 address, 3 questions. */
async function newJobs({ owner }: Place, count: number, only?: Kind): Promise<Job[]> {
  const mix: Kind[] = ['small cancel', 'large cancel', 'cash cancel', 'address', 'status', 'small cancel', 'large cancel', 'cash cancel', 'status', 'status'];
  const jobs = Array.from({ length: count }, (_, i): Job => {
    const n = (made += 1);
    const kind = only ?? mix[i % 10]!;
    const order = `ORD-${5_000_000 + n}`;
    const text = { address: `Please change the address of ${order} to House ${n}, Road 5, Banani`, status: `What is the status of ${order}?` }[kind as 'status'] ?? `Please cancel ${order}`;
    return { kind, brand: kind === 'cash cancel' ? 'greenleaf' : 'bytekart', phone: `+88010${String(n).padStart(8, '0')}`, order, eventId: `load-${n}`, text };
  });
  await owner.query(`
    insert into orders (brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, raw)
    select brand, "order", phone, case when brand = 'greenleaf' then 'Honey 500g' else 'Power bank' end, 1,
           case when kind = 'large cancel' then 4800 else 1600 end, (now() at time zone 'Asia/Dhaka')::date, 'placed',
           case when kind = 'cash cancel' then 'COD' else 'bKash' end, '{}'
      from jsonb_to_recordset($1) as j(kind text, brand text, phone text, "order" text)`, [JSON.stringify(jobs)]);
  return jobs;
}

interface Answer { http: number; ms: number; reply: string; raw: string }
async function send({ url }: Place, j: Job): Promise<Answer> {
  const started = Date.now();
  try {
    const res = await fetch(`${url}/webhook`, {
      method: 'POST', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json', 'x-brand-key': KEYS[j.brand] },
      body: JSON.stringify({ event_id: j.eventId, tenant: j.brand, from: j.phone, seq: 1, sent_at: SENT_AT, text: j.text }),
    });
    const raw = await res.text();
    return { http: res.status, ms: Date.now() - started, reply: (JSON.parse(raw) as { reply?: string }).reply ?? '', raw };
  } catch (e) {
    return { http: 0, ms: Date.now() - started, reply: '', raw: (e as Error).message };
  }
}

export interface Burst { name: string; requests: number; answered: number; held: number; errors: number; median: number; p95: number; slowest: number; connections: number }

/** Sends everything at the same moment, and watches how many database connections the app uses. */
async function burst(place: Place, name: string, jobs: Job[], copies = 1): Promise<Burst> {
  let connections = 0;
  let busy = true;
  const watch = (async () => {
    while (busy) {
      const [now] = await place.rows<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and usename like 'app_%'`);
      connections = Math.max(connections, now!.n);
      await sleep(100);
    }
  })();
  const answers = await Promise.all(jobs.map((j) => Promise.all(Array.from({ length: copies }, () => send(place, j)))));
  busy = false;
  await watch;

  for (const [i, group] of answers.entries()) {
    const j = jobs[i]!;
    const done = group.filter((a) => a.http === 200);
    check(new Set(done.map((a) => a.raw)).size <= 1, `${name}: the copies of ${j.eventId} got different answers`);
    // Everyone is a different customer here, so any other order ID would be someone else's.
    for (const a of done) check((a.reply.match(/ORD-\d+/g) ?? []).every((id) => id === j.order), `${name}: ${j.order} got a reply about another order: ${a.reply}`);
  }
  const all = answers.flat();
  const times = all.map((a) => a.ms).sort((a, b) => a - b);
  const count = (http: number) => all.filter((a) => a.http === http).length;
  const result = {
    name, requests: all.length, answered: count(200), held: count(202), errors: all.length - count(200) - count(202),
    median: times[Math.floor(times.length / 2)]!, p95: times[Math.floor(times.length * 0.95)]!, slowest: times.at(-1)!, connections,
  };
  console.log(`${name}: ${result.answered} answered, ${result.held} holding texts, ${result.errors} errors; median ${result.median} ms, 95% ${result.p95} ms, slowest ${result.slowest} ms; ${connections} connections`);
  for (const [what, n] of tally(all.filter((a) => a.http !== 200 && a.http !== 202).map((a) => `${a.http} ${a.raw}`))) console.log(`   ${n} x ${what}`);
  return result;
}

async function until(place: Place, sql: string, limitMs: number, what: string): Promise<void> {
  for (const end = Date.now() + limitMs; Date.now() < end; await sleep(250)) if (!(await place.rows(sql)).length) return;
  problems.push(`${what} after ${limitMs / 1_000} s`);
}

// ---------- two approvers ----------

export interface Approvals { refunds: number; oneWinner: number }
async function approveTwice(place: Place): Promise<Approvals> {
  const [first, second] = [new Browser(place.url), new Browser(place.url)];
  for (const [b, name] of [[first, 'first'], [second, 'second']] as const) if ((await b.logIn(name, PASSWORD)).status !== 303) throw new Error('login failed');
  const csrf = [await first.csrf(), await second.csrf()];
  const waiting = await place.rows<{ order_id: string }>(`select order_id from refunds where state = 'awaiting_approval'`);
  // All refunds and both people at the same moment. The notice belongs to one browser, so who won is read from the database.
  const clicks = await Promise.all(waiting.flatMap(({ order_id: id }) => [first, second].map((b, i) => b.post(`/staff/refunds/${id}/approve`, { csrf: csrf[i]! }))));
  check(clicks.every((c) => c.status === 303), `a click on Approve failed: ${clicks.map((c) => c.status).join()}`);
  const won = await place.rows<{ n: number }>(`
    select count(a.*)::int as n from refunds r left join audit a on (a.brand, a.order_id, a.action) = (r.brand, r.order_id, 'refund_approved')
     where r.order_id = any($1) group by r.order_id`, [waiting.map((w) => w.order_id)]);
  const oneWinner = won.filter((w) => w.n === 1).length;
  check(waiting.length > 0 && oneWinner === waiting.length, `only ${oneWinner} of ${waiting.length} refunds have exactly one approval`);
  console.log(`Two approvers: ${waiting.length} refunds, ${clicks.length} clicks at once, ${oneWinner} refunds with exactly one approval`);
  return { refunds: waiting.length, oneWinner };
}

// ---------- the end ----------

async function checkLate(place: Place): Promise<void> {
  // A customer who got a holding text must get the real answer later, once.
  const [late] = await place.rows<{ missing: number }>(`
    select count(*)::int as missing from messages m where holding_sent_at is not null
       and (select count(*) from outbox o where o.brand = m.brand and o.event_id = m.event_id and o.kind = 'late_answer') <> 1`);
  check(late!.missing === 0, `${late!.missing} customers with a holding text have no single later answer`);
}

export interface Money { refunds: number; confirmed: number; withPerson: number; twice: number }
async function checkEnd(place: Place, jobs: Job[]): Promise<Money> {
  await until(place, `select 1 from messages where state <> 'done'`, 60_000, 'some messages have no answer');
  await until(place, `select 1 from refunds where state in ('ready', 'sending', 'unknown')`, 120_000, 'some refunds are not finished');
  const cancels = new Set(jobs.filter((j) => j.kind.endsWith('cancel')).map((j) => j.order));
  const addresses = new Set(jobs.filter((j) => j.kind === 'address').map((j) => j.order));
  const orders = await place.rows<{ order_id: string; status: string; address: string | null }>('select order_id, status, address from orders where order_id = any($1)', [jobs.map((j) => j.order)]);
  const readByWords = new Set((await place.rows<{ phone: string }>(`select phone from messages where model = 'rules'`)).map((r) => r.phone));
  const byWords = new Set(jobs.filter((j) => readByWords.has(j.phone)).map((j) => j.order)); // a person has these
  for (const o of orders) {
    if (byWords.has(o.order_id)) { check(o.status === 'placed' && !o.address, `${o.order_id} was changed without the model`); continue; }
    check((o.status === 'cancelled') === cancels.has(o.order_id), `${o.order_id} is ${o.status}`);
    check((o.address !== null) === addresses.has(o.order_id), `${o.order_id} has the address ${o.address}`);
  }
  const twiceDone = await place.rows<{ order_id: string }>(`select order_id from audit where action in ('cancel', 'address_change') group by order_id having count(*) > 1`);
  check(!twiceDone.length, `done twice: ${twiceDone.map((r) => r.order_id).join()}`);
  await checkLate(place);

  const refunds = await place.rows<{ brand: string; order_id: string; amount_bdt: number; state: string }>('select brand, order_id, amount_bdt, state from refunds');
  const expected = jobs.filter((j) => (j.kind === 'small cancel' || j.kind === 'large cancel') && !byWords.has(j.order)).length;
  check(refunds.length === expected, `${refunds.length} refunds, expected ${expected}`);
  let twice = 0;
  for (const r of refunds) {
    const { refunds: paid } = (await (await fetch(`${place.mock.url}/refunds?tenant=${r.brand}&order_id=${r.order_id}`)).json()) as { refunds: { amount_bdt: number }[] };
    if (paid.length > 1) twice += 1;
    check(paid.length <= 1, `${r.order_id} was paid ${paid.length} times`);
    if (r.state === 'confirmed') check(paid.length === 1 && paid[0]!.amount_bdt === r.amount_bdt, `${r.order_id} is confirmed, but the provider shows ${JSON.stringify(paid)}`);
  }
  const count = (state: string) => refunds.filter((r) => r.state === state).length;
  check(count('confirmed') + count('needs_review') === refunds.length, `refund states: ${refunds.map((r) => r.state).join()}`);
  console.log(`Money: ${refunds.length} refunds, ${count('confirmed')} confirmed, ${count('needs_review')} with a person, ${twice} paid twice. ${byWords.size} messages were read without the model`);
  return { refunds: refunds.length, confirmed: count('confirmed'), withPerson: count('needs_review'), twice };
}

const startedAt = Date.now();
async function mainPart(measured: () => void) {
  const place = await start(real ? 'real' : 'stand-in');
  try {
    const one = await newJobs(place, 50);
    const three = await newJobs(place, 50);
    const bursts = [await burst(place, '50 customers at once', one), await burst(place, '50 customers, every message three times', three, 3)];
    await until(place, `select 1 from messages where state <> 'done'`, 60_000, 'some messages have no answer');
    const again = await burst(place, 'All 100 messages once more, later', [...one, ...three]);
    check(again.answered === 100, 'a later copy did not get the stored answer');
    const approvals = await approveTwice(place);
    measured();
    return { bursts: [...bursts, again], approvals, money: await checkEnd(place, [...one, ...three]), log: place.log };
  } finally { await place.close(); }
}
export interface Stuck { first: Burst; again: Burst }
/** Nobody can save a message for 6 s. Then the app has to say so, and sending again must repair it without doing anything twice. */
async function stuckPart(): Promise<Stuck & { log: string[] }> {
  const place = await start('stand-in');
  try { return { ...(await stuckDatabase(place)), log: place.log }; } finally { await place.close(); }
}
async function stuckDatabase(place: Place): Promise<Stuck> {
  const jobs = await newJobs(place, 50);
  const blocker = new Client({ connectionString: OWNER_URL.replace(/[^/]+$/, place.name) });
  await blocker.connect();
  await blocker.query('begin');
  await blocker.query('lock table messages in access exclusive mode');
  const free = sleep(6_000).then(() => blocker.query('rollback')).finally(() => blocker.end());
  const first = await burst(place, 'The database is stuck for 6 s', jobs);
  await free;
  const again = await burst(place, 'The same 50 messages, sent again', jobs);
  await until(place, `select 1 from messages where state <> 'done'`, 60_000, 'some messages have no answer');
  await approveTwice(place);
  await checkEnd(place, jobs);
  return { first, again };
}
async function limitPart() {
  const place = await start('stand-in');
  try {
    const bursts: Burst[] = [];
    for (const count of [200, 800, 2_000]) bursts.push(await burst(place, `${count} customers at once`, await newJobs(place, count, 'status')));
    await until(place, `select 1 from messages where state <> 'done'`, 60_000, 'some messages have no answer');
    await checkLate(place);
    return { bursts, log: place.log };
  } finally { await place.close(); }
}

// The payment mock is slow, so the first part waits a while at its end. The stuck database needs no exact times and uses that wait.
let measured = () => {};
const ready = new Promise<void>((r) => { measured = r; });
const mainRun = mainPart(measured);
const [main, stuck] = await Promise.all([mainRun, Promise.race([ready, mainRun]).then(stuckPart)]);
const limit = await limitPart(); // alone, because these times count
for (const [line, n] of tally([...main.log, ...stuck.log, ...limit.log].map((l) => l.replace(/\d+/g, 'N')))) console.log(`app log, ${n} x ${line.slice(0, 200)}`);
for (const b of main.bursts) check(b.errors === 0, `${b.name}: ${b.errors} errors`);
check(stuck.again.errors === 0, 'sending again did not repair a stuck database');
for (const p of problems.slice(0, 20)) console.log(`PROBLEM ${p}`);
const seconds = Math.round((Date.now() - startedAt) / 1_000);
if (real) writeFileSync(new URL('../../docs/load-test-report.md', import.meta.url), markdown({ ...main, limit: limit.bursts, stuck, problems, real, seconds }));
console.log(problems.length ? `FAILED: ${problems.length} problems in ${seconds} s` : `PASSED in ${seconds} s${real ? '. Report: docs/load-test-report.md' : ''}`);
process.exit(problems.length ? 1 : 0);
