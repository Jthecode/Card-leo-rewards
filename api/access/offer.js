// api/access/offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT — INDIVIDUAL OFFER DETAILS
// FILE 4
// ============================================================
//
// Supports:
// - Regular memberships
// - Verified Lifetime Founder memberships
// - Server-side member authentication
// - Private database snapshot verification
// - Member-specific offer verification
// - Merchant information
// - Participating merchant locations
// - Redemption instructions
// - Promotional offer details
// - Direct redemption readiness
// - Offer expiration validation
// - Provider pagination
//
// No hosted Access Perks redirects.
// No CVT generation.
// No Stripe modifications.
// No Travel SDK modifications.
//
// ============================================================

// ============================================================
// IMPORTS
// ============================================================

import * as api from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
  membershipFieldChanged,
} from "../../lib/member-entitlements.js";

// ============================================================
// INTERNAL CARD LEO ROUTES
// ============================================================

const benefits =
  "/portal/benefits.html";

const redeem =
  "/api/access/redeem-offer";

// ============================================================
// BASIC HELPERS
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
  ].includes(
    upper(value)
  );

// ============================================================
// BLOCKED MEMBERSHIP STATUSES
// ============================================================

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
// PRIVATE JSON RESPONSE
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
// SAFE APPLICATION ERROR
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
// READ AND VALIDATE OFFER IDENTIFIER
// ============================================================
//
// Accepts compatible offer identifier field names.
//
// Rejects:
// - Missing identifiers
// - Conflicting identifiers
// - Synthetic offer identifiers
// - Invalid identifier characters
// - Oversized identifiers
//
// ============================================================

function readKey(query) {
  const ids = [
    query.offer_key,

    query.offerKey,

    query.offer_id,

    query.offerId,

    query.id,
  ].filter(
    value => value != null
  );

  if (
    !ids.length ||

    new Set(ids).size !== 1 ||

    typeof ids[0] !== "string" ||

    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/
      .test(ids[0]) ||

    /^access-offer-\d+$/i.test(ids[0])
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
// VERIFY AUTHENTICATED CARD LEO MEMBER
// ============================================================

async function verify(
  req,
  authenticate,
  getClient
) {
  let context;

  // ==========================================================
  // AUTHENTICATE SESSION
  // ==========================================================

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

  // ==========================================================
  // AUTHENTICATED MEMBER CONTEXT
  // ==========================================================

  const identity =
    context?.member;

  const entitlements =
    context?.entitlements;

  // ==========================================================
  // VERIFY MEMBERSHIP ENTITLEMENTS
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
  // ACTIVE MEMBERSHIP REQUIRED
  // ==========================================================

  if (
    !entitlements.canAccessPortal ||

    !entitlements.canUseBenefits ||

    !entitlements.membershipActive ||

    (
      entitlements.membershipType ===
        "founder" &&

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
  // LOAD CURRENT MEMBER RECORD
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
  // PROTECTED MEMBERSHIP FIELDS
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

  // ==========================================================
  // UPDATED MEMBERSHIP SNAPSHOT VERIFICATION
  //
  // Uses the private database snapshot from File 1.
  //
  // Prevents false failures caused by normalized strings,
  // nullable fields and converted member identifiers.
  //
  // Genuine membership changes remain protected.
  // ==========================================================

  if (
    fields.some(
      key =>
        membershipFieldChanged(
          identity,

          member,

          key
        )
    )
  ) {
    throw new Failure(
      409,

      "MEMBER_SNAPSHOT_CHANGED",

      "Membership changed. Refresh and try again."
    );
  }

  // ==========================================================
  // ACCESS DEVELOPMENT MEMBERSHIP STATUS
  // ==========================================================

  const status =
    upper(
      member.access_member_status
    ) ||

    "PENDING";

  // ==========================================================
  // SUSPENDED OR BLOCKED MEMBERSHIP
  // ==========================================================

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
  // LOAD PORTAL FEATURE SETTINGS
  // ==========================================================

  const settings = await db
    .from("system_settings")
    .select("value")
    .eq(
      "key",
      "portal.features"
    )
    .maybeSingle();

  if (
    settings.error &&

    ![
      "42P01",

      "42703",

      "PGRST204",

      "PGRST205",
    ].includes(
      settings.error.code
    )
  ) {
    throw new Failure(
      503,

      "FEATURE_CONFIGURATION_UNAVAILABLE",

      "Cannot verify benefits settings."
    );
  }

  const flags =
    settings.data?.value ||
    {};

  // ==========================================================
  // VERIFY BENEFITS ARE ENABLED
  // ==========================================================

  if (
    !yes(
      flags.benefits_enabled ??
      true
    ) ||

    !yes(
      flags.access_perks_enabled ??
      true
    )
  ) {
    throw new Failure(
      403,

      "ACCESS_PERKS_DISABLED",

      "Member offers are temporarily disabled."
    );
  }

  // ==========================================================
  // RESOLVE MEMBER-SPECIFIC ACCESS IDENTIFIER
  //
  // Never use a member identifier supplied by the browser.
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

  // ==========================================================
  // VERIFY ACCESS IDENTITY CONSISTENCY
  // ==========================================================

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
  // RETURN VERIFIED ACCESS MEMBER
  //
  // Active Card Leo members can browse eligible offers.
  //
  // Direct redemption additionally requires confirmed Access
  // enrollment and a successful membership synchronization.
  // ==========================================================

  return {
    key,

    status,

    ready:
      status === "OPEN" &&

      member.access_perks_ready === true &&

      !text(
        member.access_sync_error
      ),
  };
}

// ============================================================
// DIRECT REDEMPTION CONFIGURATION
// ============================================================

function configured(
  env,
  environment
) {
  // ==========================================================
  // ENVIRONMENT VARIABLE HELPER
  // ==========================================================

  const get = (
    key,
    fallback = ""
  ) =>
    text(
      env["ACCESS_REDEMPTION_" + key] ??
      fallback
    );

  // ==========================================================
  // REDEMPTION ENABLED
  // ==========================================================

  if (
    !yes(
      get("ENABLED")
    )
  ) {
    return false;
  }

  // ==========================================================
  // PRODUCTION ENVIRONMENT PROTECTION
  // ==========================================================

  if (
    environment === "production" &&

    env.VERCEL_ENV &&

    env.VERCEL_ENV !== "production"
  ) {
    return false;
  }

  // ==========================================================
  // VALIDATE REDEMPTION ENDPOINT
  // ==========================================================

  const path = get(
    "ENDPOINT_PATH"
  ).replace(
    /\{(?:offer_key|offer_id|member_key)\}/g,
    "id"
  );

  if (
    !/^\/(?!\/).+/.test(path) ||

    /[{}\\?#\s\x00-\x1f\x7f%]/i.test(
      path
    ) ||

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
        get(
          "METHOD",
          "POST"
        )
      )
    )
  ) {
    return false;
  }

  // ==========================================================
  // VALIDATE REDEMPTION REQUEST FIELDS
  // ==========================================================

  const fields = [
    get(
      "OFFER_ID_FIELD"
    ),

    get(
      "MEMBER_ID_FIELD"
    ),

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

    fields.some(
      field =>
        !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(
          field
        ) ||

        [
          "constructor",

          "prototype",

          "access_token",

          "authorization",
        ].includes(
          field.toLowerCase()
        )
    )
  ) {
    return false;
  }

  // ==========================================================
  // SUPPORTED REDEMPTION METHODS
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

  return get(
    "SUPPORTED_TYPES"
  )
    .split(",")

    .some(
      value =>
        types.has(
          value
            .trim()
            .toLowerCase()
            .replace(
              /[\s-]+/g,
              "_"
            )
        )
    );
}

// ============================================================
// MEMBER-SPECIFIC OFFER LOOKUP
// ============================================================
//
// Locate the requested offer within the authenticated member's
// Access Development catalog.
//
// A browser-provided offer ID alone does not grant access.
//
// ============================================================

async function lookup(
  request,
  memberKey,
  offerKey
) {
  // ==========================================================
  // GET SHARED OFFERS CONFIGURATION
  // ==========================================================

  const config =
    api.getAccessOffersConfigForDebug();

  const {
    pageParam,

    pageSizeParam,

    cursorParam,
  } = config.pagination;

  // ==========================================================
  // LOOKUP DEADLINE
  // ==========================================================

  const deadline =
    Date.now() + 20000;

  const seen = new Set();

  let page = 1;

  let cursor = "";

  // ==========================================================
  // SEARCH ACCESS OFFER PAGES
  // ==========================================================

  for (
    let index = 0;

    index < config.maxPages;

    index++
  ) {
    // ========================================================
    // PREVENT REPEATED PAGINATION
    // ========================================================

    const marker = cursor

      ? "cursor:" + cursor

      : "page:" + page;

    if (seen.has(marker)) {
      break;
    }

    seen.add(marker);

    // ========================================================
    // CHECK REMAINING REQUEST TIME
    // ========================================================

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
    // MEMBER-SPECIFIC ACCESS REQUEST
    // ========================================================

    const query = {
      member_key:
        memberKey,

      offer_key:
        offerKey,

      all_offers:
        true,

      sanitize_html:
        true,

      [pageSizeParam]:
        config.pageSize,

      [cursor ? cursorParam : pageParam]:
        cursor || page,
    };

    let result;

    // ========================================================
    // REQUEST ACCESS OFFERS API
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

      // ======================================================
      // PROVIDER RATE LIMIT
      // ======================================================

      if (status === 429) {
        throw new Failure(
          429,

          "ACCESS_OFFERS_RATE_LIMITED",

          "Please try again shortly."
        );
      }

      // ======================================================
      // PROVIDER TIMEOUT
      // ======================================================

      if (status === 504) {
        throw new Failure(
          504,

          "ACCESS_OFFER_TIMEOUT",

          "Access took too long to respond."
        );
      }

      // ======================================================
      // GENERIC PROVIDER FAILURE
      // ======================================================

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
    // EXTRACT PROVIDER OFFERS
    // ========================================================

    const rows =
      api.extractOfferRows(
        result
      );

    // ========================================================
    // VERIFY EXACT PROVIDER OFFER IDENTIFIER
    // ========================================================

    for (const row of rows) {
      const offer =
        api.normalizeAccessOffer(
          row
        );

      if (
        offer?.accessOfferId !== offerKey
      ) {
        continue;
      }

      // ======================================================
      // INACTIVE OFFER PROTECTION
      // ======================================================

      if (offer.active === false) {
        return null;
      }

      // ======================================================
      // MATCHED VERIFIED OFFER
      // ======================================================

      return {
        offer,

        category: text(
          row.category_name
        ),
      };
    }

    // ========================================================
    // PROVIDER PAGINATION
    // ========================================================

    const pagination =
      api.extractPaginationMeta(
        result
      );

    if (
      !rows.length ||

      pagination.hasMore === false
    ) {
      return null;
    }

    // ========================================================
    // CURSOR PAGINATION
    // ========================================================

    if (pagination.nextCursor) {
      cursor =
        pagination.nextCursor;

      continue;
    }

    // ========================================================
    // DETECT FINAL PAGE
    // ========================================================

    if (
      !pagination.nextPage &&

      !pagination.totalPages &&

      pagination.hasMore !== true &&

      rows.length < config.pageSize
    ) {
      return null;
    }

    // ========================================================
    // MOVE TO NEXT PAGE
    // ========================================================

    cursor = "";

    page =
      pagination.nextPage ||

      (
        pagination.page ||
        page
      ) + 1;
  }

  // ==========================================================
  // LOOKUP INCOMPLETE
  //
  // Do not incorrectly report that an offer does not exist
  // when pagination or verification could not finish.
  // ==========================================================

  throw new Failure(
    503,

    "ACCESS_LOOKUP_INCOMPLETE",

    "Offer verification was incomplete. Please refresh."
  );
}

// ============================================================
// FORMAT VERIFIED OFFER FOR CARD LEO
// ============================================================

function format(
  match,
  key,
  direct
) {
  // ==========================================================
  // REMOVE PROTECTED REDEMPTION MATERIAL
  // ==========================================================

  const safe =
    api.sanitizeAccessOfferForPortal(
      match.offer
    );

  // ==========================================================
  // MERCHANT INFORMATION
  // ==========================================================

  const merchant =
    safe.merchant ||
    {};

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

      address1:
        address,

      postalCode,

      postal_code:
        postalCode,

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
  // OFFER DATE AND CLAIM ELIGIBILITY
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

      Date.parse(
        safe.startsAt
      ) <= now
    ) &&

    (
      !safe.expiresAt ||

      Date.parse(
        safe.expiresAt
      ) > now
    );

  // ==========================================================
  // SAFE REDEMPTION METADATA
  // ==========================================================

  const redemption =
    safe.redemption ||
    {};

  // ==========================================================
  // FINAL OFFER DETAILS
  // ==========================================================

  return {
    ...safe,

    // ========================================================
    // VERIFIED OFFER IDENTIFIERS
    // ========================================================

    id:
      key,

    accessOfferId:
      key,

    offerKey:
      key,

    offer_key:
      key,

    // ========================================================
    // OFFER NAME AND DESCRIPTION
    // ========================================================

    name:
      safe.title,

    description:
      safe.description ||
      "",

    shortDescription:
      safe.shortDescription ||
      "",

    // ========================================================
    // TERMS AND CONDITIONS
    // ========================================================

    terms:
      safe.terms ||
      "",

    termsAndConditions:
      safe.terms ||
      "",

    // ========================================================
    // OFFER AND MERCHANT IMAGES
    // ========================================================

    image,

    imageUrl:
      image,

    image_url:
      image,

    logo,

    // ========================================================
    // MERCHANT DISPLAY INFORMATION
    // ========================================================

    businessName:
      name,

    merchantName:
      name,

    storeName:
      name,

    merchantDescription:
      merchant.description ||
      "",

    merchant: {
      ...merchant,

      name,

      logo,

      logoUrl:
        logo,

      locations,
    },

    // ========================================================
    // CATEGORY AND LOCATIONS
    // ========================================================

    category,

    categoryName:
      category,

    locations,

    // ========================================================
    // OFFER VALIDITY
    // ========================================================

    startDate:
      safe.startsAt,

    endDate:
      safe.expiresAt,

    // ========================================================
    // REDEMPTION INSTRUCTIONS
    // ========================================================

    redemptionMethod:
      redemption.method ||
      "",

    redemptionInstructions:
      redemption.instructions ||
      "",

    redemptionTypes:
      redemption.types ||
      [],

    redemption: {
      ...redemption,

      endpoint:
        redeem,

      offerKey:
        key,
    },

    // ========================================================
    // DIRECT CARD LEO CLAIM REQUEST
    // ========================================================

    claimable,

    claimMethod:
      "POST",

    claimEndpoint:
      redeem,

    claimPayload: claimable

      ? {
          offerId:
            key,

          offer_key:
            key,
        }

      : null,

    // ========================================================
    // INTERNAL CARD LEO OFFER PAGE
    // ========================================================

    detailsUrl:
      "/portal/offer.html?offer_key=" +

      encodeURIComponent(key),
  };
}

// ============================================================
// MAIN OFFER HANDLER FACTORY
// ============================================================
//
// File 5 imports createAccessOfferHandler directly to verify
// the member and selected offer before requesting redemption.
//
// Keep this named export available.
//
// ============================================================

export function createAccessOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  requestAccess = api.accessOffersRequest,

  env = process.env,

} = {}) {
  return async function handler(
    req,
    res
  ) {
    try {
      // ======================================================
      // REQUEST METHOD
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
      // READ OFFER IDENTIFIER
      // ======================================================

      const key = readKey(
        req.query ||
        {}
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
      // VERIFY OFFERS API CONFIGURATION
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
      // VERIFY MEMBER-SPECIFIC OFFER
      // ======================================================

      const match = await lookup(
        requestAccess,

        member.key,

        key
      );

      // ======================================================
      // OFFER NOT AVAILABLE
      // ======================================================

      if (!match) {
        throw new Failure(
          404,

          "ACCESS_OFFER_NOT_FOUND",

          "This offer is unavailable in your catalog."
        );
      }

      // ======================================================
      // DIRECT REDEMPTION STATUS
      // ======================================================

      const direct =
        member.ready &&

        configured(
          env,

          integration.environment
        );

      // ======================================================
      // FORMAT SAFE MEMBER OFFER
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
          authenticated:
            true,

          message:
            "Access offer loaded.",

          // ==================================================
          // ACCESS MEMBERSHIP INFORMATION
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
          // VERIFIED OFFER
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
      //
      // Raw provider responses, authentication tokens,
      // database credentials and redemption material
      // must never be exposed through errors.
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
            ready:
              false,

            catalogReady:
              false,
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