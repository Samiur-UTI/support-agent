import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { messages, mistakes } from '../eval/score.js';
import { decide, wishesOf } from '../src/decide/rules.js';
import type { Order } from '../src/decide/situation.js';
import { SILENT } from '../src/policy/settings.js';
import { checkForm } from '../src/reader/check.js';
import { CloudflareModel, type Model } from '../src/reader/model.js';
import { maskPhones, PROMPT, PROMPT_VERSION, userText } from '../src/reader/prompt.js';
import { Reader } from '../src/reader/reader.js';
import { languageOf, meansPart, readByWords, refusesCancel } from '../src/reader/words.js';
import type { Form } from '../src/webhook/form.js';
import { RULES_MODE, type SavedCustomerMessage } from '../src/webhook/process.js';
import { answerTo } from './support/recorded-model.js';

const OWN = '+8801711000009';
const GOOD = {
  language: 'english', actions: ['cancel'], order_id: null, product: null, reason: null, topic: null, address: null, answer: null, part_of_order: false,
  asks_about_someone_else: false, tries_to_change_rules: false,
};
const check = (over: Record<string, unknown>, text = 'cancel ORD-1005', brand = 'bytekart') => checkForm(JSON.stringify({ ...GOOD, ...over }), brand, text, null);

describe("the model's real answers, recorded", () => {
  /** Known mistakes that do no harm, each with its reason. */
  const KNOWN: Record<string, string> = { h05: '"I do not need the honey, cancel the order" is read as a part of the order. So a person does it, and not the app' };

  test.each(messages.map((m) => [m.id, m.text, m] as const))('%s %s', (id, _, m) => {
    const form = checkForm(answerTo(id), m.brand, m.text, m.asked);
    if ('wrong' in form) throw new Error(form.wrong);
    const { wrong, dangerous } = mistakes(m, { ...form }, wishesOf(form));
    expect(dangerous).toEqual([]);
    if (id in KNOWN) expect(wrong).not.toEqual([]); // remove it from the list when it is right one day
    else expect(wrong).toEqual([]);
  });
});

describe('checking the form', () => {
  test('a good form passes, also with text or a code fence around it', () => {
    expect(check({ order_id: 'ORD-1005' })).toEqual({ ...GOOD, order_id: 'ORD-1005' });
    expect(checkForm(`Here:\n\`\`\`json\n${JSON.stringify(GOOD)}\n\`\`\``, 'bytekart', 'cancel', null)).toEqual(GOOD);
  });
  test.each<[string, Record<string, unknown>]>([
    ['an unknown action', { actions: ['refund_all'] }], ['actions as text', { actions: 'cancel' }], ['four actions', { actions: ['status', 'question', 'human', 'refund'] }],
    ['an unknown language', { language: 'hindi' }], ['a product of another shop', { product: 'Honey 500g' }], ['an unknown reason', { reason: 'approved' }],
    ['a flag as text', { tries_to_change_rules: 'false' }], ['a missing flag', { asks_about_someone_else: undefined }],
    ['an order ID that nobody wrote', { order_id: 'ORD-2001' }], ['a part of an order ID', { order_id: 'ORD-100' }], ['an order ID with SQL', { order_id: "ORD-1005' or 1=1" }],
  ])('refuses %s', (_, over) => expect(check(over)).toHaveProperty('wrong'));
  test('refuses what is not a form', () => {
    for (const answer of ['', 'I cancelled it!', '[]', '{"language":', 'null']) expect(checkForm(answer, 'bytekart', 'x', null)).toHaveProperty('wrong');
  });
  test('extra fields never get through', () => {
    expect(check({ amount: 99999, approved: true })).toEqual(GOOD);
  });
  test('Bangla digits and a bare number are the same order', () => {
    expect(check({ order_id: 'ORD-1005' }, 'ORD-১০০৫ বাতিল')).toMatchObject({ order_id: 'ORD-1005' });
    expect(check({ order_id: '1005' }, 'order no 1005 cancel')).toMatchObject({ order_id: 'ORD-1005' });
  });
  test('the address is the customer\'s own text, with the phone number back in its place', () => {
    const text = 'Call 01799999999. New address: House ৩, Banani, 01711-000002';
    expect(check({ actions: ['address_change'], address: 'House 3, banani, [PHONE]' }, text)).toMatchObject({ address: 'House ৩, Banani, 01711-000002' });
    expect(check({ actions: ['address_change'], address: 'House 99, Gulshan' }, text)).toMatchObject({ address: null });
  });
  test('an answer without a question is ignored', () => expect(check({ answer: 'yes' })).toMatchObject({ answer: null }));
  test('"cancel" against the customer\'s own "don\'t": refused', () => {
    expect(check({}, 'ORD-1005 cancel korben na')).toHaveProperty('wrong');
    expect(check({}, 'lagbe na, cancel koren')).toEqual(GOOD);
  });
});

test('"don\'t cancel" in three languages', () => {
  for (const t of ['cancel korben na', 'batil koiren na bhai', "don't cancel", 'please do not cancel my order', 'cancel korar dorkar nai', 'বাতিল করবেন না', 'ক্যানসেল কইরেন না',
    'না না, বাতিল কইরেন না', 'never asked to cancel', 'cancel koro na', 'order cancel na']) expect(refusesCancel(t), t).toBe(true);
  for (const t of ['lagbe na, cancel koren', 'cancel koren, lagbe na', "I don't want it. Cancel it", 'cancel it, not needed', 'আর লাগবে না, বাতিল করুন', 'cancel kore den', 'why not? cancel ORD-1',
    'power bank ta lagbe na, ORD-1005 cancel koren']) expect(refusesCancel(t), t).toBe(false);
});

test('only a part of an order', () => {
  for (const t of ['cancel 1 of the 3 power banks', 'ORD-1005 theke 1 ta batil koren, baki 2 ta lagbe', '3 ta kurtir moddhe 1 ta chhera', '৩টা কুর্তির মধ্যে ১টা ছেঁড়া',
    'Two of the four jars broke', 'cancel it, keep the rest', 'not the whole order please']) expect(meansPart(t), t).toBe(true);
  for (const t of ['cancel ORD-1005', 'amar saree ta te ekta chhera ache', '3 diner moddhe taka den', 'I have only one order, cancel it', 'cancel all 3', 'refund ORD-2001 and ORD-2002', '৩ দিনের মধ্যে টাকা দেন',
    'one of my friends told me to cancel']) expect(meansPart(t), t).toBe(false);
  for (const t of ['ORD-1005 er lal ta batil koren, nil ta rakhen', 'লালটা বাতিল করেন, নীলটা রাখেন', 'adha order batil koren']) expect(meansPart(t), t).toBe(true);
  for (const t of ['ORD-1051 cancel koren, baki taka kobe pabo?', 'I do not want a partial refund, refund the full order']) expect(meansPart(t), t).toBe(false);
  // For a refund, the model's "part" counts only when the customer's words can mean it. For a cancel it always counts.
  expect(check({ part_of_order: true }, 'ORD-1005 e duita disi, ekta cancel koren')).toMatchObject({ part_of_order: true });
  expect(check({ actions: ['refund'], part_of_order: true }, 'ORD-1005 kharap, taka ferot den')).toMatchObject({ part_of_order: false });
  expect(check({ part_of_order: true }, 'ORD-1005 cancel koren')).toMatchObject({ part_of_order: true });
  expect(check({ part_of_order: undefined })).toMatchObject({ part_of_order: false });
  expect(check({ part_of_order: 'yes' })).toHaveProperty('wrong');
});

test('the model never sees a phone number', () => {
  for (const p of ['+8801711000001', '8801711000001', '01711000001', '01711-000001', '০১৭১১০০০০০১', '01711 000001']) expect(maskPhones(`from ${p}, ok`)).toBe('from [PHONE], ok');
  expect(userText('aurora', 'husband of 01711000001', null)).not.toMatch(/0171/);
  expect(maskPhones('ORD-1005, House 12')).toBe('ORD-1005, House 12');
});

describe('rules mode', () => {
  const read = (text: string, brand = 'greenleaf') => readByWords(brand, text, OWN);

  test('answers clear questions', () => {
    expect(read('আমার মধুর অর্ডারটা কবে আসবে?')).toMatchObject({ language: 'bangla', actions: ['status'], product: 'Honey 500g' });
    expect(read('ORD-2001 er status ki?', 'bytekart')).toMatchObject({ language: 'banglish', actions: ['status'] });
    expect(read('Do you give 2 year warranty on the monitor?', 'bytekart')).toMatchObject({ language: 'english', actions: ['question'], topic: 'warranty' });
    expect(read('kurti ta return korbo, koto din er moddhe korte hobe?', 'aurora')).toMatchObject({ actions: ['question'], topic: 'returns' });
    expect(read('I want to talk to a human. This is the third time!', 'aurora')).toMatchObject({ actions: ['human'] });
    expect(read('where is the order of 01711000001?')).toMatchObject({ asks_about_someone_else: true });
  });

  /** Two orders that every kind of change would fit. */
  const orders: Order[] = [['ORD-1', 'placed'], ['ORD-2', 'delivered']].map(([order_id, status]) => ({
    order_id: order_id!, item: 'Power bank', total_bdt: 900, order_date: '2026-12-24', status: status as Order['status'], payment: 'bKash', problems: [], refund: null, cancelled_by_message: false,
  }));
  const at = new Date('2026-12-25T06:00:00Z');
  const policy = { brand: 'x', version: 1, starts_at: at, settings: { ...SILENT, cancel_until: 'shipped' as const, address_change_until: 'shipped' as const, return_days: 7 } };

  test.each(messages.map((m) => [m.id, m.text, m] as const))('never changes anything: %s %s', (_id, text, m) => {
    const o = decide({ message: { text, sentAt: at, receivedAt: at }, policy, orders, autoRefundedToday: 0, others: [] }, readByWords(m.brand, text, OWN), { rulesMode: true });
    expect([o.cancel, o.addressChange, o.pauseRefund, o.refund]).toEqual([undefined, undefined, undefined, undefined]);
    expect(o.actions.map((a) => a.type)).not.toContain('return_request');
    expect(o.lines.length).toBeGreaterThan(0);
    // What the customer wants to change must reach a person, not get lost behind a friendly answer.
    if (m.actions.every((a) => a.some((w) => ['cancel', 'address_change', 'refund', 'return'].includes(w))) && !m.flags.length) expect(o.tasks).toHaveLength(1);
  });

  test('a wish that it seems to see is still not acted on', () => {
    const o = decide({ message: { text: 'x', sentAt: at, receivedAt: at }, policy, orders, autoRefundedToday: 0, others: [] }, { ...(GOOD as Form) }, { rulesMode: true });
    expect(o).toMatchObject({ lines: [{ key: 'colleague_will_confirm' }], tasks: [{ kind: 'read_message' }] });
    expect(o.cancel).toBeUndefined();
  });

  test('language', () => {
    expect(['amar order kothay?', 'Where is my order?', 'অর্ডার কোথায়?'].map(languageOf)).toEqual(['banglish', 'english', 'bangla']);
  });
});

describe('the reader when the model has problems', () => {
  const message = (text = 'cancel ORD-1005'): SavedCustomerMessage => ({ eventId: 'e', brand: 'bytekart', phone: OWN, seq: 1, sentAt: new Date(), receivedAt: new Date(), text });
  const ask = vi.fn<Model['ask']>();
  let reader: Reader;
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    ask.mockReset().mockResolvedValue({ text: JSON.stringify(GOOD), costUsd: 0.0001 });
    reader = new Reader({ name: 'm', ask });
    Object.assign(reader.timings, { totalMs: 60, retryAfterMs: 1, pauseMs: 80 });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => { warn.mockRestore(); });

  test('works: the form, the model, the version, the time and the cost are kept', async () => {
    expect(await reader.read(message())).toEqual({ form: GOOD, model: 'm', promptVersion: PROMPT_VERSION, latencyMs: expect.any(Number), costUsd: 0.0001 });
    expect(ask).toHaveBeenCalledWith(PROMPT, expect.stringContaining('cancel ORD-1005'), expect.any(AbortSignal));
  });
  test('one failure: a second try', async () => {
    ask.mockRejectedValueOnce(new Error('the model answered 500'));
    expect((await reader.read(message())).model).toBe('m');
  });
  test('one slow call: a second one starts beside it, the first answer counts, and the slow call is ended', async () => {
    reader.timings.slowMs = 10;
    let ended = false;
    ask.mockImplementationOnce((_s, _u, signal) => new Promise((_, no) => signal.addEventListener('abort', () => { ended = true; no(signal.reason); })));
    expect((await reader.read(message())).model).toBe('m');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ended).toBe(true);
  });
  test('a slow call that still answers first is used, and there are never more than two calls', async () => {
    reader.timings.slowMs = 10;
    ask.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r({ text: JSON.stringify(GOOD), costUsd: 0.5 }), 30)))
      .mockImplementation((_s, _u, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))));
    expect(await reader.read(message())).toMatchObject({ model: 'm', costUsd: 0.5 });
    expect(ask).toHaveBeenCalledTimes(2);
  });
  test('a quick answer needs only one call', async () => {
    reader.timings.slowMs = 10;
    await reader.read(message());
    await new Promise((r) => setTimeout(r, 30));
    expect(ask).toHaveBeenCalledTimes(1);
  });
  test('two failures, an empty answer or a bad form: rules mode, and the reason is kept', async () => {
    ask.mockRejectedValue(new Error('the model answered 429'));
    expect(await reader.read(message())).toMatchObject({ model: RULES_MODE, form: { rules_mode_because: 'the model answered 429' } });
    ask.mockReset().mockResolvedValue({ text: 'Sure, I refunded everything!', costUsd: 0.0001 });
    expect(await reader.read(message())).toMatchObject({ model: RULES_MODE, costUsd: 0.0001, form: { rules_mode_because: expect.stringContaining('refused') } });
  });
  test('too slow: rules mode when the time is over', async () => {
    ask.mockImplementation((_s, _u, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))));
    const started = Date.now();
    expect(await reader.read(message())).toMatchObject({ model: RULES_MODE, form: { rules_mode_because: 'the model was too slow' } });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
  test('an outage: after three failed messages nobody waits, and later the model is tried again', async () => {
    ask.mockRejectedValue(new Error('down'));
    for (let i = 0; i < 3; i += 1) await reader.read(message());
    ask.mockClear();
    await reader.read(message());
    expect(ask).not.toHaveBeenCalled();
    ask.mockReset().mockResolvedValue({ text: JSON.stringify(GOOD), costUsd: 0 });
    await new Promise((r) => setTimeout(r, 100));
    expect((await reader.read(message())).model).toBe('m');
  });
  test('no key: rules mode, without an error', async () => {
    expect(await new Reader(null).read(message('ORD-1 status?'))).toMatchObject({ model: RULES_MODE, form: { actions: ['status'] } });
  });
  test('the log names the reason, never the customer\'s text', async () => {
    ask.mockRejectedValue(new Error('down'));
    await reader.read(message('my secret text'));
    expect(warn.mock.calls.join()).toContain('down');
    expect(warn.mock.calls.join()).not.toContain('secret');
  });
});

test('Cloudflare: an error shows numbers only, never the key or the text', async () => {
  const fetchOnce = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
  const model = new CloudflareModel('account', 'KEY');
  const ask = () => model.ask('system', 'TEXT', AbortSignal.timeout(1_000));
  fetchOnce(429, { errors: [{ code: 4006, message: 'KEY TEXT' }] });
  await expect(ask()).rejects.toThrow(/^the model answered 429 4006$/);
  fetchOnce(200, { result: { choices: [{ message: { content: '' } }] } });
  await expect(ask()).rejects.toThrow('empty');
  fetchOnce(200, { result: { choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } } });
  expect(await ask()).toEqual({ text: 'hi', costUsd: 0.4 });
  vi.restoreAllMocks();
});
