import type { PoolClient } from 'pg';
import { policyAt } from '../policy/policies.js';
import type { PolicyVersion } from '../policy/settings.js';
import type { RefundState } from '../refunds/refund.records.js';
import { type Form, orderIdsIn, ordersNamedIn } from '../webhook/form.js';
import { RULES_MODE, type SavedCustomerMessage } from '../webhook/process.js';

export type OrderStatus = 'placed' | 'packed' | 'shipped' | 'delivered' | 'cancelled';

export interface Order {
  order_id: string;
  item: string;
  total_bdt: number;
  /** YYYY-MM-DD, or null when the client's file has an impossible date. */
  order_date: string | null;
  status: OrderStatus | null;
  payment: 'bKash' | 'card' | 'COD';
  problems: string[];
  refund: { state: RefundState; uncertain: boolean; reject_reason?: string | null } | null;
  /** True when a message of this customer cancelled it. The client's file also has cancelled orders. */
  cancelled_by_message: boolean;
}

/** Another message of the same customer that is not surely older than this one. */
export interface OtherMessage {
  eventId: string;
  /** "unclear": seq and sent_at contradict each other. */
  relation: 'newer' | 'unclear';
  /** null: nobody has read it. */
  form: Form | null;
  /** False when only our word rules read it, or when it was finished without being read. */
  certain: boolean;
  /** Still waiting, so it can be read now. */
  canRead: boolean;
  orderIds: string[];
}

/** Everything a decision may depend on. All of it belongs to one customer of one brand. */
export interface Situation {
  message: Pick<SavedCustomerMessage, 'text' | 'sentAt' | 'receivedAt'>;
  policy: PolicyVersion | null;
  /** Newest first. */
  orders: Order[];
  /** What went back to this customer today without a person, by our clock in Dhaka. */
  autoRefundedToday: number;
  others: OtherMessage[];
}

/** Run it as the customer, after lockCustomer. Row-level security hides every other customer's rows. */
export async function loadSituation(tx: PoolClient, m: SavedCustomerMessage): Promise<Situation> {
  // sentAt comes from the sender. A date in the future must not choose a policy that has not started.
  const policy = await policyAt(tx, m.brand, new Date(Math.min(m.sentAt.getTime(), m.receivedAt.getTime())));
  const { rows: orders } = await tx.query<Order>(`
    select o.order_id, o.item, o.total_bdt, o.order_date::text, o.status, o.payment, o.problems,
           case when r.order_id is not null then json_build_object('state', r.state, 'uncertain', r.uncertain, 'reject_reason', r.reject_reason) end as refund,
           exists (select 1 from messages m where m.brand = o.brand and m.phone = o.phone
                    and m.actions @> jsonb_build_array(jsonb_build_object('type', 'cancel', 'order_id', o.order_id))) as cancelled_by_message
      from orders o left join refunds r on r.brand = o.brand and r.order_id = o.order_id
     where o.brand = $1 and o.phone = $2
     order by o.order_date desc nulls last, o.order_id desc`, [m.brand, m.phone]);
  const { rows: [today] } = await tx.query<{ total: number }>(`
    select coalesce(sum(amount_bdt), 0)::int as total from refunds
     where brand = $1 and phone = $2 and not needs_person
       and created_at >= date_trunc('day', now() at time zone 'Asia/Dhaka') at time zone 'Asia/Dhaka'`, [m.brand, m.phone]);
  return { message: m, policy, orders, autoRefundedToday: today!.total, others: await loadOthers(tx, m, orders) };
}

interface OtherRow { event_id: string; seq: string; sent_at: Date; received_at: Date; text: string; form: Form | null; model: string | null; state: string }

async function loadOthers(tx: PoolClient, m: SavedCustomerMessage, own: Order[]): Promise<OtherMessage[]> {
  const { rows } = await tx.query<OtherRow>(`
    select event_id, seq, sent_at, received_at, text, form, model, state from messages
     where brand = $1 and phone = $2 and event_id <> $3 and (seq >= $4 or sent_at >= $5)`, [m.brand, m.phone, m.eventId, m.seq, m.sentAt]);
  return rows.flatMap((row) => {
    const relation = compare({ seq: Number(row.seq), sentAt: row.sent_at, receivedAt: row.received_at }, m);
    return relation === 'older' ? [] : [{
      eventId: row.event_id, relation, form: row.form,
      certain: row.form !== null && row.model !== RULES_MODE,
      canRead: row.form === null && row.state === 'received',
      // "I got 1005, don't cancel my other order": the model read no order, so it can mean any of them.
      orderIds: orderIdsIn(row.text).length || row.form?.order_id ? ordersNamedIn(row.text, own) : [],
    }];
  });
}

type Moment = Pick<SavedCustomerMessage, 'seq' | 'sentAt' | 'receivedAt'>;

/** Is `a` newer than `b`? seq is the order the customer sent them. Many senders repeat it, and then the clocks decide. */
export function compare(a: Moment, b: Moment): 'newer' | 'older' | 'unclear' {
  const seq = Math.sign(a.seq - b.seq);
  const sent = Math.sign(a.sentAt.getTime() - b.sentAt.getTime());
  if (seq && sent && seq !== sent) return 'unclear'; // for example, a sender that starts again at 1
  const order = seq || sent || Math.sign(a.receivedAt.getTime() - b.receivedAt.getTime());
  return order > 0 ? 'newer' : order < 0 ? 'older' : 'unclear';
}
