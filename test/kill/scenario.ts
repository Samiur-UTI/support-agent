import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { OWNER_URL, ROLE_SECRET, urlFor } from '../support/config.ts';
import { startRealMock } from '../support/provider.ts';
import { migrate } from './built.ts';
import { check, isSettled, providerList, type Totals } from './checks.ts';
import { type AppLine, type Point, type Seen, whyNotAtPoint } from './points.ts';

export interface PointResult extends Totals {
  point: Point;
  kills: number;
  /** Kills where the database and the provider both showed the intended state right after the death. */
  proven: number;
  /** Refunds that were "sending" at the moment of a kill, added up. */
  inFlight: number;
  seconds: number;
}

const APP = fileURLToPath(new URL('./app.ts', import.meta.url));
const BRAND_KEYS = { BRAND_KEY_AURORA: 'a', BRAND_KEY_BYTEKART: 'b', BRAND_KEY_GREENLEAF: 'g' };
const MAX_ORDERS = 600; // only a safety stop
const START_LIMIT_MS = 60_000;
const KILL_POINT_LIMIT_MS = 180_000;
const SETTLE_LIMIT_MS = 300_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const running = new Set<ChildProcess>();
process.on('exit', () => { for (const child of running) child.kill('SIGKILL'); });
export const killAllApps = () => { for (const child of running) child.kill('SIGKILL'); };

async function admin(sql: string): Promise<void> {
  const db = new Client({ connectionString: OWNER_URL });
  await db.connect();
  try { await db.query(sql); } finally { await db.end(); }
}

/** One database and one provider for one kill point. Create them one after another: they share the database roles. */
export async function prepare(point: Point) {
  const name = `kill_test_${point.toLowerCase()}_${randomBytes(4).toString('hex')}`;
  await admin(`create database ${name}`);
  await migrate(urlFor(name), ROLE_SECRET);
  const owner = new Client({ connectionString: urlFor(name) });
  await owner.connect();
  const mock = await startRealMock(); // the client's file, unchanged; it is never restarted
  return {
    point, name, owner, mock,
    close: async () => { await mock.stop(); await owner.end(); await admin(`drop database ${name} with (force)`); },
  };
}
export type Place = Awaited<ReturnType<typeof prepare>>;

/** Starts the app. `next` gives its lines one by one, or fails when it dies by itself or takes too long. */
function startApp(place: Place, killPoint: Point | null, killedBefore: string[]) {
  const url = new URL(OWNER_URL);
  const child = spawn(process.execPath, [APP], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, ...BRAND_KEYS, PORT: '0', PAYMENTS_URL: place.mock.url, PROBE_KEY: 'p', DB_ROLE_SECRET: ROLE_SECRET,
      DB_HOST: url.hostname, DB_PORT: url.port, DB_NAME: place.name,
      KILL_POINT: killPoint ?? '', KILLED_BEFORE: killedBefore.join(','),
    },
  });
  running.add(child);
  const ended = new Promise<string>((r) => child.once('exit', (code, signal) => {
    running.delete(child);
    r(signal ?? `code ${code}`);
  }));
  createInterface({ input: child.stderr! }).on('line', (l) => console.error(`  [app ${place.point}] ${l}`));
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();

  async function next<E extends AppLine['event']>(event: E, limitMs: number): Promise<Extract<AppLine, { event: E }>> {
    const late = AbortSignal.timeout(limitMs);
    const tooLate = new Promise<never>((_, no) => late.addEventListener('abort', () => no(new Error(`no "${event}" after ${limitMs / 1_000} s`))));
    const line = await Promise.race([lines.next(), tooLate]);
    if (line.done) throw new Error(`the app stopped by itself (${await ended}) before "${event}"`);
    const read = JSON.parse(line.value) as AppLine;
    if (read.event !== event) throw new Error(`expected "${event}", got ${line.value}`);
    return read as Extract<AppLine, { event: E }>;
  }
  return { next, kill: () => { child.kill('SIGKILL'); return ended; } };
}

export async function runPoint(place: Place, target: number, log: (text: string) => void): Promise<PointResult> {
  const { point, owner, mock } = place;
  const started = Date.now();
  const problems: string[] = [];
  const sent: string[] = [];
  const killed: string[] = [];
  let proven = 0;
  let inFlight = 0;
  let port = 0; // changes with every start of the app
  let done = false;

  /** A shop's sender: when the app is down, it sends the same event again until it gets an answer. */
  async function sendMessages(): Promise<void> {
    // New orders keep coming until there are enough kills. One kill can use up four of them, because four refunds run at once.
    for (let i = 1; i <= MAX_ORDERS && killed.length < target && !done; i += 1) {
      const orderId = `KILL-${point}-${i}`;
      const phone = `+88017${String(i).padStart(8, '0')}`;
      await owner.query(`insert into orders (brand, order_id, phone, item, qty, total_bdt, status, payment, raw)
                         values ('bytekart', $1, $2, 'Test item', 1, $3, 'placed', 'bKash', '{}')`, [orderId, phone, 100 + i]);
      sent.push(orderId);
      const body = JSON.stringify({ event_id: `event-${orderId}`, tenant: 'bytekart', from: phone, seq: 1, sent_at: new Date().toISOString(), text: `cancel ${orderId}` });
      while (!done) {
        const status = await fetch(`http://127.0.0.1:${port}/webhook`, {
          method: 'POST', body, headers: { 'content-type': 'application/json', 'x-brand-key': BRAND_KEYS.BRAND_KEY_BYTEKART },
        }).then((r) => r.status, () => 0);
        if (status === 200 || status === 202) break;
        if (status >= 400 && status < 500) throw new Error(`the webhook refused a test message: ${status}`);
        await sleep(200);
      }
      await sleep(300);
    }
  }

  async function look(orderId: string): Promise<Seen> {
    const row = (await owner.query(`
      select m.state as message, m.attempts as claims, r.state as refund,
             (select count(*) from outbox where order_id = $1)::int as confirmations,
             (select count(*) from refunds where state = 'sending')::int as in_flight
        from messages m left join refunds r on r.order_id = $1
       where m.event_id = 'event-' || $1`, [orderId])).rows[0];
    if (!row) throw new Error(`the app stopped at ${orderId}, which is not a test order`);
    inFlight += row.in_flight;
    const atProvider = (await providerList(mock.url)).filter((r) => r.order_id === orderId);
    return { message: row.message, messageClaims: row.claims, refund: row.refund, confirmations: row.confirmations, atProvider };
  }

  let app = startApp(place, point, killed);
  port = (await app.next('ready', START_LIMIT_MS)).port;
  const sending = sendMessages();
  sending.catch(() => {}); // reported below, by "await sending"
  try {
    while (killed.length < target) {
      const line = await app.next('at-kill-point', KILL_POINT_LIMIT_MS);
      const end = await app.kill();
      if (end !== 'SIGKILL') problems.push(`${line.orderId}: the app ended with ${end}, not with a kill`);
      killed.push(line.orderId);
      const wrong = whyNotAtPoint(point, line, await look(line.orderId)); // nobody works now, so this is the state it left behind
      if (wrong) problems.push(wrong);
      else if (end === 'SIGKILL') proven += 1;
      log(`${point}: kill ${killed.length} of ${target}${wrong ? ' NOT PROVEN' : ''}`);

      app = startApp(place, killed.length < target ? point : null, killed);
      port = (await app.next('ready', START_LIMIT_MS)).port;
    }
    await sending;
    log(`${point}: all kills done, ${sent.length} orders. Waiting until everything is finished`);
    const deadline = Date.now() + SETTLE_LIMIT_MS;
    while (!(await isSettled(owner)) && Date.now() < deadline) await sleep(500);
    await sleep(2_000); // a wrong second refund would show up now
  } catch (e) {
    problems.push(`after ${killed.length} kills: ${(e as Error).message}`);
  }
  done = true;
  await app.kill();

  if (killed.length < target) problems.push(`only ${killed.length} of ${target} kills`);
  const totals = await check(owner, mock.url, sent);
  return {
    ...totals, violations: [...problems, ...totals.violations],
    point, kills: killed.length, proven, inFlight, seconds: Math.round((Date.now() - started) / 1_000),
  };
}
