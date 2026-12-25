/**
 * Every sentence the app can say, and what it has to mean. The model drafts the wording from this, and a person approves it.
 * Numbers never belong in a text: they are facts, so they stay right when a policy changes.
 */
export interface TextBrief {
  key: string;
  /** Only for this brand. Without it, all brands share the text. */
  brand?: string;
  facts: string[];
  say: string;
}

const t = (key: string, facts: string, say: string, brand?: string): TextBrief =>
  ({ key, facts: facts ? facts.split(' ') : [], say, ...(brand && { brand }) });

export const CATALOGUE: TextBrief[] = [
  // Orders
  t('order_status', 'order item status', 'State the order, its item and its status, in the form: Order {order} ({item}): {status}. {status} is a word such as "shipped" or "delivered".'),
  t('status_placed', '', 'Only a status word, no sentence: the order was received and is not packed yet.'),
  t('status_packed', '', 'Only a status word, no sentence: packed, not shipped yet.'),
  t('status_shipped', '', 'Only a status word, no sentence: shipped, on its way.'),
  t('status_delivered', '', 'Only a status word, no sentence: delivered.'),
  t('status_cancelled', '', 'Only a status word, no sentence: cancelled.'),
  t('delivery_time', 'dhaka_from dhaka_to outside_from outside_to', 'Delivery takes {dhaka_from} to {dhaka_to} days in Dhaka and {outside_from} to {outside_to} days outside Dhaka.'),
  t('order_late', 'order', 'Sorry, order {order} is taking longer than it should. A colleague will check it.'),
  t('no_such_order', '', 'We find no such order under your number at this shop. Please check the order ID. Never hint that the order may belong to somebody else.'),
  t('which_order', 'orders', 'Which order do you mean? Please write the order ID. Then the list: {orders}'),
  t('one_order_at_a_time', '', 'Your message names more than one order, so nothing was changed. Please send one message for each order.'),
  t('anything_else', '', 'Thank you for your message. If you need help with an order, please write the order ID and what you need.'),

  // Cancel
  t('cancelled_cash', 'order', 'Order {order} is cancelled. It was cash on delivery, so there is nothing to pay.'),
  t('cancelled_refund_started', 'order amount', 'Order {order} is cancelled. The refund of BDT {amount} is being processed. We will write to you when it is confirmed.'),
  t('cancelled_refund_waits', 'order amount', 'Order {order} is cancelled. A colleague must first approve the refund of BDT {amount}. We will write to you after that.'),
  t('already_cancelled', 'order', 'Order {order} is already cancelled.'),
  t('cancel_too_late_shipped', 'order', 'Order {order} has already been shipped, so we cannot cancel it. You can refuse the delivery, or request a return after you receive it.', 'bytekart'),
  t('cancel_too_late_delivered', 'order', 'Order {order} has already been delivered, so we cannot cancel it. You can request a return.', 'bytekart'),
  t('cancel_too_late_delivered', 'order', 'Order {order} has already been delivered, so we cannot cancel it.', 'greenleaf'),
  t('nothing_cancelled', '', 'All right. Because of this request nothing was cancelled, your order stays as it is.'),
  t('changed_mind', 'order', 'Order {order} was already cancelled. A colleague will check if we can bring it back, and will write to you.'),
  t('changed_mind_too_late', 'order', 'Order {order} was already cancelled and its refund was already sent for payment. A colleague will write to you about it.'),
  t('newer_message_counts', '', 'You sent us a newer message about this. We follow your newest message, so nothing was changed because of this one.'),
  t('which_change', '', 'You ask to cancel and also to change something. Nothing was changed yet. Please tell us which one you want.'),
  t('policy_cancel_until_shipped', '', 'You can cancel an order until it is shipped. After that you can refuse the delivery or request a return.', 'bytekart'),
  t('policy_cancel_cash_until_delivered', '', 'You can cancel a cash on delivery order any time before it is delivered.', 'greenleaf'),

  // Address
  t('address_changed', 'order address', 'The delivery address of order {order} was changed to: {address}'),
  t('address_missing', 'order', 'Please write the full new address for order {order}. Nothing was changed yet.'),
  t('address_too_late', 'order', 'It is too late to change the address of order {order}. Give no reason: only one brand has a rule about it.'),

  // Returns
  t('policy_returns', 'days', 'You can return an item within {days} days of delivery.'),
  t('policy_returns_sale', 'days', 'This is a sale item. You can return it within {days} days of delivery.'),
  t('policy_returns_both', 'days sale_days', 'You can return an item within {days} days of delivery. If it was bought on sale, within {sale_days} days of delivery.'),
  t('condition_unworn_with_tags', '', 'The item must be unworn and still have its tags.'),
  t('condition_sealed_box', '', 'The box must still be sealed, unless the item did not work from the start.'),
  t('policy_no_returns', '', 'Food items cannot be returned.', 'greenleaf'),
  t('no_return_of_item', 'order item', 'Order {order} ({item}) cannot be returned, because it is food.', 'greenleaf'),
  t('damage_report_time', 'hours', 'If an item arrives damaged or expired, please tell us within {hours} hours of delivery.'),
  t('return_accepted', 'order', 'We accept the return of order {order}. A colleague will tell you how to send it. The refund comes after we have received and checked the item.'),
  t('not_delivered_yet', 'order', 'Order {order} has not been delivered yet, so we cannot take a return or a refund request now. Please write to us after you receive it.'),

  // Refunds
  t('refund_waits', 'order amount', 'We have your refund request of BDT {amount} for order {order}. A colleague must check and approve it.'),
  t('send_photo', '', 'If the item is damaged or wrong, please send a photo of it.'),
  t('refund_on_its_way', 'order amount', 'The refund of BDT {amount} for order {order} is being processed. It is not confirmed yet. We will write to you when it is.'),
  t('refund_with_person', 'order amount', 'A colleague is checking the refund of BDT {amount} for order {order}. It is not confirmed yet.'),
  t('refund_confirmed', 'order amount', 'Your refund of BDT {amount} for order {order} is confirmed. Only used after the payment provider confirmed it.'),
  t('refund_rejected', 'order amount reason', 'Sorry, the refund of BDT {amount} for order {order} was not approved. Reason: {reason} (a colleague wrote it). If you do not agree, write to us and a colleague will look at it again.'),
  t('nothing_paid', 'order', 'Order {order} is cash on delivery and you have not paid for it, so there is nothing to give back.'),
  t('refund_needs_cancel', 'order', 'Order {order} has not been shipped yet. If you do not want it any more, please write that you want to cancel it.'),
  t('policy_refund_time', 'from to', 'A refund goes to your original payment method in {from} to {to} working days.'),

  // Other
  t('policy_warranty', '', 'The brand warranty printed on the box applies. Never say how long it is, and never say yes or no to a length.'),
  t('colleague_will_confirm', '', 'A colleague will read your message and reply. Also used when a text is missing.'),
  t('handover', '', 'We are passing your messages to a colleague. The colleague will write to you here.'),
  t('only_own_orders', '', 'We only talk about an order with the person who ordered it. They have to write from their own number. Never hint whether a number is a customer.'),
  t('cannot_do_that', '', 'We cannot do that. We can help you with your own orders.'),

  // Yes-or-no questions, for the confirm rule
  t('ask_cancel', 'order item', 'Shall we cancel order {order} ({item})? Please answer yes or no.'),
  t('ask_return', 'order item', 'Do you want to return order {order} ({item})? Please answer yes or no.'),
  t('ask_address', 'order address', 'Shall we change the address of order {order} to: {address}? Please answer yes or no.'),
  t('nothing_changed', '', 'All right, nothing was changed.'),
];

export const idOf = (b: Pick<TextBrief, 'key' | 'brand'>) => (b.brand ? `${b.brand}/${b.key}` : b.key);
