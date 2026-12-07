/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 133 — api/auth/me.js
 * ============================================================================
 *
 * Member authentication, portal session and testing account integration.
 *
 * Supports:
 * - Regular members
 * - Lifetime founders
 * - Testing Center members
 * - Direct referrals
 * - Second-level referrals
 * - Simulated commissions
 * - Simulated membership payments
 * - Growth pool information
 * - Access Perks readiness
 * - Member card readiness
 * - Server-verified sessions
 *
 * ============================================================================
 */

import { createHash } from "node:crypto";

import {
  ok,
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

import {
  createMemberEntitlements,
  MemberAccessError
} from "../../lib/member-entitlements.js";

import {
  requireTestingEnvironment,
  TestingConfigurationError
} from "../../lib/testing-config.js";

import {
  replayScenarioPayments
} from "../admin/testing-payments.js";

/* ==========================================================================
   CONSTANTS
============================================================================ */

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const TEST_DOMAIN =
  "@cardleo-test.invalid";

const FINANCIAL_ACTIONS = [
  "enrollment_payment",
  "monthly_payment",
  "founder_payment",
  "failed_payment",
  "reactivation",
  "advance_clock",
  "payout_check",
  "payout_simulation",
  "pool_close"
];

const BLOCKED = new Set([
  "blocked",
  "banned",
  "disabled",
  "suspended",
  "paused",
  "denied",
  "rejected",
  "closed",
  "deleted",
  "fraud",
  "canceled",
  "cancelled"
]);

const LINKS = Object.freeze({
  dashboard: "/portal/index.html",
  rewards: "/portal/rewards.html",
  card: "/portal/card.html",
  benefits: "/portal/benefits.html",
  activity: "/api/portal/activity",
  growthPool: "/api/portal/growth-pool"
});

/* ==========================================================================
   NORMALIZATION
============================================================================ */

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const status = value =>
  text(value).toLowerCase();

const cents = value =>
  Number.isSafeInteger(Number(value)) &&
  Number(value) >= 0
    ? Number(value)
    : 0;

const date = value =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value))
    ? value
    : null;

const bool = value =>
  value === true ||
  value === 1 ||
  ["true", "1", "yes", "on"].includes(
    status(value)
  );

/* ==========================================================================
   ERRORS
============================================================================ */

function fail(http, code, message) {
  throw new MemberAccessError(
    http,
    code,
    message
  );
}

function unavailable() {
  fail(
    503,
    "MEMBER_ACCESS_UNAVAILABLE",
    "Unable to verify your membership right now."
  );
}

function restricted() {
  fail(
    403,
    "TESTING_MEMBER_UNAVAILABLE",
    "This testing account is unavailable."
  );
}

/* ==========================================================================
   TESTING ACCOUNT IDENTIFICATION
============================================================================ */

function synthetic(row) {
  return (
    status(row?.source) === "testing-center" ||
    status(row?.email).endsWith(TEST_DOMAIN)
  );
}

/* ==========================================================================
   TESTING ENVIRONMENT
============================================================================ */

function testingDeployment(env) {
  if (
    text(env.CARDLEO_TESTING_ENABLED) === "true"
  ) {
    return true;
  }

  const ref =
    text(env.CARDLEO_TEST_SUPABASE_PROJECT_REF);

  const origin = value => {
    try {
      return new URL(value).origin;
    } catch {
      return "";
    }
  };

  const stage =
    origin(env.CARDLEO_TEST_SITE_URL);

  const databaseMatches =
    ref &&
    [
      env.SUPABASE_URL,
      env.NEXT_PUBLIC_SUPABASE_URL,
      env.VITE_SUPABASE_URL
    ].some(
      value =>
        origin(value) ===
        `https://${ref}.supabase.co`
    );

  const websiteMatches =
    stage &&
    [
      env.CARDLEO_SITE_URL,
      env.APP_BASE_URL,
      env.SITE_URL,
      env.APP_URL,
      env.NEXT_PUBLIC_SITE_URL,
      env.NEXT_PUBLIC_APP_URL,
      env.VITE_SITE_URL,
      env.URL
    ].some(
      value => origin(value) === stage
    );

  return Boolean(
    databaseMatches || websiteMatches
  );
}

/* ==========================================================================
   MEMBER ACCOUNT RESTRICTIONS
============================================================================ */

function blocked(row) {
  return [
    row.status,
    row.account_status,
    row.membership_status,
    row.approval_status
  ].some(
    value => BLOCKED.has(status(value))
  );
}

/* ==========================================================================
   DATABASE READ
============================================================================ */

async function read(query) {
  const result = await query.abortSignal(
    AbortSignal.timeout(8000)
  );

  if (result.error) {
    unavailable();
  }

  return result.data;
}

/* ==========================================================================
   SCENARIO EVENT SEQUENCE
============================================================================ */

function sequenceKey(scenarioId, sequence) {
  const hex = createHash("sha256")
    .update(
      `cardleo-testing-payment:${scenarioId}:${sequence}`
    )
    .digest("hex");

  return (
    `${hex.slice(0, 8)}-` +
    `${hex.slice(8, 12)}-` +
    `5${hex.slice(13, 16)}-` +
    `a${hex.slice(17, 20)}-` +
    `${hex.slice(20, 32)}`
  );
}

/* ==========================================================================
   TESTING SCENARIO MEMBER PROFILE
============================================================================ */

async function scenarioProfile(client, row) {
  if (
    row.source !== "testing-center" ||
    !UUID.test(row.id || "") ||
    row.email !== `member-${row.id}${TEST_DOMAIN}` ||
    ![
      "signup.html",
      "founders.html"
    ].includes(row.signup_page) ||
    blocked(row)
  ) {
    restricted();
  }

  const registry = await read(
    client
      .from("clr_testing_members")
      .select("signup_id,scenario_id")
      .eq("signup_id", row.id)
      .maybeSingle()
  );

  if (
    registry?.signup_id !== row.id ||
    !UUID.test(registry.scenario_id || "")
  ) {
    restricted();
  }

  const scenarioId =
    registry.scenario_id;

  const scenario = await read(
    client
      .from("clr_testing_scenarios")
      .select("id,status,created_at")
      .eq("id", scenarioId)
      .maybeSingle()
  );

  if (
    scenario?.id !== scenarioId ||
    scenario.status !== "active"
  ) {
    restricted();
  }

  const [registrations, events] =
    await Promise.all([
      read(
        client
          .from("clr_testing_members")
          .select(
            "signup_id," +
            "member:signups(" +
            "id,email,source,state,signup_page," +
            "first_name,last_name,referral_code)"
          )
          .eq("scenario_id", scenarioId)
          .limit(501)
      ),

      read(
        client
          .from("clr_testing_events")
          .select(
            "request_key,event_type,status,input,result"
          )
          .eq("scenario_id", scenarioId)
          .in(
            "event_type",
            FINANCIAL_ACTIONS
          )
          .limit(501)
      )
    ]);

  if (
    !Array.isArray(registrations) ||
    registrations.length > 500 ||
    !Array.isArray(events) ||
    events.length > 500
  ) {
    unavailable();
  }

  const roster = new Map();

  const names = new Map();

  /* ------------------------------------------------------------------------
     REGISTERED MEMBERS
  ------------------------------------------------------------------------ */

  for (const entry of registrations) {
    const member = entry.member;

    if (
      member?.id !== entry.signup_id ||
      !UUID.test(member?.id || "") ||
      roster.has(member.id) ||
      member.source !== "testing-center" ||
      member.email !==
        `member-${member.id}${TEST_DOMAIN}` ||
      ![
        "signup.html",
        "founders.html"
      ].includes(member.signup_page)
    ) {
      unavailable();
    }

    roster.set(member.id, {
      id: member.id,

      state: member.state,

      membershipType:
        member.signup_page === "founders.html"
          ? "founder"
          : "regular",

      referrerId: null
    });

    names.set(`sim_${member.id}`, {
      id: member.id,

      firstName:
        text(member.first_name),

      lastName:
        text(member.last_name),

      referralCode:
        text(member.referral_code)
    });
  }

  if (!roster.has(row.id)) {
    restricted();
  }

  /* ------------------------------------------------------------------------
     REFERRAL RELATIONSHIPS
  ------------------------------------------------------------------------ */

  const ids = [...roster.keys()];

  for (
    let index = 0;
    index < ids.length;
    index += 50
  ) {
    const links = await read(
      client
        .from("clr_referral_links")
        .select(
          "recruited_signup_id,referrer_signup_id"
        )
        .in(
          "recruited_signup_id",
          ids.slice(index, index + 50)
        )
    );

    if (!Array.isArray(links)) {
      unavailable();
    }

    for (const link of links) {
      if (
        !roster.has(link.recruited_signup_id) ||
        !roster.has(link.referrer_signup_id) ||
        roster.get(
          link.recruited_signup_id
        ).referrerId
      ) {
        unavailable();
      }

      roster.get(
        link.recruited_signup_id
      ).referrerId =
        link.referrer_signup_id;
    }
  }

  /* ------------------------------------------------------------------------
     VERIFY FINANCIAL EVENT HISTORY
  ------------------------------------------------------------------------ */

  events.sort(
    (a, b) =>
      a.input?.sequence -
      b.input?.sequence
  );

  for (const [index, event] of events.entries()) {
    if (
      event.status !== "succeeded" ||
      event.input?.sequence !== index + 1 ||
      event.request_key !==
        sequenceKey(scenarioId, index + 1) ||
      !FINANCIAL_ACTIONS.includes(
        event.event_type
      ) ||
      event.event_type !==
        event.input?.command?.action ||
      !Array.isArray(event.input?.roster) ||
      event.input.roster.some(
        member =>
          !roster.has(member.id) ||
          (
            member.referrerId &&
            !roster.has(member.referrerId)
          )
      )
    ) {
      unavailable();
    }
  }

  /* ------------------------------------------------------------------------
     REPLAY SIMULATED PAYMENTS
  ------------------------------------------------------------------------ */

  const model = replayScenarioPayments(
    scenario,

    events,

    [...roster.values()].sort(
      (a, b) => a.id.localeCompare(b.id)
    )
  );

  const profile = model.getMemberProfile({
    memberId: `sim_${row.id}`
  });

  const identify = member => ({
    ...member,
    ...names.get(member.id),
    modelId: member.id
  });

  const sponsor =
    profile.member.referrerId
      ? names.get(profile.member.referrerId)
      : null;

  return {
    simulated: true,

    scenarioId,

    simulatedAt:
      model.getSnapshot().now,

    member:
      identify(profile.member),

    sponsor,

    directReferrals:
      profile.directReferrals.map(identify),

    teamReferrals:
      profile.teamReferrals.map(identify),

    earnings:
      profile.earnings,

    awards:
      profile.awards,

    payments:
      profile.payments,

    providerVerified: false,

    productionVerified: false
  };
}

/* ==========================================================================
   SHARED TESTING MEMBER READER

   Used by the authenticated member portal endpoints.
============================================================================ */

export async function getTestingMemberView(
  req,
  {
    env = process.env,

    verifyTesting = () =>
      requireTestingEnvironment({ env }),

    now = () => Date.now()
  } = {}
) {
  if (!testingDeployment(env)) {
    return null;
  }

  const {
    configuration,
    client
  } = await verifyTesting();

  const origin =
    req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    (
      origin !== undefined &&
      origin !== configuration.siteOrigin
    ) ||
    (
      site !== undefined &&
      !["same-origin", "none"].includes(site)
    )
  ) {
    restricted();
  }

  const auth = createMemberEntitlements({
    env,
    getClient: async () => client,
    now
  });

  const context =
    await auth.getAuthenticatedMember(req);

  if (
    context.authenticationSource !==
      "saved_member_session" ||
    context.entitlements?.canAccessPortal !== true
  ) {
    restricted();
  }

  const row = await read(
    client
      .from("signups")
      .select("*")
      .eq("id", context.member.id)
      .maybeSingle()
  );

  if (row?.id !== context.member.id) {
    unavailable();
  }

  const view =
    await scenarioProfile(client, row);

  return {
    view,
    row,
    context
  };
}

/* ==========================================================================
   SAFE PORTAL REDIRECT
============================================================================ */

function safeRedirect(value) {
  const raw = text(value);

  if (
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    /[\\\r\n]/.test(raw)
  ) {
    return LINKS.dashboard;
  }

  try {
    const url = new URL(
      raw,
      "https://cardleorewards.local"
    );

    if (
      url.origin ===
        "https://cardleorewards.local" &&
      (
        url.pathname === "/portal" ||
        url.pathname.startsWith("/portal/")
      )
    ) {
      return (
        url.pathname +
        url.search +
        url.hash
      );
    }

    return LINKS.dashboard;
  } catch {
    return LINKS.dashboard;
  }
}

/* ==========================================================================
   RESPONSE COMPATIBILITY
============================================================================ */

function pair(key, snake, value) {
  return {
    [key]: value,
    [snake]: value
  };
}

function moneyPair(key, snake, value) {
  return {
    ...pair(
      `${key}Cents`,
      `${snake}_cents`,
      value
    ),

    ...pair(
      key,
      snake,
      value / 100
    )
  };
}

/* ==========================================================================
   ACCESS PERKS
============================================================================ */

function accessState(row, active) {
  const identifier =
    text(row?.access_member_identifier);

  const memberStatus =
    status(row?.access_member_status) ||
    "pending";

  const ready =
    active &&
    (
      typeof row?.access_perks_ready === "boolean"
        ? row.access_perks_ready
        : memberStatus === "open"
    );

  return {
    ...pair(
      "memberIdentifier",
      "member_identifier",
      identifier
    ),

    member_customer_identifier:
      identifier,

    ...pair(
      "memberStatus",
      "member_status",
      memberStatus
    ),

    status: memberStatus,

    ...pair(
      "syncedAt",
      "synced_at",
      date(row?.access_synced_at)
    ),

    ...pair(
      "suspendedAt",
      "suspended_at",
      date(row?.access_suspended_at)
    ),

    ...pair(
      "syncError",
      "sync_error",
      text(row?.access_sync_error)
    ),

    ...pair(
      "perksReady",
      "perks_ready",
      ready
    ),

    ...pair(
      "benefitsReady",
      "benefits_ready",
      ready
    ),

    ready,

    ...pair(
      "requiresSync",
      "requires_sync",
      !ready
    ),

    ...pair(
      "portalUrl",
      "portal_url",
      LINKS.benefits
    )
  };
}

/* ==========================================================================
   MEMBER CARD
============================================================================ */

function cardState(row) {
  const cardStatus =
    status(
      row?.card_status ||
      row?.status
    ) || "not_created";

  return {
    exists: Boolean(row),

    ready:
      Boolean(row) &&
      [
        "active",
        "open",
        "created",
        "ready"
      ].includes(cardStatus),

    id: row?.id || null,

    provider:
      text(row?.provider) || "lithic",

    ...pair(
      "cardStatus",
      "card_status",
      cardStatus
    ),

    ...pair(
      "cardType",
      "card_type",
      text(row?.card_type) || "virtual"
    ),

    ...pair(
      "lastFour",
      "last_four",
      text(row?.last_four)
    ),

    paused:
      bool(row?.card_paused),

    ...moneyPair(
      "allowanceBalance",
      "allowance_balance",
      cents(row?.allowance_balance_cents)
    ),

    ...moneyPair(
      "totalAllowanceLoaded",
      "total_allowance_loaded",
      cents(
        row?.total_allowance_loaded_cents ??
        row?.lifetime_loaded_cents
      )
    ),

    ...pair(
      "createdAt",
      "created_at",
      date(row?.created_at)
    ),

    ...pair(
      "updatedAt",
      "updated_at",
      date(row?.updated_at)
    ),

    ...pair(
      "portalUrl",
      "portal_url",
      LINKS.card
    )
  };
}

/* ==========================================================================
   MEMBER ALLOWANCE
============================================================================ */

function allowanceState(row, card) {
  const available = cents(
    row?.available_balance_cents ??
    row?.allowance_balance_cents ??
    card?.allowanceBalanceCents
  );

  return {
    exists:
      Boolean(row),

    ...moneyPair(
      "pendingEarnings",
      "pending_earnings",
      cents(
        row?.pending_earnings_cents ??
        row?.pending_cents
      )
    ),

    ...moneyPair(
      "approvedWaiting",
      "approved_waiting",
      cents(
        row?.approved_waiting_cents ??
        row?.approved_allowance_cents
      )
    ),

    ...moneyPair(
      "availableBalance",
      "available_balance",
      available
    ),

    ...moneyPair(
      "processing",
      "processing",
      cents(row?.processing_cents)
    ),

    ...moneyPair(
      "lifetimeLoaded",
      "lifetime_loaded",
      cents(
        row?.lifetime_loaded_cents ??
        card?.totalAllowanceLoadedCents
      )
    ),

    ...moneyPair(
      "lifetimeSpent",
      "lifetime_spent",
      cents(row?.lifetime_spent_cents)
    ),

    ...pair(
      "readyForCardLoad",
      "ready_for_card_load",
      available > 0
    ),

    ...pair(
      "portalUrl",
      "portal_url",
      LINKS.rewards
    )
  };
}

/* ==========================================================================
   GROWTH POOL
============================================================================ */

function poolState(row) {
  const amount =
    row
      ? cents(
          row.amount_cents ??
          Math.round(
            Number(row.amount ?? 2) * 100
          )
        )
      : 0;

  return {
    contributed:
      Boolean(row),

    ...moneyPair(
      "contributionAmount",
      "contribution_amount",
      amount
    ),

    status:
      row
        ? status(row.status) || "completed"
        : "not_contributed",

    ...pair(
      "transactionId",
      "transaction_id",
      row?.id || null
    ),

    ...pair(
      "contributedAt",
      "contributed_at",
      date(
        row?.processed_at ||
        row?.created_at
      )
    ),

    ...pair(
      "portalUrl",
      "portal_url",
      LINKS.rewards
    )
  };
}

/* ==========================================================================
   MEMBER PROFILE
============================================================================ */

function memberState(
  row,
  entitlements,
  {
    access,
    card,
    allowance,
    growthPool,
    simulation = null
  }
) {
  const membershipType =
    simulation?.member.membershipType ||
    entitlements.membershipType;

  const founder =
    !simulation &&
    entitlements.isLifetimeFounder === true &&
    entitlements.membershipActive === true;

  const active =
    !simulation &&
    entitlements.membershipActive === true &&
    entitlements.canAccessPortal === true &&
    !blocked(row);

  const portalAccess =
    Boolean(simulation) || active;

  const requiresPayment =
    !simulation &&
    !active &&
    membershipType !== "founder" &&
    !blocked(row) &&
    entitlements.canAccessPortal === true;

  const fullName =
    text(row.full_name) ||
    [
      text(row.first_name),
      text(row.last_name)
    ].filter(Boolean).join(" ") ||
    "Card Leo Member";

  const memberStatus =
    active
      ? "active"
      : status(row.status) || "pending";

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

  const redirect =
    simulation
      ? LINKS.dashboard
      : safeRedirect(row.portal_login_url);

  const verified =
    simulation
      ? null
      : {
          ...entitlements,

          payoutEligible: null,

          requiresPayoutChecks: true
        };

  const membershipStatus =
    founder
      ? "active"
      : status(row.membership_status);

  const paymentStatus =
    founder
      ? "paid"
      : status(row.payment_status);

  return {
    /* --------------------------------------------------------------------
       IDENTITY
    -------------------------------------------------------------------- */

    id: row.id,

    memberId: row.id,

    member_id: row.id,

    signupId: row.id,

    signup_id: row.id,

    email: status(row.email),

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
      entitlements.founderState ||
      text(row.state),

    interest:
      text(row.interest),

    goals:
      text(row.goals),

    /* --------------------------------------------------------------------
       REFERRALS
    -------------------------------------------------------------------- */

    ...pair(
      "referralName",
      "referral_name",
      text(row.referral_name)
    ),

    ...pair(
      "referralEmail",
      "referral_email",
      text(row.referral_email)
    ),

    ...pair(
      "referralCode",
      "referral_code",
      text(row.referral_code)
    ),

    /* --------------------------------------------------------------------
       ACCOUNT STATUS
    -------------------------------------------------------------------- */

    status:
      founder
        ? "active"
        : status(row.status) || "pending",

    ...pair(
      "memberStatus",
      "member_status",
      memberStatus
    ),

    ...pair(
      "paymentStatus",
      "payment_status",
      paymentStatus
    ),

    ...pair(
      "membershipStatus",
      "membership_status",
      membershipStatus
    ),

    ...pair(
      "approvalStatus",
      "approval_status",
      status(row.approval_status)
    ),

    ...pair(
      "paymentPaid",
      "payment_paid",
      active
    ),

    ...pair(
      "portalAccess",
      "portal_access",
      portalAccess
    ),

    ...pair(
      "requiresPayment",
      "requires_payment",
      requiresPayment
    ),

    ...pair(
      "paymentRequired",
      "payment_required",
      requiresPayment
    ),

    active,

    benefitsActive: active,

    /* --------------------------------------------------------------------
       MEMBERSHIP AND FOUNDERS
    -------------------------------------------------------------------- */

    ...pair(
      "membershipType",
      "membership_type",
      membershipType
    ),

    ...pair(
      "isLifetimeFounder",
      "is_lifetime_founder",
      founder
    ),

    founderState:
      simulation
        ? null
        : entitlements.founderState || null,

    founderSeatNumber:
      simulation
        ? null
        : entitlements.founderSeatNumber || null,

    founderReviewRequired:
      !simulation &&
      membershipType === "founder" &&
      !founder,

    entitlements: verified,

    /* --------------------------------------------------------------------
       BILLING
    -------------------------------------------------------------------- */

    ...pair(
      "activationFeeAmount",
      "activation_fee_amount",
      membershipType === "founder"
        ? 0
        : Number(row.activation_fee_amount ?? 25)
    ),

    ...pair(
      "monthlyFeeAmount",
      "monthly_fee_amount",
      membershipType === "founder"
        ? 0
        : Number(row.monthly_fee_amount ?? 20)
    ),

    ...pair(
      "billingDay",
      "billing_day",
      membershipType === "founder"
        ? null
        : Number(row.billing_day ?? 10)
    ),

    /* --------------------------------------------------------------------
       PORTAL
    -------------------------------------------------------------------- */

    ...pair(
      "portalUserId",
      "portal_user_id",
      row.portal_user_id || null
    ),

    ...pair(
      "portalLoginUrl",
      "portal_login_url",
      redirect
    ),

    ...pair(
      "accessLevel",
      "access_level",
      "member"
    ),

    tier,

    tierLabel:
      tier[0].toUpperCase() +
      tier.slice(1),

    /* --------------------------------------------------------------------
       ACCESS PERKS
    -------------------------------------------------------------------- */

    access,

    ...pair(
      "accessMemberIdentifier",
      "access_member_identifier",
      access.memberIdentifier
    ),

    ...pair(
      "accessMemberStatus",
      "access_member_status",
      access.memberStatus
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

    /* --------------------------------------------------------------------
       CARD AND REWARDS
    -------------------------------------------------------------------- */

    card,

    ...pair(
      "cardReady",
      "card_ready",
      card.ready
    ),

    allowance,

    ...pair(
      "growthPool",
      "growth_pool",
      growthPool
    ),

    /* --------------------------------------------------------------------
       EMAIL VERIFICATION
    -------------------------------------------------------------------- */

    ...pair(
      "emailVerified",
      "email_verified",
      bool(row.email_verified)
    ),

    ...pair(
      "emailVerifiedAt",
      "email_verified_at",
      date(row.email_verified_at)
    ),

    /* --------------------------------------------------------------------
       DATES
    -------------------------------------------------------------------- */

    ...pair(
      "createdAt",
      "created_at",
      date(row.created_at)
    ),

    joinedAt:
      date(row.created_at),

    ...pair(
      "updatedAt",
      "updated_at",
      date(row.updated_at)
    ),

    role: "member",

    /* --------------------------------------------------------------------
       TESTING ACCOUNT
    -------------------------------------------------------------------- */

    simulated:
      Boolean(simulation),

    ...(
      simulation
        ? {
            scenarioId:
              simulation.scenarioId,

            simulationOnly: true,

            simulatedMembershipStatus:
              simulation.member.benefitsActive
                ? "active"
                : simulation.member.missedPeriods.length
                  ? "suspended"
                  : "pending",

            simulatedEarnings:
              simulation.earnings
          }
        : {}
    )
  };
}

/* ==========================================================================
   USER RESPONSE
============================================================================ */

function userState(member) {
  return {
    id: member.id,

    email: member.email,

    role: "member",

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    entitlements:
      member.entitlements,

    user_metadata: {
      full_name:
        member.fullName,

      first_name:
        member.firstName,

      last_name:
        member.lastName,

      status:
        member.status,

      payment_status:
        member.paymentStatus,

      membership_status:
        member.membershipStatus,

      member_status:
        member.memberStatus,

      requires_payment:
        member.requiresPayment,

      portal_access:
        member.portalAccess,

      signup_id:
        member.id,

      member_id:
        member.id,

      portal_user_id:
        member.portalUserId,

      access_member_identifier:
        member.accessMemberIdentifier,

      access_member_status:
        member.accessMemberStatus,

      access_perks_ready:
        member.accessPerksReady,

      card_ready:
        member.cardReady,

      simulated:
        member.simulated
    },

    app_metadata: {
      provider: "cardleo-signups",
      role: "member"
    }
  };
}

/* ==========================================================================
   ACCOUNT READINESS
============================================================================ */

function readiness(member, authenticated) {
  const payment =
    authenticated &&
    member.paymentPaid;

  const membership =
    authenticated &&
    member.active;

  const access =
    authenticated &&
    member.access.ready;

  const card =
    authenticated &&
    member.card.ready;

  return {
    authenticated,

    ...pair(
      "paymentReady",
      "payment_ready",
      payment
    ),

    ...pair(
      "membershipReady",
      "membership_ready",
      membership
    ),

    ...pair(
      "accessReady",
      "access_ready",
      access
    ),

    ...pair(
      "benefitsReady",
      "benefits_ready",
      access
    ),

    ...pair(
      "cardReady",
      "card_ready",
      card
    ),

    ...pair(
      "allowanceReady",
      "allowance_ready",
      authenticated &&
      member.allowance.availableBalanceCents > 0
    ),

    ...pair(
      "fullyReady",
      "fully_ready",
      payment &&
      membership &&
      access
    )
  };
}

/* ==========================================================================
   AUTHENTICATION RESPONSE
============================================================================ */

function response(
  res,
  member,
  row,
  context,
  now,
  simulation = null
) {
  const authenticated =
    member.portalAccess;

  const review =
    member.founderReviewRequired &&
    context.entitlements.canAccessPortal;

  const redirect =
    authenticated
      ? member.portalLoginUrl
      : review
        ? "/founders.html"
        : member.requiresPayment
          ? "/signup.html?status=payment_required"
          : "/login.html";

  const expires =
    context.authenticationSource ===
      "saved_member_session"
      ? Math.floor(
          Date.parse(row.session_expires_at) / 1000
        )
      : null;

  const remaining =
    expires
      ? Math.max(
          0,
          expires - Math.floor(now() / 1000)
        )
      : 0;

  const access =
    member.access;

  return ok(
    res,

    {
      authenticated:
        authenticated || review,

      role:
        authenticated || review
          ? "member"
          : "",

      member,

      user:
        authenticated
          ? userState(member)
          : null,

      profile: member,

      entitlements:
        member.entitlements,

      membershipType:
        member.membershipType,

      isLifetimeFounder:
        member.isLifetimeFounder,

      status:
        member.status,

      payment_status:
        member.paymentStatus,

      membership_status:
        member.membershipStatus,

      member_status:
        member.memberStatus,

      ...pair(
        "portalAccess",
        "portal_access",
        authenticated
      ),

      ...pair(
        "requiresPayment",
        "requires_payment",
        member.requiresPayment
      ),

      ...pair(
        "paymentRequired",
        "payment_required",
        member.requiresPayment
      ),

      founderReviewRequired:
        review,

      access,

      accessPerks: {
        ...access,
        portal_url: LINKS.benefits
      },

      benefits: {
        ready: access.ready,

        access_perks_ready:
          access.ready,

        benefits_ready:
          access.ready,

        href:
          LINKS.benefits
      },

      card:
        member.card,

      ...pair(
        "cardReady",
        "card_ready",
        member.cardReady
      ),

      allowance:
        member.allowance,

      ...pair(
        "growthPool",
        "growth_pool",
        member.growthPool
      ),

      readiness:
        readiness(member, authenticated),

      session:
        authenticated
          ? {
              provider:
                "cardleo-signups",

              token_type:
                "custom",

              remember:
                false,

              ...pair(
                "expiresAt",
                "expires_at",
                expires
              ),

              ...pair(
                "expiresIn",
                "expires_in",
                remaining
              )
            }
          : null,

      links:
        LINKS,

      redirectTo:
        redirect,

      fetchedAt:
        new Date(now()).toISOString(),

      simulated:
        Boolean(simulation),

      ...(
        simulation
          ? {
              scenarioId:
                simulation.scenarioId,

              simulationOnly: true,

              simulation
            }
          : {}
      )
    },

    authenticated
      ? "Session active."
      : review
        ? "Your founder membership requires review."
        : member.requiresPayment
          ? "Membership payment is required before portal access."
          : "Your account is not active.",

    {
      redirectTo: redirect
    }
  );
}

/* ==========================================================================
   CLEAR INVALID SESSION
============================================================================ */

function clearSession(res) {
  try {
    clearAuthCookies(res);
  } catch {
    // Continue clearing compatibility cookies.
  }

  const existing =
    res.getHeader("Set-Cookie");

  const cookies =
    existing
      ? (
          Array.isArray(existing)
            ? existing
            : [existing]
        )
      : [];

  const expired = [
    "cardleo_session",
    "cardleo_session_token",
    "cardleo_auth"
  ].map(
    name =>
      `${name}=; Path=/; Max-Age=0; ` +
      "HttpOnly; Secure; SameSite=Lax"
  );

  res.setHeader(
    "Set-Cookie",
    [
      ...cookies,
      ...expired
    ]
  );
}

/* ==========================================================================
   OPTIONAL LEGACY DATABASE TABLES
============================================================================ */

async function optional(query) {
  const result = await (
    typeof query.abortSignal === "function"
      ? query.abortSignal(
          AbortSignal.timeout(8000)
        )
      : query
  );

  if (result.error) {
    if (
      [
        "42P01",
        "42703",
        "PGRST204",
        "PGRST205"
      ].includes(result.error.code)
    ) {
      return {
        row: null,
        available: false
      };
    }

    unavailable();
  }

  return {
    row: result.data || null,
    available: true
  };
}

/* ==========================================================================
   AUTH ME HANDLER
============================================================================ */

export function createAuthMeHandler({
  env = process.env,

  client = null,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  authenticate = null,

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
      res.setHeader(
        "Allow",
        "GET"
      );

      return methodNotAllowed(
        res,

        ["GET"],

        "Method not allowed. Use GET."
      );
    }

    try {
      logRequestStart(req, {
        scope: "auth_me"
      });

      /* ==================================================================
         TESTING CENTER MEMBER SESSION
      ================================================================== */

      const testing =
        await getTestingMemberView(req, {
          env,
          verifyTesting,
          now
        });

      if (testing) {
        const {
          row,
          context,
          view
        } = testing;

        const member = memberState(
          row,

          context.entitlements,

          {
            access:
              accessState(null, false),

            card:
              cardState(null),

            allowance:
              allowanceState(null, null),

            growthPool:
              poolState(null),

            simulation:
              view
          }
        );

        return response(
          res,
          member,
          row,
          context,
          now,
          view
        );
      }

      /* ==================================================================
         REGULAR MEMBER SESSION
      ================================================================== */

      const db =
        client ||
        await getClient();

      const authenticateMember =
        authenticate ||
        createMemberEntitlements({
          env,

          getClient:
            async () => db,

          now
        }).getAuthenticatedMember;

      const context =
        await authenticateMember(req);

      if (
        !UUID.test(context?.member?.id || "") ||
        !context.entitlements
      ) {
        fail(
          401,

          "MEMBER_LOGIN_REQUIRED",

          "Please sign in again."
        );
      }

      /* ------------------------------------------------------------------
         RETRIEVE VERIFIED MEMBER
      ------------------------------------------------------------------ */

      const row = await read(
        db
          .from("signups")
          .select("*")
          .eq("id", context.member.id)
          .limit(1)
          .maybeSingle()
      );

      if (row?.id !== context.member.id) {
        unavailable();
      }

      if (synthetic(row)) {
        restricted();
      }

      /* ------------------------------------------------------------------
         VERIFY CONSISTENT MEMBER STATUS
      ------------------------------------------------------------------ */

      for (
        const key of [
          "status",
          "payment_status",
          "membership_status"
        ]
      ) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          fail(
            503,

            "MEMBER_SNAPSHOT_CHANGED",

            "Your membership changed. Please try again."
          );
        }
      }

      const entitlements =
        context.entitlements;

      const active =
        entitlements.membershipActive === true &&
        entitlements.canAccessPortal === true &&
        !blocked(row);

      let cardRow = null;

      let allowanceRow = null;

      let poolRow = null;

      /* ==================================================================
         LOAD ACTIVE MEMBER SERVICES
      ================================================================== */

      if (active) {
        const [card, pool] =
          await Promise.all([
            optional(
              db
                .from("member_cards")
                .select("*")
                .eq("member_id", row.id)
                .limit(1)
                .maybeSingle()
            ),

            optional(
              db
                .from("growth_pool_transactions")
                .select("*")
                .eq("growth_pool_id", 1)
                .eq("member_id", row.id)
                .eq(
                  "transaction_type",
                  "member_activation"
                )
                .in(
                  "status",
                  [
                    "completed",
                    "paid",
                    "succeeded"
                  ]
                )
                .order(
                  "created_at",
                  {
                    ascending: true
                  }
                )
                .limit(1)
                .maybeSingle()
            )
          ]);

        cardRow =
          card.row;

        poolRow =
          pool.row;

        for (
          const table of [
            "member_allowances",
            "member_allowance"
          ]
        ) {
          const result =
            await optional(
              db
                .from(table)
                .select("*")
                .eq("member_id", row.id)
                .limit(1)
                .maybeSingle()
            );

          if (result.available) {
            allowanceRow =
              result.row;

            break;
          }
        }
      }

      /* ==================================================================
         BUILD MEMBER RESPONSE
      ================================================================== */

      const card =
        cardState(cardRow);

      const member = memberState(
        row,

        entitlements,

        {
          access:
            accessState(row, active),

          card,

          allowance:
            allowanceState(
              allowanceRow,
              card
            ),

          growthPool:
            poolState(poolRow)
        }
      );

      /* ------------------------------------------------------------------
         ACCOUNT RESTRICTIONS
      ------------------------------------------------------------------ */

      if (
        blocked(row) ||
        entitlements.canAccessPortal !== true
      ) {
        clearSession(res);
      }

      /* ------------------------------------------------------------------
         SUCCESS
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope: "auth_me",

        memberId:
          row.id
      });

      return response(
        res,
        member,
        row,
        context,
        now
      );
    } catch (error) {
      /* ==================================================================
         ERROR HANDLING
      ================================================================== */

      const recognized =
        error instanceof TestingConfigurationError ||
        error instanceof MemberAccessError;

      const code =
        recognized
          ? error.code
          : "MEMBER_ACCESS_UNAVAILABLE";

      const http =
        recognized
          ? error.status
          : 503;

      if (
        http === 401 ||
        http === 403
      ) {
        clearSession(res);
      }

      logRequestError(
        req,

        new Error(code),

        {
          scope: "auth_me"
        }
      );

      if (
        ![401, 403, 503].includes(http)
      ) {
        return serverError(
          res,

          "Unable to verify your membership right now."
        );
      }

      return res.status(http).json({
        success: false,

        ok: false,

        authenticated: false,

        code,

        message:
          http === 401
            ? "Please sign in to your Card Leo account."
            : http === 403
              ? "Your account does not allow this request."
              : "Unable to verify your membership right now. Please try again."
      });
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createAuthMeHandler();