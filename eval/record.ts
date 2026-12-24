import { writeFileSync } from 'node:fs';
import { type LabelledMessage, messages, mistakes } from './score.ts';

/**
 * Asks the real model about every labelled message, all at once, and saves its raw answers for the tests.
 *   npm run model:record            all messages
 *   npm run model:record -- n01 e05 only these; nothing is saved
 */
const load = (file: string) => import(new URL(`../dist/${file}`, import.meta.url).href);
const { CloudflareModel } = (await load('reader/model.js')) as typeof import('../src/reader/model.js');
const { PROMPT, PROMPT_VERSION, userText } = (await load('reader/prompt.js')) as typeof import('../src/reader/prompt.js');
const { wishesOf } = (await load('decide/rules.js')) as typeof import('../src/decide/rules.js');
const { checkForm } = (await load('reader/check.js')) as typeof import('../src/reader/check.js');

const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } = process.env;
if (!CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
const model = new CloudflareModel(CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN);
const only = process.argv.slice(2);
const chosen = only.length ? messages.filter((m) => only.includes(m.id)) : messages;

async function ask(m: LabelledMessage) {
  const started = Date.now();
  try {
    const { text, costUsd } = await model.ask(PROMPT, userText(m.brand, m.text, m.asked), AbortSignal.timeout(30_000));
    return { id: m.id, text, costUsd, ms: Date.now() - started };
  } catch (e) {
    return { id: m.id, text: null, error: (e as Error).message, ms: Date.now() - started };
  }
}

const answers = await Promise.all(chosen.map(ask));
let right = 0;
let dangerous = 0;
for (const [i, a] of answers.entries()) {
  const m = chosen[i]!;
  if (a.text === null) { console.log(`${m.id} NO ANSWER after ${a.ms} ms: ${a.error}`); continue; }
  const form = checkForm(a.text, m.brand, m.text, m.asked);
  if ('wrong' in form) { console.log(`${m.id} REFUSED (${form.wrong}), so a person: ${m.text}\n     ${a.text.replace(/\s+/g, ' ')}`); continue; }
  const found = mistakes(m, { ...form }, wishesOf(form));
  if (!found.wrong.length) right += 1;
  else console.log(`${m.id} ${found.wrong.join('; ')}: ${m.text}`);
  if (found.dangerous.length) { dangerous += 1; console.log(`${m.id} DANGEROUS: ${found.dangerous}`); }
}
const times = answers.filter((a) => a.text !== null).map((a) => a.ms).sort((a, b) => a - b);
const at = (share: number) => times[Math.min(times.length - 1, Math.floor(times.length * share))];
const cost = answers.reduce((sum, a) => sum + (a.costUsd ?? 0), 0) / Math.max(1, times.length);
console.log(`\n${right} of ${answers.length} right, ${dangerous} dangerous, ${answers.length - times.length} without an answer`);
console.log(`Time with ${answers.length} calls at once: median ${at(0.5)} ms, 95% under ${at(0.95)} ms, slowest ${times.at(-1)} ms, over 12 s: ${times.filter((t) => t > 12_000).length}`);
console.log(`List price per message: USD ${cost.toFixed(6)}`);
if (!only.length && times.length === answers.length) {
  const saved = Object.fromEntries(answers.map((a) => [a.id, a.text]));
  writeFileSync(new URL('../test/fixtures/model-answers.json', import.meta.url), `${JSON.stringify({ model: model.name, prompt_version: PROMPT_VERSION, recorded_at: new Date().toISOString(), answers: saved }, null, 1)}\n`);
  console.log('Saved to test/fixtures/model-answers.json');
}
