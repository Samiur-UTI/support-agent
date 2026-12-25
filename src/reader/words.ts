import type { Language } from '../refunds/refund.texts.js';
import type { Form, Topic, Wish } from '../webhook/form.js';
import { phonesIn, PRODUCTS } from './prompt.js';

/**
 * Rules mode: reads a message by its words when no model answers. It is careful, not clever.
 * It only recognises questions. Anything that could be a wish to change something goes to a person.
 */
export function readByWords(brand: string, text: string, ownPhone: string): Form {
  const t = text.toLowerCase().normalize('NFC');
  const has = (words: RegExp) => words.test(t);
  const mayChange = has(CHANGE);
  let actions: Wish[] = [];
  let topic: Topic | null = null;
  if (has(HUMAN)) actions = ['human'];
  else if (has(RETURN) && has(HOW_LONG) && !has(MONEY) && !refusesOrCancels(t)) { actions = ['question']; topic = 'returns'; }
  else if (!mayChange && has(WARRANTY)) { actions = ['question']; topic = 'warranty'; }
  else if (!mayChange && has(WHERE)) actions = ['status'];
  return {
    language: languageOf(text), actions, topic,
    order_id: null, // the rules find it in the text themselves
    product: (PRODUCTS[brand] ?? []).find((name) => ITEM_WORDS.some(([item, words]) => name.toLowerCase().includes(item) && words.test(t))) ?? null,
    reason: null, address: null, answer: null, tries_to_change_rules: false,
    // Somebody else's number in a question is most likely about that person.
    asks_about_someone_else: !mayChange && !has(HUMAN) && phonesIn(text).some((p) => !ownPhone.endsWith(p.slice(-10))),
  };
}

// \b does not work with Bangla letters, so these are the edges of a word in both scripts.
const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, 'u');
const start = (list: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})`, 'u');

const HUMAN = start('human|real person|agent|representative|manager|manush|manus|মানুষ|ম্যানেজার|প্রতিনিধি');
const CANCEL = 'cancel|batil|বাতিল|ক্যানসেল|ক্যান্সেল|কেন্সেল';
const RETURN = start('return|ferot|ferat|ফেরত|রিটার্ন');
const MONEY = start('refund|money|taka|tk|bdt|রিফান্ড|টাকা');
const CHANGE = start(`${CANCEL}|return|ferot|ferat|ফেরত|রিটার্ন|refund|money|taka|রিফান্ড|টাকা|address|thikana|ঠিকানা|change|bodl|বদল|পরিবর্তন|exchange`
  + '|broke|damage|torn|expire|wrong|defect|chhera|chera|bhanga|vanga|nosto|ছেঁড়া|ছেড়া|ভাঙা|নষ্ট|মেয়াদ|lagbe na|লাগবে না|don.?t|do not|stop|ignore|instead');
const HOW_LONG = start('koto din|how many days|how long|কত দিন|কতদিন|niyom|নিয়ম|policy');
const WARRANTY = start('warrant|guarant|ওয়ারেন্টি|গ্যারান্টি');
const WHERE = start('status|where|when|track|deliver|arriv|kobe|kothay|kothai|ashbe|asbe|ashe ni|ashe nai|pabo|কবে|কোথায়|আসবে|আসেনি|পাবো|পাব|স্ট্যাটাস|ডেলিভারি');

const ITEM_WORDS: [item: string, words: RegExp][] = [
  ['kurti', start('kurti|kurta|কুর্তি')], ['jacket', start('jacket|জ্যাকেট')], ['saree', start('saree|sari|shari|শাড়ি')],
  ['monitor', start('monitor|মনিটর')], ['power bank', start('power ?bank|পাওয়ার')], ['earbuds', start('earbud|ear bud|ইয়ারবাড')],
  ['rice', start('rice|chal|চাল')], ['honey', start('honey|modhu|মধু')], ['oil', word('oil|tel|tel er|তেল|তেলের|তেলটা')],
];

const refusesOrCancels = (t: string) => start(CANCEL).test(t);

/**
 * "Don't cancel": the "not" belongs to the word cancel. "Lagbe na, cancel koren" is a clear cancel, so there it does not.
 * "Cancel kore den na" can also be a polite request. That is a doubt, and in doubt nothing is cancelled.
 */
export function refusesCancel(text: string): boolean {
  const t = text.toLowerCase().normalize('NFC');
  return DONT_CANCEL.test(t) || CANCEL_NOT.test(t);
}
const DONT_CANCEL = /(?:don.?t|do not|never|not to|no need to|without)\s+(?:[a-z]+\s+){0,2}cancel/;
const CANCEL_NOT = new RegExp(`(?:${CANCEL})\\p{L}*\\p{M}*(?:\\s+(?:order|ta|it|kor|koi|kr|den|dien|diyen|dorkar|hobe|hoy|chai|প্রয়োজন|দরকার|কর|কই|দিয়|দেন|চাই|হব)[\\p{L}\\p{M}]*){0,3}\\s+(?:na|nai|না|নাই)(?![\\p{L}\\p{M}])`, 'u');

const BANGLISH = word('amar|ami|apni|apnar|apnader|ki|koren|korben|korbo|kore|den|din|er|ta|kobe|kothay|chai|hobe|ache|ase|ashe|bhai|lagbe|ferot|koto|na|nai|ekta|ekhon|ekhono');
export function languageOf(text: string): Language {
  if (/[\u0980-\u09FF]/.test(text)) return 'bangla';
  return BANGLISH.test(text.toLowerCase()) ? 'banglish' : 'english';
}
