// lib/access-offers.js
// ============================================================
// CARD LEO REWARDS
// ACCESS DEVELOPMENT OFFERS AND REDEMPTION API
// ============================================================
//
// Required companion file:
//
// lib/access-catalog.js
//
// This file preserves the existing catalog functionality
// and adds the Access Development redemption integration.
//
// Access redemption documentation:
//
// https://docs-stage.accessdevelopment.com/api/offers/redeem.html
//
// Official redemption hosts:
//
// Stage:
// https://redeem-stage.adcrws.com
//
// Production:
// https://redeem.adcrws.com
//
// IMPORTANT:
//
// All redemption requests must originate from the server.
// Never expose permanent Access API credentials to the browser.
// Never log authenticated provider request URLs.
// Never accept a member identity directly from browser input.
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
// OFFICIAL ACCESS REDEMPTION METHODS
// ============================================================

const methods = new Map([

  // Online redemption

  ["link", "link"],

  ["online_link", "link"],

  ["online", "link"],


  // In-store redemption

  ["instore", "instore"],

  ["instore_show", "instore"],


  // Printable coupons

  ["instore_print", "instore_print"],


  // Telephone redemption

  ["call", "call"],

]);


// ============================================================
// SAFE ERROR HANDLING
// ============================================================

function fail(
  code,
  status = 502
) {

  throw Object.assign(
    new Error(code),
    {
      code,
      status,
    }
  );

}


// ============================================================
// VALIDATE REQUIRED FIELDS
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
// REDEMPTION CONFIGURATION STATUS
// ============================================================

export function getRedemptionStatus() {

  const environment =
    getAccessOffersEnvironment();

  const enabled =
    process.env.ACCESS_REDEMPTION_ENABLED === "true";


  // ==========================================================
  // ENVIRONMENT PROTECTION
  // ==========================================================

  const allowed =
    environment === "stage" ||

    (
      environment === "production" &&

      process.env.VERCEL_ENV === "production"
    );


  // ==========================================================
  // VERIFY EXISTING OFFER CONFIGURATION
  // ==========================================================

  return {

    environment,

    ready:
      enabled &&
      allowed &&
      validateAccessOffersConfiguration().valid,

    methods: [
      "instore",
      "instore_print",
      "link",
      "call",
    ],

  };

}


// ============================================================
// NORMALIZE REDEMPTION METHOD
// ============================================================

export function normalizeRedeemMethod(value) {

  return methods.get(

    String(value ?? "")
      .trim()
      .toLowerCase()

  ) || null;

}


// ============================================================
// VALIDATE PROVIDER REDEMPTION LINKS
// ============================================================

function cleanUrl(
  value,
  token
) {

  if (!value) {

    return null;

  }

  let url;

  try {

    url = new URL(value);

  } catch {

    fail(
      "INVALID_REDEMPTION_LINK"
    );

  }


  // ==========================================================
  // BLOCK UNSAFE URLS AND CREDENTIAL EXPOSURE
  // ==========================================================

  if (

    url.protocol !== "https:" ||

    url.username ||

    url.password ||

    url.href.includes(token) ||

    [...url.searchParams].some(

      ([key, parameterValue]) =>

        /^(access_token|api_key|member_key|first_name|last_name)$/i
          .test(key) ||

        parameterValue.includes(token)

    )

  ) {

    fail(
      "UNSAFE_REDEMPTION_LINK"
    );

  }

  return url.href;

}


// ============================================================
// ACCESS DEVELOPMENT PROVIDER REQUEST
// ============================================================
//
// This private function handles:
//
// 1. Available redemption methods.
// 2. Specific redemption methods.
// 3. Remaining offer usage.
//
// Provider requests use GET.
//
// Card Leo's own browser-facing redemption route
// should continue requiring an authenticated POST.
//
// ============================================================

async function request(
  input,
  action,
  method
) {

  const {
    environment,
    ready,
  } = getRedemptionStatus();


  // ==========================================================
  // VERIFY REDEMPTION IS ENABLED
  // ==========================================================

  if (!ready) {

    fail(
      "ACCESS_REDEMPTION_NOT_READY",
      503
    );

  }


  // ==========================================================
  // VALIDATE OFFER KEY
  // ==========================================================

  const key = field(
    input.offerKey
  );

  if (
    !/^[A-Za-z0-9_-]+$/.test(key)
  ) {

    fail(
      "INVALID_OFFER_KEY",
      400
    );

  }


  // ==========================================================
  // SELECT OFFICIAL ACCESS ENVIRONMENT
  // ==========================================================

  const stage =
    environment === "stage";

  const usage =
    action === "usage";

  const host =
    usage
      ? "offer"
      : "redeem";


  // ==========================================================
  // BUILD FIXED ACCESS PROVIDER HOST
  // ==========================================================

  const base =
    "https://" +

    host +

    (
      stage
        ? "-stage"
        : ""
    ) +

    ".adcrws.com";


  // ==========================================================
  // BUILD OFFICIAL ACCESS API PATH
  // ==========================================================

  const path =
    usage

      ? "/v1/offers/" +
        key +
        "/uses_remaining"

      : "/v1/redeem/" +
        key +

        (
          method
            ? "/" + method
            : ""
        );


  // ==========================================================
  // CREATE PROVIDER URL
  // ==========================================================

  const url = new URL(
    path,
    base
  );


  // ==========================================================
  // EXISTING ACCESS OFFERS API TOKEN
  // ==========================================================

  const token =
    getAccessOffersToken();


  // ==========================================================
  // AUTHENTICATE PROVIDER REQUEST
  // ==========================================================

  url.searchParams.set(
    "access_token",
    token
  );

  url.searchParams.set(
    "member_key",
    field(input.memberKey)
  );


  // ==========================================================
  // REQUIRED MEMBER INFORMATION
  // ==========================================================
  //
  // Access requires the member's first and last name
  // when requesting redemption information.
  //
  // These values must come from the authenticated
  // Card Leo member record.
  //
  // ==========================================================

  if (!usage) {

    url.searchParams.set(
      "first_name",
      field(input.firstName)
    );

    url.searchParams.set(
      "last_name",
      field(input.lastName)
    );

  }


  // ==========================================================
  // SEND AUTHENTICATED GET REQUEST
  // ==========================================================

  let response;

  try {

    response = await fetch(
      url,
      {

        method: "GET",

        headers: {
          Accept: "application/json",
        },

        cache: "no-store",

        redirect: "error",

        signal: AbortSignal.timeout(
          12000
        ),

      }
    );

  } catch {

    // Do not log the original request URL.
    // It contains authentication information.

    fail(
      "ACCESS_REDEMPTION_CONNECTION_FAILED"
    );

  }


  // ==========================================================
  // HANDLE PROVIDER HTTP ERRORS
  // ==========================================================

  if (!response.ok) {

    fail(

      "ACCESS_REDEMPTION_HTTP_" +
        response.status,

      response.status === 429
        ? 429
        : 502

    );

  }


  // ==========================================================
  // READ PROVIDER JSON
  // ==========================================================

  let data;

  try {

    data = await response.json();

  } catch {

    fail(
      "INVALID_REDEMPTION_JSON"
    );

  }


  // ==========================================================
  // VERIFY PROVIDER RESPONSE
  // ==========================================================

  if (

    !data ||

    typeof data !== "object" ||

    Array.isArray(data) ||

    data.success === false ||

    data.ok === false ||

    data.error

  ) {

    fail(
      "ACCESS_REDEMPTION_UNCONFIRMED"
    );

  }


  // ==========================================================
  // PRIVATE INTERNAL RESULT
  // ==========================================================
  //
  // This result remains inside this module.
  // Never return this object directly to the browser.
  //
  // ==========================================================

  return {
    data,
    token,
  };

}


// ============================================================
// LIST AVAILABLE REDEMPTION METHODS
// ============================================================
//
// Official endpoint:
//
// GET /v1/redeem/:offer_key
//
// Access returns available redemption methods
// inside the links array.
//
// ============================================================

export async function listRedemptionMethods(
  input
) {

  const { data } =
    await request(
      input,
      "options"
    );


  // ==========================================================
  // VERIFY AVAILABLE METHODS RESPONSE
  // ==========================================================

  if (
    !Array.isArray(data.links)
  ) {

    fail(
      "INVALID_REDEMPTION_OPTIONS"
    );

  }


  // ==========================================================
  // RETURN ONLY SUPPORTED METHODS
  // ==========================================================

  return [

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

}


// ============================================================
// CHECK REMAINING OFFER USES
// ============================================================
//
// Official endpoint:
//
// GET /v1/offers/:offer_key/uses_remaining
//
// Stage:
// https://offer-stage.adcrws.com
//
// Production:
// https://offer.adcrws.com
//
// ============================================================

export async function checkOfferUses(
  input
) {

  const { data } =
    await request(
      input,
      "usage"
    );


  // ==========================================================
  // CHECK NUMERIC REMAINING USES
  // ==========================================================

  const remaining =
    data.uses_remaining;

  if (

    Number.isSafeInteger(remaining) &&

    remaining >= 0

  ) {

    return {

      remaining,

      available:
        remaining > 0,

    };

  }


  // ==========================================================
  // MEMBER HAS NEVER REDEEMED THE OFFER
  // ==========================================================

  if (

    /^no redemptions found\.?$/i.test(

      String(
        data.message ?? ""
      ).trim()

    )

  ) {

    return {

      remaining: null,

      available: true,

    };

  }


  // ==========================================================
  // UNKNOWN PROVIDER RESPONSE
  // ==========================================================
  //
  // Do not assume the offer is available when
  // the provider response cannot be interpreted.
  //
  // ==========================================================

  return {

    remaining: null,

    available: null,

  };

}


// ============================================================
// REDEEM ACCESS OFFER
// ============================================================
//
// Supported official methods:
//
// link
// instore
// instore_print
// call
//
// Only call this function after an authenticated member
// explicitly chooses to redeem an offer.
//
// The API route must handle member eligibility,
// duplicate request protection and redemption records.
//
// ============================================================

export async function redeemAccessOffer(
  input
) {

  // ==========================================================
  // NORMALIZE REQUESTED METHOD
  // ==========================================================

  const method =
    normalizeRedeemMethod(
      input.method
    );

  if (!method) {

    fail(
      "UNSUPPORTED_REDEMPTION_METHOD",
      400
    );

  }


  // ==========================================================
  // CONFIRM OFFER SUPPORTS THE REQUESTED METHOD
  // ==========================================================

  const options =
    await listRedemptionMethods(
      input
    );

  if (
    !options.includes(method)
  ) {

    fail(
      "METHOD_UNAVAILABLE",
      409
    );

  }


  // ==========================================================
  // REQUEST SPECIFIC REDEMPTION METHOD
  // ==========================================================

  const {
    data,
    token,
  } = await request(

    input,

    "claim",

    method

  );


  // ==========================================================
  // VERIFY RETURNED REDEMPTION METHOD
  // ==========================================================

  if (

    normalizeRedeemMethod(
      data.redemption_method
    ) !== method

  ) {

    fail(
      "REDEMPTION_METHOD_MISMATCH"
    );

  }


  // ==========================================================
  // VERIFY REDEMPTION DETAILS
  // ==========================================================

  const details =
    data.details;

  if (

    !details ||

    typeof details !== "object"

  ) {

    fail(
      "MISSING_REDEMPTION_DETAILS"
    );

  }


  // ==========================================================
  // SAFE TEXT EXTRACTION
  // ==========================================================

  function text(value) {

    if (

      typeof value !== "string" &&

      typeof value !== "number"

    ) {

      return null;

    }

    const clean =
      String(value).trim();

    if (
      clean.includes(token)
    ) {

      fail(
        "UNSAFE_REDEMPTION_DETAILS"
      );

    }

    return clean || null;

  }


  // ==========================================================
  // BUILD SAFE MEMBER-FACING REDEMPTION RESULT
  // ==========================================================

  const result = {

    method,


    // Merchant link or coupon URL

    link: cleanUrl(
      details.link,
      token
    ),


    // Online shopping promotion code

    promoCode: text(
      details.promo_code
    ),


    // Telephone redemption number

    phoneNumber: text(
      details.phone_number
    ),


    // Required display instructions

    display: text(
      details.display ??
      data.display
    ),


    // Offer terms and conditions

    terms: text(
      details.terms_of_use ??
      data.terms_of_use
    ),

  };


  // ==========================================================
  // VERIFY REQUIRED REDEMPTION MATERIAL
  // ==========================================================

  if (

    method === "call"

      ? !result.phoneNumber

      : !result.link

  ) {

    fail(
      "INCOMPLETE_REDEMPTION_DETAILS"
    );

  }


  // ==========================================================
  // RETURN APPROVED REDEMPTION FIELDS ONLY
  // ==========================================================
  //
  // Never return:
  //
  // Access API token
  // Provider request URL
  // Raw response body
  // Private member profile
  // Internal authentication headers
  //
  // ==========================================================

  return result;

}


// ============================================================
// DEFAULT EXPORT
// ============================================================
//
// Preserve the existing catalog methods and expose
// the new redemption functions.
//
// ============================================================

export default {

  ...catalog,

  getRedemptionStatus,

  normalizeRedeemMethod,

  listRedemptionMethods,

  checkOfferUses,

  redeemAccessOffer,

};