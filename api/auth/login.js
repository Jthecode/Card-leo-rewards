/**
 * ============================================================
 * CARD LEO REWARDS
 * FILE 132 — MEMBER LOGIN & TESTING AUTHENTICATION
 * ============================================================
 *
 * Path:
 * api/auth/login.js
 *
 * Route:
 * POST /api/auth/login
 *
 * Supports:
 * - Regular member authentication
 * - Lifetime founder authentication
 * - Synthetic staging member authentication
 * - Verified membership entitlements
 * - Server-persisted member sessions
 * - Payment-required checkout routing
 *
 * Testing accounts require a verified staging environment
 * and an active registered testing scenario.
 *
 * Simulated membership and financial results are loaded
 * separately from the production membership ledger.
 * ============================================================
 */

import crypto from "node:crypto";

import {
  ok,
  badRequest,
  unauthorized,
  forbidden,
  methodNotAllowed,
  serverError
} from "../../lib/responses.js";

import {
  validateLoginInput
} from "../../lib/validation.js";

import {
  clearAuthCookies
} from "../../lib/cookies.js";

import {
  loginRateLimit
} from "../../lib/rate-limit.js";

import {
  logRequestStart,
  logRequestSuccess,
  logRequestError
} from "../../lib/logger.js";

import {
  createMemberEntitlements,
  MemberAccessError
} from "../../lib/member-entitlements.js";

import {
  requireTestingEnvironment,
  TestingConfigurationError
} from "../../lib/testing-config.js";

import {
  getSignupIntent
} from "../signup.js";

/* ============================================================
   CONFIGURATION
============================================================ */

const DEFAULT_REDIRECT =
  "/portal/index.html";

const TEST_SOURCE =
  "testing-center";

const TEST_DOMAIN =
  "@cardleo-test.invalid";

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const HASH =
  /^[a-f0-9]{64}$/i;

const BLOCKED = new Set([
  "blocked",
  "banned",
  "disabled",
  "suspended",
  "paused",
  "denied",
  "rejected",
  "closed",
  "deleted",
  "fraud",
  "canceled",
  "cancelled"
]);

const TOKEN_COLUMNS = [
  "session_token",
  "auth_token",
  "login_token",
  "portal_token"
];

/* ============================================================
   NORMALIZATION
============================================================ */

const text = value =>
  typeof value === "string"
    ? value.trim()
    : "";

const status = value =>
  text(value).toLowerCase();

const emailFor = value =>
  text(value).toLowerCase();

/* ============================================================
   IDENTIFY SYNTHETIC ACCOUNTS
============================================================ */

function isSynthetic(row) {
  return (
    status(row?.source) === TEST_SOURCE ||
    emailFor(row?.email).endsWith(TEST_DOMAIN)
  );
}

/* ============================================================
   IDENTIFY DEDICATED TESTING DEPLOYMENT
============================================================ */

function isTestingDeployment(env) {
  if (
    text(env.CARDLEO_TESTING_ENABLED) === "true"
  ) {
    return true;
  }

  const reference =
    text(
      env.CARDLEO_TEST_SUPABASE_PROJECT_REF
    );

  function origin(value) {
    try {
      return new URL(value).origin;
    } catch {
      return "";
    }
  }

  const stage =
    origin(env.CARDLEO_TEST_SITE_URL);

  const databaseUrls = [
    env.SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.VITE_SUPABASE_URL
  ];

  const siteUrls = [
    env.CARDLEO_SITE_URL,
    env.APP_BASE_URL,
    env.SITE_URL,
    env.APP_URL,
    env.NEXT_PUBLIC_SITE_URL,
    env.NEXT_PUBLIC_APP_URL,
    env.VITE_SITE_URL,
    env.URL
  ];

  return Boolean(
    (
      reference &&
      databaseUrls.some(
        value =>
          origin(value) ===
          `https://${reference}.supabase.co`
      )
    ) ||
    (
      stage &&
      siteUrls.some(
        value =>
          origin(value) === stage
      )
    )
  );
}

/* ============================================================
   REQUEST BODY
============================================================ */

function requestBody(req) {
  let value = req.body;

  if (Buffer.isBuffer(value)) {
    value = value.toString("utf8");
  }

  if (typeof value === "string") {
    if (Buffer.byteLength(value) > 8192) {
      return null;
    }

    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }

  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }

  try {
    return (
      Buffer.byteLength(
        JSON.stringify(value)
      ) <= 8192
    )
      ? value
      : null;

  } catch {
    return null;
  }
}

/* ============================================================
   PASSWORD VERIFICATION
============================================================ */

/*
 * Compatible with the existing signup password format.
 * Passwords are compared using a timing-safe comparison.
 */

function passwordMatches(value, hash) {
  if (
    typeof value !== "string" ||
    !HASH.test(hash || "")
  ) {
    return false;
  }

  const supplied = crypto
    .createHash("sha256")
    .update(value)
    .digest();

  return crypto.timingSafeEqual(
    supplied,
    Buffer.from(hash, "hex")
  );
}

/* ============================================================
   BLOCKED ACCOUNT VERIFICATION
============================================================ */

function blocked(row) {
  return [
    row.status,
    row.account_status,
    row.membership_status,
    row.approval_status
  ].some(
    value =>
      BLOCKED.has(status(value))
  );
}

/* ============================================================
   SAFE PORTAL REDIRECT
============================================================ */

function safeRedirect(value) {
  const raw = text(value);

  if (
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    /[\\\r\n]/.test(raw)
  ) {
    return DEFAULT_REDIRECT;
  }

  try {
    const url = new URL(
      raw,
      "https://cardleorewards.local"
    );

    if (
      url.origin !==
        "https://cardleorewards.local" ||
      (
        url.pathname !== "/portal" &&
        !url.pathname.startsWith("/portal/")
      )
    ) {
      return DEFAULT_REDIRECT;
    }

    return (
      url.pathname +
      url.search +
      url.hash
    );

  } catch {
    return DEFAULT_REDIRECT;
  }
}

/* ============================================================
   CONFIGURED APPLICATION ORIGIN
============================================================ */

function configuredOrigin(env) {
  const url = new URL(
    env.CARDLEO_SITE_URL ||
    env.APP_BASE_URL ||
    "https://www.cardleorewards.com"
  );

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password
  ) {
    throw Error(
      "LOGIN_ORIGIN_CONFIGURATION"
    );
  }

  return url.origin;
}

/* ============================================================
   REQUEST ORIGIN VALIDATION
============================================================ */

function originAllowed(
  req,
  origin,
  staging
) {
  const supplied =
    req.headers?.origin;

  const site =
    req.headers?.["sec-fetch-site"];

  if (
    site != null &&
    ![
      "same-origin",
      "none"
    ].includes(site)
  ) {
    return false;
  }

  if (supplied == null) {
    return true;
  }

  return (
    typeof supplied === "string" &&
    (
      supplied === origin ||
      (
        !staging &&
        [
          "https://cardleorewards.com",
          "https://www.cardleorewards.com"
        ].includes(supplied)
      )
    )
  );
}

/* ============================================================
   SAFE STRIPE CHECKOUT URL
============================================================ */

function safeCheckoutUrl(value) {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      url.hostname === "checkout.stripe.com" &&
      !url.username &&
      !url.password &&
      !url.port
    )
      ? url.href
      : "";

  } catch {
    return "";
  }
}

/* ============================================================
   MEMBER DISPLAY NAME
============================================================ */

function displayName(row) {
  return (
    text(row.full_name) ||

    [
      text(row.first_name),
      text(row.last_name)
    ]
      .filter(Boolean)
      .join(" ") ||

    "Card Leo Member"
  );
}

/* ============================================================
   MEMBER RESPONSE SERIALIZATION
============================================================ */

function memberResponse(
  row,
  entitlement,
  redirect,
  simulation = null
) {
  const simulated =
    Boolean(simulation);

  const type =
    simulation?.membershipType ||
    entitlement?.membershipType ||
    "regular";

  const founder =
    entitlement?.isLifetimeFounder === true;

  const active =
    !simulated &&
    entitlement?.membershipActive === true;

  const portalAccess =
    simulated || active;

  const requiresPayment =
    !portalAccess &&
    !blocked(row);

  const paymentStatus =
    status(row.payment_status);

  const membershipStatus =
    status(row.membership_status);

  const approvalStatus =
    status(row.approval_status);

  const memberStatus =
    active
      ? "active"
      : status(row.status) || "pending";

  const tier = [
    "core",
    "silver",
    "gold",
    "platinum",
    "vip"
  ].includes(status(row.tier))
    ? status(row.tier)
    : "core";

  return {
    /* ======================================================
       MEMBER IDENTITY
    ====================================================== */

    id:
      row.id,

    memberId:
      row.id,

    member_id:
      row.id,

    signupId:
      row.id,

    signup_id:
      row.id,

    email:
      emailFor(row.email),

    firstName:
      text(row.first_name),

    first_name:
      text(row.first_name),

    lastName:
      text(row.last_name),

    last_name:
      text(row.last_name),

    fullName:
      displayName(row),

    full_name:
      displayName(row),

    name:
      displayName(row),

    phone:
      text(row.phone),

    city:
      text(row.city),

    state:
      text(row.state),

    interest:
      text(row.interest),

    goals:
      text(row.goals),

    /* ======================================================
       REFERRAL INFORMATION
    ====================================================== */

    referralName:
      text(row.referral_name),

    referral_name:
      text(row.referral_name),

    referralEmail:
      text(row.referral_email),

    referral_email:
      text(row.referral_email),

    referralCode:
      text(row.referral_code),

    referral_code:
      text(row.referral_code),

    /* ======================================================
       MEMBERSHIP STATUS
    ====================================================== */

    status:
      status(row.status),

    memberStatus,

    member_status:
      memberStatus,

    paymentStatus,

    payment_status:
      paymentStatus,

    membershipStatus,

    membership_status:
      membershipStatus,

    approvalStatus,

    approval_status:
      approvalStatus,

    active,

    portalAccess,

    portal_access:
      portalAccess,

    requiresPayment,

    requires_payment:
      requiresPayment,

    paymentRequired:
      requiresPayment,

    payment_required:
      requiresPayment,

    membershipType:
      type,

    isLifetimeFounder:
      founder,

    benefitsActive:
      active,

    /* ======================================================
       MEMBERSHIP BILLING TERMS
    ====================================================== */

    activationFeeAmount:
      type === "founder" ? 0 : 25,

    activation_fee_amount:
      type === "founder" ? 0 : 25,

    monthlyFeeAmount:
      type === "founder" ? 0 : 20,

    monthly_fee_amount:
      type === "founder" ? 0 : 20,

    billingDay:
      type === "founder" ? null : 10,

    billing_day:
      type === "founder" ? null : 10,

    /* ======================================================
       MEMBER TIER
    ====================================================== */

    tier,

    tierLabel:
      tier.charAt(0).toUpperCase() +
      tier.slice(1),

    /* ======================================================
       PORTAL INFORMATION
    ====================================================== */

    portalUserId:
      row.portal_user_id || null,

    portal_user_id:
      row.portal_user_id || null,

    portalLoginUrl:
      redirect,

    portal_login_url:
      redirect,

    /* ======================================================
       VERIFIED BILLING RECORD REFERENCES
    ====================================================== */

    stripeCustomerId:
      simulated
        ? ""
        : text(row.stripe_customer_id),

    stripe_customer_id:
      simulated
        ? ""
        : text(row.stripe_customer_id),

    stripeSubscriptionId:
      simulated
        ? ""
        : text(row.stripe_subscription_id),

    stripe_subscription_id:
      simulated
        ? ""
        : text(row.stripe_subscription_id),

    stripeCheckoutSessionId:
      simulated
        ? ""
        : text(row.stripe_checkout_session_id),

    stripe_checkout_session_id:
      simulated
        ? ""
        : text(row.stripe_checkout_session_id),

    /* ======================================================
       TIMESTAMPS
    ====================================================== */

    createdAt:
      row.created_at || null,

    created_at:
      row.created_at || null,

    updatedAt:
      row.updated_at || null,

    updated_at:
      row.updated_at || null,

    /* ======================================================
       AUTHORIZATION
    ====================================================== */

    role:
      "member",

    accessLevel:
      "member",

    access_level:
      "member",

    /* ======================================================
       STAGING TESTING INFORMATION
    ====================================================== */

    simulated,

    ...(
      simulation
        ? {
            scenarioId:
              simulation.scenarioId,

            simulationOnly:
              true
          }
        : {}
    ),

    entitlements:
      entitlement || null
  };
}

/* ============================================================
   USER COMPATIBILITY RESPONSE
============================================================ */

function userResponse(member) {
  return {
    id:
      member.id,

    email:
      member.email,

    role:
      "member",

    user_metadata: {
      full_name:
        member.fullName,

      first_name:
        member.firstName,

      last_name:
        member.lastName,

      signup_id:
        member.id,

      member_id:
        member.id,

      status:
        member.status,

      payment_status:
        member.paymentStatus,

      membership_status:
        member.membershipStatus,

      approval_status:
        member.approvalStatus,

      portal_user_id:
        member.portalUserId,

      portal_access:
        member.portalAccess,

      requires_payment:
        member.requiresPayment,

      portal_login_url:
        member.portalLoginUrl,

      simulated:
        member.simulated
    },

    app_metadata: {
      provider:
        "cardleo-signups",

      role:
        "member"
    }
  };
}

/* ============================================================
   CLEAR MEMBER AUTHENTICATION COOKIES
============================================================ */

function clearCookies(res) {
  try {
    clearAuthCookies(res);
  } catch {
    // Clear canonical cookies below.
  }

  const current =
    res.getHeader("Set-Cookie");

  const values =
    current
      ? Array.isArray(current)
        ? current
        : [current]
      : [];

  const names = [
    "cardleo_session",
    "cardleo_session_token",
    "cardleo_auth"
  ];

  const expired = names.map(
    name =>
      `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`
  );

  res.setHeader(
    "Set-Cookie",
    [...values, ...expired]
  );
}

/* ============================================================
   ISSUE VERIFIED MEMBER SESSION COOKIES
============================================================ */

function issueCookies(
  res,
  member,
  sessionToken,
  age,
  expiresAt,
  env
) {
  const expires =
    Math.floor(
      Date.parse(expiresAt) / 1000
    );

  const payload = {
    authenticated:
      true,

    provider:
      "cardleo-signups",

    type:
      "member",

    role:
      "member",

    id:
      member.id,

    memberId:
      member.id,

    member_id:
      member.id,

    signupId:
      member.id,

    signup_id:
      member.id,

    portalUserId:
      member.portalUserId,

    portal_user_id:
      member.portalUserId,

    email:
      member.email,

    token:
      sessionToken,

    sessionToken,

    session_token:
      sessionToken,

    status:
      member.status,

    payment_status:
      member.paymentStatus,

    membership_status:
      member.membershipStatus,

    approval_status:
      member.approvalStatus,

    portalAccess:
      member.portalAccess,

    portal_access:
      member.portalAccess,

    simulated:
      member.simulated,

    ...(
      member.simulated
        ? {
            scenarioId:
              member.scenarioId
          }
        : {}
    ),

    remember:
      age > 86400,

    created_at:
      expires - age,

    checked_at:
      expires - age,

    expires_at:
      expires,

    expiresAt:
      expires,

    redirectTo:
      member.portalLoginUrl,

    redirect_to:
      member.portalLoginUrl
  };

  const encoded = Buffer
    .from(
      JSON.stringify(payload),
      "utf8"
    )
    .toString("base64url");

  function cookie(name, value) {
    const secure =
      env.NODE_ENV === "development" &&
      !member.simulated
        ? ""
        : "; Secure";

    return (
      `${name}=${encodeURIComponent(value)}; ` +
      `Path=/; Max-Age=${age}; ` +
      `HttpOnly; SameSite=Lax${secure}`
    );
  }

  res.setHeader(
    "Set-Cookie",
    [
      cookie(
        "cardleo_session",
        encoded
      ),

      cookie(
        "cardleo_session_token",
        sessionToken
      ),

      cookie(
        "cardleo_auth",
        encoded
      )
    ]
  );

  return expires;
}

/* ============================================================
   CREATE LOGIN HANDLER
============================================================ */

export function createLoginHandler({

  env = process.env,

  getClient = async () => (
    await import(
      "../../lib/supabase-admin.js"
    )
  ).supabaseAdmin,

  verifyTesting = () =>
    requireTestingEnvironment({ env }),

  rateLimit =
    loginRateLimit,

  now =
    () => Date.now(),

  fetcher =
    fetch,

  getEntitlements =
    null,

  logger = {
    start:
      logRequestStart,

    success:
      logRequestSuccess,

    error:
      logRequestError
  }

} = {}) {

  /* ==========================================================
     DATABASE HELPER
  ========================================================== */

  async function read(query) {
    const result =
      await query.abortSignal(
        AbortSignal.timeout(8000)
      );

    if (result.error) {
      throw Error(
        "LOGIN_DATABASE_UNAVAILABLE"
      );
    }

    return result.data;
  }

  /* ==========================================================
     VERIFY REGISTERED TEST MEMBER
  ========================================================== */

  async function registeredTestMember(
    client,
    row
  ) {
    if (
      row.source !== TEST_SOURCE ||
      !UUID.test(row.id || "") ||
      emailFor(row.email) !==
        `member-${row.id}${TEST_DOMAIN}` ||
      ![
        "signup.html",
        "founders.html"
      ].includes(row.signup_page)
    ) {
      return null;
    }

    const registry = await read(
      client
        .from("clr_testing_members")
        .select(
          "scenario_id,signup_id"
        )
        .eq(
          "signup_id",
          row.id
        )
        .maybeSingle()
    );

    if (
      !registry ||
      registry.signup_id !== row.id ||
      !UUID.test(
        registry.scenario_id || ""
      )
    ) {
      return null;
    }

    const scenario = await read(
      client
        .from("clr_testing_scenarios")
        .select("id,status")
        .eq(
          "id",
          registry.scenario_id
        )
        .maybeSingle()
    );

    if (
      scenario?.id !==
        registry.scenario_id ||
      scenario.status !== "active"
    ) {
      return null;
    }

    return {
      scenarioId:
        scenario.id,

      membershipType:
        row.signup_page === "founders.html"
          ? "founder"
          : "regular"
    };
  }

  /* ==========================================================
     PERSIST SESSION BEFORE ISSUING COOKIES
  ========================================================== */

  async function saveSession(
    client,
    row,
    sessionToken,
    expiresAt
  ) {
    const columns =
      TOKEN_COLUMNS.filter(
        key =>
          Object.hasOwn(row, key)
      );

    if (
      !columns.length ||
      !Object.hasOwn(
        row,
        "session_expires_at"
      )
    ) {
      throw Error(
        "LOGIN_SESSION_SCHEMA_REQUIRED"
      );
    }

    const change = {
      session_expires_at:
        expiresAt
    };

    for (const key of columns) {
      change[key] =
        sessionToken;
    }

    if (
      Object.hasOwn(
        row,
        "last_login_at"
      )
    ) {
      change.last_login_at =
        new Date(now())
          .toISOString();
    }

    if (
      Object.hasOwn(
        row,
        "updated_at"
      )
    ) {
      change.updated_at =
        new Date(now())
          .toISOString();
    }

    const selectedColumns = [
      "id",
      "session_expires_at",
      ...columns
    ].join(",");

    const saved = await read(
      client
        .from("signups")
        .update(change)
        .eq(
          "id",
          row.id
        )
        .eq(
          "password_hash",
          row.password_hash
        )
        .select(selectedColumns)
        .maybeSingle()
    );

    if (
      saved?.id !== row.id ||
      Date.parse(saved.session_expires_at) !==
        Date.parse(expiresAt) ||
      columns.some(
        key =>
          saved[key] !== sessionToken
      )
    ) {
      throw Error(
        "LOGIN_SESSION_NOT_SAVED"
      );
    }
  }

  /* ==========================================================
     CHECKOUT FOR VERIFIED UNPAID ACCOUNTS
  ========================================================== */

  async function unpaidCheckout(
    row,
    password,
    origin
  ) {
    const intent =
      getSignupIntent(row);

    const founder =
      intent?.requestedMembershipType ===
      "founder";

    if (
      intent &&
      intent.status !== "complete"
    ) {
      return {
        url: "",
        redirect: "/signup.html",
        founder
      };
    }

    const endpoint =
      founder
        ? "/api/founders/create-checkout-session"
        : "/api/billing/create-checkout-session";

    const redirect =
      founder
        ? "/founders.html"
        : "/signup.html?status=payment_required";

    const body = {
      signupId:
        row.id,

      email:
        row.email,

      password,

      ...(
        founder
          ? {
              stateCode:
                intent.enrollmentState,

              idempotencyKey:
                "founder-login:" + row.id
            }
          : {}
      )
    };

    try {
      const response = await fetcher(
        origin + endpoint,
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json",

            Accept:
              "application/json",

            Origin:
              origin
          },

          body:
            JSON.stringify(body),

          redirect:
            "error",

          signal:
            AbortSignal.timeout(10000)
        }
      );

      const result =
        await response.json();

      if (
        !response.ok ||
        result.success === false ||
        result.ok === false
      ) {
        return {
          url: "",
          redirect,
          founder
        };
      }

      const data =
        result.data || result;

      const url = safeCheckoutUrl(
        data.url ||
        data.checkoutUrl ||
        data.checkout_url ||
        result.checkout_url ||
        result.checkoutUrl
      );

      return {
        url,
        redirect,
        founder
      };

    } catch {
      return {
        url: "",
        redirect,
        founder
      };
    }
  }

  /* ==========================================================
     MAIN LOGIN REQUEST HANDLER
  ========================================================== */

  return async function handler(
    req,
    res
  ) {
    res.setHeader(
      "Cache-Control",
      "private, no-store"
    );

    res.setHeader(
      "Content-Type",
      "application/json; charset=utf-8"
    );

    /* ========================================================
       REQUIRE POST
    ======================================================== */

    if (req.method !== "POST") {
      res.setHeader(
        "Allow",
        "POST"
      );

      return methodNotAllowed(
        res,
        ["POST"],
        "Method not allowed. Use POST."
      );
    }

    try {
      try {
        logger.start(
          req,
          { scope: "auth_login" }
        );
      } catch {
        // Continue without logging.
      }

      /* ======================================================
         RATE LIMIT
      ====================================================== */

      const limit =
        await rateLimit(req, res);

      if (res.writableEnded) {
        return;
      }

      if (limit?.allowed !== true) {
        return badRequest(
          res,

          "Too many login attempts. Please try again later.",

          {
            retryAfter:
              limit?.retryAfter ?? null
          },

          {
            statusCode:
              429,

            error:
              "rate_limited"
          }
        );
      }

      /* ======================================================
         VALIDATE INPUT
      ====================================================== */

      const body =
        requestBody(req);

      const validation =
        validateLoginInput(body);

      if (!validation.valid) {
        return badRequest(
          res,

          "Email and password are required.",

          validation.errors
        );
      }

      const {
        email,
        password
      } = validation.values;

      /* ======================================================
         DETERMINE AUTHENTICATION ENVIRONMENT
      ====================================================== */

      const staging =
        isTestingDeployment(env) ||
        emailFor(email).endsWith(TEST_DOMAIN);

      let client;
      let origin;

      if (staging) {
        const verified =
          await verifyTesting();

        client =
          verified.client;

        origin =
          verified.configuration.siteOrigin;

      } else {
        origin =
          configuredOrigin(env);

        client =
          await getClient();
      }

      if (
        !originAllowed(
          req,
          origin,
          staging
        )
      ) {
        return forbidden(
          res,

          "This login request origin is not allowed."
        );
      }

      /* ======================================================
         FIND MEMBER BY EXACT EMAIL
      ====================================================== */

      const escapedEmail =
        emailFor(email).replace(
          /[\\%_]/g,
          "\\$&"
        );

      const rows = await read(
        client
          .from("signups")
          .select("*")
          .ilike(
            "email",
            escapedEmail
          )
          .limit(2)
      );

      const row =
        Array.isArray(rows) &&
        rows.length === 1
          ? rows[0]
          : null;

      /* ======================================================
         VERIFY MEMBER CREDENTIALS
      ====================================================== */

      if (
        !row ||
        !UUID.test(row.id || "") ||
        emailFor(row.email) !==
          emailFor(email) ||
        !passwordMatches(
          password,
          row.password_hash
        )
      ) {
        clearCookies(res);

        return unauthorized(
          res,

          "Invalid email or password."
        );
      }

      /* ======================================================
         CHECK ACCOUNT RESTRICTIONS
      ====================================================== */

      if (blocked(row)) {
        clearCookies(res);

        return forbidden(
          res,

          "This account is currently restricted. Please contact Card Leo Rewards support."
        );
      }

      let simulation = null;
      let entitlement = null;

      /* ======================================================
         STAGING TEST ACCOUNT LOGIN
      ====================================================== */

      if (staging) {
        simulation =
          await registeredTestMember(
            client,
            row
          );

        if (!simulation) {
          clearCookies(res);

          return forbidden(
            res,

            "This account is unavailable in the Testing Center."
          );
        }

      } else {

        /* ====================================================
           ORDINARY MEMBER LOGIN
        ==================================================== */

        if (isSynthetic(row)) {
          clearCookies(res);

          return forbidden(
            res,

            "This account is unavailable."
          );
        }

        const entitlementLoader =
          getEntitlements ||

          createMemberEntitlements({
            env,

            getClient:
              async () => client,

            now
          }).getMemberEntitlements;

        const context =
          await entitlementLoader(
            row.id
          );

        if (
          context?.member?.id !== row.id ||
          !context.entitlements
        ) {
          throw Error(
            "LOGIN_ENTITLEMENT_UNAVAILABLE"
          );
        }

        entitlement =
          context.entitlements;

        if (
          entitlement.canAccessPortal !== true
        ) {
          clearCookies(res);

          return forbidden(
            res,

            "This account does not currently have portal access."
          );
        }

        /* ====================================================
           VERIFIED PAYMENT REQUIRED
        ==================================================== */

        if (
          entitlement.membershipActive !== true
        ) {
          clearCookies(res);

          /*
           * Existing founder membership records are
           * reviewed instead of starting another payment.
           */

          const checkout =
            entitlement.membershipType === "founder"

              ? {
                  url: "",
                  redirect: "/login.html"
                }

              : await unpaidCheckout(
                  row,
                  password,
                  origin
                );

          const destination =
            checkout.url ||
            checkout.redirect;

          const safe =
            memberResponse(
              row,
              entitlement,
              DEFAULT_REDIRECT
            );

          return forbidden(
            res,

            "Membership payment or review is required before portal access.",

            {
              authenticated:
                false,

              member:
                safe,

              profile:
                safe,

              user:
                null,

              portalAccess:
                false,

              portal_access:
                false,

              requiresPayment:
                true,

              requires_payment:
                true,

              paymentRequired:
                true,

              payment_required:
                true,

              checkoutUrl:
                checkout.url,

              checkout_url:
                checkout.url,

              paymentUrl:
                checkout.url,

              payment_url:
                checkout.url,

              redirectTo:
                destination
            },

            {
              statusCode:
                402,

              error:
                "payment_required",

              redirectTo:
                destination
            }
          );
        }
      }

      /* ======================================================
         CREATE VERIFIED MEMBER SESSION
      ====================================================== */

      const remember =
        !simulation &&

        [
          "true",
          "1",
          "yes",
          "y",
          "on"
        ].includes(
          String(body.remember)
            .toLowerCase()
        );

      const age =
        remember
          ? 30 * 86400
          : 86400;

      const redirect =
        simulation

          ? DEFAULT_REDIRECT

          : safeRedirect(
              body.next ||
              row.portal_login_url
            );

      const member =
        memberResponse(
          row,
          entitlement,
          redirect,
          simulation
        );

      /* ======================================================
         GENERATE SESSION TOKEN
      ====================================================== */

      const sessionToken =
        crypto
          .randomBytes(32)
          .toString("hex");

      const expiresAt =
        new Date(
          now() + age * 1000
        ).toISOString();

      /* ======================================================
         SAVE SESSION SERVER SIDE
      ====================================================== */

      await saveSession(
        client,
        row,
        sessionToken,
        expiresAt
      );

      /* ======================================================
         ISSUE AUTHENTICATION COOKIES
      ====================================================== */

      const expires =
        issueCookies(
          res,
          member,
          sessionToken,
          age,
          expiresAt,
          env
        );

      /* ======================================================
         REDACTED LOGIN SUCCESS LOG
      ====================================================== */

      try {
        logger.success(
          req,
          {
            scope:
              "auth_login",

            memberId:
              row.id,

            simulated:
              member.simulated
          }
        );
      } catch {
        // Continue.
      }

      /* ======================================================
         SUCCESSFUL LOGIN RESPONSE
      ====================================================== */

      return ok(
        res,

        {
          success:
            true,

          authenticated:
            true,

          portalAccess:
            true,

          portal_access:
            true,

          member,

          user:
            userResponse(member),

          profile:
            member,

          role:
            "member",

          status:
            member.status,

          memberStatus:
            member.memberStatus,

          member_status:
            member.memberStatus,

          paymentStatus:
            member.paymentStatus,

          payment_status:
            member.paymentStatus,

          membershipStatus:
            member.membershipStatus,

          membership_status:
            member.membershipStatus,

          approvalStatus:
            member.approvalStatus,

          approval_status:
            member.approvalStatus,

          requiresPayment:
            false,

          requires_payment:
            false,

          paymentRequired:
            false,

          payment_required:
            false,

          simulated:
            member.simulated,

          membershipType:
            member.membershipType,

          isLifetimeFounder:
            member.isLifetimeFounder,

          ...(
            simulation
              ? {
                  scenarioId:
                    simulation.scenarioId,

                  simulationOnly:
                    true
                }
              : {}
          ),

          redirectTo:
            redirect,

          redirect_to:
            redirect,

          next:
            redirect,

          session: {
            authenticated:
              true,

            provider:
              "cardleo-signups",

            token_type:
              "custom",

            remember,

            member_id:
              row.id,

            signup_id:
              row.id,

            email:
              member.email,

            portal_access:
              true,

            simulated:
              member.simulated,

            expires_in:
              age,

            expires_at:
              expires,

            expiresAt:
              expires
          }
        },

        "Login successful.",

        {
          redirectTo:
            redirect
        }
      );

    } catch (error) {

      /* ======================================================
         SAFE LOGIN ERROR HANDLING
      ====================================================== */

      try {
        logger.error(

          req,

          new Error(
            "LOGIN_UNAVAILABLE"
          ),

          {
            scope:
              "auth_login"
          }
        );
      } catch {
        // Continue.
      }

      if (
        error instanceof TestingConfigurationError
      ) {
        return forbidden(
          res,

          "Test member login requires a verified staging environment.",

          null,

          {
            statusCode:
              503,

            error:
              error.code.toLowerCase()
          }
        );
      }

      if (
        error instanceof MemberAccessError
      ) {
        return forbidden(
          res,

          error.message,

          null,

          {
            statusCode:
              error.status,

            error:
              error.code.toLowerCase()
          }
        );
      }

      return serverError(
        res,

        "Unable to verify your account or save a secure login session. Please try again."
      );

    }
  };
}

/* ============================================================
   EXPORT MEMBER LOGIN API
============================================================ */

export default createLoginHandler();