-- Fixes found while reviewing 001. A new file, because 001 and 002 already ran and each file runs only once.

-- 1. The client's file has 19 "packed" orders. Packed means not shipped yet.
alter table orders drop constraint orders_status_check;
alter table orders add constraint orders_status_check
  check (status in ('placed', 'packed', 'shipped', 'delivered', 'cancelled'));

-- 2. One phone format everywhere, the same as in orders.
alter table messages       drop constraint messages_phone_check;
alter table open_questions drop constraint open_questions_phone_check;
alter table tasks          drop constraint tasks_phone_check;
alter table outbox         drop constraint outbox_phone_check;
alter table messages       add constraint messages_phone_check       check (phone ~ '^\+8801[0-9]{9}$');
alter table open_questions add constraint open_questions_phone_check check (phone ~ '^\+8801[0-9]{9}$');
alter table tasks          add constraint tasks_phone_check          check (phone ~ '^\+8801[0-9]{9}$');
alter table outbox         add constraint outbox_phone_check         check (phone ~ '^\+8801[0-9]{9}$');

-- 3. Whoever closes a task or approves a refund must be a real account of the same brand.
--    This also means an account with past decisions cannot be deleted.
alter table staff_accounts add constraint staff_accounts_username_brand unique (username, brand);
alter table tasks   add constraint tasks_done_by_staff       foreign key (done_by, brand)     references staff_accounts (username, brand);
alter table refunds add constraint refunds_approved_by_staff foreign key (approved_by, brand) references staff_accounts (username, brand);

-- 4. Small refunds can also need a person, such as a damaged kurti for BDT 1,450.
--    The safe answer is the default: code must say "false" to pay without a person.
alter table refunds add column needs_person boolean not null default true;
alter table refunds add constraint a_person_when_needed check (
  not needs_person or approved_by is not null or state in ('awaiting_approval', 'rejected', 'needs_review'));

-- 5. Asking for the same thing twice must not give staff two open tasks.
create unique index one_open_task_per_order on tasks (brand, order_id, kind) where state = 'open' and order_id is not null;

-- 6. Two policy versions with the same start would make "which rule applied?" unclear.
create unique index one_policy_per_start on policies (brand, starts_at);

-- 7. Reply texts. Customers only ever get one that a person approved.
create table reply_texts (
  brand          text not null check (brand <> ''),
  policy_version int  not null,
  text_key       text not null,           -- for example 'cancel_done' or 'refund_confirmed'
  language       text not null check (language in ('bangla', 'banglish', 'english')),
  body           text not null,           -- with {placeholders}; code fills in facts and numbers
  drafted_by     text not null,           -- the model's name, or a person's
  approved_by    text,                    -- empty = never sent
  approved_at    timestamptz,
  primary key (brand, policy_version, text_key, language),
  foreign key (brand, policy_version) references policies (brand, version),
  foreign key (approved_by, brand) references staff_accounts (username, brand),
  check ((approved_by is null) = (approved_at is null))
);
alter table reply_texts enable row level security;
alter table reply_texts force row level security;
revoke all on reply_texts from public;
grant select on reply_texts to app_customer, app_worker; -- the worker writes "your refund is confirmed"
grant select, insert, update (body, approved_by, approved_at) on reply_texts to app_staff;
create policy customer_approved on reply_texts for select to app_customer using (brand = my_brand() and approved_by is not null);
create policy worker_approved   on reply_texts for select to app_worker   using (approved_by is not null);
create policy staff_brand       on reply_texts to app_staff using (brand = my_brand()) with check (brand = my_brand());
