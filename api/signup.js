/**
 * Card Leo Rewards — File 149
 * Path: api/signup.js
 * Endpoint: POST /api/signup
 *
 * Regular and founder account registration.
 * Protected staging test registration.
 * Referral verification and signup recovery.
 *
 * Signup does not activate paid membership.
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

import { created } from "../lib/responses.js";

import {
  validateSignupInput,
  normalizeUSState,
  normalizeReferralCode,
} from "../lib/validation.js";

import {
  MEMBERSHIP_TYPES,
  getMembershipCharges,
} from "../lib/program-rules.js";

import {
  signupRateLimit,
} from "../lib/rate-limit.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError,
} from "../lib/logger.js";

/* ============================================================
   CONFIGURATION
============================================================ */

const DEFAULT_REDIRECT = "/thank-you.html";
const DEFAULT_LOGIN_REDIRECT = "/login.html";

const TEST_SOURCE = "testing-center";
const TEST_EMAIL_DOMAIN = "@cardleo-test.invalid";
const FLOW_PREFIX = "cardleo_signup_v1:";

const MAX_BODY_BYTES = 16384;
const RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = value =>
  typeof value === "string" ? value.trim() : "";

/* ============================================================
   ERRORS
============================================================ */

class SignupError extends Error {
  constructor(status, code, message, details = null) {
    super(message);

    this.name = "SignupError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function failure(status, code, message, details) {
  return new SignupError(status, code, message, details);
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

function safeDiagnosticCode(value) {
  return typeof value === "string" &&
    /^[A-Za-z0-9_]{1,80}$/.test(value)
    ? value
    : "UNEXPECTED_ERROR";
}

/* ============================================================
   PASSWORD COMPATIBILITY
============================================================ */

// Preserves compatibility with the existing login system.
// Upgrade password hashing together with login and recovery.

function hashPassword(password) {
  return crypto
    .createHash("sha256")
    .update(password)
    .digest("hex");
}

function equal(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));

  return (
    a.length > 0 &&
    a.length === b.length &&
    crypto.timingSafeEqual(a, b)
  );
}

/* ============================================================
   SIGNUP INTENT
============================================================ */

function parseFlow(record) {
  const notes = record?.notes;

  if (
    typeof notes !== "string" ||
    !notes.startsWith(FLOW_PREFIX) ||
    notes.length > 8192
  ) {
    return null;
  }

  try {
    const flow = JSON.parse(
      notes.slice(FLOW_PREFIX.length)
    );

    if (
      flow.version !== 1 ||
      !["pending_referral", "complete"].includes(flow.status) ||
      ![
        MEMBERSHIP_TYPES.REGULAR,
        MEMBERSHIP_TYPES.FOUNDER,
      ].includes(flow.requestedMembershipType) ||
      !/^[a-f0-9]{64}$/.test(flow.fingerprint || "") ||
      (
        flow.sponsorMemberId !== null &&
        !UUID.test(flow.sponsorMemberId || "")
      ) ||
      !Number.isFinite(Date.parse(flow.createdAt))
    ) {
      return null;
    }

    return flow;
  } catch {
    return null;
  }
}

export function getSignupIntent(record) {
  const flow = parseFlow(record);

  if (!flow) return null;

  return Object.freeze({
    status: flow.status,
    requestedMembershipType: flow.requestedMembershipType,
    enrollmentState: normalizeUSState(flow.enrollmentState),
    sponsorMemberId: flow.sponsorMemberId,
    paymentVerified: false,
  });
}

/* ============================================================
   REQUEST BODY
============================================================ */

function getRequestBody(req) {
  let body = req?.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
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

  if (!body || typeof body !== "object" || Array.isArray(body)) {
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

  if (Buffer.byteLength(encoded, "utf8") > MAX_BODY_BYTES) {
    throw failure(
      413,
      "SIGNUP_BODY_TOO_LARGE",
      "The signup request is too large."
    );
  }

  return body;
}

/* ============================================================
   TEST ACCOUNT PROTECTION
============================================================ */

function isSynthetic(record) {
  return (
    text(record?.source).toLowerCase() === TEST_SOURCE ||
    text(record?.email)
      .toLowerCase()
      .endsWith(TEST_EMAIL_DOMAIN)
  );
}

function originOf(value) {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

function isTestingDeployment(env) {
  if (text(env.CARDLEO_TESTING_ENABLED) === "true") {
    return true;
  }

  const reference = text(
    env.CARDLEO_TEST_SUPABASE_PROJECT_REF
  );

  const stageOrigin = originOf(
    text(env.CARDLEO_TEST_SITE_URL)
  );

  const testDatabase = reference && [
    env.SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.VITE_SUPABASE_URL,
  ].some(
    value =>
      originOf(value) ===
      `https://${reference}.supabase.co`
  );

  const testSite = stageOrigin && [
    env.CARDLEO_SITE_URL,
    env.APP_BASE_URL,
    env.SITE_URL,
    env.APP_URL,
    env.NEXT_PUBLIC_SITE_URL,
    env.NEXT_PUBLIC_APP_URL,
    env.VITE_SITE_URL,
    env.URL,
  ].some(value => originOf(value) === stageOrigin);

  return Boolean(testDatabase || testSite);
}

function requireOrdinarySignup(body, env) {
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

/* ============================================================
   MANUAL TEST SIGNUP VALIDATION
============================================================ */

function validateManualTestSignup(body) {
  const allowedFields = [
    "action",
    "scenarioId",
    "member",
    "referralCode",
  ];

  if (Object.keys(body).some(key => !allowedFields.includes(key))) {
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
      key => !allowedMemberFields.includes(key)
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
    errors.scenarioId = "Select an active testing scenario.";
  }

  if (
    !Number.isInteger(member.slotNumber) ||
    member.slotNumber < 1 ||
    member.slotNumber > 500
  ) {
    errors.slotNumber = "Choose a slot between 1 and 500.";
  }

  for (const field of ["firstName", "lastName"]) {
    const name = text(member[field]);

    if (/\p{N}/u.test(name)) {
      errors[field] = "Names cannot contain numbers.";
    } else if (
      name.length < 2 ||
      name.length > 80 ||
      /[\x00-\x1f\x7f]/.test(name)
    ) {
      errors[field] = "Enter a name between 2 and 80 characters.";
    }
  }

  if (!normalizeUSState(member.state)) {
    errors.state = "Select a valid US enrollment state.";
  }

  if (!["regular", "founder"].includes(member.membershipType)) {
    errors.membershipType = "Choose regular or founder membership.";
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

  const referralCode = normalizeReferralCode(
    body.referralCode
  );

  if (
    body.referralCode !== undefined &&
    (
      typeof body.referralCode !== "string" ||
      (text(body.referralCode) && !referralCode)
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
    scenarioId: body.scenarioId,
    members: [member],
    ...(referralCode ? { referralCode } : {}),
  };
}

/* ============================================================
   SIGNUP NORMALIZATION
============================================================ */

function normalizeSignupPayload(body) {
  const fullName = text(
    body.fullName || body.full_name
  );

  const parts = fullName.split(/\s+/).filter(Boolean);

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

/* ============================================================
   SIGNUP FINGERPRINT
============================================================ */

function requestFingerprint(values, source) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        values.firstName,
        values.lastName,
        values.email,
        values.phone,
        values.city,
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

/* ============================================================
   ORIGIN VALIDATION
============================================================ */

function allowedRequest(req, env) {
  const origin = req.headers?.origin;
  const site = req.headers?.["sec-fetch-site"];

  if (Array.isArray(origin) || Array.isArray(site)) {
    return false;
  }

  const allowed = new Set([
    "https://cardleorewards.com",
    "https://www.cardleorewards.com",
  ]);

  for (const value of [
    env.CARDLEO_SITE_URL,
    env.APP_BASE_URL,
  ]) {
    if (!text(value)) continue;

    try {
      allowed.add(new URL(value).origin);
    } catch {
      throw unavailable("INVALID_SITE_URL");
    }
  }

  if (origin) {
    return typeof origin === "string" && allowed.has(origin);
  }

  return !site || ["same-origin", "none"].includes(site);
}

/* ============================================================
   SAFE REDIRECT
============================================================ */

function localRedirect(value, fallback = DEFAULT_LOGIN_REDIRECT) {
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

    return url.origin === "https://www.cardleorewards.com"
      ? `${url.pathname}${url.search}${url.hash}`
      : fallback;
  } catch {
    return fallback;
  }
}

/* ============================================================
   ERROR RESPONSE
============================================================ */

function sendFailure(res, error) {
  return res.status(error.status).json({
    success: false,
    ok: false,
    error: error.code.toLowerCase(),
    code: error.code,
    message: error.message,

    ...(error.details
      ? { details: error.details }
      : {}),

    ...(error.code === "RATE_LIMITED"
      ? {
          retryAfter: error.details?.retryAfter ?? null,
        }
      : {}),
  });
}

/* ============================================================
   SIGNUP HANDLER FACTORY
============================================================ */

export function createSignupHandler({
  env = process.env,

  getClient = async () =>
    (await import("../lib/supabase-admin.js")).supabaseAdmin,

  resolveSponsor = async options =>
    (await import("../lib/referrals.js"))
      .resolveReferralSponsor(options),

  saveReferral = async options =>
    (await import("../lib/referrals.js"))
      .linkReferral(options),

  testingService = createTestingMembersService({
    authenticate: createTestingAdminAuth({ env }),
  }),

  rateLimit = signupRateLimit,

  createPortalAccount = async () => ({
    created: false,
    portalUserId: null,
    loginUrl: null,
  }),

  logger = {
    start: logRequestStart,
    success: logRequestSuccess,
    error: logRequestError,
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
    throw new TypeError("Invalid signup timeout.");
  }

  /* ==========================================================
     TIMEOUT
  ========================================================== */

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(unavailable("REQUEST_TIMEOUT")),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /* ==========================================================
     DATABASE HELPERS
  ========================================================== */

  async function execute(query) {
    if (!query || typeof query.abortSignal !== "function") {
      throw unavailable("INVALID_DATABASE_CLIENT");
    }

    return bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );
  }

  async function read(query) {
    const result = await execute(query);

    if (result.error) {
      throw unavailable(
        safeDiagnosticCode(result.error.code)
      );
    }

    return result.data;
  }

  function currentTime() {
    const time = now();

    if (!Number.isFinite(time)) {
      throw unavailable("INVALID_SERVER_TIME");
    }

    return time;
  }

  function logFailure(req, code, scope) {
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

  /* ==========================================================
     EXISTING ACCOUNT LOOKUP
  ========================================================== */

  async function existingByEmail(client, email) {
    const matches = await read(
      client
        .from("signups")
        .select("*")
        .ilike(
          "email",
          email.replace(/[\\%_]/g, "\\$&")
        )
        .limit(2)
    );

    if (!Array.isArray(matches)) {
      throw unavailable("INVALID_LOOKUP_RESPONSE");
    }

    if (matches.length > 1) {
      throw conflict();
    }

    return matches[0] || null;
  }

  /* ==========================================================
     SIGNUP RECOVERY
  ========================================================== */

  function resumable(record, fingerprint, password) {
    const flow = parseFlow(record);

    if (
      isSynthetic(record) ||
      !flow ||
      !equal(record.password_hash, hashPassword(password)) ||
      !equal(flow.fingerprint, fingerprint)
    ) {
      return null;
    }

    const age = currentTime() - Date.parse(flow.createdAt);

    if (age < 0 || age > RESUME_WINDOW_MS) {
      return null;
    }

    return flow;
  }

  /* ==========================================================
     REFERRAL COMPLETION
  ========================================================== */

  async function completeReferral(client, record, flow) {
    if (flow.status === "complete") {
      return record;
    }

    if (flow.sponsorMemberId) {
      const result = await bounded(
        saveReferral({
          recruitedMemberId: record.id,
          sponsorMemberId: flow.sponsorMemberId,
        })
      );

      if (result?.linked !== true) {
        throw unavailable("REFERRAL_LINK_FAILED");
      }
    }

    const notes = FLOW_PREFIX + JSON.stringify({
      ...flow,
      status: "complete",
    });

    const result = await execute(
      client
        .from("signups")
        .update({
          notes,
          updated_at: new Date(currentTime()).toISOString(),
        })
        .eq("id", record.id)
        .eq("notes", record.notes)
        .select("*")
        .maybeSingle()
    );

    if (result.error) {
      throw unavailable(
        safeDiagnosticCode(result.error.code)
      );
    }

    if (result.data) {
      return result.data;
    }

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
      !equal(saved.fingerprint, flow.fingerprint)
    ) {
      throw unavailable("SIGNUP_FLOW_CONFLICT");
    }

    return latest;
  }

  /* ==========================================================
     MAIN REQUEST HANDLER
  ========================================================== */

  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Vary", "Authorization, Origin");
    res.setHeader("X-Content-Type-Options", "nosniff");

    try {
      logger.start(req, { scope: "signup" });
    } catch {
      // Logging is optional.
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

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
      /* ======================================================
         RATE LIMIT
      ====================================================== */

      const limit = await bounded(rateLimit(req, res));

      if (res.writableEnded) return;

      if (limit?.allowed !== true) {
        return sendFailure(
          res,
          failure(
            429,
            "RATE_LIMITED",
            "Too many signup attempts. Please try again later.",
            {
              retryAfter: limit?.retryAfter ?? null,
            }
          )
        );
      }

      /* ======================================================
         REQUEST VALIDATION
      ====================================================== */

      stage = "request_validation";

      if (!allowedRequest(req, env)) {
        throw failure(
          403,
          "ORIGIN_NOT_ALLOWED",
          "This signup request origin is not allowed."
        );
      }

      const rawBody = getRequestBody(req);

      /* ======================================================
         PROTECTED STAGING TEST REGISTRATION
      ====================================================== */

      if (rawBody.action === "create_test_member") {
        stage = "testing_configuration";

        const config = getTestingConfiguration(env);
        const origin = req.headers?.origin;
        const site = req.headers?.["sec-fetch-site"];

        if (
          (origin !== undefined && origin !== config.siteOrigin) ||
          (
            site !== undefined &&
            !["same-origin", "none"].includes(site)
          )
        ) {
          throw failure(
            403,
            "ORIGIN_NOT_ALLOWED",
            "Use the dedicated staging administrator site."
          );
        }

        const input = validateManualTestSignup(rawBody);

        stage = "testing_member_creation";

        const result = await bounded(
          testingService.createMembers(req, input)
        );

        const entry = result?.members?.[0];

        if (
          result?.simulated !== true ||
          result.count !== 1 ||
          entry?.member?.simulated !== true ||
          (input.referralCode && entry.referralLinked !== true)
        ) {
          throw unavailable("INVALID_TEST_MEMBER_RESULT");
        }

        return created(
          res,
          {
            ...entry.member,
            duplicate: entry.duplicate === true,
            simulated: true,
            signupComplete: true,
            paymentVerified: false,
            founderSeatReserved: false,
            referralLinked: entry.referralLinked === true,
          },
          "Test account saved. Use the Testing Center to simulate payments.",
          {
            redirectTo: "/admin/financial-tester.html#testing-center",
          }
        );
      }

      /* ======================================================
         STANDARD MEMBER SIGNUP
      ====================================================== */

      stage = "signup_validation";

      requireOrdinarySignup(rawBody, env);

      const body = normalizeSignupPayload(rawBody);

      const validation = validateSignupInput(
        body,
        {
          requirePassword: true,
          requireState: true,
        }
      );

      for (const field of ["firstName", "lastName"]) {
        if (/\p{N}/u.test(text(body[field]))) {
          validation.errors[field] =
            "Names cannot contain numbers.";
        }
      }

      if (
        !validation.valid ||
        Object.keys(validation.errors).length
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

      const values = validation.values;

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

      const fingerprint = requestFingerprint(
        values,
        body.source
      );

      /* ======================================================
         SUPABASE CONNECTION
      ====================================================== */

      stage = "database_connection";

      const client = await bounded(getClient());

      if (!client || typeof client.from !== "function") {
        throw unavailable("INVALID_DATABASE_CLIENT");
      }

      /* ======================================================
         EXISTING ACCOUNT CHECK
      ====================================================== */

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
        /* ====================================================
           REFERRAL SPONSOR VERIFICATION
        ==================================================== */

        let sponsor = null;

        if (values.referralCode) {
          stage = "referral_lookup";

          try {
            sponsor = await bounded(
              resolveSponsor({
                referralCode: values.referralCode,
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
                  referralCode: "Use a valid saved referral code.",
                }
              );
            }

            throw unavailable(
              safeDiagnosticCode(error?.code)
            );
          }

          if (!UUID.test(sponsor?.memberId || "")) {
            throw unavailable("INVALID_SPONSOR_RESPONSE");
          }

          if (sponsor.canRecruit !== true) {
            throw failure(
              409,
              "REFERRAL_SPONSOR_NOT_ELIGIBLE",
              "This sponsor cannot currently recruit new members."
            );
          }
        }

        /* ====================================================
           GENERATE SIGNUP ID
        ==================================================== */

        const signupId = makeId();

        if (!UUID.test(signupId)) {
          throw unavailable("INVALID_SIGNUP_ID");
        }

        const at = new Date(currentTime()).toISOString();

        /* ====================================================
           SAVE SIGNUP INTENT
        ==================================================== */

        flow = {
          version: 1,
          status: "pending_referral",
          fingerprint,

          requestedMembershipType:
            values.membershipType,

          enrollmentState: values.state,

          referralCode: values.referralCode,

          sponsorMemberId: sponsor?.memberId || null,

          createdAt: at,
        };

        /* ====================================================
           NEW MEMBER DATABASE PAYLOAD

           FIX:
           phone and interest are NOT NULL text columns.
           Use empty strings when optional fields are blank.
        ==================================================== */

        const payload = {
          id: signupId,

          first_name: values.firstName || "",
          last_name: values.lastName || "",

          full_name:
            `${values.firstName} ${values.lastName}`,

          email: values.email,

          // FIX: Supabase requires a non-null text value.
          phone: values.phone || "",

          city: values.city || null,

          state: values.state,

          referral_name: values.referralName || null,

          // FIX: Supabase requires a non-null text value.
          interest: values.interest || "",

          goals: values.goals || null,

          agreed: true,

          // Signup remains pending until payment verification.
          status: "pending",

          password_hash: hashPassword(values.password),

          portal_login_url: DEFAULT_LOGIN_REDIRECT,

          portal_user_id: null,

          referral_code:
            `cl-${signupId.replace(/-/g, "")}`,

          source: body.source,

          signup_page:
            values.membershipType === MEMBERSHIP_TYPES.FOUNDER
              ? "founders.html"
              : "signup.html",

          notes: FLOW_PREFIX + JSON.stringify(flow),

          created_at: at,
          updated_at: at,
        };

        /* ====================================================
           INSERT MEMBER
        ==================================================== */

        stage = "member_insert";

        const result = await execute(
          client
            .from("signups")
            .insert(payload)
            .select("*")
            .single()
        );

        /* ====================================================
           DATABASE ERROR HANDLING
        ==================================================== */

        if (result.error) {
          const dbCode = result.error.code;

          if (dbCode === "23505") {
            // Recover a matching concurrent signup safely.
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
            ["42703", "PGRST204", "23514"].includes(dbCode)
          ) {
            throw failure(
              503,
              "SIGNUP_SCHEMA_UPDATE_REQUIRED",
              "The signup database schema requires review before registration can continue.",
              {
                retrySameSignup: true,
              }
            );

          } else {
            // Log only safe database diagnostics.
            const columnMatch =
              typeof result.error.message === "string"
                ? result.error.message.match(
                    /null value in column "([a-zA-Z_][a-zA-Z0-9_]*)" /
                  )
                : null;

            console.error("CARDLEO_SIGNUP_INSERT_FAILURE", {
              stage,
              code: safeDiagnosticCode(dbCode),
              ...(columnMatch
                ? { column: columnMatch[1] }
                : {}),
            });

            throw unavailable(
              safeDiagnosticCode(dbCode)
            );
          }

        } else {
          record = result.data;
          inserted = true;
        }

        if (!record || !UUID.test(record.id)) {
          throw unavailable("INVALID_INSERT_RESPONSE");
        }
      }

      /* ======================================================
         COMPLETE REFERRAL
      ====================================================== */

      stage = "referral_completion";

      try {
        record = await completeReferral(
          client,
          record,
          flow
        );

      } catch (error) {
        console.error("CARDLEO_SIGNUP_REFERRAL_FAILURE", {
          stage,

          code: safeDiagnosticCode(
            error?.internalCode || error?.code
          ),
        });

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
            accountCreated: true,
            retrySameSignup: true,
          }
        );
      }

      /* ======================================================
         OPTIONAL PORTAL PROVISIONING
      ====================================================== */

      let redirectTo = DEFAULT_REDIRECT;

      if (inserted) {
        stage = "portal_provisioning";

        try {
          const portal = await bounded(
            createPortalAccount({
              id: record.id,
              email: record.email,
              fullName: record.full_name,

              requestedMembershipType:
                flow.requestedMembershipType,
            })
          );

          if (portal?.created === true) {
            if (!UUID.test(portal.portalUserId || "")) {
              throw unavailable("INVALID_PORTAL_USER_ID");
            }

            const loginUrl = localRedirect(
              portal.loginUrl
            );

            const updated = await execute(
              client
                .from("signups")
                .update({
                  status: "invited",

                  portal_user_id: portal.portalUserId,

                  portal_login_url: loginUrl,

                  updated_at: new Date(
                    currentTime()
                  ).toISOString(),
                })
                .eq("id", record.id)
                .eq("status", "pending")
                .select("*")
                .maybeSingle()
            );

            if (updated.error || !updated.data) {
              throw unavailable(
                safeDiagnosticCode(updated.error?.code)
              );
            }

            record = updated.data;
            redirectTo = loginUrl;
          }

        } catch (error) {
          console.error("CARDLEO_SIGNUP_PORTAL_FAILURE", {
            stage,

            code: safeDiagnosticCode(
              error?.internalCode || error?.code
            ),
          });

          logFailure(
            req,
            "SIGNUP_PORTAL_SETUP_FAILED",
            "signup_portal_create"
          );
        }
      }

      /* ======================================================
         SUCCESS LOGGING
      ====================================================== */

      stage = "signup_response";

      try {
        logger.success(req, {
          scope: "signup",
          signupId: record.id,
          status: record.status,
          resumed,
        });
      } catch {
        // Logging must not interrupt the response.
      }

      /* ======================================================
         SUCCESSFUL SIGNUP RESPONSE

         Payment is not verified here.
         Founder seats are reserved through checkout.
      ====================================================== */

      return created(
        res,
        {
          id: record.id,
          email: record.email,

          fullName:
            record.full_name ||
            `${values.firstName} ${values.lastName}`,

          status: record.status || "pending",

          hasPassword: Boolean(record.password_hash),

          portalLoginUrl: localRedirect(
            record.portal_login_url
          ),

          referralCode: record.referral_code || null,

          requestedMembershipType:
            flow.requestedMembershipType,

          enrollmentState: flow.enrollmentState,

          signupComplete: true,

          referralLinked: Boolean(flow.sponsorMemberId),

          paymentVerified: false,

          founderSeatReserved: false,

          charges: getMembershipCharges(
            flow.requestedMembershipType
          ),

          resumed,
        },

        "Signup received successfully. Membership benefits require verified payment.",

        {
          redirectTo,
        }
      );

    } catch (error) {
      /* ======================================================
         CENTRALIZED ERROR HANDLING
      ====================================================== */

      const safeError =
        error instanceof SignupError ||
        error instanceof TestingConfigurationError ||
        error instanceof TestingMemberError ||
        error instanceof AdminAuthError
          ? error
          : unavailable();

      const diagnosticCode = safeDiagnosticCode(
        error?.internalCode || error?.code
      );

      // Never log passwords, tokens, request bodies or database rows.
      console.error("CARDLEO_SIGNUP_FAILURE", {
        stage,
        code: diagnosticCode,
        status: safeError.status,
      });

      logFailure(
        req,
        safeError.code,
        "signup"
      );

      if (!res.headersSent && !res.writableEnded) {
        return sendFailure(
          res,
          safeError
        );
      }
    }
  };
}

/* ============================================================
   VERCEL API ENTRY POINT
============================================================ */

export default createSignupHandler();