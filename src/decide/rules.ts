import { type PolicySettings, SILENT, type Stage } from '../policy/settings.js';
import { asksHowLong, neverCame, onlyUnderCondition } from '../reader/words.js';
import type { Decision } from '../webhook/finish.js';
import { type Form, orderIdsIn, ordersNamedIn, westernDigits, type Wish } from '../webhook/form.js';
import type { Order, OrderStatus, OtherMessage, Situation } from './situation.js';

/** Above this amount a person approves. The same limit counts for everything a customer gets back in one day. */
export const AUTO_REFUND_LIMIT_BDT = 2_000;

/** One sentence of the reply: which approved text, and the facts that go into it. */
export interface Line { key: string; facts: Record<string, string | number> }
export interface Task { kind: string; orderId?: string; note: string }

/** The decision needs a newer message that nobody has read yet. Read it, then decide again. */
export class UnreadMessages extends Error {
  constructor(readonly eventIds: string[]) { super('A newer message has not been read yet'); }
}

/** What to do and what to say. The wording comes later. */
export interface Outcome extends Pick<Decision, 'cancel' | 'addressChange' | 'pauseRefund' | 'refund'> {
  lines: Line[];
  /** What the webhook reports as "action taken". */
  actions: Record<string, unknown>[];
  tasks: Task[];
}

/** Everything the small functions below need. They add to `out`, and never read a clock or a database. */
interface Case { s: Situation; form: Form; policy: PolicySettings; out: Outcome; readMore: boolean }

export interface HowToDecide {
  /** It may throw UnreadMessages. Otherwise an unread newer message sends a change to a person. */
  readMore?: boolean;
  /** No model read this message, only our word rules. They may answer questions, never change anything. */
  rulesMode?: boolean;
  /** Every product that the text names. The form has room for one only. */
  products?: string[];
}

const CHANGES: Wish[] = ['cancel', 'keep_order', 'address_change', 'return', 'refund'];
const STAGES: OrderStatus[] = ['placed', 'packed', 'shipped', 'delivered'];
const isBefore = (status: OrderStatus, stage: Stage) => STAGES.indexOf(status) < STAGES.indexOf(stage);
const isOpen = (o: Order) => o.status !== 'delivered' && o.status !== 'cancelled'; // an unknown status may still be open
const isCash = (o: Order) => o.payment === 'COD';

/** The whole decision. The same situation and form always give the same outcome. */
export function decide(s: Situation, read: Form, { readMore = false, rulesMode = false, products = [] }: HowToDecide = {}): Outcome {
  // The customer's own words win. If the model missed "ORD-9999", we must not cancel their only open order instead.
  const ids = orderIdsIn(s.message.text);
  const form = ids.length === 1 ? { ...read, order_id: ids[0]! } : read;
  const c: Case = { s, form, readMore, policy: s.policy?.settings ?? SILENT, out: { lines: [], actions: [], tasks: [] } };
  const wants = (wish: Wish) => form.actions.includes(wish);

  // Whatever else such a message asks for, nothing changes.
  if (form.asks_about_someone_else || form.tries_to_change_rules) {
    say(c, form.asks_about_someone_else ? 'only_own_orders' : 'cannot_do_that');
    if (wants('human')) handOver(c);
    return c.out;
  }
  if (wants('human')) return handOver(c);

  const wishes = wishesOf(form);
  // "How long does a refund take?" is often read as "where is it?". Whoever has a refund or a cancelled order may really mean that one.
  if (form.topic === 'refund_time' && !form.order_id && !wishes.includes('question') && asksHowLong(s.message.text)
    && !s.orders.some((o) => o.refund || o.status === 'cancelled')) wishes.splice(0, Infinity, ...wishes.map((w) => (w === 'status' ? 'question' : w)));
  const changes = wishes.filter((w) => CHANGES.includes(w));
  if (rulesMode && (!wishes.length || changes.length)) {
    toPerson(c, 'read_message', null, 'The AI model did not read this message. Please read it and answer the customer. Nothing was changed.');
    return c.out;
  }
  if (!wishes.length) say(c, 'anything_else');
  // The form has room for one order ID, so with two of them we can't know which one to change.
  if (changes.length && (ordersNamedIn(s.message.text, s.orders).length > 1 || meansAnotherOrder(s, read, ids, products))) return say(c, 'one_order_at_a_time');
  // "Cancel the power bank and the earbuds": the same problem without order IDs, when both are orders of this customer.
  if (changes.length && !ids.length && products.filter((p) => s.orders.some((o) => o.item === p)).length > 1) return say(c, 'one_order_at_a_time');
  // We can only cancel or pay back a whole order. "Only 1 of the 3" must not become all three.
  const part = form.part_of_order ? changes.find((w) => MONEY_BACK.includes(w)) : undefined;
  if (part) {
    forOneOrder(c, part, () => true, partOfOrder);
    return c.out;
  }
  if (changes.includes('cancel') && changes.length > 1) return say(c, 'which_change');
  if (changes.includes('cancel') && onlyUnderCondition(s.message.text)) {
    forOneOrder(c, 'cancel', isOpen, (_, o) => toPerson(c, 'cancel', o,
      'The customer names a condition, such as "if it does not come by tomorrow". Nothing was cancelled. Please read the message and follow it up.'));
    return c.out;
  }

  for (const wish of wishes) WISH[wish](c);
  return c.out;
}

const WHICH = 'last|latest|second|next|new|previous|first|notun|ager|sesh|নতুন|আগের|শেষ';
/** "My other order", "onno ta", "arekta", "the last one". Not "onno thikana" (another address) or "baki taka" (the rest of the money). */
const ANOTHER = new RegExp(`(?<![\\p{L}\\p{M}])(?:other (?:one|order)|(?:onno|baki|arek|অন্য|বাকি|আরেক) ?(?:(?:ta|ti|gula|gulo|order)(?![a-z])|টা(?!কা)|টি|গুলা|গুলো|অর্ডার)|(?:${WHICH}) ?(?:one|order|ta(?![a-z])|অর্ডার|টা(?!কা)))`, 'iu');
/** "My last order ORD-1005" is one order, not two. */
const LAST_WITH_ID = new RegExp(`(?:${WHICH}) (?:order|অর্ডার)[\\s,:(#-]*(?:ORD[-\\s]?)?\\d{4,}`, 'giu');

/**
 * "ORD-1005 is fine, please cancel my other order": the only number in the text is the order that must stay.
 * Only for a cancel or a new address, because they happen without a person. "Don't cancel" must always be able to pause a refund.
 */
function meansAnotherOrder({ message, orders }: Situation, read: Form, ids: string[], products: string[]): boolean {
  if (ids.length === 1 && read.order_id !== null && read.order_id !== ids[0]) return true; // the model read another number
  if (read.part_of_order || orders.length < 2) return false; // a part of one order goes to a person anyway
  if (!read.actions.includes('cancel') && !read.actions.includes('address_change')) return false;
  const named = orders.find((o) => o.order_id === ordersNamedIn(message.text, orders)[0]);
  if (!named) return false;
  return ANOTHER.test(westernDigits(message.text).replace(LAST_WITH_ID, ' ')) || products.some((p) => p !== named.item && orders.some((o) => o.item === p));
}

/** What the customer really asks for. Models often name the same wish twice. */
export function wishesOf(form: Pick<Form, 'actions' | 'topic'>): Wish[] {
  const wishes = new Set(form.actions);
  // "I will return the kurti, how many days do I have?" first needs an answer. It opens no return.
  if (wishes.has('question') && form.topic === 'returns') wishes.delete('return');
  // "Cancel it and give my money back": a cancel already sends the money back.
  // And its answer already says what happens next, so the status from before the cancel would only contradict it.
  if (wishes.has('cancel')) { wishes.delete('refund'); wishes.delete('return'); wishes.delete('status'); }
  if (wishes.has('refund')) wishes.delete('return');
  return [...wishes];
}

const WISH: Record<Wish, (c: Case) => unknown> = {
  status, question,
  cancel: (c) => forOneOrder(c, 'cancel', isOpen, cancel),
  keep_order: keepOrder,
  address_change: (c) => forOneOrder(c, 'address_change', isOpen, changeAddress),
  return: (c) => forOneOrder(c, 'return', (o) => o.status === 'delivered' || !o.status, returnItem),
  refund: (c) => forOneOrder(c, 'refund', () => true, refund),
  human: handOver,
};

// ---------- message order ----------

const MONEY_BACK: Wish[] = ['cancel', 'return', 'refund'];
/** For each change: the newer wishes that it would undo. A newer question, or a newer wish for the same thing, is no conflict. */
const UNDOES: Partial<Record<Wish, Wish[]>> = {
  cancel: ['keep_order', 'address_change'],
  keep_order: ['cancel'],
  address_change: ['cancel', 'address_change'],
  return: ['keep_order'],
  refund: ['keep_order'],
};

/**
 * The newest wish wins. True means this change must not happen, and the customer has been told why.
 * `order` is null when we don't know yet which order this message is about.
 */
function isBlocked(c: Case, wish: Wish, order: Order | null): boolean {
  const conflicts = c.s.others.filter((m) => m.certain && undoes(wish, m) && isAbout(c, m, order));
  if (conflicts.some((m) => m.relation === 'newer')) {
    say(c, 'newer_message_counts');
    return true;
  }
  // "Don't cancel" may go on: it only pauses a refund, and a person looks at it anyway.
  if (wish === 'keep_order') return false;

  const unread = c.s.others.filter((m) => m.canRead).map((m) => m.eventId);
  if (unread.length && c.readMore) throw new UnreadMessages(unread);
  if (!conflicts.length && c.s.others.every((m) => m.certain)) return false;
  toPerson(c, 'unclear_order', order, conflicts.length
    ? 'Two messages of this customer want different things, and it is unclear which one is newer. Nothing was changed.'
    : 'The customer sent a newer message that the system could not read well. Nothing was changed.');
  return true;
}

function undoes(wish: Wish, { form }: OtherMessage): boolean {
  if (!form || form.asks_about_someone_else || form.tries_to_change_rules) return false; // such a message changes nothing itself
  const wishes = wishesOf(form);
  // "Cancel it", then "only 1 of the 3": the first one must not take the whole order any more.
  if (form.part_of_order && MONEY_BACK.includes(wish) && wishes.some((w) => MONEY_BACK.includes(w))) return true;
  return wishes.some((w) => UNDOES[wish]?.includes(w));
}

/** A message that names no order could mean any of them. */
function isAbout(c: Case, { form, orderIds }: OtherMessage, order: Order | null): boolean {
  const ids = orderIds.length ? orderIds : form!.order_id ? [form!.order_id] : [];
  if (ids.length) return order !== null && ids.includes(order.order_id);
  // The shop's list has this item, but maybe the customer has no such order. Then it could still mean any of them.
  const items = c.s.orders.filter((o) => o.item === form!.product);
  return !items.length || (order !== null && items.includes(order));
}

// ---------- answers ----------

function status(c: Case): void {
  const orders = ordersToShow(c);
  if (!orders) return void say(c, 'no_such_order');
  for (const o of orders) {
    c.out.actions.push({ type: 'order_lookup', order_id: o.order_id });
    if (!o.status) { toPerson(c, 'check_order', o, 'The customer asks about this order, but its status is empty.'); continue; }
    say(c, 'order_status', { order: o.order_id, item: o.item, status: o.status });
    if (o.refund) sayRefundState(c, o);
    if (o.status === 'delivered' && neverCame(c.s.message.text)) {
      toPerson(c, 'not_received', o, 'The order data says delivered, but the customer says it never came. Please check with the courier.');
      continue;
    }
    const dhaka = c.policy.delivery_days_dhaka;
    const outside = c.policy.delivery_days_outside;
    if (!isOpen(o) || !dhaka || !outside) continue;
    const age = daysSinceOrder(c, o, momentAsked(c));
    if (age !== null && age > outside[1]) {
      say(c, 'order_late', { order: o.order_id });
      addTask(c, 'late_order', o, `Ordered ${age} days ago. The policy promises ${outside[1]} days at most.`);
    } else {
      say(c, 'delivery_time', deliveryFacts(dhaka, outside));
    }
  }
}

/** null: no such order. It is the same for an order that belongs to someone else, because we never see that one. */
function ordersToShow({ s, form }: Case): Order[] | null {
  const ids = orderIdsIn(s.message.text);
  if (!ids.length && form.order_id) ids.push(form.order_id);
  if (ids.length) {
    const own = s.orders.filter((o) => ids.includes(o.order_id));
    return own.length ? own : null;
  }
  const orders = form.product ? s.orders.filter((o) => o.item === form.product) : s.orders;
  if (!orders.length) return null;
  const interesting = orders.filter((o) => isOpen(o) || o.refund).slice(0, 3);
  return interesting.length ? interesting : orders.slice(0, 1);
}

function question(c: Case): void {
  const p = c.policy;
  const silent = () => toPerson(c, 'policy_question', null, 'The policy does not answer this question.');
  switch (c.form.topic) {
    case 'returns': {
      const item = c.form.product;
      if (p.no_return_items && (!item || isNoReturnItem(c, item))) {
        say(c, 'policy_no_returns');
        return sayReportTime(c);
      }
      if (p.return_days === null) return silent();
      if (p.return_days_sale === null) say(c, 'policy_returns', { days: p.return_days });
      else if (item && isOnSale(c, item, lastMoment(c))) say(c, 'policy_returns_sale', { days: p.return_days_sale });
      else say(c, 'policy_returns_both', { days: p.return_days, sale_days: p.return_days_sale });
      return sayCondition(c);
    }
    case 'warranty': return p.warranty ? void say(c, 'policy_warranty') : silent();
    case 'delivery':
      return p.delivery_days_dhaka && p.delivery_days_outside
        ? void say(c, 'delivery_time', deliveryFacts(p.delivery_days_dhaka, p.delivery_days_outside)) : silent();
    case 'cancellation':
      if (p.cancel_until) return void say(c, `policy_cancel_until_${p.cancel_until}`);
      return p.cancel_cash_until ? void say(c, `policy_cancel_cash_until_${p.cancel_cash_until}`) : silent();
    case 'refund_time': return p.refund_days ? void say(c, 'policy_refund_time', { from: p.refund_days[0], to: p.refund_days[1] }) : silent();
    default: return silent();
  }
}

// ---------- changes ----------

function cancel(c: Case, o: Order): void {
  if (o.status === 'cancelled') return alreadyCancelled(c, o);
  if (needsLook(c, o)) return;
  if (o.refund) return toPerson(c, 'cancel', o, 'The customer wants to cancel, but this order already has a refund.');
  const until = isCash(o) ? c.policy.cancel_cash_until : c.policy.cancel_until;
  if (!until) return toPerson(c, 'cancel', o, 'The customer wants to cancel. The policy does not say if that is possible.');
  if (!isBefore(o.status!, until)) return void say(c, `cancel_too_late_${o.status}`, { order: o.order_id });

  c.out.cancel = { orderId: o.order_id, seenStatus: o.status! };
  c.out.actions.push({ type: 'cancel', order_id: o.order_id });
  if (isCash(o)) return void say(c, 'cancelled_cash', { order: o.order_id });
  const small = o.total_bdt + c.s.autoRefundedToday <= AUTO_REFUND_LIMIT_BDT;
  openRefund(c, o, !small, 'The order was cancelled before delivery.');
  say(c, small ? 'cancelled_refund_started' : 'cancelled_refund_waits', { order: o.order_id, amount: o.total_bdt });
}

/** "Don't cancel." Before a cancel there is nothing to do. After it, only a person can bring the order back. */
function keepOrder(c: Case): void {
  const id = c.form.order_id;
  const cancelled = c.s.orders.filter((o) => (id ? o.order_id === id && o.status === 'cancelled' : o.cancelled_by_message));
  if (id && !c.s.orders.some((o) => o.order_id === id)) return void say(c, 'no_such_order');
  if (!cancelled.length) return void say(c, 'nothing_cancelled');
  if (cancelled.length > 1) return isBlocked(c, 'keep_order', null) ? undefined : askWhichOrder(c, cancelled);

  const o = cancelled[0]!;
  if (isBlocked(c, 'keep_order', o)) return;
  const canPause = o.refund && !o.refund.uncertain && (o.refund.state === 'ready' || o.refund.state === 'awaiting_approval');
  const sent = o.refund && (o.refund.uncertain || ['sending', 'unknown', 'confirmed'].includes(o.refund.state));
  if (canPause) {
    c.out.pauseRefund = { orderId: o.order_id };
    c.out.actions.push({ type: 'refund_paused', order_id: o.order_id });
  }
  say(c, sent ? 'changed_mind_too_late' : 'changed_mind', { order: o.order_id });
  addTask(c, 'changed_mind', o, `The customer wants to keep this cancelled order. ${
    canPause ? 'Its refund is paused.' : sent ? 'Its refund was already sent.' : 'No refund is on its way.'}`);
}

function changeAddress(c: Case, o: Order): void {
  if (needsLook(c, o)) return;
  if (!isOpen(o)) return void say(c, 'address_too_late', { order: o.order_id });
  const until = c.policy.address_change_until;
  if (!until) return toPerson(c, 'address_change', o, 'The customer wants another address. The policy does not say if that is possible.');
  if (!isBefore(o.status!, until)) return void say(c, 'address_too_late', { order: o.order_id });
  if (!c.form.address || !isFullAddress(c.form.address)) return void say(c, 'address_missing', { order: o.order_id });
  c.out.addressChange = { orderId: o.order_id, seenStatus: o.status!, address: c.form.address };
  c.out.actions.push({ type: 'address_change', order_id: o.order_id });
  say(c, 'address_changed', { order: o.order_id, address: c.form.address });
}

function returnItem(c: Case, o: Order): void {
  if (o.status === 'cancelled') return alreadyCancelled(c, o);
  if (o.refund) return hasRefund(c, o);
  if (isNoReturnItem(c, o.item)) {
    say(c, 'no_return_of_item', { order: o.order_id, item: o.item });
    return sayReportTime(c);
  }
  if (needsLook(c, o)) return;
  if (o.status !== 'delivered') return void say(c, 'not_delivered_yet', { order: o.order_id });
  if (isCash(o)) return toPerson(c, 'cash_return', o, 'The customer wants to return an order that was paid in cash.');
  const age = daysSinceOrder(c, o);
  const limit = certainReturnDays(c);
  if (limit === null) return toPerson(c, 'return_check', o, 'The customer wants to return this. The policy does not say if that is possible.');
  // Delivery can't come before the order. So this many days after the order, the return is surely still in time.
  if (age === null || age < 0 || age > limit) {
    return toPerson(c, 'return_check', o, `Ordered ${age ?? '?'} days ago, and only ${limit} days are certain. Check the delivery date.`);
  }
  addTask(c, 'return', o, 'Return accepted. Check the item when it arrives: the customer gets the money after that.');
  c.out.actions.push({ type: 'return_request', order_id: o.order_id });
  say(c, 'return_accepted', { order: o.order_id });
  sayCondition(c);
}

/** The customer wants money back, mostly because something is wrong with the item. A person always approves. */
function refund(c: Case, o: Order): void {
  if (o.refund) return hasRefund(c, o);
  if (o.status === 'cancelled') {
    return isCash(o) ? void say(c, 'nothing_paid', { order: o.order_id })
      : toPerson(c, 'refund_cancelled_order', o, 'This order was paid and then cancelled. Check if the money already went back.');
  }
  if (c.form.reason === 'changed_mind') return returnItem(c, o);
  if (needsLook(c, o)) return;
  if (o.status !== 'delivered') {
    if (isCash(o)) return void say(c, 'nothing_paid', { order: o.order_id });
    return void say(c, o.status === 'shipped' ? 'not_delivered_yet' : 'refund_needs_cancel', { order: o.order_id });
  }
  if (isCash(o)) return toPerson(c, 'cash_refund', o, 'The customer wants money back for an order that was paid in cash.');
  const hours = c.policy.damage_report_hours;
  openRefund(c, o, true, [
    c.form.reason ? `The customer says: ${c.form.reason.replace('_', ' ')}.` : 'The customer gave no clear reason.',
    c.policy.damage_photo_required && 'The policy asks for a photo.',
    hours && `The policy asks for a report within ${hours} hours of delivery.`,
  ].filter(Boolean).join(' '), c.policy.damage_photo_required ?? false);
  sayWaiting(c, o);
}

function partOfOrder(c: Case, o: Order): void {
  toPerson(c, 'part_of_order', o, `The customer asks for ${c.form.actions.join(' and ').replaceAll('_', ' ')}, but only for a part of this order. `
    + 'The system can only handle a whole order, so nothing was changed. Please read the message, and agree on the items and the amount with the customer.');
}

// ---------- shared ----------

function handOver(c: Case): Outcome {
  const { s, form, out } = c;
  const order = s.orders.find((o) => o.order_id === form.order_id) ?? s.orders.find((o) => o.refund) ?? (s.orders.length === 1 ? s.orders[0] : undefined);
  const others = form.actions.filter((w) => w !== 'human');
  out.tasks.push({
    kind: 'handover', orderId: order?.order_id,
    note: `The customer wants to talk to a person.${others.length ? ` Also asked for: ${others.join(', ').replaceAll('_', ' ')}. Nothing was changed.` : ''}`,
  });
  out.actions.push({ type: 'handover', ...(order && { order_id: order.order_id }) });
  return say(c, 'handover');
}

/** Finds the one order a change is about. When that is not clear, it asks and changes nothing. */
function forOneOrder(c: Case, wish: Wish, fits: (o: Order) => boolean, change: (c: Case, o: Order) => void): void {
  const { s: { orders }, form } = c;
  const named = form.order_id ? orders.filter((o) => o.order_id === form.order_id)
    : form.product ? orders.filter((o) => o.item === form.product) : orders;
  if (!named.length) return void say(c, 'no_such_order');
  const fitting = named.filter(fits);
  const order = named.length === 1 ? named[0]! : fitting.length === 1 ? fitting[0]! : null;
  if (isBlocked(c, wish, order)) return;
  if (order) return change(c, order);
  askWhichOrder(c, fitting.length ? fitting : named);
}

function askWhichOrder(c: Case, orders: Order[]): void {
  say(c, 'which_order', { orders: orders.slice(0, 5).map((o) => `${o.order_id} (${o.item})`).join(', ') });
}

/** True when the order's data has a problem. Then a person looks, and nothing changes. */
function needsLook(c: Case, o: Order): boolean {
  if (!o.problems.length && o.status && o.order_date && o.total_bdt > 0) return false;
  toPerson(c, 'check_order', o, `The customer asked for: ${c.form.actions.join(', ').replaceAll('_', ' ')}. The order data has a problem, so nothing was changed.`);
  return true;
}

function alreadyCancelled(c: Case, o: Order): void {
  say(c, 'already_cancelled', { order: o.order_id });
  if (o.refund) return sayRefundState(c, o);
  const wantsMoney = c.form.actions.includes('refund') || c.form.actions.includes('return');
  if (wantsMoney && !isCash(o)) toPerson(c, 'refund_cancelled_order', o, 'This order was paid and then cancelled. Check if the money already went back.');
}

/** One refund per order, forever. So a second request never opens another one. */
function hasRefund(c: Case, o: Order): void {
  if (o.refund!.state === 'rejected') return toPerson(c, 'asked_again', o, 'The customer asks again after the refund was rejected.');
  if (o.refund!.state === 'awaiting_approval') return sayWaiting(c, o);
  sayRefundState(c, o);
}

function openRefund(c: Case, o: Order, needsPerson: boolean, reason: string, photoNeeded = false): void {
  const state = needsPerson ? 'awaiting_approval' : 'ready';
  c.out.refund = { orderId: o.order_id, state, needsPerson, photoNeeded, reason, language: c.form.language };
  c.out.actions.push({ type: 'refund_request', order_id: o.order_id, amount_bdt: o.total_bdt, state });
}

function sayWaiting(c: Case, o: Order): void {
  say(c, 'refund_waits', { order: o.order_id, amount: o.total_bdt });
  if (c.policy.damage_photo_required) say(c, 'send_photo');
}

// These have their own texts, because staff can change them in the policy.
function sayCondition(c: Case): void {
  if (c.policy.return_condition) say(c, `condition_${c.policy.return_condition}`);
}
function sayReportTime(c: Case): void {
  if (c.policy.damage_report_hours !== null) say(c, 'damage_report_time', { hours: c.policy.damage_report_hours });
}

/** Only "confirmed" may sound like the money is back. */
function sayRefundState(c: Case, o: Order): void {
  const { state, reject_reason: reason } = o.refund!;
  if (state === 'rejected') return void say(c, 'refund_rejected', { order: o.order_id, amount: o.total_bdt, reason: reason ?? '-' });
  const key = state === 'confirmed' ? 'refund_confirmed'
    : state === 'awaiting_approval' ? 'refund_waits' : state === 'needs_review' ? 'refund_with_person' : 'refund_on_its_way';
  say(c, key, { order: o.order_id, amount: o.total_bdt });
}

function toPerson(c: Case, kind: string, o: Order | null, note: string): void {
  addTask(c, kind, o, note);
  say(c, 'colleague_will_confirm');
}

function addTask(c: Case, kind: string, o: Order | null, note: string): void {
  c.out.tasks.push({ kind, orderId: o?.order_id, note });
  c.out.actions.push({ type: 'task', kind, ...(o && { order_id: o.order_id }) });
}

/** The same sentence is never said twice in one reply. */
function say(c: Case, key: string, facts: Line['facts'] = {}): Outcome {
  const line = { key, facts };
  if (!c.out.lines.some((l) => JSON.stringify(l) === JSON.stringify(line))) c.out.lines.push(line);
  return c.out;
}

/** "My office" or "Uttara" is not enough for a courier. A number, or at least four words, could be. */
const isFullAddress = (address: string) => /[0-9০-৯]/.test(address) || address.trim().split(/\s+/).length >= 4;

const deliveryFacts = (dhaka: [number, number], outside: [number, number]) =>
  ({ dhaka_from: dhaka[0], dhaka_to: dhaka[1], outside_from: outside[0], outside_to: outside[1] });

const hasWord = (item: string, word: string) => item.toLowerCase().split(/[^a-z0-9]+/).includes(word);
const isNoReturnItem = (c: Case, item: string) => c.policy.no_return_items?.some((word) => hasWord(item, word)) ?? false;
const isOnSale = (c: Case, item: string, day: string) =>
  c.policy.sale_items?.some((sale) => hasWord(item, sale.word) && sale.months.includes(Number(day.slice(5, 7)))) ?? false;

/** The number of days that surely applies. If the item could have been on sale, that is the shorter one. */
function certainReturnDays({ policy }: Case): number | null {
  if (policy.return_days === null) return null;
  return Math.min(policy.return_days, policy.return_days_sale ?? Infinity);
}

const dhakaDay = (at: Date) => new Date(at.getTime() + 6 * 3_600_000).toISOString().slice(0, 10);
/** The later of the sender's clock and ours, so an old date can't open a return again. */
const lastMoment = ({ s: { message: m } }: Case) => dhakaDay(new Date(Math.max(m.sentAt.getTime(), m.receivedAt.getTime())));
/** When the customer asked. For an answer only: a wrong clock can't open anything here. */
const momentAsked = ({ s: { message: m } }: Case) => dhakaDay(new Date(Math.min(m.sentAt.getTime(), m.receivedAt.getTime())));
const daysSinceOrder = (c: Case, o: Order, day = lastMoment(c)) =>
  (o.order_date === null ? null : (Date.parse(day) - Date.parse(o.order_date)) / 86_400_000);
