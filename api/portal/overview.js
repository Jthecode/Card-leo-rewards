/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 134 — api/portal/overview.js
 * ============================================================================
 *
 * MEMBER DASHBOARD API
 *
 * GET /api/portal/overview
 *
 * Supports:
 *
 * - Regular memberships
 * - Lifetime founder memberships
 * - Testing Center accounts
 * - Direct referral counts
 * - Second-level referral counts
 * - Simulated commissions
 * - Recruitment bonuses
 * - Founder pool rewards
 * - Membership payment history
 * - Recent account activity
 * - Access Perks readiness
 * - Onboarding
 * - Member preferences
 * - Account security
 *
 * ============================================================================
 */

import {
  createMemberEntitlements
} from "../../lib/member-entitlements.js";

import {
  getTestingMemberView
} from "../auth/me.js";

import {
  requireTestingEnvironment
} from "../../lib/testing-config.js";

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
   CONSTANTS
============================================================================ */

const PATH =
  "/portal/index.html";

const TIMEZONE =
  "America/New_York";

const INACTIVE = new Set([
  "inactive",
  "disabled",
  "suspended",
  "paused",
  "denied",
  "closed",
  "cancelled",
  "canceled",
  "blocked",
  "banned",
  "rejected",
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

const FEATURE_DEFAULTS = Object.freeze({
  rewards_enabled: true,
  referrals_enabled: true,
  support_enabled: true,
  benefits_enabled: true,
  access_perks_enabled: true
});

/* ==========================================================================
   NORMALIZATION
============================================================================ */

const isObject = value =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value);

const text = value =>
  String(value ?? "").trim();

const status = value =>
  text(value).toLowerCase();

const money = value =>
  Number.isFinite(Number(value))
    ? Number(Number(value).toFixed(2))
    : 0;

const dollars = value =>
  money(value / 100);

const pair = (key, snake, value) => ({
  [key]: value,
  [snake]: value
});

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

const safeDate = value =>
  value &&
  Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;

const missing = error =>
  [
    "42P01",
    "42703",
    "PGRST204",
    "PGRST205"
  ].includes(error?.code);

/* ==========================================================================
   ERROR HANDLING
============================================================================ */

function fail(http, code) {
  throw Object.assign(
    new Error(code),
    {
      status: http,
      code
    }
  );
}

/* ==========================================================================
   SENSITIVE DATA REDACTION
============================================================================ */

function redact(value) {
  if (Array.isArray(value)) {
    return value.map(redact);
  }

  if (!isObject(value)) {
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

  if (
    entitlements.membershipType === "founder"
  ) {
    return (
      entitlements.isLifetimeFounder === true
    );
  }

  const states = [
    row.status,
    row.payment_status,
    row.membership_status,
    row.approval_status
  ].map(status);

  return (
    !states.some(
      value => INACTIVE.has(value)
    ) &&
    states.some(
      value => ACTIVE.has(value)
    )
  );
}

/* ==========================================================================
   SAFE PORTAL PATH
============================================================================ */

function portalPath(value) {
  const raw = text(value);

  if (
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    /[\\\r\n]/.test(raw)
  ) {
    return PATH;
  }

  try {
    const url = new URL(
      raw,
      "https://cardleorewards.local"
    );

    return (
      url.origin ===
        "https://cardleorewards.local" &&
      (
        url.pathname === "/portal" ||
        url.pathname.startsWith("/portal/")
      )
    )
      ? url.pathname + url.search + url.hash
      : PATH;
  } catch {
    return PATH;
  }
}

/* ==========================================================================
   ACCESS PERKS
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
      "SUSPEND",
      "SUSPENDED"
    ].includes(memberStatus.toUpperCase()) &&
    (
      typeof row.access_perks_ready === "boolean"
        ? row.access_perks_ready
        : memberStatus.toUpperCase() === "OPEN"
    );

  return {
    member_identifier:
      identifier,

    member_customer_identifier:
      identifier,

    member_status:
      memberStatus,

    status:
      memberStatus,

    synced_at:
      row.access_synced_at || null,

    suspended_at:
      row.access_suspended_at || null,

    sync_error:
      row.access_sync_error
        ? "Access member synchronization needs review."
        : "",

    perks_ready:
      ready,

    benefits_ready:
      ready,

    ready
  };
}

/* ==========================================================================
   MEMBER PROFILE
============================================================================ */

function memberPayload(
  row,
  entitlements,
  active,
  access,
  simulation = null
) {
  const type =
    simulation?.member.membershipType ||
    entitlements.membershipType;

  const founder =
    !simulation &&
    entitlements.isLifetimeFounder === true &&
    active;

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

  const membershipStatus =
    active
      ? "active"
      : status(row.membership_status);

  const approvalStatus =
    active
      ? "approved"
      : status(row.approval_status);

  const paymentStatus =
    founder
      ? "paid"
      : status(row.payment_status);

  const portalAccess =
    active || Boolean(simulation);

  return {
    /* --------------------------------------------------------------------
       MEMBER IDENTIFICATION
    -------------------------------------------------------------------- */

    id: row.id,

    signupId: row.id,

    signup_id: row.id,

    memberId: row.id,

    member_id: row.id,

    ...pair(
      "portalUserId",
      "portal_user_id",
      row.portal_user_id || null
    ),

    email:
      row.email || null,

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

    name:
      fullName,

    phone:
      text(row.phone),

    city:
      text(row.city),

    state:
      founder
        ? entitlements.founderState
        : text(row.state),

    interest:
      text(row.interest),

    goals:
      text(row.goals),

    /* --------------------------------------------------------------------
       MEMBERSHIP STATUS
    -------------------------------------------------------------------- */

    status:
      active
        ? "active"
        : status(row.status) || "pending",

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
      approvalStatus
    ),

    memberStatus:
      active
        ? "active"
        : status(row.status) || "pending",

    tier,

    tierLabel:
      title(tier),

    /* --------------------------------------------------------------------
       REFERRALS
    -------------------------------------------------------------------- */

    ...pair(
      "referralCode",
      "referral_code",
      text(row.referral_code)
    ),

    /* --------------------------------------------------------------------
       PORTAL ACCESS
    -------------------------------------------------------------------- */

    ...pair(
      "portalLoginUrl",
      "portal_login_url",
      portalPath(row.portal_login_url)
    ),

    ...pair(
      "portalAccess",
      "portal_access",
      portalAccess
    ),

    ...pair(
      "accessLevel",
      "access_level",
      "member"
    ),

    entitlements:
      simulation
        ? null
        : entitlements,

    /* --------------------------------------------------------------------
       FOUNDERS PROGRAM
    -------------------------------------------------------------------- */

    ...pair(
      "membershipType",
      "membership_type",
      type
    ),

    ...pair(
      "isLifetimeFounder",
      "is_lifetime_founder",
      founder
    ),

    founderState:
      founder
        ? entitlements.founderState
        : null,

    founderSeatNumber:
      founder
        ? entitlements.founderSeatNumber
        : null,

    /* --------------------------------------------------------------------
       MEMBERSHIP BILLING
    -------------------------------------------------------------------- */

    ...pair(
      "activationFeeAmount",
      "activation_fee_amount",
      type === "founder"
        ? 0
        : 25
    ),

    ...pair(
      "monthlyFeeAmount",
      "monthly_fee_amount",
      type === "founder"
        ? 0
        : 20
    ),

    ...pair(
      "billingDay",
      "billing_day",
      type === "founder"
        ? null
        : 10
    ),

    /* --------------------------------------------------------------------
       STRIPE
    -------------------------------------------------------------------- */

    ...pair(
      "stripeCustomerId",
      "stripe_customer_id",
      simulation
        ? ""
        : text(row.stripe_customer_id)
    ),

    ...pair(
      "stripeSubscriptionId",
      "stripe_subscription_id",
      simulation
        ? ""
        : text(row.stripe_subscription_id)
    ),

    ...pair(
      "stripeCheckoutSessionId",
      "stripe_checkout_session_id",
      simulation
        ? ""
        : text(row.stripe_checkout_session_id)
    ),

    /* --------------------------------------------------------------------
       ACCESS PERKS
    -------------------------------------------------------------------- */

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
      access.perks_ready
    ),

    ...pair(
      "benefitsReady",
      "benefits_ready",
      access.ready
    ),

    /* --------------------------------------------------------------------
       EMAIL AND ACCOUNT DATES
    -------------------------------------------------------------------- */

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

    active,

    /* --------------------------------------------------------------------
       TESTING CENTER
    -------------------------------------------------------------------- */

    simulated:
      Boolean(simulation),

    ...(
      simulation
        ? {
            scenarioId:
              simulation.scenarioId,

            simulationOnly:
              true,

            simulatedMembershipStatus:
              simulation.member.benefitsActive
                ? "active"
                : simulation.member.missedPeriods.length
                  ? "suspended"
                  : "pending"
          }
        : {}
    )
  };
}

/* ==========================================================================
   DEFAULT MEMBER ONBOARDING
============================================================================ */

function defaultOnboarding(row, activated) {
  const profile = Boolean(
    text(row.first_name) &&
    text(row.last_name) &&
    text(row.email) &&
    text(row.phone)
  );

  const verified = Boolean(
    row.email_verified ||
    row.email_verified_at
  );

  const percent =
    (profile ? 40 : 0) +
    (verified ? 30 : 0) +
    (activated ? 30 : 0);

  return {
    signup_id:
      row.id,

    member_id:
      row.id,

    accepted_terms:
      Boolean(row.agreed),

    accepted_privacy:
      Boolean(row.agreed),

    profile_completed:
      profile,

    email_verified:
      verified,

    first_login_completed:
      true,

    rewards_activated:
      activated,

    onboarding_percent:
      percent,

    onboarding_status:
      percent === 100
        ? "complete"
        : "in_progress"
  };
}

/* ==========================================================================
   DEFAULT REWARD ACCOUNT
============================================================================ */

function defaultRewards(row, active) {
  return {
    signup_id:
      row.id,

    member_id:
      row.id,

    account_status:
      active
        ? "active"
        : "pending",

    total_cardleo_allocated: 0,

    total_direct_referral_earned: 0,

    total_override_earned: 0,

    company_building_pending: 0,

    company_building_released: 0,

    company_building_forfeited: 0,

    total_member_revenue_processed: 0,

    total_rewards_earned: 0,

    total_rewards_paid: 0,

    last_membership_paid_at: null,

    last_direct_referral_at: null,

    last_override_at: null,

    last_company_building_release_at: null
  };
}

/* ==========================================================================
   DASHBOARD STATISTICS
============================================================================ */

function statsFor(
  onboarding,
  rewards,
  activity
) {
  return {
    onboardingPercent:
      Number(
        onboarding.onboarding_percent || 0
      ),

    totalRewardsEarned:
      money(
        rewards.total_rewards_earned
      ),

    totalRewardsPaid:
      money(
        rewards.total_rewards_paid
      ),

    companyBuildingPending:
      money(
        rewards.company_building_pending
      ),

    companyBuildingReleased:
      money(
        rewards.company_building_released
      ),

    directReferralEarned:
      money(
        rewards.total_direct_referral_earned
      ),

    overrideEarned:
      money(
        rewards.total_override_earned
      ),

    recentActivityCount:
      activity.length
  };
}

/* ==========================================================================
   RECENT ACTIVITY
============================================================================ */

function recent(items) {
  return items
    .sort(
      (a, b) =>
        (Date.parse(b.occurredAt) || 0) -
        (Date.parse(a.occurredAt) || 0)
    )
    .slice(0, 8);
}

/* ==========================================================================
   ACTIVITY ITEM
============================================================================ */

function activityItem(
  id,
  source,
  category,
  type,
  label,
  description,
  state,
  time,
  metadata = {}
) {
  return {
    id,

    source,

    category,

    type,

    title:
      label,

    description,

    status:
      state,

    badge:
      title(category),

    occurredAt:
      safeDate(time),

    createdAt:
      safeDate(time),

    metadata
  };
}

/* ==========================================================================
   ACCOUNT ACTIVITY
============================================================================ */

function accountActivity(row) {
  const items = [];

  const metadata = {
    memberId: row.id,
    email: row.email
  };

  if (row.created_at) {
    items.push(
      activityItem(
        `account_created:${row.id}`,

        "signups",

        "account",

        "account_created",

        "Account Created",

        "Your Card Leo Rewards account was created.",

        row.status,

        row.created_at,

        metadata
      )
    );
  }

  if (row.access_synced_at) {
    items.push(
      activityItem(
        `access_synced:${row.id}`,

        "access_amt",

        "benefits",

        "access_synced",

        "Access Perks Sync Updated",

        "Your Access Perks member record was updated.",

        row.access_member_status,

        row.access_synced_at,

        {
          accessMemberIdentifier:
            row.access_member_identifier || "",

          accessMemberStatus:
            row.access_member_status || ""
        }
      )
    );
  }

  if (row.email_verified_at) {
    items.push(
      activityItem(
        `email_verified:${row.id}`,

        "signups",

        "account",

        "email_verified",

        "Email Verified",

        "Your email address was verified.",

        "verified",

        row.email_verified_at,

        metadata
      )
    );
  }

  if (
    row.updated_at &&
    row.updated_at !== row.created_at
  ) {
    items.push(
      activityItem(
        `account_updated:${row.id}`,

        "signups",

        "account",

        "account_updated",

        "Account Updated",

        "Your account information was updated.",

        row.status,

        row.updated_at,

        {
          memberId: row.id
        }
      )
    );
  }

  return items;
}

/* ==========================================================================
   DATABASE ACTIVITY MAPPING
============================================================================ */

function mapActivity(row) {
  const type =
    row.activity_type ||
    row.type ||
    "account_activity";

  return {
    id:
      `member_activity:${row.id}`,

    source:
      "member_activity",

    category:
      row.category || "account",

    type,

    title:
      row.title || title(type),

    description:
      row.description || null,

    status:
      row.status || null,

    badge:
      row.badge ||
      title(row.category || "Activity"),

    occurredAt:
      safeDate(
        row.occurred_at ||
        row.created_at
      ),

    createdAt:
      safeDate(row.created_at),

    metadata:
      redact(row.metadata || {})
  };
}

/* ==========================================================================
   DASHBOARD QUICK ACTIONS
============================================================================ */

function quickActions(
  member,
  access,
  simulated
) {
  return [
    {
      id:
        "view_benefits",

      label:
        access.ready
          ? "Open Benefits"
          : "View Benefits",

      href:
        "/portal/benefits.html",

      icon:
        "rewards",

      enabled:
        member.portalAccess &&
        !simulated,

      status:
        simulated
          ? "simulation"
          : access.ready
            ? "active"
            : "syncing"
    },

    {
      id:
        "activity",

      label:
        "View Activity",

      href:
        "/portal/activity.html",

      icon:
        "activity",

      enabled:
        true
    },

    {
      id:
        "settings",

      label:
        "Account Settings",

      href:
        "/portal/settings.html",

      icon:
        "settings",

      enabled:
        !simulated
    },

    {
      id:
        "referrals",

      label:
        "Referral Tools",

      href:
        "/portal/leaderboard.html",

      icon:
        "referrals",

      enabled:
        true
    },

    {
      id:
        "support",

      label:
        "Contact Support",

      href:
        "/portal/support.html",

      icon:
        "support",

      enabled:
        !simulated
    }
  ];
}

/* ==========================================================================
   DASHBOARD ALERTS
============================================================================ */

function alertsFor(
  row,
  onboarding,
  access,
  simulated
) {
  if (simulated) {
    return [
      {
        id:
          "testing_mode",

        type:
          "info",

        title:
          "Testing account",

        message:
          "Amounts shown are simulated. Real payments and provider benefits are disabled for this scenario."
      }
    ];
  }

  const alerts = [];

  if (
    !row.email_verified &&
    !row.email_verified_at
  ) {
    alerts.push({
      id:
        "verify_email",

      type:
        "warning",

      title:
        "Verify your email",

      message:
        "Verify your email address to complete your account setup.",

      actionLabel:
        "Resend Verification",

      actionHref:
        "/forgot-password.html"
    });
  }

  if (
    Number(
      onboarding.onboarding_percent || 0
    ) < 100
  ) {
    alerts.push({
      id:
        "complete_onboarding",

      type:
        "info",

      title:
        "Finish onboarding",

      message:
        "Complete your profile and account setup to unlock more benefits.",

      actionLabel:
        "Go to Settings",

      actionHref:
        "/portal/settings.html"
    });
  }

  if (!access.ready) {
    alerts.push({
      id:
        "access_perks_sync",

      type:
        access.sync_error
          ? "warning"
          : "info",

      title:
        access.sync_error
          ? "Access Perks sync pending"
          : "Access Perks is being connected",

      message:
        "Your membership is active. Access Perks will show as active once your member record syncs.",

      actionLabel:
        "View Benefits",

      actionHref:
        "/portal/benefits.html"
    });
  }

  return alerts;
}

/* ==========================================================================
   COMPLETE PORTAL PAYLOAD
============================================================================ */

function buildPayload({
  row,
  member,
  access,
  onboarding,
  rewards,
  featureFlags,
  activity,
  simulation = null,
  simulationStats = null
}) {
  const simulated =
    Boolean(simulation);

  const settings =
    !simulated &&
    isObject(row.portal_settings)
      ? row.portal_settings
      : {};

  const preferences =
    settings.preferences || {};

  const security =
    settings.security || {};

  const support =
    settings.support || {};

  const stats =
    statsFor(
      onboarding,
      rewards,
      activity
    );

  const alerts =
    alertsFor(
      row,
      onboarding,
      access,
      simulated
    );

  return {
    /* --------------------------------------------------------------------
       AUTHENTICATION
    -------------------------------------------------------------------- */

    authenticated:
      true,

    simulated,

    simulationOnly:
      simulated,

    entitlements:
      member.entitlements,

    membershipType:
      member.membershipType,

    isLifetimeFounder:
      member.isLifetimeFounder,

    member,

    profile:
      member,

    /* --------------------------------------------------------------------
       USER
    -------------------------------------------------------------------- */

    user: {
      id:
        member.id,

      email:
        member.email,

      role:
        "member",

      user_metadata: {
        membershipType:
          member.membershipType,

        isLifetimeFounder:
          member.isLifetimeFounder,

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

        approval_status:
          member.approvalStatus,

        access_member_identifier:
          access.member_identifier,

        access_member_status:
          access.member_status,

        access_perks_ready:
          access.ready,

        simulated
      }
    },

    /* --------------------------------------------------------------------
       ACCESS PERKS AND BENEFITS
    -------------------------------------------------------------------- */

    access,

    benefits: {
      enabled:
        featureFlags.benefits_enabled !== false,

      access_perks_enabled:
        featureFlags.access_perks_enabled !== false,

      ready:
        access.ready,

      status:
        access.member_status,

      member_identifier:
        access.member_identifier,

      synced_at:
        access.synced_at,

      sync_error:
        access.sync_error,

      portal_url:
        "/portal/benefits.html"
    },

    /* --------------------------------------------------------------------
       MEMBER DASHBOARD
    -------------------------------------------------------------------- */

    overview: {
      member,

      access,

      benefits: {
        ready:
          access.ready,

        status:
          access.member_status,

        href:
          "/portal/benefits.html"
      },

      stats,

      alerts,

      quickActions:
        quickActions(
          member,
          access,
          simulated
        ),

      recentActivity:
        activity,

      timezone:
        TIMEZONE,

      ...(
        simulated
          ? {
              simulated:
                true,

              simulationStats
            }
          : {}
      )
    },

    /* --------------------------------------------------------------------
       PORTAL NAVIGATION
    -------------------------------------------------------------------- */

    portal: {
      access:
        member.portalAccess,

      path:
        PATH,

      loginUrl:
        member.portalLoginUrl,

      accessLevel:
        member.accessLevel
    },

    /* --------------------------------------------------------------------
       REWARDS AND ONBOARDING
    -------------------------------------------------------------------- */

    onboarding,

    rewardAccount:
      rewards,

    featureFlags,

    /* --------------------------------------------------------------------
       MEMBER PREFERENCES
    -------------------------------------------------------------------- */

    preferences: {
      emailNotifications:
        preferences.emailNotifications ?? true,

      smsNotifications:
        preferences.smsNotifications ?? false,

      productUpdates:
        preferences.productUpdates ?? true,

      marketingEmails:
        preferences.marketingEmails ?? true,

      rewardAlerts:
        preferences.rewardAlerts ?? true,

      securityAlerts:
        preferences.securityAlerts ?? true,

      theme:
        preferences.theme || "dark"
    },

    /* --------------------------------------------------------------------
       ACCOUNT SECURITY
    -------------------------------------------------------------------- */

    security: {
      emailVerified:
        security.emailVerified ??
        Boolean(
          row.email_verified ||
          row.email_verified_at
        ),

      twoFactorEnabled:
        security.twoFactorEnabled ?? false,

      passwordLastChangedAt:
        security.passwordLastChangedAt || null,

      changePasswordEndpoint:
        "/api/portal/change-password",

      sessionsEndpoint:
        "/api/portal/sessions",

      settingsEndpoint:
        "/api/portal/settings"
    },

    /* --------------------------------------------------------------------
       SUPPORT
    -------------------------------------------------------------------- */

    support: {
      email:
        support.email ||
        "support@cardleorewards.com",

      phone:
        support.phone || "",

      hours:
        support.hours ||
        "Mon–Fri, 9:00 AM–6:00 PM",

      endpoint:
        "/api/contact"
    },

    /* --------------------------------------------------------------------
       SESSIONS
    -------------------------------------------------------------------- */

    sessions:
      !simulated &&
      Array.isArray(row.portal_sessions)
        ? redact(row.portal_sessions)
        : [],

    /* --------------------------------------------------------------------
       ACCOUNT SUMMARY
    -------------------------------------------------------------------- */

    summary: {
      memberId:
        member.id,

      profileId:
        member.id,

      memberName:
        member.fullName,

      membershipType:
        member.membershipType,

      isLifetimeFounder:
        member.isLifetimeFounder,

      founderState:
        member.founderState,

      founderSeatNumber:
        member.founderSeatNumber,

      activationFeeAmount:
        member.activationFeeAmount,

      monthlyFeeAmount:
        member.monthlyFeeAmount,

      billingDay:
        member.billingDay,

      poolPayoutIntervalMonths:
        3,

      email:
        member.email,

      status:
        member.status,

      payment_status:
        member.paymentStatus,

      membership_status:
        member.membershipStatus,

      approval_status:
        member.approvalStatus,

      memberStatus:
        member.memberStatus,

      tier:
        member.tier,

      tierLabel:
        member.tierLabel,

      portalAccess:
        member.portalAccess,

      accessMemberIdentifier:
        access.member_identifier,

      accessMemberStatus:
        access.member_status,

      accessPerksReady:
        access.ready,

      benefitsReady:
        access.ready,

      timezone:
        TIMEZONE,

      ...(
        simulated
          ? {
              simulated:
                true,

              simulationStats
            }
          : {}
      )
    },

    /* --------------------------------------------------------------------
       TESTING CENTER SCENARIO DATA
    -------------------------------------------------------------------- */

    ...(
      simulated
        ? {
            scenarioId:
              simulation.scenarioId,

            simulation,

            simulationStats,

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
   TESTING CENTER DASHBOARD

   Financial information is retrieved from the authenticated member's
   registered testing scenario.
============================================================================ */

function testingPayload({
  row,
  context,
  view
}) {
  const earnings =
    view.earnings;

  const access =
    accessPayload({}, false);

  const member =
    memberPayload(
      row,
      context.entitlements,
      false,
      access,
      view
    );

  const onboarding =
    defaultOnboarding(
      row,
      false
    );

  const rewards = {
    ...defaultRewards(row, false),

    simulated:
      true
  };

  /* ------------------------------------------------------------------------
     SIMULATED REFERRALS AND EARNINGS
  ------------------------------------------------------------------------ */

  const simulationStats = {
    currency:
      "USD",

    simulated:
      true,

    directReferralCount:
      view.directReferrals.length,

    secondLevelReferralCount:
      view.teamReferrals.length,

    totalReferralCount:
      view.directReferrals.length +
      view.teamReferrals.length,

    qualifyingPersonalRecruits:
      view.member.qualifyingPersonalRecruits,

    activeDirectReferralCount:
      view.directReferrals.filter(
        member => member.benefitsActive
      ).length,

    activeSecondLevelReferralCount:
      view.teamReferrals.filter(
        member => member.benefitsActive
      ).length,

    /* --------------------------------------------------------------------
       RAW AMOUNTS IN CENTS
    -------------------------------------------------------------------- */

    ...earnings,

    /* --------------------------------------------------------------------
       DISPLAY AMOUNTS IN DOLLARS
    -------------------------------------------------------------------- */

    directReferralEarned:
      dollars(earnings.directCents),

    overrideEarned:
      dollars(earnings.secondLevelCents),

    totalRewardsEarned:
      dollars(earnings.lifetimeCents),

    totalRewardsPaid:
      dollars(earnings.paidCents),

    availableRewardsBalance:
      dollars(earnings.availableCents),

    heldRewardsBalance:
      dollars(earnings.heldCents),

    recruitmentBonusEarned:
      dollars(earnings.bonusCents),

    founderPoolAwarded:
      dollars(earnings.founderPoolCents),

    /* --------------------------------------------------------------------
       MEMBERSHIP PAYMENT HISTORY
    -------------------------------------------------------------------- */

    paymentCount:
      view.payments.length,

    missedPeriods:
      view.member.missedPeriods,

    paidPeriods:
      view.member.paidPeriods,

    arrearsCents:
      view.member.arrearsCents
  };

  /* ------------------------------------------------------------------------
     SIMULATED PAYMENT AND REWARD ACTIVITY
  ------------------------------------------------------------------------ */

  const activity = recent([
    ...view.payments.map(
      payment =>
        activityItem(
          `simulation:payment:${payment.paymentId}`,

          "testing-center",

          "payment",

          payment.kind,

          `Simulated ${title(payment.kind)} Payment`,

          "Test membership payment recorded.",

          "simulated",

          payment.paidAt,

          {
            simulated: true,

            amountCents:
              payment.amountCents,

            amount:
              dollars(payment.amountCents),

            periods:
              payment.periods
          }
        )
    ),

    ...view.awards.map(
      award =>
        activityItem(
          `simulation:award:${award.id}`,

          "testing-center",

          "rewards",

          award.kind,

          `Simulated ${title(award.kind)} Reward`,

          "Test reward recorded.",

          award.status,

          award.createdAt,

          {
            simulated:
              true,

            amountCents:
              award.amountCents,

            amount:
              dollars(award.amountCents)
          }
        )
    )
  ]);

  return buildPayload({
    row,

    member,

    access,

    onboarding,

    rewards,

    activity,

    simulation:
      view,

    simulationStats,

    featureFlags: {
      ...FEATURE_DEFAULTS,

      benefits_enabled:
        false,

      access_perks_enabled:
        false,

      support_enabled:
        false
    }
  });
}

/* ==========================================================================
   OPTIONAL MEMBER DATABASE TABLES
============================================================================ */

async function optionalMember(
  client,
  table,
  id,
  list = false
) {
  const columns = [
    "member_id",
    "signup_id",
    "profile_id"
  ];

  for (const column of columns) {
    let query =
      client
        .from(table)
        .select("*")
        .eq(column, id);

    query =
      list
        ? query
            .order(
              "created_at",
              {
                ascending: false
              }
            )
            .limit(8)
        : query.maybeSingle();

    const result =
      await query;

    if (!result.error) {
      return (
        result.data ||
        (list ? [] : null)
      );
    }

    if (!missing(result.error)) {
      throw result.error;
    }
  }

  return list
    ? []
    : null;
}

/* ==========================================================================
   PORTAL FEATURE FLAGS
============================================================================ */

async function features(client) {
  try {
    const result =
      await client
        .from("system_settings")
        .select("value")
        .eq(
          "key",
          "portal.features"
        )
        .maybeSingle();

    if (result.error) {
      return {
        ...FEATURE_DEFAULTS
      };
    }

    return Object.fromEntries(
      Object.keys(FEATURE_DEFAULTS).map(
        key => [
          key,
          result.data?.value?.[key] !== false
        ]
      )
    );
  } catch {
    return {
      ...FEATURE_DEFAULTS
    };
  }
}

/* ==========================================================================
   MAIN OVERVIEW HANDLER
============================================================================ */

export function createOverviewHandler({
  env = process.env,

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
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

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
        scope:
          "portal_overview"
      });

      /* ==================================================================
         TESTING CENTER MEMBER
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

          testingPayload(testing),

          "Testing portal overview loaded."
        );
      }

      /* ==================================================================
         REGULAR MEMBER AUTHENTICATION
      ================================================================== */

      const client =
        await getClient();

      const authenticateMember =
        authenticate ||
        createMemberEntitlements({
          env,

          getClient:
            async () => client,

          now
        }).getAuthenticatedMember;

      const context =
        await authenticateMember(req);

      const entitlement =
        context?.entitlements;

      /* ------------------------------------------------------------------
         VALIDATE MEMBER ENTITLEMENTS
      ------------------------------------------------------------------ */

      const requiredBooleanFields = [
        "membershipActive",
        "canAccessPortal",
        "canUseBenefits",
        "isLifetimeFounder",
        "requiresMonthlyPayment"
      ];

      if (
        !context?.member?.id ||
        !isObject(entitlement) ||
        ![
          "regular",
          "founder"
        ].includes(entitlement.membershipType) ||
        requiredBooleanFields.some(
          key =>
            typeof entitlement[key] !== "boolean"
        )
      ) {
        fail(
          503,
          "MEMBER_ENTITLEMENTS_UNAVAILABLE"
        );
      }

      /* ------------------------------------------------------------------
         LOAD VERIFIED MEMBER RECORD
      ------------------------------------------------------------------ */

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
        fail(
          503,
          "MEMBER_ACCESS_UNAVAILABLE"
        );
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
        fail(
          403,
          "TESTING_MEMBER_UNAVAILABLE"
        );
      }

      /* ------------------------------------------------------------------
         MEMBERSHIP CONSISTENCY
      ------------------------------------------------------------------ */

      const statusFields = [
        "status",
        "payment_status",
        "membership_status",
        "approval_status",
        "account_status"
      ];

      for (const key of statusFields) {
        if (
          status(row[key]) !==
          status(context.member[key])
        ) {
          fail(
            503,
            "MEMBER_SNAPSHOT_CHANGED"
          );
        }
      }

      const entitlements = {
        ...entitlement,

        payoutEligible:
          null,

        requiresPayoutChecks:
          true
      };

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
          active,
          access
        );

      /* ==================================================================
         INACTIVE MEMBERSHIP
      ================================================================== */

      if (!active) {
        const founder =
          entitlements.membershipType ===
          "founder";

        const requiresPayment =
          !founder &&
          entitlements.canAccessPortal &&
          entitlements.requiresMonthlyPayment &&
          !entitlements.membershipActive;

        return forbidden(
          res,

          founder
            ? "Your founder membership requires review before portal access."
            : "Your account is not currently active.",

          {
            authenticated:
              true,

            member,

            entitlements,

            requires_payment:
              requiresPayment,

            requiresPayment,

            founderReviewRequired:
              founder &&
              entitlements.canAccessPortal,

            redirectTo:
              founder
                ? "/founders.html"
                : "/signup.html?status=payment_required"
          }
        );
      }

      /* ==================================================================
         LOAD MEMBER DASHBOARD DATA
      ================================================================== */

      const [
        featureFlags,
        onboardingOptional,
        rewardsOptional,
        activityRows
      ] = await Promise.all([
        features(client),

        optionalMember(
          client,
          "member_onboarding",
          row.id
        ),

        optionalMember(
          client,
          "reward_accounts",
          row.id
        ),

        optionalMember(
          client,
          "member_activity",
          row.id,
          true
        )
      ]);

      /* ==================================================================
         BUILD MEMBER DASHBOARD
      ================================================================== */

      const payload =
        buildPayload({
          row,

          member,

          access,

          featureFlags,

          onboarding:
            onboardingOptional ||
            defaultOnboarding(row, true),

          rewards:
            rewardsOptional ||
            defaultRewards(row, true),

          activity:
            recent([
              ...activityRows.map(mapActivity),

              ...accountActivity(row)
            ])
        });

      /* ------------------------------------------------------------------
         SUCCESS
      ------------------------------------------------------------------ */

      logRequestSuccess(req, {
        scope:
          "portal_overview",

        memberId:
          row.id
      });

      return ok(
        res,

        payload,

        "Portal overview loaded successfully."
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

          "Please sign in to view your Card Leo overview."
        );
      }

      if (
        [403, 503].includes(http)
      ) {
        return res.status(http).json({
          ok:
            false,

          success:
            false,

          code:
            text(error.code) ||
            "MEMBER_ACCESS_UNAVAILABLE",

          message:
            http === 403
              ? "Your membership does not allow this request."
              : "Unable to verify your membership right now. Please try again."
        });
      }

      logRequestError(
        req,

        {
          code:
            "PORTAL_OVERVIEW_FAILED"
        },

        {
          scope:
            "portal_overview_unexpected"
        }
      );

      return serverError(
        res,

        "We were unable to load the member portal overview."
      );
    }
  };
}

/* ==========================================================================
   DEFAULT EXPORT
============================================================================ */

export default createOverviewHandler();