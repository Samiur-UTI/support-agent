import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { type AddressInfo, createServer as createSocket } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { ProviderRefund } from '../../src/payments/payments.client.js';

/**
 * How the provider treats one payment:
 * a number = refuse with that status, pay nothing;
 * 'pay' = pay and answer; 'pay, answer lost' = the money moves, then the line breaks; 'line breaks' = nothing is paid.
 * { payThenAnswerAfterMs } = the money moves at once, the answer comes late.
 */
export type Behaviour = number | 'pay' | 'pay, answer lost' | 'line breaks' | { payThenAnswerAfterMs: number };

/** A provider that does exactly what the test says. Payments of the marker brand always work. */
export class ScriptedProvider {
  paid: ProviderRefund[] = [];
  /** One entry per payment request for a real brand. */
  requests: { key: string | undefined; tenant: string; order_id: string; amount_bdt: number }[] = [];
  script: Behaviour[] = [];
  lookupsWork = true;
  /** Runs while the worker waits for its payment answer. */
  duringPayment: () => Promise<unknown> = async () => {};
  /** Runs while someone waits for a lookup of a real brand. */
  duringLookup: () => Promise<unknown> = async () => {};
  private keys = new Map<string, ProviderRefund>();
  private readonly server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const url = new URL(req.url!, 'http://x');
      const answer = (status: number, json: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
      if (req.method === 'GET') {
        const [tenant, order] = [url.searchParams.get('tenant'), url.searchParams.get('order_id')];
        const rows = this.paid.filter((r) => r.tenant === tenant && r.order_id === order);
        if (tenant !== 'internal-test') await this.duringLookup();
        return this.lookupsWork ? answer(200, { refunds: rows }) : answer(503, {});
      }
      const wanted = JSON.parse(body) as { tenant: string; order_id: string; amount_bdt: number };
      const key = req.headers['idempotency-key'] as string | undefined;
      let behaviour: Behaviour = 'pay';
      if (wanted.tenant !== 'internal-test') {
        this.requests.push({ key, ...wanted });
        behaviour = this.script.shift() ?? 'pay';
        await this.duringPayment();
      }
      if (behaviour === 'line breaks') return req.socket.destroy();
      if (typeof behaviour === 'number') return answer(behaviour, { error: 'refused' });
      let refund = key ? this.keys.get(key) : undefined;
      if (!refund) {
        refund = { ...wanted, refund_id: `r${this.paid.length + 1}` };
        this.paid.push(refund);
        if (key) this.keys.set(key, refund);
      }
      if (behaviour === 'pay, answer lost') return req.socket.destroy();
      if (typeof behaviour === 'object') await new Promise((r) => setTimeout(r, behaviour.payThenAnswerAfterMs));
      return answer(200, refund);
    });
  });

  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  /** What a restart does to the real one: every record is gone. */
  restart(): void {
    this.paid = [];
    this.keys.clear();
  }

  reset(): void {
    this.restart();
    this.requests = [];
    this.script = [];
    this.lookupsWork = true;
    this.duringPayment = async () => {};
    this.duringLookup = async () => {};
  }

  paidFor(orderId: string): ProviderRefund[] {
    return this.paid.filter((r) => r.order_id === orderId);
  }
}

/** The client's own mock, unchanged, on a free port. */
export async function startRealMock(): Promise<{ url: string; stop: () => Promise<void> }> {
  const probe = createSocket();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise((r) => probe.close(r));

  const file = fileURLToPath(new URL('../../mock/mock_payments.py', import.meta.url));
  const child = spawn(process.platform === 'win32' ? 'python' : 'python3', [file], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  const gone = new Promise<void>((r) => child.once('exit', () => r()));
  child.on('error', (e) => console.error(`Could not start the mock: ${e.message}`));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i += 1) {
    if (await fetch(`${url}/refunds?tenant=x&order_id=x`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error('The mock did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  return { url, stop: async () => { child.kill(); await gone; } };
}
