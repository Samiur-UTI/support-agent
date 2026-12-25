import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { Db } from '../src/db/db.js';
import { testConfig } from './support/config.js';
import { PaymentsClient } from '../src/payments/payments.client.js';

const row = (tenant: string, order_id: string) => ({ tenant, order_id, amount_bdt: 1, refund_id: 'r' });

const RELEASE = `sha256:${'b'.repeat(64)}`;

let provider: Server;
let app: INestApplication;
let url: string;
let posts: { key: string | undefined; body: string }[];
let postStatus: number;

beforeEach(async () => {
  posts = [];
  postStatus = 200;
  provider = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.method === 'POST') {
        posts.push({ key: req.headers['idempotency-key'] as string | undefined, body });
        res.writeHead(postStatus).end(JSON.stringify(row('internal-test', 'DEPLOY-PROBE')));
      } else {
        // A careless provider: it also returns rows nobody asked for.
        res.end(JSON.stringify({ refunds: [row('internal-test', 'DEPLOY-PROBE'), row('aurora', 'ORD-1')] }));
      }
    });
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const paymentsUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const module = await Test.createTestingModule({
    imports: [AppModule.with(testConfig({ paymentsUrl, release: RELEASE }))],
  }).compile();
  app = module.createNestApplication();
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});

afterEach(async () => {
  await app.close();
  provider.closeAllConnections();
  provider.close();
});

test('names the release it runs, so a deploy can tell the new app from the old one', async () => {
  expect(await (await fetch(`${url}/health`)).json()).toEqual({ ok: true, release: RELEASE });
});

test('counts only the probe refund, not other rows the provider returns', async () => {
  const res = await fetch(`${url}/health/payments`);
  expect(await res.json()).toEqual({ reachable: true, probe_refunds: 1 });
});

test('answers 503 when the provider cannot be reached', async () => {
  provider.closeAllConnections();
  await new Promise((r) => provider.close(r));
  expect((await fetch(`${url}/health/payments`)).status).toBe(503);
});

test('the probe needs its key and always uses the same idempotency key', async () => {
  expect((await fetch(`${url}/health/payments/probe`, { method: 'POST' })).status).toBe(401);
  expect(posts).toHaveLength(0);
  const send = () => fetch(`${url}/health/payments/probe`, { method: 'POST', headers: { 'x-probe-key': 'right' } });
  await send();
  await send();
  expect(posts.map((p) => p.key)).toEqual(['probe:DEPLOY-PROBE', 'probe:DEPLOY-PROBE']);
});

test('a provider error is reported, never read as a refund', async () => {
  postStatus = 500;
  const answer = await app.get(PaymentsClient).pay('aurora', 'ORD-1', 5, 'k');
  expect(answer).toEqual({ status: 500, refund: null });
});

test('refuses blank filters and bad amounts before calling the provider', async () => {
  const client = app.get(PaymentsClient);
  await expect(client.lookup('aurora', ' ')).rejects.toThrow();
  for (const amount of [0, -5, 1.5, Number.NaN]) {
    await expect(client.pay('aurora', 'ORD-1', amount, 'k')).rejects.toThrow();
  }
  expect(posts).toHaveLength(0);
});

test('the database route says whether the database answers, and nothing else', async () => {
  const res = await fetch(`${url}/health/database`);
  expect([res.status, await res.json()]).toEqual([200, { reachable: true }]);
  const broken = vi.spyOn(app.get(Db), 'asLogin').mockRejectedValue(new Error('password for app_login'));
  const down = await fetch(`${url}/health/database`);
  expect([down.status, await down.json()]).toEqual([503, { reachable: false }]);
  broken.mockRestore();
});
