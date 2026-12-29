/* ============================================================================
   CARD LEO REWARDS
   MIGRATION 012
   ONE-TIME REFERRAL COMMISSIONS
   ============================================================================

   Regular initial membership payment
   ----------------------------------
   $25.00 activation fee
   $20.00 first membership month
   $45.00 total

   First membership month allocation
   ----------------------------------
   $7.00 direct referral
   $1.00 second-level referral
   $2.00 Founder Pool
   $10.00 Card Leo

   Recurring monthly membership
   ----------------------------------
   $0.00 direct referral
   $0.00 second-level referral
   $2.00 Founder Pool
   $18.00 Card Leo

   Founder purchases remain unchanged.

   This migration preserves the existing payment verification,
   payment replay protection, Founder checks, referral eligibility,
   payout holds, and recruitment bonus processing.

   This migration does not issue payments or modify historical
   reward balances.

   ============================================================================ */


BEGIN;


/* ============================================================================
   1. TRANSACTION SAFETY
============================================================================ */

SET LOCAL lock_timeout = '10s';

SET LOCAL statement_timeout = '120s';


/* ============================================================================
   2. VERIFY REQUIRED DATABASE OBJECTS
============================================================================ */

DO $migration$
BEGIN

  IF to_regclass(
    'public.clr_payments'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_PAYMENTS_TABLE';

  END IF;


  IF to_regclass(
    'public.clr_monthly_allocations'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_ALLOCATIONS_TABLE';

  END IF;


  IF to_regclass(
    'public.clr_reward_awards'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_REWARD_AWARDS_TABLE';

  END IF;


  IF to_regclass(
    'public.clr_referral_links'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_REFERRAL_LINKS_TABLE';

  END IF;


  IF to_regclass(
    'public.clr_founder_memberships'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_FOUNDER_MEMBERSHIPS';

  END IF;


  IF to_regprocedure(
    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_PAYMENT_PROCEDURE';

  END IF;


  IF to_regprocedure(
    'public.clr_private_entitled(uuid)'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_ENTITLEMENT_PROCEDURE';

  END IF;


  IF to_regprocedure(
    'public.clr_private_refresh_recruit(uuid)'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_RECRUIT_REFRESH';

  END IF;


  IF to_regprocedure(
    'public.clr_award_recruitment_bonuses(uuid)'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_MISSING_BONUS_PROCEDURE';

  END IF;

END;
$migration$;


/* ============================================================================
   3. PREVENT CONCURRENT FINANCIAL WRITES DURING MIGRATION
============================================================================ */

LOCK TABLE public.clr_payments
IN SHARE ROW EXCLUSIVE MODE;

LOCK TABLE public.clr_monthly_allocations
IN SHARE ROW EXCLUSIVE MODE;

LOCK TABLE public.clr_reward_awards
IN SHARE ROW EXCLUSIVE MODE;


/* ============================================================================
   4. VERIFY EXISTING FINANCIAL PROCEDURE

   The fingerprint corresponds to the payment procedure inspected
   before preparing this migration.

   If another deployment changed that procedure, stop rather than
   overwrite newer financial logic.
============================================================================ */

DO $migration$
DECLARE

  v_source text;

BEGIN

  SELECT p.prosrc
  INTO v_source
  FROM pg_proc p
  WHERE p.oid = to_regprocedure(
    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
  );

  IF v_source IS NULL THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_PAYMENT_SOURCE_NOT_FOUND';

  END IF;


  IF position(
    'CLR_ONE_TIME_REFERRALS_V012'
    IN v_source
  ) > 0 THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_ALREADY_APPLIED';

  END IF;


  IF md5(v_source) IS DISTINCT FROM
    'de4e2bc2e98ba6eef2544953d14219d7'
  THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_PAYMENT_PROCEDURE_CHANGED_REVIEW_REQUIRED';

  END IF;

END;
$migration$;


/* ============================================================================
   5. CHECK EXISTING PAYMENT HISTORY

   Existing recurring allocations created under previous commission
   rules require separate review.

   Never automatically rewrite recorded financial history.
============================================================================ */

DO $migration$
BEGIN

  IF EXISTS (

    SELECT 1

    FROM public.clr_monthly_allocations a

    JOIN public.clr_payments p
      ON p.id = a.payment_id

    WHERE p.payment_kind IN (
      'monthly',
      'arrears'
    )

    AND (

      a.direct_cents <> 0

      OR a.second_level_cents <> 0

      OR a.unallocated_referral_cents <> 0

      OR a.cardleo_cents <> 1800

    )

  ) THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_HISTORICAL_RENEWALS_REQUIRE_REVIEW';

  END IF;


  IF EXISTS (

    SELECT p.signup_id

    FROM public.clr_payments p

    WHERE p.payment_kind = 'initial_membership'

    GROUP BY p.signup_id

    HAVING count(*) > 1

  ) THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_DUPLICATE_INITIAL_PAYMENTS_REQUIRE_REVIEW';

  END IF;


  IF EXISTS (

    SELECT 1

    FROM public.clr_monthly_allocations a

    LEFT JOIN public.clr_payments p
      ON p.id = a.payment_id

    WHERE p.id IS NULL

       OR p.signup_id IS DISTINCT FROM a.signup_id

       OR p.payment_kind NOT IN (
         'initial_membership',
         'monthly',
         'arrears'
       )

  ) THEN

    RAISE EXCEPTION
      'CLR_MIGRATION_012_INVALID_EXISTING_ALLOCATION';

  END IF;

END;
$migration$;


/* ============================================================================
   6. ADD FIRST-MONTH ALLOCATION IDENTIFIER

   TRUE  = initial regular membership payment
   FALSE = monthly renewal or arrears payment
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ADD COLUMN IF NOT EXISTS
  is_initial_membership boolean;


/* ============================================================================
   7. IDENTIFY EXISTING ALLOCATION TYPES

   This only identifies the original payment category.
   No recorded monetary amounts are modified.
============================================================================ */

UPDATE public.clr_monthly_allocations a

SET is_initial_membership = (
  p.payment_kind = 'initial_membership'
)

FROM public.clr_payments p

WHERE p.id = a.payment_id

AND a.is_initial_membership IS NULL;


/* ============================================================================
   8. REQUIRE A VALID ALLOCATION TYPE
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN is_initial_membership

SET DEFAULT false;


ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN is_initial_membership

SET NOT NULL;


/* ============================================================================
   9. REMOVE OLD FIXED $10 CARD LEO CONSTRAINT
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

DROP CONSTRAINT IF EXISTS
  clr_monthly_allocations_cardleo_cents_check;


/* ============================================================================
   10. UPDATE DEFAULT MONTHLY RENEWAL VALUES

   Standalone renewal payments default to:
   $18 Card Leo
   $2 Founder Pool
   $0 referral commissions
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN cardleo_cents

SET DEFAULT 1800;


ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN direct_cents

SET DEFAULT 0;


ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN second_level_cents

SET DEFAULT 0;


ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN unallocated_referral_cents

SET DEFAULT 0;


ALTER TABLE public.clr_monthly_allocations

ALTER COLUMN pool_cents

SET DEFAULT 200;


/* ============================================================================
   11. CARD LEO ALLOCATION PROTECTION
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ADD CONSTRAINT
  clr_monthly_allocations_cardleo_cents_check

CHECK (

  (

    is_initial_membership = true

    AND cardleo_cents = 1000

  )

  OR

  (

    is_initial_membership = false

    AND cardleo_cents = 1800

  )

);


/* ============================================================================
   12. INITIAL MEMBERSHIP COMMISSION PROTECTION

   Initial membership payments allow up to:
   $7 direct referral
   $1 team referral

   Any missing or ineligible sponsor amount remains
   explicitly unallocated.
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ADD CONSTRAINT
  clr_initial_membership_allocation_v012_check

CHECK (

  NOT is_initial_membership

  OR

  (

    amount_cents = 2000

    AND cardleo_cents = 1000

    AND pool_cents = 200

    AND direct_cents IN (0, 700)

    AND second_level_cents IN (0, 100)

    AND unallocated_referral_cents =

      (

        700 - direct_cents

      )

      +

      (

        100 - second_level_cents

      )

  )

);


/* ============================================================================
   13. MONTHLY RENEWAL COMMISSION PROTECTION

   Renewals and missed membership months cannot generate
   direct or second-level referral commissions.
============================================================================ */

ALTER TABLE public.clr_monthly_allocations

ADD CONSTRAINT
  clr_monthly_renewal_allocation_v012_check

CHECK (

  is_initial_membership

  OR

  (

    amount_cents = 2000

    AND cardleo_cents = 1800

    AND pool_cents = 200

    AND direct_cents = 0

    AND second_level_cents = 0

    AND unallocated_referral_cents = 0

    AND direct_signup_id IS NULL

    AND second_level_signup_id IS NULL

  )

);


/* ============================================================================
   14. PREVENT MULTIPLE INITIAL MEMBERSHIP PAYMENTS

   A regular member can have only one recorded initial
   membership payment.

   Replayed provider events remain subject to the existing
   canonical payment identity verification.
============================================================================ */

CREATE UNIQUE INDEX IF NOT EXISTS
  clr_one_initial_membership_payment_v012_uidx

ON public.clr_payments (
  signup_id
)

WHERE payment_kind = 'initial_membership';


/* ============================================================================
   15. PREVENT MULTIPLE FIRST-MONTH ALLOCATIONS

   One initial membership allocation per recruited member.
============================================================================ */

CREATE UNIQUE INDEX IF NOT EXISTS
  clr_one_initial_allocation_per_member_v012_uidx

ON public.clr_monthly_allocations (
  signup_id
)

WHERE is_initial_membership = true;


/* ============================================================================
   16. VERIFY PAYMENT AND ALLOCATION RELATIONSHIP

   Prevent an ordinary renewal from being marked as an
   initial membership allocation.
============================================================================ */

CREATE OR REPLACE FUNCTION
  public.clr_validate_membership_allocation_v012()

RETURNS trigger

LANGUAGE plpgsql

SECURITY DEFINER

SET search_path = pg_catalog, public

AS $function$

DECLARE

  v_payment public.clr_payments%ROWTYPE;

BEGIN

  SELECT *

  INTO v_payment

  FROM public.clr_payments

  WHERE id = NEW.payment_id

  FOR KEY SHARE;


  IF NOT FOUND THEN

    RAISE EXCEPTION
      'CLR_ALLOCATION_PAYMENT_NOT_FOUND';

  END IF;


  IF v_payment.signup_id IS DISTINCT FROM
    NEW.signup_id
  THEN

    RAISE EXCEPTION
      'CLR_ALLOCATION_MEMBER_MISMATCH';

  END IF;


  IF v_payment.payment_kind IS NULL

    OR v_payment.payment_kind NOT IN (
      'initial_membership',
      'monthly',
      'arrears'
    )

  THEN

    RAISE EXCEPTION
      'CLR_INVALID_ALLOCATION_PAYMENT_KIND';

  END IF;


  IF NEW.is_initial_membership IS DISTINCT FROM
    (
      v_payment.payment_kind = 'initial_membership'
    )
  THEN

    RAISE EXCEPTION
      'CLR_ALLOCATION_PAYMENT_TYPE_MISMATCH';

  END IF;


  IF TG_OP = 'INSERT' THEN

    IF v_payment.status IS DISTINCT FROM 'paid'

      OR v_payment.refunded_cents IS DISTINCT FROM 0

    THEN

      RAISE EXCEPTION
        'CLR_ALLOCATION_REQUIRES_VALID_PAID_PAYMENT';

    END IF;

  END IF;


  IF v_payment.payment_kind = 'initial_membership' THEN

    IF v_payment.collected_cents IS DISTINCT FROM 4500

      OR v_payment.expected_cents IS DISTINCT FROM 4500

    THEN

      RAISE EXCEPTION
        'CLR_INVALID_INITIAL_MEMBERSHIP_TOTAL';

    END IF;


    IF NEW.billing_period_start IS DISTINCT FROM
      public.clr_initial_membership_period(
        v_payment.paid_at
      )
    THEN

      RAISE EXCEPTION
        'CLR_INVALID_INITIAL_MEMBERSHIP_PERIOD';

    END IF;

  END IF;


  IF v_payment.payment_kind = 'monthly' THEN

    IF v_payment.collected_cents IS DISTINCT FROM 2000

      OR v_payment.expected_cents IS DISTINCT FROM 2000

    THEN

      RAISE EXCEPTION
        'CLR_INVALID_MONTHLY_RENEWAL_TOTAL';

    END IF;

  END IF;


  IF v_payment.payment_kind = 'arrears' THEN

    IF v_payment.collected_cents IS NULL

      OR v_payment.collected_cents <= 0

      OR mod(
        v_payment.collected_cents,
        2000
      ) <> 0

      OR v_payment.expected_cents IS DISTINCT FROM
        v_payment.collected_cents

    THEN

      RAISE EXCEPTION
        'CLR_INVALID_ARREARS_PAYMENT_TOTAL';

    END IF;

  END IF;


  RETURN NEW;

END;

$function$;


/* ============================================================================
   17. RESTRICT VALIDATION FUNCTION ACCESS
============================================================================ */

REVOKE ALL

ON FUNCTION
  public.clr_validate_membership_allocation_v012()

FROM PUBLIC;


REVOKE ALL

ON FUNCTION
  public.clr_validate_membership_allocation_v012()

FROM anon, authenticated;


/* ============================================================================
   18. CREATE ALLOCATION VALIDATION TRIGGER
============================================================================ */

DROP TRIGGER IF EXISTS
  clr_membership_allocation_guard_v012

ON public.clr_monthly_allocations;


CREATE TRIGGER
  clr_membership_allocation_guard_v012

BEFORE INSERT OR UPDATE OF

  payment_id,

  signup_id,

  billing_period_start,

  is_initial_membership,

  direct_signup_id,

  second_level_signup_id,

  direct_cents,

  second_level_cents,

  pool_cents,

  cardleo_cents,

  unallocated_referral_cents

ON public.clr_monthly_allocations

FOR EACH ROW

EXECUTE FUNCTION
  public.clr_validate_membership_allocation_v012();


/* ============================================================================
   19. PROTECT DIRECT AND SECOND-LEVEL REWARD AWARDS

   Direct and second-level awards must reference a verified
   initial regular membership allocation.

   Recruitment bonuses and Founder pool awards continue
   through their existing procedures.
============================================================================ */

CREATE OR REPLACE FUNCTION
  public.clr_validate_referral_award_v012()

RETURNS trigger

LANGUAGE plpgsql

SECURITY DEFINER

SET search_path = pg_catalog, public

AS $function$

DECLARE

  v_allocation public.clr_monthly_allocations%ROWTYPE;

  v_payment public.clr_payments%ROWTYPE;

BEGIN

  IF NEW.award_kind NOT IN (
    'direct',
    'second_level'
  ) THEN

    RETURN NEW;

  END IF;


  IF NEW.allocation_id IS NULL THEN

    RAISE EXCEPTION
      'CLR_REFERRAL_ALLOCATION_REQUIRED';

  END IF;


  SELECT *

  INTO v_allocation

  FROM public.clr_monthly_allocations

  WHERE id = NEW.allocation_id

  FOR KEY SHARE;


  IF NOT FOUND THEN

    RAISE EXCEPTION
      'CLR_REFERRAL_ALLOCATION_NOT_FOUND';

  END IF;


  IF v_allocation.is_initial_membership
    IS DISTINCT FROM true
  THEN

    RAISE EXCEPTION
      'CLR_RECURRING_REFERRAL_AWARD_PROHIBITED';

  END IF;


  SELECT *

  INTO v_payment

  FROM public.clr_payments

  WHERE id = v_allocation.payment_id

  FOR KEY SHARE;


  IF NOT FOUND THEN

    RAISE EXCEPTION
      'CLR_REFERRAL_PAYMENT_NOT_FOUND';

  END IF;


  IF v_payment.payment_kind IS DISTINCT FROM
    'initial_membership'

    OR v_payment.collected_cents IS DISTINCT FROM
      4500

    OR v_payment.expected_cents IS DISTINCT FROM
      4500

    OR v_payment.signup_id IS DISTINCT FROM
      v_allocation.signup_id

  THEN

    RAISE EXCEPTION
      'CLR_REFERRAL_REQUIRES_INITIAL_MEMBERSHIP';

  END IF;


  IF TG_OP = 'INSERT' THEN

    IF v_payment.status IS DISTINCT FROM 'paid'

      OR v_payment.refunded_cents IS DISTINCT FROM 0

    THEN

      RAISE EXCEPTION
        'CLR_REFERRAL_REQUIRES_VALID_PAID_PAYMENT';

    END IF;

  END IF;


  IF NEW.award_kind = 'direct' THEN

    IF v_allocation.direct_signup_id IS NULL

      OR NEW.recipient_signup_id IS DISTINCT FROM
        v_allocation.direct_signup_id

      OR NEW.amount_cents IS DISTINCT FROM 700

      OR v_allocation.direct_cents IS DISTINCT FROM
        700

    THEN

      RAISE EXCEPTION
        'CLR_INVALID_ONE_TIME_DIRECT_REWARD';

    END IF;

  END IF;


  IF NEW.award_kind = 'second_level' THEN

    IF v_allocation.second_level_signup_id IS NULL

      OR NEW.recipient_signup_id IS DISTINCT FROM
        v_allocation.second_level_signup_id

      OR NEW.amount_cents IS DISTINCT FROM 100

      OR v_allocation.second_level_cents
        IS DISTINCT FROM 100

    THEN

      RAISE EXCEPTION
        'CLR_INVALID_ONE_TIME_TEAM_REWARD';

    END IF;

  END IF;


  RETURN NEW;

END;

$function$;


/* ============================================================================
   20. RESTRICT REFERRAL VALIDATION FUNCTION ACCESS
============================================================================ */

REVOKE ALL

ON FUNCTION
  public.clr_validate_referral_award_v012()

FROM PUBLIC;


REVOKE ALL

ON FUNCTION
  public.clr_validate_referral_award_v012()

FROM anon, authenticated;


/* ============================================================================
   21. CREATE REFERRAL AWARD VALIDATION TRIGGER
============================================================================ */

DROP TRIGGER IF EXISTS
  clr_referral_award_guard_v012

ON public.clr_reward_awards;


CREATE TRIGGER
  clr_referral_award_guard_v012

BEFORE INSERT OR UPDATE OF

  recipient_signup_id,

  award_kind,

  amount_cents,

  allocation_id

ON public.clr_reward_awards

FOR EACH ROW

EXECUTE FUNCTION
  public.clr_validate_referral_award_v012();


/* ============================================================================
   22. VERIFY EXISTING DUPLICATE AWARD PROTECTION

   Preserve the existing unique index that prevents multiple
   awards of the same kind against the same allocation.
============================================================================ */

DO $migration$
BEGIN

  IF NOT EXISTS (

    SELECT 1

    FROM pg_index i

    JOIN pg_class c
      ON c.oid = i.indexrelid

    WHERE c.oid = to_regclass(
      'public.clr_referral_award_once_uidx'
    )

    AND i.indrelid =
      'public.clr_reward_awards'::regclass

    AND i.indisunique

    AND i.indisvalid

  ) THEN

    RAISE EXCEPTION
      'CLR_EXISTING_REFERRAL_UNIQUE_INDEX_REQUIRED';

  END IF;

END;
$migration$;


/* ============================================================================
   23. UPDATE EXISTING MEMBERSHIP PAYMENT PROCEDURE

   Preserve the existing function signature, verification,
   payment identity checks and replay handling.

   Replace only the allocation and referral award loop.

   Existing procedure:
   public.clr_post_membership_payment
============================================================================ */

DO $migration$

DECLARE

  v_function_oid regprocedure;

  v_definition text;

  v_original_source text;

  v_updated_definition text;

  v_start_position integer;

  v_end_position integer;

  v_loop_marker text;

  v_new_loop text;

BEGIN

  v_function_oid := to_regprocedure(
    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
  );


  IF v_function_oid IS NULL THEN

    RAISE EXCEPTION
      'CLR_PAYMENT_PROCEDURE_NOT_FOUND';

  END IF;


  SELECT p.prosrc

  INTO v_original_source

  FROM pg_proc p

  WHERE p.oid = v_function_oid;


  IF md5(v_original_source) IS DISTINCT FROM
    'de4e2bc2e98ba6eef2544953d14219d7'
  THEN

    RAISE EXCEPTION
      'CLR_PAYMENT_PROCEDURE_SOURCE_CHANGED';

  END IF;


  SELECT pg_get_functiondef(
    v_function_oid
  )

  INTO v_definition;


  v_loop_marker :=
    'foreach v_day in array p_period_starts loop';


  v_start_position := position(
    v_loop_marker IN v_definition
  );


  IF v_start_position <= 0 THEN

    RAISE EXCEPTION
      'CLR_PAYMENT_ALLOCATION_LOOP_NOT_FOUND';

  END IF;


  IF position(

    v_loop_marker

    IN substring(
      v_definition
      FROM v_start_position + length(v_loop_marker)
    )

  ) > 0 THEN

    RAISE EXCEPTION
      'CLR_MULTIPLE_PAYMENT_LOOPS_REQUIRE_REVIEW';

  END IF;


  v_end_position := position(

    'end loop;'

    IN substring(
      v_definition
      FROM v_start_position
    )

  );


  IF v_end_position <= 0 THEN

    RAISE EXCEPTION
      'CLR_PAYMENT_ALLOCATION_LOOP_END_NOT_FOUND';

  END IF;


  v_end_position :=

    v_start_position

    + v_end_position

    - 1

    + length('end loop;');


  /* ========================================================================
     REPLACEMENT FINANCIAL PROCESSING LOOP
  ======================================================================== */

  v_new_loop := $replacement$

  /* CLR_ONE_TIME_REFERRALS_V012 */

  foreach v_day in array p_period_starts loop

    /* ----------------------------------------------------------------------
       INITIAL REGULAR MEMBERSHIP

       $45 total payment

       $25 activation fee
       $20 initial membership component
    ---------------------------------------------------------------------- */

    if p_payment_kind = 'initial_membership' then

      insert into public.clr_monthly_allocations (

        payment_id,

        signup_id,

        billing_period_start,

        attribution_state_code,

        is_initial_membership,

        direct_signup_id,

        second_level_signup_id,

        amount_cents,

        direct_cents,

        second_level_cents,

        pool_cents,

        cardleo_cents,

        unallocated_referral_cents

      )

      values (

        p.id,

        p_signup_id,

        v_day,

        v_state,

        true,

        v_direct_payee,

        v_second_payee,

        2000,

        case
          when v_direct_payee is null then 0
          else 700
        end,

        case
          when v_second_payee is null then 0
          else 100
        end,

        200,

        1000,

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


      /* --------------------------------------------------------------------
         ONE-TIME DIRECT AND TEAM REFERRAL AWARDS
      -------------------------------------------------------------------- */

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

        'allocation:'
          || v_allocation::text
          || ':'
          || kind,

        v_earned,

        case
          when v_release is not null
          then v_earned
        end,

        v_release

      from (

        values

          (
            v_direct_payee,
            'direct',
            700
          ),

          (
            v_second_payee,
            'second_level',
            100
          )

      ) x (
        payee,
        kind,
        cents
      )

      where payee is not null;


    /* ----------------------------------------------------------------------
       MONTHLY RENEWALS AND ARREARS

       Each qualifying $20 membership period:
       $18 Card Leo
       $2 Founder Pool
       $0 Referral Commissions
    ---------------------------------------------------------------------- */

    elsif p_payment_kind in (
      'monthly',
      'arrears'
    ) then

      insert into public.clr_monthly_allocations (

        payment_id,

        signup_id,

        billing_period_start,

        attribution_state_code,

        is_initial_membership,

        direct_signup_id,

        second_level_signup_id,

        amount_cents,

        direct_cents,

        second_level_cents,

        pool_cents,

        cardleo_cents,

        unallocated_referral_cents

      )

      values (

        p.id,

        p_signup_id,

        v_day,

        v_state,

        false,

        null,

        null,

        2000,

        0,

        0,

        200,

        1800,

        0

      )

      returning id into v_allocation;


      /*
       * No referral award is inserted for a renewal.
       * No referral award is inserted for a missed month.
       */

    else

      raise exception
        'CLR_UNSUPPORTED_ALLOCATION_PAYMENT_KIND';

    end if;

  end loop;

$replacement$;


  /* ========================================================================
     REBUILD EXISTING FUNCTION WITH NEW ALLOCATION LOOP
  ======================================================================== */

  v_updated_definition :=

    substring(

      v_definition

      FROM 1

      FOR v_start_position - 1

    )

    ||

    v_new_loop

    ||

    substring(

      v_definition

      FROM v_end_position

    );


  /* ========================================================================
     VERIFY UPDATED FUNCTION BEFORE INSTALLATION
  ======================================================================== */

  IF position(
    'CLR_ONE_TIME_REFERRALS_V012'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_UPDATED_PAYMENT_MARKER_MISSING';

  END IF;


  IF position(
    'clr_private_refresh_recruit'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_RECRUIT_REFRESH_WAS_REMOVED';

  END IF;


  IF position(
    'clr_award_recruitment_bonuses'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_BONUS_PROCESSING_WAS_REMOVED';

  END IF;


  IF position(
    'CLR_PAYMENT_PERIOD_REPLAY_CONFLICT'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_REPLAY_PROTECTION_WAS_REMOVED';

  END IF;


  IF position(
    'CLR_LIFETIME_FOUNDER_MUST_NOT_BE_CHARGED_REGULAR_FEES'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_FOUNDER_PAYMENT_PROTECTION_WAS_REMOVED';

  END IF;


  IF position(
    'CLR_INVALID_INITIAL_MEMBERSHIP_PAYMENT'
    IN v_updated_definition
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_INITIAL_PAYMENT_VALIDATION_WAS_REMOVED';

  END IF;


  /* ========================================================================
     INSTALL UPDATED PROCEDURE

     CREATE OR REPLACE preserves the existing function identity
     and explicit execution grants.
  ======================================================================== */

  EXECUTE v_updated_definition;

END;
$migration$;


/* ============================================================================
   24. DOCUMENT UPDATED DATABASE RULES
============================================================================ */

COMMENT ON COLUMN
  public.clr_monthly_allocations.is_initial_membership

IS
  'True only for the first $20 membership component of a verified $45 regular signup.';


COMMENT ON COLUMN
  public.clr_monthly_allocations.direct_cents

IS
  'One-time $7 direct commission on an eligible initial regular membership payment.';


COMMENT ON COLUMN
  public.clr_monthly_allocations.second_level_cents

IS
  'One-time $1 second-level commission on an eligible initial regular membership payment.';


COMMENT ON COLUMN
  public.clr_monthly_allocations.pool_cents

IS
  '$2 Founder Pool contribution for each qualifying $20 membership period.';


COMMENT ON COLUMN
  public.clr_monthly_allocations.cardleo_cents

IS
  '$10 from the first membership month and $18 from each subsequent membership month.';


COMMENT ON COLUMN
  public.clr_monthly_allocations.unallocated_referral_cents

IS
  'Unallocated initial referral amounts for missing or ineligible sponsors. Zero on renewals.';


/* ============================================================================
   25. FINAL MIGRATION VALIDATION
============================================================================ */

DO $migration$

DECLARE

  v_source text;

BEGIN

  SELECT p.prosrc

  INTO v_source

  FROM pg_proc p

  WHERE p.oid = to_regprocedure(
    'public.clr_post_membership_payment(uuid,text,bigint,text,boolean,text,text,text,timestamp with time zone,date[])'
  );


  IF v_source IS NULL THEN

    RAISE EXCEPTION
      'CLR_FINAL_PAYMENT_FUNCTION_MISSING';

  END IF;


  IF position(
    'CLR_ONE_TIME_REFERRALS_V012'
    IN v_source
  ) <= 0 THEN

    RAISE EXCEPTION
      'CLR_FINAL_ONE_TIME_REFERRAL_RULE_MISSING';

  END IF;


  IF NOT EXISTS (

    SELECT 1

    FROM information_schema.columns

    WHERE table_schema = 'public'

      AND table_name = 'clr_monthly_allocations'

      AND column_name = 'is_initial_membership'

      AND is_nullable = 'NO'

  ) THEN

    RAISE EXCEPTION
      'CLR_FINAL_INITIAL_ALLOCATION_COLUMN_MISSING';

  END IF;


  IF to_regclass(
    'public.clr_one_initial_membership_payment_v012_uidx'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_FINAL_INITIAL_PAYMENT_INDEX_MISSING';

  END IF;


  IF to_regclass(
    'public.clr_one_initial_allocation_per_member_v012_uidx'
  ) IS NULL THEN

    RAISE EXCEPTION
      'CLR_FINAL_INITIAL_ALLOCATION_INDEX_MISSING';

  END IF;


  IF NOT EXISTS (

    SELECT 1

    FROM pg_trigger

    WHERE tgrelid =
      'public.clr_monthly_allocations'::regclass

      AND tgname =
        'clr_membership_allocation_guard_v012'

      AND NOT tgisinternal

      AND tgenabled <> 'D'

  ) THEN

    RAISE EXCEPTION
      'CLR_FINAL_ALLOCATION_TRIGGER_MISSING';

  END IF;


  IF NOT EXISTS (

    SELECT 1

    FROM pg_trigger

    WHERE tgrelid =
      'public.clr_reward_awards'::regclass

      AND tgname =
        'clr_referral_award_guard_v012'

      AND NOT tgisinternal

      AND tgenabled <> 'D'

  ) THEN

    RAISE EXCEPTION
      'CLR_FINAL_REWARD_TRIGGER_MISSING';

  END IF;


  IF EXISTS (

    SELECT 1

    FROM public.clr_monthly_allocations

    WHERE NOT is_initial_membership

      AND (

        direct_cents <> 0

        OR second_level_cents <> 0

        OR pool_cents <> 200

        OR cardleo_cents <> 1800

        OR unallocated_referral_cents <> 0

      )

  ) THEN

    RAISE EXCEPTION
      'CLR_FINAL_INVALID_RENEWAL_ALLOCATION';

  END IF;


  IF EXISTS (

    SELECT 1

    FROM public.clr_reward_awards r

    JOIN public.clr_monthly_allocations a
      ON a.id = r.allocation_id

    WHERE r.award_kind IN (
      'direct',
      'second_level'
    )

    AND NOT a.is_initial_membership

  ) THEN

    RAISE EXCEPTION
      'CLR_FINAL_RECURRING_REFERRAL_AWARD_DETECTED';

  END IF;


  RAISE NOTICE
    'CARD LEO MIGRATION 012 VALIDATION COMPLETE';

END;
$migration$;


/* ============================================================================
   26. COMPLETE MIGRATION
============================================================================ */

COMMIT;


/* ============================================================================
   27. RETURN INSTALLATION STATUS
============================================================================ */

SELECT

  '012_one_time_referral_commissions'
    AS migration,

  'INSTALLED'
    AS migration_status,

  4500
    AS initial_payment_cents,

  2500
    AS activation_fee_cents,

  2000
    AS first_month_cents,

  700
    AS initial_direct_commission_cents,

  100
    AS initial_team_commission_cents,

  200
    AS initial_founder_pool_cents,

  3500
    AS initial_cardleo_total_cents,

  2000
    AS renewal_payment_cents,

  0
    AS renewal_direct_commission_cents,

  0
    AS renewal_team_commission_cents,

  200
    AS renewal_founder_pool_cents,

  1800
    AS renewal_cardleo_cents,

  100000
    AS founder_purchase_cents,

  0
    AS founder_referral_commission_cents,

  true
    AS one_time_referral_rules,

  true
    AS founder_program_preserved,

  now()
    AS installed_at;