/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 3 — lib/rewards.js
 * ============================================================================
 *
 * Server-only rewards reporting and verified payment bridge.
 *
 * REGULAR MEMBERSHIP
 * $25 activation
 * $20 first membership month
 * $45 initial checkout
 *
 * INITIAL MEMBERSHIP ALLOCATION
 * $25 activation to Card Leo
 * $10 membership allocation to Card Leo
 * $7 one-time direct referral
 * $1 one-time second-level referral
 * $2 Founder Pool
 *
 * MONTHLY RENEWALS
 * $18 Card Leo
 * $2 Founder Pool
 * $0 direct referral
 * $0 second-level referral
 *
 * TEAM BUILDING
 * $100 per 10 qualifying personal recruits.
 * Three-month distribution schedule.
 *
 * FOUNDER MEMBERSHIP
 * $1,000 lifetime membership.
 * No recurring monthly membership charge.
 * No referral commission on Founder purchases.
 *
 * Current ledger reads use { memberId: signups.id }.
 * Historical reads use a profiles.id string.
 *
 * Historical balances remain separate from current balances.
 *
 * Financial writes are delegated to the verified payment
 * ledger and database procedures.
 *
 * API routes must authenticate and authorize callers before
 * invoking these services.
 * ============================================================================
 */

import {
  PROGRAM_RULES,
  getFirstRegularRenewalUnixTimestamp,
} from "./program-rules.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

import {
  PaymentLedgerError,
  recordPaidInvoice,
  recordPaidCheckoutSession,
} from "./payment-ledger.js";


/* ============================================================================
   PROGRAM CONFIGURATION
============================================================================ */

const R = PROGRAM_RULES.regular;

const FIRST = PROGRAM_RULES.firstMonthAllocation;

const RENEWAL = PROGRAM_RULES.monthlyAllocation;


/* ============================================================================
   VERIFY UPDATED PROGRAM RULES
============================================================================ */

if (
  !FIRST ||
  !RENEWAL ||

  FIRST.directReferralCents !== 700 ||

  FIRST.secondLevelReferralCents !== 100 ||

  FIRST.cardLeoCents !== 1000 ||

  FIRST.poolContributionCents !== 200 ||

  RENEWAL.directReferralCents !== 0 ||

  RENEWAL.secondLevelReferralCents !== 0 ||

  RENEWAL.cardLeoCents !== 1800 ||

  RENEWAL.poolContributionCents !== 200
) {
  throw new Error(
    "Install matching one-time referral rules in lib/program-rules.js."
  );
}


/* ============================================================================
   FINANCIAL CONSTANTS
============================================================================ */

export const ACTIVATION_AMOUNT =
  R.enrollmentCents / 100;

export const INITIAL_MEMBERSHIP_AMOUNT =
  R.initialChargeCents / 100;

export const FIRST_MONTH_AMOUNT =
  R.firstMonthCents / 100;

export const FIRST_MONTH_CARDLEO_AMOUNT =
  FIRST.cardLeoCents / 100;

export const RENEWAL_CARDLEO_AMOUNT =
  RENEWAL.cardLeoCents / 100;

export const RECRUITMENT_BONUS_CYCLE_MONTHS =
  PROGRAM_RULES.referral.bonusPayoutIntervalMonths;

export const RECRUITS_PER_BONUS =
  PROGRAM_RULES.referral.personalRecruitsPerMilestone;

export const MEMBERSHIP_AMOUNT =
  R.monthlyCents / 100;

export const CARDLEO_AMOUNT =
  RENEWAL.cardLeoCents / 100;

export const DIRECT_REFERRAL_AMOUNT =
  FIRST.directReferralCents / 100;

export const OVERRIDE_REFERRAL_AMOUNT =
  FIRST.secondLevelReferralCents / 100;

export const COMPANY_BUILDING_AMOUNT =
  PROGRAM_RULES.pool.contributionCentsPerMonthlyPayment / 100;

export const COMPANY_BUILDING_CYCLE_MONTHS =
  PROGRAM_RULES.pool.payoutIntervalMonths;

export const RECRUITMENT_BONUS_AMOUNT =
  PROGRAM_RULES.referral.bonusCentsPerMilestone / 100;

export const FOUNDER_MEMBERSHIP_AMOUNT =
  PROGRAM_RULES.founder.purchaseCents / 100;


/* ============================================================================
   REWARD TRANSACTION TYPES
============================================================================ */

export const REWARD_TRANSACTION_TYPES = Object.freeze({

  MEMBERSHIP_PAYMENT_RECORDED:
    "membership_payment_recorded",

  CARDLEO_ALLOCATION:
    "cardleo_allocation",

  DIRECT_REFERRAL_BONUS:
    "direct_referral_bonus",

  OVERRIDE_REFERRAL_BONUS:
    "override_referral_bonus",

  RECRUITMENT_BONUS:
    "recruitment_bonus",

  COMPANY_BUILDING_ACCRUAL:
    "company_building_accrual",

  COMPANY_BUILDING_RELEASE:
    "company_building_release",

  COMPANY_BUILDING_FORFEIT:
    "company_building_forfeit",

  MANUAL_ADJUSTMENT:
    "manual_adjustment",

  REVERSAL:
    "reversal",

  PAYOUT:
    "payout",

});


/* ============================================================================
   TRANSACTION STATUSES
============================================================================ */

export const REWARD_TRANSACTION_STATUSES = Object.freeze({

  PENDING: "pending",

  POSTED: "posted",

  VOIDED: "voided",

});


/* ============================================================================
   REFERENCE TYPES
============================================================================ */

export const REWARD_REFERENCE_TYPES = Object.freeze({

  MEMBERSHIP: "membership",

  REFERRAL: "referral",

  CYCLE: "cycle",

  MANUAL: "manual",

  SYSTEM: "system",

  PAYOUT: "payout",

  OTHER: "other",

});


/* ============================================================================
   PAYOUT TYPES
============================================================================ */

export const PAYOUT_TYPES = Object.freeze({

  DIRECT_REFERRAL: "direct_referral",

  OVERRIDE_REFERRAL: "override_referral",

  COMPANY_BUILDING: "company_building",

  RECRUITMENT_BONUS: "recruitment_bonus",

  MANUAL: "manual",

});


/* ============================================================================
   INTERNAL CONSTANTS
============================================================================ */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


const AWARD_TYPES = {

  direct:
    "direct_referral_bonus",

  second_level:
    "override_referral_bonus",

  bonus:
    "recruitment_bonus",

  founder_pool:
    "company_building_release",

};


const AWARD_PAYOUTS = {

  direct:
    "direct_referral",

  second_level:
    "override_referral",

  bonus:
    "recruitment_bonus",

  founder_pool:
    "company_building",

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


/* ============================================================================
   UTILITY FUNCTIONS
============================================================================ */

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";


const date = value =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;


const limitOf = (
  value,
  fallback,
  max = 200
) =>
  Number.isSafeInteger(Number(value)) &&
  Number(value) > 0

    ? Math.min(Number(value), max)

    : fallback;


/* ============================================================================
   REWARD ERROR HANDLING
============================================================================ */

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


function reconcile() {

  throw new RewardsError(

    409,

    "REWARDS_RECONCILIATION_REQUIRED",

    "Payment, allocation or award records require review."

  );

}


/* ============================================================================
   MEMBER IDENTITY VALIDATION
============================================================================ */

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


/* ============================================================================
   FINANCIAL VALIDATION
============================================================================ */

function integerCents(value) {

  if (

    typeof value !== "number" &&

    !(

      typeof value === "string" &&

      /^\d+$/.test(value)

    )

  ) {

    throw unavailable();

  }


  const number = Number(value);


  if (

    !Number.isSafeInteger(number) ||

    number < 0

  ) {

    throw unavailable();

  }

  return number;

}


function sumCents(rows, field) {

  return rows.reduce(

    (total, row) => {

      const number =
        total + integerCents(row[field]);

      if (!Number.isSafeInteger(number)) {

        throw unavailable();

      }

      return number;

    },

    0

  );

}


/* ============================================================================
   PAYMENT PERIOD VALIDATION

   Initial regular membership:
   $45 including one membership period.

   Monthly:
   $20 for one membership period.

   Arrears:
   $20 per missed membership period.

   Enrollment:
   $25 with no membership allocation.

   Founder:
   $1,000 with no regular monthly allocation.
============================================================================ */

function validatePeriods(
  kind,
  amount,
  paidAt,
  periods
) {

  if (!Array.isArray(periods)) {

    reconcile();

  }


  const count = periods.length;


  if (

    !date(paidAt) ||

    new Set(periods).size !== count ||

    periods.some(

      day =>
        !/^\d{4}-(0[1-9]|1[0-2])-10$/.test(day)

    )

  ) {

    reconcile();

  }


  switch (kind) {

    case "initial_membership": {

      const next =
        getFirstRegularRenewalUnixTimestamp(
          new Date(paidAt)
        );

      const first = new Date(
        next * 1000
      );

      first.setUTCMonth(
        first.getUTCMonth() - 1
      );


      if (

        amount !== R.initialChargeCents ||

        amount !==
          R.enrollmentCents +
          R.monthlyCents ||

        count !== 1 ||

        periods[0] !==
          first.toISOString().slice(0, 10)

      ) {

        reconcile();

      }

      break;

    }


    case "monthly": {

      if (

        count !== 1 ||

        amount !== R.monthlyCents

      ) {

        reconcile();

      }

      break;

    }


    case "arrears": {

      if (

        !count ||

        amount !== count * R.monthlyCents

      ) {

        reconcile();

      }

      break;

    }


    case "enrollment": {

      if (

        count ||

        amount !== R.enrollmentCents

      ) {

        reconcile();

      }

      break;

    }


    case "founder": {

      if (

        count ||

        amount !==
          PROGRAM_RULES.founder.purchaseCents

      ) {

        reconcile();

      }

      break;

    }


    default:

      reconcile();

  }

}


/* ============================================================================
   PAYMENT AND ALLOCATION RECONCILIATION

   Migration 012 compatibility.

   Initial membership payments use FIRST.
   Monthly renewals and arrears use RENEWAL.

   Direct and second-level commissions are permitted only
   on the verified initial regular membership.
============================================================================ */

function paymentGroups(
  memberId,
  payments,
  allocations,
  paidIds
) {

  const groups = new Map(

    payments.map(payment => [

      payment.id,

      [],

    ])

  );


  if (groups.size !== payments.length) {

    reconcile();

  }


  const kinds = new Map(

    payments.map(payment => [

      payment.id,

      payment.payment_kind,

    ])

  );


  /* Prevent multiple initial membership payments */

  if (

    payments.filter(

      payment =>
        payment.payment_kind ===
        "initial_membership"

    ).length > 1

  ) {

    reconcile();

  }


  const seen = new Set();


  for (const allocation of allocations) {

    const group = groups.get(
      allocation.payment_id
    );


    if (

      !group ||

      allocation.signup_id !== memberId ||

      seen.has(
        allocation.billing_period_start
      )

    ) {

      reconcile();

    }


    seen.add(
      allocation.billing_period_start
    );


    group.push(allocation);


    if (

      !paidIds.has(
        allocation.payment_id
      )

    ) {

      continue;

    }


    const kind = kinds.get(
      allocation.payment_id
    );


    const initial =
      kind === "initial_membership";


    /* Validate payment type and Migration 012 flag */

    if (

      (

        !initial &&

        kind !== "monthly" &&

        kind !== "arrears"

      ) ||

      allocation.is_initial_membership !== initial ||

      (

        !initial &&

        (

          allocation.direct_signup_id != null ||

          allocation.second_level_signup_id != null

        )

      )

    ) {

      reconcile();

    }


    /* Select correct financial rules */

    const S = initial
      ? FIRST
      : RENEWAL;


    const direct =
      allocation.direct_signup_id

        ? S.directReferralCents

        : 0;


    const team =
      allocation.second_level_signup_id

        ? S.secondLevelReferralCents

        : 0;


    const unassigned =

      S.directReferralCents +

      S.secondLevelReferralCents -

      direct -

      team;


    /* Validate complete allocation */

    if (

      integerCents(
        allocation.amount_cents
      ) !== R.monthlyCents ||

      integerCents(
        allocation.direct_cents
      ) !== direct ||

      integerCents(
        allocation.second_level_cents
      ) !== team ||

      integerCents(
        allocation.unallocated_referral_cents
      ) !== unassigned ||

      integerCents(
        allocation.pool_cents
      ) !== S.poolContributionCents ||

      integerCents(
        allocation.cardleo_cents
      ) !== S.cardLeoCents ||

      direct +

        team +

        unassigned +

        S.poolContributionCents +

        S.cardLeoCents !== R.monthlyCents

    ) {

      reconcile();

    }

  }


  /* Verify payment ownership and payment periods */

  for (const payment of payments) {

    if (payment.signup_id !== memberId) {

      reconcile();

    }


    if (!paidIds.has(payment.id)) {

      continue;

    }


    if (

      integerCents(
        payment.expected_cents
      ) !==

      integerCents(
        payment.collected_cents
      )

    ) {

      reconcile();

    }


    validatePeriods(

      payment.payment_kind,

      integerCents(
        payment.collected_cents
      ),

      payment.paid_at,

      groups
        .get(payment.id)
        .map(

          allocation =>
            allocation.billing_period_start

        )

    );

  }


  return groups;

}


/* ============================================================================
   ACTIVATION FEE CALCULATION
============================================================================ */

function activation(payment) {

  return [

    "enrollment",

    "initial_membership",

  ].includes(payment.payment_kind)

    ? R.enrollmentCents

    : 0;

}


/* ============================================================================
   DISABLED LEGACY FINANCIAL WRITES
============================================================================ */

function retired(action) {

  return async () => {

    throw new RewardsError(

      409,

      "LEGACY_REWARD_WRITE_DISABLED",

      action

    );

  };

}


/* ============================================================================
   HISTORICAL RECORD NORMALIZATION

   Historical balances remain separate from the current ledger.
============================================================================ */

function historical(row, kind) {

  if (!row) {

    return null;

  }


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

    "total_cardleo_allocated total_direct_referral_earned total_override_earned company_building_pending company_building_released company_building_forfeited total_member_revenue_processed total_rewards_earned total_rewards_paid cycle_number required_paid_months paid_months_count company_building_accrued amount_charged cardleo_amount direct_referral_amount override_amount company_building_amount payment_month amount"
      .split(" ")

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

    const fallback =
      field === "required_paid_months"
        ? 4
        : 0;


    result[camel(field)] = numeric.has(field)

      ? Number(
          row[field] ?? fallback
        )

      : field.endsWith("_at")

        ? date(row[field])

        : field === "metadata"

          ? row.metadata || {}

          : row[field] ??
            defaults[field] ??
            null;

  }


  return result;

}


/* ============================================================================
   REWARDS SERVICE
============================================================================ */

export function createRewardsService({

  getClient = async () =>
    (
      await import("./supabase-admin.js")
    ).supabaseAdmin,

  getEntitlements = getMemberEntitlements,

  verifyInvoice = recordPaidInvoice,

  verifyCheckout = recordPaidCheckoutSession,

  timeoutMs = 8000,

} = {}) {


  /* ==========================================================================
     TIMEOUT VALIDATION
  ========================================================================== */

  if (

    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000

  ) {

    throw new TypeError(
      "Invalid rewards timeout."
    );

  }


  /* ==========================================================================
     BOUNDED ASYNC REQUESTS
  ========================================================================== */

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


  /* ==========================================================================
     DATABASE READ
  ========================================================================== */

  async function read(
    query,
    optionalLegacy = false
  ) {

    const result = await bounded(

      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )

    );


    if (result.error) {

      if (

        optionalLegacy &&

        [
          "42P01",
          "PGRST205",
        ].includes(result.error.code)

      ) {

        return null;

      }

      throw unavailable();

    }


    return result.data;

  }


  /* ==========================================================================
     PAGINATED DATABASE READ
  ========================================================================== */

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


  /* ==========================================================================
     LEGACY REWARD HISTORY
  ========================================================================== */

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

        [
          "transactionType",
          "transaction_type",
        ],

        [
          "transactionStatus",
          "transaction_status",
        ],

        [
          "referenceType",
          "reference_type",
        ],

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


  /* ==========================================================================
     HISTORICAL OPENING BALANCE
  ========================================================================== */

  async function readOpeningBalance(
    client,
    memberId
  ) {

    const result = await bounded(

      client

        .from("clr_legacy_opening_balances")

        .select(
          "signup_id,direct_cents,team_cents,total_cents,currency,reconciliation_status,source"
        )

        .eq("signup_id", memberId)

        .maybeSingle()

        .abortSignal(
          AbortSignal.timeout(timeoutMs)
        )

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

      ![

        "pending_review",

        "reconciled",

      ].includes(
        row.reconciliation_status
      )

    ) {

      throw unavailable();

    }


    function openingCents(value) {

      if (

        typeof value !== "number" &&

        !(

          typeof value === "string" &&

          /^\d+$/.test(value)

        )

      ) {

        throw unavailable();

      }

      return integerCents(value);

    }


    const directCents = openingCents(
      row.direct_cents
    );

    const teamCents = openingCents(
      row.team_cents
    );

    const totalCents = openingCents(
      row.total_cents
    );


    if (

      !Number.isSafeInteger(
        directCents + teamCents
      ) ||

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

      reconciliationStatus:
        row.reconciliation_status,

      historicalOnly: true,

      mergedIntoCurrentLedger: false,

      payoutEligible: null,

      payableCents: null,

    };

  }


  /* ==========================================================================
     OPTIONAL HISTORICAL BALANCE
  ========================================================================== */

  async function optionalOpeningBalance(
    client,
    memberId
  ) {

    try {

      return await readOpeningBalance(
        client,
        memberId
      );

    } catch {

      return {

        status: "unavailable",

        memberId,

        historicalOnly: true,

        payoutEligible: null,

      };

    }

  }


  /* ==========================================================================
     CURRENT FINANCIAL LEDGER SNAPSHOT
  ========================================================================== */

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

      optionalOpeningBalance(
        client,
        memberId
      ),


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


    /* ========================================================================
       AWARD VALIDATION

       Commission amounts come from the first-month rules.
       Monthly renewals have zero commission rates.
    ======================================================================== */

    const awardKeys = new Set();


    const fixed = {

      direct:
        FIRST.directReferralCents,

      second_level:
        FIRST.secondLevelReferralCents,

      bonus:
        PROGRAM_RULES.referral.bonusCentsPerMilestone,

    };


    for (const award of awards) {

      if (

        award.recipient_signup_id !== memberId ||

        !award.award_key ||

        awardKeys.has(
          award.award_key
        ) ||

        !Object.hasOwn(
          AWARD_TYPES,
          award.award_kind
        ) ||

        (

          Object.hasOwn(
            fixed,
            award.award_kind
          ) &&

          integerCents(
            award.amount_cents
          ) !== fixed[award.award_kind]

        )

      ) {

        reconcile();

      }


      awardKeys.add(
        award.award_key
      );


      if (

        !AWARD_TYPES[award.award_kind] ||

        !AWARD_STATUSES.has(
          award.status
        ) ||

        award.currency !== "usd"

      ) {

        throw unavailable();

      }


      integerCents(
        award.amount_cents
      );

    }


    /* ========================================================================
       AWARD ID VALIDATION
    ======================================================================== */

    const byAward = new Map(

      awards.map(award => [

        award.id,

        award,

      ])

    );


    if (byAward.size !== awards.length) {

      reconcile();

    }


    /* ========================================================================
       PAYOUT RECONCILIATION
    ======================================================================== */

    const settledIds = new Set();


    for (const payoutItem of items) {

      if (

        payoutItem.recipient_signup_id !== memberId

      ) {

        reconcile();

      }


      if (payoutItem.status === "settled") {

        if (

          settledIds.has(
            payoutItem.award_id
          )

        ) {

          reconcile();

        }


        settledIds.add(
          payoutItem.award_id
        );

      }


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


    /* ========================================================================
       PAYMENT VALIDATION
    ======================================================================== */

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

            Number(
              payment.refunded_cents
            ) === 0

        )

        .map(payment => payment.id)

    );


    /* ========================================================================
       INITIAL AND MONTHLY PAYMENT RECONCILIATION
    ======================================================================== */

    const grouped = paymentGroups(

      memberId,

      payments,

      allocations,

      paidIds

    );


    const fees = sumCents(

      payments

        .filter(

          payment =>
            paidIds.has(payment.id)

        )

        .map(payment => ({

          fee: activation(payment),

        })),

      "fee"

    );


    const validAllocations = allocations.filter(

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

      [...AWARD_STATUSES].map(

        status => [

          status,

          sumCents(

            awards.filter(

              award =>
                award.status === status

            ),

            "amount_cents"

          ),

        ]

      )

    );


    const latest = (list, field) =>

      list

        .map(row => date(row[field]))

        .filter(Boolean)

        .sort()

        .at(-1) || null;


    /* ========================================================================
       MEMBER REWARD ACCOUNT
    ======================================================================== */

    const account = {

      memberId,

      profileId: null,

      ledgerSource: "clr",

      historicalOpeningBalance,


      accountStatus:

        member.entitlements.payoutMembershipEligible

          ? "active"

          : "restricted",


      membershipType:

        member.entitlements.membershipType,


      totalActivationFees:

        fees / 100,


      totalCardleoIncludingActivation:

        integerCents(

          fees +

          sumCents(

            validAllocations,

            "cardleo_cents"

          )

        ) / 100,


      totalUnallocatedReferralAmount:

        sumCents(

          validAllocations,

          "unallocated_referral_cents"

        ) / 100,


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

              award.award_kind === "founder_pool" &&

              award.status !== "paid"

          ),

          "amount_cents"

        ) / 100,


      companyBuildingReleased:

        sumCents(

          kept.filter(

            award =>

              award.award_kind === "founder_pool" &&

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


      payoutVerificationRequired: true,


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
              award.award_kind === "direct"

          ),

          "earned_at"

        ),


      lastOverrideAt:

        latest(

          awards.filter(

            award =>
              award.award_kind === "second_level"

          ),

          "earned_at"

        ),


      lastCompanyBuildingReleaseAt:

        latest(

          settled.filter(

            payoutItem =>

              byAward.get(
                payoutItem.award_id
              ).award_kind === "founder_pool"

          ),

          "settled_at"

        ),


      createdAt: null,

      updatedAt: null,

    };


    /* ========================================================================
       REWARD TRANSACTION HISTORY
    ======================================================================== */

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

          Number(
            award.amount_cents
          ) / 100,


        currencyCode: "USD",


        title: {

          direct:
            "One-time direct referral commission",

          second_level:
            "One-time second-level commission",

          bonus:
            "Recruitment milestone bonus",

          founder_pool:
            "Quarterly founder pool share",

        }[award.award_kind],


        description: null,


        referenceType:

          award.award_kind === "founder_pool"

            ? "cycle"

            : "referral",


        referenceId:

          award.pool_period_id ||

          award.allocation_id ||

          award.id,


        metadata: {

          milestoneNumber:

            award.milestone_number || null,

          holdReleaseAt:

            date(award.hold_release_at),

          poolStateCode:

            award.pool_state_code || null,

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

            String(a.postedAt || "")

          ) ||

          String(a.id).localeCompare(

            String(b.id)

          )

      );


    /* ========================================================================
       PAYOUT HISTORY
    ======================================================================== */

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

          payoutItem.status === "settled"

            ? "paid"

            : payoutItem.status,


        amount:

          Number(
            payoutItem.amount_cents
          ) / 100,


        currencyCode: "USD",

        periodStart: null,

        periodEnd: null,

        paidAt: date(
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

          date(payoutItem.created_at),


        updatedAt: null,

      }))

      .sort(

        (a, b) =>

          String(
            b.createdAt || ""
          ).localeCompare(

            String(a.createdAt || "")

          ) ||

          String(a.id).localeCompare(

            String(b.id)

          )

      );


    /* ========================================================================
       MEMBERSHIP PAYMENT HISTORY
    ======================================================================== */

    const paymentRows = payments

      .map(payment => {

        const periods = grouped.get(
          payment.id
        );


        const funded =
          paidIds.has(payment.id)

            ? periods

            : [];


        const fee =
          paidIds.has(payment.id)

            ? activation(payment)

            : 0;


        return {

          id: payment.id,


          activationFeeAmount:

            fee / 100,


          firstMonthAmount:

            funded.length &&

            payment.payment_kind ===
              "initial_membership"

              ? FIRST_MONTH_AMOUNT

              : 0,


          monthlyMembershipAmount:

            sumCents(

              funded,

              "amount_cents"

            ) / 100,


          cardleoIncludingActivation:

            (

              fee +

              sumCents(

                funded,

                "cardleo_cents"

              )

            ) / 100,


          unallocatedReferralAmount:

            sumCents(

              funded,

              "unallocated_referral_cents"

            ) / 100,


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

            date(payment.created_at),


          updatedAt: null,

        };

      })

      .sort(

        (a, b) =>

          String(
            b.paidAt || ""
          ).localeCompare(

            String(a.paidAt || "")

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

      entitlements: member.entitlements,

    };

  }


  /* ==========================================================================
     SAFE SERVICE WRAPPER
  ========================================================================== */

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


  /* ==========================================================================
     GET REWARD ACCOUNT
  ========================================================================== */

  const getRewardAccount = safe(

    async target => {

      const who = identity(target);


      return who.profileId

        ? legacy(
            "account",
            who.profileId
          )

        : (
            await snapshot(who.memberId)
          ).account;

    }

  );


  /* ==========================================================================
     GET MEMBERSHIP CYCLES
  ========================================================================== */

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


  /* ==========================================================================
     GET OPEN MEMBERSHIP CYCLE
  ========================================================================== */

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


  /* ==========================================================================
     GET MEMBERSHIP PAYMENTS
  ========================================================================== */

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

            limitOf(options.limit, 24)

          );

    }

  );


  /* ==========================================================================
     GET REWARD HISTORY
  ========================================================================== */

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

        await snapshot(who.memberId)

      ).history

        .filter(

          transaction =>

            (

              !text(options.transactionType) ||

              transaction.transactionType ===

                text(
                  options.transactionType
                ).toLowerCase()

            ) &&

            (

              !text(options.transactionStatus) ||

              transaction.transactionStatus ===

                text(
                  options.transactionStatus
                ).toLowerCase()

            ) &&

            (

              !text(options.referenceType) ||

              transaction.referenceType ===

                text(
                  options.referenceType
                ).toLowerCase()

            )

        )

        .slice(

          0,

          limitOf(options.limit, 20)

        );

    }

  );


  /* ==========================================================================
     GET REWARD PAYOUTS
  ========================================================================== */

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

        await snapshot(who.memberId)

      ).payoutRows

        .filter(

          payout =>

            !text(options.payoutType) ||

            payout.payoutType ===

              text(
                options.payoutType
              ).toLowerCase()

        )

        .slice(

          0,

          limitOf(options.limit, 20)

        );

    }

  );


  /* ==========================================================================
     REWARD ACCOUNT COMPATIBILITY HELPERS
  ========================================================================== */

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


  /* ==========================================================================
     VERIFIED MEMBERSHIP PAYMENT RECORDING

     Payment amounts cannot be supplied manually through
     this rewards service.

     Stripe references are verified by the payment ledger.
  ========================================================================== */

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


      /* Validate Stripe payment reference */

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


      /* Stripe invoice verification */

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

      }


      /* Stripe Checkout verification */

      else if (

        /^cs_[A-Za-z0-9_]+$/.test(key) &&

        !options.invoiceId

      ) {

        result = await bounded(

          verifyCheckout({

            memberId,

            checkoutSessionId: key,

          })

        );

      }


      else {

        throw new RewardsError(

          400,

          "VERIFIED_PAYMENT_REFERENCE_REQUIRED",

          "Provide a Stripe invoice ID or regular membership checkout ID."

        );

      }


      if (result?.skipped === true) {

        return result;

      }


      const payment = result?.payment;


      /* Verify returned payment identity */

      if (

        !payment ||

        payment.memberId !== memberId ||

        payment.currency !== "usd" ||

        (

          key.startsWith("in_") &&

          payment.invoiceId !== key

        )

      ) {

        reconcile();

      }


      /* Verify successful payment processing */

      if (result.usable === true) {

        if (

          result.recorded !== true ||

          result.requiresReview !== false ||

          payment.status !== "paid" ||

          payment.refundedCents !== 0 ||

          payment.expectedCents !==
            payment.collectedCents ||

          !Array.isArray(
            result.billingPeriodStarts
          )

        ) {

          reconcile();

        }


        validatePeriods(

          payment.paymentKind,

          integerCents(
            payment.collectedCents
          ),

          payment.paidAt,

          result.billingPeriodStarts

        );

      }


      return result;

    }

  );


  /* ==========================================================================
     COMPLETE REWARDS DASHBOARD
  ========================================================================== */

  const getRewardDashboard = safe(

    async (

      target,

      {
        recentLimit = 10,
      } = {}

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


      /* Historical dashboard */

      if (who.profileId) {

        const results = await Promise.allSettled([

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
              result.status !== "fulfilled"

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

      }


      /* Current financial ledger dashboard */

      else {

        const current = await snapshot(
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


        /* ====================================================================
           DASHBOARD FINANCIAL SUMMARY
        ==================================================================== */

        summary: {

          historicalOpeningBalance:

            account?.historicalOpeningBalance ||

            null,


          regularActivationAmount:

            ACTIVATION_AMOUNT,


          regularFirstMonthAmount:

            FIRST_MONTH_AMOUNT,


          regularSignupTotal:

            INITIAL_MEMBERSHIP_AMOUNT,


          recruitmentBonusCycleMonths:

            RECRUITMENT_BONUS_CYCLE_MONTHS,


          qualifyingRecruitsPerBonus:

            RECRUITS_PER_BONUS,


          totalActivationFees:

            account?.totalActivationFees ??

            null,


          totalCardleoIncludingActivation:

            account?.totalCardleoIncludingActivation ??

            null,


          membershipMonthlyAmount:

            entitlements?.isLifetimeFounder

              ? 0

              : MEMBERSHIP_AMOUNT,


          /* Monthly renewal revenue */

          cardleoAmount:

            CARDLEO_AMOUNT,


          /* Initial membership revenue */

          firstMonthCardleoAmount:

            FIRST_MONTH_CARDLEO_AMOUNT,


          initialCardleoIncludingActivation:

            ACTIVATION_AMOUNT +

            FIRST_MONTH_CARDLEO_AMOUNT,


          /* Renewal financial rules */

          renewalCardleoAmount:

            RENEWAL_CARDLEO_AMOUNT,


          renewalDirectReferralAmount: 0,


          renewalOverrideReferralAmount: 0,


          /* One-time commission rules */

          referralCommissionPaymentType:

            "initial_membership",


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


          /* Recorded financial totals */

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


          payoutVerificationRequired: true,

        },

      };

    }

  );


  /* ==========================================================================
     SERVICE EXPORTS
  ========================================================================== */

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


    /* Disabled legacy financial operations */


    ensureOpenMembershipCycle:

      retired(

        "Per-member paid-month cycles have been replaced by the shared three-month founder pool. Use the pool-period workflow."

      ),


    releaseCompanyBuildingCycle:

      retired(

        "Use an approved shared pool period and the payout workflow. A member cycle cannot release pool money."

      ),


    forfeitCompanyBuildingCycle:

      retired(

        "Missed payments do not delete teams or forfeit a member-cycle pool balance. Reconcile adjustments through the financial ledger."

      ),


    createRewardTransaction:

      retired(

        "Create verified payment allocations or recruitment awards through the financial ledger. Direct legacy transaction inserts are disabled."

      ),


    createManualRewardTransaction:

      retired(

        "Manual financial adjustments require an authorized, audited ledger correction workflow. Legacy inserts are disabled."

      ),


    createRewardPayout:

      retired(

        "Prepare and process payout items through the approved payout workflow. Caller-supplied amounts cannot create payouts."

      ),


    markPayoutPaid:

      retired(

        "Only a retrieved, verified provider settlement can mark a payout paid."

      ),

  });

}


/* ============================================================================
   DEFAULT REWARDS SERVICE INSTANCE
============================================================================ */

const rewards = createRewardsService();


/* ============================================================================
   NAMED EXPORTS
============================================================================ */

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


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default rewards;