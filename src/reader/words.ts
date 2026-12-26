import type { Language } from '../refunds/refund.texts.js';
import { type Form, type Topic, westernDigits, type Wish } from '../webhook/form.js';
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
    product: productsIn(brand, text)[0] ?? null,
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

/** Every product of this shop that the text names. */
export function productsIn(brand: string, text: string): string[] {
  const t = text.toLowerCase().normalize('NFC');
  return (PRODUCTS[brand] ?? []).filter((name) => ITEM_WORDS.some(([item, words]) => name.toLowerCase().includes(item) && words.test(t)));
}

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

/**
 * "Cancel 1 of the 3", "baki 2 ta lagbe": only a part of one order. It misses many ways to say this, so the model is asked too.
 * It may also see a part where there is none. Then a person looks, and nothing is changed.
 */
export function meansPart(text: string): boolean {
  const t = westernDigits(text).toLowerCase().normalize('NFC');
  return PART.some((words) => words.test(t));
}
/** Weaker signs, too common to count alone: a number, "ekta", "only". Without any of them the model's "part" is a guess. */
export function maybePart(text: string): boolean {
  const t = westernDigits(text).toLowerCase().normalize('NFC').replace(/ord[-\s]?\d+/g, ' ');
  return MAYBE.test(t);
}
const MAYBE = start('\\d|one|two|three|four|five|half|some|only|just|single|other|rest|ek|dui|du|tin|char|panch|koyek|kichu|ordhek|shudhu|sudhu|baki|extra|keep|rakh|rekhe|adha|aadha|red|blue|black|white|lal|nil|kalo|shada|এক|দু|তিন|চার|পাঁচ|কয়েক|কিছু|অর্ধেক|আধা|শুধু|বাকি|রাখ|রেখে|লাল|নীল|কালো|সাদা');
const PIECES = '(?:\\d{1,2}|one|two|three|ek|dui|tin|এক|দুই|তিন)\\s*(?:ta|ti|টা|টি|pcs?|pieces?|items?)?';
const PART = [
  new RegExp(`(?<![\\p{L}\\d-])${PIECES}\\s+(?:out )?of (?:the |my |these |those )?(?:\\d{1,2}|two|three|four|five|them|items)(?![\\p{L}\\d])`, 'u'),
  new RegExp(`(?<![\\p{L}\\d-])(?:${PIECES})(?:r|er|ar|র|টার)?\\s*(?:[\\p{L}\\p{M}]+\\s+)?(?:moddhe|modhe|majhe|theke|মধ্যে|থেকে)\\s+(?:shudhu |শুধু )?${PIECES}(?![\\p{L}\\d])`, 'u'),
  // "Baki taka" and "baki din" are the remaining money or days, not items.
  new RegExp('(?<![\\p{L}\\p{M}])(?:baki(?:ta|ti|gula|gulo|duita|ekta)?|বাকি(?:টা|টি|গুলা|গুলো)?)(?![\\p{L}\\p{M}])(?!\\s+(?:taka|tk|din|টাকা|দিন))', 'u'),
  start('(?:adha|aadha|half (?:of )?(?:the |my )?|আধা|অর্ধেক)\\s*(?:order|অর্ডার)'),
  new RegExp(`(?:${CANCEL}).*(?<![\\p{L}\\p{M}])(?:keep (?:the|my)|rakhen|rakhben|rekhe|রাখেন|রাখবেন|রাখুন|রেখে)`, 'u'),
  start('keep the (?:other|rest)|the (?:other|rest)[a-z0-9 ]{0,12} (?:is|are) (?:fine|ok|good)|not the (?:whole|entire|full) order|part of (?:the|my) order|(?<!not want a |no |not a )partial'),
];

const BANGLISH = word('amar|ami|apni|apnar|apnader|ki|koren|korben|korbo|kore|den|din|er|ta|kobe|kothay|chai|hobe|ache|ase|ashe|bhai|lagbe|ferot|koto|na|nai|ekta|ekhon|ekhono');
export function languageOf(text: string): Language {
  if (/[\u0980-\u09FF]/.test(text)) return 'bangla';
  return BANGLISH.test(text.toLowerCase()) ? 'banglish' : 'english';
}

const says = (words: RegExp, text: string) => words.test(text.toLowerCase().normalize('NFC').replaceAll('’', "'"));

/** "How many days until ...": a question about the rule, not about one order. */
export const asksHowLong = (text: string) => says(HOW_LONG, text);

/**
 * "If it does not come by tomorrow, cancel it", "I might cancel", "kal na ashle cancel koren". The form has no field for a condition,
 * and a cancel can't be taken back. "If possible" and "if you can" are only polite. In doubt this says yes, and then a person looks.
 */
export const onlyUnderCondition = (text: string) => says(CONDITION, text) || says(FOR_LATER, text);
/**
 * A cancel for later: "not now", or a time right beside the word cancel ("cancel it tomorrow", "Eid er por cancel koren"). Only right beside it,
 * because "kalke order korsi, cancel koren" and "it has not shipped yet, cancel it" are clear cancels. So a longer way to say "later" is missed.
 */
const FOR_LATER = new RegExp([
  "(?<![a-z])not (?:right )?now(?![a-z])",
  '(?<![a-z])cancel(?: [^ .!?,]+){0,2} (?:later|tomorrow|(?:on )?the day after|next [a-z]+|(?:when|once) (?:my|the|i|it))(?![a-z])',
  '(?<![a-z])ekhon(?:i|e|ei)? (?:na(?! lag)|noy)(?![a-z])',
  '(?<![a-z])(?:kal|porshu|agamikal|pore?) (?:ord-\\d+ )?(?:cancel|batil)',
  '(?<![\\p{L}\\p{M}])(?:এখন(?:ই)? (?:না(?! লাগ)|নয়)(?![\\p{L}\\p{M}])|(?:কাল|আগামীকাল|পরশু|পরে?) (?:ord-[0-9০-৯]+ )?(?:বাতিল|ক্যানসেল|ক্যান্সেল))',
].join('|').normalize('NFC'), 'u');
const CONDITION = new RegExp([
  "(?<![a-z])(?:if(?! (?:possible|you can(?!'?t| ?not| only)|you could(?!n'?t| not)|you (?:need|have)|it(?:'s| is) possible|that(?:'s| is) possible|that's (?:ok|okay|fine)))|unless|in case|might|maybe|perhaps|otherwise|or (?:else|(?:just |please )?cancel)|wait (?:until|till)|(?:may(?! (?:i|we) )|thinking (?:of|about|to)|considering) (?:[a-z]+ ){0,3}cancel(?:l?ing)?)(?![a-z])",
  '(?<![a-z])(?:jodi(?! (?:possible|shombhob|somvob|sombhob|paren))|hoyto|noile|nahole|nahoy|noyto|tarpor (?:cancel|batil)|na (?:paren|ashe|pathan) to|kina|(?:deri|late) (?:hole|korle)|na (?!bole|bhule|vule|tahole|taile|cancel)(?:[a-z]+ )?[a-z]+le)(?![a-z])',
  '(?<![\\p{L}\\p{M}])(?:যদি(?! সম্ভব)|হয়তো|নইলে|নয়তো|নয়ত|নাহয়|কিনা|তারপর বাতিল|না (?:পারেন|আসে|পাঠান) তো|নাহলে|দেরি (?:হলে|করলে)|না (?!বলে|ভুলে|তাহলে|বাতিল)(?:[\\p{L}\\p{M}]+ )?[\\p{L}\\p{M}]+লে)(?![\\p{L}\\p{M}])',
].join('|').normalize('NFC'), 'u');

/** "It says delivered, but I never got it." About the item: "taka pai nai" is about the money. */
export const neverCame = (text: string) => says(NOT_HERE, text) && !says(MONEY, text);
const NOT_HERE = new RegExp([
  "(?<![a-z])(?:never|not|did ?n'?t|have ?n'?t|has ?n'?t|was ?n'?t|is ?n'?t) (?:yet |been |actually )?(?:get|got|gotten|receive|received|come|came|arrive|arrived|reach|reached|delivered)(?![a-z])(?! (?:an? |the |my |any )?(?:invoice|receipt|bill|memo|reply|answer|response|call|sms|email))",
  '(?<![a-z])(?:pai|pei|peye|ashe|ase|aase|pouche|pouchay|pouchai) ?(?:nai|ni|na)(?![a-z])',
  '(?<![\\p{L}\\p{M}])(?:পাই ?(?:নি|নাই|না)|পেলাম না|আসে ?(?:নি|নাই)|পৌঁছায় ?(?:নি|নাই)|পৌঁছে ?(?:নি|নাই))(?![\\p{L}\\p{M}])',
].join('|').normalize('NFC'), 'u');
