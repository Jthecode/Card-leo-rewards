
// api/access/offer.js

// ============================================================
// CARD LEO REWARDS
// FILE 109 — ACCESS PERKS OFFER DETAILS
// ============================================================
//
// GET /api/access/offer?offer_key=...
//
// Includes:
// - Authenticated member verification
// - Regular and founder membership support
// - Access stage and production environments
// - Individual offer verification
// - Business and merchant information
// - Participating location addresses
// - Redemption instructions
// - Provider response schema diagnostics
// - Provider link structure diagnostics
//
// ============================================================

import {
  normalizeAccessOffer,
  sanitizeAccessOfferForPortal,
  resolveAccessOffersMemberKey,
  normalizeBoolean,
} from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

// ============================================================
// CONSTANTS
// ============================================================

const BENEFITS_PAGE = "/portal/benefits.html";

const REDEEM_ENDPOINT = "/api/access/redeem-offer";

const REQUEST_TIMEOUT_MS = 20000;

// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {
  return typeof value === "string" ||
    typeof value === "number"
    ? String(value).trim()
    : "";
}

function status(value) {
  return text(value).toLowerCase();
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

// ============================================================
// ACCESS MEMBER IDENTIFIERS
// ============================================================

function getAccessCustomerIdentifier(member) {
  return text(
    member?.access_member_identifier ||
    member?.member_customer_identifier
  );
}

function getStoredMemberKey(member) {
  return resolveAccessOffersMemberKey(member, {
    allowCustomerIdentifier: false,
  });
}

function validRedemptionIdentifier(value) {
  const identifier = text(value);

  return Boolean(identifier) &&
    identifier.length <= 256 &&
    ![".", ".."].includes(identifier) &&
    !/[\s\x00-\x1f\x7f]/.test(identifier);
}

function validOfferKey(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(text(value));

    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password
    )
      ? url.toString()
      : "";
  } catch {
    return "";
  }
}

function failure(
  httpStatus,
  code,
  message,
  providerStatus = null
) {
  return Object.assign(new Error(message), {
    httpStatus,
    code,
    providerStatus,
  });
}

// ============================================================
// RESPONSE HELPERS
// ============================================================

function sendJson(res, httpStatus, payload) {
  res.statusCode = httpStatus;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  return res.end(JSON.stringify(payload));
}

function sendFailure(
  res,
  httpStatus,
  code,
  message,
  extra = {}
) {
  return sendJson(res, httpStatus, {
    success: false,
    ok: false,
    code,
    message,
    ...extra,
  });
}

function applyPrivateHeaders(res) {
  res.setHeader(
    "Cache-Control",
    "private, no-store, no-cache, must-revalidate"
  );

  res.setHeader("Pragma", "no-cache");

  res.setHeader("Expires", "0");

  res.setHeader("Vary", "Cookie, Authorization");

  res.setHeader("X-Content-Type-Options", "nosniff");
}

// ============================================================
// ACCESS PERKS CONFIGURATION
// ============================================================

function configuration(env) {
  const mode =
    status(env.ACCESS_ENVIRONMENT) || "stage";

  const production = [
    "production",
    "prod",
    "live",
  ].includes(mode);

  const stage = [
    "stage",
    "staging",
    "test",
    "sandbox",
  ].includes(mode);

  const environment = production
    ? "production"
    : "stage";

  const host = production
    ? "offer.adcrws.com"
    : "offer.adcrws-stage.com";

  const path =
    text(env.ACCESS_OFFERS_ENDPOINT_PATH) ||
    "/v1/offers";

  const token = text(
    env.ACCESS_OFFERS_API_TOKEN
  );

  const base =
    text(env.ACCESS_OFFERS_API_BASE_URL) ||
    text(env.ACCESS_OFFERS_BASE_URL) ||
    `https://${host}`;

  let url;

  try {
    url = new URL(base);
  } catch {
    // Invalid configuration is handled below.
  }

  if (
    (!production && !stage) ||
    !token ||
    !url ||
    url.protocol !== "https:" ||
    url.hostname !== host ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    ![
      "/",
      "/v1",
      "/v1/",
      "/v1/offers",
      "/v1/offers/",
    ].includes(url.pathname) ||
    !/^\/(?!\/)[a-zA-Z0-9/_-]+$/.test(path)
  ) {
    throw failure(
      503,
      "ACCESS_OFFERS_CONFIGURATION_REQUIRED",
      "Check the approved Access Offers endpoint, environment and token."
    );
  }

  url.pathname = path;

  return {
    environment,
    url,
    token,
  };
}

// ============================================================
// DIRECT REDEMPTION READINESS
// ============================================================

// Match the request configuration accepted by redeem-offer.js.
// Readiness describes whether a request can be attempted.
// Only the redemption endpoint can issue provider material.

function directRedemptionReady(env, member, offer) {
  if (
    !normalizeBoolean(
      env.ACCESS_REDEMPTION_ENABLED,
      false
    )
  ) {
    return false;
  }

  const path = text(
    env.ACCESS_REDEMPTION_ENDPOINT_PATH
  );

  const method = (
    env.ACCESS_REDEMPTION_METHOD == null
      ? "POST"
      : text(env.ACCESS_REDEMPTION_METHOD)
  ).toUpperCase();

  if (
    !path ||
    path === "/" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[\\?#\s]/.test(path) ||
    path.split("/").some(
      (part) => part === "." || part === ".."
    ) ||
    /[{}]/.test(
      path
        .replaceAll("{offer_key}", "")
        .replaceAll("{offer_id}", "")
        .replaceAll("{member_key}", "")
    ) ||
    !["POST", "PUT", "PATCH"].includes(method)
  ) {
    return false;
  }

  const memberField = text(
    env.ACCESS_REDEMPTION_MEMBER_ID_FIELD
  );

  const fields = [
    text(
      env.ACCESS_REDEMPTION_OFFER_ID_FIELD
    ),

    memberField,

    text(
      env.ACCESS_REDEMPTION_PROGRAM_FIELD
    ) || "program_customer_identifier",

    text(
      env.ACCESS_REDEMPTION_ORGANIZATION_FIELD
    ) || "organization_customer_identifier",

    text(
      env.ACCESS_REDEMPTION_LOCATION_ID_FIELD ??
      "location_id"
    ),

    text(
      env.ACCESS_REDEMPTION_TYPE_FIELD ??
      "redemption_type"
    ),
  ];

  if (
    fields.some(
      (field) =>
        !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
    ) ||
    new Set(fields).size !== fields.length
  ) {
    return false;
  }

  const supports = text(
    env.ACCESS_REDEMPTION_SUPPORTED_TYPES
  )
    .toLowerCase()
    .split(",")
    .some(
      (type) => [
        "code",
        "barcode",
        "qr",
        "qrcode",
        "qr_code",
        "online",
        "onlineurl",
        "online_url",
      ].includes(type.trim())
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
    resolveAccessOffersMemberKey(member, {
      allowCustomerIdentifier: !keyRequired,
    });

  return (
    supports &&

    validRedemptionIdentifier(memberKey) &&

    (
      fieldUsesKey ||
      validRedemptionIdentifier(
        getAccessCustomerIdentifier(member)
      )
    ) &&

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
    )
  );
}

// ============================================================
// PROVIDER ERROR HANDLING
// ============================================================

function providerFailure(providerStatus, body) {
  if (providerStatus === 503) {
    const endpointMissing =
      text(body).toLowerCase() ===
      "no valid endpoint";

    return failure(
      503,

      endpointMissing
        ? "ACCESS_OFFERS_ENDPOINT_UNAVAILABLE"
        : "ACCESS_OFFERS_SERVICE_UNAVAILABLE",

      endpointMissing
        ? "Card Leo support must verify the configured Access Offers endpoint."
        : "The Access Offers service is currently unavailable.",

      providerStatus
    );
  }

  if (providerStatus === 429) {
    return failure(
      429,
      "ACCESS_OFFERS_RATE_LIMITED",
      "Access is receiving too many requests. Please try again shortly.",
      providerStatus
    );
  }

  if (providerStatus === 504) {
    return failure(
      504,
      "ACCESS_OFFER_TIMEOUT",
      "Access took too long to load this offer.",
      providerStatus
    );
  }

  const message = [401, 403].includes(
    providerStatus
  )
    ? "Access did not authorize this offer request. Card Leo support must verify the Access environment, program access and member record."
    : "Access could not load this offer. Please try again.";

  return failure(
    502,
    "ACCESS_OFFER_PROVIDER_ERROR",
    message,
    providerStatus
  );
}

// ============================================================
// FETCH INDIVIDUAL ACCESS OFFER
// ============================================================

async function fetchMemberOffer(
  config,
  memberKey,
  offerKey,
  fetchImpl
) {
  const url = new URL(config.url);

  url.searchParams.set(
    "access_token",
    config.token
  );

  url.searchParams.set(
    "member_key",
    memberKey
  );

  url.searchParams.set(
    "offer_key",
    offerKey
  );

  url.searchParams.set("all_offers", "true");

  url.searchParams.set("page", "1");

  url.searchParams.set("per_page", "1");

  url.searchParams.set("sanitize_html", "true");

  const controller = new AbortController();

  const timer = setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  );

  let response;
  let data;

  try {
    response = await fetchImpl(url, {
      method: "GET",

      headers: {
        Accept: "application/json",
      },

      signal: controller.signal,

      redirect: "error",

      cache: "no-store",
    });

    if (!response.ok) {
      const body =
        response.status === 503
          ? await response.text().catch(() => "")
          : "";

      throw providerFailure(
        response.status,
        body
      );
    }

    try {
      data = await response.json();
    } catch {
      throw failure(
        502,
        "ACCESS_OFFER_RESPONSE_INVALID",
        "Access returned an unreadable offer response."
      );
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw failure(
        504,
        "ACCESS_OFFER_TIMEOUT",
        "Access took too long to load this offer."
      );
    }

    if (error?.httpStatus) {
      throw error;
    }

    throw failure(
      502,
      "ACCESS_OFFER_CONNECTION_FAILED",
      "Unable to connect to Access right now."
    );
  } finally {
    clearTimeout(timer);
  }

  const rows = [
    data?.offers,
    data?.data?.offers,
    data?.results,
    data?.data?.results,
    data?.response?.offers,
  ].find(Array.isArray);

  if (!rows) {
    throw failure(
      502,
      "ACCESS_OFFER_RESPONSE_INVALID",
      "Access returned an unexpected offer response."
    );
  }

  // Require an exact matching provider offer identifier.

  const raw = rows.find(
    (row) =>
      isObject(row) &&
      text(
        row.offer_key ??
          row.offerKey ??
          row.offer_id ??
          row.offerId ??
          row.id
      ) === offerKey
  );

  const normalized = raw
    ? normalizeAccessOffer(raw)
    : null;

  if (
    !normalized ||
    normalized.accessOfferId !== offerKey ||
    normalized.active === false
  ) {
    throw failure(
      404,
      "ACCESS_OFFER_NOT_FOUND",
      "This offer is not available to your Access membership."
    );
  }

  return {
    raw,
    normalized,
    providerResponse: data,
  };
}

// ============================================================
// PROVIDER RESPONSE SCHEMA DIAGNOSTICS
// ============================================================
//
// Record the structure of the provider response.
// Field values and credentials are excluded.
//
// ============================================================

function describeProviderFields(
  value,
  depth = 0,
  budget = { remaining: 250 }
) {
  if (budget.remaining-- <= 0) {
    return "truncated";
  }

  if (value === null) {
    return "null";
  }

  if (Array.isArray(value)) {
    return depth >= 5
      ? "array"
      : {
          type: "array",

          items: value
            .slice(0, 3)
            .map((item) =>
              describeProviderFields(
                item,
                depth + 1,
                budget
              )
            ),
        };
  }

  if (!isObject(value)) {
    return typeof value;
  }

  if (depth >= 5) {
    return "object";
  }

  return Object.fromEntries(
    Object.keys(value)
      .filter((key) =>
        /^[a-zA-Z_][a-zA-Z0-9_ -]{0,63}$/.test(key)
      )
      .slice(0, 50)
      .map((key) => [
        key,

        describeProviderFields(
          value[key],
          depth + 1,
          budget
        ),
      ])
  );
}

// ============================================================
// FILE 109 — PROVIDER LINK DIAGNOSTICS
// ============================================================
//
// Supports the confirmed provider response:
//
// links: {
//   redeem_offer: {
//     link: "..."
//   },
//   show_offer: "...",
//   show_store: "...",
//   show_location: "...",
//   find_locations_with_this_offer: "..."
// }
//
// Diagnostic output contains approved route segments
// and recognized query parameter names.
//
// ============================================================

function describeProviderLink(value, config) {
  const link =
    typeof value === "string"
      ? value
      : text(value?.link);

  if (!link) {
    return null;
  }

  try {
    const url = new URL(link, config.url);

    const matchingHost =
      url.protocol === "https:" &&
      url.hostname === config.url.hostname &&
      !url.username &&
      !url.password &&
      !url.port;

    const parts = new Set([
      "api",
      "v1",
      "v2",
      "offers",
      "offer",
      "redeem",
      "redemption",
      "redemptions",
      "show",
      "stores",
      "store",
      "locations",
      "location",
      "instructions",
      "display_instructions",
      "coupons",
    ]);

    const queryNames = [
      "access_token",
      "member_key",
      "offer_key",
      "store_key",
      "location_key",
      "redemption_method",
      "redemption_type",
      "format",
    ];

    return {
      approvedOffersHost: matchingHost,

      pathPattern: matchingHost
        ? url.pathname
            .split("/")
            .map((part) =>
              !part || parts.has(part)
                ? part
                : "{value}"
            )
            .join("/")
        : null,

      queryParameters: queryNames.filter(
        (key) => url.searchParams.has(key)
      ),
    };
  } catch {
    return {
      invalid: true,
    };
  }
}

// ============================================================
// MAP ACCESS OFFER FOR CARD LEO PORTAL
// ============================================================

function mapOfferForPortal(
  raw,
  normalized,
  claimable
) {
  const safe =
    sanitizeAccessOfferForPortal(normalized);

  const merchant = safe.merchant || {};

  const offerKey = normalized.accessOfferId;

  const merchantName = text(
    safe.businessName ||
      safe.merchantName ||
      merchant.name
  );

  const logo = safeHttpsUrl(
    merchant.logo || safe.logo
  );

  const image =
    safeHttpsUrl(safe.image) || logo;

  const categoryName = text(
    raw.category_name ||
      (
        typeof raw.category === "string"
          ? raw.category
          : raw.category?.name
      ) ||
      safe.categoryName
  );

  // ==========================================================
  // PARTICIPATING LOCATIONS
  // ==========================================================

  const locations = (safe.locations || []).map(
    (location) => ({
      ...location,

      address: text(location.address1),

      address1: text(location.address1),

      address2: text(location.address2),

      city: text(location.city),

      state: text(location.state),

      postalCode: text(location.postalCode),

      postal_code: text(location.postalCode),

      country: text(location.country),

      fullAddress:
        text(location.fullAddress) ||
        [
          location.address1,
          location.address2,
          location.city,
          location.state,
          location.postalCode,
          location.country,
        ]
          .map(text)
          .filter(Boolean)
          .join(", "),

      website: safeHttpsUrl(location.website),
    })
  );

  const redemption = safe.redemption || {};

  // ==========================================================
  // COMPLETE PORTAL OFFER RESPONSE
  // ==========================================================

  return {
    ...safe,

    // Offer identifiers.

    id: offerKey,

    accessOfferId: offerKey,

    offerKey,

    offer_key: offerKey,

    // Offer information.

    name: safe.title,

    description: safe.description || "",

    shortDescription:
      safe.shortDescription || "",

    // Terms.

    terms: safe.terms || "",

    termsAndConditions: safe.terms || "",

    // Images and logos.

    image,

    imageUrl: image,

    image_url: image,

    images: (safe.images || [])
      .map(safeHttpsUrl)
      .filter(Boolean),

    logo,

    // Business information.

    businessName: merchantName,

    merchantName,

    storeName: merchantName,

    merchantDescription:
      merchant.description || "",

    merchant: {
      ...merchant,

      name: merchantName,

      logo,

      logoUrl: logo,

      website: safeHttpsUrl(merchant.website),

      images: (merchant.images || [])
        .map(safeHttpsUrl)
        .filter(Boolean),

      locations,
    },

    // Categories.

    category: categoryName,

    categoryName,

    categories: safe.categories || [],

    // Locations and availability.

    locations,

    national: raw.national_offer === true,

    startDate: safe.startsAt,

    endDate: safe.expiresAt,

    // Redemption information.

    redemptionMethod:
      redemption.method || "",

    redemptionInstructions:
      redemption.instructions || "",

    redemptionTypes:
      redemption.types || [],

    redemption: {
      ...redemption,

      instructionsByType:
        redemption.instructionsByType || [],

      endpoint: REDEEM_ENDPOINT,

      offerKey,
    },

    // Coupon issuance requires a separate authorized request.

    claimable,

    detailsUrl:
      `/portal/offer.html?offer_key=${encodeURIComponent(
        offerKey
      )}`,
  };
}

// ============================================================
// CREATE ACCESS OFFER HANDLER
// ============================================================

export function createAccessOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  fetchImpl = (...args) => fetch(...args),

  env = process.env,
} = {}) {
  return async function handler(req, res) {
    applyPrivateHeaders(res);

    // ========================================================
    // HTTP METHOD VALIDATION
    // ========================================================

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendFailure(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Method not allowed. Use GET."
      );
    }

    // ========================================================
    // AUTHENTICATE CURRENT MEMBER
    // ========================================================

    let context;

    try {
      context = await authenticate(req);
    } catch (error) {
      if (error?.status === 401) {
        return sendFailure(
          res,
          401,
          "CARDLEO_AUTH_REQUIRED",
          "Please sign in before viewing this offer.",
          {
            authenticated: false,

            login: "/login.html",
          }
        );
      }

      return sendFailure(
        res,
        503,
        "MEMBER_ACCESS_UNAVAILABLE",
        "Unable to verify your membership right now."
      );
    }

    const identity = context?.member;

    const eligibility = context?.entitlements;

    // ========================================================
    // VALIDATE MEMBERSHIP ENTITLEMENTS
    // ========================================================

    if (
      !identity?.id ||
      !isObject(eligibility) ||
      !["regular", "founder"].includes(
        eligibility.membershipType
      ) ||
      [
        "canAccessPortal",
        "canUseBenefits",
        "membershipActive",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some(
        (key) =>
          typeof eligibility[key] !== "boolean"
      )
    ) {
      return sendFailure(
        res,
        503,
        "MEMBER_ACCESS_UNAVAILABLE",
        "Unable to verify your membership right now."
      );
    }

    const founder =
      eligibility.membershipType === "founder";

    // ========================================================
    // REGULAR AND FOUNDER MEMBERSHIP ACCESS
    // ========================================================

    if (
      !eligibility.canAccessPortal ||
      !eligibility.canUseBenefits ||
      !eligibility.membershipActive ||
      (
        founder &&
        !eligibility.isLifetimeFounder
      )
    ) {
      const requiresPayment =
        !founder &&
        eligibility.canAccessPortal &&
        eligibility.requiresMonthlyPayment &&
        !eligibility.membershipActive;

      return sendFailure(
        res,
        403,
        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
        "Your membership does not currently allow benefits access.",
        {
          authenticated: true,

          benefitsPage: BENEFITS_PAGE,

          requiresPayment,

          requires_payment: requiresPayment,

          redirectTo: founder
            ? "/founders.html"
            : "/login.html?payment_required=1&next=%2Fportal%2Fbenefits.html",
        }
      );
    }

    // ========================================================
    // VALIDATE REQUESTED OFFER
    // ========================================================

    const query = req.query || {};

    const offerKey = text(
      query.offer_key ??
        query.offerKey ??
        query.id
    );

    if (!validOfferKey(offerKey)) {
      return sendFailure(
        res,
        400,
        "ACCESS_OFFER_KEY_INVALID",
        "Provide a valid offer_key."
      );
    }

    // ========================================================
    // LOAD CURRENT MEMBER FROM SUPABASE
    // ========================================================

    let member;

    try {
      const client = await getClient();

      const result = await client
        .from("signups")
        .select("*")
        .eq("id", identity.id)
        .maybeSingle();

      if (
        result.error ||
        result.data?.id !== identity.id
      ) {
        throw new Error("Member unavailable");
      }

      member = result.data;
    } catch {
      return sendFailure(
        res,
        503,
        "CARDLEO_MEMBER_LOOKUP_FAILED",
        "Unable to load your Card Leo membership."
      );
    }

    // ========================================================
    // VALIDATE LATEST DATABASE MEMBERSHIP STATUS
    // ========================================================

    const blocked = [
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
      "cancelled",
    ];

    if (
      [
        "status",
        "payment_status",
        "membership_status",
        "approval_status",
        "account_status",
        "access_member_status",
      ].some(
        (key) =>
          status(member[key]) !== status(identity[key])
      ) ||

      blocked.includes(
        status(member.account_status)
      ) ||

      getAccessCustomerIdentifier(member) !==
        getAccessCustomerIdentifier(identity) ||

      getStoredMemberKey(member) !==
        getStoredMemberKey(identity)
    ) {
      return sendFailure(
        res,
        503,
        "MEMBER_SNAPSHOT_CHANGED",
        "Your membership changed. Please try again."
      );
    }

    // ========================================================
    // ACCESS PERKS MEMBER IDENTIFIER
    // ========================================================

    const memberStatus = text(
      member.access_member_status
    ).toUpperCase();

    const providerMemberKey =
      getStoredMemberKey(member);

    // Prefer the provider-issued key. Retain the established
    // customer-identifier fallback for read-only catalog requests.

    const memberKey =
      resolveAccessOffersMemberKey(member);

    const suspended = [
      "SUSPEND",
      "SUSPENDED",
      "CLOSED",
      "INACTIVE",
      "DISABLED",
    ].includes(memberStatus);

    if (suspended || !memberKey) {
      return sendFailure(
        res,
        403,

        suspended
          ? "ACCESS_MEMBER_SUSPENDED"
          : "ACCESS_MEMBER_IDENTIFIER_MISSING",

        suspended
          ? "Your Access Perks membership is suspended or inactive. Please contact Card Leo support."
          : "Your Card Leo account is missing its Access membership identity.",

        {
          authenticated: true,

          benefitsPage: BENEFITS_PAGE,

          access: {
            ready: false,

            memberStatus,

            syncEndpoint:
              "/api/access/sync-member",
          },
        }
      );
    }

    // ========================================================
    // FETCH AND NORMALIZE ACCESS OFFER
    // ========================================================

    try {
      const config = configuration(env);

      const {
        raw,
        normalized,
        providerResponse,
      } = await fetchMemberOffer(
        config,
        memberKey,
        offerKey,
        fetchImpl
      );

      // ======================================================
      // VERIFY DIRECT REDEMPTION READINESS
      // ======================================================

      const claimable = directRedemptionReady(
        env,
        member,
        normalized
      );

      const offer = mapOfferForPortal(
        raw,
        normalized,
        claimable
      );

      // ======================================================
      // FILE 109 — ACCESS PROVIDER DIAGNOSTICS
      // ======================================================

      if (
        config.environment === "stage" &&
        env.ACCESS_OFFER_SCHEMA_DIAGNOSTICS ===
          "true"
      ) {
        console.info(
          "ACCESS_OFFER_SCHEMA",

          JSON.stringify({
            merchantNamePresent:
              Boolean(offer.businessName),

            locationCount:
              offer.locations.length,

            instructionsPresent:
              Boolean(
                offer.redemption.instructions
              ),

            fields:
              describeProviderFields(raw),

            responseFields:
              describeProviderFields(
                providerResponse
              ),

            linkMetadata: {
              showOffer:
                describeProviderLink(
                  raw.links?.show_offer,
                  config
                ),

              redeemOffer:
                describeProviderLink(
                  raw.links?.redeem_offer,
                  config
                ),

              findLocations:
                describeProviderLink(
                  raw.links?.find_locations_with_this_offer,
                  config
                ),
            },
          })
        );
      }

      // ======================================================
      // ACCESS MEMBERSHIP SYNCHRONIZATION STATUS
      // ======================================================

      const amtReady =
        typeof member.access_perks_ready ===
        "boolean"
          ? member.access_perks_ready
          : memberStatus === "OPEN";

      // ======================================================
      // SUCCESS RESPONSE
      // ======================================================

      return sendJson(res, 200, {
        success: true,

        ok: true,

        authenticated: true,

        message: "Access offer loaded.",

        access: {
          ready: true,

          environment:
            config.environment,

          catalogReady: true,

          memberStatus: amtReady
            ? text(member.access_member_status) ||
              "OPEN"
            : "catalog_ready",

          amtMemberStatus:
            text(member.access_member_status) ||
            "pending",

          amtPerksReady: amtReady,

          memberKeyAvailable:
            Boolean(providerMemberKey),

          directRedemptionReady:
            claimable,
        },

        offer,

        benefit: offer,

        links: {
          offers: "/api/access/offers",

          offer:
            `/api/access/offer?offer_key=${encodeURIComponent(
              offerKey
            )}`,

          redeemOffer: REDEEM_ENDPOINT,

          benefits: BENEFITS_PAGE,

          offerPage: offer.detailsUrl,

          sso: "/api/access/sso",
        },

        fetchedAt: new Date().toISOString(),
      });

    } catch (error) {

      // ======================================================
      // FINAL ERROR HANDLING
      // ======================================================

      const httpStatus =
        error?.httpStatus || 500;

      const code = error?.httpStatus
        ? error.code
        : "ACCESS_OFFER_FAILED";

      console.error(
        "Card Leo Access offer details failed",
        {
          code,

          status: httpStatus,

          providerStatus:
            error?.providerStatus || null,
        }
      );

      return sendFailure(
        res,

        httpStatus,

        code,

        error?.httpStatus
          ? error.message
          : "Unable to load this Card Leo offer right now.",

        {
          access: {
            ready: false,

            catalogReady: false,

            status:
              error?.providerStatus || null,
          },
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createAccessOfferHandler();
