/**
 * Card Leo Rewards — File 8: server-only recruitment bonus tracking.
 *
 * Pass member IDs only from authenticated context or verified server jobs.
 * File 3 owns qualification refresh, unique milestones and held awards.
 * This module never funds a card or changes payout/qualification policies.
 */

import { PROGRAM_RULES } from "./program-rules.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUSES = [
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
];

const PAGE_SIZE = 500;
const MAX_ROWS = 100000;

export class ReferralBonusError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "ReferralBonusError";
    this.status = status;
    this.code = code;
  }
}

function failure(status, code, message) {
  return new ReferralBonusError(status, code, message);
}

function unavailable() {
  return failure(
    503,
    "REFERRAL_BONUSES_UNAVAILABLE",
    "Recruitment bonus information is temporarily unavailable."
  );
}

function identify(value) {
  if (
    typeof value !== "string" ||
    !UUID.test(value.trim())
  ) {
    throw failure(
      400,
      "INVALID_MEMBER_ID",
      "A valid member ID is required."
    );
  }

  return value.trim().toLowerCase();
}

function policyReady(config) {
  const policy = config?.recruit_qualification_policy;

  return (
    Boolean(config?.rules_version) &&
    policy?.basis === "first_paid_monthly" &&
    typeof policy.include_founders === "boolean"
  );
}

export function createReferralBonuses({
  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  getEntitlements = getMemberEntitlements,

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError("Invalid bonus service timeout.");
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

  async function read(query) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      throw unavailable();
    }

    return result.data;
  }

  async function rows(buildQuery) {
    const result = [];

    for (
      let offset = 0;
      offset <= MAX_ROWS;
      offset += PAGE_SIZE
    ) {
      const page = await read(
        buildQuery().range(
          offset,
          offset + PAGE_SIZE - 1
        )
      );

      if (!Array.isArray(page)) {
        throw unavailable();
      }

      result.push(...page);

      if (result.length > MAX_ROWS) {
        throw unavailable();
      }

      if (page.length < PAGE_SIZE) {
        return result;
      }
    }

    throw unavailable();
  }

  async function configuration(client) {
    const config = await read(
      client
        .from("clr_program_configuration")
        .select(
          "rules_version,financial_processing_enabled,recruit_qualification_policy,hold_start_policy"
        )
        .eq("id", 1)
        .maybeSingle()
    );

    if (!config) {
      throw unavailable();
    }

    return config;
  }

  async function context(id) {
    const result = await bounded(
      getEntitlements(id)
    );

    if (
      result?.member?.id !== id ||
      !result.entitlements
    ) {
      throw unavailable();
    }

    return result;
  }

  async function qualifiedCount(client, id, config) {
    if (!policyReady(config)) {
      return null;
    }

    const qualifications = await rows(() =>
      client
        .from("clr_recruit_qualifications")
        .select(
          "recruited_signup_id,basis_payment_id"
        )
        .eq("referrer_signup_id", id)
        .eq("status", "qualified")
        .eq("policy_version", config.rules_version)
        .order("recruited_signup_id", {
          ascending: true,
        })
    );

    const seen = new Set();

    let count = 0;

    for (
      let offset = 0;
      offset < qualifications.length;
      offset += 100
    ) {
      const batch = qualifications.slice(
        offset,
        offset + 100
      );

      for (const qualification of batch) {
        if (
          !UUID.test(
            qualification.recruited_signup_id
          ) ||
          !UUID.test(
            qualification.basis_payment_id
          ) ||
          seen.has(
            qualification.recruited_signup_id
          )
        ) {
          throw unavailable();
        }

        seen.add(
          qualification.recruited_signup_id
        );
      }

      const payments = await read(
        client
          .from("clr_payments")
          .select(
            "id,signup_id,payment_kind,status,refunded_cents"
          )
          .in(
            "id",
            batch.map(
              qualification =>
                qualification.basis_payment_id
            )
          )
      );

      if (!Array.isArray(payments)) {
        throw unavailable();
      }

      const byId = new Map(
        payments.map(payment => [
          payment.id,
          payment,
        ])
      );

      const founderIds = payments
        .filter(
          payment =>
            payment.payment_kind === "founder"
        )
        .map(payment => payment.signup_id);

      let activeFounders = new Set();

      if (
        config.recruit_qualification_policy
          .include_founders &&
        founderIds.length
      ) {
        const founders = await read(
          client
            .from("clr_founder_memberships")
            .select("signup_id")
            .in("signup_id", founderIds)
            .eq("status", "active")
        );

        if (!Array.isArray(founders)) {
          throw unavailable();
        }

        activeFounders = new Set(
          founders.map(
            founder => founder.signup_id
          )
        );
      }

      for (const qualification of batch) {
        const payment = byId.get(
          qualification.basis_payment_id
        );

        if (
          !payment ||
          payment.signup_id !==
            qualification.recruited_signup_id
        ) {
          throw unavailable();
        }

        if (
          payment.status !== "paid" ||
          Number(payment.refunded_cents) !== 0
        ) {
          continue;
        }

        if (
          ["monthly", "arrears"].includes(
            payment.payment_kind
          ) ||
          (
            payment.payment_kind === "founder" &&
            config.recruit_qualification_policy
              .include_founders &&
            activeFounders.has(
              payment.signup_id
            )
          )
        ) {
          count += 1;
        }
      }
    }

    return count;
  }

  async function summary(
    client,
    id,
    memberContext,
    config
  ) {
    const count = await qualifiedCount(
      client,
      id,
      config
    );

    const awards = await rows(() =>
      client
        .from("clr_reward_awards")
        .select(
          "id,milestone_number,amount_cents,currency,status,earned_at,hold_release_at"
        )
        .eq("recipient_signup_id", id)
        .eq("award_kind", "bonus")
        .order("milestone_number", {
          ascending: true,
        })
    );

    const totals = Object.fromEntries(
      STATUSES.map(status => [status, 0])
    );

    const milestones = new Set();

    const earnedMilestones =
      count === null
        ? null
        : Math.floor(
            count /
              PROGRAM_RULES.referral
                .personalRecruitsPerMilestone
          );

    let requiresReview = false;

    for (const award of awards) {
      if (
        !STATUSES.includes(award.status) ||
        award.currency !==
          PROGRAM_RULES.currency ||
        Number(award.amount_cents) !==
          PROGRAM_RULES.referral
            .bonusCentsPerMilestone ||
        !Number.isSafeInteger(
          award.milestone_number
        ) ||
        award.milestone_number < 1 ||
        milestones.has(
          award.milestone_number
        )
      ) {
        throw unavailable();
      }

      milestones.add(
        award.milestone_number
      );

      totals[award.status] += Number(
        award.amount_cents
      );

      if (
        award.status !== "reversed" &&
        earnedMilestones !== null &&
        award.milestone_number >
          earnedMilestones
      ) {
        requiresReview = true;
      }
    }

    let missingMilestones = null;

    if (earnedMilestones !== null) {
      missingMilestones = 0;

      for (
        let milestone = 1;
        milestone <= earnedMilestones;
        milestone += 1
      ) {
        if (!milestones.has(milestone)) {
          missingMilestones += 1;
        }
      }
    }

    // Display snapshot only: SQL recomputes qualification
    // inside its write lock.
    //
    // Neither "available" nor an elapsed hold grants
    // permission to send money.
    return {
      memberId: id,

      membershipType:
        memberContext.entitlements
          .membershipType,

      canEarnRecruitmentBonuses:
        memberContext.entitlements
          .canEarnRecruitmentBonuses === true,

      qualificationPolicyReady:
        policyReady(config),

      qualificationPolicyVersion:
        config.rules_version,

      financialProcessingEnabled:
        config.financial_processing_enabled ===
        true,

      holdPolicyReady:
        config.hold_start_policy?.basis ===
        "earned_at",

      qualifyingPersonalRecruits: count,

      personalRecruitsPerMilestone:
        PROGRAM_RULES.referral
          .personalRecruitsPerMilestone,

      bonusCentsPerMilestone:
        PROGRAM_RULES.referral
          .bonusCentsPerMilestone,

      earnedMilestones,

      recordedMilestones: awards.length,

      missingMilestones,

      recruitsUntilNextMilestone:
        count === null
          ? null
          : PROGRAM_RULES.referral
              .personalRecruitsPerMilestone -
            (
              count %
              PROGRAM_RULES.referral
                .personalRecruitsPerMilestone
            ),

      totalsCentsByStatus: totals,

      requiresReview,

      payoutRequirements: {
        minimumHoldDays:
          PROGRAM_RULES.payout
            .minimumHoldDays,

        minimumQualifyingPersonalRecruits:
          PROGRAM_RULES.payout
            .minimumQualifyingPersonalRecruits,

        requiresSeparatePayoutVerification:
          true,
      },

      awards: awards.map(award => ({
        id: award.id,

        milestoneNumber:
          award.milestone_number,

        amountCents: Number(
          award.amount_cents
        ),

        currency: award.currency,

        status: award.status,

        earnedAt: award.earned_at,

        holdReleaseAt:
          award.hold_release_at,
      })),
    };
  }

  function safe(operation) {
    return async (...args) => {
      try {
        return await operation(...args);
      } catch (error) {
        if (
          error instanceof ReferralBonusError
        ) {
          throw error;
        }

        throw unavailable();
      }
    };
  }

  const getRecruitmentBonusSummary = safe(
    async ({ memberId }) => {
      const id = identify(memberId);

      const memberContext =
        await context(id);

      const client = await bounded(
        getClient()
      );

      return summary(
        client,
        id,
        memberContext,
        await configuration(client)
      );
    }
  );

  const reconcileRecruitmentBonuses = safe(
    async ({ memberId }) => {
      const id = identify(memberId);

      const memberContext =
        await context(id);

      if (
        memberContext.entitlements
          .canEarnRecruitmentBonuses !== true
      ) {
        throw failure(
          403,
          "BONUS_MEMBERSHIP_NOT_ELIGIBLE",
          "This membership cannot currently earn recruitment bonuses."
        );
      }

      const client = await bounded(
        getClient()
      );

      const config =
        await configuration(client);

      if (!policyReady(config)) {
        throw failure(
          503,
          "RECRUIT_QUALIFICATION_POLICY_REQUIRED",
          "Recruit qualification rules must be configured before bonuses can be reconciled."
        );
      }

      if (
        config.financial_processing_enabled !==
        true
      ) {
        throw failure(
          503,
          "PAYMENT_PROCESSING_DISABLED",
          "Financial processing is not enabled yet."
        );
      }

      const result = await bounded(
        client
          .rpc(
            "clr_award_recruitment_bonuses",
            {
              p_sponsor: id,
              p_refresh: true,
            }
          )
          .abortSignal(
            AbortSignal.timeout(timeoutMs)
          )
      );

      if (result.error) {
        if (
          result.error.message ===
          "CLR_PROCESSING_DISABLED"
        ) {
          throw failure(
            503,
            "PAYMENT_PROCESSING_DISABLED",
            "Financial processing is not enabled yet."
          );
        }

        throw unavailable();
      }

      if (
        !Number.isSafeInteger(result.data) ||
        result.data < 0
      ) {
        throw unavailable();
      }

      // If this read fails after a committed RPC,
      // retrying is safe: SQL's unique sponsor/milestone
      // constraint prevents duplicate or reissued bonuses.
      return {
        createdMilestones: result.data,

        createdBonusCents:
          result.data *
          PROGRAM_RULES.referral
            .bonusCentsPerMilestone,

        summary: await summary(
          client,
          id,
          memberContext,
          await configuration(client)
        ),
      };
    }
  );

  return Object.freeze({
    getRecruitmentBonusSummary,
    reconcileRecruitmentBonuses,
  });
}

const defaultService =
  createReferralBonuses();

export const getRecruitmentBonusSummary =
  defaultService.getRecruitmentBonusSummary;

export const reconcileRecruitmentBonuses =
  defaultService.reconcileRecruitmentBonuses;

export default defaultService;