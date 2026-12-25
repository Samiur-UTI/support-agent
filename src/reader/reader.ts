import type { Form } from '../webhook/form.js';
import { type Reading, RULES_MODE, type SavedCustomerMessage } from '../webhook/process.js';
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
  readonly timings = { totalMs: 12_000, retryAfterMs: 300, pauseMs: 30_000 };
  private failures = 0;
  private pausedUntil = 0;

  /** Without a model (no key), every message is read in rules mode. */
  constructor(private readonly model: Model | null) {}

  read = async (m: SavedCustomerMessage): Promise<Reading> => {
    const started = Date.now();
    const inRulesMode = (because: string, costUsd: number | null = null): Reading => {
      if (this.model) console.warn(`Rules mode: ${because}`);
      const form: Form & { rules_mode_because: string } = { ...readByWords(m.brand, m.text, m.phone), rules_mode_because: because };
      return { form: { ...form }, model: RULES_MODE, promptVersion: null, latencyMs: Date.now() - started, costUsd };
    };
    if (!this.model) return inRulesMode('there is no model');
    // During an outage only one message now and then tries the model. The others are answered at once.
    if (Date.now() < this.pausedUntil) return inRulesMode('the model failed several times and is paused');

    let answer;
    try {
      answer = await this.ask(this.model, userText(m.brand, m.text, null));
      this.failures = 0;
    } catch (e) {
      this.failures += 1;
      if (this.failures >= FAILURES_BEFORE_PAUSE) this.pausedUntil = Date.now() + this.timings.pauseMs;
      return inRulesMode((e as Error).name === 'TimeoutError' ? 'the model was too slow' : (e as Error).message);
    }
    const form = checkForm(answer.text, m.brand, m.text, null);
    if ('wrong' in form) return inRulesMode(`the model's form was refused: ${form.wrong}`, answer.costUsd);
    return { form: { ...form }, model: this.model.name, promptVersion: PROMPT_VERSION, latencyMs: Date.now() - started, costUsd: answer.costUsd };
  };

  /** One quick second try, because a single 429 or 500 is common. Both tries share one time limit. */
  private async ask(model: Model, user: string) {
    const signal = AbortSignal.timeout(this.timings.totalMs);
    try {
      return await model.ask(PROMPT, user, signal);
    } catch (e) {
      if (signal.aborted) throw signal.reason;
      await new Promise((r) => setTimeout(r, this.timings.retryAfterMs));
      return await model.ask(PROMPT, user, signal);
    }
  }
}
const FAILURES_BEFORE_PAUSE = 3;
