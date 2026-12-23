-- Two layers. Grants: which tables and columns a role may touch. Policies: which rows.
-- current_setting(..., true) is NULL or '' when nobody set it. Both match no row, so a forgotten setting shows nothing.

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on %I from public', t);
  end loop;
end $$;

revoke all on schema public from public;
grant usage on schema public to app_customer, app_staff, app_worker, app_pickup, app_login;

create function my_brand() returns text language sql stable as $$ select current_setting('app.brand', true) $$;
create function my_phone() returns text language sql stable as $$ select current_setting('app.phone', true) $$;

-- ---------- customer: one brand and one phone ----------
grant select, update (status, address, updated_at) on orders to app_customer;
create policy customer_reads  on orders for select to app_customer using (brand = my_brand() and phone = my_phone());
create policy customer_changes on orders for update to app_customer
  using (brand = my_brand() and phone = my_phone())
  with check (brand = my_brand() and phone = my_phone());

grant select, insert on messages to app_customer;
grant update (state, attempts, next_at, lease_token, form, reply, actions, policy_version, model, prompt_version,
              latency_ms, cost_usd, decided_at) on messages to app_customer;
create policy customer_own on messages to app_customer
  using (brand = my_brand() and phone = my_phone()) with check (brand = my_brand() and phone = my_phone());

grant select, insert, update, delete on open_questions to app_customer;
create policy customer_own on open_questions to app_customer
  using (brand = my_brand() and phone = my_phone()) with check (brand = my_brand() and phone = my_phone());

grant insert on tasks, outbox, audit to app_customer;
create policy customer_adds on tasks  for insert to app_customer with check (brand = my_brand() and phone = my_phone() and state = 'open');
create policy customer_adds on outbox for insert to app_customer with check (brand = my_brand() and phone = my_phone());
create policy customer_adds on audit  for insert to app_customer with check (brand = my_brand() and phone = my_phone());

grant select, insert on refunds to app_customer;
grant update (state, note, lease_token, next_at, updated_at) on refunds to app_customer;
create policy customer_reads on refunds for select to app_customer using (brand = my_brand() and phone = my_phone());
-- A message can open a refund, but never one that is already approved, sent or confirmed.
create policy customer_opens on refunds for insert to app_customer with check (
  brand = my_brand() and phone = my_phone() and approved_by is null
  and (state = 'awaiting_approval' or (state = 'ready' and amount_bdt <= 2000)));
-- A change of mind can only stop a refund that was not sent yet.
create policy customer_pauses on refunds for update to app_customer
  using (brand = my_brand() and phone = my_phone() and state in ('awaiting_approval', 'ready') and not uncertain)
  with check (brand = my_brand() and phone = my_phone() and state = 'needs_review');

grant select on policies to app_customer;
create policy customer_reads on policies for select to app_customer using (brand = my_brand());

-- ---------- staff: one brand ----------
grant select, insert on orders to app_staff;                         -- insert: "new test customer"
grant update (status, address, problems, updated_at) on orders to app_staff;
grant select on messages to app_staff;
grant select, insert on tasks, outbox, audit, policies, refunds to app_staff;
grant update (state, done_by, done_at) on tasks to app_staff;
grant update (state, approved_by, approved_at, reject_reason, note, lease_token, next_at, updated_at) on refunds to app_staff;
do $$
declare t text;
begin
  foreach t in array array['orders', 'messages', 'tasks', 'outbox', 'audit', 'policies', 'refunds'] loop
    execute format('create policy staff_brand on %I to app_staff using (brand = my_brand()) with check (brand = my_brand())', t);
  end loop;
end $$;

-- ---------- refund worker: every brand, refund tables only ----------
grant select on refunds to app_worker;                               -- it cannot change an amount or an approval
grant update (state, attempts, uncertain, marker_id, lease_token, next_at, provider_ref, note, updated_at) on refunds to app_worker;
create policy worker_reads   on refunds for select to app_worker using (true);
create policy worker_changes on refunds for update to app_worker using (true) with check (true);
grant select, insert, update (ready) on markers to app_worker;
create policy worker_all on markers to app_worker using (true) with check (true);
grant insert on outbox, audit to app_worker;
create policy worker_adds on outbox for insert to app_worker with check (true);
create policy worker_adds on audit  for insert to app_worker with check (true);

-- ---------- pickup: finds unfinished messages, never sees their text ----------
grant select (brand, event_id, phone, state, attempts, next_at, lease_token) on messages to app_pickup;
grant update (attempts, next_at, lease_token) on messages to app_pickup;
create policy pickup_unfinished on messages to app_pickup using (state <> 'done') with check (state <> 'done');

-- ---------- login: accounts and sessions only ----------
grant select, update (failed_attempts, locked_until) on staff_accounts to app_login;
create policy login_all on staff_accounts to app_login using (true) with check (true);
grant select, insert, delete on staff_sessions to app_login;
create policy login_all on staff_sessions to app_login using (true) with check (true);
grant select on schema_migrations to app_login;                      -- lets the app wait for its schema at start
create policy login_reads on schema_migrations for select to app_login using (true);
