import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { CATALOGUE, idOf, type TextBrief } from '../src/replies/catalogue.js';
import { LANGUAGES, problemsIn } from '../src/replies/check.js';
import { fillText } from '../src/replies/texts.js';
import { writeReply } from '../src/replies/writer.js';

const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
const { texts } = JSON.parse(read('replies/texts.json')) as { texts: Record<string, Record<string, string>> };

test.each(CATALOGUE.map((b) => [idOf(b), b] as const))('%s: all three languages pass the checks', (id, brief) => {
  for (const l of LANGUAGES) expect(problemsIn(brief, l, texts[id]?.[l]), l).toEqual([]);
});

test('one text for each entry, and no extra ones', () => {
  expect(Object.keys(texts).sort()).toEqual(CATALOGUE.map(idOf).sort());
});

test('every text key in the rules is on the list', () => {
  const rules = read('decide/rules.ts');
  const names = new Set(CATALOGUE.map((b) => b.key));
  // Quoted keys in say(...) and in the two places that choose a key first.
  const used = [...rules.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map((m) => m[1]!).filter((k) => new RegExp(`(?:say\\(c, |\\? |: )[^;]*'${k}'`).test(rules));
  const said = [...rules.matchAll(/say\(c, '([a-z_]+)'/g)].map((m) => m[1]!);
  expect(said.length).toBeGreaterThan(25);
  expect(said.filter((k) => !names.has(k))).toEqual([]);
  for (const k of ['only_own_orders', 'cannot_do_that', 'changed_mind', 'changed_mind_too_late', 'refund_on_its_way', 'refund_with_person', 'refund_confirmed', 'refund_rejected']) {
    expect(used, k).toContain(k);
    expect(names.has(k), k).toBe(true);
  }
});

test('facts go into the text once, and a missing one is an error', () => {
  const facts = { order: 'ORD-1', amount: 6800, reason: 'It says {order} and $& on the box' };
  expect(fillText('refund_rejected', 'english', facts)).toBe('Sorry, the refund of BDT 6,800 for order ORD-1 was not approved.\nReason: It says {order} and $& on the box\n'
    + 'If you do not agree, write to us and a colleague will look at it again.');
  expect(() => fillText('refund_rejected', 'bangla', { order: 'ORD-1', amount: 1 })).toThrow('reason');
});

describe('writing a reply', () => {
  test("a brand's own text comes first, and never another brand's", () => {
    const say = (brand: string) => writeReply(brand, 'english', [{ key: 'cancel_too_late_delivered', facts: { order: 'ORD-1' } }]);
    expect(say('bytekart').reply).toContain('request a return');
    expect(say('greenleaf').reply).toBe('Order ORD-1 has already been delivered, so we cannot cancel it.');
    expect(say('aurora')).toEqual({ reply: 'A colleague will read your message and reply.', missing: ['cancel_too_late_delivered'] });
  });
  test('the status is translated, and every sentence has its own line', () => {
    const { reply } = writeReply('greenleaf', 'banglish', [{ key: 'order_status', facts: { order: 'ORD-1', item: 'Honey 500g', status: 'delivered' } }, { key: 'handover', facts: {} }]);
    expect(reply).toMatch(/^Order ORD-1 \(Honey 500g\): delivery hoye geche\.\nApnar message/);
  });
});

describe('the checks find', () => {
  const brief: TextBrief = { key: 'x', facts: ['order'], say: '' };
  test.each([
    ['a missing fact', 'english', 'Your order is cancelled.', 'facts'],
    ['an invented fact', 'english', 'Order {order}, {amount}.', 'facts'],
    ['a fact that is there twice', 'english', '{order} {order}', 'facts'],
    ['a number', 'english', 'Order {order} comes in 3 days.', 'number'],
    ['a Bangla number', 'bangla', 'অর্ডার {order} ৩ দিন', 'number'],
    ['Latin letters in Bangla', 'bangla', 'অর্ডার {order} BDT', 'letters'],
    ['Bangla letters in Banglish', 'banglish', 'Order {order} বাতিল', 'letters'],
    ['"refunded"', 'english', 'Order {order} was refunded.', 'money is back'],
    ['the same in Bangla', 'bangla', 'অর্ডার {order} এর টাকা ফেরত দেওয়া হয়েছে', 'money is back'],
    ['the same in Banglish', 'banglish', 'Order {order} er refund hoye geche', 'money is back'],
    ['"soon"', 'english', 'Order {order} comes soon.', 'promises'],
  ] as const)('%s', (_, language, body, problem) => {
    expect(problemsIn(brief, language, body).join()).toContain(problem);
  });
});
