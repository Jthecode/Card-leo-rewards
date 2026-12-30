// api/access/redeem-offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT — DIRECT OFFER REDEMPTION
// FILE 5
// ============================================================
//
// Supports:
// - Regular memberships
// - Verified Lifetime Founder memberships
// - Secure member authentication
// - Private membership snapshot verification
// - Member-specific offer verification
// - Promotional codes
// - Barcodes
// - QR codes
// - Merchant redemption URLs
// - Redemption instructions
// - Supabase redemption history
// - Concurrent request protection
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

import * as access from "../../lib/access-offers.js";

import {
  getAuthenticatedMember,
  membershipFieldChanged,
} from "../../lib/member-entitlements.js";

import {
  createAccessOfferHandler,
} from "./offer.js";

// ============================================================
// CONSTANTS
// ============================================================

const MAX_BODY_BYTES = 16 * 1024;

const DEFAULT_TIMEOUT_MS = 15000;

const MIN_TIMEOUT_MS = 3000;

const MAX_TIMEOUT_MS = 20000;

const BENEFITS_PAGE =
  "/portal/benefits.html";

const OFFERS_ENDPOINT =
  "/api/access/offers";

const REDEMPTION_ENDPOINT =
  "/api/access/redeem-offer";

// ============================================================
// LOCAL CONCURRENT REQUEST PROTECTION
// ============================================================
//
// Prevent simultaneous redemption submissions within the
// current serverless function instance.
//
// Persistent duplicate protection requires a database-backed
// claim reservation or provider-supported idempotency.
//
// ============================================================

const activeRedemptions = new Set();

// ============================================================
// SUPPORTED REDEMPTION TYPES
// ============================================================

const SUPPORTED_TYPES = new Set([
  "code",
  "barcode",
  "qr_code",
  "online_url",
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
// BASIC HELPERS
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

function enabled(value) {
  return [
    "1",
    "true",
    "yes",
    "on",
    "enabled",
  ].includes(lower(value));
}

function firstScalar(...values) {
  for (const value of values) {
    if (
      typeof value !== "string" &&
      typeof value !== "number"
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

function uniqueStrings(values = []) {
  return [
    ...new Set(
      values
        .filter(
          value =>
            typeof value === "string"
        )
        .map(text)
        .filter(Boolean)
    ),
  ];
}

function validIdentifier(value) {
  return (
    typeof value === "string" &&

    /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/
      .test(value)
  );
}

function safeDate(value) {
  if (!value) {
    return null;
  }

  const timestamp = Date.parse(value);

  if (!Number.isFinite(timestamp)) {
    return null;
  }

  return new Date(
    timestamp
  ).toISOString();
}

// ============================================================
// SAFE MERCHANT REDEMPTION URL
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
    const url = new URL(
      value.trim()
    );

    if (url.protocol !== "https:") {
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

      hostname === "[::1]"
    ) {
      return null;
    }

    // Prevent hosted Access Perks redirects.

    if (
      hostname === "accessperks.com" ||

      hostname.endsWith(
        ".accessperks.com"
      )
    ) {
      return null;
    }

    // Never return hosted CVT credentials.

    if (
      [...url.searchParams.keys()].some(
        key => lower(key) === "cvt"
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
// SAFE APPLICATION ERRORS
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

// ============================================================
// PRIVATE RESPONSE HEADERS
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
    "Pragma",
    "no-cache"
  );

  res.setHeader(
    "Vary",
    "Cookie, Authorization"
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
      success: false,

      ok: false,

      code,

      error: code,

      message,

      redemption: null,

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
// REQUEST ORIGIN VALIDATION
// ============================================================

function allowedBrowserOrigin(
  req,
  env
) {
  const origin = text(
    req.headers?.origin
  );

  const fetchSite = lower(
    req.headers?.["sec-fetch-site"]
  );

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

      if (url.protocol === "https:") {
        allowed.add(url.origin);
      }

    } catch {
      // Ignore invalid optional configuration.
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
// READ AND VALIDATE REQUEST BODY
// ============================================================

function readBody(req) {
  const contentType = lower(
    req.headers?.["content-type"]
  )
    .split(";")[0]
    .trim();

  if (contentType !== "application/json") {
    throw new RedemptionError(
      415,

      "JSON_REQUIRED",

      "Send the redemption request as JSON."
    );
  }

  const contentLength = Number(
    req.headers?.["content-length"] || 0
  );

  if (contentLength > MAX_BODY_BYTES) {
    throw new RedemptionError(
      413,

      "REQUEST_TOO_LARGE",

      "The redemption request is too large."
    );
  }

  let body = req.body;

  // ==========================================================
  // BUFFER REQUEST SUPPORT
  // ==========================================================

  if (Buffer.isBuffer(body)) {
    if (body.length > MAX_BODY_BYTES) {
      throw new RedemptionError(
        413,

        "REQUEST_TOO_LARGE",

        "The redemption request is too large."
      );
    }

    body = body.toString("utf8");
  }

  // ==========================================================
  // STRING REQUEST SUPPORT
  // ==========================================================

  if (typeof body === "string") {
    if (
      Buffer.byteLength(
        body,
        "utf8"
      ) > MAX_BODY_BYTES
    ) {
      throw new RedemptionError(
        413,

        "REQUEST_TOO_LARGE",

        "The redemption request is too large."
      );
    }

    try {
      body = JSON.parse(body);

    } catch {
      throw new RedemptionError(
        400,

        "INVALID_JSON",

        "The request contains invalid JSON."
      );
    }
  }

  // ==========================================================
  // OBJECT VALIDATION
  // ==========================================================

  if (!isObject(body)) {
    throw new RedemptionError(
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
    throw new RedemptionError(
      413,

      "REQUEST_TOO_LARGE",

      "The redemption request is too large."
    );
  }

  return body;
}

// ============================================================
// REQUEST IDENTIFIER VALIDATION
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

    throw new RedemptionError(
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
    throw new RedemptionError(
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
    throw new RedemptionError(
      400,

      "ACCESS_IDENTIFIER_INVALID",

      `The ${label} is invalid or inconsistent.`
    );
  }

  return unique[0];
}

// ============================================================
// OFFER IDENTIFIER
// ============================================================

function getOfferId(body) {
  const offerId = resolveRequestIdentifier(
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
    throw new RedemptionError(
      400,

      "ACCESS_OFFER_ID_INVALID",

      "Select an offer with a verified Access identifier."
    );
  }

  return offerId;
}

// ============================================================
// LOCATION IDENTIFIER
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
// Membership identities and provider credentials are resolved
// exclusively by the server.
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
  ]);

  for (const field of Object.keys(body)) {
    if (!allowed.has(field)) {
      throw new RedemptionError(
        400,

        "UNSUPPORTED_REDEMPTION_FIELD",

        "The request contains an unsupported field."
      );
    }
  }
}

// ============================================================
// REDEMPTION TYPE NORMALIZATION
// ============================================================

function normalizeType(value) {
  const type = lower(value)
    .replace(/[\s-]+/g, "_");

  const aliases = {
    code: "code",

    coupon: "code",

    coupon_code: "code",

    promo: "code",

    promo_code: "code",

    barcode: "barcode",

    bar_code: "barcode",

    qr: "qr_code",

    qrcode: "qr_code",

    qr_code: "qr_code",

    online: "online_url",

    onlineurl: "online_url",

    online_url: "online_url",

    online_link: "online_url",

    onlinelink: "online_url",
  };

  return Object.hasOwn(aliases, type)
    ? aliases[type]
    : type;
}

// ============================================================
// REQUESTED REDEMPTION METHOD
// ============================================================

function getRequestedType(body) {
  const values = [
    body.redemption_type,

    body.redemptionType,
  ].filter(
    value =>
      value !== undefined &&
      value !== null
  );

  if (!values.length) {
    return null;
  }

  if (
    values.some(
      value =>
        typeof value !== "string"
    )
  ) {
    throw new RedemptionError(
      400,

      "INVALID_REDEMPTION_TYPE",

      "Select a valid redemption method."
    );
  }

  const types = [
    ...new Set(
      values.map(normalizeType)
    ),
  ];

  if (
    types.length !== 1 ||

    !SUPPORTED_TYPES.has(types[0])
  ) {
    throw new RedemptionError(
      400,

      "INVALID_REDEMPTION_TYPE",

      "Select a supported redemption method."
    );
  }

  return types[0];
}

// ============================================================
// REDEMPTION ENVIRONMENT CONFIGURATION
// ============================================================

function getRedemptionConfig(env) {
  const read = (
    name,
    fallback = ""
  ) =>
    text(
      env[`ACCESS_REDEMPTION_${name}`] ??
      fallback
    );

  const timeout = Number(
    read(
      "TIMEOUT_MS",
      DEFAULT_TIMEOUT_MS
    )
  );

  return {
    enabled: enabled(
      read("ENABLED")
    ),

    path: read(
      "ENDPOINT_PATH"
    ),

    method: upper(
      read(
        "METHOD",
        "POST"
      )
    ),

    offerField: read(
      "OFFER_ID_FIELD"
    ),

    memberField: read(
      "MEMBER_ID_FIELD"
    ),

    organizationField: read(
      "ORGANIZATION_FIELD",
      "organization_customer_identifier"
    ),

    programField: read(
      "PROGRAM_FIELD",
      "program_customer_identifier"
    ),

    locationField: read(
      "LOCATION_ID_FIELD",
      "location_id"
    ),

    typeField: read(
      "TYPE_FIELD",
      "redemption_type"
    ),

    organization: text(
      access.getOrganizationCustomerIdentifier()
    ),

    program: text(
      access.getProgramCustomerIdentifier()
    ),

    types: new Set(
      read("SUPPORTED_TYPES")
        .split(",")
        .map(normalizeType)
        .filter(
          type =>
            SUPPORTED_TYPES.has(type)
        )
    ),

    timeoutMs: Math.min(
      MAX_TIMEOUT_MS,

      Math.max(
        MIN_TIMEOUT_MS,

        Number.isFinite(timeout)
          ? timeout
          : DEFAULT_TIMEOUT_MS
      )
    ),
  };
}

// ============================================================
// VALIDATE REDEMPTION CONFIGURATION
// ============================================================

function validateConfig(
  config,
  env
) {
  const integration =
    access.getAccessOffersIntegrationStatus();

  // ==========================================================
  // OFFERS API CONFIGURATION
  // ==========================================================

  if (
    !integration?.configured ||

    !integration?.hasToken ||

    !integration?.hasEndpoint
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_OFFERS_CONFIGURATION_REQUIRED",

      "The offers service is temporarily unavailable."
    );
  }

  // ==========================================================
  // REDEMPTION ENABLED
  // ==========================================================

  if (!config.enabled) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_DISABLED",

      "Direct redemption is not available yet."
    );
  }

  // ==========================================================
  // PRODUCTION ENVIRONMENT PROTECTION
  // ==========================================================

  if (
    integration.environment === "production" &&

    env.VERCEL_ENV &&

    env.VERCEL_ENV !== "production"
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_ENVIRONMENT_MISMATCH",

      "The redemption environment requires review."
    );
  }

  // ==========================================================
  // ORGANIZATION AND PROGRAM IDENTIFIERS
  // ==========================================================

  if (
    !config.organization ||

    !config.program
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_CONFIGURATION_REQUIRED",

      "The redemption service requires configuration."
    );
  }

  // ==========================================================
  // REDEMPTION ENDPOINT
  // ==========================================================

  if (
    !config.path ||

    config.path === "/" ||

    !config.path.startsWith("/") ||

    config.path.startsWith("//")
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_ENDPOINT_INVALID",

      "The redemption endpoint requires configuration."
    );
  }

  const template = config.path.replace(
    /\{(?:offer_key|offer_id|member_key)\}/g,
    "identifier"
  );

  if (
    /[{}\\?#%\s\x00-\x1f\x7f]/.test(
      template
    ) ||

    template.split("/").some(
      part =>
        part === "." ||
        part === ".."
    )
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_ENDPOINT_INVALID",

      "The redemption endpoint is invalid."
    );
  }

  // ==========================================================
  // HTTP METHOD
  // ==========================================================

  if (
    ![
      "POST",
      "PUT",
      "PATCH",
    ].includes(config.method)
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_METHOD_INVALID",

      "The redemption method requires configuration."
    );
  }

  // ==========================================================
  // PROVIDER FIELD VALIDATION
  // ==========================================================

  const fields = [
    config.offerField,

    config.memberField,

    config.organizationField,

    config.programField,

    config.locationField,

    config.typeField,
  ];

  const reserved = new Set([
    "constructor",

    "prototype",

    "__proto__",

    "access_token",

    "authorization",
  ]);

  if (
    new Set(fields).size !== fields.length ||

    fields.some(
      field =>
        !/^[A-Za-z][A-Za-z0-9_]*$/.test(
          field
        ) ||

        reserved.has(lower(field))
    )
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_FIELDS_INVALID",

      "The redemption fields require configuration."
    );
  }

  // ==========================================================
  // SUPPORTED REDEMPTION TYPES
  // ==========================================================

  if (!config.types.size) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_TYPES_REQUIRED",

      "Redemption methods have not been configured."
    );
  }

  return integration;
}

// ============================================================
// AUTHENTICATE AND VERIFY CARD LEO MEMBER
// ============================================================

async function authenticateMember({
  req,
  authenticate,
  getClient,
}) {
  let context;

  // ==========================================================
  // AUTHENTICATE MEMBER SESSION
  // ==========================================================

  try {
    context = await authenticate(req);

  } catch (error) {
    if (
      Number(error?.status) === 401
    ) {
      throw new RedemptionError(
        401,

        "AUTHENTICATION_REQUIRED",

        "Please sign in to redeem this offer."
      );
    }

    if (
      Number(error?.status) === 403
    ) {
      throw new RedemptionError(
        403,

        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

        "Your membership is not eligible for redemption."
      );
    }

    throw new RedemptionError(
      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Unable to verify your membership."
    );
  }

  const identity =
    context?.member;

  const entitlements =
    context?.entitlements;

  if (
    !identity?.id ||

    !entitlements
  ) {
    throw new RedemptionError(
      401,

      "AUTHENTICATION_REQUIRED",

      "Please sign in to redeem this offer."
    );
  }

  // ==========================================================
  // MEMBERSHIP TYPE
  // ==========================================================

  const type = lower(
    entitlements.membershipType
  );

  // ==========================================================
  // REGULAR AND FOUNDER ELIGIBILITY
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
    throw new RedemptionError(
      403,

      "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",

      "An active membership is required."
    );
  }

  if (
    type === "founder" &&

    entitlements.isLifetimeFounder !== true
  ) {
    throw new RedemptionError(
      403,

      "FOUNDER_MEMBERSHIP_NOT_ACTIVE",

      "An active Founder membership is required."
    );
  }

  // ==========================================================
  // LOAD CURRENT SUPABASE MEMBER RECORD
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
    throw new RedemptionError(
      503,

      "MEMBER_ACCESS_UNAVAILABLE",

      "Unable to load your membership."
    );
  }

  // ==========================================================
  // PROTECTED MEMBERSHIP FIELDS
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

  // ==========================================================
  // UPDATED MEMBERSHIP SNAPSHOT VERIFICATION
  //
  // Uses File 1's original private database snapshot.
  //
  // Prevents false verification failures caused by normalized
  // values, empty strings and nullable database columns.
  //
  // Genuine changes still prevent redemption.
  // ==========================================================

  for (const field of protectedFields) {
    if (
      membershipFieldChanged(
        identity,

        member,

        field
      )
    ) {
      throw new RedemptionError(
        409,

        "MEMBER_SNAPSHOT_CHANGED",

        "Your membership changed. Refresh your benefits."
      );
    }
  }

  // ==========================================================
  // ACCESS DEVELOPMENT MEMBER STATUS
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
    throw new RedemptionError(
      403,

      "ACCESS_MEMBER_SUSPENDED",

      "Your benefits membership is inactive."
    );
  }

  // ==========================================================
  // VERIFIED ACCESS MEMBERSHIP REQUIRED
  // ==========================================================

  if (status !== "OPEN") {
    throw new RedemptionError(
      403,

      "ACCESS_MEMBER_NOT_OPEN",

      "Your Access membership requires confirmation."
    );
  }

  if (
    member.access_perks_ready !== true
  ) {
    throw new RedemptionError(
      403,

      "ACCESS_PERKS_NOT_READY",

      "Your benefits are still being activated."
    );
  }

  if (text(member.access_sync_error)) {
    throw new RedemptionError(
      409,

      "ACCESS_MEMBER_SYNC_REQUIRED",

      "Your benefits membership requires synchronization."
    );
  }

  // ==========================================================
  // RESOLVE MEMBER CUSTOMER IDENTIFIER
  // ==========================================================

  const customerIdentifier = firstScalar(
    member.access_member_identifier,

    member.member_customer_identifier,

    member.accessMemberIdentifier,

    member.memberCustomerIdentifier
  );

  const memberKey =
    access.resolveAccessOffersMemberKey(
      member
    );

  // ==========================================================
  // VALIDATE ACCESS IDENTITY
  // ==========================================================

  if (
    !customerIdentifier ||

    !memberKey
  ) {
    throw new RedemptionError(
      403,

      "ACCESS_MEMBER_IDENTIFIER_MISSING",

      "Your Access membership identity is unavailable."
    );
  }

  if (
    memberKey !== customerIdentifier
  ) {
    throw new RedemptionError(
      409,

      "ACCESS_MEMBER_IDENTIFIER_MISMATCH",

      "Your Access membership identity requires verification."
    );
  }

  return {
    member,

    memberKey,

    entitlements,

    context,
  };
}

// ============================================================
// VERIFY INDIVIDUAL OFFER USING FILE 4
// ============================================================
//
// Calls the existing offer handler internally.
//
// No browser redirect.
// No hosted Access Deals website.
// No CVT authentication.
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
  const handler = createAccessOfferHandler({
    authenticate: async () => context,

    getClient,

    requestAccess,

    env,
  });

  // ==========================================================
  // INTERNAL OFFER REQUEST
  // ==========================================================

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

  // ==========================================================
  // INTERNAL RESPONSE CAPTURE
  // ==========================================================

  const internalResponse = {
    statusCode: 200,

    setHeader() {},

    end(value) {
      try {
        responseBody = JSON.parse(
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

  // ==========================================================
  // VERIFY OFFER DETAIL RESPONSE
  // ==========================================================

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
      503,
    ].includes(internalResponse.statusCode)

      ? internalResponse.statusCode

      : 503;

    throw new RedemptionError(
      status,

      responseBody?.code ||
        "ACCESS_OFFER_VERIFICATION_FAILED",

      responseBody?.message ||
        "Unable to verify this offer."
    );
  }

  const offer = responseBody.offer;

  // ==========================================================
  // VERIFY EXACT OFFER ID
  // ==========================================================

  if (
    text(offer.accessOfferId) !== offerId ||

    text(offer.offer_key) !== offerId
  ) {
    throw new RedemptionError(
      409,

      "ACCESS_OFFER_ID_MISMATCH",

      "The selected offer could not be verified."
    );
  }

  // ==========================================================
  // VERIFIED DIRECT REDEMPTION REQUIRED
  // ==========================================================

  if (
    responseBody.access?.ready !== true ||

    responseBody.access
      ?.directRedemptionReady !== true ||

    offer.claimable !== true
  ) {
    throw new RedemptionError(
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
    throw new RedemptionError(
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
    const start = Date.parse(startsAt);

    if (
      !Number.isFinite(start) ||
      start > now
    ) {
      throw new RedemptionError(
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
      throw new RedemptionError(
        410,

        "ACCESS_OFFER_EXPIRED",

        "This offer has expired."
      );
    }
  }
}

// ============================================================
// PARTICIPATING LOCATION VALIDATION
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
    throw new RedemptionError(
      400,

      "ACCESS_LOCATION_INVALID",

      "Select a participating location for this offer."
    );
  }
}

// ============================================================
// REDEMPTION TYPE VALIDATION
// ============================================================

function validateRedemptionType({
  offer,
  requestedType,
  config,
}) {
  if (!requestedType) {
    return;
  }

  if (
    !config.types.has(requestedType)
  ) {
    throw new RedemptionError(
      400,

      "ACCESS_REDEMPTION_TYPE_UNAVAILABLE",

      "This redemption method is unavailable."
    );
  }

  const advertisedTypes = Array.isArray(
    offer.redemptionTypes
  )
    ? offer.redemptionTypes
    : [];

  const knownTypes = advertisedTypes
    .map(normalizeType)

    .filter(
      type =>
        SUPPORTED_TYPES.has(type)
    );

  if (
    knownTypes.length &&

    !knownTypes.includes(requestedType)
  ) {
    throw new RedemptionError(
      400,

      "ACCESS_OFFER_METHOD_MISMATCH",

      "Select a redemption method available for this offer."
    );
  }
}

// ============================================================
// BUILD PROVIDER REDEMPTION PATH
// ============================================================

function buildRedemptionPath({
  config,
  offerId,
  memberKey,
}) {
  const path = config.path
    .replaceAll(
      "{offer_key}",
      encodeURIComponent(offerId)
    )

    .replaceAll(
      "{offer_id}",
      encodeURIComponent(offerId)
    )

    .replaceAll(
      "{member_key}",
      encodeURIComponent(memberKey)
    );

  if (
    !path.startsWith("/") ||

    path.startsWith("//") ||

    /[{}\\?#\s\x00-\x1f\x7f]/.test(path) ||

    /%2e|%2f|%5c|%25/i.test(path) ||

    path.split("/").some(
      part =>
        part === "." ||
        part === ".."
    )
  ) {
    throw new RedemptionError(
      503,

      "ACCESS_REDEMPTION_ENDPOINT_INVALID",

      "The redemption endpoint is invalid."
    );
  }

  return path;
}

// ============================================================
// BUILD PROVIDER REDEMPTION PAYLOAD
// ============================================================
//
// REQUEST FIELD NAMES MUST MATCH THE APPROVED ACCESS API
// REDEMPTION DOCUMENTATION.
//
// ============================================================

function buildRedemptionPayload({
  config,
  memberKey,
  offerId,
  locationId,
  requestedType,
}) {
  const payload = Object.create(null);

  payload[config.offerField] =
    offerId;

  payload[config.memberField] =
    memberKey;

  payload[config.organizationField] =
    config.organization;

  payload[config.programField] =
    config.program;

  if (locationId) {
    payload[config.locationField] =
      locationId;
  }

  if (requestedType) {
    payload[config.typeField] =
      requestedType;
  }

  return payload;
}

// ============================================================
// PROVIDER RESPONSE HELPERS
// ============================================================

function getProviderObjects(result) {
  const root = result?.response;

  if (!isObject(root)) {
    return [];
  }

  return [
    root,

    root.data,

    root.redemption,

    root.result,

    root.data?.redemption,

    root.result?.redemption,

    root.data?.result,
  ].filter(isObject);
}

// ============================================================
// VERIFY PROVIDER REDEMPTION RESULT
// ============================================================

function validateProviderResult(result) {
  const status = Number(
    result?.status
  );

  if (
    !Number.isInteger(status) ||

    status < 200 ||

    status >= 300 ||

    status === 202 ||

    result?.success === false ||

    result?.ok === false
  ) {
    return false;
  }

  const objects =
    getProviderObjects(result);

  if (!objects.length) {
    return false;
  }

  const rejectedStatuses = new Set([
    "FAILED",

    "FAILURE",

    "ERROR",

    "DENIED",

    "REJECTED",

    "EXPIRED",

    "INVALID",

    "PENDING",

    "PROCESSING",

    "CANCELLED",

    "CANCELED",

    "UNAUTHORIZED",

    "ALREADY_REDEEMED",
  ]);

  for (const item of objects) {
    if (
      item.success === false ||

      item.ok === false ||

      item.error ||

      (
        Array.isArray(item.errors) &&

        item.errors.length > 0
      ) ||

      (
        isObject(item.errors) &&

        Object.keys(item.errors).length > 0
      ) ||

      rejectedStatuses.has(
        upper(item.status)
      )
    ) {
      return false;
    }
  }

  return true;
}

// ============================================================
// VERIFY RETURNED PROVIDER IDENTITIES WHEN PRESENT
// ============================================================

function returnedIdentityMatches({
  result,
  memberKey,
  offerId,
  config,
}) {
  const objects =
    getProviderObjects(result);

  for (const item of objects) {
    const memberFields = [
      item.member_key,

      item.memberKey,

      item.member_customer_identifier,

      item.memberCustomerIdentifier,

      item[config.memberField],
    ];

    const offerFields = [
      item.offer_id,

      item.offerId,

      item.offer_key,

      item.offerKey,

      item[config.offerField],
    ];

    const organizationFields = [
      item.organization_customer_identifier,

      item[config.organizationField],
    ];

    const programFields = [
      item.program_customer_identifier,

      item[config.programField],
    ];

    const matches = (
      values,
      expected
    ) =>
      values.every(
        value =>
          value === undefined ||

          value === null ||

          text(value) === text(expected)
      );

    if (
      !matches(
        memberFields,
        memberKey
      ) ||

      !matches(
        offerFields,
        offerId
      ) ||

      !matches(
        organizationFields,
        config.organization
      ) ||

      !matches(
        programFields,
        config.program
      )
    ) {
      return false;
    }
  }

  return true;
}

// ============================================================
// NORMALIZE PROVIDER REDEMPTION MATERIAL
// ============================================================
//
// These response aliases must be verified against the official
// Access Development redemption contract before live release.
//
// ============================================================

function normalizeRedemption({
  result,
  offer,
  offerId,
  config,
  requestedType,
}) {
  const objects =
    getProviderObjects(result);

  const root = result.response;

  const redemptionObjects = [
    root?.redemption,

    root?.data?.redemption,

    root?.result?.redemption,
  ].filter(isObject);

  // ==========================================================
  // PROVIDER FIELD READER
  // ==========================================================

  const read = (...fields) => {
    for (const item of objects) {
      for (const field of fields) {
        const value = firstScalar(
          item[field]
        );

        if (value) {
          return value;
        }
      }
    }

    return "";
  };

  // ==========================================================
  // REDEMPTION-SPECIFIC FIELD READER
  // ==========================================================

  const readRedemption = (...fields) => {
    for (const item of redemptionObjects) {
      for (const field of fields) {
        const value = firstScalar(
          item[field]
        );

        if (value) {
          return value;
        }
      }
    }

    return "";
  };

  // ==========================================================
  // REDEMPTION REFERENCE
  // ==========================================================

  const redemptionId = firstScalar(
    read(
      "redemption_id",
      "redemptionId"
    ),

    readRedemption("id")
  ) || null;

  // ==========================================================
  // PROMOTIONAL CODE
  // ==========================================================

  let code = firstScalar(
    read(
      "redemption_code",

      "redemptionCode",

      "promo_code",

      "promoCode",

      "coupon_code",

      "couponCode"
    ),

    readRedemption("code")
  ) || null;

  // ==========================================================
  // BARCODE
  // ==========================================================

  let barcode = firstScalar(
    read(
      "barcode",

      "barcode_value",

      "barcodeValue"
    )
  ) || null;

  const barcodeFormat = firstScalar(
    read(
      "barcode_format",

      "barcodeFormat",

      "barcode_type",

      "barcodeType"
    )
  ) || null;

  // ==========================================================
  // QR CODE
  // ==========================================================

  let qrCode = firstScalar(
    read(
      "qr_code",

      "qrCode",

      "qr_code_data",

      "qrCodeData",

      "qrcode"
    )
  ) || null;

  // ==========================================================
  // MERCHANT REDEMPTION URL
  // ==========================================================

  let redemptionUrl = safeUrl(
    read(
      "redemption_url",

      "redemptionUrl",

      "online_url",

      "onlineUrl",

      "claim_url",

      "claimUrl"
    )
  );

  // ==========================================================
  // ALLOWED REDEMPTION MATERIAL
  // ==========================================================

  const allowed = type =>
    config.types.has(type) &&

    (
      !requestedType ||
      requestedType === type
    );

  if (!allowed("code")) {
    code = null;
  }

  if (!allowed("barcode")) {
    barcode = null;
  }

  if (!allowed("qr_code")) {
    qrCode = null;
  }

  if (!allowed("online_url")) {
    redemptionUrl = null;
  }

  // ==========================================================
  // MATERIAL SIZE VALIDATION
  // ==========================================================

  if (
    (
      code &&
      code.length > 512
    ) ||

    (
      barcode &&
      barcode.length > 2048
    ) ||

    (
      qrCode &&
      qrCode.length > 8192
    )
  ) {
    throw new RedemptionError(
      502,

      "ACCESS_REDEMPTION_MATERIAL_INVALID",

      "The redemption response could not be verified."
    );
  }

  // ==========================================================
  // EXPIRATION VALIDATION
  // ==========================================================

  const rawExpiry = read(
    "expires_at",

    "expiresAt",

    "expiration_date",

    "expirationDate"
  );

  const expiresAt = safeDate(
    rawExpiry ||

    offer.expiresAt ||

    offer.endDate
  );

  if (
    (
      rawExpiry &&
      !expiresAt
    ) ||

    (
      expiresAt &&

      Date.parse(expiresAt) <= Date.now()
    )
  ) {
    throw new RedemptionError(
      502,

      "ACCESS_REDEMPTION_EXPIRED",

      "The redemption material has expired."
    );
  }

  // ==========================================================
  // MERCHANT REDEMPTION INSTRUCTIONS
  // ==========================================================

  const instructions = uniqueStrings([
    read(
      "redemption_instructions",

      "redemptionInstructions",

      "instructions"
    ),

    offer.redemptionInstructions,

    offer.redemption?.instructions,
  ])
    .join("\n\n")
    .slice(0, 8000);

  // ==========================================================
  // AVAILABLE MATERIAL TYPES
  // ==========================================================

  const types = [];

  if (code) {
    types.push("code");
  }

  if (barcode) {
    types.push("barcode");
  }

  if (qrCode) {
    types.push("qr_code");
  }

  if (redemptionUrl) {
    types.push("online_url");
  }

  // ==========================================================
  // FINAL REDEMPTION OBJECT
  // ==========================================================

  return {
    ready:
      types.length > 0,

    status:
      types.length
        ? "issued"
        : "unconfirmed",

    id:
      redemptionId,

    redemptionId,

    offerId,

    offerKey:
      offerId,

    offer_key:
      offerId,

    type:
      types[0] || null,

    types,

    code,

    promoCode:
      code,

    couponCode:
      code,

    barcode,

    barcodeValue:
      barcode,

    barcodeFormat:
      barcode
        ? barcodeFormat
        : null,

    qrCode,

    qrCodeData:
      qrCode,

    redemptionUrl,

    onlineUrl:
      redemptionUrl,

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

    expiresAt,

    issuedAt:
      new Date().toISOString(),
  };
}

// ============================================================
// SUPABASE REDEMPTION HISTORY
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
    const client = await getClient();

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

      provider_response: {
        status:
          providerStatus || null,

        offer_id:
          offerId,

        redemption_id:
          redemption.redemptionId,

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

    const {
      data,
      error,
    } = await client
      .from("access_redemptions")
      .insert(record)
      .select("id")
      .single();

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
// MAIN REDEMPTION HANDLER
// ============================================================

export function createRedeemOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  requestAccess =
    access.accessOffersRequest,

  env = process.env,

} = {}) {
  return async function handler(
    req,
    res
  ) {
    let lockKey = null;

    let submitted = false;

    let offerId = null;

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
        !allowedBrowserOrigin(req, env)
      ) {
        return fail(
          res,

          403,

          "ORIGIN_NOT_ALLOWED",

          "Open Benefits on Card Leo Rewards to redeem this offer."
        );
      }

      // ======================================================
      // READ AND VALIDATE REQUEST
      // ======================================================

      const body = readBody(req);

      validateRequestFields(body);

      offerId = getOfferId(body);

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

        entitlements,

        context,
      } = await authenticateMember({
        req,

        authenticate,

        getClient,
      });

      // ======================================================
      // VERIFY DIRECT REDEMPTION CONFIGURATION
      // ======================================================

      const config =
        getRedemptionConfig(env);

      validateConfig(
        config,
        env
      );

      // ======================================================
      // PREVENT SIMULTANEOUS DUPLICATE REQUESTS
      // ======================================================

      const candidateLock = JSON.stringify([
        member.id,

        offerId,
      ]);

      if (
        activeRedemptions.has(candidateLock)
      ) {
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

      activeRedemptions.add(
        candidateLock
      );

      lockKey = candidateLock;

      // ======================================================
      // VERIFY OFFER AGAINST MEMBER CATALOG
      // ======================================================

      const offer = await findMemberOffer({
        req,

        context,

        offerId,

        getClient,

        requestAccess,

        env,
      });

      // ======================================================
      // OFFER VALIDATION
      // ======================================================

      validateOffer(offer);

      validateLocation(
        offer,

        locationId
      );

      validateRedemptionType({
        offer,

        requestedType,

        config,
      });

      // ======================================================
      // PREPARE ACCESS DEVELOPMENT REQUEST
      // ======================================================

      const path = buildRedemptionPath({
        config,

        offerId,

        memberKey,
      });

      const payload = buildRedemptionPayload({
        config,

        memberKey,

        offerId,

        locationId,

        requestedType,
      });

      // ======================================================
      // SUBMIT REDEMPTION
      //
      // Never automatically retry a redemption mutation.
      // ======================================================

      submitted = true;

      const result = await requestAccess(
        path,

        {
          method:
            config.method,

          body:
            payload,

          timeoutMs:
            config.timeoutMs,
        }
      );

      // ======================================================
      // VERIFY PROVIDER RESULT
      // ======================================================

      if (
        !validateProviderResult(result)
      ) {
        return fail(
          res,

          502,

          "ACCESS_REDEMPTION_NOT_CONFIRMED",

          "Access could not confirm this redemption. Contact Card Leo support before submitting another claim.",

          {
            offerId,

            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // VERIFY RETURNED PROVIDER IDENTITY FIELDS
      // ======================================================

      if (
        !returnedIdentityMatches({
          result,

          memberKey,

          offerId,

          config,
        })
      ) {
        console.error(
          "CARDLEO_ACCESS_REDEMPTION_IDENTITY_MISMATCH"
        );

        return fail(
          res,

          502,

          "ACCESS_REDEMPTION_IDENTITY_MISMATCH",

          "The redemption identity could not be verified. Contact Card Leo support.",

          {
            offerId,

            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // NORMALIZE ISSUED REDEMPTION MATERIAL
      // ======================================================

      const redemption = normalizeRedemption({
        result,

        offer,

        offerId,

        config,

        requestedType,
      });

      // ======================================================
      // REQUIRE USABLE REDEMPTION MATERIAL
      // ======================================================

      if (!redemption.ready) {
        return fail(
          res,

          502,

          "ACCESS_REDEMPTION_MATERIAL_MISSING",

          "The redemption request was received, but no usable redemption material was confirmed. Contact Card Leo support.",

          {
            offerId,

            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // SAVE REDEMPTION HISTORY
      //
      // A history failure must never cause an automatic
      // second redemption request.
      // ======================================================

      const history =
        await saveRedemptionHistory({
          getClient,

          member,

          memberKey,

          offerId,

          redemption,

          providerStatus:
            Number(result.status) ||
            null,
        });

      // ======================================================
      // RETURN DIRECT REDEMPTION TO CARD LEO
      // ======================================================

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

          // ==================================================
          // MEMBER INFORMATION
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
          // VERIFIED OFFER INFORMATION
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
          // REDEMPTION MATERIAL
          // ==================================================

          redemption,

          // ==================================================
          // HISTORY SAVE STATUS
          // ==================================================

          history,

          // ==================================================
          // CARD LEO INTERNAL LINKS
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
      // UNCERTAIN PROVIDER RESULT
      //
      // A timeout or connection failure after submission may
      // mean the provider already received the redemption.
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

            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // SAFE APPLICATION ERRORS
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
      // UNEXPECTED REDEMPTION FAILURE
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
        }
      );

    } finally {
      // ======================================================
      // RELEASE LOCAL REDEMPTION LOCK
      // ======================================================

      if (lockKey !== null) {
        activeRedemptions.delete(
          lockKey
        );
      }
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS EXPORT
// ============================================================

export default createRedeemOfferHandler();