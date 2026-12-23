// Puts one app image live, or goes back to an older one: node scripts/release.mjs sha256:<digest>
// Add --dry-run to stop after checking the plan. CI, the rollback workflow and people all use this script.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { digestBefore, hasRelease, planProblems } from './plan-gate.ts';

const APP_URL = process.env.APP_URL ?? 'https://app-production-197f7c8e.up.railway.app';
const PROJECT = ['--project', '724dbc0a-ef79-4c62-bbf9-5e880a3e79f5', '--environment', 'production'];
const PLAN_FILE = 'release-plan.json';
const LIVE_WITHIN_MS = 5 * 60_000; // image pull, up to 60 s for the tables, up to 60 s for the health check

const digest = process.argv[2] ?? '';
const dryRun = process.argv.includes('--dry-run');
if (!/^sha256:[0-9a-f]{64}$/.test(digest)) stop('Give the image digest: sha256: and 64 hex characters');
process.chdir(fileURLToPath(new URL('..', import.meta.url)));

function stop(message) {
  console.error(message);
  process.exit(1);
}

function railway(...args) {
  // A project token already names the project and environment. A person's own login does not.
  const where = process.env.RAILWAY_TOKEN ? [] : PROJECT;
  const run = spawnSync('npx', ['--yes', '@railway/cli@5.91.2', 'config', ...args, ...where], {
    // railway.ts checks the CLI version by running the program named in "_". The shell sets that to node,
    // so it is removed, and the check uses the railway command that npx provides.
    env: { ...process.env, APP_DIGEST: digest, _: undefined },
    // stdout is dropped: with --json it holds the whole project, and the log is public.
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32', // npx is a .cmd file there
  });
  return run.status === 0;
}

/** Null when the app does not answer. */
async function get(path) {
  try {
    const res = await fetch(APP_URL + path, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Asks again every 5 seconds until the answer is good or the time is up. */
async function waitFor(path, isGood, ms) {
  for (const deadline = Date.now() + ms; ; await sleep(5_000)) {
    const answer = await get(path);
    if (answer && isGood(answer)) return true;
    if (Date.now() > deadline) return false;
  }
}

// "apply" ignores --project and only looks at the linked folder, while "plan" accepts it. So check before anything starts.
if (!process.env.RAILWAY_TOKEN && !dryRun) {
  const linked = spawnSync('npx', ['--yes', '@railway/cli@5.91.2', 'status', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (linked.status !== 0 || !linked.stdout.includes(PROJECT[1])) {
    stop('This folder is not linked to the Railway project. Run "railway link" here, or release from a folder that is. Nothing was changed.');
  }
}

// 1. Plan, and refuse anything that is more than a release.
rmSync(PLAN_FILE, { force: true }); // an old plan must never be read as this one
if (!railway('plan', '--json', '--out', PLAN_FILE)) stop('Railway could not make a plan. Nothing was changed.');
const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8'));
for (const change of plan.changeSet.changes) console.log(`plan: ${change.summary}`);
const problems = planProblems(plan, digest);
if (problems.length) stop(`BLOCKED. Nothing was changed.\n${problems.map((p) => `- ${p}`).join('\n')}`);
if (dryRun) {
  console.log('The plan is only a release. Dry run, so nothing was changed.');
  process.exit(0);
}

// 2. Remember what is live now. After a failed deploy the project is set to the failed image, so ask the app first.
const live = await get('/health');
const previous = /^sha256:[0-9a-f]{64}$/.test(live?.release) ? live.release : digestBefore(plan);
function fail(message) {
  const goBack = previous && previous !== digest
    ? `To go back:\n  gh workflow run rollback.yml -R Samiur-UTI/support-agent -f digest=${previous}\nor by hand:\n  node scripts/release.mjs ${previous}`
    : 'The digest before this one is not known. Find it in the summary of an earlier ci run.';
  stop(`FAILED: ${message}\n${goBack}`);
}

// 3. Apply exactly the plan that was checked.
if (hasRelease(plan)) {
  if (!railway('apply', '--plan', PLAN_FILE, '--yes')) fail('Railway did not accept the plan.');
} else {
  console.log('The project is already set to this digest.');
}

// 4. "Applied" does not mean "live": the old app answers until the new one is healthy.
console.log(`Waiting for ${digest} to answer`);
if (!(await waitFor('/health', (h) => h.release === digest, LIVE_WITHIN_MS))) {
  const now = await get('/health');
  fail(`after 5 minutes /health says ${now ? JSON.stringify(now) : 'nothing'}. Images built before this script do not name their release.`);
}
if (!(await waitFor('/health/payments', (h) => h.reachable === true, 60_000))) fail('the app is live but cannot reach the payment provider.');
console.log(`Live: ${digest}`);
