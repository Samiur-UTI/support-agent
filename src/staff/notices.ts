import type { ActionResult } from '../refunds/refund.actions.js';
import type { RefundState } from '../refunds/refund.records.js';
import type { ReturnResult } from './returns.js';
import { type AddResult, MAX_CHANGES } from './policy-admin.js';

/** One sentence at the top of the list after a click. */
export interface Notice { good: boolean; text: string }
export type RefundAction = 'approve' | 'reject' | 'try-again' | 'settle';

export const MAX_TEXT = 500;

/** Always Bangladesh time, wherever the server is. */
export const when = (at: Date) => at.toLocaleString('en-GB', {
  timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

export const STATE_WORDS: Record<RefundState, string> = {
  awaiting_approval: 'waiting for approval',
  ready: 'approved and waiting to be sent',
  sending: 'being sent',
  unknown: 'sent, but the payment provider gave no clear answer yet',
  confirmed: 'confirmed',
  rejected: 'rejected',
  needs_review: 'stopped until a person looks at it',
};

// None of these says "refunded": only the provider's answer can confirm that.
const DONE: Record<RefundAction, (orderId: string) => string> = {
  approve: (id) => `You approved the refund for ${id}. The system will send it now.`,
  reject: (id) => `You rejected the refund for ${id}. No money will be sent, and the customer is told your reason.`,
  'try-again': (id) => `The system will try the refund for ${id} again. It checks with the payment provider first if money may have moved.`,
  settle: (id) => `You closed the refund for ${id} by hand. The customer is told that it is confirmed.`,
};

const DECISIONS: Record<string, string> = {
  refund_approved: 'approved it',
  refund_rejected: 'rejected it',
  refund_retried: 'chose to try it again',
  refund_settled_by_hand: 'closed it by hand',
};

export function refundNotice(action: RefundAction, orderId: string, result: ActionResult): Notice {
  if (result.ok) return { good: true, text: DONE[action](orderId) };
  const nothing = (text: string): Notice => ({ good: false, text: `Nothing changed for ${orderId}. ${text}` });
  switch (result.why) {
    case 'not_found': return { good: false, text: 'Nothing changed. Your shop has no such refund.' };
    case 'text_missing': return nothing(action === 'settle' ? 'Write a note that says how the money was paid.' : 'Write a reason.');
    case 'photo_not_checked': return nothing('The policy asks for a photo. Look at it in your shop’s inbox, then tick the box and click again.');
    case 'may_already_be_paid':
      return nothing('The money may already be with the customer, so it can’t be rejected. Use “Try again”, or check with the payment provider and settle it by hand.');
    case 'provider_shows_a_payment':
      return nothing('The payment provider already shows a payment for this order, so it can’t be rejected. Check it, then settle it by hand.');
    case 'provider_not_reachable':
      return nothing('The payment provider did not answer, so we can’t be sure that no money moved. Try again in a minute.');
    case 'too_late': {
      const { first, state } = result;
      const who = !first ? 'It changed before your click.'
        : first.action === 'refund_paused' ? `The customer changed their mind on ${when(first.at)}.`
          : `${first.actor} was first and ${DECISIONS[first.action] ?? 'changed it'} on ${when(first.at)}.`;
      return nothing(`${who} The refund is now ${STATE_WORDS[state]}.`);
    }
  }
}

export type TaskResult = { ok: true } | { ok: false; first: { by: string; at: Date } | null } | { ok: false; why: 'open_return' };

export function taskNotice(result: TaskResult): Notice {
  if (result.ok) return { good: true, text: 'The task is marked as done.' };
  if ('why' in result) return { good: false, text: 'Nothing changed. The customer waits for money here: use “Received” or “Don’t accept”.' };
  if (!result.first) return { good: false, text: 'Nothing changed. Your shop has no such task.' };
  return { good: false, text: `Nothing changed. ${result.first.by} was first and marked this task as done on ${when(result.first.at)}.` };
}

export function returnNotice(action: 'received' | 'refuse', result: ReturnResult): Notice {
  if (result.ok) {
    if (action === 'refuse') return { good: true, text: 'The return is not accepted. No money will be sent, and the customer is told your reason.' };
    return { good: true, text: 'waitsForApproval' in result && result.waitsForApproval
      ? 'The item is marked as received. The refund is large, so it now waits for approval in the list above.'
      : 'The item is marked as received. The system will send the refund now.' };
  }
  if ('why' in result) {
    if (result.why === 'text_missing') return { good: false, text: 'Nothing changed. Write a reason.' };
    if (result.why === 'no_open_return') return { good: false, text: 'Nothing changed. This order already has a refund, or it can’t be returned. Look at the order first.' };
  }
  return taskNotice(result as TaskResult);
}

export const TOO_LONG: Notice = { good: false, text: `Nothing changed. Keep the text under ${MAX_TEXT} characters.` };

export function policyNotice(result: AddResult): Notice {
  if (result.ok) {
    const { version, startsAt, inPast, later } = result;
    const text = [`Version ${version} is saved and starts on ${when(startsAt)}.`];
    if (later.length) {
      text.push(`Warning: later versions do not get this change: ${later.map((l) => `version ${l.version} from ${when(l.starts_at)}`).join('; ')}.`);
    }
    if (inPast) text.push('The start is in the past. Messages that are already answered keep the version they used.');
    return { good: true, text: text.join(' ') };
  }
  const nothing = (text: string): Notice => ({ good: false, text: `Nothing was saved. ${text}` });
  switch (result.why) {
    case 'bad_date': return nothing('Choose a real date, such as 2026-12-31.');
    case 'too_long': return nothing(`Keep the changes under ${MAX_CHANGES} characters.`);
    case 'not_json': return nothing('The changes are not valid JSON. Write them like this: {"return_days": 14}');
    case 'bad_settings': {
      const more = result.problems.length - MAX_PROBLEMS;
      return nothing(`${result.problems.slice(0, MAX_PROBLEMS).join('. ')}${more > 0 ? `. And ${more} more` : ''}.`);
    }
    case 'same_start': return nothing(`Version ${result.version} already starts on that day. Choose another day.`);
  }
}
const MAX_PROBLEMS = 5;

/** A browser drops a cookie above about 4,000 characters, and then the person would see no answer at all. */
const MAX_COOKIE = 3_500;

// The notice travels in a short-lived cookie. In the web address, anybody could send staff a link that says "approved".
export function packNotice({ good, text }: Notice): string {
  const pack = (t: string) => Buffer.from(JSON.stringify({ good, text: t })).toString('base64url');
  let packed = pack(text);
  for (let keep = Math.min(text.length, MAX_COOKIE); packed.length > MAX_COOKIE; keep -= 100) packed = pack(`${text.slice(0, keep)}…`);
  return packed;
}

export function unpackNotice(cookie: string | undefined): Notice | null {
  if (!cookie) return null;
  try {
    const { good, text } = JSON.parse(Buffer.from(cookie, 'base64url').toString('utf8'));
    return typeof text === 'string' ? { good: good === true, text } : null;
  } catch {
    return null;
  }
}
