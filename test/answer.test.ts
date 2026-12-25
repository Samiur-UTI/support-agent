import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { MessagePickup } from '../src/webhook/pickup.js';
import type { Decider } from '../src/webhook/process.js';
import { WebhookController } from '../src/webhook/webhook.controller.js';
import { testConfig } from './support/config.js';
import { freshDatabase } from './support/database.js';

const READING = { form: {}, model: null, promptVersion: null, latencyMs: null, costUsd: null };
const read = vi.fn<Decider['read']>();
const decider: Decider = {
  read,
  decide: async (_tx, m) => ({
    reply: `Answer to ${m.eventId}`, actions: [{ type: 'status' }], policyVersion: 1,
    audit: { actorType: 'code', actor: 'test', action: 'answered' },
  }),
};

let owner: Client;
let drop: () => Promise<void>;
let app: INestApplication;
let url: string;

beforeAll(async () => {
  const fresh = await freshDatabase();
  ({ owner, drop } = fresh);
  const module = AppModule.with(testConfig({}, fresh.name), decider);
  app = (await Test.createTestingModule({ imports: [module] }).compile()).createNestApplication();
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
  app.get(WebhookController).timings.lookMs = 20;
});
afterAll(async () => { await app.close(); await drop(); });
beforeEach(async () => {
  await owner.query('truncate messages, outbox, audit, tasks');
  read.mockReset().mockResolvedValue(READING);
});

const send = async (eventId = 'e1', from = '+8801711000001') => {
  const res = await fetch(`${url}/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-brand-key': 'key-a' },
    body: JSON.stringify({ event_id: eventId, tenant: 'aurora', from, seq: 1, sent_at: '2026-12-21T10:00:00+06:00', text: 'ORD-1?' }),
  });
  return { status: res.status, body: (await res.json()) as any };
};
const rows = async (table: string) => (await owner.query(`select * from ${table}`)).rows;
const DONE = { status: 200, body: { event_id: 'e1', status: 'done', reply: 'Answer to e1', actions: [{ type: 'status' }], policy_version: 1, policy_start_date: '2026-03-01' } };

test('a quick answer comes back at once, and nothing goes to the outbox', async () => {
  expect(await send()).toEqual(DONE);
  expect(await rows('outbox')).toEqual([]);
});

test('fifty copies at once: the message is read once, and everyone gets the same answer', async () => {
  read.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 50)); return READING; });
  const all = await Promise.all(Array.from({ length: 50 }, () => send()));
  expect(read).toHaveBeenCalledTimes(1);
  for (const answer of all) expect(answer).toEqual(DONE);
  expect(await rows('audit')).toHaveLength(1);
});

test('fifty customers at once all get their own answer', async () => {
  const all = await Promise.all(Array.from({ length: 50 }, (_, i) => send(`m${i}`, `+88017110001${String(i).padStart(2, '0')}`)));
  expect(all.map((a) => a.body.reply)).toEqual(all.map((_, i) => `Answer to m${i}`));
});

test('a slow answer: first the holding text, then the answer in the outbox, once', async () => {
  const { timings } = app.get(WebhookController);
  timings.answerMs = 400; // only here: a busy machine may need longer for a quick answer
  let go = () => {};
  read.mockImplementation(() => new Promise((r) => { go = () => r(READING); }));
  const [first, copy] = await Promise.all([send(), send()]);
  for (const r of [first, copy]) expect(r).toMatchObject({ status: 202, body: { status: 'received', actions: [] } });
  expect(await rows('outbox')).toEqual([]);
  go();
  await vi.waitFor(async () => expect(await rows('outbox')).toMatchObject([{ kind: 'late_answer', event_id: 'e1', body: 'Answer to e1' }]));
  expect(await send()).toEqual(DONE);
  expect(await rows('outbox')).toHaveLength(1);
  timings.answerMs = 8_000;
});

test('when answering fails: the holding text at once, and pickup finishes it later', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  read.mockRejectedValueOnce(new Error('model away'));
  expect((await send()).status).toBe(202);
  await owner.query(`update messages set next_at = now()`);
  expect(await app.get(MessagePickup).step()).toBe(true);
  expect(await rows('outbox')).toMatchObject([{ kind: 'late_answer', body: 'Answer to e1' }]);
  expect(log.mock.calls.join()).toContain('model away');
  log.mockRestore();
});
