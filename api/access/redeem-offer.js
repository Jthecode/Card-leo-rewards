// api/access/redeem-offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT DIRECT OFFER REDEMPTION
// ============================================================
//
// Requires:
//
// lib/access-offers.js
// lib/access-catalog.js
// lib/member-entitlements.js
// lib/supabase-admin.js
// api/access/offer.js
//
// Browser endpoint:
//
// POST /api/access/redeem-offer
//
// Never accept provider credentials or member identity
// directly from the browser.
//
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

const VERSION = "2027-01-02.2";

const MAX_BODY_BYTES = 16 * 1024;

const BENEFITS_PAGE = "/portal/benefits.html";

const OFFERS_ENDPOINT = "/api/access/offers";

const REDEMPTION_ENDPOINT =
  "/api/access/redeem-offer";

const LOG_PREFIX =
  "CARDLEO_ACCESS_REDEMPTION";


// ============================================================
// INSTANCE-LOCAL CONCURRENT REQUEST PROTECTION
// ============================================================
//
// This protects requests handled by the same running instance.
// Durable cross-instance protection requires database support.
//
// ============================================================

const activeRedemptions = new Set();


// ============================================================
// SUPPORTED METHODS
// ============================================================

const supported = new Set([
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
// ACCEPTED REQUEST FIELDS
// ============================================================

const ALLOWED_FIELDS = new Set([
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


// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {
  return String(value ?? "").trim();
}

function upper(value) {
  return text(value).toUpperCase();
}

function lower(value) {
  return text(value).toLowerCase();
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

    const result = text(value);

    if (result) {
      return result;
    }

  }

  return "";

}

function validIdentifier(value) {

  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(value)
  );

}


// ============================================================
// SAFE DIAGNOSTIC CODES
// ============================================================

const KNOWN_PROVIDER_ERRORS = new Set([
  "ACCESS_REDEMPTION_CONNECTION_FAILED",
  "ACCESS_REDEMPTION_REDIRECT",
  "ACCESS_REDEMPTION_UNCONFIRMED",
  "ACCESS_REDEMPTION_NOT_READY",
  "ACCESS_REDEMPTION_DISABLED",
  "INVALID_REDEMPTION_JSON",
  "INVALID_REDEMPTION_OPTIONS",
  "INVALID_REDEMPTION_FIELD",
  "INVALID_OFFER_KEY",
  "METHOD_UNAVAILABLE",
  "REDEMPTION_METHOD_MISMATCH",
  "MISSING_REDEMPTION_DETAILS",
  "INCOMPLETE_REDEMPTION_DETAILS",
  "INVALID_REDEMPTION_LINK",
  "UNSAFE_REDEMPTION_LINK",
  "UNSAFE_REDEMPTION_DETAILS",
  "UNSUPPORTED_REDEMPTION_METHOD",
]);

function safeErrorCode(error) {

  const code = text(error?.code);

  if (
    KNOWN_PROVIDER_ERRORS.has(code) ||
    /^ACCESS_REDEMPTION_HTTP_\d{3}$/.test(code)
  ) {
    return code;
  }

  if (
    error instanceof RedemptionError &&
    /^[A-Z0-9_]{1,100}$/.test(code)
  ) {
    return code;
  }

  return "UNEXPECTED_REDEMPTION_ERROR";

}


// ============================================================
// SAFE VERCEL LOGGING
// ============================================================
//
// Never log:
//
// API tokens
// Member keys
// Email addresses
// First or last names
// Coupon codes
// Authenticated provider URLs
// Raw provider responses
//
// ============================================================

function logFailure({
  stage,
  error,
  submitted,
  environment,
  durationMs,
}) {

  const code = safeErrorCode(error);

  const match =
    /^ACCESS_REDEMPTION_HTTP_(\d{3})$/.exec(code);

  console.error(
    `${LOG_PREFIX}_FAILED`,
    {

      version: VERSION,

      stage,

      environment: [
        "stage",
        "production",
      ].includes(environment)
        ? environment
        : null,

      code,

      providerHttpStatus:
        match ? Number(match[1]) : null,

      submitted: Boolean(submitted),

      durationMs,

    }
  );

}

function debug(env, stage, details = {}) {

  if (
    env.ACCESS_REDEMPTION_DIAGNOSTICS !== "true"
  ) {
    return;
  }

  console.info(
    `${LOG_PREFIX}_PROGRESS`,
    {

      version: VERSION,
      stage,
      ...details,

    }
  );

}


// ============================================================
// SAFE HTTPS REDEMPTION URL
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

    const url = new URL(value.trim());

    if (
      url.protocol !== "https:" ||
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
      hostname === "0.0.0.0" ||
      hostname === "[::1]" ||
      hostname === "accessperks.com" ||
      hostname.endsWith(".accessperks.com")
    ) {
      return null;
    }

    const prohibited = new Set([
      "access_token",
      "api_key",
      "authorization",
      "member_key",
      "first_name",
      "last_name",
      "cvt",
    ]);

    for (const key of url.searchParams.keys()) {

      if (prohibited.has(lower(key))) {
        return null;
      }

    }

    return url.toString();

  } catch {

    return null;

  }

}


// ============================================================
// CONTROLLED ERRORS
// ============================================================

class RedemptionError extends Error {

  constructor(
    status,
    code,
    message,
    extra = {}
  ) {

    super(message);

    this.name = "RedemptionError";

    this.status = status;

    this.code = code;

    this.extra = extra;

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
// JSON RESPONSE
// ============================================================

function sendJson(res, status, payload) {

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

      success: false,

      ok: false,

      code,

      error: code,

      message,

      redemption: null,

      retryAllowed: false,

      benefitsPage: BENEFITS_PAGE,

      links: {
        benefits: BENEFITS_PAGE,
        offers: OFFERS_ENDPOINT,
      },

      ...extra,

    }
  );

}


// ============================================================
// BROWSER ORIGIN PROTECTION
// ============================================================

function allowedBrowserOrigin(req, env) {

  const origin =
    text(req.headers?.origin);

  const fetchSite =
    lower(req.headers?.["sec-fetch-site"]);

  if (fetchSite === "cross-site") {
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

      const url = new URL(value);

      if (
        url.protocol === "https:" &&
        !url.username &&
        !url.password
      ) {
        allowed.add(url.origin);
      }

    } catch {

      // Ignore invalid configured origins.

    }

  }

  if (
    env.VERCEL_ENV !== "production" &&
    env.NODE_ENV !== "production"
  ) {

    allowed.add("http://localhost:3000");

    allowed.add("http://127.0.0.1:3000");

  }

  if (!origin) {

    return (
      !req.headers?.cookie &&
      /^Bearer\s+\S+$/i.test(
        text(req.headers?.authorization)
      )
    );

  }

  try {

    const parsed = new URL(origin);

    return (
      origin === parsed.origin &&
      allowed.has(parsed.origin)
    );

  } catch {

    return false;

  }

}


// ============================================================
// REQUEST BODY VALIDATION
// ============================================================

function readBody(req) {

  const contentType =
    lower(req.headers?.["content-type"])
      .split(";")[0]
      .trim();

  if (contentType !== "application/json") {

    stop(
      415,
      "JSON_REQUIRED",
      "Send the redemption request as JSON."
    );

  }

  const contentLength =
    Number(req.headers?.["content-length"] || 0);

  if (contentLength > MAX_BODY_BYTES) {

    stop(
      413,
      "REQUEST_TOO_LARGE",
      "The redemption request is too large."
    );

  }

  let body = req.body;

  if (Buffer.isBuffer(body)) {

    if (body.length > MAX_BODY_BYTES) {

      stop(
        413,
        "REQUEST_TOO_LARGE",
        "The redemption request is too large."
      );

    }

    body = body.toString("utf8");

  }

  if (typeof body === "string") {

    if (
      Buffer.byteLength(body, "utf8") >
      MAX_BODY_BYTES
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

  for (const key of Object.keys(body)) {

    if (!ALLOWED_FIELDS.has(key)) {

      stop(
        400,
        "UNSUPPORTED_REDEMPTION_FIELD",
        "The request contains an unsupported field."
      );

    }

  }

  return body;

}


// ============================================================
// VALIDATE OFFER AND LOCATION IDENTIFIERS
// ============================================================

function resolveIdentifier(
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
    ...new Set(supplied.map(text)),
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

function getOfferId(body) {

  const offerId = resolveIdentifier(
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

  if (/^access-offer-\d+$/i.test(offerId)) {

    stop(
      400,
      "ACCESS_OFFER_ID_INVALID",
      "Select an offer with a verified Access identifier."
    );

  }

  return offerId;

}

function getLocationId(body) {

  return resolveIdentifier(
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
// REDEMPTION METHOD NORMALIZATION
// ============================================================

function normalizeMethod(value) {

  const method =
    lower(value).replace(/[\s-]+/g, "_");

  const aliases = {

    link: "link",

    online: "link",

    online_link: "link",

    online_url: "link",

    onlinelink: "link",

    onlineurl: "link",

    instore: "instore",

    in_store: "instore",

    instore_show: "instore",

    instore_print: "instore_print",

    in_store_print: "instore_print",

    print: "instore_print",

    call: "call",

    phone: "call",

    phone_call: "call",

  };

  return Object.hasOwn(aliases, method)
    ? aliases[method]
    : null;

}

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
      value => typeof value !== "string"
    )
  ) {

    stop(
      400,
      "INVALID_REDEMPTION_TYPE",
      "Select a valid redemption method."
    );

  }

  const methods = [
    ...new Set(supplied.map(normalizeMethod)),
  ];

  if (
    methods.length !== 1 ||
    !supported.has(methods[0])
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

    context = await authenticate(req);

  } catch (error) {

    if (Number(error?.status) === 401) {

      stop(
        401,
        "AUTHENTICATION_REQUIRED",
        "Please sign in to redeem this offer."
      );

    }

    if (Number(error?.status) === 403) {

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

  const identity = context?.member;

  const entitlements = context?.entitlements;

  if (!identity?.id || !entitlements) {

    stop(
      401,
      "AUTHENTICATION_REQUIRED",
      "Please sign in to redeem this offer."
    );

  }

  const type =
    lower(entitlements.membershipType);

  if (

    !["regular", "founder"].includes(type) ||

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
  // VERIFY CURRENT SUPABASE MEMBERSHIP RECORD
  // ==========================================================

  const client = await getClient();

  const {
    data: member,
    error,
  } = await client
    .from("signups")
    .select("*")
    .eq("id", identity.id)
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

  const status =
    upper(member.access_member_status);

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

  if (member.access_perks_ready !== true) {

    stop(
      403,
      "ACCESS_PERKS_NOT_READY",
      "Your benefits are still being activated."
    );

  }

  if (text(member.access_sync_error)) {

    stop(
      409,
      "ACCESS_MEMBER_SYNC_REQUIRED",
      "Your benefits membership requires synchronization."
    );

  }


  // ==========================================================
  // RESOLVE VERIFIED MEMBER IDENTITY
  // ==========================================================

  const customerIdentifier = firstScalar(
    member.access_member_identifier,
    member.member_customer_identifier,
    member.accessMemberIdentifier,
    member.memberCustomerIdentifier
  );

  const memberKey =
    access.resolveAccessOffersMemberKey(member);

  if (!customerIdentifier || !memberKey) {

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

  const firstName = text(member.first_name);

  const lastName = text(member.last_name);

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
      "Please update your first and last name before redeeming."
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
// REVERIFY SELECTED OFFER USING EXISTING OFFER API
// ============================================================

async function findMemberOffer({
  req,
  context,
  offerId,
  getClient,
  requestAccess,
  env,
}) {

  const handler = createAccessOfferHandler({

    authenticate: async () => context,

    getClient,

    requestAccess,

    env,

  });

  const internalRequest = {

    method: "GET",

    headers: {
      ...req.headers,
    },

    query: {
      offer_key: offerId,
    },

  };

  let responseBody = null;

  const internalResponse = {

    statusCode: 200,

    setHeader() {},

    end(value) {

      try {

        responseBody = JSON.parse(String(value));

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
    ].includes(internalResponse.statusCode)

      ? internalResponse.statusCode

      : 503;

    stop(
      status,
      "ACCESS_OFFER_VERIFICATION_FAILED",
      "Unable to verify this offer. Refresh your benefits."
    );

  }

  const offer = responseBody.offer;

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
// OFFER VALIDITY
// ============================================================

function validateOffer(offer) {

  const now = Date.now();

  if (offer.active === false) {

    stop(
      410,
      "ACCESS_OFFER_INACTIVE",
      "This offer is no longer active."
    );

  }

  const startsAt =
    offer.startsAt || offer.startDate;

  const expiresAt =
    offer.expiresAt || offer.endDate;

  if (startsAt) {

    const start = Date.parse(startsAt);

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

    const expiry = Date.parse(expiresAt);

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
// PARTICIPATING LOCATION VERIFICATION
// ============================================================

function validateLocation(
  offer,
  locationId
) {

  if (!locationId) {

    if (
      offer.locationRequired === true ||
      offer.requiresLocation === true
    ) {

      stop(
        400,
        "ACCESS_LOCATION_REQUIRED",
        "Select a participating location."
      );

    }

    return;

  }

  const locations =
    Array.isArray(offer.locations)
      ? offer.locations
      : [];

  const valid = locations.some(location => {

    if (!isObject(location)) {
      return false;
    }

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

  });

  if (!valid) {

    stop(
      400,
      "ACCESS_LOCATION_INVALID",
      "Select a participating location for this offer."
    );

  }

}


// ============================================================
// VERIFY REDEMPTION CONFIGURATION
// ============================================================

function verifyRedemptionConfiguration(
  service,
  env
) {

  if (env.ACCESS_REDEMPTION_ENABLED !== "true") {

    stop(
      503,
      "ACCESS_REDEMPTION_DISABLED",
      "Direct redemption is currently unavailable."
    );

  }

  const requiredFunctions = [
    "getRedemptionStatus",
    "listRedemptionMethods",
    "checkOfferUses",
    "redeemAccessOffer",
  ];

  for (const name of requiredFunctions) {

    if (typeof service[name] !== "function") {

      stop(
        503,
        "ACCESS_REDEMPTION_CONFIGURATION_REQUIRED",
        "Direct redemption requires configuration review."
      );

    }

  }

  const status = service.getRedemptionStatus();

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
// DETERMINE AVAILABLE METHODS AND REMAINING USES
// ============================================================

async function preflight(
  service,
  input,
  wanted,
  mark
) {

  mark("options");

  const raw =
    await service.listRedemptionMethods(input);

  const methods = [

    ...new Set(

      Array.isArray(raw)

        ? raw.filter(
            method => supported.has(method)
          )

        : []

    ),

  ];

  if (!methods.length) {

    stop(
      409,
      "NO_METHOD",
      "No supported method is available."
    );

  }

  if (
    wanted
      ? !methods.includes(wanted)
      : methods.length > 1
  ) {

    stop(
      409,

      wanted
        ? "METHOD_UNAVAILABLE"
        : "METHOD_REQUIRED",

      "Choose a redemption method.",

      {

        methods,

        availableMethods: methods,

        requiresMethodSelection: true,

        retryAllowed: true,

      }
    );

  }


  // ==========================================================
  // VERIFY REMAINING USES
  // ==========================================================

  mark("usage");

  const usage =
    await service.checkOfferUses(input);

  if (
    usage?.available === false ||
    usage?.remaining === 0
  ) {

    stop(
      409,
      "USES_EXHAUSTED",
      "No uses remain.",
      {
        remainingUses: 0,
      }
    );

  }

  if (usage?.available !== true) {

    stop(
      503,
      "USAGE_UNKNOWN",
      "We could not confirm remaining uses."
    );

  }

  return wanted || methods[0];

}


// ============================================================
// BUILD SAFE REDEMPTION MATERIAL
// ============================================================

function material(
  data,
  method,
  offer,
  offerId
) {

  if (
    !isObject(data) ||
    data.method !== method
  ) {

    stop(
      502,
      "REDEMPTION_METHOD_MISMATCH",
      "The redemption result could not be verified."
    );

  }

  const link =
    data.link
      ? safeUrl(data.link)
      : null;

  const phone =
    text(data.phoneNumber) || null;

  const code =
    text(data.promoCode) || null;

  const display =
    text(data.display);

  const terms =
    text(data.terms);

  if (
    method === "call"
      ? !phone
      : !link
  ) {

    stop(
      502,
      "INCOMPLETE_REDEMPTION_DETAILS",
      "The provider returned incomplete redemption details."
    );

  }

  const types = [method];

  if (code) {
    types.push("code");
  }

  if (link && method === "link") {
    types.push("online_url");
  }

  const instructions = [

    display,

    phone ? `Call ${phone}` : "",

    terms,

  ].filter(Boolean).join("\n\n");

  const expiresAt =
    offer.expiresAt ||
    offer.endDate ||
    null;

  return {

    ready: true,

    status: "issued",

    id: null,

    redemptionId: null,

    offerId,

    offerKey: offerId,

    offer_key: offerId,

    method,

    type: method,

    types,

    code,

    promoCode: code,

    couponCode: code,

    phoneNumber: phone,

    barcode: null,

    barcodeValue: null,

    barcodeFormat: null,

    qrCode: null,

    qrCodeData: null,

    link,

    redemptionUrl: link,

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

    display,

    terms,

    termsOfUse: terms,

    instructions,

    instructionsByType:
      Object.fromEntries(
        types.map(type => [
          type,
          instructions,
        ])
      ),

    expiresAt,

    issuedAt:
      new Date().toISOString(),

  };

}


// ============================================================
// SAVE SUPABASE REDEMPTION HISTORY
// ============================================================
//
// A history failure must not automatically trigger another
// redemption request after Access has issued the material.
//
// ============================================================

async function saveRedemptionHistory({
  getClient,
  member,
  memberKey,
  offerId,
  redemption,
}) {

  try {

    const client = await getClient();

    const now = new Date().toISOString();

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

      provider_response: {

        status: null,

        offer_id:
          offerId,

        redemption_id:
          redemption.redemptionId,

        redemption_method:
          redemption.method,

        material_issued:
          redemption.ready,

      },

      redeemed_at: now,

      created_at: now,

      updated_at: now,

    };

    const {
      data,
      error,
    } = await client
      .from("access_redemptions")
      .insert(record)
      .select("id")
      .single();

    if (error || !data?.id) {

      const databaseCode =
        text(error?.code);

      console.error(
        "CARDLEO_ACCESS_HISTORY_SAVE_FAILED",
        {

          code:
            /^[A-Z0-9_]{1,24}$/.test(databaseCode)
              ? databaseCode
              : "HISTORY_SAVE_FAILED",

        }
      );

      return {
        saved: false,
        recordId: null,
      };

    }

    return {

      saved: true,

      recordId: data.id,

    };

  } catch {

    console.error(
      "CARDLEO_ACCESS_HISTORY_UNAVAILABLE"
    );

    return {

      saved: false,

      recordId: null,

    };

  }

}


// ============================================================
// PROVIDER FAILURE RESPONSES
// ============================================================

function providerFailure(
  res,
  error,
  offerId,
  stage
) {

  const code = safeErrorCode(error);

  const status = Number(error?.status);

  const extra = {
    offerId,
    retryAllowed: false,
  };


  // ==========================================================
  // RATE LIMIT
  // ==========================================================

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
        ...extra,
        retryAllowed: true,
      }
    );

  }


  // ==========================================================
  // AUTHORIZATION
  // ==========================================================

  if (

    code === "ACCESS_REDEMPTION_HTTP_401" ||

    code === "ACCESS_REDEMPTION_HTTP_403"

  ) {

    return fail(
      res,
      502,
      "ACCESS_REDEMPTION_PROVIDER_DENIED",
      "Access could not authorize this offer. Please contact Card Leo support.",
      extra
    );

  }


  // ==========================================================
  // OFFER OR USAGE RECORD UNAVAILABLE
  // ==========================================================

  if (code === "ACCESS_REDEMPTION_HTTP_404") {

    if (stage === "usage") {

      return fail(
        res,
        502,
        "ACCESS_USAGE_VERIFICATION_FAILED",
        "We could not verify the remaining uses for this offer.",
        extra
      );

    }

    return fail(
      res,
      404,
      "ACCESS_REDEMPTION_NOT_FOUND",
      "This offer is unavailable for redemption.",
      extra
    );

  }


  // ==========================================================
  // PROVIDER CONNECTION
  // ==========================================================

  if (
    code === "ACCESS_REDEMPTION_CONNECTION_FAILED"
  ) {

    return fail(
      res,
      503,
      "ACCESS_REDEMPTION_CONNECTION_FAILED",
      "The redemption service is temporarily unreachable.",
      {
        ...extra,
        retryAllowed: true,
      }
    );

  }


  // ==========================================================
  // CONFIGURATION
  // ==========================================================

  if (

    code === "ACCESS_REDEMPTION_NOT_READY" ||

    code === "ACCESS_REDEMPTION_DISABLED"

  ) {

    return fail(
      res,
      503,
      "ACCESS_REDEMPTION_NOT_READY",
      "Direct redemption is temporarily unavailable.",
      extra
    );

  }


  // ==========================================================
  // INVALID PROVIDER RESPONSE
  // ==========================================================

  if (

    code === "INVALID_REDEMPTION_JSON" ||

    code === "ACCESS_REDEMPTION_REDIRECT" ||

    code === "ACCESS_REDEMPTION_UNCONFIRMED"

  ) {

    return fail(
      res,
      502,
      "ACCESS_REDEMPTION_RESPONSE_INVALID",
      "Access could not verify this offer. Please contact Card Leo support.",
      extra
    );

  }


  // ==========================================================
  // REDEMPTION METHODS
  // ==========================================================

  if (
    code === "INVALID_REDEMPTION_OPTIONS" ||
    stage === "options"
  ) {

    return fail(
      res,
      502,
      "ACCESS_METHOD_VERIFICATION_FAILED",
      "We could not retrieve the available redemption methods.",
      extra
    );

  }


  // ==========================================================
  // REMAINING USES
  // ==========================================================

  if (stage === "usage") {

    return fail(
      res,
      502,
      "ACCESS_USAGE_VERIFICATION_FAILED",
      "We could not verify the remaining uses for this offer.",
      extra
    );

  }


  // ==========================================================
  // FALLBACK
  // ==========================================================

  return fail(
    res,
    502,
    "ACCESS_REDEMPTION_PROVIDER_ERROR",
    "The redemption service is temporarily unavailable.",
    extra
  );

}


// ============================================================
// CREATE REDEMPTION HANDLER
// ============================================================

export function createRedeemOfferHandler({

  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import("../../lib/supabase-admin.js")
    ).supabaseAdmin,

  requestAccess = access.accessOffersRequest,

  service = access,

  env = process.env,

} = {}) {

  return async function handler(req, res) {

    const startedAt = Date.now();

    let lockKey = null;

    let submitted = false;

    let offerId = null;

    let environment = null;

    let stage = "request";

    function mark(nextStage) {

      stage = nextStage;

      debug(
        env,
        stage,
        {
          environment,
        }
      );

    }

    try {


      // ======================================================
      // REQUIRE POST
      // ======================================================

      if (req.method !== "POST") {

        res.setHeader("Allow", "POST");

        return fail(
          res,
          405,
          "METHOD_NOT_ALLOWED",
          "Use POST to redeem an offer."
        );

      }


      // ======================================================
      // VERIFY REQUEST ORIGIN
      // ======================================================

      if (!allowedBrowserOrigin(req, env)) {

        return fail(
          res,
          403,
          "ORIGIN_NOT_ALLOWED",
          "Open Benefits on Card Leo Rewards to redeem this offer."
        );

      }


      // ======================================================
      // VALIDATE REQUEST
      // ======================================================

      mark("request_validation");

      const body = readBody(req);

      offerId = getOfferId(body);

      const locationId = getLocationId(body);

      const requestedType = getRequestedType(body);


      // ======================================================
      // VERIFY MEMBER AUTHENTICATION
      // ======================================================

      mark("authentication");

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
      // VERIFY REDEMPTION CONFIGURATION
      // ======================================================

      mark("configuration");

      const configuration =
        verifyRedemptionConfiguration(
          service,
          env
        );

      environment =
        configuration.environment;


      // ======================================================
      // PREVENT SIMULTANEOUS REQUESTS ON THIS INSTANCE
      // ======================================================

      mark("concurrency_check");

      const candidateLock = JSON.stringify([
        member.id,
        offerId,
      ]);

      if (activeRedemptions.has(candidateLock)) {

        return fail(
          res,
          409,
          "ACCESS_REDEMPTION_IN_PROGRESS",
          "This offer is already being processed.",
          {
            offerId,
            retryAllowed: false,
          }
        );

      }

      activeRedemptions.add(candidateLock);

      lockKey = candidateLock;


      // ======================================================
      // VERIFY OFFER
      // ======================================================

      mark("offer_verification");

      const offer = await findMemberOffer({

        req,

        context,

        offerId,

        getClient,

        requestAccess,

        env,

      });

      validateOffer(offer);


      // ======================================================
      // VERIFY PARTICIPATING LOCATION
      // ======================================================

      mark("location_verification");

      validateLocation(
        offer,
        locationId
      );


      // ======================================================
      // BUILD SERVER-VERIFIED MEMBER INPUT
      // ======================================================

      const input = {

        offerKey: offerId,

        memberKey,

        firstName,

        lastName,

      };


      // ======================================================
      // VERIFY METHODS AND OFFER USAGE
      // ======================================================

      const method = await preflight(

        service,

        input,

        requestedType,

        mark

      );


      // ======================================================
      // BEGIN REDEMPTION
      // ======================================================
      //
      // Once the redemption service has been called, any
      // ambiguous failure must be treated as potentially issued.
      //
      // ======================================================

      mark("claim");

      submitted = true;

      const data =
        await service.redeemAccessOffer({

          ...input,

          method,

        });


      // ======================================================
      // VERIFY REDEMPTION MATERIAL
      // ======================================================

      mark("material_validation");

      const redemption = material(

        data,

        method,

        offer,

        offerId

      );


      // ======================================================
      // SAVE REDEMPTION HISTORY
      // ======================================================

      mark("history");

      const history =
        await saveRedemptionHistory({

          getClient,

          member,

          memberKey,

          offerId,

          redemption,

        });


      // ======================================================
      // SUCCESS
      // ======================================================

      stage = "completed";

      debug(
        env,
        stage,
        {

          environment,

          method,

          historySaved:
            history.saved,

          durationMs:
            Date.now() - startedAt,

        }
      );

      return sendJson(
        res,
        200,
        {

          success: true,

          ok: true,

          authenticated: true,

          message:
            "Your offer is ready to use.",

          provider:
            "access",

          directRedemption:
            true,

          retryAllowed:
            false,

          member: {

            id: member.id,

            membershipType:
              entitlements.membershipType,

            membershipActive:
              entitlements.membershipActive,

            isLifetimeFounder:
              entitlements.isLifetimeFounder,

          },

          offer: {

            id: offerId,

            offerKey: offerId,

            offer_key: offerId,

            title:
              offer.title || "Member Offer",

            merchantName:
              offer.merchantName || null,

            locationId:
              locationId || null,

          },

          redemption,

          history,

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
      // NORMAL METHOD SELECTION
      // ======================================================

      if (

        !submitted &&

        error instanceof RedemptionError &&

        [
          "METHOD_REQUIRED",
          "METHOD_UNAVAILABLE",
        ].includes(error.code)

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
      // SANITIZED SERVER DIAGNOSTICS
      // ======================================================

      logFailure({

        stage,

        error,

        submitted,

        environment,

        durationMs:
          Date.now() - startedAt,

      });


      // ======================================================
      // POSSIBLE PROVIDER REDEMPTION
      // ======================================================

      if (submitted) {

        return fail(
          res,
          502,
          "ACCESS_REDEMPTION_OUTCOME_UNKNOWN",
          "Your redemption may have been received. Contact Card Leo support before submitting another claim.",
          {

            offerId,

            retryAllowed: false,

            requiresReview: true,

          }
        );

      }


      // ======================================================
      // CONTROLLED APPLICATION ERROR
      // ======================================================

      if (error instanceof RedemptionError) {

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
      // PROVIDER LOOKUP ERROR
      // ======================================================

      if (
        stage === "options" ||
        stage === "usage"
      ) {

        return providerFailure(

          res,

          error,

          offerId,

          stage

        );

      }


      // ======================================================
      // UNEXPECTED APPLICATION ERROR
      // ======================================================

      return fail(
        res,
        503,
        "ACCESS_REDEMPTION_ERROR",
        "Unable to redeem this benefit right now.",
        {

          offerId,

          retryAllowed: false,

        }
      );

    } finally {


      // ======================================================
      // RELEASE INSTANCE-LOCAL LOCK
      // ======================================================

      if (lockKey !== null) {

        activeRedemptions.delete(lockKey);

      }

    }

  };

}


// ============================================================
// DEFAULT VERCEL EXPORT
// ============================================================

export default createRedeemOfferHandler();