-- Card Leo Rewards — File 2.
-- Run once, before 008_financial_procedures.sql.
-- Additive schema only: no existing member, reward or payment rows are changed.
-- Integer amounts are USD cents. No charges, payouts or entitlements are issued.
-- New financial processing remains disabled until explicitly configured.

begin;

do $$
begin
  if to_regclass('public.signups') is null then
    raise exception 'Required table public.signups is missing. Apply the existing member schema first.';
  end if;
end;
$$;

create table public.clr_us_states (
  code text primary key check (code ~ '^[A-Z]{2}$')
);

insert into public.clr_us_states (code)
select unnest(array[
  'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA',
  'HI','ID','IL','IN','IA','KS','KY','LA','ME','MD',
  'MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
  'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC',
  'SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'
]::text[]);

create table public.clr_program_configuration (
  id smallint primary key default 1 check (id = 1),
  rules_version text not null default '2026-11-22.1',
  financial_processing_enabled boolean not null default false,
  payouts_enabled boolean not null default false,
  pool_payout_interval_months integer not null default 3
    check (pool_payout_interval_months = 3),
  first_pool_period_start date,
  payout_timezone text,
  cross_state_pool_allocation jsonb,
  recruit_qualification_policy jsonb,
  missing_sponsor_allocation_policy jsonb,
  hold_start_policy jsonb,
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

insert into public.clr_program_configuration (id) values (1);

-- Exactly 100 addressable seats per state. Reservations cannot invent seat 101.
create table public.clr_founder_seats (
  state_code text not null references public.clr_us_states(code),
  seat_number smallint not null check (seat_number between 1 and 100),
  primary key (state_code, seat_number)
);

insert into public.clr_founder_seats (state_code, seat_number)
select s.code, n::smallint
from public.clr_us_states s
cross join generate_series(1, 100) n;

-- Provider IDs identify actual payments; event IDs alone do not deduplicate
-- invoice.paid versus invoice.payment_succeeded for the same invoice.
create table public.clr_payments (
  id uuid primary key default gen_random_uuid(),
  signup_id uuid not null references public.signups(id),
  payment_kind text not null
    check (payment_kind in ('enrollment','monthly','founder','arrears')),
  provider text not null default 'stripe' check (provider = 'stripe'),
  currency text not null default 'usd' check (currency = 'usd'),
  livemode boolean not null,
  expected_cents bigint not null check (expected_cents > 0),
  collected_cents bigint not null default 0 check (collected_cents >= 0),
  refunded_cents bigint not null default 0 check (refunded_cents >= 0),
  status text not null default 'pending' check (
    status in (
      'pending',
      'paid',
      'failed',
      'canceled',
      'partially_refunded',
      'refunded',
      'disputed'
    )
  ),
  stripe_invoice_id text unique,
  stripe_payment_intent_id text unique,
  stripe_checkout_session_id text unique,
  canonical_payment_key text not null unique,
  paid_at timestamptz,
  created_at timestamptz not null default now(),

  unique (id, signup_id),

  check (length(btrim(canonical_payment_key)) > 0),
  check (refunded_cents <= collected_cents),
  check (collected_cents <= expected_cents),

  check (
    (payment_kind = 'enrollment' and expected_cents = 2500) or
    (payment_kind = 'monthly' and expected_cents = 2000) or
    (payment_kind = 'founder' and expected_cents = 100000) or
    (payment_kind = 'arrears' and expected_cents % 2000 = 0)
  ),

  check (
    status not in (
      'paid',
      'partially_refunded',
      'refunded',
      'disputed'
    ) or (
      collected_cents = expected_cents and
      paid_at is not null
    )
  ),

  check (
    status <> 'paid' or refunded_cents = 0
  ),

  check (
    status <> 'partially_refunded' or (
      refunded_cents > 0 and
      refunded_cents < collected_cents
    )
  ),

  check (
    status <> 'refunded' or
    refunded_cents = collected_cents
  )
);

create index clr_payments_member_created_idx
  on public.clr_payments(signup_id, created_at desc);

create table public.clr_founder_reservations (
  id uuid primary key default gen_random_uuid(),
  signup_id uuid not null references public.signups(id),
  state_code text not null,
  seat_number smallint not null,

  status text not null default 'held' check (
    status in (
      'held',
      'checkout_created',
      'payment_pending',
      'paid',
      'expired',
      'failed'
    )
  ),

  idempotency_key text not null unique
    check (length(btrim(idempotency_key)) > 0),

  stripe_checkout_session_id text unique,
  expires_at timestamptz not null,
  paid_at timestamptz,
  created_at timestamptz not null default now(),

  foreign key (state_code, seat_number)
    references public.clr_founder_seats(state_code, seat_number),

  unique (id, signup_id, state_code, seat_number),

  check (expires_at > created_at),
  check (status <> 'paid' or paid_at is not null)
);

-- Paid seats remain occupied, including after entitlement suspension.
-- Expiry is a transactional decision in File 3; elapsed time alone must not
-- release a seat whose Checkout payment could already have succeeded.

create unique index clr_founder_occupied_seat_uidx
  on public.clr_founder_reservations(state_code, seat_number)
  where status in (
    'held',
    'checkout_created',
    'payment_pending',
    'paid'
  );

create unique index clr_founder_one_active_reservation_uidx
  on public.clr_founder_reservations(signup_id)
  where status in (
    'held',
    'checkout_created',
    'payment_pending',
    'paid'
  );

create table public.clr_founder_memberships (
  signup_id uuid primary key references public.signups(id),
  reservation_id uuid not null unique,
  state_code text not null,
  seat_number smallint not null,
  payment_id uuid not null unique,

  status text not null default 'active'
    check (status in ('active','suspended','revoked')),

  purchase_cents integer not null default 100000
    check (purchase_cents = 100000),

  activated_at timestamptz not null,
  created_at timestamptz not null default now(),

  unique (state_code, seat_number),

  foreign key (
    reservation_id,
    signup_id,
    state_code,
    seat_number
  )
    references public.clr_founder_reservations(
      id,
      signup_id,
      state_code,
      seat_number
    ),

  foreign key (payment_id, signup_id)
    references public.clr_payments(id, signup_id)
);

-- One immutable sponsor relationship per recruited member; File 3 adds
-- transition/cycle guards. Failed billing must not delete these relationships.

create table public.clr_referral_links (
  recruited_signup_id uuid primary key references public.signups(id),
  referrer_signup_id uuid not null references public.signups(id),
  created_at timestamptz not null default now(),

  unique (recruited_signup_id, referrer_signup_id),

  check (recruited_signup_id <> referrer_signup_id)
);

create index clr_referral_links_sponsor_idx
  on public.clr_referral_links(referrer_signup_id);

-- One $20 unit per member billing period. An arrears payment can settle
-- several distinct periods; File 3 must reconcile their sum to collection.

create table public.clr_monthly_allocations (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null,
  signup_id uuid not null references public.signups(id),
  billing_period_start date not null,

  attribution_state_code text references public.clr_us_states(code),

  direct_signup_id uuid references public.signups(id),
  second_level_signup_id uuid references public.signups(id),

  amount_cents integer not null default 2000
    check (amount_cents = 2000),

  direct_cents integer not null default 0
    check (direct_cents in (0,700)),

  second_level_cents integer not null default 0
    check (second_level_cents in (0,100)),

  pool_cents integer not null default 200
    check (pool_cents = 200),

  cardleo_cents integer not null default 1000
    check (cardleo_cents = 1000),

  unallocated_referral_cents integer not null default 800
    check (unallocated_referral_cents between 0 and 800),

  allocated_at timestamptz not null default now(),

  unique (signup_id, billing_period_start),

  foreign key (payment_id, signup_id)
    references public.clr_payments(id, signup_id),

  check (
    direct_cents +
    second_level_cents +
    pool_cents +
    cardleo_cents +
    unallocated_referral_cents = amount_cents
  ),

  check (
    (direct_signup_id is null and direct_cents = 0) or
    (direct_signup_id is not null and direct_cents = 700)
  ),

  check (
    (second_level_signup_id is null and second_level_cents = 0) or
    (second_level_signup_id is not null and second_level_cents = 100)
  ),

  check (
    direct_signup_id is null or
    direct_signup_id <> signup_id
  ),

  check (
    second_level_signup_id is null or
    second_level_signup_id <> signup_id
  ),

  check (
    direct_signup_id is null or
    second_level_signup_id is null or
    direct_signup_id <> second_level_signup_id
  )
);

create index clr_monthly_allocations_payment_idx
  on public.clr_monthly_allocations(payment_id);

create table public.clr_pool_periods (
  id uuid primary key default gen_random_uuid(),

  pool_number smallint not null default 1
    check (pool_number = 1),

  period_start date not null,
  period_end date not null,

  status text not null default 'draft'
    check (
      status in (
        'draft',
        'open',
        'closing',
        'approved',
        'processing',
        'paid',
        'failed'
      )
    ),

  closed_at timestamptz,
  created_at timestamptz not null default now(),

  check (
    period_end = (period_start + interval '3 months')::date
  ),

  exclude using gist (
    daterange(period_start, period_end, '[)') with &&
  )
);

-- State attribution is not a second pool. No rows are funded until the
-- cross-state allocation policy and the first period are explicitly approved.
-- Any indivisible cents remain accounted for rather than being overpaid.

create table public.clr_pool_state_distributions (
  period_id uuid not null references public.clr_pool_periods(id),
  state_code text not null references public.clr_us_states(code),

  eligible_founders integer not null
    check (eligible_founders between 1 and 100),

  allocated_cents bigint not null
    check (allocated_cents >= 0),

  share_cents bigint not null
    check (share_cents >= 0),

  retained_cents integer not null
    check (retained_cents >= 0),

  created_at timestamptz not null default now(),

  primary key (period_id, state_code),

  check (
    allocated_cents =
      share_cents * eligible_founders + retained_cents
  ),

  check (
    retained_cents < eligible_founders
  )
);

create table public.clr_recruit_qualifications (
  recruited_signup_id uuid primary key,
  referrer_signup_id uuid not null,

  status text not null default 'pending'
    check (status in ('pending','qualified','revoked')),

  basis_payment_id uuid,
  qualified_at timestamptz,
  policy_version text,
  created_at timestamptz not null default now(),

  foreign key (
    recruited_signup_id,
    referrer_signup_id
  )
    references public.clr_referral_links(
      recruited_signup_id,
      referrer_signup_id
    ),

  foreign key (basis_payment_id, recruited_signup_id)
    references public.clr_payments(id, signup_id),

  check (
    status <> 'qualified' or (
      qualified_at is not null and
      policy_version is not null
    )
  )
);

create index clr_recruit_qualifications_sponsor_idx
  on public.clr_recruit_qualifications(referrer_signup_id, status);

-- Bonus milestones are represented by unique bonus awards:
-- 1 = $100 at 10 recruits.
-- 2 = another $100 at 20 recruits.
-- 3 = another $100 at 30 recruits.
-- Renewals cannot become new recruits.

create table public.clr_reward_awards (
  id uuid primary key default gen_random_uuid(),
  recipient_signup_id uuid not null references public.signups(id),

  award_kind text not null
    check (
      award_kind in (
        'direct',
        'second_level',
        'bonus',
        'founder_pool'
      )
    ),

  amount_cents bigint not null check (amount_cents > 0),

  currency text not null default 'usd'
    check (currency = 'usd'),

  status text not null default 'held'
    check (
      status in (
        'held',
        'available',
        'reserved',
        'processing',
        'paid',
        'reversed'
      )
    ),

  allocation_id uuid references public.clr_monthly_allocations(id),
  milestone_number integer check (milestone_number > 0),
  pool_period_id uuid,
  pool_state_code text,

  award_key text not null unique
    check (length(btrim(award_key)) > 0),

  hold_started_at timestamptz,
  hold_release_at timestamptz,
  earned_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  unique (id, recipient_signup_id),

  foreign key (pool_period_id, pool_state_code)
    references public.clr_pool_state_distributions(
      period_id,
      state_code
    ),

  check (
    (
      award_kind = 'direct' and
      amount_cents = 700 and
      allocation_id is not null and
      milestone_number is null and
      pool_period_id is null and
      pool_state_code is null
    ) or (
      award_kind = 'second_level' and
      amount_cents = 100 and
      allocation_id is not null and
      milestone_number is null and
      pool_period_id is null and
      pool_state_code is null
    ) or (
      award_kind = 'bonus' and
      amount_cents = 10000 and
      milestone_number is not null and
      allocation_id is null and
      pool_period_id is null and
      pool_state_code is null
    ) or (
      award_kind = 'founder_pool' and
      pool_period_id is not null and
      pool_state_code is not null and
      allocation_id is null and
      milestone_number is null
    )
  ),

  check (
    (
      hold_started_at is null and
      hold_release_at is null
    ) or (
      hold_started_at is not null and
      hold_release_at is not null and
      hold_release_at >= hold_started_at + interval '720 hours'
    )
  ),

  check (
    status not in (
      'available',
      'reserved',
      'processing',
      'paid'
    ) or hold_release_at is not null
  )
);

create unique index clr_referral_award_once_uidx
  on public.clr_reward_awards(allocation_id, award_kind)
  where award_kind in ('direct','second_level');

create unique index clr_bonus_milestone_once_uidx
  on public.clr_reward_awards(
    recipient_signup_id,
    milestone_number
  )
  where award_kind = 'bonus';

create unique index clr_pool_member_period_once_uidx
  on public.clr_reward_awards(
    recipient_signup_id,
    pool_period_id
  )
  where award_kind = 'founder_pool';

create index clr_reward_awards_member_status_idx
  on public.clr_reward_awards(recipient_signup_id, status);

-- Correct financial history with explicit adjustments, not deleted payments.

create table public.clr_financial_adjustments (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid references public.clr_payments(id),
  award_id uuid references public.clr_reward_awards(id),

  adjustment_kind text not null
    check (
      adjustment_kind in (
        'refund',
        'dispute',
        'dispute_release',
        'correction'
      )
    ),

  direction text not null
    check (direction in ('debit','credit')),

  amount_cents bigint not null check (amount_cents > 0),

  currency text not null default 'usd'
    check (currency = 'usd'),

  idempotency_key text not null unique
    check (length(btrim(idempotency_key)) > 0),

  provider_reference text,
  reason text not null,
  created_at timestamptz not null default now(),

  check (
    payment_id is not null or
    award_id is not null
  )
);

create table public.clr_payout_batches (
  id uuid primary key default gen_random_uuid(),

  batch_kind text not null
    check (batch_kind in ('rewards','pool')),

  pool_period_id uuid references public.clr_pool_periods(id),

  status text not null default 'draft'
    check (
      status in (
        'draft',
        'approved',
        'processing',
        'completed',
        'failed'
      )
    ),

  planned_cents bigint not null default 0
    check (planned_cents >= 0),

  idempotency_key text not null unique
    check (length(btrim(idempotency_key)) > 0),

  approved_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),

  check (
    (batch_kind = 'pool' and pool_period_id is not null) or
    (batch_kind = 'rewards' and pool_period_id is null)
  ),

  check (
    status not in ('approved','processing','completed') or
    approved_at is not null
  ),

  check (
    status <> 'completed' or
    completed_at is not null
  )
);

create unique index clr_pool_payout_batch_once_uidx
  on public.clr_payout_batches(pool_period_id)
  where batch_kind = 'pool';

create table public.clr_payout_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.clr_payout_batches(id),
  award_id uuid not null unique,
  recipient_signup_id uuid not null references public.signups(id),

  amount_cents bigint not null check (amount_cents > 0),

  qualifying_personal_recruits integer not null
    check (qualifying_personal_recruits >= 4),

  hold_release_at timestamptz not null,

  status text not null default 'queued'
    check (
      status in (
        'queued',
        'processing',
        'settled',
        'failed',
        'unknown'
      )
    ),

  provider text,
  provider_reference text,

  idempotency_key text not null unique
    check (length(btrim(idempotency_key)) > 0),

  attempt_count integer not null default 0
    check (attempt_count >= 0),

  last_error_code text,
  settled_at timestamptz,
  created_at timestamptz not null default now(),

  foreign key (award_id, recipient_signup_id)
    references public.clr_reward_awards(id, recipient_signup_id),

  unique (provider, provider_reference),

  check (
    status <> 'settled' or (
      provider is not null and
      provider_reference is not null and
      settled_at is not null
    )
  )
);

create index clr_payout_items_batch_status_idx
  on public.clr_payout_items(batch_id, status);

-- Store redacted test evidence only. Sandbox execution and isolation guards
-- are implemented later; a row marked passed is not proof of real settlement.

create table public.clr_financial_test_runs (
  id uuid primary key default gen_random_uuid(),
  requested_by_auth_user_id uuid not null,
  sandbox_project_reference text not null,

  stripe_mode text not null default 'test'
    check (stripe_mode = 'test'),

  status text not null default 'queued'
    check (
      status in (
        'queued',
        'running',
        'passed',
        'failed',
        'canceled'
      )
    ),

  source_version text,
  results jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),

  check (
    length(btrim(sandbox_project_reference)) > 0
  ),

  check (
    jsonb_typeof(results) = 'object'
  ),

  check (
    status not in ('passed','failed','canceled') or
    finished_at is not null
  )
);

-- No browser table access. Admin/member APIs must authenticate server-side.
-- File 3 adds restricted RPCs and immutable-state/transition protections.

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'clr_us_states',
    'clr_program_configuration',
    'clr_founder_seats',
    'clr_payments',
    'clr_founder_reservations',
    'clr_founder_memberships',
    'clr_referral_links',
    'clr_monthly_allocations',
    'clr_pool_periods',
    'clr_pool_state_distributions',
    'clr_recruit_qualifications',
    'clr_reward_awards',
    'clr_financial_adjustments',
    'clr_payout_batches',
    'clr_payout_items',
    'clr_financial_test_runs'
  ] loop
    execute format(
      'alter table public.%I enable row level security',
      table_name
    );

    execute format(
      'revoke all on table public.%I from public, anon, authenticated, service_role',
      table_name
    );

    execute format(
      'grant select, insert, update on table public.%I to service_role',
      table_name
    );
  end loop;
end;
$$;

-- Server APIs may read the fixed state/seat inventory but cannot expand it.

revoke insert, update on table
  public.clr_us_states,
  public.clr_founder_seats
  from service_role;

commit;