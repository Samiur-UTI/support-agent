-- Gives every refund a safe way out, and lets staff see who closed it.

-- 1. After eight clear refusals a refund goes to a person. "Try again" must be able to reset the counter.
grant update (attempts) on refunds to app_staff;

-- 2. Who rejected a refund, or settled it by hand. Approving is separate: see approved_by.
alter table refunds add column closed_by text;
alter table refunds add constraint refunds_closed_by_staff foreign key (closed_by, brand) references staff_accounts (username, brand);
alter table refunds add constraint a_rejection_has_a_name check (state <> 'rejected' or closed_by is not null);
grant update (closed_by) on refunds to app_staff;

-- 3. The worker cannot read messages, so the refund itself says which language the customer used.
alter table refunds add column language text not null default 'english'
  check (language in ('bangla', 'banglish', 'english'));

-- 4. "Your refund is confirmed" can be saved only once per order.
create unique index one_confirmation_per_order on outbox (brand, order_id) where kind = 'refund_confirmed';

-- 5. The client's file ends its lines with a hidden character. "COD" plus that character would look prepaid.
alter table orders add constraint orders_payment_check check (payment in ('bKash', 'card', 'COD'));
