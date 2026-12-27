// lib/financial-sandbox.js

// ============================================================
// CARD LEO REWARDS
// FINANCIAL SANDBOX ENGINE — VERSION 2
// ============================================================
//
// Regular membership:
//
// $25 activation
// $20 first month
// $45 initial membership payment
// $20 recurring monthly payment
//
// Founder membership:
//
// $1,000 lifetime membership
// 100 Founder positions per state
//
// This module performs isolated financial simulations.
//
// No Stripe charges.
// No Supabase writes.
// No real membership provisioning.
// No real payout execution.
//
// ============================================================

import {
  PROGRAM_RULES as R,
  US_STATE_CODES,
  normalizeStateCode,
  getMembershipCharges,
  calculateMonthlyAllocation,
  calculateRecruitmentBonusProgress,
  calculateMembershipArrearsCents,
  getFirstRegularRenewalDateString
} from "./program-rules.js";

// ============================================================
// SANDBOX CONFIGURATION
// ============================================================

export const FINANCIAL_SANDBOX_VERSION = 2;

export const FINANCIAL_SANDBOX_SCOPE =
  "isolated_financial_model";

const regular = R.regular;

const clone = value =>
  structuredClone(value);

const flags = {

  productionVerified: false,

  providerVerified: false,

  databaseVerified: false

};

const limitations = [

  "In-memory simulation only. No Stripe, Supabase, Access, refund or settlement operations.",

  "No concurrent database transactions, disputes, reversals or reservation expiry.",

  "Qualification and pool policies are simulation assumptions.",

  "Missed payments are explicit events with a modeled UTC midnight deadline on the 10th.",

  "Founder pool awards have their own eligibility and hold checks."

];

// ============================================================
// FINANCIAL SANDBOX ERROR
// ============================================================

export class FinancialSandboxError extends Error {

  constructor(code, message) {

    super(message);

    this.name = "FinancialSandboxError";

    this.code = code;

  }

}

// ============================================================
// VALIDATION HELPER
// ============================================================

function check(ok, code, message) {

  if (!ok) {

    throw new FinancialSandboxError(
      code,
      message
    );

  }

}

// ============================================================
// IMMUTABLE RESULTS
// ============================================================

function freeze(value) {

  if (

    value &&

    typeof value === "object" &&

    !Object.isFrozen(value)

  ) {

    Object.values(value).forEach(freeze);

    Object.freeze(value);

  }

  return value;

}

// ============================================================
// VALIDATE AVAILABLE INPUT FIELDS
// ============================================================

function fields(obj, keys) {

  check(

    obj &&

    typeof obj === "object" &&

    !Array.isArray(obj) &&

    Object.keys(obj).every(
      key => keys.includes(key)
    ),

    "INVALID_SANDBOX_INPUT",

    "Use only documented sandbox fields."

  );

}

// ============================================================
// SIMULATED IDENTIFIER VALIDATION
// ============================================================

function id(v) {

  check(

    typeof v === "string" &&

    /^sim_[A-Za-z0-9_-]{1,80}$/.test(v),

    "INVALID_MODEL_ID",

    "Use a simulated identifier."

  );

  return v;

}

// ============================================================
// INTEGER USD CENTS VALIDATION
// ============================================================

function cents(v) {

  check(

    Number.isSafeInteger(v) &&

    v >= 0,

    "INVALID_AMOUNT",

    "Use whole nonnegative cents."

  );

  return v;

}

// ============================================================
// UTC DATE VALIDATION
// ============================================================

function iso(v) {

  check(

    typeof v === "string" &&

    /^20\d\d-/.test(v) &&

    Number.isFinite(
      Date.parse(v)
    ) &&

    new Date(v).toISOString() === v,

    "INVALID_MODEL_TIME",

    "Use UTC ISO time with milliseconds."

  );

  return v;

}

// ============================================================
// MONTHLY MEMBERSHIP PERIOD
// ============================================================

function period(v) {

  check(

    typeof v === "string" &&

    /^20\d\d-(0[1-9]|1[0-2])$/.test(v),

    "INVALID_PERIOD",

    "Use YYYY-MM."

  );

  return v;

}

// ============================================================
// SHIFT CALENDAR MONTHS
// ============================================================

function shift(time, months) {

  const d = new Date(time);

  return new Date(

    Date.UTC(

      d.getUTCFullYear(),

      d.getUTCMonth() + months,

      1

    )

  ).toISOString();

}

// ============================================================
// REGULAR MEMBERSHIP BILLING SCHEDULE
//
// First month is included in the initial $45.
//
// Next billing date is the 10th of the following month.
// ============================================================

function schedule(time) {

  const nextBillingDate =

    getFirstRegularRenewalDateString(

      new Date(time)

    );

  const first =

    shift(
      nextBillingDate,
      -1
    ).slice(0, 7);

  return {

    first,

    nextBillingDate

  };

}

// ============================================================
// CREATE FINANCIAL SANDBOX
// ============================================================

export function createFinancialSandbox(
  options = {}
) {

  fields(

    options,

    [

      "startAt",

      "policy"

    ]

  );

  // ==========================================================
  // SIMULATION POLICY
  // ==========================================================

  const p =

    options.policy === undefined

      ? {}

      : options.policy;

  fields(

    p,

    [

      "qualification",

      "holdStart",

      "poolSplit",

      "poolAnchor"

    ]

  );

  const policy = {

    qualification:
      p.qualification ?? null,

    holdStart:
      p.holdStart ?? null,

    poolSplit:
      p.poolSplit ?? null,

    poolAnchor:
      p.poolAnchor ?? null

  };

  check(

    [

      null,

      "first_monthly_payment",

      "monthly_or_paid_founder"

    ].includes(policy.qualification) &&

    [

      null,

      "award_created_at"

    ].includes(policy.holdStart) &&

    [

      null,

      "equal_all_eligible_founders"

    ].includes(policy.poolSplit),

    "INVALID_MODEL_POLICY",

    "Unsupported model policy."

  );

  if (policy.poolAnchor !== null) {

    check(

      shift(

        iso(policy.poolAnchor),

        0

      ) === policy.poolAnchor,

      "INVALID_POOL_ANCHOR",

      "Use a UTC month boundary."

    );

  }

  // ==========================================================
  // ISOLATED FINANCIAL STATE
  // ==========================================================

  let s = {

    now: iso(

      options.startAt ??

      "2026-01-01T00:00:00.000Z"

    ),

    members: new Map(),

    payments: new Map(),

    aliases: new Map(),

    awards: new Map(),

    payouts: new Map(),

    pools: new Map(),

    contributions: [],

    totals: {

      enrollmentCollectedCents: 0,

      founderCollectedCents: 0,

      monthlyCollectedCents: 0,

      companyAllocatedCents: 0,

      unallocatedReferralCents: 0,

      poolContributedCents: 0,

      poolAwardedCents: 0,

      simulatedPaidCents: 0,

      modelCashCents: 0

    }

  };

  // ==========================================================
  // ATOMIC FINANCIAL TRANSACTION
  //
  // Restore the previous simulation state if an operation
  // fails before completion.
  // ==========================================================

  function atomic(fn) {

    const before = clone(s);

    try {

      return freeze(
        clone(fn())
      );

    } catch (error) {

      s = before;

      throw error;

    }

  }

  // ==========================================================
  // SAFE FINANCIAL ADDITION
  // ==========================================================

  function add(key, value) {

    s.totals[key] = cents(

      s.totals[key] +

      cents(value)

    );

  }

  // ==========================================================
  // GET SIMULATED MEMBER
  // ==========================================================

  function member(key) {

    const m = s.members.get(
      id(key)
    );

    check(

      m,

      "MODEL_MEMBER_NOT_FOUND",

      "Register the member first."

    );

    return m;

  }

  const members = () => [

    ...s.members.values()

  ];

  // ==========================================================
  // ACTIVE MEMBERSHIP REQUIREMENTS
  //
  // Regular members require:
  //
  // 1. Paid activation
  // 2. At least one paid membership month
  // 3. No outstanding missed monthly payments
  //
  // Founder members require their lifetime purchase.
  // ==========================================================

  const active = m =>

    m.kind === "founder"

      ? m.founderPaid

      : !!m.enrollment &&

        m.paid.size > 0 &&

        !m.missed.size;

  // ==========================================================
  // QUALIFYING PERSONAL RECRUITS
  // ==========================================================

  const qualifies = m =>

    !!policy.qualification &&

    (

      m.paid.size > 0 ||

      (

        policy.qualification ===
          "monthly_or_paid_founder" &&

        m.founderPaid

      )

    );

  const recruits = key =>

    members().filter(

      m =>

        m.referrerId === key &&

        qualifies(m)

    ).length;

  // ==========================================================
  // MEMBER FINANCIAL VIEW
  // ==========================================================

  function view(m) {

    return {

      id: m.id,

      membershipType:
        m.kind,

      state:
        m.state,

      referrerId:
        m.referrerId,

      founderSeat:
        m.seat,

      lifetimeFounder:
        m.founderPaid,

      benefitsActive:
        active(m),

      recruitingAllowed:
        active(m),

      paidPeriods: [

        ...m.paid

      ].sort(),

      missedPeriods: [

        ...m.missed

      ].sort(),

      arrearsCents:

        calculateMembershipArrearsCents(

          m.kind,

          m.missed.size

        ),

      qualifyingPersonalRecruits:

        policy.qualification

          ? recruits(m.id)

          : null,

      charges:

        getMembershipCharges(
          m.kind
        )

    };

  }

  // ==========================================================
  // REGISTER SIMULATED MEMBER
  // ==========================================================

  function registerMember(input) {

    fields(

      input,

      [

        "memberId",

        "membershipType",

        "state",

        "referrerId"

      ]

    );

    const key =
      id(input.memberId);

    const kind =
      input.membershipType;

    const referrerId =

      input.referrerId == null

        ? null

        : id(input.referrerId);

    let state;

    try {

      state =
        normalizeStateCode(
          input.state
        );

    } catch {

      throw new FinancialSandboxError(

        "INVALID_STATE",

        "Choose a US state."

      );

    }

    check(

      [

        "regular",

        "founder"

      ].includes(kind),

      "INVALID_MEMBERSHIP_TYPE",

      "Invalid membership."

    );

    // ========================================================
    // DUPLICATE MEMBER PROTECTION
    // ========================================================

    const old =
      s.members.get(key);

    if (old) {

      check(

        old.kind === kind &&

        old.state === state &&

        old.referrerId === referrerId,

        "IMMUTABLE_MEMBER_CONFLICT",

        "Member details changed."

      );

      return freeze({

        duplicate: true,

        member:
          view(old)

      });

    }

    // ========================================================
    // MODEL MEMBER LIMIT
    // ========================================================

    check(

      s.members.size < 6000,

      "MODEL_LIMIT",

      "Member limit reached."

    );

    // ========================================================
    // SELF-REFERRAL PROTECTION
    // ========================================================

    check(

      key !== referrerId,

      "REFERRAL_CYCLE",

      "Self referrals are invalid."

    );

    if (referrerId) {

      member(referrerId);

    }

    // ========================================================
    // FOUNDER STATE CAPACITY
    // ========================================================

    const seat =

      kind === "founder"

        ? members().filter(

            m =>

              m.kind === kind &&

              m.state === state

          ).length + 1

        : null;

    check(

      !seat ||

      seat <= R.founder.maximumPerState,

      "FOUNDER_STATE_FULL",

      "State is full."

    );

    // ========================================================
    // CREATE MEMBER RECORD
    // ========================================================

    const m = {

      id: key,

      kind,

      state,

      referrerId,

      seat,

      founderPaid: false,

      enrollment: null,

      paid: new Set(),

      missed: new Set()

    };

    const result = freeze({

      duplicate: false,

      member:
        view(m)

    });

    s.members.set(
      key,
      m
    );

    return result;

  }

  // ==========================================================
  // LINK REFERRAL
  // ==========================================================

  function linkReferral(input) {

    fields(

      input,

      [

        "memberId",

        "referrerId"

      ]

    );

    const m =
      member(input.memberId);

    const sponsor =
      member(input.referrerId);

    check(

      m !== sponsor,

      "REFERRAL_CYCLE",

      "Self referrals are invalid."

    );

    if (

      m.referrerId === sponsor.id

    ) {

      return freeze({

        duplicate: true,

        member:
          view(m)

      });

    }

    check(

      !m.referrerId &&

      !m.enrollment &&

      !m.founderPaid &&

      !m.paid.size &&

      !m.missed.size &&

      !members().some(

        x => x.referrerId === m.id

      ),

      "IMMUTABLE_MEMBER_CONFLICT",

      "Link the sponsor before payments or recruiting."

    );

    m.referrerId =
      sponsor.id;

    return freeze({

      duplicate: false,

      member:
        view(m)

    });

  }

  // ==========================================================
  // CREATE REWARD AWARD
  // ==========================================================

  function award(

    key,

    memberId,

    kind,

    amountCents,

    sourceId

  ) {

    if (!s.awards.has(key)) {

      s.awards.set(

        key,

        {

          id: key,

          memberId,

          kind,

          amountCents:
            cents(amountCents),

          sourceId,

          createdAt:
            s.now,

          status:
            "held",

          paidAt:
            null

        }

      );

    }

  }

  // ==========================================================
  // TEAM-BUILDING BONUS
  //
  // $100 for each milestone of 10 qualifying recruits.
  //
  // Renewals do not count as additional recruits.
  // ==========================================================

  function bonuses() {

    if (!policy.qualification) {

      return;

    }

    const counts =
      new Map();

    for (const m of s.members.values()) {

      if (

        m.referrerId &&

        qualifies(m)

      ) {

        counts.set(

          m.referrerId,

          (

            counts.get(m.referrerId) ||

            0

          ) + 1

        );

      }

    }

    for (const m of s.members.values()) {

      if (

        !active(m) ||

        !counts.has(m.id)

      ) {

        continue;

      }

      const progress =

        calculateRecruitmentBonusProgress({

          qualifyingPersonalRecruits:
            counts.get(m.id),

          alreadyAwardedMilestones:
            0

        });

      for (

        let n = 1;

        n <= progress.earnedMilestones;

        n++

      ) {

        award(

          "bonus:" + m.id + ":" + n,

          m.id,

          "bonus",

          R.referral.bonusCentsPerMilestone,

          "milestone:" + n

        );

      }

    }

  }

  // ==========================================================
  // MONTHLY MEMBERSHIP ALLOCATION
  //
  // $20 monthly membership
  //
  // $7 direct referral
  // $1 second-level referral
  // $2 Founder pool
  // $10 Card Leo
  //
  // Missing sponsor rewards remain unallocated.
  // ==========================================================

  function allocate(

    m,

    paymentId,

    month

  ) {

    check(

      !m.paid.has(month),

      "PERIOD_ALREADY_PAID",

      "This month is already paid."

    );

    const direct =
      s.members.get(m.referrerId);

    const second =
      s.members.get(
        direct?.referrerId
      );

    const split =

      calculateMonthlyAllocation({

        amountPaidCents:
          regular.monthlyCents,

        currency:
          R.currency,

        paymentStatus:
          "paid",

        directSponsorEligible:

          !!direct &&

          active(direct),

        secondLevelSponsorEligible:

          !!second &&

          active(second)

      });

    // ========================================================
    // REGISTER PAID MEMBERSHIP MONTH
    // ========================================================

    m.paid.add(month);

    m.missed.delete(month);

    const suffix =

      paymentId + ":" + month;

    // ========================================================
    // DIRECT REFERRAL
    // ========================================================

    if (split.directReferralCents) {

      award(

        "direct:" + suffix,

        direct.id,

        "direct",

        split.directReferralCents,

        paymentId

      );

    }

    // ========================================================
    // SECOND-LEVEL REFERRAL
    // ========================================================

    if (split.secondLevelReferralCents) {

      award(

        "second:" + suffix,

        second.id,

        "second_level",

        split.secondLevelReferralCents,

        paymentId

      );

    }

    // ========================================================
    // MONTHLY FINANCIAL TOTALS
    // ========================================================

    add(

      "monthlyCollectedCents",

      regular.monthlyCents

    );

    add(

      "companyAllocatedCents",

      split.cardLeoCents

    );

    add(

      "unallocatedReferralCents",

      split.unallocatedReferralCents

    );

    add(

      "poolContributedCents",

      split.poolContributionCents

    );

    // ========================================================
    // FOUNDER POOL CONTRIBUTION
    // ========================================================

    s.contributions.push({

      paidAt:
        s.now,

      amountCents:
        split.poolContributionCents

    });

  }

  // ==========================================================
  // CENTRAL PAYMENT PROCESSING ENGINE
  // ==========================================================

  function recordPayment(input) {

    fields(

      input,

      [

        "paymentId",

        "memberId",

        "kind",

        "amountCents",

        "currency",

        "periods"

      ]

    );

    const paymentId =
      id(input.paymentId);

    const memberId =
      id(input.memberId);

    const {

      kind,

      currency

    } = input;

    const amountCents =
      cents(input.amountCents);

    const initial =
      kind === "initial_membership";

    // ========================================================
    // VALIDATE PAYMENT TYPE
    // ========================================================

    check(

      currency === R.currency &&

      (

        initial ||

        [

          "enrollment",

          "monthly",

          "arrears",

          "founder"

        ].includes(kind)

      ),

      "INVALID_MODEL_PAYMENT",

      "Unsupported payment kind or currency."

    );

    // ========================================================
    // VALIDATE MEMBERSHIP PERIODS
    // ========================================================

    const supplied =
      input.periods ?? [];

    check(

      Array.isArray(supplied) &&

      supplied.length <= 120,

      "INVALID_PERIODS",

      "Supply at most 120 periods."

    );

    const periods =

      Array.from(

        supplied,

        period

      ).sort();

    check(

      new Set(periods).size ===
        periods.length,

      "DUPLICATE_PERIOD",

      "Repeated month."

    );

    // ========================================================
    // EXISTING PAYMENT LOOKUP
    // ========================================================

    const old =

      s.aliases.get(paymentId) ??

      s.payments.get(paymentId);

    const {

      first,

      nextBillingDate

    } = schedule(

      old?.result.paidAt ??

      s.now

    );

    if (

      initial &&

      !periods.length

    ) {

      periods.push(
        period(first)
      );

    }

    // ========================================================
    // PAYMENT REPLAY SIGNATURE
    // ========================================================

    const signature = JSON.stringify([

      memberId,

      kind,

      amountCents,

      currency,

      periods

    ]);

    if (old) {

      check(

        old.signature === signature,

        "PAYMENT_REPLAY_CONFLICT",

        "Payment ID reused."

      );

      return freeze({

        ...clone(old.result),

        duplicate: true

      });

    }

    // ========================================================
    // BEGIN ATOMIC PAYMENT
    // ========================================================

    return atomic(() => {

      const m =
        member(memberId);

      const activationCents =
        regular.enrollmentCents;

      const firstMonthCents =
        regular.monthlyCents;

      const prior =

        s.payments.get(
          m.enrollment
        )?.result;

      // ======================================================
      // FILE 11 AND FILE 12 COMPATIBILITY
      //
      // Existing internal activation and first-month entries
      // are represented as one combined membership receipt.
      // ======================================================

      const pair =

        kind === "monthly" &&

        prior?.kind === "enrollment" &&

        prior.paidAt === s.now &&

        !m.paid.size &&

        periods.length === 1 &&

        periods[0] === first &&

        (

          /^sim_initial_line_\d+$/.test(
            paymentId
          ) ||

          paymentId ===
            "sim_first_" + m.enrollment

        );

      // ======================================================
      // PAYMENT LIMIT
      // ======================================================

      check(

        pair ||

        s.payments.size < 12000,

        "MODEL_LIMIT",

        "Payment limit reached."

      );

      // ======================================================
      // PREVENT FUTURE MEMBERSHIP PAYMENTS
      // ======================================================

      check(

        periods.every(

          v => v <= s.now.slice(0, 7)

        ),

        "FUTURE_PERIOD",

        "Future month."

      );

      const result = {

        duplicate: false,

        paymentId,

        memberId,

        kind,

        amountCents,

        currency,

        periods,

        paidAt:
          s.now,

        simulated:
          true

      };

      // ======================================================
      // FOUNDER LIFETIME MEMBERSHIP
      //
      // $1,000 one-time payment
      // ======================================================

      if (kind === "founder") {

        check(

          m.kind === "founder" &&

          !m.founderPaid &&

          !periods.length &&

          amountCents ===
            R.founder.purchaseCents,

          "INVALID_FOUNDER_PAYMENT",

          "Invalid Founder purchase."

        );

        m.founderPaid = true;

        add(

          "founderCollectedCents",

          amountCents

        );

      }

      // ======================================================
      // REGULAR MEMBERSHIP ENROLLMENT
      //
      // Native initial membership payment = $45
      // Historical activation component = $25
      // ======================================================

      else if (

        initial ||

        kind === "enrollment"

      ) {

        check(

          m.kind === "regular" &&

          !m.enrollment,

          "INVALID_ENROLLMENT_PAYMENT",

          "Regular activation is one time only."

        );

        // ====================================================
        // COMBINED INITIAL MEMBERSHIP
        // ====================================================

        if (initial) {

          check(

            amountCents ===
              regular.initialChargeCents &&

            amountCents ===
              activationCents + firstMonthCents &&

            periods.length === 1 &&

            periods[0] === first,

            "INVALID_INITIAL_PAYMENT",

            "Use the full signup price and signup month."

          );

          Object.assign(

            result,

            {

              activationCents,

              firstMonthCents,

              nextBillingDate

            }

          );

        }

        // ====================================================
        // LEGACY ACTIVATION COMPONENT
        // ====================================================

        else {

          check(

            !periods.length &&

            amountCents === activationCents,

            "INVALID_ENROLLMENT_PAYMENT",

            "Invalid activation component."

          );

        }

        // ====================================================
        // RECORD ACTIVATION
        // ====================================================

        m.enrollment =
          paymentId;

        add(

          "enrollmentCollectedCents",

          activationCents

        );

        // ====================================================
        // ALLOCATE FIRST MEMBERSHIP MONTH
        // ====================================================

        if (initial) {

          allocate(

            m,

            paymentId,

            first

          );

        }

      }

      // ======================================================
      // MONTHLY PAYMENTS AND REACTIVATION
      // ======================================================

      else {

        check(

          m.kind === "regular" &&

          m.enrollment &&

          periods.length &&

          (

            kind !== "monthly" ||

            periods.length === 1

          ) &&

          amountCents ===

            periods.length *

            regular.monthlyCents,

          "INVALID_MONTHLY_PAYMENT",

          "Invalid membership amount or periods."

        );

        // ====================================================
        // REQUIRE ALL OUTSTANDING MONTHS FOR REACTIVATION
        // ====================================================

        if (kind === "arrears") {

          check(

            periods.length ===
              m.missed.size &&

            periods.every(

              v => m.missed.has(v)

            ),

            "ARREARS_MISMATCH",

            "Cover all missed periods."

          );

        }

        // ====================================================
        // ALLOCATE EACH PAID MONTH
        // ====================================================

        for (const v of periods) {

          allocate(

            m,

            paymentId,

            v

          );

        }

      }

      // ======================================================
      // RECORD TOTAL CASH RECEIVED
      // ======================================================

      add(

        "modelCashCents",

        amountCents

      );

      // ======================================================
      // CHECK TEAM-BUILDING BONUS MILESTONES
      // ======================================================

      bonuses();

      // ======================================================
      // MERGE INTERNAL INITIAL PAYMENT COMPONENTS
      // ======================================================

      if (pair) {

        const entry =
          s.payments.get(
            m.enrollment
          );

        // Preserve original payment identifiers for retries.

        s.aliases.set(

          m.enrollment,

          entry

        );

        s.aliases.set(

          paymentId,

          {

            signature,

            result

          }

        );

        const combined = {

          ...prior,

          kind:
            "initial_membership",

          periods,

          amountCents:

            cents(

              prior.amountCents +

              amountCents

            ),

          activationCents,

          firstMonthCents,

          nextBillingDate

        };

        s.payments.set(

          m.enrollment,

          {

            result:
              combined

          }

        );

      }

      // ======================================================
      // SAVE STANDARD PAYMENT
      // ======================================================

      else {

        s.payments.set(

          paymentId,

          {

            signature,

            result

          }

        );

      }

      return result;

    });

  }

  // ==========================================================
  // FAILED MONTHLY PAYMENT
  // ==========================================================

  function recordFailedMonthly(input) {

    fields(

      input,

      [

        "memberId",

        "period"

      ]

    );

    const m =
      member(input.memberId);

    const v =
      period(input.period);

    check(

      m.kind === "regular",

      "FOUNDER_MONTHLY_EXEMPT",

      "Founders are exempt."

    );

    check(

      !m.paid.has(v),

      "PAID_PERIOD_CONFLICT",

      "Month already paid."

    );

    const [

      y,

      month

    ] = v.split("-").map(Number);

    check(

      Date.UTC(

        y,

        month - 1,

        regular.monthlyBillingDay

      ) <= Date.parse(s.now),

      "PERIOD_NOT_ENDED",

      "The modeled deadline has not passed."

    );

    m.missed.add(v);

    return freeze(
      view(m)
    );

  }

  // ==========================================================
  // ADVANCE FINANCIAL TESTING CLOCK
  // ==========================================================

  function advanceTo(input) {

    fields(

      input,

      ["at"]

    );

    check(

      iso(input.at) >= s.now,

      "CLOCK_BACKWARDS",

      "Clock cannot move backwards."

    );

    s.now = input.at;

    return freeze({

      now:
        s.now

    });

  }

  // ==========================================================
  // PAYOUT ELIGIBILITY
  //
  // Active membership
  // Four qualifying personal recruits
  // 30-day minimum holding period
  // Sufficient simulated funds
  // ==========================================================

  function payoutEligibility(input) {

    fields(

      input,

      ["awardId"]

    );

    const a =
      s.awards.get(input.awardId);

    check(

      a,

      "MODEL_AWARD_NOT_FOUND",

      "Unknown award."

    );

    const m =
      member(a.memberId);

    const blockers = [];

    if (a.status === "paid") {

      blockers.push(
        "ALREADY_PAID"
      );

    }

    if (!active(m)) {

      blockers.push(
        "MEMBERSHIP_INACTIVE"
      );

    }

    if (!policy.qualification) {

      blockers.push(
        "QUALIFICATION_POLICY_UNRESOLVED"
      );

    } else if (

      recruits(m.id) <

      R.payout.minimumQualifyingPersonalRecruits

    ) {

      blockers.push(
        "FOUR_QUALIFYING_RECRUITS_REQUIRED"
      );

    }

    if (!policy.holdStart) {

      blockers.push(
        "HOLD_START_POLICY_UNRESOLVED"
      );

    }

    const releaseAt =

      policy.holdStart

        ? new Date(

            Date.parse(a.createdAt) +

            R.payout.minimumHoldDays *

            86400000

          ).toISOString()

        : null;

    if (

      releaseAt &&

      s.now < releaseAt

    ) {

      blockers.push(
        "THIRTY_DAY_HOLD"
      );

    }

    if (

      s.totals.modelCashCents <
        a.amountCents

    ) {

      blockers.push(
        "MODEL_CASH_INSUFFICIENT"
      );

    }

    return freeze({

      awardId:
        a.id,

      eligible:
        !blockers.length,

      blockers,

      releaseAt,

      simulated:
        true

    });

  }

  // ==========================================================
  // SIMULATE PAYOUT
  // ==========================================================

  function simulatePayout(input) {

    fields(

      input,

      [

        "requestId",

        "awardId"

      ]

    );

    const requestId =
      id(input.requestId);

    const awardId =
      input.awardId;

    const old =
      s.payouts.get(requestId);

    if (old) {

      check(

        old.awardId === awardId,

        "PAYOUT_REPLAY_CONFLICT",

        "Request ID reused."

      );

      return freeze({

        ...old,

        duplicate: true

      });

    }

    return atomic(() => {

      const e =

        payoutEligibility({

          awardId

        });

      check(

        e.eligible,

        "MODEL_PAYOUT_BLOCKED",

        e.blockers.join(", ")

      );

      const a =
        s.awards.get(awardId);

      s.totals.modelCashCents -=
        a.amountCents;

      add(

        "simulatedPaidCents",

        a.amountCents

      );

      a.status = "paid";

      a.paidAt = s.now;

      const result = {

        requestId,

        awardId,

        amountCents:
          a.amountCents,

        simulated:
          true,

        providerVerified:
          false,

        duplicate:
          false

      };

      s.payouts.set(

        requestId,

        result

      );

      return result;

    });

  }

  // ==========================================================
  // QUARTERLY FOUNDER POOL DISTRIBUTION
  // ==========================================================

  function simulatePoolDistribution(input) {

    fields(

      input,

      [

        "distributionId",

        "periodStart",

        "periodEnd"

      ]

    );

    const distributionId =
      id(input.distributionId);

    const start =
      iso(input.periodStart);

    const end =
      iso(input.periodEnd);

    const old =
      s.pools.get(distributionId);

    if (old) {

      check(

        old.periodStart === start &&

        old.periodEnd === end,

        "POOL_REPLAY_CONFLICT",

        "Distribution ID reused."

      );

      return freeze({

        ...old,

        duplicate: true

      });

    }

    return atomic(() => {

      // ======================================================
      // REQUIRE EXPLICIT SIMULATION POLICY
      // ======================================================

      check(

        Object.values(policy).every(Boolean),

        "POOL_POLICY_UNRESOLVED",

        "Supply pool assumptions."

      );

      const anchor =
        new Date(policy.poolAnchor);

      const d =
        new Date(start);

      const months =

        (

          d.getUTCFullYear() -

          anchor.getUTCFullYear()

        ) * 12 +

        d.getUTCMonth() -

        anchor.getUTCMonth();

      const interval =
        R.pool.payoutIntervalMonths;

      // ======================================================
      // REQUIRE COMPLETED QUARTER
      // ======================================================

      check(

        months >= 0 &&

        months % interval === 0 &&

        start ===
          shift(policy.poolAnchor, months) &&

        end ===
          shift(start, interval) &&

        end <= s.now,

        "INVALID_POOL_PERIOD",

        "Use a closed quarter."

      );

      check(

        ![

          ...s.pools.values()

        ].some(

          x => x.periodStart === start

        ),

        "POOL_PERIOD_ALREADY_ALLOCATED",

        "Period already closed."

      );

      // ======================================================
      // CALCULATE QUARTERLY CONTRIBUTIONS
      // ======================================================

      const contributedCents =

        s.contributions

          .filter(

            c =>

              c.paidAt >= start &&

              c.paidAt < end

          )

          .reduce(

            (sum, c) =>

              cents(

                sum + c.amountCents

              ),

            0

          );

      // ======================================================
      // DETERMINE ELIGIBLE FOUNDERS
      // ======================================================

      const eligible =

        members()

          .filter(

            m =>

              m.founderPaid &&

              recruits(m.id) >=

                R.payout.minimumQualifyingPersonalRecruits

          )

          .sort(

            (a, b) =>

              a.id.localeCompare(b.id)

          );

      const recipients =
        eligible.length;

      check(

        recipients,

        "NO_ELIGIBLE_MODEL_FOUNDERS",

        "No eligible Founders."

      );

      // ======================================================
      // EQUAL FOUNDER DISTRIBUTION
      // ======================================================

      const shareCents =

        Math.floor(

          contributedCents /

          recipients

        );

      check(

        shareCents,

        "MODEL_POOL_TOO_SMALL",

        "Insufficient pool balance."

      );

      const allocatedCents =

        shareCents *

        recipients;

      for (const m of eligible) {

        award(

          "pool:" + distributionId + ":" + m.id,

          m.id,

          "founder_pool",

          shareCents,

          distributionId

        );

      }

      add(

        "poolAwardedCents",

        allocatedCents

      );

      const result = {

        distributionId,

        periodStart:
          start,

        periodEnd:
          end,

        contributedCents,

        recipients,

        shareCents,

        allocatedCents,

        remainderCents:

          contributedCents -

          allocatedCents,

        simulated:
          true,

        policyAssumption:
          policy.poolSplit,

        duplicate:
          false

      };

      s.pools.set(

        distributionId,

        result

      );

      return result;

    });

  }

  // ==========================================================
  // REWARD HISTORY
  // ==========================================================

  const history = a => ({

    ...a,

    eligibility:

      payoutEligibility({

        awardId:
          a.id

      })

  });

  // ==========================================================
  // MEMBER FINANCIAL PROFILE
  // ==========================================================

  function getMemberProfile(input) {

    fields(

      input,

      ["memberId"]

    );

    const m =
      member(input.memberId);

    const direct =

      members().filter(

        x => x.referrerId === m.id

      );

    const ids = new Set(

      direct.map(
        x => x.id
      )

    );

    const team =

      members().filter(

        x => ids.has(x.referrerId)

      );

    const awards = [

      ...s.awards.values()

    ]

      .filter(

        a => a.memberId === m.id

      )

      .map(history);

    const earnings = {

      directCents: 0,

      secondLevelCents: 0,

      bonusCents: 0,

      founderPoolCents: 0,

      lifetimeCents: 0,

      heldCents: 0,

      availableCents: 0,

      paidCents: 0

    };

    const buckets = {

      direct:
        "directCents",

      second_level:
        "secondLevelCents",

      bonus:
        "bonusCents",

      founder_pool:
        "founderPoolCents"

    };

    // ========================================================
    // CALCULATE MEMBER EARNINGS
    // ========================================================

    for (const a of awards) {

      const key =

        a.status === "paid"

          ? "paidCents"

          : a.eligibility.eligible

            ? "availableCents"

            : "heldCents";

      for (const k of [

        key,

        buckets[a.kind],

        "lifetimeCents"

      ]) {

        earnings[k] = cents(

          earnings[k] +

          a.amountCents

        );

      }

    }

    // ========================================================
    // MEMBER PAYMENT HISTORY
    // ========================================================

    const payments = [

      ...s.payments.values()

    ]

      .filter(

        x => x.result.memberId === m.id

      )

      .map(

        x => clone(x.result)

      );

    return freeze({

      simulated: true,

      providerVerified: false,

      databaseVerified: false,

      member:
        view(m),

      directReferrals:
        direct.map(view),

      teamReferrals:
        team.map(view),

      earnings,

      awards,

      payments

    });

  }

  // ==========================================================
  // COMPLETE FINANCIAL SNAPSHOT
  // ==========================================================

  function getSnapshot() {

    const awards = [

      ...s.awards.values()

    ].map(history);

    const all =
      members();

    const t =
      s.totals;

    // ========================================================
    // FOUNDER CAPACITY BY STATE
    // ========================================================

    const founderCapacity =

      US_STATE_CODES.map(state => {

        const seats =

          all.filter(

            m =>

              m.kind === "founder" &&

              m.state === state

          );

        const maximum =
          R.founder.maximumPerState;

        return {

          state,

          maximum,

          occupied:
            seats.length,

          paid:

            seats.filter(

              m => m.founderPaid

            ).length,

          available:

            maximum -

            seats.length

        };

      });

    // ========================================================
    // RETURN COMPLETE FINANCIAL SUMMARY
    // ========================================================

    return freeze({

      version:
        FINANCIAL_SANDBOX_VERSION,

      scope:
        FINANCIAL_SANDBOX_SCOPE,

      rulesVersion:
        R.version,

      ...flags,

      now:
        s.now,

      policyAssumptions:
        clone(policy),

      limitations: [

        ...limitations

      ],

      unresolvedLivePolicyKeys:

        Object.keys(R.unresolved).filter(

          k => R.unresolved[k] === null

        ),

      members:
        all.map(view),

      awards,

      founderCapacity,

      totals: {

        ...t,

        paymentCount:
          s.payments.size,

        poolUncommittedCents:

          t.poolContributedCents -

          t.poolAwardedCents,

        bonusLiabilityCents:

          awards

            .filter(

              a => a.kind === "bonus"

            )

            .reduce(

              (sum, a) =>

                cents(

                  sum + a.amountCents

                ),

              0

            )

      }

    });

  }

  // ==========================================================
  // PUBLIC FINANCIAL ENGINE
  // ==========================================================

  return Object.freeze({

    registerMember,

    linkReferral,

    getMemberProfile,

    recordPayment,

    recordFailedMonthly,

    advanceTo,

    payoutEligibility,

    simulatePayout,

    simulatePoolDistribution,

    getSnapshot,

    getMember: key =>

      freeze(

        view(

          member(key)

        )

      )

  });

}

// ============================================================
// FINANCIAL SANDBOX COMMAND RUNNER
// ============================================================

export function runFinancialSandbox(
  input = {}
) {

  fields(

    input,

    [

      "startAt",

      "policy",

      "commands"

    ]

  );

  const commands =
    input.commands ?? [];

  check(

    Array.isArray(commands) &&

    commands.length <= 500,

    "MODEL_COMMAND_LIMIT",

    "Supply at most 500 commands."

  );

  // ==========================================================
  // CREATE FINANCIAL MODEL
  // ==========================================================

  const m =

    createFinancialSandbox({

      startAt:
        input.startAt,

      policy:
        input.policy

    });

  // ==========================================================
  // SUPPORTED OPERATIONS
  // ==========================================================

  const ops = {

    register_member:
      m.registerMember,

    link_referral:
      m.linkReferral,

    member_profile:
      m.getMemberProfile,

    record_payment:
      m.recordPayment,

    fail_monthly:
      m.recordFailedMonthly,

    advance_to:
      m.advanceTo,

    check_payout:
      m.payoutEligibility,

    simulate_payout:
      m.simulatePayout,

    distribute_pool:
      m.simulatePoolDistribution

  };

  // ==========================================================
  // EXECUTE COMMANDS
  // ==========================================================

  const results =

    Array.from(

      commands,

      (c, index) => {

        fields(

          c,

          [

            "operation",

            "input",

            "expectError"

          ]

        );

        const {

          operation,

          expectError

        } = c;

        check(

          typeof operation === "string" &&

          Object.hasOwn(
            ops,
            operation
          ),

          "UNKNOWN_MODEL_OPERATION",

          "Unsupported operation."

        );

        check(

          expectError === undefined ||

          (

            typeof expectError === "string" &&

            /^[A-Z_]{1,80}$/.test(expectError)

          ),

          "INVALID_EXPECTATION",

          "Invalid expected error."

        );

        const base = {

          index,

          operation,

          expectedError:
            expectError ?? null

        };

        try {

          const result =

            ops[operation](
              c.input
            );

          return {

            ...base,

            status:

              expectError

                ? "FAIL"

                : "PASS",

            result

          };

        } catch (error) {

          if (

            !(error instanceof FinancialSandboxError)

          ) {

            throw error;

          }

          return {

            ...base,

            status:

              expectError === error.code

                ? "PASS"

                : "FAIL",

            errorCode:
              error.code

          };

        }

      }

    );

  // ==========================================================
  // FINAL FINANCIAL TEST RESULTS
  // ==========================================================

  return freeze({

    scope:
      FINANCIAL_SANDBOX_SCOPE,

    status:

      !results.length

        ? "NOT_RUN"

        : results.every(

            r => r.status === "PASS"

          )

          ? "PASS"

          : "FAIL",

    ...flags,

    results,

    snapshot:
      m.getSnapshot()

  });

}

// ============================================================
// DEFAULT EXPORT
// ============================================================

export default createFinancialSandbox;