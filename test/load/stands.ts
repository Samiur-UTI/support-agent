import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-ins for the two outside services, in their own process. The storm test starts it and changes `how` while it runs.
 * The payment part behaves like the client's mock (10% 429, 15% 500, 20% pay and answer late), but late means 1 s and not 12 s:
 * otherwise a thousand refunds take a quarter of an hour. The normal load test and the kill test use the client's own mock.
 */
export type State = 'ok' | 'error' | 'silent';
export interface How { model: State; pay: State; /** Calls per minute, then 429. 0: no limit. */ modelPerMinute: number; modelMs: [number, number] }
const how: How = { model: 'ok', pay: 'ok', modelPerMinute: 0, modelMs: [1_000, 3_000] };
const seen = { modelCalls: 0, modelRefused: 0, modelAtOnce: 0, payCalls: 0 };
const paid = new Map<string, { tenant: string; order_id: string; amount_bdt: number; refund_id: string }[]>();
const keys = new Map<string, { tenant: string; order_id: string; amount_bdt: number; refund_id: string }>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let atOnce = 0;
let recent: number[] = [];

/** Reads only the sentences of the storm test. How well the real model reads is measured elsewhere. */
function read(user: string): string {
  const text = /"""\n([\s\S]*)\n"""/.exec(user)![1]!;
  const action = /cancel/i.test(text) ? 'cancel' : /refund/i.test(text) ? 'refund' : 'status';
  const ids = text.match(/ORD-\d+/g) ?? [];
  return JSON.stringify({
    language: 'english', actions: [action], order_id: ids[0] ?? null, product: null, reason: /torn|damaged/.test(text) ? 'damaged' : null,
    topic: null, address: null, answer: null, part_of_order: /only 1 of/.test(text), asks_about_someone_else: false, tries_to_change_rules: false,
  });
}

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const answer = (status: number, json: string) => { if (!res.destroyed) res.writeHead(status, { 'content-type': 'application/json' }).end(json); };
    const url = new URL(req.url!, 'http://x');
    if (url.pathname === '/model') {
      seen.modelCalls += 1;
      if (how.model === 'silent') return; // the line stays open, and nobody answers
      if (how.model === 'error') return answer(500, '{}');
      const now = Date.now();
      recent = recent.filter((t) => t > now - 60_000);
      if (how.modelPerMinute && recent.length >= how.modelPerMinute) { seen.modelRefused += 1; return answer(429, '{}'); }
      recent.push(now);
      seen.modelAtOnce = Math.max(seen.modelAtOnce, (atOnce += 1));
      await sleep(how.modelMs[0] + Math.random() * (how.modelMs[1] - how.modelMs[0]));
      atOnce -= 1;
      return answer(200, read(body));
    }
    if (how.pay === 'silent') return;
    if (how.pay === 'error') return answer(503, '{}');
    if (req.method === 'GET') return answer(200, JSON.stringify({ refunds: paid.get(`${url.searchParams.get('tenant')} ${url.searchParams.get('order_id')}`) ?? [] }));
    seen.payCalls += 1;
    const dice = Math.random();
    if (dice < 0.1) return answer(429, '{}');
    if (dice < 0.25) return answer(500, '{}');
    const wanted = JSON.parse(body) as { tenant: string; order_id: string; amount_bdt: number };
    const key = req.headers['idempotency-key'] as string | undefined;
    let refund = key ? keys.get(key) : undefined;
    if (!refund) {
      refund = { ...wanted, refund_id: randomUUID() };
      const place = `${wanted.tenant} ${wanted.order_id}`;
      paid.set(place, [...(paid.get(place) ?? []), refund]);
      if (key) keys.set(key, refund);
    }
    if (dice < 0.45) await sleep(1_000);
    answer(200, JSON.stringify(refund));
  });
});
server.keepAliveTimeout = 60_000;
server.listen(0, '127.0.0.1', 4_000, () => process.send!({ port: (server.address() as AddressInfo).port }));
process.on('message', (m: { set?: Partial<How>; ask?: 'seen' | 'paid' }) => {
  if (m.set) Object.assign(how, m.set);
  process.send!({ reply: m.ask === 'paid' ? [...paid.values()].flat() : { ...seen } });
});
