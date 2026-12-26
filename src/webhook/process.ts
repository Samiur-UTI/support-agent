import { type BeforeApplicationShutdown, Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db } from '../db/db.js';
import { lockCustomer } from '../db/lock.js';
import { UnreadMessages } from '../decide/rules.js';
import type { CustomerMessage } from './event.js';
import { type Decision, finishMessage, type HeldMessage, StaleDecision } from './finish.js';
import { colleagueReply } from './holding.js';

/** What was understood from one message. It is saved, so a restart does not pay for the model again. */
export interface Reading {
  form: Record<string, unknown>;
  /** RULES_MODE when no model answered and our own word rules read it. */
  model: string | null;
  promptVersion: string | null;
  latencyMs: number | null;
  costUsd: number | null;
}

export const RULES_MODE = 'rules';

export interface SavedCustomerMessage extends CustomerMessage {
  /** Our own clock. `sentAt` comes from the sender and may be wrong. */
  receivedAt: Date;
}

export interface Away { ms: number; paused: boolean }
export interface Decider {
  /** Slow: may call the model. No transaction is open and nothing is locked. */
  read(message: SavedCustomerMessage): Promise<Reading>;
  /** Not null while the model is away. Messages in the queue then wait for it: their senders already got a holding text. */
  away?(): Away | null;
  /**
   * Quick: only the database. It must not change anything itself: finishMessage does that, in the same transaction.
   * With `readMore` it may throw UnreadMessages, when a newer message has to be read first.
   */
  decide(tx: PoolClient, message: SavedCustomerMessage, reading: Reading, readMore: boolean): Promise<Decision>;
}
export const DECIDER = Symbol('DECIDER');

export interface ClaimedMessage extends HeldMessage {
  /** How often pickup has claimed it. 0 for the request that saved it. */
  attempts: number;
}

/** After this many tries by pickup, a person gets the message. */
export const MAX_ATTEMPTS = 5;
const STALE_RETRIES = 3;
/** Reading newer messages first takes time, and more can arrive meanwhile. After this many rounds a person decides. */
const READ_ROUNDS = 2;

/** Answers one saved message. The webhook and pickup both use it, so there is only one way to an answer. */
@Injectable()
export class MessageProcessor implements BeforeApplicationShutdown {
  private readonly busy = new Set<Promise<unknown>>();
  /** Messages being read right now. Messages that arrive together need each other, and one model call is enough. */
  private readonly reads = new Map<string, Promise<Reading | null>>();

  constructor(
    @Inject(Db) private readonly db: Db,
    @Optional() @Inject(DECIDER) private readonly decider?: Decider,
  ) {}

  /** False means messages are only saved, and wait. */
  get ready(): boolean {
    return this.decider !== undefined;
  }

  get modelAway(): Away | null {
    return this.decider?.away?.() ?? null;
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

    const { decider } = this;
    const reading = found.reading ?? (await this.readOnce(decider, found.message));
    if (!reading) return false;

    let rounds = 0;
    for (let stale = 0; ; ) {
      try {
        return await this.inLock(held, (tx) => decider.decide(tx, found.message, reading, rounds < READ_ROUNDS));
      } catch (e) {
        // Everything was rolled back and the lock is free. So decide again, with the new facts or the newer messages.
        if (e instanceof UnreadMessages) rounds = (await this.readOthers(decider, held, e.eventIds)) ? rounds + 1 : READ_ROUNDS;
        else if (!(e instanceof StaleDecision) || (stale += 1) >= STALE_RETRIES) throw e;
      }
    }
  }

  /** Reads newer messages of the same customer before their own turn. False when one of them could not be read. */
  private async readOthers(decider: Decider, held: HeldMessage, eventIds: string[]): Promise<boolean> {
    const results = await Promise.allSettled(eventIds.map(async (eventId) => {
      const other = await this.load({ ...held, eventId });
      if (other && !other.reading) await this.readOnce(decider, other.message);
    }));
    return results.every((r) => r.status === 'fulfilled');
  }

  /** Reads a message and saves what was understood. The first saved reading counts for everyone. */
  private readOnce(decider: Decider, message: SavedCustomerMessage): Promise<Reading | null> {
    const key = `${message.brand} ${message.eventId}`;
    let read = this.reads.get(key);
    if (!read) {
      read = decider.read(message).then((r) => this.saveReading(message, r)).finally(() => this.reads.delete(key));
      this.reads.set(key, read);
    }
    return read;
  }

  /** Decide and save as one step that no other message of this customer can interrupt. */
  private inLock(held: HeldMessage, decide: (tx: PoolClient) => Promise<Decision>): Promise<boolean> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => {
      await lockCustomer(tx, held.brand, held.phone);
      return finishMessage(tx, held, await decide(tx));
    });
  }

  /** Reads the text as the customer, so row-level security still applies. */
  private load(held: Omit<HeldMessage, 'leaseToken'>): Promise<{ message: SavedCustomerMessage; reading: Reading | null } | null> {
    return this.db.asCustomer(held.brand, held.phone, async (tx) => {
      const row = (await tx.query<{ seq: string; sent_at: Date; received_at: Date; text: string } & ReadingRow>(`
        select seq, sent_at, received_at, text, form, model, prompt_version, latency_ms, cost_usd from messages
         where brand = $1 and event_id = $2 and state = 'received'`, [held.brand, held.eventId])).rows[0];
      if (!row) return null;
      return {
        message: {
          eventId: held.eventId, brand: held.brand, phone: held.phone,
          seq: Number(row.seq), // checked to be a safe whole number before it was saved
          sentAt: row.sent_at, receivedAt: row.received_at, text: row.text,
        },
        reading: toReading(row),
      };
    });
  }

  /** null: the message was finished in the meantime, without a reading. */
  private saveReading({ brand, phone, eventId }: CustomerMessage, r: Reading): Promise<Reading | null> {
    return this.db.asCustomer(brand, phone, async (tx) => {
      await tx.query(`
        update messages set form = $3, model = $4, prompt_version = $5, latency_ms = $6, cost_usd = $7
         where brand = $1 and event_id = $2 and form is null and state = 'received'`,
      [brand, eventId, JSON.stringify(r.form), r.model, r.promptVersion, r.latencyMs, r.costUsd]);
      const row = (await tx.query<ReadingRow>(
        'select form, model, prompt_version, latency_ms, cost_usd from messages where brand = $1 and event_id = $2', [brand, eventId])).rows[0];
      return row ? toReading(row) : null;
    });
  }
}

interface ReadingRow {
  form: Record<string, unknown> | null; model: string | null; prompt_version: string | null; latency_ms: number | null; cost_usd: string | null;
}

const toReading = (row: ReadingRow): Reading | null => row.form && {
  form: row.form, model: row.model, promptVersion: row.prompt_version, latencyMs: row.latency_ms,
  costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
};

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
