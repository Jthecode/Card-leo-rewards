// api/portal/benefits.js
// ============================================================
// CARD LEO REWARDS
// FILE 2 — MEMBER BENEFITS API
// ============================================================
//
// Supports:
// - Regular memberships
// - Verified Lifetime Founders
// - Server-side membership verification
// - Original database snapshot comparison
// - Access Development Offers API
// - Direct Card Leo redemption readiness
// - Member allowance cards
// - Reward account information
// - Member onboarding
// - Search and category filtering
// - ZIP code filtering
// - Offer pagination
// - Safe integration diagnostics
//
// No hosted Access Perks redirects.
// No CVT generation.
// No Stripe payment modifications.
// No automatic membership activation.
//
// ============================================================

// ============================================================
// IMPORTS
// ============================================================

import {
  getAuthenticatedMember,
  membershipFieldChanged,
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

import * as api from "../../lib/access-offers.js";

// ============================================================
// BASIC HELPERS
// ============================================================

const str = value =>
  String(value ?? "").trim();

const low = value =>
  str(value).toLowerCase();

const list = value =>
  Array.isArray(value)
    ? value
    : [];

const yes = value =>
  [
    "true",
    "1",
    "yes",
    "on",
    "enabled",
  ].includes(low(value));

const num = value =>
  Number.isFinite(Number(value))
    ? Number(value)
    : 0;

const title = value =>
  value
    ? value[0].toUpperCase() + value.slice(1)
    : null;

// ============================================================
// MEMBERSHIP TIERS
// ============================================================

const tiers = [
  "core",
  "silver",
  "gold",
  "platinum",
  "vip",
];

// ============================================================
// INACTIVE ACCOUNT STATUSES
// ============================================================

const inactive = new Set([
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

// ============================================================
// PROTECTED MEMBERSHIP SNAPSHOT FIELDS
// ============================================================

const fields = [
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

// ============================================================
// OPTIONAL DATABASE TABLES AND COLUMNS
// ============================================================

const missing = error =>
  [
    "42P01",
    "42703",
    "PGRST204",
    "PGRST205",
  ].includes(error?.code);

// ============================================================
// INTERNAL CARD LEO LINKS
// ============================================================

const links = {
  portal: "/portal/index.html",

  benefits: "/portal/benefits.html",

  rewards: "/portal/rewards.html",

  referrals: "/portal/referrals.html",

  card: "/portal/card.html",

  travel: "/portal/travel.html",

  support: "/portal/support.html",

  accessSync: "/api/access/sync-member",

  accessOffers: "/api/access/offers",

  accessOffer: "/api/access/offer",

  redeemOffer: "/api/access/redeem-offer",
};

// ============================================================
// SAFE SERVER ERRORS
// ============================================================

function fail(code) {
  throw Object.assign(
    new Error(code),
    {
      status: 503,
      code,
    }
  );
}

// ============================================================
// PORTAL FEATURE SETTINGS
// ============================================================

async function settings(db) {
  let result;

  try {
    result = await db
      .from("system_settings")
      .select("value")
      .eq("key", "portal.features")
      .maybeSingle();

  } catch {
    fail("FEATURE_CONFIGURATION_UNAVAILABLE");
  }

  if (
    result.error &&
    !missing(result.error)
  ) {
    fail("FEATURE_CONFIGURATION_UNAVAILABLE");
  }

  const flags = {};

  for (const name of [
    "benefits",
    "access_perks",
    "rewards",
    "referrals",
    "support",
    "allowance_card",
  ]) {
    const key = name + "_enabled";

    flags[key] = yes(
      result.data?.value?.[key] ?? true
    );
  }

  return flags;
}

// ============================================================
// OPTIONAL MEMBER RECORDS
// ============================================================
//
// An unavailable optional member record should not prevent
// authenticated members from loading their offer catalog.
//
// Required authentication and feature configuration checks
// remain separate.
//
// ============================================================

async function optional(
  db,
  table,
  id
) {
  const card = table === "member_cards";

  const select = card
    ? [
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
      ].join(",")
    : "*";

  try {
    const columns = card
      ? ["member_id"]
      : [
          "member_id",
          "signup_id",
          "profile_id",
        ];

    for (const col of columns) {
      const {
        data,
        error,
      } = await db
        .from(table)
        .select(select)
        .eq(col, id)
        .maybeSingle();

      if (missing(error)) {
        continue;
      }

      if (error) {
        throw error;
      }

      if (data) {
        return data[col] === id
          ? data
          : null;
      }
    }

  } catch {
    console.warn(
      "BENEFITS_OPTIONAL_RECORD_UNAVAILABLE",
      {
        table,
      }
    );
  }

  return null;
}

// ============================================================
// ACCESS CATALOG SEARCH OPTIONS
// ============================================================

function options(q) {
  const first = value =>
    Array.isArray(value)
      ? value[0]
      : value;

  const number = value =>
    str(first(value))
      ? Number(first(value))
      : null;

  const flag = value =>
    str(first(value))
      ? yes(first(value))
      : undefined;

  const limit = (value, max) =>
    Math.min(
      max,

      Math.max(
        1,

        Math.trunc(
          number(value) ?? 100
        ) || 100
      )
    );

  return {
    pageSize: limit(
      q.access_page_size ??
      q.per_page ??
      q.page_size ??
      q.pageSize,

      100
    ),

    maxPages: limit(
      q.access_max_pages ??
      q.max_pages ??
      q.maxPages,

      250
    ),

    search: str(
      first(
        q.search ??
        q.q ??
        q.query
      )
    ),

    category: str(
      first(
        q.category_key ??
        q.category
      )
    ),

    postalCode: str(
      first(
        q.postal_code ??
        q.postalCode ??
        q.zip_code ??
        q.zip
      )
    ),

    latitude: number(
      q.latitude ?? q.lat
    ),

    longitude: number(
      q.longitude ??
      q.lng ??
      q.lon
    ),

    radius: number(
      q.radius
    ),

    online: flag(
      q.online
    ),

    local: flag(
      q.local
    ),

    featured: flag(
      q.featured
    ),
  };
}

// ============================================================
// DIRECT REDEMPTION CONFIGURATION
// ============================================================

function redemption(
  env,
  info,
  access,
  key,
  stored
) {
  const get = (
    name,
    fallback = ""
  ) => str(
    env["ACCESS_REDEMPTION_" + name] ??
    fallback
  );

  const enabled = yes(
    get("ENABLED")
  );

  // ==========================================================
  // REDEMPTION ENDPOINT VALIDATION
  // ==========================================================

  const path = get(
    "ENDPOINT_PATH"
  ).replace(
    /\{(?:offer_key|offer_id|member_key)\}/g,
    "id"
  );

  const endpointConfigured =
    /^\/(?!\/).+/.test(path) &&

    !/[{}\\?#%\s\x00-\x1f\x7f]/.test(path) &&

    !path.split("/").some(
      part =>
        part === "." ||
        part === ".."
    ) &&

    [
      "POST",
      "PUT",
      "PATCH",
    ].includes(
      get(
        "METHOD",
        "POST"
      ).toUpperCase()
    );

  // ==========================================================
  // PROVIDER REQUEST FIELD CONFIGURATION
  // ==========================================================

  const names = [
    get("OFFER_ID_FIELD"),

    get("MEMBER_ID_FIELD"),

    get(
      "PROGRAM_FIELD",
      "program_customer_identifier"
    ),

    get(
      "ORGANIZATION_FIELD",
      "organization_customer_identifier"
    ),

    get(
      "LOCATION_ID_FIELD",
      "location_id"
    ),

    get(
      "TYPE_FIELD",
      "redemption_type"
    ),
  ];

  const fieldsConfigured =
    new Set(names).size === names.length &&

    names.every(
      name =>
        /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) &&

        ![
          "constructor",
          "prototype",
          "access_token",
          "authorization",
        ].includes(low(name))
    );

  // ==========================================================
  // SUPPORTED REDEMPTION TYPES
  // ==========================================================

  const types = low(
    get("SUPPORTED_TYPES")
  )
    .split(",")
    .map(
      value =>
        value
          .trim()
          .replace(/[\s-]+/g, "_")
    );

  const has = values =>
    enabled &&
    values
      .split(" ")
      .some(
        value => types.includes(value)
      );

  const supports = {
    code: has(
      "code coupon coupon_code promo promo_code"
    ),

    barcode: has(
      "barcode bar_code"
    ),

    qrCode: has(
      "qr qr_code qrcode"
    ),

    onlineUrl: has(
      "online online_url onlineurl online_link onlinelink"
    ),
  };

  // ==========================================================
  // MEMBER REDEMPTION ELIGIBILITY
  // ==========================================================

  const memberReady =
    access.amt_perks_ready &&
    key === access.member_identifier;

  const allowed =
    info.environment !== "production" ||

    !env.VERCEL_ENV ||

    env.VERCEL_ENV === "production";

  const ready =
    memberReady &&

    access.catalog_ready &&

    enabled &&

    endpointConfigured &&

    fieldsConfigured &&

    info.configured === true &&

    allowed &&

    Object.values(supports).some(Boolean);

  return {
    memberReady,

    offersReady: access.catalog_ready,

    enabled,

    ready,

    endpointConfigured,

    fieldsConfigured,

    memberKeyRequired: true,

    memberKeyAvailable: Boolean(key),

    storedMemberKeyAvailable:
      Boolean(stored),

    supports,

    endpoint: links.redeemOffer,

    method: "POST",

    note: ready
      ? "Eligible offers can be redeemed here."
      : "Direct redemption is unavailable.",
  };
}

// ============================================================
// MAP ACCESS OFFER FOR CARD LEO BENEFITS
// ============================================================
//
// Offers passed into this function must already be sanitized
// through buildPortalAccessCatalog by lib/access-offers.js.
//
// ============================================================

function mapOffer(
  offer,
  ready
) {
  const key = str(
    offer.accessOfferId ||
    offer.offerKey ||
    offer.offer_key
  );

  const merchant =
    offer.merchant || {};

  const redemptionInfo =
    offer.redemption || {};

  const name = str(
    offer.businessName ||
    offer.merchantName ||
    merchant.name
  );

  const logo = str(
    merchant.logo ||
    merchant.logoUrl ||
    offer.logo
  );

  const image = str(
    offer.image ||
    offer.imageUrl ||
    logo
  );

  const terms = str(
    offer.terms ||
    offer.termsAndConditions
  );

  // ==========================================================
  // MERCHANT LOCATIONS
  // ==========================================================

  const locations = list(
    offer.locations
  ).map(location => {
    const address = str(
      location.address1 ||
      location.address
    );

    const postalCode = str(
      location.postalCode ||
      location.postal_code
    );

    const fullAddress =
      str(location.fullAddress) ||

      [
        address,
        location.address2,
        location.city,
        location.state,
        postalCode,
        location.country,
      ]
        .map(str)
        .filter(Boolean)
        .join(", ");

    return {
      ...location,

      address,

      address1: address,

      postalCode,

      postal_code: postalCode,

      fullAddress,
    };
  });

  // ==========================================================
  // OFFER CLAIM ELIGIBILITY
  // ==========================================================

  const claimable =
    ready &&

    /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(
      key
    ) &&

    !/^access-offer-\d+$/i.test(key) &&

    offer.active !== false &&

    (
      !offer.startsAt ||

      Date.parse(
        offer.startsAt
      ) <= Date.now()
    ) &&

    (
      !offer.expiresAt ||

      Date.parse(
        offer.expiresAt
      ) > Date.now()
    ) &&

    Boolean(
      offer.redeemable ||
      offer.requiresClaim
    );

  // ==========================================================
  // SAFE PORTAL OFFER RESPONSE
  // ==========================================================

  return {
    ...offer,

    offerKey: key || null,

    offer_key: key || null,

    accessOfferId: key || null,

    name: offer.title,

    businessName: name,

    merchantName: name,

    storeName: name,

    merchantDescription: str(
      merchant.description ||
      offer.merchantDescription
    ),

    merchant: {
      ...merchant,

      name,

      logo,

      logoUrl: logo,

      locations,
    },

    logo,

    image,

    imageUrl: image,

    image_url: image,

    terms,

    termsAndConditions: terms,

    locations,

    // ========================================================
    // REDEMPTION INFORMATION
    // ========================================================

    redemptionInstructions: str(
      redemptionInfo.instructions
    ),

    redemptionTypes: list(
      redemptionInfo.types
    ),

    redemptionMethod: str(
      redemptionInfo.method
    ),

    redemption: {
      ...redemptionInfo,

      instructionsByType: list(
        redemptionInfo.instructionsByType
      ),

      endpoint: links.redeemOffer,

      offerKey: key || null,
    },

    // ========================================================
    // CARD LEO INTERNAL OFFER ENDPOINTS
    // ========================================================

    detailsUrl: key
      ? links.accessOffer +
        "?offer_key=" +
        encodeURIComponent(key)
      : null,

    type: "access_offer",

    provider: "access",

    unlocked: true,

    locked: false,

    lockedReason: null,

    claimable,

    redeemable: Boolean(
      offer.redeemable
    ),

    claimEndpoint: links.redeemOffer,

    redeemEndpoint: links.redeemOffer,

    claimMethod: "POST",

    claimPayload: claimable
      ? {
          offerId: key,

          offer_key: key,
        }
      : null,
  };
}

// ============================================================
// ACCESS CATALOG
// ============================================================

async function catalog(
  accessOffers,
  flags,
  blocked,
  key,
  query
) {
  // ==========================================================
  // EMPTY CATALOG RESPONSE
  // ==========================================================

  const empty = (
    reason,
    message,
    providerStatus
  ) => ({
    configured:
      reason !== "access_offers_not_configured",

    ready: false,

    loaded: false,

    offers: [],

    benefits: [],

    merchants: [],

    categories: [],

    count: 0,

    fullFilteredCount: 0,

    rawCatalogCount: 0,

    pagesFetched: 0,

    hitSafetyLimit: false,

    pagination: null,

    reason,

    message,

    providerError: providerStatus
      ? {
          status: providerStatus,
        }
      : null,
  });

  // ==========================================================
  // FEATURE SETTINGS
  // ==========================================================

  if (
    !flags.benefits_enabled ||
    !flags.access_perks_enabled
  ) {
    return empty(
      "access_perks_disabled",
      "Member savings are disabled."
    );
  }

  // ==========================================================
  // SUSPENDED ACCESS MEMBERSHIP
  // ==========================================================

  if (blocked) {
    return empty(
      "access_member_suspended",
      "Your benefits are inactive. Contact support."
    );
  }

  // ==========================================================
  // MEMBER IDENTIFIER
  // ==========================================================

  if (!key) {
    return empty(
      "access_member_identifier_missing",
      "Your Access identity requires verification."
    );
  }

  // ==========================================================
  // QUERY VALIDATION
  // ==========================================================

  const {
    latitude,
    longitude,
    radius,
  } = query;

  if (
    query.search.length > 150 ||

    query.category.length > 150 ||

    query.postalCode.length > 20 ||

    (
      (latitude === null) !==
      (longitude === null)
    ) ||

    (
      latitude !== null &&

      !(
        Math.abs(latitude) <= 90 &&
        Math.abs(longitude) <= 180
      )
    ) ||

    (
      radius !== null &&

      !(
        Number.isFinite(radius) &&
        radius > 0
      )
    )
  ) {
    return empty(
      "access_catalog_query_invalid",
      "Check your search and location."
    );
  }

  try {
    // ========================================================
    // OFFERS CONFIGURATION
    // ========================================================

    if (
      !accessOffers
        .validateAccessOffersConfiguration()
        .valid
    ) {
      return empty(
        "access_offers_not_configured",
        "The offer catalog requires configuration review."
      );
    }

    // ========================================================
    // PREPARE OFFERS REQUEST
    // ========================================================

    const args = Object.fromEntries(
      Object.entries(query).filter(
        ([, value]) =>
          value != null &&
          value !== ""
      )
    );

    const result =
      await accessOffers.fetchAllAccessOffers({
        ...args,

        memberKey: key,

        member_key: key,

        postal_code:
          query.postalCode || undefined,
      });

    // ========================================================
    // VALIDATE PROVIDER RESPONSE
    // ========================================================

    if (
      result.success === false ||

      result.ok === false ||

      !Array.isArray(result.offers)
    ) {
      throw new Error();
    }

    // ========================================================
    // FILTER PROVIDER OFFERS
    // ========================================================

    const filtered =
      accessOffers.filterAccessOffers(
        result.offers,

        {
          search: query.search,

          category: query.category,

          online: query.online,

          local: query.local,

          featured: query.featured,

          active: true,
        }
      );

    // ========================================================
    // SANITIZE OFFERS FOR THE MEMBER PORTAL
    // ========================================================

    const safe =
      accessOffers.buildPortalAccessCatalog(
        filtered
      );

    if (!Array.isArray(safe.offers)) {
      throw new Error();
    }

    const offers =
      safe.offers.filter(Boolean);

    const pagination =
      result.pagination;

    // ========================================================
    // SUCCESSFUL CATALOG RESPONSE
    // ========================================================

    return {
      loaded: true,

      ready: true,

      configured: true,

      offers,

      benefits: offers,

      merchants: list(
        safe.merchants
      ),

      categories: list(
        safe.categories
      ),

      count: offers.length,

      fullFilteredCount: offers.length,

      rawCatalogCount: result.offers.length,

      pagesFetched:
        result.pagesFetched || 0,

      pageSize:
        result.pageSize ||
        query.pageSize,

      hitSafetyLimit: Boolean(
        result.hitSafetyLimit
      ),

      reason: null,

      providerError: null,

      pagination: pagination
        ? {
            page: pagination.page,

            nextPage:
              pagination.nextPage,

            totalPages:
              pagination.totalPages,

            total:
              pagination.total,

            hasMore:
              pagination.hasMore,
          }
        : null,

      message: result.hitSafetyLimit
        ? "Offers loaded up to the page limit."
        : offers.length
          ? "Offers loaded."
          : "No matching offers.",
    };

  } catch (error) {
    const providerStatus = Number(
      error?.status
    );

    return empty(
      "access_catalog_request_failed",

      "Unable to load offers. Please refresh.",

      providerStatus >= 400 &&
      providerStatus <= 599
        ? providerStatus
        : 502
    );
  }
}

// ============================================================
// MEMBER ONBOARDING, REWARDS AND ALLOWANCE CARD
// ============================================================

function extras(
  member,
  onboardingRecord,
  reward,
  cardRecord
) {
  // ==========================================================
  // DEFAULT ONBOARDING
  // ==========================================================

  const verified = Boolean(
    member.email_verified ||
    member.email_verified_at
  );

  const profile = [
    member.first_name,

    member.last_name,

    member.email,

    member.phone,
  ].every(
    value => str(value)
  );

  const percent =
    30 +

    (verified ? 30 : 0) +

    (profile ? 40 : 0);

  const ids = {
    signup_id: member.id,

    member_id: member.id,
  };

  const onboarding = {
    ...ids,

    accepted_terms: Boolean(
      member.agreed
    ),

    accepted_privacy: Boolean(
      member.agreed
    ),

    profile_completed: profile,

    email_verified: verified,

    first_login_completed: true,

    rewards_activated: true,

    onboarding_percent: percent,

    onboarding_status:
      percent === 100
        ? "complete"
        : "in_progress",
  };

  // ==========================================================
  // MERGE PERMITTED ONBOARDING FIELDS
  // ==========================================================

  for (const key of Object.keys(onboarding)) {
    if (
      !(key in ids) &&

      onboardingRecord?.[key] != null
    ) {
      onboarding[key] =
        onboardingRecord[key];
    }
  }

  // ==========================================================
  // REWARD ACCOUNT
  // ==========================================================

  const rewardAccount = {
    ...ids,

    account_status:
      reward?.account_status ||
      "active",
  };

  const rewardAmounts = [
    "total_cardleo_allocated",

    "total_direct_referral_earned",

    "total_override_earned",

    "company_building_pending",

    "company_building_released",

    "company_building_forfeited",

    "total_member_revenue_processed",

    "total_rewards_earned",

    "total_rewards_paid",
  ];

  for (const key of rewardAmounts) {
    rewardAccount[key] = num(
      reward?.[key]
    );
  }

  const rewardDates = [
    "last_membership_paid_at",

    "last_direct_referral_at",

    "last_override_at",

    "last_company_building_release_at",
  ];

  for (const key of rewardDates) {
    rewardAccount[key] =
      reward?.[key] ?? null;
  }

  // ==========================================================
  // SAFE MEMBER CARD
  // ==========================================================

  const lastFour =
    /^\d{4}$/.test(
      str(cardRecord?.last_four)
    )
      ? str(cardRecord.last_four)
      : null;

  const card = {
    exists: Boolean(cardRecord),

    id: cardRecord?.id,

    provider:
      cardRecord?.provider ||
      "lithic",

    cardStatus:
      cardRecord?.card_status ||
      "not_created",

    cardType:
      cardRecord?.card_type ||
      "virtual",

    lastFour,

    maskedNumber: lastFour
      ? "**** **** **** " + lastFour
      : null,

    cardPaused: Boolean(
      cardRecord?.card_paused
    ),

    href: links.card,

    allowanceBalanceCents: num(
      cardRecord?.allowance_balance_cents
    ),

    allowanceBalance:
      num(
        cardRecord?.allowance_balance_cents
      ) / 100,

    totalAllowanceLoaded:
      num(
        cardRecord?.total_allowance_loaded_cents
      ) / 100,

    totalAllowanceSpent:
      num(
        cardRecord?.total_allowance_spent_cents
      ) / 100,
  };

  return {
    onboarding,

    rewardAccount,

    card,

    memberCard: card,
  };
}

// ============================================================
// INTERNAL CARD LEO BENEFITS
// ============================================================

function internal(
  tier,
  flags,
  access,
  accessCatalog,
  extra,
  member
) {
  const rewardAccount =
    extra.rewardAccount;

  const items = [];

  // ==========================================================
  // INTERNAL BENEFIT BUILDER
  // ==========================================================

  function add(
    order,
    code,
    name,
    category,
    page,
    badge,
    description,
    min = 0,
    meta = {}
  ) {
    if (
      !flags.benefits_enabled ||

      (
        category === "offers" &&
        !flags.access_perks_enabled
      ) ||

      (
        [
          "support",
          "rewards",
          "referrals",
        ].includes(category) &&

        !flags[category + "_enabled"]
      ) ||

      (
        page === "card" &&
        !flags.allowance_card_enabled
      )
    ) {
      return;
    }

    const reason =
      tiers.indexOf(tier) < min

        ? "Requires " +
          title(tiers[min]) +
          " tier."

        : category === "offers" &&
          !accessCatalog.loaded

          ? accessCatalog.message

          : null;

    items.push({
      code,

      title: name,

      category,

      href: links[page],

      badge,

      description,

      sortOrder: order,

      tiers: tiers.slice(min),

      requiredTier: tiers[min],

      featured: order !== 30,

      unlocked: !reason,

      locked: Boolean(reason),

      lockedReason: reason,

      type: "cardleo",

      provider: "cardleo",

      claimable: false,

      redeemable: false,

      meta,
    });
  }

  // ==========================================================
  // ACCOUNT STATUS
  // ==========================================================

  add(
    5,

    "account_status",

    "Member Account Status",

    "account",

    "portal",

    "Active",

    "Your membership is active."
  );

  // ==========================================================
  // ACCESS PERKS STATUS
  // ==========================================================

  add(
    8,

    "access_perks_status",

    "Access Perks Member Status",

    "offers",

    "benefits",

    accessCatalog.loaded
      ? "Available"
      : "Unavailable",

    accessCatalog.message,

    0,

    {
      catalogReady:
        access.catalog_ready,

      accessPerksReady:
        access.amt_perks_ready,
    }
  );

  // ==========================================================
  // MEMBER PORTAL
  // ==========================================================

  add(
    10,

    "member_portal",

    "Member Portal Access",

    "core",

    "portal",

    "Included",

    "Manage your membership."
  );

  // ==========================================================
  // LIFESTYLE SAVINGS
  // ==========================================================

  add(
    12,

    "access_perks_lifestyle",

    "Card Leo Lifestyle Savings",

    "offers",

    "benefits",

    "Member Savings",

    "Explore local and online discounts."
  );

  // ==========================================================
  // MEMBER ALLOWANCE CARD
  // ==========================================================

  add(
    14,

    "allowance_card",

    "Card Leo Member Allowance Card",

    "allowance",

    "card",

    "Member Card",

    "View your card and allowance activity."
  );

  // ==========================================================
  // ONBOARDING
  // ==========================================================

  add(
    15,

    "onboarding_progress",

    "Onboarding Progress",

    "account",

    "portal",

    extra.onboarding.onboarding_percent + "%",

    "Review your account setup."
  );

  // ==========================================================
  // PERSONAL MEMBER ALLOWANCE
  // ==========================================================

  add(
    18,

    "member_allowance",

    "Personal Member Allowance",

    "rewards",

    "rewards",

    "Allowance",

    "Review direct and team earnings.",

    0,

    {
      personalAllowanceEarned:
        rewardAccount.total_direct_referral_earned +

        rewardAccount.total_override_earned,
    }
  );

  // ==========================================================
  // REWARD TRACKING
  // ==========================================================

  add(
    20,

    "reward_tracking",

    "Reward Tracking",

    "rewards",

    "rewards",

    "Included",

    "Track your referral activity."
  );

  // ==========================================================
  // REWARDS BALANCE
  // ==========================================================

  add(
    25,

    "rewards_balance",

    "Current Rewards Earnings",

    "rewards",

    "rewards",

    "Rewards",

    "Review recorded rewards.",

    0,

    {
      totalRewardsEarned:
        rewardAccount.total_rewards_earned,

      totalRewardsPaid:
        rewardAccount.total_rewards_paid,
    }
  );

  // ==========================================================
  // MEMBER SUPPORT
  // ==========================================================

  add(
    30,

    "support_access",

    "Member Support",

    "support",

    "support",

    "Included",

    "Get help with your account."
  );

  // ==========================================================
  // GROWTH POOL STATUS
  // ==========================================================

  add(
    35,

    "growth_pool_status",

    "Growth Pool Status",

    "rewards",

    "rewards",

    "Growth Pool",

    "Review your growth pool activity.",

    0,

    {
      companyPending:
        rewardAccount.company_building_pending,

      companyReleased:
        rewardAccount.company_building_released,

      companyForfeited:
        rewardAccount.company_building_forfeited,
    }
  );

  // ==========================================================
  // GROWTH POOL TRACKING
  // ==========================================================

  add(
    40,

    "company_building",

    "Growth Pool Tracking",

    "rewards",

    "rewards",

    "Growth Pool",

    "View eligible activity."
  );

  // ==========================================================
  // REFERRAL PROGRAM
  // ==========================================================

  add(
    50,

    "referral_access",

    "Referral Program Access",

    "referrals",

    "referrals",

    "Popular",

    "Track your referral network."
  );

  // ==========================================================
  // PRIORITY SUPPORT
  // ==========================================================

  add(
    60,

    "priority_support",

    "Priority Support Routing",

    "support",

    "support",

    "Priority",

    "Get priority assistance.",

    2
  );

  // ==========================================================
  // PREMIUM OFFERS
  // ==========================================================

  add(
    70,

    "premium_offers",

    "Premium Member Offers",

    "offers",

    "benefits",

    "Perk",

    "Browse premium offers.",

    1
  );

  // ==========================================================
  // REFERRAL SHARING
  // ==========================================================

  add(
    75,

    "referral_readiness",

    "Referral Sharing",

    "referrals",

    "referrals",

    member.referral_code
      ? "Ready"
      : "Pending",

    "Manage your referral link."
  );

  // ==========================================================
  // VIP CONCIERGE
  // ==========================================================

  add(
    80,

    "vip_concierge",

    "VIP Concierge Access",

    "vip",

    "support",

    "VIP",

    "Get VIP assistance.",

    4
  );

  return items;
}

// ============================================================
// MAIN BENEFITS HANDLER FACTORY
// ============================================================

export function createBenefitsHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  accessOffers = api,

  env = process.env,

} = {}) {
  return async function handler(req, res) {
    // ========================================================
    // PRIVATE MEMBER RESPONSE HEADERS
    // ========================================================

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

    // ========================================================
    // REQUEST METHOD
    // ========================================================

    if (req.method !== "GET") {
      return methodNotAllowed(
        res,
        ["GET"],
        "Use GET."
      );
    }

    try {
      // ======================================================
      // AUTHENTICATE MEMBER
      // ======================================================

      const context = await authenticate(req);

      const identity = context?.member;

      const entitlement =
        context?.entitlements;

      // ======================================================
      // VERIFY AUTHENTICATED ENTITLEMENTS
      // ======================================================

      if (
        !identity?.id ||

        ![
          "regular",
          "founder",
        ].includes(
          entitlement?.membershipType
        ) ||

        [
          "membershipActive",

          "canAccessPortal",

          "canUseBenefits",

          "isLifetimeFounder",

          "requiresMonthlyPayment",
        ].some(
          key =>
            typeof entitlement[key] !== "boolean"
        )
      ) {
        fail("MEMBER_ENTITLEMENTS_UNAVAILABLE");
      }

      // ======================================================
      // LOAD CURRENT MEMBER RECORD
      // ======================================================

      const db = await getClient();

      const {
        data: memberRecord,
        error,
      } = await db
        .from("signups")
        .select("*")
        .eq("id", identity.id)
        .limit(1)
        .maybeSingle();

      if (
        error ||
        memberRecord?.id !== identity.id
      ) {
        fail("MEMBER_ACCESS_UNAVAILABLE");
      }

      // ======================================================
      // MEMBERSHIP SNAPSHOT CORRECTION
      //
      // Uses the private original database snapshot introduced
      // in File 1.
      //
      // Prevents false verification failures caused by comparing
      // normalized values against original stored values.
      //
      // Actual protected field changes still block the request.
      // ======================================================

      if (
        fields.some(
          field =>
            membershipFieldChanged(
              identity,
              memberRecord,
              field
            )
        )
      ) {
        fail("MEMBER_SNAPSHOT_CHANGED");
      }

      // ======================================================
      // MEMBERSHIP CLASSIFICATION
      // ======================================================

      const founder =
        entitlement.membershipType === "founder";

      // ======================================================
      // REGULAR MEMBER PAYMENT VERIFICATION
      // ======================================================

      const regularOK =
        ![
          memberRecord.status,

          memberRecord.payment_status,

          memberRecord.membership_status,

          memberRecord.approval_status,
        ].some(
          value =>
            inactive.has(low(value))
        ) &&

        [
          "paid",
          "active",
          "current",
          "succeeded",
          "complete",
          "completed",
        ].includes(
          low(memberRecord.payment_status)
        ) &&

        (
          [
            memberRecord.status,

            memberRecord.approval_status,
          ].some(
            value =>
              [
                "active",
                "approved",
                "invited",
                "paid",
                "current",
                "complete",
                "completed",
                "succeeded",
                "auto_approved",
              ].includes(low(value))
          ) ||

          [
            "active",
            "activated",
            "approved",
            "paid",
            "current",
          ].includes(
            low(
              memberRecord.membership_status
            )
          )
        );

      // ======================================================
      // MEMBERSHIP AUTHORIZATION
      // ======================================================

      if (
        !entitlement.canAccessPortal ||

        !entitlement.membershipActive ||

        !entitlement.canUseBenefits ||

        inactive.has(
          low(memberRecord.account_status)
        ) ||

        !(
          founder
            ? entitlement.isLifetimeFounder
            : regularOK
        )
      ) {
        const requiresPayment =
          !founder &&

          entitlement.canAccessPortal &&

          entitlement.requiresMonthlyPayment &&

          !entitlement.membershipActive;

        return forbidden(
          res,

          "Your membership requires verification.",

          {
            authenticated: true,

            requiresPayment,

            requires_payment:
              requiresPayment,

            founderReviewRequired:
              founder,

            redirectTo: founder
              ? "/founders.html"
              : "/login.html?payment_required=1&next=%2Fportal%2Fbenefits.html",
          }
        );
      }

      // ======================================================
      // PORTAL FEATURE CONFIGURATION
      // ======================================================

      const featureFlags = await settings(db);

      const query = options(
        req.query || {}
      );

      // ======================================================
      // ACCESS MEMBERSHIP STATUS
      // ======================================================

      const accessStatus = str(
        memberRecord.access_member_status ||
        "PENDING"
      ).toUpperCase();

      const blocked = [
        accessStatus,

        memberRecord.account_status,
      ].some(
        value =>
          inactive.has(low(value)) ||

          [
            "suspend",
            "deleted",
            "expired",
            "fraud",
            "rejected",
          ].includes(low(value))
      );

      // ======================================================
      // ACCESS CUSTOMER IDENTIFIER
      // ======================================================

      const identifiers = [
        memberRecord.access_member_identifier,

        memberRecord.member_customer_identifier,

        memberRecord.accessMemberIdentifier,

        memberRecord.memberCustomerIdentifier,
      ]
        .filter(
          value =>
            value != null &&
            value !== ""
        )
        .map(String);

      const identifier =
        new Set(identifiers).size === 1 &&

        /^[^\s\x00-\x1f\x7f]{1,64}$/.test(
          identifiers[0]
        )

          ? identifiers[0]

          : null;

      // ======================================================
      // RESOLVE ACCESS OFFERS MEMBER KEY
      // ======================================================

      const resolve = allowCustomerIdentifier =>
        accessOffers.resolveAccessOffersMemberKey(
          memberRecord,

          {
            allowCustomerIdentifier,
          }
        );

      const memberKey = resolve(true);

      const storedMemberKey = resolve(false);

      // ======================================================
      // LOAD OPTIONAL MEMBER DATA AND OFFERS IN PARALLEL
      // ======================================================

      const [
        onboardingRecord,

        rewardRecord,

        cardRecord,

        accessCatalog,
      ] = await Promise.all([
        optional(
          db,
          "member_onboarding",
          memberRecord.id
        ),

        optional(
          db,
          "reward_accounts",
          memberRecord.id
        ),

        optional(
          db,
          "member_cards",
          memberRecord.id
        ),

        catalog(
          accessOffers,
          featureFlags,
          blocked,
          memberKey,
          query
        ),
      ]);

      // ======================================================
      // MEMBER ACCOUNT EXTRAS
      // ======================================================

      const extra = extras(
        memberRecord,

        onboardingRecord,

        rewardRecord,

        cardRecord
      );

      // ======================================================
      // ACCESS OFFERS INTEGRATION STATUS
      // ======================================================

      const info =
        accessOffers.getAccessOffersIntegrationStatus();

      // ======================================================
      // ACCESS MEMBER READINESS
      // ======================================================

      const ready =
        !blocked &&

        accessStatus === "OPEN" &&

        memberRecord.access_perks_ready === true &&

        !str(
          memberRecord.access_sync_error
        ) &&

        Boolean(memberKey);

      // ======================================================
      // ACCESS MEMBER PAYLOAD
      // ======================================================

      const access = {
        member_identifier:
          identifier,

        member_customer_identifier:
          identifier,

        member_key_available:
          Boolean(storedMemberKey),

        status:
          accessStatus,

        member_status:
          accessStatus,

        amt_member_status:
          accessStatus,

        amt_perks_ready:
          ready,

        member_ready:
          ready,

        perks_ready:
          ready,

        catalog_ready:
          accessCatalog.loaded,

        benefits_ready:
          accessCatalog.loaded,

        ready:
          ready &&
          accessCatalog.loaded,

        synced_at:
          memberRecord.access_synced_at ||
          null,

        suspended_at:
          memberRecord.access_suspended_at ||
          null,

        sync_error:
          str(memberRecord.access_sync_error)
            ? "Synchronization requires review."
            : "",

        sync_endpoint:
          links.accessSync,

        offers_endpoint:
          links.accessOffers,

        offer_endpoint:
          links.accessOffer,

        redeem_endpoint:
          links.redeemOffer,
      };

      // ======================================================
      // REDEMPTION READINESS
      // ======================================================

      const redemptionStatus = redemption(
        env,

        info,

        access,

        memberKey,

        storedMemberKey
      );

      // ======================================================
      // NORMALIZE MEMBER OFFERS
      // ======================================================

      const offers =
        accessCatalog.offers.map(
          offer =>
            mapOffer(
              offer,
              redemptionStatus.ready
            )
        );

      accessCatalog.offers = offers;

      accessCatalog.benefits = offers;

      // ======================================================
      // SAFE MEMBER ENTITLEMENTS
      // ======================================================

      const entitlements = {
        ...entitlement,

        payoutEligible: null,

        requiresPayoutChecks: true,
      };

      // ======================================================
      // MEMBERSHIP TIER
      // ======================================================

      const tier =
        tiers.includes(
          low(memberRecord.tier)
        )
          ? low(memberRecord.tier)
          : "core";

      const nextTier =
        tiers[
          tiers.indexOf(tier) + 1
        ] || null;

      // ======================================================
      // MEMBER DISPLAY NAME
      // ======================================================

      const fullName =
        str(memberRecord.full_name) ||

        [
          memberRecord.first_name,

          memberRecord.last_name,
        ]
          .filter(Boolean)
          .join(" ") ||

        "Card Leo Member";

      // ======================================================
      // VERIFIED FOUNDER PAYMENT DISPLAY
      //
      // This point is reached only after Founder eligibility,
      // purchase verification and membership authorization.
      //
      // Does not modify the database.
      // ======================================================

      const payment = founder
        ? "paid"
        : low(memberRecord.payment_status);

      const monthly = founder
        ? 0
        : 20;

      const activationFee = founder
        ? 0
        : num(
            memberRecord.activation_fee_amount ??
            25
          );

      // ======================================================
      // SAFE MEMBER PROFILE
      // ======================================================

      const member = {
        id: memberRecord.id,

        signupId: memberRecord.id,

        signup_id: memberRecord.id,

        entitlements,

        // ====================================================
        // MEMBERSHIP TYPE
        // ====================================================

        membershipType:
          entitlement.membershipType,

        membership_type:
          entitlement.membershipType,

        isLifetimeFounder:
          founder,

        is_lifetime_founder:
          founder,

        founderState:
          entitlement.founderState ||
          null,

        founderSeatNumber:
          entitlement.founderSeatNumber ||
          null,

        // ====================================================
        // MEMBERSHIP PRICING
        // ====================================================

        activationFeeAmount:
          activationFee,

        activation_fee_amount:
          activationFee,

        monthlyFeeAmount:
          monthly,

        monthly_fee_amount:
          monthly,

        billingDay:
          founder ? null : 10,

        billing_day:
          founder ? null : 10,

        // ====================================================
        // MEMBER CONTACT INFORMATION
        // ====================================================

        email:
          memberRecord.email,

        firstName:
          memberRecord.first_name,

        first_name:
          memberRecord.first_name,

        lastName:
          memberRecord.last_name,

        last_name:
          memberRecord.last_name,

        fullName,

        full_name:
          fullName,

        name:
          fullName,

        phone:
          memberRecord.phone,

        city:
          memberRecord.city,

        state:
          founder
            ? entitlement.founderState
            : memberRecord.state,

        interest:
          memberRecord.interest,

        goals:
          memberRecord.goals,

        // ====================================================
        // VERIFIED MEMBERSHIP STATUS
        // ====================================================

        status: "active",

        memberStatus: "active",

        paymentStatus:
          payment,

        payment_status:
          payment,

        membershipStatus: "active",

        membership_status: "active",

        approvalStatus:
          low(memberRecord.approval_status),

        approval_status:
          low(memberRecord.approval_status),

        // ====================================================
        // PORTAL PERMISSIONS
        // ====================================================

        tier,

        tierLabel:
          title(tier),

        portalAccess: true,

        portal_access: true,

        // ====================================================
        // REFERRAL INFORMATION
        // ====================================================

        referralCode:
          memberRecord.referral_code,

        referral_code:
          memberRecord.referral_code,

        // ====================================================
        // ACCESS MEMBERSHIP
        // ====================================================

        accessMemberIdentifier:
          identifier,

        access_member_identifier:
          identifier,

        accessMemberStatus:
          accessStatus,

        access_member_status:
          accessStatus,

        accessPerksReady:
          ready,

        access_perks_ready:
          ready,

        benefitsReady:
          accessCatalog.loaded,

        benefits_ready:
          accessCatalog.loaded,

        // ====================================================
        // EMAIL VERIFICATION
        // ====================================================

        emailVerified:
          Boolean(memberRecord.email_verified),

        email_verified:
          Boolean(memberRecord.email_verified),

        emailVerifiedAt:
          memberRecord.email_verified_at,

        email_verified_at:
          memberRecord.email_verified_at,

        // ====================================================
        // ACCOUNT TIMESTAMPS
        // ====================================================

        createdAt:
          memberRecord.created_at,

        created_at:
          memberRecord.created_at,

        updatedAt:
          memberRecord.updated_at,

        updated_at:
          memberRecord.updated_at,

        role: "member",
      };

      // ======================================================
      // INTERNAL CARD LEO BENEFITS
      // ======================================================

      const benefits = internal(
        tier,

        featureFlags,

        access,

        accessCatalog,

        extra,

        memberRecord
      );

      // ======================================================
      // GROUP BENEFITS BY CATEGORY
      // ======================================================

      const groups = [
        ...new Set(
          benefits.map(
            benefit => benefit.category
          )
        ),
      ].map(category => {
        const items = benefits.filter(
          benefit =>
            benefit.category === category
        );

        const unlockedCount = items.filter(
          benefit => benefit.unlocked
        ).length;

        return {
          category,

          title: title(category),

          items,

          count: items.length,

          unlockedCount,

          lockedCount:
            items.length - unlockedCount,
        };
      });

      const locked = benefits.filter(
        benefit => benefit.locked
      ).length;

      // ======================================================
      // MEMBER SUMMARY
      // ======================================================

      const summary = {
        profileId:
          memberRecord.id,

        memberId:
          memberRecord.id,

        memberName:
          fullName,

        email:
          memberRecord.email,

        membershipType:
          entitlement.membershipType,

        isLifetimeFounder:
          founder,

        founderState:
          member.founderState,

        founderSeatNumber:
          member.founderSeatNumber,

        tier,

        tierLabel:
          title(tier),

        nextTier,

        nextTierLabel:
          title(nextTier),

        memberStatus:
          "active",

        payment_status:
          payment,

        membership_status:
          "active",

        approval_status:
          member.approvalStatus,

        portalAccess:
          true,

        timezone:
          "America/New_York",

        // ====================================================
        // BENEFIT TOTALS
        // ====================================================

        totals: {
          benefits:
            benefits.length +
            offers.length,

          cardLeoBenefits:
            benefits.length,

          accessOffers:
            offers.length,

          unlocked:
            benefits.length -
            locked +
            offers.length,

          locked,

          accessCategories:
            accessCatalog.categories.length,

          accessMerchants:
            accessCatalog.merchants.length,
        },
      };

      // ======================================================
      // FINAL MEMBER BENEFITS RESPONSE
      // ======================================================

      return ok(
        res,

        {
          authenticated: true,

          entitlements,

          membershipType:
            entitlement.membershipType,

          isLifetimeFounder:
            founder,

          summary,

          // ==================================================
          // MEMBER INFORMATION
          // ==================================================

          member,

          profile: member,

          // ==================================================
          // ONBOARDING, REWARDS AND MEMBER CARD
          // ==================================================

          ...extra,

          // ==================================================
          // ACCESS MEMBERSHIP
          // ==================================================

          access,

          accessPerks: {
            ...access,

            enabled:
              featureFlags.access_perks_enabled,

            portal_url:
              links.benefits,

            redemption_endpoint:
              links.redeemOffer,
          },

          // ==================================================
          // ACCESS OFFERS API
          // ==================================================

          accessCatalog,

          offers,

          accessOffers: offers,

          partnerBenefits: offers,

          accessCategories:
            accessCatalog.categories,

          accessMerchants:
            accessCatalog.merchants,

          // ==================================================
          // DIRECT CARD LEO REDEMPTION
          // ==================================================

          redemption:
            redemptionStatus,

          claim: {
            enabled:
              redemptionStatus.ready,

            endpoint:
              links.redeemOffer,

            method:
              "POST",

            instructions:
              "Verify claims through Card Leo.",
          },

          // ==================================================
          // CARD LEO INTERNAL BENEFITS
          // ==================================================

          benefits,

          cardLeoBenefits:
            benefits,

          featuredBenefits:
            benefits.filter(
              benefit => benefit.featured
            ),

          groups,

          categories:
            groups.map(group => ({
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

          // ==================================================
          // PORTAL SETTINGS
          // ==================================================

          featureFlags,

          filters:
            query,

          links,

          // ==================================================
          // SAFE DEBUG DIAGNOSTICS
          //
          // Does not return API credentials, provider tokens,
          // database passwords or authentication secrets.
          // ==================================================

          integration: yes(
            req.query?.debug
          )
            ? {
                accessOffers: {
                  environment:
                    info.environment,

                  configured:
                    Boolean(info.configured),

                  errors:
                    Object.keys(
                      accessOffers
                        .validateAccessOffersConfiguration()
                        .errors || {}
                    ),
                },
              }

            : undefined,

          fetchedAt:
            new Date().toISOString(),
        },

        accessCatalog.message
      );

    } catch (error) {
      // ======================================================
      // AUTHENTICATION REQUIRED
      // ======================================================

      if (error?.status === 401) {
        clearAuthCookies(res);

        return unauthorized(
          res,
          "Please sign in."
        );
      }

      // ======================================================
      // MEMBERSHIP FORBIDDEN
      // ======================================================

      if (error?.status === 403) {
        return forbidden(
          res,

          "Benefits access denied."
        );
      }

      // ======================================================
      // UNEXPECTED SERVER ERROR
      // ======================================================

      if (error?.status !== 503) {
        return serverError(
          res,

          "Failed to load portal benefits."
        );
      }

      // ======================================================
      // MEMBERSHIP VERIFICATION ERRORS
      //
      // Provide safe diagnostic references so that individual
      // failure categories can be identified in production.
      // ======================================================

      const messages = {
        MEMBER_SNAPSHOT_CHANGED:
          "Your membership changed. Please refresh.",

        FEATURE_CONFIGURATION_UNAVAILABLE:
          "Unable to verify benefits settings.",

        MEMBER_ENTITLEMENTS_UNAVAILABLE:
          "Unable to verify membership permissions.",

        MEMBER_ACCESS_UNAVAILABLE:
          "Unable to verify your membership.",
      };

      const code = Object.hasOwn(
        messages,
        error.code
      )
        ? error.code
        : "MEMBER_ACCESS_UNAVAILABLE";

      console.warn(
        "BENEFITS_VERIFICATION_FAILED",

        {
          code,
        }
      );

      return res.status(503).json({
        ok: false,

        success: false,

        code,

        message:
          messages[code] +
          " Reference " +
          code,
      });
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS EXPORT
// ============================================================

export default createBenefitsHandler();