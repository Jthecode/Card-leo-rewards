/*
============================================================
 CARD LEO REWARDS
 FILE 2 — REGULAR INITIAL MEMBERSHIP PAYMENT

 Migration:
 supabase/migrations/010_regular_initial_payment.sql

 Requires:
 007_financial_founders.sql
 008_financial_procedures.sql
 009_testing_system.sql

 REGULAR MEMBERSHIP
 -----------------------------------------------------------
 $25.00 one-time activation
 $20.00 first month
 $45.00 total initial payment

 $20.00 recurring monthly membership
 Renewal begins on the 10th of the following calendar month.

 FOUNDER MEMBERSHIP
 -----------------------------------------------------------
 $1,000.00 lifetime membership
 No additional activation fee
 No recurring monthly membership

 IMPORTANT
 -----------------------------------------------------------
 This migration updates database payment validation and
 allocation rules.

 Stripe Checkout and webhook handlers must also be updated
 before enabling the new checkout flow.

 All amounts use integer USD cents.
============================================================
*/

BEGIN;

SET LOCAL lock_timeout = '10s';

SET LOCAL statement_timeout = '120s';

SET LOCAL search_path = pg_catalog, public;


/*
============================================================
 1. VERIFY REQUIRED DATABASE OBJECTS
============================================================
*/

DO $migration$
BEGIN

  IF to_regclass('public.clr_payments') IS NULL THEN
    RAISE EXCEPTION
      'Missing public.clr_payments. Run migration 007 first.';
  END IF;

  IF to_regclass('public.clr_monthly_allocations') IS NULL THEN
    RAISE EXCEPTION
      'Missing public.clr_monthly_allocations.';
  END IF;

  IF to_regclass('public.clr_founder_memberships') IS NULL THEN
    RAISE EXCEPTION
      'Missing public.clr_founder_memberships.';
  END IF;

  IF to_regprocedure(
    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
  ) IS NULL THEN

    RAISE EXCEPTION
      'Missing clr_post_membership_payment. Run migration 008 first.';

  END IF;

  IF to_regprocedure(
    'public.clr_private_recruit_count(uuid)'
  ) IS NULL THEN

    RAISE EXCEPTION
      'Missing clr_private_recruit_count.';

  END IF;

  IF to_regprocedure(
    'public.clr_private_refresh_recruit(uuid)'
  ) IS NULL THEN

    RAISE EXCEPTION
      'Missing clr_private_refresh_recruit.';

  END IF;

END;
$migration$;


/*
============================================================
 2. PREVENT CONCURRENT FINANCIAL CHANGES
============================================================
*/

SELECT public.clr_private_lock();

LOCK TABLE public.clr_payments
IN ACCESS EXCLUSIVE MODE;


/*
============================================================
 3. UPDATE PAYMENT KIND CONSTRAINTS

 Supported payment kinds:

 enrollment           = $25 legacy enrollment
 initial_membership   = $45 combined signup
 monthly              = $20 monthly renewal
 arrears              = Multiple missed $20 payments
 founder              = $1,000 lifetime membership
============================================================
*/

DO $migration$
DECLARE

  v_kind_constraint text;
  v_amount_constraint text;

  v_kind_count integer;
  v_amount_count integer;

BEGIN

  /*
    Locate the original payment kind constraint created
    by migration 007.
  */

  SELECT
    count(*),
    min(c.conname::text)

  INTO
    v_kind_count,
    v_kind_constraint

  FROM pg_constraint c

  WHERE c.conrelid = 'public.clr_payments'::regclass

    AND c.contype = 'c'

    AND cardinality(c.conkey) = 1

    AND (
      SELECT a.attnum
      FROM pg_attribute a
      WHERE a.attrelid = c.conrelid
        AND a.attname = 'payment_kind'
        AND NOT a.attisdropped
    ) = ANY(c.conkey)

    AND pg_get_constraintdef(c.oid) LIKE '%enrollment%'
    AND pg_get_constraintdef(c.oid) LIKE '%monthly%'
    AND pg_get_constraintdef(c.oid) LIKE '%founder%'
    AND pg_get_constraintdef(c.oid) LIKE '%arrears%';


  /*
    Locate the original payment amount constraint.
  */

  SELECT
    count(*),
    min(c.conname::text)

  INTO
    v_amount_count,
    v_amount_constraint

  FROM pg_constraint c

  WHERE c.conrelid = 'public.clr_payments'::regclass

    AND c.contype = 'c'

    AND cardinality(c.conkey) = 2

    AND pg_get_constraintdef(c.oid) LIKE '%payment_kind%'
    AND pg_get_constraintdef(c.oid) LIKE '%expected_cents%'
    AND pg_get_constraintdef(c.oid) LIKE '%enrollment%'
    AND pg_get_constraintdef(c.oid) LIKE '%monthly%'
    AND pg_get_constraintdef(c.oid) LIKE '%founder%'
    AND pg_get_constraintdef(c.oid) LIKE '%arrears%';


  IF v_kind_count <> 1 THEN

    RAISE EXCEPTION
      'Expected exactly one payment kind constraint. Found %.',
      v_kind_count;

  END IF;


  IF v_amount_count <> 1 THEN

    RAISE EXCEPTION
      'Expected exactly one payment amount constraint. Found %.',
      v_amount_count;

  END IF;


  EXECUTE format(
    'ALTER TABLE public.clr_payments DROP CONSTRAINT %I',
    v_kind_constraint
  );


  EXECUTE format(
    'ALTER TABLE public.clr_payments DROP CONSTRAINT %I',
    v_amount_constraint
  );

END;
$migration$;


/*
============================================================
 4. INSTALL UPDATED PAYMENT KIND VALIDATION
============================================================
*/

ALTER TABLE public.clr_payments

ADD CONSTRAINT clr_payments_payment_kind_check

CHECK (

  payment_kind IN (

    'enrollment',
    'initial_membership',
    'monthly',
    'arrears',
    'founder'

  )

);


/*
============================================================
 5. INSTALL UPDATED PAYMENT AMOUNT VALIDATION

 Prevent incorrect payment amounts from being accepted.
============================================================
*/

ALTER TABLE public.clr_payments

ADD CONSTRAINT clr_payments_kind_amount_check

CHECK (

  (
    payment_kind = 'enrollment'
    AND expected_cents = 2500
  )

  OR

  (
    payment_kind = 'initial_membership'
    AND expected_cents = 4500
  )

  OR

  (
    payment_kind = 'monthly'
    AND expected_cents = 2000
  )

  OR

  (
    payment_kind = 'arrears'
    AND expected_cents >= 2000
    AND expected_cents % 2000 = 0
  )

  OR

  (
    payment_kind = 'founder'
    AND expected_cents = 100000
  )

);


/*
============================================================
 6. PREVENT DUPLICATE ACTIVATION PAYMENTS

 A member cannot receive two completed activation payments
 through the old enrollment flow and the new $45 flow.

 Existing payment history remains intact.
============================================================
*/

DROP INDEX IF EXISTS public.clr_enrollment_once_uidx;


CREATE UNIQUE INDEX clr_enrollment_once_uidx

ON public.clr_payments (
  signup_id
)

WHERE payment_kind IN (
  'enrollment',
  'initial_membership'
)

AND status IN (
  'paid',
  'partially_refunded',
  'refunded',
  'disputed'
);


/*
============================================================
 7. FIRST MONTH BILLING PERIOD HELPER

 Billing period dates use the 10th as the accounting key.

 Example:

 Joined January 3:
 First paid period = January 10
 Next renewal      = February 10

 Joined January 24:
 First paid period = January 10
 Next renewal      = February 10

 The accounting key does not delay membership activation.
============================================================
*/

CREATE OR REPLACE FUNCTION
public.clr_initial_membership_period(
  p_paid_at timestamptz
)

RETURNS date

LANGUAGE sql

STABLE

STRICT

SET search_path = pg_catalog, public

AS $function$

  SELECT (

    date_trunc(
      'month',
      p_paid_at AT TIME ZONE 'America/New_York'
    )

  )::date + 9;

$function$;


/*
============================================================
 8. FIRST RECURRING PAYMENT DATE

 Always return the 10th of the next calendar month.

 This prevents charging the member twice during their
 initial signup month.
============================================================
*/

CREATE OR REPLACE FUNCTION
public.clr_first_regular_renewal_date(
  p_paid_at timestamptz
)

RETURNS date

LANGUAGE sql

STABLE

STRICT

SET search_path = pg_catalog, public

AS $function$

  SELECT (

    date_trunc(
      'month',
      p_paid_at AT TIME ZONE 'America/New_York'
    )

    + interval '1 month'

  )::date + 9;

$function$;


/*
============================================================
 9. RESTRICT BILLING HELPER EXECUTION
============================================================
*/

REVOKE ALL ON FUNCTION
public.clr_initial_membership_period(timestamptz)
FROM PUBLIC;

REVOKE ALL ON FUNCTION
public.clr_initial_membership_period(timestamptz)
FROM anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.clr_initial_membership_period(timestamptz)
TO service_role;


REVOKE ALL ON FUNCTION
public.clr_first_regular_renewal_date(timestamptz)
FROM PUBLIC;

REVOKE ALL ON FUNCTION
public.clr_first_regular_renewal_date(timestamptz)
FROM anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.clr_first_regular_renewal_date(timestamptz)
TO service_role;


/*
============================================================
 10. UPDATE MEMBERSHIP PAYMENT PROCESSING

 Upgrade the existing migration 008 function in place.

 Preserve existing:

 - Stripe payment identity protection
 - Financial system enablement checks
 - Live/test environment protection
 - Founder membership protection
 - Referral eligibility checks
 - Payment replay protection
 - Monthly allocation inserts
 - Referral award inserts
 - Hold requirements
 - Recruitment bonus processing
 - Existing function permissions

 The migration stops and rolls back if the existing
 function does not match the expected implementation.
============================================================
*/

DO $migration$

DECLARE

  v_function regprocedure;

  v_definition text;
  v_original text;

  v_old_kind text;
  v_new_kind text;

  v_old_amount text;
  v_new_amount text;

  v_count_marker text;
  v_initial_validation text;

BEGIN

  v_function := (
    'public.clr_post_membership_payment(' ||
    'uuid,text,bigint,text,boolean,text,text,text,' ||
    'timestamp with time zone,date[])'
  )::regprocedure;


  SELECT pg_get_functiondef(v_function)

  INTO v_definition;


  v_original := v_definition;


  /*
    Allow an already upgraded function to remain intact.
  */

  IF position(
    'CLR_INVALID_INITIAL_MEMBERSHIP_PAYMENT'
    IN v_definition
  ) > 0 THEN

    IF position(
      'initial_membership'
      IN v_definition
    ) = 0 THEN

      RAISE EXCEPTION
        'Membership payment function is partially upgraded.';

    END IF;

    RAISE NOTICE
      'Membership payment function already upgraded.';

    RETURN;

  END IF;


  /*
    Extend the payment kind whitelist.
  */

  v_old_kind :=
    $old$p_payment_kind not in ('enrollment', 'monthly', 'arrears')$old$;


  v_new_kind :=
    $new$p_payment_kind not in ('enrollment', 'initial_membership', 'monthly', 'arrears')$new$;


  IF position(v_old_kind IN v_definition) = 0 THEN

    RAISE EXCEPTION
      'Unexpected membership payment kind validation. Review migration 008.';

  END IF;


  v_definition := replace(
    v_definition,
    v_old_kind,
    v_new_kind
  );


  /*
    Require a verified $45 payment and exactly one
    billing period for initial memberships.

    The billing period must belong to the month in which
    payment was verified.
  */

  v_count_marker :=
    $marker$v_count := coalesce(cardinality(p_period_starts), 0);$marker$;


  IF position(v_count_marker IN v_definition) = 0 THEN

    RAISE EXCEPTION
      'Unable to locate billing period validation.';

  END IF;


  v_initial_validation := $validation$

  v_count := coalesce(cardinality(p_period_starts), 0);

  if p_payment_kind = 'initial_membership' then

    if p_collected_cents <> 4500

      or nullif(btrim(p_invoice_id), '') is null

      or v_count <> 1

      or array_ndims(p_period_starts) is distinct from 1

      or p_period_starts[
        array_lower(p_period_starts, 1)
      ] is distinct from
        public.clr_initial_membership_period(p_paid_at)

    then

      raise exception
        'CLR_INVALID_INITIAL_MEMBERSHIP_PAYMENT';

    end if;

  end if;

  $validation$;


  v_definition := replace(
    v_definition,
    v_count_marker,
    v_initial_validation
  );


  /*
    The initial transaction includes:

    2500 cents activation
    2000 cents first month

    Only one $20 allocation is created.

    Normal monthly payments and arrears continue through
    the original validation rules.
  */

  v_old_amount :=
    $old$p_collected_cents <> v_count::bigint * 2000$old$;


  v_new_amount := $new$p_collected_cents <> (
        v_count::bigint * 2000
        +
        case
          when p_payment_kind = 'initial_membership'
          then 2500
          else 0
        end
      )$new$;


  IF position(v_old_amount IN v_definition) = 0 THEN

    RAISE EXCEPTION
      'Unable to locate existing payment amount validation.';

  END IF;


  v_definition := replace(
    v_definition,
    v_old_amount,
    v_new_amount
  );


  /*
    Confirm the original monthly allocation process exists.
  */

  IF position(
    'insert into public.clr_monthly_allocations'
    IN lower(v_definition)
  ) = 0 THEN

    RAISE EXCEPTION
      'Monthly allocation processing is missing.';

  END IF;


  IF position(
    'CLR_INITIAL_MEMBERSHIP'
    IN v_definition
  ) > 0 THEN

    RAISE NOTICE
      'Initial membership validation detected.';

  END IF;


  IF v_definition = v_original THEN

    RAISE EXCEPTION
      'Membership payment function was not updated.';

  END IF;


  /*
    Recreate the existing function with its original
    signature, security settings and access privileges.
  */

  EXECUTE v_definition;


  RAISE NOTICE
    'Membership payment processing upgraded successfully.';

END;

$migration$;


/*
============================================================
 11. UPDATE QUALIFYING RECRUIT COUNTS

 The first verified $45 payment includes a qualifying
 $20 membership payment.

 Count the initial membership payment alongside monthly
 payments and arrears under the existing qualification rules.

 The existing distinct recruit logic remains intact.
============================================================
*/

DO $migration$

DECLARE

  v_function regprocedure;

  v_definition text;

  v_old_condition text;

  v_new_condition text;

BEGIN

  v_function :=
    'public.clr_private_recruit_count(uuid)'::regprocedure;


  SELECT pg_get_functiondef(v_function)

  INTO v_definition;


  v_old_condition :=
    $old$p.payment_kind in ('monthly', 'arrears')$old$;


  v_new_condition :=
    $new$p.payment_kind in ('initial_membership', 'monthly', 'arrears')$new$;


  IF position(v_new_condition IN v_definition) > 0 THEN

    RAISE NOTICE
      'Recruit count function already upgraded.';

    RETURN;

  END IF;


  IF position(v_old_condition IN v_definition) = 0 THEN

    RAISE EXCEPTION
      'Unexpected recruit count function. Review migration 008.';

  END IF;


  v_definition := replace(
    v_definition,
    v_old_condition,
    v_new_condition
  );


  EXECUTE v_definition;


  RAISE NOTICE
    'Recruit count function upgraded successfully.';

END;

$migration$;


/*
============================================================
 12. UPDATE RECRUIT QUALIFICATION REFRESH

 Allow the initial $45 transaction to establish the
 recruit's first qualifying paid membership period.

 Renewals do not create additional recruits.
============================================================
*/

DO $migration$

DECLARE

  v_function regprocedure;

  v_definition text;

  v_old_condition text;

  v_new_condition text;

BEGIN

  v_function :=
    'public.clr_private_refresh_recruit(uuid)'::regprocedure;


  SELECT pg_get_functiondef(v_function)

  INTO v_definition;


  v_old_condition :=
    $old$p.payment_kind in ('monthly', 'arrears')$old$;


  v_new_condition :=
    $new$p.payment_kind in ('initial_membership', 'monthly', 'arrears')$new$;


  IF position(v_new_condition IN v_definition) > 0 THEN

    RAISE NOTICE
      'Recruit qualification function already upgraded.';

    RETURN;

  END IF;


  IF position(v_old_condition IN v_definition) = 0 THEN

    RAISE EXCEPTION
      'Unexpected recruit refresh function. Review migration 008.';

  END IF;


  v_definition := replace(
    v_definition,
    v_old_condition,
    v_new_condition
  );


  EXECUTE v_definition;


  RAISE NOTICE
    'Recruit qualification function upgraded successfully.';

END;

$migration$;


/*
============================================================
 13. PAYMENT BREAKDOWN HELPER

 Calculate the accounting breakdown without creating
 payment records, awards or transfers.

 Missing sponsor allocations remain unallocated.
============================================================
*/

CREATE OR REPLACE FUNCTION
public.clr_initial_payment_breakdown(

  p_direct_eligible boolean DEFAULT false,

  p_second_level_eligible boolean DEFAULT false

)

RETURNS jsonb

LANGUAGE plpgsql

IMMUTABLE

SET search_path = pg_catalog, public

AS $function$

DECLARE

  v_activation integer := 2500;

  v_monthly integer := 2000;

  v_direct integer;

  v_second integer;

  v_pool integer := 200;

  v_cardleo integer := 1000;

  v_unallocated integer;

  v_total integer;

BEGIN

  IF p_direct_eligible IS NULL

    OR p_second_level_eligible IS NULL

  THEN

    RAISE EXCEPTION
      'CLR_INVALID_REFERRAL_ELIGIBILITY';

  END IF;


  v_direct := CASE

    WHEN p_direct_eligible THEN 700

    ELSE 0

  END;


  v_second := CASE

    WHEN p_second_level_eligible THEN 100

    ELSE 0

  END;


  v_unallocated :=

    (700 - v_direct)

    +

    (100 - v_second);


  v_total :=

    v_activation

    + v_direct

    + v_second

    + v_pool

    + v_cardleo

    + v_unallocated;


  IF v_total <> 4500 THEN

    RAISE EXCEPTION
      'CLR_INITIAL_PAYMENT_ALLOCATION_MISMATCH';

  END IF;


  RETURN jsonb_build_object(

    'payment_kind',
    'initial_membership',

    'currency',
    'usd',

    'total_charge_cents',
    4500,

    'activation_cents',
    v_activation,

    'first_month_cents',
    v_monthly,

    'direct_referral_cents',
    v_direct,

    'second_level_referral_cents',
    v_second,

    'founder_pool_cents',
    v_pool,

    'cardleo_monthly_cents',
    v_cardleo,

    'cardleo_total_cents',
    v_activation + v_cardleo,

    'unallocated_referral_cents',
    v_unallocated,

    'allocated_total_cents',
    v_total

  );

END;

$function$;


/*
============================================================
 14. RESTRICT PAYMENT BREAKDOWN HELPER
============================================================
*/

REVOKE ALL ON FUNCTION
public.clr_initial_payment_breakdown(boolean, boolean)
FROM PUBLIC;

REVOKE ALL ON FUNCTION
public.clr_initial_payment_breakdown(boolean, boolean)
FROM anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.clr_initial_payment_breakdown(boolean, boolean)
TO service_role;


/*
============================================================
 15. ADD PAYMENT LOOKUP INDEX

 Supports initial membership payment verification.
============================================================
*/

CREATE INDEX IF NOT EXISTS
clr_initial_membership_lookup_idx

ON public.clr_payments (

  signup_id,

  paid_at DESC

)

WHERE payment_kind = 'initial_membership'

AND status = 'paid';


/*
============================================================
 16. VERIFY UPDATED FINANCIAL FUNCTIONS
============================================================
*/

DO $migration$

DECLARE

  v_definition text;

BEGIN

  SELECT pg_get_functiondef(

    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
    ::regprocedure

  )

  INTO v_definition;


  IF position(
    'initial_membership'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Initial membership payment kind missing.';

  END IF;


  IF position(
    'CLR_INVALID_INITIAL_MEMBERSHIP_PAYMENT'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Initial membership validation missing.';

  END IF;


  IF position(
    'p_collected_cents <> 4500'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Initial $45 amount validation missing.';

  END IF;


  IF position(
    'clr_initial_membership_period'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Initial membership period validation missing.';

  END IF;


  SELECT pg_get_functiondef(

    'public.clr_private_recruit_count(uuid)'
    ::regprocedure

  )

  INTO v_definition;


  IF position(
    'initial_membership'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Recruit count upgrade failed.';

  END IF;


  SELECT pg_get_functiondef(

    'public.clr_private_refresh_recruit(uuid)'
    ::regprocedure

  )

  INTO v_definition;


  IF position(
    'initial_membership'
    IN v_definition
  ) = 0 THEN

    RAISE EXCEPTION
      'Recruit qualification upgrade failed.';

  END IF;

END;

$migration$;


/*
============================================================
 17. AUTOMATIC BILLING DATE TESTS

 These tests create no payments or customer records.
============================================================
*/

DO $tests$

BEGIN

  /*
    Signup before the 10th.
  */

  IF public.clr_first_regular_renewal_date(

    '2027-01-03 15:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-02-10' THEN

    RAISE EXCEPTION
      'Billing test failed: signup before the 10th.';

  END IF;


  /*
    Signup on the 10th.
  */

  IF public.clr_first_regular_renewal_date(

    '2027-01-10 15:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-02-10' THEN

    RAISE EXCEPTION
      'Billing test failed: signup on the 10th.';

  END IF;


  /*
    Signup after the 10th.
  */

  IF public.clr_first_regular_renewal_date(

    '2027-01-24 15:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-02-10' THEN

    RAISE EXCEPTION
      'Billing test failed: signup after the 10th.';

  END IF;


  /*
    Signup on the final day of the month.
  */

  IF public.clr_first_regular_renewal_date(

    '2027-01-31 20:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-02-10' THEN

    RAISE EXCEPTION
      'Billing test failed: month-end signup.';

  END IF;


  /*
    December to January rollover.
  */

  IF public.clr_first_regular_renewal_date(

    '2026-12-26 15:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-01-10' THEN

    RAISE EXCEPTION
      'Billing test failed: year rollover.';

  END IF;


  /*
    UTC date differs from Eastern calendar date.
  */

  IF public.clr_first_regular_renewal_date(

    '2027-02-01 02:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-02-10' THEN

    RAISE EXCEPTION
      'Billing test failed: Eastern timezone rollover.';

  END IF;


  /*
    Verify initial period accounting key.
  */

  IF public.clr_initial_membership_period(

    '2027-01-24 15:00:00+00'::timestamptz

  ) IS DISTINCT FROM DATE '2027-01-10' THEN

    RAISE EXCEPTION
      'Initial membership accounting period failed.';

  END IF;


  RAISE NOTICE
    'All billing date calculations passed.';

END;

$tests$;


/*
============================================================
 18. AUTOMATIC INITIAL PAYMENT ALLOCATION TESTS
============================================================
*/

DO $tests$

DECLARE

  v_result jsonb;

BEGIN

  /*
    Both sponsors eligible.
  */

  v_result := public.clr_initial_payment_breakdown(
    true,
    true
  );


  IF (v_result ->> 'total_charge_cents')::integer
    IS DISTINCT FROM 4500

    OR (v_result ->> 'activation_cents')::integer
      IS DISTINCT FROM 2500

    OR (v_result ->> 'first_month_cents')::integer
      IS DISTINCT FROM 2000

    OR (v_result ->> 'direct_referral_cents')::integer
      IS DISTINCT FROM 700

    OR (v_result ->> 'second_level_referral_cents')::integer
      IS DISTINCT FROM 100

    OR (v_result ->> 'founder_pool_cents')::integer
      IS DISTINCT FROM 200

    OR (v_result ->> 'cardleo_total_cents')::integer
      IS DISTINCT FROM 3500

    OR (v_result ->> 'unallocated_referral_cents')::integer
      IS DISTINCT FROM 0

    OR (v_result ->> 'allocated_total_cents')::integer
      IS DISTINCT FROM 4500

  THEN

    RAISE EXCEPTION
      'Allocation test failed: both sponsors eligible.';

  END IF;


  /*
    Neither sponsor eligible.
  */

  v_result := public.clr_initial_payment_breakdown(
    false,
    false
  );


  IF (v_result ->> 'unallocated_referral_cents')::integer
    IS DISTINCT FROM 800

    OR (v_result ->> 'allocated_total_cents')::integer
      IS DISTINCT FROM 4500

  THEN

    RAISE EXCEPTION
      'Allocation test failed: no eligible sponsors.';

  END IF;


  /*
    Direct sponsor only.
  */

  v_result := public.clr_initial_payment_breakdown(
    true,
    false
  );


  IF (v_result ->> 'unallocated_referral_cents')::integer
    IS DISTINCT FROM 100

    OR (v_result ->> 'allocated_total_cents')::integer
      IS DISTINCT FROM 4500

  THEN

    RAISE EXCEPTION
      'Allocation test failed: direct sponsor only.';

  END IF;


  /*
    Second-level sponsor only.
  */

  v_result := public.clr_initial_payment_breakdown(
    false,
    true
  );


  IF (v_result ->> 'unallocated_referral_cents')::integer
    IS DISTINCT FROM 700

    OR (v_result ->> 'allocated_total_cents')::integer
      IS DISTINCT FROM 4500

  THEN

    RAISE EXCEPTION
      'Allocation test failed: second-level sponsor only.';

  END IF;


  RAISE NOTICE
    'All initial payment allocation calculations passed.';

END;

$tests$;


/*
============================================================
 19. DOCUMENT UPDATED DATABASE RULES
============================================================
*/

COMMENT ON FUNCTION
public.clr_initial_membership_period(timestamptz)

IS
'Returns the signup month accounting key on the 10th using America/New_York.';


COMMENT ON FUNCTION
public.clr_first_regular_renewal_date(timestamptz)

IS
'Returns the 10th of the calendar month following the initial regular membership payment.';


COMMENT ON FUNCTION
public.clr_initial_payment_breakdown(boolean, boolean)

IS
'Calculates the $45 initial membership breakdown, including $25 activation and $20 first month. Does not execute payments.';


COMMENT ON CONSTRAINT
clr_payments_kind_amount_check

ON public.clr_payments

IS
'Validates $25 legacy enrollment, $45 initial membership, $20 renewals, missed monthly payments and $1,000 lifetime Founder payments.';


/*
============================================================
 20. REFRESH SUPABASE API SCHEMA CACHE
============================================================
*/

NOTIFY pgrst, 'reload schema';


/*
============================================================
 21. COMPLETE MIGRATION
============================================================
*/

COMMIT;