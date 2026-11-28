/**
 * Card Leo Rewards — File 11: reward-to-allowance bridge.
 *
 * Server-only; callers must authenticate and authorize every operation.
 *
 * Preserves:
 * - allowance_transactions inserts
 * - member-card links
 * - duplicate recovery
 * - ready_to_fund updates
 * - batch results
 * - card-view totals
 *
 * New credits require a saved clr_reward_awards record owned by signups.id.
 * The allowance is a mirror of that award, not another ledger entitlement.
 *
 * The $2 contribution is not a personal credit.
 * An awarded founder pool share is a personal reward.
 *
 * File 42 must export:
 *
 *   ALLOWANCE_PAYOUT_PROTOCOL_VERSION = 1
 *
 * and route linked allowances through File 9's payout item.
 * Until then readiness is blocked.
 */

import { PROGRAM_RULES } from "./program-rules.js";

import {
  getMemberEntitlements,
} from "./member-entitlements.js";

import {
  getRecruitmentBonusSummary,
} from "./referral-bonuses.js";

export const DIRECT_REFERRAL_REWARD_CENTS =
  PROGRAM_RULES.monthlyAllocation.directReferralCents;

export const TEAM_REFERRAL_REWARD_CENTS =
  PROGRAM_RULES.monthlyAllocation.secondLevelReferralCents;

export const GROWTH_POOL_CONTRIBUTION_CENTS =
  PROGRAM_RULES.pool.contributionCentsPerMonthlyPayment;

export const RECRUITMENT_BONUS_REWARD_CENTS =
  PROGRAM_RULES.referral.bonusCentsPerMilestone;

const DEFAULT_CURRENCY = "USD";

const DEFAULT_ALLOWANCE_STATUS = "pending";

const ALLOWANCE_TRANSACTIONS_TABLE =
  "allowance_transactions";

const MEMBER_CARDS_TABLE = "member_cards";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFINITIONS = Object.freeze({
  direct: {
    transactionType: "direct_referral",
    source: "direct_referral",
    amountCents: DIRECT_REFERRAL_REWARD_CENTS,
    description: "Card Leo direct referral allowance",
  },

  second_level: {
    transactionType: "team_referral",
    source: "team_referral",
    amountCents: TEAM_REFERRAL_REWARD_CENTS,
    description: "Card Leo team referral allowance",
  },

  bonus: {
    transactionType: "recruitment_bonus",
    source: "recruitment_bonus",
    amountCents: RECRUITMENT_BONUS_REWARD_CENTS,
    description: "Card Leo recruitment milestone allowance",
  },

  founder_pool: {
    transactionType: "founder_pool",
    source: "founder_pool",
    amountCents: null,
    description: "Card Leo quarterly founder pool allowance",
  },
});

const ALIASES = Object.freeze({
  direct: "direct",
  direct_referral: "direct",
  "direct-referral": "direct",
  "direct referral": "direct",
  referral: "direct",
  direct_referral_bonus: "direct",

  team: "second_level",
  override: "second_level",
  team_referral: "second_level",
  "team-referral": "second_level",
  "team referral": "second_level",
  indirect: "second_level",
  second_level: "second_level",
  override_referral: "second_level",
  override_referral_bonus: "second_level",

  bonus: "bonus",
  recruitment_bonus: "bonus",

  founder_pool: "founder_pool",
  company_building_release: "founder_pool",
});

const CONTRIBUTIONS = new Set([
  "company_building_accrual",
  "growth_pool_contribution",
  "pool_contribution",
]);

const AWARD_STATUSES = new Set([
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed",
]);

export class AllowanceRewardsError extends Error {
  constructor(status, code, message) {
    super(message);

    this.name = "AllowanceRewardsError";
    this.status = status;
    this.code = code;
  }
}

export function normalizeString(value) {
  return String(value ?? "").trim();
}

export function normalizeEmail(value) {
  return normalizeString(value).toLowerCase();
}

export function normalizeStatus(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeUuid(value) {
  const clean = normalizeString(value);

  return UUID.test(clean)
    ? clean.toLowerCase()
    : "";
}

function problem(status, code, message) {
  return new AllowanceRewardsError(
    status,
    code,
    message
  );
}

function unavailable() {
  return problem(
    503,
    "ALLOWANCE_REWARDS_UNAVAILABLE",
    "Allowance information is temporarily unavailable."
  );
}

function requireId(
  value,
  code = "ALLOWANCE_MEMBER_ID_REQUIRED"
) {
  const clean = normalizeUuid(value);

  if (!clean) {
    throw problem(
      400,
      code,
      "A valid member or reward ID is required."
    );
  }

  return clean;
}

function money(value, signed = false) {
  if (
    value == null ||
    value === "" ||
    typeof value === "boolean"
  ) {
    throw unavailable();
  }

  const number = Number(value);

  if (
    !Number.isSafeInteger(number) ||
    (!signed && number < 0)
  ) {
    throw unavailable();
  }

  return number;
}

export function centsToDollars(value) {
  return money(value ?? 0, true) / 100;
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function missingTable(error) {
  return ["42P01", "PGRST205"].includes(
    error?.code
  );
}

function canonicalMetadata(row) {
  return isObject(row?.metadata)
    ? row.metadata
    : {};
}

/**
 * Display helper only.
 * Write operations always reload server entitlements.
 */
export function isMemberActive(member = {}) {
  return (
    member.entitlements?.membershipActive === true
  );
}

export function sanitizeAllowanceTransaction(row) {
  if (!row) {
    return null;
  }

  const amountCents = money(row.amount_cents);
  const metadata = canonicalMetadata(row);

  return {
    id: row.id || null,

    memberId: row.member_id || null,

    memberCardId: row.member_card_id || null,

    direction: normalizeString(row.direction),

    transactionType:
      normalizeString(row.transaction_type),

    amountCents,

    amount: centsToDollars(amountCents),

    currency:
      normalizeString(row.currency) ||
      DEFAULT_CURRENCY,

    status: normalizeString(row.status),

    source: normalizeString(row.source),

    sourceRewardId:
      row.source_reward_id ||
      metadata.clr_award_id ||
      null,

    sourceMemberId:
      row.source_member_id || null,

    description:
      normalizeString(row.description),

    provider:
      normalizeString(row.provider),

    providerStatus:
      normalizeString(row.provider_status),

    fundedAt: row.funded_at || null,

    createdAt: row.created_at || null,

    updatedAt: row.updated_at || null,

    ledgerAwardId:
      metadata.clr_award_id || null,

    payoutItemId:
      metadata.clr_payout_item_id || null,

    holdReleaseAt:
      metadata.hold_release_at || null,

    ledgerSource:
      metadata.clr_award_id
        ? "clr"
        : "legacy_history",

    requiresPayoutWorkflow: true,
  };
}

export function createAllowanceRewards({
  getClient = async () =>
    (await import("./supabase-admin.js")).supabaseAdmin,

  getEntitlements = getMemberEntitlements,

  getBonusSummary = getRecruitmentBonusSummary,

  getFundingProtocol = async () =>
    (
      await import(
        "../api/cards/fund-allowance.js"
      )
    ).ALLOWANCE_PAYOUT_PROTOCOL_VERSION,

  now = () => Date.now(),

  timeoutMs = 8000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid allowance timeout."
    );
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

  async function execute(query) {
    return bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );
  }

  async function read(
    query,
    optional = false
  ) {
    const result = await execute(query);

    if (result.error) {
      if (
        optional &&
        missingTable(result.error)
      ) {
        return null;
      }

      throw unavailable();
    }

    return result.data;
  }

  function safe(fn) {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        if (
          error instanceof AllowanceRewardsError
        ) {
          throw error;
        }

        throw unavailable();
      }
    };
  }

  function timestamp() {
    const time = now();

    if (!Number.isFinite(time)) {
      throw unavailable();
    }

    return new Date(time).toISOString();
  }

  async function memberContext(memberId) {
    const result = await bounded(
      getEntitlements(memberId)
    );

    if (
      result?.member?.id !== memberId ||
      !result.entitlements
    ) {
      throw unavailable();
    }

    return result;
  }

  const getMemberById = safe(
    async memberId => {
      const id = normalizeUuid(memberId);

      if (!id) {
        return null;
      }

      const context = await memberContext(id);

      return {
        ...context.member,
        entitlements: context.entitlements,
      };
    }
  );

  /**
   * Administrative lookup only.
   * Never authenticate a caller by supplied email.
   */
  const getMemberByEmail = safe(
    async email => {
      const clean = normalizeEmail(email);

      if (!clean) {
        return null;
      }

      if (
        clean.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)
      ) {
        throw problem(
          400,
          "INVALID_MEMBER_EMAIL",
          "A valid member email is required."
        );
      }

      const client = await bounded(
        getClient()
      );

      const rows = await read(
        client
          .from("signups")
          .select("id")
          .ilike(
            "email",
            clean.replace(
              /[\\%_]/g,
              "\\$&"
            )
          )
          .limit(2)
      );

      if (!Array.isArray(rows)) {
        throw unavailable();
      }

      if (rows.length > 1) {
        throw problem(
          409,
          "AMBIGUOUS_MEMBER_EMAIL",
          "More than one member uses this email."
        );
      }

      return rows.length
        ? getMemberById(rows[0].id)
        : null;
    }
  );

  async function getMemberCard(
    client,
    memberId
  ) {
    return read(
      client
        .from(MEMBER_CARDS_TABLE)
        .select("id,member_id")
        .eq("member_id", memberId)
        .maybeSingle(),
      true
    );
  }

  async function loadAward(
    client,
    memberId,
    awardId
  ) {
    const award = await read(
      client
        .from("clr_reward_awards")
        .select("*")
        .eq("id", awardId)
        .eq(
          "recipient_signup_id",
          memberId
        )
        .maybeSingle()
    );

    if (!award) {
      throw problem(
        404,
        "ALLOWANCE_AWARD_NOT_FOUND",
        "A saved ledger award for this member is required. Historical rewards must be reconciled before they can be funded."
      );
    }

    const definition =
      Object.hasOwn(
        DEFINITIONS,
        award.award_kind
      )
        ? DEFINITIONS[award.award_kind]
        : null;

    if (
      !definition ||
      !AWARD_STATUSES.has(award.status) ||
      award.currency !== PROGRAM_RULES.currency ||
      money(award.amount_cents) === 0 ||
      (
        definition.amountCents !== null &&
        Number(award.amount_cents) !==
          definition.amountCents
      ) ||
      (
        award.award_kind === "founder_pool" &&
        (
          !normalizeUuid(
            award.pool_period_id
          ) ||
          !award.pool_state_code
        )
      )
    ) {
      throw unavailable();
    }

    return {
      award,
      definition,
    };
  }

  async function existingByAward(
    client,
    memberId,
    awardId
  ) {
    return read(
      client
        .from(ALLOWANCE_TRANSACTIONS_TABLE)
        .select("*")
        .eq("id", awardId)
        .eq("member_id", memberId)
        .maybeSingle()
    );
  }

  async function existingByReference(
    client,
    memberId,
    reference
  ) {
    return read(
      client
        .from(ALLOWANCE_TRANSACTIONS_TABLE)
        .select("*")
        .eq("member_id", memberId)
        .eq(
          "external_reference",
          reference
        )
        .maybeSingle()
    );
  }

  function assertMirror(
    row,
    memberId,
    award,
    definition
  ) {
    const metadata =
      canonicalMetadata(row);

    if (
      !row ||
      row.member_id !== memberId ||
      metadata.clr_award_id !== award.id ||
      normalizeStatus(row.currency) !==
        PROGRAM_RULES.currency ||
      row.direction !== "credit" ||
      money(row.amount_cents) !==
        Number(award.amount_cents) ||
      row.transaction_type !==
        definition.transactionType
    ) {
      throw problem(
        409,
        "ALLOWANCE_RECONCILIATION_REQUIRED",
        "The existing allowance does not match its ledger award. Reconcile it before funding."
      );
    }
  }

  function existingResult(row) {
    return {
      success: true,

      created: false,

      alreadyExists: true,

      allowance:
        sanitizeAllowanceTransaction(row),

      message:
        "This ledger award already has an allowance transaction.",
    };
  }

  const createAllowanceFromReward = safe(
    async (options = {}) => {
      const memberId = requireId(
        options.memberId
      );

      const awardId = requireId(
        options.sourceRewardId,
        "ALLOWANCE_AWARD_ID_REQUIRED"
      );

      const member =
        await memberContext(memberId);

      const client = await bounded(
        getClient()
      );

      const {
        award,
        definition,
      } = await loadAward(
        client,
        memberId,
        awardId
      );

      const requestedType =
        normalizeStatus(
          options.rewardType
        );

      if (
        requestedType &&
        (
          !Object.hasOwn(
            ALIASES,
            requestedType
          ) ||
          ALIASES[requestedType] !==
            award.award_kind
        )
      ) {
        throw problem(
          409,
          "ALLOWANCE_REWARD_TYPE_MISMATCH",
          "The requested reward type does not match the saved award."
        );
      }

      const reference =
        `clr-award:${award.id}`;

      const existing =
        await existingByAward(
          client,
          memberId,
          award.id
        ) ||
        await existingByReference(
          client,
          memberId,
          reference
        );

      if (existing) {
        assertMirror(
          existing,
          memberId,
          award,
          definition
        );

        return existingResult(existing);
      }

      if (
        !member.entitlements
          .membershipActive
      ) {
        return {
          success: false,

          created: false,

          skipped: true,

          reason:
            "member_not_active",

          memberId,

          message:
            "The reward is retained in the ledger. No allowance was created while membership is inactive.",
        };
      }

      if (
        !["held", "available"].includes(
          award.status
        )
      ) {
        return {
          success: true,

          created: false,

          skipped: true,

          reason: "award_not_open",

          memberId,

          message:
            "This award is already reserved, processing, paid or reversed. It cannot create another allowance.",
        };
      }

      const card = await getMemberCard(
        client,
        memberId
      );

      const createdAt = timestamp();

      const payload = {
        // Stable primary key provides atomic duplicate protection
        // even if an optional external-reference unique index
        // was never installed.
        id: award.id,

        member_id: memberId,

        member_card_id:
          card?.id || null,

        direction: "credit",

        transaction_type:
          definition.transactionType,

        amount_cents:
          Number(award.amount_cents),

        currency:
          DEFAULT_CURRENCY,

        status:
          DEFAULT_ALLOWANCE_STATUS,

        source:
          definition.source,

        // Legacy source_reward_id may reference reward_transactions.
        // Do not put a new-ledger UUID into that different
        // foreign-key namespace.
        source_reward_id: null,

        source_member_id: null,

        description:
          definition.description,

        provider: "cardleo",

        provider_status:
          "not_submitted",

        external_reference:
          reference,

        metadata: {
          ...(
            isObject(options.metadata)
              ? options.metadata
              : {}
          ),

          clr_award_id:
            award.id,

          clr_payout_item_id:
            null,

          clr_protocol_version:
            1,

          allowance_is_ledger_mirror:
            true,

          reward_type:
            definition.transactionType,

          amount_cents:
            Number(
              award.amount_cents
            ),

          hold_release_at:
            award.hold_release_at ||
            null,

          milestone_number:
            award.milestone_number ||
            null,

          pool_period_id:
            award.pool_period_id ||
            null,

          pool_state_code:
            award.pool_state_code ||
            null,

          created_by:
            "lib/allowance-rewards.js",
        },

        created_at:
          createdAt,

        updated_at:
          createdAt,
      };

      // Caller-selected status, amount, source member and
      // external reference cannot override money or provenance.
      // Internal metadata keys win.
      const result = await execute(
        client
          .from(
            ALLOWANCE_TRANSACTIONS_TABLE
          )
          .insert(payload)
          .select("*")
          .single()
      );

      if (result.error) {
        if (
          result.error.code === "23505"
        ) {
          const duplicate =
            await existingByAward(
              client,
              memberId,
              award.id
            ) ||
            await existingByReference(
              client,
              memberId,
              reference
            );

          if (duplicate) {
            assertMirror(
              duplicate,
              memberId,
              award,
              definition
            );

            return existingResult(
              duplicate
            );
          }

          throw problem(
            409,
            "ALLOWANCE_IDENTITY_CONFLICT",
            "An existing record conflicts with this award. Reconciliation is required."
          );
        }

        if (
          [
            "23503",
            "23514",
            "42703",
            "PGRST204",
          ].includes(
            result.error.code
          )
        ) {
          throw problem(
            503,
            "ALLOWANCE_SCHEMA_UPDATE_REQUIRED",
            "The existing allowance schema needs review for ledger-linked rewards. No fallback credit was created."
          );
        }

        throw unavailable();
      }

      if (!result.data) {
        throw unavailable();
      }

      assertMirror(
        result.data,
        memberId,
        award,
        definition
      );

      return {
        success: true,

        created: true,

        alreadyExists: false,

        allowance:
          sanitizeAllowanceTransaction(
            result.data
          ),

        message:
          `${definition.description} created as pending. Funding requires the payout workflow.`,
      };
    }
  );

  const createDirectReferralAllowance = safe(
    async (options = {}) =>
      createAllowanceFromReward({
        ...options,
        rewardType: "direct_referral",
      })
  );

  const createTeamReferralAllowance = safe(
    async (options = {}) =>
      createAllowanceFromReward({
        ...options,
        rewardType: "team_referral",
      })
  );

  const createAllowanceFromRewardTransaction = safe(
    async (
      transaction = {},
      options = {}
    ) => {
      if (!isObject(transaction)) {
        throw problem(
          400,
          "REWARD_TRANSACTION_REQUIRED",
          "A reward transaction reference is required."
        );
      }

      const type = normalizeStatus(
        transaction.transaction_type ||
        transaction.transactionType ||
        transaction.award_kind ||
        transaction.type ||
        transaction.reward_type
      );

      if (CONTRIBUTIONS.has(type)) {
        return {
          success: true,

          created: false,

          skipped: true,

          reason:
            "growth_pool_not_personal_allowance",

          message:
            "The $2 contribution funds the pool. Only an awarded founder distribution becomes personal allowance.",
        };
      }

      const owners = [
        options.memberId,
        transaction.memberId,
        transaction.member_id,
        transaction.signup_id,
        transaction.recipient_signup_id,
      ]
        .filter(
          value => value != null
        )
        .map(
          value => requireId(value)
        );

      if (
        !owners.length ||
        new Set(owners).size !== 1
      ) {
        throw problem(
          400,
          "REWARD_MEMBER_ID_REQUIRED",
          "Supply one consistent signup member ID; a profile ID is not a signup ID."
        );
      }

      // Amount/type in a caller object is never evidence
      // that a reward exists.
      return createAllowanceFromReward({
        memberId:
          owners[0],

        sourceRewardId:
          transaction.id,

        ...(
          type
            ? { rewardType: type }
            : {}
        ),
      });
    }
  );

  const createAllowancesFromRewardTransactions = safe(
    async (
      transactions = [],
      options = {}
    ) => {
      if (
        !Array.isArray(transactions) ||
        transactions.length > 200
      ) {
        throw problem(
          400,
          "INVALID_REWARD_BATCH",
          "Provide no more than 200 reward references."
        );
      }

      const results = [];

      for (
        const transaction
        of transactions
      ) {
        try {
          results.push({
            rewardTransactionId:
              transaction?.id ||
              null,

            ...await createAllowanceFromRewardTransaction(
              transaction,
              options
            ),
          });
        } catch (error) {
          const failure =
            error instanceof AllowanceRewardsError
              ? error
              : unavailable();

          results.push({
            rewardTransactionId:
              transaction?.id ||
              null,

            success: false,

            created: false,

            error:
              failure.message,

            code:
              failure.code,
          });
        }
      }

      const failed =
        results.filter(
          result =>
            result.success === false
        ).length;

      return {
        success:
          failed === 0,

        total:
          results.length,

        created:
          results.filter(
            result =>
              result.created === true
          ).length,

        alreadyExists:
          results.filter(
            result =>
              result.alreadyExists === true
          ).length,

        skipped:
          results.filter(
            result =>
              result.skipped === true
          ).length,

        failed,

        results,
      };
    }
  );

  const markAllowanceReadyToFund = safe(
    async (
      allowanceTransactionId,
      options = {}
    ) => {
      const id = requireId(
        allowanceTransactionId,
        "ALLOWANCE_TRANSACTION_ID_REQUIRED"
      );

      const client = await bounded(
        getClient()
      );

      let query = client
        .from(
          ALLOWANCE_TRANSACTIONS_TABLE
        )
        .select("*")
        .eq("id", id);

      // One-argument calls are preserved for authorized
      // server/admin workflows.
      //
      // Member API routes must pass the authenticated
      // memberId for owner scoping.
      if (
        options.memberId != null
      ) {
        query = query.eq(
          "member_id",
          requireId(
            options.memberId
          )
        );
      }

      const row = await read(
        query.maybeSingle()
      );

      if (!row) {
        throw problem(
          404,
          "ALLOWANCE_NOT_FOUND",
          "Allowance transaction not found."
        );
      }

      const memberId = requireId(
        row.member_id
      );

      const metadata =
        canonicalMetadata(row);

      const awardId = requireId(
        metadata.clr_award_id,
        "ALLOWANCE_LEDGER_LINK_REQUIRED"
      );

      const member =
        await memberContext(
          memberId
        );

      const {
        award,
        definition,
      } = await loadAward(
        client,
        memberId,
        awardId
      );

      assertMirror(
        row,
        memberId,
        award,
        definition
      );

      if (
        row.funded_at ||
        ![
          "pending",
          "approved",
          "ready",
          "queued",
          "ready_to_fund",
        ].includes(row.status)
      ) {
        throw problem(
          409,
          "ALLOWANCE_NOT_APPROVABLE",
          "This allowance has already progressed or requires reconciliation."
        );
      }

      if (
        member.entitlements
          .payoutMembershipEligible !== true
      ) {
        throw problem(
          403,
          "ALLOWANCE_MEMBER_NOT_ELIGIBLE",
          "Membership is not currently eligible for funding."
        );
      }

      const summary = await bounded(
        getBonusSummary({
          memberId,
        })
      );

      const release = Date.parse(
        award.hold_release_at
      );

      const started = Date.parse(
        award.hold_started_at
      );

      const current = now();

      if (
        summary?.memberId !== memberId ||
        summary.qualificationPolicyReady !== true ||
        summary.holdPolicyReady !== true ||
        summary.requiresReview === true ||
        !Number.isSafeInteger(
          summary.qualifyingPersonalRecruits
        ) ||
        summary.qualifyingPersonalRecruits <
          PROGRAM_RULES.payout
            .minimumQualifyingPersonalRecruits ||
        !Number.isFinite(current) ||
        !Number.isFinite(release) ||
        !Number.isFinite(started) ||
        release > current ||
        release - started <
          PROGRAM_RULES.payout.minimumHoldDays *
            86400000
      ) {
        throw problem(
          409,
          "ALLOWANCE_PAYOUT_REQUIREMENTS_NOT_MET",
          "The configured qualification rules, 30-day hold and four-recruit requirement must be satisfied."
        );
      }

      const config = await read(
        client
          .from(
            "clr_program_configuration"
          )
          .select(
            "financial_processing_enabled,payouts_enabled"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        config?.financial_processing_enabled !== true ||
        config?.payouts_enabled !== true
      ) {
        throw problem(
          503,
          "PAYOUTS_DISABLED",
          "Financial processing and payouts must both be enabled."
        );
      }

      let protocol;

      try {
        protocol = await bounded(
          getFundingProtocol()
        );
      } catch {
        protocol = null;
      }

      if (protocol !== 1) {
        throw problem(
          503,
          "ALLOWANCE_FUNDING_ROUTE_UPDATE_REQUIRED",
          "Update File 42's funding endpoint to the ledger payout protocol before approving these allowances. This record remains unchanged."
        );
      }

      const payout = await read(
        client
          .from("clr_payout_items")
          .select("*")
          .eq(
            "award_id",
            awardId
          )
          .eq(
            "recipient_signup_id",
            memberId
          )
          .maybeSingle()
      );

      if (
        !payout ||
        !["queued", "failed"].includes(
          payout.status
        ) ||
        award.status !== "reserved" ||
        money(payout.amount_cents) !==
          Number(award.amount_cents)
      ) {
        throw problem(
          409,
          "ALLOWANCE_PAYOUT_ITEM_REQUIRED",
          "Prepare this award through File 9 before marking its allowance ready."
        );
      }

      const result = await execute(
        client
          .from(
            ALLOWANCE_TRANSACTIONS_TABLE
          )
          .update({
            status:
              "ready_to_fund",

            updated_at:
              timestamp(),

            metadata: {
              ...metadata,

              clr_payout_item_id:
                payout.id,

              clr_protocol_version:
                1,
            },
          })
          .eq("id", id)
          .eq(
            "member_id",
            memberId
          )
          .eq(
            "status",
            row.status
          )
          .select("*")
          .maybeSingle()
      );

      if (result.error) {
        throw unavailable();
      }

      if (!result.data) {
        throw problem(
          409,
          "ALLOWANCE_CHANGED",
          "This allowance changed during approval. Reload it before continuing."
        );
      }

      return {
        success: true,

        updated: true,

        allowance:
          sanitizeAllowanceTransaction(
            result.data
          ),

        message:
          "Allowance is ready for the linked payout workflow. No money has been transferred.",
      };
    }
  );

  const getMemberAllowanceTotals = safe(
    async memberId => {
      const id = requireId(memberId);

      const client = await bounded(
        getClient()
      );

      const data = await read(
        client
          .from(
            "member_allowance_balances"
          )
          .select("*")
          .eq(
            "member_id",
            id
          )
          .maybeSingle(),
        true
      );

      const result = {
        memberId: id,

        balanceAvailable:
          Boolean(data),

        liveCardBalanceVerified:
          false,

        balanceSource:
          "member_allowance_balances",

        requiresPayoutWorkflow:
          true,
      };

      for (const [name, field] of [
        [
          "availableBalance",
          "available_balance_cents",
        ],
        [
          "approvedWaiting",
          "approved_waiting_cents",
        ],
        [
          "processing",
          "processing_cents",
        ],
        [
          "lifetimeLoaded",
          "lifetime_loaded_cents",
        ],
        [
          "lifetimeSpent",
          "lifetime_spent_cents",
        ],
      ]) {
        const value = data
          ? money(
              data[field],
              name ===
                "availableBalance"
            )
          : 0;

        result[`${name}Cents`] =
          value;

        result[name] =
          centsToDollars(value);
      }

      return result;
    }
  );

  return Object.freeze({
    getMemberById,
    getMemberByEmail,
    createAllowanceFromReward,
    createDirectReferralAllowance,
    createTeamReferralAllowance,
    createAllowanceFromRewardTransaction,
    createAllowancesFromRewardTransactions,
    markAllowanceReadyToFund,
    getMemberAllowanceTotals,
  });
}

const allowanceRewards =
  createAllowanceRewards();

export const {
  getMemberById,
  getMemberByEmail,
  createAllowanceFromReward,
  createDirectReferralAllowance,
  createTeamReferralAllowance,
  createAllowanceFromRewardTransaction,
  createAllowancesFromRewardTransactions,
  markAllowanceReadyToFund,
  getMemberAllowanceTotals,
} = allowanceRewards;

export default allowanceRewards;