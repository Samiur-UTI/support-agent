import { type BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import { BRANDS } from '../config.js';
import { Db } from '../db/db.js';
import { Gate } from './gate.js';
import { MESSAGE_LEASE_SECONDS } from './messages.store.js';
import { type ClaimedMessage, MessageProcessor } from './process.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Finishes messages that nobody finished, for example because the app stopped halfway.
 * Without a decider it stays off, so messages simply wait in the table.
 */
@Injectable()
export class MessagePickup implements BeforeApplicationShutdown {
  /** Tests make these smaller. */
  readonly timings = { leaseMs: MESSAGE_LEASE_SECONDS * 1_000, idleMs: 1_000, fullMs: 100, loops: 4, waitForModelMs: 10 * 60_000 };
  /** Every claim prefers the next brand. So a long queue of one shop can't keep the others waiting. */
  private turn = 0;
  private readonly working = new Set<Promise<unknown>>();
  private loops: Promise<void>[] = [];
  private stopping = false;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MessageProcessor) private readonly processor: MessageProcessor,
    @Inject(Gate) private readonly gate: Gate,
  ) {}

  /** False means it stays off, because there is no decider yet. */
  start(): boolean {
    if (!this.processor.ready) return false;
    this.stopping = false;
    if (!this.loops.length) this.loops = Array.from({ length: this.timings.loops }, (_, i) => this.run(i === 0));
    return true;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all(this.loops);
    this.loops = [];
    await Promise.all(this.working);
  }

  beforeApplicationShutdown(): Promise<void> {
    return this.stop();
  }

  /** Takes messages while there is room, and does not wait for their answers: most of that time is the model's. */
  private async run(first: boolean): Promise<void> {
    while (!this.stopping) {
      // While the model is away, one message now and then finds out if it is back. The others wait.
      const trying = this.waitsForModel();
      if (trying && !first) { await sleep(this.timings.idleMs); continue; }
      const place = this.gate.enterFromQueue();
      if (!place) { await sleep(this.timings.fullMs); continue; }
      let held: ClaimedMessage | undefined;
      try {
        held = await this.claim(trying);
      } catch (e) {
        this.complain(e);
      }
      if (!held) { this.gate.giveBack(place); await sleep(this.timings.idleMs); continue; }
      const work = this.processor.handle(held).catch((e: unknown) => this.complain(e)).finally(() => { this.gate.leave(); this.working.delete(work); });
      this.working.add(work);
      if (trying) await work;
    }
  }

  /** Only the message: the error's other fields can hold the customer's text. The lease ends, then we try again. */
  private complain(e: unknown): void {
    console.error(`Message pickup: ${(e as Error).message}`);
  }

  /** Works on one message that is due. False means there was none. */
  async step(): Promise<boolean> {
    if (!this.processor.ready) return false;
    const held = await this.claim();
    if (!held) return false;
    await this.processor.handle(held);
    return true;
  }

  /** After ten minutes without the model nobody waits any longer, and the word rules read the messages. */
  private waitsForModel(): boolean {
    const away = this.processor.modelAway;
    return away !== null && away.ms < this.timings.waitForModelMs;
  }

  /**
   * The pickup role finds messages of every customer, but it cannot read their text.
   * With `trying` it takes those first whose sender has heard nothing yet, for example after a crash. The others wait
   * until the reader's pause is over. Then one of them tries the model.
   */
  async claim(trying = this.waitsForModel()): Promise<ClaimedMessage | undefined> {
    const brand = BRANDS[(this.turn += 1) % BRANDS.length];
    const mayTry = !trying || !this.processor.modelAway?.paused;
    const held = await this.db.asPickup(async (tx) => (await tx.query<ClaimedMessage>(`
      with due as materialized ( -- run once, so "limit 1" really takes one
        select brand, event_id from messages
         where state <> 'done' and next_at <= now() and ($3 or holding_sent_at is null)
         order by $4 and holding_sent_at is null desc, brand = $2 desc, next_at limit 1 for update skip locked)
      update messages m
         set attempts = m.attempts + 1, lease_token = m.lease_token + 1, next_at = now() + $1 * interval '1 millisecond'
        from due
       where m.brand = due.brand and m.event_id = due.event_id
      returning m.brand, m.event_id as "eventId", m.phone, m.lease_token as "leaseToken", m.attempts`, [this.timings.leaseMs, brand, mayTry, trying])).rows[0]);
    if (!trying) this.gate.queueWaits = held !== undefined;
    return held;
  }
}
