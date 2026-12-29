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
 * - $20 recurring monthly membership.
 * - First renewal on the 10th of the following calendar month.
 * - Subsequent renewals on the 10th.
 *
 * FOUNDER MEMBERSHIP
 * - $1,000 one-time purchase.
 * - Lifetime membership.
 * - No recurring monthly payments.
 * - No additional activation fee.
 * - Maximum 100 Founders per state.
 * - Founder purchases do not generate referral commissions.
 *
 * INITIAL MEMBERSHIP ALLOCATION
 * - $25 activation fee to Card Leo.
 * - $7 one-time direct referral.
 * - $1 one-time second-level referral.
 * - $2 Founder Pool.
 * - $10 Card Leo membership allocation.
 *
 * MONTHLY RENEWAL ALLOCATION
 * - $0 direct referral.
 * - $0 second-level referral.
 * - $2 Founder Pool.
 * - $18 Card Leo.
 *
 * TEAM BUILDING BONUS
 * - $100 for every 10 qualifying personal recruits.
 * - Quarterly payout schedule.
 *
 * IMPORTANT
 * All monetary calculations use integer USD cents.
 * This module does not execute charges or issue payments.
 * Payment verification and duplicate award prevention
 * must be enforced by the server and database.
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
   SUPPORTED US STATES
============================================================================ */

export const US_STATE_CODES = Object.freeze([
  "AL", "AK", "AZ", "AR", "CA",
  "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA",
  "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO",
  "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH",
  "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT",
  "VA", "WA", "WV", "WI", "WY",
]);


/* ============================================================================
   FINANCIAL CONSTANTS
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
   CENTRAL PROGRAM RULES
============================================================================ */

export const PROGRAM_RULES = deepFreeze({

  version: "2026-12-28.1",

  currency: "usd",


  /* ==========================================================================
     REGULAR MEMBERSHIP
  ========================================================================== */

  regular: {

    enrollmentCents:
      REGULAR_ENROLLMENT_CENTS,

    monthlyCents:
      REGULAR_MONTHLY_CENTS,

    firstMonthCents:
      REGULAR_MONTHLY_CENTS,

    initialChargeCents:
      REGULAR_INITIAL_CHARGE_CENTS,

    monthlyBillingDay:
      MONTHLY_BILLING_DAY,

    monthlyBillingHourUTC: 14,

    billingCalendarTimeZone:
      "America/New_York",

    collectEnrollmentAtSignup: true,

    collectFirstMonthAtSignup: true,

    firstRenewalSchedule:
      BILLING_SCHEDULE_TYPES.NEXT_CALENDAR_MONTH,

    firstRenewalMonthOffset: 1,

    recurringSubscriptionRequired: true,

    prorateInitialMonth: false,

    firstMonthEligibleForAllocation: true,

    enrollmentReferralCommissionCents: 0,

    enrollmentPoolContributionCents: 0,

  },


  /* ==========================================================================
     FOUNDER MEMBERSHIP
     Existing Founder program remains unchanged.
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
     FIRST MONTH MEMBERSHIP ALLOCATION

     Applies only to the $20 membership component of the
     verified $45 initial regular membership payment.

     $7.00 direct referral
     $1.00 second-level referral
     $2.00 Founder Pool
     $10.00 Card Leo
  ========================================================================== */

  firstMonthAllocation: {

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
     MONTHLY RENEWAL ALLOCATION

     Every subsequent $20 monthly payment.

     $0.00 direct referral
     $0.00 second-level referral
     $2.00 Founder Pool
     $18.00 Card Leo
  ========================================================================== */

  monthlyAllocation: {

    directReferralCents: 0,

    secondLevelReferralCents: 0,

    poolContributionCents:
      FOUNDER_POOL_CONTRIBUTION_CENTS,

    cardLeoCents: 1800,

  },


  /* ==========================================================================
     REFERRAL AND TEAM BUILDING RULES
  ========================================================================== */

  referral: {

    maximumCommissionLevels: 2,

    commissionPaymentType:
      PAYMENT_TYPES.INITIAL_MEMBERSHIP,

    personalRecruitmentRequired: true,

    renewalCountsAsNewRecruit: false,

    bonusCentsPerMilestone:
      TEAM_BUILDING_BONUS_CENTS,

    personalRecruitsPerMilestone:
      TEAM_BUILDING_RECRUITS,

    bonusRepeats: true,

    bonusPayoutIntervalMonths:
      QUARTERLY_PAYOUT_MONTHS,

    bonusPayoutsPerYear: 4,

  },


  /* ==========================================================================
     COMPANY-BUILDING FOUNDER POOL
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

    includeFirstMonthlyPayment: true,

    includeRecurringMonthlyPayments: true,

    includeEnrollmentFees: false,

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
     DELINQUENCY AND REACTIVATION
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
     UNRESOLVED PROGRAM DECISIONS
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
   INTEGER VALIDATION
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


/* ============================================================================
   BOOLEAN VALIDATION
============================================================================ */

function requireBoolean(value, label) {

  if (typeof value !== "boolean") {
    throw new TypeError(
      `${label} must be a boolean.`
    );
  }

  return value;
}


/* ============================================================================
   SAFE MULTIPLICATION
============================================================================ */

function safeProduct(left, right, label) {

  requireNonNegativeInteger(
    left,
    `${label} left operand`
  );

  requireNonNegativeInteger(
    right,
    `${label} right operand`
  );

  return requireNonNegativeInteger(
    left * right,
    label
  );
}


/* ============================================================================
   SAFE ADDITION
============================================================================ */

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
   BILLING DATE NORMALIZATION
============================================================================ */

function normalizeBillingDate(value) {

  let date;

  if (value instanceof Date) {

    date = new Date(value.getTime());

  } else if (
    typeof value === "number" &&
    Number.isSafeInteger(value)
  ) {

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
   MEMBERSHIP PRICING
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
   FIRST REGULAR MEMBERSHIP RENEWAL

   The first renewal occurs on the 10th of the next calendar month.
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
   FIRST RENEWAL UNIX TIMESTAMP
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

   Payment information must already be verified server-side.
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
   INITIAL REGULAR MEMBERSHIP PAYMENT BREAKDOWN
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
   ONE-TIME REFERRAL COMMISSION CALCULATIONS

   Initial regular membership:
   Level 1 = $7
   Level 2 = $1

   Monthly renewal:
   Level 1 = $0
   Level 2 = $0

   Founder purchase:
   Level 1 = $0
   Level 2 = $0

   Enrollment-only payment:
   Level 1 = $0
   Level 2 = $0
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
    paymentType ===
    PROGRAM_RULES.referral.commissionPaymentType;

  if (!eligiblePayment) {
    return 0;
  }

  return level === 1

    ? PROGRAM_RULES.firstMonthAllocation.directReferralCents

    : PROGRAM_RULES.firstMonthAllocation.secondLevelReferralCents;

}


/* ============================================================================
   MONTHLY RENEWAL ALLOCATION

   Regular $20 renewals generate zero referral commissions.
============================================================================ */

export function calculateMonthlyAllocation(payment = {}) {

  return allocateComponent(
    payment,
    PROGRAM_RULES.monthlyAllocation
  );

}


/* ============================================================================
   INTERNAL MEMBERSHIP COMPONENT ALLOCATION

   The caller selects the appropriate allocation rules.

   Missing or ineligible sponsor amounts remain explicitly
   unallocated until their final treatment is determined.
============================================================================ */

function allocateComponent({

  amountPaidCents,

  currency,

  paymentStatus,

  directSponsorEligible = false,

  secondLevelSponsorEligible = false,

}, split) {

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
    amountPaidCents !== PROGRAM_RULES.regular.monthlyCents ||
    currency !== PROGRAM_RULES.currency ||
    paymentStatus !== "paid"
  ) {

    throw new RangeError(
      "Allocation requires a verified paid $20 USD membership invoice."
    );

  }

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
    )

    +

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

   $25 activation fee
   $20 first membership month

   Full qualifying allocation:

   $25 activation fee
   $10 Card Leo membership allocation
   $7 direct referral
   $1 second-level referral
   $2 Founder Pool

   Total = $45

   The database must enforce one initial award per recruited
   member and referral level.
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
    allocateComponent({

      amountPaidCents:
        membershipPaidCents,

      currency,

      paymentStatus,

      directSponsorEligible,

      secondLevelSponsorEligible,

    }, PROGRAM_RULES.firstMonthAllocation);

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


  /* INITIAL $45 REGULAR MEMBERSHIP */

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


  /* RECURRING $20 MONTHLY MEMBERSHIP */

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


  /* FOUNDER AND ENROLLMENT-ONLY PAYMENTS */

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
   TEAM BUILDING BONUS PROGRESS

   10 qualifying personal recruits = $100
   20 qualifying personal recruits = $200
   30 qualifying personal recruits = $300

   Renewals do not count as additional recruits.

   Each milestone must be uniquely recorded in the database.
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

   Regular membership:
   1 missed month = $20
   2 missed months = $40
   3 missed months = $60

   Founder membership:
   No monthly arrears.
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
   PROGRAM RULE VALIDATION
============================================================================ */

export function validateProgramRules() {

  const regular = PROGRAM_RULES.regular;

  const founder = PROGRAM_RULES.founder;

  const allocation =
    PROGRAM_RULES.monthlyAllocation;

  const pool = PROGRAM_RULES.pool;

  const referral = PROGRAM_RULES.referral;


  /* REGULAR INITIAL CHARGE */

  if (
    regular.initialChargeCents !==
      regular.enrollmentCents +
      regular.firstMonthCents
  ) {

    throw new Error(
      "Regular initial membership pricing is inconsistent."
    );

  }


  /* FIRST MONTH PRICING */

  if (
    regular.firstMonthCents !==
    regular.monthlyCents
  ) {

    throw new Error(
      "The first monthly payment must equal the regular monthly price."
    );

  }


  /* INITIAL MEMBERSHIP ALLOCATION */

  const first =
    PROGRAM_RULES.firstMonthAllocation;

  if (
    safeSum(
      Object.values(first),
      "firstMonthTotal"
    ) !== regular.firstMonthCents ||

    first.poolContributionCents !==
      allocation.poolContributionCents ||

    allocation.directReferralCents !== 0 ||

    allocation.secondLevelReferralCents !== 0
  ) {

    throw new Error(
      "Invalid signup or renewal allocation."
    );

  }


  /* MONTHLY RENEWAL ALLOCATION */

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


  /* FOUNDER STATE LIMITS */

  if (
    founder.maximumPerState !==
    pool.maximumFoundersPerState
  ) {

    throw new Error(
      "Founder state limits are inconsistent."
    );

  }


  /* FOUNDER LIFETIME MEMBERSHIP */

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


  /* MONTHLY BILLING DAY */

  if (
    regular.monthlyBillingDay !== 10
  ) {

    throw new Error(
      "Regular membership billing must occur on the 10th."
    );

  }


  /* FIRST RENEWAL MONTH */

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