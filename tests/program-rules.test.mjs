/**
 * File 67 — tests/program-rules.test.mjs
 * Run: node --test tests/program-rules.test.mjs
 * Tests File 1's constants and pure calculations only.
 * No database, provider, environment variables or real financial operations.
 * State-cap races, qualification, holds and settlement need integration tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import rules, {
  PROGRAM_RULES,
  MEMBERSHIP_TYPES,
  PAYMENT_TYPES,
  US_STATE_CODES,
  normalizeStateCode,
  getMembershipCharges,
  getReferralCommissionCents,
  calculateMonthlyAllocation,
  calculateRecruitmentBonusProgress,
  calculateMembershipArrearsCents,
} from '../lib/program-rules.js';

const VALID_MONTHLY = Object.freeze({
  amountPaidCents: 2000,
  currency: 'usd',
  paymentStatus: 'paid',
});

const INVALID_COUNTS = [
  -1, 0.5, NaN, Infinity, -Infinity,
  Number.MAX_SAFE_INTEGER + 1,
  '2', '', null, undefined, true, false, {}, [], 2n,
];

const EXPECTED_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA',
  'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD',
  'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC',
  'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
];

function assertDeeplyFrozen(value) {
  if (!value || typeof value !== 'object') return;

  assert.equal(Object.isFrozen(value), true);

  for (const child of Object.values(value)) {
    assertDeeplyFrozen(child);
  }
}

test('default and named exports expose the same versioned USD rules', () => {
  assert.equal(rules, PROGRAM_RULES);
  assert.equal(rules.version, '2026-11-22.1');
  assert.equal(rules.currency, 'usd');

  assert.deepEqual(MEMBERSHIP_TYPES, {
    REGULAR: 'regular',
    FOUNDER: 'founder',
  });

  assert.deepEqual(PAYMENT_TYPES, {
    ENROLLMENT: 'enrollment',
    MONTHLY: 'monthly',
    FOUNDER: 'founder',
  });
});

test('all shared rule objects, enum objects and the state list are deeply frozen', () => {
  for (const value of [
    rules,
    MEMBERSHIP_TYPES,
    PAYMENT_TYPES,
    US_STATE_CODES,
  ]) {
    assertDeeplyFrozen(value);
  }

  assert.throws(() => {
    rules.pool.payoutIntervalMonths = 1;
  }, TypeError);

  assert.throws(() => {
    rules.unresolved.crossStatePoolAllocation = 'approved';
  }, TypeError);

  assert.throws(() => {
    US_STATE_CODES.push('DC');
  }, TypeError);
});

test('regular membership declares $25 once, $20 monthly and billing day 10', () => {
  assert.equal(rules.regular.enrollmentCents, 2500);
  assert.equal(rules.regular.monthlyCents, 2000);
  assert.equal(rules.regular.monthlyBillingDay, 10);
  assert.equal(rules.regular.enrollmentReferralCommissionCents, 0);
  assert.equal(rules.regular.enrollmentPoolContributionCents, 0);

  assert.deepEqual(getMembershipCharges('regular'), {
    initialChargeCents: 2500,
    monthlyChargeCents: 2000,
    recurringSubscriptionRequired: true,
  });
});

test('founder $1,000 lifetime purchase replaces regular enrollment and monthly fees', () => {
  assert.equal(rules.founder.purchaseCents, 100000);
  assert.equal(rules.founder.additionalEnrollmentCents, 0);
  assert.equal(rules.founder.monthlyCents, 0);
  assert.equal(rules.founder.lifetimeMembership, true);
  assert.equal(rules.founder.purchaseReferralCommissionCents, 0);
  assert.equal(rules.founder.purchasePoolContributionCents, 0);

  assert.deepEqual(getMembershipCharges('founder'), {
    initialChargeCents: 100000,
    monthlyChargeCents: 0,
    recurringSubscriptionRequired: false,
  });
});

test('founder rules retain recruiting, rewards, permanent state and no voluntary refunds', () => {
  assert.equal(rules.founder.recruitingAllowed, true);
  assert.equal(rules.founder.referralRewardsAllowed, true);
  assert.equal(rules.founder.recruitmentBonusesAllowed, true);
  assert.equal(rules.founder.statePermanent, true);
  assert.equal(rules.founder.voluntaryRefundsAllowed, false);
  assert.equal(rules.founder.maximumPerState, 100);
  assert.equal(rules.pool.maximumFoundersPerState, 100);
});

test('state catalog is exactly the 50 states, with 100 declared founder places each', () => {
  assert.deepEqual(US_STATE_CODES, EXPECTED_STATES);
  assert.equal(new Set(US_STATE_CODES).size, 50);
  assert.equal(
    US_STATE_CODES.length * rules.founder.maximumPerState,
    5000
  );

  for (const state of EXPECTED_STATES) {
    assert.equal(normalizeStateCode(state), state);
    assert.equal(
      normalizeStateCode(` ${state.toLowerCase()} `),
      state
    );
  }
});

test('state normalization rejects territories, names, unknown states and nonstrings', () => {
  for (const value of [
    'DC', 'PR', 'GU', 'VI', 'AS', 'MP',
    'ZZ', '', 'Florida', 'F L', 'FL/GA',
  ]) {
    assert.throws(
      () => normalizeStateCode(value),
      RangeError
    );
  }

  for (const value of [
    null, undefined, 12, true, {}, [], new String('FL'),
  ]) {
    assert.throws(
      () => normalizeStateCode(value),
      TypeError
    );
  }
});

test('unsupported membership types never fall back to regular billing', () => {
  for (const value of [
    '', 'admin', 'Founder', 'REGULAR',
    'lifetime', null, undefined, {}, [],
  ]) {
    assert.throws(
      () => getMembershipCharges(value),
      RangeError
    );
  }
});

test('only monthly payments declare $7 direct and $1 second-level commissions', () => {
  assert.equal(
    getReferralCommissionCents('monthly', 1),
    700
  );

  assert.equal(
    getReferralCommissionCents('monthly', 2),
    100
  );

  for (const kind of ['enrollment', 'founder']) {
    assert.equal(getReferralCommissionCents(kind, 1), 0);
    assert.equal(getReferralCommissionCents(kind, 2), 0);
  }

  assert.equal(rules.referral.maximumCommissionLevels, 2);
  assert.equal(rules.referral.commissionPaymentType, 'monthly');
  assert.equal(rules.referral.personalRecruitmentRequired, true);
  assert.equal(rules.referral.renewalCountsAsNewRecruit, false);
});

test('commission lookup rejects unknown payment kinds and every unsupported level', () => {
  for (const kind of [
    '', 'MONTHLY', 'arrears', 'unknown',
    null, undefined, {},
  ]) {
    assert.throws(
      () => getReferralCommissionCents(kind, 1),
      RangeError
    );
  }

  for (const kind of ['monthly', 'enrollment', 'founder']) {
    for (const level of [
      -1, 0, 3, 4, 1.5, '1',
      null, undefined, NaN, true,
    ]) {
      assert.throws(
        () => getReferralCommissionCents(kind, level),
        RangeError
      );
    }
  }
});

test('all sponsor combinations preserve the $20 allocation and explicitly unassigned funds', () => {
  const cases = [
    [true, true, 700, 100, 0],
    [true, false, 700, 0, 100],
    [false, true, 0, 100, 700],
    [false, false, 0, 0, 800],
  ];

  for (const [
    direct,
    second,
    directCents,
    secondCents,
    unallocated,
  ] of cases) {
    const allocation = calculateMonthlyAllocation({
      ...VALID_MONTHLY,
      directSponsorEligible: direct,
      secondLevelSponsorEligible: second,
    });

    assert.deepEqual(allocation, {
      directReferralCents: directCents,
      secondLevelReferralCents: secondCents,
      poolContributionCents: 200,
      cardLeoCents: 1000,
      unallocatedReferralCents: unallocated,
    });

    assert.equal(
      Object.values(allocation).reduce(
        (sum, value) => sum + value,
        0
      ),
      2000
    );

    assert.ok(
      Object.values(allocation).every(Number.isSafeInteger)
    );
  }
});

test('missing sponsor flags default to unassigned $8, not additional company or pool revenue', () => {
  assert.deepEqual(
    calculateMonthlyAllocation(VALID_MONTHLY),
    {
      directReferralCents: 0,
      secondLevelReferralCents: 0,
      poolContributionCents: 200,
      cardLeoCents: 1000,
      unallocatedReferralCents: 800,
    }
  );
});

test('allocation rejects unpaid, pending, failed, refunded and noncanonical statuses', () => {
  for (const paymentStatus of [
    'unpaid', 'pending', 'failed', 'refunded',
    'paid ', 'PAID', '', null, undefined,
  ]) {
    assert.throws(
      () => calculateMonthlyAllocation({
        ...VALID_MONTHLY,
        paymentStatus,
      }),
      RangeError
    );
  }
});

test('allocation rejects enrollment, founder, arrears totals and wrong monthly amounts', () => {
  for (const amountPaidCents of [
    0, 20, 1999, 2001, 2500, 4000, 100000,
  ]) {
    assert.throws(
      () => calculateMonthlyAllocation({
        ...VALID_MONTHLY,
        amountPaidCents,
      }),
      RangeError
    );
  }

  // A $40 recovery must be verified and allocated as two distinct $20 periods.
  assert.equal(
    calculateMonthlyAllocation(VALID_MONTHLY)
      .poolContributionCents * 2,
    400
  );
});

test('allocation rejects noninteger, unsafe and coerced monetary inputs', () => {
  for (const amountPaidCents of INVALID_COUNTS) {
    assert.throws(
      () => calculateMonthlyAllocation({
        ...VALID_MONTHLY,
        amountPaidCents,
      }),
      TypeError
    );
  }

  assert.throws(
    () => calculateMonthlyAllocation(),
    TypeError
  );

  assert.throws(
    () => calculateMonthlyAllocation(null),
    TypeError
  );
});

test('allocation requires exact USD currency and boolean sponsor eligibility', () => {
  for (const currency of [
    'USD', 'cad', 'eur', 'usd ', '', null, undefined,
  ]) {
    assert.throws(
      () => calculateMonthlyAllocation({
        ...VALID_MONTHLY,
        currency,
      }),
      RangeError
    );
  }

  for (const field of [
    'directSponsorEligible',
    'secondLevelSponsorEligible',
  ]) {
    for (const value of [
      'true', 'false', 1, 0, null, {}, [],
    ]) {
      assert.throws(
        () => calculateMonthlyAllocation({
          ...VALID_MONTHLY,
          [field]: value,
        }),
        TypeError
      );
    }
  }
});

test('one pool receives $2 per monthly period and declares quarterly equal founder shares', () => {
  assert.equal(rules.monthlyAllocation.directReferralCents, 700);
  assert.equal(rules.monthlyAllocation.secondLevelReferralCents, 100);
  assert.equal(rules.monthlyAllocation.poolContributionCents, 200);
  assert.equal(rules.monthlyAllocation.cardLeoCents, 1000);
  assert.equal(rules.pool.numberOfPools, 1);
  assert.equal(rules.pool.contributionCentsPerMonthlyPayment, 200);
  assert.equal(rules.pool.payoutIntervalMonths, 3);
  assert.equal(rules.pool.payoutsPerYear, 4);

  assert.equal(
    rules.pool.distributionMethod,
    'equal_per_eligible_founder_within_state'
  );
});

test('payout rules declare a 30-day hold and four qualifying personal recruits for every award kind', () => {
  assert.equal(rules.payout.minimumHoldDays, 30);
  assert.equal(rules.payout.minimumQualifyingPersonalRecruits, 4);
  assert.equal(rules.payout.appliesToReferralCommissions, true);
  assert.equal(rules.payout.appliesToRecruitmentBonuses, true);
  assert.equal(rules.payout.appliesToFounderDistributions, true);
});

test('bonus progress matches independent boundary examples through 100 recruits', () => {
  assert.equal(rules.referral.bonusCentsPerMilestone, 10000);
  assert.equal(rules.referral.personalRecruitsPerMilestone, 10);
  assert.equal(rules.referral.bonusRepeats, true);

  const examples = [
    [0, 0, 0, 10],
    [1, 0, 0, 9],
    [9, 0, 0, 1],
    [10, 1, 10000, 10],
    [11, 1, 10000, 9],
    [19, 1, 10000, 1],
    [20, 2, 20000, 10],
    [29, 2, 20000, 1],
    [30, 3, 30000, 10],
    [99, 9, 90000, 1],
    [100, 10, 100000, 10],
  ];

  for (const [
    recruits,
    milestones,
    total,
    untilNext,
  ] of examples) {
    const actual = calculateRecruitmentBonusProgress({
      qualifyingPersonalRecruits: recruits,
    });

    assert.equal(actual.earnedMilestones, milestones);
    assert.equal(actual.totalEarnedBonusCents, total);
    assert.equal(actual.newBonusCents, total);
    assert.equal(actual.newMilestones, milestones);
    assert.equal(actual.recruitsUntilNextMilestone, untilNext);
    assert.equal(actual.requiresAwardReview, false);
  }
});

test('already awarded milestones are excluded without creating duplicate bonus liability', () => {
  const result = calculateRecruitmentBonusProgress({
    qualifyingPersonalRecruits: 30,
    alreadyAwardedMilestones: 2,
  });

  assert.equal(result.totalEarnedBonusCents, 30000);
  assert.equal(result.newBonusCents, 10000);
  assert.equal(result.newMilestones, 1);

  const replay = calculateRecruitmentBonusProgress({
    qualifyingPersonalRecruits: 30,
    alreadyAwardedMilestones: 3,
  });

  assert.equal(replay.newBonusCents, 0);
  assert.equal(replay.newMilestones, 0);
  assert.equal(replay.requiresAwardReview, false);
});

test('reduced recruit qualification requests review without negative awards or automatic clawback', () => {
  for (const qualifyingPersonalRecruits of [0, 9, 10]) {
    const result = calculateRecruitmentBonusProgress({
      qualifyingPersonalRecruits,
      alreadyAwardedMilestones: 2,
    });

    assert.equal(result.requiresAwardReview, true);
    assert.equal(result.newBonusCents, 0);
    assert.equal(result.newMilestones, 0);
  }
});

test('bonus inputs require safe nonnegative integer counts without coercion', () => {
  for (const value of INVALID_COUNTS) {
    assert.throws(
      () => calculateRecruitmentBonusProgress({
        qualifyingPersonalRecruits: value,
      }),
      TypeError
    );

    // Undefined intentionally uses the documented zero default.
    if (value !== undefined) {
      assert.throws(
        () => calculateRecruitmentBonusProgress({
          qualifyingPersonalRecruits: 10,
          alreadyAwardedMilestones: value,
        }),
        TypeError
      );
    }
  }

  assert.equal(
    calculateRecruitmentBonusProgress({
      qualifyingPersonalRecruits: 10,
      alreadyAwardedMilestones: undefined,
    }).newBonusCents,
    10000
  );

  assert.throws(
    () => calculateRecruitmentBonusProgress(),
    TypeError
  );

  assert.throws(
    () => calculateRecruitmentBonusProgress(null),
    TypeError
  );
});

test('bonus calculations reject overflow while retaining the largest safe whole-dollar milestone total', () => {
  const milestones = Math.floor(
    Number.MAX_SAFE_INTEGER / 10000
  );

  const result = calculateRecruitmentBonusProgress({
    qualifyingPersonalRecruits: milestones * 10,
  });

  assert.equal(
    result.totalEarnedBonusCents,
    milestones * 10000
  );

  assert.ok(
    Number.isSafeInteger(result.totalEarnedBonusCents)
  );

  assert.throws(
    () => calculateRecruitmentBonusProgress({
      qualifyingPersonalRecruits: (milestones + 1) * 10,
    }),
    TypeError
  );

  assert.throws(
    () => calculateRecruitmentBonusProgress({
      qualifyingPersonalRecruits: Number.MAX_SAFE_INTEGER,
    }),
    TypeError
  );
});

test('delinquency policy suspends regular benefits, retains teams and collects missed months', () => {
  assert.equal(
    rules.delinquency.suspendRegularBenefitsOnFailedPayment,
    true
  );

  assert.equal(
    rules.delinquency.preserveReferralRelationships,
    true
  );

  assert.equal(
    rules.delinquency.removeTeamForMissedPayments,
    false
  );

  assert.equal(
    rules.delinquency.collectMissedMonthsBeforeReactivation,
    true
  );

  assert.equal(
    rules.delinquency.arrearsCentsPerMissedMonth,
    2000
  );

  assert.equal(
    rules.delinquency.founderMonthlyArrearsCents,
    0
  );
});

test('regular arrears are $20 per missed month with no second enrollment fee', () => {
  for (const [months, expected] of [
    [0, 0],
    [1, 2000],
    [2, 4000],
    [3, 6000],
    [12, 24000],
  ]) {
    assert.equal(
      calculateMembershipArrearsCents('regular', months),
      expected
    );
  }
});

test('founders have zero monthly arrears even after many months', () => {
  for (const months of [
    0, 1, 2, 12, 1200, Number.MAX_SAFE_INTEGER,
  ]) {
    assert.equal(
      calculateMembershipArrearsCents('founder', months),
      0
    );
  }
});

test('arrears reject invalid month counts and unsupported membership types', () => {
  for (const membershipType of ['regular', 'founder']) {
    for (const months of INVALID_COUNTS) {
      assert.throws(
        () => calculateMembershipArrearsCents(
          membershipType,
          months
        ),
        TypeError
      );
    }
  }

  for (const membershipType of [
    'admin', 'Founder', '', null, undefined,
  ]) {
    assert.throws(
      () => calculateMembershipArrearsCents(
        membershipType,
        2
      ),
      RangeError
    );
  }
});

test('regular arrears reject overflow instead of returning imprecise cents', () => {
  const months = Math.floor(
    Number.MAX_SAFE_INTEGER / 2000
  );

  assert.equal(
    calculateMembershipArrearsCents('regular', months),
    months * 2000
  );

  assert.throws(
    () => calculateMembershipArrearsCents(
      'regular',
      months + 1
    ),
    TypeError
  );

  assert.throws(
    () => calculateMembershipArrearsCents(
      'regular',
      Number.MAX_SAFE_INTEGER
    ),
    TypeError
  );
});

test('calculation outputs are detached and do not mutate caller input or shared rules', () => {
  const input = Object.freeze({
    ...VALID_MONTHLY,
    directSponsorEligible: true,
    secondLevelSponsorEligible: true,
  });

  const allocation = calculateMonthlyAllocation(input);
  allocation.poolContributionCents = 999;

  assert.equal(
    calculateMonthlyAllocation(input).poolContributionCents,
    200
  );

  const charges = getMembershipCharges('founder');
  charges.monthlyChargeCents = 2000;

  assert.equal(
    getMembershipCharges('founder').monthlyChargeCents,
    0
  );

  const bonusInput = Object.freeze({
    qualifyingPersonalRecruits: 20,
    alreadyAwardedMilestones: 1,
  });

  const bonus = calculateRecruitmentBonusProgress(bonusInput);
  bonus.newBonusCents = 0;

  assert.equal(
    calculateRecruitmentBonusProgress(bonusInput).newBonusCents,
    10000
  );

  assert.equal(
    rules.pool.contributionCentsPerMonthlyPayment,
    200
  );
});

test('unresolved policy fields remain explicit unknowns instead of being approved by arithmetic', () => {
  assert.deepEqual(rules.unresolved, {
    crossStatePoolAllocation: null,
    firstPoolPeriodStart: null,
    poolPayoutDateAndTimezone: null,
    recruitQualificationForBonusAndPayoutGate: null,
    treatmentOfLifetimeFounderRecruitsInQualification: null,
    missingOrIneligibleSponsorAllocation: null,
    commissionPayoutDates: null,
    commissionHoldStartEvent: null,
  });
});