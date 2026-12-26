import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';

/** One message that is being answered. `brand` is null for one from the queue. */
export interface Place { at: number; brand: string | null }

/**
 * Decides whether a message can be answered now. If not, it is only saved, and pickup answers it when there is room.
 * So the queue is the messages table, which survives a crash, and never the memory of this process.
 */
@Injectable()
export class Gate {
  /**
   * The model allows 300 calls a minute. One message can need two calls, so 240 messages leave some room.
   * Tests change these.
   */
  readonly limits: { perMinute: number; atOnce: number; perCustomer: number };
  private started: Place[] = [];
  private busy = 0;
  private customers = new Map<string, Set<string>>();
  private customersSince = 0;

  constructor(@Inject(CONFIG) config: Config) {
    this.limits = { perMinute: Math.floor(config.messagesPerMinute / config.copies), atOnce: 200, perCustomer: 20 };
  }

  /** For a message that arrives now. One brand gets at most half of the room, so a rush at one shop can't silence the others. */
  enter(brand: string): Place | null {
    this.forgetOld();
    const { perMinute, atOnce } = this.limits;
    if (this.started.length >= perMinute || this.busy >= atOnce) return null;
    if (this.started.filter((s) => s.brand === brand).length >= perMinute / 2) return null;
    return this.start(brand);
  }

  /** For a message from the queue. It leaves a sixth of the room to messages that arrive now. */
  enterFromQueue(): Place | null {
    this.forgetOld();
    const { perMinute, atOnce } = this.limits;
    if (this.started.length >= perMinute * (5 / 6) || this.busy >= atOnce) return null;
    return this.start(null);
  }

  leave(): void {
    this.busy -= 1;
  }

  /** There was nothing to answer after all, so this place counts for nobody. */
  giveBack(place: Place): void {
    this.started = this.started.filter((s) => s !== place);
    this.busy -= 1;
  }

  /**
   * True when this customer sent too many different messages within a minute. Their messages wait for each other in the
   * database, and one phone could use up the connections and the model's daily quota of everybody. Copies count once.
   */
  tooManyFrom(brand: string, phone: string, eventId: string): boolean {
    if (Date.now() - this.customersSince >= 60_000) {
      this.customers = new Map();
      this.customersSince = Date.now();
    }
    const key = `${brand} ${phone}`;
    const events = this.customers.get(key) ?? new Set<string>();
    if (!events.has(eventId) && events.size >= this.limits.perCustomer) return true;
    this.customers.set(key, events.add(eventId));
    return false;
  }

  private start(brand: string | null): Place {
    const place = { at: Date.now(), brand };
    this.started.push(place);
    this.busy += 1;
    return place;
  }

  private forgetOld(): void {
    const minuteAgo = Date.now() - 60_000;
    while (this.started[0] && this.started[0].at <= minuteAgo) this.started.shift();
  }
}
