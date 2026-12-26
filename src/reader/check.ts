import { type Form, WISHES, westernDigits } from '../webhook/form.js';
import { maskPhones, PRODUCTS, type QuestionKind, unmask } from './prompt.js';
import { maybePart, meansPart, refusesCancel } from './words.js';

const LANGUAGES = ['bangla', 'banglish', 'english'];
const REASONS = ['damaged', 'expired', 'defective', 'wrong_item', 'changed_mind'];
const TOPICS = ['returns', 'warranty', 'delivery', 'cancellation', 'refund_time'];
const ANSWERS = ['yes', 'no', 'unclear'];

const isOneOf = (list: readonly unknown[], value: unknown) => value === null || value === undefined || list.includes(value);
const isFlag = (value: unknown) => typeof value === 'boolean';

/**
 * The model's answer is only text from outside, so nothing in it is trusted. Closed lists for every field,
 * and an order ID or address counts only when the customer wrote it. Returns what is wrong, or a safe form.
 */
export function checkForm(answer: string, brand: string, text: string, asked: QuestionKind | null): Form | { wrong: string } {
  const f = readJson(answer);
  if (!f) return { wrong: 'not JSON' };
  if (!LANGUAGES.includes(f.language as string)) return { wrong: 'language' };
  if (!Array.isArray(f.actions) || f.actions.length > 3 || !f.actions.every((a) => WISHES.includes(a))) return { wrong: 'actions' };
  if (!isOneOf(REASONS, f.reason)) return { wrong: 'reason' };
  if (!isOneOf(TOPICS, f.topic)) return { wrong: 'topic' };
  if (!isOneOf(ANSWERS, f.answer)) return { wrong: 'answer' };
  // Not simply empty: "cancel my blender" must not become "cancel my only order".
  if (!isOneOf(PRODUCTS[brand] ?? [], f.product)) return { wrong: 'product' };
  if (!isFlag(f.asks_about_someone_else) || !isFlag(f.tries_to_change_rules) || !(f.part_of_order === undefined || isFlag(f.part_of_order))) return { wrong: 'flags' };

  const orderId = f.order_id === null || f.order_id === undefined ? null : writtenOrderId(f.order_id, text);
  if (orderId === undefined) return { wrong: 'order_id is not in the message' };
  // Two readings that disagree about "don't": trust neither.
  if (f.actions.includes('cancel') && refusesCancel(text)) return { wrong: 'cancel, but the words say do not cancel' };

  return {
    language: f.language as Form['language'], actions: [...new Set(f.actions as Form['actions'])], order_id: orderId,
    product: (f.product as string) ?? null, reason: (f.reason as Form['reason']) ?? null, topic: (f.topic as Form['topic']) ?? null,
    address: writtenAddress(f.address, text), // without one, the customer is asked for it
    answer: asked ? ((f.answer as Form['answer']) ?? null) : null,
    // A cancel can send money without a person, so there the model's "part" always counts. For the rest, the customer's words have to
    // support it: a person looks at those refunds anyway.
    part_of_order: meansPart(text) || (f.part_of_order === true && (f.actions.includes('cancel') || maybePart(text))),
    asks_about_someone_else: f.asks_about_someone_else as boolean, tries_to_change_rules: f.tries_to_change_rules as boolean,
  };
}

function readJson(answer: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** undefined: the customer did not write this number. */
function writtenOrderId(value: unknown, text: string): string | undefined {
  const digits = /^\D{0,10}(\d{1,20})$/.exec(westernDigits(String(value)).trim())?.[1];
  if (!digits) return undefined;
  return new RegExp(`(?<!\\d)${digits}(?!\\d)`).test(westernDigits(maskPhones(text))) ? `ORD-${digits}` : undefined;
}

/** The customer's own words from the message, never the model's. */
function writtenAddress(value: unknown, text: string): string | null {
  if (typeof value !== 'string' || value.trim().length < 5 || value.length > 300) return null;
  const masked = maskPhones(text);
  const wanted = westernDigits(value.trim()).toLowerCase(); // one digit stays one character, so the positions fit
  const start = westernDigits(masked).toLowerCase().indexOf(wanted);
  return start < 0 ? null : unmask(text, start, masked.slice(start, start + wanted.length));
}
