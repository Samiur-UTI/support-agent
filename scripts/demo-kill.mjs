// npm run demo-kill
// Kills the real app container while the provider has already paid, but before our app knows it.
// Start the stack first: docker compose up -d --build app
import { execFileSync } from 'node:child_process';

const PREFIX = `DEMO-KILL-${Date.now()}`; // only orders with this name are touched
const BRAND = 'bytekart';
const PHONE = '+8801700000000';
const AMOUNT = 500;
const MAX_ORDERS = 40; // about one payment in five stalls
const FINISH_LIMIT_MS = 120_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const compose = (...args) => execFileSync('docker', ['compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Runs SQL inside the database container and returns the first column of the first row, read as JSON. */
function sql(text) {
  const out = compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', text);
  return out ? JSON.parse(out) : null;
}

/** The provider has no public port, so we ask from inside its own container. */
function providerList(orderId) {
  const code = 'import sys, urllib.request; print(urllib.request.urlopen(sys.argv[1]).read().decode())';
  const url = `http://127.0.0.1:9000/refunds?tenant=${BRAND}&order_id=${orderId}`;
  return JSON.parse(compose('exec', '-T', 'mock', 'python3', '-c', code, url)).refunds;
}

const ourRow = (orderId) => sql(`
  select json_build_object('state', state, 'attempts', attempts, 'amount_bdt', amount_bdt, 'provider_ref', provider_ref, 'note', note,
           'customer_told', (select count(*) from outbox where brand = '${BRAND}' and order_id = '${orderId}' and kind = 'refund_confirmed'))
    from refunds where brand = '${BRAND}' and order_id = '${orderId}'`);

/** One demo order, and one small refund that is ready to send. */
function addRefund(orderId) {
  sql(`
    begin;
    insert into orders (brand, order_id, phone, item, qty, total_bdt, status, payment, raw)
    values ('${BRAND}', '${orderId}', '${PHONE}', 'Kill demo, not a real order', 1, ${AMOUNT}, 'cancelled', 'bKash', '{}');
    insert into refunds (brand, order_id, phone, amount_bdt, state, needs_person, reason, language)
    values ('${BRAND}', '${orderId}', '${PHONE}', ${AMOUNT}, 'ready', false, 'kill demo', 'english');
    commit;`);
}

function showBothSides(title, orderId) {
  const ours = ourRow(orderId);
  const provider = providerList(orderId);
  console.log(`\n--- ${title} ---`);
  console.log('Our row:        ', JSON.stringify(ours));
  console.log('Provider lists: ', JSON.stringify(provider));
  return { ours, provider };
}

/** True when the provider has paid, and after one more second our app still waits for the answer. */
async function isStalled(orderId) {
  const paidButSending = () => providerList(orderId).length === 1 && ourRow(orderId).state === 'sending';
  if (!paidButSending()) return false;
  await sleep(1_000);
  return paidButSending();
}

/** Adds demo orders, one after another, until one stalls. The others are simply refunded. */
async function findStalledRefund() {
  for (let i = 1; i <= MAX_ORDERS; i += 1) {
    const orderId = `${PREFIX}-${i}`;
    addRefund(orderId);
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(200)) {
      if (await isStalled(orderId)) return orderId;
      const { state } = ourRow(orderId);
      if (state === 'confirmed' || state === 'needs_review') {
        console.log(`${orderId}: ${state}, it did not stall. Trying another one`);
        break;
      }
    }
  }
  throw new Error(`None of ${MAX_ORDERS} refunds stalled. Please run it again`);
}

function appContainer() {
  const id = compose('ps', '-a', '-q', 'app');
  return execFileSync('docker', ['inspect', '-f', '{{.State.Status}}, exit code {{.State.ExitCode}}', id], { encoding: 'utf8' }).trim();
}

const up = compose('ps', '--status', 'running', '--services').split(/\r?\n/);
const missing = ['app', 'db', 'mock'].filter((s) => !up.includes(s));
if (missing.length) {
  console.error(`Not running: ${missing.join(', ')}. Start the stack first: docker compose up -d --build app`);
  process.exit(1);
}

console.log('This demo puts its own small refunds straight into the database, so it needs no customer message and no AI model.');
console.log('From there on, everything is the real app, the real database and the unchanged payment mock.\n');
console.log('Waiting for a refund that the provider has paid while our app still waits for the answer...');
const orderId = await findStalledRefund();
console.log(`${orderId}: stalled. The provider has paid, and our app does not know it yet.`);

let killedAt;
let before;
try {
  compose('kill', '-s', 'KILL', 'app');
  killedAt = Date.now();
  console.log(`\nKilled the app container: ${appContainer()}`);
  before = showBothSides('While the app is dead', orderId);
} finally {
  // Docker does not restart a container that was killed by hand, so we start it again. Also when something above fails.
  compose('up', '-d', '--no-deps', 'app');
}
console.log('\nStarted the app again. The old lease has to end first, so this takes up to about 30 s...');

while (!['confirmed', 'needs_review'].includes(ourRow(orderId).state) && Date.now() - killedAt < FINISH_LIMIT_MS) await sleep(1_000);
const seconds = Math.round((Date.now() - killedAt) / 1_000);
await sleep(3_000); // a wrong second refund would show up now
const after = showBothSides(`${seconds} s after the kill`, orderId);

const diedInTheMiddle = before.ours.state === 'sending' && before.provider.length === 1;
const paidOnce = after.provider.length === 1 && after.provider[0].amount_bdt === AMOUNT;
const finished = after.ours.state === 'confirmed' && after.ours.provider_ref === after.provider[0]?.refund_id && after.ours.customer_told === 1;

console.log('\n--- Verdict ---');
if (!diedInTheMiddle) console.log('NOT SHOWN: the app finished just before the kill. Please run it again.');
else if (paidOnce && finished) console.log('PASS: the app died after the money moved. After the restart it found the refund at the provider,\ndid not pay again, and told the customer once.');
else if (paidOnce && after.ours.state === 'needs_review') console.log(`PASS: paid once, and handed to a person: ${after.ours.note}`);
else console.log('FAIL: the two sides do not fit. See above.');
process.exit(diedInTheMiddle && paidOnce && (finished || after.ours.state === 'needs_review') ? 0 : 1);
