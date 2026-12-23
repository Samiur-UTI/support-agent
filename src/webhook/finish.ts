import type { PoolClient } from 'pg';
import { type AuditEntry, writeAudit } from '../refunds/refund.records.js';
import type { Language } from '../refunds/refund.texts.js';

/** A saved message that one holder is working on. The holder may finish it only while lease_token is unchanged. */
export interface HeldMessage {
  brand: string;
  eventId: string;
  phone: string;
  leaseToken: string;
}

/** What to do about one message. There is no amount here: it always comes from the order row. */
export interface Decision {
  reply: string;
  actions: unknown[];
  policyVersion: number | null;
  /** Who or what decided, and from which facts. */
  audit: Pick<AuditEntry, 'actor' | 'action' | 'inputs' | 'model' | 'promptVersion'> & { actorType: 'model' | 'code' };
  refund?: {
    orderId: string;
    state: 'awaiting_approval' | 'ready';
    /** No default on purpose: code has to say "false" to pay without a person. */
    needsPerson: boolean;
    reason: string;
    /** The language of the later "your refund is confirmed". */
    language: Language;
  };
  task?: { kind: string; orderId?: string; note: string };
}

/**
 * Saves the answer and everything it promises, together. Run it as the customer, inside one transaction.
 * False means someone else finished this message or took it over, and nothing was written.
 */
export async function finishMessage(tx: PoolClient, message: HeldMessage, decision: Decision): Promise<boolean> {
  // First, because this row is the lock: a second holder waits here, then finds the message done.
  const finished = await tx.query(`
    update messages set state = 'done', reply = $5, actions = $6, policy_version = $7, decided_at = now()
     where brand = $1 and event_id = $2 and phone = $3 and lease_token = $4 and state = 'received'`,
  [message.brand, message.eventId, message.phone, message.leaseToken,
    decision.reply, JSON.stringify(decision.actions), decision.policyVersion]);
  if (finished.rowCount !== 1) return false;

  const refundOpened = decision.refund ? await openRefund(tx, message, decision.policyVersion, decision.refund) : undefined;
  if (decision.task) {
    // "Do nothing" when the same task is already open.
    await tx.query(
      `insert into tasks (brand, phone, kind, order_id, event_id, note) values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
      [message.brand, message.phone, decision.task.kind, decision.task.orderId, message.eventId, decision.task.note]);
  }
  await writeAudit(tx, {
    ...decision.audit,
    brand: message.brand, phone: message.phone, eventId: message.eventId,
    orderId: decision.refund?.orderId ?? decision.task?.orderId,
    policyVersion: decision.policyVersion ?? undefined,
    inputs: { ...decision.audit.inputs, ...(refundOpened === undefined ? {} : { refund_opened: refundOpened }) },
  });
  return true;
}

/** One refund per order, forever. False means the order already had one. */
async function openRefund(
  tx: PoolClient, message: HeldMessage, policyVersion: number | null, refund: NonNullable<Decision['refund']>,
): Promise<boolean> {
  const order = (await tx.query<{ total_bdt: number }>(
    'select total_bdt from orders where brand = $1 and order_id = $2 and phone = $3',
    [message.brand, refund.orderId, message.phone])).rows[0];
  if (!order) throw new Error('A decision named an order this customer does not have'); // a bug in the decider: save nothing

  const added = await tx.query(`
    insert into refunds (brand, order_id, phone, amount_bdt, state, needs_person, reason, language, source_event_id, policy_version)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict do nothing`,
  [message.brand, refund.orderId, message.phone, order.total_bdt, refund.state, refund.needsPerson, refund.reason,
    refund.language, message.eventId, policyVersion]);
  return added.rowCount === 1;
}
