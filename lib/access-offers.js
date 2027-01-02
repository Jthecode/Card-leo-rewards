// lib/access-offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT OFFERS AND REDEMPTION SERVICE
// Version 2027-01-02.3
// ============================================================
//
// Required companion file:
//
// lib/access-catalog.js
//
// Responsibilities:
//
// - Preserve existing catalog functionality.
// - Resolve authorized redemption endpoints.
// - Retrieve supported redemption methods.
// - Verify remaining offer uses.
// - Retrieve authorized redemption materials.
// - Provide sanitized Vercel diagnostics.
// - Protect Access Development credentials.
//
// ============================================================


// ============================================================
// PRESERVE EXISTING CATALOG EXPORTS
// ============================================================

export * from "./access-catalog.js";

import catalog, {
  getAccessOffersEnvironment,
  getAccessOffersToken,
  validateAccessOffersConfiguration,
} from "./access-catalog.js";


// ============================================================
// SERVICE CONFIGURATION
// ============================================================

const SERVICE_VERSION = "2027-01-02.3";

const REQUEST_TIMEOUT_MS = 12000;

const LOG_PREFIX = "CARDLEO_ACCESS_REDEMPTION";


// ============================================================
// DEFAULT ACCESS DEVELOPMENT ENDPOINTS
// ============================================================

const DEFAULT_ENDPOINTS = Object.freeze({

  stage: Object.freeze({

    redemption:
      "https://redeem-stage.adcrws.com",

    usage:
      "https://offer-stage.adcrws.com",

  }),

  production: Object.freeze({

    redemption:
      "https://redeem.adcrws.com",

    usage:
      "https://offer.adcrws.com",

  }),

});


// ============================================================
// APPROVED HOSTNAME ALLOWLIST
// ============================================================
//
// Alternative staging names are configurable candidates.
// Their availability must be confirmed by Access Development.
//
// Never automatically send credentials to an unknown hostname.
// Never automatically switch between stage and production.
//
// ============================================================

const ALLOWED_HOSTS = Object.freeze({

  stage: Object.freeze({

    redemption: Object.freeze([
      "redeem-stage.adcrws.com",
      "redeem.adcrws-stage.com",
    ]),

    usage: Object.freeze([
      "offer-stage.adcrws.com",
      "offer.adcrws-stage.com",
    ]),

  }),

  production: Object.freeze({

    redemption: Object.freeze([
      "redeem.adcrws.com",
    ]),

    usage: Object.freeze([
      "offer.adcrws.com",
    ]),

  }),

});


// ============================================================
// SUPPORTED REDEMPTION METHODS
// ============================================================

const SUPPORTED_METHODS = Object.freeze([
  "link",
  "instore",
  "instore_print",
  "call",
]);

const METHOD_ALIASES = new Map([

  ["link", "link"],

  ["online", "link"],

  ["online_link", "link"],

  ["online_url", "link"],

  ["instore", "instore"],

  ["in_store", "instore"],

  ["instore_show", "instore"],

  ["instore_print", "instore_print"],

  ["in_store_print", "instore_print"],

  ["print", "instore_print"],

  ["call", "call"],

  ["phone", "call"],

  ["phone_call", "call"],

]);


// ============================================================
// SAFE ERROR HANDLING
// ============================================================

function fail(
  code,
  status = 502,
  metadata = {}
) {

  const error = new Error(code);

  error.name = "AccessRedemptionError";

  error.code = code;

  error.status = status;

  error.providerStatus =
    metadata.providerStatus ?? null;

  error.action =
    metadata.action ?? null;

  error.retryAfterSeconds =
    metadata.retryAfterSeconds ?? null;

  throw error;

}


// ============================================================
// GENERAL HELPERS
// ============================================================

function text(value) {

  return String(value ?? "").trim();

}

function isObject(value) {

  return (

    value !== null &&

    typeof value === "object" &&

    !Array.isArray(value)

  );

}

function field(
  value,
  maxLength = 256
) {

  if (

    typeof value !== "string" ||

    !value.trim() ||

    value.length > maxLength ||

    /[\x00-\x1f\x7f]/.test(value)

  ) {

    fail(
      "INVALID_REDEMPTION_FIELD",
      400
    );

  }

  return value.trim();

}


// ============================================================
// SAFE VERCEL DIAGNOSTICS
// ============================================================
//
// Never log provider URLs containing query parameters.
//
// Never log:
//
// - API tokens
// - Member identifiers
// - Names
// - Email addresses
// - Coupon codes
// - Authentication headers
// - Raw provider response bodies
//
// ============================================================

function diagnostic(
  event,
  details = {}
) {

  console.error(

    `${LOG_PREFIX}_${event}`,

    {

      version: SERVICE_VERSION,

      environment:
        details.environment ?? null,

      action:
        details.action ?? null,

      method:
        details.method ?? null,

      hostname:
        details.hostname ?? null,

      status:
        details.status ?? null,

      code:
        details.code ?? null,

      durationMs:
        details.durationMs ?? null,

      responseType:
        details.responseType ?? null,

      responseCategory:
        details.responseCategory ?? null,

      retryAfterSeconds:
        details.retryAfterSeconds ?? null,

      networkReason:
        details.networkReason ?? null,

      hasLinks:
        details.hasLinks ?? null,

      hasDetails:
        details.hasDetails ?? null,

      hasUsesRemaining:
        details.hasUsesRemaining ?? null,

      hasMessage:
        details.hasMessage ?? null,

    }

  );

}

function debug(
  event,
  details = {}
) {

  if (
    process.env.ACCESS_REDEMPTION_DIAGNOSTICS
      !== "true"
  ) {
    return;
  }

  console.info(

    `${LOG_PREFIX}_${event}`,

    {

      version: SERVICE_VERSION,

      ...details,

    }

  );

}


// ============================================================
// RESOLVE AND VALIDATE PROVIDER ENDPOINT
// ============================================================

function resolveEndpoint(
  environment,
  type
) {

  if (
    !["stage", "production"].includes(environment)
  ) {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  if (
    !["redemption", "usage"].includes(type)
  ) {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  const configured =

    type === "redemption"

      ? process.env.ACCESS_REDEMPTION_BASE_URL

      : process.env.ACCESS_USAGE_BASE_URL;

  const fallback =
    DEFAULT_ENDPOINTS[environment][type];

  const value =
    text(configured) || fallback;

  let url;

  try {

    url = new URL(value);

  } catch {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  const allowed =
    ALLOWED_HOSTS[environment][type];

  if (

    url.protocol !== "https:" ||

    url.username ||

    url.password ||

    url.port ||

    url.search ||

    url.hash ||

    url.pathname !== "/" ||

    !allowed.includes(
      url.hostname.toLowerCase()
    )

  ) {

    diagnostic(
      "INVALID_ENDPOINT_CONFIGURATION",
      {

        environment,

        action: type,

        code:
          "ACCESS_ENDPOINT_NOT_APPROVED",

      }
    );

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  return url.origin;

}


// ============================================================
// RESOLVE PROVIDER ENDPOINTS
// ============================================================

function getEndpoints(environment) {

  return {

    redemption:
      resolveEndpoint(
        environment,
        "redemption"
      ),

    usage:
      resolveEndpoint(
        environment,
        "usage"
      ),

  };

}


// ============================================================
// VALIDATE OFFER KEY
// ============================================================

function validateOfferKey(value) {

  const key = field(value);

  if (
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(key)
  ) {

    fail(
      "INVALID_OFFER_KEY",
      400
    );

  }

  return key;

}


// ============================================================
// REDEMPTION METHOD NORMALIZATION
// ============================================================

export function normalizeRedeemMethod(value) {

  if (typeof value !== "string") {
    return null;
  }

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  return METHOD_ALIASES.get(
    normalized
  ) || null;

}


// ============================================================
// REDEMPTION CONFIGURATION STATUS
// ============================================================

export function getRedemptionStatus() {

  const enabled =
    process.env.ACCESS_REDEMPTION_ENABLED
      === "true";

  let environment = null;

  let configured = false;

  let endpointsValid = false;

  let tokenConfigured = false;

  try {

    environment =
      getAccessOffersEnvironment();

    configured =
      validateAccessOffersConfiguration()
        ?.valid === true;

    const token =
      getAccessOffersToken();

    tokenConfigured = Boolean(

      typeof token === "string" &&

      token.trim() &&

      !/[\x00-\x1f\x7f]/.test(token)

    );

    if (
      ["stage", "production"].includes(environment)
    ) {

      getEndpoints(environment);

      endpointsValid = true;

    }

  } catch {

    diagnostic(
      "CONFIGURATION_ERROR",
      {

        code:
          "ACCESS_CONFIGURATION_VALIDATION_FAILED",

      }
    );

  }

  const allowedEnvironment =

    environment === "stage" ||

    (

      environment === "production" &&

      process.env.VERCEL_ENV === "production"

    );

  return {

    environment,

    enabled,

    configured,

    ready: Boolean(

      enabled &&

      configured &&

      endpointsValid &&

      tokenConfigured &&

      allowedEnvironment

    ),

    methods: [
      ...SUPPORTED_METHODS,
    ],

  };

}


// ============================================================
// REQUIRE VALID CONFIGURATION
// ============================================================

function requireConfiguration() {

  const status =
    getRedemptionStatus();

  if (!status.enabled) {

    fail(
      "ACCESS_REDEMPTION_DISABLED",
      503
    );

  }

  if (!status.ready) {

    diagnostic(
      "NOT_READY",
      {

        environment:
          status.environment,

        code:
          "ACCESS_REDEMPTION_NOT_READY",

      }
    );

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  const endpoints =
    getEndpoints(status.environment);

  const token =
    getAccessOffersToken();

  if (

    typeof token !== "string" ||

    !token.trim() ||

    /[\x00-\x1f\x7f]/.test(token)

  ) {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  return {

    environment:
      status.environment,

    endpoints,

    token:
      token.trim(),

  };

}


// ============================================================
// NETWORK ERROR CLASSIFICATION
// ============================================================

function getNetworkReason(error) {

  if (

    error?.name === "TimeoutError" ||

    error?.name === "AbortError"

  ) {
    return "TIMEOUT";
  }

  const code =
    error?.cause?.code ??
    error?.code;

  switch (code) {

    case "ENOTFOUND":
      return "DNS_NOT_FOUND";

    case "EAI_AGAIN":
      return "DNS_TEMPORARY_FAILURE";

    case "ECONNREFUSED":
      return "CONNECTION_REFUSED";

    case "ECONNRESET":
      return "CONNECTION_RESET";

    case "ETIMEDOUT":
      return "TIMEOUT";

    case "UND_ERR_CONNECT_TIMEOUT":
      return "CONNECTION_TIMEOUT";

    case "UND_ERR_HEADERS_TIMEOUT":
      return "HEADERS_TIMEOUT";

    case "CERT_HAS_EXPIRED":
      return "CERTIFICATE_EXPIRED";

    case "ERR_TLS_CERT_ALTNAME_INVALID":
      return "TLS_HOSTNAME_MISMATCH";

    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return "CERTIFICATE_VALIDATION_FAILED";

    default:
      return "NETWORK_FAILURE";

  }

}


// ============================================================
// SAFE RESPONSE CONTENT TYPE
// ============================================================

function getResponseType(response) {

  const type =
    response.headers
      .get("content-type")
      ?.toLowerCase() || "";

  if (type.includes("json")) {
    return "JSON";
  }

  if (type.includes("html")) {
    return "HTML";
  }

  if (type.includes("text/plain")) {
    return "TEXT";
  }

  return "OTHER";

}


// ============================================================
// PROVIDER RETRY-AFTER INFORMATION
// ============================================================
//
// Used for diagnostics only.
// This module never automatically repeats a coupon claim.
//
// ============================================================

function getRetryAfterSeconds(response) {

  const value =
    response.headers.get("retry-after");

  if (!value) {
    return null;
  }

  if (/^\d+$/.test(value.trim())) {

    const seconds = Number(value.trim());

    return Number.isSafeInteger(seconds)
      ? seconds
      : null;

  }

  const date = Date.parse(value);

  if (!Number.isFinite(date)) {
    return null;
  }

  return Math.max(
    0,
    Math.ceil((date - Date.now()) / 1000)
  );

}


// ============================================================
// CLASSIFY PROVIDER ERROR RESPONSES
// ============================================================
//
// Only return predefined categories.
// Never log the original provider response.
//
// ============================================================

async function classifyErrorResponse(
  response
) {

  let reader;

  try {

    if (!response.body) {
      return "EMPTY_RESPONSE";
    }

    reader = response.body.getReader();

    const decoder = new TextDecoder();

    let sample = "";

    let bytesRead = 0;

    const limit = 4096;

    while (bytesRead < limit) {

      const { done, value } =
        await reader.read();

      if (done) {
        break;
      }

      if (!value) {
        continue;
      }

      const chunk =
        value.subarray(
          0,
          limit - bytesRead
        );

      bytesRead += chunk.byteLength;

      sample += decoder.decode(
        chunk,
        { stream: true }
      );

    }

    sample += decoder.decode();

    const body =
      sample.toLowerCase();

    if (!body.trim()) {
      return "EMPTY_RESPONSE";
    }

    if (
      body.includes("no healthy upstream")
    ) {
      return "NO_HEALTHY_UPSTREAM";
    }

    if (
      body.includes("upstream connect error")
    ) {
      return "UPSTREAM_CONNECTION_ERROR";
    }

    if (
      body.includes("service unavailable")
    ) {
      return "SERVICE_UNAVAILABLE";
    }

    if (
      body.includes("maintenance")
    ) {
      return "PROVIDER_MAINTENANCE";
    }

    if (
      body.includes("invalid token") ||
      body.includes("invalid access token")
    ) {
      return "TOKEN_REJECTED";
    }

    if (
      body.includes("unauthorized")
    ) {
      return "AUTHORIZATION_REQUIRED";
    }

    if (
      body.includes("forbidden")
    ) {
      return "ACCESS_FORBIDDEN";
    }

    if (
      body.includes("too many requests")
    ) {
      return "RATE_LIMITED";
    }

    if (
      body.includes("not found")
    ) {
      return "RESOURCE_NOT_FOUND";
    }

    if (
      body.includes("bad gateway")
    ) {
      return "BAD_GATEWAY";
    }

    if (
      body.includes("gateway timeout")
    ) {
      return "GATEWAY_TIMEOUT";
    }

    return "UNCLASSIFIED_PROVIDER_RESPONSE";

  } catch {

    return "RESPONSE_READ_FAILED";

  } finally {

    if (reader) {

      try {

        await reader.cancel();

      } catch {

        // No additional provider request is made.

      }

    }

  }

}


// ============================================================
// SAFE RESPONSE STRUCTURE DIAGNOSTICS
// ============================================================

function describeResponse(data) {

  if (!isObject(data)) {

    return {

      hasLinks: false,

      hasDetails: false,

      hasUsesRemaining: false,

      hasMessage: false,

    };

  }

  return {

    hasLinks:
      Array.isArray(data.links),

    hasDetails:
      isObject(data.details),

    hasUsesRemaining:
      Object.prototype.hasOwnProperty.call(
        data,
        "uses_remaining"
      ),

    hasMessage:
      typeof data.message === "string",

  };

}


// ============================================================
// VERIFY PROVIDER RESPONSE
// ============================================================

function providerRejected(data) {

  if (!isObject(data)) {
    return true;
  }

  if (

    data.success === false ||

    data.ok === false

  ) {
    return true;
  }

  if (

    data.error !== undefined &&

    data.error !== null &&

    data.error !== false &&

    data.error !== ""

  ) {
    return true;
  }

  if (Array.isArray(data.errors)) {

    return data.errors.length > 0;

  }

  if (isObject(data.errors)) {

    return Object.keys(
      data.errors
    ).length > 0;

  }

  if (typeof data.errors === "string") {

    return Boolean(
      data.errors.trim()
    );

  }

  return false;

}


// ============================================================
// BUILD PRIVATE ACCESS DEVELOPMENT REQUEST
// ============================================================

function buildProviderRequest(
  input,
  action,
  method,
  configuration
) {

  const {

    endpoints,

    token,

  } = configuration;

  if (
    ![
      "options",
      "usage",
      "claim",
    ].includes(action)
  ) {

    fail(
      "INVALID_REDEMPTION_ACTION",
      400
    );

  }

  if (

    action === "claim" &&

    !SUPPORTED_METHODS.includes(method)

  ) {

    fail(
      "UNSUPPORTED_REDEMPTION_METHOD",
      400
    );

  }

  const offerKey =
    validateOfferKey(
      input?.offerKey
    );

  const memberKey =
    field(
      input?.memberKey
    );

  const usage =
    action === "usage";

  const base = usage

    ? endpoints.usage

    : endpoints.redemption;

  const path = usage

    ? `/v1/offers/${offerKey}/uses_remaining`

    : `/v1/redeem/${offerKey}` +

      (

        action === "claim"

          ? `/${method}`

          : ""

      );

  const url = new URL(path, base);

  url.searchParams.set(
    "access_token",
    token
  );

  url.searchParams.set(
    "member_key",
    memberKey
  );

  if (!usage) {

    url.searchParams.set(
      "first_name",
      field(input?.firstName)
    );

    url.searchParams.set(
      "last_name",
      field(input?.lastName)
    );

  }

  return url;

}


// ============================================================
// PRIVATE PROVIDER REQUEST
// ============================================================
//
// Supported actions:
//
// options
// usage
// claim
//
// All provider requests remain server-side.
//
// ============================================================

async function request(
  input,
  action,
  method = null
) {

  const startedAt = Date.now();

  const configuration =
    requireConfiguration();

  const {

    environment,

    token,

  } = configuration;

  let url;

  try {

    url = buildProviderRequest(

      input,

      action,

      method,

      configuration

    );

  } catch (error) {

    diagnostic(
      "INPUT_VALIDATION_FAILED",
      {

        environment,

        action,

        method,

        code:

          error?.code === "INVALID_OFFER_KEY"

            ? "INVALID_OFFER_KEY"

            : "INVALID_REDEMPTION_FIELD",

      }
    );

    throw error;

  }

  const hostname = url.hostname;


  // ==========================================================
  // REQUEST START DIAGNOSTICS
  // ==========================================================

  debug(
    "REQUEST_STARTED",
    {

      environment,

      action,

      method,

      hostname,

    }
  );


  // ==========================================================
  // SEND AUTHENTICATED PROVIDER REQUEST
  // ==========================================================

  let response;

  try {

    response = await fetch(

      url,

      {

        method: "GET",

        headers: {

          Accept:
            "application/json",

        },

        cache: "no-store",

        redirect: "manual",

        signal:
          AbortSignal.timeout(
            REQUEST_TIMEOUT_MS
          ),

      }

    );

  } catch (error) {

    diagnostic(
      "CONNECTION_FAILED",
      {

        environment,

        action,

        method,

        hostname,

        durationMs:
          Date.now() - startedAt,

        code:
          "ACCESS_REDEMPTION_CONNECTION_FAILED",

        networkReason:
          getNetworkReason(error),

      }
    );

    fail(
      "ACCESS_REDEMPTION_CONNECTION_FAILED",
      502,
      { action }
    );

  }

  const status =
    response.status;

  const responseType =
    getResponseType(response);

  const retryAfterSeconds =
    getRetryAfterSeconds(response);


  // ==========================================================
  // BLOCK UNEXPECTED PROVIDER REDIRECTS
  // ==========================================================

  if (status >= 300 && status < 400) {

    diagnostic(
      "UNEXPECTED_REDIRECT",
      {

        environment,

        action,

        method,

        hostname,

        status,

        responseType,

        durationMs:
          Date.now() - startedAt,

        code:
          "ACCESS_REDEMPTION_REDIRECT",

      }
    );

    try {

      await response.body?.cancel();

    } catch {

      // Ignore cleanup errors.

    }

    fail(
      "ACCESS_REDEMPTION_REDIRECT",
      502,
      {

        providerStatus: status,

        action,

      }
    );

  }


  // ==========================================================
  // HANDLE HTTP ERRORS
  // ==========================================================

  if (!response.ok) {

    const code =
      `ACCESS_REDEMPTION_HTTP_${status}`;

    const responseCategory =
      await classifyErrorResponse(response);

    let event = "HTTP_ERROR";

    if (status === 503) {

      event = "SERVICE_UNAVAILABLE";

    } else if (status === 502) {

      event = "BAD_GATEWAY";

    } else if (status === 504) {

      event = "GATEWAY_TIMEOUT";

    } else if (status === 429) {

      event = "RATE_LIMITED";

    } else if (

      status === 401 ||

      status === 403

    ) {

      event = "AUTHORIZATION_FAILED";

    }

    diagnostic(
      event,
      {

        environment,

        action,

        method,

        hostname,

        status,

        responseType,

        responseCategory,

        retryAfterSeconds,

        durationMs:
          Date.now() - startedAt,

        code,

      }
    );

    fail(

      code,

      status === 429

        ? 429

        : status === 503

          ? 503

          : 502,

      {

        providerStatus: status,

        action,

        retryAfterSeconds,

      }

    );

  }


  // ==========================================================
  // READ PROVIDER JSON
  // ==========================================================

  let data;

  try {

    data = await response.json();

  } catch (error) {

    diagnostic(
      "INVALID_JSON",
      {

        environment,

        action,

        method,

        hostname,

        status,

        responseType,

        durationMs:
          Date.now() - startedAt,

        code:
          "INVALID_REDEMPTION_JSON",

        networkReason:

          error?.name === "TimeoutError"

            ? "TIMEOUT"

            : null,

      }
    );

    fail(
      "INVALID_REDEMPTION_JSON",
      502,
      {

        providerStatus: status,

        action,

      }
    );

  }


  // ==========================================================
  // VERIFY PROVIDER RESULT
  // ==========================================================

  if (providerRejected(data)) {

    diagnostic(
      "PROVIDER_REJECTED",
      {

        environment,

        action,

        method,

        hostname,

        status,

        responseType,

        durationMs:
          Date.now() - startedAt,

        code:
          "ACCESS_REDEMPTION_UNCONFIRMED",

        ...describeResponse(data),

      }
    );

    fail(
      "ACCESS_REDEMPTION_UNCONFIRMED",
      502,
      {

        providerStatus: status,

        action,

      }
    );

  }


  // ==========================================================
  // SUCCESS DIAGNOSTICS
  // ==========================================================

  debug(
    "REQUEST_COMPLETED",
    {

      environment,

      action,

      method,

      hostname,

      status,

      responseType,

      durationMs:
        Date.now() - startedAt,

      ...describeResponse(data),

    }
  );


  // ==========================================================
  // PRIVATE INTERNAL RESULT
  // ==========================================================

  return {

    data,

    token,

    environment,

    status,

    hostname,

  };

}


// ============================================================
// GET AVAILABLE REDEMPTION METHODS
// ============================================================
//
// GET /v1/redeem/:offer_key
//
// ============================================================

export async function listRedemptionMethods(
  input
) {

  const {

    data,

    environment,

    status,

    hostname,

  } = await request(

    input,

    "options"

  );

  if (!Array.isArray(data.links)) {

    diagnostic(
      "INVALID_OPTIONS",
      {

        environment,

        action: "options",

        hostname,

        status,

        code:
          "INVALID_REDEMPTION_OPTIONS",

        ...describeResponse(data),

      }
    );

    fail(
      "INVALID_REDEMPTION_OPTIONS",
      502
    );

  }

  const methods = [

    ...new Set(

      data.links

        .map(
          item =>
            normalizeRedeemMethod(
              item?.rel
            )
        )

        .filter(Boolean)

    ),

  ];

  if (!methods.length) {

    diagnostic(
      "NO_SUPPORTED_METHODS",
      {

        environment,

        action: "options",

        hostname,

        status,

        code:
          "NO_SUPPORTED_REDEMPTION_METHODS",

        hasLinks: true,

      }
    );

  }

  debug(
    "METHODS_RESOLVED",
    {

      environment,

      action: "options",

      hostname,

      methodCount:
        methods.length,

      methods,

    }
  );

  return methods;

}


// ============================================================
// NORMALIZE REMAINING USES
// ============================================================

function normalizeRemainingUses(value) {

  if (

    Number.isSafeInteger(value) &&

    value >= 0

  ) {

    return value;

  }

  if (typeof value !== "string") {
    return null;
  }

  const clean = value.trim();

  if (!/^\d+$/.test(clean)) {
    return null;
  }

  const number = Number(clean);

  if (

    !Number.isSafeInteger(number) ||

    number < 0

  ) {
    return null;
  }

  return number;

}


// ============================================================
// CHECK REMAINING OFFER USES
// ============================================================
//
// GET /v1/offers/:offer_key/uses_remaining
//
// ============================================================

export async function checkOfferUses(
  input
) {

  const {

    data,

    environment,

    status,

    hostname,

  } = await request(

    input,

    "usage"

  );

  const hasRemaining =
    Object.prototype.hasOwnProperty.call(
      data,
      "uses_remaining"
    );

  const remaining =
    normalizeRemainingUses(
      data.uses_remaining
    );


  // ==========================================================
  // VERIFIED REMAINING USES
  // ==========================================================

  if (remaining !== null) {

    debug(
      "USAGE_VERIFIED",
      {

        environment,

        action: "usage",

        hostname,

        available:
          remaining > 0,

      }
    );

    return {

      remaining,

      available:
        remaining > 0,

    };

  }


  // ==========================================================
  // VERIFIED FIRST-TIME REDEMPTION
  // ==========================================================

  const message =

    typeof data.message === "string"

      ? data.message.trim()

      : "";

  if (

    !hasRemaining &&

    /^no redemptions found\.?$/i.test(
      message
    )

  ) {

    debug(
      "FIRST_REDEMPTION_VERIFIED",
      {

        environment,

        action: "usage",

        hostname,

      }
    );

    return {

      remaining: null,

      available: true,

    };

  }


  // ==========================================================
  // UNKNOWN RESPONSE
  // ==========================================================

  diagnostic(
    "USAGE_UNVERIFIED",
    {

      environment,

      action: "usage",

      hostname,

      status,

      code:
        "ACCESS_USAGE_RESPONSE_UNKNOWN",

      ...describeResponse(data),

    }
  );

  return {

    remaining: null,

    available: null,

  };

}


// ============================================================
// SAFE MEMBER-FACING TEXT
// ============================================================

function safeText(
  value,
  token
) {

  if (

    typeof value !== "string" &&

    typeof value !== "number"

  ) {
    return null;
  }

  const clean =
    String(value).trim();

  if (!clean) {
    return null;
  }

  if (

    clean.includes(token) ||

    clean.includes(
      encodeURIComponent(token)
    )

  ) {

    fail(
      "UNSAFE_REDEMPTION_DETAILS",
      502
    );

  }

  return clean;

}


// ============================================================
// SAFE MERCHANT AND COUPON URLS
// ============================================================

function cleanUrl(
  value,
  token
) {

  if (

    value === undefined ||

    value === null ||

    value === ""

  ) {
    return null;
  }

  if (

    typeof value !== "string" ||

    value.length > 4096

  ) {

    fail(
      "INVALID_REDEMPTION_LINK",
      502
    );

  }

  let url;

  try {

    url = new URL(value.trim());

  } catch {

    fail(
      "INVALID_REDEMPTION_LINK",
      502
    );

  }

  const hostname =
    url.hostname.toLowerCase();

  if (

    url.protocol !== "https:" ||

    url.username ||

    url.password ||

    hostname === "localhost" ||

    hostname === "127.0.0.1" ||

    hostname === "0.0.0.0" ||

    hostname === "[::1]" ||

    hostname === "accessperks.com" ||

    hostname.endsWith(".accessperks.com") ||

    url.href.includes(token) ||

    url.href.includes(
      encodeURIComponent(token)
    )

  ) {

    fail(
      "UNSAFE_REDEMPTION_LINK",
      502
    );

  }

  for (
    const [key, parameterValue]
      of url.searchParams
  ) {

    if (

      /^(access_token|api_key|authorization|member_key|first_name|last_name|cvt)$/i
        .test(key) ||

      parameterValue.includes(token)

    ) {

      fail(
        "UNSAFE_REDEMPTION_LINK",
        502
      );

    }

  }

  return url.href;

}


// ============================================================
// BUILD SAFE MEMBER-FACING REDEMPTION RESULT
// ============================================================

function buildRedemptionResult(
  data,
  method,
  token
) {

  const returnedMethod =
    normalizeRedeemMethod(
      data.redemption_method
    );

  if (returnedMethod !== method) {

    fail(
      "REDEMPTION_METHOD_MISMATCH",
      502
    );

  }

  const details = data.details;

  if (!isObject(details)) {

    fail(
      "MISSING_REDEMPTION_DETAILS",
      502
    );

  }

  const result = {

    method,

    link:
      cleanUrl(
        details.link,
        token
      ),

    promoCode:
      safeText(
        details.promo_code,
        token
      ),

    phoneNumber:
      safeText(
        details.phone_number,
        token
      ),

    display:
      safeText(

        details.display ??
        data.display,

        token

      ),

    terms:
      safeText(

        details.terms_of_use ??
        data.terms_of_use,

        token

      ),

  };


  // ==========================================================
  // TELEPHONE REDEMPTION
  // ==========================================================

  if (method === "call") {

    if (!result.phoneNumber) {

      fail(
        "INCOMPLETE_REDEMPTION_DETAILS",
        502
      );

    }

    return result;

  }


  // ==========================================================
  // ONLINE AND IN-STORE REDEMPTION
  // ==========================================================

  if (!result.link) {

    fail(
      "INCOMPLETE_REDEMPTION_DETAILS",
      502
    );

  }

  return result;

}


// ============================================================
// REDEEM ACCESS DEVELOPMENT OFFER
// ============================================================
//
// Requires authenticated membership and verified eligibility.
//
// The API handler must check remaining uses before invoking
// this function.
//
// Never automatically repeat a redemption claim.
//
// ============================================================

export async function redeemAccessOffer(
  input
) {

  const method =
    normalizeRedeemMethod(
      input?.method
    );

  if (!method) {

    fail(
      "UNSUPPORTED_REDEMPTION_METHOD",
      400
    );

  }


  // ==========================================================
  // VERIFY AVAILABLE METHODS
  // ==========================================================

  const options =
    await listRedemptionMethods(input);

  if (!options.includes(method)) {

    diagnostic(
      "METHOD_UNAVAILABLE",
      {

        action: "options",

        method,

        code:
          "METHOD_UNAVAILABLE",

      }
    );

    fail(
      "METHOD_UNAVAILABLE",
      409
    );

  }


  // ==========================================================
  // REQUEST REDEMPTION MATERIAL
  // ==========================================================

  const {

    data,

    token,

    environment,

    status,

    hostname,

  } = await request(

    input,

    "claim",

    method

  );


  // ==========================================================
  // VERIFY REDEMPTION MATERIAL
  // ==========================================================

  let result;

  try {

    result = buildRedemptionResult(

      data,

      method,

      token

    );

  } catch (error) {

    const allowedCodes = new Set([

      "REDEMPTION_METHOD_MISMATCH",

      "MISSING_REDEMPTION_DETAILS",

      "INCOMPLETE_REDEMPTION_DETAILS",

      "INVALID_REDEMPTION_LINK",

      "UNSAFE_REDEMPTION_LINK",

      "UNSAFE_REDEMPTION_DETAILS",

    ]);

    diagnostic(
      "INVALID_CLAIM_RESULT",
      {

        environment,

        action: "claim",

        method,

        hostname,

        status,

        code:

          allowedCodes.has(error?.code)

            ? error.code

            : "REDEMPTION_RESULT_INVALID",

        ...describeResponse(data),

      }
    );

    throw error;

  }


  // ==========================================================
  // SUCCESSFUL CLAIM
  // ==========================================================

  debug(
    "CLAIM_CONFIRMED",
    {

      environment,

      action: "claim",

      method,

      hostname,

      status,

    }
  );

  return result;

}


// ============================================================
// DEFAULT EXPORT
// ============================================================

export default {

  ...catalog,

  getRedemptionStatus,

  normalizeRedeemMethod,

  listRedemptionMethods,

  checkOfferUses,

  redeemAccessOffer,

};