// api/access/redeem-offer.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT — MEMBER OFFER REDEMPTION
// FILE 5
// ============================================================
//
// Supports:
// - Regular members
// - Lifetime Founders
// - Member-specific Access identities
// - Production and staging Offers API configuration
// - Promotional codes
// - Barcodes
// - QR codes
// - Online redemption links
// - Participating locations
// - Redemption history
//
// Hosted CVT SSO is handled separately by:
// /api/access/sso
//
// ============================================================

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  accessOffersRequest,
  getAccessOffersBaseUrl,
  getAccessOffersEndpointPath,
  getAccessOffersIntegrationStatus,
  getAccessOffersConfigForDebug,
  getOrganizationCustomerIdentifier,
  getProgramCustomerIdentifier,
  extractOfferRows,
  extractPaginationMeta,
  normalizeAccessOffer,
  resolveAccessOffersMemberKey,
} from "../../lib/access-offers.js";

// ============================================================
// CONSTANTS
// ============================================================

const DEFAULT_TIMEOUT_MS = 25000;
const MAX_TIMEOUT_MS = 60000;
const MIN_TIMEOUT_MS = 5000;

const MAX_BODY_BYTES = 16384;

const PRODUCTION_ORGANIZATION_ID = "2002479";
const PRODUCTION_PROGRAM_ID = "200783";

const PRODUCTION_OFFERS_HOST =
  "offer.adcrws.com";

const STAGE_OFFERS_HOST =
  "offer.adcrws-stage.com";

const BLOCKED_ACCESS_STATUSES = new Set([
  "SUSPEND",
  "SUSPENDED",
  "CLOSED",
  "INACTIVE",
  "DISABLED",
  "BLOCKED",
  "BANNED",
  "CANCELLED",
  "CANCELED",
  "TERMINATED",
  "DELETED",
  "EXPIRED",
]);

const BLOCKED_REDEMPTION_STATUSES = new Set([
  "pending",
  "processing",
  "queued",
  "failed",
  "failure",
  "error",
  "denied",
  "rejected",
  "expired",
  "cancelled",
  "canceled",
  "inactive",
  "suspended",
  "used",
  "redeemed",
  "invalid",
  "revoked",
]);

const SUPPORTED_REDEMPTION_TYPES = new Set([
  "code",
  "barcode",
  "qr_code",
  "online_url",
]);

// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {
  return (
    typeof value === "string" ||
    typeof value === "number"
  )
    ? String(value).trim()
    : "";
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
    const result = text(value);

    if (result) {
      return result;
    }
  }

  return "";
}

function getEnv(name, fallback = "") {
  return text(
    process.env[name] ?? fallback
  );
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
  if (
    typeof value !== "string" &&
    !Number.isSafeInteger(value)
  ) {
    return false;
  }

  const id = String(value);

  return (
    Boolean(id) &&
    id.length <= 256 &&
    id !== "." &&
    id !== ".." &&
    !/[\s\x00-\x1f\x7f]/.test(id)
  );
}

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
}

function uniqueStrings(values = []) {
  return Array.from(
    new Set(
      values
        .map(text)
        .filter(Boolean)
    )
  );
}

function createError(
  code,
  message,
  status = 500
) {
  const error = new Error(message);

  error.code = code;
  error.status = status;

  return error;
}

// ============================================================
// SAFE URL VALIDATION
// ============================================================

function safeUrl(
  value,
  allowImageData = false
) {
  const input = text(value);

  if (!input) {
    return "";
  }

  if (
    allowImageData &&
    input.length <= 2000000 &&
    /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(
      input
    )
  ) {
    return input;
  }

  if (
    input.length > 16384 ||
    /[\x00-\x1f\x7f]/.test(input)
  ) {
    return "";
  }

  try {
    const url = new URL(input);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password
    ) {
      return "";
    }

    // Never expose Offers API credentials
    // through a returned redemption link.

    for (const key of url.searchParams.keys()) {
      if (
        [
          "access_token",
          "api_key",
          "apikey",
          "authorization",
        ].includes(lower(key))
      ) {
        return "";
      }
    }

    return url.toString();

  } catch {
    return "";
  }
}

function firstSafeUrl(
  allowImageData,
  ...values
) {
  for (const value of values) {
    const url = safeUrl(
      value,
      allowImageData
    );

    if (url) {
      return url;
    }
  }

  return "";
}

// ============================================================
// RESPONSE HELPERS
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
    "private, no-store, max-age=0, must-revalidate"
  );

  res.setHeader(
    "Pragma",
    "no-cache"
  );

  res.setHeader(
    "Expires",
    "0"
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
      message,
      ...extra,
    }
  );
}

// ============================================================
// REQUEST BODY
// ============================================================

function readBody(req) {
  let body = req.body;

  try {
    if (Buffer.isBuffer(body)) {
      if (body.length > MAX_BODY_BYTES) {
        return null;
      }

      body = body.toString("utf8");
    }

    if (typeof body === "string") {
      if (
        Buffer.byteLength(body, "utf8") >
        MAX_BODY_BYTES
      ) {
        return null;
      }

      body = JSON.parse(body);
    }

    if (!isObject(body)) {
      return null;
    }

    if (
      Buffer.byteLength(
        JSON.stringify(body),
        "utf8"
      ) > MAX_BODY_BYTES
    ) {
      return null;
    }

    return body;

  } catch {
    return null;
  }
}

// ============================================================
// BROWSER ORIGIN VALIDATION
// ============================================================

function allowedBrowserOrigin(req) {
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

  for (const value of [
    getEnv("CARDLEO_SITE_URL"),
    getEnv("APP_BASE_URL"),
  ]) {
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
      // Ignore malformed optional configuration.
    }
  }

  if (origin) {
    return allowed.has(origin);
  }

  return (
    !fetchSite ||
    fetchSite === "same-origin" ||
    fetchSite === "none"
  );
}

// ============================================================
// REQUEST IDENTIFIER VALIDATION
// ============================================================

function resolveRequestIdentifier(
  values,
  required = false
) {
  const supplied = values.filter(
    value =>
      value !== undefined &&
      value !== null &&
      value !== ""
  );

  if (!supplied.length) {
    return required ? null : "";
  }

  if (
    supplied.some(
      value => !validIdentifier(value)
    )
  ) {
    return null;
  }

  const ids = uniqueStrings(supplied);

  if (ids.length !== 1) {
    return null;
  }

  return ids[0];
}

function getOfferId(body) {
  return resolveRequestIdentifier(
    [
      body.offer_key,
      body.offerKey,
      body.offer_id,
      body.offerId,
      body.access_offer_id,
      body.accessOfferId,
      body.id,
    ],
    true
  );
}

function getLocationId(body) {
  return resolveRequestIdentifier([
    body.location_key,
    body.locationKey,
    body.location_id,
    body.locationId,
  ]);
}

// ============================================================
// MEMBER IDENTITY PROTECTION
// ============================================================
//
// Never accept an Access member identity from the browser.
//
// The authenticated Card Leo membership determines which
// Access account is allowed to submit the redemption.
//
// ============================================================

function containsMemberOverride(body) {
  const prohibitedFields = [
    "member_id",
    "memberId",
    "member_key",
    "memberKey",
    "access_member_key",
    "accessMemberKey",
    "access_member_identifier",
    "accessMemberIdentifier",
    "member_customer_identifier",
    "memberCustomerIdentifier",
    "organization_customer_identifier",
    "program_customer_identifier",
    "access_token",
    "api_key",
    "cvt",
    "mcid",
    "ocid",
    "pcid",
  ];

  return prohibitedFields.some(
    field => Object.hasOwn(body, field)
  );
}

function getCustomerIdentifier(member) {
  const identifiers = [
    member?.access_member_identifier,
    member?.member_customer_identifier,
    member?.memberCustomerIdentifier,
    member?.accessMemberIdentifier,
  ].filter(
    value =>
      value !== undefined &&
      value !== null &&
      value !== ""
  );

  if (!identifiers.length) {
    return "";
  }

  if (
    identifiers.some(value =>
      !validIdentifier(value) ||
      String(value).length > 64
    )
  ) {
    return "";
  }

  const unique = new Set(
    identifiers.map(String)
  );

  if (unique.size !== 1) {
    return "";
  }

  return String(identifiers[0]);
}

function getCanonicalMemberKey(member) {
  const customerIdentifier =
    getCustomerIdentifier(member);

  if (!customerIdentifier) {
    return "";
  }

  const resolvedKey =
    resolveAccessOffersMemberKey(
      member,
      {
        allowCustomerIdentifier: true,
      }
    );

  if (
    !resolvedKey ||
    resolvedKey !== customerIdentifier
  ) {
    return "";
  }

  return resolvedKey;
}

function safeMember(member) {
  return {
    id: member.id,

    accessMemberStatus: upper(
      member.access_member_status
    ),

    accessPerksReady:
      member.access_perks_ready === true,
  };
}

// ============================================================
// VERIFY AUTHENTICATED MEMBERSHIP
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
    if (
      Number(error?.status) === 401
    ) {
      throw createError(
        "AUTHENTICATION_REQUIRED",
        "Please sign in to redeem this benefit.",
        401
      );
    }

    if (
      Number(error?.status) === 403
    ) {
      throw createError(
        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
        "Your membership is not eligible to redeem this benefit.",
        403
      );
    }

    throw createError(
      "MEMBER_ACCESS_UNAVAILABLE",
      "Unable to verify your membership.",
      503
    );
  }

  const identity = context?.member;

  const entitlements =
    context?.entitlements;

  if (
    !identity?.id ||
    !entitlements ||
    ![
      "regular",
      "founder",
    ].includes(
      entitlements.membershipType
    )
  ) {
    throw createError(
      "MEMBER_ACCESS_UNAVAILABLE",
      "Unable to verify your membership.",
      503
    );
  }

  const requiredBooleanFields = [
    "canAccessPortal",
    "canUseBenefits",
    "membershipActive",
    "isLifetimeFounder",
  ];

  if (
    requiredBooleanFields.some(
      key =>
        typeof entitlements[key] !== "boolean"
    )
  ) {
    throw createError(
      "MEMBER_ACCESS_UNAVAILABLE",
      "Membership verification is incomplete.",
      503
    );
  }

  if (
    !entitlements.canAccessPortal ||
    !entitlements.canUseBenefits ||
    !entitlements.membershipActive
  ) {
    throw createError(
      "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
      "Your Card Leo membership must be active to redeem.",
      403
    );
  }

  if (
    entitlements.membershipType === "founder" &&
    !entitlements.isLifetimeFounder
  ) {
    throw createError(
      "FOUNDER_MEMBERSHIP_NOT_ACTIVE",
      "Your Founder membership requires verification.",
      403
    );
  }

  // Reload the membership from Supabase immediately
  // before approving a provider request.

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
      !result.data ||
      result.data.id !== identity.id
    ) {
      throw new Error(
        "Member record unavailable."
      );
    }

    member = result.data;

  } catch {
    throw createError(
      "MEMBER_ACCESS_UNAVAILABLE",
      "Unable to load your membership.",
      503
    );
  }

  const snapshotFields = [
    "status",
    "payment_status",
    "membership_status",
    "membership_type",
    "approval_status",
    "account_status",
    "access_member_status",
    "access_member_identifier",
    "member_customer_identifier",
    "access_member_key",
    "access_perks_ready",
    "access_sync_error",
  ];

  for (const field of snapshotFields) {
    const current = member[field] ?? null;
    const authenticated = identity[field] ?? null;

    if (current !== authenticated) {
      throw createError(
        "MEMBER_SNAPSHOT_CHANGED",
        "Your membership changed. Refresh your account and try again.",
        409
      );
    }
  }

  // ==========================================================
  // VERIFY CARD LEO AND ACCESS STATUS
  // ==========================================================

  const accessStatus = upper(
    member.access_member_status
  );

  const accountStatus = upper(
    member.account_status
  );

  const membershipStatus = upper(
    member.membership_status
  );

  const memberStatus = upper(
    member.status
  );

  if (
    BLOCKED_ACCESS_STATUSES.has(accessStatus) ||
    BLOCKED_ACCESS_STATUSES.has(accountStatus) ||
    BLOCKED_ACCESS_STATUSES.has(membershipStatus) ||
    BLOCKED_ACCESS_STATUSES.has(memberStatus)
  ) {
    throw createError(
      "ACCESS_MEMBER_SUSPENDED",
      "Your membership is suspended or inactive.",
      403
    );
  }

  const customerIdentifier =
    getCustomerIdentifier(member);

  if (!customerIdentifier) {
    throw createError(
      "ACCESS_MEMBER_IDENTIFIER_MISSING",
      "Your Card Leo account is missing its Access membership identity.",
      409
    );
  }

  const memberKey =
    getCanonicalMemberKey(member);

  if (!memberKey) {
    throw createError(
      "ACCESS_MEMBER_IDENTIFIER_MISMATCH",
      "Your Access membership identifiers require verification.",
      409
    );
  }

  if (accessStatus !== "OPEN") {
    throw createError(
      "ACCESS_MEMBER_NOT_OPEN",
      "Your Access Perks enrollment requires confirmation.",
      409
    );
  }

  if (member.access_perks_ready !== true) {
    throw createError(
      "ACCESS_PERKS_NOT_READY",
      "Your Access Perks membership is still being activated.",
      409
    );
  }

  if (
    member.access_sync_error != null &&
    member.access_sync_error !== ""
  ) {
    throw createError(
      "ACCESS_MEMBER_SYNC_REQUIRED",
      "Your Access membership requires synchronization.",
      409
    );
  }

  return {
    member,
    memberKey,
    customerIdentifier,
    entitlements,
  };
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

function getSupportedTypes() {
  const configured = getEnv(
    "ACCESS_REDEMPTION_SUPPORTED_TYPES"
  );

  return new Set(
    configured
      .split(",")
      .map(normalizeType)
      .filter(type =>
        SUPPORTED_REDEMPTION_TYPES.has(type)
      )
  );
}

// ============================================================
// REDEMPTION ENVIRONMENT CONFIGURATION
// ============================================================

function getRedemptionConfig() {
  return {
    enabled: enabled(
      getEnv("ACCESS_REDEMPTION_ENABLED")
    ),

    path: getEnv(
      "ACCESS_REDEMPTION_ENDPOINT_PATH"
    ),

    method: upper(
      getEnv(
        "ACCESS_REDEMPTION_METHOD",
        "POST"
      )
    ),

    offerField: getEnv(
      "ACCESS_REDEMPTION_OFFER_ID_FIELD"
    ),

    memberField: getEnv(
      "ACCESS_REDEMPTION_MEMBER_ID_FIELD"
    ),

    organizationField: getEnv(
      "ACCESS_REDEMPTION_ORGANIZATION_FIELD",
      "organization_customer_identifier"
    ),

    programField: getEnv(
      "ACCESS_REDEMPTION_PROGRAM_FIELD",
      "program_customer_identifier"
    ),

    locationField: getEnv(
      "ACCESS_REDEMPTION_LOCATION_ID_FIELD",
      "location_id"
    ),

    typeField: getEnv(
      "ACCESS_REDEMPTION_TYPE_FIELD",
      "redemption_type"
    ),

    organization:
      getOrganizationCustomerIdentifier(),

    program:
      getProgramCustomerIdentifier(),

    types: getSupportedTypes(),

    timeoutMs: Math.min(
      MAX_TIMEOUT_MS,

      Math.max(
        Number(
          getEnv(
            "ACCESS_REDEMPTION_TIMEOUT_MS",
            String(DEFAULT_TIMEOUT_MS)
          )
        ) || DEFAULT_TIMEOUT_MS,

        MIN_TIMEOUT_MS
      )
    ),
  };
}

// ============================================================
// REDEMPTION CONFIGURATION VALIDATION
// ============================================================

function validateConfig(config) {
  if (!config.enabled) {
    return "ACCESS_REDEMPTION_DISABLED";
  }

  if (
    !config.path ||
    config.path === "/" ||
    !config.path.startsWith("/") ||
    config.path.startsWith("//") ||
    /[\\?#\s\x00-\x1f\x7f]/.test(config.path)
  ) {
    return "ACCESS_REDEMPTION_ENDPOINT_REQUIRED";
  }

  const template = config.path
    .replaceAll("{offer_key}", "")
    .replaceAll("{offer_id}", "")
    .replaceAll("{member_key}", "");

  if (
    /[{}]/.test(template) ||
    /%2e|%2f|%5c/i.test(template) ||
    template.split("/").some(
      part => [".", ".."].includes(part)
    )
  ) {
    return "ACCESS_REDEMPTION_ENDPOINT_INVALID";
  }

  if (
    ![
      "POST",
      "PUT",
      "PATCH",
    ].includes(config.method)
  ) {
    return "ACCESS_REDEMPTION_METHOD_INVALID";
  }

  const fields = [
    config.offerField,
    config.memberField,
    config.organizationField,
    config.programField,
    config.locationField,
    config.typeField,
  ];

  if (
    fields.some(
      field =>
        !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) ||
        [
          "constructor",
          "prototype",
          "__proto__",
          "access_token",
        ].includes(lower(field))
    )
  ) {
    return "ACCESS_REDEMPTION_FIELDS_INVALID";
  }

  if (
    new Set(fields).size !== fields.length
  ) {
    return "ACCESS_REDEMPTION_FIELDS_INVALID";
  }

  if (
    !config.organization ||
    !config.program
  ) {
    return "ACCESS_PROGRAM_CONFIGURATION_REQUIRED";
  }

  if (!config.types.size) {
    return "ACCESS_REDEMPTION_TYPES_REQUIRED";
  }

  return "";
}

// ============================================================
// VERIFY ACCESS OFFERS HOST
// ============================================================

function validateOffersHost() {
  try {
    const integration =
      getAccessOffersIntegrationStatus();

    if (
      !integration?.configured ||
      !integration.hasToken ||
      !integration.hasEndpoint
    ) {
      return false;
    }

    const production =
      integration.environment === "production";

    const expectedHost = production
      ? PRODUCTION_OFFERS_HOST
      : STAGE_OFFERS_HOST;

    const url = new URL(
      getAccessOffersBaseUrl()
    );

    if (
      url.protocol !== "https:" ||
      url.hostname !== expectedHost ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/"
    ) {
      return false;
    }

    if (production) {
      if (
        getOrganizationCustomerIdentifier() !==
        PRODUCTION_ORGANIZATION_ID
      ) {
        return false;
      }

      if (
        getProgramCustomerIdentifier() !==
        PRODUCTION_PROGRAM_ID
      ) {
        return false;
      }
    }

    // Prevent a Vercel preview deployment from
    // submitting real production claims.

    const deployment = lower(
      getEnv("VERCEL_ENV")
    );

    if (
      production &&
      deployment &&
      deployment !== "production"
    ) {
      return false;
    }

    return true;

  } catch {
    return false;
  }
}

// ============================================================
// BUILD PROVIDER REDEMPTION PATH
// ============================================================

function buildRedemptionPath(
  config,
  offerId,
  memberKey
) {
  if (
    !validIdentifier(offerId) ||
    !validIdentifier(memberKey)
  ) {
    throw createError(
      "ACCESS_REDEMPTION_IDENTIFIER_INVALID",
      "Invalid redemption identity.",
      400
    );
  }

  const path = config.path
    .replaceAll(
      "{offer_key}",
      () => encodeURIComponent(offerId)
    )
    .replaceAll(
      "{offer_id}",
      () => encodeURIComponent(offerId)
    )
    .replaceAll(
      "{member_key}",
      () => encodeURIComponent(memberKey)
    );

  const base = new URL(
    getAccessOffersBaseUrl()
  );

  const url = new URL(
    path,
    base.origin
  );

  if (
    url.origin !== base.origin ||
    url.protocol !== "https:" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/")
  ) {
    throw createError(
      "ACCESS_REDEMPTION_ENDPOINT_INVALID",
      "Invalid Access redemption endpoint.",
      503
    );
  }

  return url.pathname;
}

// ============================================================
// PROVIDER RESPONSE HELPERS
// ============================================================

function providerObjects(result) {
  const response = result?.response;

  return [
    result,
    response,
    response?.data,
    response?.redemption,
    response?.data?.redemption,
  ].filter(isObject);
}

function providerFailed(result) {
  const objects = providerObjects(result);

  function hasError(value) {
    if (Array.isArray(value)) {
      return value.length > 0;
    }

    if (isObject(value)) {
      return Object.keys(value).length > 0;
    }

    return Boolean(value);
  }

  return objects.some(item => {
    const status = lower(
      firstScalar(
        item.redemption_status,
        item.redemptionStatus,
        item.status
      )
    );

    return (
      item.success === false ||
      item.ok === false ||
      hasError(item.error) ||
      hasError(item.errors) ||
      [
        "failed",
        "failure",
        "error",
        "rejected",
        "denied",
      ].includes(status)
    );
  });
}

function unwrapResponse(result) {
  const response = result?.response;

  if (isObject(response?.redemption)) {
    return response.redemption;
  }

  if (isObject(response?.data?.redemption)) {
    return response.data.redemption;
  }

  if (isObject(response?.data)) {
    return response.data;
  }

  return isObject(response)
    ? response
    : {};
}

// ============================================================
// VERIFY PROVIDER-RETURNED IDENTITY
// ============================================================

function returnedIdentityMatches({
  result,
  offerId,
  memberKey,
  customerIdentifier,
}) {
  const objects = providerObjects(result);

  for (const data of objects) {
    const offers = [
      data.offer_key,
      data.offerKey,
      data.offer_id,
      data.offerId,
      data.offer?.offer_key,
      data.offer?.offerKey,
    ];

    const keys = [
      data.member_key,
      data.memberKey,
      data.member?.member_key,
      data.member?.memberKey,
    ];

    const customers = [
      data.member_customer_identifier,
      data.memberCustomerIdentifier,
      data.member?.member_customer_identifier,
      data.member?.memberCustomerIdentifier,
    ];

    const supplied = value =>
      value !== undefined &&
      value !== null &&
      value !== "";

    if (
      offers.filter(supplied).some(
        value =>
          !validIdentifier(value) ||
          String(value) !== offerId
      )
    ) {
      return false;
    }

    if (
      keys.filter(supplied).some(
        value =>
          !validIdentifier(value) ||
          String(value) !== memberKey
      )
    ) {
      return false;
    }

    if (
      customers.filter(supplied).some(
        value =>
          !validIdentifier(value) ||
          String(value) !== customerIdentifier
      )
    ) {
      return false;
    }

    const organization = firstScalar(
      data.organization_customer_identifier,
      data.organizationCustomerIdentifier
    );

    const program = firstScalar(
      data.program_customer_identifier,
      data.programCustomerIdentifier
    );

    if (
      organization &&
      organization !==
        getOrganizationCustomerIdentifier()
    ) {
      return false;
    }

    if (
      program &&
      program !== getProgramCustomerIdentifier()
    ) {
      return false;
    }
  }

  return true;
}

// ============================================================
// VERIFY MEMBER-SPECIFIC OFFER
// ============================================================

async function findMemberOffer({
  memberKey,
  offerId,
  timeoutMs,
  requestAccess,
}) {
  const endpoint =
    getAccessOffersEndpointPath();

  const settings =
    getAccessOffersConfigForDebug();

  const pagination =
    settings.pagination || {};

  const pageParam =
    pagination.pageParam || "page";

  const pageSizeParam =
    pagination.pageSizeParam || "per_page";

  const cursorParam =
    pagination.cursorParam || "cursor";

  const maxPages = Math.min(
    Number(settings.maxPages) || 100,
    100
  );

  const pageSize = Math.min(
    Number(settings.pageSize) || 100,
    100
  );

  let page = 1;
  let cursor = "";

  const seenPages = new Set();
  const seenCursors = new Set();

  const deadline = Date.now() + timeoutMs;

  for (
    let attempt = 0;
    attempt < maxPages;
    attempt += 1
  ) {
    const remaining = deadline - Date.now();

    if (remaining < 1000) {
      throw createError(
        "ACCESS_OFFER_VERIFICATION_TIMEOUT",
        "Offer verification timed out.",
        504
      );
    }

    const query = {
      member_key: memberKey,
      offer_key: offerId,
      all_offers: true,
      sanitize_html: true,
      [pageSizeParam]: pageSize,
    };

    if (cursor) {
      if (seenCursors.has(cursor)) {
        break;
      }

      seenCursors.add(cursor);

      query[cursorParam] = cursor;

    } else {
      if (seenPages.has(page)) {
        break;
      }

      seenPages.add(page);

      query[pageParam] = page;
    }

    const result = await requestAccess(
      endpoint,
      {
        method: "GET",
        query,
        timeoutMs: remaining,
      }
    );

    if (providerFailed(result)) {
      throw createError(
        "ACCESS_OFFER_VERIFICATION_FAILED",
        "Access could not verify this offer.",
        502
      );
    }

    const rows = extractOfferRows(result);

    if (!Array.isArray(rows)) {
      throw createError(
        "ACCESS_CATALOG_INVALID",
        "Access returned an invalid offer catalog.",
        502
      );
    }

    for (const row of rows) {
      const offer = normalizeAccessOffer(row);

      if (!offer) {
        continue;
      }

      // An automatically generated display ID must
      // never authorize an actual redemption.

      const providerId = firstScalar(
        offer.accessOfferId,
        offer.offerKey,
        offer.offer_key
      );

      if (
        providerId &&
        providerId === offerId
      ) {
        return offer;
      }
    }

    const meta = extractPaginationMeta(
      result
    );

    if (
      !rows.length ||
      meta.hasMore === false
    ) {
      return null;
    }

    if (meta.nextCursor) {
      cursor = meta.nextCursor;
      continue;
    }

    if (meta.nextPage) {
      page = meta.nextPage;
      cursor = "";
      continue;
    }

    if (
      meta.page &&
      meta.totalPages
    ) {
      if (meta.page >= meta.totalPages) {
        return null;
      }

      page = meta.page + 1;
      cursor = "";
      continue;
    }

    if (
      rows.length < pageSize &&
      meta.hasMore !== true
    ) {
      return null;
    }

    page += 1;
    cursor = "";
  }

  throw createError(
    "ACCESS_CATALOG_VERIFICATION_INCOMPLETE",
    "Unable to finish verifying the offer catalog.",
    503
  );
}

// ============================================================
// OFFER AVAILABILITY
// ============================================================

function offerIsCurrent(offer) {
  if (
    !offer ||
    offer.active === false
  ) {
    return false;
  }

  if (
    [
      "inactive",
      "expired",
      "disabled",
      "closed",
      "deleted",
      "suspended",
    ].includes(lower(offer.status))
  ) {
    return false;
  }

  const now = Date.now();

  if (offer.startsAt) {
    const start = Date.parse(
      offer.startsAt
    );

    if (
      !Number.isFinite(start) ||
      start > now
    ) {
      return false;
    }
  }

  if (offer.expiresAt) {
    const end = Date.parse(
      offer.expiresAt
    );

    if (
      !Number.isFinite(end) ||
      end <= now
    ) {
      return false;
    }
  }

  return true;
}

// ============================================================
// LOCATION VERIFICATION
// ============================================================

function locationIsValid(
  offer,
  locationId
) {
  if (locationId === null) {
    return false;
  }

  if (!locationId) {
    return true;
  }

  if (!validIdentifier(locationId)) {
    return false;
  }

  const locations = Array.isArray(
    offer.locations
  )
    ? offer.locations
    : [];

  return locations.some(location => {
    const ids = [
      location?.id,
      location?.location_key,
      location?.locationKey,
      location?.locationId,
      location?.location_id,
    ]
      .map(text)
      .filter(Boolean);

    return ids.includes(locationId);
  });
}

// ============================================================
// BUILD REDEMPTION REQUEST PAYLOAD
// ============================================================

function buildRedemptionPayload({
  config,
  offerId,
  memberKey,
  locationId,
  redemptionType,
}) {
  const payload = Object.create(null);

  payload[config.offerField] = offerId;

  payload[config.memberField] = memberKey;

  payload[config.organizationField] =
    config.organization;

  payload[config.programField] =
    config.program;

  if (locationId) {
    payload[config.locationField] =
      locationId;
  }

  if (redemptionType) {
    payload[config.typeField] =
      redemptionType;
  }

  return payload;
}

// ============================================================
// COMBINE REDEMPTION INSTRUCTIONS
// ============================================================

function combineInstructions(...values) {
  function read(value, depth = 0) {
    if (depth > 10) {
      return "";
    }

    if (Array.isArray(value)) {
      return value
        .map(item => read(item, depth + 1))
        .filter(Boolean)
        .join("\n\n");
    }

    if (isObject(value)) {
      return read(
        value.text ||
        value.description ||
        value.content ||
        value.value ||
        value.instructions ||
        value.display_instructions,
        depth + 1
      );
    }

    return text(value);
  }

  return [
    ...new Set(
      values
        .map(value => read(value))
        .filter(Boolean)
    ),
  ].join("\n\n");
}

// ============================================================
// NORMALIZE PROVIDER REDEMPTION
// ============================================================

function normalizeRedemption({
  result,
  offer,
  offerId,
  supported,
}) {
  const data = unwrapResponse(result);

  const status = lower(
    firstScalar(
      data.redemption_status,
      data.redemptionStatus,
      data.status,
      result?.response?.redemption_status,
      result?.response?.data?.redemption_status
    )
  );

  const blocked = providerObjects(result).some(
    item => {
      const statuses = [
        item.status,
        item.redemption_status,
        item.redemptionStatus,
      ].map(lower);

      return statuses.some(value =>
        BLOCKED_REDEMPTION_STATUSES.has(value)
      );
    }
  );

  const rawExpiry = firstScalar(
    data.expires_at,
    data.expiresAt,
    data.expiration_date,
    data.expirationDate,
    data.valid_until,
    data.validUntil
  );

  const expiresAt = safeDate(rawExpiry);

  const expired = Boolean(rawExpiry) && (
    !expiresAt ||
    Date.parse(expiresAt) <= Date.now()
  );

  const code = supported.has("code")
    ? firstScalar(
        data.coupon_code,
        data.couponCode,
        data.promo_code,
        data.promoCode,
        data.redemption_code,
        data.redemptionCode,
        data.code
      )
    : "";

  const barcode = supported.has("barcode")
    ? firstScalar(
        data.barcode,
        data.barcode_value,
        data.barcodeValue,
        data.bar_code
      )
    : "";

  const qrCode = supported.has("qr_code")
    ? firstSafeUrl(
        true,
        data.qr_code,
        data.qrCode,
        data.qr_code_url,
        data.qrCodeUrl,
        data.qrcode_url
      )
    : "";

  const redemptionUrl = supported.has(
    "online_url"
  )
    ? firstSafeUrl(
        false,
        data.redemption_url,
        data.redemptionUrl,
        data.claim_url,
        data.claimUrl,
        data.online_url,
        data.onlineUrl,
        data.url
      )
    : "";

  const ready = Boolean(
    code ||
    barcode ||
    qrCode ||
    redemptionUrl
  ) &&
    !blocked &&
    !expired &&
    Number(result?.status) !== 202;

  const display = normalizeAccessOffer({
    redemption: data,
  })?.redemption;

  const instructions = combineInstructions(
    data.instructions,
    data.redemption_instructions,
    data.redemptionInstructions,
    data.display_instructions,
    data.displayInstructions,
    display?.instructions,
    offer.redemption?.instructions
  );

  const instructionsByType =
    display?.instructionsByType?.length
      ? display.instructionsByType
      : offer.redemption?.instructionsByType || [];

  return {
    offerId,

    redemptionId: firstScalar(
      data.redemption_id,
      data.redemptionId,
      data.id
    ) || null,

    status: expired
      ? "expired"
      : status || (
          ready ? "ready" : "pending"
        ),

    ready,

    code: ready
      ? code || null
      : null,

    barcode: ready
      ? barcode || null
      : null,

    barcodeFormat: ready
      ? firstScalar(
          data.barcode_format,
          data.barcodeFormat,
          data.barcode_type,
          data.barcodeType
        ) || null
      : null,

    qrCode: ready
      ? qrCode || null
      : null,

    redemptionUrl: ready
      ? redemptionUrl || null
      : null,

    instructions: ready
      ? instructions || null
      : null,

    instructionsByType: ready
      ? instructionsByType
      : [],

    types: offer.redemption?.types || [],

    expiresAt,

    hasCode:
      ready && Boolean(code),

    hasBarcode:
      ready && Boolean(barcode),

    hasQrCode:
      ready && Boolean(qrCode),

    hasOnlineUrl:
      ready && Boolean(redemptionUrl),
  };
}

// ============================================================
// SAVE MEMBER REDEMPTION HISTORY
// ============================================================

async function saveRedemptionHistory({
  getClient,
  member,
  offerId,
  redemption,
  providerStatus,
}) {
  try {
    const client = await getClient();

    const now = new Date().toISOString();

    const record = {
      member_id: member.id,

      access_member_identifier:
        getCustomerIdentifier(member),

      access_offer_id: offerId,

      access_redemption_id:
        redemption.redemptionId,

      status: redemption.status,

      redemption_code: redemption.code,

      barcode_value: redemption.barcode,

      barcode_format: redemption.barcodeFormat,

      qr_code_data: redemption.qrCode,

      redemption_url:
        redemption.redemptionUrl,

      instructions:
        redemption.instructions,

      expires_at:
        redemption.expiresAt,

      provider: "access",

      provider_response: {
        status: providerStatus || null,

        offer_id: offerId,

        redemption_id:
          redemption.redemptionId,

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

    if (error) {
      console.error(
        "CARDLEO_ACCESS_HISTORY_SAVE_FAILED",
        {
          code: text(error.code) || "DATABASE_ERROR",
        }
      );

      return {
        saved: false,
        recordId: null,
      };
    }

    return {
      saved: true,
      recordId: data?.id || null,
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
// PROVIDER ERROR HANDLING
// ============================================================

function providerError(
  res,
  error,
  offerId,
  submitted
) {
  const status = Number(error?.status);

  if (
    submitted &&
    (
      status === 408 ||
      status === 504 ||
      status >= 500 ||
      !Number.isFinite(status)
    )
  ) {
    return fail(
      res,
      502,
      "ACCESS_REDEMPTION_OUTCOME_UNKNOWN",
      "Access may have received your request. Contact Card Leo support before submitting another claim.",
      {
        offerId,
        retryAllowed: false,
      }
    );
  }

  if (status === 429) {
    return fail(
      res,
      429,
      "ACCESS_REDEMPTION_RATE_LIMITED",
      "Access is receiving too many requests. Please wait before trying again.",
      {
        offerId,
      }
    );
  }

  if (
    status === 401 ||
    status === 403
  ) {
    return fail(
      res,
      502,
      "ACCESS_PROVIDER_AUTHORIZATION_FAILED",
      "Access rejected the request. Card Leo support must verify the provider configuration.",
      {
        offerId,
      }
    );
  }

  if (
    !submitted &&
    status === 404
  ) {
    return fail(
      res,
      404,
      "ACCESS_OFFER_NOT_AVAILABLE",
      "This offer is unavailable in your current catalog.",
      {
        offerId,
      }
    );
  }

  if (
    !submitted &&
    (
      status === 503 ||
      status === 504
    )
  ) {
    return fail(
      res,
      status,
      "ACCESS_OFFER_VERIFICATION_FAILED",
      "Access could not finish verifying this offer.",
      {
        offerId,
      }
    );
  }

  return fail(
    res,
    502,
    "ACCESS_REDEMPTION_FAILED",
    "Access could not complete this request.",
    {
      offerId,
    }
  );
}

// ============================================================
// IN-PROCESS DUPLICATE REQUEST PROTECTION
// ============================================================
//
// Prevent simultaneous duplicate submissions within the
// same running server instance.
//
// Cross-instance protection requires persistent database
// locking or provider-supported idempotency.
//
// ============================================================

const activeRedemptions = new Set();

// ============================================================
// CREATE REDEMPTION HANDLER
// ============================================================

export function createRedeemOfferHandler({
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
    // ========================================================
    // REQUEST METHOD
    // ========================================================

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

    // ========================================================
    // REQUEST ORIGIN
    // ========================================================

    if (!allowedBrowserOrigin(req)) {
      return fail(
        res,
        403,
        "ORIGIN_NOT_ALLOWED",
        "This request is not allowed."
      );
    }

    // ========================================================
    // CONTENT TYPE
    // ========================================================

    const contentType = lower(
      req.headers?.["content-type"]
    ).split(";")[0].trim();

    if (contentType !== "application/json") {
      return fail(
        res,
        415,
        "JSON_REQUIRED",
        "Send the request as JSON."
      );
    }

    // ========================================================
    // REQUEST BODY
    // ========================================================

    const body = readBody(req);

    if (!body) {
      return fail(
        res,
        400,
        "INVALID_REQUEST_BODY",
        "A valid JSON object is required."
      );
    }

    if (containsMemberOverride(body)) {
      return fail(
        res,
        400,
        "MEMBER_OVERRIDE_NOT_ALLOWED",
        "Member identity is determined by your signed-in account."
      );
    }

    const offerId = getOfferId(body);

    if (!offerId) {
      return fail(
        res,
        400,
        "ACCESS_OFFER_ID_REQUIRED",
        "A valid and consistent Access offer ID is required."
      );
    }

    const locationId = getLocationId(body);

    if (locationId === null) {
      return fail(
        res,
        400,
        "ACCESS_LOCATION_INVALID",
        "A valid participating location is required."
      );
    }

    let lockKey = null;
    let submitted = false;

    try {
      // ======================================================
      // AUTHENTICATE CARD LEO MEMBER
      // ======================================================

      const {
        member,
        memberKey,
        customerIdentifier,
        entitlements,
      } = await authenticateMember({
        req,
        authenticate,
        getClient,
      });

      // ======================================================
      // VERIFY ACCESS PRODUCTION CONFIGURATION
      // ======================================================

      if (!validateOffersHost()) {
        return fail(
          res,
          503,
          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",
          "Access Offers configuration requires review."
        );
      }

      const config = getRedemptionConfig();

      const configError = validateConfig(
        config
      );

      if (configError) {
        return fail(
          res,
          503,
          configError,
          "Direct redemption requires Access-approved configuration.",
          {
            offerId,

            links: {
              benefits: "/portal/benefits.html",
              accessPerks: "/api/access/sso",
            },
          }
        );
      }

      // ======================================================
      // VALIDATE REQUESTED REDEMPTION METHOD
      // ======================================================

      const suppliedTypes = [
        body.redemption_type,
        body.redemptionType,
      ].filter(
        value =>
          value !== undefined &&
          value !== null &&
          value !== ""
      );

      if (
        suppliedTypes.some(
          value => typeof value !== "string"
        )
      ) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "Invalid redemption method."
        );
      }

      const requestedTypes = new Set(
        suppliedTypes.map(normalizeType)
      );

      if (requestedTypes.size > 1) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "Conflicting redemption methods were supplied."
        );
      }

      const requestedType =
        [...requestedTypes][0] || "";

      if (
        requestedType &&
        !config.types.has(requestedType)
      ) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "This redemption method is not configured."
        );
      }

      // ======================================================
      // PREVENT SIMULTANEOUS DUPLICATE CLAIMS
      // ======================================================

      const candidateLockKey = JSON.stringify([
        member.id,
        offerId,
      ]);

      if (
        activeRedemptions.has(candidateLockKey)
      ) {
        return fail(
          res,
          409,
          "ACCESS_REDEMPTION_IN_PROGRESS",
          "This benefit is already being processed.",
          {
            offerId,
            retryAllowed: false,
          }
        );
      }

      activeRedemptions.add(candidateLockKey);

      lockKey = candidateLockKey;

      // ======================================================
      // VERIFY OFFER IN THIS MEMBER'S CATALOG
      // ======================================================

      let offer;

      try {
        offer = await findMemberOffer({
          memberKey,
          offerId,
          timeoutMs: config.timeoutMs,
          requestAccess,
        });

      } catch (error) {
        return providerError(
          res,
          error,
          offerId,
          false
        );
      }

      if (
        !offer ||
        !offerIsCurrent(offer)
      ) {
        return fail(
          res,
          404,
          "ACCESS_OFFER_NOT_AVAILABLE",
          "This offer is unavailable in your current benefits catalog.",
          {
            offerId,
          }
        );
      }

      // ======================================================
      // VERIFY PARTICIPATING LOCATION
      // ======================================================

      if (
        !locationIsValid(
          offer,
          locationId
        )
      ) {
        return fail(
          res,
          400,
          "ACCESS_LOCATION_NOT_AVAILABLE",
          "Choose a participating location for this offer.",
          {
            offerId,
          }
        );
      }

      // ======================================================
      // VERIFY OFFER REDEMPTION METHOD
      // ======================================================

      const offerTypes = (
        offer.redemption?.types || []
      )
        .map(normalizeType)
        .filter(type =>
          SUPPORTED_REDEMPTION_TYPES.has(type)
        );

      if (
        requestedType &&
        offerTypes.length &&
        !offerTypes.includes(requestedType)
      ) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "This offer does not support the requested redemption method.",
          {
            offerId,
          }
        );
      }

      // ======================================================
      // BUILD ACCESS REDEMPTION REQUEST
      // ======================================================

      const path = buildRedemptionPath(
        config,
        offerId,
        memberKey
      );

      const payload = buildRedemptionPayload({
        config,
        offerId,
        memberKey,
        locationId,
        redemptionType: requestedType,
      });

      // ======================================================
      // SUBMIT REDEMPTION TO ACCESS
      // ======================================================

      let accessResult;

      try {
        submitted = true;

        accessResult = await requestAccess(
          path,

          {
            method: config.method,

            body: payload,

            timeoutMs: config.timeoutMs,
          }
        );

      } catch (error) {
        return providerError(
          res,
          error,
          offerId,
          true
        );
      }

      // ======================================================
      // VALIDATE PROVIDER RESPONSE
      // ======================================================

      if (
        !accessResult ||
        !isObject(accessResult.response) ||
        providerFailed(accessResult)
      ) {
        return fail(
          res,
          502,
          "ACCESS_REDEMPTION_FAILED",
          "Access did not confirm this redemption.",
          {
            offerId,
            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // VERIFY RETURNED MEMBER AND OFFER
      // ======================================================

      if (
        !returnedIdentityMatches({
          result: accessResult,
          offerId,
          memberKey,
          customerIdentifier,
        })
      ) {
        return fail(
          res,
          409,
          "ACCESS_REDEMPTION_IDENTITY_MISMATCH",
          "Access returned a different offer or membership identity. Contact Card Leo support.",
          {
            offerId,
            retryAllowed: false,
          }
        );
      }

      // ======================================================
      // EXTRACT USABLE REDEMPTION MATERIAL
      // ======================================================

      const redemption = normalizeRedemption({
        result: accessResult,
        offer,
        offerId,
        supported: config.types,
      });

      if (!redemption.ready) {
        return fail(
          res,
          409,
          "ACCESS_REDEMPTION_NOT_READY",
          "Access has not returned usable redemption material. Check the redemption status before submitting another claim.",
          {
            offerId,

            retryAllowed: false,

            redemption: {
              offerId,

              redemptionId:
                redemption.redemptionId,

              status:
                redemption.status,

              ready: false,

              expiresAt:
                redemption.expiresAt,

              hasCode: false,
              hasBarcode: false,
              hasQrCode: false,
              hasOnlineUrl: false,
            },
          }
        );
      }

      // ======================================================
      // SAVE MEMBER-SPECIFIC REDEMPTION HISTORY
      // ======================================================

      const history = await saveRedemptionHistory({
        getClient,
        member,
        offerId,
        redemption,
        providerStatus: accessResult.status,
      });

      // ======================================================
      // SUCCESSFUL REDEMPTION
      // ======================================================

      return sendJson(
        res,
        200,

        {
          success: true,
          ok: true,

          message:
            "Your Card Leo benefit is ready to redeem.",

          member: {
            ...safeMember(member),

            membershipType:
              entitlements.membershipType,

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

          redemption: {
            ...redemption,

            offer_key: offerId,

            offerKey: offerId,

            id: redemption.redemptionId,
          },

          history,

          links: {
            offers: "/api/access/offers",

            benefits: "/portal/benefits.html",

            accessPerks: "/api/access/sso",
          },

          redeemedAt:
            new Date().toISOString(),
        }
      );

    } catch (error) {
      // Ensure a provider request with an uncertain
      // outcome is never automatically repeated.

      if (submitted) {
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

      const safeErrorCodes = new Set([
        "AUTHENTICATION_REQUIRED",
        "MEMBER_ACCESS_UNAVAILABLE",
        "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
        "FOUNDER_MEMBERSHIP_NOT_ACTIVE",
        "MEMBER_SNAPSHOT_CHANGED",
        "ACCESS_MEMBER_SUSPENDED",
        "ACCESS_MEMBER_IDENTIFIER_MISSING",
        "ACCESS_MEMBER_IDENTIFIER_MISMATCH",
        "ACCESS_MEMBER_NOT_OPEN",
        "ACCESS_PERKS_NOT_READY",
        "ACCESS_MEMBER_SYNC_REQUIRED",
        "ACCESS_REDEMPTION_IDENTIFIER_INVALID",
        "ACCESS_REDEMPTION_ENDPOINT_INVALID",
      ]);

      if (
        safeErrorCodes.has(error?.code)
      ) {
        return fail(
          res,
          Number(error.status) || 503,
          error.code,
          error.message,
          {
            offerId,
          }
        );
      }

      console.error(
        "CARDLEO_ACCESS_REDEMPTION_ERROR",
        {
          code: "UNEXPECTED_REDEMPTION_ERROR",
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
      if (lockKey !== null) {
        activeRedemptions.delete(lockKey);
      }
    }
  };
}

// ============================================================
// DEFAULT VERCEL SERVERLESS HANDLER
// ============================================================

export default createRedeemOfferHandler();