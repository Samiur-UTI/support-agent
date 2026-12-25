-- What answering messages needs. The release before this one must still work with these tables, or a rollback breaks.

-- 1. Set when the customer was told "we are checking". Then the real answer must also go to the outbox.
alter table messages add column holding_sent_at timestamptz;
grant update (holding_sent_at) on messages to app_customer;
alter table outbox add column event_id text; -- which message a late answer belongs to

-- 2. The phone was missing here. A stranger who names someone's order could have blocked the owner's own task.
drop index one_open_task_per_order;
create unique index one_open_task_per_order on tasks (brand, phone, order_id, kind) where state = 'open' and order_id is not null;

-- 3. True when the policy asks for a photo. Then a person must say they checked it before the money goes out.
alter table refunds add column photo_needed boolean not null default false;

-- 4. The policies from the client's files. Aurora's notice of 15 November changes only the return time.
insert into policies (brand, version, starts_at, created_by, settings) values
  ('aurora', 1, '2026-03-01 00:00+06', 'policies/aurora.md', '{
    "return_days": 7, "return_condition": "unworn_with_tags", "damage_photo_required": true, "refund_days": [5, 7]}'),
  ('aurora', 2, '2026-11-15 00:00+06', 'policies/aurora.md', '{
    "return_days": 10, "return_days_sale": 3, "sale_items": [{"word": "saree", "months": [12]}],
    "return_condition": "unworn_with_tags", "damage_photo_required": true, "refund_days": [5, 7]}'),
  ('bytekart', 1, '2026-10-10 00:00+06', 'policies/bytekart.md', '{
    "cancel_until": "shipped", "cancel_cash_until": "shipped", "address_change_until": "shipped",
    "return_days": 7, "return_condition": "sealed_box", "warranty": "as_printed_on_box"}'),
  ('greenleaf', 1, '2026-09-01 00:00+06', 'policies/greenleaf.md', '{
    "cancel_cash_until": "delivered", "no_return_items": ["rice", "honey", "oil"], "damage_report_hours": 24,
    "delivery_days_dhaka": [2, 3], "delivery_days_outside": [4, 6]}');
