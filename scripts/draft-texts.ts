import { existsSync, readFileSync, writeFileSync } from 'node:fs';
/**
 * The model drafts the reply texts. Nothing here is ever sent: a person approves the wording first.
 *   node --env-file=.env scripts/draft-texts.ts <output.json>
 * Run it again to draft only the texts that are still missing or have a problem.
 */
const load = (file: string) => import(new URL(`../dist/${file}`, import.meta.url).href);
const { CloudflareModel } = (await load('reader/model.js')) as typeof import('../src/reader/model.js');
const { CATALOGUE, idOf } = (await load('replies/catalogue.js')) as typeof import('../src/replies/catalogue.js');
const { LANGUAGES, problemsIn } = (await load('replies/check.js')) as typeof import('../src/replies/check.js');

const file = process.argv[2];
if (!file) throw new Error('Name the output file');
const { CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } = process.env;
if (!CLOUDFLARE_ACCOUNT_ID || !CLOUDFLARE_API_TOKEN) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN');
const model = new CloudflareModel(CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, 3_000);

const PROMPT = `You write short chat replies for online shops in Bangladesh. For each item you get its meaning. Write it in three languages:
- bangla: natural, polite, everyday Bangla in Bangla script, with "আপনি". No Latin letters. Money is "{amount} টাকা".
- banglish: the same Bangla, spelled in Latin letters the way Bangladeshi people type in chat, such as "Apnar order {order} cancel kora hoyeche." Money is "{amount} taka". No Bangla script.
- english: simple and polite. Money is "BDT {amount}".
Rules:
- Say exactly the given meaning. Add no promise, no time, no reason and no greeting.
- Copy every placeholder such as {order} exactly once, unchanged. Use no other placeholder, and write no numbers yourself.
- One to three short sentences. No emoji, no exclamation marks.
Answer with one JSON object only: {"<id>": {"bangla": "...", "banglish": "...", "english": "..."}, ...}`;

type Texts = Record<string, Record<string, string>>;
const texts: Texts = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Texts) : {};
const problems = () => CATALOGUE.flatMap((b) => LANGUAGES.flatMap((l) => problemsIn(b, l, texts[idOf(b)]?.[l]).map((p) => ({ id: idOf(b), line: `${idOf(b)} ${l}: ${p}` }))));

const bad = new Set(problems().map((p) => p.id));
const todo = CATALOGUE.filter((b) => bad.has(idOf(b)));
const groups = Array.from({ length: Math.ceil(todo.length / 7) }, (_, i) => todo.slice(i * 7, i * 7 + 7));
await Promise.all(groups.map(async (group) => {
  try {
    const { text } = await model.ask(PROMPT, group.map((b) => `${idOf(b)}: ${b.say}`).join('\n'), AbortSignal.timeout(55_000));
    const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Texts;
    for (const b of group) if (answer[idOf(b)]) texts[idOf(b)] = answer[idOf(b)]!;
  } catch (e) {
    console.log(`${group.map(idOf).join(', ')}: ${(e as Error).message}`);
  }
}));
writeFileSync(file, `${JSON.stringify(texts, null, 1)}\n`);
console.log(`${groups.length} calls, ${Object.keys(texts).length} of ${CATALOGUE.length} texts`);
for (const p of problems()) console.log(p.line);
