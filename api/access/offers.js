// api/access/offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT — OFFERS API
// FILE 3
// ============================================================
//
// Supports:
// - Regular memberships
// - Verified Lifetime Founder memberships
// - Server-side membership authentication
// - Private database snapshot verification
// - Access Development Offers API
// - Direct redemption readiness
// - Merchant information
// - Offer categories
// - ZIP code filtering
// - Search and pagination
// - Location filtering
//
// No hosted Access Perks redirects.
// No CVT generation.
// No Stripe payment modifications.
// No Travel SDK modifications.
//
// ============================================================

// ============================================================
// IMPORTS
// ============================================================

import * as offers from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
  membershipFieldChanged,
} from "../../lib/member-entitlements.js";

// ============================================================
// INTERNAL CARD LEO ENDPOINTS
// ============================================================

const links = {
  syncMember: "/api/access/sync-member",

  offers: "/api/access/offers",

  offer: "/api/access/offer",

  redeemOffer: "/api/access/redeem-offer",

  portalBenefits: "/portal/benefits.html",
};

// ============================================================
// BASIC HELPERS
// ============================================================

const text = value =>
  String(value ?? "").trim();

const lower = value =>
  text(value).toLowerCase();

const upper = value =>
  text(value).toUpperCase();

const yes = value =>
  [
    "1",
    "true",
    "yes",
    "y",
    "on",
    "enabled",
  ].includes(lower(value));

const valid = value =>
  typeof value === "string" &&

  value.length > 0 &&

  value.length <= 256 &&

  !/[\s\x00-\x1f\x7f]/.test(value) &&

  ![".", ".."].includes(value);

// ============================================================
// PRIVATE JSON RESPONSE
// ============================================================

function send(
  res,
  status,
  data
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

      ...data,
    })
  );
}

// ============================================================
// OFFER SEARCH AND PAGINATION FILTERS
// ============================================================

function filters(query = {}) {
  // ==========================================================
  // READ QUERY PARAMETERS
  // ==========================================================

  const read = (...keys) => {
    for (const key of keys) {
      const value = query[key];

      if (value != null) {
        return text(
          Array.isArray(value)
            ? value[0]
            : value
        );
      }
    }

    return "";
  };

  // ==========================================================
  // INTEGER VALIDATION
  // ==========================================================

  const int = (
    value,
    fallback,
    minimum,
    maximum
  ) => {
    if (!value) {
      return fallback;
    }

    if (!/^\d+$/.test(value)) {
      throw new Error(
        "Invalid pagination value."
      );
    }

    return Math.max(
      minimum,

      Math.min(
        maximum,
        Number(value)
      )
    );
  };

  // ==========================================================
  // BOOLEAN FILTERS
  // ==========================================================

  const flag = key =>
    read(key)
      ? yes(read(key))
      : undefined;

  // ==========================================================
  // NUMBER FILTERS
  // ==========================================================

  const number = (...keys) =>
    read(...keys)
      ? Number(read(...keys))
      : null;

  // ==========================================================
  // GEOGRAPHIC FILTERS
  // ==========================================================

  const latitude = number(
    "latitude",
    "lat"
  );

  const longitude = number(
    "longitude",
    "lng",
    "lon"
  );

  const radius = number(
    "radius"
  );

  if (
    (
      (latitude === null) !==
      (longitude === null)
    ) ||

    (
      latitude !== null &&

      (
        !Number.isFinite(latitude) ||

        Math.abs(latitude) > 90 ||

        !Number.isFinite(longitude) ||

        Math.abs(longitude) > 180
      )
    )
  ) {
    throw new Error(
      "Provide valid latitude and longitude together."
    );
  }

  if (
    radius !== null &&

    (
      !Number.isFinite(radius) ||
      radius <= 0
    )
  ) {
    throw new Error(
      "Radius must be a positive number."
    );
  }

  // ==========================================================
  // SEARCH FILTERS
  // ==========================================================

  const search = read(
    "search",
    "q",
    "query"
  );

  const category = read(
    "category_key",
    "category"
  );

  const postalCode = read(
    "postal_code",
    "postalCode",
    "zip_code",
    "zip"
  );

  const cursor = read(
    "cursor"
  );

  if (
    search.length > 150 ||

    category.length > 150 ||

    postalCode.length > 20 ||

    cursor.length > 4096 ||

    /^https?:/i.test(cursor)
  ) {
    throw new Error(
      "Invalid search, category, postal code or cursor."
    );
  }

  // ==========================================================
  // FETCH MODE
  // ==========================================================

  const mode =
    lower(read("mode")) ||

    (
      flag("all") === false
        ? "page"
        : "all"
    );

  if (
    !["page", "all"].includes(mode)
  ) {
    throw new Error(
      "Use page or all mode."
    );
  }

  // ==========================================================
  // FINAL VALIDATED FILTERS
  // ==========================================================

  return {
    mode,

    search,

    category,

    postalCode,

    latitude,

    longitude,

    radius,

    cursor,

    page: int(
      read("page"),
      1,
      1,
      100000
    ),

    pageSize: int(
      read(
        "per_page",
        "page_size",
        "pageSize",
        "limit"
      ),

      100,

      1,

      100
    ),

    maxPages: int(
      read(
        "max_pages",
        "maxPages"
      ),

      100,

      1,

      250
    ),

    resultLimit: int(
      read(
        "result_limit",
        "resultLimit",
        "return_limit",
        "returnLimit"
      ),

      0,

      0,

      25000
    ),

    online: flag("online"),

    local: flag("local"),

    featured: flag("featured"),

    active: flag("active") ?? true,
  };
}

// ============================================================
// DIRECT REDEMPTION CONFIGURATION
// ============================================================
//
// Offer browsing remains available independently of direct
// redemption readiness.
//
// ============================================================

function redemptionConfigured(
  env,
  environment
) {
  // ==========================================================
  // REDEMPTION ENABLED
  // ==========================================================

  if (
    !yes(
      env.ACCESS_REDEMPTION_ENABLED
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
  // ENVIRONMENT VARIABLE HELPER
  // ==========================================================

  const get = (
    name,
    fallback = ""
  ) => text(
    env["ACCESS_REDEMPTION_" + name] ??
    fallback
  );

  // ==========================================================
  // PROVIDER REDEMPTION ENDPOINT
  // ==========================================================

  const path = get(
    "ENDPOINT_PATH"
  );

  const template = path.replace(
    /\{(?:offer_key|offer_id|member_key)\}/g,
    "id"
  );

  if (
    !/^\/(?!\/).+/.test(path) ||

    /[{}\\?#\s\x00-\x1f\x7f]|%2e|%2f|%5c/i
      .test(template) ||

    template.split("/").some(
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
  // PROVIDER FIELD CONFIGURATION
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
        ].includes(lower(field))
    )
  ) {
    return false;
  }

  // ==========================================================
  // SUPPORTED REDEMPTION METHODS
  // ==========================================================

  return get(
    "SUPPORTED_TYPES"
  )
    .split(",")
    .some(
      value =>
        [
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
        ].includes(
          lower(value).replace(
            /[\s-]+/g,
            "_"
          )
        )
    );
}

// ============================================================
// FORMAT ACCESS OFFERS FOR CARD LEO
// ============================================================
//
// The input must already be sanitized by the shared
// lib/access-offers.js catalog builder.
//
// ============================================================

function formatOffer(
  offer,
  ready
) {
  // ==========================================================
  // VERIFIED OFFER IDENTIFIER
  // ==========================================================

  const key = text(
    offer.accessOfferId ||

    offer.offerKey ||

    offer.offer_key
  );

  const real =
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(
      key
    ) &&

    !/^access-offer-\d+$/i.test(key);

  // ==========================================================
  // MERCHANT INFORMATION
  // ==========================================================

  const merchant =
    offer.merchant || {};

  const name = text(
    offer.businessName ||

    offer.merchantName ||

    merchant.name
  );

  // ==========================================================
  // MERCHANT IMAGES
  // ==========================================================

  const image =
    offer.image ||

    offer.imageUrl ||

    merchant.logo ||

    offer.logo ||

    null;

  // ==========================================================
  // PARTICIPATING LOCATIONS
  // ==========================================================

  const locations = (
    offer.locations || []
  )
    .filter(Boolean)

    .map(location => {
      const address1 = text(
        location.address1 ||
        location.address
      );

      const postalCode = text(
        location.postalCode ||
        location.postal_code
      );

      return {
        ...location,

        address: address1,

        address1,

        postalCode,

        postal_code: postalCode,

        fullAddress:
          text(location.fullAddress) ||

          [
            address1,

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
  // REDEMPTION INFORMATION
  // ==========================================================

  const redemption =
    offer.redemption || {};

  const now = Date.now();

  // ==========================================================
  // DIRECT CLAIM ELIGIBILITY
  // ==========================================================

  const claimable =
    ready &&

    real &&

    offer.active !== false &&

    (
      !offer.startsAt ||

      Date.parse(
        offer.startsAt
      ) <= now
    ) &&

    (
      !offer.expiresAt ||

      Date.parse(
        offer.expiresAt
      ) > now
    ) &&

    Boolean(
      offer.redeemable ||

      offer.requiresClaim
    );

  // ==========================================================
  // FINAL PORTAL OFFER
  // ==========================================================

  return {
    ...offer,

    offerKey:
      key || null,

    offer_key:
      key || null,

    name:
      offer.title,

    // ========================================================
    // MERCHANT DETAILS
    // ========================================================

    businessName:
      name,

    merchantName:
      name,

    storeName:
      name,

    merchant: {
      ...merchant,

      name,

      locations,
    },

    locations,

    // ========================================================
    // OFFER IMAGES
    // ========================================================

    image,

    imageUrl:
      image,

    image_url:
      image,

    // ========================================================
    // REDEMPTION INSTRUCTIONS
    // ========================================================

    redemptionInstructions:
      redemption.instructions ||
      null,

    redemptionMethod:
      redemption.method ||
      null,

    redemptionTypes:
      redemption.types ||
      [],

    redemption: {
      ...redemption,

      instructionsByType:
        redemption.instructionsByType ||
        [],
    },

    // ========================================================
    // DIRECT CARD LEO REDEMPTION
    // ========================================================

    claimable,

    claimEndpoint:
      links.redeemOffer,

    claimMethod:
      "POST",

    claimPayload: claimable
      ? {
          offerId: key,

          offer_key: key,
        }
      : null,

    // ========================================================
    // CARD LEO OFFER DETAILS
    // ========================================================

    detailsUrl: real
      ? "/portal/offer.html?offer_key=" +
        encodeURIComponent(key)
      : null,

    detailEndpoint: real
      ? links.offer +
        "?offer_key=" +
        encodeURIComponent(key)
      : null,
  };
}

// ============================================================
// MAIN ACCESS OFFERS HANDLER
// ============================================================

export function createAccessOffersHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  offersService = offers,

  env = process.env,

} = {}) {
  return async function handler(
    req,
    res
  ) {
    // ========================================================
    // SAFE ERROR RESPONSE
    // ========================================================

    const fail = (
      status,
      code,
      message,
      extra = {}
    ) =>
      send(
        res,

        status,

        {
          code,

          message,

          ...extra,
        }
      );

    // ========================================================
    // REQUEST METHOD
    // ========================================================

    if (req.method !== "GET") {
      res.setHeader(
        "Allow",
        "GET"
      );

      return fail(
        405,

        "METHOD_NOT_ALLOWED",

        "Use GET."
      );
    }

    // ========================================================
    // AUTHENTICATE CARD LEO MEMBER
    // ========================================================

    let context;

    try {
      context = await authenticate(req);

    } catch (error) {
      if (
        Number(error.status) === 401
      ) {
        return fail(
          401,

          "AUTHENTICATION_REQUIRED",

          "Please sign in."
        );
      }

      if (
        Number(error.status) === 403
      ) {
        return fail(
          403,

          "MEMBERSHIP_DENIED",

          "Benefits access denied."
        );
      }

      return fail(
        503,

        "MEMBER_ACCESS_UNAVAILABLE",

        "Unable to verify membership."
      );
    }

    // ========================================================
    // VERIFIED MEMBER CONTEXT
    // ========================================================

    const identity =
      context?.member;

    const entitlements =
      context?.entitlements;

    // ========================================================
    // REQUIRED MEMBERSHIP PERMISSIONS
    // ========================================================

    if (
      !identity?.id ||

      ![
        "regular",
        "founder",
      ].includes(
        entitlements?.membershipType
      ) ||

      [
        "membershipActive",

        "canAccessPortal",

        "canUseBenefits",

        "isLifetimeFounder",

        "requiresMonthlyPayment",
      ].some(
        key =>
          typeof entitlements[key] !==
          "boolean"
      )
    ) {
      return fail(
        503,

        "MEMBER_ACCESS_UNAVAILABLE",

        "Membership verification is incomplete."
      );
    }

    // ========================================================
    // MEMBERSHIP CLASSIFICATION
    // ========================================================

    const founder =
      entitlements.membershipType ===
      "founder";

    // ========================================================
    // MEMBERSHIP ELIGIBILITY
    // ========================================================

    if (
      !entitlements.membershipActive ||

      !entitlements.canAccessPortal ||

      !entitlements.canUseBenefits ||

      (
        founder &&
        !entitlements.isLifetimeFounder
      )
    ) {
      const requiresPayment =
        !founder &&

        entitlements.canAccessPortal &&

        entitlements.requiresMonthlyPayment &&

        !entitlements.membershipActive;

      return fail(
        403,

        "MEMBERSHIP_DENIED",

        "Your membership does not allow benefits access.",

        {
          requiresPayment,

          requires_payment:
            requiresPayment,

          redirectTo: founder
            ? "/founders.html"
            : "/login.html?next=%2Fportal%2Fbenefits.html",
        }
      );
    }

    // ========================================================
    // LOAD CURRENT MEMBER FROM SUPABASE
    // ========================================================

    let member;

    try {
      const db = await getClient();

      const row = await db
        .from("signups")
        .select("*")
        .eq("id", identity.id)
        .maybeSingle();

      if (
        row.error ||

        row.data?.id !== identity.id
      ) {
        throw new Error(
          "Member record unavailable."
        );
      }

      member = row.data;

      // ======================================================
      // VERIFY ORIGINAL DATABASE SNAPSHOT
      //
      // Updated to use File 1's membershipFieldChanged().
      //
      // Prevents false failures caused by null values,
      // empty strings and normalized membership statuses.
      //
      // Genuine changes remain protected.
      // ======================================================

      const fields = [
        "status",

        "payment_status",

        "membership_status",

        "approval_status",

        "account_status",

        "access_member_status",

        "access_member_identifier",

        "access_member_key",

        "member_customer_identifier",

        "access_perks_ready",

        "access_sync_error",
      ];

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
        return fail(
          409,

          "MEMBER_SNAPSHOT_CHANGED",

          "Your membership changed. Refresh and try again."
        );
      }

      // ======================================================
      // VERIFY PORTAL FEATURE SETTINGS
      // ======================================================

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
        throw new Error(
          "Feature configuration unavailable."
        );
      }

      const flags =
        settings.data?.value ||
        {};

      // ======================================================
      // MEMBER BENEFITS ENABLED
      // ======================================================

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
        return fail(
          403,

          "ACCESS_PERKS_DISABLED",

          "Member offers are temporarily disabled."
        );
      }

    } catch {
      return fail(
        503,

        "MEMBER_ACCESS_UNAVAILABLE",

        "Unable to verify your account settings."
      );
    }

    // ========================================================
    // ACCESS DEVELOPMENT MEMBER STATUS
    // ========================================================

    const status =
      upper(
        member.access_member_status
      ) ||

      "PENDING";

    // ========================================================
    // BLOCKED ACCESS STATUSES
    // ========================================================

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

    // ========================================================
    // SAFE UNAVAILABLE RESPONSE
    // ========================================================

    const unavailable = {
      ready: false,

      catalog_ready: false,

      catalogReady: false,

      benefits_ready: false,

      perks_ready: false,

      perksReady: false,

      memberStatus: status,

      syncEndpoint:
        links.syncMember,
    };

    // ========================================================
    // BLOCK SUSPENDED MEMBERS
    // ========================================================

    if (
      blocked.has(status) ||

      blocked.has(
        upper(member.account_status)
      )
    ) {
      return fail(
        403,

        "ACCESS_MEMBER_SUSPENDED",

        "Membership is inactive.",

        {
          access: unavailable,
        }
      );
    }

    // ========================================================
    // RESOLVE MEMBER-SPECIFIC ACCESS KEY
    //
    // The key is resolved exclusively from the authenticated
    // database record.
    //
    // Browser-provided membership identities are ignored.
    // ========================================================

    const resolve =
      offersService.resolveAccessOffersMemberKey ||

      offers.resolveAccessOffersMemberKey;

    const memberKey = resolve(member);

    const customerId = text(
      member.access_member_identifier ||

      member.member_customer_identifier
    );

    // ========================================================
    // ACCESS IDENTITY VALIDATION
    // ========================================================

    if (
      !valid(memberKey) ||

      memberKey.length > 64 ||

      (
        customerId &&

        customerId !== memberKey
      )
    ) {
      return fail(
        403,

        "ACCESS_MEMBER_IDENTIFIER_MISSING",

        "Verify your Access membership identity.",

        {
          access: unavailable,
        }
      );
    }

    // ========================================================
    // ACCESS MEMBERSHIP READINESS
    //
    // Browsing and redemption are separate capabilities.
    //
    // Redemption requires confirmed Access membership.
    // ========================================================

    const ready =
      status === "OPEN" &&

      member.access_perks_ready === true &&

      !text(
        member.access_sync_error
      ) &&

      customerId === memberKey;

    // ========================================================
    // VALIDATE SEARCH PARAMETERS
    // ========================================================

    let queryOptions;

    try {
      queryOptions = filters(
        req.query
      );

    } catch (error) {
      return fail(
        400,

        "ACCESS_OFFERS_QUERY_INVALID",

        error.message
      );
    }

    // ========================================================
    // ACCESS DEVELOPMENT OFFERS API
    // ========================================================

    try {
      // ======================================================
      // VERIFY OFFERS API CONFIGURATION
      // ======================================================

      const validation =
        offersService
          .validateAccessOffersConfiguration();

      if (!validation.valid) {
        console.error(
          "ACCESS_OFFERS_CONFIG",

          Object.keys(
            validation.errors ||
            {}
          )
        );

        return fail(
          503,

          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",

          "The Offers API configuration needs review."
        );
      }

      // ======================================================
      // INTEGRATION ENVIRONMENT
      // ======================================================

      const integration =
        offersService
          .getAccessOffersIntegrationStatus();

      const environment =
        integration.environment;

      // ======================================================
      // DIRECT REDEMPTION READINESS
      // ======================================================

      const direct =
        ready &&

        integration.configured === true &&

        redemptionConfigured(
          env,
          environment
        );

      // ======================================================
      // BUILD MEMBER-SPECIFIC PROVIDER REQUEST
      // ======================================================

      const options = {
        memberKey,

        member_key:
          memberKey,

        member_customer_identifier:
          memberKey,

        // ====================================================
        // PAGINATION
        // ====================================================

        page:
          queryOptions.page,

        startPage:
          queryOptions.page,

        pageSize:
          queryOptions.pageSize,

        maxPages:
          queryOptions.maxPages,

        cursor:
          queryOptions.cursor ||
          undefined,

        // ====================================================
        // LOCATION
        // ====================================================

        postalCode:
          queryOptions.postalCode ||
          undefined,

        postal_code:
          queryOptions.postalCode ||
          undefined,

        latitude:
          queryOptions.latitude ??
          undefined,

        longitude:
          queryOptions.longitude ??
          undefined,

        radius:
          queryOptions.radius ??
          undefined,

        // ====================================================
        // SEARCH
        // ====================================================

        search:
          queryOptions.search ||
          undefined,

        category:
          queryOptions.category ||
          undefined,

        online:
          queryOptions.online,

        featured:
          queryOptions.featured,
      };

      // ======================================================
      // FETCH ACCESS OFFERS
      // ======================================================

      const result =
        queryOptions.mode === "page"

          ? await offersService
              .fetchAccessOffersPage(
                options
              )

          : await offersService
              .fetchAllAccessOffers(
                options
              );

      // ======================================================
      // VALIDATE OFFERS API RESPONSE
      // ======================================================

      if (
        result?.ok === false ||

        result?.success === false ||

        !Array.isArray(
          result?.offers
        )
      ) {
        throw new Error(
          "Invalid provider response."
        );
      }

      // ======================================================
      // APPLY MEMBER SEARCH FILTERS
      // ======================================================

      const filtered =
        offersService.filterAccessOffers(
          result.offers,

          queryOptions
        );

      // ======================================================
      // SANITIZE OFFERS
      //
      // Shared catalog builder removes provider-only material
      // before offers are returned to the browser.
      // ======================================================

      const catalog =
        offersService.buildPortalAccessCatalog(
          filtered
        );

      // ======================================================
      // FORMAT PORTAL OFFERS
      // ======================================================

      const safe = catalog.offers.map(
        offer =>
          formatOffer(
            offer,
            direct
          )
      );

      // ======================================================
      // OPTIONAL RESULT LIMIT
      // ======================================================

      const rows =
        queryOptions.resultLimit

          ? safe.slice(
              0,
              queryOptions.resultLimit
            )

          : safe;

      // ======================================================
      // SAFE PAGINATION
      // ======================================================

      const pagination =
        result.pagination ||
        {};

      const cursor = text(
        pagination.nextCursor
      );

      const nextCursor =
        cursor &&

        cursor.length <= 4096 &&

        !/https?:|access_token|[?#&\s]/i.test(
          cursor
        )

          ? cursor

          : null;

      // ======================================================
      // SAFE MEMBER INFORMATION
      // ======================================================

      const synced = Date.parse(
        member.access_synced_at
      );

      const firstName = text(
        member.first_name
      );

      const lastName = text(
        member.last_name
      );

      // ======================================================
      // FINAL OFFERS RESPONSE
      // ======================================================

      return send(
        res,

        200,

        {
          authenticated: true,

          message:
            "Loaded " +

            rows.length +

            " member offers." +

            (
              result.hitSafetyLimit

                ? " Additional offers may remain."

                : ""
            ),

          // ==================================================
          // MEMBER PROFILE
          // ==================================================

          member: {
            id:
              member.id,

            email:
              lower(member.email),

            firstName,

            lastName,

            fullName:
              text(member.full_name) ||

              (
                firstName +
                " " +
                lastName
              ).trim(),

            membershipType:
              entitlements.membershipType,

            isLifetimeFounder:
              entitlements.isLifetimeFounder,

            // ================================================
            // VERIFIED FOUNDER DISPLAY STATUS
            //
            // Verified Lifetime Founder membership takes
            // precedence over stale signup payment fields.
            //
            // This does not write to the database.
            // ================================================

            membershipStatus:
              founder

                ? "active"

                : text(
                    member.membership_status
                  ),

            paymentStatus:
              founder

                ? "paid"

                : text(
                    member.payment_status
                  ),

            approvalStatus:
              text(
                member.approval_status
              ),

            accessMemberIdentifier:
              customerId ||
              null,

            accessMemberStatus:
              status,

            accessPerksReady:
              ready,
          },

          // ==================================================
          // ACCESS DEVELOPMENT MEMBERSHIP
          // ==================================================

          access: {
            ready,

            perksReady:
              ready,

            perks_ready:
              ready,

            benefits_ready:
              true,

            catalogReady:
              true,

            catalog_ready:
              true,

            memberStatus:
              status,

            memberIdentifier:
              customerId ||
              null,

            member_identifier:
              customerId ||
              null,

            memberKeyAvailable:
              Boolean(
                resolve(
                  member,

                  {
                    allowCustomerIdentifier:
                      false,
                  }
                )
              ),

            directRedemptionReady:
              direct,

            amtMemberStatus:
              status,

            amt_member_status:
              status,

            amtPerksReady:
              ready,

            amt_perks_ready:
              ready,

            environment,

            syncedAt:
              Number.isFinite(synced)

                ? new Date(
                    synced
                  ).toISOString()

                : null,
          },

          // ==================================================
          // OFFER CATALOG INFORMATION
          // ==================================================

          catalog: {
            loaded:
              true,

            ready:
              true,

            mode:
              queryOptions.mode,

            count:
              rows.length,

            fullFilteredCount:
              safe.length,

            rawCatalogCount:
              result.offers.length,

            totalCatalogCount:
              pagination.total ??

              pagination.total_results ??

              null,

            pagesFetched:
              result.pagesFetched ??
              1,

            pageSize:
              result.pageSize ??
              queryOptions.pageSize,

            hitSafetyLimit:
              Boolean(
                result.hitSafetyLimit
              ),

            // ================================================
            // PAGINATION INFORMATION
            // ================================================

            pagination: {
              page:
                pagination.page ??
                queryOptions.page,

              nextPage:
                pagination.nextPage ??
                null,

              nextCursor,

              totalPages:
                pagination.totalPages ??
                null,

              total:
                pagination.total ??
                null,

              hasMore:
                pagination.hasMore ??
                null,
            },

            // ================================================
            // MERCHANT CATEGORIES
            // ================================================

            categories:
              catalog.categories ||
              [],

            merchants:
              catalog.merchants ||
              [],
          },

          // ==================================================
          // ACTIVE SEARCH FILTERS
          // ==================================================

          filters: {
            search:
              queryOptions.search,

            category:
              queryOptions.category,

            postalCode:
              queryOptions.postalCode,

            online:
              queryOptions.online ??
              null,

            local:
              queryOptions.local ??
              null,

            featured:
              queryOptions.featured ??
              null,

            active:
              queryOptions.active,

            latitude:
              queryOptions.latitude,

            longitude:
              queryOptions.longitude,

            radius:
              queryOptions.radius,

            resultLimit:
              queryOptions.resultLimit ||
              null,
          },

          // ==================================================
          // DIRECT REDEMPTION
          // ==================================================

          redemption: {
            ready:
              direct,

            endpoint:
              links.redeemOffer,

            method:
              "POST",
          },

          // ==================================================
          // MEMBER OFFERS
          // ==================================================

          offers:
            rows,

          benefits:
            rows,

          // ==================================================
          // INTERNAL CARD LEO LINKS
          // ==================================================

          links,

          fetchedAt:
            new Date().toISOString(),
        }
      );

    } catch (error) {
      // ======================================================
      // ACCESS PROVIDER FAILURE
      // ======================================================

      const providerStatus =
        Number(error?.status) ||
        502;

      // Do not log provider credentials, member identifiers,
      // redemption material or raw provider responses.

      console.error(
        "ACCESS_OFFERS_REQUEST_FAILED",

        {
          providerStatus,
        }
      );

      return fail(
        [
          429,
          504,
        ].includes(providerStatus)

          ? providerStatus

          : 502,

        "ACCESS_OFFERS_REQUEST_FAILED",

        [
          401,
          403,
        ].includes(providerStatus)

          ? "Access declined the catalog request. Contact support."

          : "Unable to load offers right now. Please try again later.",

        {
          access: {
            ...unavailable,

            status:
              providerStatus,

            perksReady:
              ready,

            perks_ready:
              ready,
          },
        }
      );
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS EXPORT
// ============================================================

export default createAccessOffersHandler();