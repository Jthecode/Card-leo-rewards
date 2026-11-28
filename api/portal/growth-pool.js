/**
 * Card Leo Rewards — File 43
 * Admin-only, read-only pool accounting.
 *
 * GET /api/portal/growth-pool?limit=25
 *
 * One shared pool receives $2 per verified paid $20 monthly period.
 * Enrollment and founder purchases contribute nothing to this pool.
 *
 * Founder distributions run on three-month periods through
 * the payout workflow.
 *
 * This report never:
 * - Closes a pool period.
 * - Creates an award.
 * - Transfers money.
 * - Grants payout eligibility.
 * - Includes historical cached balances in the current pool.
 */

import {
  authenticateAdmin,
  AdminAuthError,
  ADMIN_PERMISSION_GROUPS,
} from "../../lib/admin-auth.js";

import {
  createGrowthPoolService,
} from "../../lib/growth-pool.js";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  logRequestSuccess,
} from "../../lib/logger.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value) =>
  typeof value === "string"
    ? value.trim()
    : "";

const isObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const iso = (value) =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const CONTRIBUTION_CENTS =
  PROGRAM_RULES.pool.contributionCentsPerMonthlyPayment;

const REQUIRED =
  ADMIN_PERMISSION_GROUPS.PAYOUTS;

class PoolReportError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "PoolReportError";
    this.status = status;
    this.code = code;
  }
}

const unavailable = () =>
  new PoolReportError(
    503,
    "GROWTH_POOL_UNAVAILABLE",
    "Growth Pool accounting could not be verified. Please try again later."
  );

function integer(value, signed = false) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    (!signed && value < 0)
  ) {
    throw unavailable();
  }

  return value;
}

function readLimit(value) {
  if (value === undefined) return 25;

  if (
    Array.isArray(value) ||
    !/^\d+$/.test(String(value))
  ) {
    throw new PoolReportError(
      400,
      "INVALID_LIMIT",
      "limit must be a positive integer."
    );
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    number < 1
  ) {
    throw new PoolReportError(
      400,
      "INVALID_LIMIT",
      "limit must be a positive integer."
    );
  }

  return Math.min(number, 100);
}

function validDate(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(
      Date.parse(value + "T00:00:00Z")
    ) &&
    new Date(
      value + "T00:00:00Z"
    ).toISOString().slice(0, 10) === value
  );
}

function validTimezone(value) {
  if (!text(value)) return false;

  try {
    new Intl.DateTimeFormat("en-US", {
      timeZone: value,
    });

    return true;
  } catch {
    return false;
  }
}

function sanitizeGrowthPoolTransaction(row) {
  if (
    !row ||
    row.ledgerSource !== "clr" ||
    !UUID.test(row.id || "") ||
    !UUID.test(row.memberId || "") ||
    !UUID.test(row.paymentId || "") ||
    row.amountCents !== CONTRIBUTION_CENTS ||
    row.currency !== "USD" ||
    ![
      "completed",
      "requires_review",
    ].includes(row.status) ||
    row.transactionType !==
      "monthly_membership_contribution" ||
    !validDate(
      row.metadata?.billingPeriodStart
    )
  ) {
    throw unavailable();
  }

  return {
    id: row.id,
    growthPoolId: 1,
    memberId: row.memberId,

    // Retained compatibility field.
    // Other members' email addresses are not needed in this report.
    memberEmail: "",

    paymentId: row.paymentId,
    ledgerSource: "clr",

    transactionType: row.transactionType,
    transactionLabel: "Monthly Membership Contribution",

    status: row.status,
    qualifies: row.status === "completed",

    amountCents: CONTRIBUTION_CENTS,
    amount: CONTRIBUTION_CENTS / 100,
    currency: "USD",

    provider: "stripe",

    // Provider references and idempotency keys stay server-side.
    providerEventId: null,
    providerPaymentId: null,

    description:
      "Shared pool contribution from a verified monthly billing period",

    metadata: {
      billingPeriodStart:
        row.metadata.billingPeriodStart,

      stateCode:
        /^[A-Z]{2}$/.test(
          row.metadata?.stateCode || ""
        )
          ? row.metadata.stateCode
          : null,
    },

    processedAt: iso(row.processedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function validateTotals(t) {
  if (
    !t ||
    t.source !== "clr_monthly_allocations" ||
    t.currency !== "USD" ||
    t.contributionAmountCents !== CONTRIBUTION_CENTS ||
    t.payoutIntervalMonths !== 3 ||
    t.reconciliation?.historicalBalancesIncluded !== false ||
    typeof t.reconciliation.requiresReview !== "boolean"
  ) {
    throw unavailable();
  }

  for (const key of [
    "totalContributionsCents",
    "settledFounderPayoutsCents",
    "allocatedFounderSharesCents",
    "contributionCount",
    "transactionCount",
    "uniqueMemberCount",
  ]) {
    integer(t[key]);
  }

  // Preserve real deficits instead of silently displaying zero.
  integer(t.balanceCents, true);
  integer(t.uncommittedCents, true);

  const contributed =
    t.totalContributionsCents;

  if (
    !Number.isSafeInteger(
      t.contributionCount * CONTRIBUTION_CENTS
    ) ||
    contributed !==
      t.contributionCount * CONTRIBUTION_CENTS ||
    t.transactionCount < t.contributionCount ||
    t.uniqueMemberCount > t.contributionCount ||
    t.settledFounderPayoutsCents >
      t.allocatedFounderSharesCents ||
    t.balanceCents !==
      contributed - t.settledFounderPayoutsCents ||
    t.uncommittedCents !==
      contributed - t.allocatedFounderSharesCents
  ) {
    throw unavailable();
  }

  return t;
}

function buildBusinessRules() {
  return {
    // Compatibility aliases retained.
    contributionPerQualifiedMember:
      CONTRIBUTION_CENTS / 100,

    contributionPerQualifiedMemberCents:
      CONTRIBUTION_CENTS,

    contributionPerPaidMonthlyPeriod:
      CONTRIBUTION_CENTS / 100,

    qualifyingMonthlyPaymentCents:
      PROGRAM_RULES.regular.monthlyCents,

    currency: "USD",

    trigger:
      "verified_paid_monthly_billing_period",

    transactionType:
      "monthly_membership_contribution",

    recurringMonthlyPaymentAddsContribution: true,

    contributionFrequency:
      "each_verified_paid_20_dollar_monthly_period",

    enrollmentContributes: false,
    founderPurchaseContributes: false,

    sharedPoolCount: 1,

    founderCapPerState:
      PROGRAM_RULES.founder.maximumPerState,

    payoutIntervalMonths: 3,

    distributionBasis:
      "equal_founder_shares_under_the_approved_allocation_policy",

    memberReward: false,
    memberAllowance: false,
    referralReward: false,

    companyGrowthPool: true,
    visibility: "admin_only",

    minimumPayoutHoldDays:
      PROGRAM_RULES.payout.minimumHoldDays,

    minimumQualifyingPersonalRecruits:
      PROGRAM_RULES.payout.minimumQualifyingPersonalRecruits,

    requiresSeparatePayoutVerification: true,

    writesHandledBy: [
      "lib/payment-ledger.js",
      "lib/growth-pool.js",
      "api/billing/webhook.js",
      "supabase/migrations/008_financial_procedures.sql",
    ],
  };
}

export function createGrowthPoolReportHandler({
  authenticate = (req) =>
    authenticateAdmin(req, {
      requiredPermissions: REQUIRED,
    }),

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getService = ({ client }) =>
    createGrowthPoolService({
      getClient: async () => client,
    }),

  audit = (req, metadata) =>
    logRequestSuccess(req, metadata),

  now = () => Date.now(),

  timeoutMs = 15000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid pool report timeout."
    );
  }

  async function bounded(task) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(task),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(unavailable()),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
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
      "Authorization, Cookie"
    );

    res.setHeader(
      "X-Robots-Tag",
      "noindex, nofollow"
    );

    const reject = (error) =>
      res.status(error.status).json({
        success: false,
        ok: false,
        code: error.code,
        message: error.message,
      });

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return reject(
        new PoolReportError(
          405,
          "METHOD_NOT_ALLOWED",
          "Use GET."
        )
      );
    }

    try {
      // Authorize before reading any global accounting or configuration.
      const admin = await bounded(
        authenticate(req)
      );

      if (
        !UUID.test(admin?.id || "") ||
        !REQUIRED.every(
          (key) =>
            admin.permissions?.[key] === true
        )
      ) {
        throw new PoolReportError(
          403,
          "ADMIN_FINANCIAL_ACCESS_REQUIRED",
          "Administrator financial permissions are required."
        );
      }

      const query = req.query || {};

      if (
        Object.keys(query).some(
          (key) => key !== "limit"
        )
      ) {
        throw new PoolReportError(
          400,
          "INVALID_REPORT_FILTER",
          "Only the limit filter is supported. This endpoint is read-only."
        );
      }

      const limit = readLimit(
        query.limit
      );

      const client = await bounded(
        getClient()
      );

      const service = await bounded(
        getService({ client })
      );

      const results =
        await Promise.allSettled([
          bounded(
            service.getGrowthPoolTotals()
          ),

          bounded(
            service.getRecentGrowthPoolTransactions({
              limit,
            })
          ),

          bounded(
            client
              .from("clr_program_configuration")
              .select(
                "financial_processing_enabled,payouts_enabled,expected_stripe_livemode,pool_payout_interval_months,first_pool_period_start,payout_timezone,cross_state_pool_allocation,hold_start_policy,approved_at"
              )
              .eq("id", 1)
              .maybeSingle()
              .abortSignal(
                AbortSignal.timeout(timeoutMs)
              )
          ),
        ]);

      if (
        results.some(
          (result) =>
            result.status !== "fulfilled"
        )
      ) {
        throw unavailable();
      }

      const [
        rawTotals,
        rawTransactions,
        configurationResult,
      ] = results.map(
        (result) => result.value
      );

      if (
        configurationResult?.error ||
        !isObject(
          configurationResult?.data
        )
      ) {
        throw unavailable();
      }

      const configuration =
        configurationResult.data;

      if (
        typeof configuration.financial_processing_enabled !==
          "boolean" ||
        typeof configuration.payouts_enabled !==
          "boolean" ||
        configuration.pool_payout_interval_months !== 3
      ) {
        throw unavailable();
      }

      const totals =
        validateTotals(rawTotals);

      if (
        !Array.isArray(rawTransactions) ||
        rawTransactions.length > limit
      ) {
        throw unavailable();
      }

      const seen = new Set();

      const recentTransactions =
        rawTransactions.map((row) => {
          const safe =
            sanitizeGrowthPoolTransaction(row);

          if (seen.has(safe.id)) {
            throw unavailable();
          }

          seen.add(safe.id);

          return safe;
        });

      const deficit =
        totals.balanceCents < 0 ||
        totals.uncommittedCents < 0;

      const requiresReview =
        totals.reconciliation.requiresReview ||
        deficit ||
        recentTransactions.some(
          (row) => !row.qualifies
        );

      const timezoneReady =
        validTimezone(
          configuration.payout_timezone
        );

      const firstPeriodReady =
        validDate(
          configuration.first_pool_period_start
        );

      // Report the configured method without selecting a policy here.
      const allocationSupported =
        configuration.cross_state_pool_allocation
          ?.method === "payer_state";

      const approvedAt = iso(
        configuration.approved_at
      );

      const policyReady = Boolean(
        approvedAt &&
        timezoneReady &&
        firstPeriodReady &&
        allocationSupported &&
        configuration.hold_start_policy?.basis ===
          "earned_at"
      );

      const checkedAt = now();

      if (!Number.isFinite(checkedAt)) {
        throw unavailable();
      }

      const growthPool = {
        id: 1,
        name: "Card Leo Growth Pool",
        poolKey: "card_leo_growth_pool",

        ledgerSource: "clr",

        accountingBasis:
          "recorded_pool_allocations_less_recorded_settled_founder_payouts",

        balance:
          totals.balanceCents / 100,

        balanceCents:
          totals.balanceCents,

        totalContributed:
          totals.totalContributionsCents / 100,

        totalContributedCents:
          totals.totalContributionsCents,

        totalMembersContributed:
          totals.uniqueMemberCount,

        contributionAmount:
          CONTRIBUTION_CENTS / 100,

        contributionAmountCents:
          CONTRIBUTION_CENTS,

        currency: "USD",

        // Refers to the successfully read CLR accounting source.
        exists: true,

        updatedAt: iso(
          totals.updatedAt
        ),

        createdAt: iso(
          totals.createdAt
        ),

        allocatedFounderSharesCents:
          totals.allocatedFounderSharesCents,

        allocatedFounderShares:
          totals.allocatedFounderSharesCents / 100,

        settledFounderPayoutsCents:
          totals.settledFounderPayoutsCents,

        settledFounderPayouts:
          totals.settledFounderPayoutsCents / 100,

        uncommittedCents:
          totals.uncommittedCents,

        uncommitted:
          totals.uncommittedCents / 100,

        payoutIntervalMonths: 3,
        sharedPoolCount: 1,

        providerCashBalanceVerified: false,
        spendableBalance: null,
        nextPayoutAt: null,
        projectedFounderDistribution: null,

        requiresProviderVerificationBeforePayout: true,
      };

      try {
        await bounded(
          audit(req, {
            scope: "admin_growth_pool",
            adminId: admin.id,
            readOnly: true,
            ledgerSource: "clr",
            requiresReview,
            limit,
          })
        );
      } catch {
        // Logging failure does not change this read-only report.
      }

      return res.status(200).json({
        success: true,
        ok: true,

        message:
          "Growth Pool accounting loaded successfully.",

        data: {
          authenticated: true,
          adminAccess: true,
          visibility: "admin_only",
          ledgerSource: "clr",
          readOnly: true,

          admin: {
            id: admin.id,

            email:
              text(admin.email).toLowerCase(),

            isSuperAdmin:
              admin.isSuperAdmin === true,
          },

          growthPool,

          ledger: {
            contributionCount:
              totals.contributionCount,

            uniqueMembers:
              totals.uniqueMemberCount,

            total:
              totals.totalContributionsCents / 100,

            totalCents:
              totals.totalContributionsCents,

            transactionCount:
              totals.transactionCount,

            lastContributionAt: iso(
              totals.lastContributionAt
            ),

            source:
              "clr_monthly_allocations",

            historicalBalancesIncluded: false,
          },

          recentTransactions,

          // Existing response alias retained.
          transactions: recentTransactions,

          reconciliation: {
            healthy:
              requiresReview ? false : null,

            // Independent provider reconciliation is not performed by GET.
            summaryMatchesLedger: null,
            balanceMatches: null,
            contributionTotalMatches: null,
            memberCountMatches: null,

            requiresReview,
            deficitDetected: deficit,

            historicalBalancesIncluded: false,
            providerVerificationRequired: true,
            independentlyVerified: false,

            snapshotConsistency:
              "independent_read_queries",

            message: requiresReview
              ? "Ledger records need reconciliation before any distribution."
              : "Ledger arithmetic is consistent. Independent provider reconciliation and payout checks are still required.",

            summary: {
              balance:
                growthPool.balance,

              balanceCents:
                growthPool.balanceCents,

              totalContributed:
                growthPool.totalContributed,

              totalContributedCents:
                growthPool.totalContributedCents,

              totalMembersContributed:
                growthPool.totalMembersContributed,
            },

            ledger: {
              total:
                growthPool.totalContributed,

              totalCents:
                growthPool.totalContributedCents,

              contributionCount:
                totals.contributionCount,

              memberCount:
                totals.uniqueMemberCount,
            },

            difference: null,
            differenceCents: null,
          },

          businessRule:
            buildBusinessRules(),

          configuration: {
            financialProcessingEnabled:
              configuration.financial_processing_enabled,

            payoutsEnabled:
              configuration.payouts_enabled,

            stripeEnvironmentConfigured:
              typeof configuration.expected_stripe_livemode ===
                "boolean",

            expectedStripeLivemode:
              typeof configuration.expected_stripe_livemode ===
                "boolean"
                ? configuration.expected_stripe_livemode
                : null,

            payoutIntervalMonths: 3,

            firstPoolPeriodStart:
              firstPeriodReady
                ? configuration.first_pool_period_start
                : null,

            payoutTimezone:
              timezoneReady
                ? configuration.payout_timezone
                : null,

            crossStateAllocationMethod:
              text(
                configuration.cross_state_pool_allocation
                  ?.method
              ) || null,

            supportedAllocationMethod:
              allocationSupported,

            policyConfigurationReady:
              policyReady,

            policyApprovedAt:
              approvedAt,

            canExecutePayoutFromThisEndpoint: false,

            message: policyReady
              ? "Recorded policy settings are present. SQL and the payout workflow must still verify period completion and eligibility."
              : "The first period, timezone, allocation policy or hold policy still requires configuration or approval. No payout date or share is estimated.",
          },

          database: {
            ready: true,
            source: "clr",

            monthlyAllocations: true,
            payments: true,
            founderAwards: true,
            payoutItems: true,
            configuration: true,

            // Historical tables are not queried or used for current totals.
            growthPoolTable: null,
            growthPoolTransactionsTable: null,
            legacyTablesUsed: false,
          },

          filters: {
            limit,
          },

          links: {
            adminDashboard:
              "/admin/index.html",

            adminGrowthPool:
              "/admin/growth-pool.html",
          },

          fetchedAt:
            new Date(checkedAt).toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof AdminAuthError) {
        if (error.status === 401) {
          res.setHeader(
            "WWW-Authenticate",
            "Bearer"
          );
        }

        return reject(error);
      }

      return reject(
        error instanceof PoolReportError
          ? error
          : unavailable()
      );
    }
  };
}

export default createGrowthPoolReportHandler();