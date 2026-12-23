import { writeFileSync } from 'node:fs';
import { type Point, POINTS } from './points.ts';
import { markdown, screenTable } from './report.ts';
import { killAllApps, type Place, prepare, runPoint } from './scenario.ts';

/** npm run test:kill            20 kills at each point, then writes docs/kill-test-report.md
 *  npm run test:kill -- --quick  3 kills at each point, no report */
const quick = process.argv.includes('--quick');
const target = quick ? 3 : 20;
const startedAt = new Date();
const seconds = () => Math.round((Date.now() - startedAt.getTime()) / 1_000);
const log = (text: string) => console.log(`${String(seconds()).padStart(4)} s  ${text}`);
process.on('SIGINT', () => { killAllApps(); process.exit(130); });

console.log(`Kill test: ${target} kills at each of ${Object.keys(POINTS).length} points. The first ones come after about 30 s, when the first messages are due.`);
const places: Place[] = [];
let failed = true;
try {
  for (const point of Object.keys(POINTS) as Point[]) places.push(await prepare(point));
  const results = await Promise.all(places.map((place) => runPoint(place, target, log)));

  screenTable(results);
  for (const r of results) for (const v of r.violations) console.error(`VIOLATION ${r.point}: ${v}`);
  failed = results.some((r) => r.violations.length > 0);
  if (!quick) writeFileSync(new URL('../../docs/kill-test-report.md', import.meta.url), markdown({ results, startedAt, seconds: seconds() }));
  console.log(failed ? 'FAILED' : `PASSED in ${seconds()} s${quick ? '' : '. Report: docs/kill-test-report.md'}`);
} finally {
  await Promise.allSettled(places.map((p) => p.close()));
}
process.exit(failed ? 1 : 0);
