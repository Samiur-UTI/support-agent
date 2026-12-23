import { execFileSync } from 'node:child_process';
import { type Point, POINTS } from './points.ts';
import type { PointResult } from './scenario.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export interface Run { results: PointResult[]; startedAt: Date; seconds: number }

const total = (results: PointResult[], key: 'kills' | 'proven' | 'orders' | 'confirmed' | 'confirmedByLookup' | 'withPerson' | 'refundedTwice' | 'inFlight') =>
  results.reduce((sum, r) => sum + r[key], 0);
const violations = (results: PointResult[]) => results.reduce((sum, r) => sum + r.violations.length, 0);

export function screenTable(results: PointResult[]): void {
  console.table(Object.fromEntries(results.map((r) => [r.point, {
    kills: r.kills, proven: r.proven, orders: r.orders, confirmed: r.confirmed, 'by lookup': r.confirmedByLookup,
    'with a person': r.withPerson, 'refunded twice': r.refundedTwice, violations: r.violations.length, seconds: r.seconds,
  }])));
}

export function markdown({ results, startedAt, seconds }: Run): string {
  const changed = git('status', '--porcelain', '--', 'src', 'migrations', 'mock', 'test', 'package.json');
  const failed = violations(results);
  const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`;
  const numbers = (r: PointResult) => [r.kills, r.proven, r.orders, r.confirmed, r.confirmedByLookup, r.withPerson, r.refundedTwice, r.violations.length];
  return `# Kill test report

Written by \`npm run test:kill\` after a full run. Do not edit it by hand.

- **Result:** ${failed ? `FAILED, ${failed} violations` : 'passed, no violations'}
- **Date:** ${startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC, ${Math.floor(seconds / 60)} min ${seconds % 60} s
- **Commit:** ${git('rev-parse', '--short', 'HEAD')}${changed ? ', with uncommitted changes' : ''}
- **Computer:** Node ${process.version} on ${process.platform}, PostgreSQL 16

## What was killed

The app process was killed ${total(results, 'kills')} times in the middle of its work, and started again each time.
The client's payment mock ran unchanged, with its random 429, 500 and 12-second stalls, and was never restarted.
The leases and waiting times were the real ones.

| Point | When the app died |
| --- | --- |
${(Object.keys(POINTS) as Point[]).map((p) => row([p, POINTS[p]])).join('\n')}

## Results

| Point | Kills | Proven | Orders | Confirmed | Found by lookup | With a person | Refunded twice | Violations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${results.map((r) => row([r.point, ...numbers(r)])).join('\n')}
| **All** | ${(['kills', 'proven', 'orders', 'confirmed', 'confirmedByLookup', 'withPerson', 'refundedTwice'] as const).map((k) => total(results, k)).join(' | ')} | ${failed} |

- **Proven:** the process ended with SIGKILL, and right after that the database and the provider both showed the state that belongs to this point.
- **Found by lookup:** the answer was lost, and the app found the refund in the provider's list after the restart. It did not pay again.
- When a kill hit, other refunds were often in flight too. Counted over all kills, ${total(results, 'inFlight')} refunds were in the state \`sending\`.
${failed ? `\n## Violations\n\n${results.flatMap((r) => r.violations.map((v) => `- ${r.point}: ${v}`)).join('\n')}\n` : ''}
## What was checked at the end

The test asks the database and the provider directly, not the app.

- No order has more than one refund at the provider. This includes the BDT 1 markers.
- Every refund is \`confirmed\`, with exactly one refund of the right amount at the provider, or \`needs_review\` with a note for a person.
- Every message is done and has a reply.
- Every confirmed refund has exactly one "refund confirmed" message for the customer.
- Every message and every finished refund has its audit row.
- Nothing is left in \`ready\`, \`sending\` or \`unknown\`.

## Limits

- The messages are simple ("cancel this order") and a small test function decides. The real message rules are not part of this test.
- To hit an exact point, the test freezes the app there and then kills it. The code in \`src/\` has no test hooks: the test wraps its methods from outside.
- One copy of the app runs at a time. Two copies are not tested here.
- Only the app is killed. PostgreSQL and the provider keep running. A provider that restarts and forgets is tested in \`test/refund.worker.test.ts\`.
- The app runs as a plain Node process, not in its container. \`npm run demo-kill\` kills the real container.
- Many kills without a mistake make a mistake unlikely. They do not prove that it is impossible.
`;
}
