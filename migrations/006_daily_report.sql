-- One report per brand and day: our refunds compared with what the provider says it paid.
-- Nobody may change or delete a report. The release before this one ignores the table, so a rollback still works.
create table refund_reports (
  day           date not null,             -- the day in Bangladesh on which it ran
  brand         text not null check (brand <> ''),
  created_at    timestamptz not null default now(),
  checked       int not null,
  confirmed_bdt bigint not null,           -- what we say was paid
  provider_bdt  bigint not null,           -- what the provider says was paid, for the same orders
  problems      jsonb not null,            -- a list, empty when everything matches
  primary key (day, brand)                 -- two copies of the app may both check, but only one report is kept
);
alter table refund_reports enable row level security;
alter table refund_reports force row level security;
revoke all on refund_reports from public;
grant select, insert on refund_reports to app_worker;
grant select on refund_reports to app_staff;
create policy worker_reads on refund_reports for select to app_worker using (true);
create policy worker_adds  on refund_reports for insert to app_worker with check (true);
create policy staff_brand  on refund_reports for select to app_staff using (brand = my_brand());
