import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { loadConfig } from '../src/config.js';
import { Gate } from '../src/webhook/gate.js';
import { MessagePickup } from '../src/webhook/pickup.js';
import type { Away, Decider } from '../src/webhook/process.js';
import { testConfig } from './support/config.js';
import { freshDatabase } from './support/database.js';

describe('the gate', () => {
  afterEach(() => { vi.useRealTimers(); });
  const gate = (perMinute: number, over: Partial<Gate['limits']> = {}) => {
    const g = new Gate(testConfig());
    Object.assign(g.limits, { perMinute, ...over });
    return g;
  };
  const enter = (g: Gate, brand: string, times: number) => Array.from({ length: times }, () => g.enter(brand)).filter(Boolean).length;

  test('starts no more than the limit within a minute, and goes on after it', () => {
    vi.useFakeTimers();
    const g = gate(12);
    expect(enter(g, 'aurora', 5) + enter(g, 'bytekart', 5) + enter(g, 'greenleaf', 5)).toBe(12);
    vi.advanceTimersByTime(59_000);
    expect(g.enter('greenleaf')).toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(g.enter('greenleaf')).not.toBeNull();
  });

  test('a rush at one brand leaves half of the room to the others, and the queue never takes the last part', () => {
    const g = gate(12);
    expect(enter(g, 'bytekart', 100)).toBe(6);
    let queued = 0;
    while (g.enterFromQueue()) queued += 1;
    expect(queued).toBe(4); // 10 of 12
    expect(enter(g, 'greenleaf', 100)).toBe(2);
  });

  test('messages in progress have their own limit, and a place that was given back counts for nobody', () => {
    const g = gate(1_000, { atOnce: 2 });
    const [a, b] = [g.enter('aurora')!, g.enter('aurora')!];
    expect(g.enter('aurora')).toBeNull();
    g.leave();
    expect(g.enter('aurora')).not.toBeNull();
    const small = gate(2);
    small.giveBack(small.enter('aurora')!);
    expect(small.enter('aurora')).not.toBeNull();
    expect([a, b].every(Boolean)).toBe(true);
  });

  test('one customer: 20 different messages a minute, copies count once', () => {
    vi.useFakeTimers();
    const g = gate(1_000);
    const send = (event: string, phone = 'p1') => g.tooManyFrom('aurora', phone, event);
    for (let i = 0; i < 20; i += 1) expect(send(`e${i}`)).toBe(false);
    expect([send('e20'), send('e3'), send('e20', 'p2'), g.tooManyFrom('bytekart', 'p1', 'e20')]).toEqual([true, false, false, false]);
    vi.advanceTimersByTime(60_000);
    expect(send('e20')).toBe(false);
  });

  test('a steady stream of new messages does not stop the queue', () => {
    vi.useFakeTimers();
    const g = gate(240, { atOnce: 1e9 });
    g.queueWaits = true;
    let [queued, direct] = [0, 0];
    for (let s = 0; s < 600; s += 1) { // ten minutes with 600 new messages a minute
      for (let i = 0; i < 10; i += 1) if (g.enter(i % 2 ? 'aurora' : 'bytekart')) direct += 1;
      for (let i = 0; i < 10; i += 1) if (g.enterFromQueue()) queued += 1;
      vi.advanceTimersByTime(1_000);
    }
    expect(queued).toBeGreaterThanOrEqual(1_200); // half of all places
    expect(direct).toBeGreaterThanOrEqual(400);
  });

  test('two copies of the app share the limit of the model', () => {
    expect(new Gate(testConfig({ messagesPerMinute: 240, copies: 2 })).limits.perMinute).toBe(120);
    const env = { PAYMENTS_URL: 'x', PROBE_KEY: 'x', BRAND_KEY_AURORA: '1', BRAND_KEY_BYTEKART: '2', BRAND_KEY_GREENLEAF: '3', DB_HOST: 'x', DB_NAME: 'x', DB_ROLE_SECRET: 'x' };
    expect(loadConfig(env)).toMatchObject({ messagesPerMinute: 240, copies: 1 });
    expect(() => loadConfig({ ...env, APP_COPIES: '0' })).toThrow('APP_COPIES');
  });
});

describe('a rush at the webhook', () => {
  const READING = { form: {}, model: null, promptVersion: null, latencyMs: null, costUsd: null };
  const answered: string[] = [];
  let away: Away | null = null;
  const decider: Decider = {
    away: () => away,
    read: async () => READING,
    decide: async (_tx, m) => {
      answered.push(m.eventId);
      return { reply: `Answer to ${m.eventId}`, actions: [], policyVersion: 1, audit: { actorType: 'code', actor: 'test', action: 'answered' } };
    },
  };
  let owner: Client;
  let drop: () => Promise<void>;
  let app: INestApplication;
  let url: string;
  beforeAll(async () => {
    const fresh = await freshDatabase();
    ({ owner, drop } = fresh);
    app = (await Test.createTestingModule({ imports: [AppModule.with(testConfig({}, fresh.name), decider)] }).compile()).createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    app.get(MessagePickup).timings.idleMs = 20;
  });
  afterAll(async () => { await app.close(); await drop(); });
  beforeEach(async () => {
    await owner.query('truncate messages, outbox, audit, tasks');
    answered.length = 0;
    app.get(Gate).limits.perMinute = 0; // no room at all
    app.get(Gate).limits.perCustomer = 20;
  });

  const KEYS = { aurora: 'key-a', bytekart: 'key-b', greenleaf: 'key-g' };
  const send = async (eventId: string, brand: keyof typeof KEYS = 'aurora', from = '+8801711000001') => {
    const res = await fetch(`${url}/webhook`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-brand-key': KEYS[brand] },
      body: JSON.stringify({ event_id: eventId, tenant: brand, from, seq: 1, sent_at: '2026-12-21T10:00:00+06:00', text: 'ORD-1?' }),
    });
    return { status: res.status, body: (await res.json()) as { status?: string; reply?: string; message?: string } };
  };
  const messages = async () => (await owner.query<{ event_id: string; state: string; attempts: number; holding_sent_at: Date | null; due: boolean }>(
    'select event_id, state, attempts, holding_sent_at, next_at <= now() as due from messages order by event_id')).rows;

  test('no room: the message is saved, the holding text comes at once, and pickup answers it once', async () => {
    const started = Date.now();
    expect(await send('e1')).toMatchObject({ status: 202, body: { status: 'received', reply: expect.stringContaining('We have your message') } });
    expect(await send('e1')).toMatchObject({ status: 202 }); // a copy does not wait either
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await messages()).toMatchObject([{ state: 'received', holding_sent_at: expect.any(Date), due: true }]);

    app.get(Gate).limits.perMinute = 1_000;
    app.get(MessagePickup).start();
    await vi.waitFor(async () => expect((await messages())[0]!.state).toBe('done'));
    await app.get(MessagePickup).stop();
    expect((await owner.query('select kind, body from outbox')).rows).toEqual([{ kind: 'late_answer', body: 'Answer to e1' }]);
    expect(await send('e1')).toMatchObject({ status: 200, body: { reply: 'Answer to e1' } });
    expect(answered).toEqual(['e1']);
  });

  test('while there is no room, pickup claims nothing, so waiting never counts as a failed try', async () => {
    await send('e1');
    app.get(MessagePickup).start();
    await new Promise((r) => setTimeout(r, 300));
    await app.get(MessagePickup).stop();
    expect(await messages()).toMatchObject([{ state: 'received', attempts: 0 }]);
  });

  test('while the model is away the queue waits for it, but not longer than ten minutes', async () => {
    await send('e1');
    await send('e2');
    app.get(Gate).limits.perMinute = 1_000;
    const pickup = app.get(MessagePickup);
    away = { ms: 60_000, paused: true };
    expect(await pickup.step()).toBe(false);
    // The sender of this one has heard nothing yet, because the app stopped. It does not wait.
    await owner.query(`update messages set holding_sent_at = null where event_id = 'e2'`);
    expect([await pickup.step(), await pickup.step()]).toEqual([true, false]);
    away = { ms: 60_000, paused: false }; // the pause is over: one may try the model
    expect(await pickup.step()).toBe(true);
    expect(answered).toEqual(['e2', 'e1']);
    app.get(Gate).limits.perMinute = 0;
    await send('e3');
    away = { ms: 11 * 60_000, paused: true };
    expect(await pickup.step()).toBe(true);
    away = null;
  });

  test('a long queue of one brand does not keep another brand waiting', async () => {
    for (let i = 0; i < 9; i += 1) await send(`b${i}`, 'bytekart', `+88017110001${String(i).padStart(2, '0')}`);
    await send('g1', 'greenleaf');
    app.get(Gate).limits.perMinute = 1_000;
    const pickup = app.get(MessagePickup);
    for (let i = 0; i < 3; i += 1) await pickup.step();
    expect(answered).toContain('g1');
  });

  test('one customer who sends too much gets 429, nothing is saved, and others are not touched', async () => {
    app.get(Gate).limits.perCustomer = 2;
    const phone = '+8801711000777';
    expect([await send('s1', 'aurora', phone), await send('s2', 'aurora', phone), await send('s3', 'aurora', phone), await send('o1', 'aurora', '+8801711000778')].map((a) => a.status)).toEqual([202, 202, 429, 202]);
    expect((await messages()).map((m) => m.event_id)).toEqual(['o1', 's1', 's2']);
    app.get(Gate).limits.perCustomer = 0;
    expect((await send('s1', 'aurora', phone)).status).toBe(202); // a repeat of a saved message is always welcome
  });
});
