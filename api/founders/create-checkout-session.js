/**
 * Card Leo Rewards — File 17.
 *
 * POST /api/founders/create-checkout-session
 *
 * Body:
 * {
 *   stateCode: "FL",
 *   idempotencyKey: "stable-request-identifier"
 * }
 *
 * Requires File 5's authenticated member session.
 *
 * The browser never chooses:
 * - Member identity
 * - Amount
 * - Stripe price
 * - Founder seat
 * - Payment metadata
 * - Redirect destination
 *
 * File 6 reserves a seat atomically before a one-time
 * Stripe Checkout starts.
 *
 * File 19's verified webhook must finalize payment
 * and membership through File 6.
 */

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

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const MAX_BODY_BYTES = 4096;

/* ==========================================================================
   ERRORS
============================================================================ */

class CheckoutError extends Error {
  constructor(
    status,
    code,
    message,
    details = null
  ) {
    super(message);

    this.name = "CheckoutError";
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
  return new CheckoutError(
    status,
    code,
    message,
    details
  );
}

function unavailable() {
  return failure(
    503,
    "FOUNDER_CHECKOUT_UNAVAILABLE",
    "Founder checkout is temporarily unavailable. Retry with the same request identifier."
  );
}

function review() {
  return failure(
    409,
    "FOUNDER_CHECKOUT_REQUIRES_REVIEW",
    "This founder checkout needs reconciliation before another payment can be started."
  );
}

/* ==========================================================================
   REQUEST BODY
============================================================================ */

function bodyFor(req) {
  let body = req.body;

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

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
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

  if (
    Buffer.byteLength(
      encoded,
      "utf8"
    ) > MAX_BODY_BYTES
  ) {
    throw failure(
      413,
      "CHECKOUT_BODY_TOO_LARGE",
      "The checkout request is too large."
    );
  }

  return body;
}

/* ==========================================================================
   TRUSTED ORIGIN / CHECKOUT URL
============================================================================ */

function configuredOrigin(
  env,
  livemode
) {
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
    [
      "localhost",
      "127.0.0.1",
      "[::1]",
    ].includes(url.hostname);

  if (
    (
      url.protocol !== "https:" &&
      !development
    ) ||
    url.username ||
    url.password
  ) {
    throw unavailable();
  }

  return url.origin;
}

function checkOrigin(req, origin) {
  const value =
    req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  const allowed = new Set([
    origin,
    "https://cardleorewards.com",
    "https://www.cardleorewards.com",
  ]);

  if (
    Array.isArray(value) ||
    Array.isArray(site) ||
    (
      value &&
      !allowed.has(value)
    ) ||
    (
      !value &&
      site &&
      !["same-origin", "none"].includes(site)
    )
  ) {
    throw failure(
      403,
      "ORIGIN_NOT_ALLOWED",
      "This checkout request origin is not allowed."
    );
  }
}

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
    url.password
  ) {
    throw review();
  }

  return url.toString();
}

/* ==========================================================================
   HANDLER FACTORY
============================================================================ */

export function createFounderCheckoutHandler({
  env = process.env,

  getClient = async () =>
    (
      await import(
        "../../lib/supabase-admin.js"
      )
    ).supabaseAdmin,

  authenticate = async req =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getAuthenticatedMember(req),

  getFounders = async () =>
    (
      await import(
        "../../lib/founders.js"
      )
    ).default,

  getStripe = async key => {
    const {
      default: Stripe,
    } = await import("stripe");

    return new Stripe(key, {
      apiVersion:
        "2025-02-24.acacia",

      timeout:
        10000,

      maxNetworkRetries:
        0,
    });
  },

  rateLimit = (req, res) =>
    applyRateLimit(
      req,
      res,
      {
        prefix:
          "founder-checkout",

        limit:
          10,

        windowMs:
          15 * 60 * 1000,

        includeMethod:
          true,
      }
    ),

  now = () => Date.now(),

  timeoutMs = 12000,
} = {}) {
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid founder checkout timeout."
    );
  }

  async function bounded(request) {
    let timer;

    try {
      return await Promise.race([
        Promise.resolve(request),

        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(
              unavailable()
            ),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function read(query) {
    const result = await bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );

    if (result.error) {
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

  function assertReservation(
    reservation,
    memberId,
    stateCode
  ) {
    if (
      !reservation ||
      !UUID.test(
        reservation.id || ""
      ) ||
      reservation.memberId !== memberId ||
      reservation.stateCode !== stateCode ||
      !Number.isInteger(
        reservation.seatNumber
      ) ||
      reservation.seatNumber < 1 ||
      reservation.seatNumber >
        PROGRAM_RULES.founder.maximumPerState ||
      !Number.isFinite(
        Date.parse(
          reservation.expiresAt
        )
      )
    ) {
      throw review();
    }
  }

  function assertSession(
    session,
    reservation,
    metadata,
    livemode
  ) {
    if (
      !session ||
      !/^cs_[A-Za-z0-9_]+$/.test(
        session.id || ""
      ) ||
      session.object !== "checkout.session" ||
      session.mode !== "payment" ||
      session.livemode !== livemode ||
      session.currency !== PROGRAM_RULES.currency ||
      session.amount_total !==
        PROGRAM_RULES.founder.purchaseCents ||
      session.subscription != null ||
      session.client_reference_id !==
        reservation.memberId ||
      Object.entries(metadata).some(
        ([key, value]) =>
          session.metadata?.[key] !== value
      ) ||
      (
        reservation.checkoutSessionId &&
        session.id !==
          reservation.checkoutSessionId
      ) ||
      !Number.isSafeInteger(
        session.expires_at
      ) ||
      session.expires_at <= 0
    ) {
      throw review();
    }
  }

  function sendFailure(res, error) {
    return res.status(error.status).json({
      success: false,
      ok: false,

      code:
        error.code,

      error:
        error.code.toLowerCase(),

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
    });
  }

  function response(
    res,
    reservation,
    session
  ) {
    if (session.status === "complete") {
      return res.status(200).json({
        success: true,
        ok: true,

        data: {
          reservationId:
            reservation.id,

          stateCode:
            reservation.stateCode,

          seatNumber:
            reservation.seatNumber,

          checkoutSessionId:
            session.id,

          checkoutStatus:
            "complete",

          url:
            null,

          paymentVerificationPending:
            true,

          membershipActivated:
            false,
        },

        message:
          "Checkout has completed. Membership activation requires verified payment processing.",
      });
    }

    if (
      session.status !== "open" ||
      session.payment_status !== "unpaid" ||
      session.expires_at * 1000 <=
        currentTime()
    ) {
      throw review();
    }

    return res.status(200).json({
      success: true,
      ok: true,

      data: {
        reservationId:
          reservation.id,

        stateCode:
          reservation.stateCode,

        seatNumber:
          reservation.seatNumber,

        checkoutSessionId:
          session.id,

        checkoutStatus:
          "open",

        url:
          safeCheckoutUrl(
            session.url
          ),

        expiresAt:
          new Date(
            session.expires_at * 1000
          ).toISOString(),

        amountCents:
          PROGRAM_RULES.founder.purchaseCents,

        currency:
          PROGRAM_RULES.currency,

        monthlyChargeCents:
          PROGRAM_RULES.founder.monthlyCents,

        membershipActivated:
          false,
      },

      message:
        "Founder checkout is ready.",
    });
  }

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

    try {
      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        const retryAfter =
          Number.isSafeInteger(
            limit?.retryAfter
          ) &&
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
          {
            retryAfter,
          }
        );
      }

      const member = await bounded(
        authenticate(req)
      );

      const memberId =
        member?.member?.id;

      if (
        !UUID.test(memberId || "")
      ) {
        throw failure(
          401,
          "MEMBER_LOGIN_REQUIRED",
          "Sign in before opening founder checkout."
        );
      }

      if (
        member.entitlements
          ?.canAccessPortal !== true
      ) {
        throw failure(
          403,
          "MEMBER_ACCOUNT_BLOCKED",
          "This account cannot currently start checkout."
        );
      }

      if (
        member.entitlements
          .isLifetimeFounder === true ||
        member.entitlements
          .membershipType === "founder"
      ) {
        throw failure(
          409,
          "FOUNDER_MEMBERSHIP_ALREADY_EXISTS",
          "This account already has a founder membership record. Review its status instead of paying again."
        );
      }

      const validation =
        validateFounderCheckoutInput(
          bodyFor(req)
        );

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

      const config = await read(
        client
          .from(
            "clr_program_configuration"
          )
          .select(
            "financial_processing_enabled,expected_stripe_livemode"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        config?.financial_processing_enabled !== true
      ) {
        throw failure(
          503,
          "FOUNDER_CHECKOUT_DISABLED",
          "Founder checkout is not enabled yet."
        );
      }

      const key =
        text(env.STRIPE_SECRET_KEY);

      const mode =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      if (
        !mode ||
        typeof config.expected_stripe_livemode !==
          "boolean" ||
        (mode[1] === "live") !==
          config.expected_stripe_livemode
      ) {
        throw failure(
          503,
          "FOUNDER_STRIPE_MODE_MISMATCH",
          "The founder payment environment needs configuration."
        );
      }

      const origin =
        configuredOrigin(
          env,
          config.expected_stripe_livemode
        );

      checkOrigin(
        req,
        origin
      );

      const signup = await read(
        client
          .from("signups")
          .select("*")
          .eq("id", memberId)
          .maybeSingle()
      );

      if (
        !signup ||
        signup.id !== memberId
      ) {
        throw unavailable();
      }

      const intent =
        getSignupIntent(signup);

      if (
        (
          typeof signup.notes === "string" &&
          signup.notes.startsWith(
            "cardleo_signup_v1:"
          ) &&
          !intent
        ) ||
        (
          intent &&
          intent.status !== "complete"
        )
      ) {
        throw failure(
          409,
          "SIGNUP_SETUP_INCOMPLETE",
          "Complete signup and referral setup before starting checkout."
        );
      }

      const enrollmentState =
        intent?.enrollmentState ||
        normalizeUSState(
          signup.state
        );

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

      // No automatic cancellation or overlapping billing
      // during conversion.
      //
      // Existing subscription conversions need a verified
      // upgrade workflow.
      if (
        text(
          signup.stripe_subscription_id
        )
      ) {
        throw failure(
          409,
          "FOUNDER_UPGRADE_REVIEW_REQUIRED",
          "Your existing regular subscription must be reviewed before founder checkout to prevent overlapping billing."
        );
      }

      const founders = await bounded(
        getFounders()
      );

      const price = await bounded(
        founders.getFounderPrice()
      );

      if (
        !/^price_[A-Za-z0-9_]+$/.test(
          price?.priceId || ""
        ) ||
        price.amountCents !==
          PROGRAM_RULES.founder.purchaseCents ||
        price.currency !==
          PROGRAM_RULES.currency ||
        price.livemode !==
          config.expected_stripe_livemode
      ) {
        throw unavailable();
      }

      const stripe = await bounded(
        getStripe(key)
      );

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

      if (
        reservation.status === "paid"
      ) {
        throw failure(
          409,
          "FOUNDER_PAYMENT_ALREADY_RECORDED",
          "A founder payment is already recorded for this seat. Do not start another checkout."
        );
      }

      if (
        ![
          "held",
          "checkout_created",
          "payment_pending",
        ].includes(
          reservation.status
        )
      ) {
        throw review();
      }

      const metadata = {
        cardleo_membership_type:
          "founder",

        signup_id:
          memberId,

        founder_reservation_id:
          reservation.id,

        founder_state_code:
          stateCode,
      };

      if (
        reservation.checkoutSessionId
      ) {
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

              reservationId:
                reservation.id,
            })
          );

          throw failure(
            409,
            "FOUNDER_CHECKOUT_EXPIRED",
            "The unpaid checkout has expired. Start a new request with a new request identifier."
          );
        }

        return response(
          res,
          reservation,
          session
        );
      }

      if (
        reservation.status !== "held"
      ) {
        throw review();
      }

      const expiresAt = Math.floor(
        Date.parse(
          reservation.expiresAt
        ) / 1000
      );

      // Stripe requires at least 30 minutes for a new
      // session. Keep a margin.
      //
      // Never free an unattached seat merely because
      // creation timed out.
      if (
        expiresAt * 1000 -
          currentTime() <
        31 * 60 * 1000
      ) {
        throw failure(
          409,
          "FOUNDER_RESERVATION_REVIEW_REQUIRED",
          "This reservation is too close to expiry to safely start a new checkout. Its prior payment attempt must be reconciled."
        );
      }

      // Re-read the durable regular-checkout marker after reserving
      // the founder seat and before creating a Stripe Checkout.
      // A pending regular checkout must be reconciled first so the
      // same member cannot start overlapping regular/founder purchases.
      const latestSignup = await read(
        client
          .from("signups")
          .select("notes")
          .eq("id", memberId)
          .maybeSingle()
      );

      const latestNotes = latestSignup?.notes;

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
            document = JSON.parse(latestNotes.slice(prefix.length));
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

      const session = await bounded(
        stripe.checkout.sessions.create(
          {
            mode:
              "payment",

            customer_creation:
              "always",

            payment_method_types:
              ["card"],

            client_reference_id:
              memberId,

            line_items: [
              {
                price:
                  price.priceId,

                quantity:
                  1,
              },
            ],

            allow_promotion_codes:
              false,

            automatic_tax: {
              enabled: false,
            },

            metadata,

            payment_intent_data: {
              metadata,
            },

            expires_at:
              expiresAt,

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

      if (
        session.expires_at !== expiresAt
      ) {
        throw review();
      }

      // Attach retrieves Stripe again in File 6.
      //
      // If this write fails, a retry uses the same
      // reservation/provider key. Never create a replacement.
      reservation = await bounded(
        founders.attachFounderCheckout({
          memberId,

          reservationId:
            reservation.id,

          checkoutSessionId:
            session.id,
        })
      );

      assertReservation(
        reservation,
        memberId,
        stateCode
      );

      if (
        reservation.checkoutSessionId !==
        session.id
      ) {
        throw review();
      }

      return response(
        res,
        reservation,
        session
      );
    } catch (error) {
      let safeError;

      if (
        error instanceof CheckoutError
      ) {
        safeError = error;
      } else if (
        error?.name === "MemberAccessError" &&
        [401, 403].includes(error.status)
      ) {
        safeError = failure(
          error.status,
          "MEMBER_LOGIN_REQUIRED",
          "Sign in with an eligible account before opening founder checkout."
        );
      } else if (
        error?.name === "FoundersError" &&
        [400, 404, 409, 503].includes(error.status)
      ) {
        safeError = failure(
          error.status,
          error.code,
          error.message
        );
      } else {
        safeError =
          unavailable();
      }

      // Do not log raw Stripe objects, API keys,
      // session cookies or database errors.
      //
      // Do not release the reservation after
      // an unknown provider outcome.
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

export default createFounderCheckoutHandler();