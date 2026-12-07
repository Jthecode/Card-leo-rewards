/**
 * ============================================================
 * CARD LEO REWARDS
 * FILE 124 — ADMIN FINANCIAL TESTER
 * ============================================================
 *
 * File:
 * api/admin/financial-tester.js
 *
 * GET /api/admin/financial-tester
 *
 * Includes:
 * - Administrator authentication
 * - Financial configuration diagnostics
 * - Database connectivity checks
 * - Stripe test-mode price verification
 * - Financial scenario calculations
 * - Interactive Testing Center discovery
 * - Testing environment validation
 * - Test member management endpoints
 * - Referral simulation endpoints
 * - Payment and membership simulation
 * - Payout and founder pool simulation
 *
 * ============================================================
 */

import sourceReview from
  "../../lib/financial-source-review.js";

import {
  runFinancialScenarios,
  OWNER_DECISIONS,
  CONFIRMED_OWNER_RULES,
} from "../../lib/financial-test-scenarios.js";

import {
  createAdminAuth,
  createTestingAdminAuth,
  AdminAuthError,
  ADMIN_PERMISSION_GROUPS,
} from "../../lib/admin-auth.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  TestingConfigurationError,
} from "../../lib/testing-config.js";

import {
  adminRateLimit,
} from "../../lib/rate-limit.js";

// ============================================================
// FINANCIAL DATABASE TABLES
// ============================================================

const TABLES = Object.freeze([
  "signups",
  "clr_program_configuration",
  "clr_founder_seats",
  "clr_founder_reservations",
  "clr_founder_memberships",
  "clr_referral_links",
  "clr_payments",
  "clr_monthly_allocations",
  "clr_recruit_qualifications",
  "clr_reward_awards",
  "clr_pool_periods",
  "clr_pool_state_distributions",
  "clr_financial_adjustments",
  "clr_payout_batches",
  "clr_payout_items",
  "clr_payout_attempts",
  "clr_financial_test_runs",
]);

// ============================================================
// FINANCIAL CONFIGURATION COLUMNS
// ============================================================

const CONFIG_COLUMNS = [
  "id",
  "rules_version",
  "financial_processing_enabled",
  "payouts_enabled",
  "expected_stripe_livemode",
  "pool_payout_interval_months",
  "first_pool_period_start",
  "payout_timezone",
  "cross_state_pool_allocation",
  "recruit_qualification_policy",
  "missing_sponsor_allocation_policy",
  "hold_start_policy",
  "approved_at",
].join(",");

// ============================================================
// ADMINISTRATOR PERMISSIONS
// ============================================================

const REQUIRED =
  ADMIN_PERMISSION_GROUPS.FINANCIAL_TESTING;

const INTERACTIVE_REQUIRED =
  ADMIN_PERMISSION_GROUPS.INTERACTIVE_TESTING;

// ============================================================
// FILE 124 — INTERACTIVE TESTING ENDPOINTS
// ============================================================

const TESTING_ENDPOINTS = Object.freeze({
  members:
    "/api/admin/testing-members",

  referrals:
    "/api/admin/testing-referrals",

  payments:
    "/api/admin/testing-payments",

  memberships:
    "/api/admin/testing-memberships",

  payouts:
    "/api/admin/testing-payouts",

  reset:
    "/api/admin/testing-reset",
});

// ============================================================
// STRIPE VALIDATION
// ============================================================

const PRICE_ID =
  /^price_[A-Za-z0-9]{1,128}$/;

const TEST_KEY =
  /^(sk|rk)_test_[A-Za-z0-9_]{4,}$/;

// ============================================================
// VERIFICATION STATUS
// ============================================================

const proof = () => ({
  readyForProduction: false,

  productionVerified: false,

  providerVerified: false,

  databaseVerified: false,

  stripeSandboxExecuted: false,

  realPaymentsExecuted: false,
});

// ============================================================
// CREATE DIAGNOSTIC CHECK
// ============================================================

const rowCheck = (
  id,
  title,
  status,
  scope,
  evidence,
  action
) => ({
  id,
  title,
  status,
  scope,
  evidence,

  ...(action ? { action } : {}),
});

// ============================================================
// VALIDATE CONFIGURATION OBJECT
// ============================================================

const configuredObject = (value) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0;

// ============================================================
// CREATE FINANCIAL TESTER HANDLER
// ============================================================

export function createFinancialTesterHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getStripe = async (key) => {
    const {
      default: Stripe,
    } = await import("stripe");

    return new Stripe(key, {
      timeout: 5000,
      maxNetworkRetries: 0,
    });
  },

  authenticate = null,

  authenticateInteractive = null,

  rateLimit = adminRateLimit,

  timeoutMs = 5000,

  now = () => Date.now(),
} = {}) {

  // ==========================================================
  // VALIDATE REQUEST TIMEOUT
  // ==========================================================

  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 10000
  ) {
    throw new TypeError(
      "timeoutMs must be an integer between 1 and 10000."
    );
  }

  // ==========================================================
  // STANDARD ADMINISTRATOR AUTHORIZATION
  // ==========================================================

  const authorize =
    authenticate ||

    createAdminAuth({
      env,

      getClient,

      timeoutMs,
    }).authenticateAdmin;

  // ==========================================================
  // INTERACTIVE TESTING AUTHORIZATION
  // ==========================================================

  const authorizeInteractive =
    authenticateInteractive ||

    createTestingAdminAuth({
      env,

      timeoutMs,
    });

  // ==========================================================
  // FILE 124 — VERIFY INTERACTIVE TESTING ENVIRONMENT
  // ==========================================================

  async function interactiveTesting(
    req,
    admin
  ) {
    const base = {
      enabled:
        env.CARDLEO_TESTING_ENABLED ===
          "true",

      ready:
        false,

      simulated:
        true,

      maxBatchMembers:
        50,

      maxScenarioMembers:
        500,

      maxFinancialEvents:
        500,

      endpoints:
        TESTING_ENDPOINTS,
    };

    // ========================================================
    // TESTING DISABLED
    // ========================================================

    if (!base.enabled) {
      return {
        ...base,

        status:
          "DISABLED",

        code:
          "TESTING_DISABLED",
      };
    }

    // ========================================================
    // VERIFY ALL INTERACTIVE TESTING PERMISSIONS
    // ========================================================

    if (
      admin.isSuperAdmin !== true &&

      !INTERACTIVE_REQUIRED.every(
        (key) =>
          admin.permissions?.[key] === true
      )
    ) {
      return {
        ...base,

        status:
          "FORBIDDEN",

        code:
          "ADMIN_PERMISSION_REQUIRED",
      };
    }

    // ========================================================
    // VERIFY DEDICATED STAGING DATABASE
    // ========================================================

    try {
      const verified =
        await bounded(
          authorizeInteractive(req)
        );

      if (
        !verified?.admin?.userId ||

        verified.admin.userId !==
          admin.id ||

        !verified.configuration ||

        !verified.client
      ) {
        return {
          ...base,

          status:
            "FORBIDDEN",

          code:
            "ADMIN_PERMISSION_REQUIRED",
        };
      }

      // ======================================================
      // TESTING CONFIGURATION VERIFIED
      // ======================================================

      return {
        ...base,

        ready:
          true,

        status:
          "READY",

        code:
          "TESTING_CONFIGURATION_VERIFIED",
      };
    } catch (cause) {
      // ======================================================
      // SAFE TESTING CONFIGURATION ERROR
      // ======================================================

      const code =
        cause instanceof TestingConfigurationError

          ? cause.code

          : cause instanceof AdminAuthError &&
            cause.status === 403

            ? "ADMIN_PERMISSION_REQUIRED"

            : "TESTING_VERIFICATION_UNAVAILABLE";

      return {
        ...base,

        status:
          code === "ADMIN_PERMISSION_REQUIRED"

            ? "FORBIDDEN"

            : "BLOCKED",

        code,
      };
    }
  }

  // ==========================================================
  // BOUNDED ASYNCHRONOUS OPERATION
  // ==========================================================

  async function bounded(operation) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(operation),

        new Promise(
          (_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    "DIAGNOSTIC_TIMEOUT"
                  )
                ),

              timeoutMs
            );
          }
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  // ==========================================================
  // READ DATABASE QUERY
  // ==========================================================

  async function read(query) {
    const result =
      await bounded(
        query.abortSignal(
          AbortSignal.timeout(
            timeoutMs
          )
        )
      );

    if (
      !result ||
      result.error
    ) {
      throw new Error(
        "DIAGNOSTIC_READ_FAILED"
      );
    }

    return result.data;
  }

  // ==========================================================
  // DATABASE TABLE CONNECTIVITY CHECKS
  // ==========================================================

  async function tableChecks(client) {
    return Promise.all(
      TABLES.map(async (table) => {
        try {
          await read(
            client
              .from(table)
              .select("*", {
                head: true,
              })
              .limit(0)
          );

          return rowCheck(
            `db-${table}`,

            `${table} readable`,

            "PASS",

            "connectivity_only",

            "Read-only access succeeded. Column completeness, RLS enforcement, constraints, contents and financial accuracy were not verified."
          );
        } catch {
          return rowCheck(
            `db-${table}`,

            `${table} readable`,

            "FAIL",

            "connectivity_only",

            "Table access failed or timed out. No database error details are returned.",

            "Check migrations, service configuration and database availability."
          );
        }
      })
    );
  }

  // ==========================================================
  // FINANCIAL CONFIGURATION DIAGNOSTICS
  // ==========================================================

  async function configurationChecks(
    client
  ) {
    let row;

    try {
      row = await read(
        client
          .from(
            "clr_program_configuration"
          )
          .select(CONFIG_COLUMNS)
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        row?.id !== 1 ||

        typeof row.financial_processing_enabled !==
          "boolean" ||

        typeof row.payouts_enabled !==
          "boolean" ||

        ![
          null,
          true,
          false,
        ].includes(
          row.expected_stripe_livemode
        )
      ) {
        throw new Error(
          "INVALID_CONFIG"
        );
      }
    } catch {
      return {
        available:
          false,

        financialProcessingEnabled:
          null,

        payoutsEnabled:
          null,

        expectedStripeLivemode:
          null,

        checks: [
          rowCheck(
            "configuration",

            "Financial configuration",

            "FAIL",

            "configuration_only",

            "The singleton configuration could not be verified. No settings were changed."
          ),
        ],
      };
    }

    const checks = [];

    const check = (
      id,
      title,
      valid,
      yes,
      no
    ) =>
      checks.push(
        rowCheck(
          id,

          title,

          valid
            ? "PASS"
            : "BLOCKED",

          "configuration_only",

          valid
            ? yes
            : no
        )
      );

    // ========================================================
    // VERIFY FINANCIAL RULES VERSION
    // ========================================================

    check(
      "rules-version",

      "Database rules version matches File 1",

      row.rules_version ===
        PROGRAM_RULES.version,

      "Stored rules version matches the bundled rules. This does not verify procedure behavior.",

      "Stored rules version differs from the bundled rules or is missing. Review migrations."
    );

    // ========================================================
    // THREE-MONTH FOUNDER POOL
    // ========================================================

    check(
      "pool-interval",

      "Stored pool interval is three months",

      row.pool_payout_interval_months === 3,

      "Stored interval is three months; no period was closed.",

      "The stored pool interval is not three months."
    );

    // ========================================================
    // STRIPE OPERATING MODE
    // ========================================================

    check(
      "expected-mode",

      "Database expects Stripe test mode",

      row.expected_stripe_livemode === false,

      "Stored expected mode is test. No checkout or webhook was executed.",

      "Expected Stripe mode is unset or live. This tester will not use live Stripe keys."
    );

    // ========================================================
    // VERIFY RECORDED FINANCIAL POLICIES
    // ========================================================

    const policyFields = [
      [
        "cross_state_pool_allocation",

        "Cross-state pool policy recorded",
      ],

      [
        "recruit_qualification_policy",

        "Recruit qualification policy recorded",
      ],

      [
        "missing_sponsor_allocation_policy",

        "Missing-sponsor policy recorded",
      ],

      [
        "hold_start_policy",

        "Hold-start policy recorded",
      ],
    ];

    for (
      const [field, title]
      of policyFields
    ) {
      check(
        `config-${field}`,

        title,

        configuredObject(
          row[field]
        ),

        "A nonempty configuration object exists. Its correctness and owner approval are not verified.",

        "A required policy object is missing or empty. Test assumptions do not supply live policy."
      );
    }

    // ========================================================
    // VERIFY FOUNDER POOL START DATE
    // ========================================================

    const date =
      row.first_pool_period_start;

    const validDate =
      typeof date === "string" &&

      /^20\d{2}-\d{2}-01$/.test(date) &&

      Number.isFinite(
        Date.parse(
          `${date}T00:00:00.000Z`
        )
      ) &&

      new Date(
        `${date}T00:00:00.000Z`
      )
        .toISOString()
        .slice(0, 10) === date;

    check(
      "pool-anchor",

      "Pool start month recorded",

      validDate,

      "A valid first-of-month date is stored. Owner approval and scheduling are not verified.",

      "A valid first-of-month pool start date is required."
    );

    // ========================================================
    // VERIFY PAYOUT TIMEZONE
    // ========================================================

    let validTimezone = false;

    try {
      if (
        typeof row.payout_timezone === "string" &&

        row.payout_timezone.length <= 100
      ) {
        new Intl.DateTimeFormat(
          "en-US",

          {
            timeZone:
              row.payout_timezone,
          }
        ).format(0);

        validTimezone = true;
      }
    } catch {
      // Unknown timezone remains blocked.
    }

    check(
      "payout-timezone",

      "Payout timezone recorded",

      validTimezone,

      "The stored timezone is recognized by this runtime; database timezone behavior is not verified.",

      "A recognized payout timezone must be configured."
    );

    // ========================================================
    // VERIFY OWNER POLICY APPROVAL
    // ========================================================

    checks.push(
      rowCheck(
        "policy-approval",

        "Live policy approval",

        "NOT_VERIFIED",

        "configuration_only",

        "Configuration presence and timestamps cannot prove owner approval. Review the decisions and deployed procedures separately."
      )
    );

    // ========================================================
    // RETURN CONFIGURATION RESULTS
    // ========================================================

    return {
      available:
        true,

      financialProcessingEnabled:
        row.financial_processing_enabled,

      payoutsEnabled:
        row.payouts_enabled,

      expectedStripeLivemode:
        row.expected_stripe_livemode,

      settingsChanged:
        false,

      checks,
    };
  }

  // ==========================================================
  // STRIPE TEST-MODE PRICE VERIFICATION
  // ==========================================================

  async function priceChecks() {
    const key =
      typeof env.STRIPE_SECRET_KEY ===
        "string"

        ? env.STRIPE_SECRET_KEY

        : "";

    // ========================================================
    // REQUIRE STRIPE SANDBOX KEY
    // ========================================================

    if (!TEST_KEY.test(key)) {
      return [
        rowCheck(
          "stripe-sandbox",

          "Stripe sandbox prices",

          "NOT_RUN",

          "sandbox_configuration",

          "A test-mode Stripe key is required. Live keys are never used by this tester."
        ),
      ];
    }

    // ========================================================
    // EXPECTED MEMBERSHIP PRICES
    // ========================================================

    const specs = [
      [
        "enrollment",

        env.CARDLEO_ACTIVATION_PRICE_ID,

        PROGRAM_RULES.regular.enrollmentCents,

        false,
      ],

      [
        "monthly",

        env.CARDLEO_MONTHLY_PRICE_ID,

        PROGRAM_RULES.regular.monthlyCents,

        true,
      ],

      [
        "founder",

        env.CARDLEO_FOUNDER_PRICE_ID,

        PROGRAM_RULES.founder.purchaseCents,

        false,
      ],
    ];

    // ========================================================
    // INITIALIZE STRIPE
    // ========================================================

    let stripe;

    if (
      specs.some(
        ([, id]) =>
          typeof id === "string" &&
          PRICE_ID.test(id)
      )
    ) {
      try {
        stripe =
          await bounded(
            getStripe(key)
          );
      } catch {
        stripe = null;
      }
    }

    // ========================================================
    // VERIFY STRIPE PRICES
    // ========================================================

    return Promise.all(
      specs.map(
        async ([
          id,
          priceId,
          cents,
          recurring,
        ]) => {
          const title =
            `${id} price`;

          if (
            typeof priceId !== "string" ||

            !PRICE_ID.test(priceId)
          ) {
            return rowCheck(
              id,

              title,

              "FAIL",

              "sandbox_configuration",

              "A valid Stripe price ID is not configured."
            );
          }

          try {
            const price =
              await bounded(
                stripe.prices.retrieve(
                  priceId
                )
              );

            const matches =
              price.id === priceId &&

              price.livemode === false &&

              price.active === true &&

              price.currency === "usd" &&

              price.unit_amount === cents &&

              price.billing_scheme ===
                "per_unit" &&

              price.type ===
                (
                  recurring

                    ? "recurring"

                    : "one_time"
                ) &&

              (
                recurring

                  ? price.recurring?.interval ===
                      "month" &&

                    price.recurring?.interval_count === 1

                  : price.recurring === null
              );

            return rowCheck(
              id,

              title,

              matches
                ? "PASS"
                : "FAIL",

              "sandbox_configuration",

              matches

                ? "Retrieved test price matches amount, USD, active status and recurrence. No charge was made."

                : "Retrieved price does not match the required identity, test mode, amount, USD, active status or recurrence."
            );
          } catch {
            return rowCheck(
              id,

              title,

              "FAIL",

              "sandbox_configuration",

              "Test price lookup failed or timed out. Check account, key and price configuration."
            );
          }
        }
      )
    );
  }

  // ==========================================================
  // MAIN ADMIN FINANCIAL TESTER HANDLER
  // ==========================================================

  return async function handler(
    req,
    res
  ) {

    // ========================================================
    // RESPONSE HEADERS
    // ========================================================

    res.setHeader(
      "Cache-Control",

      "private, no-store"
    );

    res.setHeader(
      "CDN-Cache-Control",

      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",

      "no-store"
    );

    res.setHeader(
      "Vary",

      "Authorization"
    );

    res.setHeader(
      "X-Robots-Tag",

      "noindex, nofollow"
    );

    const send = (
      status,
      body
    ) =>
      res.status(status).json({
        ...body,

        ...proof(),
      });

    // ========================================================
    // VERIFY FINANCIAL TESTER ENABLED
    // ========================================================

    if (
      env.CARDLEO_FINANCIAL_TESTER_ENABLED !==
        "true"
    ) {
      return send(404, {
        ok: false,

        success: false,

        code: "NOT_FOUND",
      });
    }

    // ========================================================
    // HTTP METHOD VALIDATION
    // ========================================================

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",

        "GET"
      );

      return send(405, {
        ok: false,

        success: false,

        code: "METHOD_NOT_ALLOWED",
      });
    }

    try {
      // ======================================================
      // RATE LIMIT PROTECTION
      // ======================================================

      if (
        rateLimit(req, res)?.allowed === false
      ) {
        return send(429, {
          ok: false,

          success: false,

          code: "ADMIN_RATE_LIMITED",
        });
      }

      // ======================================================
      // VERIFY ADMINISTRATOR AUTHORIZATION
      // ======================================================

      const admin =
        await bounded(
          authorize(req, {
            requiredPermissions:
              REQUIRED,
          })
        );

      if (
        !admin?.id ||

        (
          admin.isSuperAdmin !== true &&

          !REQUIRED.every(
            (permission) =>
              admin.permissions?.[
                permission
              ] === true
          )
        )
      ) {
        return send(403, {
          ok: false,

          success: false,

          code: "ADMIN_PERMISSION_REQUIRED",
        });
      }

      // ======================================================
      // VALIDATE QUERY
      // ======================================================

      if (
        req.query &&

        Object.keys(req.query).length
      ) {
        return send(400, {
          ok: false,

          success: false,

          code: "INVALID_DIAGNOSTIC_QUERY",
        });
      }

      // ======================================================
      // INITIALIZE DATABASE
      // ======================================================

      const client =
        await bounded(
          getClient()
        );

      // ======================================================
      // EXECUTE FINANCIAL AND TESTING DIAGNOSTICS
      // ======================================================

      const [
        database,

        configuration,

        stripeChecks,

        interactive,
      ] = await Promise.all([
        tableChecks(client),

        configurationChecks(client),

        priceChecks(),

        interactiveTesting(
          req,
          admin
        ),
      ]);

      // ======================================================
      // EXECUTE FINANCIAL MODEL SCENARIOS
      // ======================================================

      const scenarios =
        runFinancialScenarios();

      // ======================================================
      // COMBINE DIAGNOSTIC CHECKS
      // ======================================================

      const checks = [
        ...sourceReview.checks,

        ...scenarios.checks,

        ...database,

        ...configuration.checks,

        ...stripeChecks,
      ];

      // ======================================================
      // CALCULATE TEST RESULTS
      // ======================================================

      const counts = {
        PASS: 0,

        FAIL: 0,

        BLOCKED: 0,

        NOT_RUN: 0,

        NOT_VERIFIED: 0,
      };

      for (const check of checks) {
        if (
          Object.hasOwn(
            counts,

            check.status
          )
        ) {
          counts[check.status]++;
        }
      }

      // ======================================================
      // COMPLETE FINANCIAL TESTER RESPONSE
      // ======================================================

      return send(200, {
        ok:
          true,

        success:
          true,

        authenticated:
          true,

        readOnly:
          true,

        generatedAt:
          new Date(now()).toISOString(),

        overallStatus:
          counts.FAIL || counts.BLOCKED

            ? "REVIEW_REQUIRED"

            : "INCOMPLETE",

        // ====================================================
        // SOURCE CODE REVIEW
        // ====================================================

        sourceReview: {
          ...sourceReview,

          freshness:
            "NOT_VERIFIED",

          freshnessNote:
            "Bundled File 63 snapshot. Run File 62 --write after changes; runtime source bytes and deployment freshness are not checked here.",
        },

        // ====================================================
        // FINANCIAL TEST RESULTS
        // ====================================================

        scenarios,

        database,

        configuration,

        stripeChecks,

        summary:
          counts,

        // ====================================================
        // OWNER RULES AND DECISIONS
        // ====================================================

        confirmedOwnerRules:
          CONFIRMED_OWNER_RULES,

        ownerDecisions:
          OWNER_DECISIONS,

        // ====================================================
        // EXISTING FINANCIAL MODEL RUN ENDPOINT
        // ====================================================

        modelRunEndpoint:
          "/api/admin/financial-test-runs",

        // ====================================================
        // FILE 124 — INTERACTIVE TESTING CENTER
        // ====================================================

        interactiveTesting:
          interactive,

        // ====================================================
        // EVIDENCE STATUS
        // ====================================================

        modelEvidenceSaved:
          false,

        endToEnd: {
          status:
            "NOT_RUN",

          scope:
            "integration",

          evidence:
            "No checkout, signed webhook delivery, ledger write, concurrent founder reservation, refund, Access sync, card load or payout was performed.",
        },

        note:
          "PASS applies only to each labeled check. Database connectivity, test price reads and model results do not establish financial integration or production readiness.",
      });
    } catch (error) {

      // ======================================================
      // ADMINISTRATOR AUTHENTICATION ERROR
      // ======================================================

      if (
        error instanceof AdminAuthError
      ) {
        const status = [
          401,
          403,
          429,
        ].includes(error.status)

          ? error.status

          : 503;

        if (status === 401) {
          res.setHeader(
            "WWW-Authenticate",

            "Bearer"
          );
        }

        const code =
          status === 401

            ? "ADMIN_LOGIN_REQUIRED"

            : status === 403

              ? "ADMIN_PERMISSION_REQUIRED"

              : status === 429

                ? "ADMIN_RATE_LIMITED"

                : "ADMIN_AUTH_UNAVAILABLE";

        return send(status, {
          ok:
            false,

          success:
            false,

          code,
        });
      }

      // ======================================================
      // GENERAL FINANCIAL DIAGNOSTIC ERROR
      // ======================================================

      return send(503, {
        ok:
          false,

        success:
          false,

        code:
          "DIAGNOSTICS_UNAVAILABLE",
      });
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createFinancialTesterHandler();