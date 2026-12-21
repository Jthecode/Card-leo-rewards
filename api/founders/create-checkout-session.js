/**
 * Card Leo Rewards — Founder Checkout
 * Path: api/founders/create-checkout-session.js
 *
 * Supports:
 * - Verified pending founder accounts
 * - Authenticated existing members
 * - Atomic founder reservations
 * - One-time $1,000 Stripe Checkout
 * - Safe checkout retries
 * - Redacted authentication diagnostics
 *
 * Membership activation requires verified payment.
 */

import crypto from "node:crypto";

import {
  PROGRAM_RULES,
} from "../../lib/program-rules.js";

import {
  validateFounderCheckoutInput,
  normalizeUSState,
} from "../../lib/validation.js";

import {
  getSignupIntent,
} from "../signup.js";

import {
  applyRateLimit,
} from "../../lib/rate-limit.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_BODY_BYTES = 4096;

const text = value =>
  typeof value === "string" ? value.trim() : "";

/* ============================================================
   ERRORS
============================================================ */

class CheckoutError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = "CheckoutError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function failure(status, code, message, details) {
  return new CheckoutError(status, code, message, details);
}

function unavailable() {
  return failure(
    503,
    "FOUNDER_CHECKOUT_UNAVAILABLE",
    "Founder checkout is temporarily unavailable. Retry with the same account."
  );
}

function review() {
  return failure(
    409,
    "FOUNDER_CHECKOUT_REQUIRES_REVIEW",
    "This checkout needs review before another payment can be started."
  );
}

function loginRequired() {
  return failure(
    401,
    "MEMBER_LOGIN_REQUIRED",
    "Enter the matching founder signup email and password, or sign in."
  );
}

function safeDiagnosticCode(value) {
  return typeof value === "string" &&
    /^[A-Za-z0-9_]{1,80}$/.test(value)
    ? value
    : "UNEXPECTED_ERROR";
}

function safeStatus(value) {
  if (value == null) return null;

  return typeof value === "string" &&
    /^[A-Za-z0-9_]{1,40}$/.test(value)
    ? value.toLowerCase()
    : "unrecognized";
}

/* ============================================================
   REQUEST BODY
============================================================ */

function bodyFor(req) {
  let body = req.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
      throw failure(
        413,
        "CHECKOUT_BODY_TOO_LARGE",
        "The checkout request is too large."
      );
    }

    try {
      body = JSON.parse(body);
    } catch {
      throw failure(
        400,
        "INVALID_CHECKOUT_BODY",
        "Provide a valid JSON checkout object."
      );
    }
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw failure(
      400,
      "INVALID_CHECKOUT_BODY",
      "Provide a valid checkout object."
    );
  }

  let encoded;

  try {
    encoded = JSON.stringify(body);
  } catch {
    throw failure(
      400,
      "INVALID_CHECKOUT_BODY",
      "Provide a valid checkout object."
    );
  }

  if (Buffer.byteLength(encoded, "utf8") > MAX_BODY_BYTES) {
    throw failure(
      413,
      "CHECKOUT_BODY_TOO_LARGE",
      "The checkout request is too large."
    );
  }

  return body;
}

/* ============================================================
   ORIGIN VALIDATION
============================================================ */

function configuredOrigin(env, livemode) {
  const value =
    text(env.CARDLEO_SITE_URL) ||
    text(env.APP_BASE_URL) ||
    "https://www.cardleorewards.com";

  let url;

  try {
    url = new URL(value);
  } catch {
    throw unavailable();
  }

  const development =
    !livemode &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (
    (url.protocol !== "https:" && !development) ||
    url.username ||
    url.password
  ) {
    throw unavailable();
  }

  return url.origin;
}

function checkOrigin(req, origin) {
  const value = req.headers?.origin;
  const site = req.headers?.["sec-fetch-site"];

  const allowed = new Set([
    origin,
    "https://cardleorewards.com",
    "https://www.cardleorewards.com",
  ]);

  if (
    Array.isArray(value) ||
    Array.isArray(site) ||
    (value && !allowed.has(value)) ||
    (!value && site && !["same-origin", "none"].includes(site))
  ) {
    throw failure(
      403,
      "ORIGIN_NOT_ALLOWED",
      "This checkout request origin is not allowed."
    );
  }
}

/* ============================================================
   STRIPE URL VALIDATION
============================================================ */

function safeCheckoutUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw review();
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== "checkout.stripe.com" ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw review();
  }

  return url.toString();
}

/* ============================================================
   HANDLER FACTORY
============================================================ */

export function createFounderCheckoutHandler({
  env = process.env,

  getClient = async () =>
    (await import("../../lib/supabase-admin.js")).supabaseAdmin,

  authenticate = async req =>
    (await import("../../lib/member-entitlements.js"))
      .getAuthenticatedMember(req),

  getFounders = async () =>
    (await import("../../lib/founders.js")).default,

  getStripe = async key => {
    const { default: Stripe } = await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",
      timeout: 10000,
      maxNetworkRetries: 0,
    });
  },

  rateLimit = (req, res) =>
    applyRateLimit(req, res, {
      prefix: "founder-checkout",
      limit: 10,
      windowMs: 15 * 60 * 1000,
      includeMethod: true,
    }),

  now = () => Date.now(),
  timeoutMs = 12000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError("Invalid founder checkout timeout.");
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
            () => reject(unavailable()),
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

  async function read(query) {
    if (!query || typeof query.abortSignal !== "function") {
      throw unavailable();
    }

    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
      console.error("CARDLEO_FOUNDER_DATABASE_FAILURE", {
        code: safeDiagnosticCode(result.error.code),
      });

      throw unavailable();
    }

    return result.data;
  }

  function currentTime() {
    const value = now();

    if (!Number.isFinite(value)) {
      throw unavailable();
    }

    return value;
  }

  /* ==========================================================
     PENDING FOUNDER AUTHENTICATION

     FIX:
     Supabase uses membership_status = "payment_pending"
     for newly created founder accounts.

     This status is accepted only alongside successful
     credential verification and the other pending
     founder checks below.
  ========================================================== */

  async function verifyPendingFounder(client, input) {
    const email = text(input.email).toLowerCase();
    const password = input.password;

    const validEmailInput =
      Boolean(email) && email.length <= 254;

    const validPasswordInput =
      typeof password === "string" &&
      password.length >= 8 &&
      password.length <= 128;

    const validSignupId =
      input.signupId === undefined ||
      (
        typeof input.signupId === "string" &&
        UUID.test(input.signupId)
      );

    if (
      !validEmailInput ||
      !validPasswordInput ||
      !validSignupId
    ) {
      console.warn(
        "CARDLEO_PENDING_FOUNDER_CHECK_FAILED",
        {
          failedChecks: [
            ...(!validEmailInput ? ["validEmailInput"] : []),
            ...(!validPasswordInput ? ["validPasswordInput"] : []),
            ...(!validSignupId ? ["validSignupId"] : []),
          ],
        }
      );

      throw loginRequired();
    }

    let query = client
      .from("signups")
      .select("*")
      .eq("email", email);

    if (input.signupId) {
      query = query.eq("id", input.signupId);
    }

    const rows = await read(query.limit(2));

    const row =
      Array.isArray(rows) && rows.length === 1
        ? rows[0]
        : null;

    // Compatibility with the supplied signup password format.
    const expected = crypto
      .createHash("sha256")
      .update(password)
      .digest();

    const passwordHashFormatValid =
      typeof row?.password_hash === "string" &&
      /^[a-f0-9]{64}$/i.test(row.password_hash);

    const stored = passwordHashFormatValid
      ? Buffer.from(row.password_hash, "hex")
      : Buffer.alloc(32);

    const matches = crypto.timingSafeEqual(
      expected,
      stored
    );

    const intent = row
      ? getSignupIntent(row)
      : null;

    const allowed = (value, values) =>
      value == null ||
      values.includes(String(value).toLowerCase());

    const checks = {
      accountFound:
        Boolean(row),

      validMemberId:
        UUID.test(row?.id || ""),

      emailMatches:
        row?.email?.toLowerCase() === email,

      signupIdMatches:
        !input.signupId || row?.id === input.signupId,

      passwordHashFormatValid,

      passwordMatches:
        Boolean(row) &&
        passwordHashFormatValid &&
        matches,

      accountPending:
        row?.status === "pending",

      signupComplete:
        intent?.status === "complete",

      founderIntent:
        intent?.requestedMembershipType === "founder",

      paymentStatusAllowed: allowed(
        row?.payment_status,
        [
          "pending",
          "unpaid",
          "none",
          "not_started",
        ]
      ),

      // UPDATED: payment_pending is a valid unpaid
      // founder signup status.
      membershipStatusAllowed: allowed(
        row?.membership_status,
        [
          "pending",
          "payment_pending",
          "inactive",
          "none",
          "not_started",
        ]
      ),

      approvalStatusAllowed: allowed(
        row?.approval_status,
        [
          "pending",
          "not_started",
        ]
      ),

      noSubscription:
        !text(row?.stripe_subscription_id),

      noPaymentIntent:
        !text(row?.stripe_payment_intent_id),
    };

    const failedChecks = Object.entries(checks)
      .filter(([, passed]) => !passed)
      .map(([name]) => name);

    if (failedChecks.length > 0) {
      const verifiedPassword =
        Boolean(row) &&
        passwordHashFormatValid &&
        matches;

      // Log only diagnostic information.
      // Never log passwords, hashes or request bodies.
      console.warn(
        "CARDLEO_PENDING_FOUNDER_CHECK_FAILED",
        {
          failedChecks,

          ...(verifiedPassword
            ? {
                savedStatuses: {
                  account: safeStatus(row.status),

                  payment: safeStatus(
                    row.payment_status
                  ),

                  membership: safeStatus(
                    row.membership_status
                  ),

                  approval: safeStatus(
                    row.approval_status
                  ),

                  signupIntent: safeStatus(
                    intent?.status
                  ),

                  requestedMembership: safeStatus(
                    intent?.requestedMembershipType
                  ),
                },
              }
            : {}),
        }
      );

      throw loginRequired();
    }

    return row;
  }

  /* ==========================================================
     RESERVATION VALIDATION
  ========================================================== */

  function assertReservation(
    reservation,
    memberId,
    stateCode
  ) {
    if (
      !reservation ||
      !UUID.test(reservation.id || "") ||
      reservation.memberId !== memberId ||
      reservation.stateCode !== stateCode ||
      !Number.isInteger(reservation.seatNumber) ||
      reservation.seatNumber < 1 ||
      reservation.seatNumber >
        PROGRAM_RULES.founder.maximumPerState ||
      !Number.isFinite(
        Date.parse(reservation.expiresAt)
      )
    ) {
      throw review();
    }
  }

  /* ==========================================================
     STRIPE SESSION VALIDATION
  ========================================================== */

  function assertSession(
    session,
    reservation,
    metadata,
    livemode
  ) {
    if (
      !session ||
      !/^cs_[A-Za-z0-9_]+$/.test(session.id || "") ||
      session.object !== "checkout.session" ||
      session.mode !== "payment" ||
      session.livemode !== livemode ||
      session.currency !== PROGRAM_RULES.currency ||
      session.amount_total !==
        PROGRAM_RULES.founder.purchaseCents ||
      session.subscription != null ||
      session.client_reference_id !== reservation.memberId ||
      Object.entries(metadata).some(
        ([key, value]) => session.metadata?.[key] !== value
      ) ||
      (
        reservation.checkoutSessionId &&
        session.id !== reservation.checkoutSessionId
      ) ||
      !Number.isSafeInteger(session.expires_at) ||
      session.expires_at <= 0
    ) {
      throw review();
    }
  }

  /* ==========================================================
     API RESPONSES
  ========================================================== */

  function sendFailure(res, error) {
    return res.status(error.status).json({
      success: false,
      ok: false,
      code: error.code,
      error: error.code.toLowerCase(),
      message: error.message,

      ...(error.details
        ? { details: error.details }
        : {}),
    });
  }

  function response(res, reservation, session) {
    if (session.status === "complete") {
      return res.status(200).json({
        success: true,
        ok: true,

        data: {
          reservationId: reservation.id,
          stateCode: reservation.stateCode,
          seatNumber: reservation.seatNumber,
          checkoutSessionId: session.id,
          checkoutStatus: "complete",
          url: null,
          paymentVerificationPending: true,
          membershipActivated: false,
        },

        message:
          "Checkout has completed. Membership activation requires verified payment processing.",
      });
    }

    if (
      session.status !== "open" ||
      session.payment_status !== "unpaid" ||
      session.expires_at * 1000 <= currentTime()
    ) {
      throw review();
    }

    return res.status(200).json({
      success: true,
      ok: true,

      data: {
        reservationId: reservation.id,
        stateCode: reservation.stateCode,
        seatNumber: reservation.seatNumber,
        checkoutSessionId: session.id,
        checkoutStatus: "open",
        url: safeCheckoutUrl(session.url),

        expiresAt: new Date(
          session.expires_at * 1000
        ).toISOString(),

        amountCents:
          PROGRAM_RULES.founder.purchaseCents,

        currency:
          PROGRAM_RULES.currency,

        monthlyChargeCents:
          PROGRAM_RULES.founder.monthlyCents,

        membershipActivated: false,
      },

      message: "Founder checkout is ready.",
    });
  }

  /* ==========================================================
     MAIN REQUEST HANDLER
  ========================================================== */

  return async function handler(req, res) {
    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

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

      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) return;

      if (limit?.allowed !== true) {
        const retryAfter =
          Number.isSafeInteger(limit?.retryAfter) &&
          limit.retryAfter > 0
            ? limit.retryAfter
            : 60;

        res.setHeader(
          "Retry-After",
          String(retryAfter)
        );

        throw failure(
          429,
          "RATE_LIMITED",
          "Too many founder checkout attempts. Please try again later.",
          { retryAfter }
        );
      }

      /* ======================================================
         INPUT VALIDATION
      ====================================================== */

      stage = "validation";

      const input = bodyFor(req);

      checkOrigin(
        req,
        configuredOrigin(env, false)
      );

      const validation = validateFounderCheckoutInput({
        stateCode: input.stateCode,
        idempotencyKey: input.idempotencyKey,
      });

      if (!validation.valid) {
        throw failure(
          400,
          "FOUNDER_CHECKOUT_VALIDATION_FAILED",
          "Please correct the checkout details.",
          validation.errors
        );
      }

      const {
        stateCode,
        idempotencyKey,
      } = validation.values;

      const client = await bounded(
        getClient()
      );

      if (!client || typeof client.from !== "function") {
        throw unavailable();
      }

      /* ======================================================
         AUTHENTICATION
      ====================================================== */

      stage = "authentication";

      let memberId;

      const hasCredentials =
        input.email !== undefined ||
        input.password !== undefined ||
        input.signupId !== undefined;

      console.info("CARDLEO_FOUNDER_AUTH_PATH", {
        hasCredentials,

        hasEmail:
          typeof input.email === "string" &&
          Boolean(text(input.email)),

        hasPassword:
          typeof input.password === "string" &&
          input.password.length > 0,

        hasSignupId:
          Boolean(input.signupId),

        path:
          hasCredentials
            ? "pending_founder"
            : "member_session",
      });

      if (hasCredentials) {
        // Verify the pending signup directly.
        const pending = await verifyPendingFounder(
          client,
          input
        );

        memberId = pending.id;

      } else {
        // Existing authenticated member path.
        const member = await bounded(
          authenticate(req)
        );

        memberId = member?.member?.id;

        if (!UUID.test(memberId || "")) {
          throw loginRequired();
        }

        if (member.entitlements?.canAccessPortal !== true) {
          throw failure(
            403,
            "MEMBER_ACCOUNT_BLOCKED",
            "This account cannot currently start checkout."
          );
        }

        if (
          member.entitlements.isLifetimeFounder === true ||
          member.entitlements.membershipType === "founder"
        ) {
          throw failure(
            409,
            "FOUNDER_MEMBERSHIP_ALREADY_EXISTS",
            "Review your existing founder membership instead of paying again."
          );
        }
      }

      /* ======================================================
         FINANCIAL CONFIGURATION
      ====================================================== */

      stage = "configuration";

      const config = await read(
        client
          .from("clr_program_configuration")
          .select(
            "financial_processing_enabled,expected_stripe_livemode"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (config?.financial_processing_enabled !== true) {
        throw failure(
          503,
          "FOUNDER_CHECKOUT_DISABLED",
          "Founder checkout is not enabled yet."
        );
      }

      const key = text(env.STRIPE_SECRET_KEY);

      const mode =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      if (
        !mode ||
        typeof config.expected_stripe_livemode !== "boolean" ||
        (mode[1] === "live") !==
          config.expected_stripe_livemode
      ) {
        throw failure(
          503,
          "FOUNDER_STRIPE_MODE_MISMATCH",
          "The founder payment environment needs configuration."
        );
      }

      const origin = configuredOrigin(
        env,
        config.expected_stripe_livemode
      );

      checkOrigin(req, origin);

      /* ======================================================
         VERIFY SAVED SIGNUP
      ====================================================== */

      stage = "signup_verification";

      const signup = await read(
        client
          .from("signups")
          .select("*")
          .eq("id", memberId)
          .maybeSingle()
      );

      if (!signup || signup.id !== memberId) {
        throw unavailable();
      }

      const intent = getSignupIntent(signup);

      if (
        (
          typeof signup.notes === "string" &&
          signup.notes.startsWith("cardleo_signup_v1:") &&
          !intent
        ) ||
        (intent && intent.status !== "complete")
      ) {
        throw failure(
          409,
          "SIGNUP_SETUP_INCOMPLETE",
          "Complete signup and referral setup before starting checkout."
        );
      }

      if (
        hasCredentials &&
        (
          signup.status !== "pending" ||
          intent?.requestedMembershipType !== "founder" ||
          !["pending", "payment_pending", "inactive", "none", "not_started"]
            .includes(
              String(signup.membership_status || "").toLowerCase()
            ) && signup.membership_status != null
        )
      ) {
        throw loginRequired();
      }

      const enrollmentState =
        intent?.enrollmentState ||
        normalizeUSState(signup.state);

      if (
        !enrollmentState ||
        enrollmentState !== stateCode
      ) {
        throw failure(
          409,
          "FOUNDER_STATE_MISMATCH",
          "Use the enrollment state saved on your account."
        );
      }

      if (text(signup.stripe_subscription_id)) {
        throw failure(
          409,
          "FOUNDER_UPGRADE_REVIEW_REQUIRED",
          "Your existing subscription must be reviewed before founder checkout to prevent overlapping billing."
        );
      }

      /* ======================================================
         FOUNDER PRICE
      ====================================================== */

      stage = "price_verification";

      const founders = await bounded(
        getFounders()
      );

      const price = await bounded(
        founders.getFounderPrice()
      );

      if (
        !/^price_[A-Za-z0-9_]+$/.test(price?.priceId || "") ||
        price.amountCents !==
          PROGRAM_RULES.founder.purchaseCents ||
        price.currency !== PROGRAM_RULES.currency ||
        price.livemode !== config.expected_stripe_livemode
      ) {
        throw unavailable();
      }

      const stripe = await bounded(
        getStripe(key)
      );

      /* ======================================================
         ATOMIC FOUNDER RESERVATION
      ====================================================== */

      stage = "founder_reservation";

      let reservation = await bounded(
        founders.reserveFounderSpot({
          memberId,
          stateCode,
          idempotencyKey,
        })
      );

      assertReservation(
        reservation,
        memberId,
        stateCode
      );

      if (reservation.status === "paid") {
        throw failure(
          409,
          "FOUNDER_PAYMENT_ALREADY_RECORDED",
          "A founder payment is already recorded. Do not start another payment."
        );
      }

      if (
        ![
          "held",
          "checkout_created",
          "payment_pending",
        ].includes(reservation.status)
      ) {
        throw review();
      }

      const metadata = {
        cardleo_membership_type: "founder",
        signup_id: memberId,
        founder_reservation_id: reservation.id,
        founder_state_code: stateCode,
      };

      /* ======================================================
         RESUME EXISTING STRIPE CHECKOUT
      ====================================================== */

      stage = "stripe_checkout";

      if (reservation.checkoutSessionId) {
        const session = await bounded(
          stripe.checkout.sessions.retrieve(
            reservation.checkoutSessionId
          )
        );

        assertSession(
          session,
          reservation,
          metadata,
          config.expected_stripe_livemode
        );

        if (
          session.status === "expired" &&
          session.payment_status === "unpaid"
        ) {
          await bounded(
            founders.releaseExpiredFounderReservation({
              memberId,
              reservationId: reservation.id,
            })
          );

          throw failure(
            409,
            "FOUNDER_CHECKOUT_EXPIRED",
            "The unpaid checkout expired. You may retry with the same account."
          );
        }

        return response(
          res,
          reservation,
          session
        );
      }

      if (reservation.status !== "held") {
        throw review();
      }

      const expiresAt = Math.floor(
        Date.parse(reservation.expiresAt) / 1000
      );

      if (
        expiresAt * 1000 - currentTime() <
        31 * 60 * 1000
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_REVIEW_REQUIRED",
          "This reservation is too close to expiry. Its payment attempt must be reviewed."
        );
      }

      /* ======================================================
         CHECK FOR REGULAR CHECKOUT
      ====================================================== */

      const latestSignup = await read(
        client
          .from("signups")
          .select("notes")
          .eq("id", memberId)
          .maybeSingle()
      );

      if (!latestSignup) {
        throw unavailable();
      }

      const latestNotes = latestSignup.notes;

      for (const prefix of [
        "cardleo_signup_v1:",
        "cardleo_regular_checkout_v1:",
      ]) {
        if (
          typeof latestNotes === "string" &&
          latestNotes.startsWith(prefix)
        ) {
          let document;

          try {
            document = JSON.parse(
              latestNotes.slice(prefix.length)
            );
          } catch {
            throw review();
          }

          if (document.regularCheckout) {
            throw failure(
              409,
              "REGULAR_CHECKOUT_REVIEW_REQUIRED",
              "Resolve the existing regular checkout before starting a founder purchase."
            );
          }
        }
      }

      /* ======================================================
         CREATE ONE-TIME STRIPE CHECKOUT
      ====================================================== */

      const session = await bounded(
        stripe.checkout.sessions.create(
          {
            mode: "payment",

            customer_creation: "always",

            payment_method_types: ["card"],

            client_reference_id: memberId,

            line_items: [
              {
                price: price.priceId,
                quantity: 1,
              },
            ],

            allow_promotion_codes: false,

            automatic_tax: {
              enabled: false,
            },

            metadata,

            payment_intent_data: {
              metadata,
            },

            expires_at: expiresAt,

            success_url:
              `${origin}/founders.html?checkout=success&session_id={CHECKOUT_SESSION_ID}`,

            cancel_url:
              `${origin}/founders.html?checkout=canceled`,
          },

          {
            idempotencyKey:
              `founder-checkout:${reservation.id}:v1`,
          }
        )
      );

      assertSession(
        session,
        reservation,
        metadata,
        config.expected_stripe_livemode
      );

      if (session.expires_at !== expiresAt) {
        throw review();
      }

      /* ======================================================
         ATTACH CHECKOUT TO RESERVATION
      ====================================================== */

      stage = "attach_checkout";

      reservation = await bounded(
        founders.attachFounderCheckout({
          memberId,
          reservationId: reservation.id,
          checkoutSessionId: session.id,
        })
      );

      assertReservation(
        reservation,
        memberId,
        stateCode
      );

      if (reservation.checkoutSessionId !== session.id) {
        throw review();
      }

      return response(
        res,
        reservation,
        session
      );

    } catch (error) {
      let safeError;

      if (error instanceof CheckoutError) {
        safeError = error;

      } else if (
        error?.name === "MemberAccessError" &&
        [401, 403].includes(error.status)
      ) {
        safeError = loginRequired();

      } else if (
        error?.name === "FoundersError" &&
        [400, 404, 409, 503].includes(error.status)
      ) {
        safeError = failure(
          error.status,
          safeDiagnosticCode(error.code),
          error.message
        );

      } else {
        safeError = unavailable();
      }

      console.error(
        "CARDLEO_FOUNDER_CHECKOUT_FAILURE",
        {
          stage,

          code: safeDiagnosticCode(
            error?.code || safeError.code
          ),

          status: safeError.status,
        }
      );

      // Never release a reservation after an unknown
      // Stripe or database outcome.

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
   VERCEL ENTRY POINT
============================================================ */

export default createFounderCheckoutHandler();