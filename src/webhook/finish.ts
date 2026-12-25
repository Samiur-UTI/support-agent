import type { PoolClient } from 'pg';
import { type AuditEntry, writeAudit } from '../refunds/refund.records.js';
import { pauseRefund } from '../refunds/refund.pause.js';
import type { Language } from '../refunds/refund.texts.js';

/** A saved message that one holder is working on. The holder may finish it only while lease_token is unchanged. */
export interface HeldMessage {
  brand: string;
  eventId: string;
  phone: string;
  leaseToken: string;
}

/** A fact changed after the decision was made. Nothing is saved, and the message is decided again. */
export class StaleDecision extends Error {}

/** What to do about one message. There is no amount here: it always comes from the order row. */
export interface Decision {
  reply: string;
  actions: unknown[];
  policyVersion: number | null;
  /** Who or what decided, and from which facts. */
  audit: Pick<AuditEntry, 'actor' | 'action' | 'inputs' | 'model' | 'promptVersion'> & { actorType: 'model' | 'code' };
  /** `seenStatus` is the status the decision was based on. If it is different by now, the decision is stale. */
  cancel?: { orderId: string; seenStatus: string };
  addressChange?: { orderId: string; seenStatus: string; address: string };
  /** The customer changed their mind, and the refund was not sent yet. */
  pauseRefund?: { orderId: string };
  refund?: {
    orderId: string;
    state: 'awaiting_approval' | 'ready';
    /** No default on purpose: code has to say "false" to pay without a person. */
    needsPerson: boolean;
    /** The policy asks for a photo, so staff must check it before they approve. */
    photoNeeded?: boolean;
    reason: string;
    /** The language of the later "your refund is confirmed". */
    language: Language;
  };
  tasks?: { kind: string; orderId?: string; note: string }[];
}

/**
 * Saves the answer and everything it promises, together. Run it as the customer, inside one transaction,
 * after lockCustomer.
 * False means someone else finished this message or took it over, and nothing was written.
 */
export async function finishMessage(tx: PoolClient, message: HeldMessage, decision: Decision): Promise<boolean> {
  // First, because of this row a second holder waits here, then finds the message done.
  const finished = await tx.query<{ late: boolean }>(`
    update messages set state = 'done', reply = $5, actions = $6, policy_version = $7, decided_at = now()
     where brand = $1 and event_id = $2 and phone = $3 and lease_token = $4 and state = 'received'
    returning holding_sent_at is not null or attempts > 0 as late`,
  [message.brand, message.eventId, message.phone, message.leaseToken,
    decision.reply, JSON.stringify(decision.actions), decision.policyVersion]);
  if (!finished.rows[0]) return false;
  // The sender got a holding text, or no answer at all because we stopped. So this answer has to follow them.
  if (finished.rows[0].late) {
    await tx.query(`insert into outbox (brand, phone, event_id, kind, body) values ($1, $2, $3, 'late_answer', $4)`,
      [message.brand, message.phone, message.eventId, decision.reply]);
  }

  if (decision.cancel) await changeOrder(tx, message, decision.cancel, `status = 'cancelled'`);
  if (decision.addressChange) await changeOrder(tx, message, decision.addressChange, 'address = $5', [decision.addressChange.address]);
  if (decision.pauseRefund && !(await pauseRefund(tx, { ...message, ...decision.pauseRefund }))) {
    throw new StaleDecision('The refund can no longer be paused');
  }

  const refundOpened = decision.refund ? await openRefund(tx, message, decision.policyVersion, decision.refund) : undefined;
  for (const task of decision.tasks ?? []) {
    // "Do nothing" when the same task is already open.
    await tx.query(
      `insert into tasks (brand, phone, kind, order_id, event_id, note) values ($1, $2, $3, $4, $5, $6) on conflict do nothing`,
      [message.brand, message.phone, task.kind, task.orderId, message.eventId, task.note]);
  }
  await writeAudit(tx, {
    ...decision.audit,
    brand: message.brand, phone: message.phone, eventId: message.eventId,
    orderId: (decision.refund ?? decision.cancel ?? decision.addressChange ?? decision.pauseRefund ?? decision.tasks?.find((t) => t.orderId))?.orderId,
    policyVersion: decision.policyVersion ?? undefined,
    inputs: { ...decision.audit.inputs, ...(refundOpened === undefined ? {} : { refund_opened: refundOpened }) },
  });
  return true;
}

/** `set` is fixed text from this file, never something a customer wrote. */
async function changeOrder(
  tx: PoolClient, message: HeldMessage, order: { orderId: string; seenStatus: string }, set: string, values: unknown[] = [],
): Promise<void> {
  // An order with a known problem never changes without a person, whatever the decision says.
  const changed = await tx.query(`
    update orders set ${set}, updated_at = now()
     where brand = $1 and phone = $2 and order_id = $3 and status = $4 and problems = '{}'`,
  [message.brand, message.phone, order.orderId, order.seenStatus, ...values]);
  if (changed.rowCount !== 1) throw new StaleDecision('The order changed, or may not be changed');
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
    insert into refunds (brand, order_id, phone, amount_bdt, state, needs_person, reason, language, source_event_id, policy_version, photo_needed)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict do nothing`,
  [message.brand, refund.orderId, message.phone, order.total_bdt, refund.state, refund.needsPerson, refund.reason,
    refund.language, message.eventId, policyVersion, refund.photoNeeded ?? false]);
  return added.rowCount === 1;
}
