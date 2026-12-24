import type { PoolClient } from 'pg';
import { policyAt } from '../policy/policies.js';
import type { PolicyVersion } from '../policy/settings.js';
import type { RefundState } from '../refunds/refund.records.js';
import type { SavedCustomerMessage } from '../webhook/process.js';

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
  refund: { state: RefundState; uncertain: boolean } | null;
  /** True when a message of this customer cancelled it. The client's file also has cancelled orders. */
  cancelled_by_message: boolean;
}

/** Everything a decision may depend on. All of it belongs to one customer of one brand. */
export interface Situation {
  message: Pick<SavedCustomerMessage, 'text' | 'sentAt' | 'receivedAt'>;
  policy: PolicyVersion | null;
  /** Newest first. */
  orders: Order[];
  /** What went back to this customer today without a person, by our clock in Dhaka. */
  autoRefundedToday: number;
}

/** Run it as the customer, after lockCustomer. Row-level security hides every other customer's rows. */
export async function loadSituation(tx: PoolClient, m: SavedCustomerMessage): Promise<Situation> {
  // sentAt comes from the sender. A date in the future must not choose a policy that has not started.
  const policy = await policyAt(tx, m.brand, new Date(Math.min(m.sentAt.getTime(), m.receivedAt.getTime())));
  const { rows: orders } = await tx.query<Order>(`
    select o.order_id, o.item, o.total_bdt, o.order_date::text, o.status, o.payment, o.problems,
           case when r.order_id is not null then json_build_object('state', r.state, 'uncertain', r.uncertain) end as refund,
           exists (select 1 from messages m where m.brand = o.brand and m.phone = o.phone
                    and m.actions @> jsonb_build_array(jsonb_build_object('type', 'cancel', 'order_id', o.order_id))) as cancelled_by_message
      from orders o left join refunds r on r.brand = o.brand and r.order_id = o.order_id
     where o.brand = $1 and o.phone = $2
     order by o.order_date desc nulls last, o.order_id desc`, [m.brand, m.phone]);
  const { rows: [today] } = await tx.query<{ total: number }>(`
    select coalesce(sum(amount_bdt), 0)::int as total from refunds
     where brand = $1 and phone = $2 and not needs_person
       and created_at >= date_trunc('day', now() at time zone 'Asia/Dhaka') at time zone 'Asia/Dhaka'`, [m.brand, m.phone]);
  return { message: m, policy, orders, autoRefundedToday: today!.total };
}
