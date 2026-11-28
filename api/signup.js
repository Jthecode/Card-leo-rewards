/**
 * Card Leo Rewards — File 15
 *
 * POST /api/signup
 *
 * Creates:
 * - A pending account
 * - A saved referral code
 * - An optional permanent sponsor link
 *
 * This endpoint does not:
 * - Charge a card
 * - Reserve a founder seat
 * - Grant paid membership benefits
 *
 * Requested founder membership is an intent,
 * not a paid lifetime entitlement.
 *
 * Existing login uses SHA-256 password hashes.
 * Preserve that format here.
 *
 * A password-format migration must update login
 * and recovery together.
 *
 * Internal signup intent uses the existing notes text column.
 *
 * Checkout APIs must:
 * - Reject signup intent that is not complete
 * - Route founder intent to founder checkout
 * - Verify actual membership/payment separately
 */

import crypto from "node:crypto";

import {
  created,
} from "../lib/responses.js";

import {
  validateSignupInput,
  normalizeUSState,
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

const DEFAULT_REDIRECT =
  "/thank-you.html";

const DEFAULT_LOGIN_REDIRECT =
  "/login.html";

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

/* ==========================================================================
   ERRORS
============================================================================ */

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

function unavailable() {
  return failure(
    503,
    "SIGNUP_UNAVAILABLE",
    "Unable to complete signup right now. Please try again."
  );
}

function conflict() {
  return failure(
    409,
    "SIGNUP_ALREADY_EXISTS",
    "A signup with this email already exists. Please sign in or reset your password."
  );
}

/* ==========================================================================
   PASSWORD COMPATIBILITY
============================================================================ */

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

/* ==========================================================================
   DURABLE SIGNUP INTENT
============================================================================ */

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

/* ==========================================================================
   REQUEST BODY
============================================================================ */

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

    // Keep raw password and consent types
    // for File 14's validation.
    source:
      text(body.source).slice(0, 100) ||
      "website-signup",
  };
}

function requestFingerprint(
  values,
  source
) {
  // Credential verification is separate.
  // Never persist a password in notes.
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

/* ==========================================================================
   ORIGIN / REDIRECT CHECKS
============================================================================ */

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

  for (const value of [
    env.CARDLEO_SITE_URL,
    env.APP_BASE_URL,
  ]) {
    if (!text(value)) {
      continue;
    }

    try {
      allowed.add(
        new URL(value).origin
      );
    } catch {
      throw unavailable();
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
    ["same-origin", "none"].includes(site)
  );
}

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
      ? (
          `${url.pathname}` +
          `${url.search}` +
          `${url.hash}`
        )
      : fallback;
  } catch {
    return fallback;
  }
}

/* ==========================================================================
   ERROR RESPONSE
============================================================================ */

function sendFailure(res, error) {
  return res.status(error.status).json({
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
        ? { details: error.details }
        : {}
    ),

    ...(
      error.code === "RATE_LIMITED"
        ? {
            retryAfter:
              error.details?.retryAfter ??
              null,
          }
        : {}
    ),
  });
}

/* ==========================================================================
   SIGNUP HANDLER FACTORY
============================================================================ */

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
    throw new TypeError(
      "Invalid signup timeout."
    );
  }

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(unavailable()),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function execute(query) {
    return bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );
  }

  async function read(query) {
    const result = await execute(query);

    if (result.error) {
      throw unavailable();
    }

    return result.data;
  }

  function currentTime() {
    const time = now();

    if (!Number.isFinite(time)) {
      throw unavailable();
    }

    return time;
  }

  function logFailure(
    req,
    code,
    scope
  ) {
    // Database errors can contain row values.
    // Log a redacted code only.
    try {
      logger.error(
        req,
        new Error(code),
        { scope }
      );
    } catch {
      // Logging is not accounting.
    }
  }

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
      throw unavailable();
    }

    if (matches.length > 1) {
      throw conflict();
    }

    return matches[0] || null;
  }

  function resumable(
    record,
    fingerprint,
    password
  ) {
    const flow = parseFlow(record);

    if (
      !flow ||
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
        throw unavailable();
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
      throw unavailable();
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

    const saved =
      parseFlow(latest);

    if (
      !saved ||
      saved.status !== "complete" ||
      !equal(
        saved.fingerprint,
        flow.fingerprint
      )
    ) {
      throw unavailable();
    }

    return latest;
  }

  return async function handler(req, res) {
    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    try {
      logger.start(
        req,
        { scope: "signup" }
      );
    } catch {
      // Continue without logging.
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

    try {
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
                limit?.retryAfter ??
                null,
            }
          )
        );
      }

      if (!allowedRequest(req, env)) {
        throw failure(
          403,
          "ORIGIN_NOT_ALLOWED",
          "This signup request origin is not allowed."
        );
      }

      const body =
        normalizeSignupPayload(
          getRequestBody(req)
        );

      const validation =
        validateSignupInput(
          body,
          {
            requirePassword: true,
            requireState: true,
          }
        );

      if (!validation.valid) {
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

      const values =
        validation.values;

      const fingerprint =
        requestFingerprint(
          values,
          body.source
        );

      const client = await bounded(
        getClient()
      );

      let record =
        await existingByEmail(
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
        let sponsor = null;

        if (values.referralCode) {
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

            throw unavailable();
          }

          if (
            !UUID.test(
              sponsor?.memberId || ""
            )
          ) {
            throw unavailable();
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

        const signupId = makeId();

        if (!UUID.test(signupId)) {
          throw unavailable();
        }

        const at = new Date(
          currentTime()
        ).toISOString();

        flow = {
          version: 1,

          status:
            "pending_referral",

          fingerprint,

          requestedMembershipType:
            values.membershipType,

          enrollmentState:
            values.state,

          referralCode:
            values.referralCode,

          sponsorMemberId:
            sponsor?.memberId ||
            null,

          createdAt:
            at,
        };

        const payload = {
          id:
            signupId,

          first_name:
            values.firstName,

          last_name:
            values.lastName,

          full_name:
            `${values.firstName} ${values.lastName}`,

          email:
            values.email,

          phone:
            values.phone || null,

          city:
            values.city || null,

          state:
            values.state,

          referral_name:
            values.referralName ||
            null,

          interest:
            values.interest ||
            null,

          goals:
            values.goals || null,

          agreed:
            true,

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

        const result = await execute(
          client
            .from("signups")
            .insert(payload)
            .select("*")
            .single()
        );

        if (result.error) {
          if (
            result.error.code ===
            "23505"
          ) {
            record =
              await existingByEmail(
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
            ].includes(
              result.error.code
            )
          ) {
            throw failure(
              503,
              "SIGNUP_SCHEMA_UPDATE_REQUIRED",
              "The signup table must support the pending account, password, referral code and signup-intent fields before registration can continue."
            );
          } else {
            throw unavailable();
          }
        } else {
          record = result.data;
          inserted = true;
        }

        if (
          !record ||
          !UUID.test(record.id)
        ) {
          throw unavailable();
        }
      }

      try {
        record =
          await completeReferral(
            client,
            record,
            flow
          );
      } catch {
        logFailure(
          req,
          "SIGNUP_REFERRAL_SETUP_INCOMPLETE",
          "signup_referral"
        );

        throw failure(
          503,
          "SIGNUP_REFERRAL_SETUP_INCOMPLETE",
          "Your account was saved, but setup is incomplete. Retry the same signup with the same password to finish safely.",
          {
            accountCreated: true,
            retrySameSignup: true,
          }
        );
      }

      // Preserve the optional portal hook.
      // It is a no-op by default.
      //
      // It cannot grant paid benefits.
      // Completed retries never recreate it.
      let redirectTo =
        DEFAULT_REDIRECT;

      if (inserted) {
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

          if (
            portal?.created === true
          ) {
            if (
              !UUID.test(
                portal.portalUserId ||
                ""
              )
            ) {
              throw unavailable();
            }

            const loginUrl =
              localRedirect(
                portal.loginUrl
              );

            const updated =
              await execute(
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
                  .eq(
                    "id",
                    record.id
                  )
                  .eq(
                    "status",
                    "pending"
                  )
                  .select("*")
                  .maybeSingle()
              );

            if (
              updated.error ||
              !updated.data
            ) {
              throw unavailable();
            }

            record =
              updated.data;

            redirectTo =
              loginUrl;
          }
        } catch {
          logFailure(
            req,
            "SIGNUP_PORTAL_SETUP_FAILED",
            "signup_portal_create"
          );
        }
      }

      try {
        logger.success(
          req,
          {
            scope:
              "signup",

            signupId:
              record.id,

            status:
              record.status,

            resumed,
          }
        );
      } catch {
        // Continue.
      }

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
            record.status ||
            "pending",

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

          charges:
            getMembershipCharges(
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
      const safeError =
        error instanceof SignupError
          ? error
          : unavailable();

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

export default createSignupHandler();