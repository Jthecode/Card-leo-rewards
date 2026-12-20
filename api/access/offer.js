// api/access/offer.js
// Card Leo Rewards — Individual Access offer details
// GET /api/access/offer?offer_key=...

import {
  normalizeAccessOffer,
  sanitizeAccessOfferForPortal,
  accessOffersRequest,
  getAccessOffersBaseUrl,
  getAccessOffersEndpointPath,
  getAccessOffersIntegrationStatus,
  extractOfferRows,
} from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

const BENEFITS_PAGE = "/portal/benefits.html";
const REDEEM_ENDPOINT = "/api/access/redeem-offer";
const REQUEST_TIMEOUT_MS = 20000;

const BLOCKED_ACCESS_STATUSES = new Set([
  "SUSPEND",
  "SUSPENDED",
  "CLOSED",
  "INACTIVE",
  "DISABLED",
  "BLOCKED",
  "BANNED",
]);

// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {
  return typeof value === "string" ||
    typeof value === "number"
    ? String(value).trim()
    : "";
}

function lower(value) {
  return text(value).toLowerCase();
}

function upper(value) {
  return text(value).toUpperCase();
}

function isObject(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);
}

function firstText(...values) {
  for (const value of values) {
    const result = text(value);

    if (result) return result;
  }

  return "";
}

function getEnv(name, fallback = "") {
  return text(process.env[name] ?? fallback);
}

function enabled(value) {
  return [
    "true",
    "1",
    "yes",
    "on",
    "enabled",
  ].includes(lower(value));
}

function validIdentifier(value) {
  const id = text(value);

  return Boolean(id) &&
    id.length <= 256 &&
    ![".", ".."].includes(id) &&
    !/[\s\x00-\x1f\x7f]/.test(id);
}

function validOfferKey(value) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/
    .test(text(value));
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(text(value));

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      return "";
    }

    return url.href;
  } catch {
    return "";
  }
}

function safeDate(value) {
  if (!value) return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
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

  res.setHeader(
    "Cache-Control",
    "private, no-store, no-cache, must-revalidate"
  );

  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Vary", "Cookie, Authorization");

  res.setHeader(
    "X-Content-Type-Options",
    "nosniff"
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

function offerError(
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
// MEMBER IDENTITY
// ============================================================

function getCustomerIdentifier(member) {
  const identifiers = [
    member?.access_member_identifier,
    member?.member_customer_identifier,
    member?.accessMemberIdentifier,
    member?.memberCustomerIdentifier,
  ]
    .map(text)
    .filter(Boolean);

  if (new Set(identifiers).size !== 1) {
    return "";
  }

  const identifier = identifiers[0] || "";

  return validIdentifier(identifier)
    ? identifier
    : "";
}

function getCanonicalMemberKey(member) {
  const identifier =
    getCustomerIdentifier(member);

  if (!identifier) return "";

  const storedKey = text(
    member?.access_member_key
  );

  // Access confirmed member_key must match
  // member_customer_identifier.
  if (
    storedKey &&
    storedKey !== identifier
  ) {
    return "";
  }

  return identifier;
}

// ============================================================
// MEMBERSHIP AUTHORIZATION
// ============================================================

async function verifyMember({
  req,
  authenticate,
  getClient,
}) {
  let context;

  try {
    context = await authenticate(req);
  } catch (error) {
    throw offerError(
      error?.status === 401 ? 401 : 503,

      error?.status === 401
        ? "CARDLEO_AUTH_REQUIRED"
        : "MEMBER_ACCESS_UNAVAILABLE",

      error?.status === 401
        ? "Please sign in to view this offer."
        : "Unable to verify membership."
    );
  }

  const identity = context?.member;
  const entitlement = context?.entitlements;

  if (
    !identity?.id ||
    !isObject(entitlement) ||
    !["regular", "founder"].includes(
      entitlement.membershipType
    ) ||
    [
      "canAccessPortal",
      "canUseBenefits",
      "membershipActive",
      "isLifetimeFounder",
    ].some(
      key => typeof entitlement[key] !== "boolean"
    )
  ) {
    throw offerError(
      503,
      "MEMBER_ACCESS_UNAVAILABLE",
      "Unable to verify membership."
    );
  }

  if (
    !entitlement.canAccessPortal ||
    !entitlement.canUseBenefits ||
    !entitlement.membershipActive ||
    (
      entitlement.membershipType === "founder" &&
      !entitlement.isLifetimeFounder
    )
  ) {
    throw offerError(
      403,
      "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
      "Your Card Leo membership must be active to view benefits."
    );
  }

  let member;

  try {
    const client = await getClient();

    const { data, error } = await client
      .from("signups")
      .select("*")
      .eq("id", identity.id)
      .maybeSingle();

    if (
      error ||
      !data ||
      data.id !== identity.id
    ) {
      throw new Error("Member unavailable");
    }

    member = data;
  } catch {
    throw offerError(
      503,
      "CARDLEO_MEMBER_LOOKUP_FAILED",
      "Unable to load your membership."
    );
  }

  const statusFields = [
    "status",
    "payment_status",
    "membership_status",
    "approval_status",
    "account_status",
    "access_member_status",
  ];

  const changed =
    statusFields.some(
      key => lower(member[key]) !== lower(identity[key])
    ) ||
    getCustomerIdentifier(member) !==
      getCustomerIdentifier(identity) ||
    text(member.access_member_key) !==
      text(identity.access_member_key);

  if (changed) {
    throw offerError(
      409,
      "MEMBER_SNAPSHOT_CHANGED",
      "Your membership changed. Refresh and try again."
    );
  }

  const accountBlocked = [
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
  ].includes(lower(member.account_status));

  if (
    accountBlocked ||
    BLOCKED_ACCESS_STATUSES.has(
      upper(member.access_member_status)
    )
  ) {
    throw offerError(
      403,
      "ACCESS_MEMBER_SUSPENDED",
      "Your Access membership is suspended or inactive."
    );
  }

  const memberKey =
    getCanonicalMemberKey(member);

  if (!memberKey) {
    throw offerError(
      409,
      "ACCESS_MEMBER_IDENTIFIER_MISMATCH",
      "Your Access member identifier is missing or inconsistent. Contact Card Leo support."
    );
  }

  // A pending AMT record does not establish provider readiness.
  // Read-only catalog access can still be attempted.
  // Access remains responsible for authorizing the request.

  return {
    member,
    memberKey,
  };
}

// ============================================================
// REDEMPTION CONFIGURATION
// ============================================================

function getSupportedTypes() {
  const aliases = {
    code: "code",
    barcode: "barcode",
    qr: "qr_code",
    qrcode: "qr_code",
    qr_code: "qr_code",
    online: "online_url",
    onlineurl: "online_url",
    online_url: "online_url",
  };

  return new Set(
    getEnv("ACCESS_REDEMPTION_SUPPORTED_TYPES")
      .split(",")
      .map(lower)
      .map(value =>
        Object.hasOwn(aliases, value)
          ? aliases[value]
          : ""
      )
      .filter(Boolean)
  );
}

function redemptionConfigured() {
  if (
    !enabled(
      getEnv("ACCESS_REDEMPTION_ENABLED")
    )
  ) {
    return false;
  }

  const path = getEnv(
    "ACCESS_REDEMPTION_ENDPOINT_PATH"
  );

  const method = upper(
    getEnv("ACCESS_REDEMPTION_METHOD", "POST")
  );

  if (
    !path ||
    path === "/" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[\\?#\s]/.test(path) ||
    path.split("/").some(
      part => [".", ".."].includes(part)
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

  const fields = [
    getEnv("ACCESS_REDEMPTION_OFFER_ID_FIELD"),

    getEnv("ACCESS_REDEMPTION_MEMBER_ID_FIELD"),

    getEnv(
      "ACCESS_REDEMPTION_PROGRAM_FIELD",
      "program_customer_identifier"
    ),

    getEnv(
      "ACCESS_REDEMPTION_ORGANIZATION_FIELD",
      "organization_customer_identifier"
    ),

    getEnv(
      "ACCESS_REDEMPTION_LOCATION_ID_FIELD",
      "location_id"
    ),

    getEnv(
      "ACCESS_REDEMPTION_TYPE_FIELD",
      "redemption_type"
    ),
  ];

  return (
    fields.every(
      field => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
    ) &&
    new Set(fields).size === fields.length &&
    getSupportedTypes().size > 0
  );
}

function canRequestRedemption(offer) {
  if (!redemptionConfigured()) {
    return false;
  }

  if (!offer || offer.active === false) {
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

// ============================================================
// PROVIDER REQUEST
// ============================================================

async function fetchMemberOffer({
  memberKey,
  offerKey,
  requestAccess,
}) {
  let result;

  try {
    // Use the same server-side Offers helper as the catalog
    // and redemption routes.
    result = await requestAccess(
      getAccessOffersEndpointPath(),
      {
        method: "GET",

        query: {
          member_key: memberKey,
          offer_key: offerKey,
          all_offers: true,
          sanitize_html: true,
          page: 1,
          per_page: 100,
        },

        timeoutMs: REQUEST_TIMEOUT_MS,
      }
    );
  } catch (error) {
    const providerStatus = Number(
      error?.status
    );

    if (providerStatus === 429) {
      throw offerError(
        429,
        "ACCESS_OFFERS_RATE_LIMITED",
        "Access is receiving too many requests.",
        429
      );
    }

    if (providerStatus === 504) {
      throw offerError(
        504,
        "ACCESS_OFFER_TIMEOUT",
        "Access took too long to load this offer.",
        504
      );
    }

    throw offerError(
      502,
      "ACCESS_OFFER_PROVIDER_ERROR",

      [401, 403].includes(providerStatus)
        ? "Access did not authorize this request. Contact Card Leo support."
        : "Access could not load this offer.",

      Number.isInteger(providerStatus) &&
      providerStatus >= 400 &&
      providerStatus <= 599
        ? providerStatus
        : null
    );
  }

  const response = result?.response;

  if (
    result?.success === false ||
    result?.ok === false ||
    response?.success === false ||
    response?.ok === false ||
    response?.error ||
    (
      Array.isArray(response?.errors) &&
      response.errors.length
    )
  ) {
    throw offerError(
      502,
      "ACCESS_OFFER_RESPONSE_FAILED",
      "Access could not verify this offer."
    );
  }

  const rows = extractOfferRows(result);

  if (!Array.isArray(rows)) {
    throw offerError(
      502,
      "ACCESS_OFFER_RESPONSE_INVALID",
      "Access returned an unexpected offer response."
    );
  }

  for (const raw of rows) {
    if (!isObject(raw)) continue;

    const normalized =
      normalizeAccessOffer(raw);

    if (!normalized) continue;

    const identifiers = [
      normalized.accessOfferId,
      normalized.offerKey,
      normalized.offer_key,
      normalized.offerId,
      normalized.id,
    ]
      .map(text)
      .filter(Boolean);

    if (!identifiers.includes(offerKey)) {
      continue;
    }

    if (normalized.active === false) {
      continue;
    }

    return {
      raw,
      normalized,
    };
  }

  throw offerError(
    404,
    "ACCESS_OFFER_NOT_FOUND",
    "This offer is unavailable in your Access catalog."
  );
}

// ============================================================
// PORTAL OFFER MAPPING
// ============================================================

function mapOfferForPortal({
  raw,
  normalized,
  claimable,
  offerKey,
}) {
  const safe =
    sanitizeAccessOfferForPortal(normalized);

  const merchant = isObject(safe.merchant)
    ? safe.merchant
    : {};

  const redemption = isObject(safe.redemption)
    ? safe.redemption
    : {};

  const merchantName = firstText(
    safe.businessName,
    safe.merchantName,
    merchant.name
  );

  const logo = safeHttpsUrl(
    firstText(
      merchant.logo,
      safe.logo
    )
  );

  const image = safeHttpsUrl(
    safe.image
  ) || logo;

  const locations = (
    Array.isArray(safe.locations)
      ? safe.locations
      : []
  )
    .filter(isObject)
    .map(location => {
      const address1 = text(
        location.address1
      );

      const address2 = text(
        location.address2
      );

      const city = text(location.city);
      const state = text(location.state);

      const postalCode = text(
        location.postalCode
      );

      const country = text(
        location.country
      );

      return {
        ...location,

        address: address1,
        address1,
        address2,
        city,
        state,
        postalCode,
        postal_code: postalCode,
        country,

        fullAddress:
          text(location.fullAddress) ||
          [
            address1,
            address2,
            city,
            state,
            postalCode,
            country,
          ]
            .filter(Boolean)
            .join(", "),

        website:
          safeHttpsUrl(location.website),
      };
    });

  const images = (
    Array.isArray(safe.images)
      ? safe.images
      : []
  )
    .map(safeHttpsUrl)
    .filter(Boolean);

  const merchantImages = (
    Array.isArray(merchant.images)
      ? merchant.images
      : []
  )
    .map(safeHttpsUrl)
    .filter(Boolean);

  const categoryName = firstText(
    raw.category_name,

    typeof raw.category === "string"
      ? raw.category
      : raw.category?.name,

    safe.categoryName
  );

  return {
    ...safe,

    // Use the requested, verified provider identifier.
    id: offerKey,
    accessOfferId: offerKey,
    offerKey,
    offer_key: offerKey,

    name: safe.title || safe.name,
    description: safe.description || "",
    shortDescription:
      safe.shortDescription || "",

    terms: safe.terms || "",
    termsAndConditions: safe.terms || "",

    image,
    imageUrl: image,
    image_url: image,
    images,
    logo,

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

      website:
        safeHttpsUrl(merchant.website),

      images: merchantImages,
      locations,
    },

    category: categoryName,
    categoryName,

    categories:
      Array.isArray(safe.categories)
        ? safe.categories
        : [],

    locations,

    national:
      raw.national_offer === true ||
      safe.national === true,

    startDate:
      safeDate(safe.startsAt),

    endDate:
      safeDate(safe.expiresAt),

    redemptionMethod:
      redemption.method || "",

    redemptionInstructions:
      redemption.instructions || "",

    redemptionTypes:
      Array.isArray(redemption.types)
        ? redemption.types
        : [],

    redemption: {
      ...redemption,

      instructionsByType:
        Array.isArray(
          redemption.instructionsByType
        )
          ? redemption.instructionsByType
          : [],

      endpoint: REDEEM_ENDPOINT,
      offerKey,
    },

    claimable,

    detailsUrl:
      "/portal/offer.html?offer_key=" +
      encodeURIComponent(offerKey),
  };
}

// ============================================================
// MAIN HANDLER
// ============================================================

export function createAccessOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  requestAccess = accessOffersRequest,

} = {}) {
  return async function handler(req, res) {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");

      return sendFailure(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Use GET to view an offer."
      );
    }

    const query = req.query || {};

    const offerKey = firstText(
      query.offer_key,
      query.offerKey,
      query.id
    );

    if (!validOfferKey(offerKey)) {
      return sendFailure(
        res,
        400,
        "ACCESS_OFFER_KEY_INVALID",
        "Open a valid offer from the Benefits page."
      );
    }

    try {
      const {
        member,
        memberKey,
      } = await verifyMember({
        req,
        authenticate,
        getClient,
      });

      const integration =
        getAccessOffersIntegrationStatus();

      const base = new URL(
        getAccessOffersBaseUrl()
      );

      const expectedHost =
        integration.environment === "production"
          ? "offer.adcrws.com"
          : "offer.adcrws-stage.com";

      if (
        !integration.hasToken ||
        base.protocol !== "https:" ||
        base.hostname !== expectedHost ||
        base.port ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
      ) {
        return sendFailure(
          res,
          503,
          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",
          "Access Offers configuration requires review."
        );
      }

      const {
        raw,
        normalized,
      } = await fetchMemberOffer({
        memberKey,
        offerKey,
        requestAccess,
      });

      const claimable =
        canRequestRedemption(normalized);

      const offer = mapOfferForPortal({
        raw,
        normalized,
        claimable,
        offerKey,
      });

      return sendJson(res, 200, {
        success: true,
        ok: true,
        authenticated: true,

        message: "Access offer loaded.",

        access: {
          ready: true,
          catalogReady: true,

          environment:
            integration.environment,

          amtMemberStatus:
            text(member.access_member_status) ||
            "pending",

          amtPerksReady:
            member.access_perks_ready === true,

          memberKeyAvailable: true,

          // Local configuration readiness only.
          // Access must authorize the actual redemption.
          directRedemptionReady:
            claimable,
        },

        offer,
        benefit: offer,

        links: {
          offers:
            "/api/access/offers",

          offer:
            "/api/access/offer?offer_key=" +
            encodeURIComponent(offerKey),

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
      });

    } catch (error) {
      const httpStatus =
        Number.isInteger(error?.httpStatus)
          ? error.httpStatus
          : 503;

      const code =
        error?.httpStatus
          ? error.code
          : "ACCESS_OFFER_FAILED";

      console.error(
        "CARDLEO_ACCESS_OFFER_ERROR",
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
          : "Unable to load this offer right now.",

        {
          access: {
            ready: false,
            catalogReady: false,
          },

          benefitsPage:
            BENEFITS_PAGE,
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL EXPORT
// ============================================================

export default createAccessOfferHandler();