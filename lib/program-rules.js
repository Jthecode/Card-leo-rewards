/**
 * ============================================================================
 * CARD LEO REWARDS
 * File 1: lib/program-rules.js
 * ============================================================================
 *
 * Central membership, billing, referral, and allocation rules.
 *
 * REGULAR MEMBERSHIP
 * - $25 one-time activation fee.
 * - $20 first monthly membership payment at registration.
 * - $45 total initial checkout.
 * - $20 recurring monthly payment.
 * - First renewal on the 10th of the following calendar month.
 * - Subsequent renewals on the 10th.
 *
 * FOUNDER MEMBERSHIP
 * - $1,000 one-time lifetime membership.
 * - No additional activation fee.
 * - No recurring monthly membership fee.
 * - Maximum 100 Founders per state.
 *
 * MONTHLY MEMBERSHIP ALLOCATION
 * - $7 direct referral.
 * - $1 second-level referral.
 * - $2 Founder Pool.
 * - $10 Card Leo.
 *
 * TEAM BUILDING BONUS
 * - $100 per 10 qualifying personal recruits.
 * - Quarterly payout schedule.
 *
 * All monetary values use integer USD cents.
 *
 * This module performs calculations only.
 *
 * Payment verification, membership activation, database transactions,
 * referral verification, Stripe checkout, duplicate prevention, and
 * actual payouts must be handled by the appropriate server services.
 * ============================================================================
 */


/* ============================================================================
   DEEP FREEZE
============================================================================ */

function deepFreeze(value) {
  if (
    value &&
    typeof value === "object" &&
    !Object.isFrozen(value)
  ) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }

    Object.freeze(value);
  }

  return value;
}


/* ============================================================================
   MEMBERSHIP TYPES
============================================================================ */

export const MEMBERSHIP_TYPES = Object.freeze({
  REGULAR: "regular",
  FOUNDER: "founder",
});


/* ============================================================================
   PAYMENT TYPES
============================================================================ */

export const PAYMENT_TYPES = Object.freeze({
  ENROLLMENT: "enrollment",

  MONTHLY: "monthly",

  FOUNDER: "founder",

  INITIAL_MEMBERSHIP: "initial_membership",
});


/* ============================================================================
   BILLING SCHEDULE TYPES
============================================================================ */

export const BILLING_SCHEDULE_TYPES = Object.freeze({
  NEXT_CALENDAR_MONTH: "next_calendar_month",

  LIFETIME: "lifetime",
});


/* ============================================================================
   UNITED STATES
============================================================================ */

export const US_STATE_CODES = Object.freeze([
  "AL",
  "AK",
  "AZ",
  "AR",
  "CA",
  "CO",
  "CT",
  "DE",
  "FL",
  "GA",

  "HI",
  "ID",
  "IL",
  "IN",
  "IA",
  "KS",
  "KY",
  "LA",
  "ME",
  "MD",

  "MA",
  "MI",
  "MN",
  "MS",
  "MO",
  "MT",
  "NE",
  "NV",
  "NH",
  "NJ",

  "NM",
  "NY",
  "NC",
  "ND",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",

  "SD",
  "TN",
  "TX",
  "UT",
  "VT",
  "VA",
  "WA",
  "WV",
  "WI",
  "WY",
]);


/* ============================================================================
   CENTRAL MONETARY CONSTANTS
============================================================================ */

const REGULAR_ENROLLMENT_CENTS = 2500;

const REGULAR_MONTHLY_CENTS = 2000;

const REGULAR_INITIAL_CHARGE_CENTS =
  REGULAR_ENROLLMENT_CENTS +
  REGULAR_MONTHLY_CENTS;

const FOUNDER_PURCHASE_CENTS = 100000;

const DIRECT_REFERRAL_CENTS = 700;

const SECOND_LEVEL_REFERRAL_CENTS = 100;

const FOUNDER_POOL_CONTRIBUTION_CENTS = 200;

const CARD_LEO_MONTHLY_CENTS = 1000;

const TEAM_BUILDING_BONUS_CENTS = 10000;

const TEAM_BUILDING_RECRUITS = 10;

const MAXIMUM_FOUNDERS_PER_STATE = 100;

const MONTHLY_BILLING_DAY = 10;

const QUARTERLY_PAYOUT_MONTHS = 3;


/* ============================================================================
   SHARED PROGRAM RULES
============================================================================ */

export const PROGRAM_RULES = deepFreeze({

  version: "2026-12-26.1",

  currency: "usd",


  /* ==========================================================================
     REGULAR MEMBERSHIP
  ========================================================================== */

  regular: {

    // $25 one-time activation fee.

    enrollmentCents:
      REGULAR_ENROLLMENT_CENTS,

    // $20 monthly subscription.

    monthlyCents:
      REGULAR_MONTHLY_CENTS,

    // $20 first membership payment at signup.

    firstMonthCents:
      REGULAR_MONTHLY_CENTS,

    // $45 total due at registration.

    initialChargeCents:
      REGULAR_INITIAL_CHARGE_CENTS,

    // Existing billing day.

    monthlyBillingDay:
      MONTHLY_BILLING_DAY,

    // Preserve the existing Stripe billing hour.

    monthlyBillingHourUTC: 14,

    // Determine the signup calendar month in Eastern time.

    billingCalendarTimeZone: "America/New_York",

    // Registration includes the first month.

    collectEnrollmentAtSignup: true,

    collectFirstMonthAtSignup: true,

    // First recurring charge occurs the following month.

    firstRenewalSchedule:
      BILLING_SCHEDULE_TYPES.NEXT_CALENDAR_MONTH,

    firstRenewalMonthOffset: 1,

    recurringSubscriptionRequired: true,

    // Full first month is charged regardless of signup date.

    prorateInitialMonth: false,

    // First monthly payment qualifies for monthly allocations.

    firstMonthEligibleForAllocation: true,

    // Enrollment fees do not generate commissions.

    enrollmentReferralCommissionCents: 0,

    // Enrollment fees do not fund the Founder Pool.

    enrollmentPoolContributionCents: 0,

  },


  /* ==========================================================================
     FOUNDER MEMBERSHIP
  ========================================================================== */

  founder: {

    purchaseCents:
      FOUNDER_PURCHASE_CENTS,

    additionalEnrollmentCents: 0,

    monthlyCents: 0,

    lifetimeMembership: true,

    recurringSubscriptionRequired: false,

    recruitingAllowed: true,

    referralRewardsAllowed: true,

    recruitmentBonusesAllowed: true,

    maximumPerState:
      MAXIMUM_FOUNDERS_PER_STATE,

    statePermanent: true,

    voluntaryRefundsAllowed: false,

    purchaseReferralCommissionCents: 0,

    purchasePoolContributionCents: 0,

  },


  /* ==========================================================================
     MONTHLY MEMBERSHIP ALLOCATION

     $20.00 total

     $7.00 direct referral
     $1.00 second-level referral
     $2.00 Founder Pool
     $10.00 Card Leo
  ========================================================================== */

  monthlyAllocation: {

    directReferralCents:
      DIRECT_REFERRAL_CENTS,

    secondLevelReferralCents:
      SECOND_LEVEL_REFERRAL_CENTS,

    poolContributionCents:
      FOUNDER_POOL_CONTRIBUTION_CENTS,

    cardLeoCents:
      CARD_LEO_MONTHLY_CENTS,

  },


  /* ==========================================================================
     REFERRAL AND TEAM BUILDING RULES
  ========================================================================== */

  referral: {

    maximumCommissionLevels: 2,

    commissionPaymentType:
      PAYMENT_TYPES.MONTHLY,

    personalRecruitmentRequired: true,

    // A renewal does not create a new recruit.

    renewalCountsAsNewRecruit: false,

    // $100 team building bonus.

    bonusCentsPerMilestone:
      TEAM_BUILDING_BONUS_CENTS,

    // Every 10 qualifying personal recruits.

    personalRecruitsPerMilestone:
      TEAM_BUILDING_RECRUITS,

    bonusRepeats: true,

    // Quarterly bonus distributions.

    bonusPayoutIntervalMonths:
      QUARTERLY_PAYOUT_MONTHS,

    bonusPayoutsPerYear: 4,

  },


  /* ==========================================================================
     FOUNDER COMPANY-BUILDING POOL
  ========================================================================== */

  pool: {

    numberOfPools: 1,

    contributionCentsPerMonthlyPayment:
      FOUNDER_POOL_CONTRIBUTION_CENTS,

    payoutIntervalMonths:
      QUARTERLY_PAYOUT_MONTHS,

    payoutsPerYear: 4,

    distributionMethod:
      "equal_per_eligible_founder_within_state",

    maximumFoundersPerState:
      MAXIMUM_FOUNDERS_PER_STATE,

    // Include the paid first membership month.

    includeFirstMonthlyPayment: true,

    // Include subsequent qualifying paid months.

    includeRecurringMonthlyPayments: true,

    // Activation fees never contribute.

    includeEnrollmentFees: false,

    // Founder purchases never contribute.

    includeFounderPurchases: false,

  },


  /* ==========================================================================
     PAYOUT ELIGIBILITY
  ========================================================================== */

  payout: {

    minimumHoldDays: 30,

    minimumQualifyingPersonalRecruits: 4,

    appliesToReferralCommissions: true,

    appliesToRecruitmentBonuses: true,

    appliesToFounderDistributions: true,

  },


  /* ==========================================================================
     MISSED PAYMENTS AND DELINQUENCY
  ========================================================================== */

  delinquency: {

    suspendRegularBenefitsOnFailedPayment: true,

    preserveReferralRelationships: true,

    removeTeamForMissedPayments: false,

    collectMissedMonthsBeforeReactivation: true,

    arrearsCentsPerMissedMonth:
      REGULAR_MONTHLY_CENTS,

    founderMonthlyArrearsCents: 0,

  },


  /* ==========================================================================
     UNRESOLVED BUSINESS POLICY

     These settings remain unresolved until explicitly approved.
     Calculations must never silently invent payout policies.
  ========================================================================== */

  unresolved: {

    crossStatePoolAllocation: null,

    firstPoolPeriodStart: null,

    poolPayoutDateAndTimezone: null,

    recruitQualificationForBonusAndPayoutGate: null,

    treatmentOfLifetimeFounderRecruitsInQualification: null,

    missingOrIneligibleSponsorAllocation: null,

    commissionPayoutDates: null,

    commissionHoldStartEvent: null,

  },

});


/* ============================================================================
   VALIDATION HELPERS
============================================================================ */

function requireNonNegativeInteger(value, label) {

  if (
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new TypeError(
      `${label} must be a non-negative safe integer.`
    );
  }

  return value;
}


function requireBoolean(value, label) {

  if (typeof value !== "boolean") {
    throw new TypeError(
      `${label} must be a boolean.`
    );
  }

  return value;
}


function safeProduct(left, right, label) {

  requireNonNegativeInteger(left, `${label} left operand`);

  requireNonNegativeInteger(right, `${label} right operand`);

  return requireNonNegativeInteger(
    left * right,
    label
  );
}


function safeSum(values, label) {

  let total = 0;

  for (const value of values) {

    requireNonNegativeInteger(
      value,
      label
    );

    total = requireNonNegativeInteger(
      total + value,
      label
    );

  }

  return total;
}


/* ============================================================================
   DATE VALIDATION
============================================================================ */

function normalizeBillingDate(value) {

  let date;

  if (value instanceof Date) {

    date = new Date(value.getTime());

  } else if (
    typeof value === "number" &&
    Number.isSafeInteger(value)
  ) {

    // Numeric timestamps must use milliseconds.

    date = new Date(value);

  } else if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T/.test(value.trim()) &&
    /(?:Z|[+-]\d{2}:\d{2})$/i.test(value.trim())
  ) {

    date = new Date(value.trim());

  } else {

    throw new TypeError(
      "Billing date must be a Date, millisecond timestamp, or ISO timestamp with a timezone."
    );

  }

  if (!Number.isFinite(date.getTime())) {
    throw new RangeError(
      "Invalid membership billing date."
    );
  }

  return date;
}


/* ============================================================================
   STATE NORMALIZATION
============================================================================ */

export function normalizeStateCode(value) {

  if (typeof value !== "string") {
    throw new TypeError(
      "State must be a two-letter US state code."
    );
  }

  const code = value.trim().toUpperCase();

  if (!US_STATE_CODES.includes(code)) {
    throw new RangeError(
      "State must be one of the 50 US states."
    );
  }

  return code;
}


/* ============================================================================
   MEMBERSHIP CHARGES

   REGULAR
     Initial charge: $45
     Monthly renewal: $20

   FOUNDER
     Initial charge: $1,000
     Monthly renewal: $0

   Existing return structure preserved.
============================================================================ */

export function getMembershipCharges(membershipType) {

  if (
    membershipType === MEMBERSHIP_TYPES.FOUNDER
  ) {

    return {
      initialChargeCents:
        PROGRAM_RULES.founder.purchaseCents,

      monthlyChargeCents: 0,

      recurringSubscriptionRequired: false,
    };

  }

  if (
    membershipType === MEMBERSHIP_TYPES.REGULAR
  ) {

    return {
      initialChargeCents:
        PROGRAM_RULES.regular.initialChargeCents,

      monthlyChargeCents:
        PROGRAM_RULES.regular.monthlyCents,

      recurringSubscriptionRequired: true,
    };

  }

  throw new RangeError(
    "Unsupported membership type."
  );
}


/* ============================================================================
   DETAILED MEMBERSHIP PRICING

   Useful for checkout, dashboards, registration, and financial testing.
============================================================================ */

export function getMembershipPricing(membershipType) {

  const charges = getMembershipCharges(
    membershipType
  );

  if (
    membershipType === MEMBERSHIP_TYPES.FOUNDER
  ) {

    return {
      membershipType,

      currency: PROGRAM_RULES.currency,

      enrollmentCents: 0,

      firstMonthCents: 0,

      founderPurchaseCents:
        PROGRAM_RULES.founder.purchaseCents,

      initialChargeCents:
        charges.initialChargeCents,

      recurringMonthlyCents: 0,

      monthlyBillingDay: null,

      recurringSubscriptionRequired: false,

      lifetimeMembership: true,

      billingSchedule:
        BILLING_SCHEDULE_TYPES.LIFETIME,
    };

  }

  return {
    membershipType,

    currency: PROGRAM_RULES.currency,

    enrollmentCents:
      PROGRAM_RULES.regular.enrollmentCents,

    firstMonthCents:
      PROGRAM_RULES.regular.firstMonthCents,

    founderPurchaseCents: 0,

    initialChargeCents:
      charges.initialChargeCents,

    recurringMonthlyCents:
      charges.monthlyChargeCents,

    monthlyBillingDay:
      PROGRAM_RULES.regular.monthlyBillingDay,

    recurringSubscriptionRequired: true,

    lifetimeMembership: false,

    billingSchedule:
      PROGRAM_RULES.regular.firstRenewalSchedule,
  };
}


/* ============================================================================
   FIRST RECURRING BILLING DATE

   OPTION A

   Every new regular member pays $45 today.

   The next charge is always the 10th of the following
   calendar month, regardless of the signup day.

   Examples:

   January 1  -> February 10
   January 9  -> February 10
   January 10 -> February 10
   January 31 -> February 10
   December 26 -> January 10 of the following year

   The signup calendar month is determined in Eastern time.
   The recurring billing timestamp uses 14:00 UTC.
============================================================================ */

export function getFirstRegularRenewalDate(
  signupDate = Date.now()
) {

  const date = normalizeBillingDate(signupDate);

  const formatter = new Intl.DateTimeFormat(
    "en-US",
    {
      timeZone:
        PROGRAM_RULES.regular.billingCalendarTimeZone,

      year: "numeric",

      month: "numeric",
    }
  );

  const parts = formatter.formatToParts(date);

  const year = Number(
    parts.find(
      part => part.type === "year"
    )?.value
  );

  const month = Number(
    parts.find(
      part => part.type === "month"
    )?.value
  );

  if (
    !Number.isInteger(year) ||
    year < 100 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {

    throw new RangeError(
      "Unable to determine the membership billing month."
    );

  }

  /*
   * Intl returns months from 1 through 12.
   * Date.UTC uses months from 0 through 11.
   *
   * Passing the current one-based month directly into
   * Date.UTC selects the following calendar month.
   *
   * December automatically rolls into January.
   */

  const targetMonth =
    month - 1 +
    PROGRAM_RULES.regular.firstRenewalMonthOffset;

  const renewalDate = new Date(
    Date.UTC(
      year,
      targetMonth,
      PROGRAM_RULES.regular.monthlyBillingDay,
      PROGRAM_RULES.regular.monthlyBillingHourUTC,
      0,
      0,
      0
    )
  );

  if (
    !Number.isFinite(renewalDate.getTime()) ||
    renewalDate.getTime() <= date.getTime()
  ) {

    throw new RangeError(
      "Unable to calculate a valid future renewal date."
    );

  }

  return renewalDate;
}


/* ============================================================================
   STRIPE UNIX TIMESTAMP

   Returns Unix seconds for the first regular renewal.
============================================================================ */

export function getFirstRegularRenewalUnixTimestamp(
  signupDate = Date.now()
) {

  const renewalDate =
    getFirstRegularRenewalDate(signupDate);

  return Math.floor(
    renewalDate.getTime() / 1000
  );
}


/* ============================================================================
   FIRST RENEWAL DATE STRING

   Example output:
   2027-01-10
============================================================================ */

export function getFirstRegularRenewalDateString(
  signupDate = Date.now()
) {

  return getFirstRegularRenewalDate(
    signupDate
  )
    .toISOString()
    .slice(0, 10);
}


/* ============================================================================
   COMPLETE MEMBERSHIP BILLING SCHEDULE
============================================================================ */

export function getMembershipBillingSchedule(
  membershipType,
  signupDate = Date.now()
) {

  const pricing = getMembershipPricing(
    membershipType
  );

  const date = normalizeBillingDate(
    signupDate
  );

  if (
    membershipType === MEMBERSHIP_TYPES.FOUNDER
  ) {

    return {
      ...pricing,

      signupDate: date.toISOString(),

      firstRenewalDate: null,

      firstRenewalTimestamp: null,

      recurringPaymentRequired: false,
    };

  }

  const renewalDate =
    getFirstRegularRenewalDate(date);

  return {
    ...pricing,

    signupDate: date.toISOString(),

    firstRenewalDate:
      renewalDate.toISOString().slice(0, 10),

    firstRenewalTimestamp:
      Math.floor(renewalDate.getTime() / 1000),

    recurringPaymentRequired: true,
  };
}


/* ============================================================================
   EXPECTED PAYMENT AMOUNTS

   All return values are integer USD cents.
============================================================================ */

export function getExpectedPaymentCents(paymentType) {

  switch (paymentType) {

    case PAYMENT_TYPES.ENROLLMENT:

      return PROGRAM_RULES.regular.enrollmentCents;

    case PAYMENT_TYPES.MONTHLY:

      return PROGRAM_RULES.regular.monthlyCents;

    case PAYMENT_TYPES.INITIAL_MEMBERSHIP:

      return PROGRAM_RULES.regular.initialChargeCents;

    case PAYMENT_TYPES.FOUNDER:

      return PROGRAM_RULES.founder.purchaseCents;

    default:

      throw new RangeError(
        "Unsupported payment type."
      );

  }
}


/* ============================================================================
   VERIFIED PAYMENT AMOUNT CHECK

   This helper checks previously verified payment information.
   It does not independently authenticate Stripe events.
============================================================================ */

export function validatePaymentAmount({
  paymentType,
  amountPaidCents,
  currency,
  paymentStatus,
} = {}) {

  requireNonNegativeInteger(
    amountPaidCents,
    "amountPaidCents"
  );

  const expectedCents =
    getExpectedPaymentCents(paymentType);

  if (currency !== PROGRAM_RULES.currency) {

    throw new RangeError(
      "Payment currency must be USD."
    );

  }

  if (paymentStatus !== "paid") {

    throw new RangeError(
      "Payment must be verified as paid."
    );

  }

  if (amountPaidCents !== expectedCents) {

    throw new RangeError(
      `Expected ${expectedCents} cents for ${paymentType}.`
    );

  }

  return true;
}


/* ============================================================================
   INITIAL REGULAR PAYMENT BREAKDOWN

   $45 initial checkout
   $25 activation
   $20 qualifying monthly membership
============================================================================ */

export function getInitialRegularPaymentBreakdown() {

  return {
    paymentType:
      PAYMENT_TYPES.INITIAL_MEMBERSHIP,

    currency:
      PROGRAM_RULES.currency,

    totalCents:
      PROGRAM_RULES.regular.initialChargeCents,

    enrollmentCents:
      PROGRAM_RULES.regular.enrollmentCents,

    membershipCents:
      PROGRAM_RULES.regular.firstMonthCents,

    eligibleMonthlyPeriods: 1,

    enrollmentCommissionCents: 0,

    enrollmentPoolContributionCents: 0,

    recurringMonthlyCents:
      PROGRAM_RULES.regular.monthlyCents,

    monthlyBillingDay:
      PROGRAM_RULES.regular.monthlyBillingDay,
  };
}


/* ============================================================================
   REFERRAL COMMISSION CALCULATIONS

   The combined initial payment contains one qualifying monthly component.
   The enrollment component earns no commission.
============================================================================ */

export function getReferralCommissionCents(
  paymentType,
  level
) {

  if (
    !Object.values(PAYMENT_TYPES).includes(paymentType)
  ) {

    throw new RangeError(
      "Unsupported payment type."
    );

  }

  if (level !== 1 && level !== 2) {

    throw new RangeError(
      "Only direct and second-level commissions exist."
    );

  }

  const eligiblePayment =
    paymentType === PAYMENT_TYPES.MONTHLY ||
    paymentType === PAYMENT_TYPES.INITIAL_MEMBERSHIP;

  if (!eligiblePayment) {
    return 0;
  }

  return level === 1

    ? PROGRAM_RULES.monthlyAllocation.directReferralCents

    : PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents;
}


/* ============================================================================
   MONTHLY MEMBERSHIP ALLOCATION

   Requires a verified $20 monthly membership component.

   Missing or ineligible sponsor funds remain explicitly unallocated.

   They are not automatically assigned to Card Leo or the Founder Pool.
============================================================================ */

export function calculateMonthlyAllocation({
  amountPaidCents,
  currency,
  paymentStatus,
  directSponsorEligible = false,
  secondLevelSponsorEligible = false,
} = {}) {

  requireNonNegativeInteger(
    amountPaidCents,
    "amountPaidCents"
  );

  requireBoolean(
    directSponsorEligible,
    "directSponsorEligible"
  );

  requireBoolean(
    secondLevelSponsorEligible,
    "secondLevelSponsorEligible"
  );

  if (
    amountPaidCents !==
      PROGRAM_RULES.regular.monthlyCents ||

    currency !== PROGRAM_RULES.currency ||

    paymentStatus !== "paid"
  ) {

    throw new RangeError(
      "Allocation requires a verified paid $20 USD membership invoice."
    );

  }

  const split = PROGRAM_RULES.monthlyAllocation;

  const directReferralCents =
    directSponsorEligible

      ? split.directReferralCents

      : 0;

  const secondLevelReferralCents =
    secondLevelSponsorEligible

      ? split.secondLevelReferralCents

      : 0;

  const unallocatedReferralCents =

    (
      split.directReferralCents -
      directReferralCents
    ) +

    (
      split.secondLevelReferralCents -
      secondLevelReferralCents
    );

  const allocation = {

    directReferralCents,

    secondLevelReferralCents,

    poolContributionCents:
      split.poolContributionCents,

    cardLeoCents:
      split.cardLeoCents,

    unallocatedReferralCents,

  };

  const allocationTotal = safeSum(
    Object.values(allocation),
    "monthlyAllocationTotal"
  );

  if (allocationTotal !== amountPaidCents) {

    throw new Error(
      "Monthly allocation does not reconcile to the payment."
    );

  }

  return allocation;
}


/* ============================================================================
   INITIAL $45 PAYMENT ALLOCATION

   $25 activation -> Card Leo activation revenue
   $20 membership -> standard monthly allocation

   Full qualifying allocation:

   $25 activation
   $10 Card Leo monthly
   $7 direct referral
   $1 second-level referral
   $2 Founder Pool

   Total: $45

   Call only after verifying the actual Stripe invoice line items.

   Process each invoice and monthly period once.
============================================================================ */

export function calculateInitialMembershipAllocation({
  amountPaidCents,
  enrollmentPaidCents,
  membershipPaidCents,
  currency,
  paymentStatus,
  directSponsorEligible = false,
  secondLevelSponsorEligible = false,
} = {}) {

  requireNonNegativeInteger(
    amountPaidCents,
    "amountPaidCents"
  );

  requireNonNegativeInteger(
    enrollmentPaidCents,
    "enrollmentPaidCents"
  );

  requireNonNegativeInteger(
    membershipPaidCents,
    "membershipPaidCents"
  );

  validatePaymentAmount({

    paymentType:
      PAYMENT_TYPES.INITIAL_MEMBERSHIP,

    amountPaidCents,

    currency,

    paymentStatus,

  });

  if (
    enrollmentPaidCents !==
      PROGRAM_RULES.regular.enrollmentCents
  ) {

    throw new RangeError(
      "Initial payment requires a $25 activation fee."
    );

  }

  if (
    membershipPaidCents !==
      PROGRAM_RULES.regular.firstMonthCents
  ) {

    throw new RangeError(
      "Initial payment requires a $20 first membership month."
    );

  }

  const verifiedTotal = safeSum(
    [
      enrollmentPaidCents,
      membershipPaidCents,
    ],
    "initialPaymentTotal"
  );

  if (verifiedTotal !== amountPaidCents) {

    throw new RangeError(
      "Initial invoice components do not match the total payment."
    );

  }

  const monthlyAllocation =
    calculateMonthlyAllocation({

      amountPaidCents:
        membershipPaidCents,

      currency,

      paymentStatus,

      directSponsorEligible,

      secondLevelSponsorEligible,

    });

  const allocation = {

    activationFeeCents:
      enrollmentPaidCents,

    cardLeoMonthlyCents:
      monthlyAllocation.cardLeoCents,

    directReferralCents:
      monthlyAllocation.directReferralCents,

    secondLevelReferralCents:
      monthlyAllocation.secondLevelReferralCents,

    poolContributionCents:
      monthlyAllocation.poolContributionCents,

    unallocatedReferralCents:
      monthlyAllocation.unallocatedReferralCents,

  };

  const allocationTotal = safeSum(
    Object.values(allocation),
    "initialAllocationTotal"
  );

  if (allocationTotal !== amountPaidCents) {

    throw new Error(
      "Initial allocation does not reconcile to the $45 payment."
    );

  }

  return allocation;
}


/* ============================================================================
   PAYMENT ALLOCATION ROUTER

   Supports regular initial payments and recurring monthly payments.

   Founder and enrollment-only payments do not create monthly allocations.
============================================================================ */

export function calculateMembershipPaymentAllocation({
  paymentType,
  amountPaidCents,
  enrollmentPaidCents,
  membershipPaidCents,
  currency,
  paymentStatus,
  directSponsorEligible = false,
  secondLevelSponsorEligible = false,
} = {}) {

  if (
    paymentType === PAYMENT_TYPES.INITIAL_MEMBERSHIP
  ) {

    return calculateInitialMembershipAllocation({

      amountPaidCents,

      enrollmentPaidCents,

      membershipPaidCents,

      currency,

      paymentStatus,

      directSponsorEligible,

      secondLevelSponsorEligible,

    });

  }

  if (
    paymentType === PAYMENT_TYPES.MONTHLY
  ) {

    return calculateMonthlyAllocation({

      amountPaidCents,

      currency,

      paymentStatus,

      directSponsorEligible,

      secondLevelSponsorEligible,

    });

  }

  if (
    paymentType === PAYMENT_TYPES.ENROLLMENT ||
    paymentType === PAYMENT_TYPES.FOUNDER
  ) {

    validatePaymentAmount({

      paymentType,

      amountPaidCents,

      currency,

      paymentStatus,

    });

    return {

      directReferralCents: 0,

      secondLevelReferralCents: 0,

      poolContributionCents: 0,

      unallocatedReferralCents: 0,

      cardLeoCents: amountPaidCents,

    };

  }

  throw new RangeError(
    "Unsupported payment allocation type."
  );
}


/* ============================================================================
   RECRUITMENT BONUS PROGRESS

   10 qualifying recruits -> $100
   20 qualifying recruits -> $200
   30 qualifying recruits -> $300

   Renewals do not count as new recruits.

   Qualification must be determined server-side.

   Award each milestone uniquely in the database.
============================================================================ */

export function calculateRecruitmentBonusProgress({
  qualifyingPersonalRecruits,
  alreadyAwardedMilestones = 0,
} = {}) {

  requireNonNegativeInteger(
    qualifyingPersonalRecruits,
    "qualifyingPersonalRecruits"
  );

  requireNonNegativeInteger(
    alreadyAwardedMilestones,
    "alreadyAwardedMilestones"
  );

  const rule = PROGRAM_RULES.referral;

  const earnedMilestones = Math.floor(

    qualifyingPersonalRecruits /
    rule.personalRecruitsPerMilestone

  );

  const newMilestones = Math.max(

    0,

    earnedMilestones -
      alreadyAwardedMilestones

  );

  return {

    qualifyingPersonalRecruits,

    earnedMilestones,

    alreadyAwardedMilestones,

    newMilestones,

    totalEarnedBonusCents: safeProduct(

      earnedMilestones,

      rule.bonusCentsPerMilestone,

      "totalEarnedBonusCents"

    ),

    newBonusCents: safeProduct(

      newMilestones,

      rule.bonusCentsPerMilestone,

      "newBonusCents"

    ),

    recruitsUntilNextMilestone:

      rule.personalRecruitsPerMilestone -

      (
        qualifyingPersonalRecruits %
        rule.personalRecruitsPerMilestone
      ),

    requiresAwardReview:

      alreadyAwardedMilestones > earnedMilestones,

  };
}


/* ============================================================================
   MEMBERSHIP ARREARS

   1 missed month = $20
   2 missed months = $40
   3 missed months = $60

   Lifetime Founders have no monthly membership arrears.
============================================================================ */

export function calculateMembershipArrearsCents(
  membershipType,
  missedMonths
) {

  requireNonNegativeInteger(
    missedMonths,
    "missedMonths"
  );

  const charges = getMembershipCharges(
    membershipType
  );

  return safeProduct(

    missedMonths,

    charges.monthlyChargeCents,

    "arrearsCents"

  );
}


/* ============================================================================
   PROGRAM RULE CONSISTENCY CHECKS

   These checks detect conflicting financial constants.
   They do not verify actual Stripe payments.
============================================================================ */

export function validateProgramRules() {

  const regular = PROGRAM_RULES.regular;

  const founder = PROGRAM_RULES.founder;

  const allocation =
    PROGRAM_RULES.monthlyAllocation;

  const pool = PROGRAM_RULES.pool;

  const referral = PROGRAM_RULES.referral;


  /* REGULAR INITIAL PAYMENT */

  if (
    regular.initialChargeCents !==
    regular.enrollmentCents +
      regular.firstMonthCents
  ) {

    throw new Error(
      "Regular initial membership pricing is inconsistent."
    );

  }


  /* FIRST MONTH AND RECURRING AMOUNTS */

  if (
    regular.firstMonthCents !==
    regular.monthlyCents
  ) {

    throw new Error(
      "The first monthly payment must equal the regular monthly price."
    );

  }


  /* MONTHLY ALLOCATION */

  const monthlyTotal = safeSum(
    [
      allocation.directReferralCents,

      allocation.secondLevelReferralCents,

      allocation.poolContributionCents,

      allocation.cardLeoCents,
    ],

    "monthlyAllocationTotal"
  );

  if (
    monthlyTotal !== regular.monthlyCents
  ) {

    throw new Error(
      "Monthly allocations must equal the monthly membership fee."
    );

  }


  /* FOUNDER POOL CONTRIBUTION */

  if (
    pool.contributionCentsPerMonthlyPayment !==
    allocation.poolContributionCents
  ) {

    throw new Error(
      "Founder Pool contribution rules are inconsistent."
    );

  }


  /* FOUNDER STATE LIMIT */

  if (
    founder.maximumPerState !==
    pool.maximumFoundersPerState
  ) {

    throw new Error(
      "Founder state limits are inconsistent."
    );

  }


  /* FOUNDER BILLING */

  if (
    founder.monthlyCents !== 0 ||

    founder.additionalEnrollmentCents !== 0 ||

    founder.recurringSubscriptionRequired !== false
  ) {

    throw new Error(
      "Founder membership must remain a one-time purchase."
    );

  }


  /* QUARTERLY FOUNDER DISTRIBUTIONS */

  if (
    pool.payoutIntervalMonths !== 3 ||
    pool.payoutsPerYear !== 4
  ) {

    throw new Error(
      "Founder Pool payouts must follow the quarterly schedule."
    );

  }


  /* QUARTERLY TEAM BUILDING BONUSES */

  if (
    referral.bonusPayoutIntervalMonths !== 3 ||
    referral.bonusPayoutsPerYear !== 4
  ) {

    throw new Error(
      "Team building bonuses must follow the quarterly schedule."
    );

  }


  /* BILLING DAY */

  if (
    regular.monthlyBillingDay !== 10
  ) {

    throw new Error(
      "Regular membership billing must occur on the 10th."
    );

  }


  /* FOLLOWING CALENDAR MONTH */

  if (
    regular.firstRenewalMonthOffset !== 1
  ) {

    throw new Error(
      "The first renewal must occur in the following calendar month."
    );

  }

  return true;
}


/* ============================================================================
   DEFAULT EXPORT
============================================================================ */

export default PROGRAM_RULES;