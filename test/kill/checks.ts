import type { Client } from 'pg';

export interface ProviderRow { tenant: string; order_id: string; amount_bdt: number; refund_id: string }

export interface Totals {
  orders: number;
  confirmed: number;
  /** Of the confirmed ones: found later in the provider's list, because the answer was lost. */
  confirmedByLookup: number;
  withPerson: number;
  refundedTwice: number;
  violations: string[];
}

/** Everything the provider remembers, for every brand. Only a test may ask without a filter. */
export async function providerList(url: string): Promise<ProviderRow[]> {
  return ((await (await fetch(`${url}/refunds`)).json()) as { refunds: ProviderRow[] }).refunds;
}

/** True when no message and no refund is waiting any more. */
export async function isSettled(owner: Client): Promise<boolean> {
  const { rows } = await owner.query(`
    select (select count(*) from messages where state <> 'done')::int
         + (select count(*) from refunds where state not in ('confirmed', 'needs_review'))::int as waiting`);
  return rows[0].waiting === 0;
}

/** The final check. It asks the database and the provider directly, never the app. `sent` holds one order per message. */
export async function check(owner: Client, mockUrl: string, sent: string[]): Promise<Totals> {
  const violations: string[] = [];
  const list = await providerList(mockUrl);

  // 1. Never twice. This covers every row at the provider, also the BDT 1 markers.
  const perOrder = new Map<string, number>();
  for (const r of list) perOrder.set(`${r.tenant} ${r.order_id}`, (perOrder.get(`${r.tenant} ${r.order_id}`) ?? 0) + 1);
  const twice = [...perOrder].filter(([, n]) => n > 1);
  for (const [order, n] of twice) violations.push(`${order}: refunded ${n} times`);

  // 2. Each order: message, refund, customer news and audit.
  const { rows } = await owner.query(`
    select o.order_id, o.total_bdt, o.status, m.state as message, m.reply, r.state, r.amount_bdt, r.note, r.provider_ref,
           (select count(*) from outbox x where x.order_id = o.order_id and x.kind = 'refund_confirmed')::int as told,
           (select count(*) from audit a where a.event_id = m.event_id and a.action = 'cancel_order')::int as audit_message,
           (select count(*) from audit a where a.order_id = o.order_id and a.action = 'refund_confirmed')::int as audit_confirmed,
           (select count(*) from audit a where a.order_id = o.order_id and a.action = 'refund_needs_review')::int as audit_review,
           (select max(a.inputs ->> 'proven_by') from audit a where a.order_id = o.order_id and a.action = 'refund_confirmed') as proven_by
      from orders o
      left join messages m on m.brand = o.brand and m.event_id = 'event-' || o.order_id
      left join refunds r on r.brand = o.brand and r.order_id = o.order_id`);
  const byId = new Map(rows.map((r) => [r.order_id, r]));

  for (const id of sent) {
    const r = byId.get(id);
    const wrong = (what: string) => violations.push(`${id}: ${what}`);
    const paid = list.filter((p) => p.tenant === 'bytekart' && p.order_id === id);
    if (r?.message !== 'done' || !r.reply) wrong(`the message is "${r?.message}", or has no reply`);
    if (r?.status !== 'cancelled') wrong(`the order is "${r?.status}", not cancelled`);
    if (r?.audit_message !== 1) wrong(`${r?.audit_message} audit rows for the message, expected 1`);

    if (r?.state === 'confirmed') {
      if (paid.length !== 1) wrong(`confirmed, but the provider has ${paid.length} refunds`);
      if (paid[0] && (paid[0].amount_bdt !== r.total_bdt || r.amount_bdt !== r.total_bdt)) wrong('the amount is not the order total');
      if (paid[0] && paid[0].refund_id !== r.provider_ref) wrong('our reference is not the one of the provider');
      if (r.told !== 1) wrong(`${r.told} "refund confirmed" messages in the outbox, expected 1`);
      if (r.audit_confirmed !== 1) wrong(`${r.audit_confirmed} audit rows for the confirmation, expected 1`);
    } else if (r?.state === 'needs_review') {
      if (!r.note) wrong('with a person, but without a note');
      if (r.audit_review < 1) wrong('with a person, but without an audit row');
      if (r.told !== 0) wrong('the customer was told "confirmed", but it is with a person');
    } else {
      wrong(`the refund is still "${r?.state ?? 'missing'}"`);
    }
  }

  // 3. The provider has nothing that we did not ask for.
  for (const p of list) {
    if (p.tenant !== 'internal-test' && !sent.includes(p.order_id)) violations.push(`${p.order_id}: the provider has an unknown refund`);
  }

  const confirmed = rows.filter((r) => r.state === 'confirmed');
  return {
    orders: sent.length,
    confirmed: confirmed.length,
    confirmedByLookup: confirmed.filter((r) => r.proven_by === 'lookup').length,
    withPerson: rows.filter((r) => r.state === 'needs_review').length,
    refundedTwice: twice.length,
    violations,
  };
}
