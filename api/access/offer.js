// api/access/offer.js
// ============================================================
// CARD LEO REWARDS
// INDIVIDUAL ACCESS OFFER DETAILS
// FILE 4
// ============================================================
//
// GET /api/access/offer?offer_key=...
//
// Supports:
// - Regular members
// - Lifetime Founders
// - Member-specific offer verification
// - Participating locations
// - Merchant images and logos
// - Redemption instructions
// - Multiple catalog pages
// - Direct Card Leo redemption
//
// No hosted Deals website dependency.
// No CVT SSO generation.
// No Travel SDK dependency.
//
// ============================================================
// IMPORTS
// ============================================================

import * as api from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

// ============================================================
// INTERNAL CARD LEO ENDPOINTS
// ============================================================

const benefits =
  "/portal/benefits.html";

const redeem =
  "/api/access/redeem-offer";

// ============================================================
// GENERAL HELPERS
// ============================================================

const text = value =>
  String(value ?? "").trim();

const upper = value =>
  text(value).toUpperCase();

const yes = value =>
  [
    "TRUE",
    "1",
    "YES",
    "ON",
    "ENABLED",
  ].includes(upper(value));

const blocked = new Set([
  "BLOCKED",
  "BANNED",
  "DISABLED",
  "SUSPEND",
  "SUSPENDED",
  "PAUSED",
  "DENIED",
  "REJECTED",
  "CLOSED",
  "DELETED",
  "FRAUD",
  "CANCELED",
  "CANCELLED",
  "INACTIVE",
  "TERMINATED",
  "EXPIRED",
]);

// ============================================================
// SECURE JSON RESPONSE
// ============================================================

function send(
  res,
  status,
  payload
) {
  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  res.setHeader(
    "Cache-Control",
    "private, no-store, max-age=0"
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

  return res.end(
    JSON.stringify({
      success: status === 200,

      ok: status === 200,

      ...payload,
    })
  );
}

// ============================================================
// CONTROLLED API ERRORS
// ============================================================

class Failure extends Error {
  constructor(
    status,
    code,
    message
  ) {
    super(message);

    this.status = status;

    this.code = code;
  }
}

// ============================================================
// VALIDATE REQUESTED OFFER IDENTIFIER
// ============================================================
//
// The Benefits page can supply any supported offer ID alias.
//
// Conflicting identifiers are rejected.
//
// Automatically generated display IDs cannot authorize
// provider requests.
//
// ============================================================

function readKey(query) {
  const ids = [
    query.offer_key,

    query.offerKey,

    query.offer_id,

    query.offerId,

    query.id,
  ].filter(value => value != null);

  if (
    !ids.length ||

    new Set(ids).size !== 1 ||

    typeof ids[0] !== "string" ||

    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/
      .test(ids[0]) ||

    /^access-offer-\d+$/.test(ids[0])
  ) {
    throw new Failure(
      400,

      "ACCESS_OFFER_KEY_INVALID",

      "Select a valid offer from Benefits."
    );
  }

  return ids[0];
}

// ============================================================
// AUTHENTICATE AND VERIFY MEMBER
// ============================================================

async function verify(
  req,
  authenticate,
  getClient
) {
  let context;

  try {
    context = await authenticate(req);

  } catch (error) {
    if (
      Number(error?.status) === 401
    ) {
      throw new Failure(
        401,

        "CARDLEO_AUTH_REQUIRED",

        "Please sign in."
      );
    }

    if (
      Number(error?.status) === 403
    ) {
      throw new Failure(
        403,

        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

        "Benefits access denied."
      );
    }

    throw new Failure(
      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Unable to verify membership."
    );
  }

  const identity =
    context?.member;

  const entitlements =
    context?.entitlements;

  // ==========================================================
  // VERIFY SERVER-SIDE MEMBER PERMISSIONS
  // ==========================================================

  if (
    !identity?.id ||

    ![
      "regular",
      "founder",
    ].includes(
      entitlements?.membershipType
    ) ||

    [
      "canAccessPortal",
      "canUseBenefits",
      "membershipActive",
      "isLifetimeFounder",
    ].some(
      key =>
        typeof entitlements[key] !==
        "boolean"
    )
  ) {
    throw new Failure(
      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Membership verification is incomplete."
    );
  }

  // ==========================================================
  // VERIFY ACTIVE MEMBERSHIP
  // ==========================================================

  if (
    !entitlements.canAccessPortal ||

    !entitlements.canUseBenefits ||

    !entitlements.membershipActive ||

    (
      entitlements.membershipType === "founder" &&
      !entitlements.isLifetimeFounder
    )
  ) {
    throw new Failure(
      403,

      "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

      "An active membership is required."
    );
  }

  // ==========================================================
  // LOAD THE CURRENT SUPABASE MEMBER RECORD
  // ==========================================================

  const db = await getClient();

  const row = await db
    .from("signups")
    .select("*")
    .eq("id", identity.id)
    .maybeSingle();

  const member = row.data;

  if (
    row.error ||
    member?.id !== identity.id
  ) {
    throw new Failure(
      503,

      "CARDLEO_MEMBER_LOOKUP_FAILED",

      "Unable to load your membership."
    );
  }

  // ==========================================================
  // VERIFY MEMBERSHIP SNAPSHOT
  // ==========================================================

  const fields = [
    "status",

    "payment_status",

    "membership_status",

    "approval_status",

    "account_status",

    "access_member_status",

    "access_member_identifier",

    "member_customer_identifier",

    "access_member_key",

    "access_perks_ready",

    "access_sync_error",
  ];

  if (
    fields.some(
      key =>
        (member[key] ?? null) !==
        (identity[key] ?? null)
    )
  ) {
    throw new Failure(
      409,

      "MEMBER_SNAPSHOT_CHANGED",

      "Membership changed. Refresh and try again."
    );
  }

  // ==========================================================
  // VERIFY ACCESS MEMBERSHIP STATUS
  // ==========================================================

  const status =
    upper(member.access_member_status) ||
    "PENDING";

  if (
    blocked.has(status) ||

    blocked.has(
      upper(member.account_status)
    )
  ) {
    throw new Failure(
      403,

      "ACCESS_MEMBER_SUSPENDED",

      "Membership is suspended or inactive."
    );
  }

  // ==========================================================
  // VERIFY CARD LEO FEATURE FLAGS
  // ==========================================================

  const settings = await db
    .from("system_settings")
    .select("value")
    .eq("key", "portal.features")
    .maybeSingle();

  if (
    settings.error &&

    ![
      "42P01",
      "42703",
      "PGRST204",
      "PGRST205",
    ].includes(settings.error.code)
  ) {
    throw new Failure(
      503,

      "FEATURE_CONFIGURATION_UNAVAILABLE",

      "Cannot verify benefits settings."
    );
  }

  const flags =
    settings.data?.value || {};

  if (
    !yes(
      flags.benefits_enabled ?? true
    ) ||

    !yes(
      flags.access_perks_enabled ?? true
    )
  ) {
    throw new Failure(
      403,

      "ACCESS_PERKS_DISABLED",

      "Member offers are temporarily disabled."
    );
  }

  // ==========================================================
  // RESOLVE MEMBER-SPECIFIC ACCESS IDENTITY
  // ==========================================================
  //
  // The Access membership identity comes exclusively
  // from the authenticated database record.
  //
  // No browser-supplied member key is used.
  //
  // Preserve the exact identifier capitalization.
  //
  // ==========================================================

  const key =
    api.resolveAccessOffersMemberKey(
      member
    );

  const id =
    member.access_member_identifier ||

    member.member_customer_identifier ||

    member.accessMemberIdentifier ||

    member.memberCustomerIdentifier;

  if (
    !key ||
    !id ||
    key !== String(id)
  ) {
    throw new Failure(
      409,

      "ACCESS_MEMBER_IDENTIFIER_MISMATCH",

      "Verify your Access membership identity."
    );
  }

  // ==========================================================
  // MEMBER REDEMPTION READINESS
  // ==========================================================

  return {
    key,

    status,

    ready:
      status === "OPEN" &&

      member.access_perks_ready === true &&

      !text(member.access_sync_error),
  };
}

// ============================================================
// VERIFY DIRECT REDEMPTION CONFIGURATION
// ============================================================
//
// Browsing offers and submitting redemption requests
// are handled independently.
//
// An offer may be visible before direct redemption
// has been approved and enabled.
//
// ============================================================

function configured(
  env,
  environment
) {
  const get = (
    key,
    fallback = ""
  ) =>
    text(
      env["ACCESS_REDEMPTION_" + key] ??
      fallback
    );

  if (!yes(get("ENABLED"))) {
    return false;
  }

  // Prevent real production claims from preview deployments.

  if (
    environment === "production" &&

    env.VERCEL_ENV &&

    env.VERCEL_ENV !== "production"
  ) {
    return false;
  }

  // ==========================================================
  // VALIDATE PROVIDER ENDPOINT
  // ==========================================================

  const path = get("ENDPOINT_PATH")
    .replace(
      /\{(?:offer_key|offer_id|member_key)\}/g,
      "id"
    );

  if (
    !/^\/(?!\/).+/.test(path) ||

    /[{}\\?#\s\x00-\x1f\x7f]|%2e|%2f|%5c/i
      .test(path) ||

    path.split("/").some(
      part =>
        part === "." ||
        part === ".."
    ) ||

    ![
      "POST",
      "PUT",
      "PATCH",
    ].includes(
      upper(
        get("METHOD", "POST")
      )
    )
  ) {
    return false;
  }

  // ==========================================================
  // VALIDATE PROVIDER REQUEST FIELDS
  // ==========================================================

  const fields = [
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

  if (
    new Set(fields).size !== fields.length ||

    fields.some(field =>
      !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) ||

      [
        "constructor",
        "prototype",
        "access_token",
      ].includes(field.toLowerCase())
    )
  ) {
    return false;
  }

  // ==========================================================
  // SUPPORTED REDEMPTION TYPES
  // ==========================================================

  const types = new Set([
    "code",

    "coupon",

    "coupon_code",

    "promo",

    "promo_code",

    "barcode",

    "bar_code",

    "qr",

    "qrcode",

    "qr_code",

    "online",

    "onlineurl",

    "online_url",

    "online_link",

    "onlinelink",
  ]);

  return get("SUPPORTED_TYPES")
    .split(",")
    .some(value =>
      types.has(
        value
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      )
    );
}

// ============================================================
// LOOK UP MEMBER-SPECIFIC OFFER
// ============================================================
//
// Search the authenticated member's catalog.
//
// The prior implementation searched only the first
// page of up to 100 offers.
//
// This implementation supports:
// - Provider offer-key filtering
// - Page-based pagination
// - Cursor-based pagination
// - Duplicate page protection
// - Request timeout protection
//
// ============================================================

async function lookup(
  request,
  memberKey,
  offerKey
) {
  const config =
    api.getAccessOffersConfigForDebug();

  const {
    pageParam,

    pageSizeParam,

    cursorParam,
  } = config.pagination;

  const deadline =
    Date.now() + 20000;

  const seen = new Set();

  let page = 1;

  let cursor = "";

  // ==========================================================
  // SEARCH CATALOG PAGES
  // ==========================================================

  for (
    let index = 0;
    index < config.maxPages;
    index++
  ) {
    const marker = cursor
      ? "cursor:" + cursor
      : "page:" + page;

    if (seen.has(marker)) {
      break;
    }

    seen.add(marker);

    const timeoutMs =
      deadline - Date.now();

    if (timeoutMs < 1000) {
      throw new Failure(
        504,

        "ACCESS_OFFER_TIMEOUT",

        "Offer verification timed out."
      );
    }

    // ========================================================
    // BUILD PROVIDER QUERY
    // ========================================================

    const query = {
      member_key: memberKey,

      offer_key: offerKey,

      all_offers: true,

      sanitize_html: true,

      [pageSizeParam]:
        config.pageSize,

      [cursor ? cursorParam : pageParam]:
        cursor || page,
    };

    let result;

    // ========================================================
    // REQUEST OFFER INFORMATION
    // ========================================================

    try {
      result = await request(
        api.getAccessOffersEndpointPath(),

        {
          method: "GET",

          query,

          timeoutMs,
        }
      );

    } catch (error) {
      const status = Number(
        error?.status
      );

      if (status === 429) {
        throw new Failure(
          429,

          "ACCESS_OFFERS_RATE_LIMITED",

          "Please try again shortly."
        );
      }

      if (status === 504) {
        throw new Failure(
          504,

          "ACCESS_OFFER_TIMEOUT",

          "Access took too long to respond."
        );
      }

      throw new Failure(
        502,

        "ACCESS_OFFER_PROVIDER_ERROR",

        "Access could not verify this offer."
      );
    }

    // ========================================================
    // VALIDATE PROVIDER RESPONSE
    // ========================================================

    const body =
      result?.response;

    if (
      !body ||

      result.ok === false ||

      result.success === false ||

      body.ok === false ||

      body.success === false ||

      body.error ||

      body.errors?.length
    ) {
      throw new Failure(
        502,

        "ACCESS_OFFER_RESPONSE_FAILED",

        "Invalid Access response."
      );
    }

    // ========================================================
    // EXTRACT AND VERIFY OFFER
    // ========================================================

    const rows =
      api.extractOfferRows(result);

    for (const row of rows) {
      const offer =
        api.normalizeAccessOffer(row);

      // Only the precise provider-issued offer ID
      // can match the requested offer.

      if (
        offer?.accessOfferId !== offerKey
      ) {
        continue;
      }

      if (offer.active === false) {
        return null;
      }

      return {
        offer,

        category: text(
          row.category_name
        ),
      };
    }

    // ========================================================
    // CHECK PROVIDER PAGINATION
    // ========================================================

    const pagination =
      api.extractPaginationMeta(result);

    if (
      !rows.length ||

      pagination.hasMore === false
    ) {
      return null;
    }

    if (pagination.nextCursor) {
      cursor = pagination.nextCursor;

      continue;
    }

    if (
      !pagination.nextPage &&

      !pagination.totalPages &&

      pagination.hasMore !== true &&

      rows.length < config.pageSize
    ) {
      return null;
    }

    cursor = "";

    page =
      pagination.nextPage ||

      (
        pagination.page ||
        page
      ) + 1;
  }

  // A safety limit does not prove the offer is unavailable.

  throw new Failure(
    503,

    "ACCESS_LOOKUP_INCOMPLETE",

    "Offer verification was incomplete. Please refresh."
  );
}

// ============================================================
// FORMAT INDIVIDUAL OFFER FOR CARD LEO
// ============================================================

function format(
  match,
  key,
  direct
) {
  // File 1 removes protected redemption material
  // before the browser receives the offer.

  const safe =
    api.sanitizeAccessOfferForPortal(
      match.offer
    );

  const merchant =
    safe.merchant || {};

  const name = text(
    safe.businessName ||

    safe.merchantName ||

    merchant.name
  );

  const logo =
    merchant.logo ||
    safe.logo ||
    "";

  const image =
    safe.image ||
    logo;

  const category =
    match.category ||
    safe.categoryName ||
    "";

  // ==========================================================
  // PARTICIPATING LOCATIONS
  // ==========================================================

  const locations = (
    safe.locations || []
  ).map(location => {
    const address = text(
      location.address1 ||
      location.address
    );

    const postalCode = text(
      location.postalCode ||
      location.postal_code
    );

    return {
      ...location,

      address,

      address1: address,

      postalCode,

      postal_code: postalCode,

      fullAddress:
        location.fullAddress ||

        [
          address,

          location.address2,

          location.city,

          location.state,

          postalCode,

          location.country,
        ]
          .filter(Boolean)
          .join(", "),
    };
  });

  // ==========================================================
  // OFFER EXPIRATION AND REDEMPTION ELIGIBILITY
  // ==========================================================

  const now = Date.now();

  const claimable =
    direct &&

    Boolean(
      safe.redeemable ||
      safe.requiresClaim
    ) &&

    (
      !safe.startsAt ||
      Date.parse(safe.startsAt) <= now
    ) &&

    (
      !safe.expiresAt ||
      Date.parse(safe.expiresAt) > now
    );

  const redemption =
    safe.redemption || {};

  // ==========================================================
  // FINAL MEMBER-SAFE OFFER
  // ==========================================================

  return {
    ...safe,

    // Provider-issued offer identifiers.

    id: key,

    accessOfferId: key,

    offerKey: key,

    offer_key: key,

    // Offer information.

    name: safe.title,

    description:
      safe.description || "",

    shortDescription:
      safe.shortDescription || "",

    terms:
      safe.terms || "",

    termsAndConditions:
      safe.terms || "",

    // Merchant images.

    image,

    imageUrl: image,

    image_url: image,

    logo,

    // Merchant information.

    businessName: name,

    merchantName: name,

    storeName: name,

    merchantDescription:
      merchant.description || "",

    merchant: {
      ...merchant,

      name,

      logo,

      logoUrl: logo,

      locations,
    },

    // Offer categories.

    category,

    categoryName: category,

    // Participating locations.

    locations,

    // Offer dates.

    startDate:
      safe.startsAt,

    endDate:
      safe.expiresAt,

    // Public redemption instructions.

    redemptionMethod:
      redemption.method || "",

    redemptionInstructions:
      redemption.instructions || "",

    redemptionTypes:
      redemption.types || [],

    redemption: {
      ...redemption,

      endpoint:
        redeem,

      offerKey:
        key,
    },

    // Direct redemption through Card Leo Rewards.

    claimable,

    claimMethod: "POST",

    claimEndpoint: redeem,

    claimPayload: claimable
      ? {
          offerId: key,

          offer_key: key,
        }
      : null,

    // Internal Card Leo offer page.

    detailsUrl:
      "/portal/offer.html?offer_key=" +
      encodeURIComponent(key),
  };
}

// ============================================================
// CREATE INDIVIDUAL OFFER HANDLER
// ============================================================

export function createAccessOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  requestAccess =
    api.accessOffersRequest,

  env = process.env,

} = {}) {
  return async function handler(
    req,
    res
  ) {
    try {
      // ======================================================
      // VERIFY REQUEST METHOD
      // ======================================================

      if (req.method !== "GET") {
        res.setHeader(
          "Allow",
          "GET"
        );

        throw new Failure(
          405,

          "METHOD_NOT_ALLOWED",

          "Use GET to view an offer."
        );
      }

      // ======================================================
      // READ AND VALIDATE OFFER IDENTIFIER
      // ======================================================

      const key = readKey(
        req.query || {}
      );

      // ======================================================
      // VERIFY AUTHENTICATED MEMBER
      // ======================================================

      const member = await verify(
        req,

        authenticate,

        getClient
      );

      // ======================================================
      // VERIFY INDEPENDENT OFFERS API CONFIGURATION
      // ======================================================

      const integration =
        api.getAccessOffersIntegrationStatus();

      if (
        !integration.configured ||

        !integration.hasToken ||

        !integration.hasEndpoint
      ) {
        throw new Failure(
          503,

          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",

          "Access Offers configuration requires review."
        );
      }

      // ======================================================
      // FETCH MEMBER-SPECIFIC OFFER
      // ======================================================

      const match = await lookup(
        requestAccess,

        member.key,

        key
      );

      if (!match) {
        throw new Failure(
          404,

          "ACCESS_OFFER_NOT_FOUND",

          "This offer is unavailable in your catalog."
        );
      }

      // ======================================================
      // VERIFY DIRECT REDEMPTION AVAILABILITY
      // ======================================================

      const direct =
        member.ready &&

        configured(
          env,
          integration.environment
        );

      // ======================================================
      // FORMAT SAFE OFFER DETAILS
      // ======================================================

      const offer = format(
        match,

        key,

        direct
      );

      // ======================================================
      // SUCCESSFUL RESPONSE
      // ======================================================

      return send(
        res,

        200,

        {
          authenticated: true,

          message:
            "Access offer loaded.",

          // ==================================================
          // ACCESS MEMBERSHIP STATUS
          // ==================================================

          access: {
            ready:
              member.ready,

            catalogReady:
              true,

            catalog_ready:
              true,

            environment:
              integration.environment,

            amtMemberStatus:
              member.status,

            amtPerksReady:
              member.ready,

            memberKeyAvailable:
              true,

            directRedemptionReady:
              offer.claimable,
          },

          // ==================================================
          // INDIVIDUAL OFFER DETAILS
          // ==================================================

          offer,

          benefit:
            offer,

          // ==================================================
          // INTERNAL CARD LEO LINKS
          // ==================================================

          links: {
            offers:
              "/api/access/offers",

            offer:
              "/api/access/offer?offer_key=" +
              encodeURIComponent(key),

            redeemOffer:
              redeem,

            benefits,

            offerPage:
              offer.detailsUrl,
          },

          fetchedAt:
            new Date().toISOString(),
        }
      );

    } catch (error) {
      // ======================================================
      // SAFE ERROR HANDLING
      // ======================================================

      const failure =
        error instanceof Failure

          ? error

          : new Failure(
              503,

              "ACCESS_OFFER_FAILED",

              "Unable to load this offer right now."
            );

      return send(
        res,

        failure.status,

        {
          code:
            failure.code,

          message:
            failure.message,

          benefitsPage:
            benefits,

          access: {
            ready: false,

            catalogReady: false,
          },
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS EXPORT
// ============================================================

export default createAccessOfferHandler();