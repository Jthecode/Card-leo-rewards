/**
 * Card Leo Rewards — File 80: rewards read models and verified payment bridge.
 * Server-only. API routes must authenticate/authorize before calling helpers.
 *
 * New ledger reads: pass { memberId: signups.id }.
 * Historical reads: pass a profiles.id string, as older callers did.
 * These identity namespaces are deliberately never guessed or matched by email.
 * Historical balances remain separate from the new ledger; no automatic import.
 * Direct legacy writes are retired in favor of Files 3, 7, 8 and 9.
 */

import { PROGRAM_RULES } from "./program-rules.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

import {
  PaymentLedgerError,
  recordPaidInvoice,
  recordPaidCheckoutSession,
} from "./payment-ledger.js";

export const MEMBERSHIP_AMOUNT =
  PROGRAM_RULES.regular.monthlyCents / 100;

export const CARDLEO_AMOUNT =
  PROGRAM_RULES.monthlyAllocation.cardLeoCents / 100;

export const DIRECT_REFERRAL_AMOUNT =
  PROGRAM_RULES.monthlyAllocation.directReferralCents / 100;

export const OVERRIDE_REFERRAL_AMOUNT =
  PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents / 100;

export const COMPANY_BUILDING_AMOUNT =
  PROGRAM_RULES.pool.contributionCentsPerMonthlyPayment / 100;

export const COMPANY_BUILDING_CYCLE_MONTHS =
  PROGRAM_RULES.pool.payoutIntervalMonths;

export const RECRUITMENT_BONUS_AMOUNT =
  PROGRAM_RULES.referral.bonusCentsPerMilestone / 100;

export const FOUNDER_MEMBERSHIP_AMOUNT =
  PROGRAM_RULES.founder.purchaseCents / 100;

export const REWARD_TRANSACTION_TYPES = Object.freeze({
  MEMBERSHIP_PAYMENT_RECORDED: "membership_payment_recorded",
  CARDLEO_ALLOCATION: "cardleo_allocation",
  DIRECT_REFERRAL_BONUS: "direct_referral_bonus",
  OVERRIDE_REFERRAL_BONUS: "override_referral_bonus",
  RECRUITMENT_BONUS: "recruitment_bonus",
  COMPANY_BUILDING_ACCRUAL: "company_building_accrual",
  COMPANY_BUILDING_RELEASE: "company_building_release",
  COMPANY_BUILDING_FORFEIT: "company_building_forfeit",
  MANUAL_ADJUSTMENT: "manual_adjustment",
  REVERSAL: "reversal",
  PAYOUT: "payout",
});

export const REWARD_TRANSACTION_STATUSES = Object.freeze({
  PENDING: "pending",
  POSTED: "posted",
  VOIDED: "voided",
});

export const REWARD_REFERENCE_TYPES = Object.freeze({
  MEMBERSHIP: "membership",
  REFERRAL: "referral",
  CYCLE: "cycle",
  MANUAL: "manual",
  SYSTEM: "system",
  PAYOUT: "payout",
  OTHER: "other",
});

export const PAYOUT_TYPES = Object.freeze({
  DIRECT_REFERRAL: "direct_referral",
  OVERRIDE_REFERRAL: "override_referral",
  COMPANY_BUILDING: "company_building",
  RECRUITMENT_BONUS: "recruitment_bonus",
  MANUAL: "manual",
});

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AWARD_TYPES = {
  direct: "direct_referral_bonus",
  second_level: "override_referral_bonus",
  bonus: "recruitment_bonus",
  founder_pool: "company_building_release",
};

const AWARD_PAYOUTS = {
  direct: "direct_referral",
  second_level: "override_referral",
  bonus: "recruitment_bonus",
  founder_pool: "company_building",
};

const AWARD_STATUSES = new Set([
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
]);

const PAYOUT_STATUSES = new Set([
  "queued",
  "processing",
  "settled",
  "failed",
  "unknown",
]);

const text = value =>
  typeof value === "string" ? value.trim() : "";

const date = value =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const limitOf = (value, fallback, max = 200) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0
    ? Math.min(Number(value), max)
    : fallback;

export class RewardsError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "RewardsError";
    this.status = status;
    this.code = code;
  }
}

function unavailable() {
  return new RewardsError(
    503,
    "REWARDS_UNAVAILABLE",
    "Reward information is temporarily unavailable."
  );
}

function identifier(value) {
  if (!UUID.test(text(value))) {
    throw new RewardsError(
      400,
      "INVALID_REWARD_IDENTITY",
      "A valid member or profile ID is required."
    );
  }

  return value.trim().toLowerCase();
}

function identity(target) {
  if (typeof target === "string") {
    return {
      profileId: identifier(target),
      memberId: null,
    };
  }

  if (
    !target ||
    typeof target !== "object" ||
    !target.memberId ||
    target.profileId != null
  ) {
    throw new RewardsError(
      400,
      "INVALID_REWARD_IDENTITY",
      "Pass { memberId } for the new ledger or a profile ID string for historical records."
    );
  }

  return {
    profileId: null,
    memberId: identifier(target.memberId),
  };
}

function integerCents(value) {
  const number = Number(value);

  if (!Number.isSafeInteger(number) || number < 0) {
    throw unavailable();
  }

  return number;
}

function sumCents(rows, field) {
  return rows.reduce((total, row) => {
    const number = total + integerCents(row[field]);

    if (!Number.isSafeInteger(number)) {
      throw unavailable();
    }

    return number;
  }, 0);
}

function retired(action) {
  return async () => {
    throw new RewardsError(
      409,
      "LEGACY_REWARD_WRITE_DISABLED",
      action
    );
  };
}

/**
 * Preserve historical response field names without rewriting old records.
 */
function historical(row, kind) {
  if (!row) return null;

  const result = {};

  const camel = key =>
    key.replace(
      /_([a-z])/g,
      (_, letter) => letter.toUpperCase()
    );

  const fields = {
    account:
      "profile_id account_status total_cardleo_allocated total_direct_referral_earned total_override_earned company_building_pending company_building_released company_building_forfeited total_member_revenue_processed total_rewards_earned total_rewards_paid last_membership_paid_at last_direct_referral_at last_override_at last_company_building_release_at created_at updated_at",

    cycle:
      "id profile_id cycle_number cycle_start_date cycle_end_date required_paid_months paid_months_count company_building_accrued company_building_released cycle_status completed_at released_at forfeited_at created_at updated_at",

    payment:
      "id profile_id membership_cycle_id payment_month billing_period_start billing_period_end amount_charged cardleo_amount direct_referral_amount override_amount company_building_amount payment_status external_payment_id paid_at created_at updated_at",

    transaction:
      "id profile_id source_profile_id related_profile_id membership_payment_id membership_cycle_id transaction_type transaction_status amount currency_code title description reference_type reference_id metadata posted_at created_at updated_at",

    payout:
      "id profile_id payout_type payout_status amount currency_code period_start period_end paid_at external_payout_id notes metadata created_at updated_at",
  };

  const numeric = new Set(
    "total_cardleo_allocated total_direct_referral_earned total_override_earned company_building_pending company_building_released company_building_forfeited total_member_revenue_processed total_rewards_earned total_rewards_paid cycle_number required_paid_months paid_months_count company_building_accrued amount_charged cardleo_amount direct_referral_amount override_amount company_building_amount payment_month amount".split(
      " "
    )
  );

  const defaults = {
    account_status: "active",
    cycle_status: "open",
    payment_status: "paid",
    transaction_type: "manual_adjustment",
    transaction_status: "posted",
    payout_type: "manual",
    payout_status: "pending",
    currency_code: "USD",
  };

  for (const field of fields[kind].split(" ")) {
    // Historical four-month cycles stay historical.
    const fallback =
      field === "required_paid_months" ? 4 : 0;

    result[camel(field)] = numeric.has(field)
      ? Number(row[field] ?? fallback)
      : field.endsWith("_at")
        ? date(row[field])
        : field === "metadata"
          ? row.metadata || {}
          : row[field] ?? defaults[field] ?? null;
  }

  return result;
}

export function createRewardsService({
  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  getEntitlements = getMemberEntitlements,

  verifyInvoice = recordPaidInvoice,

  verifyCheckout = recordPaidCheckoutSession,

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError("Invalid rewards timeout.");
  }

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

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

  async function read(query, optionalLegacy = false) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      if (
        optionalLegacy &&
        ["42P01", "PGRST205"].includes(
          result.error.code
        )
      ) {
        return null;
      }

      throw unavailable();
    }

    return result.data;
  }

  async function all(build) {
    const result = [];

    for (
      let offset = 0;
      offset <= 100000;
      offset += 500
    ) {
      const page = await read(
        build().range(
          offset,
          offset + 499
        )
      );

      if (!Array.isArray(page)) {
        throw unavailable();
      }

      result.push(...page);

      if (result.length > 100000) {
        throw unavailable();
      }

      if (page.length < 500) {
        return result;
      }
    }

    throw unavailable();
  }

  async function legacy(
    kind,
    profileId,
    options = {}
  ) {
    const client = await bounded(
      getClient()
    );

    const table = {
      account: "reward_accounts",
      cycle: "membership_cycles",
      payment: "membership_payments",
      transaction: "reward_transactions",
      payout: "reward_payouts",
    }[kind];

    let query = client
      .from(table)
      .select("*")
      .eq("profile_id", profileId);

    if (kind === "account") {
      return historical(
        await read(
          query.maybeSingle(),
          true
        ),
        kind
      );
    }

    if (options.openOnly) {
      query = query.eq(
        "cycle_status",
        "open"
      );
    }

    if (kind === "transaction") {
      for (const [option, column] of [
        ["transactionType", "transaction_type"],
        ["transactionStatus", "transaction_status"],
        ["referenceType", "reference_type"],
      ]) {
        if (text(options[option])) {
          query = query.eq(
            column,
            text(options[option]).toLowerCase()
          );
        }
      }
    }

    if (
      kind === "payout" &&
      text(options.payoutType)
    ) {
      query = query.eq(
        "payout_type",
        text(options.payoutType).toLowerCase()
      );
    }

    const ordering = {
      cycle: "cycle_number",
      payment: "paid_at",
      transaction: "posted_at",
      payout: "created_at",
    }[kind];

    const data = await read(
      query
        .order(ordering, {
          ascending: false,
        })
        .order("id", {
          ascending: false,
        })
        .limit(
          limitOf(options.limit, 20)
        ),
      true
    );

    return (data || []).map(
      row => historical(row, kind)
    );
  }

  // Opening balance is historical accounting evidence pending reconciliation.
  // A separate record preserves the original amounts without duplicating awards.
  async function readOpeningBalance(client, memberId) {
    const result = await bounded(
      client
        .from("clr_legacy_opening_balances")
        .select(
          "signup_id,direct_cents,team_cents,total_cents,currency,reconciliation_status,source"
        )
        .eq("signup_id", memberId)
        .maybeSingle()
        .abortSignal(AbortSignal.timeout(timeoutMs))
    );

    if (!result || result.error) {
      throw unavailable();
    }

    if (result.data === null) {
      return {
        status: "not_recorded",
        memberId,
        historicalOnly: true,
        payoutEligible: null,
      };
    }

    const row = result.data;
    if (
      !row ||
      row.signup_id !== memberId ||
      row.currency !== "usd" ||
      row.source !== "legacy_signup_records" ||
      !["pending_review", "reconciled"].includes(row.reconciliation_status)
    ) {
      throw unavailable();
    }

    function openingCents(value) {
      if (
        typeof value !== "number" &&
        !(typeof value === "string" && /^\d+$/.test(value))
      ) {
        throw unavailable();
      }

      return integerCents(value);
    }

    const directCents = openingCents(row.direct_cents);
    const teamCents = openingCents(row.team_cents);
    const totalCents = openingCents(row.total_cents);

    if (
      !Number.isSafeInteger(directCents + teamCents) ||
      totalCents !== directCents + teamCents
    ) {
      throw unavailable();
    }

    return {
      status: "recorded",
      memberId,
      currency: "USD",
      directCents,
      teamCents,
      totalCents,
      directEarnings: directCents / 100,
      teamEarnings: teamCents / 100,
      totalEarnings: totalCents / 100,
      reconciliationStatus: row.reconciliation_status,
      historicalOnly: true,
      mergedIntoCurrentLedger: false,
      payoutEligible: null,
      payableCents: null,
    };
  }

  async function optionalOpeningBalance(client, memberId) {
    try {
      return await readOpeningBalance(client, memberId);
    } catch {
      return {
        status: "unavailable",
        memberId,
        historicalOnly: true,
        payoutEligible: null,
      };
    }
  }

  async function snapshot(memberId) {
    const member = await bounded(
      getEntitlements(memberId)
    );

    if (
      member?.member?.id !== memberId ||
      !member.entitlements
    ) {
      throw unavailable();
    }

    const client = await bounded(
      getClient()
    );

    const results = await Promise.allSettled([
      optionalOpeningBalance(client, memberId),
      all(() =>
        client
          .from("clr_reward_awards")
          .select("*")
          .eq(
            "recipient_signup_id",
            memberId
          )
          .order("id")
      ),

      all(() =>
        client
          .from("clr_payout_items")
          .select("*")
          .eq(
            "recipient_signup_id",
            memberId
          )
          .order("id")
      ),

      all(() =>
        client
          .from("clr_payments")
          .select("*")
          .eq("signup_id", memberId)
          .order("id")
      ),

      all(() =>
        client
          .from("clr_monthly_allocations")
          .select("*")
          .eq("signup_id", memberId)
          .order("id")
      ),
    ]);

    if (
      results.some(
        result =>
          result.status !== "fulfilled"
      )
    ) {
      throw unavailable();
    }

    const [
      historicalOpeningBalance,
      awards,
      items,
      payments,
      allocations,
    ] = results.map(
      result => result.value
    );

    for (const award of awards) {
      if (
        !AWARD_TYPES[award.award_kind] ||
        !AWARD_STATUSES.has(award.status) ||
        award.currency !== "usd"
      ) {
        throw unavailable();
      }

      integerCents(
        award.amount_cents
      );
    }

    const byAward = new Map(
      awards.map(award => [
        award.id,
        award,
      ])
    );

    for (const payoutItem of items) {
      if (
        !PAYOUT_STATUSES.has(
          payoutItem.status
        ) ||
        !byAward.has(
          payoutItem.award_id
        ) ||
        integerCents(
          payoutItem.amount_cents
        ) !==
          integerCents(
            byAward.get(
              payoutItem.award_id
            ).amount_cents
          )
      ) {
        throw unavailable();
      }
    }

    for (const payment of payments) {
      if (
        payment.currency !== "usd" ||
        integerCents(
          payment.refunded_cents
        ) >
          integerCents(
            payment.collected_cents
          )
      ) {
        throw unavailable();
      }
    }

    const paidIds = new Set(
      payments
        .filter(
          payment =>
            payment.status === "paid" &&
            Number(payment.refunded_cents) === 0
        )
        .map(payment => payment.id)
    );

    const validAllocations =
      allocations.filter(
        allocation =>
          paidIds.has(
            allocation.payment_id
          )
      );

    const kept = awards.filter(
      award =>
        award.status !== "reversed"
    );

    const earned = kind =>
      sumCents(
        kept.filter(
          award =>
            award.award_kind === kind
        ),
        "amount_cents"
      );

    const settled = items.filter(
      payoutItem =>
        payoutItem.status === "settled"
    );

    const totals = Object.fromEntries(
      [...AWARD_STATUSES].map(status => [
        status,

        sumCents(
          awards.filter(
            award =>
              award.status === status
          ),
          "amount_cents"
        ),
      ])
    );

    const latest = (list, field) =>
      list
        .map(row => date(row[field]))
        .filter(Boolean)
        .sort()
        .at(-1) || null;

    const account = {
      memberId,

      profileId: null,

      ledgerSource: "clr",

      historicalOpeningBalance,

      accountStatus:
        member.entitlements
          .payoutMembershipEligible
          ? "active"
          : "restricted",

      membershipType:
        member.entitlements
          .membershipType,

      totalCardleoAllocated:
        sumCents(
          validAllocations,
          "cardleo_cents"
        ) / 100,

      totalDirectReferralEarned:
        earned("direct") / 100,

      totalOverrideEarned:
        earned("second_level") / 100,

      totalRecruitmentBonusEarned:
        earned("bonus") / 100,

      companyBuildingPending:
        sumCents(
          kept.filter(
            award =>
              award.award_kind ===
                "founder_pool" &&
              award.status !== "paid"
          ),
          "amount_cents"
        ) / 100,

      companyBuildingReleased:
        sumCents(
          kept.filter(
            award =>
              award.award_kind ===
                "founder_pool" &&
              award.status === "paid"
          ),
          "amount_cents"
        ) / 100,

      companyBuildingForfeited: 0,

      poolContributionsFromOwnPayments:
        sumCents(
          validAllocations,
          "pool_cents"
        ) / 100,

      totalMemberRevenueProcessed:
        sumCents(
          payments,
          "collected_cents"
        ) / 100,

      totalMemberRefunded:
        sumCents(
          payments,
          "refunded_cents"
        ) / 100,

      totalRewardsEarned:
        sumCents(
          kept,
          "amount_cents"
        ) / 100,

      totalRewardsPaid:
        sumCents(
          settled,
          "amount_cents"
        ) / 100,

      rewardTotalsCentsByStatus:
        totals,

      payoutVerificationRequired:
        true,

      lastMembershipPaidAt:
        latest(
          payments.filter(
            payment =>
              paidIds.has(payment.id)
          ),
          "paid_at"
        ),

      lastDirectReferralAt:
        latest(
          awards.filter(
            award =>
              award.award_kind ===
              "direct"
          ),
          "earned_at"
        ),

      lastOverrideAt:
        latest(
          awards.filter(
            award =>
              award.award_kind ===
              "second_level"
          ),
          "earned_at"
        ),

      lastCompanyBuildingReleaseAt:
        latest(
          settled.filter(
            payoutItem =>
              byAward.get(
                payoutItem.award_id
              ).award_kind ===
              "founder_pool"
          ),
          "settled_at"
        ),

      createdAt: null,

      updatedAt: null,
    };

    const history = awards
      .map(award => ({
        id: award.id,

        memberId,

        profileId: null,

        ledgerSource: "clr",

        sourceProfileId: null,

        relatedProfileId: null,

        membershipPaymentId: null,

        membershipCycleId: null,

        transactionType:
          AWARD_TYPES[
            award.award_kind
          ],

        transactionStatus:
          award.status === "reversed"
            ? "voided"
            : award.status === "paid"
              ? "posted"
              : "pending",

        awardStatus:
          award.status,

        amount:
          Number(award.amount_cents) /
          100,

        currencyCode: "USD",

        title: {
          direct:
            "Direct referral commission",

          second_level:
            "Second-level commission",

          bonus:
            "Recruitment milestone bonus",

          founder_pool:
            "Quarterly founder pool share",
        }[award.award_kind],

        description: null,

        referenceType:
          award.award_kind ===
          "founder_pool"
            ? "cycle"
            : "referral",

        referenceId:
          award.pool_period_id ||
          award.allocation_id ||
          award.id,

        metadata: {
          milestoneNumber:
            award.milestone_number ||
            null,

          holdReleaseAt:
            date(
              award.hold_release_at
            ),

          poolStateCode:
            award.pool_state_code ||
            null,
        },

        postedAt:
          date(award.earned_at),

        createdAt:
          date(award.created_at),

        updatedAt: null,
      }))
      .sort(
        (a, b) =>
          String(
            b.postedAt || ""
          ).localeCompare(
            String(
              a.postedAt || ""
            )
          ) ||
          String(a.id).localeCompare(
            String(b.id)
          )
      );

    const payoutRows = items
      .map(payoutItem => ({
        id: payoutItem.id,

        memberId,

        profileId: null,

        ledgerSource: "clr",

        payoutType:
          AWARD_PAYOUTS[
            byAward.get(
              payoutItem.award_id
            ).award_kind
          ],

        payoutStatus:
          payoutItem.status ===
          "settled"
            ? "paid"
            : payoutItem.status,

        amount:
          Number(
            payoutItem.amount_cents
          ) / 100,

        currencyCode: "USD",

        periodStart: null,

        periodEnd: null,

        paidAt:
          date(
            payoutItem.settled_at
          ),

        externalPayoutId: null,

        notes: null,

        metadata: {
          awardId:
            payoutItem.award_id,

          batchId:
            payoutItem.batch_id,
        },

        createdAt:
          date(
            payoutItem.created_at
          ),

        updatedAt: null,
      }))
      .sort(
        (a, b) =>
          String(
            b.createdAt || ""
          ).localeCompare(
            String(
              a.createdAt || ""
            )
          ) ||
          String(a.id).localeCompare(
            String(b.id)
          )
      );

    const paymentRows = payments
      .map(payment => {
        const periods =
          allocations.filter(
            allocation =>
              allocation.payment_id ===
              payment.id
          );

        const funded =
          validAllocations.filter(
            allocation =>
              allocation.payment_id ===
              payment.id
          );

        return {
          id: payment.id,

          memberId,

          profileId: null,

          ledgerSource: "clr",

          paymentKind:
            payment.payment_kind,

          membershipCycleId: null,

          paymentMonth: null,

          billingPeriodStart: null,

          billingPeriodEnd: null,

          billingPeriodStarts:
            periods
              .map(
                allocation =>
                  allocation.billing_period_start
              )
              .sort(),

          amountCharged:
            Number(
              payment.collected_cents
            ) / 100,

          cardleoAmount:
            sumCents(
              funded,
              "cardleo_cents"
            ) / 100,

          directReferralAmount:
            sumCents(
              funded,
              "direct_cents"
            ) / 100,

          overrideAmount:
            sumCents(
              funded,
              "second_level_cents"
            ) / 100,

          companyBuildingAmount:
            sumCents(
              funded,
              "pool_cents"
            ) / 100,

          refundedAmount:
            Number(
              payment.refunded_cents
            ) / 100,

          paymentStatus:
            payment.status,

          externalPaymentId: null,

          paidAt:
            date(payment.paid_at),

          createdAt:
            date(
              payment.created_at
            ),

          updatedAt: null,
        };
      })
      .sort(
        (a, b) =>
          String(
            b.paidAt || ""
          ).localeCompare(
            String(
              a.paidAt || ""
            )
          ) ||
          String(a.id).localeCompare(
            String(b.id)
          )
      );

    return {
      account,
      history,
      payoutRows,
      paymentRows,
      entitlements:
        member.entitlements,
    };
  }

  function safe(fn) {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (failure) {
        if (
          failure instanceof RewardsError ||
          failure instanceof PaymentLedgerError
        ) {
          throw failure;
        }

        throw unavailable();
      }
    };
  }

  const getRewardAccount = safe(
    async target => {
      const who = identity(target);

      return who.profileId
        ? legacy(
            "account",
            who.profileId
          )
        : (
            await snapshot(
              who.memberId
            )
          ).account;
    }
  );

  const getMembershipCycles = safe(
    async (target, options = {}) => {
      const who = identity(target);

      return who.profileId
        ? legacy(
            "cycle",
            who.profileId,
            {
              limit: 12,
              ...options,
            }
          )
        : [];
    }
  );

  const getOpenMembershipCycle = safe(
    async target => {
      const who = identity(target);

      return who.profileId
        ? (
            await legacy(
              "cycle",
              who.profileId,
              {
                limit: 1,
                openOnly: true,
              }
            )
          )[0] || null
        : null;
    }
  );

  const getMembershipPayments = safe(
    async (target, options = {}) => {
      const who = identity(target);

      return who.profileId
        ? legacy(
            "payment",
            who.profileId,
            {
              limit: 24,
              ...options,
            }
          )
        : (
            await snapshot(
              who.memberId
            )
          ).paymentRows.slice(
            0,
            limitOf(
              options.limit,
              24
            )
          );
    }
  );

  const getRewardHistory = safe(
    async (target, options = {}) => {
      const who = identity(target);

      if (who.profileId) {
        return legacy(
          "transaction",
          who.profileId,
          options
        );
      }

      return (
        await snapshot(
          who.memberId
        )
      ).history
        .filter(
          transaction =>
            (
              !text(
                options.transactionType
              ) ||
              transaction.transactionType ===
                text(
                  options.transactionType
                ).toLowerCase()
            ) &&
            (
              !text(
                options.transactionStatus
              ) ||
              transaction.transactionStatus ===
                text(
                  options.transactionStatus
                ).toLowerCase()
            ) &&
            (
              !text(
                options.referenceType
              ) ||
              transaction.referenceType ===
                text(
                  options.referenceType
                ).toLowerCase()
            )
        )
        .slice(
          0,
          limitOf(
            options.limit,
            20
          )
        );
    }
  );

  const getRewardPayouts = safe(
    async (target, options = {}) => {
      const who = identity(target);

      if (who.profileId) {
        return legacy(
          "payout",
          who.profileId,
          options
        );
      }

      return (
        await snapshot(
          who.memberId
        )
      ).payoutRows
        .filter(
          payout =>
            !text(
              options.payoutType
            ) ||
            payout.payoutType ===
              text(
                options.payoutType
              ).toLowerCase()
        )
        .slice(
          0,
          limitOf(
            options.limit,
            20
          )
        );
    }
  );

  const ensureRewardAccount = safe(
    async target =>
      Boolean(
        await getRewardAccount(target)
      )
  );

  const syncRewardAccount = safe(
    async target =>
      Boolean(
        await getRewardAccount(target)
      )
  );

  const recordMembershipPayment = safe(
    async (options = {}) => {
      let memberId;

      if (
        options.memberId != null &&
        options.profileId != null
      ) {
        throw new RewardsError(
          400,
          "AMBIGUOUS_REWARD_IDENTITY",
          "Supply memberId or profileId, not both."
        );
      }

      if (options.memberId != null) {
        memberId = identifier(
          options.memberId
        );
      } else {
        const profileId = identifier(
          options.profileId
        );

        const client = await bounded(
          getClient()
        );

        const matches = await read(
          client
            .from("signups")
            .select("id")
            .eq(
              "portal_user_id",
              profileId
            )
            .limit(2)
        );

        if (
          !Array.isArray(matches) ||
          matches.length !== 1
        ) {
          throw new RewardsError(
            409,
            "REWARD_MEMBER_LINK_REQUIRED",
            "This profile must be linked to exactly one signup before accounting can continue."
          );
        }

        memberId = identifier(
          matches[0].id
        );
      }

      const explicit = [
        options.invoiceId,
        options.checkoutSessionId,
      ].filter(
        value => value != null
      );

      if (
        explicit.length > 1 ||
        (
          explicit.length &&
          options.externalPaymentId != null
        )
      ) {
        throw new RewardsError(
          400,
          "AMBIGUOUS_PAYMENT_REFERENCE",
          "Supply exactly one Stripe invoice or checkout reference."
        );
      }

      const reference =
        explicit[0] ??
        options.externalPaymentId;

      const key = text(reference);

      let result;

      if (
        /^in_[A-Za-z0-9_]+$/.test(key) &&
        !options.checkoutSessionId
      ) {
        result = await bounded(
          verifyInvoice({
            memberId,
            invoiceId: key,
          })
        );
      } else if (
        /^cs_[A-Za-z0-9_]+$/.test(key) &&
        !options.invoiceId
      ) {
        result = await bounded(
          verifyCheckout({
            memberId,
            checkoutSessionId: key,
          })
        );
      } else {
        throw new RewardsError(
          400,
          "VERIFIED_PAYMENT_REFERENCE_REQUIRED",
          "Provide a Stripe invoice ID or regular membership checkout ID."
        );
      }

      // Browser amounts, dates, periods and metadata
      // never create ledger facts.
      //
      // Preserve File 7's error codes so webhook retries
      // and configuration remain clear.
      return result;
    }
  );

  const getRewardDashboard = safe(
    async (
      target,
      { recentLimit = 10 } = {}
    ) => {
      const who = identity(target);

      const count = limitOf(
        recentLimit,
        10
      );

      let account;
      let recentTransactions;
      let recentPayouts;
      let recentPayments;
      let cycles;

      let entitlements = null;

      if (who.profileId) {
        const results =
          await Promise.allSettled([
            legacy(
              "account",
              who.profileId
            ),

            legacy(
              "transaction",
              who.profileId,
              {
                limit: count,
              }
            ),

            legacy(
              "payout",
              who.profileId,
              {
                limit: count,
              }
            ),

            legacy(
              "payment",
              who.profileId,
              {
                limit: count,
              }
            ),

            legacy(
              "cycle",
              who.profileId,
              {
                limit: 6,
              }
            ),
          ]);

        if (
          results.some(
            result =>
              result.status !==
              "fulfilled"
          )
        ) {
          throw unavailable();
        }

        [
          account,
          recentTransactions,
          recentPayouts,
          recentPayments,
          cycles,
        ] = results.map(
          result => result.value
        );
      } else {
        const current =
          await snapshot(
            who.memberId
          );

        account = current.account;

        entitlements =
          current.entitlements;

        recentTransactions =
          current.history.slice(
            0,
            count
          );

        recentPayouts =
          current.payoutRows.slice(
            0,
            count
          );

        recentPayments =
          current.paymentRows.slice(
            0,
            count
          );

        cycles = [];
      }

      return {
        account,
        recentTransactions,
        recentPayouts,
        recentPayments,
        cycles,
        entitlements,

        ledgerSource:
          who.profileId
            ? "legacy_history"
            : "clr",

        historicalOnly:
          Boolean(who.profileId),

        summary: {
          historicalOpeningBalance: account?.historicalOpeningBalance || null,

          membershipMonthlyAmount:
            entitlements?.isLifetimeFounder
              ? 0
              : MEMBERSHIP_AMOUNT,

          cardleoAmount:
            CARDLEO_AMOUNT,

          directReferralAmount:
            DIRECT_REFERRAL_AMOUNT,

          overrideReferralAmount:
            OVERRIDE_REFERRAL_AMOUNT,

          companyBuildingAmount:
            COMPANY_BUILDING_AMOUNT,

          companyBuildingCycleMonths:
            COMPANY_BUILDING_CYCLE_MONTHS,

          recruitmentBonusAmount:
            RECRUITMENT_BONUS_AMOUNT,

          totalCardleoAllocated:
            account?.totalCardleoAllocated ||
            0,

          totalDirectReferralEarned:
            account?.totalDirectReferralEarned ||
            0,

          totalOverrideEarned:
            account?.totalOverrideEarned ||
            0,

          totalRecruitmentBonusEarned:
            account?.totalRecruitmentBonusEarned ||
            0,

          companyBuildingPending:
            account?.companyBuildingPending ||
            0,

          companyBuildingReleased:
            account?.companyBuildingReleased ||
            0,

          companyBuildingForfeited:
            account?.companyBuildingForfeited ||
            0,

          totalRewardsEarned:
            account?.totalRewardsEarned ||
            0,

          totalRewardsPaid:
            account?.totalRewardsPaid ||
            0,

          recentTransactionCount:
            recentTransactions.length,

          recentPayoutCount:
            recentPayouts.length,

          recentPaymentCount:
            recentPayments.length,

          payoutVerificationRequired:
            true,
        },
      };
    }
  );

  return Object.freeze({
    ensureRewardAccount,
    syncRewardAccount,
    getRewardAccount,
    getOpenMembershipCycle,
    getMembershipCycles,
    getMembershipPayments,
    getRewardHistory,
    getRewardPayouts,
    getRewardDashboard,
    recordMembershipPayment,

    ensureOpenMembershipCycle: retired(
      "Per-member paid-month cycles have been replaced by the shared three-month founder pool. Use the pool-period workflow."
    ),

    releaseCompanyBuildingCycle: retired(
      "Use an approved shared pool period and File 9's payout workflow; a member cycle cannot release pool money."
    ),

    forfeitCompanyBuildingCycle: retired(
      "Missed payments do not delete teams or forfeit a member-cycle pool balance. Reconcile adjustments through the financial ledger."
    ),

    createRewardTransaction: retired(
      "Create verified payment allocations or recruitment awards through Files 3, 7 and 8. Direct legacy transaction inserts are disabled."
    ),

    createManualRewardTransaction: retired(
      "Manual financial adjustments require an authorized, audited ledger correction workflow. Legacy inserts are disabled."
    ),

    createRewardPayout: retired(
      "Prepare and process payout items through File 9. Caller-supplied amounts cannot create payouts."
    ),

    markPayoutPaid: retired(
      "Only a retrieved, verified provider settlement through File 9 can mark a payout paid."
    ),
  });
}

const rewards = createRewardsService();

export const {
  ensureRewardAccount,
  syncRewardAccount,
  ensureOpenMembershipCycle,
  getRewardAccount,
  getOpenMembershipCycle,
  getMembershipCycles,
  getMembershipPayments,
  getRewardHistory,
  getRewardPayouts,
  getRewardDashboard,
  createRewardTransaction,
  createRewardPayout,
  createManualRewardTransaction,
  recordMembershipPayment,
  releaseCompanyBuildingCycle,
  forfeitCompanyBuildingCycle,
  markPayoutPaid,
} = rewards;

export default rewards;