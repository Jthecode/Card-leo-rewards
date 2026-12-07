/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 138 — api/portal/activity.js
 * ============================================================================
 *
 * UNIFIED MEMBER ACTIVITY API
 *
 * GET /api/portal/activity
 *
 * Supports production members, lifetime founders and registered
 * Testing Center accounts.
 *
 * Read-only endpoint.
 *
 * ============================================================================
 */

import { createHash } from "node:crypto";

import {
  createMemberEntitlements
} from "../../lib/member-entitlements.js";

import {
  getRewardDashboard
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

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 150;
const TIMEZONE = "America/New_York";

const CATEGORIES = [
  "all",
  "account",
  "rewards",
  "allowance",
  "cards",
  "referrals",
  "benefits",
  "growth_pool",
  "support",
  "system",
  "payments",
  "payouts"
];

const STATES = new Set([
  "active",
  "approved",
  "paid",
  "current",
  "activated",
  "complete",
  "completed",
  "succeeded",
  "auto_approved",
  "invited"
]);

const BLOCKED = new Set([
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
  "fraud"
]);

/* ==========================================================================
   NORMALIZATION
============================================================================ */

const text = value =>
  String(value ?? "").trim();

const lower = value =>
  text(value).toLowerCase();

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

const money = value =>
  Number.isFinite(Number(value))
    ? Math.round(Number(value) * 100) / 100
    : 0;

const missing = error =>
  [
    "42P01",
    "42703",
    "PGRST204",
    "PGRST205"
  ].includes(error?.code);

const hash = value =>
  createHash("sha256")
    .update(String(value))
    .digest("hex");

const pair = (camel, snake, value) => ({
  [camel]: value,
  [snake]: value
});

const unavailable = () =>
  Object.assign(
    new Error("Verified activity is unavailable."),
    {
      status: 503,
      code: "ACTIVITY_UNAVAILABLE"
    }
  );

/* ==========================================================================
   ACTIVITY CATEGORY
============================================================================ */

function inferredCategory(type) {
  const value = lower(type);

  if (
    value === "cardleo_allocation" ||
    value === "payout" ||
    value.startsWith("allowance_")
  ) {
    return "allowance";
  }

  if (
    value.startsWith("card_") ||
    value === "virtual_card_created"
  ) {
    return "cards";
  }

  if (
    value.startsWith("growth_pool_") ||
    value === "member_activation"
  ) {
    return "growth_pool";
  }

  if (
    value.startsWith("access_") ||
    value.startsWith("benefit_") ||
    value === "offer_redeemed"
  ) {
    return "benefits";
  }

  if (value.startsWith("support_")) {
    return "support";
  }

  if (value.startsWith("referral_")) {
    return "referrals";
  }

  if (
    value.includes("reward") ||
    value.includes("bonus") ||
    value === "membership_payment_recorded"
  ) {
    return "rewards";
  }

  if (
    value === "system_notice" ||
    value === "admin_note"
  ) {
    return "system";
  }

  return "account";
}

function category(value) {
  return CATEGORIES.includes(lower(value))
    ? lower(value)
    : "all";
}

/* ==========================================================================
   SENSITIVE DATA REDACTION
============================================================================ */

function redact(value) {
  if (Array.isArray(value)) {
    return value.map(redact);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(
      ([key, child]) => [
        key,

        /token|password|secret|authorization|cookie|api[-_]?key|payload|response|headers|redemption.?code|barcode|idempotency/i.test(key)
          ? "[REDACTED]"
          : redact(child)
      ]
    )
  );
}

/* ==========================================================================
   FINANCIAL AMOUNT
============================================================================ */

function amountOf(row) {
  const cents =
    row.amount_cents ??
    row.reward_amount_cents ??
    row.amountCents;

  const raw =
    row.amount ??
    row.reward_amount;

  if (
    cents != null &&
    Number.isSafeInteger(Number(cents))
  ) {
    return Number(cents) / 100;
  }

  return raw == null ||
    !Number.isFinite(Number(raw))
      ? null
      : money(raw);
}

/* ==========================================================================
   UNIFIED ACTIVITY ITEM
============================================================================ */

function item({
  id,
  source,
  category: group,
  type,
  label,
  description = null,
  state = null,
  badge = null,
  amount = null,
  occurredAt = null,
  createdAt = null,
  key = "",
  metadata = {},
  simulated = false,
  historicalOnly = false
}) {
  const occurred =
    date(occurredAt || createdAt);

  const created =
    date(createdAt || occurredAt);

  const value =
    amount == null
      ? null
      : money(amount);

  return {
    id:
      id ||
      "activity:" +
        hash(
          JSON.stringify([
            source,
            type,
            label,
            occurred
          ])
        ).slice(0, 24),

    source,

    category:
      group &&
      CATEGORIES.includes(group) &&
      group !== "all"
        ? group
        : inferredCategory(type),

    type,

    title:
      label ||
      title(type) ||
      "Activity",

    description,

    status: state,

    badge,

    amount: value,

    amountCents:
      value === null
        ? null
        : Math.round(value * 100),

    currency: "USD",

    occurredAt: occurred,

    createdAt: created,

    dedupeKey:
      key ? hash(key) : "",

    metadata: redact(metadata),

    simulated,

    historicalOnly
  };
}

/* ==========================================================================
   ACCESS PERKS
============================================================================ */

function accessFor(row, active) {
  const identifier =
    text(row.access_member_identifier);

  const state =
    text(row.access_member_status) ||
    "pending";

  const ready =
    active &&
    Boolean(identifier) &&
    ![
      "suspend",
      "suspended"
    ].includes(lower(state)) &&
    (
      typeof row.access_perks_ready === "boolean"
        ? row.access_perks_ready
        : lower(state) === "open"
    );

  return {
    member_identifier: identifier,
    member_customer_identifier: identifier,

    member_status: state,
    status: state,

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

function memberFor(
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
    ].includes(lower(row.tier))
      ? lower(row.tier)
      : "core";

  return {
    id: row.id,

    memberId: row.id,

    signupId: row.id,

    signup_id: row.id,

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
        : lower(row.status) || "pending",

    ...pair(
      "paymentStatus",
      "payment_status",
      founder
        ? "paid"
        : lower(row.payment_status)
    ),

    ...pair(
      "membershipStatus",
      "membership_status",
      active
        ? "active"
        : lower(row.membership_status)
    ),

    ...pair(
      "approvalStatus",
      "approval_status",
      active
        ? "approved"
        : lower(row.approval_status)
    ),

    memberStatus:
      active
        ? "active"
        : lower(row.status) || "pending",

    tier,

    tierLabel: title(tier),

    ...pair(
      "referralCode",
      "referral_code",
      text(row.referral_code)
    ),

    ...pair(
      "portalUserId",
      "portal_user_id",
      row.portal_user_id || null
    ),

    ...pair(
      "portalLoginUrl",
      "portal_login_url",
      "/portal/index.html"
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

    monthlyFeeAmount:
      type === "founder" ? 0 : 20,

    activationFeeAmount:
      type === "founder" ? 0 : 25,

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
   ACCOUNT LIFECYCLE ACTIVITY
============================================================================ */

function accountItems(row, simulated = false) {
  const rows = [];

  const add = (
    type,
    label,
    time,
    state,
    description
  ) => {
    rows.push(
      item({
        id:
          "account:" +
          type +
          ":" +
          row.id,

        source: "signups",

        category: "account",

        type,
        label,
        description,
        state,

        occurredAt: time,

        simulated,

        metadata: {
          memberId: row.id
        }
      })
    );
  };

  if (row.created_at) {
    add(
      "account_created",
      "Account Created",
      row.created_at,
      row.status,
      "Your Card Leo Rewards account was created."
    );
  }

  if (row.email_verified_at) {
    add(
      "email_verified",
      "Email Verified",
      row.email_verified_at,
      "verified",
      "Your email address was verified."
    );
  }

  if (
    row.updated_at &&
    row.updated_at !== row.created_at
  ) {
    add(
      "account_updated",
      "Account Updated",
      row.updated_at,
      row.status,
      "Your member account was updated."
    );
  }

  return rows;
}

/* ==========================================================================
   ACCESS PERKS ACTIVITY
============================================================================ */

function accessItems(row, access) {
  if (
    !access.member_identifier &&
    !text(row.access_member_status) &&
    !access.sync_error
  ) {
    return [];
  }

  return [
    item({
      id: "access:" + row.id,

      source: "signups",

      category: "benefits",

      type:
        access.ready
          ? "access_perks_open"
          : "access_perks_pending",

      label:
        access.ready
          ? "Access Perks Active"
          : access.sync_error
            ? "Access Perks Sync Needs Attention"
            : "Access Perks Sync Pending",

      description:
        access.ready
          ? "Your benefits are ready."
          : "Your Access Perks member record is being prepared.",

      state: access.member_status,

      badge:
        access.ready
          ? "Active"
          : "Syncing",

      occurredAt:
        access.synced_at ||
        row.updated_at ||
        row.created_at,

      metadata: {
        accessMemberIdentifier:
          access.member_identifier,

        accessPerksReady:
          access.ready
      }
    })
  ];
}

/* ==========================================================================
   HISTORICAL AND MEMBER ACTIVITY SOURCES
============================================================================ */

const HISTORY_SOURCES = {
  member_activity: "account",
  reward_transactions: "rewards",
  support_tickets: "support",
  referrals: "referrals",
  allowance_transactions: "allowance",
  member_cards: "cards",
  access_redemptions: "benefits",
  growth_pool_transactions: "growth_pool"
};

/* ==========================================================================
   DATABASE ACTIVITY MAPPING
============================================================================ */

function mapHistory(row, source, owner) {
  let group =
    HISTORY_SOURCES[source];

  let type =
    row.activity_type ||
    row.transaction_type ||
    row.type ||
    source;

  let label =
    row.title || title(type);

  let description =
    row.description || null;

  let state =
    row.transaction_status ||
    row.status ||
    null;

  let amount =
    amountOf(row);

  let badge =
    row.badge || title(group);

  let occurredAt =
    row.occurred_at ||
    row.posted_at ||
    row.created_at;

  let metadata = {};

  const key =
    source + ":" + row.id;

  let historicalOnly = false;

  switch (source) {
    /* --------------------------------------------------------------------
       MEMBER ACTIVITY
    -------------------------------------------------------------------- */

    case "member_activity":
      group = category(row.category);

      if (group === "all") {
        group = inferredCategory(type);
      }

      metadata = redact(row.metadata || {});
      break;

    /* --------------------------------------------------------------------
       LEGACY REWARD TRANSACTIONS
    -------------------------------------------------------------------- */

    case "reward_transactions":
      historicalOnly = true;
      label = row.title || title(type);
      break;

    /* --------------------------------------------------------------------
       SUPPORT TICKETS
    -------------------------------------------------------------------- */

    case "support_tickets":
      type = "support_ticket_created";

      label =
        row.subject ||
        "Support Ticket";

      description =
        "Status: " +
        title(row.status || "open") +
        " • Priority: " +
        title(row.priority || "normal");

      badge =
        row.ticket_number || "Ticket";

      amount = null;

      occurredAt =
        row.last_message_at ||
        row.updated_at ||
        row.created_at;

      break;

    /* --------------------------------------------------------------------
       HISTORICAL REFERRALS
    -------------------------------------------------------------------- */

    case "referrals":
      type =
        "referral_" +
        (lower(row.status) || "updated");

      label = title(type);

      description =
        "Referral relationship activity.";

      historicalOnly = true;

      amount = null;

      occurredAt =
        row.rewarded_at ||
        row.activated_at ||
        row.registered_at ||
        row.opened_at ||
        row.invited_at ||
        row.created_at;

      break;

    /* --------------------------------------------------------------------
       ALLOWANCE TRANSACTIONS
    -------------------------------------------------------------------- */

    case "allowance_transactions": {
      const direction = lower(
        row.transaction_type ||
        row.type ||
        row.direction ||
        "activity"
      );

      type =
        direction.startsWith("allowance_")
          ? direction
          : "allowance_" + direction;

      label =
        [
          "load",
          "card_load",
          "loaded",
          "allowance_load"
        ].includes(direction)
          ? "Allowance Loaded To Card"
          : [
              "credit",
              "reward_credit",
              "approved",
              "allowance_credit"
            ].includes(direction)
            ? "Allowance Approved"
            : [
                "debit",
                "spent",
                "card_spend",
                "allowance_debit"
              ].includes(direction)
              ? "Allowance Used"
              : "Allowance Activity";

      occurredAt =
        row.processed_at ||
        row.completed_at ||
        row.created_at;

      break;
    }

    /* --------------------------------------------------------------------
       MEMBER CARD
    -------------------------------------------------------------------- */

    case "member_cards":
      state = lower(
        row.card_status ||
        row.status ||
        "not_created"
      );

      type =
        state === "not_created"
          ? "card_status_changed"
          : "card_created";

      label =
        state === "paused"
          ? "Allowance Card Paused"
          : [
              "closed",
              "terminated"
            ].includes(state)
            ? "Allowance Card Closed"
            : [
                "created",
                "open",
                "active"
              ].includes(state)
              ? "Allowance Card Created"
              : "Allowance Card Updated";

      description =
        /^\d{4}$/.test(text(row.last_four))
          ? "Allowance card ending in " +
            row.last_four +
            "."
          : "Allowance card status updated.";

      amount = null;

      metadata = {
        lastFour:
          /^\d{4}$/.test(text(row.last_four))
            ? row.last_four
            : null,

        cardStatus: state
      };

      occurredAt =
        row.issued_at ||
        row.updated_at ||
        row.created_at;

      break;

    /* --------------------------------------------------------------------
       BENEFIT REDEMPTIONS
    -------------------------------------------------------------------- */

    case "access_redemptions":
      type = "access_redemption";

      state =
        lower(row.status || "ready");

      label =
        [
          "redeemed",
          "completed",
          "claimed",
          "used"
        ].includes(state)
          ? "Benefit Redeemed"
          : [
              "expired",
              "cancelled",
              "canceled",
              "failed"
            ].includes(state)
            ? "Benefit " + title(state)
            : "Benefit Ready To Redeem";

      description =
        "Access Perks benefit redemption activity.";

      amount = null;

      occurredAt =
        row.redeemed_at ||
        row.updated_at ||
        row.created_at;

      break;

    /* --------------------------------------------------------------------
       HISTORICAL GROWTH POOL CONTRIBUTIONS
    -------------------------------------------------------------------- */

    case "growth_pool_transactions":
      type = "growth_pool_contribution";

      label = "Growth Pool Contribution";

      description =
        "Recorded contribution to the company Growth Pool.";

      historicalOnly = true;

      occurredAt =
        row.processed_at ||
        row.created_at;

      break;
  }

  return item({
    id: source + ":" + row.id,

    source,

    category: group,

    type,
    label,
    description,
    state,
    badge,
    amount,

    occurredAt,

    createdAt: row.created_at,

    key,

    metadata: {
      ...metadata,
      memberId: owner
    },

    historicalOnly
  });
}

/* ==========================================================================
   OPTIONAL DATABASE SOURCES
============================================================================ */

async function optionalRows(
  client,
  table,
  row,
  limit
) {
  const columns = [
    "member_id",
    "signup_id",
    "profile_id"
  ];

  const records = new Map();

  for (const column of columns) {
    const owner =
      column === "profile_id"
        ? row.portal_user_id
        : row.id;

    if (!owner) {
      continue;
    }

    const result =
      await client
        .from(table)
        .select("*")
        .eq(column, owner)
        .order(
          "created_at",
          { ascending: false }
        )
        .limit(limit);

    if (result.error) {
      if (missing(result.error)) {
        continue;
      }

      throw unavailable();
    }

    for (const record of result.data || []) {
      if (
        record.id &&
        record[column] === owner
      ) {
        records.set(record.id, record);
      }
    }
  }

  return [...records.values()];
}

/* ==========================================================================
   HISTORICAL REFERRAL RECORDS
============================================================================ */

async function legacyReferrals(
  client,
  row,
  limit
) {
  const records = new Map();

  const columns = [
    ["referrer_signup_id", row.id],
    ["referred_signup_id", row.id],
    ["referrer_member_id", row.id],
    ["referred_member_id", row.id],
    ["referrer_profile_id", row.portal_user_id],
    ["referred_profile_id", row.portal_user_id]
  ];

  for (const [column, owner] of columns) {
    if (!owner) {
      continue;
    }

    const result =
      await client
        .from("referrals")
        .select("*")
        .eq(column, owner)
        .order(
          "created_at",
          { ascending: false }
        )
        .limit(limit);

    if (result.error) {
      if (missing(result.error)) {
        continue;
      }

      throw unavailable();
    }

    for (const record of result.data || []) {
      if (
        record.id &&
        record[column] === owner
      ) {
        records.set(
          record.id,
          record
        );
      }
    }
  }

  return [...records.values()];
}

/* ==========================================================================
   HISTORICAL GROWTH POOL RECORDS
============================================================================ */

async function growthRows(
  client,
  row,
  limit
) {
  const result =
    await client
      .from("growth_pool_transactions")
      .select("*")
      .eq("growth_pool_id", 1)
      .eq("member_id", row.id)
      .order(
        "created_at",
        { ascending: false }
      )
      .limit(limit);

  if (result.error) {
    if (missing(result.error)) {
      return [];
    }

    throw unavailable();
  }

  return (result.data || []).filter(
    record =>
      record.member_id === row.id &&
      Number(record.growth_pool_id) === 1
  );
}

/* ==========================================================================
   VERIFIED PRODUCTION FINANCIAL ACTIVITY
============================================================================ */

function canonicalItems(
  dashboard,
  row,
  entitlements
) {
  const fields = [
    "membershipType",
    "membershipActive",
    "isLifetimeFounder",
    "canAccessPortal",
    "canUseBenefits"
  ];

  if (
    dashboard?.ledgerSource !== "clr" ||
    dashboard.account?.memberId !== row.id ||
    dashboard.historicalOnly !== false ||
    fields.some(
      key =>
        dashboard.entitlements?.[key] !==
        entitlements[key]
    )
  ) {
    throw unavailable();
  }

  for (
    const key of [
      "recentTransactions",
      "recentPayouts",
      "recentPayments"
    ]
  ) {
    if (
      !Array.isArray(dashboard[key]) ||
      dashboard[key].some(
        record =>
          record.memberId !== row.id ||
          record.ledgerSource !== "clr"
      )
    ) {
      throw unavailable();
    }
  }

  return [
    /* --------------------------------------------------------------------
       VERIFIED REWARD AWARDS
    -------------------------------------------------------------------- */

    ...dashboard.recentTransactions.map(
      record =>
        item({
          id: "clr:award:" + record.id,

          source: "clr_reward_awards",

          category: "rewards",

          type:
            record.transactionType || "reward",

          label:
            record.title ||
            title(record.transactionType),

          state:
            record.awardStatus ||
            record.transactionStatus,

          amount:
            record.amount,

          occurredAt:
            record.postedAt ||
            record.createdAt,

          metadata: {
            ledgerSource: "clr",

            awardStatus:
              record.awardStatus,

            memberId:
              row.id
          }
        })
    ),

    /* --------------------------------------------------------------------
       VERIFIED PAYOUTS
    -------------------------------------------------------------------- */

    ...dashboard.recentPayouts.map(
      record =>
        item({
          id: "clr:payout:" + record.id,

          source: "clr_payout_items",

          category: "payouts",

          type: "payout",

          label: "Reward Payout",

          state:
            record.payoutStatus,

          amount:
            record.amount,

          occurredAt:
            record.paidAt ||
            record.createdAt,

          metadata: {
            ledgerSource: "clr"
          }
        })
    ),

    /* --------------------------------------------------------------------
       VERIFIED MEMBERSHIP PAYMENTS
    -------------------------------------------------------------------- */

    ...dashboard.recentPayments.map(
      record =>
        item({
          id: "clr:payment:" + record.id,

          source: "clr_payments",

          category: "payments",

          type:
            record.paymentKind ||
            "membership_payment",

          label:
            title(
              record.paymentKind ||
              "Membership"
            ) + " Payment",

          state:
            record.paymentStatus,

          amount:
            record.amountCharged ??
            record.amount,

          occurredAt:
            record.paidAt ||
            record.createdAt,

          metadata: {
            ledgerSource: "clr",

            billingPeriodStarts:
              record.billingPeriodStarts || []
          }
        })
    )
  ];
}

/* ==========================================================================
   TESTING CENTER ACTIVITY
============================================================================ */

function testingItems(row, view) {
  const result =
    accountItems(row, true);

  const add = data => {
    result.push(
      item({
        ...data,

        source: "testing-center",

        simulated: true,

        metadata: {
          ...data.metadata,

          simulated: true,

          scenarioId:
            view.scenarioId
        }
      })
    );
  };

  /* ------------------------------------------------------------------------
     SIMULATED MEMBERSHIP PAYMENTS
  ------------------------------------------------------------------------ */

  for (const payment of view.payments) {
    add({
      id:
        "sim:payment:" +
        payment.paymentId,

      category: "payments",

      type:
        payment.kind,

      label:
        "Simulated " +
        title(payment.kind) +
        " Payment",

      state: "simulated_paid",

      amount:
        payment.amountCents / 100,

      occurredAt:
        payment.paidAt,

      metadata: {
        periods: payment.periods
      }
    });

    /* --------------------------------------------------------------------
       SIMULATED GROWTH POOL CONTRIBUTIONS
    -------------------------------------------------------------------- */

    if (
      ["monthly", "arrears"].includes(payment.kind)
    ) {
      add({
        id:
          "sim:pool:" +
          payment.paymentId,

        category: "growth_pool",

        type: "growth_pool_contribution",

        label: "Simulated Growth Pool Contribution",

        state: "simulated",

        amount:
          payment.periods.length *
          PROGRAM_RULES.monthlyAllocation.poolContributionCents /
          100,

        occurredAt:
          payment.paidAt
      });
    }
  }

  /* ------------------------------------------------------------------------
     SIMULATED COMMISSIONS AND REWARD AWARDS
  ------------------------------------------------------------------------ */

  for (const award of view.awards) {
    add({
      id: "sim:award:" + award.id,

      category: "rewards",

      type: award.kind,

      label:
        "Simulated " +
        title(award.kind) +
        " Reward",

      state:
        award.status === "paid"
          ? "paid"
          : award.eligibility?.eligible
            ? "available"
            : "held",

      amount:
        award.amountCents / 100,

      occurredAt:
        award.createdAt
    });

    /* --------------------------------------------------------------------
       SIMULATED PAYOUT
    -------------------------------------------------------------------- */

    if (award.status === "paid") {
      add({
        id:
          "sim:payout:" +
          award.id,

        category: "payouts",

        type: "payout",

        label: "Simulated Reward Payout",

        state: "simulated_paid",

        amount:
          award.amountCents / 100,

        occurredAt:
          award.paidAt
      });
    }
  }

  /* ------------------------------------------------------------------------
     DIRECT AND SECOND-LEVEL REFERRALS
  ------------------------------------------------------------------------ */

  const relationships = [
    ["direct", view.directReferrals],
    ["team", view.teamReferrals]
  ];

  for (const [level, members] of relationships) {
    for (const member of members) {
      add({
        id:
          "sim:referral:" +
          member.id,

        category: "referrals",

        type:
          "referral_" +
          level,

        label:
          title(level) +
          " Referral",

        description:
          [
            member.firstName,
            member.lastName
          ].filter(Boolean).join(" ") ||
          "Test Member",

        state:
          member.benefitsActive
            ? "active"
            : member.missedPeriods.length
              ? "suspended"
              : "pending",

        metadata: {
          memberId:
            member.id,

          relationship:
            level
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     OUTSTANDING MEMBERSHIP PAYMENT PERIODS
  ------------------------------------------------------------------------ */

  for (const period of view.member.missedPeriods) {
    add({
      id:
        "sim:missed:" +
        row.id +
        ":" +
        period,

      category: "payments",

      type: "missed_payment",

      label:
        "Outstanding Simulated Membership Payment",

      state: "unpaid",

      metadata: {
        period
      }
    });
  }

  return result;
}

/* ==========================================================================
   ACTIVITY SUMMARY
============================================================================ */

function summarize(rows) {
  const byCategory =
    Object.fromEntries(
      CATEGORIES
        .filter(
          value => value !== "all"
        )
        .map(
          value => [value, 0]
        )
    );

  const financial = {
    rewardAmount: 0,
    allowanceAmount: 0,
    loadedAmount: 0,
    growthPoolContribution: 0,
    paymentAmount: 0,
    payoutAmount: 0
  };

  for (const row of rows) {
    byCategory[row.category]++;

    if (
      row.amount === null ||
      row.historicalOnly
    ) {
      continue;
    }

    if (
      row.category === "rewards" &&
      [
        "clr_reward_awards",
        "testing-center"
      ].includes(row.source) &&
      row.status !== "reversed"
    ) {
      financial.rewardAmount +=
        row.amount;
    }

    if (
      row.category === "allowance" &&
      row.source === "allowance_transactions"
    ) {
      financial.allowanceAmount +=
        row.amount;

      if (
        lower(row.type).includes("load")
      ) {
        financial.loadedAmount +=
          row.amount;
      }
    }

    if (row.category === "growth_pool") {
      financial.growthPoolContribution +=
        row.amount;
    }

    if (row.category === "payments") {
      financial.paymentAmount +=
        row.amount;
    }

    if (row.category === "payouts") {
      financial.payoutAmount +=
        row.amount;
    }
  }

  for (const key of Object.keys(financial)) {
    financial[key] =
      money(financial[key]);
  }

  return {
    total: rows.length,

    byCategory,

    financial,

    latestAt:
      rows.find(
        row => row.occurredAt
      )?.occurredAt || null
  };
}

/* ==========================================================================
   COMPLETE ACTIVITY RESPONSE
============================================================================ */

function responseFor({
  member,
  access,
  raw,
  limit,
  selected,
  now,
  view = null
}) {
  /* ------------------------------------------------------------------------
     DEDUPLICATE ACTIVITY
  ------------------------------------------------------------------------ */

  const unique = new Map();

  for (const row of raw) {
    unique.set(
      row.dedupeKey || row.id,
      row
    );
  }

  const all =
    [...unique.values()].sort(
      (a, b) =>
        (Date.parse(b.occurredAt) || 0) -
        (Date.parse(a.occurredAt) || 0) ||
        a.id.localeCompare(b.id)
    );

  /* ------------------------------------------------------------------------
     APPLY CATEGORY AND LIMIT
  ------------------------------------------------------------------------ */

  const filtered =
    all.filter(
      row =>
        selected === "all" ||
        row.category === selected
    );

  const feed =
    filtered.slice(0, limit);

  const count = source =>
    all.filter(
      row => row.source === source
    ).length;

  /* ------------------------------------------------------------------------
     SOURCE COUNTS
  ------------------------------------------------------------------------ */

  const sourceCounts = {
    memberActivity:
      count("member_activity"),

    rewardTransactions:
      count("reward_transactions") +
      count("clr_reward_awards"),

    supportTickets:
      count("support_tickets"),

    referrals:
      count("referrals"),

    allowanceTransactions:
      count("allowance_transactions"),

    memberCards:
      count("member_cards"),

    accessRedemptions:
      count("access_redemptions"),

    growthPoolTransactions:
      count("growth_pool_transactions"),

    accountLifecycle:
      all.filter(
        row =>
          row.source === "signups" &&
          row.category === "account"
      ).length,

    accessPerksStatus:
      all.filter(
        row =>
          row.source === "signups" &&
          row.category === "benefits"
      ).length,

    rawTotal:
      raw.length,

    deduplicatedTotal:
      all.length,

    duplicatesRemoved:
      raw.length - all.length
  };

  const totals =
    summarize(feed);

  const allTotals =
    summarize(all);

  const simulated =
    Boolean(view);

  const group = value =>
    allTotals.byCategory[value];

  const pool =
    all.filter(
      row =>
        row.category === "growth_pool" &&
        [
          "completed",
          "paid",
          "succeeded",
          "simulated"
        ].includes(lower(row.status))
    );

  /* ------------------------------------------------------------------------
     RETURN PAYLOAD
  ------------------------------------------------------------------------ */

  return {
    authenticated: true,

    simulated,

    simulationOnly: simulated,

    ledgerSource:
      simulated
        ? "simulation"
        : "clr",

    entitlements:
      member.entitlements,

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    /* --------------------------------------------------------------------
       SUMMARY
    -------------------------------------------------------------------- */

    summary: {
      memberId: member.id,

      signupId: member.id,

      profileId: member.id,

      memberName: member.fullName,

      email: member.email,

      memberStatus:
        member.memberStatus,

      payment_status:
        member.paymentStatus,

      membership_status:
        member.membershipStatus,

      approval_status:
        member.approvalStatus,

      tier:
        member.tier,

      requestedCategory:
        selected,

      requestedLimit:
        limit,

      totals,

      allTotals,

      sourceCounts,

      timezone: TIMEZONE,

      simulated,

      activityTotalsAreWindowed: true
    },

    /* --------------------------------------------------------------------
       MEMBER
    -------------------------------------------------------------------- */

    member,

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

      redemptionEvents:
        sourceCounts.accessRedemptions,

      href:
        "/portal/benefits.html"
    },

    /* --------------------------------------------------------------------
       ALLOWANCE AND MEMBER CARD
    -------------------------------------------------------------------- */

    allowance: {
      activityCount:
        group("allowance"),

      href:
        "/portal/rewards.html"
    },

    card: {
      activityCount:
        group("cards"),

      href:
        "/portal/card.html"
    },

    /* --------------------------------------------------------------------
       GROWTH POOL
    -------------------------------------------------------------------- */

    growthPool: {
      activityCount:
        group("growth_pool"),

      memberContributed:
        pool.length > 0,

      contributionAmount:
        money(
          pool.reduce(
            (total, row) =>
              total + (row.amount || 0),
            0
          )
        ),

      href:
        "/portal/rewards.html"
    },

    /* --------------------------------------------------------------------
       FILTERS
    -------------------------------------------------------------------- */

    filters: {
      categories:
        CATEGORIES,

      activeCategory:
        selected,

      limit,

      totalMatching:
        filtered.length,

      hasMore:
        filtered.length > feed.length
    },

    /* --------------------------------------------------------------------
       ACTIVITY FEED
    -------------------------------------------------------------------- */

    feed,

    /* --------------------------------------------------------------------
       ACTIVITY SOURCES
    -------------------------------------------------------------------- */

    sources: {
      account:
        sourceCounts.accountLifecycle,

      memberActivity:
        sourceCounts.memberActivity,

      rewards:
        group("rewards"),

      allowance:
        group("allowance"),

      cards:
        group("cards"),

      referrals:
        group("referrals"),

      benefits:
        group("benefits"),

      growthPool:
        group("growth_pool"),

      support:
        group("support"),

      payments:
        group("payments"),

      payouts:
        group("payouts")
    },

    timezone: TIMEZONE,

    fetchedAt:
      new Date(now()).toISOString(),

    /* --------------------------------------------------------------------
       TESTING CENTER SCENARIO
    -------------------------------------------------------------------- */

    ...(
      view
        ? {
            scenarioId:
              view.scenarioId,

            simulation:
              view,

            providerVerified:
              false,

            productionVerified:
              false
          }
        : {}
    )
  };
}

/* ==========================================================================
   MAIN PORTAL ACTIVITY HANDLER
============================================================================ */

export function createPortalActivityHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  authenticate = null,

  getDashboard = getRewardDashboard,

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
        scope: "portal_activity"
      });

      /* ------------------------------------------------------------------
         REQUEST FILTERS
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

      const selected =
        category(req.query?.category);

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
        const {
          row,
          context,
          view
        } = testing;

        const access =
          accessFor({}, false);

        const member =
          memberFor(
            row,
            context.entitlements,
            access,
            false,
            view
          );

        return ok(
          res,

          responseFor({
            member,
            access,

            raw:
              testingItems(row, view),

            limit,
            selected,
            now,
            view
          }),

          "Testing activity loaded successfully."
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

      const requiredFields = [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "isLifetimeFounder",
        "requiresMonthlyPayment"
      ];

      if (
        !context?.member?.id ||
        !entitlements ||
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
        lower(row.source) === "testing-center" ||
        lower(row.email).endsWith(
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
         MEMBERSHIP SNAPSHOT VERIFICATION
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
          lower(row[key]) !==
          lower(context.member[key])
        ) {
          throw unavailable();
        }
      }

      /* ------------------------------------------------------------------
         MEMBERSHIP ACCESS
      ------------------------------------------------------------------ */

      const states = [
        row.status,
        row.payment_status,
        row.membership_status,
        row.approval_status
      ].map(lower);

      const active =
        entitlements.canAccessPortal &&
        entitlements.membershipActive &&
        entitlements.canUseBenefits &&
        (
          entitlements.membershipType === "founder"
            ? entitlements.isLifetimeFounder
            : !states.some(
                value => BLOCKED.has(value)
              ) &&
              states.some(
                value => STATES.has(value)
              )
        );

      const access =
        accessFor(row, active);

      const member =
        memberFor(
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

          "Your membership does not currently allow activity access.",

          {
            authenticated: true,

            member,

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
         LOAD MEMBER ACTIVITY SOURCES
      ================================================================== */

      const queryLimit =
        Math.min(
          Math.max(limit * 3, 50),
          MAX_LIMIT
        );

      const tables =
        Object.keys(HISTORY_SOURCES);

      const [
        dashboard,
        ...results
      ] = await Promise.all([
        getDashboard(
          {
            memberId: row.id
          },

          {
            recentLimit:
              Math.min(queryLimit, 50)
          }
        ),

        ...tables.map(
          table =>
            table === "referrals"
              ? legacyReferrals(
                  client,
                  row,
                  queryLimit
                )
              : table === "growth_pool_transactions"
                ? growthRows(
                    client,
                    row,
                    queryLimit
                  )
                : optionalRows(
                    client,
                    table,
                    row,
                    table === "member_cards"
                      ? 10
                      : queryLimit
                  )
        )
      ]);

      /* ==================================================================
         BUILD COMPLETE ACTIVITY FEED
      ================================================================== */

      const raw = [
        ...accountItems(row),

        ...accessItems(row, access),

        ...canonicalItems(
          dashboard,
          row,
          entitlements
        ),

        ...results.flatMap(
          (rows, index) =>
            rows.map(
              record =>
                mapHistory(
                  record,
                  tables[index],
                  row.id
                )
            )
        )
      ];

      const result =
        responseFor({
          member,
          access,
          raw,
          limit,
          selected,
          now
        });

      /* ------------------------------------------------------------------
         SUCCESS LOG
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope:
          "portal_activity",

        memberId:
          row.id,

        returnedItems:
          result.feed.length
      });

      return ok(
        res,

        result,

        "Activity loaded successfully."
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
          "Please sign in to view your activity."
        );
      }

      if ([403, 503].includes(http)) {
        return res.status(http).json({
          ok: false,

          success: false,

          code:
            text(error.code) ||
            "ACTIVITY_UNAVAILABLE",

          message:
            http === 403
              ? "Your membership does not allow this request."
              : "Unable to verify your activity right now. Please try again."
        });
      }

      logRequestError(
        req,

        {
          code: "PORTAL_ACTIVITY_FAILED"
        },

        {
          scope: "portal_activity_unexpected"
        }
      );

      return serverError(
        res,

        "Failed to load portal activity."
      );
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createPortalActivityHandler();