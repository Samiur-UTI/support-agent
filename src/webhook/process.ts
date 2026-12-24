import { type BeforeApplicationShutdown, Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { lockCustomer } from '../db/lock.js';
import type { CustomerMessage } from './event.js';
import { type Decision, finishMessage, type HeldMessage, StaleDecision } from './finish.js';
import { colleagueReply } from './holding.js';

/** What was understood from one message. It is saved, so a restart does not pay for the model again. */
export interface Reading {
  form: Record<string, unknown>;
  /** Empty when no model read it. */
  model: string | null;
  promptVersion: string | null;
  latencyMs: number | null;
  costUsd: number | null;
}

export interface SavedCustomerMessage extends CustomerMessage {
  /** Our own clock. `sentAt` comes from the sender and may be wrong. */
  receivedAt: Date;
}

export interface Decider {
  /** Slow: may call the model. No transaction is open and nothing is locked. */
  read(message: SavedCustomerMessage): Promise<Reading>;
  /** Quick: only the database. It must not change anything itself: finishMessage does that, in the same transaction. */
  decide(tx: PoolClient, message: SavedCustomerMessage, reading: Reading): Promise<Decision>;
}
export const DECIDER = Symbol('DECIDER');

export interface ClaimedMessage extends HeldMessage {
  /** How often pickup has claimed it. 0 for the request that saved it. */
  attempts: number;
}

/** After this many tries by pickup, a person gets the message. */
export const MAX_ATTEMPTS = 5;
const STALE_RETRIES = 3;

/** Answers one saved message. The webhook and pickup both use it, so there is only one way to an answer. */
@Injectable()
export class MessageProcessor implements BeforeApplicationShutdown {
  private readonly busy = new Set<Promise<unknown>>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Optional() @Inject(DECIDER) private readonly decider?: Decider,
  ) {}

  /** False means messages are only saved, and wait. */
  get ready(): boolean {
    return this.decider !== undefined;
  }

  /** False means someone else finished this message or took it over. */
  handle(held: ClaimedMessage): Promise<boolean> {
    const work = this.work(held).finally(() => this.busy.delete(work));
    this.busy.add(work);
    return work;
  }

  /** The database closes after this, so answers in progress are saved first. */
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled(this.busy);
  }

  private async work(held: ClaimedMessage): Promise<boolean> {
    if (!this.decider) return false;
    const found = await this.load(held);
    if (!found) return false;
    if (held.attempts > MAX_ATTEMPTS) return this.inLock(held, async () => giveToPerson(found.message, held.attempts));

    const reading = found.reading ?? (await this.decider.read(found.message));
    if (!found.reading && !(await this.saveReading(held, reading))) return false;

    const { decider } = this;
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.inLock(held, (tx) => decider.decide(tx, found.message, reading));
      } catch (e) {
        // Everything was rolled back, so decide again with the new facts.
        if (!(e instanceof StaleDecision) || tries >= STALE_RETRIES) throw e;
      }
    }
  }

  /** Decide and save as one step that no other message of this customer can interrupt. */
  private inLock(held: HeldMessage, decide: (tx: PoolClient) => Promise<Decision>): Promise<boolean> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => {
      await lockCustomer(tx, held.brand, held.phone);
      return finishMessage(tx, held, await decide(tx));
    });
  }

  /** Reads the text as the customer, so row-level security still applies. */
  private load(held: HeldMessage): Promise<{ message: SavedCustomerMessage; reading: Reading | null } | null> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => {
      const row = (await tx.query<{
        seq: string; sent_at: Date; received_at: Date; text: string;
        form: Record<string, unknown> | null; model: string | null; prompt_version: string | null; latency_ms: number | null; cost_usd: string | null;
      }>(`
        select seq, sent_at, received_at, text, form, model, prompt_version, latency_ms, cost_usd from messages
         where brand = $1 and event_id = $2 and lease_token = $3 and state = 'received'`,
      [held.brand, held.eventId, held.leaseToken])).rows[0];
      if (!row) return null;
      return {
        message: {
          eventId: held.eventId, brand: held.brand, phone: held.phone,
          seq: Number(row.seq), // checked to be a safe whole number before it was saved
          sentAt: row.sent_at, receivedAt: row.received_at, text: row.text,
        },
        reading: row.form && {
          form: row.form, model: row.model, promptVersion: row.prompt_version, latencyMs: row.latency_ms,
          costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
        },
      };
    });
  }

  private saveReading(held: HeldMessage, r: Reading): Promise<boolean> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => (await tx.query(`
      update messages set form = $4, model = $5, prompt_version = $6, latency_ms = $7, cost_usd = $8
       where brand = $1 and event_id = $2 and lease_token = $3 and state = 'received'`,
    [held.brand, held.eventId, held.leaseToken, JSON.stringify(r.form), r.model, r.promptVersion, r.latencyMs, r.costUsd])).rowCount === 1);
  }
}

/** This message failed again and again. Change nothing, tell the customer who will answer, and give it to a person. */
function giveToPerson(message: CustomerMessage, attempts: number): Decision {
  return {
    reply: colleagueReply(message.text),
    actions: [{ type: 'handover' }],
    policyVersion: null,
    audit: { actorType: 'code', actor: 'pickup', action: 'gave_up', inputs: { attempts } },
    tasks: [{ kind: 'unanswered', note: 'The system could not answer this message. Please reply to the customer.' }],
  };
}
