/**
 * Card Leo Rewards — File 4
 * Regular membership checkout and production diagnostics.
 *
 * $25 one-time activation.
 * $20 first month.
 * $45 total at registration.
 *
 * Recurring $20 membership begins on the 10th
 * of the following calendar month at 14:00 UTC.
 *
 * No membership activation, Access provisioning,
 * commissions or pool credits happen here.
 *
 * Webhooks must verify provider payments through
 * the payment ledger.
 *
 * Ownership requires a verified member session
 * or matching signup identity and password.
 *
 * Never log raw request bodies, passwords,
 * password hashes, cookies or provider errors.
 */

import crypto from "node:crypto";

import {
  PROGRAM_RULES,
  getFirstRegularRenewalUnixTimestamp,
} from "../../lib/program-rules.js";

import {
  isValidEmail,
} from "../../lib/validation.js";

import {
  getSignupIntent,
} from "../signup.js";

import {
  applyRateLimit,
} from "../../lib/rate-limit.js";

/* ======================================================
   CONSTANTS
====================================================== */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SIGNUP_PREFIX =
  "cardleo_signup_v1:";

const BILLING_PREFIX =
  "cardleo_regular_checkout_v1:";

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const objectId = value =>
  value && typeof value === "object"
    ? value.id
    : value;

const ACTIVE_HOLDS = [
  "held",
  "checkout_created",
  "payment_pending",
  "paid",
];

const ENROLLMENT_CENTS =
  PROGRAM_RULES.regular.enrollmentCents;

const INITIAL =
  PROGRAM_RULES.regular.initialChargeCents;

const FIRST =
  PROGRAM_RULES.regular.firstMonthCents;

const MONTHLY_CENTS =
  PROGRAM_RULES.regular.monthlyCents;

/* ======================================================
   CHECKOUT ERROR CLASS
====================================================== */

class BillingCheckoutError extends Error {
  constructor(
    status,
    code,
    message,
    details = null
  ) {
    super(message);

    this.name = "BillingCheckoutError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function problem(
  status,
  code,
  message,
  details
) {
  return new BillingCheckoutError(
    status,
    code,
    message,
    details
  );
}

function unavailable() {
  return problem(
    503,
    "REGULAR_CHECKOUT_UNAVAILABLE",
    "Checkout is temporarily unavailable. Retry the same request; do not start another payment."
  );
}

function review() {
  return problem(
    409,
    "REGULAR_CHECKOUT_RECONCILIATION_REQUIRED",
    "The previous checkout must be reconciled before another payment can be started."
  );
}

function signIn() {
  return problem(
    401,
    "MEMBER_LOGIN_REQUIRED",
    "Sign in or supply your signup email and matching password to continue checkout."
  );
}

/* ======================================================
   EXISTING ACCOUNT PASSWORD COMPATIBILITY
====================================================== */

function sha256(value) {
  return crypto
    .createHash("sha256")
    .update(value)
    .digest("hex");
}

function sameSecret(a, b) {
  const x = Buffer.from(a || "");
  const y = Buffer.from(b || "");

  return (
    x.length > 0 &&
    x.length === y.length &&
    crypto.timingSafeEqual(x, y)
  );
}

/* ======================================================
   REQUEST BODY VALIDATION
====================================================== */

function parseBody(req) {
  let body = req.body;

  if (Buffer.isBuffer(body)) {
    body = body.toString("utf8");
  }

  if (typeof body === "string") {
    if (Buffer.byteLength(body) > 16384) {
      throw problem(
        413,
        "CHECKOUT_BODY_TOO_LARGE",
        "The checkout request is too large."
      );
    }

    try {
      body = JSON.parse(body);
    } catch {
      throw problem(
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
    throw problem(
      400,
      "INVALID_CHECKOUT_BODY",
      "Provide a valid checkout object."
    );
  }

  let encoded;

  try {
    encoded = JSON.stringify(body);
  } catch {
    throw problem(
      400,
      "INVALID_CHECKOUT_BODY",
      "Provide a valid checkout object."
    );
  }

  if (Buffer.byteLength(encoded) > 16384) {
    throw problem(
      413,
      "CHECKOUT_BODY_TOO_LARGE",
      "The checkout request is too large."
    );
  }

  return body;
}

/* ======================================================
   NEXT RECURRING BILLING DATE

   Always the following calendar month's 10th.

   January 1  -> February 10
   January 10 -> February 10
   January 31 -> February 10
   December 5 -> January 10
====================================================== */

export function getNextBillingDayUnixTimestamp(
  nowMs = Date.now()
) {
  if (!Number.isFinite(nowMs)) {
    throw unavailable();
  }

  return getFirstRegularRenewalUnixTimestamp(
    new Date(nowMs)
  );
}

/* ======================================================
   CHECKOUT EXPIRATION WINDOW

   Prevent an unpaid checkout session from carrying
   an outdated billing date into a new calendar month.
====================================================== */

function windowFor(ms) {
  const trialEnd =
    getNextBillingDayUnixTimestamp(ms);

  const start = Math.floor(ms / 1000);

  let end = start + 3600;

  if (
    getNextBillingDayUnixTimestamp(
      end * 1000
    ) !== trialEnd
  ) {
    let lo = start;

    while (end - lo > 1) {
      const mid = Math.floor(
        (lo + end) / 2
      );

      if (
        getNextBillingDayUnixTimestamp(
          mid * 1000
        ) === trialEnd
      ) {
        lo = mid;
      } else {
        end = mid;
      }
    }

    end = lo;
  }

  /*
   * Stripe requires a minimum checkout expiration
   * window. Allow additional processing time.
   */

  if (end - start < 1920) {
    throw problem(
      409,
      "CHECKOUT_MONTH_ROLLOVER",
      "Please retry after midnight Eastern so your first renewal is scheduled correctly."
    );
  }

  return {
    trialEnd,
    expiresAt: end,
  };
}

/* ======================================================
   WEBSITE ORIGIN
====================================================== */

function siteOrigin(env, live) {
  let url;

  try {
    url = new URL(
      text(env.CARDLEO_SITE_URL) ||
      text(env.APP_BASE_URL) ||
      "https://www.cardleorewards.com"
    );
  } catch {
    throw unavailable();
  }

  const local =
    !live &&
    url.protocol === "http:" &&
    [
      "localhost",
      "127.0.0.1",
      "[::1]",
    ].includes(url.hostname);

  if (
    (
      url.protocol !== "https:" &&
      !local
    ) ||
    url.username ||
    url.password
  ) {
    throw unavailable();
  }

  return url.origin;
}

/* ======================================================
   VERIFY REQUEST ORIGIN
====================================================== */

function checkOrigin(req, origin) {
  const o = req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    Array.isArray(o) ||

    Array.isArray(site) ||

    (
      o &&
      ![
        origin,
        "https://cardleorewards.com",
        "https://www.cardleorewards.com",
      ].includes(o)
    ) ||

    (
      !o &&
      site &&
      ![
        "same-origin",
        "none",
      ].includes(site)
    )
  ) {
    throw problem(
      403,
      "ORIGIN_NOT_ALLOWED",
      "This checkout request origin is not allowed."
    );
  }
}

/* ======================================================
   SAFE CHECKOUT REDIRECTS
====================================================== */

function redirect(
  raw,
  fallback,
  origin,
  success = false
) {
  let url;

  try {
    const value = text(raw);

    if (/[\\\r\n]/.test(value)) {
      throw new Error();
    }

    url = new URL(
      value || fallback,
      origin
    );

    if (
      url.origin !== origin ||
      url.username ||
      url.password
    ) {
      throw new Error();
    }
  } catch {
    url = new URL(fallback, origin);
  }

  if (success) {
    url.searchParams.delete(
      "membership"
    );

    url.searchParams.set(
      "payment",
      "processing"
    );

    url.searchParams.set(
      "session_id",
      "{CHECKOUT_SESSION_ID}"
    );
  }

  return url
    .toString()
    .replace(
      /%7BCHECKOUT_SESSION_ID%7D/g,
      "{CHECKOUT_SESSION_ID}"
    );
}

/* ======================================================
   PRESERVE SIGNUP AND BILLING NOTES
====================================================== */

function notesDocument(row) {
  if (
    typeof row.notes === "string" &&
    row.notes.startsWith(SIGNUP_PREFIX)
  ) {
    const intent = getSignupIntent(row);

    if (
      !intent ||
      intent.status !== "complete"
    ) {
      throw problem(
        409,
        "SIGNUP_SETUP_INCOMPLETE",
        "Complete signup and referral setup before starting checkout."
      );
    }

    if (
      intent.requestedMembershipType ===
      "founder"
    ) {
      throw problem(
        409,
        "FOUNDER_CHECKOUT_REQUIRED",
        "Use founder checkout for the one-time lifetime package.",
        {
          checkoutEndpoint:
            "/api/founders/create-checkout-session",
        }
      );
    }

    return {
      prefix: SIGNUP_PREFIX,

      document: JSON.parse(
        row.notes.slice(
          SIGNUP_PREFIX.length
        )
      ),
    };
  }

  if (
    typeof row.notes === "string" &&
    row.notes.startsWith(BILLING_PREFIX)
  ) {
    try {
      const document = JSON.parse(
        row.notes.slice(
          BILLING_PREFIX.length
        )
      );

      if (
        document.version !== 1 ||
        !Object.hasOwn(
          document,
          "priorNotes"
        )
      ) {
        throw new Error();
      }

      return {
        prefix: BILLING_PREFIX,
        document,
      };
    } catch {
      throw review();
    }
  }

  return {
    prefix: BILLING_PREFIX,

    document: {
      version: 1,
      priorNotes: row.notes ?? null,
    },
  };
}

/* ======================================================
   VALIDATE STORED CHECKOUT ATTEMPT
====================================================== */

function validatedAttempt(
  document,
  owner
) {
  const a = document.regularCheckout;

  if (a == null) {
    return null;
  }

  if (
    a.version !== 1 ||

    a.memberId !== owner ||

    !UUID.test(a.id || "") ||

    !Number.isSafeInteger(a.expiresAt) ||

    !Number.isSafeInteger(a.trialEnd) ||

    !Number.isFinite(
      Date.parse(a.createdAt)
    ) ||

    !/^price_[A-Za-z0-9_]+$/.test(
      a.activationPriceId || ""
    ) ||

    !/^price_[A-Za-z0-9_]+$/.test(
      a.monthlyPriceId || ""
    ) ||

    (
      a.customerId !== null &&
      !/^cus_[A-Za-z0-9_]+$/.test(
        a.customerId || ""
      )
    ) ||

    (
      a.sessionId !== null &&
      !/^cs_[A-Za-z0-9_]+$/.test(
        a.sessionId || ""
      )
    )
  ) {
    throw review();
  }

  return a;
}

/* ======================================================
   CREATE REGULAR CHECKOUT HANDLER
====================================================== */

export function createRegularCheckoutHandler({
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

  getEntitlements = async id =>
    (
      await import(
        "../../lib/member-entitlements.js"
      )
    ).getMemberEntitlements(id),

  getStripe = async key => {
    const { default: Stripe } =
      await import("stripe");

    return new Stripe(key, {
      apiVersion: "2025-02-24.acacia",
      timeout: 10000,
      maxNetworkRetries: 0,
    });
  },

  rateLimit = (req, res) =>
    applyRateLimit(req, res, {
      prefix: "regular-checkout",
      limit: 10,
      windowMs: 15 * 60 * 1000,
      includeMethod: true,
    }),

  now = () => Date.now(),

  makeId = () => crypto.randomUUID(),

  timeoutMs = 12000,
} = {}) {

  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 30000
  ) {
    throw new TypeError(
      "Invalid checkout timeout."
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
            () => reject(unavailable()),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /* ====================================================
     DATABASE REQUEST HELPERS
  ==================================================== */

  async function execute(query) {
    return bounded(
      query.abortSignal(
        AbortSignal.timeout(timeoutMs)
      )
    );
  }

  async function read(query) {
    const r = await execute(query);

    if (r.error) {
      throw unavailable();
    }

    return r.data;
  }

  function current() {
    const t = now();

    if (!Number.isFinite(t)) {
      throw unavailable();
    }

    return t;
  }

  /* ====================================================
     LOAD MEMBER ACCOUNT
  ==================================================== */

  async function load(client, owner) {
    const row = await read(
      client
        .from("signups")
        .select("*")
        .eq("id", owner)
        .maybeSingle()
    );

    if (!row || row.id !== owner) {
      throw unavailable();
    }

    return row;
  }

  /* ====================================================
     VERIFY ACCOUNT OWNERSHIP
  ==================================================== */

  async function ownerContext(
    req,
    body,
    client
  ) {
    let c;

    try {
      c = await bounded(
        authenticate(req)
      );
    } catch (error) {
      if (
        error?.name !== "MemberAccessError" ||

        error.status !== 401 ||

        req.headers?.authorization ||

        req.headers?.Authorization
      ) {
        if (
          error?.name === "MemberAccessError" &&
          [401, 403].includes(error.status)
        ) {
          throw signIn();
        }

        throw unavailable();
      }

      if (
        typeof body.password !== "string" ||
        body.password.length < 8 ||
        body.password.length > 128
      ) {
        throw signIn();
      }

      const candidateId = text(
        body.signup_id ||
        body.signupId ||
        body.memberId ||
        body.member_id ||
        body.id
      );

      const email =
        text(body.email).toLowerCase();

      let rows;

      if (
        candidateId &&
        UUID.test(candidateId)
      ) {
        rows = await read(
          client
            .from("signups")
            .select("*")
            .eq("id", candidateId)
            .limit(2)
        );
      } else if (isValidEmail(email)) {
        rows = await read(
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
      } else {
        throw signIn();
      }

      if (
        !Array.isArray(rows) ||

        rows.length !== 1 ||

        !sameSecret(
          rows[0].password_hash,
          sha256(body.password)
        ) ||

        (
          email &&
          text(rows[0].email)
            .toLowerCase() !== email
        )
      ) {
        throw signIn();
      }

      c = await bounded(
        getEntitlements(rows[0].id)
      );
    }

    if (
      !UUID.test(
        c?.member?.id || ""
      ) ||

      c.entitlements?.canAccessPortal !== true
    ) {
      throw signIn();
    }

    for (
      const key of [
        "signup_id",
        "signupId",
        "memberId",
        "member_id",
        "id",
      ]
    ) {
      if (
        body[key] != null &&

        text(body[key]).toLowerCase()
          !== c.member.id
      ) {
        throw problem(
          403,
          "CHECKOUT_IDENTITY_MISMATCH",
          "Checkout must belong to the authenticated account."
        );
      }
    }

    if (
      body.email != null &&

      text(body.email).toLowerCase() !==
        text(c.member.email).toLowerCase()
    ) {
      throw problem(
        403,
        "CHECKOUT_IDENTITY_MISMATCH",
        "Checkout must belong to the authenticated account."
      );
    }

    return c;
  }

  /* ====================================================
     SAVE DURABLE CHECKOUT ATTEMPT
  ==================================================== */

  async function saveAttempt(
    client,
    row,
    container,
    attempt,
    fields = {}
  ) {
    const notes =
      container.prefix +
      JSON.stringify({
        ...container.document,
        regularCheckout: attempt,
      });

    if (notes.length > 12000) {
      throw review();
    }

    let q = client
      .from("signups")
      .update({
        ...fields,

        notes,

        updated_at:
          new Date(current()).toISOString(),
      })
      .eq("id", row.id);

    q =
      row.notes == null
        ? q.is("notes", null)
        : q.eq("notes", row.notes);

    const result = await execute(
      q.select("*").maybeSingle()
    );

    if (result.error) {
      if (
        [
          "42703",
          "PGRST204",
        ].includes(result.error.code)
      ) {
        throw problem(
          503,
          "CHECKOUT_SCHEMA_UPDATE_REQUIRED",
          "The signup table needs its billing identity and notes fields before checkout can continue."
        );
      }

      throw unavailable();
    }

    return (
      result.data ||
      load(client, row.id)
    );
  }

  /* ====================================================
     VERIFY STRIPE PRICE CONFIGURATION
  ==================================================== */

  function validatePrice(
    p,
    priceId,
    recurring,
    live,
    amount = recurring
      ? MONTHLY_CENTS
      : ENROLLMENT_CENTS
  ) {
    if (
      !p ||

      p.id !== priceId ||

      p.active !== true ||

      p.livemode !== live ||

      p.currency !== PROGRAM_RULES.currency ||

      p.unit_amount !== amount ||

      p.transform_quantity != null ||

      p.billing_scheme !== "per_unit" ||

      (
        recurring
          ? (
              p.type !== "recurring" ||

              p.recurring?.interval !== "month" ||

              p.recurring?.interval_count !== 1
            )
          : (
              p.type !== "one_time" ||

              p.recurring != null
            )
      )
    ) {
      throw problem(
        503,
        "MEMBERSHIP_PRICE_MISMATCH",
        "Configure $25 activation, $20 first month (both one-time), and $20 recurring monthly USD prices."
      );
    }
  }

  /* ====================================================
     STRIPE METADATA
  ==================================================== */

  function metadataFor(owner, attempt) {
    return {
      signup_id: owner,

      member_id: owner,

      cardleo_membership_type: "regular",

      source: "card-leo-rewards",

      membership: "card-leo-rewards",

      initial_payment_kind:
        "initial_membership",

      first_month_amount:
        String(FIRST / 100),

      initial_charge_amount:
        String(INITIAL / 100),

      checkout_attempt_id:
        attempt.id,

      activation_fee_amount:
        String(ENROLLMENT_CENTS / 100),

      monthly_fee_amount:
        String(MONTHLY_CENTS / 100),

      billing_day:
        String(
          PROGRAM_RULES.regular.monthlyBillingDay
        ),

      first_monthly_charge_date:
        new Date(
          attempt.trialEnd * 1000
        )
          .toISOString()
          .slice(0, 10),

      growth_pool_contribution_amount:
        "2.00",

      growth_pool_trigger:
        "each_paid_monthly_period",

      growth_pool_handled_by:
        "webhook",
    };
  }

  /* ====================================================
     VERIFY STRIPE CUSTOMER
  ==================================================== */

  function assertCustomer(
    customer,
    customerId,
    owner,
    live
  ) {
    const ids = [
      customer?.metadata?.signup_id,
      customer?.metadata?.member_id,
    ].filter(Boolean);

    if (
      !customer ||

      customer.id !== customerId ||

      customer.deleted ||

      customer.livemode !== live ||

      ids.some(value => value !== owner)
    ) {
      throw review();
    }
  }

  /* ====================================================
     VERIFY STRIPE CHECKOUT SESSION
  ==================================================== */

  function assertSession(
    session,
    owner,
    customerId,
    live,
    expected = INITIAL
  ) {
    const ids = [
      session?.metadata?.signup_id,
      session?.metadata?.member_id,
    ].filter(Boolean);

    if (
      !session ||

      !/^cs_[A-Za-z0-9_]+$/.test(
        session.id || ""
      ) ||

      session.object !== "checkout.session" ||

      session.mode !== "subscription" ||

      session.currency !== PROGRAM_RULES.currency ||

      session.livemode !== live ||

      session.amount_total !== expected ||

      !Number.isSafeInteger(
        session.expires_at
      ) ||

      objectId(session.customer)
        !== customerId ||

      session.client_reference_id
        !== owner ||

      !ids.length ||

      ids.some(value => value !== owner) ||

      (
        session.metadata?.cardleo_membership_type &&

        session.metadata.cardleo_membership_type
          !== "regular"
      )
    ) {
      throw review();
    }
  }

  /* ====================================================
     CHECKOUT RESPONSE
  ==================================================== */

  function checkoutResponse(
    res,
    session,
    owner,
    customerId,
    trialEnd
  ) {
    const completed =
      session.status === "complete";

    let url = null;

    if (!completed) {
      if (
        session.status !== "open" ||

        session.expires_at * 1000
          <= current()
      ) {
        throw review();
      }

      let parsed;

      try {
        parsed = new URL(session.url);
      } catch {
        throw review();
      }

      if (
        parsed.protocol !== "https:" ||

        parsed.hostname !==
          "checkout.stripe.com" ||

        parsed.username ||

        parsed.password
      ) {
        throw review();
      }

      url = parsed.toString();
    }

    return res.status(200).json({
      success: true,

      ok: true,

      message: completed
        ? "Checkout completed. Payment verification is pending."
        : "Stripe Checkout session created.",

      checkout_url: url,

      checkoutUrl: url,

      url,

      session_id: session.id,

      sessionId: session.id,

      stripe_customer_id: customerId,

      signup_id: owner,

      pricing: {
        firstMonth:
          FIRST / 100,

        totalDueToday:
          INITIAL / 100,

        activationFee:
          ENROLLMENT_CENTS / 100,

        monthlyFee:
          MONTHLY_CENTS / 100,

        billingDay:
          PROGRAM_RULES.regular.monthlyBillingDay,

        currency: "USD",
      },

      initial_charge_amount:
        INITIAL / 100,

      first_month_amount:
        FIRST / 100,

      activation_fee_amount:
        ENROLLMENT_CENTS / 100,

      monthly_fee_amount:
        MONTHLY_CENTS / 100,

      billing_day:
        PROGRAM_RULES.regular.monthlyBillingDay,

      first_monthly_charge_date:
        trialEnd
          ? new Date(trialEnd * 1000)
              .toISOString()
              .slice(0, 10)
          : session.metadata
              ?.first_monthly_charge_date || null,

      billing_note:
        "$45 at signup ($25 activation + $20 first month). $20 monthly starting on the 10th of the following month.",

      paymentVerificationPending:
        completed,

      provisioning: {
        activatedAtCheckout: false,

        activationHandledByWebhook: true,

        accessPerksHandledByWebhook: true,

        growthPoolHandledByWebhook: true,
      },
    });
  }

  /* ====================================================
     PREVENT DUPLICATE SUBSCRIPTIONS
  ==================================================== */

  async function subscriptionsExist(
    stripe,
    customerId
  ) {
    const list = await bounded(
      stripe.subscriptions.list({
        customer: customerId,

        status: "all",

        limit: 100,
      })
    );

    if (
      !Array.isArray(list.data) ||

      typeof list.has_more !== "boolean"
    ) {
      throw review();
    }

    return (
      list.has_more ||
      list.data.length > 0
    );
  }

  /* ====================================================
     MAIN CHECKOUT HANDLER
  ==================================================== */

  return async function handler(req, res) {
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

    let stage = "request";

    /* ==================================================
       SAFE ERROR LOGGING
    ================================================== */

    function fail(error) {
      console.warn(
        "cardleo_regular_checkout_failed",
        {
          stage,

          code: error.code,

          status: error.status,
        }
      );

      return res.status(error.status).json({
        success: false,

        ok: false,

        code: error.code,

        error: error.code.toLowerCase(),

        message: error.message,

        ...(
          error.details
            ? { details: error.details }
            : {}
        ),
      });
    }

    /* ==================================================
       REQUIRE POST
    ================================================== */

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");

      return fail(
        problem(
          405,
          "METHOD_NOT_ALLOWED",
          "Method not allowed. Use POST."
        )
      );
    }

    try {
      /* ================================================
         RATE LIMIT
      ================================================ */

      stage = "rate_limit";

      const limit = await bounded(
        rateLimit(req, res)
      );

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        throw problem(
          429,
          "RATE_LIMITED",
          "Too many checkout requests. Please try again later."
        );
      }

      /* ================================================
         REQUEST VALIDATION
      ================================================ */

      stage = "request_validation";

      const body = parseBody(req);

      const client = await bounded(
        getClient()
      );

      /* ================================================
         ACCOUNT VERIFICATION
      ================================================ */

      stage = "account_verification";

      const context = await ownerContext(
        req,
        body,
        client
      );

      const owner = context.member.id;

      /* ================================================
         PROTECT LIFETIME FOUNDERS
      ================================================ */

      if (
        context.entitlements.isLifetimeFounder ||

        context.entitlements.membershipType
          === "founder"
      ) {
        throw problem(
          409,
          "FOUNDER_EXEMPT_FROM_REGULAR_FEES",
          "Founders do not pay regular enrollment or monthly membership fees."
        );
      }

      /* ================================================
         LOAD SIGNUP RECORD
      ================================================ */

      stage = "signup_record";

      let row = await load(client, owner);

      let container = notesDocument(row);

      /* ================================================
         CHECK FOUNDER RESERVATIONS
      ================================================ */

      stage = "founder_reservation";

      const founder = await read(
        client
          .from("clr_founder_reservations")
          .select("id")
          .eq("signup_id", owner)
          .in("status", ACTIVE_HOLDS)
          .limit(1)
      );

      if (!Array.isArray(founder)) {
        throw unavailable();
      }

      if (founder.length) {
        throw problem(
          409,
          "FOUNDER_CHECKOUT_REQUIRED",
          "This account has a founder reservation or purchase. Continue its founder workflow."
        );
      }

      /* ================================================
         FINANCIAL CONFIGURATION
      ================================================ */

      stage = "program_configuration";

      const c = await read(
        client
          .from("clr_program_configuration")
          .select(
            "financial_processing_enabled,expected_stripe_livemode"
          )
          .eq("id", 1)
          .maybeSingle()
      );

      if (
        c?.financial_processing_enabled !== true
      ) {
        throw problem(
          503,
          "CHECKOUT_DISABLED",
          "Financial processing is not enabled yet."
        );
      }

      /* ================================================
         VERIFY STRIPE ENVIRONMENT
      ================================================ */

      const key = text(
        env.STRIPE_SECRET_KEY
      );

      const match =
        /^(?:sk|rk)_(test|live)_.+$/.exec(key);

      if (
        !match ||

        typeof c.expected_stripe_livemode
          !== "boolean" ||

        (match[1] === "live") !==
          c.expected_stripe_livemode
      ) {
        throw problem(
          503,
          "STRIPE_MODE_MISMATCH",
          "The Stripe key and database payment environment must match."
        );
      }

      const origin = siteOrigin(
        env,
        c.expected_stripe_livemode
      );

      checkOrigin(req, origin);

      /* ================================================
         PREVENT DUPLICATE ACTIVATION FEES

         Check both legacy $25 enrollment and
         new $45 initial membership payments.
      ================================================ */

      stage = "payment_history";

      const enrollments = await read(
        client
          .from("clr_payments")
          .select("id")
          .eq("signup_id", owner)
          .in("payment_kind", [
            "enrollment",
            "initial_membership",
          ])
          .in("status", [
            "paid",
            "partially_refunded",
            "refunded",
            "disputed",
          ])
          .limit(1)
      );

      if (!Array.isArray(enrollments)) {
        throw unavailable();
      }

      if (
        enrollments.length ||

        text(row.stripe_subscription_id) ||

        row.activation_fee_paid === true ||

        row.activation_paid_at ||

        [
          "paid",
          "current",
          "active",
        ].includes(
          text(row.payment_status)
            .toLowerCase()
        )
      ) {
        throw problem(
          409,
          "MEMBERSHIP_BILLING_ACTION_REQUIRED",
          "Enrollment or subscription history exists. Use billing/reactivation instead of paying enrollment again.",
          {
            redirectTo:
              "/portal/billing.html",
          }
        );
      }

      /* ================================================
         INITIALIZE STRIPE
      ================================================ */

      stage = "stripe_initialization";

      const stripe = await bounded(
        getStripe(key)
      );

      const activationId = text(
        env.CARDLEO_ACTIVATION_PRICE_ID
      );

      const firstId = text(
        env.CARDLEO_FIRST_MONTH_PRICE_ID
      );

      const monthlyId = text(
        env.CARDLEO_MONTHLY_PRICE_ID
      );

      /* ================================================
         REQUIRE THREE DISTINCT STRIPE PRICES
      ================================================ */

      if (
        !/^price_[A-Za-z0-9_]+$/.test(
          activationId
        ) ||

        !/^price_[A-Za-z0-9_]+$/.test(
          monthlyId
        ) ||

        !/^price_[A-Za-z0-9_]+$/.test(
          firstId
        ) ||

        new Set([
          activationId,
          firstId,
          monthlyId,
        ]).size !== 3 ||

        INITIAL !== 4500 ||

        FIRST !== 2000 ||

        MONTHLY_CENTS !== 2000 ||

        ENROLLMENT_CENTS !== 2500
      ) {
        throw problem(
          503,
          "STRIPE_PRICE_NOT_CONFIGURED",
          "Configure all three regular Stripe prices and program rules."
        );
      }

      /* ================================================
         RETRIEVE STRIPE PRICE OBJECTS
      ================================================ */

      stage = "stripe_prices";

      const prices = await Promise.allSettled([
        bounded(
          stripe.prices.retrieve(
            activationId
          )
        ),

        bounded(
          stripe.prices.retrieve(
            monthlyId
          )
        ),

        bounded(
          stripe.prices.retrieve(
            firstId
          )
        ),
      ]);

      if (
        prices.some(
          p => p.status !== "fulfilled"
        )
      ) {
        throw unavailable();
      }

      /* $25 one-time activation */

      validatePrice(
        prices[0].value,
        activationId,
        false,
        c.expected_stripe_livemode
      );

      /* $20 recurring monthly subscription */

      validatePrice(
        prices[1].value,
        monthlyId,
        true,
        c.expected_stripe_livemode
      );

      /* $20 first month one-time charge */

      validatePrice(
        prices[2].value,
        firstId,
        false,
        c.expected_stripe_livemode,
        FIRST
      );

      /* ================================================
         STORED CHECKOUT
      ================================================ */

      stage = "stored_checkout";

      let attempt = validatedAttempt(
        container.document,
        owner
      );

      let customerId =
        attempt?.customerId ||
        text(row.stripe_customer_id) ||
        null;

      if (customerId) {
        const customer = await bounded(
          stripe.customers.retrieve(
            customerId
          )
        );

        assertCustomer(
          customer,
          customerId,
          owner,
          c.expected_stripe_livemode
        );

        if (
          row.stripe_customer_id &&

          row.stripe_customer_id !== customerId
        ) {
          throw review();
        }
      }

      /* ================================================
         EXISTING CHECKOUT SESSION

         Never create a second payment when an
         unresolved checkout already exists.
      ================================================ */

      stage = "existing_checkout";

      const existingId =
        attempt?.sessionId ||
        text(row.stripe_checkout_session_id);

      if (existingId) {
        if (!customerId) {
          throw review();
        }

        const existing = await bounded(
          stripe.checkout.sessions.retrieve(
            existingId
          )
        );

        assertSession(
          existing,
          owner,
          customerId,
          c.expected_stripe_livemode,

          existing.amount_total === ENROLLMENT_CENTS
            ? ENROLLMENT_CENTS
            : INITIAL
        );

        if (existing.id !== existingId) {
          throw review();
        }

        if (
          ["open", "complete"].includes(
            existing.status
          )
        ) {
          /*
           * An old $25 checkout must never be
           * presented as a new $45 purchase.
           */

          if (
            existing.amount_total !== INITIAL ||

            !attempt ||

            attempt.sessionId !== existing.id ||

            existing.metadata?.checkout_attempt_id
              !== attempt.id ||

            attempt.firstMonthPriceId !== firstId ||

            attempt.activationPriceId
              !== activationId ||

            attempt.monthlyPriceId !== monthlyId ||

            existing.expires_at
              !== attempt.expiresAt ||

            attempt.trialEnd !==
              getNextBillingDayUnixTimestamp(
                Date.parse(attempt.createdAt)
              ) ||

            (
              existing.status === "open" &&

              attempt.trialEnd !==
                getNextBillingDayUnixTimestamp(
                  current()
                )
            )
          ) {
            throw review();
          }

          return checkoutResponse(
            res,
            existing,
            owner,
            customerId,
            attempt?.trialEnd
          );
        }

        if (
          existing.status !== "expired" ||

          existing.payment_status !== "unpaid"
        ) {
          throw review();
        }

        attempt = null;

      } else if (
        attempt &&
        attempt.expiresAt * 1000 <= current()
      ) {
        throw review();
      }

      /* ================================================
         CHECK FOR EXISTING SUBSCRIPTIONS
      ================================================ */

      if (
        customerId &&

        await subscriptionsExist(
          stripe,
          customerId
        )
      ) {
        throw problem(
          409,
          "EXISTING_SUBSCRIPTION_REQUIRES_ACTION",
          "A subscription already exists for this account. Continue its billing or reactivation workflow."
        );
      }

      /* ================================================
         CREATE DURABLE CHECKOUT ATTEMPT
      ================================================ */

      stage = "checkout_attempt";

      if (!attempt) {
        const attemptId = makeId();

        if (!UUID.test(attemptId)) {
          throw unavailable();
        }

        const started = current();

        attempt = {
          version: 1,

          id: attemptId,

          memberId: owner,

          createdAt:
            new Date(started).toISOString(),

          ...windowFor(started),

          firstMonthPriceId: firstId,

          activationPriceId: activationId,

          monthlyPriceId: monthlyId,

          customerId,

          sessionId: null,

          origin,

          successUrl: redirect(
            body.success_url ||
            body.successUrl ||
            env.CARDLEO_SUCCESS_URL,

            "/thank-you.html",

            origin,

            true
          ),

          cancelUrl: redirect(
            body.cancel_url ||
            body.cancelUrl ||
            env.CARDLEO_CANCEL_URL,

            "/signup.html?payment=cancelled",

            origin
          ),

          contact: {
            email: text(row.email),

            name:
              text(row.full_name) ||

              [
                row.first_name,
                row.last_name,
              ]
                .filter(Boolean)
                .join(" "),

            phone: text(row.phone),
          },
        };

        row = await saveAttempt(
          client,

          row,

          container,

          attempt,

          existingId
            ? {
                stripe_checkout_session_id:
                  null,
              }
            : {}
        );

        container = notesDocument(row);

        attempt = validatedAttempt(
          container.document,
          owner
        );

        if (!attempt) {
          throw review();
        }
      }

      /* ================================================
         CONFIRM CHECKOUT ATTEMPT IS STILL VALID
      ================================================ */

      if (
        attempt.firstMonthPriceId !== firstId ||

        attempt.trialEnd !==
          getNextBillingDayUnixTimestamp(
            current()
          ) ||

        attempt.trialEnd !==
          getNextBillingDayUnixTimestamp(
            attempt.expiresAt * 1000
          ) ||

        attempt.activationPriceId
          !== activationId ||

        attempt.monthlyPriceId !== monthlyId ||

        attempt.origin !== origin ||

        attempt.expiresAt * 1000 - current() <
          31 * 60 * 1000 ||

        attempt.trialEnd * 1000 - current() <
          48 * 60 * 60 * 1000
      ) {
        throw review();
      }

      /* ================================================
         CREATE OR REUSE STRIPE CUSTOMER
      ================================================ */

      stage = "stripe_customer";

      customerId =
        attempt.customerId ||
        text(row.stripe_customer_id) ||
        null;

      if (!customerId) {
        const customer = await bounded(
          stripe.customers.create(
            {
              email: attempt.contact.email,

              ...(
                attempt.contact.name
                  ? {
                      name:
                        attempt.contact.name,
                    }
                  : {}
              ),

              ...(
                attempt.contact.phone
                  ? {
                      phone:
                        attempt.contact.phone,
                    }
                  : {}
              ),

              metadata: {
                signup_id: owner,

                member_id: owner,

                source:
                  "card-leo-rewards",
              },
            },

            {
              idempotencyKey:
                `cardleo-customer:${owner}:${attempt.id}`,
            }
          )
        );

        if (
          !/^cus_[A-Za-z0-9_]+$/.test(
            customer?.id || ""
          )
        ) {
          throw review();
        }

        assertCustomer(
          customer,
          customer.id,
          owner,
          c.expected_stripe_livemode
        );

        const createdFor = attempt.id;

        attempt = {
          ...attempt,

          customerId: customer.id,
        };

        row = await saveAttempt(
          client,

          row,

          container,

          attempt,

          {
            stripe_customer_id:
              customer.id,
          }
        );

        container = notesDocument(row);

        attempt = validatedAttempt(
          container.document,
          owner
        );

        customerId = attempt?.customerId;

        if (
          !customerId ||

          attempt.id !== createdFor ||

          customerId !== customer.id ||

          customerId !== row.stripe_customer_id
        ) {
          throw review();
        }
      }

      /* ================================================
         FINAL SUBSCRIPTION CHECK
      ================================================ */

      if (
        await subscriptionsExist(
          stripe,
          customerId
        )
      ) {
        throw problem(
          409,
          "EXISTING_SUBSCRIPTION_REQUIRES_ACTION",
          "A subscription already exists for this account. Continue its billing workflow."
        );
      }

      /* ================================================
         FINAL FOUNDER RESERVATION CHECK
      ================================================ */

      const latestFounder = await read(
        client
          .from("clr_founder_reservations")
          .select("id")
          .eq("signup_id", owner)
          .in("status", ACTIVE_HOLDS)
          .limit(1)
      );

      if (!Array.isArray(latestFounder)) {
        throw unavailable();
      }

      if (latestFounder.length) {
        throw problem(
          409,
          "FOUNDER_CHECKOUT_REQUIRED",
          "A founder reservation now exists. Resolve the checkout conflict before paying."
        );
      }

      /* ================================================
         CREATE STRIPE CHECKOUT SESSION

         INITIAL PAYMENT:

         $20 first month
         $25 activation
         $0 recurring line until next billing date

         TOTAL DUE TODAY: $45

         FUTURE PAYMENT:

         $20 recurring on the following month's 10th
      ================================================ */

      stage = "stripe_checkout_session";

      const metadata = metadataFor(
        owner,
        attempt
      );

      const session = attempt.sessionId

        ? await bounded(
            stripe.checkout.sessions.retrieve(
              attempt.sessionId
            )
          )

        : await bounded(
            stripe.checkout.sessions.create(
              {
                mode: "subscription",

                customer: customerId,

                client_reference_id: owner,

                payment_method_types: [
                  "card",
                ],

                line_items: [
                  /*
                   * $20 one-time first month.
                   */

                  {
                    price:
                      attempt.firstMonthPriceId,

                    quantity: 1,
                  },

                  /*
                   * $20 recurring monthly.
                   *
                   * Delayed until the following
                   * calendar month's 10th.
                   */

                  {
                    price:
                      attempt.monthlyPriceId,

                    quantity: 1,
                  },

                  /*
                   * $25 one-time activation.
                   */

                  {
                    price:
                      attempt.activationPriceId,

                    quantity: 1,
                  },
                ],

                payment_method_collection:
                  "always",

                allow_promotion_codes:
                  false,

                automatic_tax: {
                  enabled: false,
                },

                success_url:
                  attempt.successUrl,

                cancel_url:
                  attempt.cancelUrl,

                expires_at:
                  attempt.expiresAt,

                subscription_data: {
                  /*
                   * The first month is collected
                   * immediately as a one-time item.
                   *
                   * Only the recurring subscription
                   * charge is delayed.
                   */

                  trial_end:
                    attempt.trialEnd,

                  trial_settings: {
                    end_behavior: {
                      missing_payment_method:
                        "cancel",
                    },
                  },

                  metadata,
                },

                metadata,
              },

              {
                idempotencyKey:
                  `cardleo-regular-checkout:${owner}:${attempt.id}`,
              }
            )
          );

      /* ================================================
         VERIFY STRIPE CREATED A $45 SESSION
      ================================================ */

      stage = "stripe_checkout_verification";

      assertSession(
        session,
        owner,
        customerId,
        c.expected_stripe_livemode
      );

      if (
        session.expires_at !==
          attempt.expiresAt ||

        session.metadata?.checkout_attempt_id
          !== attempt.id ||

        (
          attempt.sessionId &&
          attempt.sessionId !== session.id
        )
      ) {
        throw review();
      }

      /* ================================================
         SAVE STRIPE CHECKOUT SESSION
      ================================================ */

      stage = "checkout_persistence";

      attempt = {
        ...attempt,

        sessionId: session.id,
      };

      row = await saveAttempt(
        client,

        row,

        container,

        attempt,

        {
          stripe_checkout_session_id:
            session.id,
        }
      );

      const saved = validatedAttempt(
        notesDocument(row).document,
        owner
      );

      if (
        saved?.sessionId !== session.id ||

        row.stripe_checkout_session_id !==
          session.id
      ) {
        throw review();
      }

      /* ================================================
         RETURN VERIFIED CHECKOUT SESSION
      ================================================ */

      return checkoutResponse(
        res,

        session,

        owner,

        customerId,

        saved.trialEnd
      );

    } catch (error) {
      const safeError =
        error instanceof BillingCheckoutError
          ? error
          : unavailable();

      if (
        !res.headersSent &&
        !res.writableEnded
      ) {
        return fail(safeError);
      }
    }
  };
}

/* ======================================================
   DEFAULT EXPORT
====================================================== */

export default createRegularCheckoutHandler();