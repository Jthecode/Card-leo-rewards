// api/access/offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT INDIVIDUAL OFFER API
// FILE 3
// ============================================================
//
// GET /api/access/offer?offer_key=OFFER_KEY
//
// Responsibilities:
//
// - Authenticate the Card Leo member.
// - Verify regular and Lifetime Founder eligibility.
// - Verify the permanent Access member identifier.
// - Verify Access enrollment readiness.
// - Load the requested offer from the member's catalog.
// - Return sanitized offer details.
// - Determine direct redemption readiness.
// - Preserve offer browsing independently of redemption.
//
// Opening an offer does not redeem it.
//
// Actual redemption is handled separately through:
//
// POST /api/access/redeem-offer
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
// CARD LEO INTERNAL ENDPOINTS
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

      success:
        status === 200,

      ok:
        status === 200,

      ...payload,

    })

  );

}


// ============================================================
// CONTROLLED API ERROR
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
// VALIDATE REQUESTED OFFER KEY
// ============================================================
//
// Only the offer identifier is accepted from the browser.
//
// Member identity and membership permissions are always
// resolved through the authenticated server session.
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


  // ==========================================================
  // REQUIRE ONE CONSISTENT OFFER IDENTIFIER
  // ==========================================================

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
  // AUTHENTICATE EXISTING MEMBER SESSION
  // ==========================================================

  try {

    context =
      await authenticate(req);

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
  // LOAD VERIFIED IDENTITY AND ENTITLEMENTS
  // ==========================================================

  const identity =
    context?.member;


  const entitlements =
    context?.entitlements;


  // ==========================================================
  // VERIFY ENTITLEMENT STRUCTURE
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

      "requiresMonthlyPayment",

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
  // VERIFY REGULAR AND FOUNDER ACCESS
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
  // LOAD CURRENT MEMBER RECORD FROM SUPABASE
  // ==========================================================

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


  const member =
    row.data;


  // ==========================================================
  // VERIFY MEMBER RECORD
  // ==========================================================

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
  //
  // Prevent an outdated authenticated membership snapshot
  // from granting access after membership changes.
  //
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

      key => membershipFieldChanged(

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
  // ACCESS DEVELOPMENT MEMBER STATUS
  // ==========================================================

  const status =

    upper(
      member.access_member_status
    ) ||

    "PENDING";


  // ==========================================================
  // BLOCK SUSPENDED OR INACTIVE MEMBERS
  // ==========================================================

  if (

    blocked.has(status) ||

    blocked.has(

      upper(
        member.account_status
      )

    )

  ) {

    throw new Failure(

      403,

      "ACCESS_MEMBER_SUSPENDED",

      "Membership is suspended or inactive."

    );

  }


  // ==========================================================
  // LOAD CARD LEO FEATURE SETTINGS
  // ==========================================================

  const settings = await db

    .from("system_settings")

    .select("value")

    .eq(

      "key",

      "portal.features"

    )

    .maybeSingle();


  // ==========================================================
  // VERIFY FEATURE SETTINGS
  // ==========================================================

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
    settings.data?.value || {};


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
  // RESOLVE EXISTING ACCESS MEMBER KEY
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
  // VERIFY PERMANENT ACCESS MEMBER IDENTIFIER
  // ==========================================================

  if (

    !key ||

    key.length > 64 ||

    /[\s\x00-\x1f\x7f]/.test(key) ||

    key === "." ||

    key === ".." ||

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
  // VERIFIED MEMBER INFORMATION
  // ==========================================================
  //
  // First and last names are retained internally for
  // redemption readiness validation.
  //
  // They are not returned to the browser by this endpoint.
  //
  // ==========================================================

  return {

    key,

    status,

    first_name:
      member.first_name,

    last_name:
      member.last_name,


    ready:

      status === "OPEN" &&

      member.access_perks_ready === true &&

      !text(
        member.access_sync_error
      ),

  };

}


// ============================================================
// UPDATED DIRECT REDEMPTION CONFIGURATION
// ============================================================
//
// Uses the shared redemption configuration from:
//
// lib/access-offers.js
//
// This replaces the previous manually configured
// redemption endpoint and field-name requirements.
//
// The following legacy settings are no longer required
// by this individual offer endpoint:
//
// ACCESS_REDEMPTION_ENDPOINT_PATH
// ACCESS_REDEMPTION_METHOD
// ACCESS_REDEMPTION_OFFER_ID_FIELD
// ACCESS_REDEMPTION_MEMBER_ID_FIELD
// ACCESS_REDEMPTION_SUPPORTED_TYPES
//
// Required enablement variable:
//
// ACCESS_REDEMPTION_ENABLED=true
//
// ============================================================

function redemptionReady(
  service,
  env,
  integration,
  member
) {

  // ==========================================================
  // VERIFY REDEMPTION ENABLEMENT
  // ==========================================================

  if (

    env.ACCESS_REDEMPTION_ENABLED !==
      "true" ||

    integration.configured !== true ||

    typeof service.getRedemptionStatus !==
      "function"

  ) {

    return false;

  }


  // ==========================================================
  // VERIFY REQUIRED ACCESS MEMBER NAMES
  // ==========================================================
  //
  // Access Development requires:
  //
  // member_key
  // first_name
  // last_name
  //
  // The member key has already been verified.
  //
  // ==========================================================

  const names = [

    member.first_name,

    member.last_name,

  ].map(text);


  if (

    names.some(

      name =>

        !name ||

        name.length > 256 ||

        /[\x00-\x1f\x7f]/.test(name)

    )

  ) {

    return false;

  }


  // ==========================================================
  // VERIFY SHARED REDEMPTION STATUS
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

      ].includes(
        status.environment
      ) &&

      (

        status.environment !==
          "production" ||

        env.VERCEL_ENV ===
          "production"

      )

    );

  } catch {

    // A redemption configuration issue must not
    // prevent members from viewing offer details.

    return false;

  }

}


// ============================================================
// LOOK UP VERIFIED ACCESS OFFER
// ============================================================
//
// Search the authenticated member's Access catalog.
//
// Only return an offer matching the requested
// official Access offer identifier.
//
// ============================================================

async function lookup(
  request,
  memberKey,
  offerKey
) {

  // ==========================================================
  // LOAD EXISTING CATALOG CONFIGURATION
  // ==========================================================

  const config =
    api.getAccessOffersConfigForDebug();


  const {

    pageParam,

    pageSizeParam,

    cursorParam,

  } = config.pagination;


  // ==========================================================
  // LOOKUP TIME LIMIT
  // ==========================================================

  const deadline =
    Date.now() + 20000;


  // ==========================================================
  // PREVENT REPEATED PAGINATION
  // ==========================================================

  const seen =
    new Set();


  let page = 1;

  let cursor = "";


  // ==========================================================
  // SEARCH AVAILABLE CATALOG PAGES
  // ==========================================================

  for (

    let index = 0;

    index < config.maxPages;

    index++

  ) {


    // ========================================================
    // UNIQUE PAGE MARKER
    // ========================================================

    const marker =

      cursor

        ? "cursor:" + cursor

        : "page:" + page;


    if (
      seen.has(marker)
    ) {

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


      [
        cursor
          ? cursorParam
          : pageParam
      ]:

        cursor || page,

    };


    // ========================================================
    // REQUEST OFFER DATA
    // ========================================================

    let result;


    try {

      result = await request(

        api.getAccessOffersEndpointPath(),

        {

          method:
            "GET",

          query,

          timeoutMs,

        }

      );

    } catch (error) {


      const status = Number(
        error?.status
      );


      // ======================================================
      // RATE LIMIT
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
      // GENERAL PROVIDER ERROR
      // ======================================================

      throw new Failure(

        502,

        "ACCESS_OFFER_PROVIDER_ERROR",

        "Access could not verify this offer."

      );

    }


    // ========================================================
    // VERIFY PROVIDER RESPONSE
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
    // EXTRACT AVAILABLE OFFERS
    // ========================================================

    const rows =
      api.extractOfferRows(
        result
      );


    // ========================================================
    // FIND EXACT REQUESTED OFFER
    // ========================================================

    for (const row of rows) {


      const offer =
        api.normalizeAccessOffer(
          row
        );


      if (

        offer?.accessOfferId !==
          offerKey

      ) {

        continue;

      }


      // ======================================================
      // REJECT INACTIVE OFFERS
      // ======================================================

      if (offer.active === false) {

        return null;

      }


      // ======================================================
      // RETURN VERIFIED OFFER
      // ======================================================

      return {

        offer,

        category:

          text(
            row.category_name
          ),

      };

    }


    // ========================================================
    // READ PAGINATION METADATA
    // ========================================================

    const pagination =
      api.extractPaginationMeta(
        result
      );


    // ========================================================
    // END OF AVAILABLE RESULTS
    // ========================================================

    if (

      !rows.length ||

      pagination.hasMore === false

    ) {

      return null;

    }


    // ========================================================
    // CURSOR PAGINATION
    // ========================================================

    if (
      pagination.nextCursor
    ) {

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
    // CONTINUE TO NEXT PAGE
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
  // LOOKUP SAFETY LIMIT REACHED
  // ==========================================================

  throw new Failure(

    503,

    "ACCESS_LOOKUP_INCOMPLETE",

    "Offer verification was incomplete. Please refresh."

  );

}


// ============================================================
// FORMAT INDIVIDUAL OFFER FOR MEMBER PORTAL
// ============================================================

function format(
  match,
  key,
  direct
) {

  // ==========================================================
  // SANITIZE OFFER BEFORE RETURNING TO BROWSER
  // ==========================================================

  const safe =
    api.sanitizeAccessOfferForPortal(
      match.offer
    );


  // ==========================================================
  // MERCHANT INFORMATION
  // ==========================================================

  const merchant =
    safe.merchant || {};


  const name = text(

    safe.businessName ||

    safe.merchantName ||

    merchant.name

  );


  // ==========================================================
  // MERCHANT LOGO AND OFFER IMAGE
  // ==========================================================

  const logo =

    merchant.logo ||

    safe.logo ||

    "";


  const image =

    safe.image ||

    logo;


  // ==========================================================
  // OFFER CATEGORY
  // ==========================================================

  const category =

    match.category ||

    safe.categoryName ||

    "";


  // ==========================================================
  // PARTICIPATING MERCHANT LOCATIONS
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
  // VERIFY OFFER DATES
  // ==========================================================

  const now =
    Date.now();


  // ==========================================================
  // DETERMINE WHETHER TO DISPLAY REDEMPTION ACTION
  // ==========================================================
  //
  // This controls the portal's redemption button.
  //
  // The actual redemption endpoint must independently
  // verify membership, the offer, available redemption
  // methods and remaining usage.
  //
  // ==========================================================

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
  // SAFE REDEMPTION INFORMATION
  // ==========================================================

  const redemption =
    safe.redemption || {};


  // ==========================================================
  // RETURN MEMBER-FACING OFFER
  // ==========================================================

  return {

    ...safe,


    // ========================================================
    // OFFICIAL OFFER IDENTIFICATION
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
    // OFFER TITLE AND DESCRIPTION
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
    // OFFER IMAGES
    // ========================================================

    image,


    imageUrl:
      image,


    image_url:
      image,


    logo,


    // ========================================================
    // BUSINESS INFORMATION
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
    // CATEGORY INFORMATION
    // ========================================================

    category,


    categoryName:
      category,


    // ========================================================
    // PARTICIPATING LOCATIONS
    // ========================================================

    locations,


    // ========================================================
    // OFFER VALIDITY DATES
    // ========================================================

    startDate:
      safe.startsAt,


    endDate:
      safe.expiresAt,


    // ========================================================
    // REDEMPTION INFORMATION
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
    // DIRECT CARD LEO REDEMPTION
    // ========================================================

    claimable,


    // The browser sends an authenticated POST
    // to Card Leo's redemption endpoint.
    //
    // Card Leo communicates with the provider
    // using the official Access GET endpoint.

    claimMethod:
      "POST",


    claimEndpoint:
      redeem,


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
    // INTERNAL OFFER DETAILS PAGE
    // ========================================================

    detailsUrl:

      "/portal/offer.html?offer_key=" +

      encodeURIComponent(key),

  };

}


// ============================================================
// CREATE INDIVIDUAL OFFER HANDLER
// ============================================================

export function createAccessOfferHandler({

  authenticate =
    getAuthenticatedMember,


  getClient = async () => (

    await import(
      "../../lib/supabase-admin.js"
    )

  ).supabaseAdmin,


  requestAccess =
    api.accessOffersRequest,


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


    try {


      // ======================================================
      // REQUIRE GET REQUEST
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
      // VERIFY REQUESTED OFFER IDENTIFIER
      // ======================================================

      const key = readKey(

        req.query || {}

      );


      // ======================================================
      // VERIFY AUTHENTICATED MEMBERSHIP
      // ======================================================

      const member = await verify(

        req,

        authenticate,

        getClient

      );


      // ======================================================
      // VERIFY ACCESS OFFERS API CONFIGURATION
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
      // LOOK UP THE REQUESTED OFFER
      // ======================================================

      const match = await lookup(

        requestAccess,

        member.key,

        key

      );


      // ======================================================
      // OFFER MUST EXIST IN MEMBER'S CATALOG
      // ======================================================

      if (!match) {

        throw new Failure(

          404,

          "ACCESS_OFFER_NOT_FOUND",

          "This offer is unavailable in your catalog."

        );

      }


      // ======================================================
      // UPDATED DIRECT REDEMPTION READINESS
      // ======================================================
      //
      // Uses the same shared redemption configuration
      // as api/access/offers.js.
      //
      // ======================================================

      const direct =

        member.ready &&

        redemptionReady(

          api,

          env,

          integration,

          member

        );


      // ======================================================
      // FORMAT VERIFIED OFFER
      // ======================================================

      const offer = format(

        match,

        key,

        direct

      );


      // ======================================================
      // SUCCESSFUL OFFER RESPONSE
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


            // ================================================
            // VERIFIED OFFER REDEMPTION READINESS
            // ================================================

            directRedemptionReady:
              offer.claimable,

          },


          // ==================================================
          // VERIFIED INDIVIDUAL OFFER
          // ==================================================

          offer,


          // Existing portal compatibility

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


          // ==================================================
          // RESPONSE TIMESTAMP
          // ==================================================

          fetchedAt:

            new Date().toISOString(),

        }

      );


    } catch (error) {


      // ======================================================
      // SAFE ERROR HANDLING
      // ======================================================
      //
      // Never return private provider responses,
      // permanent API credentials, raw database errors
      // or member authentication information.
      //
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
// VERCEL DEFAULT EXPORT
// ============================================================

export default createAccessOfferHandler();