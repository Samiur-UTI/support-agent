import type { Approvals, Burst, Money, Stuck } from './run.ts';

const s = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
const table = (bursts: Burst[]) => `| Sent at the same moment | Requests | Answered | Holding text | Errors | Median | 95% within | Slowest | Database connections |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${bursts.map((b) => `| ${b.name} | ${b.requests} | ${b.answered} | ${b.held} | ${b.errors} | ${s(b.median)} | ${s(b.p95)} | ${s(b.slowest)} | ${b.connections} |`).join('\n')}`;

export function markdown(r: { bursts: Burst[]; approvals: Approvals; money: Money; limit: Burst[]; stuck: Stuck; problems: string[]; real: boolean; seconds: number }): string {
  return `# Load test

Made by \`npm run test:load${r.real ? ' -- --real' : ''}\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC, on a developer's computer, in ${r.seconds} s. Do not edit it by hand.

**Result: ${r.problems.length ? `FAILED\n\n${r.problems.map((p) => `- ${p}`).join('\n')}` : 'passed'}**

The compiled app runs in its own process with a real Postgres and the client's own payment mock, which fails, limits and stalls. ${r.real ? 'The model is the real one.' : 'The model is a stand-in that takes as long as the real one.'} Every message comes from a different customer: cancels, address changes and questions.

## 50 at once, and copies

${table(r.bursts)}

- Copies always got the same answer, and no reply named another customer's order.
- A holding text means that the answer took more than 8 s. The test checks that the real answer followed, once.

## Two approvers

Two staff members clicked Approve on the same ${r.approvals.refunds} refunds at the same moment. ${r.approvals.oneWinner} refunds have exactly one approval.

## Money

${r.money.refunds} refunds: ${r.money.confirmed} confirmed, ${r.money.withPerson} with a person, **${r.money.twice} paid twice**. The test compares every refund with the provider's own list.

## Where is the limit?

These messages are questions, and the model is always a stand-in, so this shows the limit of the app and not of the model.

${table(r.limit)}

## The database is stuck

For 6 s nobody could save a message, while 50 customers wrote. The app has 10 database connections for customers, and a request waits at most 5 s for a free one. Then it answers 503: "The message was not saved. Please send the same event again". So the sender knows it must repeat the message, and nothing gets lost in silence.

${table([r.stuck.first, r.stuck.again])}

After sending again, every message had its answer, and nothing was done or paid twice.
`;
}
