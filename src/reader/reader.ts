import type { Form } from '../webhook/form.js';
import { type Away, type Reading, RULES_MODE, type SavedCustomerMessage } from '../webhook/process.js';
import { checkForm } from './check.js';
import type { Model } from './model.js';
import { PROMPT, PROMPT_VERSION, userText } from './prompt.js';
import { readByWords } from './words.js';

/** Reads a message with the model. Whatever goes wrong there, it still returns a reading: our own word rules never fail. */
export class Reader {
  /**
   * Tests make these shorter. After 8 s the customer gets a holding text, and a later answer follows by outbox.
   * With 70 calls at once the slowest took almost 10 s. A right answer after 10 s is better than work for a person.
   */
  readonly timings = { totalMs: 12_000, retryAfterMs: 300, slowMs: 4_000, pauseMs: 30_000 };
  private failures = 0;
  private pausedUntil = 0;
  private failingSince = 0;
  private secondCalls: number[] = [];

  /** Without a model (no key), every message is read in rules mode. */
  constructor(private readonly model: Model | null, private readonly secondCallsPerMinute = 60) {}

  /** Null when the model works. Otherwise how long it has been failing, and if it is paused or the next message may try it. */
  away = (): Away | null => (this.failures >= FAILURES_BEFORE_PAUSE ? { ms: Date.now() - this.failingSince, paused: this.paused } : null);

  /** After several failures nobody asks the model for a while. */
  private get paused(): boolean {
    return Date.now() < this.pausedUntil;
  }

  /** The gate counts messages, not calls. Without this limit, a slow model would get twice as many calls and refuse them all. */
  private maySecond(): boolean {
    const now = Date.now();
    this.secondCalls = this.secondCalls.filter((at) => at > now - 60_000);
    return this.secondCalls.length < this.secondCallsPerMinute && this.secondCalls.push(now) > 0;
  }

  read = async (m: SavedCustomerMessage): Promise<Reading> => {
    const started = Date.now();
    const inRulesMode = (because: string, costUsd: number | null = null): Reading => {
      if (this.model) console.warn(`Rules mode: ${because}`);
      const form: Form & { rules_mode_because: string } = { ...readByWords(m.brand, m.text, m.phone), rules_mode_because: because };
      return { form: { ...form }, model: RULES_MODE, promptVersion: null, latencyMs: Date.now() - started, costUsd };
    };
    if (!this.model) return inRulesMode('there is no model');
    // During an outage only one message now and then tries the model. The others are answered at once.
    if (this.paused) return inRulesMode('the model failed several times and is paused');
    // The pause is over. This message tries the model, and the others wait for its result before they try too.
    if (this.failures >= FAILURES_BEFORE_PAUSE) this.pausedUntil = Date.now() + this.timings.pauseMs;

    let answer;
    try {
      answer = await this.ask(this.model, userText(m.brand, m.text, null));
      this.failures = 0;
      this.pausedUntil = 0;
    } catch (e) {
      this.failures += 1;
      if (this.failures === FAILURES_BEFORE_PAUSE) this.failingSince = started;
      if (this.failures >= FAILURES_BEFORE_PAUSE) this.pausedUntil = Date.now() + this.timings.pauseMs;
      return inRulesMode((e as Error).name === 'TimeoutError' ? 'the model was too slow' : (e as Error).message);
    }
    const form = checkForm(answer.text, m.brand, m.text, null);
    if ('wrong' in form) return inRulesMode(`the model's form was refused: ${form.wrong}`, answer.costUsd);
    return { form: { ...form }, model: this.model.name, promptVersion: PROMPT_VERSION, latencyMs: Date.now() - started, costUsd: answer.costUsd };
  };

  /**
   * At most two calls, and the first good answer counts. The second starts soon after an error, because a single 429 or 500
   * is common, or after 4 s of silence: most answers take 2 s, so a slow call is often stuck. Both share one time limit.
   */
  private async ask(model: Model, user: string) {
    const limit = AbortSignal.timeout(this.timings.totalMs);
    const answered = new AbortController();
    const signal = AbortSignal.any([limit, answered.signal]);
    const first = model.ask(PROMPT, user, signal);
    const failed = new Promise<void>((r) => { first.catch(() => setTimeout(r, this.timings.retryAfterMs)); });
    const second = Promise.race([failed, sleep(this.timings.slowMs)]).then(() => {
      signal.throwIfAborted(); // answered already, or out of time
      return this.maySecond() ? model.ask(PROMPT, user, signal) : first;
    });
    try {
      return await Promise.any([first, second]);
    } catch (e) {
      throw limit.aborted ? limit.reason : (e as AggregateError).errors.at(-1);
    } finally {
      answered.abort(); // nobody needs the slower call any more
    }
  }
}
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref(); });
const FAILURES_BEFORE_PAUSE = 3;
