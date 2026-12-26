import type { PoolClient } from 'pg';
import { productsIn } from '../reader/words.js';
import { writeReply } from '../replies/writer.js';
import type { Decision } from '../webhook/finish.js';
import type { Form } from '../webhook/form.js';
import { type Away, type Decider, type Reading, RULES_MODE, type SavedCustomerMessage } from '../webhook/process.js';
import { decide, type Outcome } from './rules.js';
import { loadSituation, type Situation } from './situation.js';

/** Connects the parts: reading (model or word rules), deciding (plain rules) and writing (approved texts). */
export class ShopDecider implements Decider {
  constructor(readonly read: Decider['read'], private readonly write = writeReply, readonly away: () => Away | null = () => null) {}

  async decide(tx: PoolClient, message: SavedCustomerMessage, reading: Reading, readMore: boolean): Promise<Decision> {
    const form = reading.form as unknown as Form; // checked before it was saved
    const situation = await loadSituation(tx, message);
    const outcome = decide(situation, form, { readMore, rulesMode: reading.model === RULES_MODE, products: productsIn(message.brand, message.text) });
    const policyVersion = situation.policy?.version ?? null;
    const { reply, missing } = this.write(message.brand, form.language, outcome.lines);
    // The customer hears "a colleague will reply" instead. So a colleague has to know about it.
    if (missing.length) {
      outcome.tasks.push({ kind: 'missing_text', note: `The app has no approved text for: ${missing.join(', ')}. Please answer the customer.` });
      outcome.actions.push({ type: 'task', kind: 'missing_text' });
    }
    return toDecision(outcome, situation, reading, reply, policyVersion);
  }
}

function toDecision(o: Outcome, s: Situation, reading: Reading, reply: string, policyVersion: number | null): Decision {
  const { cancel, addressChange, pauseRefund, refund, tasks } = o;
  return {
    reply, actions: o.actions, policyVersion, cancel, addressChange, pauseRefund, refund, tasks,
    audit: {
      actorType: 'code', // always: the model only fills in the form
      actor: reading.model === RULES_MODE ? 'rules mode' : 'rules',
      action: cancel ? 'cancel' : addressChange ? 'address_change' : pauseRefund ? 'refund_pause' : refund ? 'refund_request' : tasks.length ? 'to_person' : 'answer',
      model: reading.model ?? undefined,
      promptVersion: reading.promptVersion ?? undefined,
      // Everything the decision was based on, as it was at that moment.
      inputs: {
        form: reading.form, texts: o.lines.map((l) => l.key), sent_at: s.message.sentAt, received_at: s.message.receivedAt,
        policy_starts_at: s.policy?.starts_at ?? null, orders: s.orders, auto_refunded_today_bdt: s.autoRefundedToday,
        other_messages: s.others.map(({ eventId, relation, certain }) => ({ event_id: eventId, relation, certain })),
      },
    },
  };
}
