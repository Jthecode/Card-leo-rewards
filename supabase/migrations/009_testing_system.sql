-- ============================================================
-- CARD LEO REWARDS
-- FILE 112 — ADMIN TESTING SYSTEM
-- ============================================================
--
-- File: supabase/migrations/009_testing_system.sql
--
-- Includes:
--   Testing configuration
--   Testing scenarios
--   Test member registration
--   Test event history
--   Simulated transaction tracking
--   Administrator access restrictions
--   Duplicate request protection
--   Staging environment safeguards
--
-- ============================================================

BEGIN;

-- ============================================================
-- 1. TESTING CONFIGURATION
-- ============================================================

CREATE TABLE IF NOT EXISTS public.clr_testing_configuration (
    id SMALLINT PRIMARY KEY DEFAULT 1
        CHECK (id = 1),

    enabled BOOLEAN NOT NULL DEFAULT FALSE,

    project_reference TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT clr_testing_configuration_project_check
        CHECK (
            NOT enabled
            OR NULLIF(BTRIM(project_reference), '') IS NOT NULL
        )
);

INSERT INTO public.clr_testing_configuration (
    id
)
VALUES (
    1
)
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- 2. TESTING SCENARIOS
-- ============================================================
--
-- Each scenario represents an independent test exercise.
--
-- Examples:
--   Referral Chain Test
--   50 Member Test
--   Founder Membership Test
--   Recruitment Bonus Test
--   Failed Payment Test
--
-- ============================================================

CREATE TABLE IF NOT EXISTS public.clr_testing_scenarios (
    id UUID PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),

    name TEXT NOT NULL
        CHECK (
            CHAR_LENGTH(BTRIM(name))
            BETWEEN 1 AND 150
        ),

    created_by_auth_user_id UUID NOT NULL,

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (
            status IN (
                'active',
                'archived'
            )
        ),

    simulated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    archived_at TIMESTAMPTZ,

    CONSTRAINT clr_testing_scenario_archive_check
        CHECK (
            (status = 'archived')
            =
            (archived_at IS NOT NULL)
        )
);

-- ============================================================
-- 3. REGISTER TEST MEMBERS
-- ============================================================
--
-- Test members connect to the signups table within the
-- dedicated staging database.
--
-- This allows later files to use the existing member portal,
-- login system, referral engine and rewards infrastructure.
--
-- ============================================================

CREATE TABLE IF NOT EXISTS public.clr_testing_members (
    scenario_id UUID NOT NULL
        REFERENCES public.clr_testing_scenarios(id),

    signup_id UUID NOT NULL
        REFERENCES public.signups(id),

    slot_number INTEGER NOT NULL
        CHECK (
            slot_number BETWEEN 1 AND 500
        ),

    created_by_auth_user_id UUID NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (
        scenario_id,
        signup_id
    ),

    CONSTRAINT clr_testing_members_signup_unique
        UNIQUE (
            signup_id
        ),

    CONSTRAINT clr_testing_members_slot_unique
        UNIQUE (
            scenario_id,
            slot_number
        )
);

-- ============================================================
-- 4. TESTING EVENTS
-- ============================================================
--
-- Tracks each testing action and its outcome.
--
-- A request key can only be used once within a scenario.
-- This supports idempotent processing in the testing APIs.
--
-- ============================================================

CREATE TABLE IF NOT EXISTS public.clr_testing_events (
    id UUID PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),

    scenario_id UUID NOT NULL
        REFERENCES public.clr_testing_scenarios(id),

    actor_auth_user_id UUID NOT NULL,

    signup_id UUID,

    request_key UUID NOT NULL,

    event_type TEXT NOT NULL
        CHECK (
            event_type IN (
                'create_member',
                'link_referral',
                'enrollment_payment',
                'monthly_payment',
                'failed_payment',
                'reactivation',
                'founder_payment',
                'advance_clock',
                'payout_check',
                'payout_simulation',
                'pool_close',
                'archive_scenario'
            )
        ),

    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (
            status IN (
                'queued',
                'running',
                'succeeded',
                'failed'
            )
        ),

    input JSONB NOT NULL DEFAULT '{}'::JSONB,

    result JSONB NOT NULL DEFAULT '{}'::JSONB,

    error_code TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    finished_at TIMESTAMPTZ,

    CONSTRAINT clr_testing_events_request_unique
        UNIQUE (
            scenario_id,
            request_key
        ),

    CONSTRAINT clr_testing_events_member_reference
        FOREIGN KEY (
            scenario_id,
            signup_id
        )
        REFERENCES public.clr_testing_members (
            scenario_id,
            signup_id
        ),

    CONSTRAINT clr_testing_events_input_check
        CHECK (
            JSONB_TYPEOF(input) = 'object'
        ),

    CONSTRAINT clr_testing_events_result_check
        CHECK (
            JSONB_TYPEOF(result) = 'object'
        ),

    CONSTRAINT clr_testing_events_completion_check
        CHECK (
            (status IN ('succeeded', 'failed'))
            =
            (finished_at IS NOT NULL)
        ),

    CONSTRAINT clr_testing_events_failure_check
        CHECK (
            status <> 'failed'
            OR error_code IS NOT NULL
        )
);

-- ============================================================
-- 5. PERFORMANCE INDEXES
-- ============================================================

CREATE INDEX IF NOT EXISTS clr_testing_scenarios_owner_idx
ON public.clr_testing_scenarios (
    created_by_auth_user_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS clr_testing_events_scenario_idx
ON public.clr_testing_events (
    scenario_id,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS clr_testing_events_member_idx
ON public.clr_testing_events (
    scenario_id,
    signup_id
);

-- ============================================================
-- 6. TESTING ENVIRONMENT VERIFICATION
-- ============================================================
--
-- Testing writes require:
--
--   Testing configuration enabled
--   Stripe test mode expected
--   Real payouts disabled
--
-- The configuration defaults to disabled.
--
-- ============================================================

CREATE OR REPLACE FUNCTION
    public.clr_testing_require_enabled()

RETURNS TRIGGER

LANGUAGE PLPGSQL

SET search_path = pg_catalog, public

AS $testing_guard$

BEGIN

    IF NOT EXISTS (

        SELECT 1

        FROM public.clr_testing_configuration AS c

        CROSS JOIN public.clr_program_configuration AS p

        WHERE c.id = 1

          AND c.enabled = TRUE

          AND p.id = 1

          AND p.expected_stripe_livemode = FALSE

          AND p.payouts_enabled = FALSE

    ) THEN

        RAISE EXCEPTION
            'TESTING_ENVIRONMENT_DISABLED';

    END IF;

    RETURN NEW;

END;

$testing_guard$;

-- ============================================================
-- 7. TESTING SCENARIO PROTECTION
-- ============================================================

DROP TRIGGER IF EXISTS
    clr_testing_scenarios_guard
ON public.clr_testing_scenarios;

CREATE TRIGGER clr_testing_scenarios_guard

BEFORE INSERT OR UPDATE
ON public.clr_testing_scenarios

FOR EACH ROW

EXECUTE FUNCTION
    public.clr_testing_require_enabled();

-- ============================================================
-- 8. TESTING MEMBER PROTECTION
-- ============================================================

DROP TRIGGER IF EXISTS
    clr_testing_members_guard
ON public.clr_testing_members;

CREATE TRIGGER clr_testing_members_guard

BEFORE INSERT OR UPDATE
ON public.clr_testing_members

FOR EACH ROW

EXECUTE FUNCTION
    public.clr_testing_require_enabled();

-- ============================================================
-- 9. TESTING EVENT PROTECTION
-- ============================================================

DROP TRIGGER IF EXISTS
    clr_testing_events_guard
ON public.clr_testing_events;

CREATE TRIGGER clr_testing_events_guard

BEFORE INSERT OR UPDATE
ON public.clr_testing_events

FOR EACH ROW

EXECUTE FUNCTION
    public.clr_testing_require_enabled();

-- ============================================================
-- 10. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.clr_testing_configuration
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.clr_testing_scenarios
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.clr_testing_members
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.clr_testing_events
ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 11. REMOVE DIRECT CLIENT ACCESS
-- ============================================================

REVOKE ALL ON TABLE

    public.clr_testing_configuration,

    public.clr_testing_scenarios,

    public.clr_testing_members,

    public.clr_testing_events

FROM

    PUBLIC,

    anon,

    authenticated,

    service_role;

-- ============================================================
-- 12. SERVER-SIDE PERMISSIONS
-- ============================================================

GRANT SELECT
ON public.clr_testing_configuration
TO service_role;

GRANT SELECT, INSERT, UPDATE
ON public.clr_testing_scenarios
TO service_role;

GRANT SELECT, INSERT
ON public.clr_testing_members
TO service_role;

GRANT SELECT, INSERT, UPDATE
ON public.clr_testing_events
TO service_role;

-- ============================================================
-- 13. FUNCTION PERMISSIONS
-- ============================================================

REVOKE ALL
ON FUNCTION public.clr_testing_require_enabled()
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE
ON FUNCTION public.clr_testing_require_enabled()
TO service_role;

-- ============================================================
-- 14. COMPLETE MIGRATION
-- ============================================================

COMMIT;

-- ============================================================
-- 15. VERIFY TESTING CONFIGURATION
-- ============================================================

SELECT

    id,

    enabled,

    project_reference

FROM public.clr_testing_configuration

WHERE id = 1;