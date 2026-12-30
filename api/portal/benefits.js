// api/portal/benefits.js
// ============================================================
// CARD LEO REWARDS
// MEMBER BENEFITS API
// FILE 2
// ============================================================
//
// Method: GET
//
// Eat, Play and Shop use the Access Offers API.
//
// Travel uses the separate Travel SDK.
//
// This endpoint does not generate CVT tokens or redirect
// members to the externally hosted Access Deals website.
//
// ============================================================
// IMPORTS
// ============================================================

import {
  getAuthenticatedMember as verifyAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  ok,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError,
  setNoStore,
} from "../../lib/responses.js";

import {
  clearAuthCookies,
} from "../../lib/cookies.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../../lib/logger.js";

import * as defaultAccessOffers
  from "../../lib/access-offers.js";

// ============================================================
// DEFAULT CONFIGURATION
// ============================================================

const DEFAULT_TIMEZONE = "America/New_York";

const DEFAULT_PORTAL_PATH =
  "/portal/index.html";

const DEFAULT_BENEFITS_PATH =
  "/portal/benefits.html";

const ACCESS_OFFERS_ENDPOINT =
  "/api/access/offers";

const ACCESS_OFFER_ENDPOINT =
  "/api/access/offer";

const ACCESS_REDEEM_ENDPOINT =
  "/api/access/redeem-offer";

const ACCESS_SYNC_ENDPOINT =
  "/api/access/sync-member";

const DEFAULT_ACCESS_PAGE_SIZE = 100;
const DEFAULT_ACCESS_MAX_PAGES = 100;

const MAX_ACCESS_PAGE_SIZE = 100;
const MAX_ACCESS_MAX_PAGES = 250;

const MEMBERSHIP_TIERS = [
  "core",
  "silver",
  "gold",
  "platinum",
  "vip",
];

const ACTIVE_STATUSES = new Set([
  "active",
  "approved",
  "invited",
  "paid",
  "current",
  "complete",
  "completed",
  "succeeded",
  "auto_approved",
]);

const PAID_PAYMENT_STATUSES = new Set([
  "paid",
  "active",
  "current",
  "succeeded",
  "complete",
  "completed",
]);

const ACTIVE_MEMBERSHIP_STATUSES = new Set([
  "active",
  "activated",
  "approved",
  "paid",
  "current",
]);

const INACTIVE_STATUSES = new Set([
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
  "payment_failed",
  "terminated",
  "banned",
  "blocked",
]);

const BLOCKED_ACCESS_STATUSES = new Set([
  "SUSPEND",
  "SUSPENDED",
  "CLOSED",
  "INACTIVE",
  "DISABLED",
  "BLOCKED",
  "BANNED",
  "CANCELED",
  "CANCELLED",
  "TERMINATED",
  "DELETED",
  "EXPIRED",
]);

// ============================================================
// DEFAULT FEATURE FLAGS
// ============================================================

const DEFAULT_FEATURE_FLAGS = Object.freeze({
  rewards_enabled: true,
  referrals_enabled: true,
  support_enabled: true,
  benefits_enabled: true,
  access_perks_enabled: true,
  allowance_card_enabled: true,
});

// ============================================================
// CARD LEO INTERNAL BENEFITS
// ============================================================

const BASE_BENEFITS = [
  {
    code: "member_portal",

    title: "Member Portal Access",

    description:
      "Access your Card Leo Rewards dashboard, profile, rewards, benefits and account settings.",

    category: "core",

    tiers: MEMBERSHIP_TIERS,

    badge: "Included",

    featured: true,

    sortOrder: 10,

    href: "/portal/index.html",
  },

  {
    code: "access_perks_lifestyle",

    title: "Card Leo Lifestyle Savings",

    description:
      "Explore restaurants, shopping, entertainment, fitness, groceries and local member discounts.",

    category: "offers",

    tiers: MEMBERSHIP_TIERS,

    badge: "Member Savings",

    featured: true,

    sortOrder: 12,

    href: "/portal/benefits.html",
  },

  {
    code: "allowance_card",

    title: "Card Leo Member Allowance Card",

    description:
      "View your member allowance card, card status and eligible allowance activity.",

    category: "allowance",

    tiers: MEMBERSHIP_TIERS,

    badge: "Member Card",

    featured: true,

    sortOrder: 14,

    href: "/portal/card.html",
  },

  {
    code: "reward_tracking",

    title: "Reward Tracking",

    description:
      "Track your direct referral rewards, team rewards and recorded reward activity.",

    category: "rewards",

    tiers: MEMBERSHIP_TIERS,

    badge: "Included",

    featured: true,

    sortOrder: 20,

    href: "/portal/rewards.html",
  },

  {
    code: "support_access",

    title: "Member Support",

    description:
      "Get assistance with your membership, rewards, benefits and account.",

    category: "support",

    tiers: MEMBERSHIP_TIERS,

    badge: "Included",

    featured: false,

    sortOrder: 30,

    href: "/portal/support.html",
  },

  {
    code: "company_building",

    title: "Growth Pool Tracking",

    description:
      "View eligible growth pool activity separately from your personal member allowance.",

    category: "rewards",

    tiers: MEMBERSHIP_TIERS,

    badge: "Growth Pool",

    featured: true,

    sortOrder: 40,

    href: "/portal/rewards.html",
  },

  {
    code: "referral_access",

    title: "Referral Program Access",

    description:
      "Share your personal referral link and track direct and team referral activity.",

    category: "referrals",

    tiers: MEMBERSHIP_TIERS,

    badge: "Popular",

    featured: true,

    sortOrder: 50,

    href: "/portal/referrals.html",
  },

  {
    code: "priority_support",

    title: "Priority Support Routing",

    description:
      "Priority routing for eligible membership and account support requests.",

    category: "support",

    tiers: [
      "gold",
      "platinum",
      "vip",
    ],

    badge: "Priority",

    featured: true,

    sortOrder: 60,

    href: "/portal/support.html",
  },

  {
    code: "premium_offers",

    title: "Premium Member Offers",

    description:
      "Explore eligible premium partner promotions and member savings.",

    category: "offers",

    tiers: [
      "silver",
      "gold",
      "platinum",
      "vip",
    ],

    badge: "Perk",

    featured: true,

    sortOrder: 70,

    href: "/portal/benefits.html",
  },

  {
    code: "vip_concierge",

    title: "VIP Concierge Access",

    description:
      "Enhanced member assistance for eligible VIP members.",

    category: "vip",

    tiers: ["vip"],

    badge: "VIP",

    featured: true,

    sortOrder: 80,

    href: "/portal/support.html",
  },
];

// ============================================================
// GENERAL HELPERS
// ============================================================

function isObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function normalizeText(value) {
  return String(value ?? "").trim();
}

function normalizeStatus(value) {
  return normalizeText(value).toLowerCase();
}

function upper(value) {
  return normalizeText(value).toUpperCase();
}

function normalizeBoolean(
  value,
  fallback = false
) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    return value !== 0;
  }

  const normalized = normalizeStatus(value);

  if (
    [
      "true",
      "1",
      "yes",
      "y",
      "on",
      "enabled",
    ].includes(normalized)
  ) {
    return true;
  }

  if (
    [
      "false",
      "0",
      "no",
      "n",
      "off",
      "disabled",
    ].includes(normalized)
  ) {
    return false;
  }

  return fallback;
}

function normalizeInteger(
  value,
  fallback = 0
) {
  const parsed = Number.parseInt(
    String(value ?? ""),
    10
  );

  return Number.isFinite(parsed)
    ? parsed
    : fallback;
}

function normalizeNumber(
  value,
  fallback = null
) {
  if (
    value === undefined ||
    value === null ||
    value === ""
  ) {
    return fallback;
  }

  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : fallback;
}

function clamp(value, minimum, maximum) {
  return Math.min(
    Math.max(value, minimum),
    maximum
  );
}

function money(value) {
  const amount = Number(value || 0);

  return Number.isFinite(amount)
    ? Number(amount.toFixed(2))
    : 0;
}

function titleCase(value) {
  return normalizeText(value)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(part =>
      part.charAt(0).toUpperCase() +
      part.slice(1).toLowerCase()
    )
    .join(" ");
}

function normalizeTier(value) {
  const tier = normalizeStatus(value);

  return MEMBERSHIP_TIERS.includes(tier)
    ? tier
    : "core";
}

function getNextTier(tier) {
  const index = MEMBERSHIP_TIERS.indexOf(
    normalizeTier(tier)
  );

  return MEMBERSHIP_TIERS[index + 1] || null;
}

function getDisplayName(member) {
  const fullName = normalizeText(
    member?.full_name
  );

  if (fullName) {
    return fullName;
  }

  const name = [
    member?.first_name,
    member?.last_name,
  ]
    .map(normalizeText)
    .filter(Boolean)
    .join(" ");

  return name || "Card Leo Member";
}

function validIdentifier(value, maximum = 256) {
  if (
    typeof value !== "string" &&
    !Number.isSafeInteger(value)
  ) {
    return false;
  }

  const id = String(value);

  return (
    Boolean(id) &&
    id.length <= maximum &&
    id !== "." &&
    id !== ".." &&
    !/[\s\x00-\x1f\x7f]/.test(id)
  );
}

function createMemberError(
  code,
  message,
  status = 503
) {
  const error = new Error(message);

  error.status = status;
  error.code = code;

  return error;
}

function isMissingOptionalTableOrColumn(error) {
  const code = normalizeText(error?.code);

  return [
    "42P01",
    "42703",
    "PGRST204",
    "PGRST205",
  ].includes(code);
}

// ============================================================
// CREATE MEMBER BENEFITS HANDLER
// ============================================================

export function createBenefitsHandler({
  authenticate = verifyAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  accessOffers = defaultAccessOffers,

  env = process.env,

} = {}) {
  const verifiedMemberships = new WeakMap();

  const {
    buildPortalAccessCatalog,
    fetchAllAccessOffers,
    filterAccessOffers,
    resolveAccessOffersMemberKey,
    getAccessOffersIntegrationStatus,
    validateAccessOffersConfiguration,
  } = accessOffers;

  // ==========================================================
  // MEMBER ENTITLEMENTS
  // ==========================================================

  function hasPortalAccess(member) {
    if (!member) {
      return false;
    }

    const entitlements =
      verifiedMemberships.get(member);

    if (
      !entitlements ||
      entitlements.canAccessPortal !== true ||
      entitlements.membershipActive !== true ||
      entitlements.canUseBenefits !== true
    ) {
      return false;
    }

    if (
      INACTIVE_STATUSES.has(
        normalizeStatus(member.account_status)
      )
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

    if (
      entitlements.membershipType !== "regular"
    ) {
      return false;
    }

    const status = normalizeStatus(
      member.status
    );

    const paymentStatus = normalizeStatus(
      member.payment_status
    );

    const membershipStatus = normalizeStatus(
      member.membership_status
    );

    const approvalStatus = normalizeStatus(
      member.approval_status
    );

    if (
      [
        status,
        paymentStatus,
        membershipStatus,
        approvalStatus,
      ].some(value =>
        INACTIVE_STATUSES.has(value)
      )
    ) {
      return false;
    }

    const paid = PAID_PAYMENT_STATUSES.has(
      paymentStatus
    );

    const active =
      ACTIVE_STATUSES.has(status) ||
      ACTIVE_MEMBERSHIP_STATUSES.has(
        membershipStatus
      ) ||
      ACTIVE_STATUSES.has(approvalStatus);

    return paid && active;
  }

  function normalizeMemberStatus(member) {
    if (!member) {
      return "pending";
    }

    if (hasPortalAccess(member)) {
      return "active";
    }

    const status = normalizeStatus(
      member.status
    );

    if (
      [
        "disabled",
        "suspended",
        "paused",
      ].includes(status)
    ) {
      return "suspended";
    }

    return status || "pending";
  }

  // ==========================================================
  // ACCESS MEMBER IDENTITY
  // ==========================================================

  function getAccessCustomerIdentifier(member) {
    const identifiers = [
      member?.access_member_identifier,
      member?.member_customer_identifier,
      member?.accessMemberIdentifier,
      member?.memberCustomerIdentifier,
    ].filter(value =>
      value !== undefined &&
      value !== null &&
      value !== ""
    );

    if (!identifiers.length) {
      return "";
    }

    if (
      identifiers.some(
        value => !validIdentifier(value, 64)
      )
    ) {
      return "";
    }

    const unique = new Set(
      identifiers.map(String)
    );

    return unique.size === 1
      ? String(identifiers[0])
      : "";
  }

  function getStoredMemberKey(member) {
    return resolveAccessOffersMemberKey(
      member,

      {
        allowCustomerIdentifier: false,
      }
    );
  }

  function getCatalogMemberKey(member) {
    return resolveAccessOffersMemberKey(
      member,

      {
        allowCustomerIdentifier: true,
      }
    );
  }

  function getAccessMemberStatus(member) {
    return upper(
      member?.access_member_status ||
      "PENDING"
    );
  }

  function isAccessBlocked(member) {
    return (
      BLOCKED_ACCESS_STATUSES.has(
        getAccessMemberStatus(member)
      ) ||
      BLOCKED_ACCESS_STATUSES.has(
        upper(member?.account_status)
      )
    );
  }

  function getAccessPerksReady(member) {
    return (
      hasPortalAccess(member) &&
      !isAccessBlocked(member) &&
      getAccessMemberStatus(member) === "OPEN" &&
      member?.access_perks_ready === true &&
      !normalizeText(member?.access_sync_error) &&
      Boolean(getCatalogMemberKey(member))
    );
  }

  // ==========================================================
  // ACCESS STATUS PAYLOAD
  // ==========================================================

  function buildAccessPayload(
    member,
    accessCatalog = null
  ) {
    const identifier =
      getAccessCustomerIdentifier(member);

    const status =
      getAccessMemberStatus(member);

    const memberReady =
      getAccessPerksReady(member);

    const catalogReady =
      hasPortalAccess(member) &&
      !isAccessBlocked(member) &&
      accessCatalog?.loaded === true;

    const syncError = normalizeText(
      member?.access_sync_error
    );

    return {
      member_identifier:
        identifier || null,

      member_customer_identifier:
        identifier || null,

      member_key_available: Boolean(
        getStoredMemberKey(member)
      ),

      member_status: status,

      status,

      amt_member_status: status,

      amt_perks_ready: memberReady,

      member_ready: memberReady,

      catalog_ready: catalogReady,

      benefits_ready: catalogReady,

      perks_ready: memberReady,

      ready: catalogReady && memberReady,

      synced_at:
        member?.access_synced_at || null,

      suspended_at:
        member?.access_suspended_at || null,

      sync_error: syncError
        ? "Previous Access synchronization requires review."
        : "",

      sync_endpoint:
        ACCESS_SYNC_ENDPOINT,

      offers_endpoint:
        ACCESS_OFFERS_ENDPOINT,

      offer_endpoint:
        ACCESS_OFFER_ENDPOINT,

      redeem_endpoint:
        ACCESS_REDEEM_ENDPOINT,
    };
  }

  // ==========================================================
  // SAFE MEMBER RESPONSE
  // ==========================================================

  function sanitizeMember(
    member,
    accessCatalog = null
  ) {
    if (!member) {
      return null;
    }

    const entitlements =
      verifiedMemberships.get(member);

    const portalAccess =
      hasPortalAccess(member);

    const access = buildAccessPayload(
      member,
      accessCatalog
    );

    const founder =
      entitlements?.membershipType === "founder";

    const tier = normalizeTier(member.tier);

    const fullName = getDisplayName(member);

    const paymentStatus = normalizeStatus(
      member.payment_status
    );

    const membershipStatus = portalAccess
      ? "active"
      : normalizeStatus(member.membership_status);

    const approvalStatus = normalizeStatus(
      member.approval_status
    );

    const activationFee = founder
      ? 0
      : normalizeNumber(
          member.activation_fee_amount,
          25
        );

    const monthlyFee = founder ? 0 : 20;

    return {
      id: member.id,

      signupId: member.id,
      signup_id: member.id,

      entitlements,

      membershipType:
        entitlements?.membershipType || "regular",

      membership_type:
        entitlements?.membershipType || "regular",

      isLifetimeFounder:
        entitlements?.isLifetimeFounder === true,

      is_lifetime_founder:
        entitlements?.isLifetimeFounder === true,

      founderState:
        entitlements?.founderState || null,

      founderSeatNumber:
        entitlements?.founderSeatNumber || null,

      activationFeeAmount: activationFee,
      activation_fee_amount: activationFee,

      monthlyFeeAmount: monthlyFee,
      monthly_fee_amount: monthlyFee,

      billingDay: founder ? null : 10,
      billing_day: founder ? null : 10,

      email: member.email || null,

      firstName: member.first_name || "",
      first_name: member.first_name || "",

      lastName: member.last_name || "",
      last_name: member.last_name || "",

      fullName,
      full_name: fullName,
      name: fullName,

      phone: member.phone || "",
      city: member.city || "",
      state: member.state || "",

      interest: member.interest || "",
      goals: member.goals || "",

      status: normalizeMemberStatus(member),

      memberStatus:
        normalizeMemberStatus(member),

      paymentStatus,
      payment_status: paymentStatus,

      membershipStatus,
      membership_status: membershipStatus,

      approvalStatus,
      approval_status: approvalStatus,

      tier,

      tierLabel: titleCase(tier),

      referralCode:
        member.referral_code || "",

      referral_code:
        member.referral_code || "",

      portalUserId:
        member.portal_user_id || null,

      portal_user_id:
        member.portal_user_id || null,

      portalLoginUrl: DEFAULT_PORTAL_PATH,
      portal_login_url: DEFAULT_PORTAL_PATH,

      portalAccess,
      portal_access: portalAccess,

      accessLevel: "member",
      access_level: "member",

      accessMemberIdentifier:
        access.member_identifier,

      access_member_identifier:
        access.member_identifier,

      accessMemberStatus:
        access.amt_member_status,

      access_member_status:
        access.amt_member_status,

      accessPerksReady:
        access.amt_perks_ready,

      access_perks_ready:
        access.amt_perks_ready,

      benefitsReady:
        access.benefits_ready,

      benefits_ready:
        access.benefits_ready,

      emailVerified: Boolean(
        member.email_verified
      ),

      email_verified: Boolean(
        member.email_verified
      ),

      emailVerifiedAt:
        member.email_verified_at || null,

      email_verified_at:
        member.email_verified_at || null,

      createdAt:
        member.created_at || null,

      updatedAt:
        member.updated_at || null,

      created_at:
        member.created_at || null,

      updated_at:
        member.updated_at || null,

      role: "member",
    };
  }

  // ==========================================================
  // AUTHENTICATE MEMBER
  // ==========================================================

  async function getAuthenticatedMember(
    req,
    res
  ) {
    const context = await authenticate(req);

    const identity = context?.member;

    const entitlement =
      context?.entitlements;

    const requiredBooleans = [
      "membershipActive",
      "canAccessPortal",
      "canUseBenefits",
      "isLifetimeFounder",
      "requiresMonthlyPayment",
    ];

    if (
      !identity?.id ||
      !isObject(entitlement) ||
      ![
        "regular",
        "founder",
      ].includes(entitlement.membershipType) ||
      requiredBooleans.some(
        key =>
          typeof entitlement[key] !== "boolean"
      )
    ) {
      throw createMemberError(
        "MEMBER_ENTITLEMENTS_UNAVAILABLE",
        "Membership permissions could not be verified."
      );
    }

    const client = await getClient();

    const {
      data: row,
      error,
    } = await client
      .from("signups")
      .select("*")
      .eq("id", identity.id)
      .limit(1)
      .maybeSingle();

    if (
      error ||
      !row ||
      row.id !== identity.id
    ) {
      throw createMemberError(
        "MEMBER_ACCESS_UNAVAILABLE",
        "Unable to load your member account."
      );
    }

    const snapshotFields = [
      "status",
      "payment_status",
      "membership_status",
      "account_status",
      "approval_status",
      "access_member_status",
      "access_member_identifier",
      "member_customer_identifier",
      "access_member_key",
      "access_perks_ready",
      "access_sync_error",
    ];

    for (const field of snapshotFields) {
      if (
        (row[field] ?? null) !==
        (identity[field] ?? null)
      ) {
        throw createMemberError(
          "MEMBER_SNAPSHOT_CHANGED",
          "Your membership changed. Please refresh."
        );
      }
    }

    const member = {
      ...row,
    };

    const entitlements = Object.freeze({
      ...entitlement,

      payoutEligible: null,

      requiresPayoutChecks: true,
    });

    verifiedMemberships.set(
      member,
      entitlements
    );

    if (
      entitlements.membershipType === "founder" &&
      entitlements.founderState
    ) {
      member.state =
        entitlements.founderState;
    }

    if (!hasPortalAccess(member)) {
      const founder =
        entitlements.membershipType === "founder";

      const requiresPayment =
        !founder &&
        entitlements.canAccessPortal &&
        entitlements.requiresMonthlyPayment &&
        !entitlements.membershipActive;

      return {
        member: null,

        response: forbidden(
          res,

          founder
            ? "Your Founder membership requires verification."
            : "Your membership does not currently allow benefits access.",

          {
            authenticated: true,

            member: sanitizeMember(member),

            entitlements,

            requiresPayment,

            requires_payment:
              requiresPayment,

            founderReviewRequired:
              founder &&
              entitlements.canAccessPortal,

            redirectTo: founder
              ? "/founders.html"
              : "/login.html?payment_required=1&next=%2Fportal%2Fbenefits.html",
          }
        ),
      };
    }

    return {
      member,
      client,
      response: null,
    };
  }

  // ==========================================================
  // FEATURE FLAGS
  // ==========================================================

  async function getFeatureFlags(client) {
    const {
      data,
      error,
    } = await client
      .from("system_settings")
      .select("value")
      .eq("key", "portal.features")
      .maybeSingle();

    if (error) {
      if (
        isMissingOptionalTableOrColumn(error)
      ) {
        return {
          ...DEFAULT_FEATURE_FLAGS,
        };
      }

      throw createMemberError(
        "FEATURE_CONFIGURATION_UNAVAILABLE",
        "Unable to verify portal feature settings."
      );
    }

    const configured = isObject(data?.value)
      ? data.value
      : {};

    const flags = {};

    for (const [name, fallback] of Object.entries(
      DEFAULT_FEATURE_FLAGS
    )) {
      flags[name] = normalizeBoolean(
        configured[name],
        fallback
      );
    }

    return flags;
  }

  // ==========================================================
  // OPTIONAL MEMBER TABLES
  // ==========================================================

  async function queryOptionalMemberRecord({
    client,
    table,
    memberId,
    columns = [
      "member_id",
      "signup_id",
      "profile_id",
    ],
    select = "*",
  }) {
    for (const column of columns) {
      const {
        data,
        error,
      } = await client
        .from(table)
        .select(select)
        .eq(column, memberId)
        .maybeSingle();

      if (!error) {
        if (data) {
          return data;
        }

        continue;
      }

      if (
        isMissingOptionalTableOrColumn(error)
      ) {
        continue;
      }

      throw createMemberError(
        "MEMBER_DATA_UNAVAILABLE",
        "Unable to retrieve member information."
      );
    }

    return null;
  }

  // ==========================================================
  // DEFAULT ONBOARDING
  // ==========================================================

  function buildDefaultOnboarding(member) {
    const emailVerified = Boolean(
      member.email_verified ||
      member.email_verified_at
    );

    const profileCompleted = Boolean(
      normalizeText(member.first_name) &&
      normalizeText(member.last_name) &&
      normalizeText(member.email) &&
      normalizeText(member.phone)
    );

    const rewardsActivated =
      hasPortalAccess(member);

    let percent = 0;

    if (profileCompleted) {
      percent += 40;
    }

    if (emailVerified) {
      percent += 30;
    }

    if (rewardsActivated) {
      percent += 30;
    }

    return {
      signup_id: member.id,

      member_id: member.id,

      accepted_terms:
        Boolean(member.agreed),

      accepted_privacy:
        Boolean(member.agreed),

      profile_completed:
        profileCompleted,

      email_verified:
        emailVerified,

      first_login_completed: true,

      rewards_activated:
        rewardsActivated,

      onboarding_percent: clamp(
        percent,
        0,
        100
      ),

      onboarding_status: percent >= 100
        ? "complete"
        : "in_progress",
    };
  }

  // ==========================================================
  // DEFAULT REWARD ACCOUNT
  // ==========================================================

  function buildDefaultRewardAccount(member) {
    return {
      signup_id: member.id,

      member_id: member.id,

      account_status: hasPortalAccess(member)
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

      last_company_building_release_at: null,
    };
  }

  // ==========================================================
  // MEMBER ALLOWANCE CARD
  // ==========================================================

  async function getOptionalMemberCard(
    client,
    memberId
  ) {
    return queryOptionalMemberRecord({
      client,

      table: "member_cards",

      memberId,

      columns: ["member_id"],

      select: [
        "id",
        "member_id",
        "provider",
        "card_status",
        "card_type",
        "last_four",
        "allowance_balance_cents",
        "total_allowance_loaded_cents",
        "total_allowance_spent_cents",
        "card_paused",
        "created_at",
        "updated_at",
      ].join(", "),
    });
  }

  function buildMemberCardPayload(card) {
    if (!card) {
      return {
        exists: false,

        provider: "lithic",

        cardStatus: "not_created",

        cardType: "virtual",

        lastFour: null,

        maskedNumber: null,

        cardPaused: false,

        allowanceBalanceCents: 0,

        allowanceBalance: 0,

        totalAllowanceLoaded: 0,

        totalAllowanceSpent: 0,

        href: "/portal/card.html",
      };
    }

    const lastFour = normalizeText(
      card.last_four
    );

    const safeLastFour =
      /^\d{4}$/.test(lastFour)
        ? lastFour
        : null;

    const balanceCents = normalizeNumber(
      card.allowance_balance_cents,
      0
    );

    return {
      exists: true,

      id: card.id,

      provider: normalizeText(
        card.provider || "lithic"
      ),

      cardStatus: normalizeText(
        card.card_status || "not_created"
      ),

      cardType: normalizeText(
        card.card_type || "virtual"
      ),

      lastFour: safeLastFour,

      maskedNumber: safeLastFour
        ? `•••• •••• •••• ${safeLastFour}`
        : null,

      cardPaused: Boolean(
        card.card_paused
      ),

      allowanceBalanceCents:
        balanceCents,

      allowanceBalance:
        money(balanceCents / 100),

      totalAllowanceLoaded: money(
        normalizeNumber(
          card.total_allowance_loaded_cents,
          0
        ) / 100
      ),

      totalAllowanceSpent: money(
        normalizeNumber(
          card.total_allowance_spent_cents,
          0
        ) / 100
      ),

      href: "/portal/card.html",
    };
  }

  // ==========================================================
  // ACCESS CATALOG REQUEST OPTIONS
  // ==========================================================

  function getAccessCatalogOptions(req) {
    const query = req.query || {};

    const first = value =>
      Array.isArray(value)
        ? value[0]
        : value;

    function optionalNumber(value) {
      const raw = first(value);

      if (
        raw === undefined ||
        raw === null ||
        raw === ""
      ) {
        return null;
      }

      return Number(raw);
    }

    function optionalBoolean(value) {
      if (
        value === undefined ||
        value === null ||
        value === ""
      ) {
        return undefined;
      }

      return normalizeBoolean(
        first(value)
      );
    }

    return {
      pageSize: clamp(
        normalizeInteger(
          first(
            query.access_page_size ??
            query.per_page ??
            query.page_size ??
            query.pageSize
          ),

          DEFAULT_ACCESS_PAGE_SIZE
        ),
        1,
        MAX_ACCESS_PAGE_SIZE
      ),

      maxPages: clamp(
        normalizeInteger(
          first(
            query.access_max_pages ??
            query.max_pages ??
            query.maxPages
          ),

          DEFAULT_ACCESS_MAX_PAGES
        ),
        1,
        MAX_ACCESS_MAX_PAGES
      ),

      search: normalizeText(
        first(
          query.search ??
          query.q ??
          query.query ??
          ""
        )
      ),

      category: normalizeText(
        first(
          query.category_key ??
          query.category ??
          ""
        )
      ),

      postalCode: normalizeText(
        first(
          query.postal_code ??
          query.postalCode ??
          query.zip_code ??
          query.zip ??
          ""
        )
      ),

      latitude: optionalNumber(
        query.latitude ?? query.lat
      ),

      longitude: optionalNumber(
        query.longitude ??
        query.lng ??
        query.lon
      ),

      radius: optionalNumber(
        query.radius
      ),

      online: optionalBoolean(
        query.online
      ),

      local: optionalBoolean(
        query.local
      ),

      featured: optionalBoolean(
        query.featured
      ),

      debug: normalizeBoolean(
        first(query.debug),
        false
      ),
    };
  }

  // ==========================================================
  // VALIDATE CATALOG SEARCH OPTIONS
  // ==========================================================

  function validateAccessCatalogOptions(options) {
    if (
      options.search.length > 150
    ) {
      return "Search must be 150 characters or fewer.";
    }

    if (
      options.category.length > 150
    ) {
      return "The selected category is invalid.";
    }

    if (
      options.postalCode.length > 20
    ) {
      return "Enter a valid ZIP or postal code.";
    }

    if (
      options.latitude !== null &&
      (
        !Number.isFinite(options.latitude) ||
        options.latitude < -90 ||
        options.latitude > 90
      )
    ) {
      return "Latitude must be between -90 and 90.";
    }

    if (
      options.longitude !== null &&
      (
        !Number.isFinite(options.longitude) ||
        options.longitude < -180 ||
        options.longitude > 180
      )
    ) {
      return "Longitude must be between -180 and 180.";
    }

    if (
      (options.latitude === null) !==
      (options.longitude === null)
    ) {
      return "Provide both latitude and longitude or use a ZIP code.";
    }

    if (
      options.radius !== null &&
      (
        !Number.isFinite(options.radius) ||
        options.radius <= 0
      )
    ) {
      return "Radius must be greater than zero.";
    }

    return "";
  }

  // ==========================================================
  // EMPTY CATALOG RESPONSE
  // ==========================================================

  function buildEmptyAccessCatalog({
    configured = false,

    reason = "access_catalog_unavailable",

    message =
      "Your benefits catalog is temporarily unavailable.",

    providerStatus = null,
  } = {}) {
    return {
      configured: Boolean(configured),

      ready: false,

      loaded: false,

      offers: [],

      benefits: [],

      categories: [],

      merchants: [],

      count: 0,

      fullFilteredCount: 0,

      rawCatalogCount: 0,

      pagesFetched: 0,

      pageSize: 0,

      hitSafetyLimit: false,

      pagination: null,

      reason,

      message,

      providerError: providerStatus
        ? {
            code: "ACCESS_CATALOG_REQUEST_FAILED",
            status: providerStatus,
            message,
          }
        : null,
    };
  }

  // ==========================================================
  // DIRECT REDEMPTION CONFIGURATION
  // ==========================================================

  function buildRedemptionStatus({
    member,
    accessCatalog,
  }) {
    const path = normalizeText(
      env.ACCESS_REDEMPTION_ENDPOINT_PATH
    );

    const method = upper(
      env.ACCESS_REDEMPTION_METHOD || "POST"
    );

    const memberField = normalizeText(
      env.ACCESS_REDEMPTION_MEMBER_ID_FIELD
    );

    const offerField = normalizeText(
      env.ACCESS_REDEMPTION_OFFER_ID_FIELD
    );

    const customerIdentifier =
      getAccessCustomerIdentifier(member);

    const memberKey =
      getCatalogMemberKey(member);

    const memberReady =
      getAccessPerksReady(member) &&
      validIdentifier(memberKey, 64) &&
      validIdentifier(customerIdentifier, 64) &&
      memberKey === customerIdentifier;

    const offersReady =
      accessCatalog?.loaded === true;

    const cleanTemplate = path
      .replaceAll("{offer_key}", "")
      .replaceAll("{offer_id}", "")
      .replaceAll("{member_key}", "");

    const endpointConfigured =
      Boolean(path) &&
      path !== "/" &&
      path.startsWith("/") &&
      !path.startsWith("//") &&
      !/[\\?#\s\x00-\x1f\x7f]/.test(path) &&
      !/%2e|%2f|%5c/i.test(path) &&
      !/[{}]/.test(cleanTemplate) &&
      !path.split("/").some(
        part =>
          part === "." ||
          part === ".."
      ) &&
      [
        "POST",
        "PUT",
        "PATCH",
      ].includes(method);

    const fields = [
      offerField,

      memberField,

      normalizeText(
        env.ACCESS_REDEMPTION_PROGRAM_FIELD ??
        "program_customer_identifier"
      ),

      normalizeText(
        env.ACCESS_REDEMPTION_ORGANIZATION_FIELD ??
        "organization_customer_identifier"
      ),

      normalizeText(
        env.ACCESS_REDEMPTION_LOCATION_ID_FIELD ??
        "location_id"
      ),

      normalizeText(
        env.ACCESS_REDEMPTION_TYPE_FIELD ??
        "redemption_type"
      ),
    ];

    const fieldsConfigured =
      fields.every(field =>
        /^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) &&
        ![
          "constructor",
          "prototype",
          "__proto__",
          "access_token",
        ].includes(normalizeStatus(field))
      ) &&
      new Set(fields).size === fields.length;

    const enabled = normalizeBoolean(
      env.ACCESS_REDEMPTION_ENABLED,
      false
    );

    const types = new Set(
      normalizeText(
        env.ACCESS_REDEMPTION_SUPPORTED_TYPES
      )
        .toLowerCase()
        .split(",")
        .map(value =>
          value.trim().replace(/[\s-]+/g, "_")
        )
        .filter(Boolean)
    );

    const supports = {
      code: enabled && [
        "code",
        "coupon",
        "coupon_code",
        "promo",
        "promo_code",
      ].some(type => types.has(type)),

      barcode: enabled && [
        "barcode",
        "bar_code",
      ].some(type => types.has(type)),

      qrCode: enabled && [
        "qr",
        "qr_code",
        "qrcode",
      ].some(type => types.has(type)),

      onlineUrl: enabled && [
        "online",
        "online_url",
        "onlineurl",
        "online_link",
        "onlinelink",
      ].some(type => types.has(type)),
    };

    const integration =
      getAccessOffersIntegrationStatus();

    const deployment = normalizeStatus(
      env.VERCEL_ENV
    );

    const deploymentAllowed =
      integration.environment !== "production" ||
      !deployment ||
      deployment === "production";

    const ready =
      memberReady &&
      offersReady &&
      enabled &&
      endpointConfigured &&
      fieldsConfigured &&
      integration.configured === true &&
      deploymentAllowed &&
      Object.values(supports).some(Boolean);

    return {
      memberReady,

      offersReady,

      endpointConfigured,

      fieldsConfigured,

      memberKeyRequired: true,

      memberKeyAvailable:
        Boolean(memberKey),

      storedMemberKeyAvailable:
        Boolean(getStoredMemberKey(member)),

      enabled,

      ready,

      endpoint: ACCESS_REDEEM_ENDPOINT,

      method: "POST",

      supports,

      note: ready
        ? "Eligible offers can request member-specific redemption through Card Leo Rewards."
        : "Direct redemption requires a confirmed membership and an approved redemption integration.",
    };
  }

  // ==========================================================
  // INDIVIDUAL OFFER ELIGIBILITY
  // ==========================================================

  function canClaimOffer(
    offer,
    redemptionReady
  ) {
    const offerKey = normalizeText(
      offer?.accessOfferId ||
      offer?.offerKey ||
      offer?.offer_key
    );

    if (
      !redemptionReady ||
      !validIdentifier(offerKey) ||
      /^access-offer-\d+$/.test(offerKey) ||
      offer?.active === false
    ) {
      return false;
    }

    const now = Date.now();

    if (offer.startsAt) {
      const start = Date.parse(offer.startsAt);

      if (
        !Number.isFinite(start) ||
        start > now
      ) {
        return false;
      }
    }

    if (offer.expiresAt) {
      const end = Date.parse(offer.expiresAt);

      if (
        !Number.isFinite(end) ||
        end <= now
      ) {
        return false;
      }
    }

    return Boolean(
      offer.redeemable ||
      offer.requiresClaim
    );
  }

  // ==========================================================
  // FORMAT OFFERS FOR THE CARD LEO BENEFITS PAGE
  // ==========================================================

  function mapAccessOfferForBenefits(
    offer,
    redemptionReady
  ) {
    const merchant = isObject(offer.merchant)
      ? offer.merchant
      : {};

    const offerKey = normalizeText(
      offer.accessOfferId ||
      offer.offerKey ||
      offer.offer_key
    );

    const merchantName = normalizeText(
      offer.businessName ||
      offer.merchantName ||
      merchant.name
    );

    const logoUrl = normalizeText(
      merchant.logo ||
      merchant.logoUrl ||
      offer.logo
    );

    const imageUrl = normalizeText(
      offer.image ||
      offer.imageUrl ||
      logoUrl
    );

    const terms = normalizeText(
      offer.terms ||
      offer.termsAndConditions
    );

    const instructions = normalizeText(
      offer.redemption?.instructions
    );

    const redemptionTypes = Array.isArray(
      offer.redemption?.types
    )
      ? offer.redemption.types
      : [];

    const instructionsByType = Array.isArray(
      offer.redemption?.instructionsByType
    )
      ? offer.redemption.instructionsByType
      : [];

    const locations = (
      Array.isArray(offer.locations)
        ? offer.locations
        : []
    )
      .filter(isObject)
      .map(location => ({
        ...location,

        address: normalizeText(
          location.address1 ||
          location.address
        ),

        address1: normalizeText(
          location.address1 ||
          location.address
        ),

        address2: normalizeText(
          location.address2
        ),

        city: normalizeText(
          location.city
        ),

        state: normalizeText(
          location.state
        ),

        postalCode: normalizeText(
          location.postalCode ||
          location.postal_code
        ),

        postal_code: normalizeText(
          location.postalCode ||
          location.postal_code
        ),

        fullAddress: normalizeText(
          location.fullAddress
        ) || [
          location.address1 ||
          location.address,

          location.address2,

          location.city,

          location.state,

          location.postalCode ||
          location.postal_code,

          location.country,
        ]
          .map(normalizeText)
          .filter(Boolean)
          .join(", "),
      }));

    const claimable = canClaimOffer(
      offer,
      redemptionReady
    );

    return {
      ...offer,

      offerKey: offerKey || null,

      offer_key: offerKey || null,

      accessOfferId: offerKey || null,

      name: offer.title,

      businessName: merchantName,

      merchantName,

      storeName: merchantName,

      merchantDescription: normalizeText(
        merchant.description ||
        offer.merchantDescription
      ),

      merchant: {
        ...merchant,

        name: merchantName,

        logo: logoUrl,

        logoUrl,

        locations,
      },

      logo: logoUrl,

      image: imageUrl,

      imageUrl,

      image_url: imageUrl,

      terms,

      termsAndConditions: terms,

      locations,

      redemptionInstructions:
        instructions,

      redemptionTypes,

      redemptionMethod: normalizeText(
        offer.redemption?.method
      ),

      redemption: {
        types: redemptionTypes,

        method:
          offer.redemption?.method || null,

        instructions,

        instructionsByType,

        requiresClaim:
          Boolean(offer.requiresClaim),

        hasCode:
          offer.redemption?.hasCode === true,

        hasBarcode:
          offer.redemption?.hasBarcode === true,

        hasQrCode:
          offer.redemption?.hasQrCode === true,

        hasOnlineUrl:
          offer.redemption?.hasOnlineUrl === true,

        endpoint:
          ACCESS_REDEEM_ENDPOINT,

        offerKey: offerKey || null,
      },

      detailsUrl: offerKey
        ? `${ACCESS_OFFER_ENDPOINT}?offer_key=${encodeURIComponent(offerKey)}`
        : null,

      type: "access_offer",

      provider: "access",

      unlocked: true,

      locked: false,

      lockedReason: null,

      claimable,

      redeemable:
        Boolean(offer.redeemable),

      claimEndpoint:
        ACCESS_REDEEM_ENDPOINT,

      redeemEndpoint:
        ACCESS_REDEEM_ENDPOINT,

      claimMethod: "POST",

      claimPayload: offerKey
        ? {
            offerId: offerKey,
            offer_key: offerKey,
          }
        : null,
    };
  }

  // ==========================================================
  // LOAD ACCESS OFFERS CATALOG
  // ==========================================================

  async function loadAccessCatalog({
    member,
    featureFlags,
    options,
  }) {
    if (
      featureFlags.benefits_enabled === false ||
      featureFlags.access_perks_enabled === false
    ) {
      return buildEmptyAccessCatalog({
        reason: "access_perks_disabled",

        message:
          "Member savings are temporarily disabled.",
      });
    }

    if (!hasPortalAccess(member)) {
      return buildEmptyAccessCatalog({
        reason: "membership_not_eligible",

        message:
          "An active Card Leo membership is required.",
      });
    }

    if (isAccessBlocked(member)) {
      return buildEmptyAccessCatalog({
        reason: "access_member_suspended",

        message:
          "Your Access membership is suspended or inactive. Please contact support.",
      });
    }

    const memberKey = getCatalogMemberKey(
      member
    );

    if (!memberKey) {
      return buildEmptyAccessCatalog({
        reason:
          "access_member_identifier_missing",

        message:
          "Your Access membership identity is missing or inconsistent. Please synchronize your membership.",
      });
    }

    const queryError =
      validateAccessCatalogOptions(options);

    if (queryError) {
      return buildEmptyAccessCatalog({
        reason:
          "access_catalog_query_invalid",

        message: queryError,
      });
    }

    // ========================================================
    // VALIDATE THE INDEPENDENT OFFERS API CONFIGURATION
    // ========================================================

    const validation =
      validateAccessOffersConfiguration();

    if (!validation.valid) {
      const failedSettings = Object.keys(
        validation.errors || {}
      );

      console.error(
        "CARDLEO_ACCESS_OFFERS_CONFIGURATION_ERROR",
        {
          environment:
            validation.config?.environment ||
            "unknown",

          failedSettings,
        }
      );

      let message =
        "The member offers catalog requires configuration review.";

      if (failedSettings.includes("token")) {
        message =
          "The member offers service requires authentication configuration.";

      } else if (
        failedSettings.includes("baseUrl") ||
        failedSettings.includes("environment")
      ) {
        message =
          "The member offers environment requires configuration review.";

      } else if (
        failedSettings.includes("endpointPath")
      ) {
        message =
          "The member offers endpoint requires configuration review.";
      }

      return buildEmptyAccessCatalog({
        configured: false,

        reason:
          "access_offers_not_configured",

        message,
      });
    }

    // ========================================================
    // REQUEST OFFERS DIRECTLY FROM ACCESS
    // ========================================================

    try {
      const result = await fetchAllAccessOffers({
        memberKey,

        member_key: memberKey,

        postalCode:
          options.postalCode || undefined,

        postal_code:
          options.postalCode || undefined,

        pageSize: options.pageSize,

        maxPages: options.maxPages,

        search:
          options.search || undefined,

        category:
          options.category || undefined,

        latitude:
          options.latitude ?? undefined,

        longitude:
          options.longitude ?? undefined,

        radius:
          options.radius ?? undefined,

        online: options.online,

        featured: options.featured,
      });

      if (
        !result ||
        result.success === false ||
        result.ok === false ||
        !Array.isArray(result.offers)
      ) {
        throw Object.assign(
          new Error(
            "Access returned an invalid catalog."
          ),

          {
            status: 502,

            code:
              "ACCESS_CATALOG_RESPONSE_INVALID",
          }
        );
      }

      const rawOffers = result.offers;

      const filtered = filterAccessOffers(
        rawOffers,

        {
          search: options.search,

          category: options.category,

          online: options.online,

          local: options.local,

          featured: options.featured,

          active: true,
        }
      );

      // File 1 removes protected redemption material
      // before catalog data reaches the browser.

      const catalog = buildPortalAccessCatalog(
        filtered
      );

      if (
        !isObject(catalog) ||
        !Array.isArray(catalog.offers)
      ) {
        throw Object.assign(
          new Error("Invalid safe catalog."),

          {
            status: 502,
          }
        );
      }

      const redemptionReady =
        buildRedemptionStatus({
          member,

          accessCatalog: {
            loaded: true,
          },
        }).ready;

      const safeOffers = catalog.offers
        .filter(Boolean)
        .map(offer =>
          mapAccessOfferForBenefits(
            offer,
            redemptionReady
          )
        );

      return {
        configured: true,

        ready: true,

        loaded: true,

        offers: safeOffers,

        benefits: safeOffers,

        categories:
          catalog.categories || [],

        merchants:
          catalog.merchants || [],

        count: safeOffers.length,

        fullFilteredCount:
          safeOffers.length,

        rawCatalogCount:
          rawOffers.length,

        pagesFetched:
          result.pagesFetched || 0,

        pageSize:
          result.pageSize ||
          options.pageSize,

        hitSafetyLimit:
          Boolean(result.hitSafetyLimit),

        pagination: result.pagination
          ? {
              page:
                result.pagination.page ?? null,

              nextPage:
                result.pagination.nextPage ?? null,

              totalPages:
                result.pagination.totalPages ?? null,

              total:
                result.pagination.total ?? null,

              hasMore:
                result.pagination.hasMore ?? null,
            }
          : null,

        reason: null,

        providerError: null,

        message: result.hitSafetyLimit
          ? "Member offers loaded up to the configured page limit."
          : safeOffers.length
            ? "Member offers loaded successfully."
            : "No offers were returned for the selected filters.",
      };

    } catch (error) {
      const status = Number(error?.status);

      const providerStatus =
        Number.isInteger(status) &&
        status >= 400 &&
        status <= 599
          ? status
          : 502;

      console.error(
        "CARDLEO_ACCESS_CATALOG_FAILED",
        {
          status: providerStatus,

          code:
            typeof error?.code === "string" &&
            /^ACCESS_[A-Z0-9_]+$/.test(error.code)
              ? error.code
              : "ACCESS_CATALOG_REQUEST_FAILED",
        }
      );

      let message =
        "Unable to load member offers. Please try again later.";

      if (
        providerStatus === 401 ||
        providerStatus === 403
      ) {
        message =
          "Access did not authorize the catalog request. Card Leo support must verify the API credential and membership.";

      } else if (providerStatus === 404) {
        message =
          "The member offers catalog endpoint could not be found.";

      } else if (providerStatus === 429) {
        message =
          "Access is receiving too many requests. Please try again shortly.";

      } else if (providerStatus === 504) {
        message =
          "The offers catalog took too long to respond. Please refresh.";

      } else if (providerStatus === 503) {
        message =
          "The member offers service is temporarily unavailable.";
      }

      return buildEmptyAccessCatalog({
        configured: true,

        reason:
          "access_catalog_request_failed",

        message,

        providerStatus,
      });
    }
  }

  // ==========================================================
  // INTERNAL CARD LEO BENEFITS
  // ==========================================================

  function buildStaticBenefits(
    memberTier,
    featureFlags,
    member,
    accessCatalog
  ) {
    if (
      featureFlags.benefits_enabled === false
    ) {
      return [];
    }

    const tier = normalizeTier(memberTier);

    const access = buildAccessPayload(
      member,
      accessCatalog
    );

    return BASE_BENEFITS
      .filter(benefit => {
        if (
          benefit.category === "referrals" &&
          !featureFlags.referrals_enabled
        ) {
          return false;
        }

        if (
          benefit.category === "rewards" &&
          !featureFlags.rewards_enabled
        ) {
          return false;
        }

        if (
          benefit.category === "support" &&
          !featureFlags.support_enabled
        ) {
          return false;
        }

        if (
          benefit.category === "offers" &&
          !featureFlags.access_perks_enabled
        ) {
          return false;
        }

        if (
          benefit.code === "allowance_card" &&
          !featureFlags.allowance_card_enabled
        ) {
          return false;
        }

        return true;
      })

      .map(benefit => {
        let unlocked =
          benefit.tiers.includes(tier);

        let lockedReason = unlocked
          ? null
          : `Available starting at ${titleCase(
              benefit.tiers[0]
            )} tier.`;

        if (
          benefit.category === "offers" &&
          unlocked
        ) {
          unlocked = access.catalog_ready;

          lockedReason = unlocked
            ? null
            : accessCatalog.message;
        }

        return {
          ...benefit,

          type: "cardleo",

          provider: "cardleo",

          requiredTier:
            benefit.tiers[0] || "core",

          unlocked,

          locked: !unlocked,

          lockedReason,

          claimable: false,

          redeemable: false,

          meta: benefit.category === "offers"
            ? {
                accessMemberStatus:
                  access.amt_member_status,

                accessPerksReady:
                  access.amt_perks_ready,

                catalogReady:
                  access.catalog_ready,

                accessSyncError:
                  access.sync_error,
              }
            : {},
        };
      });
  }

  // ==========================================================
  // DYNAMIC MEMBER BENEFITS
  // ==========================================================

  function buildDynamicBenefits({
    member,
    onboarding,
    rewardAccount,
    featureFlags,
    accessCatalog,
  }) {
    const benefits = [];

    const access = buildAccessPayload(
      member,
      accessCatalog
    );

    const memberStatus =
      normalizeMemberStatus(member);

    const onboardingPercent = clamp(
      normalizeNumber(
        onboarding?.onboarding_percent,
        0
      ),
      0,
      100
    );

    const directEarned = money(
      rewardAccount?.total_direct_referral_earned
    );

    const overrideEarned = money(
      rewardAccount?.total_override_earned
    );

    const personalAllowanceEarned = money(
      directEarned + overrideEarned
    );

    const companyPending = money(
      rewardAccount?.company_building_pending
    );

    const companyReleased = money(
      rewardAccount?.company_building_released
    );

    const companyForfeited = money(
      rewardAccount?.company_building_forfeited
    );

    const totalRewardsEarned = money(
      rewardAccount?.total_rewards_earned
    );

    const totalRewardsPaid = money(
      rewardAccount?.total_rewards_paid
    );

    function addBenefit({
      code,
      title,
      description,
      category,
      badge,
      sortOrder,
      unlocked = true,
      lockedReason = null,
      href = DEFAULT_PORTAL_PATH,
      provider = "cardleo",
      meta = {},
    }) {
      benefits.push({
        code,

        title,

        description,

        category,

        badge,

        sortOrder,

        featured: true,

        unlocked,

        locked: !unlocked,

        lockedReason: unlocked
          ? null
          : lockedReason,

        href,

        type: "cardleo",

        provider,

        claimable: false,

        redeemable: false,

        meta,
      });
    }

    addBenefit({
      code: "account_status",

      title: "Member Account Status",

      description:
        "Your Card Leo Rewards membership is active.",

      category: "account",

      badge: titleCase(memberStatus),

      sortOrder: 5,

      meta: {
        memberStatus,
      },
    });

    if (
      featureFlags.access_perks_enabled &&
      featureFlags.benefits_enabled
    ) {
      addBenefit({
        code: "access_perks_status",

        title: "Access Perks Member Status",

        description: access.catalog_ready
          ? "Your member savings catalog is available."
          : accessCatalog.message,

        category: "offers",

        badge: access.catalog_ready
          ? "Available"
          : "Unavailable",

        sortOrder: 8,

        unlocked: access.catalog_ready,

        lockedReason: accessCatalog.message,

        href: DEFAULT_BENEFITS_PATH,

        provider: "access",

        meta: {
          enabled: true,

          accessMemberStatus:
            access.amt_member_status,

          accessSyncedAt:
            access.synced_at,

          accessSyncError:
            access.sync_error,

          accessPerksReady:
            access.amt_perks_ready,

          catalogReady:
            access.catalog_ready,
        },
      });
    }

    addBenefit({
      code: "onboarding_progress",

      title: "Onboarding Progress",

      description: onboardingPercent >= 100
        ? "Your account setup is complete."
        : "Complete your remaining account setup items.",

      category: "account",

      badge:
        `${onboardingPercent}% Complete`,

      sortOrder: 15,

      unlocked:
        onboardingPercent >= 100,

      lockedReason:
        "Finish your account setup.",

      href: "/portal/profile.html",

      meta: {
        onboardingPercent,

        profileComplete: Boolean(
          onboarding?.profile_completed
        ),

        emailVerified: Boolean(
          onboarding?.email_verified ||
          member.email_verified ||
          member.email_verified_at
        ),

        rewardsActive: Boolean(
          onboarding?.rewards_activated
        ),
      },
    });

    if (featureFlags.rewards_enabled) {
      addBenefit({
        code: "member_allowance",

        title: "Personal Member Allowance",

        description:
          "View recorded direct and team referral earnings. Payout eligibility is verified separately.",

        category: "allowance",

        badge:
          `$${personalAllowanceEarned.toFixed(2)} Earned`,

        sortOrder: 18,

        href: "/portal/card.html",

        meta: {
          directEarned,

          teamEarned: overrideEarned,

          personalAllowanceEarned,

          growthPoolIncluded: false,
        },
      });

      addBenefit({
        code: "rewards_balance",

        title: "Current Rewards Earnings",

        description:
          "Review your recorded rewards and payment activity.",

        category: "rewards",

        badge:
          `$${totalRewardsEarned.toFixed(2)} Earned`,

        sortOrder: 25,

        href: "/portal/rewards.html",

        meta: {
          totalRewardsEarned,
          totalRewardsPaid,
        },
      });

      addBenefit({
        code: "growth_pool_status",

        title: "Growth Pool Status",

        description:
          "Growth Pool activity is tracked separately from your personal allowance.",

        category: "rewards",

        badge:
          `$${companyPending.toFixed(2)} Pending`,

        sortOrder: 35,

        href: "/portal/rewards.html",

        meta: {
          companyPending,
          companyReleased,
          companyForfeited,
          includedInAllowance: false,
        },
      });
    }

    if (featureFlags.referrals_enabled) {
      addBenefit({
        code: "referral_readiness",

        title: "Referral Sharing",

        description:
          "Share your personal Card Leo referral link with new members.",

        category: "referrals",

        badge: "Ready",

        sortOrder: 75,

        href: "/portal/referrals.html",

        meta: {
          referralCode:
            member.referral_code || "",

          directEarned,

          overrideEarned,
        },
      });
    }

    return benefits;
  }

  // ==========================================================
  // GROUP INTERNAL BENEFITS
  // ==========================================================

  function groupBenefitsByCategory(benefits) {
    const groups = new Map();

    for (const benefit of benefits) {
      const category =
        benefit.category || "other";

      if (!groups.has(category)) {
        groups.set(category, []);
      }

      groups.get(category).push(benefit);
    }

    return Array.from(
      groups,

      ([category, items]) => ({
        category,

        title: titleCase(category),

        count: items.length,

        unlockedCount: items.filter(
          item => item.unlocked
        ).length,

        lockedCount: items.filter(
          item => item.locked
        ).length,

        items: items.sort(
          (a, b) =>
            (a.sortOrder || 0) -
            (b.sortOrder || 0)
        ),
      })
    );
  }

  // ==========================================================
  // SAFE INTEGRATION DIAGNOSTICS
  // ==========================================================

  function buildIntegrationDiagnostics() {
    const integration =
      getAccessOffersIntegrationStatus();

    const validation =
      validateAccessOffersConfiguration();

    const allowedErrors = [
      "environment",
      "baseUrl",
      "token",
      "authMode",
      "organization",
      "program",
      "endpointPath",
      "pagination",
    ];

    const safeErrors = {};

    for (const name of allowedErrors) {
      if (validation.errors?.[name]) {
        safeErrors[name] =
          normalizeText(
            validation.errors[name]
          );
      }
    }

    return {
      accessOffers: {
        configured:
          validation.valid === true,

        environment:
          integration.environment,

        hasToken:
          integration.hasToken === true,

        hasEndpoint:
          integration.hasEndpoint === true,

        baseUrl:
          integration.baseUrl || null,

        errors: safeErrors,
      },

      config: {
        environment:
          integration.environment,

        configured:
          validation.valid === true,
      },
    };
  }

  // ==========================================================
  // MAIN MEMBER BENEFITS HANDLER
  // ==========================================================

  async function handler(req, res) {
    setNoStore(res);

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader(
      "CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vercel-CDN-Cache-Control",
      "no-store"
    );

    res.setHeader(
      "Vary",
      "Cookie, Authorization"
    );

    res.setHeader(
      "X-Content-Type-Options",
      "nosniff"
    );

    res.setHeader(
      "Referrer-Policy",
      "no-referrer"
    );

    logRequestStart(req, {
      scope: "portal_benefits",
    });

    if (req.method !== "GET") {
      return methodNotAllowed(
        res,
        ["GET"],
        "Method not allowed. Use GET."
      );
    }

    try {
      // ======================================================
      // AUTHENTICATE MEMBER
      // ======================================================

      const {
        member,
        client,
        response,
      } = await getAuthenticatedMember(
        req,
        res
      );

      if (!member) {
        return response;
      }

      const memberId = member.id;

      // ======================================================
      // LOAD FEATURE SETTINGS
      // ======================================================

      const featureFlags =
        await getFeatureFlags(client);

      const catalogOptions =
        getAccessCatalogOptions(req);

      // ======================================================
      // LOAD MEMBER-SPECIFIC RECORDS
      // ======================================================

      const [
        onboardingOptional,
        rewardAccountOptional,
        memberCardOptional,
        accessCatalog,
      ] = await Promise.all([
        queryOptionalMemberRecord({
          client,

          table: "member_onboarding",

          memberId,
        }),

        queryOptionalMemberRecord({
          client,

          table: "reward_accounts",

          memberId,
        }),

        getOptionalMemberCard(
          client,
          memberId
        ),

        loadAccessCatalog({
          member,
          featureFlags,
          options: catalogOptions,
        }),
      ]);

      const onboarding =
        onboardingOptional ||
        buildDefaultOnboarding(member);

      const rewardAccount =
        rewardAccountOptional ||
        buildDefaultRewardAccount(member);

      const memberCard =
        buildMemberCardPayload(
          memberCardOptional
        );

      // ======================================================
      // BUILD MEMBER RESPONSE
      // ======================================================

      const safeMember = sanitizeMember(
        member,
        accessCatalog
      );

      const access = buildAccessPayload(
        member,
        accessCatalog
      );

      const tier = normalizeTier(
        member.tier
      );

      const nextTier = getNextTier(tier);

      const redemption = buildRedemptionStatus({
        member,
        accessCatalog,
      });

      // ======================================================
      // CARD LEO INTERNAL BENEFITS
      // ======================================================

      const staticBenefits =
        buildStaticBenefits(
          tier,
          featureFlags,
          member,
          accessCatalog
        );

      const dynamicBenefits =
        buildDynamicBenefits({
          member,
          onboarding,
          rewardAccount,
          featureFlags,
          accessCatalog,
        });

      const cardLeoBenefits = [
        ...dynamicBenefits,
        ...staticBenefits,
      ].sort(
        (a, b) =>
          (a.sortOrder || 0) -
          (b.sortOrder || 0)
      );

      const groups =
        groupBenefitsByCategory(
          cardLeoBenefits
        );

      const unlockedCount =
        cardLeoBenefits.filter(
          item => item.unlocked
        ).length;

      const lockedCount =
        cardLeoBenefits.filter(
          item => item.locked
        ).length;

      const featuredBenefits =
        cardLeoBenefits
          .filter(item => item.featured)
          .slice(0, 10);

      const accessOfferCount =
        accessCatalog.count || 0;

      const totalVisibleBenefits =
        cardLeoBenefits.length +
        accessOfferCount;

      // ======================================================
      // SAFE REQUEST LOGGING
      // ======================================================

      logRequestSuccess(req, {
        scope: "portal_benefits",

        membershipType:
          safeMember.membershipType,

        tier,

        cardLeoBenefitCount:
          cardLeoBenefits.length,

        accessOfferCount,

        totalVisibleBenefits,

        accessMemberStatus:
          access.amt_member_status,

        accessPerksReady:
          access.amt_perks_ready,

        accessCatalogLoaded:
          accessCatalog.loaded,

        accessPagesFetched:
          accessCatalog.pagesFetched,

        redemptionReady:
          redemption.ready,
      });

      // ======================================================
      // FINAL API RESPONSE
      // ======================================================

      return ok(
        res,

        {
          authenticated: true,

          entitlements:
            safeMember.entitlements,

          membershipType:
            safeMember.membershipType,

          isLifetimeFounder:
            safeMember.isLifetimeFounder,

          // ==================================================
          // MEMBER SUMMARY
          // ==================================================

          summary: {
            profileId:
              safeMember.id,

            memberId:
              safeMember.id,

            memberName:
              safeMember.fullName,

            email:
              safeMember.email,

            membershipType:
              safeMember.membershipType,

            isLifetimeFounder:
              safeMember.isLifetimeFounder,

            founderState:
              safeMember.founderState,

            founderSeatNumber:
              safeMember.founderSeatNumber,

            tier,

            tierLabel:
              titleCase(tier),

            nextTier,

            nextTierLabel: nextTier
              ? titleCase(nextTier)
              : null,

            memberStatus:
              safeMember.memberStatus,

            payment_status:
              safeMember.paymentStatus,

            membership_status:
              safeMember.membershipStatus,

            approval_status:
              safeMember.approvalStatus,

            portalAccess:
              safeMember.portalAccess,

            timezone:
              DEFAULT_TIMEZONE,

            totals: {
              benefits:
                totalVisibleBenefits,

              cardLeoBenefits:
                cardLeoBenefits.length,

              accessOffers:
                accessOfferCount,

              unlocked:
                unlockedCount,

              locked:
                lockedCount,

              accessCategories:
                accessCatalog.categories.length,

              accessMerchants:
                accessCatalog.merchants.length,
            },
          },

          // ==================================================
          // MEMBER INFORMATION
          // ==================================================

          member: safeMember,

          profile: safeMember,

          memberCard,

          card: memberCard,

          // ==================================================
          // ACCESS MEMBERSHIP
          // ==================================================

          access,

          accessPerks: {
            enabled:
              featureFlags.access_perks_enabled,

            ready:
              access.ready,

            status:
              access.amt_member_status,

            amt_member_status:
              access.amt_member_status,

            amt_perks_ready:
              access.amt_perks_ready,

            catalog_ready:
              access.catalog_ready,

            member_identifier:
              access.member_identifier,

            member_key_available:
              access.member_key_available,

            synced_at:
              access.synced_at,

            suspended_at:
              access.suspended_at,

            sync_error:
              access.sync_error,

            portal_url:
              DEFAULT_BENEFITS_PATH,

            sync_endpoint:
              ACCESS_SYNC_ENDPOINT,

            offers_endpoint:
              ACCESS_OFFERS_ENDPOINT,

            offer_endpoint:
              ACCESS_OFFER_ENDPOINT,

            redemption_endpoint:
              ACCESS_REDEEM_ENDPOINT,
          },

          // ==================================================
          // ACCESS OFFERS
          // ==================================================

          accessCatalog,

          offers:
            accessCatalog.offers,

          accessOffers:
            accessCatalog.offers,

          partnerBenefits:
            accessCatalog.offers,

          accessCategories:
            accessCatalog.categories,

          accessMerchants:
            accessCatalog.merchants,

          // ==================================================
          // DIRECT OFFER REDEMPTION
          // ==================================================

          redemption,

          claim: {
            enabled:
              redemption.ready,

            endpoint:
              ACCESS_REDEEM_ENDPOINT,

            method: "POST",

            instructions:
              "Eligible claims must be verified by the authenticated Card Leo redemption endpoint.",
          },

          // ==================================================
          // INTERNAL BENEFITS
          // ==================================================

          benefits:
            cardLeoBenefits,

          cardLeoBenefits,

          featuredBenefits,

          groups,

          categories: groups.map(group => ({
            slug: group.category,

            name: group.title,

            count: group.count,

            unlockedCount:
              group.unlockedCount,

            lockedCount:
              group.lockedCount,
          })),

          featureFlags,

          onboarding,

          rewardAccount,

          // ==================================================
          // SEARCH AND LOCATION FILTERS
          // ==================================================

          filters: {
            postalCode:
              catalogOptions.postalCode,

            search:
              catalogOptions.search,

            category:
              catalogOptions.category,

            online:
              catalogOptions.online ?? null,

            local:
              catalogOptions.local ?? null,

            featured:
              catalogOptions.featured ?? null,

            latitude:
              catalogOptions.latitude,

            longitude:
              catalogOptions.longitude,

            radius:
              catalogOptions.radius,

            pageSize:
              catalogOptions.pageSize,

            maxPages:
              catalogOptions.maxPages,
          },

          // ==================================================
          // INTERNAL CARD LEO NAVIGATION
          // ==================================================

          links: {
            portal:
              DEFAULT_PORTAL_PATH,

            benefits:
              DEFAULT_BENEFITS_PATH,

            rewards:
              "/portal/rewards.html",

            referrals:
              "/portal/referrals.html",

            card:
              "/portal/card.html",

            travel:
              "/portal/travel.html",

            support:
              "/portal/support.html",

            accessSync:
              ACCESS_SYNC_ENDPOINT,

            accessOffers:
              ACCESS_OFFERS_ENDPOINT,

            accessOffer:
              ACCESS_OFFER_ENDPOINT,

            redeemOffer:
              ACCESS_REDEEM_ENDPOINT,
          },

          // ==================================================
          // OPTIONAL CONFIGURATION DIAGNOSTICS
          // ==================================================

          integration: catalogOptions.debug
            ? buildIntegrationDiagnostics()
            : undefined,

          fetchedAt:
            new Date().toISOString(),
        },

        accessCatalog.loaded
          ? `Benefits loaded successfully. ${accessOfferCount} Access offers are available.`
          : "Card Leo account benefits loaded. " +
            accessCatalog.message
      );

    } catch (error) {
      const status = Number(error?.status);

      // ======================================================
      // AUTHENTICATION FAILURE
      // ======================================================

      if (status === 401) {
        clearAuthCookies(res);

        return unauthorized(
          res,
          "Please sign in to view your Card Leo benefits."
        );
      }

      // ======================================================
      // MEMBERSHIP AUTHORIZATION FAILURE
      // ======================================================

      if (status === 403) {
        return forbidden(
          res,
          "Your membership does not currently allow this request."
        );
      }

      // ======================================================
      // TEMPORARY MEMBERSHIP OR DATABASE FAILURE
      // ======================================================

      if (status === 503) {
        const safeCodes = new Set([
          "MEMBER_ENTITLEMENTS_UNAVAILABLE",
          "MEMBER_ACCESS_UNAVAILABLE",
          "MEMBER_SNAPSHOT_CHANGED",
          "FEATURE_CONFIGURATION_UNAVAILABLE",
          "MEMBER_DATA_UNAVAILABLE",
        ]);

        const code = safeCodes.has(error.code)
          ? error.code
          : "MEMBER_ACCESS_UNAVAILABLE";

        return res.status(503).json({
          success: false,

          ok: false,

          code,

          message:
            code === "MEMBER_SNAPSHOT_CHANGED"
              ? "Your membership changed. Please refresh your account."
              : "Unable to verify your membership right now. Please try again.",
        });
      }

      // ======================================================
      // UNEXPECTED ERROR
      // ======================================================

      logRequestError(
        req,

        {
          code: "PORTAL_BENEFITS_FAILED",
        },

        {
          scope:
            "portal_benefits_unexpected",
        }
      );

      return serverError(
        res,
        "Failed to load portal benefits."
      );
    }
  }

  return handler;
}

// ============================================================
// DEFAULT VERCEL SERVERLESS EXPORT
// ============================================================

export default createBenefitsHandler();