-- Every table carries the brand. Rows about a customer also carry the phone.
-- brand and phone may never be empty: an unset session setting can read as '' and must match nothing.

create table orders (
  brand       text not null check (brand <> ''),
  order_id    text not null check (order_id <> ''),
  phone       text not null check (phone ~ '^\+8801[0-9]{9}$'),
  item        text not null,
  qty         int  not null,
  total_bdt   int  not null,            -- can be negative in the client's file; see problems
  order_date  date,                     -- empty when the file's date is impossible
  status      text check (status in ('placed', 'shipped', 'delivered', 'cancelled')), -- empty when unknown
  payment     text not null,
  address     text,                     -- the file has none; set by an address change
  problems    text[] not null default '{}', -- any entry here blocks changes until a person looks
  raw         jsonb not null,           -- the row as the client sent it
  updated_at  timestamptz not null default now(),
  primary key (brand, order_id),
  unique (brand, order_id, phone, total_bdt) -- lets a refund prove its phone and amount
);
create index orders_by_customer on orders (brand, phone);

create table messages (
  brand          text not null check (brand <> ''),
  event_id       text not null check (event_id <> ''),
  phone          text not null check (phone <> ''),
  seq            bigint not null,       -- sorts only; two messages can share it
  sent_at        timestamptz not null,
  received_at    timestamptz not null default now(),
  text           text not null,
  content_hash   text not null,         -- phone, seq and text: tells a repeat from a clash
  state          text not null default 'received' check (state in ('received', 'done')),
  attempts       int not null default 0,
  next_at        timestamptz not null,  -- before this time, only the current holder may work on it
  lease_token    bigint not null default 0,
  form           jsonb,                 -- what the model read
  reply          text,
  actions        jsonb,
  policy_version int,
  model          text,
  prompt_version text,
  latency_ms     int,
  cost_usd       numeric(12, 8),
  decided_at     timestamptz,
  primary key (brand, event_id),
  -- A holding text is never stored as the answer.
  check ((state = 'done') = (reply is not null))
);
create index messages_in_order on messages (brand, phone, seq);
create index messages_unfinished on messages (next_at) where state <> 'done';

create table open_questions (           -- at most one per customer
  brand       text not null check (brand <> ''),
  phone       text not null check (phone <> ''),
  kind        text not null,
  order_id    text,
  details     jsonb not null default '{}',
  event_id    text not null,
  asked_count int not null default 1,
  expires_at  timestamptz not null,
  primary key (brand, phone)
);

create table tasks (                    -- work for a person
  id         uuid primary key default gen_random_uuid(),
  brand      text not null check (brand <> ''),
  phone      text not null check (phone <> ''),
  kind       text not null,
  order_id   text,
  event_id   text,
  note       text not null default '',
  state      text not null default 'open' check (state in ('open', 'done')),
  created_at timestamptz not null default now(),
  done_by    text,
  done_at    timestamptz
);
create unique index one_open_handover on tasks (brand, phone) where kind = 'handover' and state = 'open';
create index tasks_open on tasks (brand, created_at) where state = 'open';

create table markers (                  -- BDT 1 test refunds that show the provider still has its memory
  id         bigint generated always as identity primary key,
  order_id   text not null unique,
  ready      boolean not null default false,
  created_at timestamptz not null default now()
);

create table refunds (
  brand           text not null check (brand <> ''),
  order_id        text not null,
  phone           text not null,
  amount_bdt      int  not null check (amount_bdt > 0),
  state           text not null check (state in
    ('awaiting_approval', 'ready', 'sending', 'unknown', 'confirmed', 'rejected', 'needs_review')),
  reason          text not null,
  source_event_id text,
  policy_version  int,
  attempts        int not null default 0,
  uncertain       boolean not null default false, -- true once any attempt had no clear answer
  marker_id       bigint references markers (id),
  lease_token     bigint not null default 0,      -- goes up on every claim and pause; an old holder cannot write
  next_at         timestamptz not null default now(), -- lease, wait and retry timer in one, never empty
  provider_ref    text,
  approved_by     text,
  approved_at     timestamptz,
  reject_reason   text,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (brand, order_id),                  -- one refund per brand and order, forever
  -- The amount and the phone must be the order's own.
  foreign key (brand, order_id, phone, amount_bdt) references orders (brand, order_id, phone, total_bdt),
  -- Above BDT 2,000 nothing is sent without a person's name.
  constraint big_refunds_need_a_person check (
    amount_bdt <= 2000 or approved_by is not null or state in ('awaiting_approval', 'rejected', 'needs_review'))
);
create index refunds_due on refunds (next_at) where state in ('ready', 'sending', 'unknown');

create table outbox (                   -- later news for the customer
  id         uuid primary key default gen_random_uuid(),
  brand      text not null check (brand <> ''),
  phone      text not null check (phone <> ''),
  order_id   text,
  kind       text not null,
  body       text not null,
  created_at timestamptz not null default now()
);

create table policies (
  brand      text not null check (brand <> ''),
  version    int  not null check (version > 0),
  starts_at  timestamptz not null,
  settings   jsonb not null,            -- a missing setting means a person decides
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (brand, version)
);

create table audit (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  brand          text not null check (brand <> ''),
  phone          text,
  event_id       text,
  order_id       text,
  actor_type     text not null check (actor_type in ('model', 'code', 'staff', 'worker')),
  actor          text not null,
  action         text not null,
  inputs         jsonb not null default '{}',
  policy_version int,
  model          text,
  prompt_version text
);
create index audit_by_event on audit (brand, event_id);
create index audit_by_order on audit (brand, order_id);

create table staff_accounts (
  username        text primary key,
  brand           text not null check (brand <> ''),
  password_hash   text not null,
  failed_attempts int not null default 0,
  locked_until    timestamptz
);

create table staff_sessions (
  token_hash text primary key,          -- the cookie itself is never stored
  username   text not null references staff_accounts (username),
  csrf_token text not null,
  expires_at timestamptz not null
);
