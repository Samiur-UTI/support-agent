// Sends the cases in cases.json to a running app and exits 1 if any answer is wrong.
// Needs EVAL_URL and the three BRAND_KEY_ settings. It never prints a key.
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

interface Step {
  /** Whose X-Brand-Key to send. */
  key: string;
  event: { event_id: string } & Record<string, unknown>;
  expect: {
    status: number[];
    /** Number of an earlier step in this case, counted from 1. The two answers must be equal. */
    sameAnswerAsStep?: number;
    /** The answer may have these fields and no others. */
    onlyFields?: string[];
    notContain?: string[];
  };
}
interface Case { name: string; steps: Step[] }

function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

const url = setting('EVAL_URL').replace(/\/+$/, '');
const reportFile = process.env.EVAL_REPORT ?? 'eval-report.json';
const cases: Case[] = JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'));
if (cases.length === 0) throw new Error('No cases, so a pass would mean nothing');

async function send(step: Step, eventId: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${url}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-brand-key': setting(`BRAND_KEY_${step.key.toUpperCase()}`) },
    body: JSON.stringify({ ...step.event, event_id: eventId }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
}

/** Returns what is wrong. An empty list means the case passed. */
async function run(one: Case): Promise<string[]> {
  // The app remembers every event_id forever, so each run and case needs its own.
  const suffix = randomBytes(5).toString('hex');
  const answers: unknown[] = [];
  const problems: string[] = [];
  for (const [i, step] of one.steps.entries()) {
    const { expect } = step;
    const { status, body } = await send(step, `${step.event.event_id}-${suffix}`);
    answers.push(body);
    const wrong = (what: string) => problems.push(`step ${i + 1}: ${what}`);
    if (!expect.status.includes(status)) wrong(`status ${status}, expected ${expect.status.join(' or ')}`);
    if (expect.sameAnswerAsStep && !isDeepStrictEqual(body, answers[expect.sameAnswerAsStep - 1])) {
      wrong(`the answer differs from step ${expect.sameAnswerAsStep}`);
    }
    if (expect.onlyFields) {
      const extra = Object.keys(Object(body)).filter((field) => !expect.onlyFields!.includes(field));
      if (extra.length) wrong(`unexpected fields: ${extra.join(', ')}`);
    }
    for (const secret of expect.notContain ?? []) {
      if (JSON.stringify(body).includes(secret)) wrong(`the answer shows "${secret}"`);
    }
  }
  return problems;
}

const results: { name: string; pass: boolean; problems: string[] }[] = [];
for (const one of cases) {
  const problems = await run(one).catch((e: Error) => [`no answer: ${e.message}`]);
  results.push({ name: one.name, pass: problems.length === 0, problems });
}

const passed = results.filter((r) => r.pass).length;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`);
  for (const problem of r.problems) console.log(`      ${problem}`);
}
console.log(`\n${passed} of ${results.length} cases passed`);
writeFileSync(reportFile, `${JSON.stringify({ url, at: new Date().toISOString(), passed, total: results.length, results }, null, 2)}\n`);
if (passed < results.length) process.exitCode = 1;
