/**
 * Card Leo Rewards — File 8
 * Path: api/signup.js
 * Endpoint: POST /api/signup
 *
 * Regular membership:
 *
 * $25 one-time activation.
 * $20 first month.
 * $45 total at checkout.
 *
 * Recurring $20 membership begins on the
 * 10th of the following calendar month.
 *
 * Founder membership:
 *
 * $1,000 lifetime membership.
 * No recurring membership charge.
 *
 * Registration includes:
 *
 * - Required phone number
 * - Required city
 * - Required street address
 * - Required ZIP code
 * - Optional apartment or suite
 * - Referral verification
 * - Duplicate account protection
 * - Signup recovery
 * - Founder compatibility
 * - Protected testing administration
 *
 * Registration never activates paid membership.
 * Stripe webhook verification is required.
 */

import crypto from "node:crypto";

import {
  createTestingAdminAuth,
  AdminAuthError,
} from "../lib/admin-auth.js";

import {
  getTestingConfiguration,
  TestingConfigurationError,
} from "../lib/testing-config.js";

import {
  createTestingMembersService,
  TestingMemberError,
} from "../lib/testing-members.js";

import {
  created,
} from "../lib/responses.js";

import {
  validateSignupInput,
  normalizeUSState,
  normalizeReferralCode,
} from "../lib/validation.js";

import {
  MEMBERSHIP_TYPES,
  getMembershipCharges,
  getMembershipPricing,
  getFirstRegularRenewalDateString,
} from "../lib/program-rules.js";

import {
  signupRateLimit,
} from "../lib/rate-limit.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../lib/logger.js";

/* ======================================================
   CONSTANTS
====================================================== */

const DEFAULT_REDIRECT =
  "/thank-you.html";

const DEFAULT_LOGIN_REDIRECT =
  "/login.html";

const TEST_SOURCE =
  "testing-center";

const TEST_EMAIL_DOMAIN =
  "@cardleo-test.invalid";

const FLOW_PREFIX =
  "cardleo_signup_v1:";

const MAX_BODY_BYTES =
  16384;

const RESUME_WINDOW_MS =
  24 * 60 * 60 * 1000;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

/* ======================================================
   SIGNUP ERROR CLASS
====================================================== */

class SignupError extends Error {
  constructor(
    status,
    code,
    message,
    details = null
  ) {
    super(message);

    this.name = "SignupError";

    this.status = status;

    this.code = code;

    this.details = details;
  }
}

function failure(
  status,
  code,
  message,
  details
) {
  return new SignupError(
    status,
    code,
    message,
    details
  );
}

function unavailable(internalCode = null) {
  const error = failure(
    503,
    "SIGNUP_UNAVAILABLE",
    "Unable to complete signup right now. Please try again."
  );

  if (internalCode) {
    error.internalCode = internalCode;
  }

  return error;
}

function conflict() {
  return failure(
    409,
    "SIGNUP_ALREADY_EXISTS",
    "A signup with this email already exists. Please sign in or reset your password."
  );
}

/* ======================================================
   SAFE DIAGNOSTIC CODES
====================================================== */

function safeDiagnosticCode(value) {
  return (
    typeof value === "string" &&

    /^[A-Za-z0-9_]{1,80}$/.test(value)
  )
    ? value
    : "UNEXPECTED_ERROR";
}

/* ======================================================
   EXISTING PASSWORD COMPATIBILITY

   Preserve compatibility with the current login,
   recovery and checkout authentication system.

   Password hashing should be migrated across
   those services together.
====================================================== */

function hashPassword(password) {
  return crypto
    .createHash("sha256")
    .update(password)
    .digest("hex");
}

function equal(left, right) {
  const a = Buffer.from(
    String(left || "")
  );

  const b = Buffer.from(
    String(right || "")
  );

  return (
    a.length > 0 &&

    a.length === b.length &&

    crypto.timingSafeEqual(a, b)
  );
}

/* ======================================================
   PARSE STORED SIGNUP FLOW
====================================================== */

function parseFlow(record) {
  const notes = record?.notes;

  if (
    typeof notes !== "string" ||

    !notes.startsWith(FLOW_PREFIX) ||

    notes.length > 12000
  ) {
    return null;
  }

  try {
    const flow = JSON.parse(
      notes.slice(FLOW_PREFIX.length)
    );

    if (
      flow.version !== 1 ||

      ![
        "pending_referral",
        "complete",
      ].includes(flow.status) ||

      ![
        MEMBERSHIP_TYPES.REGULAR,
        MEMBERSHIP_TYPES.FOUNDER,
      ].includes(
        flow.requestedMembershipType
      ) ||

      !/^[a-f0-9]{64}$/.test(
        flow.fingerprint || ""
      ) ||

      (
        flow.sponsorMemberId !== null &&

        !UUID.test(
          flow.sponsorMemberId || ""
        )
      ) ||

      !Number.isFinite(
        Date.parse(flow.createdAt)
      )
    ) {
      return null;
    }

    return flow;

  } catch {
    return null;
  }
}

/* ======================================================
   PUBLIC SIGNUP INTENT

   Used by regular and Founder checkout handlers.
====================================================== */

export function getSignupIntent(record) {
  const flow = parseFlow(record);

  if (!flow) {
    return null;
  }

  return Object.freeze({
    status:
      flow.status,

    requestedMembershipType:
      flow.requestedMembershipType,

    enrollmentState:
      normalizeUSState(
        flow.enrollmentState
      ),

    sponsorMemberId:
      flow.sponsorMemberId,

    paymentVerified:
      false,
  });
}

/* ======================================================
   REQUEST BODY VALIDATION
====================================================== */

function getRequestBody(req) {
  let body = req?.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (
      Buffer.byteLength(
        body,
        "utf8"
      ) > MAX_BODY_BYTES
    ) {
      throw failure(
        413,
        "SIGNUP_BODY_TOO_LARGE",
        "The signup request is too large."
      );
    }

    try {
      body = JSON.parse(body);

    } catch {
      throw failure(
        400,
        "INVALID_SIGNUP_BODY",
        "Provide a valid JSON signup object."
      );
    }
  }

  if (
    !body ||

    typeof body !== "object" ||

    Array.isArray(body)
  ) {
    throw failure(
      400,
      "INVALID_SIGNUP_BODY",
      "Provide a valid signup object."
    );
  }

  let encoded;

  try {
    encoded = JSON.stringify(body);

  } catch {
    throw failure(
      400,
      "INVALID_SIGNUP_BODY",
      "Provide a valid signup object."
    );
  }

  if (
    Buffer.byteLength(
      encoded,
      "utf8"
    ) > MAX_BODY_BYTES
  ) {
    throw failure(
      413,
      "SIGNUP_BODY_TOO_LARGE",
      "The signup request is too large."
    );
  }

  return body;
}

/* ======================================================
   SYNTHETIC ACCOUNT DETECTION
====================================================== */

function isSynthetic(record) {
  return (
    text(record?.source)
      .toLowerCase() === TEST_SOURCE ||

    text(record?.email)
      .toLowerCase()
      .endsWith(TEST_EMAIL_DOMAIN)
  );
}

/* ======================================================
   DEPLOYMENT ORIGIN
====================================================== */

function originOf(value) {
  try {
    return new URL(value).origin;

  } catch {
    return "";
  }
}

/* ======================================================
   TESTING DEPLOYMENT DETECTION
====================================================== */

function isTestingDeployment(env) {
  if (
    text(
      env.CARDLEO_TESTING_ENABLED
    ) === "true"
  ) {
    return true;
  }

  const reference = text(
    env.CARDLEO_TEST_SUPABASE_PROJECT_REF
  );

  const stageOrigin = originOf(
    text(env.CARDLEO_TEST_SITE_URL)
  );

  const testDatabase =
    reference &&

    [
      env.SUPABASE_URL,

      env.NEXT_PUBLIC_SUPABASE_URL,

      env.VITE_SUPABASE_URL,
    ].some(
      value =>
        originOf(value) ===
        `https://${reference}.supabase.co`
    );

  const testSite =
    stageOrigin &&

    [
      env.CARDLEO_SITE_URL,

      env.APP_BASE_URL,

      env.SITE_URL,

      env.APP_URL,

      env.NEXT_PUBLIC_SITE_URL,

      env.NEXT_PUBLIC_APP_URL,

      env.VITE_SITE_URL,

      env.URL,
    ].some(
      value =>
        originOf(value) === stageOrigin
    );

  return Boolean(
    testDatabase || testSite
  );
}

/* ======================================================
   ORDINARY REGISTRATION PROTECTION
====================================================== */

function requireOrdinarySignup(
  body,
  env
) {
  if (isTestingDeployment(env)) {
    throw failure(
      403,
      "TESTING_SIGNUP_REQUIRES_ADMIN",
      "Sign in as a testing administrator and use the staging signup page or Testing Center."
    );
  }

  if (isSynthetic(body)) {
    throw failure(
      400,
      "RESERVED_TEST_IDENTITY",
      "This account identity is reserved for the Testing Center."
    );
  }
}

/* ======================================================
   PROTECTED TEST MEMBER VALIDATION
====================================================== */

function validateManualTestSignup(body) {
  const allowedFields = [
    "action",

    "scenarioId",

    "member",

    "referralCode",
  ];

  if (
    Object.keys(body).some(
      key => !allowedFields.includes(key)
    )
  ) {
    throw failure(
      400,
      "INVALID_TEST_SIGNUP",
      "Provide a scenario, one test member and an optional referral code."
    );
  }

  const member = body.member;

  const allowedMemberFields = [
    "slotNumber",

    "firstName",

    "lastName",

    "state",

    "membershipType",

    "password",
  ];

  if (
    !member ||

    typeof member !== "object" ||

    Array.isArray(member) ||

    Object.keys(member).some(
      key =>
        !allowedMemberFields.includes(key)
    )
  ) {
    throw failure(
      400,
      "INVALID_TEST_SIGNUP",
      "Provide valid test member fields."
    );
  }

  const errors = {};

  if (
    typeof body.scenarioId !== "string" ||

    !UUID.test(body.scenarioId)
  ) {
    errors.scenarioId =
      "Select an active testing scenario.";
  }

  if (
    !Number.isInteger(
      member.slotNumber
    ) ||

    member.slotNumber < 1 ||

    member.slotNumber > 500
  ) {
    errors.slotNumber =
      "Choose a slot between 1 and 500.";
  }

  for (
    const field of [
      "firstName",
      "lastName",
    ]
  ) {
    const name = text(member[field]);

    if (/\p{N}/u.test(name)) {
      errors[field] =
        "Names cannot contain numbers.";

    } else if (
      name.length < 2 ||

      name.length > 80 ||

      /[\x00-\x1f\x7f]/.test(name)
    ) {
      errors[field] =
        "Enter a name between 2 and 80 characters.";
    }
  }

  if (!normalizeUSState(member.state)) {
    errors.state =
      "Select a valid US enrollment state.";
  }

  if (
    ![
      "regular",
      "founder",
    ].includes(member.membershipType)
  ) {
    errors.membershipType =
      "Choose regular or founder membership.";
  }

  const password = member.password;

  if (
    typeof password !== "string" ||

    password.length < 16 ||

    password.length > 128 ||

    !/[A-Z]/.test(password) ||

    !/[a-z]/.test(password) ||

    !/[0-9]/.test(password) ||

    /\s/.test(password)
  ) {
    errors.password =
      "Use 16–128 characters, uppercase and lowercase letters and a number, with no spaces.";
  }

  const referralCode =
    normalizeReferralCode(
      body.referralCode
    );

  if (
    body.referralCode !== undefined &&

    (
      typeof body.referralCode !== "string" ||

      (
        text(body.referralCode) &&
        !referralCode
      )
    )
  ) {
    errors.referralCode =
      "Enter a valid referral code or invitation link.";
  }

  if (Object.keys(errors).length) {
    throw failure(
      400,
      "INVALID_TEST_SIGNUP",
      "Correct the highlighted test signup fields.",
      errors
    );
  }

  return {
    scenarioId:
      body.scenarioId,

    members:
      [member],

    ...(
      referralCode
        ? { referralCode }
        : {}
    ),
  };
}

/* ======================================================
   NORMALIZE SIGNUP PAYLOAD
====================================================== */

function normalizeSignupPayload(body) {
  const fullName = text(
    body.fullName ||
    body.full_name
  );

  const parts = fullName
    .split(/\s+/)
    .filter(Boolean);

  return {
    ...body,

    firstName:
      body.firstName ??
      body.first_name ??
      parts[0] ??
      "",

    lastName:
      body.lastName ??
      body.last_name ??
      parts.slice(1).join(" "),

    source:
      text(body.source).slice(0, 100) ||
      "website-signup",
  };
}

/* ======================================================
   REQUIRED CONTACT AND ADDRESS VALIDATION

   Required:
   - Phone
   - City
   - Street address
   - State
   - ZIP code

   Optional:
   - Apartment, unit or suite
====================================================== */

function validateContact(
  body,
  values,
  errors
) {
  const control = /[\x00-\x1f\x7f]/;

  function field(
    key,
    raw,
    max,
    required
  ) {
    const value = text(raw);

    if (
      (
        raw != null &&
        typeof raw !== "string"
      ) ||

      (
        required &&
        !value
      ) ||

      value.length > max ||

      control.test(value)
    ) {
      errors[key] =
        "Enter a valid " +

        ({
          addressLine1:
            "street address",

          addressLine2:
            "apartment or suite",

          postalCode:
            "ZIP code",
        })[key] +

        ".";
    }

    return value;
  }

  /* Required phone */

  if (!text(values.phone)) {
    errors.phone =
      "Enter a valid phone number.";
  }

  /* Required city */

  if (
    !text(values.city) ||

    control.test(
      text(body.city)
    ) ||

    !/\p{L}/u.test(
      values.city
    )
  ) {
    errors.city =
      "Enter a valid city.";
  }

  /* Required street address */

  const addressLine1 = field(
    "addressLine1",

    body.addressLine1 ??
    body.address_line_1 ??
    body.address_line1 ??
    body.streetAddress,

    160,

    true
  );

  /* Optional apartment or suite */

  const addressLine2 = field(
    "addressLine2",

    body.addressLine2 ??
    body.address_line_2 ??
    body.address_line2,

    100,

    false
  );

  /* Required ZIP code */

  const postalCode = field(
    "postalCode",

    body.postalCode ??
    body.postal_code ??
    body.zipCode ??
    body.zip,

    10,

    true
  );

  /*
   * Accept five-digit ZIP codes and ZIP+4.
   * Preserve leading zeros.
   */

  if (
    !/^\d{5}(-\d{4})?$/.test(
      postalCode
    )
  ) {
    errors.postalCode =
      "Enter a five-digit ZIP code or ZIP+4.";
  }

  return {
    addressLine1,

    addressLine2,

    postalCode,
  };
}

/* ======================================================
   SERVER-CONTROLLED MEMBERSHIP PRICING

   Ignore client-supplied prices and payment status.
====================================================== */

function quote(type, nowMs) {
  const charges =
    getMembershipCharges(type);

  const pricing =
    getMembershipPricing(type);

  const founder =
    type === MEMBERSHIP_TYPES.FOUNDER;

  if (
    pricing.currency !== "usd" ||

    pricing.initialChargeCents !==
      charges.initialChargeCents ||

    (
      founder

        ? (
            charges.initialChargeCents
              !== 100000 ||

            charges.monthlyChargeCents
              !== 0 ||

            charges.recurringSubscriptionRequired
              !== false
          )

        : (
            charges.initialChargeCents
              !== 4500 ||

            charges.monthlyChargeCents
              !== 2000 ||

            pricing.enrollmentCents
              !== 2500 ||

            pricing.firstMonthCents
              !== 2000 ||

            pricing.monthlyBillingDay
              !== 10 ||

            charges.recurringSubscriptionRequired
              !== true
          )
    )
  ) {
    throw unavailable(
      "SIGNUP_PRICING_INVALID"
    );
  }

  return {
    charges,

    pricing,

    checkoutEndpoint:
      founder

        ? "/api/founders/create-checkout-session"

        : "/api/billing/create-checkout-session",

    /*
     * Estimated from the registration time.
     * Checkout determines the actual renewal date.
     */

    estimatedFirstRenewalDate:
      founder

        ? null

        : getFirstRegularRenewalDateString(
            new Date(nowMs)
          ),

    billingNote:
      founder

        ? "$1,000 lifetime Founder membership. No monthly fee."

        : "$45 at checkout includes $25 activation and your first $20 month. Renewals are $20 on the 10th, starting the month after payment.",
  };
}

/* ======================================================
   SIGNUP REQUEST FINGERPRINT

   Matching retries may resume an incomplete signup.

   Changed membership details or addresses cannot
   silently overwrite an existing registration.
====================================================== */

function requestFingerprint(
  values,
  source
) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        values.firstName,

        values.lastName,

        values.email,

        values.phone,

        values.city,

        values.addressLine1,

        values.addressLine2,

        values.postalCode,

        values.state,

        values.membershipType,

        values.referralCode,

        values.referralName,

        values.interest,

        values.goals,

        values.agreed,

        source,
      ])
    )
    .digest("hex");
}

/* ======================================================
   REQUEST ORIGIN PROTECTION
====================================================== */

function allowedRequest(req, env) {
  const origin =
    req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    Array.isArray(origin) ||

    Array.isArray(site)
  ) {
    return false;
  }

  const allowed = new Set([
    "https://cardleorewards.com",

    "https://www.cardleorewards.com",
  ]);

  for (
    const value of [
      env.CARDLEO_SITE_URL,

      env.APP_BASE_URL,
    ]
  ) {
    if (!text(value)) {
      continue;
    }

    try {
      allowed.add(
        new URL(value).origin
      );

    } catch {
      throw unavailable(
        "INVALID_SITE_URL"
      );
    }
  }

  if (origin) {
    return (
      typeof origin === "string" &&

      allowed.has(origin)
    );
  }

  return (
    !site ||

    [
      "same-origin",
      "none",
    ].includes(site)
  );
}

/* ======================================================
   SAFE LOCAL REDIRECT
====================================================== */

function localRedirect(
  value,
  fallback = DEFAULT_LOGIN_REDIRECT
) {
  const clean = text(value);

  if (
    !clean.startsWith("/") ||

    clean.startsWith("//") ||

    /[\\\r\n]/.test(clean)
  ) {
    return fallback;
  }

  try {
    const url = new URL(
      clean,

      "https://www.cardleorewards.com"
    );

    return (
      url.origin ===
      "https://www.cardleorewards.com"
    )

      ? `${url.pathname}${url.search}${url.hash}`

      : fallback;

  } catch {
    return fallback;
  }
}

/* ======================================================
   SAFE ERROR RESPONSE
====================================================== */

function sendFailure(res, error) {
  return res
    .status(error.status)
    .json({
      success: false,

      ok: false,

      error:
        error.code.toLowerCase(),

      code:
        error.code,

      message:
        error.message,

      ...(
        error.details
          ? {
              details:
                error.details,
            }
          : {}
      ),

      ...(
        error.code === "RATE_LIMITED"

          ? {
              retryAfter:
                error.details
                  ?.retryAfter ?? null,
            }

          : {}
      ),
    });
}

/* ======================================================
   SIGNUP SERVICE FACTORY
====================================================== */

export function createSignupHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  resolveSponsor = async options =>
    (
      await import(
        "../lib/referrals.js"
      )
    ).resolveReferralSponsor(options),

  saveReferral = async options =>
    (
      await import(
        "../lib/referrals.js"
      )
    ).linkReferral(options),

  testingService =
    createTestingMembersService({
      authenticate:
        createTestingAdminAuth({
          env,
        }),
    }),

  rateLimit =
    signupRateLimit,

  createPortalAccount = async () => ({
    created: false,

    portalUserId: null,

    loginUrl: null,
  }),

  logger = {
    start:
      logRequestStart,

    success:
      logRequestSuccess,

    error:
      logRequestError,
  },

  now = () => Date.now(),

  makeId = () => crypto.randomUUID(),

  timeoutMs = 8000,
} = {}) {

  if (
    !Number.isInteger(timeoutMs) ||

    timeoutMs < 1 ||

    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid signup timeout."
    );
  }

  /* ====================================================
     REQUEST TIMEOUT
  ==================================================== */

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                unavailable(
                  "REQUEST_TIMEOUT"
                )
              ),

            timeoutMs
          );
        }),
      ]);

    } finally {
      clearTimeout(timer);
    }
  }

  /* ====================================================
     DATABASE EXECUTION
  ==================================================== */

  async function execute(query) {
    if (
      !query ||

      typeof query.abortSignal
        !== "function"
    ) {
      throw unavailable(
        "INVALID_DATABASE_CLIENT"
      );
    }

    return bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );
  }

  /* ====================================================
     DATABASE READ
  ==================================================== */

  async function read(query) {
    const result = await execute(query);

    if (result.error) {
      throw unavailable(
        safeDiagnosticCode(
          result.error.code
        )
      );
    }

    return result.data;
  }

  /* ====================================================
     SERVER TIME
  ==================================================== */

  function currentTime() {
    const time = now();

    if (!Number.isFinite(time)) {
      throw unavailable(
        "INVALID_SERVER_TIME"
      );
    }

    return time;
  }

  /* ====================================================
     SAFE FAILURE LOGGING
  ==================================================== */

  function logFailure(
    req,
    code,
    scope
  ) {
    try {
      logger.error(
        req,

        new Error(code),

        { scope }
      );

    } catch {
      // Logging failure must not interrupt signup.
    }
  }

  /* ====================================================
     EXISTING MEMBER LOOKUP
  ==================================================== */

  async function existingByEmail(
    client,
    email
  ) {
    const matches = await read(
      client
        .from("signups")
        .select("*")
        .ilike(
          "email",

          email.replace(
            /[\\%_]/g,
            "\\$&"
          )
        )
        .limit(2)
    );

    if (!Array.isArray(matches)) {
      throw unavailable(
        "INVALID_LOOKUP_RESPONSE"
      );
    }

    if (matches.length > 1) {
      throw conflict();
    }

    return matches[0] || null;
  }

  /* ====================================================
     PROTECTED SIGNUP RECOVERY

     Existing active or paid accounts cannot
     restart registration.
  ==================================================== */

  function resumable(
    record,
    fingerprint,
    password
  ) {
    const flow = parseFlow(record);

    if (
      isSynthetic(record) ||

      !flow ||

      ![
        "pending",
        "invited",
        "payment_pending",
      ].includes(
        text(record.status)
          .toLowerCase()
      ) ||

      text(record.payment_status)
        .toLowerCase() === "paid" ||

      text(record.membership_status)
        .toLowerCase() === "active" ||

      !equal(
        record.password_hash,
        hashPassword(password)
      ) ||

      !equal(
        flow.fingerprint,
        fingerprint
      )
    ) {
      return null;
    }

    const age =
      currentTime() -
      Date.parse(flow.createdAt);

    if (
      age < 0 ||

      age > RESUME_WINDOW_MS
    ) {
      return null;
    }

    return flow;
  }

  /* ====================================================
     COMPLETE REFERRAL SETUP
  ==================================================== */

  async function completeReferral(
    client,
    record,
    flow
  ) {
    if (flow.status === "complete") {
      return record;
    }

    if (flow.sponsorMemberId) {
      const result = await bounded(
        saveReferral({
          recruitedMemberId:
            record.id,

          sponsorMemberId:
            flow.sponsorMemberId,
        })
      );

      if (result?.linked !== true) {
        throw unavailable(
          "REFERRAL_LINK_FAILED"
        );
      }
    }

    const notes =
      FLOW_PREFIX +

      JSON.stringify({
        ...flow,

        status: "complete",
      });

    const result = await execute(
      client
        .from("signups")
        .update({
          notes,

          updated_at:
            new Date(
              currentTime()
            ).toISOString(),
        })
        .eq("id", record.id)
        .eq("notes", record.notes)
        .select("*")
        .maybeSingle()
    );

    if (result.error) {
      throw unavailable(
        safeDiagnosticCode(
          result.error.code
        )
      );
    }

    if (result.data) {
      return result.data;
    }

    /* Recover a matching concurrent update. */

    const latest = await read(
      client
        .from("signups")
        .select("*")
        .eq("id", record.id)
        .maybeSingle()
    );

    const saved = parseFlow(latest);

    if (
      !saved ||

      saved.status !== "complete" ||

      !equal(
        saved.fingerprint,
        flow.fingerprint
      )
    ) {
      throw unavailable(
        "SIGNUP_FLOW_CONFLICT"
      );
    }

    return latest;
  }

  /* ====================================================
     MAIN SIGNUP HANDLER
  ==================================================== */

  return async function handler(req, res) {
    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Vary",
      "Authorization, Origin"
    );

    res.setHeader(
      "X-Content-Type-Options",
      "nosniff"
    );

    try {
      logger.start(req, {
        scope: "signup",
      });

    } catch {
      // Logging is optional.
    }

    /* ==================================================
       POST REQUESTS ONLY
    ================================================== */

    if (req.method !== "POST") {
      res.setHeader(
        "Allow",
        "POST"
      );

      return sendFailure(
        res,

        failure(
          405,
          "METHOD_NOT_ALLOWED",
          "Method not allowed. Use POST."
        )
      );
    }

    let stage = "rate_limit";

    try {
      /* ================================================
         RATE LIMIT
      ================================================ */

      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        return sendFailure(
          res,

          failure(
            429,
            "RATE_LIMITED",
            "Too many signup attempts. Please try again later.",

            {
              retryAfter:
                limit?.retryAfter ?? null,
            }
          )
        );
      }

      /* ================================================
         REQUEST VALIDATION
      ================================================ */

      stage = "request_validation";

      if (!allowedRequest(req, env)) {
        throw failure(
          403,
          "ORIGIN_NOT_ALLOWED",
          "This signup request origin is not allowed."
        );
      }

      const rawBody =
        getRequestBody(req);

      /* ================================================
         PROTECTED TEST MEMBER REGISTRATION
      ================================================ */

      if (
        rawBody.action ===
        "create_test_member"
      ) {
        stage = "testing_configuration";

        const config =
          getTestingConfiguration(env);

        const origin =
          req.headers?.origin;

        const site =
          req.headers?.["sec-fetch-site"];

        if (
          (
            origin !== undefined &&

            origin !== config.siteOrigin
          ) ||

          (
            site !== undefined &&

            ![
              "same-origin",
              "none",
            ].includes(site)
          )
        ) {
          throw failure(
            403,
            "ORIGIN_NOT_ALLOWED",
            "Use the dedicated staging administrator site."
          );
        }

        const input =
          validateManualTestSignup(
            rawBody
          );

        stage = "testing_member_creation";

        const result = await bounded(
          testingService.createMembers(
            req,
            input
          )
        );

        const entry =
          result?.members?.[0];

        if (
          result?.simulated !== true ||

          result.count !== 1 ||

          entry?.member?.simulated !== true ||

          (
            input.referralCode &&

            entry.referralLinked !== true
          )
        ) {
          throw unavailable(
            "INVALID_TEST_MEMBER_RESULT"
          );
        }

        return created(
          res,

          {
            ...entry.member,

            duplicate:
              entry.duplicate === true,

            simulated:
              true,

            signupComplete:
              true,

            paymentVerified:
              false,

            founderSeatReserved:
              false,

            referralLinked:
              entry.referralLinked === true,
          },

          "Test account saved. Use the Testing Center to simulate payments.",

          {
            redirectTo:
              "/admin/financial-tester.html#testing-center",
          }
        );
      }

      /* ================================================
         ORDINARY SIGNUP VALIDATION
      ================================================ */

      stage = "signup_validation";

      requireOrdinarySignup(
        rawBody,
        env
      );

      const body =
        normalizeSignupPayload(
          rawBody
        );

      const validation =
        validateSignupInput(
          body,

          {
            requirePassword: true,

            requireState: true,
          }
        );

      /* ================================================
         PHONE, CITY AND ADDRESS VALIDATION
      ================================================ */

      const contact = validateContact(
        body,

        validation.values,

        validation.errors
      );

      /* ================================================
         NAME VALIDATION
      ================================================ */

      for (
        const field of [
          "firstName",
          "lastName",
        ]
      ) {
        if (
          /\p{N}/u.test(
            text(body[field])
          )
        ) {
          validation.errors[field] =
            "Names cannot contain numbers.";
        }
      }

      if (
        !validation.valid ||

        Object.keys(
          validation.errors
        ).length
      ) {
        return sendFailure(
          res,

          failure(
            400,
            "SIGNUP_VALIDATION_FAILED",
            "Please correct the highlighted fields.",
            validation.errors
          )
        );
      }

      const values = {
        ...validation.values,

        ...contact,
      };

      /* ================================================
         SERVER-CONTROLLED PRICING
      ================================================ */

      const billing = quote(
        values.membershipType,

        currentTime()
      );

      if (
        isSynthetic({
          email: values.email,

          source: body.source,
        })
      ) {
        throw failure(
          400,
          "RESERVED_TEST_IDENTITY",
          "This account identity is reserved for the Testing Center."
        );
      }

      const fingerprint =
        requestFingerprint(
          values,

          body.source
        );

      /* ================================================
         DATABASE CONNECTION
      ================================================ */

      stage = "database_connection";

      const client = await bounded(
        getClient()
      );

      if (
        !client ||

        typeof client.from !== "function"
      ) {
        throw unavailable(
          "INVALID_DATABASE_CLIENT"
        );
      }

      /* ================================================
         DUPLICATE ACCOUNT PROTECTION
      ================================================ */

      stage = "existing_member_lookup";

      let record = await existingByEmail(
        client,

        values.email
      );

      let flow;

      let resumed = false;

      let inserted = false;

      if (record) {
        flow = resumable(
          record,

          fingerprint,

          values.password
        );

        if (!flow) {
          throw conflict();
        }

        resumed = true;

      } else {
        /* ==============================================
           REFERRAL SPONSOR VERIFICATION
        ============================================== */

        let sponsor = null;

        if (values.referralCode) {
          stage = "referral_lookup";

          try {
            sponsor = await bounded(
              resolveSponsor({
                referralCode:
                  values.referralCode,
              })
            );

          } catch (error) {
            if (
              [
                "REFERRAL_CODE_REQUIRED",

                "REFERRAL_CODE_NOT_UNIQUE_OR_FOUND",
              ].includes(error?.code)
            ) {
              throw failure(
                400,
                "INVALID_REFERRAL_CODE",
                "The referral code could not be verified.",

                {
                  referralCode:
                    "Use a valid saved referral code.",
                }
              );
            }

            throw unavailable(
              safeDiagnosticCode(
                error?.code
              )
            );
          }

          if (
            !UUID.test(
              sponsor?.memberId || ""
            )
          ) {
            throw unavailable(
              "INVALID_SPONSOR_RESPONSE"
            );
          }

          if (
            sponsor.canRecruit !== true
          ) {
            throw failure(
              409,
              "REFERRAL_SPONSOR_NOT_ELIGIBLE",
              "This sponsor cannot currently recruit new members."
            );
          }
        }

        /* ==============================================
           GENERATE SIGNUP ID
        ============================================== */

        const signupId = makeId();

        if (!UUID.test(signupId)) {
          throw unavailable(
            "INVALID_SIGNUP_ID"
          );
        }

        const at = new Date(
          currentTime()
        ).toISOString();

        /* ==============================================
           SIGNUP FLOW DOCUMENT
        ============================================== */

        flow = {
          version: 1,

          status: "pending_referral",

          fingerprint,

          requestedMembershipType:
            values.membershipType,

          enrollmentState:
            values.state,

          referralCode:
            values.referralCode,

          sponsorMemberId:
            sponsor?.memberId || null,

          createdAt:
            at,
        };

        /* ==============================================
           SUPABASE SIGNUP RECORD

           Payment and activation remain pending.
           Only verified payment processing grants
           paid membership.
        ============================================== */

        const payload = {
          id:
            signupId,

          first_name:
            values.firstName || "",

          last_name:
            values.lastName || "",

          full_name:
            `${values.firstName} ${values.lastName}`,

          email:
            values.email,

          /* Required contact information */

          phone:
            values.phone,

          city:
            values.city,

          state:
            values.state,

          /* Required mailing address */

          address_line_1:
            values.addressLine1,

          /* Optional apartment or suite */

          address_line_2:
            values.addressLine2 || null,

          /* Preserve ZIP code leading zeros */

          postal_code:
            values.postalCode,

          /* Referral information */

          referral_name:
            values.referralName || null,

          /* Existing non-null database column */

          interest:
            values.interest || "",

          goals:
            values.goals || null,

          agreed:
            true,

          /* No automatic activation */

          status:
            "pending",

          password_hash:
            hashPassword(
              values.password
            ),

          portal_login_url:
            DEFAULT_LOGIN_REDIRECT,

          portal_user_id:
            null,

          /* Unique member referral code */

          referral_code:
            `cl-${signupId.replace(/-/g, "")}`,

          source:
            body.source,

          signup_page:
            values.membershipType ===
              MEMBERSHIP_TYPES.FOUNDER

              ? "founders.html"

              : "signup.html",

          notes:
            FLOW_PREFIX +
            JSON.stringify(flow),

          created_at:
            at,

          updated_at:
            at,
        };

        /* ==============================================
           INSERT NEW MEMBER
        ============================================== */

        stage = "member_insert";

        const result = await execute(
          client
            .from("signups")
            .insert(payload)
            .select("*")
            .single()
        );

        if (result.error) {
          const dbCode =
            result.error.code;

          if (dbCode === "23505") {
            /*
             * Recover a matching concurrent signup
             * without creating a duplicate account.
             */

            record = await existingByEmail(
              client,

              values.email
            );

            flow = record

              ? resumable(
                  record,

                  fingerprint,

                  values.password
                )

              : null;

            if (!flow) {
              throw conflict();
            }

            resumed = true;

          } else if (
            [
              "42703",
              "PGRST204",
              "23514",
            ].includes(dbCode)
          ) {
            throw failure(
              503,
              "SIGNUP_SCHEMA_UPDATE_REQUIRED",
              "The signup database schema requires review before registration can continue.",

              {
                retrySameSignup:
                  true,
              }
            );

          } else {
            /*
             * Log safe database diagnostics.
             * Never log submitted account details.
             */

            const columnMatch =
              typeof result.error.message ===
                "string"

                ? result.error.message.match(
                    /null value in column "([a-zA-Z_][a-zA-Z0-9_]*)" /
                  )

                : null;

            console.error(
              "CARDLEO_SIGNUP_INSERT_FAILURE",

              {
                stage,

                code:
                  safeDiagnosticCode(
                    dbCode
                  ),

                ...(
                  columnMatch
                    ? {
                        column:
                          columnMatch[1],
                      }
                    : {}
                ),
              }
            );

            throw unavailable(
              safeDiagnosticCode(
                dbCode
              )
            );
          }

        } else {
          record = result.data;

          inserted = true;
        }

        if (
          !record ||

          !UUID.test(record.id)
        ) {
          throw unavailable(
            "INVALID_INSERT_RESPONSE"
          );
        }
      }

      /* ================================================
         COMPLETE REFERRAL CONNECTION

         Registration only establishes the relationship.
         Verified payment processing creates eligible
         financial reward awards.
      ================================================ */

      stage = "referral_completion";

      try {
        record = await completeReferral(
          client,

          record,

          flow
        );

      } catch (error) {
        console.error(
          "CARDLEO_SIGNUP_REFERRAL_FAILURE",

          {
            stage,

            code:
              safeDiagnosticCode(
                error?.internalCode ||
                error?.code
              ),
          }
        );

        logFailure(
          req,

          "SIGNUP_REFERRAL_SETUP_INCOMPLETE",

          "signup_referral"
        );

        throw failure(
          503,
          "SIGNUP_REFERRAL_SETUP_INCOMPLETE",
          "Your account was saved, but setup is incomplete. Retry the same signup with the same password.",

          {
            accountCreated:
              true,

            retrySameSignup:
              true,
          }
        );
      }

      /* ================================================
         OPTIONAL PORTAL ACCOUNT PROVISIONING
      ================================================ */

      let redirectTo =
        DEFAULT_REDIRECT;

      if (inserted) {
        stage = "portal_provisioning";

        try {
          const portal = await bounded(
            createPortalAccount({
              id:
                record.id,

              email:
                record.email,

              fullName:
                record.full_name,

              requestedMembershipType:
                flow.requestedMembershipType,
            })
          );

          if (portal?.created === true) {
            if (
              !UUID.test(
                portal.portalUserId || ""
              )
            ) {
              throw unavailable(
                "INVALID_PORTAL_USER_ID"
              );
            }

            const loginUrl =
              localRedirect(
                portal.loginUrl
              );

            const updated = await execute(
              client
                .from("signups")
                .update({
                  status:
                    "invited",

                  portal_user_id:
                    portal.portalUserId,

                  portal_login_url:
                    loginUrl,

                  updated_at:
                    new Date(
                      currentTime()
                    ).toISOString(),
                })
                .eq("id", record.id)
                .eq("status", "pending")
                .select("*")
                .maybeSingle()
            );

            if (
              updated.error ||
              !updated.data
            ) {
              throw unavailable(
                safeDiagnosticCode(
                  updated.error?.code
                )
              );
            }

            record = updated.data;

            redirectTo = loginUrl;
          }

        } catch (error) {
          console.error(
            "CARDLEO_SIGNUP_PORTAL_FAILURE",

            {
              stage,

              code:
                safeDiagnosticCode(
                  error?.internalCode ||
                  error?.code
                ),
            }
          );

          logFailure(
            req,

            "SIGNUP_PORTAL_SETUP_FAILED",

            "signup_portal_create"
          );
        }
      }

      /* ================================================
         SUCCESSFUL REGISTRATION LOG
      ================================================ */

      stage = "signup_response";

      try {
        logger.success(req, {
          scope:
            "signup",

          signupId:
            record.id,

          status:
            record.status,

          resumed,
        });

      } catch {
        // Logging must not interrupt the response.
      }

      /* ================================================
         SIGNUP RESPONSE

         Regular:
         $45 today and $20 monthly.

         Founder:
         $1,000 lifetime.

         Payment remains unverified until Stripe
         confirms successful collection.
      ================================================ */

      return created(
        res,

        {
          id:
            record.id,

          email:
            record.email,

          fullName:
            record.full_name ||

            `${values.firstName} ${values.lastName}`,

          status:
            record.status || "pending",

          hasPassword:
            Boolean(
              record.password_hash
            ),

          portalLoginUrl:
            localRedirect(
              record.portal_login_url
            ),

          referralCode:
            record.referral_code ||
            null,

          requestedMembershipType:
            flow.requestedMembershipType,

          enrollmentState:
            flow.enrollmentState,

          signupComplete:
            true,

          referralLinked:
            Boolean(
              flow.sponsorMemberId
            ),

          paymentVerified:
            false,

          founderSeatReserved:
            false,

          /* Server-controlled membership pricing */

          ...billing,

          resumed,
        },

        "Signup received successfully. Membership benefits require verified payment.",

        {
          redirectTo,
        }
      );

    } catch (error) {
      /* ================================================
         SAFE ERROR HANDLING
      ================================================ */

      const safeError =
        error instanceof SignupError ||

        error instanceof TestingConfigurationError ||

        error instanceof TestingMemberError ||

        error instanceof AdminAuthError

          ? error

          : unavailable();

      const diagnosticCode =
        safeDiagnosticCode(
          error?.internalCode ||
          error?.code
        );

      /*
       * Never log passwords, tokens, request bodies,
       * submitted addresses or database rows.
       */

      console.error(
        "CARDLEO_SIGNUP_FAILURE",

        {
          stage,

          code:
            diagnosticCode,

          status:
            safeError.status,
        }
      );

      logFailure(
        req,

        safeError.code,

        "signup"
      );

      if (
        !res.headersSent &&
        !res.writableEnded
      ) {
        return sendFailure(
          res,

          safeError
        );
      }
    }
  };
}

/* ======================================================
   DEFAULT EXPORT
====================================================== */

export default createSignupHandler();