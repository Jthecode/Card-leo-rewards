-- Card Leo Rewards — File 3. Requires completed migration 007.
-- Service-role RPCs only. No Stripe/Lithic HTTP calls or live charges occur here.
-- Provider verification and authenticated member resolution belong in server APIs.
-- This migration does NOT enable financial processing or payouts.

begin;

alter table public.clr_program_configuration
  add column expected_stripe_livemode boolean;

alter table public.clr_financial_adjustments
  add column provider_cumulative_refund_cents bigint
    check (provider_cumulative_refund_cents >= 0);

create table public.clr_payout_attempts (
  item_id uuid not null references public.clr_payout_items(id),
  attempt_number integer not null check (attempt_number > 0),
  idempotency_key text not null unique,

  status text not null default 'processing'
    check (
      status in (
        'processing',
        'submitted',
        'unknown',
        'failed',
        'settled'
      )
    ),

  provider text,
  provider_reference text,
  error_code text,
  created_at timestamptz not null default now(),
  settled_at timestamptz,

  primary key (item_id, attempt_number),
  unique (provider, provider_reference)
);

alter table public.clr_payout_attempts
  enable row level security;

revoke all on table public.clr_payout_attempts
  from public, anon, authenticated, service_role;

grant select on table public.clr_payout_attempts
  to service_role;

create unique index clr_enrollment_once_uidx
  on public.clr_payments(signup_id)
  where payment_kind = 'enrollment'
    and status in (
      'paid',
      'partially_refunded',
      'refunded',
      'disputed'
    );

-- All financial RPCs use the same transaction-level lock.
-- The lock is released automatically when the transaction ends.

create function public.clr_private_lock()
returns void
language sql
set search_path = pg_catalog, public
as $$
  select pg_advisory_xact_lock(731902, 1);
$$;

create function public.clr_private_enabled(
  p_payout boolean default false
)
returns void
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  perform public.clr_private_lock();

  if not exists (
    select 1
    from public.clr_program_configuration
    where id = 1
      and financial_processing_enabled
      and (not p_payout or payouts_enabled)
  ) then
    raise exception 'CLR_PROCESSING_DISABLED';
  end if;
end;
$$;

create function public.clr_private_check_mode(
  p_livemode boolean
)
returns void
language plpgsql
stable
set search_path = pg_catalog, public
as $$
declare
  v_expected boolean;
begin
  select expected_stripe_livemode
  into v_expected
  from public.clr_program_configuration
  where id = 1;

  if v_expected is null
    or p_livemode is distinct from v_expected
  then
    raise exception 'CLR_STRIPE_MODE_NOT_CONFIGURED_OR_MISMATCHED';
  end if;
end;
$$;

-- Paid lifetime founders do not need a monthly subscription.
-- Regular membership status continues to come from the existing
-- server-managed signup fields until the member APIs are updated.

create function public.clr_private_entitled(
  p_signup_id uuid
)
returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.clr_founder_memberships f
    join public.clr_payments p
      on p.id = f.payment_id
    join public.clr_founder_reservations r
      on r.id = f.reservation_id
    where f.signup_id = p_signup_id
      and f.status = 'active'
      and p.payment_kind = 'founder'
      and p.status = 'paid'
      and p.refunded_cents = 0
      and p.collected_cents = 100000
      and r.status = 'paid'
  ) or (
    not exists (
      select 1
      from public.clr_founder_memberships
      where signup_id = p_signup_id
    )
    and exists (
      select 1
      from public.signups s
      where s.id = p_signup_id

        and lower(
          coalesce(to_jsonb(s)->>'payment_status', '')
        ) in ('paid', 'active', 'current')

        and lower(
          coalesce(
            nullif(to_jsonb(s)->>'membership_status', ''),
            to_jsonb(s)->>'status',
            ''
          )
        ) in ('active', 'approved', 'paid', 'current')

        and lower(
          coalesce(to_jsonb(s)->>'status', '')
        ) not in (
          'suspended',
          'blocked',
          'canceled',
          'cancelled',
          'inactive',
          'expired'
        )
    )
  );
$$;

-- Recruit qualification is not silently assumed.
-- The supported policy must be explicitly configured before counts qualify:
-- {"basis":"first_paid_monthly","include_founders":false}
-- Founder inclusion can be true only if that policy is approved.

create function public.clr_private_recruit_count(
  p_sponsor uuid
)
returns integer
language sql
stable
set search_path = pg_catalog, public
as $$
  select count(*)::integer
  from public.clr_recruit_qualifications q
  join public.clr_payments p
    on p.id = q.basis_payment_id
  cross join public.clr_program_configuration c
  where c.id = 1
    and q.referrer_signup_id = p_sponsor
    and q.status = 'qualified'
    and q.policy_version = c.rules_version
    and p.status = 'paid'
    and p.refunded_cents = 0
    and c.recruit_qualification_policy->>'basis'
      = 'first_paid_monthly'
    and (
      p.payment_kind in ('monthly', 'arrears')
      or (
        p.payment_kind = 'founder'
        and c.recruit_qualification_policy->'include_founders'
          = 'true'::jsonb
        and exists (
          select 1
          from public.clr_founder_memberships f
          where f.signup_id = q.recruited_signup_id
            and f.status = 'active'
        )
      )
    );
$$;

-- No hold policy means the award remains held without a release date.
-- Supported explicit policy: {"basis":"earned_at"}.

create function public.clr_private_hold_release(
  p_earned_at timestamptz
)
returns timestamptz
language plpgsql
stable
set search_path = pg_catalog, public
as $$
declare
  v_policy jsonb;
begin
  select hold_start_policy
  into v_policy
  from public.clr_program_configuration
  where id = 1;

  if v_policy is null then
    return null;
  end if;

  if v_policy->>'basis' is distinct from 'earned_at' then
    raise exception 'CLR_UNSUPPORTED_HOLD_POLICY';
  end if;

  return p_earned_at + interval '720 hours';
end;
$$;

create function public.clr_private_refresh_recruit(
  p_recruit uuid
)
returns void
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_sponsor uuid;
  v_payment uuid;
  v_config public.clr_program_configuration%rowtype;
begin
  select referrer_signup_id
  into v_sponsor
  from public.clr_referral_links
  where recruited_signup_id = p_recruit;

  if v_sponsor is null then
    return;
  end if;

  select *
  into v_config
  from public.clr_program_configuration
  where id = 1;

  if v_config.recruit_qualification_policy is not null
    and v_config.recruit_qualification_policy->>'basis'
      is distinct from 'first_paid_monthly'
  then
    raise exception 'CLR_UNSUPPORTED_RECRUIT_POLICY';
  end if;

  if v_config.recruit_qualification_policy is not null then
    select p.id
    into v_payment
    from public.clr_payments p
    where p.signup_id = p_recruit
      and p.status = 'paid'
      and p.refunded_cents = 0
      and (
        p.payment_kind in ('monthly', 'arrears')
        or (
          p.payment_kind = 'founder'
          and v_config.recruit_qualification_policy->'include_founders'
            = 'true'::jsonb
          and exists (
            select 1
            from public.clr_founder_memberships f
            where f.signup_id = p_recruit
              and f.status = 'active'
          )
        )
      )
    order by p.paid_at, p.id
    limit 1;
  end if;

  insert into public.clr_recruit_qualifications (
    recruited_signup_id,
    referrer_signup_id,
    status,
    basis_payment_id,
    qualified_at,
    policy_version
  )
  values (
    p_recruit,
    v_sponsor,
    case
      when v_payment is null then 'pending'
      else 'qualified'
    end,
    v_payment,
    case
      when v_payment is not null then now()
    end,
    v_config.rules_version
  )
  on conflict (recruited_signup_id)
  do update set
    status = excluded.status,
    basis_payment_id = excluded.basis_payment_id,
    qualified_at = excluded.qualified_at,
    policy_version = excluded.policy_version;
end;
$$;

-- Each milestone produces a separate $100 award.
-- 10 recruits: milestone 1.
-- 20 recruits: milestone 2.
-- 30 recruits: milestone 3.
-- Existing milestones are never awarded twice.

create function public.clr_award_recruitment_bonuses(
  p_sponsor uuid,
  p_refresh boolean default false
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_count integer;
  v_inserted integer;
  v_earned timestamptz := now();
  v_release timestamptz;
begin
  perform public.clr_private_enabled();

  if p_refresh is true then
    perform public.clr_private_refresh_recruit(
      recruited_signup_id
    )
    from public.clr_referral_links
    where referrer_signup_id = p_sponsor;
  end if;

  v_count := public.clr_private_recruit_count(p_sponsor);
  v_release := public.clr_private_hold_release(v_earned);

  insert into public.clr_reward_awards (
    recipient_signup_id,
    award_kind,
    amount_cents,
    milestone_number,
    award_key,
    earned_at,
    hold_started_at,
    hold_release_at
  )
  select
    p_sponsor,
    'bonus',
    10000,
    n,
    'bonus:' || p_sponsor::text || ':' || n::text,
    v_earned,
    case
      when v_release is not null then v_earned
    end,
    v_release
  from generate_series(1, v_count / 10) n
  on conflict (
    recipient_signup_id,
    milestone_number
  )
  where award_kind = 'bonus'
  do nothing;

  get diagnostics v_inserted = row_count;

  return v_inserted;
end;
$$;

-- Sponsor relationships are established before payment and remain intact
-- when a member misses payments. Referral cycles are rejected.

create function public.clr_link_referral(
  p_recruit uuid,
  p_sponsor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing uuid;
  v_cycle boolean;
begin
  perform public.clr_private_lock();

  if p_recruit is null
    or p_sponsor is null
    or p_recruit = p_sponsor
  then
    raise exception 'CLR_INVALID_REFERRAL';
  end if;

  select referrer_signup_id
  into v_existing
  from public.clr_referral_links
  where recruited_signup_id = p_recruit;

  if v_existing is not null then
    if v_existing <> p_sponsor then
      raise exception 'CLR_SPONSOR_IS_PERMANENT';
    end if;

    return jsonb_build_object(
      'linked', true,
      'duplicate', true
    );
  end if;

  with recursive ancestors(id) as (
    select p_sponsor

    union

    select l.referrer_signup_id
    from public.clr_referral_links l
    join ancestors a
      on l.recruited_signup_id = a.id
  )
  select exists (
    select 1
    from ancestors
    where id = p_recruit
  )
  into v_cycle;

  if v_cycle then
    raise exception 'CLR_REFERRAL_CYCLE';
  end if;

  if exists (
    select 1
    from public.clr_payments
    where signup_id = p_recruit
  ) then
    raise exception 'CLR_CANNOT_ATTACH_SPONSOR_AFTER_PAYMENT';
  end if;

  insert into public.clr_referral_links (
    recruited_signup_id,
    referrer_signup_id
  )
  values (
    p_recruit,
    p_sponsor
  );

  return jsonb_build_object(
    'linked', true,
    'duplicate', false
  );
end;
$$;

create function public.clr_reserve_founder(
  p_signup_id uuid,
  p_state_code text,
  p_idempotency_key text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.clr_founder_reservations%rowtype;
  v_state text := upper(btrim(p_state_code));
  v_seat smallint;
begin
  perform public.clr_private_enabled();

  if p_signup_id is null
    or nullif(btrim(p_idempotency_key), '') is null
    or p_expires_at is null
    or p_expires_at <= now()
    or p_expires_at > now() + interval '24 hours'
  then
    raise exception 'CLR_INVALID_RESERVATION';
  end if;

  if not exists (
    select 1
    from public.clr_us_states
    where code = v_state
  ) then
    raise exception 'CLR_INVALID_STATE';
  end if;

  select *
  into v_row
  from public.clr_founder_reservations
  where idempotency_key = p_idempotency_key;

  if found then
    if v_row.signup_id <> p_signup_id
      or v_row.state_code <> v_state
    then
      raise exception 'CLR_IDEMPOTENCY_CONFLICT';
    end if;

    return to_jsonb(v_row);
  end if;

  select *
  into v_row
  from public.clr_founder_reservations
  where signup_id = p_signup_id
    and status in (
      'held',
      'checkout_created',
      'payment_pending',
      'paid'
    );

  if found then
    if v_row.state_code <> v_state then
      raise exception 'CLR_FOUNDER_STATE_IS_PERMANENT';
    end if;

    return to_jsonb(v_row);
  end if;

  select s.seat_number
  into v_seat
  from public.clr_founder_seats s
  where s.state_code = v_state
    and not exists (
      select 1
      from public.clr_founder_reservations r
      where r.state_code = s.state_code
        and r.seat_number = s.seat_number
        and r.status in (
          'held',
          'checkout_created',
          'payment_pending',
          'paid'
        )
    )
  order by s.seat_number
  limit 1;

  if v_seat is null then
    raise exception 'CLR_STATE_FOUNDER_CAP_REACHED';
  end if;

  insert into public.clr_founder_reservations (
    signup_id,
    state_code,
    seat_number,
    idempotency_key,
    expires_at
  )
  values (
    p_signup_id,
    v_state,
    v_seat,
    p_idempotency_key,
    p_expires_at
  )
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

create function public.clr_attach_founder_checkout(
  p_reservation_id uuid,
  p_checkout_session_id text,
  p_provider_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  r public.clr_founder_reservations%rowtype;
begin
  perform public.clr_private_enabled();

  select *
  into strict r
  from public.clr_founder_reservations
  where id = p_reservation_id;

  if r.stripe_checkout_session_id = p_checkout_session_id then
    return to_jsonb(r);
  end if;

  if r.status <> 'held'
    or r.stripe_checkout_session_id is not null
    or r.expires_at <= now()
    or nullif(btrim(p_checkout_session_id), '') is null
    or p_provider_expires_at is null
    or p_provider_expires_at <= now()
    or p_provider_expires_at > now() + interval '24 hours'
  then
    raise exception 'CLR_CHECKOUT_CANNOT_BE_ATTACHED';
  end if;

  update public.clr_founder_reservations
  set
    status = 'checkout_created',
    stripe_checkout_session_id = p_checkout_session_id,
    expires_at = p_provider_expires_at
  where id = r.id
  returning * into r;

  return to_jsonb(r);
end;
$$;

-- The backend must retrieve the Checkout session from Stripe before calling.
-- A clock timeout alone is never sufficient to release an occupied seat.

create function public.clr_expire_founder_reservation(
  p_reservation_id uuid,
  p_checkout_session_id text,
  p_verified_provider_status text,
  p_verified_payment_status text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  r public.clr_founder_reservations%rowtype;
begin
  perform public.clr_private_lock();

  select *
  into strict r
  from public.clr_founder_reservations
  where id = p_reservation_id;

  if r.status = 'expired' then
    return true;
  end if;

  if r.status not in ('checkout_created', 'payment_pending')
    or r.expires_at > now()
    or r.stripe_checkout_session_id is null
    or r.stripe_checkout_session_id
      is distinct from p_checkout_session_id
    or p_verified_provider_status is distinct from 'expired'
    or p_verified_payment_status is distinct from 'unpaid'
  then
    raise exception 'CLR_VERIFY_UNPAID_CHECKOUT_BEFORE_RELEASING_SEAT';
  end if;

  update public.clr_founder_reservations
  set status = 'expired'
  where id = r.id;

  return true;
end;
$$;

-- Only call after server-side verification of the actual $1,000 payment.
-- A checkout redirect or browser-supplied paid flag is not verification.

create function public.clr_confirm_founder_payment(
  p_reservation_id uuid,
  p_checkout_session_id text,
  p_payment_intent_id text,
  p_collected_cents bigint,
  p_currency text,
  p_livemode boolean,
  p_paid_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  r public.clr_founder_reservations%rowtype;
  p public.clr_payments%rowtype;
  v_sponsor uuid;
begin
  perform public.clr_private_enabled();
  perform public.clr_private_check_mode(p_livemode);

  if p_collected_cents is distinct from 100000
    or p_currency is distinct from 'usd'
    or p_livemode is null
    or p_paid_at is null
    or p_paid_at > now() + interval '5 minutes'
    or nullif(btrim(p_payment_intent_id), '') is null
  then
    raise exception 'CLR_INVALID_FOUNDER_PAYMENT';
  end if;

  select *
  into strict r
  from public.clr_founder_reservations
  where id = p_reservation_id;

  if p_paid_at < r.created_at - interval '5 minutes' then
    raise exception 'CLR_FOUNDER_PAYMENT_PREDATES_RESERVATION';
  end if;

  if r.stripe_checkout_session_id is null
    or r.stripe_checkout_session_id
      is distinct from p_checkout_session_id
    or r.status not in (
      'checkout_created',
      'payment_pending',
      'paid'
    )
  then
    raise exception 'CLR_FOUNDER_RESERVATION_REQUIRES_REVIEW';
  end if;

  select *
  into p
  from public.clr_payments
  where stripe_payment_intent_id = p_payment_intent_id;

  if found then
    if p.signup_id <> r.signup_id
      or p.payment_kind <> 'founder'
      or p.stripe_checkout_session_id
        is distinct from p_checkout_session_id
      or p.livemode <> p_livemode
    then
      raise exception 'CLR_PAYMENT_IDENTITY_CONFLICT';
    end if;

    return jsonb_build_object(
      'payment', to_jsonb(p),
      'duplicate', true,
      'active',
        p.status = 'paid'
        and exists (
          select 1
          from public.clr_founder_memberships
          where signup_id = r.signup_id
            and payment_id = p.id
            and status = 'active'
        )
    );
  end if;

  insert into public.clr_payments (
    signup_id,
    payment_kind,
    livemode,
    expected_cents,
    collected_cents,
    status,
    stripe_payment_intent_id,
    stripe_checkout_session_id,
    canonical_payment_key,
    paid_at
  )
  values (
    r.signup_id,
    'founder',
    p_livemode,
    100000,
    100000,
    'paid',
    p_payment_intent_id,
    p_checkout_session_id,
    'stripe:pi:' || p_payment_intent_id,
    p_paid_at
  )
  returning * into p;

  update public.clr_founder_reservations
  set
    status = 'paid',
    paid_at = p_paid_at
  where id = r.id;

  insert into public.clr_founder_memberships (
    signup_id,
    reservation_id,
    state_code,
    seat_number,
    payment_id,
    activated_at
  )
  values (
    r.signup_id,
    r.id,
    r.state_code,
    r.seat_number,
    p.id,
    p_paid_at
  );

  perform public.clr_private_refresh_recruit(r.signup_id);

  select referrer_signup_id
  into v_sponsor
  from public.clr_referral_links
  where recruited_signup_id = r.signup_id;

  if v_sponsor is not null then
    perform public.clr_award_recruitment_bonuses(v_sponsor);
  end if;

  return jsonb_build_object(
    'payment', to_jsonb(p),
    'duplicate', false,
    'active', true
  );
end;
$$;

-- Post verified regular membership payments atomically.
-- Enrollment: $25, no referral award or pool contribution.
-- Monthly: one paid $20 billing period.
-- Arrears: $20 for each distinct missed period actually collected.
-- Billing periods use the confirmed monthly billing day, the 10th.

create function public.clr_post_membership_payment(
  p_signup_id uuid,
  p_payment_kind text,
  p_collected_cents bigint,
  p_currency text,
  p_livemode boolean,
  p_invoice_id text,
  p_payment_intent_id text,
  p_checkout_session_id text,
  p_paid_at timestamptz,
  p_period_starts date[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  p public.clr_payments%rowtype;
  v_key text;
  v_count integer;
  v_day date;
  v_direct uuid;
  v_second uuid;
  v_direct_payee uuid;
  v_second_payee uuid;
  v_state text;
  v_allocation uuid;
  v_earned timestamptz := now();
  v_release timestamptz;
  v_existing_dates date[];
begin
  perform public.clr_private_enabled();
  perform public.clr_private_check_mode(p_livemode);

  if p_currency is distinct from 'usd'
    or p_livemode is null
    or p_paid_at is null
    or p_paid_at > now() + interval '5 minutes'
    or p_collected_cents is null
  then
    raise exception 'CLR_INVALID_VERIFIED_PAYMENT';
  end if;

  if p_payment_kind is null
    or p_payment_kind not in ('enrollment', 'monthly', 'arrears')
  then
    raise exception 'CLR_INVALID_MEMBERSHIP_PAYMENT_KIND';
  end if;

  v_count := coalesce(cardinality(p_period_starts), 0);

  if p_payment_kind = 'enrollment' then
    if p_collected_cents <> 2500 or v_count <> 0 then
      raise exception 'CLR_INVALID_ENROLLMENT_PAYMENT';
    end if;
  else
    if nullif(btrim(p_invoice_id), '') is null
      or v_count = 0
      or (
        p_payment_kind = 'monthly'
        and v_count <> 1
      )
      or p_collected_cents <> v_count::bigint * 2000
      or exists (
        select 1
        from unnest(p_period_starts) d
        where d is null
          or extract(day from d) <> 10
      )
      or (
        select count(distinct d)
        from unnest(p_period_starts) d
      ) <> v_count
    then
      raise exception 'CLR_INVALID_PAID_BILLING_PERIODS';
    end if;
  end if;

  if exists (
    select 1
    from public.clr_founder_memberships
    where signup_id = p_signup_id
  ) then
    raise exception 'CLR_LIFETIME_FOUNDER_MUST_NOT_BE_CHARGED_REGULAR_FEES';
  end if;

  if nullif(btrim(p_invoice_id), '') is not null then
    v_key := 'stripe:invoice:' || p_invoice_id;
  elsif nullif(btrim(p_payment_intent_id), '') is not null then
    v_key := 'stripe:pi:' || p_payment_intent_id;
  else
    raise exception 'CLR_PROVIDER_PAYMENT_ID_REQUIRED';
  end if;

  select *
  into p
  from public.clr_payments
  where canonical_payment_key = v_key;

  if found then
    if p.signup_id <> p_signup_id
      or p.payment_kind <> p_payment_kind
      or p.collected_cents <> p_collected_cents
      or p.livemode <> p_livemode
      or p.stripe_invoice_id
        is distinct from nullif(btrim(p_invoice_id), '')
      or p.stripe_payment_intent_id
        is distinct from nullif(btrim(p_payment_intent_id), '')
    then
      raise exception 'CLR_PAYMENT_IDENTITY_CONFLICT';
    end if;

    select array_agg(
      billing_period_start
      order by billing_period_start
    )
    into v_existing_dates
    from public.clr_monthly_allocations
    where payment_id = p.id;

    if coalesce(v_existing_dates, '{}'::date[])
      is distinct from coalesce(
        (
          select array_agg(d order by d)
          from unnest(p_period_starts) d
        ),
        '{}'::date[]
      )
    then
      raise exception 'CLR_PAYMENT_PERIOD_REPLAY_CONFLICT';
    end if;

    return jsonb_build_object(
      'payment', to_jsonb(p),
      'duplicate', true,
      'usable', p.status = 'paid'
    );
  end if;

  insert into public.clr_payments (
    signup_id,
    payment_kind,
    livemode,
    expected_cents,
    collected_cents,
    status,
    stripe_invoice_id,
    stripe_payment_intent_id,
    stripe_checkout_session_id,
    canonical_payment_key,
    paid_at
  )
  values (
    p_signup_id,
    p_payment_kind,
    p_livemode,
    p_collected_cents,
    p_collected_cents,
    'paid',
    nullif(btrim(p_invoice_id), ''),
    nullif(btrim(p_payment_intent_id), ''),
    nullif(btrim(p_checkout_session_id), ''),
    v_key,
    p_paid_at
  )
  returning * into p;

  if p_payment_kind = 'enrollment' then
    return jsonb_build_object(
      'payment', to_jsonb(p),
      'duplicate', false,
      'usable', true
    );
  end if;

  select referrer_signup_id
  into v_direct
  from public.clr_referral_links
  where recruited_signup_id = p_signup_id;

  select referrer_signup_id
  into v_second
  from public.clr_referral_links
  where recruited_signup_id = v_direct;

  if v_direct is not null
    and public.clr_private_entitled(v_direct)
  then
    v_direct_payee := v_direct;
  end if;

  if v_second is not null
    and public.clr_private_entitled(v_second)
  then
    v_second_payee := v_second;
  end if;

  select upper(btrim(to_jsonb(s)->>'state'))
  into v_state
  from public.signups s
  where s.id = p_signup_id;

  if not exists (
    select 1
    from public.clr_us_states
    where code = v_state
  ) then
    v_state := null;
  end if;

  v_release := public.clr_private_hold_release(v_earned);

  foreach v_day in array p_period_starts loop
    insert into public.clr_monthly_allocations (
      payment_id,
      signup_id,
      billing_period_start,
      attribution_state_code,
      direct_signup_id,
      second_level_signup_id,
      direct_cents,
      second_level_cents,
      unallocated_referral_cents
    )
    values (
      p.id,
      p_signup_id,
      v_day,
      v_state,
      v_direct_payee,
      v_second_payee,
      case
        when v_direct_payee is null then 0
        else 700
      end,
      case
        when v_second_payee is null then 0
        else 100
      end,
      case
        when v_direct_payee is null then 700
        else 0
      end
      +
      case
        when v_second_payee is null then 100
        else 0
      end
    )
    returning id into v_allocation;

    insert into public.clr_reward_awards (
      recipient_signup_id,
      award_kind,
      amount_cents,
      allocation_id,
      award_key,
      earned_at,
      hold_started_at,
      hold_release_at
    )
    select
      payee,
      kind,
      cents,
      v_allocation,
      'allocation:' || v_allocation::text || ':' || kind,
      v_earned,
      case
        when v_release is not null then v_earned
      end,
      v_release
    from (
      values
        (v_direct_payee, 'direct', 700),
        (v_second_payee, 'second_level', 100)
    ) x(payee, kind, cents)
    where payee is not null;
  end loop;

  perform public.clr_private_refresh_recruit(p_signup_id);

  if v_direct is not null then
    perform public.clr_award_recruitment_bonuses(v_direct);
  end if;

  return jsonb_build_object(
    'payment', to_jsonb(p),
    'duplicate', false,
    'usable', true
  );
end;
$$;

-- Explicitly supports payer-state attribution only after that policy is approved.
-- No policy is selected or enabled by this migration.
-- All paid lifetime founders share equally.
-- The four-recruit gate is applied when their awards are paid.
-- Unpaid shares remain held; they are not silently forfeited.

create function public.clr_close_pool_period(
  p_period_start date
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  c public.clr_program_configuration%rowtype;
  v_period public.clr_pool_periods%rowtype;
  v_end date;
  v_previous date;
  v_cutoff timestamptz;
  v_state text;
  v_cash bigint;
  v_count integer;
  v_share bigint;
  v_remainder integer;
  v_earned timestamptz := now();
  v_release timestamptz;
begin
  perform public.clr_private_enabled();

  select *
  into c
  from public.clr_program_configuration
  where id = 1;

  if p_period_start is null
    or c.first_pool_period_start is null
    or c.cross_state_pool_allocation->>'method'
      is distinct from 'payer_state'
    or not exists (
      select 1
      from pg_timezone_names
      where name = c.payout_timezone
    )
  then
    raise exception 'CLR_POOL_CONFIGURATION_REQUIRED';
  end if;

  select *
  into v_period
  from public.clr_pool_periods
  where period_start = p_period_start;

  if found then
    return to_jsonb(v_period);
  end if;

  select max(period_end)
  into v_previous
  from public.clr_pool_periods;

  if p_period_start is distinct from coalesce(
    v_previous,
    c.first_pool_period_start
  ) then
    raise exception 'CLR_POOL_PERIOD_MUST_FOLLOW_PREVIOUS_PERIOD';
  end if;

  v_end := (
    p_period_start + interval '3 months'
  )::date;

  v_cutoff := v_end::timestamp
    at time zone c.payout_timezone;

  if v_cutoff > now() then
    raise exception 'CLR_POOL_PERIOD_NOT_FINISHED';
  end if;

  if exists (
    select 1
    from public.clr_monthly_allocations a
    join public.clr_payments p
      on p.id = a.payment_id
    where p.status = 'paid'
      and p.paid_at < v_cutoff
      and a.attribution_state_code is null
  ) then
    raise exception 'CLR_POOL_CONTRIBUTIONS_REQUIRE_STATE_REVIEW';
  end if;

  insert into public.clr_pool_periods (
    period_start,
    period_end,
    status,
    closed_at
  )
  values (
    p_period_start,
    v_end,
    'closing',
    now()
  )
  returning * into v_period;

  v_release := public.clr_private_hold_release(v_earned);

  for v_state in
    select code
    from public.clr_us_states
    order by code
  loop
    select coalesce(sum(a.pool_cents), 0)
    into v_cash
    from public.clr_monthly_allocations a
    join public.clr_payments p
      on p.id = a.payment_id
    where a.attribution_state_code = v_state
      and p.status = 'paid'
      and p.refunded_cents = 0
      and p.paid_at < v_cutoff;

    v_cash := v_cash - coalesce(
      (
        select sum(
          d.allocated_cents - d.retained_cents
        )
        from public.clr_pool_state_distributions d
        where d.state_code = v_state
      ),
      0
    );

    if v_cash < 0 then
      raise exception 'CLR_POOL_SHORTFALL_REQUIRES_REVIEW';
    end if;

    select count(*)::integer
    into v_count
    from public.clr_founder_memberships f
    where f.state_code = v_state
      and f.activated_at < v_cutoff
      and public.clr_private_entitled(f.signup_id);

    if v_count = 0 or v_cash = 0 then
      continue;
    end if;

    v_share := v_cash / v_count;
    v_remainder := (v_cash % v_count)::integer;

    insert into public.clr_pool_state_distributions (
      period_id,
      state_code,
      eligible_founders,
      allocated_cents,
      share_cents,
      retained_cents
    )
    values (
      v_period.id,
      v_state,
      v_count,
      v_cash,
      v_share,
      v_remainder
    );

    if v_share > 0 then
      insert into public.clr_reward_awards (
        recipient_signup_id,
        award_kind,
        amount_cents,
        pool_period_id,
        pool_state_code,
        award_key,
        earned_at,
        hold_started_at,
        hold_release_at
      )
      select
        f.signup_id,
        'founder_pool',
        v_share,
        v_period.id,
        v_state,
        'pool:' || v_period.id::text || ':' || f.signup_id::text,
        v_earned,
        case
          when v_release is not null then v_earned
        end,
        v_release
      from public.clr_founder_memberships f
      where f.state_code = v_state
        and f.activated_at < v_cutoff
        and public.clr_private_entitled(f.signup_id);
    end if;
  end loop;

  update public.clr_pool_periods
  set status = 'approved'
  where id = v_period.id
  returning * into v_period;

  return to_jsonb(v_period);
end;
$$;

create function public.clr_private_award_valid(
  p_award_id uuid
)
returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select coalesce(
    (
      select case
        when a.award_kind in ('direct', 'second_level') then
          exists (
            select 1
            from public.clr_monthly_allocations m
            join public.clr_payments p
              on p.id = m.payment_id
            where m.id = a.allocation_id
              and p.status = 'paid'
              and p.refunded_cents = 0
          )

        when a.award_kind = 'bonus' then
          public.clr_private_recruit_count(
            a.recipient_signup_id
          )::bigint >= a.milestone_number::bigint * 10

        when a.award_kind = 'founder_pool' then
          exists (
            select 1
            from public.clr_founder_memberships f
            where f.signup_id = a.recipient_signup_id
              and f.state_code = a.pool_state_code
              and f.status = 'active'
          )

        else false
      end
      from public.clr_reward_awards a
      where a.id = p_award_id
    ),
    false
  );
$$;

-- Ledger funding checks do not replace provider cash-balance checks.
-- The later payout API must also verify actual provider funding.

create function public.clr_private_budget_check()
returns void
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_pool bigint;
  v_company bigint;
begin
  select
    coalesce(sum(a.pool_cents), 0),
    coalesce(sum(a.cardleo_cents), 0)
  into
    v_pool,
    v_company
  from public.clr_monthly_allocations a
  join public.clr_payments p
    on p.id = a.payment_id
  where p.status = 'paid'
    and p.refunded_cents = 0;

  if coalesce(
    (
      select sum(amount_cents)
      from public.clr_reward_awards
      where award_kind = 'founder_pool'
        and status <> 'reversed'
    ),
    0
  ) > v_pool then
    raise exception 'CLR_POOL_LIABILITIES_EXCEED_VALID_CONTRIBUTIONS';
  end if;

  if exists (
    select 1
    from public.clr_reward_awards a
    where a.award_kind = 'founder_pool'
      and a.status <> 'reversed'
    group by a.pool_state_code
    having sum(a.amount_cents) > (
      select coalesce(sum(m.pool_cents), 0)
      from public.clr_monthly_allocations m
      join public.clr_payments p
        on p.id = m.payment_id
      where m.attribution_state_code = a.pool_state_code
        and p.status = 'paid'
        and p.refunded_cents = 0
    )
  ) then
    raise exception 'CLR_STATE_POOL_SHORTFALL_REQUIRES_REVIEW';
  end if;

  if coalesce(
    (
      select sum(amount_cents)
      from public.clr_reward_awards
      where award_kind = 'bonus'
        and status <> 'reversed'
    ),
    0
  ) > v_company then
    raise exception 'CLR_BONUS_FUNDING_REQUIRES_REVIEW';
  end if;
end;
$$;

create function public.clr_prepare_payout(
  p_idempotency_key text,
  p_batch_kind text,
  p_pool_period_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  b public.clr_payout_batches%rowtype;
begin
  perform public.clr_private_enabled(true);
  perform public.clr_private_budget_check();

  if nullif(btrim(p_idempotency_key), '') is null
    or p_batch_kind is null
    or p_batch_kind not in ('rewards', 'pool')
    or (
      p_batch_kind = 'pool'
      and p_pool_period_id is null
    )
    or (
      p_batch_kind = 'rewards'
      and p_pool_period_id is not null
    )
  then
    raise exception 'CLR_INVALID_PAYOUT_BATCH';
  end if;

  if p_batch_kind = 'pool'
    and not exists (
      select 1
      from public.clr_pool_periods
      where id = p_pool_period_id
        and status in ('approved', 'processing', 'paid')
    )
  then
    raise exception 'CLR_POOL_PERIOD_NOT_APPROVED';
  end if;

  select *
  into b
  from public.clr_payout_batches
  where idempotency_key = p_idempotency_key;

  if found
    and (
      b.batch_kind <> p_batch_kind
      or b.pool_period_id
        is distinct from p_pool_period_id
    )
  then
    raise exception 'CLR_PAYOUT_IDEMPOTENCY_CONFLICT';
  end if;

  if b.id is null and p_batch_kind = 'pool' then
    select *
    into b
    from public.clr_payout_batches
    where pool_period_id = p_pool_period_id;
  end if;

  if b.status = 'completed' then
    return to_jsonb(b);
  end if;

  if b.id is null then
    insert into public.clr_payout_batches (
      batch_kind,
      pool_period_id,
      idempotency_key,
      status,
      approved_at
    )
    values (
      p_batch_kind,
      p_pool_period_id,
      p_idempotency_key,
      'approved',
      now()
    )
    returning * into b;
  end if;

  insert into public.clr_payout_items (
    batch_id,
    award_id,
    recipient_signup_id,
    amount_cents,
    qualifying_personal_recruits,
    hold_release_at,
    idempotency_key
  )
  select
    b.id,
    a.id,
    a.recipient_signup_id,
    a.amount_cents,
    public.clr_private_recruit_count(
      a.recipient_signup_id
    ),
    a.hold_release_at,
    'payout:' || a.id::text
  from public.clr_reward_awards a
  where a.status in ('held', 'available')
    and a.hold_release_at <= now()
    and public.clr_private_recruit_count(
      a.recipient_signup_id
    ) >= 4
    and public.clr_private_entitled(
      a.recipient_signup_id
    )
    and public.clr_private_award_valid(a.id)
    and (
      (
        p_batch_kind = 'rewards'
        and a.award_kind <> 'founder_pool'
      )
      or (
        p_batch_kind = 'pool'
        and a.pool_period_id = p_pool_period_id
      )
    )
  on conflict (award_id)
  do nothing;

  update public.clr_reward_awards a
  set status = 'reserved'
  where a.status in ('held', 'available')
    and exists (
      select 1
      from public.clr_payout_items i
      where i.batch_id = b.id
        and i.award_id = a.id
    );

  update public.clr_payout_batches
  set planned_cents = (
    select coalesce(sum(amount_cents), 0)
    from public.clr_payout_items
    where batch_id = b.id
  )
  where id = b.id
  returning * into b;

  return to_jsonb(b);
end;
$$;

-- Claiming a payout reserves one provider attempt.
-- Unknown or already-processing attempts must be reconciled, not resent.
-- A new attempt is permitted only after verified non-transfer.

create function public.clr_claim_payout_item(
  p_item_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  i public.clr_payout_items%rowtype;
  a public.clr_reward_awards%rowtype;
begin
  perform public.clr_private_enabled(true);
  perform public.clr_private_budget_check();

  select *
  into strict i
  from public.clr_payout_items
  where id = p_item_id;

  if i.status in ('settled', 'processing', 'unknown') then
    return jsonb_build_object(
      'submit', false,
      'item', to_jsonb(i),
      'reconcile', i.status <> 'settled',
      'provider_idempotency_key',
        i.idempotency_key
        || ':attempt:'
        || i.attempt_count::text
    );
  end if;

  select *
  into strict a
  from public.clr_reward_awards
  where id = i.award_id;

  if a.status not in ('reserved', 'processing')
    or a.amount_cents <> i.amount_cents
    or a.recipient_signup_id <> i.recipient_signup_id
    or a.hold_release_at is null
    or a.hold_release_at > now()
    or not public.clr_private_award_valid(a.id)
    or not public.clr_private_entitled(
      i.recipient_signup_id
    )
    or public.clr_private_recruit_count(
      i.recipient_signup_id
    ) < 4
  then
    raise exception 'CLR_PAYOUT_NOT_ELIGIBLE';
  end if;

  update public.clr_payout_items
  set
    status = 'processing',
    attempt_count = attempt_count + 1,
    provider = null,
    provider_reference = null,
    last_error_code = null,
    qualifying_personal_recruits =
      public.clr_private_recruit_count(
        i.recipient_signup_id
      )
  where id = i.id
  returning * into i;

  insert into public.clr_payout_attempts (
    item_id,
    attempt_number,
    idempotency_key
  )
  values (
    i.id,
    i.attempt_count,
    i.idempotency_key
      || ':attempt:'
      || i.attempt_count::text
  );

  update public.clr_reward_awards
  set status = 'processing'
  where id = a.id;

  update public.clr_payout_batches
  set status = 'processing'
  where id = i.batch_id;

  return jsonb_build_object(
    'submit', true,
    'item', to_jsonb(i),
    'reconcile', false,
    'provider_idempotency_key',
      i.idempotency_key
      || ':attempt:'
      || i.attempt_count::text
  );
end;
$$;

-- Record a provider-accepted transfer without calling it settled.

create function public.clr_note_payout_submission(
  p_item_id uuid,
  p_provider text,
  p_provider_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  i public.clr_payout_items%rowtype;
begin
  perform public.clr_private_lock();

  select *
  into strict i
  from public.clr_payout_items
  where id = p_item_id;

  if i.status not in ('processing', 'unknown')
    or nullif(btrim(p_provider), '') is null
    or nullif(btrim(p_provider_reference), '') is null
  then
    raise exception 'CLR_INVALID_PROVIDER_SUBMISSION';
  end if;

  if (
    i.provider is not null
    and i.provider <> p_provider
  ) or (
    i.provider_reference is not null
    and i.provider_reference <> p_provider_reference
  ) then
    raise exception 'CLR_PROVIDER_REFERENCE_CONFLICT';
  end if;

  update public.clr_payout_attempts
  set
    status = 'submitted',
    provider = p_provider,
    provider_reference = p_provider_reference
  where item_id = i.id
    and attempt_number = i.attempt_count;

  update public.clr_payout_items
  set
    provider = p_provider,
    provider_reference = p_provider_reference
  where id = i.id
  returning * into i;

  return to_jsonb(i);
end;
$$;

-- Record verified provider settlement even if payouts were disabled
-- after submission. This function records settlement; it does not send money.

create function public.clr_complete_payout_item(
  p_item_id uuid,
  p_provider text,
  p_provider_reference text,
  p_settled_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  i public.clr_payout_items%rowtype;
  v_period uuid;
begin
  perform public.clr_private_lock();

  if nullif(btrim(p_provider), '') is null
    or nullif(btrim(p_provider_reference), '') is null
    or p_settled_at is null
    or p_settled_at > now() + interval '5 minutes'
  then
    raise exception 'CLR_VERIFIED_SETTLEMENT_REQUIRED';
  end if;

  select *
  into strict i
  from public.clr_payout_items
  where id = p_item_id;

  if i.status = 'settled' then
    if i.provider <> p_provider
      or i.provider_reference <> p_provider_reference
    then
      raise exception 'CLR_SETTLEMENT_IDENTITY_CONFLICT';
    end if;

    return to_jsonb(i);
  end if;

  if i.status not in ('processing', 'unknown') then
    raise exception 'CLR_PAYOUT_NOT_SUBMITTED';
  end if;

  if (
    i.provider is not null
    and i.provider <> p_provider
  ) or (
    i.provider_reference is not null
    and i.provider_reference <> p_provider_reference
  ) then
    raise exception 'CLR_PROVIDER_REFERENCE_CONFLICT';
  end if;

  update public.clr_payout_attempts
  set
    status = 'settled',
    provider = p_provider,
    provider_reference = p_provider_reference,
    settled_at = p_settled_at,
    error_code = null
  where item_id = i.id
    and attempt_number = i.attempt_count;

  update public.clr_payout_items
  set
    status = 'settled',
    provider = p_provider,
    provider_reference = p_provider_reference,
    settled_at = p_settled_at,
    last_error_code = null
  where id = i.id
  returning * into i;

  update public.clr_reward_awards
  set status = 'paid'
  where id = i.award_id;

  select pool_period_id
  into v_period
  from public.clr_payout_batches
  where id = i.batch_id;

  if not exists (
    select 1
    from public.clr_payout_items
    where batch_id = i.batch_id
      and status <> 'settled'
  )
  and (
    v_period is null
    or not exists (
      select 1
      from public.clr_reward_awards
      where pool_period_id = v_period
        and status not in ('paid', 'reversed')
    )
  ) then
    update public.clr_payout_batches
    set
      status = 'completed',
      completed_at = now()
    where id = i.batch_id;

    if v_period is not null then
      update public.clr_pool_periods
      set status = 'paid'
      where id = v_period;
    end if;
  end if;

  return to_jsonb(i);
end;
$$;

create function public.clr_note_payout_failure(
  p_item_id uuid,
  p_error_code text,
  p_verified_not_transferred boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  i public.clr_payout_items%rowtype;
begin
  perform public.clr_private_lock();

  select *
  into strict i
  from public.clr_payout_items
  where id = p_item_id;

  if i.status = 'settled' then
    return to_jsonb(i);
  end if;

  if i.status not in ('processing', 'unknown', 'failed') then
    raise exception 'CLR_PAYOUT_NOT_SUBMITTED';
  end if;

  update public.clr_payout_attempts
  set
    status = case
      when p_verified_not_transferred is true then 'failed'
      else 'unknown'
    end,
    error_code = left(
      coalesce(p_error_code, 'PROVIDER_RESULT_UNKNOWN'),
      100
    )
  where item_id = i.id
    and attempt_number = i.attempt_count;

  update public.clr_payout_items
  set
    status = case
      when p_verified_not_transferred is true then 'failed'
      else 'unknown'
    end,
    last_error_code = left(
      coalesce(p_error_code, 'PROVIDER_RESULT_UNKNOWN'),
      100
    )
  where id = i.id
  returning * into i;

  return to_jsonb(i);
end;
$$;

-- Conservative reversal handling:
-- Stop unpaid awards; never pretend to claw back a submitted card transfer.
-- Partial refunds, disputes and previously funded bonuses/pool shares
-- require reconciliation/review.
-- This handles provider reversals despite the no-voluntary-refund policy.

create function public.clr_record_payment_reversal(
  p_payment_id uuid,
  p_idempotency_key text,
  p_kind text,
  p_total_refunded_cents bigint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  p public.clr_payments%rowtype;
  x public.clr_financial_adjustments%rowtype;
  v_delta bigint;
begin
  perform public.clr_private_lock();

  if nullif(btrim(p_idempotency_key), '') is null
    or p_kind is null
    or p_kind not in ('refund', 'dispute')
  then
    raise exception 'CLR_INVALID_REVERSAL';
  end if;

  select *
  into strict p
  from public.clr_payments
  where id = p_payment_id;

  select *
  into x
  from public.clr_financial_adjustments
  where idempotency_key = p_idempotency_key;

  if found then
    if x.payment_id <> p_payment_id
      or x.adjustment_kind <> p_kind
      or (
        p_kind = 'refund'
        and x.provider_cumulative_refund_cents
          is distinct from p_total_refunded_cents
      )
    then
      raise exception 'CLR_REVERSAL_IDENTITY_CONFLICT';
    end if;

    return jsonb_build_object(
      'duplicate', true,
      'payment', to_jsonb(p),
      'requires_review', true
    );
  end if;

  if p_kind = 'refund' then
    if p_total_refunded_cents is null
      or p_total_refunded_cents < p.refunded_cents
      or p_total_refunded_cents > p.collected_cents
      or p_total_refunded_cents <= 0
    then
      raise exception 'CLR_INVALID_CUMULATIVE_REFUND';
    end if;

    v_delta := p_total_refunded_cents - p.refunded_cents;

    if v_delta = 0 then
      return jsonb_build_object(
        'duplicate', true,
        'payment', to_jsonb(p),
        'requires_review', true
      );
    end if;

    update public.clr_payments
    set
      refunded_cents = p_total_refunded_cents,
      status = case
        when p_total_refunded_cents = collected_cents
          then 'refunded'
        else 'partially_refunded'
      end
    where id = p.id
    returning * into p;
  else
    if p.status = 'disputed' then
      return jsonb_build_object(
        'duplicate', true,
        'payment', to_jsonb(p),
        'requires_review', true
      );
    end if;

    if p.status <> 'paid' then
      raise exception 'CLR_DISPUTE_REQUIRES_MANUAL_REVIEW';
    end if;

    v_delta := p.collected_cents;

    update public.clr_payments
    set status = 'disputed'
    where id = p.id
    returning * into p;
  end if;

  insert into public.clr_financial_adjustments (
    payment_id,
    adjustment_kind,
    direction,
    amount_cents,
    idempotency_key,
    reason,
    provider_cumulative_refund_cents
  )
  values (
    p.id,
    p_kind,
    'debit',
    v_delta,
    p_idempotency_key,
    'Verified provider reversal; reconcile related liabilities before release.',
    case
      when p_kind = 'refund' then p_total_refunded_cents
    end
  );

  update public.clr_reward_awards a
  set status = 'reversed'
  where a.status in ('held', 'available')
    and exists (
      select 1
      from public.clr_monthly_allocations m
      where m.id = a.allocation_id
        and m.payment_id = p.id
    );

  update public.clr_founder_memberships
  set status = 'suspended'
  where payment_id = p.id;

  perform public.clr_private_refresh_recruit(p.signup_id);

  return jsonb_build_object(
    'duplicate', false,
    'payment', to_jsonb(p),
    'requires_review', true
  );
end;
$$;

-- Immutable identity/history.
-- Status fields are changed through the restricted RPCs.

create function public.clr_private_identity_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  k text;
begin
  if tg_op = 'DELETE' then
    raise exception 'CLR_FINANCIAL_HISTORY_CANNOT_BE_DELETED';
  end if;

  foreach k in array tg_argv loop
    if (to_jsonb(new)->k)
      is distinct from (to_jsonb(old)->k)
    then
      raise exception 'CLR_IMMUTABLE_FIELD: %', k;
    end if;
  end loop;

  return new;
end;
$$;

create function public.clr_private_reservation_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if old.stripe_checkout_session_id is not null
    and new.stripe_checkout_session_id
      is distinct from old.stripe_checkout_session_id
  then
    raise exception 'CLR_CHECKOUT_ID_IS_PERMANENT';
  end if;

  if old.status = 'paid'
    and (
      new.status <> 'paid'
      or new.paid_at is distinct from old.paid_at
      or new.expires_at is distinct from old.expires_at
    )
  then
    raise exception 'CLR_PAID_FOUNDER_SEAT_IS_PERMANENT';
  end if;

  if old.status in ('expired', 'failed')
    and new.status <> old.status
  then
    raise exception 'CLR_RESERVATION_IS_TERMINAL';
  end if;

  return new;
end;
$$;

create function public.clr_private_founder_payment_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (
    select 1
    from public.clr_payments p
    where p.id = new.payment_id
      and p.signup_id = new.signup_id
      and p.payment_kind = 'founder'
      and p.collected_cents = 100000
  ) then
    raise exception 'CLR_FOUNDER_PURCHASE_REQUIRED';
  end if;

  if new.status = 'active'
    and not exists (
      select 1
      from public.clr_payments p
      join public.clr_founder_reservations r
        on r.id = new.reservation_id
      where p.id = new.payment_id
        and p.status = 'paid'
        and p.refunded_cents = 0
        and r.status = 'paid'
    )
  then
    raise exception 'CLR_ACTIVE_FOUNDER_REQUIRES_VALID_PAYMENT';
  end if;

  return new;
end;
$$;

create function public.clr_private_mode_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.expected_stripe_livemode
    is distinct from old.expected_stripe_livemode
    and exists (
      select 1
      from public.clr_payments
    )
  then
    raise exception 'CLR_CANNOT_SWITCH_MODE_ON_A_POPULATED_LEDGER';
  end if;

  return new;
end;
$$;

create trigger clr_program_mode_guard
before update on public.clr_program_configuration
for each row
execute function public.clr_private_mode_guard();

create trigger clr_founder_reservation_status
before update on public.clr_founder_reservations
for each row
execute function public.clr_private_reservation_guard();

create trigger clr_founder_verified_purchase
before insert or update on public.clr_founder_memberships
for each row
execute function public.clr_private_founder_payment_guard();

create trigger clr_founder_reservation_identity
before update or delete on public.clr_founder_reservations
for each row
execute function public.clr_private_identity_guard(
  'id',
  'signup_id',
  'state_code',
  'seat_number',
  'idempotency_key',
  'created_at'
);

create trigger clr_founder_membership_identity
before update or delete on public.clr_founder_memberships
for each row
execute function public.clr_private_identity_guard(
  'signup_id',
  'reservation_id',
  'state_code',
  'seat_number',
  'payment_id',
  'purchase_cents',
  'activated_at'
);

create trigger clr_referral_link_identity
before update or delete on public.clr_referral_links
for each row
execute function public.clr_private_identity_guard(
  'recruited_signup_id',
  'referrer_signup_id',
  'created_at'
);

create trigger clr_payment_identity
before update or delete on public.clr_payments
for each row
execute function public.clr_private_identity_guard(
  'id',
  'signup_id',
  'payment_kind',
  'livemode',
  'currency',
  'expected_cents',
  'collected_cents',
  'stripe_invoice_id',
  'stripe_payment_intent_id',
  'stripe_checkout_session_id',
  'canonical_payment_key',
  'paid_at'
);

create trigger clr_monthly_allocation_identity
before update or delete on public.clr_monthly_allocations
for each row
execute function public.clr_private_identity_guard(
  'id',
  'payment_id',
  'signup_id',
  'billing_period_start',
  'attribution_state_code',
  'direct_signup_id',
  'second_level_signup_id',
  'amount_cents',
  'direct_cents',
  'second_level_cents',
  'pool_cents',
  'cardleo_cents',
  'unallocated_referral_cents',
  'allocated_at'
);

create trigger clr_reward_award_identity
before update or delete on public.clr_reward_awards
for each row
execute function public.clr_private_identity_guard(
  'id',
  'recipient_signup_id',
  'award_kind',
  'amount_cents',
  'currency',
  'allocation_id',
  'milestone_number',
  'pool_period_id',
  'pool_state_code',
  'award_key',
  'earned_at'
);

create trigger clr_payout_item_identity
before update or delete on public.clr_payout_items
for each row
execute function public.clr_private_identity_guard(
  'id',
  'batch_id',
  'award_id',
  'recipient_signup_id',
  'amount_cents',
  'idempotency_key'
);

-- Internal helpers are never callable by browser roles or the service API.
-- Public RPCs run as their migration owner with a fixed search path.
-- Direct service-role financial table writes are replaced with restricted RPCs.

do $$
declare
  f record;
  t text;
begin
  for f in
    select
      p.oid::regprocedure as signature,
      p.proname
    from pg_proc p
    join pg_namespace n
      on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'clr_private_lock',
        'clr_private_enabled',
        'clr_private_check_mode',
        'clr_private_entitled',
        'clr_private_recruit_count',
        'clr_private_hold_release',
        'clr_private_refresh_recruit',
        'clr_private_award_valid',
        'clr_private_budget_check',
        'clr_private_identity_guard',
        'clr_private_reservation_guard',
        'clr_private_founder_payment_guard',
        'clr_private_mode_guard',
        'clr_link_referral',
        'clr_reserve_founder',
        'clr_attach_founder_checkout',
        'clr_expire_founder_reservation',
        'clr_confirm_founder_payment',
        'clr_post_membership_payment',
        'clr_award_recruitment_bonuses',
        'clr_close_pool_period',
        'clr_prepare_payout',
        'clr_claim_payout_item',
        'clr_note_payout_submission',
        'clr_complete_payout_item',
        'clr_note_payout_failure',
        'clr_record_payment_reversal'
      )
  loop
    execute format(
      'revoke all on function %s from public, anon, authenticated, service_role',
      f.signature
    );

    if left(f.proname, 12) <> 'clr_private_' then
      execute format(
        'grant execute on function %s to service_role',
        f.signature
      );
    end if;
  end loop;

  foreach t in array array[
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
    'clr_payout_items'
  ]
  loop
    execute format(
      'revoke insert, update, delete, truncate on table public.%I from service_role',
      t
    );
  end loop;
end;
$$;

commit;