// lib/access-offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT OFFERS AND REDEMPTION SERVICE
// ============================================================
//
// Companion file:
// lib/access-catalog.js
//
// Responsibilities:
//
// - Preserve existing offer catalog integration.
// - Retrieve available redemption methods.
// - Verify remaining offer uses.
// - Retrieve authorized redemption materials.
// - Provide sanitized server-side diagnostics.
// - Protect Access Development credentials.
//
// Never expose provider authentication credentials
// or authenticated request URLs to the browser.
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

const SERVICE_VERSION = "2027-01-02.1";

const REQUEST_TIMEOUT_MS = 12000;

const LOG_PREFIX =
  "CARDLEO_ACCESS_REDEMPTION";


// ============================================================
// ACCESS DEVELOPMENT ENDPOINTS
// ============================================================

const ENDPOINTS = Object.freeze({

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
// SUPPORTED REDEMPTION METHODS
// ============================================================

const METHOD_ALIASES = new Map([

  ["link", "link"],
  ["online", "link"],
  ["online_link", "link"],

  ["instore", "instore"],
  ["instore_show", "instore"],

  ["instore_print", "instore_print"],

  ["call", "call"],

]);

const SUPPORTED_METHODS = Object.freeze([
  "link",
  "instore",
  "instore_print",
  "call",
]);


// ============================================================
// SAFE ERROR CREATION
// ============================================================

function fail(
  code,
  status = 502
) {

  const error = new Error(code);

  error.code = code;

  error.status = status;

  throw error;

}


// ============================================================
// SAFE DIAGNOSTIC LOGGING
// ============================================================
//
// Never log:
//
// - API tokens
// - Member keys
// - Member names
// - Email addresses
// - Provider request URLs
// - Raw provider responses
// - Redemption codes
// - Coupon URLs
//
// ============================================================

function diagnostic(
  event,
  {
    environment = null,
    action = null,
    method = null,
    status = null,
    code = null,
    durationMs = null,
    responseType = null,
    hasLinks = null,
    hasDetails = null,
    hasUsesRemaining = null,
    hasMessage = null,
    networkReason = null,
  } = {}
) {

  const payload = {

    version: SERVICE_VERSION,

    environment,

    action,

    method,

    status,

    code,

    durationMs,

    responseType,

    hasLinks,

    hasDetails,

    hasUsesRemaining,

    hasMessage,

    networkReason,

  };

  console.error(
    `${LOG_PREFIX}_${event}`,
    payload
  );

}


// ============================================================
// OPTIONAL SUCCESS DIAGNOSTICS
// ============================================================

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
// OBJECT VALIDATION
// ============================================================

function isObject(value) {

  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );

}


// ============================================================
// REQUIRED FIELD VALIDATION
// ============================================================

function field(
  value,
  max = 256
) {

  if (

    typeof value !== "string" ||

    !value.trim() ||

    value.length > max ||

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
// VALIDATE OFFER KEY
// ============================================================

function validateOfferKey(value) {

  const key = field(value);

  if (
    !/^[A-Za-z0-9_-]+$/.test(key)
  ) {

    fail(
      "INVALID_OFFER_KEY",
      400
    );

  }

  return key;

}


// ============================================================
// NORMALIZE REDEMPTION METHOD
// ============================================================

export function normalizeRedeemMethod(value) {

  if (
    typeof value !== "string"
  ) {
    return null;
  }

  return METHOD_ALIASES.get(

    value
      .trim()
      .toLowerCase()

  ) || null;

}


// ============================================================
// REDEMPTION CONFIGURATION STATUS
// ============================================================

export function getRedemptionStatus() {

  let environment = null;

  let configured = false;

  try {

    environment =
      getAccessOffersEnvironment();

    configured =
      validateAccessOffersConfiguration()
        ?.valid === true;

  } catch {

    diagnostic(
      "CONFIGURATION_ERROR",
      {
        code:
          "ACCESS_CONFIGURATION_VALIDATION_FAILED",
      }
    );

  }

  const enabled =
    process.env.ACCESS_REDEMPTION_ENABLED
      === "true";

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

      allowedEnvironment

    ),

    methods: [
      ...SUPPORTED_METHODS,
    ],

  };

}


// ============================================================
// VERIFY REDEMPTION CONFIGURATION
// ============================================================

function requireConfiguration() {

  const status =
    getRedemptionStatus();

  if (!status.enabled) {

    diagnostic(
      "DISABLED",
      {
        environment:
          status.environment,

        code:
          "ACCESS_REDEMPTION_DISABLED",
      }
    );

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
    ENDPOINTS[status.environment];

  if (!endpoints) {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }

  const token =
    getAccessOffersToken();

  if (

    typeof token !== "string" ||

    !token.trim() ||

    /[\x00-\x1f\x7f]/.test(token)

  ) {

    diagnostic(
      "TOKEN_MISSING",
      {
        environment:
          status.environment,

        code:
          "ACCESS_OFFERS_TOKEN_INVALID",
      }
    );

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
// SAFE NETWORK ERROR CLASSIFICATION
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

  if (
    type.includes("json")
  ) {
    return "JSON";
  }

  if (
    type.includes("html")
  ) {
    return "HTML";
  }

  if (
    type.includes("text/plain")
  ) {
    return "TEXT";
  }

  return "OTHER";

}


// ============================================================
// SAFE RESPONSE STRUCTURE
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
// VALIDATE PROVIDER RESPONSE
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

  if (
    typeof data.errors === "string"
  ) {

    return Boolean(
      data.errors.trim()
    );

  }

  return false;

}


// ============================================================
// PRIVATE ACCESS DEVELOPMENT REQUEST
// ============================================================
//
// Supported actions:
//
// options
// usage
// claim
//
// Authentication values are resolved server-side.
//
// ============================================================

async function request(
  input,
  action,
  method = null
) {

  const {

    environment,

    endpoints,

    token,

  } = requireConfiguration();

  const startedAt = Date.now();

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

  let offerKey;

  let memberKey;

  let firstName;

  let lastName;

  try {

    offerKey =
      validateOfferKey(
        input?.offerKey
      );

    memberKey =
      field(
        input?.memberKey
      );

    if (action !== "usage") {

      firstName =
        field(
          input?.firstName
        );

      lastName =
        field(
          input?.lastName
        );

    }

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


  // ==========================================================
  // BUILD PROVIDER REQUEST
  // ==========================================================

  const usage =
    action === "usage";

  const base =

    usage

      ? endpoints.usage

      : endpoints.redemption;

  const path =

    usage

      ? `/v1/offers/${offerKey}/uses_remaining`

      : `/v1/redeem/${offerKey}` +

        (

          action === "claim"

            ? `/${method}`

            : ""

        );

  const url =
    new URL(path, base);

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
      firstName
    );

    url.searchParams.set(
      "last_name",
      lastName
    );

  }


  // ==========================================================
  // REQUEST START DIAGNOSTICS
  // ==========================================================

  debug(
    "REQUEST_STARTED",
    {

      environment,

      action,

      method,

    }
  );


  // ==========================================================
  // SEND PROVIDER REQUEST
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
      502
    );

  }

  const status =
    response.status;

  const responseType =
    getResponseType(response);


  // ==========================================================
  // BLOCK UNEXPECTED REDIRECTS
  // ==========================================================

  if (
    status >= 300 &&
    status < 400
  ) {

    diagnostic(
      "UNEXPECTED_REDIRECT",
      {

        environment,

        action,

        method,

        status,

        responseType,

        durationMs:
          Date.now() - startedAt,

        code:
          "ACCESS_REDEMPTION_REDIRECT",

      }
    );

    fail(
      "ACCESS_REDEMPTION_REDIRECT",
      502
    );

  }


  // ==========================================================
  // HANDLE PROVIDER HTTP ERRORS
  // ==========================================================

  if (!response.ok) {

    const code =
      `ACCESS_REDEMPTION_HTTP_${status}`;

    diagnostic(
      "HTTP_ERROR",
      {

        environment,

        action,

        method,

        status,

        responseType,

        durationMs:
          Date.now() - startedAt,

        code,

      }
    );

    fail(

      code,

      status === 429
        ? 429
        : 502

    );

  }


  // ==========================================================
  // PARSE PROVIDER RESPONSE
  // ==========================================================

  let data;

  try {

    data =
      await response.json();

  } catch (error) {

    diagnostic(
      "INVALID_JSON",
      {

        environment,

        action,

        method,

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
      502
    );

  }


  // ==========================================================
  // VALIDATE PROVIDER RESULT
  // ==========================================================

  if (providerRejected(data)) {

    diagnostic(
      "PROVIDER_REJECTED",
      {

        environment,

        action,

        method,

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
      502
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

      status,

      responseType,

      durationMs:
        Date.now() - startedAt,

      ...describeResponse(data),

    }
  );


  // ==========================================================
  // RETURN PRIVATE RESULT
  // ==========================================================

  return {

    data,

    token,

    environment,

    status,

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

  } = await request(
    input,
    "options"
  );

  if (
    !Array.isArray(data.links)
  ) {

    diagnostic(
      "INVALID_OPTIONS",
      {

        environment,

        action:
          "options",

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

  if (
    methods.length === 0
  ) {

    diagnostic(
      "NO_SUPPORTED_METHODS",
      {

        environment,

        action:
          "options",

        status,

        code:
          "NO_SUPPORTED_REDEMPTION_METHODS",

        hasLinks:
          true,

      }
    );

  }

  debug(
    "METHODS_RESOLVED",
    {

      environment,

      action:
        "options",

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
//
// Supported examples:
//
// 0
// 1
// 10
// "0"
// "1"
// "10"
//
// Unknown or invalid values remain unverified.
//
// ============================================================

function normalizeRemainingUses(value) {

  if (

    Number.isSafeInteger(value) &&

    value >= 0

  ) {

    return value;

  }

  if (
    typeof value !== "string"
  ) {
    return null;
  }

  const clean =
    value.trim();

  if (
    !/^\d+$/.test(clean)
  ) {
    return null;
  }

  const number =
    Number(clean);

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
// Only verified responses can establish availability.
//
// ============================================================

export async function checkOfferUses(
  input
) {

  const {

    data,

    environment,

    status,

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
  // VERIFIED NUMERIC REMAINING USES
  // ==========================================================

  if (remaining !== null) {

    debug(
      "USAGE_VERIFIED",
      {

        environment,

        action:
          "usage",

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
  // FIRST-TIME REDEMPTION
  // ==========================================================
  //
  // Only accept an explicit successful provider message.
  // An HTTP failure or malformed count cannot establish
  // that the member has never redeemed the offer.
  //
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

        action:
          "usage",

      }
    );

    return {

      remaining:
        null,

      available:
        true,

    };

  }


  // ==========================================================
  // UNKNOWN USAGE RESPONSE
  // ==========================================================

  diagnostic(
    "USAGE_UNVERIFIED",
    {

      environment,

      action:
        "usage",

      status,

      code:
        "ACCESS_USAGE_RESPONSE_UNKNOWN",

      ...describeResponse(data),

    }
  );

  return {

    remaining:
      null,

    available:
      null,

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
// VALIDATE REDEMPTION LINKS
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
    typeof value !== "string"
  ) {

    fail(
      "INVALID_REDEMPTION_LINK",
      502
    );

  }

  let url;

  try {

    url =
      new URL(
        value.trim()
      );

  } catch {

    fail(
      "INVALID_REDEMPTION_LINK",
      502
    );

  }

  if (

    url.protocol !== "https:" ||

    url.username ||

    url.password ||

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

      /^(access_token|api_key|member_key|first_name|last_name)$/i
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
// BUILD MEMBER-FACING REDEMPTION RESULT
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

  if (
    returnedMethod !== method
  ) {

    fail(
      "REDEMPTION_METHOD_MISMATCH",
      502
    );

  }

  const details =
    data.details;

  if (
    !isObject(details)
  ) {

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
// Call only after:
//
// - Member authentication.
// - Membership eligibility verification.
// - Offer eligibility verification.
// - Remaining-use verification.
// - Explicit member confirmation.
//
// The API route remains responsible for duplicate prevention
// and redemption history.
//
// Never automatically retry an uncertain redemption.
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
  // VERIFY REQUESTED METHOD
  // ==========================================================

  const options =
    await listRedemptionMethods(
      input
    );

  if (
    !options.includes(method)
  ) {

    diagnostic(
      "METHOD_UNAVAILABLE",
      {

        action:
          "options",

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
  // REQUEST AUTHORIZED REDEMPTION MATERIAL
  // ==========================================================

  const {

    data,

    token,

    environment,

    status,

  } = await request(

    input,

    "claim",

    method

  );


  // ==========================================================
  // VERIFY AND SANITIZE RESULT
  // ==========================================================

  let result;

  try {

    result =
      buildRedemptionResult(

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

        action:
          "claim",

        method,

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
  // SUCCESSFUL REDEMPTION
  // ==========================================================

  debug(
    "CLAIM_CONFIRMED",
    {

      environment,

      action:
        "claim",

      method,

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