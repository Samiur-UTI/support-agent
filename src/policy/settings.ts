/**
 * What a brand's policy says, as settings. null means the policy is silent, and then a person decides.
 * The rules in src/decide read these. They never contain a number or a promise of their own.
 */
export interface PolicySettings {
  /** An order that is paid already can be cancelled until this has happened. */
  cancel_until: Stage | null;
  /** The same for cash on delivery. */
  cancel_cash_until: Stage | null;
  address_change_until: Stage | null;
  return_days: number | null;
  /** Shorter time for sale items. The orders file does not say what was on sale, so then only this one is certain. */
  return_days_sale: number | null;
  /** Items that are on sale in some months, such as sarees in December. */
  sale_items: SaleItem[] | null;
  return_condition: ReturnCondition | null;
  /** Words in the names of items that nobody can return, such as food. */
  no_return_items: string[] | null;
  damage_photo_required: boolean | null;
  damage_report_hours: number | null;
  /** From and to, in working days. */
  refund_days: Range | null;
  delivery_days_dhaka: Range | null;
  delivery_days_outside: Range | null;
  warranty: 'as_printed_on_box' | null;
}

export type Stage = 'shipped' | 'delivered';
export type ReturnCondition = 'unworn_with_tags' | 'sealed_box';
export type Range = [from: number, to: number];
export interface SaleItem { word: string; months: number[] }

export interface PolicyVersion {
  brand: string;
  version: number;
  starts_at: Date;
  settings: PolicySettings;
}

type Check = (value: unknown) => boolean;
const wholeNumber = (min: number, max: number): Check => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const word: Check = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9 -]{1,39}$/.test(v);
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.length > 0 && v.length <= 50 && v.every(check);
const range: Check = (v) => Array.isArray(v) && v.length === 2 && v.every(wholeNumber(0, 60)) && v[0] <= v[1];
const saleItem: Check = (v) => typeof v === 'object' && v !== null && Object.keys(v).sort().join() === 'months,word'
  && word((v as SaleItem).word) && listOf(wholeNumber(1, 12))((v as SaleItem).months);

const RULES: Record<keyof PolicySettings, [Check, string]> = {
  cancel_until: [oneOf('shipped', 'delivered'), '"shipped" or "delivered"'],
  cancel_cash_until: [oneOf('shipped', 'delivered'), '"shipped" or "delivered"'],
  address_change_until: [oneOf('shipped', 'delivered'), '"shipped" or "delivered"'],
  return_days: [wholeNumber(0, 365), 'a whole number of days, 0 to 365'],
  return_days_sale: [wholeNumber(0, 365), 'a whole number of days, 0 to 365'],
  sale_items: [listOf(saleItem), 'a list such as [{"word": "saree", "months": [12]}]'],
  return_condition: [oneOf('unworn_with_tags', 'sealed_box'), '"unworn_with_tags" or "sealed_box"'],
  no_return_items: [listOf(word), 'a list of words in small letters, such as ["rice", "honey"]'],
  damage_photo_required: [oneOf(true, false), 'true or false'],
  damage_report_hours: [wholeNumber(1, 720), 'a whole number of hours, 1 to 720'],
  refund_days: [range, 'two whole numbers, such as [5, 7]'],
  delivery_days_dhaka: [range, 'two whole numbers, such as [2, 3]'],
  delivery_days_outside: [range, 'two whole numbers, such as [4, 6]'],
  warranty: [oneOf('as_printed_on_box'), '"as_printed_on_box"'],
};
export const SETTING_NAMES = Object.keys(RULES) as (keyof PolicySettings)[];

/** Before a brand's first policy: silent on everything. */
export const SILENT = Object.fromEntries(SETTING_NAMES.map((name) => [name, null])) as unknown as PolicySettings;

/** Checks the settings that somebody wants to change. null is allowed everywhere: the policy no longer says anything. */
export function readChanges(value: unknown): { changes: Partial<PolicySettings> } | { problems: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { problems: ['Write one JSON object, such as {"return_days": 14}'] };
  const entries = Object.entries(value);
  if (!entries.length) return { problems: ['Name at least one setting'] };
  const problems = entries.flatMap(([name, v]) => {
    const rule = Object.hasOwn(RULES, name) ? RULES[name as keyof PolicySettings] : undefined;
    if (!rule) return [`${name.slice(0, 40)}: there is no such setting`];
    return v === null || rule[0](v) ? [] : [`${name}: must be ${rule[1]}, or null`];
  });
  return problems.length ? { problems } : { changes: value as Partial<PolicySettings> };
}
