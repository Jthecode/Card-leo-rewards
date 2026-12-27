/**
 * File 14 — lib/financial-test-scenarios.js
 *
 * Card Leo Rewards
 * Financial testing scenarios
 *
 * Deterministic arithmetic and in-memory business-rule checks.
 *
 * No credentials, database, provider SDK, network,
 * email or live payments.
 *
 * PASS means these checks passed.
 * Production and integration verification remain separate.
 */

import {
  PROGRAM_RULES
} from "./program-rules.js";

import {
  createFinancialSandbox,
  FinancialSandboxError
} from "./financial-sandbox.js";

// ============================================================
// IMMUTABLE RESULTS
// ============================================================

const freeze = value => {

  if (

    value &&

    typeof value === "object" &&

    !Object.isFrozen(value)

  ) {

    for (
      const child of Object.values(value)
    ) {

      freeze(child);

    }

    Object.freeze(value);

  }

  return value;

};

// ============================================================
// VERIFICATION STATUS
// ============================================================

const verification = () => ({

  productionVerified: false,

  providerVerified: false,

  databaseVerified: false,

  stripeSandboxExecuted: false,

  realPaymentsExecuted: false

});

// ============================================================
// FINANCIAL REQUIREMENTS
// ============================================================

export const FINANCIAL_REQUIREMENTS = freeze({

  initialChargeCents:
    PROGRAM_RULES.regular.initialChargeCents,

  firstMonthCents:
    PROGRAM_RULES.regular.firstMonthCents,

  billingDay:
    PROGRAM_RULES.regular.monthlyBillingDay,

  enrollmentCents:
    PROGRAM_RULES.regular.enrollmentCents,

  monthlyCents:
    PROGRAM_RULES.regular.monthlyCents,

  directCents:
    PROGRAM_RULES.monthlyAllocation.directReferralCents,

  secondLevelCents:
    PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents,

  poolContributionCents:
    PROGRAM_RULES.monthlyAllocation.poolContributionCents,

  companyCents:
    PROGRAM_RULES.monthlyAllocation.cardLeoCents,

  bonusCents:
    PROGRAM_RULES.referral.bonusCentsPerMilestone,

  recruitsPerBonus:
    PROGRAM_RULES.referral.personalRecruitsPerMilestone,

  founderPriceCents:
    PROGRAM_RULES.founder.purchaseCents,

  foundersPerState:
    PROGRAM_RULES.founder.maximumPerState,

  poolCount:
    PROGRAM_RULES.pool.numberOfPools,

  poolPayoutIntervalMonths:
    PROGRAM_RULES.pool.payoutIntervalMonths

});

// ============================================================
// CONFIRMED OWNER RULES
// ============================================================

export const CONFIRMED_OWNER_RULES = Object.freeze({

  enrollment:
    "Regular signup costs $45. The $25 activation earns no commissions or pool credit. The other $20 pays for the signup month.",

  monthly:
    "Renewals cost $20 on the 10th starting the following month. Each qualifying $20 payment contributes $2 to the pool.",

  referrals:
    "Commissions arise only from successful $20 payments. The payer’s direct sponsor receives $7; that sponsor’s sponsor receives $1. The $100 bonus repeats at every 10 personal recruits through the user’s portal: 10, 20, 30 and so on.",

  founderMembership:
    "$1,000 once replaces the $25 enrollment and $20 monthly fees for founders and provides lifetime membership.",

  founderCap:
    "Only 100 founders per state. The state where a founder opens membership remains fixed.",

  founderRecruiting:
    "Founders retain their referral link and portal recruiting access. They can earn direct and second-level commissions from recruited regular members’ successful $20 payments and repeating personal recruitment bonuses without paying a monthly fee themselves.",

  founderDistributions:
    "There is one $2 pool, paid once every three months, four payouts per year. Distributions are equal among eligible founders within each state, capped at 100 founders per state. The one-time payment maintains founder membership eligibility.",

  founderRefundPolicy:
    "Owner policy is no voluntary founder refunds. Mandatory processor, dispute and accounting handling still require implementation.",

  payoutGates:
    "The 30-day hold and four-recruit requirement apply to commissions, bonuses and founder distributions. Membership entitlement is separate from payout eligibility.",

  delinquency:
    "Failed monthly payment suspends benefits for that month. Team members and relationships are retained.",

  reactivation:
    "Missed monthly payments must be brought current: two missed months require $40. Successful collection must be verified before benefits reactivate.",

  costs:
    "Card Leo bears processing, virtual-card, refund and related operational costs. No extra member charge has been authorized."

});

// ============================================================
// FINANCIAL ARITHMETIC SCENARIOS
// ============================================================

export function runArithmeticScenarios() {

  const r = FINANCIAL_REQUIREMENTS;

  const checks = [];

  function check(
    id,
    title,
    actual,
    expected
  ) {

    checks.push({

      id,

      title,

      status:
        actual === expected
          ? "PASS"
          : "FAIL",

      actual,

      expected,

      scope:
        "arithmetic_only"

    });

  }

  // ==========================================================
  // INITIAL MEMBERSHIP PAYMENT
  // ==========================================================

  check(

    "initial-total",

    "Signup is $45",

    r.initialChargeCents,

    4500

  );

  check(

    "initial-components",

    "Activation plus first month",

    r.enrollmentCents +
      r.firstMonthCents,

    r.initialChargeCents

  );

  check(

    "first-month",

    "First month costs $20",

    r.firstMonthCents,

    2000

  );

  check(

    "renewal-day",

    "Renewal day",

    r.billingDay,

    10

  );

  // ==========================================================
  // MONTHLY MEMBERSHIP ALLOCATION
  // ==========================================================

  check(

    "monthly-total",

    "$20 allocation balances before processing fees and bonus funding",

    r.directCents +

    r.secondLevelCents +

    r.poolContributionCents +

    r.companyCents,

    r.monthlyCents

  );

  // ==========================================================
  // DIRECT REFERRALS
  // ==========================================================

  check(

    "ten-direct",

    "Ten $7 direct commissions total $70",

    r.directCents * 10,

    7000

  );

  // ==========================================================
  // SECOND-LEVEL REFERRALS
  // ==========================================================

  check(

    "ten-second",

    "Ten $1 second-level commissions total $10",

    r.secondLevelCents * 10,

    1000

  );

  // ==========================================================
  // TEAM-BUILDING BONUS
  // ==========================================================

  check(

    "bonus-ten",

    "A $100 bonus requires 10 personally recruited qualifying members",

    Math.floor(
      10 / r.recruitsPerBonus
    ) * r.bonusCents,

    10000

  );

  check(

    "bonus-twenty",

    "Twenty personal recruits complete two $100 milestones ($200 total)",

    Math.floor(
      20 / r.recruitsPerBonus
    ) * r.bonusCents,

    20000

  );

  check(

    "bonus-thirty",

    "Thirty personal recruits complete three $100 milestones ($300 total)",

    Math.floor(
      30 / r.recruitsPerBonus
    ) * r.bonusCents,

    30000

  );

  // ==========================================================
  // QUARTERLY FOUNDER POOL
  // ==========================================================

  check(

    "pool-three-month-example",

    "Example: 2,000 paid $20 invoices each month contribute $12,000 over three months",

    2000 *

    r.poolContributionCents *

    r.poolPayoutIntervalMonths,

    1200000

  );

  check(

    "pool-three-month-100",

    "Example: a $12,000 distribution balance divided by 100 eligible founders is $120 each",

    1200000 /
      r.foundersPerState,

    12000

  );

  // ==========================================================
  // BONUS THRESHOLD
  // ==========================================================

  check(

    "bonus-nine",

    "Nine qualifying recruits do not complete a ten-member milestone",

    Math.floor(
      9 / r.recruitsPerBonus
    ) * r.bonusCents,

    0

  );

  // ==========================================================
  // FOUNDER GROSS MEMBERSHIP REVENUE
  // ==========================================================

  check(

    "founder-gross",

    "100 founder memberships at $1,000 gross $100,000",

    r.foundersPerState *
      r.founderPriceCents,

    10000000

  );

  // ==========================================================
  // FOUNDER POOL EXAMPLES
  // ==========================================================

  check(

    "founder-example",

    "Example: 2,000 contributions of $2 total $4,000",

    2000 *
      r.poolContributionCents,

    400000

  );

  check(

    "founder-example-20",

    "Example: $4,000 divided by 20 founders is $200 each",

    400000 / 20,

    20000

  );

  check(

    "founder-example-100",

    "Example: $4,000 divided by 100 founders is $40 each",

    400000 / 100,

    4000

  );

  return freeze({

    scope:
      "arithmetic_only",

    checks,

    ...verification(),

    note:
      "These examples verify arithmetic, not charging, eligibility, cap enforcement, ledger posting, or payouts."

  });

}

// ============================================================
// REMAINING OWNER POLICY DECISIONS
// ============================================================

export const OWNER_DECISIONS = freeze([

  {

    id: "pool-state-allocation",

    question:
      "For the single pool with a 100-founder cap per state, how is the distribution balance attributed across states: payer-state contributions or another formula?"

  },

  {

    id: "bonus-qualification",

    question:
      "Must a personal recruit make a first $20 payment to count toward the repeating $100 bonus and four-recruit gate? Do lifetime founder recruits count?"

  },

  {

    id: "missing-sponsor",

    question:
      "Where do the $7 and $1 go if the relevant sponsor is absent or ineligible?"

  },

  {

    id: "payout-dates",

    question:
      "Confirm the first three-month pool period, payout date/timezone, and when the 30-day hold begins. Are ordinary commission payout dates still the 1st and 3rd?"

  }

]);

// ============================================================
// FINANCIAL MODEL POLICY ASSUMPTIONS
//
// These values are used by the isolated testing model.
// ============================================================

export const FINANCIAL_MODEL_POLICY_ASSUMPTIONS =
  freeze({

    qualification:
      "first_monthly_payment",

    holdStart:
      "award_created_at",

    poolSplit:
      "equal_all_eligible_founders",

    poolAnchor:
      "2026-01-01T00:00:00.000Z"

  });

// ============================================================
// SIMULATION START DATE
// ============================================================

const START =
  "2026-01-10T00:00:00.000Z";

// ============================================================
// QUARTERLY PERIOD
// ============================================================

const QUARTER = freeze({

  distributionId:
    "sim_quarter",

  periodStart:
    "2026-01-01T00:00:00.000Z",

  periodEnd:
    "2026-04-01T00:00:00.000Z"

});

// ============================================================
// CREATE TEST MODEL
// ============================================================

const create = () =>

  createFinancialSandbox({

    startAt:
      START,

    policy:
      FINANCIAL_MODEL_POLICY_ASSUMPTIONS

  });

// ============================================================
// REGISTER TEST MEMBER
// ============================================================

function register(

  model,

  id,

  kind = "regular",

  parent = null,

  state = "FL"

) {

  return model.registerMember({

    memberId:
      `sim_${id}`,

    membershipType:
      kind,

    state,

    referrerId:

      parent

        ? `sim_${parent}`

        : null

  });

}

// ============================================================
// RECORD TEST PAYMENT
// ============================================================

function pay(

  model,

  id,

  kind,

  amountCents,

  periods = [],

  suffix = ""

) {

  return model.recordPayment({

    paymentId:
      `sim_${id}_${kind}${suffix}`,

    memberId:
      `sim_${id}`,

    kind,

    amountCents,

    currency:
      "usd",

    periods

  });

}

// ============================================================
// ACTIVATE MEMBERSHIP
//
// Regular = $45 combined payment.
// Founder = $1,000 lifetime payment.
// ============================================================

function activate(

  model,

  id,

  kind = "regular",

  parent = null,

  state = "FL"

) {

  register(

    model,

    id,

    kind,

    parent,

    state

  );

  return kind === "founder"

    ? pay(

        model,

        id,

        "founder",

        FINANCIAL_REQUIREMENTS.founderPriceCents

      )

    : pay(

        model,

        id,

        "initial_membership",

        FINANCIAL_REQUIREMENTS.initialChargeCents

      );

}

// ============================================================
// GENERATE QUALIFYING RECRUITS
// ============================================================

function recruits(

  model,

  parent,

  count

) {

  for (

    let i = 0;

    i < count;

    i++

  ) {

    activate(

      model,

      `${parent}_r${i}`,

      "regular",

      parent

    );

  }

}

// ============================================================
// SUM REWARD AWARDS
// ============================================================

const sumAwards = (

  model,

  kind

) =>

  model

    .getSnapshot()

    .awards

    .filter(

      award => award.kind === kind

    )

    .reduce(

      (sum, award) =>

        sum + award.amountCents,

      0

    );

// ============================================================
// FINANCIAL MODEL SCENARIOS
// ============================================================

export function runModelScenarios() {

  const checks = [];

  // ==========================================================
  // INDIVIDUAL SCENARIO EXECUTOR
  // ==========================================================

  function scenario(

    id,

    title,

    run

  ) {

    let count = 0;

    const check = (

      label,

      actual,

      expected

    ) => {

      checks.push({

        id:
          `${id}-${++count}`,

        title:
          `${title}: ${label}`,

        status:

          Object.is(actual, expected)

            ? "PASS"

            : "FAIL",

        actual,

        expected,

        scenarioId:
          id,

        scope:
          "isolated_financial_model"

      });

    };

    const rejects = (

      label,

      action,

      expectedCode

    ) => {

      let code = "NO_ERROR";

      try {

        action();

      } catch (error) {

        code =

          error instanceof FinancialSandboxError

            ? error.code

            : "UNEXPECTED_ERROR";

      }

      check(

        label,

        code,

        expectedCode

      );

    };

    try {

      run(

        check,

        rejects

      );

    } catch {

      check(

        "scenario completed without an unexpected exception",

        false,

        true

      );

    }

  }

  // ==========================================================
  // SCENARIO 1 — $45 INITIAL MEMBERSHIP
  // ==========================================================

  scenario(

    "initial",

    "$45 signup",

    (check, rejects) => {

      const m = create();

      register(

        m,

        "member"

      );

      const before =
        JSON.stringify(m.getSnapshot());

      // Reject $25 as a complete membership payment.

      rejects(

        "activation alone is not a full signup",

        () => pay(

          m,

          "member",

          "initial_membership",

          2500

        ),

        "INVALID_INITIAL_PAYMENT"

      );

      // Reject an incorrect first membership month.

      rejects(

        "wrong first month",

        () => pay(

          m,

          "member",

          "initial_membership",

          4500,

          ["2025-12"]

        ),

        "INVALID_INITIAL_PAYMENT"

      );

      check(

        "rejections preserve state",

        JSON.stringify(
          m.getSnapshot()
        ) === before,

        true

      );

      // Process the correct $45 payment.

      const receipt = pay(

        m,

        "member",

        "initial_membership",

        4500

      );

      const profile =

        m.getMemberProfile({

          memberId:
            "sim_member"

        });

      const t =
        m.getSnapshot().totals;

      check(

        "single receipt",

        profile.payments.length,

        1

      );

      check(

        "one payment",

        t.paymentCount,

        1

      );

      check(

        "cash",

        t.modelCashCents,

        4500

      );

      check(

        "activation",

        receipt.activationCents,

        2500

      );

      check(

        "first month",

        receipt.firstMonthCents,

        2000

      );

      check(

        "paid month",

        profile.member.paidPeriods.join(","),

        "2026-01"

      );

      check(

        "first renewal",

        receipt.nextBillingDate,

        "2026-02-10"

      );

      check(

        "active",

        profile.member.benefitsActive,

        true

      );

      check(

        "company plus activation",

        t.enrollmentCollectedCents +

        t.companyAllocatedCents,

        3500

      );

      check(

        "pool",

        t.poolContributedCents,

        200

      );

      // Prevent another enrollment.

      rejects(

        "second activation",

        () => pay(

          m,

          "member",

          "initial_membership",

          4500,

          [],

          "_again"

        ),

        "INVALID_ENROLLMENT_PAYMENT"

      );

      // Advance to the next membership renewal.

      m.advanceTo({

        at:
          "2026-02-10T14:00:00.000Z"

      });

      pay(

        m,

        "member",

        "monthly",

        2000,

        ["2026-02"]

      );

      const after =
        m.getSnapshot().totals;

      check(

        "cash after renewal",

        after.modelCashCents,

        6500

      );

      check(

        "activation charged once",

        after.enrollmentCollectedCents,

        2500

      );

      check(

        "two pool contributions",

        after.poolContributedCents,

        400

      );

    }

  );

  // ==========================================================
  // SCENARIO 2 — EASTERN TIME YEAR ROLLOVER
  // ==========================================================

  scenario(

    "rollover",

    "Eastern calendar rollover",

    check => {

      const m = createFinancialSandbox({

        startAt:
          "2027-01-01T02:00:00.000Z"

      });

      const receipt = activate(

        m,

        "a"

      );

      check(

        "December signup",

        receipt.periods[0],

        "2026-12"

      );

      check(

        "January renewal",

        receipt.nextBillingDate,

        "2027-01-10"

      );

      m.advanceTo({

        at:
          "2027-01-11T14:00:00.000Z"

      });

      check(

        "retry preserves month",

        pay(

          m,

          "a",

          "initial_membership",

          4500

        ).periods[0],

        "2026-12"

      );

      check(

        "retry preserves balance",

        m.getSnapshot().totals.modelCashCents,

        4500

      );

    }

  );

  // ==========================================================
  // SCENARIO 3 — LEGACY $25 ACTIVATION
  // ==========================================================

  scenario(

    "enrollment",

    "Legacy $25 activation only",

    check => {

      const m = create();

      register(m, "member");

      pay(

        m,

        "member",

        "enrollment",

        2500

      );

      const s =
        m.getSnapshot();

      check(

        "collected cents",

        s.totals.enrollmentCollectedCents,

        2500

      );

      check(

        "no commission awards",

        s.awards.length,

        0

      );

      check(

        "no pool contribution",

        s.totals.poolContributedCents,

        0

      );

      check(

        "monthly payment still required",

        m.getMember("sim_member").benefitsActive,

        false

      );

    }

  );

  // ==========================================================
  // SCENARIO 4 — MONTHLY REWARD ALLOCATION
  // ==========================================================

  scenario(

    "monthly",

    "$20 monthly split",

    check => {

      const m = create();

      activate(
        m,
        "root",
        "founder"
      );

      activate(
        m,
        "parent",
        "founder",
        "root"
      );

      activate(
        m,
        "payer",
        "regular",
        "parent"
      );

      const t =
        m.getSnapshot().totals;

      check(

        "direct $7",

        sumAwards(m, "direct"),

        700

      );

      check(

        "second level $1",

        sumAwards(m, "second_level"),

        100

      );

      check(

        "pool $2",

        t.poolContributedCents,

        200

      );

      check(

        "Card Leo $10",

        t.companyAllocatedCents,

        1000

      );

      check(

        "conserves $20",

        sumAwards(m, "direct") +

        sumAwards(m, "second_level") +

        t.poolContributedCents +

        t.companyAllocatedCents +

        t.unallocatedReferralCents,

        2000

      );

      check(

        "second-level recipient",

        m.getSnapshot().awards.find(

          a => a.kind === "second_level"

        )?.memberId,

        "sim_root"

      );

    }

  );

  // ==========================================================
  // SCENARIO 5 — MISSING SPONSORS
  // ==========================================================

  scenario(

    "missing-sponsor",

    "Unassigned commissions",

    check => {

      const m = create();

      activate(m, "payer");

      const t =
        m.getSnapshot().totals;

      check(

        "$8 remains unallocated pending policy",

        t.unallocatedReferralCents,

        800

      );

      check(

        "company allocation stays $10",

        t.companyAllocatedCents,

        1000

      );

      check(

        "pool allocation stays $2",

        t.poolContributedCents,

        200

      );

    }

  );

  // ==========================================================
  // SCENARIO 6 — FOUNDER MEMBERSHIP
  // ==========================================================

  scenario(

    "founder",

    "$1,000 lifetime founder",

    (check, rejects) => {

      const m = create();

      activate(
        m,
        "f",
        "founder"
      );

      const f =
        m.getMember("sim_f");

      check(

        "one-time charge",

        f.charges.initialChargeCents,

        100000

      );

      check(

        "monthly charge",

        f.charges.monthlyChargeCents,

        0

      );

      check(

        "no subscription required",

        f.charges.recurringSubscriptionRequired,

        false

      );

      check(

        "lifetime entitlement",

        f.lifetimeFounder,

        true

      );

      check(

        "benefits active",

        f.benefitsActive,

        true

      );

      check(

        "can recruit",

        f.recruitingAllowed,

        true

      );

      check(

        "purchase creates no awards",

        m.getSnapshot().awards.length,

        0

      );

      check(

        "purchase creates no pool contribution",

        m.getSnapshot().totals.poolContributedCents,

        0

      );

      rejects(

        "cannot charge regular signup",

        () => pay(

          m,
          "f",
          "initial_membership",
          4500

        ),

        "INVALID_ENROLLMENT_PAYMENT"

      );

      rejects(

        "cannot charge enrollment",

        () => pay(

          m,
          "f",
          "enrollment",
          2500

        ),

        "INVALID_ENROLLMENT_PAYMENT"

      );

      rejects(

        "cannot charge monthly",

        () => pay(

          m,
          "f",
          "monthly",
          2000,
          ["2026-01"]

        ),

        "INVALID_MONTHLY_PAYMENT"

      );

      rejects(

        "no monthly arrears",

        () => m.recordFailedMonthly({

          memberId: "sim_f",

          period: "2026-01"

        }),

        "FOUNDER_MONTHLY_EXEMPT"

      );

    }

  );

  // ==========================================================
  // SCENARIO 7 — FOUNDER STATE CAPACITY
  // ==========================================================

  scenario(

    "state-cap",

    "100 founders per state",

    (check, rejects) => {

      const m = create();

      for (let i = 0; i < 100; i++) {

        register(

          m,

          `f${i}`,

          "founder"

        );

      }

      rejects(

        "101st Florida reservation blocked",

        () => register(

          m,

          "overflow",

          "founder"

        ),

        "FOUNDER_STATE_FULL"

      );

      register(

        m,

        "ga",

        "founder",

        null,

        "GA"

      );

      const capacity =
        m.getSnapshot().founderCapacity;

      check(

        "all 50 states represented",

        capacity.length,

        50

      );

      check(

        "Florida available",

        capacity.find(
          s => s.state === "FL"
        ).available,

        0

      );

      check(

        "Georgia independent",

        capacity.find(
          s => s.state === "GA"
        ).available,

        99

      );

      rejects(

        "founder state immutable",

        () => register(

          m,

          "f0",

          "founder",

          null,

          "GA"

        ),

        "IMMUTABLE_MEMBER_CONFLICT"

      );

      check(

        "failed registration left no extra member",

        m.getSnapshot().members.length,

        101

      );

    }

  );

  // ==========================================================
  // SCENARIO 8 — TEAM-BUILDING BONUS
  // ==========================================================

  scenario(

    "bonuses",

    "Distinct personal recruitment",

    check => {

      const m = create();

      activate(
        m,
        "f",
        "founder"
      );

      for (let i = 1; i <= 30; i++) {

        activate(

          m,

          `r${i}`,

          "regular",

          "f"

        );

        if (

          [9, 10, 20, 30].includes(i)

        ) {

          check(

            `bonus cents after ${i} recruits`,

            sumAwards(m, "bonus"),

            Math.floor(i / 10) * 10000

          );

        }

      }

      m.advanceTo({

        at:
          "2026-02-10T00:00:00.000Z"

      });

      pay(

        m,

        "r1",

        "monthly",

        2000,

        ["2026-02"],

        "_renewal"

      );

      check(

        "renewal is not a new recruit",

        m.getMember("sim_f")
          .qualifyingPersonalRecruits,

        30

      );

      check(

        "renewal does not repeat milestone",

        sumAwards(m, "bonus"),

        30000

      );

      check(

        "renewal earns another direct commission",

        sumAwards(m, "direct"),

        21700

      );

      check(

        "bonus liability separately visible",

        m.getSnapshot().totals.bonusLiabilityCents,

        30000

      );

    }

  );

  // ==========================================================
  // SCENARIO 9 — DUPLICATE PAYMENT PROTECTION
  // ==========================================================

  scenario(

    "payment-replay",

    "Payment idempotency",

    (check, rejects) => {

      const m = create();

      activate(m, "a");

      check(

        "same payment acknowledged as duplicate",

        pay(

          m,

          "a",

          "initial_membership",

          4500

        ).duplicate,

        true

      );

      rejects(

        "changed payment payload",

        () => pay(

          m,

          "a",

          "initial_membership",

          4000

        ),

        "PAYMENT_REPLAY_CONFLICT"

      );

      rejects(

        "different ID for same month",

        () => pay(

          m,

          "a",

          "monthly",

          2000,

          ["2026-01"],

          "_again"

        ),

        "PERIOD_ALREADY_PAID"

      );

      check(

        "one monthly payment counted",

        m.getSnapshot().totals.monthlyCollectedCents,

        2000

      );

      check(

        "one pool contribution",

        m.getSnapshot().totals.poolContributedCents,

        200

      );

    }

  );

  // ==========================================================
  // SCENARIO 10 — MISSED PAYMENTS AND REACTIVATION
  // ==========================================================

  scenario(

    "arrears",

    "Failed payments and $40 recovery",

    (check, rejects) => {

      const m = create();

      activate(m, "f", "founder");

      activate(m, "a", "regular", "f");

      activate(m, "child", "regular", "a");

      m.advanceTo({

        at:
          "2026-03-10T00:00:00.000Z"

      });

      for (const period of [

        "2026-02",

        "2026-03"

      ]) {

        m.recordFailedMonthly({

          memberId: "sim_a",

          period

        });

      }

      check(

        "benefits suspended",

        m.getMember("sim_a").benefitsActive,

        false

      );

      check(

        "two unpaid months",

        m.getMember("sim_a").arrearsCents,

        4000

      );

      check(

        "child retains sponsor",

        m.getMember("sim_child").referrerId,

        "sim_a"

      );

      const before =
        JSON.stringify(m.getSnapshot());

      rejects(

        "insufficient recovery rejected",

        () => pay(

          m,

          "a",

          "arrears",

          2000,

          ["2026-02"]

        ),

        "ARREARS_MISMATCH"

      );

      check(

        "rejected recovery changes nothing",

        JSON.stringify(
          m.getSnapshot()
        ) === before,

        true

      );

      pay(

        m,

        "a",

        "arrears",

        4000,

        [

          "2026-02",

          "2026-03"

        ]

      );

      check(

        "benefits restored",

        m.getMember("sim_a").benefitsActive,

        true

      );

      check(

        "arrears cleared",

        m.getMember("sim_a").arrearsCents,

        0

      );

      check(

        "no second enrollment",

        m.getSnapshot().totals.enrollmentCollectedCents,

        5000

      );

      check(

        "$2 for each recovered month",

        m.getSnapshot().totals.poolContributedCents,

        800

      );

    }

  );

  // ==========================================================
  // SCENARIO 11 — PAYOUT ELIGIBILITY
  // ==========================================================

  scenario(

    "payout",

    "Four recruits and 30-day hold",

    (check, rejects) => {

      const m = create();

      activate(m, "f", "founder");

      recruits(m, "f", 1);

      const award =

        m.getSnapshot().awards.find(

          a => a.kind === "direct"

        );

      const input = {

        requestId:
          "sim_payout",

        awardId:
          award.id

      };

      check(

        "recruit gate present",

        m.payoutEligibility({

          awardId:
            award.id

        }).blockers.includes(

          "FOUR_QUALIFYING_RECRUITS_REQUIRED"

        ),

        true

      );

      rejects(

        "early payout blocked",

        () => m.simulatePayout(input),

        "MODEL_PAYOUT_BLOCKED"

      );

      for (let i = 1; i < 4; i++) {

        activate(

          m,

          `extra${i}`,

          "regular",

          "f"

        );

      }

      m.advanceTo({

        at:
          "2026-02-08T23:59:59.999Z"

      });

      check(

        "hold enforced before boundary",

        m.payoutEligibility({

          awardId:
            award.id

        }).eligible,

        false

      );

      m.advanceTo({

        at:
          "2026-02-09T00:00:00.000Z"

      });

      check(

        "eligible at modeled boundary",

        m.payoutEligibility({

          awardId:
            award.id

        }).eligible,

        true

      );

      check(

        "simulated payout $7",

        m.simulatePayout(input).amountCents,

        700

      );

      check(

        "request replay safe",

        m.simulatePayout(input).duplicate,

        true

      );

      rejects(

        "new request cannot repay award",

        () => m.simulatePayout({

          ...input,

          requestId:
            "sim_again"

        }),

        "MODEL_PAYOUT_BLOCKED"

      );

      const t =
        m.getSnapshot().totals;

      check(

        "only paid once",

        t.simulatedPaidCents,

        700

      );

      check(

        "model cash reconciles",

        t.modelCashCents +
          t.simulatedPaidCents,

        t.enrollmentCollectedCents +

        t.founderCollectedCents +

        t.monthlyCollectedCents

      );

    }

  );

  // ==========================================================
  // SCENARIO 12 — QUARTERLY FOUNDER POOL
  // ==========================================================

  scenario(

    "quarterly-pool",

    "Single pool across states",

    (check, rejects) => {

      const m = create();

      activate(m, "fl", "founder");

      activate(

        m,

        "ga",

        "founder",

        null,

        "GA"

      );

      recruits(m, "fl", 4);

      recruits(m, "ga", 4);

      rejects(

        "unfinished quarter blocked",

        () => m.simulatePoolDistribution(
          QUARTER
        ),

        "INVALID_POOL_PERIOD"

      );

      m.advanceTo({

        at:
          QUARTER.periodEnd

      });

      const result =

        m.simulatePoolDistribution(
          QUARTER
        );

      check(

        "one combined pool",

        result.contributedCents,

        1600

      );

      check(

        "two eligible founders",

        result.recipients,

        2

      );

      check(

        "equal shares under fixture assumption",

        result.shareCents,

        800

      );

      check(

        "cross-state split labeled assumption",

        result.policyAssumption,

        "equal_all_eligible_founders"

      );

      check(

        "same distribution replay safe",

        m.simulatePoolDistribution(
          QUARTER
        ).duplicate,

        true

      );

      rejects(

        "period cannot distribute twice",

        () => m.simulatePoolDistribution({

          ...QUARTER,

          distributionId:
            "sim_again"

        }),

        "POOL_PERIOD_ALREADY_ALLOCATED"

      );

      const award =

        m.getSnapshot().awards.find(

          a => a.kind === "founder_pool"

        );

      check(

        "pool award has its own hold",

        award.eligibility.blockers.includes(

          "THIRTY_DAY_HOLD"

        ),

        true

      );

      check(

        "distribution did not transfer funds",

        m.getSnapshot().totals.simulatedPaidCents,

        0

      );

    }

  );

  // ==========================================================
  // SCENARIO 13 — FOUNDER POOL ROUNDING
  // ==========================================================

  scenario(

    "pool-rounding",

    "Whole-cent pool shares",

    check => {

      const m = create();

      for (let i = 0; i < 3; i++) {

        activate(

          m,

          `f${i}`,

          "founder"

        );

        recruits(

          m,

          `f${i}`,

          4

        );

      }

      activate(

        m,

        "extra",

        "regular",

        "f0"

      );

      m.advanceTo({

        at:
          QUARTER.periodEnd

      });

      const r =

        m.simulatePoolDistribution(
          QUARTER
        );

      check(

        "contributions",

        r.contributedCents,

        2600

      );

      check(

        "whole-cent share",

        r.shareCents,

        866

      );

      check(

        "remainder retained",

        r.remainderCents,

        2

      );

      check(

        "uncommitted balance",

        m.getSnapshot().totals.poolUncommittedCents,

        2

      );

      check(

        "shares plus remainder reconcile",

        r.allocatedCents +
          r.remainderCents,

        2600

      );

    }

  );

  // ==========================================================
  // SCENARIO 14 — UNRESOLVED POLICY PROTECTION
  // ==========================================================

  scenario(

    "policy-blocks",

    "Unresolved live decisions",

    (check, rejects) => {

      const m = createFinancialSandbox({

        startAt:
          START

      });

      activate(m, "f", "founder");

      activate(m, "a", "regular", "f");

      const s =
        m.getSnapshot();

      const blockers =
        s.awards[0].eligibility.blockers;

      check(

        "qualification remains unknown",

        m.getMember("sim_f")
          .qualifyingPersonalRecruits,

        null

      );

      check(

        "unknown qualification blocks payout",

        blockers.includes(

          "QUALIFICATION_POLICY_UNRESOLVED"

        ),

        true

      );

      check(

        "unknown hold start blocks payout",

        blockers.includes(

          "HOLD_START_POLICY_UNRESOLVED"

        ),

        true

      );

      rejects(

        "unknown pool policy blocks distribution",

        () => m.simulatePoolDistribution(
          QUARTER
        ),

        "POOL_POLICY_UNRESOLVED"

      );

      check(

        "production not verified",

        s.productionVerified,

        false

      );

      check(

        "provider not verified",

        s.providerVerified,

        false

      );

      check(

        "database not verified",

        s.databaseVerified,

        false

      );

    }

  );

  // ==========================================================
  // SCENARIO 15 — FOUNDER RECRUIT QUALIFICATION
  // ==========================================================

  scenario(

    "founder-qualification",

    "Founder recruit qualification assumption",

    check => {

      for (const [

        qualification,

        expected

      ] of [

        [
          "first_monthly_payment",
          0
        ],

        [
          "monthly_or_paid_founder",
          1
        ]

      ]) {

        const m = createFinancialSandbox({

          startAt:
            START,

          policy: {

            ...FINANCIAL_MODEL_POLICY_ASSUMPTIONS,

            qualification

          }

        });

        activate(

          m,

          "parent",

          "founder"

        );

        activate(

          m,

          "child",

          "founder",

          "parent"

        );

        check(

          qualification,

          m.getMember("sim_parent")
            .qualifyingPersonalRecruits,

          expected

        );

        check(

          `${qualification}: no purchase commissions`,

          m.getSnapshot().awards.length,

          0

        );

      }

    }

  );

  // ==========================================================
  // FINANCIAL MODEL TEST RESULTS
  // ==========================================================

  const failed =

    checks.filter(

      c => c.status === "FAIL"

    ).length;

  return freeze({

    scope:
      "isolated_financial_model",

    status:

      failed

        ? "FAIL"

        : "PASS",

    checks,

    ...verification(),

    livePolicyApproved:
      false,

    policyAssumptions: {

      ...FINANCIAL_MODEL_POLICY_ASSUMPTIONS

    },

    summary: {

      total:
        checks.length,

      passed:
        checks.length - failed,

      failed

    },

    limitations: [

      ...create().getSnapshot().limitations

    ]

  });

}

// ============================================================
// MAIN FINANCIAL TESTING ENTRY POINT
//
// Used by the administrative financial testing dashboard.
// ============================================================

export function runFinancialScenarios() {

  const arithmetic =
    runArithmeticScenarios();

  const model =
    runModelScenarios();

  const checks = [

    ...arithmetic.checks,

    ...model.checks

  ];

  const failed =

    checks.filter(

      check => check.status === "FAIL"

    ).length;

  return freeze({

    scope:
      "arithmetic_and_isolated_financial_model",

    rulesVersion:
      PROGRAM_RULES.version,

    status:

      failed

        ? "FAIL"

        : "PASS",

    checks,

    ...verification(),

    livePolicyApproved:
      false,

    readyForProduction:
      false,

    summary: {

      total:
        checks.length,

      passed:
        checks.length - failed,

      failed,

      arithmetic:
        arithmetic.checks.length,

      model:
        model.checks.length

    },

    policyAssumptions:
      model.policyAssumptions,

    unresolvedLivePolicyKeys:

      Object.keys(

        PROGRAM_RULES.unresolved

      ).filter(

        key =>

          PROGRAM_RULES.unresolved[key] === null

      ),

    ownerDecisions:
      OWNER_DECISIONS,

    limitations:
      model.limitations,

    note:
      "Fixed arithmetic and in-memory value assertions only. No Stripe sandbox, Supabase integration, concurrent state cap, Access sync or real payout was executed. Model assumptions do not approve unresolved live policy."

  });

}