/**
 * File 59 — lib/financial-sandbox.js
 *
 * Isolated, in-memory financial model using File 1's shared calculations.
 *
 * No database, environment secrets, provider SDK, network, or email access.
 * A model result is NOT evidence of real payment or database integration.
 *
 * Optional policies are explicit test assumptions, never live approvals:
 *
 * qualification:
 *   "first_monthly_payment"
 *   "monthly_or_paid_founder"
 *   null
 *
 * holdStart:
 *   "award_created_at"
 *   null
 *
 * poolSplit:
 *   "equal_all_eligible_founders"
 *   null
 *
 * poolAnchor:
 *   First day of a UTC month.
 *   Example: "2026-01-01T00:00:00.000Z"
 *
 * Model identifiers must start with sim_.
 * Monthly periods use YYYY-MM.
 *
 * Production member IDs and payment-provider identifiers are not accepted.
 */

import {
  PROGRAM_RULES,
  US_STATE_CODES,
  normalizeStateCode,
  getMembershipCharges,
  calculateMonthlyAllocation,
  calculateRecruitmentBonusProgress,
  calculateMembershipArrearsCents
} from "./program-rules.js";

export const FINANCIAL_SANDBOX_VERSION = 1;

export const FINANCIAL_SANDBOX_SCOPE =
  "isolated_financial_model";

const DAY = 86400000;
const MAX_MEMBERS = 6000;
const MAX_PAYMENTS = 12000;

const ID = /^sim_[A-Za-z0-9_-]{1,80}$/;
const PERIOD = /^(20\d{2})-(0[1-9]|1[0-2])$/;

const LIMITATIONS = Object.freeze([
  "No Stripe charge, webhook signature, subscription, test clock or refund is executed.",

  "No Supabase procedure, database constraint, RLS policy or concurrent database transaction is tested.",

  "No Access entitlement sync, card provisioning, provider balance or real settlement is verified.",

  "Pool and qualification policies supplied here are test assumptions, not approved live policy.",

  "No automatic refund, dispute, reversal, reservation expiry or production readiness approval is modeled.",

  "Missed-payment events are explicit fixture commands; the model uses the 10th at UTC midnight, not a provider billing clock.",

  "Pool recipient selection assumes active paid founders with four qualifying personal recruits; resulting awards still have their own modeled payout hold."
]);

const clone = value => structuredClone(value);

const freeze = value => {
  if (
    value &&
    typeof value === "object" &&
    !Object.isFrozen(value)
  ) {
    for (const child of Object.values(value)) {
      freeze(child);
    }

    Object.freeze(value);
  }

  return value;
};

export class FinancialSandboxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "FinancialSandboxError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new FinancialSandboxError(code, message);
}

function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(key => !allowed.includes(key))
  ) {
    fail(
      "INVALID_SANDBOX_INPUT",
      "Use only documented sandbox input fields."
    );
  }
}

function modelId(value) {
  if (
    typeof value !== "string" ||
    !ID.test(value)
  ) {
    fail(
      "INVALID_MODEL_ID",
      "Use a sim_ identifier, not a real member or provider identifier."
    );
  }

  return value;
}

function cents(value) {
  if (
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    fail(
      "INVALID_AMOUNT",
      "Money must use non-negative integer USD cents."
    );
  }

  return value;
}

function add(left, right) {
  return cents(left + right);
}

function iso(value) {
  if (
    typeof value !== "string" ||
    !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  ) {
    fail(
      "INVALID_MODEL_TIME",
      "Use a valid UTC ISO timestamp with milliseconds."
    );
  }

  return value;
}

function period(value) {
  if (
    typeof value !== "string" ||
    !PERIOD.test(value)
  ) {
    fail(
      "INVALID_PERIOD",
      "Use a monthly period in YYYY-MM format."
    );
  }

  return value;
}

function monthlyDeadline(value) {
  const [year, month] =
    period(value).split("-").map(Number);

  return Date.UTC(
    year,
    month - 1,
    PROGRAM_RULES.regular.monthlyBillingDay
  );
}

function shiftedMonth(value, offset) {
  const date = new Date(value);

  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + offset,
      1
    )
  ).toISOString();
}

function modelPolicy(input = {}) {
  fields(input, [
    "qualification",
    "holdStart",
    "poolSplit",
    "poolAnchor"
  ]);

  const policy = {
    qualification: input.qualification ?? null,
    holdStart: input.holdStart ?? null,
    poolSplit: input.poolSplit ?? null,
    poolAnchor: input.poolAnchor ?? null
  };

  if (
    ![
      null,
      "first_monthly_payment",
      "monthly_or_paid_founder"
    ].includes(policy.qualification) ||
    ![
      null,
      "award_created_at"
    ].includes(policy.holdStart) ||
    ![
      null,
      "equal_all_eligible_founders"
    ].includes(policy.poolSplit)
  ) {
    fail(
      "INVALID_MODEL_POLICY",
      "Unsupported sandbox policy assumption."
    );
  }

  if (
    policy.poolAnchor !== null &&
    !/^20\d{2}-\d{2}-01T00:00:00\.000Z$/.test(
      iso(policy.poolAnchor)
    )
  ) {
    fail(
      "INVALID_POOL_ANCHOR",
      "The model pool anchor must be a UTC month boundary."
    );
  }

  return policy;
}

export function createFinancialSandbox(options = {}) {
  fields(options, ["startAt", "policy"]);

  const policy = modelPolicy(options.policy);

  let state = {
    clock: iso(
      options.startAt ?? "2026-01-01T00:00:00.000Z"
    ),

    members: new Map(),
    payments: new Map(),
    periods: new Set(),
    awards: new Map(),

    contributions: [],
    distributions: new Map(),
    payoutRequests: new Map(),

    cashCents: 0,
    enrollmentCollectedCents: 0,
    founderCollectedCents: 0,
    monthlyCollectedCents: 0,
    companyAllocatedCents: 0,
    unallocatedReferralCents: 0,
    poolContributedCents: 0,
    poolAwardedCents: 0,
    simulatedPaidCents: 0
  };

  function atomic(operation) {
    const before = clone(state);

    try {
      return freeze(clone(operation()));
    } catch (error) {
      state = before;
      throw error;
    }
  }

  function memberFor(id) {
    const member = state.members.get(modelId(id));

    if (!member) {
      fail(
        "MODEL_MEMBER_NOT_FOUND",
        "Create the simulated member first."
      );
    }

    return member;
  }

  function active(member) {
    if (member.kind === "founder") {
      return member.founderPaid;
    }

    return (
      member.enrollmentPaid &&
      member.paidPeriods.size > 0 &&
      member.missedPeriods.size === 0
    );
  }

  function qualifies(member) {
    return (
      policy.qualification !== null &&
      (
        member.paidPeriods.size > 0 ||
        (
          policy.qualification === "monthly_or_paid_founder" &&
          member.founderPaid
        )
      )
    );
  }

  function recruits(memberId) {
    return [...state.members.values()].filter(
      member =>
        member.referrerId === memberId &&
        qualifies(member)
    ).length;
  }

  function award(
    id,
    memberId,
    kind,
    amountCents,
    sourceId
  ) {
    if (state.awards.has(id)) {
      return;
    }

    state.awards.set(id, {
      id,
      memberId,
      kind,
      amountCents: cents(amountCents),
      sourceId,
      createdAt: state.clock,
      status: "held",
      paidAt: null
    });
  }

  function bonusAwards() {
    if (policy.qualification === null) {
      return;
    }

    for (const member of state.members.values()) {
      if (!active(member)) {
        continue;
      }

      const progress =
        calculateRecruitmentBonusProgress({
          qualifyingPersonalRecruits: recruits(member.id),
          alreadyAwardedMilestones: 0
        });

      for (
        let milestone = 1;
        milestone <= progress.earnedMilestones;
        milestone += 1
      ) {
        award(
          `bonus:${member.id}:${milestone}`,
          member.id,
          "bonus",
          PROGRAM_RULES.referral.bonusCentsPerMilestone,
          `milestone:${milestone}`
        );
      }
    }
  }

  function memberView(member) {
    return {
      id: member.id,
      membershipType: member.kind,
      state: member.state,
      referrerId: member.referrerId,
      founderSeat: member.founderSeat,
      lifetimeFounder: member.founderPaid,
      benefitsActive: active(member),
      recruitingAllowed: active(member),

      paidPeriods: [...member.paidPeriods].sort(),
      missedPeriods: [...member.missedPeriods].sort(),

      arrearsCents: calculateMembershipArrearsCents(
        member.kind,
        member.missedPeriods.size
      ),

      qualifyingPersonalRecruits:
        policy.qualification === null
          ? null
          : recruits(member.id),

      charges: getMembershipCharges(member.kind)
    };
  }

  function registerMember(input) {
    fields(input, [
      "memberId",
      "membershipType",
      "state",
      "referrerId"
    ]);

    const id = modelId(input.memberId);
    const kind = input.membershipType;

    let stateCode;

    try {
      stateCode = normalizeStateCode(input.state);
    } catch {
      fail(
        "INVALID_STATE",
        "Use one of the 50 US state codes."
      );
    }

    if (!["regular", "founder"].includes(kind)) {
      fail(
        "INVALID_MEMBERSHIP_TYPE",
        "Use regular or founder."
      );
    }

    const referrerId =
      input.referrerId == null
        ? null
        : modelId(input.referrerId);

    const existing = state.members.get(id);

    if (existing) {
      if (
        existing.kind !== kind ||
        existing.state !== stateCode ||
        existing.referrerId !== referrerId
      ) {
        fail(
          "IMMUTABLE_MEMBER_CONFLICT",
          "Membership type, assigned state and sponsor cannot be changed by replay."
        );
      }

      return freeze({
        duplicate: true,
        member: memberView(existing)
      });
    }

    return atomic(() => {
      if (state.members.size >= MAX_MEMBERS) {
        fail(
          "MODEL_LIMIT",
          "Sandbox member limit reached."
        );
      }

      if (referrerId) {
        if (referrerId === id) {
          fail(
            "REFERRAL_CYCLE",
            "A member cannot recruit themself."
          );
        }

        memberFor(referrerId);
      }

      const occupied =
        [...state.members.values()].filter(
          member =>
            member.kind === "founder" &&
            member.state === stateCode
        );

      if (
        kind === "founder" &&
        occupied.length >= PROGRAM_RULES.founder.maximumPerState
      ) {
        fail(
          "FOUNDER_STATE_FULL",
          "All 100 founder model seats in this state are occupied."
        );
      }

      const member = {
        id,
        kind,
        state: stateCode,
        referrerId,

        founderSeat:
          kind === "founder"
            ? occupied.length + 1
            : null,

        founderPaid: false,
        founderPaidAt: null,
        enrollmentPaid: false,
        paidPeriods: new Set(),
        missedPeriods: new Set()
      };

      state.members.set(id, member);

      return {
        duplicate: false,
        member: memberView(member)
      };
    });
  }

  function recordPayment(input) {
    fields(input, [
      "paymentId",
      "memberId",
      "kind",
      "amountCents",
      "currency",
      "periods"
    ]);

    const paymentId = modelId(input.paymentId);
    const memberId = modelId(input.memberId);
    const kind = input.kind;
    const amountCents = cents(input.amountCents);

    if (
      input.currency !== PROGRAM_RULES.currency ||
      ![
        "enrollment",
        "monthly",
        "arrears",
        "founder"
      ].includes(kind)
    ) {
      fail(
        "INVALID_MODEL_PAYMENT",
        "Use a supported USD payment kind."
      );
    }

    const suppliedPeriods = input.periods ?? [];

    if (
      !Array.isArray(suppliedPeriods) ||
      suppliedPeriods.length > 120
    ) {
      fail(
        "INVALID_PERIODS",
        "Supply at most 120 distinct monthly periods."
      );
    }

    const periods =
      suppliedPeriods.map(period).sort();

    if (new Set(periods).size !== periods.length) {
      fail(
        "DUPLICATE_PERIOD",
        "A period cannot occur twice in one payment."
      );
    }

    const signature = JSON.stringify({
      memberId,
      kind,
      amountCents,
      currency: input.currency,
      periods
    });

    const existing = state.payments.get(paymentId);

    if (existing) {
      if (existing.signature !== signature) {
        fail(
          "PAYMENT_REPLAY_CONFLICT",
          "A model payment identifier cannot be reused with different data."
        );
      }

      return freeze({
        ...clone(existing.result),
        duplicate: true
      });
    }

    return atomic(() => {
      if (state.payments.size >= MAX_PAYMENTS) {
        fail(
          "MODEL_LIMIT",
          "Sandbox payment limit reached."
        );
      }

      const member = memberFor(memberId);

      if (
        periods.some(value =>
          Date.UTC(
            Number(value.slice(0, 4)),
            Number(value.slice(5)) - 1,
            1
          ) > Date.parse(state.clock)
        )
      ) {
        fail(
          "FUTURE_PERIOD",
          "The model cannot prepay a future monthly period."
        );
      }

      if (kind === "founder") {
        if (
          member.kind !== "founder" ||
          member.founderPaid ||
          amountCents !== PROGRAM_RULES.founder.purchaseCents ||
          periods.length
        ) {
          fail(
            "INVALID_FOUNDER_PAYMENT",
            "A founder pays $1,000 once, without regular membership charges."
          );
        }

        member.founderPaid = true;
        member.founderPaidAt = state.clock;

        state.founderCollectedCents = add(
          state.founderCollectedCents,
          amountCents
        );
      } else if (kind === "enrollment") {
        if (
          member.kind !== "regular" ||
          member.enrollmentPaid ||
          amountCents !== PROGRAM_RULES.regular.enrollmentCents ||
          periods.length
        ) {
          fail(
            "INVALID_ENROLLMENT_PAYMENT",
            "Regular enrollment is $25 once and has no referral or pool allocation."
          );
        }

        member.enrollmentPaid = true;

        state.enrollmentCollectedCents = add(
          state.enrollmentCollectedCents,
          amountCents
        );
      } else {
        if (
          member.kind !== "regular" ||
          !member.enrollmentPaid ||
          !periods.length ||
          (kind === "monthly" && periods.length !== 1) ||
          amountCents !==
            periods.length * PROGRAM_RULES.regular.monthlyCents
        ) {
          fail(
            "INVALID_MONTHLY_PAYMENT",
            "Monthly payments cover $20 per period after regular enrollment."
          );
        }

        if (
          kind === "arrears" &&
          (
            periods.length !== member.missedPeriods.size ||
            periods.some(
              value => !member.missedPeriods.has(value)
            )
          )
        ) {
          fail(
            "ARREARS_MISMATCH",
            "Reactivation must cover every recorded missed period."
          );
        }

        for (const value of periods) {
          const periodKey = `${memberId}:${value}`;

          if (state.periods.has(periodKey)) {
            fail(
              "PERIOD_ALREADY_PAID",
              "Another model payment already covers this member period."
            );
          }

          const direct = member.referrerId
            ? memberFor(member.referrerId)
            : null;

          const second = direct?.referrerId
            ? memberFor(direct.referrerId)
            : null;

          const split = calculateMonthlyAllocation({
            amountPaidCents:
              PROGRAM_RULES.regular.monthlyCents,

            currency:
              PROGRAM_RULES.currency,

            paymentStatus:
              "paid",

            directSponsorEligible:
              Boolean(direct && active(direct)),

            secondLevelSponsorEligible:
              Boolean(second && active(second))
          });

          state.periods.add(periodKey);
          member.paidPeriods.add(value);
          member.missedPeriods.delete(value);

          if (split.directReferralCents) {
            award(
              `direct:${paymentId}:${value}`,
              direct.id,
              "direct",
              split.directReferralCents,
              paymentId
            );
          }

          if (split.secondLevelReferralCents) {
            award(
              `second:${paymentId}:${value}`,
              second.id,
              "second_level",
              split.secondLevelReferralCents,
              paymentId
            );
          }

          state.companyAllocatedCents = add(
            state.companyAllocatedCents,
            split.cardLeoCents
          );

          state.unallocatedReferralCents = add(
            state.unallocatedReferralCents,
            split.unallocatedReferralCents
          );

          state.poolContributedCents = add(
            state.poolContributedCents,
            split.poolContributionCents
          );

          state.contributions.push({
            paymentId,
            memberId,
            period: value,
            amountCents: split.poolContributionCents,
            paidAt: state.clock
          });
        }

        state.monthlyCollectedCents = add(
          state.monthlyCollectedCents,
          amountCents
        );
      }

      state.cashCents = add(
        state.cashCents,
        amountCents
      );

      bonusAwards();

      const result = {
        duplicate: false,
        paymentId,
        memberId,
        kind,
        amountCents,
        periods,
        paidAt: state.clock,
        simulated: true
      };

      state.payments.set(paymentId, {
        signature,
        result
      });

      return result;
    });
  }

  function recordFailedMonthly(input) {
    fields(input, ["memberId", "period"]);

    return atomic(() => {
      const member = memberFor(input.memberId);
      const value = period(input.period);

      if (member.kind !== "regular") {
        fail(
          "FOUNDER_MONTHLY_EXEMPT",
          "Founders have no monthly membership payment or arrears."
        );
      }

      if (state.periods.has(`${member.id}:${value}`)) {
        fail(
          "PAID_PERIOD_CONFLICT",
          "A paid period cannot also be marked missed."
        );
      }

      if (
        monthlyDeadline(value) > Date.parse(state.clock)
      ) {
        fail(
          "PERIOD_NOT_ENDED",
          "Record a missed month only after its modeled 10th-day UTC deadline."
        );
      }

      member.missedPeriods.add(value);

      return memberView(member);
    });
  }

  function advanceTo(input) {
    fields(input, ["at"]);

    const at = iso(input.at);

    if (Date.parse(at) < Date.parse(state.clock)) {
      fail(
        "CLOCK_BACKWARDS",
        "The model clock cannot move backwards."
      );
    }

    state.clock = at;

    return freeze({ now: at });
  }

  function payoutEligibility(input) {
    fields(input, ["awardId"]);

    const entry = state.awards.get(input.awardId);

    if (!entry) {
      fail(
        "MODEL_AWARD_NOT_FOUND",
        "Model award not found."
      );
    }

    const member = memberFor(entry.memberId);
    const blockers = [];

    if (entry.status === "paid") {
      blockers.push("ALREADY_PAID");
    }

    if (!active(member)) {
      blockers.push("MEMBERSHIP_INACTIVE");
    }

    if (!policy.qualification) {
      blockers.push("QUALIFICATION_POLICY_UNRESOLVED");
    } else if (
      recruits(member.id) <
      PROGRAM_RULES.payout.minimumQualifyingPersonalRecruits
    ) {
      blockers.push("FOUR_QUALIFYING_RECRUITS_REQUIRED");
    }

    if (!policy.holdStart) {
      blockers.push("HOLD_START_POLICY_UNRESOLVED");
    }

    const releaseAt = policy.holdStart
      ? new Date(
          Date.parse(entry.createdAt) +
          PROGRAM_RULES.payout.minimumHoldDays * DAY
        ).toISOString()
      : null;

    if (
      releaseAt &&
      Date.parse(state.clock) < Date.parse(releaseAt)
    ) {
      blockers.push("THIRTY_DAY_HOLD");
    }

    if (state.cashCents < entry.amountCents) {
      blockers.push("MODEL_CASH_INSUFFICIENT");
    }

    return freeze({
      awardId: entry.id,
      eligible: blockers.length === 0,
      blockers,
      releaseAt,
      simulated: true
    });
  }

  function simulatePayout(input) {
    fields(input, ["requestId", "awardId"]);

    const requestId = modelId(input.requestId);
    const previous = state.payoutRequests.get(requestId);

    if (previous) {
      if (previous.awardId !== input.awardId) {
        fail(
          "PAYOUT_REPLAY_CONFLICT",
          "A request ID belongs to one model award."
        );
      }

      return freeze({
        ...clone(previous),
        duplicate: true
      });
    }

    return atomic(() => {
      const eligibility = payoutEligibility({
        awardId: input.awardId
      });

      if (!eligibility.eligible) {
        fail(
          "MODEL_PAYOUT_BLOCKED",
          eligibility.blockers.join(", ")
        );
      }

      const entry = state.awards.get(input.awardId);

      state.cashCents -= entry.amountCents;

      state.simulatedPaidCents = add(
        state.simulatedPaidCents,
        entry.amountCents
      );

      entry.status = "paid";
      entry.paidAt = state.clock;

      const result = {
        requestId,
        awardId: entry.id,
        amountCents: entry.amountCents,
        simulated: true,
        providerVerified: false,
        duplicate: false
      };

      state.payoutRequests.set(requestId, result);

      return result;
    });
  }

  function simulatePoolDistribution(input) {
    fields(input, [
      "distributionId",
      "periodStart",
      "periodEnd"
    ]);

    const id = modelId(input.distributionId);
    const start = iso(input.periodStart);
    const end = iso(input.periodEnd);

    const signature = JSON.stringify({
      start,
      end
    });

    const previous = state.distributions.get(id);

    if (previous) {
      if (previous.signature !== signature) {
        fail(
          "POOL_REPLAY_CONFLICT",
          "A distribution identifier belongs to one period."
        );
      }

      return freeze({
        ...clone(previous.result),
        duplicate: true
      });
    }

    return atomic(() => {
      if (
        !policy.poolSplit ||
        !policy.poolAnchor ||
        !policy.qualification ||
        !policy.holdStart
      ) {
        fail(
          "POOL_POLICY_UNRESOLVED",
          "Supply explicit model-only pool, qualification and hold assumptions."
        );
      }

      const first = new Date(start);
      const anchor = new Date(policy.poolAnchor);

      const months =
        (
          first.getUTCFullYear() -
          anchor.getUTCFullYear()
        ) * 12 +
        first.getUTCMonth() -
        anchor.getUTCMonth();

      if (
        months < 0 ||
        months % PROGRAM_RULES.pool.payoutIntervalMonths ||
        start !== shiftedMonth(policy.poolAnchor, months) ||
        end !== shiftedMonth(
          start,
          PROGRAM_RULES.pool.payoutIntervalMonths
        ) ||
        Date.parse(state.clock) < Date.parse(end)
      ) {
        fail(
          "INVALID_POOL_PERIOD",
          "Use a completed, anchored three-month model period."
        );
      }

      if (
        [...state.distributions.values()].some(
          item => item.start === start
        )
      ) {
        fail(
          "POOL_PERIOD_ALREADY_ALLOCATED",
          "This model pool period has already been distributed."
        );
      }

      const contributions =
        state.contributions.filter(
          item =>
            item.paidAt >= start &&
            item.paidAt < end
        );

      const budget = contributions.reduce(
        (total, item) => add(total, item.amountCents),
        0
      );

      const eligible =
        [...state.members.values()]
          .filter(
            member =>
              member.kind === "founder" &&
              active(member) &&
              recruits(member.id) >=
                PROGRAM_RULES.payout.minimumQualifyingPersonalRecruits
          )
          .sort(
            (left, right) => left.id.localeCompare(right.id)
          );

      if (!eligible.length) {
        fail(
          "NO_ELIGIBLE_MODEL_FOUNDERS",
          "No simulated founders satisfy the modeled distribution gates."
        );
      }

      const shareCents =
        Math.floor(budget / eligible.length);

      const allocatedCents =
        shareCents * eligible.length;

      if (!shareCents) {
        fail(
          "MODEL_POOL_TOO_SMALL",
          "The model pool cannot allocate a whole cent to each recipient."
        );
      }

      for (const member of eligible) {
        award(
          `pool:${id}:${member.id}`,
          member.id,
          "founder_pool",
          shareCents,
          id
        );
      }

      state.poolAwardedCents = add(
        state.poolAwardedCents,
        allocatedCents
      );

      const result = {
        distributionId: id,
        periodStart: start,
        periodEnd: end,
        contributedCents: budget,
        recipients: eligible.length,
        shareCents,
        allocatedCents,
        remainderCents: budget - allocatedCents,
        simulated: true,
        policyAssumption: policy.poolSplit,
        duplicate: false
      };

      state.distributions.set(id, {
        signature,
        start,
        result
      });

      return result;
    });
  }

  function getSnapshot() {
    const awards =
      [...state.awards.values()].map(entry => ({
        ...entry,
        eligibility: payoutEligibility({
          awardId: entry.id
        })
      }));

    return freeze({
      version: FINANCIAL_SANDBOX_VERSION,
      scope: FINANCIAL_SANDBOX_SCOPE,
      rulesVersion: PROGRAM_RULES.version,

      productionVerified: false,
      providerVerified: false,
      databaseVerified: false,

      now: state.clock,
      policyAssumptions: clone(policy),

      unresolvedLivePolicyKeys:
        Object.keys(PROGRAM_RULES.unresolved).filter(
          key => PROGRAM_RULES.unresolved[key] === null
        ),

      limitations: [...LIMITATIONS],

      members:
        [...state.members.values()].map(memberView),

      awards,

      founderCapacity:
        US_STATE_CODES.map(code => {
          const occupied =
            [...state.members.values()].filter(
              member =>
                member.kind === "founder" &&
                member.state === code
            );

          return {
            state: code,
            maximum: 100,
            occupied: occupied.length,
            paid: occupied.filter(
              member => member.founderPaid
            ).length,
            available: 100 - occupied.length
          };
        }),

      totals: {
        paymentCount: state.payments.size,

        enrollmentCollectedCents:
          state.enrollmentCollectedCents,

        founderCollectedCents:
          state.founderCollectedCents,

        monthlyCollectedCents:
          state.monthlyCollectedCents,

        companyAllocatedCents:
          state.companyAllocatedCents,

        unallocatedReferralCents:
          state.unallocatedReferralCents,

        poolContributedCents:
          state.poolContributedCents,

        poolAwardedCents:
          state.poolAwardedCents,

        poolUncommittedCents:
          state.poolContributedCents -
          state.poolAwardedCents,

        bonusLiabilityCents:
          awards
            .filter(item => item.kind === "bonus")
            .reduce(
              (total, item) => add(total, item.amountCents),
              0
            ),

        simulatedPaidCents:
          state.simulatedPaidCents,

        modelCashCents:
          state.cashCents
      }
    });
  }

  return Object.freeze({
    registerMember,
    recordPayment,
    recordFailedMonthly,
    advanceTo,
    payoutEligibility,
    simulatePayout,
    simulatePoolDistribution,
    getSnapshot,

    getMember: memberId =>
      freeze(clone(memberView(memberFor(memberId))))
  });
}

/**
 * Executes a bounded command fixture.
 *
 * Supported operations:
 * - register_member
 * - record_payment
 * - fail_monthly
 * - advance_to
 * - check_payout
 * - simulate_payout
 * - distribute_pool
 *
 * Each command:
 * {
 *   operation: "register_member",
 *   input: { ... },
 *   expectError: "OPTIONAL_EXPECTED_ERROR_CODE"
 * }
 *
 * Callers must authenticate separately before exposing this through an API.
 */
export function runFinancialSandbox(input = {}) {
  fields(input, [
    "startAt",
    "policy",
    "commands"
  ]);

  const commands = input.commands ?? [];

  if (
    !Array.isArray(commands) ||
    commands.length > 500
  ) {
    fail(
      "MODEL_COMMAND_LIMIT",
      "Supply at most 500 sandbox commands."
    );
  }

  const model = createFinancialSandbox({
    startAt: input.startAt,
    policy: input.policy
  });

  const operations = {
    register_member:
      model.registerMember,

    record_payment:
      model.recordPayment,

    fail_monthly:
      model.recordFailedMonthly,

    advance_to:
      model.advanceTo,

    check_payout:
      model.payoutEligibility,

    simulate_payout:
      model.simulatePayout,

    distribute_pool:
      model.simulatePoolDistribution
  };

  const results = [];

  for (
    let index = 0;
    index < commands.length;
    index += 1
  ) {
    const command = commands[index];

    fields(command, [
      "operation",
      "input",
      "expectError"
    ]);

    if (
      !Object.hasOwn(operations, command.operation)
    ) {
      fail(
        "UNKNOWN_MODEL_OPERATION",
        "Unsupported sandbox operation."
      );
    }

    if (
      command.expectError !== undefined &&
      (
        typeof command.expectError !== "string" ||
        !/^[A-Z_]{1,80}$/.test(command.expectError)
      )
    ) {
      fail(
        "INVALID_EXPECTATION",
        "Use a documented sandbox error code."
      );
    }

    try {
      const result =
        operations[command.operation](command.input);

      results.push({
        index,
        operation: command.operation,
        status: command.expectError ? "FAIL" : "PASS",
        expectedError: command.expectError ?? null,
        result
      });
    } catch (error) {
      if (!(error instanceof FinancialSandboxError)) {
        throw error;
      }

      results.push({
        index,
        operation: command.operation,

        status:
          command.expectError === error.code
            ? "PASS"
            : "FAIL",

        expectedError:
          command.expectError ?? null,

        errorCode:
          error.code
      });
    }
  }

  return freeze({
    scope: FINANCIAL_SANDBOX_SCOPE,

    status:
      results.length === 0
        ? "NOT_RUN"
        : results.every(item => item.status === "PASS")
          ? "PASS"
          : "FAIL",

    productionVerified: false,
    providerVerified: false,
    databaseVerified: false,

    results,
    snapshot: model.getSnapshot()
  });
}

export default createFinancialSandbox;