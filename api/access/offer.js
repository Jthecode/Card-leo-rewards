// api/access/offer.js
// ============================================================
// CARD LEO REWARDS
// FILE 101 — ACCESS PERKS OFFER DETAILS
// ============================================================
// GET /api/access/offer?offer_key=...
//
// Includes:
// - Authenticated member verification
// - Regular and founder membership support
// - Access stage and production environments
// - Individual offer verification
// - Business and merchant information
// - Complete participating location addresses
// - Redemption instructions
// - Provider response schema diagnostics
// ============================================================

import {
  normalizeAccessOffer,
  sanitizeAccessOfferForPortal,
} from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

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
// API RESPONSES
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
// ACCESS ENVIRONMENT CONFIGURATION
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

  const token =
    text(env.ACCESS_OFFERS_API_TOKEN);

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
// ACCESS PROVIDER ERRORS
// ============================================================

function providerFailure(providerStatus, body) {
  if (providerStatus === 503) {
    const endpointMissing =
      text(body).toLowerCase() === "no valid endpoint";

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

  const message = [401, 403].includes(providerStatus)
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
      const body = response.status === 503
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
// ACCESS RESPONSE SCHEMA DIAGNOSTICS
// ============================================================
//
// Records provider field names and value types in server logs.
// Diagnostics are enabled only for the Access staging environment.
//
// Example:
// {
//   business: {
//     name: "string",
//     locations: {
//       type: "array",
//       items: [...]
//
//   }
// }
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
    if (depth >= 5) {
      return "array";
    }

    return {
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
// MAP COMPLETE OFFER DETAILS
// ============================================================

function mapOfferForPortal(raw, normalized) {
  const safe =
    sanitizeAccessOfferForPortal(normalized);

  const merchant =
    safe.merchant || {};

  const offerKey =
    normalized.accessOfferId;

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

  // ----------------------------------------------------------
  // Participating location addresses
  // ----------------------------------------------------------

  const locations = (safe.locations || []).map(
    (location) => ({
      ...location,

      address:
        text(location.address1),

      address1:
        text(location.address1),

      address2:
        text(location.address2),

      city:
        text(location.city),

      state:
        text(location.state),

      postalCode:
        text(location.postalCode),

      postal_code:
        text(location.postalCode),

      country:
        text(location.country),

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

      website:
        safeHttpsUrl(location.website),
    })
  );

  const redemption =
    safe.redemption || {};

  return {
    ...safe,

    // Offer identifiers

    id: offerKey,

    accessOfferId: offerKey,

    offerKey,

    offer_key: offerKey,

    // General information

    name:
      safe.title,

    description:
      safe.description || "",

    shortDescription:
      safe.shortDescription || "",

    terms:
      safe.terms || "",

    termsAndConditions:
      safe.terms || "",

    // Merchant images and branding

    image,

    imageUrl:
      image,

    image_url:
      image,

    images:
      (safe.images || [])
        .map(safeHttpsUrl)
        .filter(Boolean),

    logo,

    // Merchant name compatibility

    businessName:
      merchantName,

    merchantName,

    storeName:
      merchantName,

    merchantDescription:
      merchant.description || "",

    merchant: {
      ...merchant,

      name:
        merchantName,

      logo,

      logoUrl:
        logo,

      website:
        safeHttpsUrl(merchant.website),

      images:
        (merchant.images || [])
          .map(safeHttpsUrl)
          .filter(Boolean),

      locations,
    },

    // Offer categories

    category:
      categoryName,

    categoryName,

    categories:
      safe.categories || [],

    // Participating locations

    locations,

    national:
      raw.national_offer === true,

    // Offer dates

    startDate:
      safe.startsAt,

    endDate:
      safe.expiresAt,

    // Redemption instructions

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

      endpoint:
        REDEEM_ENDPOINT,

      offerKey,
    },

    // Claiming requires a separately authorized request.

    claimable: false,

    detailsUrl:
      `/portal/offer.html?offer_key=${encodeURIComponent(
        offerKey
      )}`,
  };
}

// ============================================================
// ACCESS OFFER API HANDLER
// ============================================================

export function createAccessOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  fetchImpl = (...args) => fetch(...args),

  env = process.env,
} = {}) {
  return async function handler(req, res) {
    applyPrivateHeaders(res);

    // --------------------------------------------------------
    // Validate HTTP method
    // --------------------------------------------------------

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendFailure(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Method not allowed. Use GET."
      );
    }

    // --------------------------------------------------------
    // Authenticate Card Leo member
    // --------------------------------------------------------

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

    // --------------------------------------------------------
    // Validate membership entitlements
    // --------------------------------------------------------

    if (
      !identity?.id ||
      !isObject(eligibility) ||
      ![
        "regular",
        "founder",
      ].includes(eligibility.membershipType) ||
      [
        "canAccessPortal",
        "canUseBenefits",
        "membershipActive",
        "isLifetimeFounder",
        "requiresMonthlyPayment",
      ].some(
        (key) => typeof eligibility[key] !== "boolean"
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

    if (
      !eligibility.canAccessPortal ||
      !eligibility.canUseBenefits ||
      !eligibility.membershipActive ||
      (founder && !eligibility.isLifetimeFounder)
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

    // --------------------------------------------------------
    // Validate requested offer
    // --------------------------------------------------------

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

    // --------------------------------------------------------
    // Retrieve current Supabase member record
    // --------------------------------------------------------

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

    // --------------------------------------------------------
    // Verify current membership status
    // --------------------------------------------------------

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
        "access_member_status",
      ].some(
        (key) =>
          status(member[key]) !== status(identity[key])
      ) ||
      blocked.includes(
        status(member.account_status)
      ) ||
      text(member.access_member_identifier) !==
        text(identity.access_member_identifier)
    ) {
      return sendFailure(
        res,
        503,
        "MEMBER_SNAPSHOT_CHANGED",
        "Your membership changed. Please try again."
      );
    }

    // --------------------------------------------------------
    // Access Perks member verification
    // --------------------------------------------------------

    const memberStatus =
      text(member.access_member_status).toUpperCase();

    const memberKey =
      text(member.access_member_identifier);

    if (
      ["SUSPEND", "SUSPENDED"].includes(memberStatus) ||
      !memberKey
    ) {
      const suspended = [
        "SUSPEND",
        "SUSPENDED",
      ].includes(memberStatus);

      return sendFailure(
        res,
        403,

        suspended
          ? "ACCESS_MEMBER_SUSPENDED"
          : "ACCESS_MEMBER_IDENTIFIER_MISSING",

        suspended
          ? "Your Access Perks membership is suspended. Please contact Card Leo support."
          : "Your Card Leo account is missing its permanent Access member identifier.",

        {
          authenticated: true,

          benefitsPage: BENEFITS_PAGE,

          access: {
            ready: false,
            memberStatus,
            syncEndpoint: "/api/access/sync-member",
          },
        }
      );
    }

    // --------------------------------------------------------
    // Request Access offer details
    // --------------------------------------------------------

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

      const offer = mapOfferForPortal(
        raw,
        normalized
      );

      // ------------------------------------------------------
      // Access provider schema diagnostics
      // ------------------------------------------------------

      if (
        config.environment === "stage" &&
        env.ACCESS_OFFER_SCHEMA_DIAGNOSTICS === "true"
      ) {
        console.info(
          "ACCESS_OFFER_SCHEMA",

          JSON.stringify({
            merchantNamePresent:
              Boolean(offer.businessName),

            locationCount:
              offer.locations.length,

            instructionsPresent:
              Boolean(offer.redemption.instructions),

            fields:
              describeProviderFields(raw),

            responseFields:
              describeProviderFields(providerResponse),
          })
        );
      }

      // ------------------------------------------------------
      // Access membership readiness
      // ------------------------------------------------------

      const amtReady =
        typeof member.access_perks_ready === "boolean"
          ? member.access_perks_ready
          : memberStatus === "OPEN";

      // ------------------------------------------------------
      // Return verified offer information
      // ------------------------------------------------------

      return sendJson(
        res,
        200,
        {
          success: true,

          ok: true,

          authenticated: true,

          message:
            "Access offer loaded.",

          access: {
            ready: true,

            environment:
              config.environment,

            catalogReady:
              true,

            memberStatus:
              amtReady
                ? text(member.access_member_status) || "OPEN"
                : "catalog_ready",

            amtMemberStatus:
              text(member.access_member_status) || "pending",

            amtPerksReady:
              amtReady,
          },

          offer,

          benefit: offer,

          links: {
            offers:
              "/api/access/offers",

            offer:
              `/api/access/offer?offer_key=${encodeURIComponent(
                offerKey
              )}`,

            redeemOffer:
              REDEEM_ENDPOINT,

            benefits:
              BENEFITS_PAGE,

            offerPage:
              offer.detailsUrl,

            sso:
              "/api/access/sso",
          },

          fetchedAt:
            new Date().toISOString(),
        }
      );
    } catch (error) {
      // ------------------------------------------------------
      // Safe provider error handling
      // ------------------------------------------------------

      const httpStatus =
        error?.httpStatus || 500;

      const code =
        error?.httpStatus
          ? error.code
          : "ACCESS_OFFER_FAILED";

      console.error(
        "Card Leo Access offer details failed",
        {
          code,

          status:
            httpStatus,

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

export default createAccessOfferHandler();