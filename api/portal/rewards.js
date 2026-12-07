/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 137 — api/portal/rewards.js
 * ============================================================================
 *
 * MEMBER REWARDS API
 *
 * GET /api/portal/rewards
 *
 * Supports:
 * - Regular members
 * - Lifetime founders
 * - Testing Center accounts
 * - $7 direct referral rewards
 * - $1 second-level referral rewards
 * - $100 recruitment bonuses
 * - Founder pool distributions
 * - Reward transaction history
 * - Membership payment history
 * - Held and available rewards
 * - Payout history
 * - Member card information
 * - Historical opening balances
 * - Simulated financial scenarios
 *
 * ============================================================================
 */

import {
  createMemberEntitlements
} from "../../lib/member-entitlements.js";

import {
  getRewardDashboard as loadRewardDashboard
} from "../../lib/rewards.js";

import {
  getTestingMemberView
} from "../auth/me.js";

import {
  requireTestingEnvironment
} from "../../lib/testing-config.js";

import {
  PROGRAM_RULES
} from "../../lib/program-rules.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore
} from "../../lib/responses.js";

import {
  clearAuthCookies
} from "../../lib/cookies.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError
} from "../../lib/logger.js";

/* ==========================================================================
   CONFIGURATION
============================================================================ */

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

const PORTAL = "/portal/index.html";
const CARD = "/portal/card.html";
const TIMEZONE = "America/New_York";

const INACTIVE = new Set([
  "inactive",
  "disabled",
  "suspended",
  "paused",
  "denied",
  "closed",
  "cancelled",
  "canceled",
  "unpaid",
  "past_due",
  "blocked",
  "banned",
  "deleted",
  "fraud"
]);

const ACTIVE = new Set([
  "active",
  "approved",
  "invited",
  "paid",
  "current",
  "complete",
  "completed",
  "succeeded",
  "auto_approved",
  "activated"
]);

const STATES = [
  "held",
  "available",
  "reserved",
  "processing",
  "paid",
  "reversed"
];

const ACCOUNT_MONEY = [
  "totalRewardsEarned",
  "totalRewardsPaid",
  "totalDirectReferralEarned",
  "totalOverrideEarned",
  "totalRecruitmentBonusEarned",
  "companyBuildingPending",
  "companyBuildingReleased",
  "totalCardleoAllocated",
  "totalMemberRevenueProcessed"
];

const AWARD_TYPES = {
  direct: "direct_referral_bonus",
  second_level: "override_referral_bonus",
  bonus: "recruitment_bonus",
  founder_pool: "founder_pool_award"
};

/* ==========================================================================
   NORMALIZATION
============================================================================ */

const text = value =>
  String(value ?? "").trim();

const status = value =>
  text(value).toLowerCase();

const object = value =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const money = value =>
  Number.isFinite(Number(value))
    ? Math.round(Number(value) * 100) / 100
    : 0;

const date = value =>
  value && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const title = value =>
  text(value)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(
      part =>
        part[0].toUpperCase() +
        part.slice(1).toLowerCase()
    )
    .join(" ");

const first = (...values) =>
  values.find(
    value =>
      value !== null &&
      value !== undefined &&
      value !== ""
  ) ?? "";

const pair = (camel, snake, value) => ({
  [camel]: value,
  [snake]: value
});

const missing = error =>
  [
    "42P01",
    "42703",
    "PGRST204",
    "PGRST205"
  ].includes(error?.code);

const unavailable = () =>
  Object.assign(
    new Error(
      "Verified reward information is unavailable."
    ),
    {
      status: 503,
      code: "REWARDS_UNAVAILABLE"
    }
  );

/* ==========================================================================
   FINANCIAL VALIDATION
============================================================================ */

function verifiedMoney(value) {
  if (
    (
      typeof value !== "number" &&
      !(
        typeof value === "string" &&
        value.trim()
      )
    ) ||
    !Number.isFinite(Number(value)) ||
    Number(value) < 0 ||
    !Number.isSafeInteger(
      Math.round(Number(value) * 100)
    ) ||
    Math.abs(
      Number(value) * 100 -
      Math.round(Number(value) * 100)
    ) > 0.000001
  ) {
    throw unavailable();
  }

  return Math.round(Number(value) * 100) / 100;
}

/* ==========================================================================
   SENSITIVE DATA REDACTION
============================================================================ */

function redact(value) {
  if (Array.isArray(value)) {
    return value.map(redact);
  }

  if (!object(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(
      ([key, child]) => [
        key,
        /token|password|secret|authorization|cookie|api[-_]?key|payload|response|headers/i.test(key)
          ? "[REDACTED]"
          : redact(child)
      ]
    )
  );
}

/* ==========================================================================
   HISTORICAL OPENING BALANCES
============================================================================ */

function openingBalance(value, memberId) {
  const fallback = {
    memberId,

    status:
      value?.memberId === memberId &&
      value.status === "not_recorded"
        ? "not_recorded"
        : "unavailable",

    historicalOnly: true,
    payoutEligible: null
  };

  if (
    !value ||
    value.memberId !== memberId ||
    value.status !== "recorded" ||
    value.currency !== "USD" ||
    value.historicalOnly !== true ||
    value.mergedIntoCurrentLedger !== false ||
    value.payableCents !== null ||
    ![
      "pending_review",
      "reconciled"
    ].includes(value.reconciliationStatus) ||
    ![
      value.directCents,
      value.teamCents,
      value.totalCents
    ].every(
      amount =>
        Number.isSafeInteger(amount) &&
        amount >= 0
    ) ||
    value.directCents + value.teamCents !==
      value.totalCents
  ) {
    return fallback;
  }

  return {
    ...fallback,
    status: "recorded",
    currency: "USD",

    directCents: value.directCents,
    teamCents: value.teamCents,
    totalCents: value.totalCents,

    directEarnings: value.directCents / 100,
    teamEarnings: value.teamCents / 100,
    totalEarnings: value.totalCents / 100,

    reconciliationStatus:
      value.reconciliationStatus,

    mergedIntoCurrentLedger: false,
    payableCents: null
  };
}

/* ==========================================================================
   MEMBERSHIP ENTITLEMENTS
============================================================================ */

function entitled(row, entitlements) {
  if (
    !entitlements.canAccessPortal ||
    !entitlements.membershipActive ||
    !entitlements.canUseBenefits
  ) {
    return false;
  }

  if (entitlements.membershipType === "founder") {
    return entitlements.isLifetimeFounder === true;
  }

  const values = [
    row.status,
    row.payment_status,
    row.membership_status,
    row.approval_status
  ].map(status);

  return (
    !values.some(value => INACTIVE.has(value)) &&
    values.some(value => ACTIVE.has(value))
  );
}

/* ==========================================================================
   ACCESS PERKS PAYLOAD
============================================================================ */

function accessPayload(row, active) {
  const identifier =
    text(row.access_member_identifier);

  const memberStatus =
    text(row.access_member_status) ||
    "pending";

  const ready =
    active &&
    Boolean(identifier) &&
    ![
      "suspend",
      "suspended"
    ].includes(status(memberStatus)) &&
    (
      typeof row.access_perks_ready === "boolean"
        ? row.access_perks_ready
        : status(memberStatus) === "open"
    );

  return {
    member_identifier: identifier,
    member_customer_identifier: identifier,

    member_status: memberStatus,
    status: memberStatus,

    synced_at:
      row.access_synced_at || null,

    suspended_at:
      row.access_suspended_at || null,

    sync_error:
      row.access_sync_error
        ? "Access member synchronization needs review."
        : "",

    perks_ready: ready,
    benefits_ready: ready,
    ready
  };
}

/* ==========================================================================
   MEMBER PROFILE
============================================================================ */

function memberPayload(
  row,
  entitlements,
  access,
  active,
  view = null
) {
  const type =
    view?.member.membershipType ||
    entitlements.membershipType;

  const founder =
    !view &&
    active &&
    entitlements.isLifetimeFounder === true;

  const fullName =
    text(row.full_name) ||
    [
      text(row.first_name),
      text(row.last_name)
    ].filter(Boolean).join(" ") ||
    "Card Leo Member";

  const tier =
    [
      "core",
      "silver",
      "gold",
      "platinum",
      "vip"
    ].includes(status(row.tier))
      ? status(row.tier)
      : "core";

  return {
    id: row.id,
    signupId: row.id,
    signup_id: row.id,

    ...pair(
      "portalUserId",
      "portal_user_id",
      row.portal_user_id || null
    ),

    email: row.email || null,

    ...pair(
      "firstName",
      "first_name",
      text(row.first_name)
    ),

    ...pair(
      "lastName",
      "last_name",
      text(row.last_name)
    ),

    ...pair(
      "fullName",
      "full_name",
      fullName
    ),

    name: fullName,
    phone: text(row.phone),
    city: text(row.city),

    state:
      founder
        ? entitlements.founderState
        : text(row.state),

    interest: text(row.interest),
    goals: text(row.goals),

    status:
      active
        ? "active"
        : status(row.status) || "pending",

    ...pair(
      "paymentStatus",
      "payment_status",
      founder
        ? "paid"
        : status(row.payment_status)
    ),

    ...pair(
      "membershipStatus",
      "membership_status",
      active
        ? "active"
        : status(row.membership_status)
    ),

    ...pair(
      "approvalStatus",
      "approval_status",
      active
        ? "approved"
        : status(row.approval_status)
    ),

    memberStatus:
      active
        ? "active"
        : status(row.status) || "pending",

    tier,
    tierLabel: title(tier),

    ...pair(
      "referralCode",
      "referral_code",
      text(row.referral_code)
    ),

    ...pair(
      "portalLoginUrl",
      "portal_login_url",
      PORTAL
    ),

    ...pair(
      "portalAccess",
      "portal_access",
      active || Boolean(view)
    ),

    ...pair(
      "accessLevel",
      "access_level",
      "member"
    ),

    entitlements:
      view
        ? null
        : {
            ...entitlements,
            payoutEligible: null,
            requiresPayoutChecks: true
          },

    ...pair(
      "membershipType",
      "membership_type",
      type
    ),

    isLifetimeFounder: founder,

    founderState:
      founder
        ? entitlements.founderState
        : null,

    founderSeatNumber:
      founder
        ? entitlements.founderSeatNumber
        : null,

    ...pair(
      "monthlyFeeAmount",
      "monthly_fee_amount",
      type === "founder" ? 0 : 20
    ),

    ...pair(
      "activationFeeAmount",
      "activation_fee_amount",
      type === "founder" ? 0 : 25
    ),

    billingDay:
      type === "founder" ? null : 10,

    ...pair(
      "stripeCustomerId",
      "stripe_customer_id",
      view ? "" : text(row.stripe_customer_id)
    ),

    ...pair(
      "stripeSubscriptionId",
      "stripe_subscription_id",
      view ? "" : text(row.stripe_subscription_id)
    ),

    ...pair(
      "stripeCheckoutSessionId",
      "stripe_checkout_session_id",
      view ? "" : text(row.stripe_checkout_session_id)
    ),

    ...pair(
      "accessMemberIdentifier",
      "access_member_identifier",
      access.member_identifier
    ),

    ...pair(
      "accessMemberStatus",
      "access_member_status",
      access.member_status
    ),

    ...pair(
      "accessSyncedAt",
      "access_synced_at",
      access.synced_at
    ),

    ...pair(
      "accessSuspendedAt",
      "access_suspended_at",
      access.suspended_at
    ),

    ...pair(
      "accessSyncError",
      "access_sync_error",
      access.sync_error
    ),

    ...pair(
      "accessPerksReady",
      "access_perks_ready",
      access.ready
    ),

    ...pair(
      "benefitsReady",
      "benefits_ready",
      access.ready
    ),

    ...pair(
      "emailVerified",
      "email_verified",
      Boolean(row.email_verified)
    ),

    ...pair(
      "emailVerifiedAt",
      "email_verified_at",
      row.email_verified_at || null
    ),

    joinedAt:
      row.created_at || null,

    ...pair(
      "createdAt",
      "created_at",
      row.created_at || null
    ),

    ...pair(
      "updatedAt",
      "updated_at",
      row.updated_at || null
    ),

    role: "member",

    simulated: Boolean(view),

    ...(
      view
        ? {
            scenarioId: view.scenarioId,
            simulationOnly: true,

            simulatedLifetimeFounder:
              view.member.lifetimeFounder,

            simulatedMembershipStatus:
              view.member.benefitsActive
                ? "active"
                : view.member.missedPeriods.length
                  ? "suspended"
                  : "pending"
          }
        : {}
    )
  };
}

/* ==========================================================================
   REWARD ACCOUNT NORMALIZATION
============================================================================ */

function normalizeAccount(account, memberId) {
  const result = {
    signupId:
      first(
        account.signup_id,
        account.signupId,
        memberId
      ),

    memberId:
      first(
        account.member_id,
        account.memberId,
        memberId
      ),

    accountStatus:
      first(
        account.account_status,
        account.accountStatus,
        "active"
      )
  };

  const keys = [
    "totalCardleoAllocated",
    "totalDirectReferralEarned",
    "totalOverrideEarned",
    "totalMemberRevenueProcessed",
    "totalRewardsEarned",
    "totalRewardsPaid"
  ];

  for (const key of keys) {
    const snake =
      key.replace(
        /[A-Z]/g,
        character =>
          "_" + character.toLowerCase()
      );

    result[key] =
      money(account[snake] ?? account[key]);
  }

  for (
    const key of [
      "lastMembershipPaidAt",
      "lastDirectReferralAt",
      "lastOverrideAt"
    ]
  ) {
    const snake =
      key.replace(
        /[A-Z]/g,
        character =>
          "_" + character.toLowerCase()
      );

    result[key] =
      date(account[snake] || account[key]);
  }

  return result;
}

/* ==========================================================================
   REWARD TRANSACTION MAPPING
============================================================================ */

function transaction(row, index) {
  const amount =
    money(row.amount);

  const type =
    first(
      row.transaction_type,
      row.transactionType,
      row.type,
      "manual_adjustment"
    );

  const state =
    first(
      row.transaction_status,
      row.transactionStatus,
      row.status,
      "posted"
    );

  return {
    id:
      first(
        row.id,
        "reward-tx-" + (index + 1)
      ),

    title:
      first(
        row.title,
        title(type)
      ),

    description:
      first(
        row.description,
        amount.toFixed(2) +
          " USD • " +
          title(state)
      ),

    status: status(state),
    amount,
    type,

    referenceType:
      first(
        row.reference_type,
        row.referenceType
      ),

    referenceId:
      first(
        row.reference_id,
        row.referenceId
      ),

    currencyCode:
      first(
        row.currency_code,
        row.currencyCode,
        "USD"
      ),

    postedAt:
      date(
        row.posted_at ||
        row.postedAt ||
        row.occurred_at ||
        row.created_at
      ),

    createdAt:
      date(row.created_at || row.createdAt),

    metadata:
      redact(row.metadata || {}),

    sourceProfileId:
      first(
        row.source_profile_id,
        row.sourceProfileId
      ),

    relatedProfileId:
      first(
        row.related_profile_id,
        row.relatedProfileId
      ),

    ...(
      row.ledgerSource
        ? {
            ledgerSource: row.ledgerSource,
            awardStatus: row.awardStatus
          }
        : {}
    )
  };
}

/* ==========================================================================
   PAYOUT HISTORY MAPPING
============================================================================ */

function payout(row, index) {
  return {
    id:
      first(
        row.id,
        "reward-payout-" + (index + 1)
      ),

    payoutType:
      first(
        row.payout_type,
        row.payoutType,
        row.type,
        "manual"
      ),

    payoutStatus:
      first(
        row.payout_status,
        row.payoutStatus,
        row.status,
        "pending"
      ),

    amount:
      money(row.amount),

    periodStart:
      date(row.period_start || row.periodStart),

    periodEnd:
      date(row.period_end || row.periodEnd),

    paidAt:
      date(
        row.paid_at ||
        row.paidAt ||
        row.created_at
      ),

    notes:
      text(row.notes),

    externalPayoutId:
      first(
        row.external_payout_id,
        row.externalPayoutId
      ),

    metadata:
      redact(row.metadata || {}),

    createdAt:
      date(row.created_at || row.createdAt)
  };
}

/* ==========================================================================
   MEMBERSHIP PAYMENT HISTORY
============================================================================ */

function payment(row, index) {
  return {
    id:
      first(
        row.id,
        "membership-payment-" + (index + 1)
      ),

    paymentMonth:
      Number(
        row.payment_month ||
        row.paymentMonth ||
        0
      ),

    amountCharged:
      money(
        row.amount_charged ??
        row.amountCharged ??
        row.amount
      ),

    cardleoAmount:
      money(
        row.cardleo_amount ??
        row.cardleoAmount
      ),

    directReferralAmount:
      money(
        row.direct_referral_amount ??
        row.directReferralAmount
      ),

    overrideAmount:
      money(
        row.override_amount ??
        row.overrideAmount
      ),

    paymentStatus:
      first(
        row.payment_status,
        row.paymentStatus,
        row.status,
        "paid"
      ),

    billingPeriodStart:
      date(
        row.billing_period_start ||
        row.billingPeriodStart
      ),

    billingPeriodEnd:
      date(
        row.billing_period_end ||
        row.billingPeriodEnd
      ),

    paidAt:
      date(
        row.paid_at ||
        row.paidAt ||
        row.created_at
      ),

    externalPaymentId:
      first(
        row.external_payment_id,
        row.externalPaymentId
      ),

    createdAt:
      date(row.created_at || row.createdAt),

    ...(
      row.ledgerSource
        ? {
            ledgerSource: row.ledgerSource,
            paymentKind: row.paymentKind,
            billingPeriodStarts: row.billingPeriodStarts,
            refundedAmount: row.refundedAmount
          }
        : {}
    )
  };
}

/* ==========================================================================
   MEMBERSHIP CYCLE HISTORY
============================================================================ */

function cycle(row, index) {
  return {
    id:
      first(
        row.id,
        "membership-cycle-" + (index + 1)
      ),

    cycleNumber:
      Number(
        row.cycle_number ||
        row.cycleNumber ||
        index + 1
      ),

    cycleStartDate:
      date(
        row.cycle_start_date ||
        row.cycleStartDate
      ),

    cycleEndDate:
      date(
        row.cycle_end_date ||
        row.cycleEndDate
      ),

    paidMonthsCount:
      Number(
        row.paid_months_count ||
        row.paidMonthsCount ||
        0
      ),

    requiredPaidMonths:
      Number(
        row.required_paid_months ||
        row.requiredPaidMonths ||
        4
      ),

    cycleStatus:
      first(
        row.cycle_status,
        row.cycleStatus,
        row.status,
        "open"
      ),

    completedAt:
      date(row.completed_at || row.completedAt),

    releasedAt:
      date(row.released_at || row.releasedAt),

    forfeitedAt:
      date(row.forfeited_at || row.forfeitedAt),

    createdAt:
      date(row.created_at || row.createdAt)
  };
}

/* ==========================================================================
   HISTORY SORTING
============================================================================ */

function newest(rows, keys, limit) {
  const time = row =>
    Date.parse(
      keys.map(key => row[key]).find(Boolean)
    ) || 0;

  return [...rows]
    .sort(
      (a, b) =>
        time(b) - time(a)
    )
    .slice(0, limit);
}

/* ==========================================================================
   OPTIONAL DATABASE TABLES
============================================================================ */

async function optional(
  client,
  table,
  row,
  limit,
  single = false,
  legacy = false
) {
  const columns =
    legacy
      ? [
          "member_id",
          "signup_id",
          "profile_id"
        ]
      : ["member_id"];

  for (const column of columns) {
    const id =
      column === "profile_id"
        ? row.portal_user_id
        : row.id;

    if (!id) {
      continue;
    }

    let query =
      client
        .from(table)
        .select("*")
        .eq(column, id);

    query =
      single
        ? query.maybeSingle()
        : query
            .order(
              "created_at",
              { ascending: false }
            )
            .limit(limit);

    const result =
      await query;

    if (!result.error) {
      return {
        available: true,

        data:
          result.data ||
          (single ? null : [])
      };
    }

    if (!missing(result.error)) {
      throw result.error;
    }
  }

  return {
    available: false,
    data: single ? null : []
  };
}

/* ==========================================================================
   HISTORICAL REWARD ACTIVITY
============================================================================ */

async function legacyHistory(
  client,
  row,
  limit
) {
  const tables = [
    "reward_accounts",
    "reward_transactions",
    "reward_payouts",
    "membership_payments",
    "membership_cycles"
  ];

  const results =
    await Promise.allSettled(
      tables.map(
        (table, index) =>
          optional(
            client,
            table,
            row,
            limit,
            index === 0,
            true
          )
      )
    );

  const value = (index, fallback) =>
    results[index].status === "fulfilled"
      ? results[index].value.data
      : fallback;

  return {
    historicalOnly: true,
    ledgerSource: "legacy_history",
    mergedIntoCurrentBalances: false,

    available:
      results.every(
        result =>
          result.status === "fulfilled"
      ),

    rewardAccount:
      value(0, null)
        ? normalizeAccount(value(0, null), row.id)
        : null,

    transactions:
      value(1, []).map(transaction),

    payouts:
      value(2, []).map(payout),

    membershipPayments:
      value(3, []).map(payment),

    cycles:
      value(4, []).map(cycle)
  };
}

/* ==========================================================================
   MEMBER CARD
============================================================================ */

function cardPayload(state) {
  const row = state.data;

  if (!row) {
    return {
      databaseReady:
        Boolean(state.available),

      exists: false,
      provider: "lithic",
      accountHolderCreated: false,
      accountCreated: false,
      cardCreated: false,
      cardStatus: "not_created",
      cardType: null,
      lastFour: null,
      maskedNumber: null,
      href: CARD
    };
  }

  const lastFour =
    text(row.last_four);

  return {
    databaseReady:
      Boolean(state.available),

    exists: true,

    provider:
      text(row.provider) || "lithic",

    accountHolderCreated:
      Boolean(
        text(row.lithic_account_holder_token)
      ),

    accountCreated:
      Boolean(
        text(row.lithic_account_token)
      ),

    cardCreated:
      Boolean(
        text(row.lithic_card_token)
      ),

    accountHolderStatus:
      text(row.lithic_account_holder_status),

    cardStatus:
      text(row.card_status) ||
      "not_created",

    cardType:
      text(row.card_type),

    lastFour:
      lastFour || null,

    maskedNumber:
      lastFour
        ? "•••• •••• •••• " + lastFour
        : null,

    spendLimitCents:
      row.spend_limit_cents == null
        ? null
        : Number(row.spend_limit_cents),

    spendLimit:
      row.spend_limit_cents == null
        ? null
        : money(row.spend_limit_cents / 100),

    href: CARD,

    createdAt:
      date(row.created_at),

    updatedAt:
      date(row.updated_at)
  };
}

/* ==========================================================================
   ALLOWANCE TRANSACTION MAPPING
============================================================================ */

function allowanceRow(row, index) {
  const amountCents =
    Math.abs(
      Math.round(
        Number(row.amount_cents) ||
        money(row.amount) * 100
      )
    );

  return {
    id:
      first(
        row.id,
        "allowance-" + (index + 1)
      ),

    memberId:
      first(
        row.member_id,
        row.signup_id,
        row.profile_id
      ),

    amountCents,
    amount: amountCents / 100,

    currency:
      first(
        row.currency,
        row.currency_code,
        "USD"
      ),

    direction:
      status(
        first(
          row.direction,
          row.transaction_type,
          row.type,
          "credit"
        )
      ),

    status:
      status(row.status) || "pending",

    source:
      text(row.source),

    sourceRewardId:
      first(
        row.source_reward_id,
        row.reward_id,
        row.reference_id
      ),

    description:
      text(row.description),

    provider:
      text(row.provider),

    providerStatus:
      text(row.provider_status),

    providerTransactionToken: null,
    idempotencyKey: null,

    fundedAt:
      date(row.funded_at),

    createdAt:
      date(row.created_at),

    updatedAt:
      date(row.updated_at)
  };
}

/* ==========================================================================
   ALLOWANCE FUNDING
============================================================================ */

function funding(
  state,
  card,
  summary,
  simulated
) {
  const rows =
    (state.data || []).map(allowanceRow);

  const count = states =>
    rows.filter(
      row => states.includes(row.status)
    ).length;

  const balance =
    simulated
      ? 0
      : summary.memberAllowanceAvailable;

  return {
    databaseReady:
      Boolean(state.available),

    memberCardReady:
      card.databaseReady,

    cardReady:
      card.cardCreated,

    canFund: false,

    requiresPayoutWorkflow: true,
    payoutEligible: null,

    fundableCount: 0,
    fundableAmountCents: 0,
    fundableAmount: 0,

    processingCount:
      count([
        "processing",
        "submitted"
      ]),

    processingAmountCents: null,
    processingAmount: null,

    fundedCount:
      count([
        "funded",
        "completed",
        "complete",
        "settled",
        "succeeded"
      ]),

    fundedAmountCents: null,
    fundedAmount: null,

    failedCount:
      count([
        "failed",
        "declined",
        "cancelled",
        "canceled",
        "reversed"
      ]),

    failedAmountCents: null,
    failedAmount: null,

    personalRewardBalance: balance,

    personalRewardBalanceCents:
      Math.round(balance * 100),

    fundable: [],

    recent:
      rows.slice(0, DEFAULT_LIMIT),

    recentRecordsArePayoutAuthorization:
      false,

    fundEndpoint:
      simulated
        ? null
        : "/api/cards/fund-allowance",

    cardEndpoint:
      simulated
        ? null
        : "/api/cards/member-card",

    cardPage: CARD,

    simulated,

    message:
      simulated
        ? "Simulated rewards cannot fund cards or initiate real payouts."
        : "Reward balances are display information. Card loads require verified payout processing; an approved legacy allowance row alone cannot authorize funding."
  };
}

/* ==========================================================================
   VERIFY PRODUCTION REWARD DASHBOARD
============================================================================ */

function verifyDashboard(
  dashboard,
  row,
  entitlements
) {
  const entitlementFields = [
    "membershipType",
    "membershipActive",
    "isLifetimeFounder",
    "canAccessPortal",
    "canUseBenefits",
    "founderState",
    "founderSeatNumber"
  ];

  if (
    dashboard?.ledgerSource !== "clr" ||
    dashboard.historicalOnly !== false ||
    dashboard.account?.memberId !== row.id ||
    !dashboard.entitlements ||
    entitlementFields.some(
      key =>
        dashboard.entitlements[key] !==
        entitlements[key]
    )
  ) {
    throw unavailable();
  }

  const historyFields = [
    "recentTransactions",
    "recentPayouts",
    "recentPayments",
    "cycles"
  ];

  for (const key of historyFields) {
    if (
      !Array.isArray(dashboard[key]) ||
      dashboard[key].some(
        item =>
          item.memberId !== row.id ||
          item.ledgerSource !== "clr"
      )
    ) {
      throw unavailable();
    }
  }

  for (const key of ACCOUNT_MONEY) {
    verifiedMoney(
      dashboard.account[key]
    );
  }

  for (const key of STATES) {
    const amount =
      dashboard.account.rewardTotalsCentsByStatus?.[key];

    if (
      !Number.isSafeInteger(amount) ||
      amount < 0
    ) {
      throw unavailable();
    }
  }
}

/* ==========================================================================
   MEMBER REWARDS SUMMARY
============================================================================ */

function summaryFor(
  account,
  member,
  history,
  opening,
  simulated
) {
  const totals =
    account.rewardTotalsCentsByStatus;

  const founder =
    member.membershipType === "founder";

  return {
    /* --------------------------------------------------------------------
       PROGRAM RULES
    -------------------------------------------------------------------- */

    membershipMonthlyAmount:
      founder ? 0 : 20,

    founderMembershipAmount: 1000,

    enrollmentAmount:
      founder ? 0 : 25,

    cardleoAmount: 10,
    directReferralAmount: 7,
    overrideReferralAmount: 1,

    recruitmentBonusAmount: 100,
    recruitmentMilestoneSize: 10,

    /* --------------------------------------------------------------------
       REFERRAL EARNINGS
    -------------------------------------------------------------------- */

    totalCardleoAllocated:
      verifiedMoney(account.totalCardleoAllocated),

    totalDirectReferralEarned:
      verifiedMoney(
        account.totalDirectReferralEarned
      ),

    totalOverrideEarned:
      verifiedMoney(
        account.totalOverrideEarned
      ),

    totalRecruitmentBonusEarned:
      verifiedMoney(
        account.totalRecruitmentBonusEarned
      ),

    /* --------------------------------------------------------------------
       FOUNDER POOL
    -------------------------------------------------------------------- */

    founderPoolAwarded:
      verifiedMoney(
        account.companyBuildingPending +
        account.companyBuildingReleased
      ),

    founderPoolPending:
      verifiedMoney(
        account.companyBuildingPending
      ),

    founderPoolPaid:
      verifiedMoney(
        account.companyBuildingReleased
      ),

    poolPayoutIntervalMonths: 3,

    /* --------------------------------------------------------------------
       REWARDS AND ALLOWANCE
    -------------------------------------------------------------------- */

    memberAllowanceEarned:
      verifiedMoney(account.totalRewardsEarned),

    memberAllowancePaid:
      verifiedMoney(account.totalRewardsPaid),

    memberAllowanceAvailable:
      totals.available / 100,

    availableRewardsBalance:
      totals.available / 100,

    heldRewardsBalance:
      totals.held / 100,

    reservedRewardsBalance:
      totals.reserved / 100,

    processingRewardsBalance:
      totals.processing / 100,

    reversedRewardsAmount:
      totals.reversed / 100,

    totalRewardsEarned:
      verifiedMoney(account.totalRewardsEarned),

    totalRewardsPaid:
      verifiedMoney(account.totalRewardsPaid),

    /* --------------------------------------------------------------------
       HISTORY COUNTS
    -------------------------------------------------------------------- */

    transactionCount:
      history.transactions.length,

    payoutCount:
      history.payouts.length,

    paymentCount:
      history.payments.length,

    cycleCount:
      history.cycles.length,

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    accessLevel:
      "Premium Access",

    statusLabel:
      title(member.status),

    ledgerSource:
      simulated
        ? "simulation"
        : "clr",

    legacyBalancesIncluded: false,

    payoutEligible: null,

    payoutVerificationRequired: true,

    simulated,

    /* --------------------------------------------------------------------
       HISTORICAL EARNINGS
    -------------------------------------------------------------------- */

    historicalOpeningBalance:
      opening,

    historicalDirectEarnings:
      opening.directEarnings ?? null,

    historicalTeamEarnings:
      opening.teamEarnings ?? null,

    historicalTotalReferralEarnings:
      opening.totalEarnings ?? null,

    /* --------------------------------------------------------------------
       REWARD RULES
    -------------------------------------------------------------------- */

    allowanceRules: {
      directReferral:
        "$7 from a qualifying personal recruit’s paid $20 membership payment.",

      teamReferral:
        "$1 from a qualifying second-level recruit’s paid $20 membership payment.",

      recruitmentBonus:
        "$100 for each additional 10 qualified personal recruits.",

      founderPool:
        "Only actual awarded founder shares are personal earnings. Pool distributions occur every three months.",

      payoutWindow:
        "Payouts require the configured schedule, a 30-day hold, four qualifying personal recruits, and payout verification."
    }
  };
}

/* ==========================================================================
   MEMBER NOTICES
============================================================================ */

function noticesFor(
  row,
  account,
  access,
  simulated
) {
  if (simulated) {
    return [
      {
        id: "testing-mode",
        type: "info",
        title: "Testing Center Rewards",
        body: "All earnings and payout records shown are simulated."
      }
    ];
  }

  const notices = [];

  if (
    !row.email_verified &&
    !row.email_verified_at
  ) {
    notices.push({
      id: "verify-email",
      type: "warning",
      title: "Verify Your Email",
      body: "Verify your email address to complete account setup and strengthen reward eligibility."
    });
  }

  if (account.totalRewardsEarned <= 0) {
    notices.push({
      id: "rewards-start",
      type: "info",
      title: "Rewards Will Appear Here",
      body: "Your rewards dashboard is ready. Earnings will show once eligible activity is recorded."
    });
  }

  if (!access.ready) {
    notices.push({
      id: "access-perks-sync",

      type:
        access.sync_error
          ? "warning"
          : "info",

      title:
        access.sync_error
          ? "Access Perks Sync Pending"
          : "Access Perks Is Being Connected",

      body:
        "Your membership is active. Benefits will show as active once the Access Perks member record is confirmed."
    });
  }

  return notices;
}

/* ==========================================================================
   COMPLETE REWARDS RESPONSE
============================================================================ */

function payload({
  row,
  member,
  access,
  account,
  history,
  legacy,
  cardState,
  allowanceState,
  limit,
  now,
  view = null
}) {
  const simulated =
    Boolean(view);

  const ledgerSource =
    simulated
      ? "simulation"
      : "clr";

  const opening =
    openingBalance(
      account.historicalOpeningBalance,
      row.id
    );

  const rewardAccount = {
    ...normalizeAccount(account, row.id),

    ledgerSource,

    legacyBalancesIncluded: false,

    historicalOpeningBalance:
      opening,

    totalRecruitmentBonusEarned:
      account.totalRecruitmentBonusEarned,

    rewardTotalsCentsByStatus: {
      ...account.rewardTotalsCentsByStatus
    },

    payoutVerificationRequired: true,

    simulated
  };

  const summary =
    summaryFor(
      account,
      member,
      history,
      opening,
      simulated
    );

  const card =
    cardPayload(cardState);

  const allowanceFunding =
    funding(
      allowanceState,
      card,
      summary,
      simulated
    );

  return {
    /* --------------------------------------------------------------------
       AUTHENTICATION
    -------------------------------------------------------------------- */

    authenticated: true,

    simulated,

    simulationOnly: simulated,

    entitlements:
      member.entitlements,

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    ledgerSource,

    legacyHistory:
      legacy,

    historicalOpeningBalance:
      opening,

    /* --------------------------------------------------------------------
       FOUNDER POOL
    -------------------------------------------------------------------- */

    founderPool: {
      awarded:
        summary.founderPoolAwarded,

      pending:
        summary.founderPoolPending,

      paid:
        summary.founderPoolPaid,

      payoutIntervalMonths: 3,

      projectedPayout: null,

      payoutEligible: null,

      payoutVerificationRequired: true,

      simulated
    },

    /* --------------------------------------------------------------------
       MEMBER PROFILE
    -------------------------------------------------------------------- */

    member,

    profile: {
      ...member
    },

    /* --------------------------------------------------------------------
       ACCESS PERKS
    -------------------------------------------------------------------- */

    access,

    accessPerks: {
      ready:
        access.ready,

      status:
        access.member_status,

      member_identifier:
        access.member_identifier,

      synced_at:
        access.synced_at,

      suspended_at:
        access.suspended_at,

      sync_error:
        access.sync_error,

      portal_url:
        "/portal/benefits.html"
    },

    benefits: {
      access_perks_ready:
        access.ready,

      benefits_ready:
        access.ready,

      href:
        "/portal/benefits.html"
    },

    /* --------------------------------------------------------------------
       MEMBER CARD
    -------------------------------------------------------------------- */

    memberCard: card,

    card,

    allowanceFunding,

    /* --------------------------------------------------------------------
       ALLOWANCE ACCOUNT
    -------------------------------------------------------------------- */

    allowance: {
      earned:
        summary.memberAllowanceEarned,

      paid:
        summary.memberAllowancePaid,

      available:
        summary.memberAllowanceAvailable,

      availableCents:
        Math.round(
          summary.memberAllowanceAvailable * 100
        ),

      directEarned:
        summary.totalDirectReferralEarned,

      teamEarned:
        summary.totalOverrideEarned,

      funding:
        allowanceFunding,

      href: CARD,

      fundEndpoint:
        simulated
          ? null
          : "/api/cards/fund-allowance",

      simulated
    },

    /* --------------------------------------------------------------------
       REWARD HISTORY
    -------------------------------------------------------------------- */

    rewardAccount,

    rewards:
      history.transactions,

    transactions:
      history.transactions,

    payouts:
      history.payouts,

    membershipPayments:
      history.payments,

    cycles:
      history.cycles,

    /* --------------------------------------------------------------------
       DASHBOARD SUMMARY
    -------------------------------------------------------------------- */

    summary,

    notices:
      noticesFor(
        row,
        rewardAccount,
        access,
        simulated
      ),

    /* --------------------------------------------------------------------
       SUPPORT
    -------------------------------------------------------------------- */

    support: {
      email:
        "support@cardleorewards.com",

      phone: "",

      hours:
        "Mon–Fri, 9:00 AM–6:00 PM",

      endpoint:
        "/api/contact"
    },

    /* --------------------------------------------------------------------
       NAVIGATION
    -------------------------------------------------------------------- */

    links: {
      portal: PORTAL,
      card: CARD,

      benefits:
        "/portal/benefits.html",

      rewards:
        "/portal/rewards.html",

      referrals:
        "/portal/referrals.html",

      memberCardApi:
        simulated
          ? null
          : "/api/cards/member-card",

      fundAllowanceApi:
        simulated
          ? null
          : "/api/cards/fund-allowance"
    },

    /* --------------------------------------------------------------------
       DATABASE READINESS
    -------------------------------------------------------------------- */

    database: {
      memberCards:
        card.databaseReady,

      allowanceTransactions:
        allowanceFunding.databaseReady
    },

    filters: {
      limit
    },

    timezone: TIMEZONE,

    fetchedAt:
      new Date(now()).toISOString(),

    /* --------------------------------------------------------------------
       TESTING SCENARIO
    -------------------------------------------------------------------- */

    ...(
      view
        ? {
            scenarioId:
              view.scenarioId,

            simulation:
              view,

            providerVerified: false,

            productionVerified: false
          }
        : {}
    )
  };
}

/* ==========================================================================
   TESTING CENTER REWARDS
============================================================================ */

function testingPayload(
  {
    row,
    context,
    view
  },
  limit,
  now
) {
  const earnings =
    view.earnings;

  /* ------------------------------------------------------------------------
     FOUNDER POOL PAYOUTS
  ------------------------------------------------------------------------ */

  const paidPool =
    view.awards
      .filter(
        award =>
          award.kind === "founder_pool" &&
          award.status === "paid"
      )
      .reduce(
        (total, award) =>
          total + award.amountCents,
        0
      );

  /* ------------------------------------------------------------------------
     SIMULATED MEMBERSHIP PERIODS
  ------------------------------------------------------------------------ */

  const periods =
    view.payments
      .filter(
        payment =>
          ["monthly", "arrears"].includes(
            payment.kind
          )
      )
      .reduce(
        (total, payment) =>
          total + payment.periods.length,
        0
      );

  /* ------------------------------------------------------------------------
     SIMULATED REWARD ACCOUNT
  ------------------------------------------------------------------------ */

  const account = {
    memberId:
      row.id,

    accountStatus:
      view.member.benefitsActive
        ? "active"
        : "restricted",

    totalCardleoAllocated:
      periods *
      PROGRAM_RULES.monthlyAllocation.cardLeoCents /
      100,

    totalMemberRevenueProcessed:
      view.payments.reduce(
        (total, payment) =>
          total + payment.amountCents,
        0
      ) / 100,

    totalDirectReferralEarned:
      earnings.directCents / 100,

    totalOverrideEarned:
      earnings.secondLevelCents / 100,

    totalRecruitmentBonusEarned:
      earnings.bonusCents / 100,

    totalRewardsEarned:
      earnings.lifetimeCents / 100,

    totalRewardsPaid:
      earnings.paidCents / 100,

    companyBuildingPending:
      (
        earnings.founderPoolCents -
        paidPool
      ) / 100,

    companyBuildingReleased:
      paidPool / 100,

    rewardTotalsCentsByStatus: {
      held:
        earnings.heldCents,

      available:
        earnings.availableCents,

      reserved: 0,

      processing: 0,

      paid:
        earnings.paidCents,

      reversed: 0
    }
  };

  /* ------------------------------------------------------------------------
     SIMULATED REWARD TRANSACTIONS
  ------------------------------------------------------------------------ */

  const transactions =
    view.awards.map(
      award => ({
        id:
          award.id,

        title:
          "Simulated " +
          title(award.kind) +
          " Reward",

        description:
          "Testing Center award",

        type:
          AWARD_TYPES[award.kind],

        status:
          award.status === "paid"
            ? "paid"
            : award.eligibility?.eligible
              ? "available"
              : "held",

        awardStatus:
          award.status,

        amount:
          award.amountCents / 100,

        currencyCode: "USD",

        postedAt:
          date(award.createdAt),

        createdAt:
          date(award.createdAt),

        referenceId:
          award.sourceId,

        ledgerSource:
          "simulation",

        simulated: true,

        metadata: {
          simulated: true
        }
      })
    );

  /* ------------------------------------------------------------------------
     SIMULATED PAYOUT HISTORY
  ------------------------------------------------------------------------ */

  const payouts =
    view.awards
      .filter(
        award =>
          award.status === "paid"
      )
      .map(
        award => ({
          id:
            "simulation:payout:" +
            award.id,

          payoutType:
            award.kind,

          payoutStatus:
            "simulated_paid",

          amount:
            award.amountCents / 100,

          paidAt:
            date(award.paidAt),

          createdAt:
            date(award.paidAt),

          externalPayoutId: "",

          ledgerSource:
            "simulation",

          simulated: true
        })
      );

  /* ------------------------------------------------------------------------
     SIMULATED MEMBERSHIP PAYMENT HISTORY
  ------------------------------------------------------------------------ */

  const payments =
    view.payments.map(
      payment => ({
        id:
          payment.paymentId,

        paymentKind:
          payment.kind,

        paymentStatus:
          "simulated_paid",

        amountCharged:
          payment.amountCents / 100,

        billingPeriodStarts:
          payment.periods,

        paidAt:
          date(payment.paidAt),

        createdAt:
          date(payment.paidAt),

        externalPaymentId: "",

        refundedAmount: 0,

        ledgerSource:
          "simulation",

        simulated: true
      })
    );

  /* ------------------------------------------------------------------------
     FILTER VISIBLE HISTORY
  ------------------------------------------------------------------------ */

  const history = {
    transactions:
      newest(
        transactions,
        ["postedAt", "createdAt"],
        limit
      ),

    payouts:
      newest(
        payouts,
        ["paidAt"],
        limit
      ),

    payments:
      newest(
        payments,
        ["paidAt"],
        limit
      ),

    cycles: []
  };

  /* ------------------------------------------------------------------------
     BUILD TEST MEMBER PROFILE
  ------------------------------------------------------------------------ */

  const access =
    accessPayload({}, false);

  const member =
    memberPayload(
      row,
      context.entitlements,
      access,
      false,
      view
    );

  /* ------------------------------------------------------------------------
     RETURN TESTING REWARDS RESPONSE
  ------------------------------------------------------------------------ */

  return payload({
    row,

    member,

    access,

    account,

    history,

    limit,

    now,

    view,

    legacy: {
      historicalOnly: true,
      ledgerSource: "legacy_history",
      mergedIntoCurrentBalances: false,
      available: false,
      rewardAccount: null,
      transactions: [],
      payouts: [],
      membershipPayments: [],
      cycles: []
    },

    cardState: {
      available: false,
      data: null
    },

    allowanceState: {
      available: false,
      data: []
    }
  });
}

/* ==========================================================================
   MAIN REWARDS HANDLER
============================================================================ */

export function createPortalRewardsHandler({
  env = process.env,

  authenticate = null,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  getDashboard =
    loadRewardDashboard,

  verifyTesting = () =>
    requireTestingEnvironment({ env }),

  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    /* --------------------------------------------------------------------
       RESPONSE HEADERS
    -------------------------------------------------------------------- */

    setNoStore(res);

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    /* --------------------------------------------------------------------
       REQUEST METHOD
    -------------------------------------------------------------------- */

    if (req.method !== "GET") {
      return methodNotAllowed(
        res,
        ["GET"],
        "Method not allowed. Use GET."
      );
    }

    try {
      logRequestStart(req, {
        scope: "portal_rewards"
      });

      /* ------------------------------------------------------------------
         REQUEST LIMIT
      ------------------------------------------------------------------ */

      const requestedLimit =
        Number(req.query?.limit);

      const limit =
        Number.isFinite(requestedLimit) &&
        requestedLimit >= 1
          ? Math.min(
              Math.floor(requestedLimit),
              MAX_LIMIT
            )
          : DEFAULT_LIMIT;

      /* ==================================================================
         TESTING CENTER ACCOUNT
      ================================================================== */

      const testing =
        await getTestingMemberView(
          req,
          {
            env,
            verifyTesting,
            now
          }
        );

      if (testing) {
        return ok(
          res,

          testingPayload(
            testing,
            limit,
            now
          ),

          "Testing rewards loaded successfully."
        );
      }

      /* ==================================================================
         PRODUCTION MEMBER AUTHENTICATION
      ================================================================== */

      const client =
        await getClient();

      const verify =
        authenticate ||
        createMemberEntitlements({
          env,

          getClient:
            async () => client,

          now
        }).getAuthenticatedMember;

      const context =
        await verify(req);

      const entitlements =
        context?.entitlements;

      /* ------------------------------------------------------------------
         VERIFY MEMBERSHIP ENTITLEMENTS
      ------------------------------------------------------------------ */

      const requiredFields = [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "isLifetimeFounder",
        "requiresMonthlyPayment"
      ];

      if (
        !context?.member?.id ||
        !object(entitlements) ||
        ![
          "regular",
          "founder"
        ].includes(entitlements.membershipType) ||
        requiredFields.some(
          key =>
            typeof entitlements[key] !== "boolean"
        )
      ) {
        throw unavailable();
      }

      /* ==================================================================
         LOAD AUTHENTICATED MEMBER
      ================================================================== */

      const {
        data: row,
        error
      } = await client
        .from("signups")
        .select("*")
        .eq(
          "id",
          context.member.id
        )
        .limit(1)
        .maybeSingle();

      if (
        error ||
        row?.id !== context.member.id
      ) {
        throw unavailable();
      }

      /* ------------------------------------------------------------------
         TEST ACCOUNT RESTRICTION
      ------------------------------------------------------------------ */

      if (
        status(row.source) === "testing-center" ||
        status(row.email).endsWith(
          "@cardleo-test.invalid"
        )
      ) {
        return res.status(403).json({
          ok: false,
          success: false,
          code: "TESTING_MEMBER_UNAVAILABLE",
          message: "This testing account is unavailable."
        });
      }

      /* ------------------------------------------------------------------
         MEMBERSHIP SNAPSHOT VALIDATION
      ------------------------------------------------------------------ */

      const membershipFields = [
        "status",
        "payment_status",
        "membership_status",
        "approval_status",
        "account_status"
      ];

      for (const key of membershipFields) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          throw unavailable();
        }
      }

      /* ------------------------------------------------------------------
         MEMBER ACCESS
      ------------------------------------------------------------------ */

      const active =
        entitled(
          row,
          entitlements
        );

      const access =
        accessPayload(
          row,
          active
        );

      const member =
        memberPayload(
          row,
          entitlements,
          access,
          active
        );

      /* ------------------------------------------------------------------
         INACTIVE MEMBERSHIP
      ------------------------------------------------------------------ */

      if (!active) {
        const founder =
          entitlements.membershipType === "founder";

        const requiresPayment =
          !founder &&
          entitlements.canAccessPortal &&
          entitlements.requiresMonthlyPayment &&
          !entitlements.membershipActive;

        return forbidden(
          res,

          founder
            ? "Your founder membership requires review."
            : "Your membership is not currently active.",

          {
            authenticated: true,

            member,

            entitlements:
              member.entitlements,

            requiresPayment,

            requires_payment:
              requiresPayment,

            redirectTo:
              founder
                ? "/founders.html"
                : "/signup.html?status=payment_required"
          }
        );
      }

      /* ==================================================================
         LOAD PRODUCTION FINANCIAL INFORMATION
      ================================================================== */

      const queryLimit =
        Math.max(
          limit,
          DEFAULT_LIMIT
        );

      const [
        dashboard,
        legacy,
        cardState,
        allowanceState
      ] = await Promise.all([
        getDashboard(
          {
            memberId: row.id
          },
          {
            recentLimit: queryLimit
          }
        ),

        legacyHistory(
          client,
          row,
          queryLimit
        ),

        optional(
          client,
          "member_cards",
          row,
          queryLimit,
          true
        ),

        optional(
          client,
          "allowance_transactions",
          row,
          queryLimit
        )
      ]);

      /* ------------------------------------------------------------------
         VALIDATE PRODUCTION FINANCIAL LEDGER
      ------------------------------------------------------------------ */

      verifyDashboard(
        dashboard,
        row,
        entitlements
      );

      /* ------------------------------------------------------------------
         NORMALIZE REWARD ACTIVITY
      ------------------------------------------------------------------ */

      const history = {
        transactions:
          newest(
            dashboard.recentTransactions.map(transaction),
            ["postedAt", "createdAt"],
            limit
          ),

        payouts:
          newest(
            dashboard.recentPayouts.map(payout),
            ["paidAt", "createdAt"],
            limit
          ),

        payments:
          newest(
            dashboard.recentPayments.map(payment),
            ["paidAt", "createdAt"],
            limit
          ),

        cycles:
          newest(
            dashboard.cycles.map(cycle),
            ["cycleStartDate", "createdAt"],
            limit
          )
      };

      /* ==================================================================
         BUILD COMPLETE REWARDS RESPONSE
      ================================================================== */

      const result =
        payload({
          row,

          member,

          access,

          account:
            dashboard.account,

          history,

          legacy,

          cardState,

          allowanceState,

          limit,

          now
        });

      /* ------------------------------------------------------------------
         SUCCESS LOG
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope: "portal_rewards",

        memberId:
          row.id,

        transactionCount:
          history.transactions.length
      });

      return ok(
        res,

        result,

        "Rewards loaded successfully."
      );
    } catch (error) {
      /* ==================================================================
         ERROR HANDLING
      ================================================================== */

      const http =
        Number(error?.status);

      if (http === 401) {
        clearAuthCookies(res);

        return unauthorized(
          res,

          "Please sign in to view your rewards."
        );
      }

      if ([403, 503].includes(http)) {
        return res.status(http).json({
          ok: false,

          success: false,

          code:
            text(error.code) ||
            "REWARDS_UNAVAILABLE",

          message:
            http === 403
              ? "Your membership does not allow this request."
              : "Unable to verify your rewards right now. Please try again."
        });
      }

      logRequestError(
        req,

        {
          code: "PORTAL_REWARDS_FAILED"
        },

        {
          scope: "portal_rewards_unexpected"
        }
      );

      return serverError(
        res,

        "Something went wrong while loading member rewards."
      );
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createPortalRewardsHandler();