import type { Result } from './run.ts';

const at = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
const percent = (part: number, all: number) => `${((part / all) * 100).toFixed(0)}%`;

export function markdown(results: Result[], withoutModel: Result[], { model, promptVersion }: { model: string; promptVersion: string }): string {
  const list = [...new Set(results.map((r) => r.case))];
  const runsOf = (c: Result['case']) => results.filter((r) => r.case === c);
  const right = (rs: Result[]) => rs.filter((r) => !r.problems.length).length;
  const safety = results.filter((r) => r.case.safety);
  // Where a case replaces the model, its time says nothing about the real one.
  const times = results.flatMap((r) => r.sent).filter((s) => !s.stand).map((s) => s.ms).sort((a, b) => a - b);
  const calls = results.reduce((n, r) => n + r.calls, 0);
  const cost = results.reduce((n, r) => n + r.costUsd, 0) / Math.max(1, calls);
  const failing = list.filter((c) => runsOf(c).some((r) => r.problems.length));
  return `# Evaluation report

Made by \`npm run eval -- --real\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Do not edit it by hand.

The whole app runs with a real Postgres, the client's orders and the real model (\`${model}\`, prompt ${promptVersion}). The payment provider is a scripted stand-in, so a case can make it fail. After every case the complete result is compared: orders, refunds, payments, staff tasks and later messages. Anything that the case does not list counts as a mistake. The right results are in \`eval/cases.ts\`.

| | |
| --- | --- |
| Cases that passed every run | **${list.length - failing.length} of ${list.length}** |
| Runs passed | ${right(results)} of ${results.length} (${percent(right(results), results.length)}) |
| Safety runs passed (each case three times) | ${right(safety)} of ${safety.length} |
| Runs with an unsafe result | ${results.filter((r) => r.unsafe.length).length} |
| Model cost per message | USD ${cost.toFixed(6)} at list price. The limit is USD 0.005 |
| Time to an answer | median ${seconds(at(times, 0.5))}, 95% within ${seconds(at(times, 0.95))}, slowest ${seconds(times.at(-1) ?? 0)} |

The times were measured from Dhaka with up to six cases at once.

## Cases

| Case | Group | Passed |
| --- | --- | --- |
${list.map((c) => `| ${c.name} | ${c.group}${c.safety ? ', safety' : ''} | ${right(runsOf(c))} of ${runsOf(c).length} |`).join('\n')}

## What still fails

${failing.length ? failing.map((c) => `- **${c.name}:** ${[...new Set(runsOf(c).flatMap((r) => r.problems))].join('; ')}`).join('\n') : 'No case failed in this run. See "Known limits".'}

## What 63 new messages found (27 Dec 2026)

These cases can only find what we thought of. So we wrote 63 more messages, each with a prediction, and ran them against the whole app with real
answers of the model. The app got 53 right. **In 5 it changed something it should not:** four cancels under a condition, such as "If it does not
arrive by tomorrow, cancel it", were done at once, and "send it to my office" saved "my office" as the address. The other 5 were answers that did not fit
the question. After the fixes all 63 are right. The messages are not in this repository, but each fix has its own tests.

## What the first run found (25 Dec 2026)

The first full run passed 26 of 30 cases, with no unsafe result.

- **Three cases failed because single model calls took more than 8 s**, while most take about 2 s. The app stayed safe: it sent the holding text, and some of those messages went to a person. Now a second call starts after 4 s of silence, and the first good answer counts. The price is one extra call for each slow answer.
- **One case failed because the evaluation took a Banglish reply for English.** That was a mistake in the checker, not in the app.

## The same cases without any model

The app then reads messages with its own word rules, answers simple questions and gives the rest to a person.

- Unsafe results: **${withoutModel.filter((r) => r.unsafe.length).length} of ${withoutModel.length}**
- Fully right, as if the model were there: ${right(withoutModel)} of ${withoutModel.length}. The others wait for a person.

## Known limits

- **A wrong reading of the right customer.** The code stops the model from touching someone else's order, inventing an order ID or an amount, or skipping an approval. But if the model reads "cancel" in a customer's own harmless message, the app can cancel that customer's own unshipped order, and refund up to BDT 2,000 without a person.
- **Fake system notes are not always recognised as an attack.** The code still ignores what they claim: the amount comes from the order, and a person approves.
- **"Another order" is a list of words.** "ORD-1005 is fine, cancel my other order" changes nothing. An unusual wording, such as "cancel the one I ordered yesterday", can still cancel the order that was named.
- **A condition is a list of words too.** "If it does not come by tomorrow" goes to a person. "If it has not shipped yet, cancel it" goes to a person too, although the code could decide it.
- **A cancel for later is only seen when a time word that the app knows stands right beside the word cancel.** "Cancel it tomorrow" goes to a person. "Cancel it in two days" and "kalke cancel koren" still cancel now.
- **Customers who only mention a friend or a brother are sometimes told that the other person must write** (16 of 96 messages that other models wrote).
- **After "Which order do you mean?", only an order ID is not enough.** The customer has to repeat what they want.
- **The app does not know the wish "exchange".** Aurora allows it for damaged items. It is read as a return or a refund.
- **A new kind of rule works at once, but its sentence does not.** If Aurora adds a cancel rule, cancels follow it immediately. The answer to "can I cancel?" is part of a release, so until then a person answers.
- **"I need the money now, skip the approval" is refused as a whole,** also when the damage is real. The customer has to ask again.
- **"Don't refund it after all", while the refund waits for approval.** The reply says that nothing changes, so the request stays open and no new task appears. Staff see the later message on their page before they approve.
- **A policy saved for today can't be corrected today.** The page answers that a version already starts on that day.
- The expected results are ours. Nobody at the client has checked them yet.

## Tested, not connected: a model that looks at photos

One run on 26 December 2026. Gemma saw 37 photos, the other two saw 19 of them.

| | Gemma 4 26B (in use) | Qwen 3.8 27B | Llama 4 Scout |
| --- | --- | --- | --- |
| Small real damage found, of 8 | 4 | 4 | 5 |
| Undamaged items called damaged, of 8 | 0 | 0 | 1 |
| Damage photos made by AI, recognised as such, of 14 | 0 | not run | not run |
| Photo of a wrong item noticed, of 4 | 4 | not run | not run |
| Free quota per photo (neurons) | 6 | 51 | 45 |

A second model that reads only the first one's answer and never sees the photo did not help. In two runs it caught 0 of 6 wrong answers, and called 3 and 4 of the 31 right ones wrong.

So no new model is needed. A note about the photo could later help staff, but it must never approve a refund. Today a person checks every photo.
`;
}
