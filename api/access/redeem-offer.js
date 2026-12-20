// api/access/redeem-offer.js
// Card Leo Rewards — Access merchant offer redemption.
// Server-side only.

import {
  getAuthenticatedMember,
} from "../../lib/member-entitlements.js";

import {
  accessOffersRequest,
  getAccessOffersBaseUrl,
  getAccessOffersEndpointPath,
  extractOfferRows,
  normalizeAccessOffer,
  getAccessOffersIntegrationStatus,
} from "../../lib/access-offers.js";

const DEFAULT_TIMEOUT_MS = 25000;
const MAX_TIMEOUT_MS = 60000;

const BLOCKED_ACCESS_STATUSES = new Set([
  "SUSPEND",
  "SUSPENDED",
  "CLOSED",
  "INACTIVE",
  "DISABLED",
  "BLOCKED",
  "BANNED",
]);

function text(value) {
  return typeof value === "string" ||
    typeof value === "number"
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
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);
}

function firstScalar(...values) {
  for (const value of values) {
    const result = text(value);
    if (result) return result;
  }

  return "";
}

function validIdentifier(value) {
  const id = text(value);

  return Boolean(id) &&
    id.length <= 256 &&
    ![".", ".."].includes(id) &&
    !/[\s\x00-\x1f\x7f]/.test(id);
}

function safeUrl(value, allowImageData = false) {
  const input = text(value);

  if (!input) return "";

  if (
    allowImageData &&
    input.length <= 2000000 &&
    /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(input)
  ) {
    return input;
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

    return url.toString();
  } catch {
    return "";
  }
}

function firstSafeUrl(allowImageData, ...values) {
  for (const value of values) {
    const url = safeUrl(value, allowImageData);

    if (url) return url;
  }

  return "";
}

function safeDate(value) {
  if (!value) return null;

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? null
    : date.toISOString();
}

function getEnv(name, fallback = "") {
  return text(process.env[name] ?? fallback);
}

function enabled(value) {
  return ["true", "1", "yes", "on", "enabled"]
    .includes(lower(value));
}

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

  res.setHeader("Vary", "Cookie, Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");

  return res.end(JSON.stringify(payload));
}

function fail(res, status, code, message, extra = {}) {
  return sendJson(res, status, {
    success: false,
    ok: false,
    code,
    message,
    ...extra,
  });
}

// ============================================================
// REQUEST VALIDATION
// ============================================================

function readBody(req) {
  let body = req.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > 16384) {
      return null;
    }

    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }

  return isObject(body) ? body : null;
}

function allowedBrowserOrigin(req) {
  const origin = text(req.headers?.origin);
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
    if (!value) continue;

    try {
      const url = new URL(value);

      if (url.protocol === "https:") {
        allowed.add(url.origin);
      }
    } catch {
      // Ignore invalid optional configuration.
    }
  }

  if (origin) {
    return allowed.has(origin);
  }

  return !fetchSite ||
    fetchSite === "same-origin" ||
    fetchSite === "none";
}

function getOfferId(body) {
  return firstScalar(
    body.offer_key,
    body.offerKey,
    body.offer_id,
    body.offerId,
    body.access_offer_id,
    body.accessOfferId,
    body.id
  );
}

// ============================================================
// MEMBER IDENTITY
// ============================================================

function getCustomerIdentifier(member) {
  const identifiers = [
    member?.access_member_identifier,
    member?.member_customer_identifier,
    member?.memberCustomerIdentifier,
    member?.accessMemberIdentifier,
  ]
    .map(text)
    .filter(Boolean);

  if (new Set(identifiers).size > 1) {
    return "";
  }

  return identifiers[0] || "";
}

function getCanonicalMemberKey(member) {
  const identifier = getCustomerIdentifier(member);

  if (!validIdentifier(identifier)) {
    return "";
  }

  // Austin confirmed member_key must match
  // member_customer_identifier.
  const storedKey = text(member?.access_member_key);

  if (storedKey && storedKey !== identifier) {
    return "";
  }

  return identifier;
}

function safeMember(member) {
  return {
    id: member.id,

    accessMemberIdentifier:
      getCustomerIdentifier(member),

    accessMemberStatus:
      text(member.access_member_status),

    accessPerksReady:
      member.access_perks_ready === true,
  };
}

// ============================================================
// CARD LEO MEMBERSHIP VERIFICATION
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
    return {
      error: error?.status === 401
        ? {
            status: 401,
            code: "AUTHENTICATION_REQUIRED",
            message: "Please sign in to redeem.",
          }
        : {
            status: 503,
            code: "MEMBER_ACCESS_UNAVAILABLE",
            message: "Unable to verify membership.",
          },
    };
  }

  const identity = context?.member;
  const e = context?.entitlements;

  if (
    !identity?.id ||
    !e ||
    !["regular", "founder"].includes(e.membershipType) ||
    [
      "canAccessPortal",
      "canUseBenefits",
      "membershipActive",
      "isLifetimeFounder",
    ].some(key => typeof e[key] !== "boolean")
  ) {
    return {
      error: {
        status: 503,
        code: "MEMBER_ACCESS_UNAVAILABLE",
        message: "Unable to verify membership.",
      },
    };
  }

  if (
    !e.canAccessPortal ||
    !e.canUseBenefits ||
    !e.membershipActive ||
    (
      e.membershipType === "founder" &&
      !e.isLifetimeFounder
    )
  ) {
    return {
      error: {
        status: 403,
        code: "CARDLEO_MEMBERSHIP_NOT_ELIGIBLE",
        message:
          "Your Card Leo membership must be active to redeem.",
      },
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
      error: {
        status: 503,
        code: "MEMBER_ACCESS_UNAVAILABLE",
        message: "Unable to load membership.",
      },
    };
  }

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
  ];

  if (
    fields.some(
      key => text(member[key]) !== text(identity[key])
    )
  ) {
    return {
      error: {
        status: 409,
        code: "MEMBER_SNAPSHOT_CHANGED",
        message:
          "Your membership changed. Refresh and try again.",
      },
    };
  }

  if (
    BLOCKED_ACCESS_STATUSES.has(
      upper(member.access_member_status)
    ) ||
    BLOCKED_ACCESS_STATUSES.has(
      upper(member.account_status)
    )
  ) {
    return {
      error: {
        status: 403,
        code: "ACCESS_MEMBER_SUSPENDED",
        message:
          "Your Access membership is suspended or inactive.",
      },
    };
  }

  const memberKey = getCanonicalMemberKey(member);

  if (!memberKey) {
    return {
      error: {
        status: 409,
        code: "ACCESS_MEMBER_IDENTIFIER_MISMATCH",
        message:
          "Your Access member identifier is missing or inconsistent.",
      },
    };
  }

  // Catalog lookup uses the verified member identifier.
  // A pending local AMT status alone does not establish
  // whether Access has provisioned the member.
  //
  // The provider must still authorize the redemption.

  return {
    member,
    memberKey,
    customerIdentifier: memberKey,
  };
}

// ============================================================
// APPROVED REDEMPTION CONFIGURATION
// ============================================================

function getSupportedTypes() {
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
    getEnv("ACCESS_REDEMPTION_SUPPORTED_TYPES")
      .split(",")
      .map(value => lower(value))
      .map(value =>
        Object.hasOwn(aliases, value)
          ? aliases[value]
          : ""
      )
      .filter(Boolean)
  );
}

function getRedemptionConfig() {
  return {
    enabled: enabled(
      getEnv("ACCESS_REDEMPTION_ENABLED")
    ),

    path: getEnv(
      "ACCESS_REDEMPTION_ENDPOINT_PATH"
    ),

    method: upper(
      getEnv("ACCESS_REDEMPTION_METHOD", "POST")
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

    organization: getEnv(
      "ACCESS_ORGANIZATION_CUSTOMER_IDENTIFIER",
      getEnv("ACCESS_ORGANIZATION_ID", "2002479")
    ),

    program: getEnv(
      "ACCESS_PROGRAM_CUSTOMER_IDENTIFIER",
      getEnv("ACCESS_PROGRAM_ID", "200783")
    ),

    types: getSupportedTypes(),
  };
}

function validateConfig(config) {
  if (!config.enabled) {
    return "ACCESS_REDEMPTION_DISABLED";
  }

  if (
    !config.path ||
    config.path === "/" ||
    !config.path.startsWith("/") ||
    config.path.startsWith("//") ||
    /[\\?#\s]/.test(config.path) ||
    config.path.split("/").some(
      part => [".", ".."].includes(part)
    ) ||
    /[{}]/.test(
      config.path
        .replaceAll("{offer_key}", "")
        .replaceAll("{offer_id}", "")
        .replaceAll("{member_key}", "")
    )
  ) {
    return "ACCESS_REDEMPTION_ENDPOINT_REQUIRED";
  }

  if (!["POST", "PUT", "PATCH"].includes(config.method)) {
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
      field => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)
    ) ||
    new Set(fields).size !== fields.length
  ) {
    return "ACCESS_REDEMPTION_FIELDS_INVALID";
  }

  if (!config.organization || !config.program) {
    return "ACCESS_PROGRAM_CONFIGURATION_REQUIRED";
  }

  if (!config.types.size) {
    return "ACCESS_REDEMPTION_TYPES_REQUIRED";
  }

  return "";
}

function validateOffersHost() {
  try {
    const integration =
      getAccessOffersIntegrationStatus();

    const expectedHost =
      integration.environment === "production"
        ? "offer.adcrws.com"
        : "offer.adcrws-stage.com";

    const url = new URL(
      getAccessOffersBaseUrl()
    );

    return (
      integration.hasToken === true &&
      url.protocol === "https:" &&
      url.hostname === expectedHost &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

function buildRedemptionPath(config, offerId, memberKey) {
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

  const base = new URL(
    getAccessOffersBaseUrl()
  );

  const url = new URL(path, base.origin);

  if (
    url.origin !== base.origin ||
    url.protocol !== "https:" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error("Invalid redemption path");
  }

  return url.pathname;
}

// ============================================================
// MEMBER-SPECIFIC OFFER VERIFICATION
// ============================================================

function providerFailed(result) {
  const response = result?.response;

  const objects = [
    result,
    response,
    response?.data,
    response?.redemption,
    response?.data?.redemption,
  ].filter(isObject);

  return objects.some(item => {
    const status = lower(
      item.status || item.redemption_status
    );

    return (
      item.success === false ||
      item.ok === false ||
      Boolean(item.error) ||
      (
        Array.isArray(item.errors) &&
        item.errors.length > 0
      ) ||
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

function getNormalizedOfferId(offer) {
  return firstScalar(
    offer?.offerKey,
    offer?.offer_key,
    offer?.accessOfferId,
    offer?.offerId,
    offer?.id
  );
}

async function findMemberOffer({
  memberKey,
  offerId,
  timeoutMs,
  requestAccess,
}) {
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
        per_page: 100,
      },

      timeoutMs,
    }
  );

  if (providerFailed(result)) {
    throw new Error("Offer verification failed");
  }

  const rows = extractOfferRows(result);

  if (!Array.isArray(rows)) {
    throw new Error("Invalid catalog response");
  }

  const offers = rows
    .map(row => normalizeAccessOffer(row))
    .filter(Boolean);

  return offers.find(offer => {
    const identifiers = [
      offer.offerKey,
      offer.accessOfferId,
      offer.offerId,
      offer.id,
    ].map(text).filter(Boolean);

    return identifiers.includes(offerId);
  }) || null;
}

function offerIsCurrent(offer) {
  if (!offer || offer.active === false) {
    return false;
  }

  const now = Date.now();

  if (offer.startsAt) {
    const start = Date.parse(offer.startsAt);

    if (!Number.isFinite(start) || start > now) {
      return false;
    }
  }

  if (offer.expiresAt) {
    const end = Date.parse(offer.expiresAt);

    if (!Number.isFinite(end) || end <= now) {
      return false;
    }
  }

  return true;
}

// ============================================================
// LOCATION AND REDEMPTION TYPE
// ============================================================

function getLocationId(body) {
  return firstScalar(
    body.location_key,
    body.locationKey,
    body.location_id,
    body.locationId
  );
}

function locationIsValid(offer, locationId) {
  if (!locationId) return true;

  if (!validIdentifier(locationId)) {
    return false;
  }

  const locations = Array.isArray(offer.locations)
    ? offer.locations
    : [];

  return locations.some(location => {
    const ids = [
      location?.id,
      location?.location_key,
      location?.locationKey,
      location?.locationId,
      location?.location_id,
    ].map(text);

    return ids.includes(locationId);
  });
}

function normalizeType(value) {
  const type = lower(value);

  const aliases = {
    qr: "qr_code",
    qrcode: "qr_code",
    online: "online_url",
    onlineurl: "online_url",
  };

  return aliases[type] || type;
}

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
    payload[config.locationField] = locationId;
  }

  if (redemptionType) {
    payload[config.typeField] = redemptionType;
  }

  return payload;
}

// ============================================================
// PROVIDER RESPONSE
// ============================================================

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

  return isObject(response) ? response : {};
}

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

    return text(value);
  }

  return [
    ...new Set(
      values.map(read).filter(Boolean)
    ),
  ].join("\n\n");
}

function normalizeRedemption({
  result,
  offer,
  offerId,
  supported,
}) {
  const data = unwrapResponse(result);

  const status = lower(
    firstScalar(
      data.status,
      data.redemption_status,
      data.redemptionStatus
    )
  );

  const blocked = [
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
  ].includes(status);

  const rawExpiry = firstScalar(
    data.expires_at,
    data.expiresAt,
    data.expiration_date,
    data.expirationDate,
    data.valid_until
  );

  const expiresAt = safeDate(rawExpiry);

  const expired = Boolean(rawExpiry) && (
    !expiresAt ||
    Date.parse(expiresAt) <= Date.now()
  );

  const code = supported.has("code")
    ? firstScalar(
        data.code,
        data.coupon_code,
        data.couponCode,
        data.promo_code,
        data.redemption_code,
        data.redemptionCode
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
        data.qrcode_url
      )
    : "";

  const redemptionUrl = supported.has("online_url")
    ? firstSafeUrl(
        false,
        data.redemption_url,
        data.redemptionUrl,
        data.claim_url,
        data.online_url,
        data.onlineUrl,
        data.url
      )
    : "";

  const ready = Boolean(
    code || barcode || qrCode || redemptionUrl
  ) && !blocked && !expired;

  const display = normalizeAccessOffer({
    redemption: data,
  })?.redemption;

  return {
    offerId,

    redemptionId: firstScalar(
      data.redemption_id,
      data.redemptionId,
      data.id
    ) || null,

    status: expired
      ? "expired"
      : status || (ready ? "ready" : "pending"),

    ready,

    code: ready ? code || null : null,

    barcode: ready ? barcode || null : null,

    barcodeFormat: ready
      ? firstScalar(
          data.barcode_format,
          data.barcodeFormat,
          data.barcode_type
        ) || null
      : null,

    qrCode: ready ? qrCode || null : null,

    redemptionUrl: ready
      ? redemptionUrl || null
      : null,

    instructions: combineInstructions(
      data.instructions,
      data.redemption_instructions,
      display?.instructions,
      offer.redemption?.instructions
    ) || null,

    instructionsByType:
      offer.redemption?.instructionsByType || [],

    types:
      offer.redemption?.types || [],

    expiresAt,

    hasCode: ready && Boolean(code),

    hasBarcode: ready && Boolean(barcode),

    hasQrCode: ready && Boolean(qrCode),

    hasOnlineUrl: ready && Boolean(redemptionUrl),
  };
}

function returnedIdentityMatches({
  data,
  offerId,
  memberKey,
  customerIdentifier,
}) {
  const offers = [
    data.offer_key,
    data.offerKey,
    data.offer_id,
    data.offerId,
  ].map(text).filter(Boolean);

  const keys = [
    data.member_key,
    data.memberKey,
  ].map(text).filter(Boolean);

  const customers = [
    data.member_customer_identifier,
    data.memberCustomerIdentifier,
  ].map(text).filter(Boolean);

  return (
    offers.every(id => id === offerId) &&
    keys.every(key => key === memberKey) &&
    customers.every(
      id => id === customerIdentifier
    )
  );
}

// ============================================================
// REDEMPTION HISTORY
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

    const { data, error } = await client
      .from("access_redemptions")
      .insert({
        member_id: member.id,

        access_member_identifier:
          getCustomerIdentifier(member),

        access_offer_id: offerId,

        access_redemption_id:
          redemption.redemptionId,

        status: redemption.status,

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

        provider: "access",

        provider_response: {
          status: providerStatus || null,
          offer_id: offerId,
          redemption_id: redemption.redemptionId,
          material_issued: redemption.ready,
        },

        redeemed_at: now,
        created_at: now,
        updated_at: now,
      })
      .select("id")
      .single();

    if (error) {
      return { saved: false };
    }

    return {
      saved: true,
      recordId: data?.id || null,
    };
  } catch {
    return { saved: false };
  }
}

// ============================================================
// PROVIDER ERRORS
// ============================================================

function providerError(res, error, offerId, submitted) {
  const status = Number(error?.status);

  // A timeout after submission may mean issuance occurred.
  // Do not automatically repeat the redemption.
  if (submitted && (
    status === 504 ||
    status >= 500 ||
    !Number.isFinite(status)
  )) {
    return fail(
      res,
      502,
      "ACCESS_REDEMPTION_OUTCOME_UNKNOWN",
      "Access may have received the request. Contact support before retrying.",
      { offerId }
    );
  }

  return fail(
    res,
    status === 429 ? 429 : 502,
    "ACCESS_REDEMPTION_FAILED",
    status === 401 || status === 403
      ? "Access rejected the request. Card Leo support must verify provider authorization."
      : "Access could not complete the request.",
    { offerId }
  );
}

// ============================================================
// MAIN HANDLER
// ============================================================

export function createRedeemOfferHandler({
  authenticate = getAuthenticatedMember,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js"))
      .supabaseAdmin,

  requestAccess = accessOffersRequest,
} = {}) {
  return async function handler(req, res) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

      return fail(
        res,
        405,
        "METHOD_NOT_ALLOWED",
        "Use POST to redeem an offer."
      );
    }

    if (!allowedBrowserOrigin(req)) {
      return fail(
        res,
        403,
        "ORIGIN_NOT_ALLOWED",
        "This request is not allowed."
      );
    }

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

    const body = readBody(req);

    if (!body) {
      return fail(
        res,
        400,
        "INVALID_REQUEST_BODY",
        "A valid JSON object is required."
      );
    }

    const offerId = getOfferId(body);

    if (!validIdentifier(offerId)) {
      return fail(
        res,
        400,
        "ACCESS_OFFER_ID_REQUIRED",
        "A valid Access offer ID is required."
      );
    }

    try {
      const auth = await authenticateMember({
        req,
        authenticate,
        getClient,
      });

      if (auth.error) {
        return fail(
          res,
          auth.error.status,
          auth.error.code,
          auth.error.message
        );
      }

      const {
        member,
        memberKey,
        customerIdentifier,
      } = auth;

      if (!validateOffersHost()) {
        return fail(
          res,
          503,
          "ACCESS_OFFERS_CONFIGURATION_REQUIRED",
          "Access Offers configuration requires review."
        );
      }

      const config = getRedemptionConfig();
      const configError = validateConfig(config);

      if (configError) {
        return fail(
          res,
          503,
          configError,
          "Direct redemption requires Access-approved configuration."
        );
      }

      const timeoutMs = Math.min(
        MAX_TIMEOUT_MS,
        Math.max(
          Number(
            getEnv(
              "ACCESS_REDEMPTION_TIMEOUT_MS",
              String(DEFAULT_TIMEOUT_MS)
            )
          ) || DEFAULT_TIMEOUT_MS,
          5000
        )
      );

      let offer;

      try {
        offer = await findMemberOffer({
          memberKey,
          offerId,
          timeoutMs,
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

      if (!offer || !offerIsCurrent(offer)) {
        return fail(
          res,
          404,
          "ACCESS_OFFER_NOT_AVAILABLE",
          "This offer is unavailable in your catalog.",
          { offerId }
        );
      }

      const locationId = getLocationId(body);

      if (!locationIsValid(offer, locationId)) {
        return fail(
          res,
          400,
          "ACCESS_LOCATION_NOT_AVAILABLE",
          "Choose a participating location.",
          { offerId }
        );
      }

      const requestedType = normalizeType(
        body.redemption_type ||
        body.redemptionType
      );

      if (
        requestedType &&
        !config.types.has(requestedType)
      ) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "This redemption type is not configured."
        );
      }

      const offerTypes = (
        offer.redemption?.types || []
      ).map(normalizeType);

      if (
        requestedType &&
        offerTypes.length &&
        !offerTypes.includes(requestedType)
      ) {
        return fail(
          res,
          400,
          "INVALID_REDEMPTION_TYPE",
          "This offer does not support the requested method."
        );
      }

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

      let accessResult;

      try {
        accessResult = await requestAccess(path, {
          method: config.method,
          body: payload,
          timeoutMs,
        });
      } catch (error) {
        return providerError(
          res,
          error,
          offerId,
          true
        );
      }

      if (providerFailed(accessResult)) {
        return fail(
          res,
          502,
          "ACCESS_REDEMPTION_FAILED",
          "Access rejected the redemption request.",
          { offerId }
        );
      }

      const returned = unwrapResponse(accessResult);

      if (
        !returnedIdentityMatches({
          data: returned,
          offerId,
          memberKey,
          customerIdentifier,
        })
      ) {
        return fail(
          res,
          409,
          "ACCESS_REDEMPTION_IDENTITY_MISMATCH",
          "Access returned a different offer or member identity.",
          { offerId }
        );
      }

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
          "Access has not returned usable redemption material. Check the redemption status before retrying.",
          {
            offerId,
            redemption,
          }
        );
      }

      const history = await saveRedemptionHistory({
        getClient,
        member,
        offerId,
        redemption,
        providerStatus: accessResult.status,
      });

      return sendJson(res, 200, {
        success: true,
        ok: true,

        message:
          "Your Card Leo benefit is ready to redeem.",

        member: safeMember(member),

        offer: {
          id: offerId,
        },

        redemption: {
          ...redemption,
          offer_key: offerId,
          id: redemption.redemptionId,
        },

        history,

        links: {
          offers: "/api/access/offers",
          benefits: "/portal/benefits.html",
        },

        redeemedAt: new Date().toISOString(),
      });
    } catch {
      return fail(
        res,
        503,
        "ACCESS_REDEMPTION_ERROR",
        "Unable to redeem this benefit right now."
      );
    }
  };
}

export default createRedeemOfferHandler();