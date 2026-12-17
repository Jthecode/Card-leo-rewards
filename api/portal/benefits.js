
/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 96 — MEMBER BENEFITS API
 * ============================================================================
 *
 * File: api/portal/benefits.js
 * Method: GET
 *
 * Requires:
 * - lib/access-offers.js
 * - lib/member-entitlements.js
 * - lib/supabase-admin.js
 *
 * ============================================================================
 */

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

import * as defaultAccessOffers from "../../lib/access-offers.js";

// ============================================================================
// BENEFITS HANDLER
// ============================================================================

export function createBenefitsHandler({
  authenticate = verifyAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js")).supabaseAdmin,

  accessOffers = defaultAccessOffers,

  env = process.env,
} = {}) {
  let supabaseAdmin;

  const verifiedMemberships = new WeakMap();

  const {
    buildPortalAccessCatalog,
    fetchAllAccessOffers,
    filterAccessOffers,
    getAccessOffersIntegrationStatus,
    validateAccessOffersConfiguration,
  } = accessOffers;

  // ==========================================================================
  // CONFIGURATION
  // ==========================================================================

  const DEFAULT_TIMEZONE = "America/New_York";

  const DEFAULT_PORTAL_PATH = "/portal/index.html";
  const DEFAULT_BENEFITS_PATH = "/portal/benefits.html";

  const ACCESS_OFFERS_ENDPOINT = "/api/access/offers";
  const ACCESS_REDEEM_ENDPOINT = "/api/access/redeem-offer";
  const ACCESS_SYNC_ENDPOINT = "/api/access/sync-member";

  const DEFAULT_ACCESS_PAGE_SIZE = 100;
  const DEFAULT_ACCESS_MAX_PAGES = 100;

  const MAX_ACCESS_PAGE_SIZE = 100;
  const MAX_ACCESS_MAX_PAGES = 250;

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
  ]);

  // ==========================================================================
  // CARD LEO BASE BENEFITS
  // ==========================================================================

  const BASE_BENEFITS = [
    {
      code: "member_portal",
      title: "Member Portal Access",
      description:
        "Secure access to your Card Leo Rewards dashboard, profile, rewards activity, referral tower, benefits, allowance card, and account settings.",
      category: "core",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Included",
      featured: true,
      sortOrder: 10,
      href: "/portal/index.html",
    },
    {
      code: "access_perks_lifestyle",
      title: "Access Perks Lifestyle Savings",
      description:
        "Restaurants, shopping, travel, entertainment, fitness, grocery savings, local deals, and online offers through your Card Leo Rewards benefits portal.",
      category: "offers",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Access Perks",
      featured: true,
      sortOrder: 12,
      href: "/portal/benefits.html",
    },
    {
      code: "allowance_card",
      title: "Card Leo Member Allowance Card",
      description:
        "View your Card Leo allowance card, personal reward allowance, card readiness, and future eligible allowance funding activity.",
      category: "allowance",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Member Card",
      featured: true,
      sortOrder: 14,
      href: "/portal/card.html",
    },
    {
      code: "reward_tracking",
      title: "Reward Tracking",
      description:
        "Track your direct referral rewards, team rewards, available allowance, and recent reward activity in one place.",
      category: "rewards",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Included",
      featured: true,
      sortOrder: 20,
      href: "/portal/rewards.html",
    },
    {
      code: "support_access",
      title: "Member Support",
      description:
        "Get help with rewards, account questions, benefits access, allowance-card questions, and membership issues.",
      category: "support",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Included",
      featured: false,
      sortOrder: 30,
      href: "/portal/index.html",
    },
    {
      code: "company_building",
      title: "Growth Pool / Company-Building Tracking",
      description:
        "View company-building activity separately from your personal spendable member allowance.",
      category: "rewards",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Company Pool",
      featured: true,
      sortOrder: 40,
      href: "/portal/rewards.html",
    },
    {
      code: "referral_access",
      title: "Referral Program Access",
      description:
        "Copy and share your personal referral link, invite new members, and track direct and team referral activity.",
      category: "referrals",
      tiers: ["core", "silver", "gold", "platinum", "vip"],
      badge: "Popular",
      featured: true,
      sortOrder: 50,
      href: "/portal/referrals.html",
    },
    {
      code: "priority_support",
      title: "Priority Support Routing",
      description:
        "Priority routing for important membership and account support requests.",
      category: "support",
      tiers: ["gold", "platinum", "vip"],
      badge: "Priority",
      featured: true,
      sortOrder: 60,
      href: "/portal/index.html",
    },
    {
      code: "premium_offers",
      title: "Premium Member Offers",
      description:
        "Enhanced partner promotions and premium member savings available through the Access catalog.",
      category: "offers",
      tiers: ["silver", "gold", "platinum", "vip"],
      badge: "Perk",
      featured: true,
      sortOrder: 70,
      href: "/portal/benefits.html",
    },
    {
      code: "vip_concierge",
      title: "VIP Concierge Access",
      description:
        "Elevated member support and premium experiences for eligible VIP members.",
      category: "vip",
      tiers: ["vip"],
      badge: "VIP",
      featured: true,
      sortOrder: 80,
      href: "/portal/index.html",
    },
  ];

  // ==========================================================================
  // GENERAL UTILITIES
  // ==========================================================================

  function isObject(value) {
    return Boolean(value) &&
      typeof value === "object" &&
      !Array.isArray(value);
  }

  function normalizeText(value) {
    return String(value ?? "").trim();
  }

  function normalizeStatus(value) {
    return normalizeText(value || "").toLowerCase();
  }

  function normalizeBoolean(value, fallback = false) {
    if (typeof value === "boolean") {
      return value;
    }

    if (typeof value === "number") {
      return value !== 0;
    }

    const normalized = normalizeStatus(value);

    if (["true", "1", "yes", "y", "on"].includes(normalized)) {
      return true;
    }

    if (["false", "0", "no", "n", "off"].includes(normalized)) {
      return false;
    }

    return fallback;
  }

  function normalizeInteger(value, fallback = 0) {
    const parsed = Number.parseInt(String(value ?? ""), 10);

    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function normalizeNumber(value, fallback = null) {
    if (
      value === undefined ||
      value === null ||
      value === ""
    ) {
      return fallback;
    }

    const number = Number(value);

    return Number.isFinite(number) ? number : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function normalizeTier(value) {
    const tier = normalizeStatus(value || "core");

    return ["core", "silver", "gold", "platinum", "vip"]
      .includes(tier)
      ? tier
      : "core";
  }

  function titleCase(value) {
    return String(value || "")
      .split(/[\s_-]+/)
      .filter(Boolean)
      .map(
        (part) =>
          part.charAt(0).toUpperCase() +
          part.slice(1).toLowerCase()
      )
      .join(" ");
  }

  function money(value) {
    const number = Number(value || 0);

    return Number.isFinite(number)
      ? Number(number.toFixed(2))
      : 0;
  }

  function getTierRank(tier) {
    const order = {
      core: 1,
      silver: 2,
      gold: 3,
      platinum: 4,
      vip: 5,
    };

    return order[normalizeTier(tier)] || 1;
  }

  function getNextTier(tier) {
    const tiers = [
      "core",
      "silver",
      "gold",
      "platinum",
      "vip",
    ];

    const currentIndex = tiers.indexOf(normalizeTier(tier));

    if (
      currentIndex < 0 ||
      currentIndex === tiers.length - 1
    ) {
      return null;
    }

    return tiers[currentIndex + 1];
  }

  // ==========================================================================
  // OPTIONAL DATABASE SCHEMA DETECTION
  // ==========================================================================

  function isMissingOptionalTableOrColumn(error) {
    const code = String(error?.code || "");

    const message = String(
      error?.message || ""
    ).toLowerCase();

    const details = String(
      error?.details || ""
    ).toLowerCase();

    return (
      code === "42P01" ||
      code === "42703" ||
      code === "PGRST204" ||
      code === "PGRST205" ||
      message.includes("does not exist") ||
      message.includes("could not find") ||
      message.includes("schema cache") ||
      details.includes("does not exist") ||
      details.includes("could not find") ||
      details.includes("schema cache")
    );
  }

  // ==========================================================================
  // MEMBER DISPLAY INFORMATION
  // ==========================================================================

  function getDisplayName(member) {
    const fullName = normalizeText(member?.full_name);

    if (fullName) {
      return fullName;
    }

    const joined = [
      member?.first_name,
      member?.last_name,
    ]
      .map(normalizeText)
      .filter(Boolean)
      .join(" ");

    return joined || "Card Leo Member";
  }

  // ==========================================================================
  // MEMBERSHIP ELIGIBILITY
  // ==========================================================================

  function hasPortalAccess(member) {
    if (!member) {
      return false;
    }

    const entitlements = verifiedMemberships.get(member);

    if (
      !entitlements ||
      !entitlements.canAccessPortal ||
      !entitlements.membershipActive ||
      !entitlements.canUseBenefits
    ) {
      return false;
    }

    if (entitlements.membershipType === "founder") {
      return entitlements.isLifetimeFounder === true;
    }

    const status = normalizeStatus(member.status);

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
      ].some((value) => INACTIVE_STATUSES.has(value))
    ) {
      return false;
    }

    const paid = PAID_PAYMENT_STATUSES.has(paymentStatus);

    const active =
      ACTIVE_STATUSES.has(status) ||
      ACTIVE_MEMBERSHIP_STATUSES.has(membershipStatus) ||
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

    const status = normalizeStatus(member.status);

    if (["pending", "reviewing", ""].includes(status)) {
      return "pending";
    }

    if (["disabled", "suspended", "paused"].includes(status)) {
      return "suspended";
    }

    if (
      ["denied", "closed", "cancelled", "canceled"]
        .includes(status)
    ) {
      return status;
    }

    return status || "pending";
  }

  // ==========================================================================
  // ACCESS PERKS MEMBER STATUS AND IDENTITY
  // ==========================================================================

  function getAccessCustomerIdentifier(member) {
    return normalizeText(
      member?.access_member_identifier ||
      member?.member_customer_identifier
    );
  }

  function getStoredMemberKey(member) {
    return defaultAccessOffers.resolveAccessOffersMemberKey(
      member,
      {
        allowCustomerIdentifier: false,
      }
    );
  }

  function isAccessBlocked(member) {
    return [
      "SUSPEND",
      "SUSPENDED",
      "CLOSED",
      "INACTIVE",
      "DISABLED",
    ].includes(
      getAccessMemberStatus(member).toUpperCase()
    );
  }

  function validRedemptionIdentifier(value) {
    const identifier = normalizeText(value);

    return Boolean(identifier) &&
      identifier.length <= 256 &&
      ![".", ".."].includes(identifier) &&
      !/[\s\x00-\x1f\x7f]/.test(identifier);
  }

  function canClaimOffer(offer, redemptionReady) {
    return redemptionReady &&
      offer.active !== false &&
      (
        !offer.startsAt ||
        Date.parse(offer.startsAt) <= Date.now()
      ) &&
      (
        !offer.expiresAt ||
        Date.parse(offer.expiresAt) > Date.now()
      ) &&
      Boolean(
        offer.redeemable ||
        offer.requiresClaim
      );
  }

  function getAccessMemberStatus(member) {
    return normalizeText(
      member?.access_member_status || "pending"
    );
  }

  function getAccessPerksReady(member) {
    const raw = member?.access_perks_ready;

    if (typeof raw === "boolean") {
      return raw;
    }

    return getAccessMemberStatus(member).toUpperCase() === "OPEN";
  }

  function buildAccessPayload(member, accessCatalog = null) {
    const memberStatus = getAccessMemberStatus(member);

    const suspended = isAccessBlocked(member);

    const catalogReady =
      !suspended &&
      hasPortalAccess(member) &&
      accessCatalog?.loaded === true;

    return {
      member_identifier:
        getAccessCustomerIdentifier(member),

      member_customer_identifier:
        getAccessCustomerIdentifier(member),

      member_key_available:
        Boolean(getStoredMemberKey(member)),

      member_status:
        catalogReady ? "catalog_ready" : memberStatus,

      status:
        catalogReady ? "catalog_ready" : memberStatus,

      amt_member_status:
        memberStatus,

      amt_perks_ready:
        getAccessPerksReady(member),

      synced_at:
        member?.access_synced_at || null,

      suspended_at:
        member?.access_suspended_at || null,

      sync_error: normalizeText(member?.access_sync_error)
        ? "Previous Access member synchronization needs review."
        : "",

      perks_ready: catalogReady,
      benefits_ready: catalogReady,
      catalog_ready: catalogReady,
      ready: catalogReady,

      sync_endpoint: ACCESS_SYNC_ENDPOINT,
      offers_endpoint: ACCESS_OFFERS_ENDPOINT,
      redeem_endpoint: ACCESS_REDEEM_ENDPOINT,
    };
  }

  // ==========================================================================
  // SAFE MEMBER RESPONSE
  // ==========================================================================

  function sanitizeMember(member, accessCatalog = null) {
    if (!member) {
      return null;
    }

    const portalAccess = hasPortalAccess(member);

    const access = buildAccessPayload(member, accessCatalog);

    const paymentStatus = normalizeStatus(
      member.payment_status
    );

    const membershipStatus = normalizeStatus(
      member.membership_status
    );

    const approvalStatus = normalizeStatus(
      member.approval_status
    );

    const status =
      normalizeStatus(member.status) || "pending";

    const tier =
      normalizeTier(member.tier || "core");

    const entitlements =
      verifiedMemberships.get(member) || null;

    const isFounder =
      entitlements?.membershipType === "founder";

    return {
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

      activationFeeAmount:
        isFounder
          ? 0
          : normalizeNumber(member.activation_fee_amount, 25),

      activation_fee_amount:
        isFounder
          ? 0
          : normalizeNumber(member.activation_fee_amount, 25),

      monthlyFeeAmount:
        isFounder ? 0 : 20,

      monthly_fee_amount:
        isFounder ? 0 : 20,

      billingDay:
        isFounder ? null : 10,

      billing_day:
        isFounder ? null : 10,

      id:
        member.id || null,

      signupId:
        member.id || null,

      signup_id:
        member.id || null,

      email:
        member.email || null,

      firstName:
        member.first_name || "",

      first_name:
        member.first_name || "",

      lastName:
        member.last_name || "",

      last_name:
        member.last_name || "",

      fullName:
        getDisplayName(member),

      full_name:
        getDisplayName(member),

      name:
        getDisplayName(member),

      phone:
        member.phone || "",

      city:
        member.city || "",

      state:
        member.state || "",

      interest:
        member.interest || "",

      goals:
        member.goals || "",

      status:
        portalAccess ? "active" : status,

      payment_status:
        paymentStatus,

      membership_status:
        portalAccess ? "active" : membershipStatus,

      approval_status:
        portalAccess ? "approved" : approvalStatus,

      paymentStatus,

      membershipStatus:
        portalAccess ? "active" : membershipStatus,

      approvalStatus:
        portalAccess ? "approved" : approvalStatus,

      memberStatus:
        normalizeMemberStatus(member),

      tier,

      tierLabel:
        titleCase(tier),

      referralCode:
        member.referral_code || "",

      referral_code:
        member.referral_code || "",

      portalUserId:
        member.portal_user_id || null,

      portal_user_id:
        member.portal_user_id || null,

      portalLoginUrl:
        member.portal_login_url || DEFAULT_PORTAL_PATH,

      portal_login_url:
        member.portal_login_url || DEFAULT_PORTAL_PATH,

      portalAccess,

      portal_access:
        portalAccess,

      accessLevel: "member",
      access_level: "member",

      stripeCustomerId:
        member.stripe_customer_id || "",

      stripe_customer_id:
        member.stripe_customer_id || "",

      stripeSubscriptionId:
        member.stripe_subscription_id || "",

      stripe_subscription_id:
        member.stripe_subscription_id || "",

      accessMemberIdentifier:
        access.member_identifier,

      access_member_identifier:
        access.member_identifier,

      accessMemberStatus:
        access.member_status,

      access_member_status:
        access.member_status,

      accessPerksReady:
        access.perks_ready,

      access_perks_ready:
        access.perks_ready,

      benefitsReady:
        access.benefits_ready,

      benefits_ready:
        access.benefits_ready,

      emailVerified:
        Boolean(member.email_verified),

      emailVerifiedAt:
        member.email_verified_at || null,

      email_verified:
        Boolean(member.email_verified),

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

  // ==========================================================================
  // AUTHENTICATED MEMBER LOOKUP
  // ==========================================================================

  async function getSignupRecord({ memberId }) {
    if (!memberId) {
      return {
        data: null,
        error: null,
      };
    }

    return await supabaseAdmin
      .from("signups")
      .select("*")
      .eq("id", memberId)
      .limit(1)
      .maybeSingle();
  }

  async function getAuthenticatedMember(req, res) {
    const context = await authenticate(req);

    const entitlement = context?.entitlements;

    const requiredBooleans = [
      "membershipActive",
      "canAccessPortal",
      "canUseBenefits",
      "isLifetimeFounder",
      "requiresMonthlyPayment",
    ];

    if (
      !context?.member?.id ||
      !isObject(entitlement) ||
      !["regular", "founder"].includes(
        entitlement.membershipType
      ) ||
      requiredBooleans.some(
        (key) => typeof entitlement[key] !== "boolean"
      )
    ) {
      throw Object.assign(
        new Error("Membership permissions could not be verified."),
        {
          status: 503,
          code: "MEMBER_ENTITLEMENTS_UNAVAILABLE",
        }
      );
    }

    supabaseAdmin ||= await getClient();

    const { data: row, error } = await getSignupRecord({
      memberId: context.member.id,
    });

    if (
      error ||
      !row ||
      row.id !== context.member.id
    ) {
      throw Object.assign(
        new Error("Unable to load your member account."),
        {
          status: 503,
          code: "MEMBER_ACCESS_UNAVAILABLE",
        }
      );
    }

    for (const key of [
      "status",
      "payment_status",
      "membership_status",
      "account_status",
      "approval_status",
      "access_member_status",
    ]) {
      if (
        normalizeStatus(row[key]) !==
        normalizeStatus(context.member[key])
      ) {
        throw Object.assign(
          new Error("Membership changed. Please try again."),
          {
            status: 503,
            code: "MEMBER_SNAPSHOT_CHANGED",
          }
        );
      }
    }

    if (
      getAccessCustomerIdentifier(row) !==
        getAccessCustomerIdentifier(context.member) ||

      getStoredMemberKey(row) !==
        getStoredMemberKey(context.member)
    ) {
      throw Object.assign(
        new Error("Membership changed. Please try again."),
        {
          status: 503,
          code: "MEMBER_SNAPSHOT_CHANGED",
        }
      );
    }

    const member = { ...row };

    const entitlements = Object.freeze({
      ...entitlement,

      payoutEligible: null,

      requiresPayoutChecks: true,
    });

    verifiedMemberships.set(member, entitlements);

    // Lifetime founder display compatibility.

    if (entitlements.membershipType === "founder") {
      member.state = entitlements.founderState;

      if (
        entitlements.isLifetimeFounder &&
        entitlements.membershipActive &&
        entitlements.canAccessPortal &&
        entitlements.canUseBenefits
      ) {
        member.status = "active";
        member.payment_status = "paid";
        member.membership_status = "active";
      }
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
            ? "Your founder membership does not currently allow benefits access. Please contact support."
            : "Your account does not currently allow benefits access.",
          {
            authenticated: true,

            member: sanitizeMember(member),

            entitlements,

            requires_payment: requiresPayment,

            requiresPayment,

            founderReviewRequired:
              founder && entitlements.canAccessPortal,

            redirectTo: founder
              ? "/founders.html"
              : "/login.html?payment_required=1&next=%2Fportal%2Fbenefits.html",
          }
        ),
      };
    }

    return {
      member,
      response: null,
    };
  }

  // ==========================================================================
  // FEATURE FLAGS
  // ==========================================================================

  async function getFeatureFlags() {
    const fallback = {
      rewards_enabled: true,
      referrals_enabled: true,
      support_enabled: true,
      benefits_enabled: true,
      access_perks_enabled: true,
      allowance_card_enabled: true,
    };

    try {
      const { data, error } = await supabaseAdmin
        .from("system_settings")
        .select("value")
        .eq("key", "portal.features")
        .maybeSingle();

      if (error && isMissingOptionalTableOrColumn(error)) {
        return fallback;
      }

      if (error) {
        throw error;
      }

      return {
        rewards_enabled:
          data?.value?.rewards_enabled !== false,

        referrals_enabled:
          data?.value?.referrals_enabled !== false,

        support_enabled:
          data?.value?.support_enabled !== false,

        benefits_enabled:
          data?.value?.benefits_enabled !== false,

        access_perks_enabled:
          data?.value?.access_perks_enabled !== false,

        allowance_card_enabled:
          data?.value?.allowance_card_enabled !== false,
      };
    } catch {
      return fallback;
    }
  }

  // ==========================================================================
  // MEMBER ONBOARDING
  // ==========================================================================

  function buildDefaultOnboarding(member) {
    const safeMember = sanitizeMember(member);

    const emailVerified = Boolean(
      member?.email_verified ||
      member?.email_verified_at
    );

    const profileCompleted = Boolean(
      normalizeText(member?.first_name) &&
      normalizeText(member?.last_name) &&
      normalizeText(member?.email) &&
      normalizeText(member?.phone)
    );

    const rewardsActivated = hasPortalAccess(member);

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
      signup_id: safeMember.id,
      member_id: safeMember.id,

      accepted_terms:
        Boolean(member?.agreed),

      accepted_privacy:
        Boolean(member?.agreed),

      profile_completed:
        profileCompleted,

      email_verified:
        emailVerified,

      first_login_completed: true,

      rewards_activated:
        rewardsActivated,

      onboarding_percent:
        Math.max(0, Math.min(100, percent)),

      onboarding_status:
        percent >= 100 ? "complete" : "in_progress",
    };
  }

  // ==========================================================================
  // LEGACY REWARD ACCOUNT RESPONSE
  // ==========================================================================

  function buildDefaultRewardAccount(member) {
    return {
      signup_id: member?.id || null,
      member_id: member?.id || null,

      account_status:
        hasPortalAccess(member) ? "active" : "pending",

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

  async function queryOptionalSingleByMemberColumns({
    table,
    memberId,
    columns,
  }) {
    for (const column of columns) {
      const { data, error } = await supabaseAdmin
        .from(table)
        .select("*")
        .eq(column, memberId)
        .maybeSingle();

      if (!error) {
        return data || null;
      }

      if (isMissingOptionalTableOrColumn(error)) {
        continue;
      }

      throw error;
    }

    return null;
  }

  // ==========================================================================
  // STATIC CARD LEO BENEFITS
  // ==========================================================================

  function buildStaticBenefits(
    memberTier,
    featureFlags = {},
    member = {},
    accessCatalog = null
  ) {
    const normalizedTier = normalizeTier(memberTier);

    const tierRank = getTierRank(normalizedTier);

    const referralsEnabled =
      featureFlags.referrals_enabled !== false;

    const benefitsEnabled =
      featureFlags.benefits_enabled !== false;

    const rewardsEnabled =
      featureFlags.rewards_enabled !== false;

    const supportEnabled =
      featureFlags.support_enabled !== false;

    const accessPerksEnabled =
      featureFlags.access_perks_enabled !== false;

    const allowanceEnabled =
      featureFlags.allowance_card_enabled !== false;

    const access = buildAccessPayload(member, accessCatalog);

    if (!benefitsEnabled) {
      return [];
    }

    return BASE_BENEFITS
      .filter((benefit) => {
        if (
          benefit.code === "referral_access" &&
          !referralsEnabled
        ) {
          return false;
        }

        if (
          ["reward_tracking", "company_building"]
            .includes(benefit.code) &&
          !rewardsEnabled
        ) {
          return false;
        }

        if (
          ["support_access", "priority_support"]
            .includes(benefit.code) &&
          !supportEnabled
        ) {
          return false;
        }

        if (
          benefit.code === "access_perks_lifestyle" &&
          !accessPerksEnabled
        ) {
          return false;
        }

        if (
          benefit.code === "allowance_card" &&
          !allowanceEnabled
        ) {
          return false;
        }

        return true;
      })
      .map((benefit) => {
        const requiredTierRank = Math.min(
          ...benefit.tiers.map((tier) => getTierRank(tier))
        );

        let unlocked =
          benefit.tiers.includes(normalizedTier);

        let lockedReason = null;

        if (!unlocked && tierRank < requiredTierRank) {
          lockedReason =
            `Available starting at ${titleCase(
              benefit.tiers[0] || "core"
            )} tier.`;
        }

        if (benefit.code === "access_perks_lifestyle") {
          unlocked = access.perks_ready;

          if (!access.perks_ready) {
            lockedReason =
              accessCatalog?.reason === "access_member_suspended"
                ? "Your Access Perks membership is suspended."
                : accessCatalog?.message ||
                  "Access catalog availability has not been confirmed yet.";
          }
        }

        return {
          ...benefit,

          type: "cardleo",
          provider: "cardleo",

          requiredTier:
            benefit.tiers[0] || "core",

          unlocked,

          locked:
            !unlocked,

          lockedReason,

          claimable: false,
          redeemable: false,

          meta: benefit.code === "access_perks_lifestyle"
            ? {
                accessMemberIdentifier:
                  access.member_identifier,

                accessMemberStatus:
                  access.member_status,

                accessPerksReady:
                  access.perks_ready,

                accessSyncError:
                  access.sync_error,
              }
            : {},
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // ==========================================================================
  // DYNAMIC MEMBER BENEFITS
  // ==========================================================================

  function buildDynamicBenefits({
    member,
    onboarding,
    rewardAccount,
    referralsEnabled,
    rewardsEnabled,
    accessPerksEnabled,
    accessCatalog = null,
  }) {
    const benefits = [];

    const memberStatus = normalizeMemberStatus(member);

    const access = buildAccessPayload(member, accessCatalog);

    const onboardingPercent = Number(
      onboarding?.onboarding_percent || 0
    );

    const profileComplete = Boolean(
      onboarding?.profile_completed
    );

    const emailVerified =
      Boolean(onboarding?.email_verified) ||
      Boolean(member?.email_verified_at) ||
      Boolean(member?.email_verified);

    const rewardsActive = Boolean(
      onboarding?.rewards_activated
    );

    const directEarned = money(
      rewardAccount?.total_direct_referral_earned
    );

    const overrideEarned = money(
      rewardAccount?.total_override_earned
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

    const personalAllowanceEarned = money(
      directEarned + overrideEarned
    );

    // Member account status.

    benefits.push({
      code: "account_status",

      title: "Member Account Status",

      description: memberStatus === "active"
        ? "Your membership is active and your Card Leo portal is fully enabled."
        : "Your account is not fully active yet.",

      category: "account",

      badge:
        titleCase(memberStatus),

      featured: true,

      sortOrder: 5,

      unlocked:
        memberStatus === "active",

      locked:
        memberStatus !== "active",

      lockedReason: memberStatus === "active"
        ? null
        : "Activate your account to unlock the full member experience.",

      type: "cardleo",
      provider: "cardleo",

      claimable: false,
      redeemable: false,

      meta: {
        memberStatus,
      },
    });

    // Access Perks status.

    if (accessPerksEnabled !== false) {
      benefits.push({
        code: "access_perks_status",

        title: "Access Perks Member Status",

        description: access.perks_ready
          ? "Your Access benefits catalog was loaded successfully."
          : access.sync_error
            ? "Your Card Leo membership is active. Access catalog availability has not been confirmed."
            : "Your Card Leo membership is active. The Access catalog is not available yet.",

        category: "offers",

        badge: access.perks_ready
          ? "Active"
          : access.sync_error
            ? "Check Access"
            : "Unavailable",

        featured: true,

        sortOrder: 8,

        unlocked:
          access.perks_ready,

        locked:
          !access.perks_ready,

        lockedReason: access.perks_ready
          ? null
          : "Access catalog availability must be confirmed by a successful provider request.",

        href: DEFAULT_BENEFITS_PATH,

        type: "cardleo",
        provider: "access",

        claimable: false,
        redeemable: false,

        meta: {
          enabled:
            accessPerksEnabled !== false,

          accessMemberIdentifier:
            access.member_identifier,

          accessMemberStatus:
            access.member_status,

          accessSyncedAt:
            access.synced_at,

          accessSyncError:
            access.sync_error,

          accessPerksReady:
            access.perks_ready,
        },
      });
    }

    // Account onboarding.

    benefits.push({
      code: "onboarding_progress",

      title: "Onboarding Progress",

      description: onboardingPercent >= 100
        ? "Your onboarding is complete and your account is fully set up."
        : "Complete your remaining setup items to finish your Card Leo account.",

      category: "account",

      badge:
        `${Math.max(0, Math.min(100, onboardingPercent))}% Complete`,

      featured: true,

      sortOrder: 15,

      unlocked:
        onboardingPercent >= 100,

      locked:
        onboardingPercent < 100,

      lockedReason: onboardingPercent >= 100
        ? null
        : "Finish onboarding to complete account setup.",

      type: "cardleo",
      provider: "cardleo",

      claimable: false,
      redeemable: false,

      meta: {
        onboardingPercent,
        profileComplete,
        emailVerified,
        rewardsActive,
      },
    });

    // Rewards and allowance information.

    if (rewardsEnabled) {
      benefits.push({
        code: "member_allowance",

        title: "Personal Member Allowance",

        description: personalAllowanceEarned > 0
          ? "Your direct and team referral rewards are tracked separately as personal member allowance."
          : "Your personal allowance will grow from eligible direct and team referral rewards.",

        category: "allowance",

        badge:
          `$${personalAllowanceEarned.toFixed(2)} Earned`,

        featured: true,

        sortOrder: 18,

        unlocked: true,
        locked: false,
        lockedReason: null,

        href: "/portal/card.html",

        type: "cardleo",
        provider: "cardleo",

        claimable: false,
        redeemable: false,

        meta: {
          directEarned,

          teamEarned:
            overrideEarned,

          personalAllowanceEarned,

          growthPoolIncluded: false,
        },
      });

      benefits.push({
        code: "rewards_balance",

        title: "Current Rewards Earnings",

        description: totalRewardsEarned > 0
          ? "Your current tracked Card Leo rewards are available in your Rewards dashboard."
          : "Your rewards account is ready. Earnings will appear as eligible referral activity occurs.",

        category: "rewards",

        badge:
          `$${totalRewardsEarned.toFixed(2)} Earned`,

        featured: true,

        sortOrder: 25,

        unlocked: true,
        locked: false,
        lockedReason: null,

        href: "/portal/rewards.html",

        type: "cardleo",
        provider: "cardleo",

        claimable: false,
        redeemable: false,

        meta: {
          totalRewardsEarned,
          totalRewardsPaid,
        },
      });

      benefits.push({
        code: "growth_pool_status",

        title: "Growth Pool Status",

        description:
          "Growth Pool/company-building money is tracked separately from your personal spendable allowance.",

        category: "rewards",

        badge:
          `$${companyPending.toFixed(2)} Pending`,

        featured: true,

        sortOrder: 35,

        unlocked: true,
        locked: false,
        lockedReason: null,

        type: "cardleo",
        provider: "cardleo",

        claimable: false,
        redeemable: false,

        meta: {
          companyPending,
          companyReleased,
          companyForfeited,

          includedInAllowance: false,
        },
      });
    }

    // Referral sharing.

    if (referralsEnabled) {
      benefits.push({
        code: "referral_readiness",

        title: "Referral Sharing",

        description:
          "Copy your personal Card Leo referral link and send it directly to new recruits by text, email, social media, or messaging apps.",

        category: "referrals",

        badge:
          memberStatus === "active"
            ? "Ready"
            : "Almost Ready",

        featured: true,

        sortOrder: 75,

        unlocked:
          memberStatus === "active",

        locked:
          memberStatus !== "active",

        lockedReason: memberStatus === "active"
          ? null
          : "Your membership must be active before sharing your referral link.",

        href: "/portal/referrals.html",

        type: "cardleo",
        provider: "cardleo",

        claimable: false,
        redeemable: false,

        meta: {
          referralCode:
            member?.referral_code || "",

          directEarned,
          overrideEarned,
        },
      });
    }

    return benefits.sort(
      (a, b) => a.sortOrder - b.sortOrder
    );
  }

  // ==========================================================================
  // GROUP BENEFITS BY CATEGORY
  // ==========================================================================

  function groupBenefitsByCategory(benefits) {
    const groups = Object.create(null);

    for (const benefit of benefits) {
      const key = benefit.category || "other";

      if (!groups[key]) {
        groups[key] = [];
      }

      groups[key].push(benefit);
    }

    return Object.entries(groups).map(
      ([category, items]) => ({
        category,

        title:
          titleCase(category),

        count:
          items.length,

        unlockedCount:
          items.filter((item) => item.unlocked).length,

        lockedCount:
          items.filter((item) => item.locked).length,

        items: items.sort(
          (a, b) =>
            (a.sortOrder || 0) - (b.sortOrder || 0)
        ),
      })
    );
  }

  // ==========================================================================
  // ACCESS CATALOG QUERY PARAMETERS
  // ==========================================================================

  function getAccessCatalogOptions(req) {
    const query = req.query || {};

    const first = (value) =>
      Array.isArray(value) ? value[0] : value;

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

      latitude: normalizeNumber(
        first(query.latitude ?? query.lat),
        null
      ),

      longitude: normalizeNumber(
        first(
          query.longitude ??
          query.lng ??
          query.lon
        ),
        null
      ),

      radius: normalizeNumber(
        first(query.radius),
        null
      ),

      online: query.online !== undefined
        ? normalizeBoolean(first(query.online))
        : undefined,

      local: query.local !== undefined
        ? normalizeBoolean(first(query.local))
        : undefined,

      featured: query.featured !== undefined
        ? normalizeBoolean(first(query.featured))
        : undefined,

      debug: normalizeBoolean(
        first(query.debug),
        false
      ),
    };
  }

  function validateAccessCatalogOptions(options) {
    if (
      options.latitude !== null &&
      (
        options.latitude < -90 ||
        options.latitude > 90
      )
    ) {
      return "Latitude must be between -90 and 90.";
    }

    if (
      options.longitude !== null &&
      (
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
      return "Provide both latitude and longitude, or use a ZIP code.";
    }

    if (
      options.radius !== null &&
      options.radius <= 0
    ) {
      return "Radius must be greater than zero.";
    }

    return "";
  }

  // ==========================================================================
  // EMPTY ACCESS CATALOG RESPONSE
  // ==========================================================================

  function buildEmptyAccessCatalog({
    configured = false,
    ready = false,
    reason = "",
    message = "Access catalog availability has not been confirmed yet.",
  } = {}) {
    return {
      configured:
        Boolean(configured),

      ready:
        Boolean(ready),

      loaded: false,

      offers: [],
      benefits: [],
      categories: [],
      merchants: [],

      count: 0,
      fullFilteredCount: 0,
      rawCatalogCount: 0,
      pagesFetched: 0,
      hitSafetyLimit: false,

      reason:
        reason || null,

      message,
    };
  }

  // ==========================================================================
  // COMPLETE ACCESS OFFER DATA
  // ==========================================================================
  //
  // File 93 normalizes the provider response.
  // File 96 preserves the normalized data throughout the member portal.
  //
  // Supported display instruction categories:
  // - In-store Show
  // - In-store Print
  // - Call
  // - Online Link
  //
  // ==========================================================================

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
      offer.id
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

    // Preserve complete location addresses.

    const locations = (
      Array.isArray(offer.locations)
        ? offer.locations
        : []
    )
      .filter(isObject)
      .map((location) => ({
        ...location,

        address: normalizeText(
          location.address1 ||
          location.address
        ),

        address1: normalizeText(
          location.address1 ||
          location.address
        ),

        address2:
          normalizeText(location.address2),

        city:
          normalizeText(location.city),

        state:
          normalizeText(location.state),

        postalCode: normalizeText(
          location.postalCode ||
          location.postal_code
        ),

        postal_code: normalizeText(
          location.postalCode ||
          location.postal_code
        ),

        fullAddress:
          normalizeText(location.fullAddress) ||
          [
            location.address1 || location.address,
            location.address2,
            location.city,
            location.state,
            location.postalCode || location.postal_code,
            location.country,
          ]
            .map(normalizeText)
            .filter(Boolean)
            .join(", "),
      }));

    return {
      ...offer,

      offerKey,

      offer_key:
        offerKey,

      name:
        offer.title,

      // Business name compatibility fields.

      businessName:
        merchantName,

      merchantName,

      storeName:
        merchantName,

      merchantDescription: normalizeText(
        merchant.description ||
        offer.merchantDescription
      ),

      merchant: {
        ...merchant,

        name:
          merchantName,

        logo:
          logoUrl,

        logoUrl,

        locations,
      },

      // Merchant branding.

      logo:
        logoUrl,

      image:
        imageUrl,

      imageUrl,

      image_url:
        imageUrl,

      // Terms and complete addresses.

      terms,

      termsAndConditions:
        terms,

      locations,

      // Provider-supplied redemption instruction content.

      redemptionInstructions:
        instructions,

      redemptionTypes,

      redemptionMethod: normalizeText(
        offer.redemption?.method
      ),

      redemption: {
        ...offer.redemption,

        instructions,

        types:
          redemptionTypes,

        instructionsByType,

        endpoint:
          ACCESS_REDEEM_ENDPOINT,

        offerKey,
      },

      detailsUrl:
        `/portal/offer.html?offer_key=${encodeURIComponent(
          offerKey
        )}`,

      type: "access_offer",

      provider: "access",

      unlocked: true,

      locked: false,

      lockedReason: null,

      // Offer-specific redemption authorization is required.

      claimable:
        canClaimOffer(offer, redemptionReady),

      redeemable:
        Boolean(offer.redeemable),

      claimEndpoint:
        ACCESS_REDEEM_ENDPOINT,

      redeemEndpoint:
        ACCESS_REDEEM_ENDPOINT,

      claimMethod: "POST",

      claimPayload: {
        offerId: offerKey,
      },
    };
  }

  // ==========================================================================
  // LOAD ACCESS PERKS OFFERS
  // ==========================================================================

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
          "Access benefits are currently disabled.",
      });
    }

    if (!hasPortalAccess(member)) {
      return buildEmptyAccessCatalog({
        reason: "membership_not_eligible",

        message:
          "An active, paid Card Leo membership is required.",
      });
    }

    if (isAccessBlocked(member)) {
      return buildEmptyAccessCatalog({
        reason: "access_member_suspended",

        message:
          "Your Access Perks membership is suspended or inactive. Please contact support.",
      });
    }

    // Catalog requests prefer the provider key and retain the
    // existing customer-identifier fallback.

    const memberKey =
      defaultAccessOffers.resolveAccessOffersMemberKey(member);

    if (!memberKey) {
      return buildEmptyAccessCatalog({
        reason: "access_member_identifier_missing",

        message:
          "Your Card Leo account is missing its Access membership identity.",
      });
    }

    const queryError =
      validateAccessCatalogOptions(options);

    if (queryError) {
      return buildEmptyAccessCatalog({
        reason: "access_catalog_query_invalid",

        message:
          queryError,
      });
    }

    const validation =
      validateAccessOffersConfiguration();

    if (!validation.valid) {
      return buildEmptyAccessCatalog({
        reason: "access_offers_not_configured",

        message:
          "Access Offers is not fully configured. Please contact Card Leo support.",
      });
    }

    try {
      const result = await fetchAllAccessOffers({
        memberKey,

        member_key:
          memberKey,

        postalCode:
          options.postalCode || undefined,

        postal_code:
          options.postalCode || undefined,

        pageSize:
          options.pageSize,

        maxPages:
          options.maxPages,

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

        online:
          options.online,

        featured:
          options.featured,
      });

      const rawOffers = Array.isArray(result.offers)
        ? result.offers
        : [];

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

      // The catalog builder removes private redemption credentials.

      const catalog =
        buildPortalAccessCatalog(filtered);

      const redemptionReady = buildRedemptionStatus({
        member,

        accessCatalog: {
          loaded: true,
        },
      }).ready;

      const safeOffers = (
        Array.isArray(catalog.offers)
          ? catalog.offers
          : []
      )
        .filter(Boolean)
        .map(
          (offer) =>
            mapAccessOfferForBenefits(
              offer,
              redemptionReady
            )
        );

      return {
        configured: true,
        ready: true,
        loaded: true,

        offers:
          safeOffers,

        benefits:
          safeOffers,

        categories:
          catalog.categories || [],

        merchants:
          catalog.merchants || [],

        count:
          safeOffers.length,

        fullFilteredCount:
          safeOffers.length,

        rawCatalogCount:
          rawOffers.length,

        pagesFetched:
          result.pagesFetched || 0,

        pageSize:
          result.pageSize || options.pageSize,

        hitSafetyLimit:
          Boolean(result.hitSafetyLimit),

        pagination:
          result.pagination || null,

        reason: null,

        message: result.hitSafetyLimit
          ? "Access offers loaded up to the configured page limit. Additional offers may remain."
          : "Access catalog request completed successfully.",
      };

    } catch (error) {
      const status = Number(error?.status);

      const providerStatus =
        Number.isInteger(status) &&
        status >= 400 &&
        status <= 599
          ? status
          : null;

      const safeError = {
        code: "ACCESS_CATALOG_REQUEST_FAILED",

        status: providerStatus,
      };

      logRequestError(
        null,
        safeError,
        {
          scope: "portal_benefits_access_catalog",
        }
      );

      const message = providerStatus === 503
        ? "The Access Offers service is unavailable. Card Leo support must verify the configured Offers hostname and path or retry later."
        : providerStatus === 401 || providerStatus === 403
          ? "Access did not authorize the catalog request. Card Leo support must verify the environment, token, program access, and member record."
          : providerStatus === 404
            ? "Access could not find the requested catalog resource. Please contact Card Leo support."
            : providerStatus === 429
              ? "Access is receiving too many requests. Please try again shortly."
              : "Access could not load the benefits catalog. Please try again later.";

      return {
        ...buildEmptyAccessCatalog({
          configured: true,
          ready: false,

          reason:
            "access_catalog_request_failed",

          message,
        }),

        providerError: {
          ...safeError,

          message,
        },
      };
    }
  }

  // ==========================================================================
  // REDEMPTION INTEGRATION STATUS
  // ==========================================================================

  function buildRedemptionStatus({
    member,
    accessCatalog,
  }) {
    const path = normalizeText(
      env.ACCESS_REDEMPTION_ENDPOINT_PATH
    );

    const providerMethod = normalizeText(
      env.ACCESS_REDEMPTION_METHOD ?? "POST"
    ).toUpperCase();

    const memberField = normalizeText(
      env.ACCESS_REDEMPTION_MEMBER_ID_FIELD
    );

    const fieldUsesKey = [
      "member_key",
      "memberkey",
    ].includes(
      memberField.toLowerCase()
    );

    const keyRequired =
      fieldUsesKey ||
      path.includes("{member_key}");

    const memberKey =
      defaultAccessOffers.resolveAccessOffersMemberKey(
        member,
        {
          allowCustomerIdentifier: !keyRequired,
        }
      );

    const memberReady =
      hasPortalAccess(member) &&
      !isAccessBlocked(member) &&
      validRedemptionIdentifier(memberKey) &&
      (
        fieldUsesKey ||
        validRedemptionIdentifier(
          getAccessCustomerIdentifier(member)
        )
      );

    const offersReady =
      accessCatalog?.loaded === true;

    const endpointConfigured =
      Boolean(path) &&
      path !== "/" &&
      path.startsWith("/") &&
      !path.startsWith("//") &&
      !/[\\?#\s]/.test(path) &&
      !path.split("/").some(
        (part) => part === "." || part === ".."
      ) &&
      !/[{}]/.test(
        path
          .replaceAll("{offer_key}", "")
          .replaceAll("{offer_id}", "")
          .replaceAll("{member_key}", "")
      ) &&
      ["POST", "PUT", "PATCH"].includes(providerMethod);

    const fields = [
      normalizeText(
        env.ACCESS_REDEMPTION_OFFER_ID_FIELD
      ),

      memberField,

      normalizeText(
        env.ACCESS_REDEMPTION_PROGRAM_FIELD
      ) || "program_customer_identifier",

      normalizeText(
        env.ACCESS_REDEMPTION_ORGANIZATION_FIELD
      ) || "organization_customer_identifier",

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
      fields.every(
        (field) =>
          /^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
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
        .map((value) => value.trim())
        .filter(Boolean)
    );

    const supports = {
      code:
        enabled && types.has("code"),

      barcode:
        enabled && types.has("barcode"),

      qrCode:
        enabled &&
        (
          types.has("qr") ||
          types.has("qr_code") ||
          types.has("qrcode")
        ),

      onlineUrl:
        enabled &&
        (
          types.has("online") ||
          types.has("online_url") ||
          types.has("onlineurl")
        ),
    };

    const ready =
      memberReady &&
      offersReady &&
      enabled &&
      endpointConfigured &&
      fieldsConfigured &&
      Object.values(supports).some(Boolean);

    return {
      memberReady,

      offersReady,

      endpointConfigured,

      fieldsConfigured,

      memberKeyRequired:
        keyRequired,

      memberKeyAvailable:
        Boolean(getStoredMemberKey(member)),

      enabled,

      ready,

      endpoint:
        ACCESS_REDEEM_ENDPOINT,

      method: "POST",

      supports,

      note: ready
        ? "The configured redemption integration must validate the selected offer and return member-specific redemption material."
        : "Direct claims remain unavailable until the redemption integration and supported formats are verified and enabled.",
    };
  }

  // ==========================================================================
  // MEMBER ALLOWANCE CARD
  // ==========================================================================

  async function getOptionalMemberCard(memberId) {
    const { data, error } = await supabaseAdmin
      .from("member_cards")
      .select(
        [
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
        ].join(", ")
      )
      .eq("member_id", memberId)
      .maybeSingle();

    if (!error) {
      return data || null;
    }

    if (isMissingOptionalTableOrColumn(error)) {
      return null;
    }

    throw error;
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

        allowanceBalanceCents: 0,

        allowanceBalance: 0,

        href: "/portal/card.html",
      };
    }

    const lastFour = normalizeText(
      card.last_four
    );

    const balanceCents = Number(
      card.allowance_balance_cents || 0
    );

    return {
      exists: true,

      id:
        card.id,

      provider:
        normalizeText(card.provider || "lithic"),

      cardStatus:
        normalizeText(card.card_status || "not_created"),

      cardType:
        normalizeText(card.card_type || "virtual"),

      lastFour:
        lastFour || null,

      maskedNumber:
        lastFour
          ? `•••• •••• •••• ${lastFour}`
          : null,

      cardPaused:
        Boolean(card.card_paused),

      allowanceBalanceCents:
        balanceCents,

      allowanceBalance:
        money(balanceCents / 100),

      totalAllowanceLoaded: money(
        Number(card.total_allowance_loaded_cents || 0) / 100
      ),

      totalAllowanceSpent: money(
        Number(card.total_allowance_spent_cents || 0) / 100
      ),

      href: "/portal/card.html",
    };
  }

  // ==========================================================================
  // MAIN API REQUEST HANDLER
  // ==========================================================================

  async function handler(req, res) {
    setNoStore(res);

    res.setHeader(
      "Cache-Control",
      "private, no-store, no-cache, must-revalidate"
    );

    res.setHeader("Vary", "Cookie, Authorization");

    res.setHeader("CDN-Cache-Control", "no-store");

    res.setHeader("Vercel-CDN-Cache-Control", "no-store");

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

      // ----------------------------------------------------------------------
      // Authenticate member.
      // ----------------------------------------------------------------------

      const {
        member,
        response,
      } = await getAuthenticatedMember(req, res);

      if (!member) {
        return response;
      }

      let safeMember =
        sanitizeMember(member);

      const memberId =
        safeMember.id;

      const featureFlags =
        await getFeatureFlags();

      // ----------------------------------------------------------------------
      // Load account information.
      // ----------------------------------------------------------------------

      const [
        onboardingOptional,
        rewardAccountOptional,
        memberCardOptional,
      ] = await Promise.all([
        queryOptionalSingleByMemberColumns({
          table: "member_onboarding",

          memberId,

          columns: [
            "member_id",
            "signup_id",
            "profile_id",
          ],
        }),

        queryOptionalSingleByMemberColumns({
          table: "reward_accounts",

          memberId,

          columns: [
            "member_id",
            "signup_id",
            "profile_id",
          ],
        }),

        getOptionalMemberCard(memberId),
      ]);

      const onboarding =
        onboardingOptional ||
        buildDefaultOnboarding(member);

      const rewardAccount =
        rewardAccountOptional ||
        buildDefaultRewardAccount(member);

      const memberCard =
        buildMemberCardPayload(memberCardOptional);

      const tier =
        normalizeTier(member.tier || "core");

      const nextTier =
        getNextTier(tier);

      let access =
        buildAccessPayload(member);

      // ----------------------------------------------------------------------
      // Fetch Access Perks catalog.
      // ----------------------------------------------------------------------

      const catalogOptions =
        getAccessCatalogOptions(req);

      const accessCatalog = await loadAccessCatalog({
        member,
        featureFlags,
        options: catalogOptions,
      });

      safeMember =
        sanitizeMember(member, accessCatalog);

      access =
        buildAccessPayload(member, accessCatalog);

      // ----------------------------------------------------------------------
      // Build internal Card Leo benefits.
      // ----------------------------------------------------------------------

      const staticBenefits = buildStaticBenefits(
        tier,
        featureFlags,
        member,
        accessCatalog
      );

      const dynamicBenefits = buildDynamicBenefits({
        member,
        accessCatalog,
        onboarding,
        rewardAccount,

        referralsEnabled:
          featureFlags.referrals_enabled,

        rewardsEnabled:
          featureFlags.rewards_enabled,

        accessPerksEnabled:
          featureFlags.access_perks_enabled,
      });

      const cardLeoBenefits = [
        ...dynamicBenefits,
        ...staticBenefits,
      ].sort(
        (a, b) =>
          (a.sortOrder || 0) - (b.sortOrder || 0)
      );

      const cardLeoGroups =
        groupBenefitsByCategory(cardLeoBenefits);

      // ----------------------------------------------------------------------
      // Redemption readiness.
      // ----------------------------------------------------------------------

      const redemption = buildRedemptionStatus({
        member,
        accessCatalog,
      });

      // ----------------------------------------------------------------------
      // Calculate benefit counts.
      // ----------------------------------------------------------------------

      const unlockedCount = cardLeoBenefits.filter(
        (item) => item.unlocked
      ).length;

      const lockedCount = cardLeoBenefits.filter(
        (item) => item.locked
      ).length;

      const featuredBenefits = cardLeoBenefits
        .filter((item) => item.featured)
        .slice(0, 10);

      const accessOfferCount =
        accessCatalog.count || 0;

      const totalVisibleBenefits =
        cardLeoBenefits.length + accessOfferCount;

      // ----------------------------------------------------------------------
      // Request logging.
      // ----------------------------------------------------------------------

      logRequestSuccess(req, {
        scope: "portal_benefits",

        memberId,

        email:
          safeMember.email,

        tier,

        cardLeoBenefitCount:
          cardLeoBenefits.length,

        accessOfferCount,

        totalVisibleBenefits,

        accessMemberStatus:
          access.member_status,

        accessPerksReady:
          access.perks_ready,

        accessCatalogLoaded:
          accessCatalog.loaded,

        accessPagesFetched:
          accessCatalog.pagesFetched,

        redemptionReady:
          redemption.ready,
      });

      // ----------------------------------------------------------------------
      // Complete member benefits API response.
      // ----------------------------------------------------------------------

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

            nextTierLabel:
              nextTier ? titleCase(nextTier) : null,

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
                accessCatalog.categories?.length || 0,

              accessMerchants:
                accessCatalog.merchants?.length || 0,
            },
          },

          // Member information.

          member:
            safeMember,

          profile:
            safeMember,

          // Allowance card.

          memberCard,

          card:
            memberCard,

          // Access status.

          access,

          accessPerks: {
            enabled:
              featureFlags.access_perks_enabled !== false,

            ready:
              access.perks_ready,

            status:
              access.member_status,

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

            redemption_endpoint:
              ACCESS_REDEEM_ENDPOINT,
          },

          // Access Perks catalog and compatibility aliases.
          // Business names, complete addresses, and redemption instructions
          // are included in each of these offer arrays.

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

          // Redemption integration.

          redemption,

          claim: {
            enabled:
              redemption.ready,

            endpoint:
              ACCESS_REDEEM_ENDPOINT,

            method: "POST",

            instructions:
              "Direct claims require the verified redemption integration and offer-specific authorization. Catalog metadata alone does not authorize a claim.",
          },

          // Internal Card Leo benefits.

          benefits:
            cardLeoBenefits,

          cardLeoBenefits,

          featuredBenefits,

          groups:
            cardLeoGroups,

          categories:
            cardLeoGroups.map((group) => ({
              slug:
                group.category,

              name:
                group.title,

              count:
                group.count,

              unlockedCount:
                group.unlockedCount,

              lockedCount:
                group.lockedCount,
            })),

          featureFlags,

          onboarding,

          rewardAccount,

          // Search and location filters.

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

          // Portal navigation.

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

            accessSync:
              ACCESS_SYNC_ENDPOINT,

            accessOffers:
              ACCESS_OFFERS_ENDPOINT,

            redeemOffer:
              ACCESS_REDEEM_ENDPOINT,
          },

          // Optional integration diagnostics.

          integration: catalogOptions.debug
            ? {
                accessOffers:
                  getAccessOffersIntegrationStatus(),

                config: {
                  environment:
                    getAccessOffersIntegrationStatus().environment,

                  configured:
                    validateAccessOffersConfiguration().valid,
                },
              }
            : undefined,

          fetchedAt:
            new Date().toISOString(),
        },

        accessCatalog.loaded
          ? `Benefits loaded successfully. ${accessCatalog.count} Access offers are available.`
          : "Card Leo account benefits loaded. " +
            accessCatalog.message
      );

    } catch (error) {
      const status = Number(error?.status);

      // ----------------------------------------------------------------------
      // Authentication and membership errors.
      // ----------------------------------------------------------------------

      if ([401, 403, 503].includes(status)) {
        if (status === 401) {
          clearAuthCookies(res);

          return unauthorized(
            res,
            "Please sign in to view your Card Leo benefits."
          );
        }

        return res.status(status).json({
          ok: false,

          success: false,

          code:
            normalizeText(error.code) ||
            "MEMBER_ACCESS_UNAVAILABLE",

          message: status === 403
            ? "Your membership does not allow this request."
            : "Unable to verify your membership right now. Please try again.",
        });
      }

      // ----------------------------------------------------------------------
      // Unexpected server failure.
      // ----------------------------------------------------------------------

      logRequestError(
        req,
        {
          code: "PORTAL_BENEFITS_FAILED",
        },
        {
          scope: "portal_benefits_unexpected",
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

// ============================================================================
// DEFAULT VERCEL SERVERLESS API EXPORT
// ============================================================================

export default createBenefitsHandler();
