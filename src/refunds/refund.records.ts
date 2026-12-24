import type { PoolClient } from 'pg';
import { fillText } from '../replies/texts.js';
import { type Language, refundConfirmedText } from './refund.texts.js';

export type RefundState = 'awaiting_approval' | 'ready' | 'sending' | 'unknown' | 'confirmed' | 'rejected' | 'needs_review';

/** The parts of a refund that the customer's news and the audit need. */
export interface RefundFacts {
  brand: string;
  order_id: string;
  phone: string;
  amount_bdt: number;
  language: Language;
}

/** Notes that start like this mean the provider has a refund we can't explain, so money may have moved. */
export const PROVIDER_ALREADY_SHOWS = 'the provider already shows';

// Both inserts have no "returning" and no "on conflict (...)": the worker and the customer may add rows here, never read them.

/** The one message that says "refunded". Call it only in the transaction that sets the state to confirmed. */
export async function tellCustomer(tx: PoolClient, refund: RefundFacts): Promise<void> {
  await tx.query(
    `insert into outbox (brand, phone, order_id, kind, body) values ($1, $2, $3, 'refund_confirmed', $4)`,
    [refund.brand, refund.phone, refund.order_id, refundConfirmedText(refund.language, refund.order_id, refund.amount_bdt)],
  );
}

/** The customer hears why, in the words that a colleague wrote for them. */
export async function tellCustomerWhyNot(tx: PoolClient, refund: RefundFacts, reason: string): Promise<void> {
  await tx.query(
    `insert into outbox (brand, phone, order_id, kind, body) values ($1, $2, $3, 'refund_rejected', $4)`,
    [refund.brand, refund.phone, refund.order_id,
      fillText('refund_rejected', refund.language, { order: refund.order_id, amount: refund.amount_bdt, reason })],
  );
}

export interface AuditEntry {
  brand: string;
  phone?: string; // empty when it is not about one customer, such as a new policy
  orderId?: string;
  eventId?: string;
  actorType: 'model' | 'code' | 'staff' | 'worker';
  actor: string;
  action: string;
  inputs?: Record<string, unknown>;
  policyVersion?: number;
  model?: string;
  promptVersion?: string;
}

export async function writeAudit(tx: PoolClient, e: AuditEntry): Promise<void> {
  await tx.query(
    `insert into audit (brand, phone, order_id, event_id, actor_type, actor, action, inputs, policy_version, model, prompt_version)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [e.brand, e.phone, e.orderId, e.eventId, e.actorType, e.actor, e.action, JSON.stringify(e.inputs ?? {}),
      e.policyVersion, e.model, e.promptVersion],
  );
}
