/**
 * Card Leo Rewards — File 1: shared program rules.
 *
 * All money uses integer USD cents. This module contains no secrets,
 * database access, charges, entitlement grants, or payout execution.
 * Server handlers must verify payment, membership, referral ownership,
 * and eligibility before using these calculations. Database transactions
 * must enforce state caps, unique awards, and duplicate-payment protection.
 */

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const MEMBERSHIP_TYPES = Object.freeze({
  REGULAR: "regular",
  FOUNDER: "founder",
});

export const PAYMENT_TYPES = Object.freeze({
  ENROLLMENT: "enrollment",
  MONTHLY: "monthly",
  FOUNDER: "founder",
});

export const US_STATE_CODES = Object.freeze([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA",
  "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
]);

export const PROGRAM_RULES = deepFreeze({
  version: "2026-11-22.1",
  currency: "usd",

  regular: {
    enrollmentCents: 2500,
    monthlyCents: 2000,
    monthlyBillingDay: 10,
    enrollmentReferralCommissionCents: 0,
    enrollmentPoolContributionCents: 0,
  },

  founder: {
    purchaseCents: 100000,
    additionalEnrollmentCents: 0,
    monthlyCents: 0,
    lifetimeMembership: true,
    recruitingAllowed: true,
    referralRewardsAllowed: true,
    recruitmentBonusesAllowed: true,
    maximumPerState: 100,
    statePermanent: true,
    voluntaryRefundsAllowed: false,
    purchaseReferralCommissionCents: 0,
    purchasePoolContributionCents: 0,
  },

  monthlyAllocation: {
    directReferralCents: 700,
    secondLevelReferralCents: 100,
    poolContributionCents: 200,
    cardLeoCents: 1000,
  },

  referral: {
    maximumCommissionLevels: 2,
    commissionPaymentType: PAYMENT_TYPES.MONTHLY,
    personalRecruitmentRequired: true,
    renewalCountsAsNewRecruit: false,
    bonusCentsPerMilestone: 10000,
    personalRecruitsPerMilestone: 10,
    bonusRepeats: true,
  },

  pool: {
    numberOfPools: 1,
    contributionCentsPerMonthlyPayment: 200,
    payoutIntervalMonths: 3,
    payoutsPerYear: 4,
    distributionMethod: "equal_per_eligible_founder_within_state",
    maximumFoundersPerState: 100,
  },

  payout: {
    minimumHoldDays: 30,
    minimumQualifyingPersonalRecruits: 4,
    appliesToReferralCommissions: true,
    appliesToRecruitmentBonuses: true,
    appliesToFounderDistributions: true,
  },

  delinquency: {
    suspendRegularBenefitsOnFailedPayment: true,
    preserveReferralRelationships: true,
    removeTeamForMissedPayments: false,
    collectMissedMonthsBeforeReactivation: true,
    arrearsCentsPerMissedMonth: 2000,
    founderMonthlyArrearsCents: 0,
  },

  // These require explicit decisions before the related money is released.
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

function requireNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer.`);
  }
  return value;
}

function safeProduct(left, right, label) {
  return requireNonNegativeInteger(left * right, label);
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") {
    throw new TypeError(`${label} must be a boolean.`);
  }
}

export function normalizeStateCode(value) {
  if (typeof value !== "string") {
    throw new TypeError("State must be a two-letter US state code.");
  }

  const code = value.trim().toUpperCase();

  if (!US_STATE_CODES.includes(code)) {
    throw new RangeError("State must be one of the 50 US states.");
  }

  return code;
}

export function getMembershipCharges(membershipType) {
  if (membershipType === MEMBERSHIP_TYPES.FOUNDER) {
    return {
      initialChargeCents: PROGRAM_RULES.founder.purchaseCents,
      monthlyChargeCents: 0,
      recurringSubscriptionRequired: false,
    };
  }

  if (membershipType === MEMBERSHIP_TYPES.REGULAR) {
    return {
      initialChargeCents: PROGRAM_RULES.regular.enrollmentCents,
      monthlyChargeCents: PROGRAM_RULES.regular.monthlyCents,
      recurringSubscriptionRequired: true,
    };
  }

  throw new RangeError("Unsupported membership type.");
}

export function getReferralCommissionCents(paymentType, level) {
  if (!Object.values(PAYMENT_TYPES).includes(paymentType)) {
    throw new RangeError("Unsupported payment type.");
  }

  if (level !== 1 && level !== 2) {
    throw new RangeError("Only direct and second-level commissions exist.");
  }

  if (paymentType !== PAYMENT_TYPES.MONTHLY) return 0;

  return level === 1
    ? PROGRAM_RULES.monthlyAllocation.directReferralCents
    : PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents;
}

/**
 * Calculation only, for an already verified membership invoice.
 * Eligibility flags must come from server-resolved referral relationships.
 * Missing/ineligible sponsor amounts stay explicitly unallocated; this
 * function does not award them to Card Leo or increase the pool.
 */
export function calculateMonthlyAllocation({
  amountPaidCents,
  currency,
  paymentStatus,
  directSponsorEligible = false,
  secondLevelSponsorEligible = false,
} = {}) {
  requireNonNegativeInteger(amountPaidCents, "amountPaidCents");
  requireBoolean(directSponsorEligible, "directSponsorEligible");
  requireBoolean(secondLevelSponsorEligible, "secondLevelSponsorEligible");

  if (
    amountPaidCents !== PROGRAM_RULES.regular.monthlyCents ||
    currency !== PROGRAM_RULES.currency ||
    paymentStatus !== "paid"
  ) {
    throw new RangeError(
      "Allocation requires a verified paid $20 USD membership invoice."
    );
  }

  const split = PROGRAM_RULES.monthlyAllocation;

  const directReferralCents = directSponsorEligible
    ? split.directReferralCents
    : 0;

  const secondLevelReferralCents = secondLevelSponsorEligible
    ? split.secondLevelReferralCents
    : 0;

  const unallocatedReferralCents =
    (split.directReferralCents - directReferralCents) +
    (split.secondLevelReferralCents - secondLevelReferralCents);

  const allocation = {
    directReferralCents,
    secondLevelReferralCents,
    poolContributionCents: split.poolContributionCents,
    cardLeoCents: split.cardLeoCents,
    unallocatedReferralCents,
  };

  const allocationTotal = Object.values(allocation).reduce(
    (total, cents) => total + cents,
    0
  );

  if (allocationTotal !== amountPaidCents) {
    throw new Error("Monthly allocation does not reconcile to the payment.");
  }

  return allocation;
}

/**
 * Supply distinct qualifying personal recruits, never renewal/event counts.
 * Qualification is determined server-side after its remaining policy is set.
 * Persist each awarded milestone uniquely in the database before funding it.
 * A reduction below previous awards needs review, not an automatic clawback.
 */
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
    qualifyingPersonalRecruits / rule.personalRecruitsPerMilestone
  );

  const newMilestones = Math.max(
    0,
    earnedMilestones - alreadyAwardedMilestones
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
      (qualifyingPersonalRecruits % rule.personalRecruitsPerMilestone),

    requiresAwardReview: alreadyAwardedMilestones > earnedMilestones,
  };
}

export function calculateMembershipArrearsCents(
  membershipType,
  missedMonths
) {
  requireNonNegativeInteger(missedMonths, "missedMonths");

  const charges = getMembershipCharges(membershipType);

  return safeProduct(
    missedMonths,
    charges.monthlyChargeCents,
    "arrearsCents"
  );
}

export default PROGRAM_RULES;