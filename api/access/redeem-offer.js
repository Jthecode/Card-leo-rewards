// api/access/redeem-offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT DIRECT OFFER REDEMPTION
// FILE 4
// ============================================================
//
// POST /api/access/redeem-offer
//
// Supported Access redemption methods:
//
// link
// instore
// instore_print
// call
//
// Required companion files:
//
// lib/access-catalog.js
// lib/access-offers.js
// lib/member-entitlements.js
// lib/supabase-admin.js
// api/access/offer.js
//
// The browser sends an authenticated POST to Card Leo.
//
// Card Leo communicates with the official Access Development
// redemption API using the GET integration in File 1.
//
// Never expose permanent API credentials to the browser.
//
// ============================================================


// ============================================================
// IMPORTS
// ============================================================

import * as access from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
  membershipFieldChanged,
} from "../../lib/member-entitlements.js";

import {
  createAccessOfferHandler,
} from "./offer.js";


// ============================================================
// CONFIGURATION
// ============================================================

const MAX_BODY_BYTES =
  16 * 1024;

const BENEFITS_PAGE =
  "/portal/benefits.html";

const OFFERS_ENDPOINT =
  "/api/access/offers";

const REDEMPTION_ENDPOINT =
  "/api/access/redeem-offer";


// ============================================================
// ACTIVE REDEMPTION REQUESTS
// ============================================================
//
// Prevent simultaneous requests for the same member and offer
// within this running server instance.
//
// Cross-instance protection requires persistent database
// coordination.
//
// ============================================================

const activeRedemptions =
  new Set();


// ============================================================
// OFFICIAL REDEMPTION METHODS
// ============================================================

const SUPPORTED_METHODS = new Set([

  "link",

  "instore",

  "instore_print",

  "call",

]);


// ============================================================
// BLOCKED MEMBERSHIP STATUSES
// ============================================================

const BLOCKED_STATUSES = new Set([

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
// GENERAL HELPERS
// ============================================================

function text(value) {

  return String(
    value ?? ""
  ).trim();

}


function upper(value) {

  return text(value)
    .toUpperCase();

}


function lower(value) {

  return text(value)
    .toLowerCase();

}


function isObject(value) {

  return (

    value !== null &&

    typeof value === "object" &&

    !Array.isArray(value)

  );

}


function firstScalar(...values) {

  for (const value of values) {

    if (

      typeof value !== "string" &&

      !Number.isSafeInteger(value)

    ) {

      continue;

    }

    const result =
      text(value);

    if (result) {

      return result;

    }

  }

  return "";

}


// ============================================================
// IDENTIFIER VALIDATION
// ============================================================

function validIdentifier(value) {

  return (

    typeof value === "string" &&

    /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/
      .test(value)

  );

}


// ============================================================
// SAFE REDEMPTION URL
// ============================================================

function safeUrl(value) {

  if (

    typeof value !== "string" ||

    !value.trim() ||

    value.length > 4096

  ) {

    return null;

  }

  try {

    const url =
      new URL(value.trim());


    if (
      url.protocol !== "https:"
    ) {

      return null;

    }


    if (

      url.username ||

      url.password

    ) {

      return null;

    }


    const hostname =
      url.hostname.toLowerCase();


    if (

      hostname === "localhost" ||

      hostname === "127.0.0.1" ||

      hostname === "[::1]" ||

      hostname === "0.0.0.0"

    ) {

      return null;

    }


    // Prevent hosted Deals SSO links from being
    // treated as direct redemption material.

    if (

      hostname === "accessperks.com" ||

      hostname.endsWith(".accessperks.com")

    ) {

      return null;

    }


    // Never expose API credentials or member identity
    // through a redemption link.

    const prohibitedParameters = new Set([

      "access_token",

      "api_key",

      "authorization",

      "member_key",

      "first_name",

      "last_name",

      "cvt",

    ]);


    if (

      [...url.searchParams.keys()].some(

        key => prohibitedParameters.has(
          lower(key)
        )

      )

    ) {

      return null;

    }


    return url.toString();

  } catch {

    return null;

  }

}


// ============================================================
// CONTROLLED REDEMPTION ERROR
// ============================================================

class RedemptionError extends Error {

  constructor(

    status,

    code,

    message,

    extra = {}

  ) {

    super(message);

    this.name =
      "RedemptionError";

    this.status =
      status;

    this.code =
      code;

    this.extra =
      extra;

  }

}


function stop(
  status,
  code,
  message,
  extra = {}
) {

  throw new RedemptionError(

    status,

    code,

    message,

    extra

  );

}


// ============================================================
// SECURE JSON RESPONSE
// ============================================================

function sendJson(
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

    "CDN-Cache-Control",

    "no-store"

  );


  res.setHeader(

    "Pragma",

    "no-cache"

  );


  res.setHeader(

    "Vary",

    "Cookie, Authorization, Origin"

  );


  res.setHeader(

    "X-Content-Type-Options",

    "nosniff"

  );


  res.setHeader(

    "Referrer-Policy",

    "no-referrer"

  );


  return res.end(

    JSON.stringify(payload)

  );

}


// ============================================================
// ERROR RESPONSE
// ============================================================

function fail(
  res,
  status,
  code,
  message,
  extra = {}
) {

  return sendJson(

    res,

    status,

    {

      success:
        false,

      ok:
        false,

      code,

      error:
        code,

      message,

      redemption:
        null,

      benefitsPage:
        BENEFITS_PAGE,

      links: {

        benefits:
          BENEFITS_PAGE,

        offers:
          OFFERS_ENDPOINT,

      },

      ...extra,

    }

  );

}


// ============================================================
// VERIFY REQUEST ORIGIN
// ============================================================

function allowedBrowserOrigin(
  req,
  env
) {

  const origin =
    text(req.headers?.origin);


  const fetchSite =
    lower(
      req.headers?.["sec-fetch-site"]
    );


  if (
    fetchSite === "cross-site"
  ) {

    return false;

  }


  const allowed = new Set([

    "https://cardleorewards.com",

    "https://www.cardleorewards.com",

  ]);


  const configuredOrigins = [

    env.SITE_URL,

    env.APP_URL,

    env.PUBLIC_SITE_URL,

    env.CARDLEO_SITE_URL,

  ];


  for (const value of configuredOrigins) {

    if (!value) {

      continue;

    }

    try {

      const url =
        new URL(value);

      if (

        url.protocol === "https:" &&

        !url.username &&

        !url.password

      ) {

        allowed.add(
          url.origin
        );

      }

    } catch {

      // Ignore invalid optional origins.

    }

  }


  // Local development only.

  if (

    env.VERCEL_ENV !== "production" &&

    env.NODE_ENV !== "production"

  ) {

    allowed.add(
      "http://localhost:3000"
    );

    allowed.add(
      "http://127.0.0.1:3000"
    );

  }


  if (!origin) {

    return (

      !req.headers?.cookie &&

      /^Bearer\s+\S+$/i.test(

        text(
          req.headers?.authorization
        )

      )

    );

  }


  try {

    const parsed =
      new URL(origin);

    return (

      origin === parsed.origin &&

      allowed.has(parsed.origin)

    );

  } catch {

    return false;

  }

}


// ============================================================
// READ AND VALIDATE REQUEST BODY
// ============================================================

function readBody(req) {

  const contentType = lower(

    req.headers?.["content-type"]

  )

    .split(";")[0]

    .trim();


  if (
    contentType !== "application/json"
  ) {

    stop(

      415,

      "JSON_REQUIRED",

      "Send the redemption request as JSON."

    );

  }


  const contentLength = Number(

    req.headers?.["content-length"] || 0

  );


  if (
    contentLength > MAX_BODY_BYTES
  ) {

    stop(

      413,

      "REQUEST_TOO_LARGE",

      "The redemption request is too large."

    );

  }


  let body = req.body;


  if (Buffer.isBuffer(body)) {

    if (
      body.length > MAX_BODY_BYTES
    ) {

      stop(

        413,

        "REQUEST_TOO_LARGE",

        "The redemption request is too large."

      );

    }

    body =
      body.toString("utf8");

  }


  if (
    typeof body === "string"
  ) {

    if (

      Buffer.byteLength(
        body,
        "utf8"
      ) > MAX_BODY_BYTES

    ) {

      stop(

        413,

        "REQUEST_TOO_LARGE",

        "The redemption request is too large."

      );

    }


    try {

      body = JSON.parse(body);

    } catch {

      stop(

        400,

        "INVALID_JSON",

        "The request contains invalid JSON."

      );

    }

  }


  if (!isObject(body)) {

    stop(

      400,

      "INVALID_REQUEST",

      "Select an offer to redeem."

    );

  }


  if (

    Buffer.byteLength(

      JSON.stringify(body),

      "utf8"

    ) > MAX_BODY_BYTES

  ) {

    stop(

      413,

      "REQUEST_TOO_LARGE",

      "The redemption request is too large."

    );

  }


  return body;

}


// ============================================================
// RESOLVE REQUEST IDENTIFIER
// ============================================================

function resolveRequestIdentifier(
  values,
  required,
  label
) {

  const supplied = values.filter(

    value =>

      value !== undefined &&

      value !== null

  );


  if (!supplied.length) {

    if (!required) {

      return null;

    }

    stop(

      400,

      "ACCESS_IDENTIFIER_REQUIRED",

      `A valid ${label} is required.`

    );

  }


  if (

    supplied.some(

      value =>

        typeof value !== "string" &&

        !Number.isSafeInteger(value)

    )

  ) {

    stop(

      400,

      "ACCESS_IDENTIFIER_INVALID",

      `The ${label} is invalid.`

    );

  }


  const unique = [

    ...new Set(

      supplied.map(text)

    ),

  ];


  if (

    unique.length !== 1 ||

    !validIdentifier(unique[0])

  ) {

    stop(

      400,

      "ACCESS_IDENTIFIER_INVALID",

      `The ${label} is invalid or inconsistent.`

    );

  }


  return unique[0];

}


// ============================================================
// RESOLVE OFFER IDENTIFIER
// ============================================================

function getOfferId(body) {

  const offerId =
    resolveRequestIdentifier(

      [

        body.offer_key,

        body.offerKey,

        body.offer_id,

        body.offerId,

        body.access_offer_id,

        body.accessOfferId,

        body.id,

      ],

      true,

      "offer identifier"

    );


  if (

    /^access-offer-\d+$/i.test(offerId)

  ) {

    stop(

      400,

      "ACCESS_OFFER_ID_INVALID",

      "Select an offer with a verified Access identifier."

    );

  }


  return offerId;

}


// ============================================================
// RESOLVE PARTICIPATING LOCATION
// ============================================================

function getLocationId(body) {

  return resolveRequestIdentifier(

    [

      body.location_key,

      body.locationKey,

      body.location_id,

      body.locationId,

    ],

    false,

    "location identifier"

  );

}


// ============================================================
// ALLOWED BROWSER REQUEST FIELDS
// ============================================================
//
// The browser cannot submit a different member identity,
// provider token, member name or provider endpoint.
//
// ============================================================

function validateRequestFields(body) {

  const allowed = new Set([

    "offer_key",

    "offerKey",

    "offer_id",

    "offerId",

    "access_offer_id",

    "accessOfferId",

    "id",

    "location_key",

    "locationKey",

    "location_id",

    "locationId",

    "redemption_type",

    "redemptionType",

    "method",

  ]);


  for (const field of Object.keys(body)) {

    if (!allowed.has(field)) {

      stop(

        400,

        "UNSUPPORTED_REDEMPTION_FIELD",

        "The request contains an unsupported field."

      );

    }

  }

}


// ============================================================
// NORMALIZE OFFICIAL REDEMPTION METHOD
// ============================================================

function normalizeMethod(value) {

  const method = lower(value)

    .replace(/[\s-]+/g, "_");


  const aliases = {

    link:
      "link",

    online:
      "link",

    online_link:
      "link",

    online_url:
      "link",

    onlinelink:
      "link",

    onlineurl:
      "link",

    instore:
      "instore",

    in_store:
      "instore",

    instore_show:
      "instore",

    instore_print:
      "instore_print",

    in_store_print:
      "instore_print",

    print:
      "instore_print",

    call:
      "call",

    phone:
      "call",

    phone_call:
      "call",

  };


  return Object.hasOwn(
    aliases,
    method
  )

    ? aliases[method]

    : null;

}


// ============================================================
// GET REQUESTED REDEMPTION TYPE
// ============================================================

function getRequestedType(body) {

  const supplied = [

    body.redemption_type,

    body.redemptionType,

    body.method,

  ].filter(

    value =>

      value !== undefined &&

      value !== null

  );


  if (!supplied.length) {

    return null;

  }


  if (

    supplied.some(

      value =>
        typeof value !== "string"

    )

  ) {

    stop(

      400,

      "INVALID_REDEMPTION_TYPE",

      "Select a valid redemption method."

    );

  }


  const methods = [

    ...new Set(

      supplied.map(normalizeMethod)

    ),

  ];


  if (

    methods.length !== 1 ||

    !SUPPORTED_METHODS.has(methods[0])

  ) {

    stop(

      400,

      "INVALID_REDEMPTION_TYPE",

      "Select a supported redemption method."

    );

  }


  return methods[0];

}


// ============================================================
// AUTHENTICATE CARD LEO MEMBER
// ============================================================

async function authenticateMember({

  req,

  authenticate,

  getClient,

}) {

  let context;


  try {

    context =
      await authenticate(req);

  } catch (error) {


    if (
      Number(error?.status) === 401
    ) {

      stop(

        401,

        "AUTHENTICATION_REQUIRED",

        "Please sign in to redeem this offer."

      );

    }


    if (
      Number(error?.status) === 403
    ) {

      stop(

        403,

        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

        "Your membership is not eligible for redemption."

      );

    }


    stop(

      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Unable to verify your membership."

    );

  }


  // ==========================================================
  // VERIFIED MEMBER AND ENTITLEMENTS
  // ==========================================================

  const identity =
    context?.member;


  const entitlements =
    context?.entitlements;


  if (

    !identity?.id ||

    !entitlements

  ) {

    stop(

      401,

      "AUTHENTICATION_REQUIRED",

      "Please sign in to redeem this offer."

    );

  }


  const type = lower(

    entitlements.membershipType

  );


  // ==========================================================
  // VERIFY REGULAR AND FOUNDER MEMBERSHIPS
  // ==========================================================

  if (

    ![

      "regular",

      "founder",

    ].includes(type) ||

    entitlements.membershipActive !== true ||

    entitlements.canAccessPortal !== true ||

    entitlements.canUseBenefits !== true

  ) {

    stop(

      403,

      "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

      "An active membership is required."

    );

  }


  if (

    type === "founder" &&

    entitlements.isLifetimeFounder !== true

  ) {

    stop(

      403,

      "FOUNDER_MEMBERSHIP_NOT_ACTIVE",

      "An active Founder membership is required."

    );

  }


  // ==========================================================
  // LOAD CURRENT MEMBER FROM SUPABASE
  // ==========================================================

  const client =
    await getClient();


  const {

    data: member,

    error,

  } = await client

    .from("signups")

    .select("*")

    .eq(

      "id",

      identity.id

    )

    .maybeSingle();


  if (

    error ||

    !member ||

    member.id !== identity.id

  ) {

    stop(

      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Unable to load your membership."

    );

  }


  // ==========================================================
  // VERIFY MEMBERSHIP SNAPSHOT
  // ==========================================================

  const protectedFields = [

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


  for (const field of protectedFields) {

    if (

      membershipFieldChanged(

        identity,

        member,

        field

      )

    ) {

      stop(

        409,

        "MEMBER_SNAPSHOT_CHANGED",

        "Your membership changed. Refresh your benefits."

      );

    }

  }


  // ==========================================================
  // VERIFY ACCESS MEMBERSHIP STATUS
  // ==========================================================

  const status = upper(

    member.access_member_status

  );


  if (

    BLOCKED_STATUSES.has(status) ||

    BLOCKED_STATUSES.has(

      upper(member.account_status)

    ) ||

    BLOCKED_STATUSES.has(

      upper(member.membership_status)

    )

  ) {

    stop(

      403,

      "ACCESS_MEMBER_SUSPENDED",

      "Your benefits membership is inactive."

    );

  }


  if (status !== "OPEN") {

    stop(

      403,

      "ACCESS_MEMBER_NOT_OPEN",

      "Your Access membership requires confirmation."

    );

  }


  if (
    member.access_perks_ready !== true
  ) {

    stop(

      403,

      "ACCESS_PERKS_NOT_READY",

      "Your benefits are still being activated."

    );

  }


  if (
    text(member.access_sync_error)
  ) {

    stop(

      409,

      "ACCESS_MEMBER_SYNC_REQUIRED",

      "Your benefits membership requires synchronization."

    );

  }


  // ==========================================================
  // VERIFY PERMANENT ACCESS IDENTIFIER
  // ==========================================================

  const customerIdentifier =
    firstScalar(

      member.access_member_identifier,

      member.member_customer_identifier,

      member.accessMemberIdentifier,

      member.memberCustomerIdentifier

    );


  const memberKey =
    access.resolveAccessOffersMemberKey(
      member
    );


  if (

    !customerIdentifier ||

    !memberKey

  ) {

    stop(

      403,

      "ACCESS_MEMBER_IDENTIFIER_MISSING",

      "Your Access membership identity is unavailable."

    );

  }


  if (

    memberKey !== customerIdentifier ||

    memberKey.length > 64 ||

    /[\s\x00-\x1f\x7f]/.test(memberKey)

  ) {

    stop(

      409,

      "ACCESS_MEMBER_IDENTIFIER_MISMATCH",

      "Your Access membership identity requires verification."

    );

  }


  // ==========================================================
  // REQUIRED ACCESS DEVELOPMENT MEMBER NAMES
  // ==========================================================

  const firstName =
    text(member.first_name);


  const lastName =
    text(member.last_name);


  if (

    !firstName ||

    !lastName ||

    firstName.length > 256 ||

    lastName.length > 256 ||

    /[\x00-\x1f\x7f]/.test(firstName) ||

    /[\x00-\x1f\x7f]/.test(lastName)

  ) {

    stop(

      409,

      "ACCESS_MEMBER_NAME_REQUIRED",

      "Please update your first and last name before redeeming an offer."

    );

  }


  return {

    member,

    memberKey,

    firstName,

    lastName,

    entitlements,

    context,

  };

}


// ============================================================
// VERIFY OFFER THROUGH FILE 3
// ============================================================
//
// Reuses the existing individual offer handler.
//
// Only offers belonging to the authenticated member's
// verified catalog are eligible for redemption.
//
// ============================================================

async function findMemberOffer({

  req,

  context,

  offerId,

  getClient,

  requestAccess,

  env,

}) {

  const handler =
    createAccessOfferHandler({

      authenticate:
        async () => context,

      getClient,

      requestAccess,

      env,

    });


  const internalRequest = {

    method:
      "GET",

    headers: {

      ...req.headers,

    },

    query: {

      offer_key:
        offerId,

    },

  };


  let responseBody = null;


  const internalResponse = {

    statusCode:
      200,

    setHeader() {},

    end(value) {

      try {

        responseBody =
          JSON.parse(
            String(value)
          );

      } catch {

        responseBody = null;

      }

    },

  };


  await handler(

    internalRequest,

    internalResponse

  );


  if (

    internalResponse.statusCode !== 200 ||

    responseBody?.success !== true ||

    !responseBody?.offer

  ) {

    const status = [

      400,

      401,

      403,

      404,

      409,

      429,

      502,

      503,

      504,

    ].includes(
      internalResponse.statusCode
    )

      ? internalResponse.statusCode

      : 503;


    stop(

      status,

      responseBody?.code ||
        "ACCESS_OFFER_VERIFICATION_FAILED",

      responseBody?.message ||
        "Unable to verify this offer."

    );

  }


  const offer =
    responseBody.offer;


  // ==========================================================
  // VERIFY EXACT OFFER IDENTITY
  // ==========================================================

  if (

    text(offer.accessOfferId) !== offerId ||

    text(offer.offer_key) !== offerId

  ) {

    stop(

      409,

      "ACCESS_OFFER_ID_MISMATCH",

      "The selected offer could not be verified."

    );

  }


  // ==========================================================
  // VERIFY DIRECT REDEMPTION READINESS
  // ==========================================================

  if (

    responseBody.access?.ready !== true ||

    responseBody.access?.directRedemptionReady !== true ||

    offer.claimable !== true

  ) {

    stop(

      403,

      "ACCESS_OFFER_NOT_CLAIMABLE",

      "This offer is unavailable for direct redemption."

    );

  }


  return offer;

}


// ============================================================
// VERIFY OFFER DATES AND ACTIVE STATUS
// ============================================================

function validateOffer(offer) {

  const now =
    Date.now();


  if (
    offer.active === false
  ) {

    stop(

      410,

      "ACCESS_OFFER_INACTIVE",

      "This offer is no longer active."

    );

  }


  const startsAt =

    offer.startsAt ||

    offer.startDate;


  const expiresAt =

    offer.expiresAt ||

    offer.endDate;


  if (startsAt) {

    const start =
      Date.parse(startsAt);

    if (

      !Number.isFinite(start) ||

      start > now

    ) {

      stop(

        409,

        "ACCESS_OFFER_NOT_STARTED",

        "This offer is not currently available."

      );

    }

  }


  if (expiresAt) {

    const expiry =
      Date.parse(expiresAt);

    if (

      !Number.isFinite(expiry) ||

      expiry <= now

    ) {

      stop(

        410,

        "ACCESS_OFFER_EXPIRED",

        "This offer has expired."

      );

    }

  }

}


// ============================================================
// VERIFY PARTICIPATING LOCATION
// ============================================================

function validateLocation(
  offer,
  locationId
) {

  if (!locationId) {

    return;

  }


  const locations =
    Array.isArray(offer.locations)

      ? offer.locations

      : [];


  const valid = locations.some(

    location => {

      const identifiers = [

        location.id,

        location.locationId,

        location.location_id,

        location.locationKey,

        location.location_key,

        location.accessLocationId,

      ];


      return identifiers.some(

        id =>

          id != null &&

          text(id) === locationId

      );

    }

  );


  if (!valid) {

    stop(

      400,

      "ACCESS_LOCATION_INVALID",

      "Select a participating location for this offer."

    );

  }

}


// ============================================================
// VERIFY SHARED ACCESS REDEMPTION CONFIGURATION
// ============================================================

function verifyRedemptionConfiguration(
  service,
  env
) {

  if (

    env.ACCESS_REDEMPTION_ENABLED !==
      "true"

  ) {

    stop(

      503,

      "ACCESS_REDEMPTION_DISABLED",

      "Direct redemption is currently unavailable."

    );

  }


  if (

    typeof service.getRedemptionStatus !==
      "function" ||

    typeof service.listRedemptionMethods !==
      "function" ||

    typeof service.checkOfferUses !==
      "function" ||

    typeof service.redeemAccessOffer !==
      "function"

  ) {

    stop(

      503,

      "ACCESS_REDEMPTION_CONFIGURATION_REQUIRED",

      "Direct redemption requires configuration review."

    );

  }


  const status =
    service.getRedemptionStatus();


  if (

    status?.ready !== true ||

    ![

      "stage",

      "production",

    ].includes(status.environment)

  ) {

    stop(

      503,

      "ACCESS_REDEMPTION_NOT_READY",

      "Direct redemption is temporarily unavailable."

    );

  }


  if (

    status.environment === "production" &&

    env.VERCEL_ENV !== "production"

  ) {

    stop(

      503,

      "ACCESS_REDEMPTION_ENVIRONMENT_INVALID",

      "The redemption environment is unavailable."

    );

  }


  return status;

}


// ============================================================
// GET AVAILABLE REDEMPTION METHODS
// ============================================================
//
// Official provider request through File 1:
//
// GET /v1/redeem/:offer_key
//
// This request retrieves available redemption methods.
//
// ============================================================

async function choose(
  service,
  input,
  requested
) {

  const methods =
    await service.listRedemptionMethods(
      input
    );


  if (

    !Array.isArray(methods) ||

    !methods.length

  ) {

    stop(

      409,

      "NO_METHOD",

      "No supported redemption method is available."

    );

  }


  // ==========================================================
  // VERIFY REQUESTED REDEMPTION METHOD
  // ==========================================================

  if (

    requested &&

    !methods.includes(requested)

  ) {

    stop(

      409,

      "METHOD_UNAVAILABLE",

      "Choose an available redemption method.",

      {

        methods,

        availableMethods:
          methods,

        requiresMethodSelection:
          true,

        retryAllowed:
          true,

      }

    );

  }


  // ==========================================================
  // MEMBER MUST SELECT A METHOD WHEN MULTIPLE ARE AVAILABLE
  // ==========================================================

  if (

    !requested &&

    methods.length > 1

  ) {

    stop(

      409,

      "METHOD_REQUIRED",

      "Choose how to redeem this offer.",

      {

        methods,

        availableMethods:
          methods,

        requiresMethodSelection:
          true,

        retryAllowed:
          true,

      }

    );

  }


  // ==========================================================
  // VERIFY REMAINING REDEMPTION USES
  // ==========================================================
  //
  // Official provider endpoint through File 1:
  //
  // GET /v1/offers/:offer_key/uses_remaining
  //
  // ==========================================================

  const usage =
    await service.checkOfferUses(
      input
    );


  if (
    usage?.available === false
  ) {

    stop(

      409,

      "USES_EXHAUSTED",

      "No uses remain for this offer.",

      {

        remainingUses:
          0,

        retryAllowed:
          false,

      }

    );

  }


  // Do not assume unlimited use when the provider
  // response cannot be interpreted.

  if (
    usage?.available !== true
  ) {

    stop(

      503,

      "USAGE_UNKNOWN",

      "Unable to confirm remaining uses for this offer."

    );

  }


  const selectedMethod =

    requested ||

    methods[0];


  if (
    !SUPPORTED_METHODS.has(selectedMethod)
  ) {

    stop(

      409,

      "ACCESS_REDEMPTION_TYPE_UNAVAILABLE",

      "This redemption method is unavailable."

    );

  }


  return selectedMethod;

}


// ============================================================
// BUILD MEMBER-FACING REDEMPTION MATERIAL
// ============================================================
//
// Access may provide:
//
// - An online merchant link.
// - A promotional code.
// - A digital coupon link.
// - A printable coupon link.
// - Telephone instructions.
// - Required display text.
// - Terms of use.
//
// ============================================================

function material(
  data,
  method,
  offer,
  key
) {

  if (

    !isObject(data) ||

    data.method !== method

  ) {

    throw new Error(
      "Redemption method mismatch."
    );

  }


  const link =

    data.link

      ? safeUrl(data.link)

      : null;


  const phone =

    text(data.phoneNumber) ||

    null;


  const code =

    text(data.promoCode) ||

    null;


  const display =
    text(data.display);


  const terms =
    text(data.terms);


  // ==========================================================
  // VERIFY REQUIRED MATERIAL
  // ==========================================================

  if (

    method === "call"

      ? !phone

      : !link

  ) {

    throw new Error(
      "Required redemption details are missing."
    );

  }


  // ==========================================================
  // BUILD SUPPORTED DISPLAY TYPES
  // ==========================================================

  const types = [
    method,
  ];


  if (code) {

    types.push(
      "code"
    );

  }


  if (

    link &&

    method === "link"

  ) {

    types.push(
      "online_url"
    );

  }


  // ==========================================================
  // MEMBER INSTRUCTIONS
  // ==========================================================

  const instructions = [

    display,

    phone
      ? "Call " + phone
      : "",

    terms,

  ]

    .filter(Boolean)

    .join("\n\n");


  // ==========================================================
  // OFFER EXPIRATION
  // ==========================================================

  const expiresAt =

    offer.expiresAt ||

    offer.endDate ||

    null;


  // ==========================================================
  // NORMALIZED REDEMPTION RESPONSE
  // ==========================================================

  return {

    ready:
      true,

    status:
      "issued",


    // Do not fabricate a provider redemption identifier.

    id:
      null,

    redemptionId:
      null,


    offerId:
      key,

    offerKey:
      key,

    offer_key:
      key,


    method,

    type:
      method,

    types,


    // ========================================================
    // PROMOTIONAL CODE
    // ========================================================

    code,

    promoCode:
      code,

    couponCode:
      code,


    // ========================================================
    // TELEPHONE REDEMPTION
    // ========================================================

    phoneNumber:
      phone,


    // ========================================================
    // PROVIDER COUPON MATERIAL
    // ========================================================
    //
    // Access returns hosted coupon links for in-store
    // and printable offers.
    //
    // Barcode and QR values must not be fabricated.
    //
    // ========================================================

    barcode:
      null,

    barcodeValue:
      null,

    barcodeFormat:
      null,

    qrCode:
      null,

    qrCodeData:
      null,


    // ========================================================
    // REDEMPTION LINKS
    // ========================================================

    link,

    redemptionUrl:
      link,


    onlineUrl:

      method === "link"

        ? link

        : null,


    couponUrl:

      method === "instore"

        ? link

        : null,


    printUrl:

      method === "instore_print"

        ? link

        : null,


    // ========================================================
    // REQUIRED INSTRUCTIONS AND TERMS
    // ========================================================

    display,

    terms,

    termsOfUse:
      terms,

    instructions,


    instructionsByType:

      Object.fromEntries(

        types.map(

          type => [

            type,

            instructions,

          ]

        )

      ),


    // ========================================================
    // REDEMPTION TIMESTAMPS
    // ========================================================

    expiresAt,

    issuedAt:
      new Date().toISOString(),

  };

}


// ============================================================
// SAVE REDEMPTION HISTORY
// ============================================================
//
// Preserves the existing access_redemptions table structure.
//
// History is saved after the provider returns usable material.
//
// A history write failure cannot safely reverse a redemption
// that may already have been issued by Access.
//
// ============================================================

async function saveRedemptionHistory({

  getClient,

  member,

  memberKey,

  offerId,

  redemption,

  providerStatus,

}) {

  try {

    const client =
      await getClient();


    const now =
      new Date().toISOString();


    const record = {

      member_id:
        member.id,


      access_member_identifier:
        memberKey,


      access_offer_id:
        offerId,


      access_redemption_id:
        redemption.redemptionId,


      status:
        redemption.status,


      redemption_code:
        redemption.code,


      barcode_value:
        redemption.barcode,


      barcode_format:
        redemption.barcodeFormat,


      qr_code_data:
        redemption.qrCode,


      redemption_url:
        redemption.redemptionUrl,


      instructions:
        redemption.instructions,


      expires_at:
        redemption.expiresAt,


      provider:
        "access",


      // Store safe metadata only.
      // Never store permanent API credentials or raw
      // authenticated provider request URLs.

      provider_response: {

        status:
          providerStatus || null,

        offer_id:
          offerId,

        redemption_id:
          redemption.redemptionId,

        redemption_method:
          redemption.method,

        material_issued:
          redemption.ready,

      },


      redeemed_at:
        now,


      created_at:
        now,


      updated_at:
        now,

    };


    // ========================================================
    // INSERT REDEMPTION RECORD
    // ========================================================

    const {

      data,

      error,

    } = await client

      .from("access_redemptions")

      .insert(record)

      .select("id")

      .single();


    // ========================================================
    // HISTORY SAVE FAILURE
    // ========================================================

    if (

      error ||

      !data?.id

    ) {

      console.error(

        "CARDLEO_ACCESS_HISTORY_SAVE_FAILED",

        {

          code:

            text(error?.code) ||

            "HISTORY_SAVE_FAILED",

        }

      );


      return {

        saved:
          false,

        recordId:
          null,

      };

    }


    // ========================================================
    // HISTORY SAVE SUCCESS
    // ========================================================

    return {

      saved:
        true,

      recordId:
        data.id,

    };

  } catch {

    console.error(
      "CARDLEO_ACCESS_HISTORY_UNAVAILABLE"
    );


    return {

      saved:
        false,

      recordId:
        null,

    };

  }

}


// ============================================================
// HANDLE PROVIDER ERRORS BEFORE SUBMISSION
// ============================================================

function providerFailure(
  res,
  error,
  offerId
) {

  const code =
    text(error?.code);


  const status =
    Number(error?.status);


  if (

    status === 429 ||

    code === "ACCESS_REDEMPTION_HTTP_429"

  ) {

    return fail(

      res,

      429,

      "ACCESS_REDEMPTION_RATE_LIMITED",

      "Access is busy. Please try again shortly.",

      {

        offerId,

        retryAllowed:
          true,

      }

    );

  }


  if (

    code === "ACCESS_REDEMPTION_HTTP_401" ||

    code === "ACCESS_REDEMPTION_HTTP_403"

  ) {

    return fail(

      res,

      502,

      "ACCESS_REDEMPTION_PROVIDER_DENIED",

      "Access could not authorize this redemption. Please contact Card Leo support.",

      {

        offerId,

        retryAllowed:
          false,

      }

    );

  }


  if (
    code === "ACCESS_REDEMPTION_HTTP_404"
  ) {

    return fail(

      res,

      404,

      "ACCESS_REDEMPTION_NOT_FOUND",

      "This redemption is unavailable.",

      {

        offerId,

        retryAllowed:
          false,

      }

    );

  }


  if (

    code === "ACCESS_REDEMPTION_NOT_READY" ||

    code === "ACCESS_REDEMPTION_DISABLED"

  ) {

    return fail(

      res,

      503,

      "ACCESS_REDEMPTION_NOT_READY",

      "Direct redemption is temporarily unavailable.",

      {

        offerId,

        retryAllowed:
          false,

      }

    );

  }


  return fail(

    res,

    502,

    "ACCESS_REDEMPTION_PROVIDER_ERROR",

    "Unable to verify this redemption right now.",

    {

      offerId,

      retryAllowed:
        false,

    }

  );

}


// ============================================================
// CREATE CARD LEO REDEMPTION HANDLER
// ============================================================

export function createRedeemOfferHandler({

  authenticate =
    getAuthenticatedMember,


  getClient = async () => (

    await import(
      "../../lib/supabase-admin.js"
    )

  ).supabaseAdmin,


  requestAccess =
    access.accessOffersRequest,


  service =
    access,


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


    let lockKey = null;

    let submitted = false;

    let offerId = null;

    let providerLookup = false;


    try {


      // ======================================================
      // REQUIRE POST
      // ======================================================

      if (req.method !== "POST") {

        res.setHeader(

          "Allow",

          "POST"

        );


        return fail(

          res,

          405,

          "METHOD_NOT_ALLOWED",

          "Use POST to redeem an offer."

        );

      }


      // ======================================================
      // VERIFY BROWSER ORIGIN
      // ======================================================

      if (

        !allowedBrowserOrigin(
          req,
          env
        )

      ) {

        return fail(

          res,

          403,

          "ORIGIN_NOT_ALLOWED",

          "Open Benefits on Card Leo Rewards to redeem this offer."

        );

      }


      // ======================================================
      // READ REDEMPTION REQUEST
      // ======================================================

      const body =
        readBody(req);


      validateRequestFields(
        body
      );


      offerId =
        getOfferId(body);


      const locationId =
        getLocationId(body);


      const requestedType =
        getRequestedType(body);


      // ======================================================
      // VERIFY AUTHENTICATED MEMBER
      // ======================================================

      const {

        member,

        memberKey,

        firstName,

        lastName,

        entitlements,

        context,

      } = await authenticateMember({

        req,

        authenticate,

        getClient,

      });


      // ======================================================
      // VERIFY FILE 1 CONFIGURATION
      // ======================================================

      verifyRedemptionConfiguration(

        service,

        env

      );


      // ======================================================
      // PREVENT SIMULTANEOUS DUPLICATE REQUESTS
      // ======================================================

      const candidateLock =
        JSON.stringify([

          member.id,

          offerId,

        ]);


      if (

        activeRedemptions.has(
          candidateLock
        )

      ) {

        return fail(

          res,

          409,

          "ACCESS_REDEMPTION_IN_PROGRESS",

          "This offer is already being processed.",

          {

            offerId,

            retryAllowed:
              false,

          }

        );

      }


      activeRedemptions.add(
        candidateLock
      );


      lockKey =
        candidateLock;


      // ======================================================
      // LOOK UP VERIFIED MEMBER OFFER
      // ======================================================

      const offer =
        await findMemberOffer({

          req,

          context,

          offerId,

          getClient,

          requestAccess,

          env,

        });


      // ======================================================
      // VALIDATE OFFER AND LOCATION
      // ======================================================

      validateOffer(
        offer
      );


      validateLocation(

        offer,

        locationId

      );


      // ======================================================
      // BUILD OFFICIAL ACCESS PROVIDER INPUT
      // ======================================================
      //
      // These values come from the authenticated database
      // record and verified offer.
      //
      // The API token is supplied internally by File 1.
      //
      // ======================================================

      const input = {

        offerKey:
          offerId,

        memberKey,

        firstName,

        lastName,

      };


      // ======================================================
      // CHECK AVAILABLE METHODS AND REMAINING USES
      // ======================================================

      providerLookup = true;


      const method = await choose(

        service,

        input,

        requestedType

      );


      providerLookup = false;


      // ======================================================
      // REQUEST ACTUAL REDEMPTION
      // ======================================================
      //
      // File 1 builds the provider request using the
      // official redemption endpoint and GET method.
      //
      // Do not automatically retry this operation.
      //
      // ======================================================

      submitted = true;


      const data =
        await service.redeemAccessOffer({

          ...input,

          method,

        });


      // ======================================================
      // VERIFY AND NORMALIZE REDEMPTION MATERIAL
      // ======================================================

      const redemption =
        material(

          data,

          method,

          offer,

          offerId

        );


      // ======================================================
      // SAVE EXISTING SUPABASE REDEMPTION HISTORY
      // ======================================================

      const history =
        await saveRedemptionHistory({

          getClient,

          member,

          memberKey,

          offerId,

          redemption,

          providerStatus:
            null,

        });


      // ======================================================
      // SUCCESSFUL REDEMPTION
      // ======================================================

      return sendJson(

        res,

        200,

        {

          success:
            true,


          ok:
            true,


          authenticated:
            true,


          message:
            "Your offer is ready to use.",


          provider:
            "access",


          directRedemption:
            true,


          retryAllowed:
            false,


          // ==================================================
          // VERIFIED CARD LEO MEMBERSHIP
          // ==================================================

          member: {

            id:
              member.id,

            membershipType:
              entitlements.membershipType,

            membershipActive:
              entitlements.membershipActive,

            isLifetimeFounder:
              entitlements.isLifetimeFounder,

          },


          // ==================================================
          // VERIFIED OFFER
          // ==================================================

          offer: {

            id:
              offerId,

            offerKey:
              offerId,

            offer_key:
              offerId,

            title:

              offer.title ||

              "Member Offer",

            merchantName:

              offer.merchantName ||

              null,

            locationId:

              locationId ||

              null,

          },


          // ==================================================
          // MEMBER REDEMPTION MATERIAL
          // ==================================================

          redemption,


          // ==================================================
          // REDEMPTION HISTORY STATUS
          // ==================================================

          history,


          // ==================================================
          // INTERNAL CARD LEO LINKS
          // ==================================================

          links: {

            offers:
              OFFERS_ENDPOINT,

            benefits:
              BENEFITS_PAGE,

            redeemOffer:
              REDEMPTION_ENDPOINT,

          },


          redeemedAt:

            new Date().toISOString(),

        }

      );


    } catch (error) {


      // ======================================================
      // UNKNOWN REDEMPTION OUTCOME
      // ======================================================
      //
      // If the provider may already have issued a coupon,
      // do not automatically submit another redemption.
      //
      // ======================================================

      if (submitted) {

        console.error(

          "CARDLEO_ACCESS_REDEMPTION_UNCONFIRMED",

          {

            code:

              error instanceof RedemptionError

                ? error.code

                : "PROVIDER_RESULT_UNKNOWN",

          }

        );


        return fail(

          res,

          502,

          "ACCESS_REDEMPTION_OUTCOME_UNKNOWN",

          "Your redemption may have been received. Contact Card Leo support before submitting another claim.",

          {

            offerId,

            retryAllowed:
              false,

          }

        );

      }


      // ======================================================
      // CONTROLLED VALIDATION ERRORS
      // ======================================================

      if (

        error instanceof RedemptionError

      ) {

        return fail(

          res,

          error.status,

          error.code,

          error.message,

          {

            offerId,

            ...error.extra,

          }

        );

      }


      // ======================================================
      // PROVIDER LOOKUP ERRORS
      // ======================================================

      if (providerLookup) {

        return providerFailure(

          res,

          error,

          offerId

        );

      }


      // ======================================================
      // UNEXPECTED INTERNAL ERROR
      // ======================================================

      console.error(

        "CARDLEO_ACCESS_REDEMPTION_ERROR",

        {

          code:
            "UNEXPECTED_REDEMPTION_ERROR",

        }

      );


      return fail(

        res,

        503,

        "ACCESS_REDEMPTION_ERROR",

        "Unable to redeem this benefit right now.",

        {

          offerId,

          retryAllowed:
            false,

        }

      );


    } finally {


      // ======================================================
      // RELEASE ACTIVE REDEMPTION LOCK
      // ======================================================

      if (
        lockKey !== null
      ) {

        activeRedemptions.delete(
          lockKey
        );

      }

    }

  };

}


// ============================================================
// VERCEL DEFAULT EXPORT
// ============================================================

export default createRedeemOfferHandler();