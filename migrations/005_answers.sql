-- What answering messages needs. The release before this one must still work with these tables, or a rollback breaks.

-- 1. Set when the customer was told "we are checking". Then the real answer must also go to the outbox.
alter table messages add column holding_sent_at timestamptz;
grant update (holding_sent_at) on messages to app_customer;
alter table outbox add column event_id text; -- which message a late answer belongs to

-- 2. The phone was missing here. A stranger who names someone's order could have blocked the owner's own task.
drop index one_open_task_per_order;
create unique index one_open_task_per_order on tasks (brand, phone, order_id, kind) where state = 'open' and order_id is not null;
