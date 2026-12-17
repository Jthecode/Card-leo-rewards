
/**
 * ============================================================================
 * CARD LEO REWARDS
 * FILE 97 — ACCESS OFFER REDEMPTION API
 * ============================================================================
 *
 * File: api/access/redeem-offer.js
 * Method: POST
 *
 * Supports:
 * - Regular and lifetime founder membership verification.
 * - Member-specific offer verification.
 * - Participating location validation.
 * - In-store Show instructions.
 * - In-store Print instructions.
 * - Call instructions.
 * - Online Link instructions.
 * - Provider-issued coupons, codes, barcodes and QR codes.
 * - Redemption history.
 *
 * Direct redemption requires Access-approved configuration.
 * ============================================================================
 */

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  accessOffersRequest,
  getAccessOffersBaseUrl,
  getAccessOffersEndpointPath,
  extractOfferRows,
  normalizeAccessOffer,
  resolveAccessOffersMemberKey,
  getAccessOffersConfigForDebug,
  getAccessOffersIntegrationStatus,
  normalizeBoolean,
  normalizeString,
} from "../../lib/access-offers.js";

import {
  safeJsonParse,
} from "../../lib/cookies.js";

// ============================================================================
// CONFIGURATION
// ============================================================================

const DEFAULT_TIMEOUT_MS = 25000;
const MAX_TIMEOUT_MS = 60000;
const DEFAULT_REDEMPTION_METHOD = "POST";

// ============================================================================
// API RESPONSES
// ============================================================================

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;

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
  res.setHeader("X-Content-Type-Options", "nosniff");

  return res.end(JSON.stringify(payload));
}

function badRequest(res, message, extra = {}) {
  return sendJson(res, 400, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

function unauthorized(
  res,
  message = "Please sign in to continue."
) {
  return sendJson(res, 401, {
    success: false,
    ok: false,
    message,
  });
}

function forbidden(res, message, extra = {}) {
  return sendJson(res, 403, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

function notFound(res, message, extra = {}) {
  return sendJson(res, 404, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

function conflict(res, message, extra = {}) {
  return sendJson(res, 409, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

function serviceUnavailable(res, message, extra = {}) {
  return sendJson(res, 503, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

function serverError(res, message, extra = {}) {
  return sendJson(res, 500, {
    success: false,
    ok: false,
    message,
    ...extra,
  });
}

// ============================================================================
// GENERAL HELPERS
// ============================================================================

function normalizeEmail(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeLower(value) {
  return normalizeString(value).toLowerCase();
}

function normalizeUpper(value) {
  return normalizeString(value).toUpperCase();
}

function normalizeInteger(value, fallback = 0) {
  const parsed = Number.parseInt(
    String(value ?? ""),
    10
  );

  return Number.isFinite(parsed)
    ? parsed
    : fallback;
}

function isObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (
      value !== undefined &&
      value !== null &&
      normalizeString(value)
    ) {
      return value;
    }
  }

  return "";
}

function safeDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString();
}

function nowIso() {
  return new Date().toISOString();
}

// ============================================================================
// REQUEST BODY
// ============================================================================

function getRequestBody(req) {
  let body = req?.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > 16384) {
      return null;
    }

    body = safeJsonParse(body, null);
  }

  return isObject(body) ? body : null;
}

// ============================================================================
// ENVIRONMENT VARIABLES
// ============================================================================

function getEnv(name, fallback = "") {
  return normalizeString(
    process.env[name] ?? fallback
  );
}

// ============================================================================
// ACCESS REDEMPTION ENDPOINT
// ============================================================================

function getAccessRedemptionEndpointPath() {
  const configured = getEnv(
    "ACCESS_REDEMPTION_ENDPOINT_PATH"
  );

  if (
    !configured ||
    configured === "/" ||
    !configured.startsWith("/") ||
    configured.startsWith("//") ||
    /[\\?#\s]/.test(configured) ||
    configured
      .split("/")
      .some(
        (part) =>
          part === "." || part === ".."
      )
  ) {
    return "";
  }

  return configured;
}

function getAccessRedemptionMethod() {
  const method = normalizeUpper(
    getEnv(
      "ACCESS_REDEMPTION_METHOD",
      DEFAULT_REDEMPTION_METHOD
    )
  );

  return ["POST", "PUT", "PATCH"].includes(method)
    ? method
    : "";
}

function getAccessRedemptionOfferIdField() {
  return getEnv(
    "ACCESS_REDEMPTION_OFFER_ID_FIELD"
  );
}

function getAccessRedemptionMemberIdField() {
  return getEnv(
    "ACCESS_REDEMPTION_MEMBER_ID_FIELD"
  );
}

function getAccessRedemptionProgramField() {
  return (
    getEnv("ACCESS_REDEMPTION_PROGRAM_FIELD") ||
    "program_customer_identifier"
  );
}

function getAccessRedemptionOrganizationField() {
  return (
    getEnv("ACCESS_REDEMPTION_ORGANIZATION_FIELD") ||
    "organization_customer_identifier"
  );
}

// ============================================================================
// VERIFIED ACCESS MEMBERSHIP
// ============================================================================

function isAccessReady(member) {
  const status = normalizeUpper(
    member?.access_member_status
  );

  return ![
    "SUSPEND",
    "SUSPENDED",
    "CLOSED",
    "INACTIVE",
    "DISABLED",
  ].includes(status);
}

// ============================================================================
// MEMBER AUTHENTICATION AND AUTHORIZATION
// ============================================================================

async function authenticateMember(
  req,
  res,
  authenticate,
  getClient
) {
  let context;

  try {
    context = await authenticate(req);
  } catch (error) {
    return {
      member: null,
      response:
        error?.status === 401
          ? unauthorized(
              res,
              "Please sign in to redeem Card Leo benefits."
            )
          : serviceUnavailable(
              res,
              "Unable to verify membership.",
              {
                code: "MEMBER_ACCESS_UNAVAILABLE",
              }
            ),
    };
  }

  const identity = context?.member;
  const entitlement = context?.entitlements;

  if (
    !identity?.id ||
    !entitlement ||
    !["regular", "founder"].includes(
      entitlement.membershipType
    ) ||
    [
      "canAccessPortal",
      "canUseBenefits",
      "membershipActive",
      "isLifetimeFounder",
      "requiresMonthlyPayment",
    ].some(
      (key) =>
        typeof entitlement[key] !== "boolean"
    )
  ) {
    return {
      member: null,
      response: serviceUnavailable(
        res,
        "Unable to verify membership.",
        {
          code: "MEMBER_ACCESS_UNAVAILABLE",
        }
      ),
    };
  }

  const founder =
    entitlement.membershipType === "founder";

  if (
    !entitlement.canAccessPortal ||
    !entitlement.canUseBenefits ||
    !entitlement.membershipActive ||
    (
      founder &&
      !entitlement.isLifetimeFounder
    )
  ) {
    const requiresPayment =
      entitlement.membershipType === "regular" &&
      entitlement.canAccessPortal &&
      entitlement.requiresMonthlyPayment &&
      !entitlement.membershipActive;

    return {
      member: null,
      response: forbidden(
        res,
        "Your membership does not currently allow redemption.",
        {
          requiresPayment,
          requires_payment: requiresPayment,
          redirectTo: founder
            ? "/founders.html"
            : "/login.html?status=payment_required&next=%2Fportal%2Fbenefits.html",
        }
      ),
    };
  }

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
      result.data?.id !== identity.id
    ) {
      throw new Error("Member unavailable");
    }

    member = result.data;
  } catch {
    return {
      member: null,
      response: serviceUnavailable(
        res,
        "Unable to load membership.",
        {
          code: "MEMBER_ACCESS_UNAVAILABLE",
        }
      ),
    };
  }

  // Verify that membership information has not changed.

  const blocked = [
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
  ];

  if (
    [
      "status",
      "payment_status",
      "membership_status",
      "approval_status",
      "account_status",
      "access_member_status",
    ].some(
      (key) =>
        normalizeLower(member[key]) !==
        normalizeLower(identity[key])
    ) ||

    blocked.includes(
      normalizeLower(member.account_status)
    ) ||

    getAccessCustomerIdentifier(member) !==
      getAccessCustomerIdentifier(identity) ||

    getStoredAccessMemberKey(member) !==
      getStoredAccessMemberKey(identity)
  ) {
    return {
      member: null,
      response: serviceUnavailable(
        res,
        "Your membership changed. Please try again.",
        {
          code: "MEMBER_SNAPSHOT_CHANGED",
        }
      ),
    };
  }

  if (!isAccessReady(member)) {
    return {
      member: null,
      response: forbidden(
        res,
        "Your Access Perks membership is suspended or inactive.",
        {
          code: "ACCESS_MEMBER_SUSPENDED",
          syncEndpoint: "/api/access/sync-member",
        }
      ),
    };
  }

  return {
    member,
    response: null,
  };
}

// ============================================================================
// SAFE MEMBER INFORMATION
// ============================================================================

function getAccessCustomerIdentifier(member) {
  return normalizeString(
    member?.access_member_identifier ||
    member?.member_customer_identifier
  );
}

function getStoredAccessMemberKey(member) {
  return resolveAccessOffersMemberKey(member, {
    allowCustomerIdentifier: false,
  });
}

function redemptionUsesProviderKey() {
  return (
    ["member_key", "memberkey"].includes(
      normalizeLower(
        getAccessRedemptionMemberIdField()
      )
    ) ||
    getAccessRedemptionEndpointPath()
      .includes("{member_key}")
  );
}

function sanitizeMember(member) {
  return {
    id: member?.id || null,

    email: normalizeEmail(member?.email),

    fullName:
      normalizeString(member?.full_name) ||
      [
        member?.first_name,
        member?.last_name,
      ]
        .map(normalizeString)
        .filter(Boolean)
        .join(" "),

    accessMemberIdentifier:
      getAccessCustomerIdentifier(member),

    accessMemberStatus:
      normalizeString(
        member?.access_member_status
      ),

    accessPerksReady:
      normalizeBoolean(
        member?.access_perks_ready,
        false
      ),

    accessEligible:
      isAccessReady(member),
  };
}

// ============================================================================
// OFFER IDENTIFIER
// ============================================================================

function getOfferId(body = {}) {
  return safeIdentifier(
    firstNonEmpty(
      body.offer_key,
      body.offerKey,
      body.offer_id,
      body.offerId,
      body.access_offer_id,
      body.accessOfferId,
      body.id
    )
  );
}

// ============================================================================
// BUILD ACCESS REDEMPTION REQUEST
// ============================================================================

function buildRedemptionPayload({
  memberIdentifier,
  memberKey,
  offerId,
  body,
}) {
  const payload = Object.create(null);

  const offerField =
    getAccessRedemptionOfferIdField();

  const memberField =
    getAccessRedemptionMemberIdField();

  const organizationField =
    getAccessRedemptionOrganizationField();

  const programField =
    getAccessRedemptionProgramField();

  payload[offerField] = offerId;

  payload[memberField] =
    ["member_key", "memberkey"].includes(
      normalizeLower(memberField)
    )
      ? memberKey
      : memberIdentifier;

  const organization = getEnv(
    "ACCESS_ORGANIZATION_CUSTOMER_IDENTIFIER",
    "2002479"
  );

  const program = getEnv(
    "ACCESS_PROGRAM_CUSTOMER_IDENTIFIER",
    "200783"
  );

  if (organization) {
    payload[organizationField] = organization;
  }

  if (program) {
    payload[programField] = program;
  }

  // Optional participating location.

  const locationId = safeIdentifier(
    body.location_key ??
    body.locationKey ??
    body.location_id ??
    body.locationId
  );

  if (locationId) {
    payload[
      getEnv(
        "ACCESS_REDEMPTION_LOCATION_ID_FIELD",
        "location_id"
      )
    ] = locationId;
  }

  // Optional provider-supported redemption type.

  const redemptionType = safeIdentifier(
    body.redemption_type ||
    body.redemptionType
  );

  if (redemptionType) {
    payload[
      getEnv(
        "ACCESS_REDEMPTION_TYPE_FIELD",
        "redemption_type"
      )
    ] = redemptionType;
  }

  return payload;
}

// ============================================================================
// UNWRAP ACCESS REDEMPTION RESPONSE
// ============================================================================

function unwrapRedemptionResponse(result) {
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

  if (isObject(response)) {
    return response;
  }

  return {};
}

// ============================================================================
// NORMALIZE PROVIDER-ISSUED REDEMPTION MATERIAL
// ============================================================================

function normalizeRedemptionResult(result, offerId) {
  const data = unwrapRedemptionResponse(result);

  const supported = getSupportedRedemptionTypes();

  // Provider-issued coupon or promotional code.

  const code = supported.has("code")
    ? firstScalar(
        data.code,
        data.coupon_code,
        data.couponCode,
        data.promo_code,
        data.promoCode,
        data.redemption_code,
        data.redemptionCode
      )
    : "";

  // Provider-issued barcode.

  const barcode = supported.has("barcode")
    ? firstScalar(
        data.barcode,
        data.barcode_value,
        data.barcodeValue,
        data.bar_code,
        data.barCode
      )
    : "";

  const barcodeFormat = firstScalar(
    data.barcode_format,
    data.barcodeFormat,
    data.barcode_type,
    data.barcodeType
  );

  // Provider-issued QR image.

  const qrCode = supported.has("qr_code")
    ? firstSafeUrl(
        true,
        data.qr_code,
        data.qrCode,
        data.qr_code_url,
        data.qrCodeUrl,
        data.qrcode,
        data.qrcode_url
      )
    : "";

  // Provider-issued redemption link.

  const redemptionUrl = supported.has("online_url")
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

  // Use File 93's normalization for all four instruction types.

  const display = normalizeAccessOffer({
    redemption: data,
  })?.redemption;

  const instructions = combineInstructions(
    data.instructions,
    data.redemption_instructions,
    data.redemptionInstructions,
    display?.instructions
  );

  const redemptionId = firstScalar(
    data.id,
    data.redemption_id,
    data.redemptionId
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

  const expired =
    Boolean(rawExpiry) &&
    (
      !expiresAt ||
      Date.parse(expiresAt) <= Date.now()
    );

  const providerStatus = normalizeLower(
    firstScalar(
      data.status,
      data.redemption_status,
      data.redemptionStatus
    )
  );

  const blockedStatus = [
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
  ].includes(providerStatus);

  const ready =
    Boolean(
      code ||
      barcode ||
      qrCode ||
      redemptionUrl
    ) &&
    !expired &&
    !blockedStatus;

  return {
    offerId,

    redemptionId: redemptionId || null,

    status: expired
      ? "expired"
      : providerStatus ||
        (ready ? "ready" : "pending"),

    code: ready ? code || null : null,

    barcode: ready ? barcode || null : null,

    barcodeFormat:
      ready ? barcodeFormat || null : null,

    qrCode: ready ? qrCode || null : null,

    redemptionUrl:
      ready ? redemptionUrl || null : null,

    instructions: instructions || null,

    instructionsByType:
      display?.instructionsByType || [],

    expiresAt,

    hasCode: ready && Boolean(code),

    hasBarcode: ready && Boolean(barcode),

    hasQrCode: ready && Boolean(qrCode),

    hasOnlineUrl: ready && Boolean(redemptionUrl),

    ready,
  };
}

// ============================================================================
// OPTIONAL REDEMPTION HISTORY
// ============================================================================

function isMissingTable(error) {
  const code = String(error?.code || "");

  const message = String(
    error?.message || ""
  ).toLowerCase();

  return (
    code === "42P01" ||
    code === "PGRST205" ||
    message.includes("does not exist") ||
    message.includes("could not find")
  );
}

async function saveRedemptionRecord({
  client,
  member,
  offerId,
  redemption,
  accessResponse,
}) {
  const payload = {
    member_id: member.id,

    access_member_identifier:
      getAccessCustomerIdentifier(member) || null,

    access_offer_id: offerId,

    access_redemption_id:
      redemption.redemptionId || null,

    status: redemption.status || "ready",

    redemption_code:
      redemption.code || null,

    barcode_value:
      redemption.barcode || null,

    barcode_format:
      redemption.barcodeFormat || null,

    qr_code_data:
      redemption.qrCode || null,

    redemption_url:
      redemption.redemptionUrl || null,

    instructions:
      redemption.instructions || null,

    expires_at:
      redemption.expiresAt || null,

    provider: "access",

    provider_response: {
      status:
        Number(accessResponse?.status) || null,

      offer_id: offerId,

      redemption_id:
        redemption.redemptionId || null,

      material_issued:
        redemption.ready === true,
    },

    redeemed_at: nowIso(),

    created_at: nowIso(),

    updated_at: nowIso(),
  };

  const { data, error } = await client
    .from("access_redemptions")
    .insert(payload)
    .select("id")
    .single();

  if (!error) {
    return {
      saved: true,
      recordId: data?.id || null,
    };
  }

  if (isMissingTable(error)) {
    return {
      saved: false,
      tableReady: false,
    };
  }

  // Provider issuance remains valid if local history storage fails.

  console.error(
    "Card Leo redemption logging failed",
    {
      code:
        firstScalar(error?.code) || "UNKNOWN",
    }
  );

  return {
    saved: false,
    tableReady: true,
    error: "REDEMPTION_HISTORY_SAVE_FAILED",
  };
}

// ============================================================================
// PROVIDER DIAGNOSTIC REDACTION
// ============================================================================

function redactSensitive(value) {
  if (Array.isArray(value)) {
    return value.map(redactSensitive);
  }

  if (!isObject(value)) {
    return value;
  }

  const output = {};

  for (const [key, item] of Object.entries(value)) {
    const normalized = normalizeLower(key);

    if (
      normalized.includes("authorization") ||
      normalized.includes("secret") ||
      normalized.includes("password") ||
      normalized === "api_token" ||
      normalized === "access_token" ||
      [
        "member_key",
        "memberkey",
        "access_member_key",
        "accessmemberkey"
      ].includes(normalized)
    ) {
      output[key] = "[REDACTED]";
      continue;
    }

    output[key] = redactSensitive(item);
  }

  return output;
}

// ============================================================================
// VALIDATE PROVIDER VALUES
// ============================================================================

function firstScalar(...values) {
  for (const value of values) {
    if (
      typeof value === "string" ||
      typeof value === "number"
    ) {
      const text = String(value).trim();

      if (text) {
        return text;
      }
    }
  }

  return "";
}

function safeIdentifier(value) {
  const text = firstScalar(value);

  return (
    text.length <= 256 &&
    ![".", ".."].includes(text) &&
    !/[\s\x00-\x1f\x7f]/.test(text)
  )
    ? text
    : "";
}

function safeHttpsUrl(value, allowImageData = false) {
  const text = firstScalar(value);

  if (!text) {
    return "";
  }

  if (
    allowImageData &&
    text.length <= 2000000 &&
    /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(text)
  ) {
    return text;
  }

  try {
    const url = new URL(text);

    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password
    )
      ? url.href
      : "";
  } catch {
    return "";
  }
}

function firstSafeUrl(allowImageData, ...values) {
  for (const value of values) {
    const url = safeHttpsUrl(
      value,
      allowImageData
    );

    if (url) {
      return url;
    }
  }

  return "";
}

// ============================================================================
// COMBINE REDEMPTION INSTRUCTIONS
// ============================================================================

function combineInstructions(...values) {
  function read(value) {
    if (Array.isArray(value)) {
      return value
        .map(read)
        .filter(Boolean)
        .join("\n\n");
    }

    if (isObject(value)) {
      return read(
        value.text ||
        value.description ||
        value.content ||
        value.value
      );
    }

    return firstScalar(value);
  }

  return [
    ...new Set(
      values
        .map(read)
        .filter(Boolean)
    ),
  ].join("\n\n");
}

// ============================================================================
// CONFIGURED REDEMPTION MATERIAL TYPES
// ============================================================================

function getSupportedRedemptionTypes() {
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
    getEnv(
      "ACCESS_REDEMPTION_SUPPORTED_TYPES"
    )
      .toLowerCase()
      .split(",")
      .map(
        (type) =>
          Object.hasOwn(
            aliases,
            type.trim()
          )
            ? aliases[type.trim()]
            : ""
      )
      .filter(Boolean)
  );
}

// ============================================================================
// VALIDATE REDEMPTION CONFIGURATION
// ============================================================================

function validateRedemptionConfiguration() {
  if (
    !normalizeBoolean(
      getEnv("ACCESS_REDEMPTION_ENABLED"),
      false
    )
  ) {
    return "ACCESS_REDEMPTION_DISABLED";
  }

  if (
    !getAccessRedemptionEndpointPath() ||
    !getAccessRedemptionMethod()
  ) {
    return "ACCESS_REDEMPTION_ENDPOINT_REQUIRED";
  }

  const fields = [
    getAccessRedemptionOfferIdField(),

    getAccessRedemptionMemberIdField(),

    getAccessRedemptionProgramField(),

    getAccessRedemptionOrganizationField(),

    getEnv(
      "ACCESS_REDEMPTION_LOCATION_ID_FIELD",
      "location_id"
    ),

    getEnv(
      "ACCESS_REDEMPTION_TYPE_FIELD",
      "redemption_type"
    ),
  ];

  if (
    fields.some(
      (field) =>
        !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
    ) ||
    new Set(fields).size !== fields.length
  ) {
    return "ACCESS_REDEMPTION_FIELDS_INVALID";
  }

  if (!getSupportedRedemptionTypes().size) {
    return "ACCESS_REDEMPTION_TYPES_REQUIRED";
  }

  return "";
}

// ============================================================================
// VALIDATE BROWSER REQUEST ORIGIN
// ============================================================================

function isAllowedBrowserRequest(req) {
  const origin = firstScalar(
    req.headers?.origin
  );

  const allowed = new Set([
    "https://cardleorewards.com",
    "https://www.cardleorewards.com",
  ]);

  for (const value of [
    process.env.CARDLEO_SITE_URL,
    process.env.APP_BASE_URL,
  ]) {
    if (!value) {
      continue;
    }

    try {
      const url = new URL(value);

      if (url.protocol === "https:") {
        allowed.add(url.origin);
      }
    } catch {
      // Ignore invalid optional origins.
    }
  }

  if (origin && !allowed.has(origin)) {
    return false;
  }

  const fetchSite = firstScalar(
    req.headers?.["sec-fetch-site"]
  );

  return (
    Boolean(origin) ||
    !fetchSite ||
    ["same-origin", "none"].includes(fetchSite)
  );
}

// ============================================================================
// BUILD APPROVED REDEMPTION PATH
// ============================================================================

function buildAccessRedemptionPath(offerId, memberKey) {
  const path = getAccessRedemptionEndpointPath()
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

  if (/[{}]/.test(path)) {
    throw new Error(
      "Invalid redemption endpoint template."
    );
  }

  const base = new URL(
    getAccessOffersBaseUrl()
  );

  const url = new URL(
    base.origin + path
  );

  if (
    base.protocol !== "https:" ||
    url.origin !== base.origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Invalid redemption endpoint origin."
    );
  }

  return url.pathname;
}

// ============================================================================
// PROVIDER RESPONSE VALIDATION
// ============================================================================

function providerFailed(result) {
  const response = result?.response;
  const data = unwrapRedemptionResponse(result);

  return (
    result?.success === false ||
    result?.ok === false ||

    response?.success === false ||
    response?.ok === false ||

    response?.data?.success === false ||
    response?.data?.ok === false ||

    data?.success === false ||
    data?.ok === false ||

    Boolean(response?.error) ||
    Boolean(response?.data?.error) ||
    Boolean(data?.error) ||

    [
      response,
      response?.data,
      data,
    ].some(
      (value) =>
        Array.isArray(value?.errors) &&
        value.errors.length > 0
    )
  );
}

// ============================================================================
// VERIFY OFFER IN THE MEMBER'S ACCESS CATALOG
// ============================================================================

async function findMemberOffer(
  memberKey,
  offerId,
  timeoutMs,
  requestAccess
) {
  const result = await requestAccess(
    getAccessOffersEndpointPath(),
    {
      method: "GET",

      query: {
        member_key: memberKey,
        offer_key: offerId,
        all_offers: true,
        sanitize_html: true,
        page: 1,
        per_page: 1,
      },

      timeoutMs,
    }
  );

  if (providerFailed(result)) {
    throw new Error(
      "Offer verification failed."
    );
  }

  const offers = extractOfferRows(result)
    .map(
      (row) => normalizeAccessOffer(row)
    )
    .filter(Boolean);

  return offers.find(
    (offer) =>
      offer.accessOfferId === offerId &&
      offer.active !== false
  ) || null;
}

// ============================================================================
// PROVIDER ERROR RESPONSE
// ============================================================================

function providerFailureResponse(
  res,
  error,
  offerId
) {
  const status = Number(error?.status);

  const responseStatus =
    status === 429
      ? 429
      : status === 503
        ? 503
        : status === 504
          ? 504
          : 502;

  return sendJson(
    res,
    responseStatus,
    {
      success: false,
      ok: false,

      code: "ACCESS_REDEMPTION_FAILED",

      offerId,

      message: status === 504
        ? "Access timed out. Check your benefit before trying again."
        : "Access could not complete the redemption request. Please try again later.",
    }
  );
}

// ============================================================================
// MAIN REDEMPTION API HANDLER
// ============================================================================

export function createRedeemOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  requestAccess = accessOffersRequest,
} = {}) {
  return async function handler(req, res) {

    // ========================================================================
    // HTTP METHOD
    // ========================================================================

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

      return sendJson(res, 405, {
        success: false,
        ok: false,
        message: "Method not allowed. Use POST.",
      });
    }

    // ========================================================================
    // VALIDATE BROWSER ORIGIN
    // ========================================================================

    if (!isAllowedBrowserRequest(req)) {
      return forbidden(
        res,
        "This redemption request is not allowed.",
        {
          code: "ORIGIN_NOT_ALLOWED",
        }
      );
    }

    const contentType = firstScalar(
      req.headers?.["content-type"]
    ).toLowerCase();

    if (
      contentType &&
      contentType.split(";")[0].trim() !==
        "application/json"
    ) {
      return sendJson(res, 415, {
        success: false,
        ok: false,
        code: "JSON_REQUIRED",

        message:
          "Send the redemption request as JSON.",
      });
    }

    try {

      // ======================================================================
      // AUTHENTICATE MEMBER
      // ======================================================================

      const {
        member,
        response,
      } = await authenticateMember(
        req,
        res,
        authenticate,
        getClient
      );

      if (!member) {
        return response;
      }

      // ======================================================================
      // VALIDATE REQUEST BODY
      // ======================================================================

      const body = getRequestBody(req);

      if (!body) {
        return badRequest(
          res,
          "A valid JSON object is required.",
          {
            code: "INVALID_REQUEST_BODY",
          }
        );
      }

      const offerId = getOfferId(body);

      if (!offerId) {
        return badRequest(
          res,
          "An Access offer ID is required.",
          {
            code: "ACCESS_OFFER_ID_REQUIRED",

            example: {
              offerId: "ACCESS-OFFER-ID",
            },
          }
        );
      }

      // Provider diagnostic payloads remain private.

      const debug = false;

      // ======================================================================
      // VERIFY ACCESS OFFERS CONFIGURATION
      // ======================================================================

      const offersStatus =
        getAccessOffersIntegrationStatus();

      if (!offersStatus.hasToken) {
        return serviceUnavailable(
          res,
          "Access API token is not configured.",
          {
            code: "ACCESS_TOKEN_REQUIRED",
          }
        );
      }

      // ======================================================================
      // VALIDATE ACCESS ENVIRONMENT
      // ======================================================================

      const expectedHost =
        offersStatus.environment === "production"
          ? "offer.adcrws.com"
          : "offer.adcrws-stage.com";

      let configuredBase;

      try {
        configuredBase = new URL(
          getAccessOffersBaseUrl()
        );
      } catch {
        // Invalid configuration.
      }

      if (
        !configuredBase ||
        configuredBase.protocol !== "https:" ||
        configuredBase.hostname !== expectedHost ||
        configuredBase.port ||
        configuredBase.username ||
        configuredBase.password ||
        configuredBase.search ||
        configuredBase.hash
      ) {
        return serviceUnavailable(
          res,
          "Access Offers host is not configured correctly.",
          {
            code: "ACCESS_OFFERS_CONFIGURATION_REQUIRED",
          }
        );
      }

      // ======================================================================
      // VERIFY REDEMPTION CONFIGURATION
      // ======================================================================

      const configurationError =
        validateRedemptionConfiguration();

      if (configurationError) {
        return serviceUnavailable(
          res,
          "Direct offer redemption is not configured yet.",
          {
            code: configurationError,
          }
        );
      }

      // ======================================================================
      // VERIFY PERMANENT MEMBER IDENTIFIER AND PROVIDER MEMBER KEY
      // ======================================================================

      const accessMemberIdentifier =
        getAccessCustomerIdentifier(member);

      const storedMemberKey =
        getStoredAccessMemberKey(member);

      const keyRequired =
        redemptionUsesProviderKey();

      if (
        !safeIdentifier(accessMemberIdentifier) &&
        !["member_key", "memberkey"].includes(
          normalizeLower(getAccessRedemptionMemberIdField())
        )
      ) {
        return conflict(
          res,
          "Your Access member identifier is missing. Sync your membership before redeeming this offer.",
          {
            code: "ACCESS_MEMBER_IDENTIFIER_REQUIRED",

            syncEndpoint:
              "/api/access/sync-member",
          }
        );
      }

      // ======================================================================
      // Use the actual provider key whenever available.
      // The existing catalog fallback is permitted for
      // a customer-identifier redemption contract.
      // ======================================================================

      if (keyRequired && !safeIdentifier(storedMemberKey)) {
        return conflict(
          res,
          "Your Access member key is missing. Complete Access membership verification before redeeming this offer.",
          {
            code: "ACCESS_MEMBER_KEY_REQUIRED",

            syncEndpoint:
              "/api/access/sync-member",
          }
        );
      }

      const accessMemberKey = safeIdentifier(
        resolveAccessOffersMemberKey(member, {
          allowCustomerIdentifier: !keyRequired,
        })
      );

      if (!accessMemberKey) {
        return conflict(
          res,
          "Your Access membership identity is unavailable.",
          {
            code: "ACCESS_MEMBER_KEY_REQUIRED",

            syncEndpoint:
              "/api/access/sync-member",
          }
        );
      }

      // ======================================================================
      // REQUEST TIMEOUT
      // ======================================================================

      const timeoutMs = Math.min(
        Math.max(
          normalizeInteger(
            getEnv("ACCESS_REDEMPTION_TIMEOUT_MS"),
            DEFAULT_TIMEOUT_MS
          ),
          5000
        ),
        MAX_TIMEOUT_MS
      );

      // ======================================================================
      // VERIFY OFFER
      // ======================================================================

      let offer;

      try {
        offer = await findMemberOffer(
          accessMemberKey,
          offerId,
          timeoutMs,
          requestAccess
        );
      } catch (error) {
        return providerFailureResponse(
          res,
          error,
          offerId
        );
      }

      if (!offer) {
        return notFound(
          res,
          "This offer is not available in your Access catalog.",
          {
            code: "ACCESS_OFFER_NOT_AVAILABLE",

            offerId,
          }
        );
      }

      // ======================================================================
      // VERIFY OFFER DATES
      // ======================================================================

      if (
        (
          offer.expiresAt &&
          Date.parse(offer.expiresAt) <= Date.now()
        ) ||
        (
          offer.startsAt &&
          Date.parse(offer.startsAt) > Date.now()
        )
      ) {
        return conflict(
          res,
          "This offer is not currently available.",
          {
            code: "ACCESS_OFFER_OUTSIDE_VALID_DATES",

            offerId,
          }
        );
      }

      // ======================================================================
      // VERIFY PARTICIPATING LOCATION
      // ======================================================================

      const requestedLocation =
        body.location_key ??
        body.locationKey ??
        body.location_id ??
        body.locationId;

      const locationId =
        safeIdentifier(requestedLocation);

      if (
        requestedLocation !== undefined &&
        (
          !locationId ||
          !offer.locations.some(
            (location) =>
              firstScalar(
                location.id,
                location.location_key,
                location.locationId
              ) === locationId
          )
        )
      ) {
        return badRequest(
          res,
          "Choose a participating location for this offer.",
          {
            code: "ACCESS_LOCATION_NOT_AVAILABLE",

            offerId,
          }
        );
      }

      // ======================================================================
      // VERIFY REQUESTED REDEMPTION TYPE
      // ======================================================================

      const requestedType =
        body.redemption_type ??
        body.redemptionType;

      if (
        requestedType !== undefined &&
        (
          !safeIdentifier(requestedType) ||

          !(offer.redemption?.types || [])
            .includes(
              safeIdentifier(requestedType)
            )
        )
      ) {
        return badRequest(
          res,
          "The redemption type is invalid.",
          {
            code: "INVALID_REDEMPTION_TYPE",
          }
        );
      }

      // ======================================================================
      // BUILD PROVIDER REQUEST
      // ======================================================================

      const redemptionPath =
        buildAccessRedemptionPath(
          offerId,
          accessMemberKey
        );

      const payload = buildRedemptionPayload({
        memberIdentifier: accessMemberIdentifier,

        memberKey: accessMemberKey,

        offerId,

        body,
      });

      // ======================================================================
      // REQUEST REDEMPTION FROM ACCESS
      // ======================================================================

      let accessResult;

      try {
        accessResult = await requestAccess(
          redemptionPath,
          {
            method:
              getAccessRedemptionMethod(),

            body:
              payload,

            timeoutMs,
          }
        );
      } catch (accessError) {
        return providerFailureResponse(
          res,
          accessError,
          offerId
        );
      }

      if (providerFailed(accessResult)) {
        return providerFailureResponse(
          res,
          {},
          offerId
        );
      }

      // ======================================================================
      // VERIFY RETURNED MEMBER AND OFFER
      // ======================================================================

      const returned =
        unwrapRedemptionResponse(accessResult);

      const returnedOfferId = firstScalar(
        returned.offer_key,
        returned.offerKey,
        returned.offer_id,
        returned.offerId
      );

      const returnedMemberKeys = [
        returned.member_key,
        returned.memberKey,
      ].map(
        (value) => firstScalar(value)
      ).filter(Boolean);

      const returnedCustomerIdentifiers = [
        returned.member_customer_identifier,
        returned.memberCustomerIdentifier,
      ].map(
        (value) => firstScalar(value)
      ).filter(Boolean);

      if (
        returnedOfferId &&
        returnedOfferId !== offerId
      ) {
        return providerFailureResponse(
          res,
          {},
          offerId
        );
      }

      if (
        returnedMemberKeys.some(
          (key) => key !== accessMemberKey
        ) ||

        returnedCustomerIdentifiers.some(
          (identifier) =>
            identifier !== accessMemberIdentifier
        )
      ) {
        return conflict(
          res,
          "Access returned a different member identity. Verify your Access membership before trying again.",
          {
            code: "ACCESS_MEMBER_KEY_MISMATCH",

            syncEndpoint:
              "/api/access/sync-member",

            offerId,
          }
        );
      }

      // ======================================================================
      // NORMALIZE REDEMPTION RESULT
      // ======================================================================

      const redemption =
        normalizeRedemptionResult(
          accessResult,
          offerId
        );

      // Combine catalog instructions with latest provider instructions.
      // Preserve instructions for every available redemption method.

      const byType = new Map();

      for (const item of [
        ...(offer.redemption?.instructionsByType || []),
        ...redemption.instructionsByType,
      ]) {
        const previous = byType.get(item.type);

        byType.set(item.type, {
          ...item,

          instructions: combineInstructions(
            previous?.instructions,
            item.instructions
          ),
        });
      }

      redemption.instructionsByType = [
        ...byType.values(),
      ];

      redemption.types =
        offer.redemption?.types || [];

      redemption.instructions =
        combineInstructions(
          redemption.instructions,
          offer.redemption?.instructions
        ) || null;

      // ======================================================================
      // VERIFY USABLE REDEMPTION MATERIAL
      // ======================================================================

      if (!redemption.ready) {
        return conflict(
          res,
          "Access has not returned usable, current redemption material for this offer.",
          {
            code: "ACCESS_REDEMPTION_NOT_READY",

            offerId,

            redemption,

            accessResponse: debug
              ? redactSensitive(
                  accessResult?.response
                )
              : undefined,
          }
        );
      }

      // ======================================================================
      // SAVE MEMBER REDEMPTION HISTORY
      // ======================================================================

      let history;

      try {
        history = await saveRedemptionRecord({
          client:
            await getClient(),

          member,

          offerId,

          redemption,

          accessResponse: {
            status:
              accessResult.status,
          },
        });
      } catch {
        history = {
          saved: false,

          error: "REDEMPTION_HISTORY_SAVE_FAILED",
        };

        console.error(
          "Card Leo redemption history is unavailable."
        );
      }

      // ======================================================================
      // SUCCESS RESPONSE
      // ======================================================================

      return sendJson(res, 200, {
        success: true,

        ok: true,

        message:
          "Your Card Leo benefit is ready to redeem.",

        member:
          sanitizeMember(member),

        offer: {
          id:
            offerId,
        },

        redemption: {
          offerId,

          offer_key:
            offerId,

          ready:
            redemption.ready,

          redemptionId:
            redemption.redemptionId,

          id:
            redemption.redemptionId,

          status:
            redemption.status,

          code:
            redemption.code,

          barcode:
            redemption.barcode,

          barcodeFormat:
            redemption.barcodeFormat,

          qrCode:
            redemption.qrCode,

          redemptionUrl:
            redemption.redemptionUrl,

          instructions:
            redemption.instructions,

          instructionsByType:
            redemption.instructionsByType,

          types:
            redemption.types,

          expiresAt:
            redemption.expiresAt,

          hasCode:
            redemption.hasCode,

          hasBarcode:
            redemption.hasBarcode,

          hasQrCode:
            redemption.hasQrCode,

          hasOnlineUrl:
            redemption.hasOnlineUrl,
        },

        history,

        links: {
          offers:
            "/api/access/offers",

          benefits:
            "/portal/benefits.html",
        },

        access: debug
          ? {
              response:
                redactSensitive(
                  accessResult?.response
                ),

              integration:
                getAccessOffersConfigForDebug(),
            }
          : undefined,

        redeemedAt:
          nowIso(),
      });

    } catch (error) {

      // ======================================================================
      // UNEXPECTED SERVER ERROR
      // ======================================================================

      console.error(
        "Card Leo Access redemption failed",
        {
          code:
            firstScalar(error?.code) ||
            "UNKNOWN",
        }
      );

      return serverError(
        res,
        "Unable to redeem this Card Leo benefit right now.",
        {
          code: "ACCESS_REDEMPTION_ERROR",
        }
      );
    }
  };
}

// ============================================================================
// DEFAULT VERCEL API EXPORT
// ============================================================================

export default createRedeemOfferHandler();