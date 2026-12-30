// api/access/offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT OFFERS API
// FILE 2
// ============================================================
//
// GET /api/access/offers
//
// Responsibilities:
//
// - Authenticate Card Leo members
// - Verify membership entitlements
// - Verify regular and Lifetime Founder access
// - Verify Access membership identity
// - Load available offers
// - Support searches and categories
// - Support geographic filtering
// - Support pagination
// - Determine direct redemption availability
// - Preserve catalog availability independently of redemption
//
// Redemption configuration is provided by:
//
// ../../lib/access-offers.js
//
// Existing catalog functionality is preserved through:
//
// ../../lib/access-catalog.js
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
// CARD LEO ENDPOINTS
// ============================================================

const links = {

  syncMember:
    "/api/access/sync-member",

  offers:
    "/api/access/offers",

  offer:
    "/api/access/offer",

  redeemOffer:
    "/api/access/redeem-offer",

  portalBenefits:
    "/portal/benefits.html",

};


// ============================================================
// GENERAL HELPERS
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

      success:
        status === 200,

      ok:
        status === 200,

      ...data,

    })

  );

}


// ============================================================
// SEARCH AND CATALOG FILTERS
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
  // NUMERIC FILTERS
  // ==========================================================

  const number = (...keys) =>

    read(...keys)
      ? Number(read(...keys))
      : null;


  // ==========================================================
  // GEOGRAPHIC PARAMETERS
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


  // ==========================================================
  // VALIDATE LATITUDE AND LONGITUDE
  // ==========================================================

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


  // ==========================================================
  // VALIDATE SEARCH RADIUS
  // ==========================================================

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
  // SEARCH TEXT
  // ==========================================================

  const search = read(
    "search",
    "q",
    "query"
  );


  // ==========================================================
  // CATEGORY FILTER
  // ==========================================================

  const category = read(
    "category_key",
    "category"
  );


  // ==========================================================
  // POSTAL CODE
  // ==========================================================

  const postalCode = read(
    "postal_code",
    "postalCode",
    "zip_code",
    "zip"
  );


  // ==========================================================
  // PAGINATION CURSOR
  // ==========================================================

  const cursor = read(
    "cursor"
  );


  // ==========================================================
  // VALIDATE FILTER LENGTHS
  // ==========================================================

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
  // CATALOG LOADING MODE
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
  // RETURN VALIDATED FILTERS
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


    online:
      flag("online"),

    local:
      flag("local"),

    featured:
      flag("featured"),

    active:
      flag("active") ?? true,

  };

}


// ============================================================
// UPDATED DIRECT REDEMPTION CONFIGURATION
// ============================================================
//
// File 1 manages the official Access redemption endpoints.
//
// The previous implementation required manually configured:
//
// ACCESS_REDEMPTION_ENDPOINT_PATH
// ACCESS_REDEMPTION_METHOD
// ACCESS_REDEMPTION_OFFER_ID_FIELD
// ACCESS_REDEMPTION_MEMBER_ID_FIELD
// ACCESS_REDEMPTION_SUPPORTED_TYPES
//
// These are no longer required by this catalog handler.
//
// This handler uses the shared getRedemptionStatus()
// function provided by lib/access-offers.js.
//
// Offer browsing remains available independently of
// direct redemption readiness.
//
// ============================================================

function redemptionReady(
  service,
  env,
  integration,
  member
) {

  // ==========================================================
  // REDEMPTION FEATURE FLAG
  // ==========================================================

  if (

    env.ACCESS_REDEMPTION_ENABLED !== "true" ||

    integration.configured !== true ||

    typeof service.getRedemptionStatus !== "function"

  ) {

    return false;

  }


  // ==========================================================
  // VERIFY REQUIRED MEMBER INFORMATION
  // ==========================================================
  //
  // Access Development requires the member's first
  // and last name when requesting redemption.
  //
  // Member information must come from the verified
  // database record.
  //
  // ==========================================================

  const names = [

    member.first_name,

    member.last_name,

  ].map(text);


  if (

    names.some(name =>

      !name ||

      name.length > 256 ||

      /[\x00-\x1f\x7f]/.test(name)

    )

  ) {

    return false;

  }


  // ==========================================================
  // SHARED REDEMPTION CONFIGURATION
  // ==========================================================

  try {

    const status =
      service.getRedemptionStatus();


    return (

      status.ready === true &&

      status.environment ===
        integration.environment &&

      [
        "stage",
        "production",
      ].includes(status.environment) &&

      (

        status.environment !== "production" ||

        env.VERCEL_ENV === "production"

      )

    );

  } catch {

    // Redemption configuration errors must not
    // prevent members from browsing offers.

    return false;

  }

}


// ============================================================
// FORMAT OFFER FOR CARD LEO MEMBER PORTAL
// ============================================================

function formatOffer(
  offer,
  ready
) {

  // ==========================================================
  // OFFICIAL ACCESS OFFER KEY
  // ==========================================================

  const key = text(

    offer.accessOfferId ||

    offer.offerKey ||

    offer.offer_key

  );


  // ==========================================================
  // PREVENT INVALID OR GENERATED OFFER IDENTIFIERS
  // ==========================================================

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
  // OFFER IMAGE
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

        address:
          address1,

        address1,

        postalCode,

        postal_code:
          postalCode,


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
  //
  // This determines whether the portal may present
  // the redemption action.
  //
  // The redemption endpoint must independently verify
  // membership, offer eligibility and redemption method
  // before communicating with Access Development.
  //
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
  // RETURN FORMATTED OFFER
  // ==========================================================

  return {

    ...offer,


    // ========================================================
    // OFFER IDENTIFICATION
    // ========================================================

    offerKey:
      key || null,

    offer_key:
      key || null,


    // ========================================================
    // OFFER TITLE
    // ========================================================

    name:
      offer.title,


    // ========================================================
    // BUSINESS INFORMATION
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
    // IMAGES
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
    // CARD LEO DIRECT REDEMPTION
    // ========================================================

    claimable,


    claimEndpoint:
      links.redeemOffer,


    // Card Leo's internal endpoint remains POST.
    // The backend communicates with Access through GET.

    claimMethod:
      "POST",


    claimPayload:

      claimable

        ? {

            offerId:
              key,

            offer_key:
              key,

          }

        : null,


    // ========================================================
    // OFFER DETAILS
    // ========================================================

    detailsUrl:

      real

        ? "/portal/offer.html?offer_key=" +
          encodeURIComponent(key)

        : null,


    detailEndpoint:

      real

        ? links.offer +
          "?offer_key=" +
          encodeURIComponent(key)

        : null,

  };

}


// ============================================================
// CREATE ACCESS OFFERS HANDLER
// ============================================================

export function createAccessOffersHandler({

  authenticate =
    getAuthenticatedMember,


  getClient = async () => (

    await import(
      "../../lib/supabase-admin.js"
    )

  ).supabaseAdmin,


  offersService =
    offers,


  env =
    process.env,

} = {}) {


  // ==========================================================
  // MAIN API HANDLER
  // ==========================================================

  return async function handler(
    req,
    res
  ) {


    // ========================================================
    // ERROR RESPONSE HELPER
    // ========================================================

    const fail = (

      status,

      code,

      message,

      extra = {}

    ) => send(

      res,

      status,

      {

        code,

        message,

        ...extra,

      }

    );


    // ========================================================
    // REQUIRE GET REQUEST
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
    // AUTHENTICATE MEMBER
    // ========================================================

    let context;


    try {

      context =
        await authenticate(req);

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
    // VERIFIED MEMBER IDENTITY
    // ========================================================

    const identity =
      context?.member;


    const entitlements =
      context?.entitlements;


    // ========================================================
    // VERIFY ENTITLEMENT STRUCTURE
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
    // DETERMINE FOUNDER MEMBERSHIP
    // ========================================================

    const founder =

      entitlements.membershipType ===
        "founder";


    // ========================================================
    // VERIFY MEMBERSHIP ACCESS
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


          redirectTo:

            founder

              ? "/founders.html"

              : "/login.html?next=%2Fportal%2Fbenefits.html",

        }

      );

    }


    // ========================================================
    // LOAD VERIFIED DATABASE MEMBER
    // ========================================================

    let member;


    try {

      const db =
        await getClient();


      const row = await db

        .from("signups")

        .select("*")

        .eq(
          "id",
          identity.id
        )

        .maybeSingle();


      // ======================================================
      // VERIFY DATABASE IDENTITY
      // ======================================================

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
      // VERIFY MEMBERSHIP SNAPSHOT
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

          key => membershipFieldChanged(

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
      // LOAD SYSTEM FEATURE SETTINGS
      // ======================================================

      const settings = await db

        .from("system_settings")

        .select("value")

        .eq(

          "key",

          "portal.features"

        )

        .maybeSingle();


      // ======================================================
      // HANDLE MISSING OPTIONAL SETTINGS
      // ======================================================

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
        settings.data?.value || {};


      // ======================================================
      // VERIFY BENEFITS FEATURE SWITCHES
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
    // BLOCKED MEMBERSHIP STATUSES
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
    // UNAVAILABLE ACCESS RESPONSE
    // ========================================================

    const unavailable = {

      ready:
        false,

      catalog_ready:
        false,

      catalogReady:
        false,

      benefits_ready:
        false,

      perks_ready:
        false,

      perksReady:
        false,

      memberStatus:
        status,

      syncEndpoint:
        links.syncMember,

    };


    // ========================================================
    // BLOCK SUSPENDED MEMBERS
    // ========================================================

    if (

      blocked.has(status) ||

      blocked.has(

        upper(
          member.account_status
        )

      )

    ) {

      return fail(

        403,

        "ACCESS_MEMBER_SUSPENDED",

        "Membership is inactive.",

        {

          access:
            unavailable,

        }

      );

    }


    // ========================================================
    // RESOLVE ACCESS MEMBER KEY
    // ========================================================

    const resolve =

      offersService.resolveAccessOffersMemberKey ||

      offers.resolveAccessOffersMemberKey;


    const memberKey =
      resolve(member);


    const customerId = text(

      member.access_member_identifier ||

      member.member_customer_identifier

    );


    // ========================================================
    // VERIFY ACCESS MEMBER IDENTITY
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

          access:
            unavailable,

        }

      );

    }


    // ========================================================
    // MEMBER ACCESS READINESS
    // ========================================================
    //
    // Catalog browsing and direct redemption are separate.
    //
    // Direct redemption requires confirmed Access enrollment.
    //
    // ========================================================

    const ready =

      status === "OPEN" &&

      member.access_perks_ready === true &&

      !text(
        member.access_sync_error
      ) &&

      customerId === memberKey;


    // ========================================================
    // VALIDATE SEARCH REQUEST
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
    // ACCESS OFFERS INTEGRATION
    // ========================================================

    try {


      // ======================================================
      // VERIFY EXISTING OFFERS API CONFIGURATION
      // ======================================================

      const validation =

        offersService
          .validateAccessOffersConfiguration();


      if (!validation.valid) {

        console.error(

          "ACCESS_OFFERS_CONFIG",

          Object.keys(

            validation.errors || {}

          )

        );


        return fail(

          503,

          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",

          "The Offers API configuration needs review."

        );

      }


      // ======================================================
      // DETERMINE INTEGRATION ENVIRONMENT
      // ======================================================

      const integration =

        offersService
          .getAccessOffersIntegrationStatus();


      const environment =
        integration.environment;


      // ======================================================
      // UPDATED DIRECT REDEMPTION READINESS
      // ======================================================
      //
      // Uses File 1 and the authenticated member record.
      //
      // No manually configured redemption endpoint,
      // request method or provider field names are required.
      //
      // ======================================================

      const direct =

        ready &&

        redemptionReady(

          offersService,

          env,

          integration,

          member

        );


      // ======================================================
      // BUILD MEMBER-SPECIFIC OFFERS REQUEST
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
        // GEOGRAPHIC SEARCH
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
        // OFFER FILTERS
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
      // FETCH AVAILABLE OFFERS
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
      // VERIFY PROVIDER RESPONSE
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
      // APPLY SEARCH AND CATEGORY FILTERS
      // ======================================================

      const filtered =

        offersService.filterAccessOffers(

          result.offers,

          queryOptions

        );


      // ======================================================
      // BUILD SANITIZED MEMBER CATALOG
      // ======================================================

      const catalog =

        offersService.buildPortalAccessCatalog(

          filtered

        );


      // ======================================================
      // FORMAT OFFERS FOR CARD LEO
      // ======================================================

      const safe =

        catalog.offers.map(

          offer => formatOffer(

            offer,

            direct

          )

        );


      // ======================================================
      // APPLY RESULT LIMIT
      // ======================================================

      const rows =

        queryOptions.resultLimit

          ? safe.slice(

              0,

              queryOptions.resultLimit

            )

          : safe;


      // ======================================================
      // PAGINATION METADATA
      // ======================================================

      const pagination =
        result.pagination || {};


      const cursor = text(

        pagination.nextCursor

      );


      // ======================================================
      // PREVENT PROVIDER URL OR TOKEN EXPOSURE
      // ======================================================

      const nextCursor =

        cursor &&

        cursor.length <= 4096 &&

        !/https?:|access_token|[?#&\s]/i.test(
          cursor
        )

          ? cursor

          : null;


      // ======================================================
      // MEMBER SYNCHRONIZATION DATE
      // ======================================================

      const synced = Date.parse(

        member.access_synced_at

      );


      // ======================================================
      // VERIFIED MEMBER NAME
      // ======================================================

      const firstName = text(

        member.first_name

      );


      const lastName = text(

        member.last_name

      );


      // ======================================================
      // SUCCESS RESPONSE
      // ======================================================

      return send(

        res,

        200,

        {

          authenticated:
            true,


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
          // AUTHENTICATED CARD LEO MEMBER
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


            // ================================================
            // DIRECT REDEMPTION AVAILABILITY
            // ================================================

            directRedemptionReady:
              direct,


            // ================================================
            // EXISTING AMT MEMBERSHIP STATUS
            // ================================================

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
          // CATALOG INFORMATION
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
            // PAGINATION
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
            // CATEGORIES AND MERCHANTS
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
          // DIRECT REDEMPTION INFORMATION
          // ==================================================
          //
          // The browser communicates only with Card Leo.
          //
          // Card Leo's authenticated redemption handler
          // communicates with Access Development.
          //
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
          // OFFER RESULTS
          // ==================================================

          offers:
            rows,


          benefits:
            rows,


          // ==================================================
          // INTERNAL CARD LEO LINKS
          // ==================================================

          links,


          // ==================================================
          // CATALOG TIMESTAMP
          // ==================================================

          fetchedAt:

            new Date().toISOString(),

        }

      );


    } catch (error) {


      // ======================================================
      // SAFE PROVIDER ERROR HANDLING
      // ======================================================
      //
      // Do not log authenticated URLs, API tokens,
      // raw provider responses or member information.
      //
      // ======================================================

      const providerStatus =

        Number(error?.status) ||

        502;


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
// VERCEL DEFAULT EXPORT
// ============================================================

export default createAccessOffersHandler();